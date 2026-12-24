import { AsyncLocalStorage } from 'node:async_hooks';
import { globals } from '../danmu_api/configs/globals.js';
import { log } from '../danmu_api/utils/log-util.js';
import { extractPageTitle } from '../danmu_api/utils/http-shared.js';
export { toLogSourceName, jsonResponse, xmlResponse, binResponse, buildQueryString, sortedQueryString, updateQueryString, getPathname } from '../danmu_api/utils/http-shared.js';

export const sourceLogContext = new AsyncLocalStorage();
export const httpFailureContext = new AsyncLocalStorage();
export const httpCacheContext = new AsyncLocalStorage();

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

export function runWithHttpCache(callback) {
  return httpCacheContext.run(new Map(), callback);
}

export async function httpGet(url, options = {}) {
  try {
    const response = await (globalThis.__FORWARD_WIDGET_DEBUG__ === true
      ? globalThis.__forwardDebugHttpGet(url, options)
      : Widget.http.get(url, options));
    recordHttpSuccess();
    return response;
  } catch (error) {
    recordHttpFailure(error);
    throw error;
  }
}

export async function httpPost(url, body, options = {}) {
  try {
    const response = await (globalThis.__FORWARD_WIDGET_DEBUG__ === true
      ? globalThis.__forwardDebugHttpPost(url, body, options)
      : Widget.http.post(url, body, options));
    recordHttpSuccess();
    return response;
  } catch (error) {
    recordHttpFailure(error);
    throw error;
  }
}

export async function getPageTitle(url) {
  try {
    const response = await httpGet(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15' }
    });
    return extractPageTitle(response.data, url);
  } catch (error) {
    log('error', `[${sourceLogContext.getStore() || 'system'}] 获取标题失败: ${error.message}`);
    return url;
  }
}

export async function httpGetWithStreamCheck(url, options = {}, checkCallback) {
  try {
    if (options.signal?.aborted) return null;
    const response = await httpGet(url, {
      ...options,
      timeout: parseInt(options.timeout || globals.vodRequestTimeout || '5000', 10) || 5000,
    });
    if (options.signal?.aborted) return null;
    const status = Number(response?.statusCode ?? response?.status ?? 200);
    if (status < 200 || status >= 300) throw new Error(`HTTP error! status: ${status}`);
    const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
    const sniffLimit = parseInt(options.sniffLimit || '32768', 10) || 32768;
    if (checkCallback && !checkCallback(text.slice(0, sniffLimit))) return null;
    recordHttpSuccess();
    try { return JSON.parse(text); } catch { return text; }
  } catch (error) {
    if (!options.signal?.aborted) recordHttpFailure(error);
    if (error.name !== 'AbortError') {
      log('error', `[${sourceLogContext.getStore() || 'system'}] [流式请求] 失败: ${error.message}`);
    }
    return null;
  }
}

export { isHttpUrl, isPublicHttpUrl } from '../danmu_api/utils/http-shared-ssrf.js';
