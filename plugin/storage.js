// 插件持久化封装：Loon/Shadowrocket 走 $persistentStore，Quantumult X
// 走 $prefs（valueForKey/setValueForKey/removeValueForKey，官方示例确认
// setValueForKey 返回 true/false、value/key 均为字符串）。只存字符串、
// 无枚举、官方未公布容量上限（QX 单 key 容量未真机验证，沿用同一预算）。
// 所有键统一加前缀，避免与同一脚本的其他用途冲突；写入必须检查返回值，
// 并在调用层设置字符数上限，超限时明确失败而不是静默截断业务数据。
// 参考 danmu-lite 真机经验：缓存总 1.5M 字符 / 40 条的自设上限可稳定工作。

import { IS_QUANTUMULTX, IS_SHADOWROCKET, STORAGE_PREFIX } from './platform.js';

const PREFIX = STORAGE_PREFIX;

export const STORAGE_KEYS = {
  envOverrides: 'env-overrides',
  queryCache: 'query-cache',
  logBuffer: 'log-buffer',
  deviceIdentity: 'device-identity',
  localDanmuIndex: 'local-danmu-index',
  ephemeralIndex: 'ephemeral-index',
};

// 单个持久化值的保守上限（字符数）。danmu-lite 真机曾成功存入约 656K 字符的单值，
// 这里取 700K 作为单值上限，总量由各业务层再设更小的预算。
export const MAX_SINGLE_VALUE_CHARS = 700_000;
export const MAX_EPHEMERAL_TOTAL_CHARS = 1_500_000;
export const MAX_EPHEMERAL_ENTRIES = 40;

function store() {
  return typeof globalThis !== 'undefined' ? globalThis.$persistentStore : null;
}

function prefs() {
  return typeof globalThis !== 'undefined' ? globalThis.$prefs : null;
}

export function hasPersistentStore() {
  if (IS_QUANTUMULTX) {
    const p = prefs();
    return Boolean(p && typeof p.valueForKey === 'function' && typeof p.setValueForKey === 'function');
  }
  const s = store();
  return Boolean(s && typeof s.read === 'function' && typeof s.write === 'function');
}

