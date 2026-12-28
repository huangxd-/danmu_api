import { globals } from '../configs/globals.js';
import { log, observeProbeHttp } from './log-util.js'
import { AsyncLocalStorage } from 'node:async_hooks';
import https from 'node:https';
import http from 'node:http';
import { extractPageTitle } from './http-shared.js';
import {
  isPublicHttpUrl,
  isPublicIpAddress,
  isIpLiteralHost,
  matchesAnyCidrRule,
  isFakeIpAddress,
  resolveSsrfPolicy,
} from './http-shared-ssrf.js';
export { toLogSourceName, jsonResponse, xmlResponse, binResponse, buildQueryString, sortedQueryString, updateQueryString, getPathname } from './http-shared.js';

// 跨异步生命周期链路的日志上下文追踪器
export const sourceLogContext = new AsyncLocalStorage();

// 单次请求范围内的上游 HTTP 失败记录，用于区分「上游全挂」与「真实零弹幕」
export const httpFailureContext = new AsyncLocalStorage();

export function recordHttpFailure(error) {
  const state = httpFailureContext.getStore();
  if (!state) return;
  state.failures++;
  if (!state.lastError) state.lastError = error;
}

export function recordHttpSuccess() {
  const state = httpFailureContext.getStore();
  if (state) state.hadSuccess = true;
}

// 单次搜索请求内的 HTTP 响应复用缓存: 相同 URL 的重复 GET 直接复用, 借助 AsyncLocalStorage 实现请求级隔离
export const httpCacheContext = new AsyncLocalStorage();

export function runWithHttpCache(fn) {
  return httpCacheContext.run(new Map(), fn);
}

// =====================
// 请求工具方法
// =====================

/**
 * 将外部中断信号链接到内部控制器，并返回内存清理函数
 * @param {AbortSignal} externalSignal 外部传入的信号
 * @param {AbortController} internalController 内部使用的控制器
 * @returns {Function} 监听器清理闭包
 */
function linkSignal(externalSignal, internalController) {
  if (!externalSignal) return () => { };

  if (externalSignal.aborted) {
    internalController.abort();
    return () => { };
  }

  const abortHandler = () => {
    internalController.abort();
  };

  externalSignal.addEventListener('abort', abortHandler, { once: true });

  // 返回注销函数，供请求结束后的 finally 块调用，阻断内存泄漏链
  return () => {
    externalSignal.removeEventListener('abort', abortHandler);
  };
}

const IS_NODE_RUNTIME = globalThis.__FORWARD_WIDGET__ !== true
  && typeof process !== 'undefined'
  && Boolean(process.versions?.node);

// 旧版 Node（<20.19.0，自带 undici 解析响应头时丢弃 Set-Cookie）与 iOS 巨魔（无 WebAssembly、无原生 fetch）改用 node-fetch v3（其 Headers 正常暴露 Set-Cookie）；降级边界与 esm-shim 的 20.19.0 一致，Node >= 20.19.0 仍用原生 fetch。判定仅依赖静态环境、进程内恒定，故模块加载时算一次并缓存。
function detectNodeFetchDowngrade() {
  if (!IS_NODE_RUNTIME) return typeof WebAssembly === 'undefined';
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major < 20 || (major === 20 && minor < 19);
}

const USE_NODE_FETCH = detectNodeFetchDowngrade();
if (USE_NODE_FETCH) {
  // 模块载入时 logLevel 尚未初始化，用 console.log 保证启动提示必现
  console.log("[system] [http] 检测到旧版Node/iOS环境，已全局切换至 node-fetch v3 作为请求实现");
}

// 降级分支共享 keep-alive Agent，复用 TCP/TLS 连接以与原生 undici 连接池达到实际等价（消除重复握手开销）；按协议区分 https/http
const nodeFetchHttpsAgent = USE_NODE_FETCH && IS_NODE_RUNTIME ? new https.Agent({ keepAlive: true, keepAliveMsecs: 1000, maxSockets: 256 }) : null;
const nodeFetchHttpAgent = USE_NODE_FETCH && IS_NODE_RUNTIME ? new http.Agent({ keepAlive: true, keepAliveMsecs: 1000, maxSockets: 256 }) : null;
function nodeFetchAgent(parsedUrl) {
  const protocol = parsedUrl instanceof URL ? parsedUrl.protocol : new URL(parsedUrl).protocol;
  return protocol === 'https:' ? nodeFetchHttpsAgent : nodeFetchHttpAgent;
}

function shouldUseNodeFetch() {
  return USE_NODE_FETCH;
}

// 公网目标逐跳校验：目标须为公网 http(s) 主机（主机字符串 + DNS 全部地址校验，连接固定到已校验 IP），
// 防止公网地址 302 到内网成为 SSRF 跳板
export const MAX_REDIRECT_HOPS = 20;
export const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
// 跨源跳转时移除的凭据请求头（与 fetch 规范一致）
export const CROSS_ORIGIN_REDIRECT_STRIPPED_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);
// 3xx 跟随改写为 GET 时移除的请求体相关请求头
export const REDIRECT_DROPPED_BODY_HEADERS = new Set(['content-type', 'content-length', 'content-language', 'content-location', 'content-encoding', 'transfer-encoding']);

