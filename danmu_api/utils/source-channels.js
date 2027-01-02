// 源请求通道配置与顺序回退
// =====================
// 通过 SOURCE_CHANNELS 选择每个源启用的请求通道及其回退顺序，格式：
//   bilibili:web_wbi,app,web;youku:apk,cdn,web
// 未配置的源按 DEFAULT_SOURCE_CHANNELS 执行；通道名不区分大小写。
// 需要真实登录态或密钥的通道仅在对应凭据已配置时启用。

import { globals } from '../configs/globals.js';
import { log } from './log-util.js';

export const DEFAULT_SOURCE_CHANNELS = Object.freeze({
  bilibili: ['web_wbi', 'app', 'web'],
  youku: ['apk', 'cdn', 'web'],
  aiyifan: ['app', 'web'],
  iqiyi: ['br', 'z'],
  tencent: ['json', 'pb'],
  mango: ['web', 'opbarrage'],
  xigua: ['main', 'backup'],
  migu: ['web', 'app'],
  renren: ['tv', 'mac', 'win', 'web'],
  maiduidui: ['app', 'web'],
});

// 不在默认顺序内、仅显式配置时可用的通道
const EXPLICIT_ONLY_CHANNELS = { renren: ['legacy'], bilibili: ['creator'] };

export const KNOWN_SOURCE_CHANNELS = Object.freeze(Object.fromEntries(
  Object.entries(DEFAULT_SOURCE_CHANNELS).map(([key, channels]) => [
    key,
    new Set([...channels, ...(EXPLICIT_ONLY_CHANNELS[key] || [])]),
  ])
));

export const CHANNEL_GATES = Object.freeze({
  'bilibili:creator': {
    check: () => /(?:^|;\s*)SESSDATA=[^;\s]+/i.test(String(globals.bilibliCookie || '')),
    reason: '需要有效登录态（SESSDATA）',
  },
  'bilibili:app': {
    check: () => Boolean(String(globals.bilibiliAccessKey || '').trim()),
    reason: '需要 BILIBILI_ACCESS_KEY',
  },
});

// Forward/JSC 无 zlib 解压能力，不能消费 .z 分片
const FORWARD_UNAVAILABLE_CHANNELS = Object.freeze({ iqiyi: new Set(['z']) });
const warnedChannels = new Set();

function warnOnce(key, message) {
  const token = `${key}:${message}`;
  if (warnedChannels.has(token)) return;
  warnedChannels.add(token);
  log('warn', message);
}

export function parseSourceChannels(text) {
  const result = {};
  for (const entry of String(text || '').split(';')) {
    const separator = entry.indexOf(':');
    if (separator <= 0) continue;
    const source = entry.slice(0, separator).trim().toLowerCase();
    const channels = entry.slice(separator + 1)
      .split(',')
      .map(channel => channel.trim().toLowerCase())
      .filter(Boolean);
    if (source && channels.length) result[source] = channels;
  }
  return result;
}

function filterAvailableCandidates(sourceKey, candidates) {
  const key = String(sourceKey || '').toLowerCase();
  const known = KNOWN_SOURCE_CHANNELS[key];
  const unavailable = globalThis.__FORWARD_WIDGET__ === true
    ? (FORWARD_UNAVAILABLE_CHANNELS[key] || new Set())
    : new Set();
  const accepted = [];
  for (const channel of [...new Set(candidates)]) {
    if (known && !known.has(channel)) {
      warnOnce(key, `[${sourceKey}] 未知通道 ${channel}，已忽略`);
      continue;
    }
    if (unavailable.has(channel)) {
      warnOnce(key, `[${sourceKey}] 通道 ${channel} 在当前运行时不可用，已跳过`);
      continue;
    }
    const gate = CHANNEL_GATES[`${key}:${channel}`];
    if (gate && !gate.check()) {
      warnOnce(key, `[${sourceKey}] 通道 ${channel} ${gate.reason}，已跳过`);
      continue;
    }
    accepted.push(channel);
  }
  return accepted;
}

