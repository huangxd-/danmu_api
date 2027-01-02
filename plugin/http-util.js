// 插件共用层（Loon/Shadowrocket/Quantumult X）http-util：构建时替换 danmu_api/utils/http-util.js。
// worker/各源实际 import 的导出与原实现同名同义，底层改走宿主 $httpClient；
// 仅服务端代理/测试用的导出（重定向常量、createPinnedLookup 等）不保留。
//
// 与服务端实现的差异（降级，均在此注明）：
// - 无 DNS 解析与连接固定，SSRF 只做主机字符串校验（isPublicHttpUrl），
//   不做 DNS/IP 校验；Loon 本身即代理，单用户插件场景可接受。
// - allow_redirects=false：优先传 Loon 的 "auto-redirect": false；
//   若宿主不支持该选项，302 会被自动跟随，截 Location 的源（youku/bilibili/
//   nipaplay）可能降级——真机待验证，见 README Loon 节。
// - encoding（如 sohu 的 gbk）：$httpClient 只回已解码字符串，无法按 GBK 还原，
//   忽略 encoding 直接用宿主解码结果（标题可能出现替换字符，与 danmu-lite 一致）。
// - zlibMode：当前无调用方；宿主已自动解 gzip/deflate/br 时 data 即明文，
//   原始 zlib 字节无纯 JS inflate 可用，按原文返回。
// - signal：$httpClient 无取消能力，signal 只能让等待方提前放弃（Promise.race），
//   底层请求仍会跑完；超时同理靠宿主 timeout + race 双保险。
// - 代理 env（PROXY_URL 等）：Loon 规则/节点决定出口，本层不处理。
import { globals } from '../danmu_api/configs/globals.js';
import { log, observeProbeHttp } from '../danmu_api/utils/log-util.js';
import { extractPageTitle } from '../danmu_api/utils/http-shared.js';
import { isPublicHttpUrl, resolveSsrfPolicy } from '../danmu_api/utils/http-shared-ssrf.js';
export { toLogSourceName, jsonResponse, xmlResponse, binResponse, buildQueryString, sortedQueryString, updateQueryString, getPathname } from '../danmu_api/utils/http-shared.js';
export { isHttpUrl, isPublicHttpUrl } from '../danmu_api/utils/http-shared-ssrf.js';

import { AsyncLocalStorage } from './stubs.js';
import { PLATFORM, PLATFORM_NAME, IS_QUANTUMULTX, IS_SHADOWROCKET } from './platform.js';
import { capTimeoutToBudget, budgetRemainingMs, sanitizeUrlForLog } from './budget.js';
export { AsyncLocalStorage };

export const sourceLogContext = new AsyncLocalStorage();
export const httpFailureContext = new AsyncLocalStorage();
export const httpCacheContext = new AsyncLocalStorage();

function recordHttpFailure(error) {
  const state = httpFailureContext.getStore();
  if (!state) return;
  state.failures++;
  if (!state.lastError) state.lastError = error;
}

function recordHttpSuccess() {
  const state = httpFailureContext.getStore();
  if (state) state.hadSuccess = true;
}

export function runWithHttpCache(fn) {
  return httpCacheContext.run(new Map(), fn);
}

function getRuntimeEnv() {
  const procEnv = typeof process !== 'undefined' && process.env ? process.env : {};
  const cfgEnv = globals.env && typeof globals.env === 'object' ? globals.env : null;
  return cfgEnv ? { ...procEnv, ...cfgEnv } : procEnv;
}

function getActiveSsrfPolicy(overrides = {}) {
  const env = overrides.env ?? getRuntimeEnv();
  const deployPlatform = overrides.deployPlatform ?? globals.deployPlatform ?? PLATFORM;
  const mode = overrides.mode ?? globals.ssrfCheckMode ?? env.SSRF_CHECK_MODE ?? 'auto';
  const hasExplicitCidrs = overrides.allowCidrsRaw !== undefined || overrides.allowCidrsParsed !== undefined;
  const allowCidrsParsed = hasExplicitCidrs ? overrides.allowCidrsParsed : (globals.ssrfAllowCidrs || null);
  const allowCidrsRaw = overrides.allowCidrsRaw ?? (allowCidrsParsed ? '' : (env.SSRF_ALLOW_CIDRS || ''));
  return resolveSsrfPolicy({ mode, allowCidrsRaw, allowCidrsParsed, deployPlatform, env });
}