// 3xx 跟随的方法改写：303 的非 GET/HEAD 请求与 301/302 的 POST 请求改为 GET 并丢弃请求体
export function shouldSwitchRedirectToGet(statusCode, method) {
  if (statusCode === 303) return method !== 'GET' && method !== 'HEAD';
  return (statusCode === 301 || statusCode === 302) && method === 'POST';
}

// 运行时缺少 node:dns 接口（或接口未实现）时退化为仅主机校验；其余解析失败一律拒绝
const DNS_RUNTIME_UNAVAILABLE_CODES = new Set(['ERR_NOT_IMPLEMENTED', 'ERR_UNSUPPORTED_OPERATION', 'ERR_INVALID_ARG_TYPE']);

let dnsPromisesPromise = null;
function loadDnsPromises() {
  if (!IS_NODE_RUNTIME) return Promise.resolve(null);
  if (!dnsPromisesPromise) {
    // 计算模块名避免无 Node DNS 接口的打包环境静态解析，导入失败时该运行时退化为纯主机字符串校验
    const dnsModuleName = ['node:dns', 'promises'].join('/');
    dnsPromisesPromise = import(dnsModuleName).then(mod => mod.default || mod).catch(() => null);
  }
  return dnsPromisesPromise;
}

// 已校验公网 IP 按主机登记，供固定连接的 lookup 读取；有界避免长期积累
const PINNED_ADDRESS_LIMIT = 256;
const pinnedAddressesByHost = new Map();
function rememberPinnedAddresses(host, addresses) {
  if (!addresses || addresses.length === 0) return;
  pinnedAddressesByHost.delete(host);
  pinnedAddressesByHost.set(host, addresses);
  while (pinnedAddressesByHost.size > PINNED_ADDRESS_LIMIT) {
    pinnedAddressesByHost.delete(pinnedAddressesByHost.keys().next().value);
  }
}

// 以已校验地址列表生成 lookup 回调：options.all 返回全部记录，否则返回首个地址
export function createPinnedLookup(addresses) {
  const records = addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
  return (hostname, options, callback) => {
    if (options?.all) callback(null, records);
    else callback(null, records[0].address, records[0].family);
  };
}

function pinnedLookup(hostname, options, callback) {
  const addresses = pinnedAddressesByHost.get(hostname);
  if (!addresses || addresses.length === 0) {
    callback(new Error(`No validated public address for host: ${hostname}`));
    return;
  }
  createPinnedLookup(addresses)(hostname, options, callback);
}

const pinnedNodeFetchHttpsAgent = USE_NODE_FETCH && IS_NODE_RUNTIME
  ? new https.Agent({ keepAlive: true, keepAliveMsecs: 1000, maxSockets: 256, lookup: pinnedLookup }) : null;
const pinnedNodeFetchHttpAgent = USE_NODE_FETCH && IS_NODE_RUNTIME
  ? new http.Agent({ keepAlive: true, keepAliveMsecs: 1000, maxSockets: 256, lookup: pinnedLookup }) : null;
function pinnedNodeFetchAgent(parsedUrl) {
  const protocol = parsedUrl instanceof URL ? parsedUrl.protocol : new URL(parsedUrl).protocol;
  return protocol === 'https:' ? pinnedNodeFetchHttpsAgent : pinnedNodeFetchHttpAgent;
}

let publicFetchAgent = null;
let serverlessFetchAgent = null;
let undiciModulePromise = null;
const envProxyAgents = new Map();
const ENV_PROXY_AGENT_LIMIT = 8;

function loadUndici() {
  if (!undiciModulePromise) {
    const undiciName = ['und', 'ici'].join('');
    undiciModulePromise = import(undiciName)
      .then(mod => mod.default || mod)
      .catch(() => null);
  }
  return undiciModulePromise;
}

async function getPublicFetchAgent(ephemeralContainer = false) {
  const mod = await loadUndici();
  const AgentCtor = mod?.Agent || null;
  if (!AgentCtor) return null;
  if (ephemeralContainer) {
    if (!serverlessFetchAgent) {
      serverlessFetchAgent = new AgentCtor({
        connect: { lookup: pinnedLookup },
        keepAliveTimeout: 4000,
        keepAliveMaxTimeout: 10000,
      });
    }
    return serverlessFetchAgent;
  }
  if (!publicFetchAgent) publicFetchAgent = new AgentCtor({ connect: { lookup: pinnedLookup } });
  return publicFetchAgent;
}

async function getEnvProxyAgent(proxyUrl) {
  if (!proxyUrl) return null;
  if (envProxyAgents.has(proxyUrl)) return envProxyAgents.get(proxyUrl);
  const mod = await loadUndici();
  const ProxyAgentCtor = mod?.ProxyAgent || null;
  if (!ProxyAgentCtor) return null;
  const agent = new ProxyAgentCtor(proxyUrl);
  envProxyAgents.set(proxyUrl, agent);
  while (envProxyAgents.size > ENV_PROXY_AGENT_LIMIT) {
    envProxyAgents.delete(envProxyAgents.keys().next().value);
  }
  return agent;
}

function getRuntimeEnv() {
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : {};
  const cfgEnv = globals.env && typeof globals.env === 'object' ? globals.env : null;
  return cfgEnv ? { ...procEnv, ...cfgEnv } : procEnv;
}

