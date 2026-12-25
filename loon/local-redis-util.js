// Loon 版 local-redis-util：构建时替换 danmu_api/utils/local-redis-util.js。
// 无本地 Redis 服务，全部委托 $persistentStore 快照/临时存储（同 redis-util）。
import { globals } from '../danmu_api/configs/globals.js';
import { restoreSnapshots, saveSnapshotKeys, saveAllSnapshots } from './persistence.js';
import { getEphemeral, setEphemeral, deleteEphemeralByPrefix, hasPersistentStore } from './storage.js';

const SNAPSHOT_KEY_SET = new Set([
  'animes', 'episodeIds', 'episodeNum', 'reqRecords', 'pipelineTraces',
  'lastSelectMap', 'todayReqNum', 'favoritesCache', 'favoriteCache', 'logBuffer',
]);

function normalizeSnapshotKey(key) {
  return key === 'favoriteCache' ? 'favoritesCache' : key;
}

export async function getLocalRedisKey(key) {
  if (SNAPSHOT_KEY_SET.has(key)) return null;
  return getEphemeral(`local-redis:${key}`);
}

export async function setLocalRedisKey(key, value) {
  if (SNAPSHOT_KEY_SET.has(key)) return saveSnapshotKeys([normalizeSnapshotKey(key)]);
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return setEphemeral(`local-redis:${key}`, raw, 30 * 24 * 3600);
}

export async function setLocalRedisKeyWithExpiry(key, value, expirySeconds) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  return setEphemeral(`local-redis:${key}`, raw, expirySeconds);
}

export async function getLocalRedisEphemeral(key) {
  return getEphemeral(key);
}

export async function setLocalRedisEphemeral(key, value, expirySeconds, { maxBytes } = {}) {
  if (maxBytes && typeof value === 'string' && value.length > maxBytes) return false;
  return setEphemeral(key, value, expirySeconds);
}

export async function deleteLocalRedisByPrefix(prefix) {
  return deleteEphemeralByPrefix(prefix);
}

export async function getLocalRedisCaches() {
  return restoreSnapshots();
}

export async function updateLocalRedisCaches({ keys } = {}) {
  return keys?.length ? saveSnapshotKeys(keys.map(normalizeSnapshotKey)) : saveAllSnapshots();
}

export async function judgeLocalRedisValid() {
  globals.localRedisValid = false; // 无本地 Redis；持久化走 redis-util 的快照后端
  return false;
}

export async function closeLocalRedisConnection() {}

export { hasPersistentStore };