// 无 DNS 校验：只做主机字符串公网校验，addresses 恒为 null。
export async function resolvePublicHttpTarget(rawUrl, role = 'URL', options = {}) {
  const targetUrl = String(rawUrl || '').trim();
  if (!isPublicHttpUrl(targetUrl)) throw new Error(`${role} is not a public http(s) host: ${rawUrl}`);
  const parsed = new URL(targetUrl);
  const policy = options.policy || getActiveSsrfPolicy(options);
  return {
    url: targetUrl,
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    addresses: null,
    ephemeralContainer: policy.profile?.ephemeralContainer ?? true,
  };
}

// ---------- $httpClient / $task.fetch 桥 ----------
function httpClient() {
  const client = globalThis.$httpClient;
  if (!client) throw new Error(`$httpClient unavailable (not running inside ${PLATFORM_NAME})`);
  return client;
}

function toBytes(data) {
  if (data == null) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  // 跨 realm ArrayBuffer（宿主/mock 另一 JS 上下文创建）instanceof 会失败，
  // 按形状识别：QX $task.fetch 的 bodyBytes 即 ArrayBuffer
  if (data && typeof data === 'object' && typeof data.byteLength === 'number'
    && typeof data.slice === 'function') return new Uint8Array(data);
  if (typeof data === 'string') {
    // 宿主若已按 UTF-8 解码（含 >255 字符），按 UTF-8 还原，避免 latin1 截断中文；
    // 纯 latin1 字节串走下面逐字节路径（binary-mode 语义，Shadowrocket 未真机验证）
    if (/[^\x00-\xff]/.test(data)) return new TextEncoder().encode(data);
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i) & 0xff;
    return bytes;
  }
  return new TextEncoder().encode(String(data));
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function normalizeHeaders(rawHeaders) {
  const headers = {};
  if (!rawHeaders || typeof rawHeaders !== 'object') return headers;
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = String(key).toLowerCase();
    const text = Array.isArray(value) ? value.join(lower === 'set-cookie' ? '\n' : ', ') : String(value);
    if (lower === 'set-cookie' && headers['set-cookie']) headers['set-cookie'] += '\n' + text;
    else headers[lower] = text;
  }
  return headers;
}

// $httpClient 不保证像 Node fetch 那样自动编码 URL 里的裸中文/空格
// （dandan 源 keyword 裸拼进 query），发送前只编码裸非 ASCII 与空格；
// 已有的 %XX 必须原样保留——encodeURI 会把 % 再编成 %25 造成双重编码，
// 上游收到字面量 %E7%94%9F... 当关键词（真机实测 iqiyi 只回推荐流、
// renren/hanjutv 全过滤、youku/tencent 0 条，皆源于此）。
function encodeRequestUrl(rawUrl) {
  return String(rawUrl).replace(/[^\x00-\x7F ]| /g, char => encodeURIComponent(char));
}

// 轻量 cookie jar（内存，单次脚本调用内）：捕获响应 set-cookie 并回填
// 同域后续请求。bilibili 无 Cookie 时靠 nav 下发的 buvid 过风控，
// 服务端靠 fetch/浏览器式 jar，Loon 桥此前把 set-cookie 丢弃。
const cookieJar = new Map(); // host -> Map(name -> value)

function jarKeyForHost(hostname) {
  const parts = String(hostname || '').toLowerCase().split('.').filter(Boolean);
  return parts.length <= 2 ? parts.join('.') : parts.slice(-2).join('.');
}

function captureSetCookie(url, headers) {
  const raw = headers?.['set-cookie'];
  if (!raw) return;
  let hostname = '';
  try { hostname = new URL(String(url)).hostname; } catch { return; }
  const key = jarKeyForHost(hostname);
  if (!key) return;
  const jar = cookieJar.get(key) || new Map();
  for (const part of String(raw).split(/\n|,(?=\s*[A-Za-z0-9_]+=)/)) {
    const pair = part.split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (name) jar.set(name, value);
  }
  if (jar.size) cookieJar.set(key, jar);
}