function matchesNoProxy(parsedUrl, noProxyRaw) {
  if (!noProxyRaw) return false;
  const host = parsedUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
  for (const rawEntry of String(noProxyRaw).split(',')) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    const colonIdx = entry.lastIndexOf(':');
    const hasPort = colonIdx > 0 && !entry.includes(']') && /^\d+$/.test(entry.slice(colonIdx + 1));
    const ruleHost = (hasPort ? entry.slice(0, colonIdx) : entry).replace(/^\./, '');
    const rulePort = hasPort ? entry.slice(colonIdx + 1) : '';
    if (rulePort && rulePort !== port) continue;
    if (host === ruleHost || host.endsWith(`.${ruleHost}`)) return true;
  }
  return false;
}

export function resolveEnvProxyUrl(targetUrl, env = getRuntimeEnv()) {
  if (!IS_NODE_RUNTIME || !env) return null;
  const optIn = String(env.NODE_USE_ENV_PROXY || '').trim().toLowerCase();
  if (optIn !== '1' && optIn !== 'true') return null;
  let parsed;
  try {
    parsed = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  } catch {
    return null;
  }
  if (matchesNoProxy(parsed, env.NO_PROXY || env.no_proxy)) return null;
  const candidate = parsed.protocol === 'https:'
    ? (env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || '')
    : (env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '');
  const trimmed = String(candidate).trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function getActiveSsrfPolicy(overrides = {}) {
  const env = overrides.env ?? getRuntimeEnv();
  const deployPlatform = overrides.deployPlatform ?? globals.deployPlatform ?? '';
  const mode = overrides.mode ?? globals.ssrfCheckMode ?? env.SSRF_CHECK_MODE ?? 'auto';
  const hasExplicitCidrs = overrides.allowCidrsRaw !== undefined || overrides.allowCidrsParsed !== undefined;
  const allowCidrsParsed = hasExplicitCidrs
    ? overrides.allowCidrsParsed
    : (globals.ssrfAllowCidrs || null);
  const allowCidrsRaw = overrides.allowCidrsRaw ?? (allowCidrsParsed ? '' : (env.SSRF_ALLOW_CIDRS || ''));
  return resolveSsrfPolicy({ mode, allowCidrsRaw, allowCidrsParsed, deployPlatform, env });
}

export async function resolvePublicHttpTarget(rawUrl, role = 'URL', options = {}) {
  const targetUrl = String(rawUrl || '').trim();
  if (!isPublicHttpUrl(targetUrl)) throw new Error(`${role} is not a public http(s) host: ${rawUrl}`);
  const parsed = new URL(targetUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const policy = options.policy || getActiveSsrfPolicy(options);
  const envProxyUrl = options.skipEnvProxy ? null : resolveEnvProxyUrl(parsed, options.env);
  if (envProxyUrl) {
    return {
      url: targetUrl,
      host,
      addresses: null,
      viaEnvProxy: true,
      envProxyUrl,
      ephemeralContainer: policy.profile.ephemeralContainer,
    };
  }
  if (isIpLiteralHost(host) || !policy.checkDns) {
    return {
      url: targetUrl,
      host,
      addresses: null,
      ephemeralContainer: policy.profile.ephemeralContainer,
    };
  }
  const dnsPromises = await loadDnsPromises();
  if (!dnsPromises || typeof dnsPromises.lookup !== 'function') {
    return {
      url: targetUrl,
      host,
      addresses: null,
      ephemeralContainer: policy.profile.ephemeralContainer,
    };
  }
  let records;
  try {
    records = await dnsPromises.lookup(host, { all: true, verbatim: true });
  } catch (error) {
    const code = error?.code;
    if (!code || DNS_RUNTIME_UNAVAILABLE_CODES.has(code)) {
      return {
        url: targetUrl,
        host,
        addresses: null,
        ephemeralContainer: policy.profile.ephemeralContainer,
      };
    }
    throw new Error(`${role} DNS resolution failed: ${host}`);
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`${role} DNS resolution returned no address: ${host}`);
  }
  const addresses = records.map(record => record?.address).filter(Boolean);
  if (addresses.length === 0) {
    throw new Error(`${role} resolves to a non-public address: ${host}`);
  }
  const blocked = [];
  let matchedAllowedCidr = false;
  for (const address of addresses) {
    if (isPublicIpAddress(address)) continue;
    if (matchesAnyCidrRule(address, policy.allowCidrs)) {
      matchedAllowedCidr = true;
      continue;
    }
    blocked.push(address);
  }
  if (blocked.length > 0) {
    const currentSource = sourceLogContext.getStore() || 'system';
    const hasFakeIp = blocked.some(addr => isFakeIpAddress(addr));
    const hint = hasFakeIp
      ? `（疑似透明代理 FakeIP，当前平台=${policy.profile.platform}、模式=${policy.mode}；如需放行可配置 SSRF_ALLOW_CIDRS 或 SSRF_CHECK_MODE=host-only）`
      : `（当前平台=${policy.profile.platform}、模式=${policy.mode}）`;
    log('warn', `[${currentSource}] [ssrf] ${role} ${host} 解析到非公网地址 [${blocked.join(', ')}]${hint}`);
    throw new Error(`${role} resolves to a non-public address: ${host}`);
  }
  // 命中允许网段（如透明代理 FakeIP）时跳过 IP 固定，避免 FakeIP 池回收导致连错目标
  return {
    url: targetUrl,
    host,
    addresses: matchedAllowedCidr ? null : addresses,
    ephemeralContainer: policy.profile.ephemeralContainer,
  };
}

// 丢弃重定向响应体：Web 流 cancel、node-fetch 流 resume，避免完整缓冲响应体占用内存
async function discardResponseBody(response) {
  const body = response?.body;
  if (!body) return;
  try {
    if (typeof body.cancel === 'function') await body.cancel();
    else if (typeof body.resume === 'function') body.resume();
  } catch { /* 响应体已关闭或不可取消时忽略 */ }
}

// 按运行时选择实现发送单次请求；目标有已校验地址时把实际连接固定到该 IP
async function sendPinnedRequest(target, init) {
  if (target.viaEnvProxy && target.envProxyUrl) {
    if (shouldUseNodeFetch()) {
      const [{ default: nodeFetch }, { HttpsProxyAgent }] = await Promise.all([
        import('node-fetch'),
        import('https-proxy-agent'),
      ]);
      return nodeFetch(target.url, { ...init, agent: new HttpsProxyAgent(target.envProxyUrl) });
    }
    const dispatcher = await getEnvProxyAgent(target.envProxyUrl);
    if (dispatcher) return fetch(target.url, { ...init, dispatcher });
    return fetch(target.url, init);
  }
  const addresses = target.addresses?.length ? target.addresses : null;
  if (addresses) rememberPinnedAddresses(target.host, addresses);
  if (shouldUseNodeFetch()) {
    const nodeFetch = (await import('node-fetch')).default;
    return nodeFetch(target.url, { ...init, agent: addresses ? pinnedNodeFetchAgent : nodeFetchAgent });
  }
  if (addresses) {
    const dispatcher = await getPublicFetchAgent(Boolean(target.ephemeralContainer));
    if (dispatcher) return fetch(target.url, { ...init, dispatcher });
  }
  return fetch(target.url, init);
}

async function sendRequestRaw(url, init) {
  if (shouldUseNodeFetch()) {
    const nodeFetch = (await import('node-fetch')).default;
    return nodeFetch(url, { ...init, agent: nodeFetchAgent });
  }
  return fetch(url, init);
}

// 面向公网 http(s) 目标的安全请求：每跳解析 DNS 校验全部地址并固定连接 IP，逐跳处理 3xx
async function fetchPublicTarget({ url, method, headers, body, signal, followRedirects = true }) {
  let currentUrl = url;
  let currentMethod = method;
  let currentHeaders = { ...headers };
  let currentBody = body;
  for (let hop = 0; ; hop++) {
    const target = await resolvePublicHttpTarget(currentUrl, hop === 0 ? 'URL' : 'Redirect target');
    const requestInit = {
      method: currentMethod,
      headers: currentHeaders,
      signal,
      redirect: 'manual',
    };
    if (currentBody !== undefined && currentBody !== null) requestInit.body = currentBody;
    const response = await sendPinnedRequest(target, requestInit);
    if (!followRedirects || !REDIRECT_STATUS_CODES.has(response.status)) return response;
    const location = response.headers?.get?.('location');
    if (!location) return response;
    let nextUrl;
    try { nextUrl = new URL(location, currentUrl).toString(); } catch { return response; }
    if (hop >= MAX_REDIRECT_HOPS) {
      await discardResponseBody(response);
      throw new Error(`Too many redirects: ${currentUrl}`);
    }
    if (!isPublicHttpUrl(nextUrl)) {
      await discardResponseBody(response);
      throw new Error(`Redirect target is not a public http(s) host: ${nextUrl}`);
    }
    await discardResponseBody(response);
    if (new URL(nextUrl).origin !== new URL(currentUrl).origin) {
      currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([key]) =>
        !CROSS_ORIGIN_REDIRECT_STRIPPED_HEADERS.has(key.toLowerCase())));
    }
    if (shouldSwitchRedirectToGet(response.status, currentMethod)) {
      currentMethod = 'GET';
      currentBody = undefined;
      currentHeaders = Object.fromEntries(Object.entries(currentHeaders).filter(([key]) =>
        !REDIRECT_DROPPED_BODY_HEADERS.has(key.toLowerCase())));
    }
    currentUrl = nextUrl;
  }
}

