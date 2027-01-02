// 插件持久化快照：替代 Redis/本地文件缓存后端。
// 插件每次脚本调用可能是全新 JS 上下文，Globals 缓存必须跨调用落
// $persistentStore：请求前 restore、请求后 save（runtime-entry 负责），
// 业务代码中途调用的 updateRedisCaches 等也落到这里。
//
// 容量：$persistentStore 官方未公布上限，danmu-lite 真机经验总缓存
// 1.5M 字符可稳定工作。这里每键设预算、超限从旧到新裁剪数组/对象，
// 总预算约 1.9M 字符（含本地弹幕与临时缓存另行计，见 storage.js）。
import { globals } from '../danmu_api/configs/globals.js';
import { loadFavorites, saveFavorites } from '../danmu_api/utils/favorite-util.js';
import { getTraceRecords, replaceTraceRecords, bumpTraceSequence } from '../danmu_api/utils/pipeline-trace.js';
import { readJson, writeRaw, hasPersistentStore } from './storage.js';
import { getSourceEvents } from './budget.js';
import { PLATFORM } from './platform.js';

const SNAP_PREFIX = 'snap:';

// 每键字符预算（JSON 序列化后）
const BUDGETS = {
  animes: 450_000,
  episodeIds: 300_000,
  episodeNum: 32,
  reqRecords: 120_000,
  pipelineTraces: 200_000,
  lastSelectMap: 80_000,
  todayReqNum: 32,
  favoritesCache: 450_000,
  logBuffer: 100_000,
  // searchCache 必须跨调用恢复，否则 Loon 每请求新上下文永远冷搜
  searchCache: 350_000,
};

export const SNAPSHOT_KEYS = Object.keys(BUDGETS);

let restored = false;
// searchCache 的缓存键只有关键词，不含启用源集合：源集合变化（管理 UI 改
// SOURCE_ORDER 或 ?loon_sources= 单源隔离）后旧缓存会把其他源的结果冒充
// 当前源返回。快照带源集合指纹，恢复时指纹不一致直接丢弃缓存。
let expectedSourceOrder = '';
export function setExpectedSourceOrder(sourceOrder) {
  expectedSourceOrder = String(sourceOrder || '').split(',').map(s => s.trim()).filter(Boolean).join(',');
}
// 单源覆盖（?plugin_sources=）请求期间抑制 searchCache 落盘：指纹是覆盖
// 后的单源集合，落盘会让下次正常请求恢复时整份热缓存被丢弃。业务代码
// 中途经 redis-util 的单键保存也要一并抑制，故开关放在持久化层。
let searchCacheSaveSuppressed = false;
export function setSearchCacheSaveSuppressed(suppressed) {
  searchCacheSaveSuppressed = Boolean(suppressed);
}

function snapshotValue(key) {
  switch (key) {
    case 'pipelineTraces': return getTraceRecords();
    case 'lastSelectMap': return Object.fromEntries(globals.lastSelectMap || []);
    case 'favoritesCache': return saveFavorites();
    case 'logBuffer': return (globals.logBuffer || []).slice(-200);
    case 'searchCache': {
      // 只落未过期的条目；details 可能很大，超预算由 fitBudget 按旧到新裁
      const minutes = Number(globals.searchCacheMinutes) || 3;
      const cutoff = Date.now() - minutes * 60_000;
      // Map 更新已有 key 不挪位置，插入序不等于新旧序：先按 timestamp
      // 升序排，后面的 slice(-60) 与 fitBudget 裁剪才真是淘汰最旧
      const entries = [...(globals.searchCache instanceof Map ? globals.searchCache.entries() : [])]
        .filter(([, entry]) => entry && Number.isFinite(entry.timestamp) && entry.timestamp >= cutoff)
        .sort((a, b) => a[1].timestamp - b[1].timestamp);
      // 本次有源被软截止舍弃时结果可能不完整：把新条目有效期压到约 5 分钟，
      // 避免残缺结果被热缓存钉满整个缓存期（默认 3 分钟时本就更短、不生效）
      const incomplete = getSourceEvents().some(event => event.timedOut);
      const now = Date.now();
      const adjusted = entries.slice(-60).map(([key, entry]) => {
        if (!incomplete || now - entry.timestamp > 60_000) return [key, entry];
        const cappedTimestamp = Math.min(entry.timestamp, now - Math.max(0, minutes - 5) * 60_000);
        return [key, { ...entry, timestamp: cappedTimestamp }];
      });
      return { sourceOrder: expectedSourceOrder, entries: Object.fromEntries(adjusted) };
    }
    case 'reqRecords': return (globals.reqRecords || []).slice(-(globals.MAX_RECORDS || 100));
    default: return globals[key];
  }
}

