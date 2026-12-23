import http from 'node:http';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { maskCredentialParams } from './pipeline-trace.js';
import {
  isPublicHttpUrl,
  resolvePublicHttpTarget,
  createPinnedLookup,
  shouldSwitchRedirectToGet,
  MAX_REDIRECT_HOPS,
  REDIRECT_STATUS_CODES,
  CROSS_ORIGIN_REDIRECT_STRIPPED_HEADERS,
  REDIRECT_DROPPED_BODY_HEADERS,
} from './http-util.js';

function detectForwardProxy(proxyConfig) {
  if (!proxyConfig) return null;
  const proxyConfigs = proxyConfig.split(',').map(s => s.trim()).filter(Boolean);
  for (const config of proxyConfigs) {
    if (/^@/.test(config) || /^[\w-]+@http/i.test(config)) continue;
    return config;
  }
  return null;
}

// 正向代理模式下域名解析交由远端代理完成，仅做公网主机名校验并跳过本地 DNS/IP 固定
async function resolveProxyHopTarget(rawUrl, role, forwardProxy) {
  if (forwardProxy) {
    const targetUrl = String(rawUrl || '').trim();
    if (!isPublicHttpUrl(targetUrl)) throw new Error(`${role} is not a public http(s) host: ${rawUrl}`);
    const parsed = new URL(targetUrl);
    return { url: targetUrl, host: parsed.hostname.replace(/^\[|\]$/g, ''), addresses: null };
  }
  return resolvePublicHttpTarget(rawUrl, role, { skipEnvProxy: true });
}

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

  const forwardProxy = detectForwardProxy(process.env.PROXY_URL || '');
  if (forwardProxy) {
    console.log('[Proxy Server] Forward proxy detected');
  }

  let currentTarget;
  try {
    currentTarget = await resolveProxyHopTarget(targetUrl, 'URL', forwardProxy);
  } catch {
    console.log('[Proxy Server] Rejected target URL: not a public http(s) host');
    res.statusCode = 400;
    res.end('Bad Request: URL must point to a public host');
    return;
  }

  console.log('[Proxy Server] Target URL:', maskCredentialParams(targetUrl));

  // 读取请求体（3xx 跟随重定向时按状态码规则重放或丢弃）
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
    if (!forwardAgent && currentTarget.addresses?.length) options.lookup = createPinnedLookup(currentTarget.addresses);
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
      nextTarget = await resolveProxyHopTarget(nextUrl, 'Redirect target', forwardProxy);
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
    if (shouldSwitchRedirectToGet(statusCode, currentMethod)) {
      currentMethod = 'GET';
      currentBody = null;
      currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([key]) =>
        !REDIRECT_DROPPED_BODY_HEADERS.has(key.toLowerCase())));
    }
    currentTarget = nextTarget;
  }
}