export async function httpGet(url, options = {}) {
  return observeProbeHttp(() => httpGetBody(url, options));
}

async function httpGetBody(url, options = {}) {
  // 单次搜索请求内 HTTP 响应复用: 若当前请求上下文已激活复用缓存且本 URL 已缓存, 直接返回克隆结果, 跳过重复网络请求
  const requestHttpCache = httpCacheContext.getStore();
  // 重试调用传入 bypassCache 时跳过复用，避免复用首次已缓存的失败响应而令重试被静默吞掉
  const bypassCache = options.bypassCache === true;
  if (requestHttpCache && !bypassCache && requestHttpCache.has(url)) {
    const cached = requestHttpCache.get(url);
    log("info", `[${sourceLogContext.getStore() || 'system'}] [请求复用] 复用请求内已缓存的 HTTP 响应, 跳过重复请求: ${url}`);
    return { data: structuredClone(cached.data), status: cached.status, headers: { ...cached.headers } };
  }

  // 从 options 中获取重试次数，默认为 0
  const maxRetries = parseInt(options.retries || '0', 10) || 0;
  // GET 与 POST 行为保持一致：默认跟随重定向，allow_redirects 为 false 时禁止（用于截获 302 Location）
  const allow_redirects = options.allow_redirects !== false;
  // 提取允许放行的特定状态码白名单
  const validStatusCodes = Array.isArray(options.validStatusCodes) ? options.validStatusCodes : [];
  let lastError;

  // 执行请求，包含重试逻辑
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    // 获取当前异步生命周期的源标识
    const currentSource = sourceLogContext.getStore() || "system";

    if (attempt > 0) {
      log("info", `[${currentSource}] [请求模拟] 第 ${attempt} 次重试: ${url}`);
      // 针对网络层物理阻断（如 ETIMEDOUT, ECONNRESET, AbortError）取消长退避，实现快速重试
      // 常规服务端报错（如 502, 429）保持指数退避逻辑
      if (lastError && (lastError.cause?.code === 'ETIMEDOUT' || lastError.cause?.code === 'ECONNRESET' || lastError.name === 'AbortError')) {
        await new Promise(resolve => setTimeout(resolve, 100));
      } else {
        await new Promise(resolve => setTimeout(resolve, Math.min(1000 * Math.pow(2, attempt - 1), 5000)));
      }
    } else {
      log("info", `[${currentSource}] [请求模拟] HTTP GET: ${url}`);
    }

    // 设置超时时间（默认5秒）
    const timeout = parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // 链接外部中断信号并获取清理函数
    const cleanupSignal = linkSignal(options.signal, controller);

    try {
      // 公网目标统一校验并固定连接（含 DNS/IP）；禁止重定向时仍校验首个目标；内网/自建服务地址保持原行为
      const publicTarget = isPublicHttpUrl(url);
      const response = publicTarget
        ? await fetchPublicTarget({
          url, method: 'GET', headers: { ...options.headers }, signal: controller.signal, followRedirects: allow_redirects,
        })
        : await sendRequestRaw(url, {
          method: 'GET',
          headers: { ...options.headers },
          signal: controller.signal,
          redirect: allow_redirects ? 'follow' : 'manual',
        });

      clearTimeout(timeoutId);

      // 非 2xx 且不在白名单内的状态码抛出异常
      if (!response.ok && !validStatusCodes.includes(response.status)) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      let data;

      if (options.base64Data) {
        log("info", "[system] [http] base64模式");

        // 先拿二进制
        const arrayBuffer = await response.arrayBuffer();
        const uint8Array = new Uint8Array(arrayBuffer);

        // 转换为 Base64
        let binary = '';
        const chunkSize = 0x8000; // 分块防止大文件卡死
        for (let i = 0; i < uint8Array.length; i += chunkSize) {
          let chunk = uint8Array.subarray(i, i + chunkSize);
          binary += String.fromCharCode.apply(null, chunk);
        }
        data = btoa(binary); // 得到 base64 字符串

      } else if (options.zlibMode) {
        log("info", "[system] [http] zlib模式")

        // 获取 ArrayBuffer
        const arrayBuffer = await response.arrayBuffer();

        // 兼容iOS巨魔环境：检查DecompressionStream是否可用
        let decodedData;
        if (typeof DecompressionStream !== 'undefined') {
          // 现代浏览器环境
          const decompressionStream = new DecompressionStream("deflate");
          const decompressedStream = new Response(
            new Blob([arrayBuffer]).stream().pipeThrough(decompressionStream)
          );
          try {
            decodedData = await decompressedStream.text();
          } catch (e) {
            log("error", `[${currentSource}] [请求模拟] 解压缩失败`, e);
            throw e;
          }
        } else {
          // iOS巨魔环境降级处理：使用pako库
          log("info", "[system] [http] iOS环境降级使用pako解压");
          try {
            // 动态导入pako库
            const pako = await import('pako');
            // 解压数据
            const inflateResult = pako.inflate(new Uint8Array(arrayBuffer));
            // 转换为字符串
            decodedData = new TextDecoder('utf-8').decode(inflateResult);
          } catch (e) {
            log("error", `[${currentSource}] [请求模拟] pako解压缩失败`, e);
            throw e;
          }
        }

        data = decodedData; // 更新解压后的数据
      } else {
        // 个别旧站点（如搜狐 videolist）仍返回 GBK；调用方可显式指定编码。
        if (options.encoding) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          let encoding = options.encoding;
          if (encoding === 'auto') {
            const contentType = response.headers.get('content-type') || '';
            encoding = /charset\s*=\s*(gbk|gb2312|big5)/i.exec(contentType)?.[1] || 'utf-8';
          }
          data = new TextDecoder(encoding).decode(bytes);
        } else {
          data = await response.text();
        }
      }

      let parsedData;
      if (options.rawData) {
        parsedData = data;
      } else {
        try {
          parsedData = JSON.parse(data);  // 尝试将文本解析为 JSON
        } catch (e) {
          parsedData = data;  // 如果解析失败，保留原始文本
        }
      }

      // 获取所有 headers，但特别处理 set-cookie
      const headers = {};
      let setCookieValues = [];

      // 遍历 headers 条目
      for (const [key, value] of response.headers.entries()) {
        if (key.toLowerCase() === 'set-cookie') {
          setCookieValues.push(value);
        } else {
          headers[key] = value;
        }
      }

      // 如果存在 set-cookie 头，将其合并为分号分隔的字符串
      if (setCookieValues.length > 0) {
        headers['set-cookie'] = setCookieValues.join(';');
      }

      // 请求成功，返回结果
      if (attempt > 0) {
        log("info", `[${currentSource}] [请求模拟] 重试成功`);
      }

      // 将本次响应记入请求内复用缓存, 供同请求内相同 URL 的后续请求直接复用
      if (requestHttpCache && !bypassCache) {
        requestHttpCache.set(url, { data: structuredClone(parsedData), status: response.status, headers });
      }

      // 模拟 iOS 环境：返回 { data: ... } 结构
      recordHttpSuccess();
      return {
        data: parsedData,
        status: response.status,
        headers: headers
      };

    } catch (error) {
      clearTimeout(timeoutId);
      lastError = error;
      const currentSource = sourceLogContext.getStore() || "system";

      // 如果是外部信号导致的中断，停止重试并直接抛出
      if (options.signal?.aborted) {
        throw error;
      }

      // 检查是否是超时错误
      if (error.name === 'AbortError') {
        log("error", `[${currentSource}] [请求模拟] 请求超时:`, error.message);
        log("error", '详细诊断:');
        log("error", '- URL:', url);
        log("error", '- 超时时间:', `${timeout}ms`);
        log("error", `- 当前尝试: ${attempt + 1}/${maxRetries + 1}`);
      } else {
        log("error", `[${currentSource}] [请求模拟] 请求失败:`, error.message);
        log("error", '详细诊断:');
        log("error", '- URL:', url);
        log("error", '- 错误类型:', error.name);
        log("error", '- 消息:', error.message);
        log("error", `- 当前尝试: ${attempt + 1}/${maxRetries + 1}`);
        if (error.cause) {
          log("error", '- 码:', error.cause.code);
          log("error", '- 原因:', error.cause.message);
        }
      }

      // 如果还有重试机会，继续循环；否则在循环结束后抛出错误
      if (attempt < maxRetries) {
        log("info", `[${currentSource}] [请求模拟] 准备重试...`);
        continue;
      }
    } finally {
      // 请求生命周期结束，释放监听器内存引用
      cleanupSignal();
    }
  }

  // 所有重试都失败，抛出最后一个错误
  const finalSource = sourceLogContext.getStore() || "system";
  log("error", `[${finalSource}] [请求模拟] 所有重试均失败 (${maxRetries + 1} 次尝试)`);
  recordHttpFailure(lastError);
  throw lastError;
}

