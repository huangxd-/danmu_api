import { globals } from '../configs/globals.js';
import { log } from './log-util.js';
import { base64ToBytes, bytesToBase64 } from './codec-util.js';
import {
  getCommentCache,
  getCommentCacheEntry,
  getCommentCacheEpoch,
  getCommentStaleRetentionMs,
  getFormattedCommentCache,
  getStaleCommentCache,
  setCommentCache,
  setFormattedCommentCache,
} from './cache-util.js';
import { deleteUpstashByPrefix, getUpstashEphemeral, setUpstashEphemeral } from './redis-util.js';

const CACHE_KEY_PREFIX = 'danmu:v1:';
const COMMENT_KEY_PREFIX = `${CACHE_KEY_PREFIX}c:`;
const FORMAT_KEY_PREFIX = `${CACHE_KEY_PREFIX}f:`;
const GZIP_REDIS_PREFIX = 'gz:';
const RAW_REDIS_PREFIX = 'raw:';
const MAX_DISK_CACHE_FILES = 200;
const DISK_SWEEP_INTERVAL_MS = 30_000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let nodeModulesPromise = null;
let localRedisModulePromise = null;
let lastDiskSweepAt = 0;
let fileSeq = 0;
const pendingPersistenceWrites = new Set();

function trackPersistenceWrite(write) {
  const promise = Promise.resolve().then(write);
  pendingPersistenceWrites.add(promise);
  promise.then(
    () => pendingPersistenceWrites.delete(promise),
    () => pendingPersistenceWrites.delete(promise),
  );
  return promise;
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

async function getNodeModules() {
  if (!isNodeRuntime()) return null;
  if (!nodeModulesPromise) {
    nodeModulesPromise = Promise.all([
      import('node:fs/promises'),
      import('node:path'),
      import('node:zlib'),
      import('node:crypto'),
      import('node:util'),
    ])
      .then(([fs, path, zlib, crypto, util]) => ({
        fs,
        path,
        gzipAsync: util.promisify(zlib.gzip),
        gunzipAsync: util.promisify(zlib.gunzip),
        createHash: crypto.createHash,
      }))
      .catch(() => null);
  }
  return nodeModulesPromise;
}

async function getLocalRedisModule() {
  if (!isNodeRuntime()) return null;
  if (!localRedisModulePromise) {
    localRedisModulePromise = import('./local-redis-util.js').catch(() => null);
  }
  return localRedisModulePromise;
}

async function sha256Hex(value) {
  const text = String(value);
  const nodeMods = await getNodeModules();
  if (nodeMods) {
    return nodeMods.createHash('sha256').update(text).digest('hex');
  }
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(text));
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function readStreamToBytes(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function gzipBytes(bytes) {
  const nodeMods = await getNodeModules();
  if (nodeMods) {
    const buf = await nodeMods.gzipAsync(bytes, { level: 6 });
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  if (typeof CompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return readStreamToBytes(stream);
  }
  return null;
}

async function gunzipBytes(bytes) {
  const nodeMods = await getNodeModules();
  if (nodeMods) {
    const buf = await nodeMods.gunzipAsync(bytes);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return readStreamToBytes(stream);
  }
  return null;
}

function isGzipMagic(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function encodePayload(obj) {
  const json = JSON.stringify(obj);
  const rawBytes = textEncoder.encode(json);
  try {
    const compressed = await gzipBytes(rawBytes);
    if (compressed && compressed.byteLength < rawBytes.byteLength) {
      return {
        diskBytes: compressed,
        redisValue: `${GZIP_REDIS_PREFIX}${bytesToBase64(compressed)}`,
      };
    }
  } catch (error) {
    log('warn', `[cache] gzip 压缩失败，回退未压缩 JSON: ${error?.message || error}`);
  }
  return {
    diskBytes: rawBytes,
    redisValue: `${RAW_REDIS_PREFIX}${json}`,
  };
}

async function decodeDiskPayload(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return null;
  try {
    const rawBytes = isGzipMagic(bytes) ? await gunzipBytes(bytes) : bytes;
    if (!rawBytes) return null;
    return JSON.parse(textDecoder.decode(rawBytes));
  } catch {
    return null;
  }
}

async function decodeRedisPayload(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    if (value.startsWith(GZIP_REDIS_PREFIX)) {
      const compressed = base64ToBytes(value.slice(GZIP_REDIS_PREFIX.length));
      const rawBytes = await gunzipBytes(compressed);
      if (!rawBytes) return null;
      return JSON.parse(textDecoder.decode(rawBytes));
    }
    if (value.startsWith(RAW_REDIS_PREFIX)) {
      return JSON.parse(value.slice(RAW_REDIS_PREFIX.length));
    }
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function getCacheTtlSeconds() {
  const minutes = Number(globals.commentCacheMinutes) || 0;
  if (minutes <= 0) return 0;
  return Math.max(60, Math.round(minutes * 60));
}

function getStaleRetentionSeconds() {
  const retentionMs = getCommentStaleRetentionMs();
  if (retentionMs <= 0) return 0;
  return Math.max(getCacheTtlSeconds(), Math.round(retentionMs / 1000));
}

function isTimestampFresh(ts) {
  if (!Number.isFinite(ts)) return false;
  const minutes = Number(globals.commentCacheMinutes) || 0;
  if (minutes <= 0) return false;
  return (Date.now() - ts) <= minutes * 60_000;
}

function isTimestampWithinRetention(ts) {
  if (!Number.isFinite(ts)) return false;
  const retentionMs = getCommentStaleRetentionMs();
  if (retentionMs <= 0) return false;
  return (Date.now() - ts) <= retentionMs;
}

function canUseDiskCommentCache() {
  return isNodeRuntime()
    && globals.deployPlatform === 'node'
    && globals.localCacheValid === true
    && globals.localCacheEnabled !== false;
}

function canUseLocalRedisCommentCache() {
  return isNodeRuntime()
    && globals.deployPlatform === 'node'
    && globals.localRedisValid === true
    && Boolean(globals.localRedisUrl);
}

function canUseUpstashCommentCache() {
  return globals.redisValid === true
    && Boolean(globals.redisUrl)
    && Boolean(globals.redisToken);
}

async function getDiskCacheDir() {
  const nodeMods = await getNodeModules();
  if (!nodeMods) return null;
  return nodeMods.path.resolve(process.cwd(), '.cache', 'comment-cache');
}

async function readDiskFile(fileName) {
  if (!canUseDiskCommentCache()) return null;
  const nodeMods = await getNodeModules();
  const dir = await getDiskCacheDir();
  if (!nodeMods || !dir) return null;
  const target = nodeMods.path.join(dir, fileName);
  try {
    const buf = await nodeMods.fs.readFile(target);
    return decodeDiskPayload(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      log('warn', `[cache] 读取磁盘弹幕缓存失败 (${fileName}): ${error.message}`);
    }
    return null;
  }
}

async function sweepDiskCacheIfNeeded(dir, nodeMods) {
  const now = Date.now();
  if (now - lastDiskSweepAt < DISK_SWEEP_INTERVAL_MS) return;
  lastDiskSweepAt = now;
  const commentRetentionMs = Math.max(60_000, getCommentStaleRetentionMs() || ((Number(globals.commentCacheMinutes) || 3) * 60_000));
  const formatTtlMs = Math.max(60_000, (Number(globals.commentCacheMinutes) || 3) * 60_000);
  try {
    const entries = await nodeMods.fs.readdir(dir);
    const cacheFiles = entries.filter(name => name.endsWith('.gz'));
    const stats = [];
    for (const name of cacheFiles) {
      const fullPath = nodeMods.path.join(dir, name);
      try {
        const st = await nodeMods.fs.stat(fullPath);
        const expiryMs = name.startsWith('c-') ? commentRetentionMs : formatTtlMs;
        if (now - st.mtimeMs > expiryMs) {
          await nodeMods.fs.unlink(fullPath).catch(() => {});
        } else {
          stats.push({ fullPath, mtimeMs: st.mtimeMs });
        }
      } catch {}
    }
    if (stats.length > MAX_DISK_CACHE_FILES) {
      stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = stats.length - MAX_DISK_CACHE_FILES;
      for (let i = 0; i < excess; i++) {
        await nodeMods.fs.unlink(stats[i].fullPath).catch(() => {});
      }
    }
  } catch {}
}

async function writeDiskFile(fileName, bytes) {
  if (!canUseDiskCommentCache()) return false;
  const nodeMods = await getNodeModules();
  const dir = await getDiskCacheDir();
  if (!nodeMods || !dir) return false;
  try {
    await nodeMods.fs.mkdir(dir, { recursive: true });
    const target = nodeMods.path.join(dir, fileName);
    const tmp = `${target}.tmp-${process.pid}-${++fileSeq}`;
    try {
      await nodeMods.fs.writeFile(tmp, bytes);
      await nodeMods.fs.rename(tmp, target);
    } finally {
      await nodeMods.fs.unlink(tmp).catch(() => {});
    }
    await sweepDiskCacheIfNeeded(dir, nodeMods);
    return true;
  } catch (error) {
    log('warn', `[cache] 写入磁盘弹幕缓存失败 (${fileName}): ${error.message}`);
    return false;
  }
}

async function readLayeredPayload(redisKey, diskFileName, { allowStale = false } = {}) {
  const checkTs = allowStale ? isTimestampWithinRetention : isTimestampFresh;

  if (canUseLocalRedisCommentCache()) {
    const localRedis = await getLocalRedisModule();
    if (localRedis) {
      const raw = await localRedis.getLocalRedisEphemeral(redisKey);
      const parsed = await decodeRedisPayload(raw);
      if (parsed && checkTs(parsed.ts)) {
        return { payload: parsed, source: 'localRedis', fresh: isTimestampFresh(parsed.ts) };
      }
    }
  }

  if (canUseDiskCommentCache()) {
    const parsed = await readDiskFile(diskFileName);
    if (parsed && checkTs(parsed.ts)) {
      return { payload: parsed, source: 'file', fresh: isTimestampFresh(parsed.ts) };
    }
  }

  if (canUseUpstashCommentCache()) {
    const raw = await getUpstashEphemeral(redisKey);
    const parsed = await decodeRedisPayload(raw);
    if (parsed && checkTs(parsed.ts)) {
      return { payload: parsed, source: 'upstash', fresh: isTimestampFresh(parsed.ts) };
    }
  }

  return null;
}

async function writeLayeredPayload(redisKey, diskFileName, payload, { ttlSecondsOverride, expectedEpoch } = {}) {
  const ttlSeconds = ttlSecondsOverride ?? getCacheTtlSeconds();
  if (ttlSeconds <= 0) return false;
  const useLocalRedis = canUseLocalRedisCommentCache();
  const useDisk = canUseDiskCommentCache();
  const useUpstash = canUseUpstashCommentCache();
  if (!useLocalRedis && !useDisk && !useUpstash) return false;

  const { diskBytes, redisValue } = await encodePayload(payload);
  if (expectedEpoch !== undefined && expectedEpoch !== getCommentCacheEpoch()) return false;
  const tasks = [];

  if (useLocalRedis) {
    tasks.push(
      getLocalRedisModule().then(mod =>
        mod ? mod.setLocalRedisEphemeral(redisKey, redisValue, ttlSeconds) : false,
      ),
    );
  }
  if (useDisk) {
    tasks.push(writeDiskFile(diskFileName, diskBytes));
  }
  if (useUpstash) {
    tasks.push(setUpstashEphemeral(redisKey, redisValue, ttlSeconds));
  }

  const results = await Promise.allSettled(tasks);
  return results.some(res => res.status === 'fulfilled' && res.value === true);
}

function isCommentCachePersistEnabled() {
  return globals.commentCachePersist !== false;
}

export async function readPersistedCommentCacheState(cacheKey, { allowStale = false } = {}) {
  const cacheEpoch = getCommentCacheEpoch();
  if (!isCommentCachePersistEnabled() || !cacheKey || getCacheTtlSeconds() <= 0) return null;
  if (!canUseLocalRedisCommentCache() && !canUseDiskCommentCache() && !canUseUpstashCommentCache()) {
    return null;
  }

  const hash = await sha256Hex(cacheKey);
  const redisKey = `${COMMENT_KEY_PREFIX}${hash}`;
  const diskFileName = `c-${hash}.gz`;
  const hit = await readLayeredPayload(redisKey, diskFileName, { allowStale });
  if (cacheEpoch !== getCommentCacheEpoch() || !hit || !Array.isArray(hit.payload?.comments)) return null;

  const comments = hit.payload.comments;
  const minCount = Math.max(0, globals.commentCacheMinCount || 0);
  if (comments.length === 0 || (hit.fresh && minCount > 0 && comments.length < minCount)) {
    return null;
  }

  // Upstash 命中新鲜缓存时顺带回填更快的本地层，避免后续请求再跨公网读 Redis。
  if (hit.fresh && hit.source === 'upstash' && (canUseDiskCommentCache() || canUseLocalRedisCommentCache())) {
    const retentionSeconds = getStaleRetentionSeconds();
    trackPersistenceWrite(async () => {
      const { diskBytes, redisValue } = await encodePayload(hit.payload);
      if (cacheEpoch !== getCommentCacheEpoch()) return;
      const tasks = [];
      if (canUseDiskCommentCache()) tasks.push(writeDiskFile(diskFileName, diskBytes));
      if (canUseLocalRedisCommentCache()) {
        tasks.push(getLocalRedisModule().then(mod => mod?.setLocalRedisEphemeral(redisKey, redisValue, retentionSeconds)));
      }
      await Promise.allSettled(tasks);
    }).catch(() => {});
  }

  log('info', `[cache] L2 (${hit.source}) 命中${hit.fresh ? '全量' : '过期兜底'}弹幕缓存: "${cacheKey}" (${comments.length} 条)`);
  return { comments, fresh: hit.fresh, source: hit.source };
}

export async function readPersistedCommentCache(cacheKey) {
  const hit = await readPersistedCommentCacheState(cacheKey, { allowStale: false });
  return hit ? hit.comments : null;
}

export async function writePersistedCommentCache(cacheKey, comments, { expectedEpoch = getCommentCacheEpoch() } = {}) {
  if (!isCommentCachePersistEnabled() || !cacheKey || !Array.isArray(comments) || comments.length === 0) return false;
  if (expectedEpoch !== getCommentCacheEpoch()) return false;
  const hash = await sha256Hex(cacheKey);
  // 弹幕本体按兜底保留窗口设置物理过期时间，逻辑过期由 payload.ts 与 COMMENT_CACHE_MINUTES 控制，
  // 以便 TTL 到期后拉取失败时仍可降级返回旧弹幕。
  return trackPersistenceWrite(() => writeLayeredPayload(
    `${COMMENT_KEY_PREFIX}${hash}`,
    `c-${hash}.gz`,
    { v: 1, ts: Date.now(), comments },
    { ttlSecondsOverride: getStaleRetentionSeconds(), expectedEpoch },
  ));
}

function serializeConvertedResult(converted) {
  if (!converted || typeof converted !== 'object') return null;
  if (converted.type === 'binary' && converted.data instanceof Uint8Array) {
    return {
      type: 'binary',
      filename: converted.filename,
      dataBase64: bytesToBase64(converted.data),
    };
  }
  return {
    type: converted.type,
    contentType: converted.contentType,
    filename: converted.filename,
    data: converted.data,
  };
}

function deserializeConvertedResult(stored) {
  if (!stored || typeof stored !== 'object' || !stored.type) return null;
  if (stored.type === 'binary' && typeof stored.dataBase64 === 'string') {
    return {
      type: 'binary',
      filename: stored.filename,
      data: base64ToBytes(stored.dataBase64),
    };
  }
  return {
    type: stored.type,
    ...(stored.contentType ? { contentType: stored.contentType } : {}),
    ...(stored.filename ? { filename: stored.filename } : {}),
    data: stored.data,
  };
}

export async function readPersistedFormattedCache(cacheKey, formatCacheKey) {
  if (!isCommentCachePersistEnabled() || !cacheKey || !formatCacheKey || getCacheTtlSeconds() <= 0) return null;
  if (!canUseLocalRedisCommentCache() && !canUseDiskCommentCache() && !canUseUpstashCommentCache()) {
    return null;
  }

  const hash = await sha256Hex(`${cacheKey}\0${formatCacheKey}`);
  const hit = await readLayeredPayload(`${FORMAT_KEY_PREFIX}${hash}`, `f-${hash}.gz`);
  if (!hit || !hit.payload?.converted) return null;
  const result = deserializeConvertedResult(hit.payload.converted);
  if (!result) return null;
  log('info', `[cache] L2 (${hit.source}) 命中全量格式缓存: "${cacheKey}" [${formatCacheKey}]`);
  return result;
}

export async function writePersistedFormattedCache(cacheKey, formatCacheKey, converted, { expectedEpoch = getCommentCacheEpoch() } = {}) {
  if (!isCommentCachePersistEnabled() || !cacheKey || !formatCacheKey || !converted) return false;
  if (expectedEpoch !== getCommentCacheEpoch()) return false;
  const serialized = serializeConvertedResult(converted);
  if (!serialized) return false;
  const hash = await sha256Hex(`${cacheKey}\0${formatCacheKey}`);
  return trackPersistenceWrite(() => writeLayeredPayload(
    `${FORMAT_KEY_PREFIX}${hash}`,
    `f-${hash}.gz`,
    { v: 1, ts: Date.now(), converted: serialized },
    { expectedEpoch },
  ));
}

export async function getCommentCacheStateWithL2(cacheKey) {
  const cacheEpoch = getCommentCacheEpoch();
  const l1Fresh = getCommentCache(cacheKey);
  if (l1Fresh !== null) {
    return { comments: l1Fresh, staleComments: null };
  }
  const l1Stale = getStaleCommentCache(cacheKey);
  const l2 = await readPersistedCommentCacheState(cacheKey, { allowStale: true });
  if (l2) {
    if (l2.fresh) {
      setCommentCache(cacheKey, l2.comments, { tier: 'full', expectedEpoch: cacheEpoch });
      return { comments: l2.comments, staleComments: null };
    }
    return { comments: null, staleComments: l1Stale || l2.comments };
  }
  return { comments: null, staleComments: l1Stale };
}

export async function getCommentCacheWithL2(cacheKey) {
  const { comments } = await getCommentCacheStateWithL2(cacheKey);
  return comments;
}

export async function getFormattedCommentCacheWithL2(cacheKey, formatCacheKey) {
  const l1 = getFormattedCommentCache(cacheKey, formatCacheKey);
  if (l1 !== null) return l1;
  const entry = getCommentCacheEntry(cacheKey);
  if (!entry || entry.tier !== 'full') return null;
  const l2 = await readPersistedFormattedCache(cacheKey, formatCacheKey);
  if (!l2) return null;
  setFormattedCommentCache(cacheKey, formatCacheKey, l2, {
    tier: 'full',
    expectedGeneration: entry.generation,
  });
  return {
    result: l2,
    tier: 'full',
    generation: entry.generation,
    commentTier: entry.tier,
  };
}

export async function clearPersistedCommentCache() {
  await Promise.allSettled([...pendingPersistenceWrites]);
  const tasks = [];

  if (canUseDiskCommentCache()) {
    tasks.push((async () => {
      const nodeMods = await getNodeModules();
      const dir = await getDiskCacheDir();
      if (!nodeMods || !dir) return;
      try {
        const entries = await nodeMods.fs.readdir(dir);
        await Promise.all(
          entries
            .filter(name => name.endsWith('.gz') || name.includes('.tmp-'))
            .map(name => nodeMods.fs.unlink(nodeMods.path.join(dir, name)).catch(() => {})),
        );
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          log('warn', `[cache] 清理磁盘弹幕缓存失败: ${error.message}`);
        }
      }
    })());
  }

  if (canUseLocalRedisCommentCache()) {
    tasks.push(
      getLocalRedisModule().then(mod => mod?.deleteLocalRedisByPrefix(CACHE_KEY_PREFIX)),
    );
  }

  if (canUseUpstashCommentCache()) {
    tasks.push(deleteUpstashByPrefix(CACHE_KEY_PREFIX));
  }

  await Promise.allSettled(tasks);
}