// 超预算时裁剪：数组保留最新（尾部），对象按插入序删最旧，数字原样。
// searchCache 是 {sourceOrder, entries} 包装对象，通用对象裁剪会先删
// sourceOrder 指纹，必须单独按条目 timestamp 从旧到新淘汰。
function fitBudget(key, value) {
  const budget = BUDGETS[key] ?? 100_000;
  let raw = JSON.stringify(value);
  if (raw === undefined) return null;
  if (raw.length <= budget) return raw;
  if (key === 'searchCache' && value && typeof value === 'object' && value.entries) {
    let entries = Object.entries(value.entries)
      .sort((a, b) => (a[1]?.timestamp || 0) - (b[1]?.timestamp || 0));
    while (entries.length > 0 && raw.length > budget) {
      entries = entries.slice(Math.max(1, Math.ceil(entries.length / 4)));
      raw = JSON.stringify({ sourceOrder: value.sourceOrder, entries: Object.fromEntries(entries) });
    }
    return raw.length <= budget ? raw : null;
  }
  if (Array.isArray(value)) {
    let list = value.slice();
    while (list.length > 0 && raw.length > budget) {
      const drop = Math.max(1, Math.ceil(list.length / 4));
      list = list.slice(drop);
      raw = JSON.stringify(list);
    }
    return raw.length <= budget ? raw : null;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    while (entries.length > 0 && raw.length > budget) {
      entries.splice(0, Math.max(1, Math.ceil(entries.length / 4)));
      raw = JSON.stringify(Object.fromEntries(entries));
    }
    return raw.length <= budget ? raw : null;
  }
  return null;
}

// redis-util 的 set(key, value) 按值更新：调用方传的可能是 Map/数组/
// 对象原值，也可能是 runPipeline SET 的 JSON 字符串。解析并写回 globals
// 后再落盘，避免只保存 globals 旧值静默丢弃传入值。形态不符或解析
// 失败时保持旧值不炸（与旧行为一致，落盘仍照常进行）。
export function applySnapshotValue(key, value) {
  if (value === undefined) return;
  let parsed = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return; }
  }
  const isPlainObject = parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !(parsed instanceof Map);
  switch (key) {
    case 'lastSelectMap':
      if (parsed instanceof Map) globals.lastSelectMap = parsed;
      else if (isPlainObject) globals.lastSelectMap = new Map(Object.entries(parsed));
      break;
    case 'favoritesCache':
      if (parsed instanceof Map) loadFavorites(Object.fromEntries(parsed));
      else if (isPlainObject) loadFavorites(parsed);
      break;
    case 'searchCache':
      if (parsed instanceof Map) globals.searchCache = parsed;
      else if (isPlainObject) {
        const entries = parsed.entries && typeof parsed.entries === 'object'
          ? parsed.entries : parsed;
        globals.searchCache = new Map(Object.entries(entries)
          .filter(([, entry]) => entry && Array.isArray(entry.results) && Number.isFinite(entry.timestamp)));
      }
      break;
    case 'pipelineTraces':
      if (Array.isArray(parsed)) replaceTraceRecords(parsed);
      break;
    case 'animes':
    case 'episodeIds':
    case 'reqRecords':
      if (Array.isArray(parsed)) globals[key] = parsed;
      break;
    case 'logBuffer':
      if (Array.isArray(parsed)) globals.logBuffer = parsed.slice(-200);
      break;
    case 'episodeNum':
      // ID 水位只进不退，避免传入的旧值让新 ID 与已有映射冲突
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        globals.episodeNum = Math.max(globals.episodeNum || 10001, parsed);
      }
      break;
    case 'todayReqNum':
      if (Number.isSafeInteger(parsed) && parsed >= 0) globals.todayReqNum = parsed;
      break;
    default:
      if (key in BUDGETS) globals[key] = parsed;
  }
}