export async function httpPost(url, body, options = {}) {
  return observeProbeHttp(() => httpPostBody(url, body, options));
}

async function httpPostBody(url, body, options = {}) {
  // 从 options 中获取重试次数，默认为 0
  const maxRetries = parseInt(options.retries || '0', 10) || 0;
  const validStatusCodes = Array.isArray(options.validStatusCodes) ? options.validStatusCodes : [];
  // 含凭据的请求不记录原始 URL、响应体或底层网络错误。
  const logUrl = options.sensitive ? '[redacted]' : url;
  let lastError;

  // 执行请求，包含重试逻辑
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const currentSource = sourceLogContext.getStore() || "system";

    if (attempt > 0) {
      log("info", `[${currentSource}] [请求模拟] 第 ${attempt} 次重试: ${logUrl}`);
      // 针对网络层物理阻断（如 ETIMEDOUT, ECONNRESET, AbortError）取消长退避，实现快速重试
      // 常规服务端报错（如 502, 429）保持指数退避逻辑
      if (lastError && (lastError.cause?.code === 'ETIMEDOUT' || lastError.cause?.code === 'ECONNRESET' || lastError.name === 'AbortError')) {
        await new Promise(resolve => setTimeout(resolve, 100));
      } else {
        await new Promise(resolve => setTimeout(resolve, Math.min(1000 * Math.pow(2, attempt - 1), 5000)));
      }
    } else {
      log("info", `[${currentSource}] [请求模拟] HTTP POST: ${logUrl}`);
    }

    // 设置超时时间（默认5秒）
    const timeout = parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    // 链接外部中断信号并获取清理函数
    const cleanupSignal = linkSignal(options.signal, controller);

    // 处理请求头、body 和其他参数
    const { headers = {}, params, allow_redirects = true } = options;

    let responseStatus;
    try {
      // 公网目标统一校验并固定连接（含 DNS/IP，覆盖 POST 重定向与 307/308 body 保留）；禁止重定向时仍校验首个目标；内网/自建服务地址保持原行为
      const publicTarget = isPublicHttpUrl(url);
      const response = publicTarget
        ? await fetchPublicTarget({
          url, method: 'POST', headers: { ...headers }, body, signal: controller.signal, followRedirects: allow_redirects,
        })
        : await sendRequestRaw(url, {
          method: 'POST',
          headers: { ...headers },
          body,
          signal: controller.signal,
          redirect: allow_redirects ? 'follow' : 'manual',
        });

      responseStatus = response.status;
      let parsedData;
      if (options.base64Data) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        parsedData = btoa(binary);
      } else {
        const data = await response.text();

        if (!response.ok && !validStatusCodes.includes(response.status)) {
          if (!options.sensitive) log("error", `[${currentSource}] [请求模拟] response data: `, data);
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        try {
          parsedData = JSON.parse(data);  // 尝试将文本解析为 JSON
        } catch (e) {
          parsedData = data;  // 如果解析失败，保留原始文本
        }
      }

      clearTimeout(timeoutId);

      if (!response.ok && !validStatusCodes.includes(response.status)) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      // 请求成功，返回结果
      if (attempt > 0) {
        log("info", `[${currentSource}] [请求模拟] 重试成功`);
      }

      // 模拟 iOS 环境：返回 { data: ... } 结构
      recordHttpSuccess();
      return {
        data: parsedData,
        status: response.status,
        headers: Object.fromEntries(response.headers.entries())
      };

    } catch (error) {
      clearTimeout(timeoutId);
      if (options.sensitive) {
        const message = error.name === 'AbortError' ? '请求超时或已取消' : '请求失败，请检查服务地址和网络';
        lastError = new Error(responseStatus >= 300 ? `HTTP ${responseStatus}` : message);
        continue;
      }
      lastError = error;
      const currentSource = sourceLogContext.getStore() || "system";

      // 如果是外部信号导致的中断，停止重试并直接抛出
      if (options.signal?.aborted) {
        throw error;
      }

      // 检查是否是超时错误
      if (error.name === 'AbortError') {
        log("error", `[${currentSource}] [请求模拟] 请求超时:`, error.message);
        log("error", '详细诊断:');
        log("error", '- URL:', url);
        log("error", '- 超时时间:', `${timeout}ms`);
        log("error", `- 当前尝试: ${attempt + 1}/${maxRetries + 1}`);
      } else {
        log("error", `[${currentSource}] [请求模拟] 请求失败:`, error.message);
        log("error", '详细诊断:');
        log("error", '- URL:', url);
        log("error", '- 错误类型:', error.name);
        log("error", '- 消息:', error.message);
        log("error", `- 当前尝试: ${attempt + 1}/${maxRetries + 1}`);
        if (error.cause) {
          log("error", '- 码:', error.cause.code);
          log("error", '- 原因:', error.cause.message);
        }
      }

      // 如果还有重试机会，继续循环；否则在循环结束后抛出错误
      if (attempt < maxRetries) {
        log("info", `[${currentSource}] [请求模拟] 准备重试...`);
        continue;
      }
    } finally {
      // 请求生命周期结束，释放监听器内存引用
      cleanupSignal();
    }
  }

  // 所有重试都失败，抛出最后一个错误
  const finalSource = sourceLogContext.getStore() || "system";
  log("error", `[${finalSource}] [请求模拟] 所有重试均失败 (${maxRetries + 1} 次尝试)`);
  recordHttpFailure(lastError);
  throw lastError;
}

