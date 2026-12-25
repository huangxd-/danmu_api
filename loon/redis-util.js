// Loon 版 redis-util：构建时替换 danmu_api/utils/redis-util.js。
// 没有 Upstash Redis；持久化后端是 $persistentStore（见 persistence.js）。
// globals.redisValid=true 在此表示「持久化后端可用」——收藏开放、
// 本地弹幕 UI 存储就绪等判断都以它为准（favorite-api/system-api），
// 实际读写全部落本地存储，不发任何 Redis 网络请求。
import { globals } from '../danmu_api/configs/globals.js';
import { restoreSnapshots, restoreFavorites, saveSnapshotKeys, saveAllSnapshots } from './persistence.js';
import { getEphemeral, setEphemeral, deleteEphemeralByPrefix, hasPersistentStore } from './storage.js';

export async function pingRedis() {
  return hasPersistentStore();
}

// 业务键（animes/episodeIds/lastSelectMap/favoritesCache 等）直接落快照；
// 其余键走带 TTL 的临时存储。
const SNAPSHOT_KEY_SET = new Set([
  'animes', 'episodeIds', 'episodeNum', 'reqRecords', 'pipelineTraces',
  'lastSelectMap', 'todayReqNum', 'favoritesCache', 'favoriteCache', 'logBuffer', 'searchCache',
]);

function normalizeSnapshotKey(key) {
  return key === 'favoriteCache' ? 'favoritesCache' : key;
}

export async function getRedisKey(key) {
  if (SNAPSHOT_KEY_SET.has(key)) return null; // 快照由 restoreSnapshots 统一恢复
  return getEphemeral(`redis:${key}`);
}

export async function setRedisKey(key, value) {
  if (SNAPSHOT_KEY_SET.has(key)) {
    // 调用方已把新值写进 globals（如 lastSelectMap），这里只负责落盘
    return saveSnapshotKeys([normalizeSnapshotKey(key)]);
  }
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return setEphemeral(`redis:${key}`, raw, 30 * 24 * 3600);
}

export async function setRedisKeyWithExpiry(key, value, expirySeconds) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return setEphemeral(`redis:${key}`, raw, expirySeconds);
}

export async function getUpstashEphemeral(key) {
  return getEphemeral(key);
}

export async function setUpstashEphemeral(key, value, expirySeconds, { maxBytes } = {}) {
  if (maxBytes && typeof value === 'string' && value.length > maxBytes) return false;
  return setEphemeral(key, value, expirySeconds);
}

export async function deleteUpstashByPrefix(prefix) {
  return deleteEphemeralByPrefix(prefix);
}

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

export async function initializePersistentCaches() {
  return restoreSnapshots();
}

export async function getRedisCaches() {
  return restoreSnapshots();
}

export async function getFavoriteCachesFromRedis() {
  return restoreFavorites();
}

export async function updateRedisCaches({ keys } = {}) {
  return keys?.length ? saveSnapshotKeys(keys.map(normalizeSnapshotKey)) : saveAllSnapshots();
}

export async function judgeRedisValid() {
  globals.redisValid = hasPersistentStore();
  return globals.redisValid;
}