function applyCookieJar(url, headers) {
  const out = { ...(headers || {}) };
  let hostname = '';
  try { hostname = new URL(String(url)).hostname; } catch { return out; }
  const cookieKey = Object.keys(out).find(key => key.toLowerCase() === 'cookie');
  const explicit = cookieKey ? String(out[cookieKey] || '') : '';
  const jar = cookieJar.get(jarKeyForHost(hostname));
  const jarPairs = jar ? [...jar.entries()].map(([name, value]) => `${name}=${value}`) : [];
  if (!explicit.trim()) {
    // 空 Cookie 头会触发 bilibili 等站风控：有 jar 就填 jar，没有就删头不发；
    // 红果 fqnovel 显式空 cookie 是为覆盖宿主 cookie 罐，保留原样。
    if (/fqnovel|hongguo/i.test(hostname)) return out;
    if (jarPairs.length) {
      if (cookieKey && cookieKey !== 'Cookie') delete out[cookieKey];
      out.Cookie = jarPairs.join('; ');
    } else if (cookieKey) {
      delete out[cookieKey];
    }
    return out;
  }
  if (jarPairs.length) {
    const existingNames = new Set(explicit.split(';').map(part => part.split('=')[0].trim()).filter(Boolean));
    const additions = jarPairs.filter(pair => !existingNames.has(pair.split('=')[0]));
    if (additions.length) out[cookieKey] = `${explicit.replace(/;\s*$/, '')}; ${additions.join('; ')}`;
  }
  return out;
}

// 并发不限流：与 Loon 一致。Shadowrocket 引擎写死 webview 后内存不挤
// NE 上限，真机大弹幕集验证可用，故放开此前 32 的排队上限换分片速度。
// Quantumult X 同样不限流先测真实峰值（限流会掩盖内存结论）。