/**
 * 通用 HTTP 请求函数（模拟环境返回结构）
 * @param {string} method - HTTP 方法
 * @param {string} url - 请求地址
 * @param {any} [body] - 请求体（可选）
 * @param {object} [options] - 选项
 * @param {object} [options.headers] - 请求头
 * @param {object} [options.params] - 查询参数（暂未实现）
 * @param {boolean} [options.allow_redirects=true] - 是否允许重定向（与 GET/POST 行为一致，false 时禁止以截获 3xx Location）
 * @returns {Promise<{data: any, status: number, headers: Record<string, string>}>}
 */
async function httpRequestMethod(method, url, body, options = {}) {
  return observeProbeHttp(() => httpRequestMethodBody(method, url, body, options));
}

async function httpRequestMethodBody(method, url, body, options = {}) {
  const currentSource = sourceLogContext.getStore() || "system";
  log("info", `[${currentSource}] [请求模拟] HTTP ${method}: ${url}`);

  const { headers = {}, allow_redirects = true } = options;
  const validStatusCodes = Array.isArray(options.validStatusCodes) ? options.validStatusCodes : [];

  const fetchOptions = {
    method,
    headers: { ...headers },
  };

  // 与 GET/POST 行为一致：默认跟随重定向，allow_redirects 为 false 时禁止（用于截获 3xx Location）
  fetchOptions.redirect = allow_redirects ? 'follow' : 'manual';

  // 只有在 body 存在时才设置（DELETE 通常无 body）
  if (body !== undefined && body !== null) {
    fetchOptions.body = body;
  }

  if (options.body !== undefined && options.body !== null) {
    fetchOptions.body = options.body;
  }

  // 如果传递了 signal，直接透传给 fetch
  if (options.signal) {
    fetchOptions.signal = options.signal;
  }

  try {
    // 兼容iOS巨魔或旧版Node：使用node-fetch替代内置fetch
    let response;
    if (shouldUseNodeFetch()) {
      const fetch = (await import('node-fetch')).default;
      response = await fetch(url, { ...fetchOptions, agent: nodeFetchAgent });
    } else {
      response = await fetch(url, fetchOptions);
    }
    const textData = await response.text();

    if (!response.ok && !validStatusCodes.includes(response.status)) {
      log("error", `[${currentSource}] [请求模拟] response data: `, textData);
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    let parsedData;
    try {
      parsedData = JSON.parse(textData);
    } catch (e) {
      parsedData = textData;
    }

    recordHttpSuccess();
    return {
      data: parsedData,
      status: response.status,
      headers: Object.fromEntries(response.headers.entries())
    };
  } catch (error) {
    const currentSource = sourceLogContext.getStore() || "system";
    recordHttpFailure(error);
    log("error", `[${currentSource}] [请求模拟] 请求失败:`, error.message);
    log("error", '详细诊断:');
    log("error", '- URL:', url);
    log("error", '- 错误类型:', error.name);
    log("error", '- 消息:', error.message);
    if (error.cause) {
      log("error", '- 码:', error.cause?.code);
      log("error", '- 原因:', error.cause?.message);
    }
    throw error;
  }
}

export async function httpPatch(url, body, options = {}) {
  return httpRequestMethod('PATCH', url, body, options);
}

export async function httpPut(url, body, options = {}) {
  return httpRequestMethod('PUT', url, body, options);
}

export async function httpDelete(url, options = {}) {
  return httpRequestMethod('DELETE', url, undefined, options); // DELETE 不传 body
}

export async function getPageTitle(url) {
  try {
    // 使用 httpGet 获取网页内容
    const response = await httpGet(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15'
      }
    });

    return extractPageTitle(response.data, url);

  } catch (error) {
    const currentSource = sourceLogContext.getStore() || "system";
    log("error", `[${currentSource}] 获取标题失败: ${error.message}`);
    return url;
  }
}

