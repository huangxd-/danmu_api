// Loon 版 comment-cache-store：构建时替换 danmu_api/utils/comment-cache-store.js。
// 二级弹幕缓存落 $persistentStore 临时存储（storage.js ephemeral，
// 总 1.5M 字符 / 40 条上限、按最近访问淘汰）；无 gzip，单条超 700K 字符不缓存，
// 大弹幕结果宁可每次现抓也不挤爆存储（与 danmu-lite 同一取舍）。
import { globals } from '../danmu_api/configs/globals.js';
import { log } from '../danmu_api/utils/log-util.js';
import {
  getFormattedCommentCache, getStaleCommentCacheEntry,
  getCommentCacheEntry, getCommentCacheEpoch, getCommentStaleRetentionMs,
  setCommentCache, setFormattedCommentCache,
} from '../danmu_api/utils/cache-util.js';
import { sha256, bytesToBase64, base64ToBytes } from '../danmu_api/utils/codec-util.js';
import { encodeCachedComments, decodeCachedComments } from '../danmu_api/utils/comment-cache-bundle.js';
import { getEphemeral, setEphemeral, deleteEphemeralByPrefix } from './storage.js';

const COMMENT_PREFIX = 'comment-cache:c:';
const FORMAT_PREFIX = 'comment-cache:f:';

