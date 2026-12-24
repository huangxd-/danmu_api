// 源请求通道配置与顺序回退
// =====================
// 通过 SOURCE_CHANNELS 选择每个源启用的请求通道及其回退顺序，格式：
//   bilibili:web,app,creator;youku:apk,cdn,web
// 未配置的源按 DEFAULT_SOURCE_CHANNELS 执行；通道名不区分大小写。
// 需要真实登录态的通道（如 bilibili creator）仅在对应 Cookie 已配置时启用。

import { globals } from '../configs/globals.js';
import { log } from './log-util.js';

export const DEFAULT_SOURCE_CHANNELS = Object.freeze({
  bilibili: ['web', 'app', 'creator'],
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

export const LOGIN_GATED_CHANNELS = Object.freeze({
  creator: cookie => /(?:^|;\s*)SESSDATA=[^;\s]+/i.test(String(cookie || '')),
});

// Forward/JSC 无 zlib 解压能力，不能消费 .z 分片
const FORWARD_UNAVAILABLE_CHANNELS = Object.freeze({ iqiyi: new Set(['z']) });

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

export function resolveSourceChannels(sourceKey) {
  const key = String(sourceKey || '').toLowerCase();
  const configured = parseSourceChannels(globals.sourceChannels)[key];
  const candidates = configured || DEFAULT_SOURCE_CHANNELS[key] || [];
  const loginChecks = LOGIN_GATED_CHANNELS;
  const unavailable = globalThis.__FORWARD_WIDGET__ === true
    ? (FORWARD_UNAVAILABLE_CHANNELS[key] || new Set())
    : new Set();
  return [...new Set(candidates)].filter(channel => {
    if (unavailable.has(channel)) {
      log('info', `[${sourceKey}] 通道 ${channel} 在当前运行时不可用，已跳过`);
      return false;
    }
    const check = loginChecks[channel];
    if (check && !check(globals.bilibliCookie)) {
      log('info', `[${sourceKey}] 通道 ${channel} 需要有效登录态（SESSDATA），已跳过`);
      return false;
    }
    return true;
  });
}

export function isChannelResultValid(result) {
  if (result === null || result === undefined || result === false) return false;
  if (Array.isArray(result)) return result.length > 0;
  if (Array.isArray(result.segmentList)) return result.segmentList.length > 0;
  return true;
}

/**
 * 按用户配置的通道顺序依次尝试，首个产生有效结果的通道胜出。
 * handlers 的键为通道名，值为 () => Promise<result>。
 */
export async function runChannelFallback(sourceKey, handlers, { label = '', throwOnError = false } = {}) {
  const channels = resolveSourceChannels(sourceKey);
  const suffix = label ? ` ${label}` : '';
  let lastError = null;
  for (const channel of channels) {
    const handler = handlers[channel];
    if (typeof handler !== 'function') continue;
    try {
      const result = await handler();
      if (isChannelResultValid(result)) return { channel, result };
      log('info', `[${sourceKey}]${suffix} 通道 ${channel} 无有效结果，尝试下一通道`);
    } catch (error) {
      lastError = error;
      log('warn', `[${sourceKey}]${suffix} 通道 ${channel} 失败，尝试下一通道: ${error?.message || error}`);
    }
  }
  if (lastError && throwOnError) throw lastError;
  return { channel: null, result: null };
}
