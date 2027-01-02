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
// 脏标记基线：restore 成功接受的快照、以及每次成功落盘后，记录该键的
// 结构指纹；saveAllSnapshots 只落指纹变化的键，未变更键跳过 stringify
// 与写入（大 comment 尾部不再全量序列化 10 个键叠峰值）。核心状态被
// 多处直接 mutate、无统一写入入口，指纹用容器/首尾元素引用 + 长度、
// ID 和、时间戳和等廉价字段判脏（O(条目数) 而非 O(字节数)）；无基线
// （首次运行/快照缺失或被丢弃/上次写失败）一律判脏，宁多落不漏落。
const baselines = new Map();

function keyHash(map) {
  let hash = 0x811c9dc5;
  for (const key of map.keys()) {
    const text = String(key);
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x2f;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const len = value => (Array.isArray(value) || typeof value === 'string' ? value.length : 0);

// 返回 { ref, first, last, sig }；形状不符返回 null（调用方判脏）
function fingerprint(key) {
  switch (key) {
    case 'episodeNum':
    case 'todayReqNum':
      return { ref: null, first: null, last: null, sig: String(globals[key] ?? '') };
    case 'animes': {
      const list = globals.animes;
      if (!Array.isArray(list)) return null;
      let ids = 0; let episodes = 0; let details = 0; let titles = 0;
      for (const anime of list) {
        ids += num(anime?.animeId);
        episodes += num(anime?.episodeCount);
        details += len(anime?.details);
        titles += len(anime?.animeTitle) + len(anime?.title);
      }
      return { ref: list, first: list[0] ?? null, last: list[list.length - 1] ?? null,
        sig: `${list.length}|${ids}|${episodes}|${details}|${titles}` };
    }
    case 'episodeIds': {
      const list = globals.episodeIds;
      if (!Array.isArray(list)) return null;
      let ids = 0; let urls = 0; let titles = 0;
      for (const episode of list) {
        ids += num(episode?.id);
        urls += len(episode?.url);
        titles += len(episode?.title);
      }
      return { ref: list, first: list[0] ?? null, last: list[list.length - 1] ?? null,
        sig: `${list.length}|${ids}|${urls}|${titles}` };
    }
    case 'reqRecords': {
      const list = globals.reqRecords;
      if (!Array.isArray(list)) return null;
      const window = list.slice(-(globals.MAX_RECORDS || 100));
      const last = window[window.length - 1];
      return { ref: list, first: window[0] ?? null, last: last ?? null,
        sig: `${window.length}|${window[0]?.requestId ?? ''}|${last?.requestId ?? ''}|${num(last?.duration)}|${last?.status ?? ''}` };
    }
    case 'pipelineTraces': {
      const list = getTraceRecords();
      if (!Array.isArray(list)) return null;
      const last = list[list.length - 1];
      return { ref: list, first: list[0] ?? null, last: last ?? null,
        sig: `${list.length}|${list[0]?.id ?? ''}|${last?.id ?? ''}|${len(last?.steps)}` };
    }
    case 'lastSelectMap': {
      const map = globals.lastSelectMap;
      if (!(map instanceof Map)) return null;
      let animeIds = 0; let extras = 0;
      for (const value of map.values()) {
        animeIds += len(value?.animeIds);
        extras += len(value?.prefer) + Object.keys(value?.preferBySeason || {}).length
          + Object.keys(value?.offsets || {}).length
          + Object.keys(value?.explicitBySeason || {}).length;
      }
      return { ref: map, first: null, last: null, sig: `${map.size}|${keyHash(map)}|${animeIds}|${extras}` };
    }
    case 'favoritesCache': {
      const map = globals.favoriteCache;
      if (!(map instanceof Map)) return null;
      let stamps = 0; let sizes = 0; let schedules = 0;
      for (const entry of map.values()) {
        stamps += num(entry?.timestamp) + num(entry?.lastRefreshAt);
        sizes += len(entry?.results) + len(entry?.details);
        const schedule = entry?.refreshSchedule;
        if (schedule) {
          schedules += num(schedule.nextRunAt) + num(schedule.retryAt)
            + num(schedule.lastRunAt) + len(schedule.lastStatus) + len(schedule.lastError);
        }
      }
      return { ref: map, first: null, last: null,
        sig: `${map.size}|${keyHash(map)}|${stamps}|${sizes}|${schedules}` };
    }
    case 'logBuffer': {
      const list = globals.logBuffer;
      if (!Array.isArray(list)) return null;
      const window = list.slice(-200);
      const last = window[window.length - 1];
      return { ref: list, first: window[0] ?? null, last: last ?? null,
        sig: `${window.length}|${window[0]?.timestamp ?? ''}|${last?.timestamp ?? ''}|${len(last?.message)}` };
    }
    case 'searchCache': {
      const map = globals.searchCache;
      if (!(map instanceof Map)) return null;
      let stamps = 0; let sizes = 0; let years = 0;
      for (const entry of map.values()) {
        stamps += num(entry?.timestamp);
        sizes += len(entry?.results);
        years += num(entry?.matchRequestYear) + len(entry?.searchCacheTitle);
      }
      return { ref: map, first: null, last: null,
        sig: `${expectedSourceOrder}|${map.size}|${keyHash(map)}|${stamps}|${sizes}|${years}` };
    }
    default:
      return null;
  }
}

function captureBaseline(key) {
  const fp = fingerprint(key);
  if (fp) baselines.set(key, fp);
  else baselines.delete(key);
}

function isDirty(key) {
  const base = baselines.get(key);
  if (!base) return true;
  const fp = fingerprint(key);
  if (!fp) return true;
  return fp.ref !== base.ref || fp.first !== base.first
    || fp.last !== base.last || fp.sig !== base.sig;
}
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

// 返回 { ok, failedKeys, savedKeys, totalKeys }：checkpoint 带失败键名
// 定位 $prefs/$persistentStore 容量问题（只回聚合布尔时哪个键写失败
// 看不出来），savedKeys/totalKeys 供真机确认脏标记实际落了几键；
// 布尔语义调用方取 .ok。显式指定 keys（业务中途单键保存、清缓存
// force 更新）一律强制落盘；dirtyOnly 时只落指纹变化的键。
export function saveSnapshotKeys(keys, { dirtyOnly = false } = {}) {
  const wanted = (Array.isArray(keys) && keys.length ? keys : SNAPSHOT_KEYS)
    .filter(key => key in BUDGETS);
  if (!hasPersistentStore()) {
    return { ok: false, failedKeys: wanted, savedKeys: 0, totalKeys: wanted.length };
  }
  const failedKeys = [];
  let savedKeys = 0;
  for (const key of wanted) {
    if (key === 'searchCache' && searchCacheSaveSuppressed) continue;
    if (dirtyOnly && !isDirty(key)) continue;
    const raw = fitBudget(key, snapshotValue(key));
    if (raw === null) { failedKeys.push(key); continue; }
    // fitBudget 已产出预算内 JSON 字符串，直接落盘，避免 parse+stringify
    // 在大响应尾部再叠两份拷贝；落盘内容与旧 writeJson 路径逐字节一致
    if (!writeRaw(SNAP_PREFIX + key, raw)) { failedKeys.push(key); continue; }
    savedKeys++;
    // 写成功才更新基线：失败键保持脏，尾部 saveAll 会重试
    captureBaseline(key);
  }
  return { ok: failedKeys.length === 0, failedKeys, savedKeys, totalKeys: wanted.length };
}

export function saveAllSnapshots() {
  return saveSnapshotKeys(SNAPSHOT_KEYS, { dirtyOnly: true });
}

export function restoreSnapshots() {
  if (restored) return true;
  restored = true;
  if (!hasPersistentStore()) return false;
  try {
    // 成功接受的快照才记脏标记基线；缺失/形状不符/被丢弃（如
    // searchCache 源指纹不一致）不记基线，尾部落盘会全量覆盖旧值
    const accepted = new Set();
    const animes = readJson(SNAP_PREFIX + 'animes');
    if (Array.isArray(animes)) { globals.animes = animes; accepted.add('animes'); }
    const episodeIds = readJson(SNAP_PREFIX + 'episodeIds');
    if (Array.isArray(episodeIds)) { globals.episodeIds = episodeIds; accepted.add('episodeIds'); }
    const episodeNum = readJson(SNAP_PREFIX + 'episodeNum');
    if (Number.isSafeInteger(episodeNum) && episodeNum > 0) {
      globals.episodeNum = Math.max(globals.episodeNum || 10001, episodeNum);
      accepted.add('episodeNum');
    }
    // ID 水位不能低于已恢复映射的最大 ID，避免新 ID 与旧映射冲突
    for (const episode of globals.episodeIds || []) {
      if (Number.isSafeInteger(episode?.id)) {
        globals.episodeNum = Math.max(globals.episodeNum, episode.id);
      }
    }
    const lastSelectMap = readJson(SNAP_PREFIX + 'lastSelectMap');
    if (lastSelectMap && typeof lastSelectMap === 'object' && !Array.isArray(lastSelectMap)) {
      globals.lastSelectMap = new Map(Object.entries(lastSelectMap));
      accepted.add('lastSelectMap');
    }
    const reqRecords = readJson(SNAP_PREFIX + 'reqRecords');
    if (Array.isArray(reqRecords)) { globals.reqRecords = reqRecords; accepted.add('reqRecords'); }
    const todayReqNum = readJson(SNAP_PREFIX + 'todayReqNum');
    if (Number.isSafeInteger(todayReqNum) && todayReqNum >= 0) {
      globals.todayReqNum = todayReqNum;
      accepted.add('todayReqNum');
    }
    const pipelineTraces = readJson(SNAP_PREFIX + 'pipelineTraces');
    if (Array.isArray(pipelineTraces)) {
      if (pipelineTraces.length) replaceTraceRecords(pipelineTraces);
      accepted.add('pipelineTraces');
    }
    for (const record of globals.reqRecords || []) bumpTraceSequence(record?.requestId);
    const logBuffer = readJson(SNAP_PREFIX + 'logBuffer');
    if (Array.isArray(logBuffer)) { globals.logBuffer = logBuffer.slice(-200); accepted.add('logBuffer'); }
    const searchCache = readJson(SNAP_PREFIX + 'searchCache');
    // 旧格式（无指纹的纯条目对象）无法确认源集合，一律丢弃，避免冒充结果
    if (searchCache && typeof searchCache === 'object' && !Array.isArray(searchCache)
      && searchCache.sourceOrder === expectedSourceOrder
      && searchCache.entries && typeof searchCache.entries === 'object') {
      globals.searchCache = new Map(Object.entries(searchCache.entries)
        .filter(([, entry]) => entry && Array.isArray(entry.results) && Number.isFinite(entry.timestamp)));
      accepted.add('searchCache');
    }
    const favorites = readJson(SNAP_PREFIX + 'favoritesCache');
    if (favorites && typeof favorites === 'object' && !Array.isArray(favorites)) {
      loadFavorites(favorites);
      accepted.add('favoritesCache');
    }
    globals.queryCacheInitialized = true;
    globals.queryCacheWritable = { ...(globals.queryCacheWritable || {}), [PLATFORM]: true };
    globals.favoriteCacheWritable = { ...(globals.favoriteCacheWritable || {}), [PLATFORM]: true };
    // 基线取恢复后状态：episodeNum 取 max、logBuffer 截尾、收藏归一化
    // 等恢复期变换下次恢复会重演，不必为此多落一轮
    for (const key of SNAPSHOT_KEYS) {
      if (accepted.has(key)) captureBaseline(key);
      else baselines.delete(key);
    }
    return true;
  } catch {
    baselines.clear();
    return false;
  }
}

export function restoreFavorites() {
  const favorites = readJson(SNAP_PREFIX + 'favoritesCache');
  if (favorites && typeof favorites === 'object' && !Array.isArray(favorites)) {
    loadFavorites(favorites);
    captureBaseline('favoritesCache');
  } else {
    baselines.delete('favoritesCache');
  }
  return true;
}