// 单次宿主 HTTP 调用（Loon/Shadowrocket $httpClient，QX $task.fetch）。
// 返回 { status, headers(小写键), data(原始) }。
function rawRequest(method, url, { headers, body, timeout, binary, allowRedirects, signal } = {}) {
  url = encodeRequestUrl(url);
  headers = applyCookieJar(url, headers);
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    let client = null;
    let fn = null;
    let options;
    if (IS_QUANTUMULTX) {
      // QX $task.fetch（官方 sample-task.js 确认）：{url, method, headers,
      // body, opts:{redirection, 'auto-cookie'}}，Promise 回
      // {statusCode, headers, body, bodyBytes}，失败 reason.error。
      // 无 timeout 参数（宿主默认 10 秒），靠下方 race 计时放弃等待，
      // 底层请求无法取消；body 只支持文本，字节体转 latin1 字符串。
      // auto-cookie 关：cookie 由本层 jar 统一管理，避免宿主罐与显式
      // Cookie 头打架（旧版 QX 忽略该字段、恒开自动罐，未真机验证）。
      options = {
        url,
        method,
        // QX headers 值须为字符串，数字等统一转字符串、空值丢弃
        headers: Object.fromEntries(Object.entries(headers || {})
          .filter(([, value]) => value !== undefined && value !== null)
          .map(([key, value]) => [key, String(value)])),
        opts: { redirection: allowRedirects !== false, 'auto-cookie': false },
      };
      if (body !== undefined && body !== null) {
        options.body = (body instanceof Uint8Array || body instanceof ArrayBuffer || ArrayBuffer.isView(body)
          || (body && typeof body === 'object' && typeof body.byteLength === 'number'))
          ? Array.from(toBytes(body), byte => String.fromCharCode(byte)).join('')
          : body;
      }
    } else {
      client = httpClient();
      fn = client[method.toLowerCase()];
      const methodFallback = typeof fn !== 'function';
      if (methodFallback) fn = client.post || client.get;
      if (typeof fn !== 'function') {
        reject(new Error(`$httpClient.${method.toLowerCase()} unavailable in this ${PLATFORM_NAME} version`));
        return;
      }
      // timeout 单位：Loon 为毫秒（真机验证）；Shadowrocket 按 Surge 惯例为秒
      // （未真机验证，本地 race 计时仍按毫秒双保险，宿主单位若不同只影响宿主侧截止）
      const hostTimeout = IS_SHADOWROCKET && timeout > 0 ? Math.max(1, Math.ceil(timeout / 1000)) : timeout;
      options = { url, headers: headers || {}, timeout: hostTimeout };
      if (methodFallback) options.method = method;
      if (body !== undefined && body !== null) {
        // Shadowrocket body 形状未验证：字节体转 latin1 字符串，文本原样
        options.body = IS_SHADOWROCKET && (body instanceof Uint8Array || body instanceof ArrayBuffer)
          ? Array.from(toBytes(body), byte => String.fromCharCode(byte)).join('')
          : body;
      }
      if (binary) options['binary-mode'] = true;
      if (allowRedirects === false) options['auto-redirect'] = false;
    }

    let settled = false;
    const finish = (fn2, value) => { if (!settled) { settled = true; fn2(value); } };

    // 宿主 timeout 之外的双保险：race 超时与外部 signal（底层请求无法真正取消）
    let timer = null;
    if (timeout > 0) {
      // QX 无 timeout 参数、宿主默认 10 秒先杀请求且回普通 reason 错误：
      // race 压到 min(timeout, 9500) 抢在宿主之前以 AbortError 交卷，
      // 与 executeRequest 的重试分类对齐；Loon/小火箭宿主自带 timeout，
      // race 仍留 1 秒余量只作双保险
      const raceMs = IS_QUANTUMULTX ? Math.min(timeout, 9500) : timeout + 1000;
      timer = setTimeout(() => {
        const error = new Error(`Request timeout after ${raceMs}ms: ${sanitizeUrlForLog(url)}`);
        error.name = 'AbortError';
        finish(reject, error);
      }, raceMs);
    }
    const onAbort = () => {
      const error = new Error('The operation was aborted');
      error.name = 'AbortError';
      finish(reject, error);
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const onResponse = (error, response, data) => {
      if (timer) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      if (error) {
        const wrapped = new Error(String(error?.message || error));
        if (error?.name) wrapped.name = error.name;
        finish(reject, wrapped);
        return;
      }
      const normalizedHeaders = normalizeHeaders(response?.headers);
      captureSetCookie(url, normalizedHeaders);
      finish(resolve, {
        status: Number(response?.status ?? response?.statusCode ?? 0),
        headers: normalizedHeaders,
        // QX 二进制优先 bodyBytes（ArrayBuffer，官方 sample-bytes-rewrite
        // 确认）；文本优先 body（宿主已解码）。Loon/Shadowrocket 个别
        // 宿主把响应体放在 response.body/bodyBytes 而非回调第三参。
        data: data ?? (IS_QUANTUMULTX
          ? (binary ? (response?.bodyBytes ?? response?.body) : (response?.body ?? response?.bodyBytes))
          : (response?.bodyBytes ?? response?.body)),
      });
    };
    try {
      if (IS_QUANTUMULTX) {
        const task = globalThis.$task;
        if (!task || typeof task.fetch !== 'function') {
          throw new Error(`$task.fetch unavailable (not running inside ${PLATFORM_NAME})`);
        }
        task.fetch(options).then(
          response => onResponse(null, response),
          reason => {
            const message = String(reason?.error || reason?.message || reason || 'Quantumult X $task.fetch failed');
            const error = new Error(message);
            // 宿主 10 秒超时 reason（如 "The request timed out."）归一为
            // AbortError，与 race 超时同分类走快重试
            if (/timed?\s*out|timeout/i.test(message)) error.name = 'AbortError';
            onResponse(error);
          },
        );
      } else {
        fn.call(client, options, onResponse);
      }
    } catch (error) {
      if (timer) clearTimeout(timer);
      finish(reject, error);
    }
  });
}

function parseMaybeJson(text) {
  if (typeof text !== 'string') return text;
  try { return JSON.parse(text); } catch { return text; }
}

function cloneData(data) {
  if (data == null || typeof data !== 'object') return data;
  try { return JSON.parse(JSON.stringify(data)); } catch { return data; }
}