export function saveSnapshotKeys(keys) {
  if (!hasPersistentStore()) return false;
  const wanted = Array.isArray(keys) && keys.length ? keys : SNAPSHOT_KEYS;
  let ok = true;
  for (const key of wanted) {
    if (!(key in BUDGETS)) continue;
    if (key === 'searchCache' && searchCacheSaveSuppressed) continue;
    const raw = fitBudget(key, snapshotValue(key));
    if (raw === null) { ok = false; continue; }
    // fitBudget 已产出预算内 JSON 字符串，直接落盘，避免 parse+stringify
    // 在大响应尾部再叠两份拷贝；落盘内容与旧 writeJson 路径逐字节一致
    if (!writeRaw(SNAP_PREFIX + key, raw)) ok = false;
  }
  return ok;
}

export function saveAllSnapshots() {
  return saveSnapshotKeys(SNAPSHOT_KEYS);
}

export function restoreSnapshots() {
  if (restored) return true;
  restored = true;
  if (!hasPersistentStore()) return false;
  try {
    const animes = readJson(SNAP_PREFIX + 'animes', null);
    if (Array.isArray(animes)) globals.animes = animes;
    const episodeIds = readJson(SNAP_PREFIX + 'episodeIds', null);
    if (Array.isArray(episodeIds)) globals.episodeIds = episodeIds;
    const episodeNum = readJson(SNAP_PREFIX + 'episodeNum', null);
    if (Number.isSafeInteger(episodeNum) && episodeNum > 0) {
      globals.episodeNum = Math.max(globals.episodeNum || 10001, episodeNum);
    }
    // ID 水位不能低于已恢复映射的最大 ID，避免新 ID 与旧映射冲突
    for (const episode of globals.episodeIds || []) {
      if (Number.isSafeInteger(episode?.id)) {
        globals.episodeNum = Math.max(globals.episodeNum, episode.id);
      }
    }
    const lastSelectMap = readJson(SNAP_PREFIX + 'lastSelectMap', null);
    if (lastSelectMap && typeof lastSelectMap === 'object' && !Array.isArray(lastSelectMap)) {
      globals.lastSelectMap = new Map(Object.entries(lastSelectMap));
    }
    const reqRecords = readJson(SNAP_PREFIX + 'reqRecords', null);
    if (Array.isArray(reqRecords)) globals.reqRecords = reqRecords;
    const todayReqNum = readJson(SNAP_PREFIX + 'todayReqNum', null);
    if (Number.isSafeInteger(todayReqNum) && todayReqNum >= 0) globals.todayReqNum = todayReqNum;
    const pipelineTraces = readJson(SNAP_PREFIX + 'pipelineTraces', null);
    if (Array.isArray(pipelineTraces) && pipelineTraces.length) replaceTraceRecords(pipelineTraces);
    for (const record of globals.reqRecords || []) bumpTraceSequence(record?.requestId);
    const logBuffer = readJson(SNAP_PREFIX + 'logBuffer', null);
    if (Array.isArray(logBuffer)) globals.logBuffer = logBuffer.slice(-200);
    const searchCache = readJson(SNAP_PREFIX + 'searchCache', null);
    // 旧格式（无指纹的纯条目对象）无法确认源集合，一律丢弃，避免冒充结果
    if (searchCache && typeof searchCache === 'object' && !Array.isArray(searchCache)
      && searchCache.sourceOrder === expectedSourceOrder
      && searchCache.entries && typeof searchCache.entries === 'object') {
      globals.searchCache = new Map(Object.entries(searchCache.entries)
        .filter(([, entry]) => entry && Array.isArray(entry.results) && Number.isFinite(entry.timestamp)));
    }
    const favorites = readJson(SNAP_PREFIX + 'favoritesCache', null);
    if (favorites && typeof favorites === 'object' && !Array.isArray(favorites)) {
      loadFavorites(favorites);
    }
    globals.queryCacheInitialized = true;
    globals.queryCacheWritable = { ...(globals.queryCacheWritable || {}), [PLATFORM]: true };
    globals.favoriteCacheWritable = { ...(globals.favoriteCacheWritable || {}), [PLATFORM]: true };
    return true;
  } catch {
    return false;
  }
}

export function restoreFavorites() {
  const favorites = readJson(SNAP_PREFIX + 'favoritesCache', null);
  if (favorites && typeof favorites === 'object' && !Array.isArray(favorites)) {
    loadFavorites(favorites);
  }
  return true;
}
