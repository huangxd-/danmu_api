import http from 'node:http';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { maskCredentialParams } from './pipeline-trace.js';
import {
  resolvePublicHttpTarget,
  MAX_REDIRECT_HOPS,
  REDIRECT_STATUS_CODES,
  CROSS_ORIGIN_REDIRECT_STRIPPED_HEADERS,
  REDIRECT_DROPPED_BODY_HEADERS,
} from './http-util.js';

// =====================
// 5321 本地代理服务：PROXY_URL 正向代理模式中转，只转发公网 http(s) 目标
// =====================

export function createProxyServer() {
  return http.createServer((req, res) => {
    handleProxyRequest(req, res).catch(error => {
      console.error('[Proxy Server] Request error:', error);
      if (res.destroyed) return;
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Proxy Error');
      } else {
        res.destroy();
      }
    });
  });
}

// 将上游 socket 连接固定到已校验公网 IP
function createPinnedLookup(addresses) {
  const records = addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
  return (hostname, options, callback) => {
    if (options?.all) callback(null, records);
    else callback(null, records[0].address, records[0].family);
  };
}

async function handleProxyRequest(req, res) {
  // 使用 new URL 解析参数，逻辑与 url.parse 保持一致
  let reqUrlObj;
  try {
    reqUrlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.statusCode = 400;
    res.end('Bad Request: Invalid request URL');
    return;
  }
  const queryObject = Object.fromEntries(reqUrlObj.searchParams);
  const targetUrl = queryObject.url;
  if (!targetUrl) {
    res.statusCode = 400;
    res.end('Bad Request: Missing URL parameter');
    return;
  }

  // 目标仅允许公网 http(s) 主机，解析全部 A/AAAA 并校验实际连接 IP
  let currentTarget;
  try {
    currentTarget = await resolvePublicHttpTarget(targetUrl);
  } catch {
    console.log('[Proxy Server] Rejected target URL: not a public http(s) host');
    res.statusCode = 400;
    res.end('Bad Request: URL must point to a public host');
    return;
  }

  // 解析 PROXY_URL 配置（统一处理代理和反向代理）
  const proxyConfig = process.env.PROXY_URL || '';
  let forwardProxy = null;      // 正向代理（传统代理）

  if (proxyConfig) {
    // 支持多个配置，用逗号分隔
    const proxyConfigs = proxyConfig.split(',').map(s => s.trim()).filter(s => s);

    for (const config of proxyConfigs) {
      // 通用忽略逻辑：忽略所有专用反代和万能反代规则
      if (/^@/.test(config) || /^[\w-]+@http/i.test(config)) {
        continue;
      }
      // 正向代理：http://proxy.com:port 或 https://proxy.com:port
      forwardProxy = config.trim();
      console.log('[Proxy Server] Forward proxy detected');
      // 找到第一个有效代理就停止，避免逻辑混乱
      break;
    }
  }

  console.log('[Proxy Server] Target URL:', maskCredentialParams(targetUrl));

  // 读取请求体（301/302/307/308 跟随重定向时按规则重放或丢弃）
  let currentMethod = req.method;
  let currentHeaders = { ...req.headers };
  delete currentHeaders.host;
  let currentBody = null;
  if (currentMethod !== 'GET' && currentMethod !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    currentBody = Buffer.concat(chunks);
  }

  if (forwardProxy) {
    // 正向代理模式：使用 HttpsProxyAgent
    console.log('[Proxy Server] Using forward proxy agent');
  } else {
    // 直连模式
    console.log('[Proxy Server] No proxy configured, direct connection');
  }

  const forwardAgent = forwardProxy ? new HttpsProxyAgent(forwardProxy) : null;
  let activeProxyReq = null;
  // 客户端响应连接断开时中断上游；请求体读完也会触发 req.close，不能据此取消 POST。
  res.on('close', () => {
    if (!res.writableEnded) {
      console.log('[Proxy Server] Client disconnected prematurely. Destroying upstream request.');
      activeProxyReq?.destroy();
    }
  });

  for (let hop = 0; ; hop++) {
    const parsedTarget = new URL(currentTarget.url);
    const protocol = parsedTarget.protocol === 'https:' ? https : http;
    const options = {
      hostname: currentTarget.host,
      port: parsedTarget.port || (parsedTarget.protocol === 'https:' ? 443 : 80),
      path: parsedTarget.pathname + parsedTarget.search,
      method: currentMethod,
      headers: { ...currentHeaders },
    };
    if (currentTarget.addresses?.length) options.lookup = createPinnedLookup(currentTarget.addresses);
    if (forwardAgent) options.agent = forwardAgent;

    const proxyRes = await new Promise((resolve, reject) => {
      const proxyReq = protocol.request(options, resolve);
      activeProxyReq = proxyReq;
      proxyReq.on('error', reject);
      if (currentBody && currentBody.length > 0) proxyReq.write(currentBody);
      proxyReq.end();
    });

    const statusCode = proxyRes.statusCode;
    const location = proxyRes.headers?.location;
    if (!REDIRECT_STATUS_CODES.has(statusCode) || !location) {
      res.writeHead(statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
      return;
    }

    let nextUrl;
    try {
      nextUrl = new URL(location, currentTarget.url).toString();
    } catch {
      res.writeHead(statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
      return;
    }

    // 3xx 在代理内部跟随：逐跳校验目标公网地址与 DNS 解析结果，不把可跟随跳转交给调用方
    if (hop >= MAX_REDIRECT_HOPS) {
      proxyRes.resume();
      res.statusCode = 502;
      res.end('Proxy Error: too many redirects');
      return;
    }
    let nextTarget;
    try {
      nextTarget = await resolvePublicHttpTarget(nextUrl, 'Redirect target');
    } catch (error) {
      proxyRes.resume();
      console.log('[Proxy Server] Rejected redirect target:', maskCredentialParams(error.message));
      res.statusCode = 502;
      res.end('Proxy Error: redirect target is not a public host');
      return;
    }

    proxyRes.resume();
    if (new URL(nextUrl).origin !== new URL(currentTarget.url).origin) {
      currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([key]) =>
        !CROSS_ORIGIN_REDIRECT_STRIPPED_HEADERS.has(key.toLowerCase())));
    }
    if (statusCode === 303 || ((statusCode === 301 || statusCode === 302) && currentMethod === 'POST')) {
      currentMethod = 'GET';
      currentBody = null;
      currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([key]) =>
        !REDIRECT_DROPPED_BODY_HEADERS.has(key.toLowerCase())));
    }
    currentTarget = nextTarget;
  }
}