/**
 * 流式 GET 请求,支持前置数据缓冲嗅探与熔断
 * @param {string} url 请求地址
 * @param {object} options 配置项
 * @param {number} [options.sniffLimit=32768] 最大嗅探长度(字节)，默认32KB
 * @param {object} [options.headers] 请求头
 * @param {function(string): boolean} checkCallback 数据检查回调,返回 false 则中断下载
 * @returns {Promise<any>} 返回 JSON 数据或 null (被中断时)
 */
export async function httpGetWithStreamCheck(url, options = {}, checkCallback) {
  return observeProbeHttp(() => httpGetWithStreamCheckBody(url, options, checkCallback));
}

async function httpGetWithStreamCheckBody(url, options, checkCallback) {
  const { headers = {}, sniffLimit } = options;
  // 默认限制为 32KB
  const SNIFF_LIMIT = parseInt(sniffLimit || '32768', 10) || 32768;
  const timeout = parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  // 链接外部中断信号并获取清理函数
  const cleanupSignal = linkSignal(options.signal, controller);

  try {
    const currentSource = sourceLogContext.getStore() || "system";
    log("info", `[${currentSource}] [流式请求] HTTP GET: ${url}`);

    // 公网目标复用统一校验与固定连接路径；内网/自建服务地址保持原跟随行为
    const response = isPublicHttpUrl(url)
      ? await fetchPublicTarget({ url, method: 'GET', headers, signal: controller.signal })
      : await sendRequestRaw(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        redirect: 'follow',
      });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const reader = response.body.getReader ? response.body.getReader() : null;

    // 环境兼容性回退
    if (!reader) {
      const currentSource = sourceLogContext.getStore() || "system";
      log("warn", `[${currentSource}] [流式请求] 环境不支持流式读取,回退到普通请求`);
      const text = await response.text();
      clearTimeout(timeoutId);
      if (checkCallback && !checkCallback(text.slice(0, SNIFF_LIMIT))) {
        log("info", `[${currentSource}] [流式请求] 检测到无效数据(回退模式),丢弃结果`);
        return null;
      }
      recordHttpSuccess();
      try { return JSON.parse(text); } catch { return text; }
    }

    let receivedLength = 0;
    let chunks = [];
    let isAborted = false;

    // 缓冲状态
    let checkBuffer = "";
    let stopChecking = false; // 标记是否停止检查

    // 流式读取循环
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;

      // 先累加长度
      receivedLength += value.length;

      // 1. 数据嗅探逻辑 (仅在前 SNIFF_LIMIT 范围内执行)
      if (!stopChecking && checkCallback) {
        // 累积文本
        const chunkText = new TextDecoder("utf-8").decode(value, { stream: true });
        checkBuffer += chunkText;

        // 执行回调检查
        if (!checkCallback(checkBuffer)) {
          const currentSource = sourceLogContext.getStore() || "system";
          log("info", `[${currentSource}] [流式请求] 嗅探到无效特征(已读${receivedLength}字节),立即熔断`);
          controller.abort();
          isAborted = true;
          break;
        }

        // 如果缓冲区超过限制
        if (receivedLength > SNIFF_LIMIT) {
          stopChecking = true;
          checkBuffer = null; // 释放缓冲区内存
        }
      }

      chunks.push(value);
    }

    clearTimeout(timeoutId);

    if (isAborted) return null; // 被中断,返回空

    // 2. 拼接完整数据
    let chunksAll = new Uint8Array(receivedLength);
    let position = 0;
    for (let chunk of chunks) {
      chunksAll.set(chunk, position);
      position += chunk.length;
    }

    const resultText = new TextDecoder("utf-8").decode(chunksAll);
    recordHttpSuccess();
    try { return JSON.parse(resultText); } catch { return resultText; }

  } catch (error) {
    const currentSource = sourceLogContext.getStore() || "system";
    clearTimeout(timeoutId);
    if (!options.signal?.aborted) recordHttpFailure(error);
    if (error.name === 'AbortError') {
      return null;
    }
    log("error", `[${currentSource}] [流式请求] 失败: ${error.message}`);
    return null;
  } finally {
    // 流式请求执行完毕或被熔断拦截，释放监听器内存引用
    cleanupSignal();
  }
}

// SSRF 防护实现独立于请求工具（Forward 构建的 http-util 镜像无法复用本文件的 Node 依赖），两边共用同一份
export { isHttpUrl, isPublicHttpUrl } from './http-shared-ssrf.js';