// 与原 httpGet/httpPost/httpRequestMethod 共用的执行核：
// 重试、validStatusCodes、base64Data、zlibMode、encoding 降级、请求内复用缓存。
async function executeRequest(method, url, body, options = {}) {
  const isGet = method === 'GET';
  const requestHttpCache = isGet ? httpCacheContext.getStore() : null;
  const bypassCache = options.bypassCache === true;
  if (requestHttpCache && !bypassCache && requestHttpCache.has(url)) {
    const cached = requestHttpCache.get(url);
    return { data: cloneData(cached.data), status: cached.status, headers: { ...cached.headers } };
  }

  // 预算上下文（search/match）内不重试：慢源重试链是拖尾主因，快速失败交卷
  const maxRetries = budgetRemainingMs() === null
    ? (parseInt(options.retries || '0', 10) || 0)
    : 0;
  const validStatusCodes = Array.isArray(options.validStatusCodes) ? options.validStatusCodes : [];
  const allowRedirects = options.allow_redirects !== false;
  const binary = Boolean(options.base64Data || options.zlibMode || options.binary);
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const currentSource = sourceLogContext.getStore() || 'system';
    if (attempt > 0) {
      const fast = lastError && lastError.name === 'AbortError';
      await new Promise(resolve => setTimeout(resolve, fast ? 100 : Math.min(1000 * Math.pow(2, attempt - 1), 5000)));
    }
    const requestedTimeout = parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000;
    const timeout = capTimeoutToBudget(requestedTimeout);
    try {
      if (timeout <= 0) {
        const error = new Error(`Plugin request budget exhausted before HTTP ${method}: ${sanitizeUrlForLog(url)}`);
        error.name = 'AbortError';
        throw error;
      }
      log('info', `[${currentSource}] [请求模拟] HTTP ${method}: ${sanitizeUrlForLog(url)}`);
      const response = await rawRequest(method, url, {
        headers: { ...(options.headers || {}) },
        body: method === 'GET' || method === 'HEAD' ? undefined : (options.body !== undefined && options.body !== null ? options.body : body),
        timeout,
        binary,
        allowRedirects,
        signal: options.signal,
      });

      const ok = response.status >= 200 && response.status < 300;
      if (!ok && !validStatusCodes.includes(response.status)) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      let data;
      if (options.base64Data) {
        data = bytesToBase64(toBytes(response.data));
      } else if (options.zlibMode) {
        data = typeof response.data === 'string' && response.data.trimStart().startsWith('{')
          ? response.data
          : await tryInflateText(toBytes(response.data), response.data);
      } else if (binary && options.binary) {
        data = toBytes(response.data);
      } else {
        // encoding（如 gbk）降级：宿主已解码，无法还原，见文件头说明
        data = typeof response.data === 'string'
          ? response.data
          : new TextDecoder('utf-8').decode(toBytes(response.data));
      }

      const parsedData = options.base64Data || (binary && options.binary) ? data : parseMaybeJson(data);
      if (requestHttpCache && !bypassCache) {
        requestHttpCache.set(url, { data: cloneData(parsedData), status: response.status, headers: response.headers });
      }
      recordHttpSuccess();
      return { data: parsedData, status: response.status, statusCode: response.status, url, headers: response.headers };
    } catch (error) {
      lastError = error;
      if (options.signal?.aborted) throw error;
      log('error', `[${currentSource}] [请求模拟] 请求失败: ${error.message}`);
      if (attempt >= maxRetries) break;
    }
  }
  recordHttpFailure(lastError);
  throw lastError;
}

// zlibMode：当前无调用方。宿主通常已自动解压，data 即明文；
// 若仍是原始 zlib 字节则无纯 JS inflate 可用，按 UTF-8 原文返回（降级注明）。
async function tryInflateText(bytes, rawData) {
  if (typeof rawData === 'string' && rawData.length > 0) return rawData;
  return new TextDecoder('utf-8').decode(bytes);
}

export async function httpGet(url, options = {}) {
  return observeProbeHttp(() => executeRequest('GET', url, undefined, options));
}

export async function httpPost(url, body, options = {}) {
  return observeProbeHttp(() => executeRequest('POST', url, body, options));
}

export async function httpPatch(url, body, options = {}) {
  return observeProbeHttp(() => executeRequest('PATCH', url, body, options));
}

export async function httpPut(url, body, options = {}) {
  return observeProbeHttp(() => executeRequest('PUT', url, body, options));
}

export async function httpDelete(url, options = {}) {
  return observeProbeHttp(() => executeRequest('DELETE', url, undefined, options));
}

export async function getPageTitle(url) {
  try {
    const response = await httpGet(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15' },
    });
    return extractPageTitle(typeof response.data === 'string' ? response.data : '', url);
  } catch (error) {
    log('error', `[${sourceLogContext.getStore() || 'system'}] 获取标题失败: ${error.message}`);
    return url;
  }
}