export function readRaw(key) {
  try {
    const value = IS_QUANTUMULTX ? prefs()?.valueForKey(PREFIX + key) : store()?.read(PREFIX + key);
    return typeof value === 'string' && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function writeRaw(key, value) {
  if (typeof value !== 'string') return false;
  if (value.length > MAX_SINGLE_VALUE_CHARS) return false;
  try {
    if (IS_QUANTUMULTX) {
      const p = prefs();
      if (!p) return false;
      // $prefs.setValueForKey 官方返回 true/false；失败明确返回 false，
      // 由调用层（persistence checkpoint saved=false(键名)(n/10)）暴露，不静默
      return p.setValueForKey(value, PREFIX + key) === true;
    }
    const s = store();
    if (!s) return false;
    const result = s.write(value, PREFIX + key);
    // Shadowrocket write 返回值未真机验证：undefined 视为成功，false 明确失败
    return IS_SHADOWROCKET ? result !== false : result === true;
  } catch {
    return false;
  }
}

export function removeRaw(key) {
  try {
    if (IS_QUANTUMULTX) {
      const p = prefs();
      if (!p) return false;
      // 只删单个键；绝不调用 removeAllValues()（会清空脚本全部数据）
      const result = typeof p.removeValueForKey === 'function'
        ? p.removeValueForKey(PREFIX + key)
        : p.setValueForKey(undefined, PREFIX + key);
      return result !== false;
    }
    const s = store();
    if (!s) return false;
    // 写 undefined 删除单个键；绝不调用无参 remove()（会清空脚本全部数据）
    const result = s.write(undefined, PREFIX + key);
    return IS_SHADOWROCKET ? result !== false : result === true;
  } catch {
    return false;
  }
}

export function readJson(key, fallback = null) {
  const raw = readRaw(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(key, value, maxChars = MAX_SINGLE_VALUE_CHARS) {
  let raw;
  try {
    raw = JSON.stringify(value);
  } catch {
    return false;
  }
  if (typeof raw !== 'string' || raw.length > Math.min(maxChars, MAX_SINGLE_VALUE_CHARS)) return false;
  return writeRaw(key, raw);
}

// ---------- 带过期时间的临时键（替代 Redis ephemeral / 弹幕二级缓存） ----------
// $persistentStore 没有枚举接口，用索引键记录每个临时键的过期时间与大小，
// 以便按前缀清理与总量淘汰。

function readEphemeralIndex() {
  const index = readJson(STORAGE_KEYS.ephemeralIndex, {});
  return index && typeof index === 'object' && !Array.isArray(index) ? index : {};
}

function writeEphemeralIndex(index) {
  return writeJson(STORAGE_KEYS.ephemeralIndex, index, 100_000);
}

function pruneEphemeralIndex(index, now = Date.now()) {
  let changed = false;
  for (const [key, meta] of Object.entries(index)) {
    if (!meta || !Number.isFinite(meta.exp) || meta.exp <= now) {
      removeRaw(`eph:${key}`);
      delete index[key];
      changed = true;
    }
  }
  return changed;
}

export function getEphemeral(key) {
  if (!key) return null;
  const index = readEphemeralIndex();
  const meta = index[key];
  if (!meta) return null;
  if (!Number.isFinite(meta.exp) || meta.exp <= Date.now()) {
    removeRaw(`eph:${key}`);
    delete index[key];
    writeEphemeralIndex(index);
    return null;
  }
  return readRaw(`eph:${key}`);
}

export function setEphemeral(key, value, ttlSeconds) {
  if (!key || typeof value !== 'string') return false;
  if (value.length > MAX_SINGLE_VALUE_CHARS) return false;
  const ttl = Number(ttlSeconds);
  if (!Number.isFinite(ttl) || ttl <= 0) return false;

  const index = readEphemeralIndex();
  pruneEphemeralIndex(index);

  // 总量/条数超限时按写入时间淘汰最旧条目（当前键除外）
  const entries = Object.entries(index)
    .filter(([k]) => k !== key)
    .sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
  let total = entries.reduce((sum, [, meta]) => sum + (meta.size || 0), 0);
  while (entries.length > 0 && (total + value.length > MAX_EPHEMERAL_TOTAL_CHARS || entries.length + 1 > MAX_EPHEMERAL_ENTRIES)) {
    const [oldKey, oldMeta] = entries.shift();
    removeRaw(`eph:${oldKey}`);
    delete index[oldKey];
    total -= oldMeta.size || 0;
  }
  if (value.length > MAX_EPHEMERAL_TOTAL_CHARS) return false;

  // 先留旧值：索引写失败时回滚旧值，不能新值删了、旧值也已被覆盖
  const oldValue = readRaw(`eph:${key}`);
  if (!writeRaw(`eph:${key}`, value)) return false;
  index[key] = { exp: Date.now() + ttl * 1000, size: value.length, at: Date.now() };
  if (!writeEphemeralIndex(index)) {
    if (oldValue === null) removeRaw(`eph:${key}`);
    else writeRaw(`eph:${key}`, oldValue);
    return false;
  }
  return true;
}

export function deleteEphemeral(key) {
  if (!key) return false;
  const index = readEphemeralIndex();
  const existed = key in index;
  removeRaw(`eph:${key}`);
  if (existed) {
    delete index[key];
    writeEphemeralIndex(index);
  }
  return existed;
}

export function deleteEphemeralByPrefix(prefix) {
  const index = readEphemeralIndex();
  let removed = 0;
  for (const key of Object.keys(index)) {
    if (key.startsWith(prefix)) {
      removeRaw(`eph:${key}`);
      delete index[key];
      removed++;
    }
  }
  if (removed > 0) writeEphemeralIndex(index);
  return removed;
}
