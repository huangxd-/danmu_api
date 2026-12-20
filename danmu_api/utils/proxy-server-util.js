import http from 'node:http';
import https from 'node:https';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { isPublicHttpUrl } from './http-shared-ssrf.js';
import { maskCredentialParams } from './pipeline-trace.js';

// =====================
// 5321 本地代理服务：PROXY_URL 正向代理模式中转，只转发公网 http(s) 目标
// =====================

export function createProxyServer() {
  return http.createServer((req, res) => {
    try {
      handleProxyRequest(req, res);
    } catch (error) {
      console.error('[Proxy Server] Request error:', error);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Proxy Error');
      } else {
        res.destroy();
      }
    }
  });
}

function handleProxyRequest(req, res) {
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
  // 目标仅允许公网 http(s) 地址：调用方为 makeProxyUrl 包装的源 API 地址，拒绝把代理用作内网跳板
  if (!isPublicHttpUrl(targetUrl)) {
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

  const originalUrlObj = new URL(targetUrl);
  let options = {
    hostname: originalUrlObj.hostname,
    port: originalUrlObj.port || (originalUrlObj.protocol === 'https:' ? 443 : 80),
    path: originalUrlObj.pathname + originalUrlObj.search,
    method: req.method,
    headers: { ...req.headers } // 传递原始请求头
  };

  // Host 头必须被移除，以便 protocol.request 根据 options.hostname 设置正确的值
  delete options.headers.host;

  const protocol = originalUrlObj.protocol === 'https:' ? https : http;

  // 处理正向代理逻辑
  if (forwardProxy) {
    // 正向代理模式：使用 HttpsProxyAgent
    console.log('[Proxy Server] Using forward proxy agent');
    options.agent = new HttpsProxyAgent(forwardProxy);
  } else {
    // 直连模式
    console.log('[Proxy Server] No proxy configured, direct connection');
  }

  const proxyReq = protocol.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });

  // 客户端响应连接断开时中断上游；请求体读完也会触发 req.close，不能据此取消 POST。
  res.on('close', () => {
    if (!res.writableEnded) {
      console.log('[Proxy Server] Client disconnected prematurely. Destroying upstream request.');
      proxyReq.destroy();
    }
  });

  proxyReq.on('error', (err) => {
    // 仅忽略客户端主动断开，正常请求的上游错误仍需返回响应。
    if (res.destroyed || req.aborted) {
      // 只有当响应还没结束时，才打印一条 Info 级别的日志，证明熔断成功
      if (!res.writableEnded) {
        console.log('[Proxy Server] Upstream connection closed (expected behavior due to client interrupt).');
      }
      return;
    }

    console.error('Proxy request error:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Proxy Error: ' + err.message);
    }
  });

  req.pipe(proxyReq);
}
