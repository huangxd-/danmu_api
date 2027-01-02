// 插件共用层（Loon/Shadowrocket/Quantumult X）redis-util + local-redis-util（构建时两条原路径都映射到本文件）：
// 没有 Upstash/本地 Redis，持久化后端是 $persistentStore（见 persistence.js）。
// globals.redisValid=true 表示「持久化后端可用」——收藏开放、本地弹幕 UI
// 存储就绪等判断都以它为准；实际读写全部落本地存储，不发 Redis 网络请求。
import { globals } from '../danmu_api/configs/globals.js';
import { restoreSnapshots, restoreFavorites, saveSnapshotKeys, saveAllSnapshots, applySnapshotValue } from './persistence.js';
import { getEphemeral, setEphemeral, deleteEphemeralByPrefix, hasPersistentStore } from './storage.js';

// 业务键（animes/episodeIds/lastSelectMap/favoritesCache 等）直接落快照，
// 其余键走带 TTL 的临时存储。local-redis 侧的键集不含 searchCache（与合并前一致）。
const SNAPSHOT_KEYS = [
  'animes', 'episodeIds', 'episodeNum', 'reqRecords', 'pipelineTraces',
  'lastSelectMap', 'todayReqNum', 'favoritesCache', 'favoriteCache', 'logBuffer',
];
const REDIS_SNAPSHOT_KEY_SET = new Set([...SNAPSHOT_KEYS, 'searchCache']);
const LOCAL_SNAPSHOT_KEY_SET = new Set(SNAPSHOT_KEYS);
const normalizeSnapshotKey = key => (key === 'favoriteCache' ? 'favoritesCache' : key);
const rawValue = value => (typeof value === 'string' ? value : JSON.stringify(value));

function makeKeyApi(prefix, snapshotKeySet) {
  return {
    // 快照键由 restoreSnapshots 统一恢复，单键读恒为 null（与合并前一致）
    async get(key) {
      return snapshotKeySet.has(key) ? null : getEphemeral(`${prefix}:${key}`);
    },
    async set(key, value) {
      // 快照键按传入值更新 globals 再落盘（Map/对象原值或 pipeline 的
      // JSON 字符串都认），不能只落 globals 旧值把传入值静默丢掉
      if (snapshotKeySet.has(key)) {
        const normalized = normalizeSnapshotKey(key);
        applySnapshotValue(normalized, value);
        return saveSnapshotKeys([normalized]).ok;
      }
      return setEphemeral(`${prefix}:${key}`, rawValue(value), 30 * 24 * 3600);
    },
    async setWithExpiry(key, value, expirySeconds) {
      return setEphemeral(`${prefix}:${key}`, rawValue(value), expirySeconds);
    },
  };
}

const redisKeys = makeKeyApi('redis', REDIS_SNAPSHOT_KEY_SET);
const localKeys = makeKeyApi('local-redis', LOCAL_SNAPSHOT_KEY_SET);

async function setEphemeralChecked(key, value, expirySeconds, { maxBytes } = {}) {
  if (maxBytes && typeof value === 'string' && value.length > maxBytes) return false;
  return setEphemeral(key, value, expirySeconds);
}

const updateCaches = ({ keys } = {}) =>
  (keys?.length ? saveSnapshotKeys(keys.map(normalizeSnapshotKey)) : saveAllSnapshots()).ok;

// ---- redis-util 导出面 ----
export async function pingRedis() { return hasPersistentStore(); }
export const getRedisKey = redisKeys.get;
export const setRedisKey = redisKeys.set;
export const setRedisKeyWithExpiry = redisKeys.setWithExpiry;
export async function getUpstashEphemeral(key) { return getEphemeral(key); }
export const setUpstashEphemeral = setEphemeralChecked;
export async function deleteUpstashByPrefix(prefix) { return deleteEphemeralByPrefix(prefix); }

export async function runPipeline(commands) {
  const results = [];
  for (const command of commands || []) {
    const [op, key, value] = command;
    if (String(op).toUpperCase() === 'GET') results.push({ result: await getRedisKey(key) });
    else if (String(op).toUpperCase() === 'SET') results.push({ result: (await setRedisKey(key, value)) ? 'OK' : null });
    else results.push({ result: null });
  }
  return results;
}

export async function initializePersistentCaches() { return restoreSnapshots(); }
export async function getRedisCaches() { return restoreSnapshots(); }
export async function getFavoriteCachesFromRedis() { return restoreFavorites(); }
export const updateRedisCaches = updateCaches;

export async function judgeRedisValid() {
  globals.redisValid = hasPersistentStore();
  return globals.redisValid;
}

// ---- local-redis-util 导出面 ----
export const getLocalRedisKey = localKeys.get;
export const setLocalRedisKey = localKeys.set;
export const setLocalRedisKeyWithExpiry = localKeys.setWithExpiry;
export async function getLocalRedisEphemeral(key) { return getEphemeral(key); }
export const setLocalRedisEphemeral = setEphemeralChecked;
export async function deleteLocalRedisByPrefix(prefix) { return deleteEphemeralByPrefix(prefix); }
export async function getLocalRedisCaches() { return restoreSnapshots(); }
export const updateLocalRedisCaches = updateCaches;

export async function judgeLocalRedisValid() {
  globals.localRedisValid = false; // 无本地 Redis；持久化走 redis-util 的快照后端
  return false;
}

export async function closeLocalRedisConnection() {}
export { hasPersistentStore };