let channelCacheKey = '';
let channelCache = new Map();

function computeSourceChannels(sourceKey) {
  const key = String(sourceKey || '').toLowerCase();
  const configured = parseSourceChannels(globals.sourceChannels)[key];
  if (configured && !KNOWN_SOURCE_CHANNELS[key]) {
    warnOnce(key, `[${sourceKey}] 未知源名，已忽略`);
  }
  const available = configured
    ? filterAvailableCandidates(sourceKey, configured)
    : filterAvailableCandidates(sourceKey, DEFAULT_SOURCE_CHANNELS[key] || []);
  if (available.length === 0 && configured && DEFAULT_SOURCE_CHANNELS[key]?.length) {
    warnOnce(key, `[${sourceKey}] 配置的通道均不可用，回退默认通道`);
    return Object.freeze(filterAvailableCandidates(sourceKey, DEFAULT_SOURCE_CHANNELS[key]));
  }
  return Object.freeze(available);
}

export function resolveSourceChannels(sourceKey) {
  const key = String(sourceKey || '').toLowerCase();
  const cacheKey = JSON.stringify([
    globals.sourceChannels,
    globals.bilibliCookie,
    globals.bilibiliAccessKey,
    globalThis.__FORWARD_WIDGET__ === true,
  ]);
  if (cacheKey !== channelCacheKey) {
    channelCacheKey = cacheKey;
    channelCache = new Map();
    warnedChannels.clear();
  }
  if (!channelCache.has(key)) channelCache.set(key, computeSourceChannels(sourceKey));
  return channelCache.get(key);
}

export function isChannelResultValid(result) {
  return result !== null && result !== undefined && result !== false;
}

export function parseChannelJson(response, label = '') {
  if (!response?.data) throw new Error(`${label} 上游响应为空`);
  let payload = response.data;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      throw new Error(`${label} 上游响应非 JSON`);
    }
  }
  if (!payload || typeof payload !== 'object') throw new Error(`${label} 上游响应非对象`);
  return payload;
}

export function assertChannelSuccess(payload, { label = '', allowedCodes = [0, '0'] } = {}) {
  const rawCode = payload.code ?? (Array.isArray(payload.ret) ? payload.ret[0] : payload.ret) ?? payload.status;
  const code = typeof rawCode === 'string' ? rawCode.split('::')[0] : rawCode;
  if (code !== undefined && !allowedCodes.includes(code)) {
    throw new Error(`${label} 上游返回非预期 code=${code}${payload.msg ? ` msg=${payload.msg}` : ''}`);
  }
  if (payload.msg && code === undefined && !('data' in payload)) {
    throw new Error(`${label} 上游返回非预期 msg=${payload.msg}`);
  }
}

/**
 * 按用户配置的通道顺序依次尝试，首个产生有效响应的通道胜出。
 * 空数组代表「成功但无弹幕」；上游失败/风控应抛错以触发下一通道。
 * handlers 的键为通道名，值为 () => Promise<result>。
 */
export async function runChannelFallback(sourceKey, handlers, options = {}) {
  const { label = '', throwOnError = false } = typeof options === 'string'
    ? { label: options }
    : options || {};
  const channels = resolveSourceChannels(sourceKey);
  const suffix = label ? ` ${label}` : '';
  let lastError = null;
  for (const channel of channels) {
    const handler = handlers[channel];
    if (typeof handler !== 'function') {
      warnOnce(`${sourceKey}:${channel}`, `[${sourceKey}]${suffix} 通道 ${channel} 无对应处理器，已跳过`);
      continue;
    }
    try {
      const result = await handler();
      if (isChannelResultValid(result)) return { channel, result };
      log('info', `[${sourceKey}]${suffix} 通道 ${channel} 无响应，尝试下一通道`);
    } catch (error) {
      lastError = error;
      log('warn', `[${sourceKey}]${suffix} 通道 ${channel} 失败，尝试下一通道: ${error?.message || error}`);
    }
  }
  if (lastError && throwOnError) throw lastError;
  return { channel: null, result: null };
}