// 原实现用流式读取只嗅探前 sniffLimit 字节；Loon 无流，整包下载后截断嗅探，
// 语义一致、流量不省（与 Forward 版相同取舍）。
export async function httpGetWithStreamCheck(url, options = {}, checkCallback) {
  try {
    if (options.signal?.aborted) return null;
    const response = await executeRequest('GET', url, undefined, {
      ...options,
      timeout: parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000,
    });
    if (options.signal?.aborted) return null;
    const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
    const sniffLimit = parseInt(options.sniffLimit || '32768', 10) || 32768;
    if (checkCallback && !checkCallback(text.slice(0, sniffLimit))) return null;
    recordHttpSuccess();
    return response.data;
  } catch (error) {
    if (!options.signal?.aborted) recordHttpFailure(error);
    if (error.name !== 'AbortError') {
      log('error', `[${sourceLogContext.getStore() || 'system'}] [流式请求] 失败: ${error.message}`);
    }
    return null;
  }
}

// ---------- global fetch 垫片 ----------
// cookie-util 等少量代码直接用裸 fetch。基于 $httpClient 提供最小 Response 形状：
// ok/status/headers.get/headers.entries/headers.getSetCookie/text/json/arrayBuffer。
// set-cookie：宿主 headers 里若有则透传（可能已被合并为一条），扫码登录靠它，
// 真机待验证。redirect: 'manual' 映射 auto-redirect=false（同上降级说明）。
export function installFetchShim() {
  // 宿主可能自带原生 fetch（真机实测调用直接 "Load failed"，且不走
  // $httpClient 的代理/规则/cookie jar），必须无条件用桥接版覆盖。
  if (globalThis.__PLUGIN_FETCH_SHIM__ === true) return;
  globalThis.__PLUGIN_FETCH_SHIM__ = true;
  globalThis.fetch = async function pluginFetch(input, init = {}) {
    const url = typeof input === 'string' ? input : input?.url;
    const method = String(init.method || input?.method || 'GET').toUpperCase();
    const headers = {};
    const rawHeaders = init.headers || input?.headers;
    if (rawHeaders) {
      if (typeof rawHeaders.forEach === 'function') rawHeaders.forEach((value, key) => { headers[key] = value; });
      else if (Array.isArray(rawHeaders)) for (const [key, value] of rawHeaders) headers[key] = value;
      else Object.assign(headers, rawHeaders);
    }
    let body = init.body;
    if (body != null && typeof body !== 'string' && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) body = body.toString();
      else body = String(body);
    }
    const requestedTimeout = parseInt(init.timeout || globals.vodRequestTimeout || '15000', 10) || 15000;
    const timeout = capTimeoutToBudget(requestedTimeout);
    if (timeout <= 0) {
      const error = new Error(`Plugin request budget exhausted before fetch: ${sanitizeUrlForLog(url)}`);
      error.name = 'AbortError';
      throw error;
    }
    let response;
    try {
      response = await rawRequest(method, url, {
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
        timeout,
        binary: true,
        allowRedirects: init.redirect !== 'manual',
        signal: init.signal,
      });
    } catch (error) {
      throw error;
    }
    const bytes = toBytes(response.data);
    const headerMap = response.headers;
    const responseHeaders = {
      get(name) { return headerMap[String(name).toLowerCase()] ?? null; },
      has(name) { return String(name).toLowerCase() in headerMap; },
      entries() { return Object.entries(headerMap)[Symbol.iterator](); },
      keys() { return Object.keys(headerMap)[Symbol.iterator](); },
      values() { return Object.values(headerMap)[Symbol.iterator](); },
      forEach(callback) { for (const [key, value] of Object.entries(headerMap)) callback(value, key, this); },
      getSetCookie() {
        const value = headerMap['set-cookie'];
        if (!value) return [];
        // 宿主可能把多条 set-cookie 合并成一条字符串，按 danmu-lite 实测的切法拆开
        return value.split(/\n|,(?=\s*[A-Za-z0-9_]+=)/).map(part => part.trim()).filter(Boolean);
      },
      [Symbol.iterator]() { return this.entries(); },
    };
    // body 已全量在内存，允许重复读（cookie-util 有 json() 失败回退 text() 的写法）；
    // clone 复用同一份字节，绝不重发请求（POST 重发会重复提交）
    const makeResponse = () => ({
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      statusText: '',
      url,
      redirected: false,
      headers: responseHeaders,
      async text() { return new TextDecoder('utf-8').decode(bytes); },
      async json() { return JSON.parse(new TextDecoder('utf-8').decode(bytes)); },
      async arrayBuffer() {
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
      async blob() { return new Blob([bytes]); },
      clone() { return makeResponse(); },
    });
    return makeResponse();
  };
}