function hashKey(text) {
  return sha256(encodeURIComponent(String(text))).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function isEnabled() {
  return globals.commentCachePersist !== false;
}

function ttlSeconds() {
  const minutes = Number(globals.commentCacheMinutes) || 0;
  return minutes <= 0 ? 0 : Math.max(60, Math.round(minutes * 60));
}

function retentionSeconds() {
  const retentionMs = getCommentStaleRetentionMs();
  return retentionMs <= 0 ? ttlSeconds() : Math.max(ttlSeconds(), Math.round(retentionMs / 1000));
}

function isFresh(ts) {
  const minutes = Number(globals.commentCacheMinutes) || 0;
  return minutes > 0 && Number.isFinite(ts) && (Date.now() - ts) <= minutes * 60_000;
}

function readPayload(key) {
  const raw = getEphemeral(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function writePayload(key, payload, ttl) {
  if (ttl <= 0) return false;
  let raw;
  try { raw = JSON.stringify(payload); } catch { return false; }
  return setEphemeral(key, raw, ttl);
}

export async function readPersistedCommentCacheState(cacheKey, { allowStale = false } = {}) {
  const epoch = getCommentCacheEpoch();
  if (!isEnabled() || !cacheKey || ttlSeconds() <= 0) return null;
  const hit = readPayload(COMMENT_PREFIX + hashKey(cacheKey));
  if (epoch !== getCommentCacheEpoch() || !hit) return null;
  const fresh = isFresh(hit.ts);
  if (!fresh && (!allowStale || !Number.isFinite(hit.ts) || Date.now() - hit.ts > getCommentStaleRetentionMs())) return null;
  const comments = Array.isArray(hit.comments) ? hit.comments
    : hit.v === 2 && typeof hit.bundle === 'string' ? decodeCachedComments(hit.bundle, hit.legacy) : null;
  const minCount = Math.max(0, globals.commentCacheMinCount || 0);
  if (!comments?.length || (fresh && minCount > 0 && comments.length < minCount)) return null;
  log('info', `[cache] L2 (loon) 命中${fresh ? 'lite' : '过期兜底'}弹幕缓存: "${cacheKey}" (${comments.length} 条)`);
  return { comments, fresh, source: 'loon', tier: 'lite', revision: hit.revision ?? null, timestamp: hit.ts, videoDuration: hit.videoDuration };
}

export async function writePersistedCommentCache(cacheKey, comments, { expectedEpoch = getCommentCacheEpoch(), revision, timestamp = Date.now(), expectedGeneration, videoDuration } = {}) {
  if (!isEnabled() || !cacheKey || !Array.isArray(comments) || comments.length === 0) return false;
  if (expectedEpoch !== getCommentCacheEpoch() || (expectedGeneration !== undefined && getCommentCacheEntry(cacheKey)?.generation !== expectedGeneration)) return false;
  const key = COMMENT_PREFIX + hashKey(cacheKey);
  const meta = { ts: timestamp, tier: 'lite', revision, videoDuration };
  try {
    const cached = encodeCachedComments(comments);
    if (cached && writePayload(key, { ...meta, v: 2, bundle: bytesToBase64(cached.bundle), legacy: cached.legacy }, retentionSeconds())) return true;
  } catch (error) {
    log('warn', `[cache] V3 缓存编码失败，保留原始弹幕: ${error?.message || error}`);
  }
  return writePayload(key, { ...meta, v: 1, comments }, retentionSeconds());
}

function serializeConverted(converted) {
  if (!converted || typeof converted !== 'object') return null;
  if (converted.type === 'binary' && converted.data instanceof Uint8Array) {
    return { type: 'binary', filename: converted.filename, dataBase64: bytesToBase64(converted.data) };
  }
  return { type: converted.type, contentType: converted.contentType, filename: converted.filename, data: converted.data };
}

function deserializeConverted(stored) {
  if (!stored || typeof stored !== 'object' || !stored.type) return null;
  if (stored.type === 'binary' && typeof stored.dataBase64 === 'string') {
    return { type: 'binary', filename: stored.filename, data: base64ToBytes(stored.dataBase64) };
  }
  return {
    type: stored.type,
    ...(stored.contentType ? { contentType: stored.contentType } : {}),
    ...(stored.filename ? { filename: stored.filename } : {}),
    data: stored.data,
  };
}

// Loon 始终只有 Lite；使用原始弹幕 revision 隔离不同代的格式产物。
function formattedKey(cacheKey, formatCacheKey, revision) {
  return FORMAT_PREFIX + hashKey(cacheKey + '\0' + formatCacheKey + (revision ? '\0' + revision : ''));
}

export async function readPersistedFormattedCache(cacheKey, formatCacheKey) {
  if (!isEnabled() || !cacheKey || !formatCacheKey || ttlSeconds() <= 0) return null;
  const entry = getCommentCacheEntry(cacheKey) || await readPersistedCommentCacheState(cacheKey);
  if (!entry) return null;
  const hit = readPayload(formattedKey(cacheKey, formatCacheKey, entry.revision));
  if (!hit || !hit.converted || !isFresh(hit.ts) || (hit.revision ?? null) !== (entry.revision ?? null)) return null;
  if (!entry.revision && hit.ts < entry.timestamp) return null;
  return deserializeConverted(hit.converted);
}

export async function writePersistedFormattedCache(cacheKey, formatCacheKey, converted, { expectedEpoch = getCommentCacheEpoch(), revision = getCommentCacheEntry(cacheKey)?.revision } = {}) {
  if (!isEnabled() || !cacheKey || !formatCacheKey || !converted) return false;
  if (expectedEpoch !== getCommentCacheEpoch()) return false;
  const serialized = serializeConverted(converted);
  if (!serialized) return false;
  return writePayload(
    formattedKey(cacheKey, formatCacheKey, revision),
    { v: 1, ts: Date.now(), tier: 'lite', revision, converted: serialized },
    ttlSeconds(),
  );
}

export async function getCommentCacheStateWithL2(cacheKey) {
  const epoch = getCommentCacheEpoch();
  const l1Fresh = getCommentCacheEntry(cacheKey);
  if (l1Fresh) return { comments: l1Fresh.comments, staleComments: null, revision: l1Fresh.revision, videoDuration: l1Fresh.videoDuration };
  const l1Stale = getStaleCommentCacheEntry(cacheKey);
  const l2 = await readPersistedCommentCacheState(cacheKey, { allowStale: true });
  if (epoch !== getCommentCacheEpoch()) return { comments: null, staleComments: null };
  const current = getCommentCacheEntry(cacheKey);
  if (current) return { comments: current.comments, staleComments: null, revision: current.revision, videoDuration: current.videoDuration };
  if (l2?.fresh) {
    setCommentCache(cacheKey, l2.comments, { tier: 'lite', expectedEpoch: epoch, revision: l2.revision, timestamp: l2.timestamp, videoDuration: l2.videoDuration });
    return { comments: l2.comments, staleComments: null, revision: l2.revision, videoDuration: l2.videoDuration };
  }
  const stale = l1Stale && (!l2 || l1Stale.timestamp >= l2.timestamp) ? l1Stale : l2;
  return { comments: null, staleComments: stale?.comments ?? null, revision: stale?.revision,
    videoDuration: stale?.videoDuration, expired: Boolean(stale && !isFresh(stale.timestamp)) };
}

export async function getCommentCacheWithL2(cacheKey) {
  const { comments } = await getCommentCacheStateWithL2(cacheKey);
  return comments;
}

export async function getFormattedCommentCacheWithL2(cacheKey, formatCacheKey) {
  const l1 = getFormattedCommentCache(cacheKey, formatCacheKey);
  if (l1 !== null) return l1;
  const entry = getCommentCacheEntry(cacheKey);
  if (!entry) return null;
  const l2 = await readPersistedFormattedCache(cacheKey, formatCacheKey);
  if (!l2) return null;
  const stored = setFormattedCommentCache(cacheKey, formatCacheKey, l2, {
    tier: 'lite',
    expectedGeneration: entry.generation,
  });
  return stored ? { result: l2, tier: 'lite', generation: entry.generation, commentTier: 'lite' } : null;
}

export async function clearPersistedCommentCache() {
  deleteEphemeralByPrefix(COMMENT_PREFIX);
  deleteEphemeralByPrefix(FORMAT_PREFIX);
}
