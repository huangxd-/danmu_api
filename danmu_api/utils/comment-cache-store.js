import { globals } from '../configs/globals.js';
import { log } from './log-util.js';
import { base64ToBytes, bytesToBase64 } from './codec-util.js';
import { encodeCachedComments, decodeCachedComments } from './comment-cache-bundle.js';
import {
  getCommentCacheBudgetBytes,
  getCommentCacheEntry,
  getCommentCacheEpoch,
  getCommentStaleRetentionMs,
  getFormattedCommentCache,
  getStaleCommentCacheEntry,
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
let diskWrites = Promise.resolve();
let diskUsage = null;
let fileSeq = 0;
const pendingPersistenceWrites = new Set();
const persistenceWritesByKey = new Map();

// Serialize writes to the same physical key (including all configured L2
// backends). Different keys/tiers can still progress independently.
function trackPersistenceWrite(key, write) {
  const previous = persistenceWritesByKey.get(key);
  const promise = (previous ? previous.catch(() => {}) : Promise.resolve()).then(write);
  persistenceWritesByKey.set(key, promise);
  pendingPersistenceWrites.add(promise);
  const cleanup = () => {
    pendingPersistenceWrites.delete(promise);
    if (persistenceWritesByKey.get(key) === promise) persistenceWritesByKey.delete(key);
  };
  promise.then(cleanup, cleanup);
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

async function readStreamToBytes(stream, maxBytes = Infinity) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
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
  const maxBytes = getCommentCacheBudgetBytes();
  if (nodeMods) {
    const buf = await nodeMods.gunzipAsync(bytes, { maxOutputLength: maxBytes });
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  if (typeof DecompressionStream === 'function') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return readStreamToBytes(stream, maxBytes);
  }
  return null;
}

function isGzipMagic(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

async function encodePayload(obj) {
  const json = JSON.stringify(obj);
  const rawBytes = textEncoder.encode(json);
  if (rawBytes.byteLength > getCommentCacheBudgetBytes()) return null;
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
    const file = await nodeMods.fs.open(target, 'r');
    try {
      const info = await file.stat();
      if (info.size > getCommentCacheBudgetBytes()) return null;
      const buf = await file.readFile();
      const payload = await decodeDiskPayload(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      if (payload && isTimestampWithinRetention(payload.ts)) await file.utimes(new Date(), info.mtime).catch(() => {});
      return payload;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      log('warn', `[cache] 读取磁盘弹幕缓存失败 (${fileName}): ${error.message}`);
    }
    return null;
  }
}

async function removeDiskCacheFile(fs, fullPath) {
  try {
    await fs.unlink(fullPath);
    return true;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

async function sweepDiskCache(dir, nodeMods, now, budget) {
  const { fs, path } = nodeMods;
  const commentRetentionMs = Math.max(60_000, getCommentStaleRetentionMs());
  const formatTtlMs = Math.max(60_000, (Number(globals.commentCacheMinutes) || 3) * 60_000);
  const stats = [];
  for (const name of await fs.readdir(dir)) {
    if (!name.endsWith('.gz')) continue;
    const fullPath = path.join(dir, name);
    const st = await fs.stat(fullPath).catch(error => {
      if (error?.code !== 'ENOENT') throw error;
      return null;
    });
    if (!st) continue;
    const expiryMs = name.startsWith('c-') ? commentRetentionMs : formatTtlMs;
    if (now - st.mtimeMs > expiryMs && await removeDiskCacheFile(fs, fullPath)) continue;
    stats.push({ fullPath, lastUsed: Math.max(st.atimeMs, st.mtimeMs), size: st.size });
  }
  let count = stats.length;
  let bytes = stats.reduce((sum, entry) => sum + entry.size, 0);
  if (count > MAX_DISK_CACHE_FILES || bytes > budget) {
    stats.sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of stats) {
      if (count <= MAX_DISK_CACHE_FILES && bytes <= budget) break;
      if (await removeDiskCacheFile(fs, entry.fullPath)) {
        bytes -= entry.size;
        count--;
      }
    }
  }
  return { dir, count, bytes, checkedAt: now };
}

function writeDiskFile(fileName, bytes) {
  const write = diskWrites.then(() => writeDiskFileAndEvict(fileName, bytes));
  diskWrites = write.catch(() => {});
  return write;
}

async function writeDiskFileAndEvict(fileName, bytes) {
  if (!canUseDiskCommentCache() || bytes.byteLength > getCommentCacheBudgetBytes()) return false;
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
    const now = Date.now();
    const budget = getCommentCacheBudgetBytes();
    if (diskUsage?.dir === dir) {
      // Replacements are counted as new files until the next scan.
      diskUsage.count++;
      diskUsage.bytes += bytes.byteLength;
    }
    if (diskUsage?.dir !== dir || now - diskUsage.checkedAt >= DISK_SWEEP_INTERVAL_MS
      || diskUsage.count > MAX_DISK_CACHE_FILES || diskUsage.bytes > budget) {
      diskUsage = await sweepDiskCache(dir, nodeMods, now, budget);
    }
    return diskUsage.count <= MAX_DISK_CACHE_FILES && diskUsage.bytes <= budget;
  } catch (error) {
    diskUsage = null;
    log('warn', `[cache] 写入磁盘弹幕缓存失败 (${fileName}): ${error.message}`);
    return false;
  }
}

async function readLayeredPayload(redisKey, diskFileName, { allowStale = false, matches = () => true } = {}) {
  let stale = null;
  const accept = (parsed, source) => {
    if (!parsed || !matches(parsed)) return null;
    if (isTimestampFresh(parsed.ts)) return { payload: parsed, source, fresh: true };
    if (allowStale && isTimestampWithinRetention(parsed.ts) && (!stale || parsed.ts > stale.payload.ts)) {
      stale = { payload: parsed, source, fresh: false };
    }
    return null;
  };

  if (canUseLocalRedisCommentCache()) {
    const localRedis = await getLocalRedisModule();
    if (localRedis) {
      const raw = await localRedis.getLocalRedisEphemeral(redisKey);
      const parsed = await decodeRedisPayload(raw);
      const hit = accept(parsed, 'localRedis');
      if (hit) return hit;
    }
  }

  if (canUseDiskCommentCache()) {
    const parsed = await readDiskFile(diskFileName);
    const hit = accept(parsed, 'file');
    if (hit) return hit;
  }

  if (canUseUpstashCommentCache()) {
    const raw = await getUpstashEphemeral(redisKey);
    const parsed = await decodeRedisPayload(raw);
    const hit = accept(parsed, 'upstash');
    if (hit) return hit;
  }

  return stale;
}

async function writeLayeredPayload(redisKey, diskFileName, payload, { ttlSecondsOverride, expectedEpoch, stillCurrent = () => true } = {}) {
  const ttlSeconds = ttlSecondsOverride ?? getCacheTtlSeconds();
  if (ttlSeconds <= 0) return false;
  const useLocalRedis = canUseLocalRedisCommentCache();
  const useDisk = canUseDiskCommentCache();
  const useUpstash = canUseUpstashCommentCache();
  if (!useLocalRedis && !useDisk && !useUpstash) return false;

  if ((expectedEpoch !== undefined && expectedEpoch !== getCommentCacheEpoch()) || !stillCurrent()) return false;
  const encoded = await encodePayload(payload);
  if (!encoded) return false;
  const { diskBytes, redisValue } = encoded;
  if ((expectedEpoch !== undefined && expectedEpoch !== getCommentCacheEpoch()) || !stillCurrent()) return false;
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

// Keep the legacy Full physical key and isolate Lite writes by tier. This makes
// Full precedence safe even for concurrent writers in independent Redis instances.
function tierKeys(prefix, stem, hash, tier) {
  const suffix = tier === 'lite' ? '-lite' : '';
  return { redisKey: `${prefix}${hash}${suffix}`, diskFileName: `${stem}-${hash}${suffix}.gz` };
}

function payloadTier(payload) {
  return payload.tier === 'lite' ? 'lite' : 'full';
}

export async function readPersistedCommentCacheState(cacheKey, { allowStale = false } = {}) {
  const cacheEpoch = getCommentCacheEpoch();
  if (!isCommentCachePersistEnabled() || !cacheKey || getCacheTtlSeconds() <= 0) return null;
  if (!canUseLocalRedisCommentCache() && !canUseDiskCommentCache() && !canUseUpstashCommentCache()) return null;
  const hash = await sha256Hex(cacheKey);
  const minCount = Math.max(0, globals.commentCacheMinCount || 0);
  const decoded = new WeakMap();
  let selected = null;
  for (const tier of ['full', 'lite']) {
    const keys = tierKeys(COMMENT_KEY_PREFIX, 'c', hash, tier);
    const hit = await readLayeredPayload(keys.redisKey, keys.diskFileName, {
      allowStale,
      matches: payload => {
        if (payloadTier(payload) !== tier || !isTimestampWithinRetention(payload.ts)) return false;
        if (tier === 'lite' && selected?.fresh) {
          // A forced refresh may supersede Full; a background Full upgrade of that refresh wins the tie.
          const full = selected.payload;
          if (payload.replacesRevision === undefined || payload.ts < full.ts
            || (payload.ts === full.ts && payload.replacesRevision !== (full.revision ?? null))) return false;
        }
        const comments = Array.isArray(payload.comments) ? payload.comments
          : payload.v === 2 && typeof payload.bundle === 'string' ? decodeCachedComments(payload.bundle, payload.legacy) : null;
        if (!comments?.length || (isTimestampFresh(payload.ts) && comments.length < minCount)) return false;
        decoded.set(payload, comments);
        return true;
      },
    });
    if (!hit) continue;
    if (hit.fresh || (!selected?.fresh && (!selected || hit.payload.ts > selected.payload.ts))) {
      selected = { ...hit, ...keys, tier };
    }
  }
  if (cacheEpoch !== getCommentCacheEpoch() || !selected) return null;
  const hit = selected;
  const comments = decoded.get(hit.payload);
  // Preserve the timestamp and revision when promoting a remote entry to L1/L2.
  // A remote backfill must never write a Lite payload to the Full namespace.
  if (hit.fresh && hit.source === 'upstash' && (canUseDiskCommentCache() || canUseLocalRedisCommentCache())) {
    const retentionSeconds = getStaleRetentionSeconds();
    trackPersistenceWrite(hit.redisKey, async () => {
      const canPromote = () => {
        const current = getCommentCacheEntry(cacheKey);
        return cacheEpoch === getCommentCacheEpoch()
          && (!current || current.tier !== hit.tier || current.timestamp < hit.payload.ts
            || (current.timestamp === hit.payload.ts && (current.revision ?? null) === (hit.payload.revision ?? null)));
      };
      if (!canPromote()) return;
      const encoded = await encodePayload(hit.payload);
      if (!encoded || !canPromote()) return;
      const { diskBytes, redisValue } = encoded;
      const tasks = [];
      if (canUseDiskCommentCache()) tasks.push(writeDiskFile(hit.diskFileName, diskBytes));
      if (canUseLocalRedisCommentCache()) {
        tasks.push(getLocalRedisModule().then(mod => mod?.setLocalRedisEphemeral(hit.redisKey, redisValue, retentionSeconds)));
      }
      await Promise.allSettled(tasks);
    }).catch(() => {});
  }

  log('info', `[cache] L2 (${hit.source}) 命中${hit.fresh ? hit.tier : '过期兜底'}弹幕缓存: "${cacheKey}" (${comments.length} 条)`);
  return { comments, fresh: hit.fresh, source: hit.source, tier: hit.tier,
    timestamp: hit.payload.ts, revision: hit.payload.revision ?? null, videoDuration: hit.payload.videoDuration };
}

export async function writePersistedCommentCache(cacheKey, comments, {
  expectedEpoch = getCommentCacheEpoch(), tier = 'full', revision, timestamp = Date.now(), expectedGeneration, videoDuration, replacesRevision,
} = {}) {
  if (!isCommentCachePersistEnabled() || !cacheKey || !Array.isArray(comments) || comments.length === 0) return false;
  if (expectedEpoch !== getCommentCacheEpoch()) return false;
  const hash = await sha256Hex(cacheKey);
  const keys = tierKeys(COMMENT_KEY_PREFIX, 'c', hash, tier);
  return trackPersistenceWrite(keys.redisKey, () => {
    const stillCurrent = () => expectedGeneration === undefined || getCommentCacheEntry(cacheKey)?.generation === expectedGeneration;
    if (expectedEpoch !== getCommentCacheEpoch() || !stillCurrent()) return false;
    const metadata = { ts: timestamp, tier, revision, videoDuration, replacesRevision };
    let payload = { v: 1, ...metadata, comments };
    try {
      const cached = encodeCachedComments(comments);
      if (cached) payload = { v: 2, ...metadata, bundle: bytesToBase64(cached.bundle), legacy: cached.legacy };
    } catch (error) {
      log('warn', `[cache] V3 缓存编码失败，保留原始弹幕: ${error?.message || error}`);
    }
    return writeLayeredPayload(keys.redisKey, keys.diskFileName, payload,
      { ttlSecondsOverride: getStaleRetentionSeconds(), expectedEpoch, stillCurrent });
  });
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

async function formattedHash(cacheKey, formatCacheKey, revision) {
  // Revision-specific storage prevents an old asynchronous formatting task from
  // poisoning a refreshed raw entry (including across application instances).
  return sha256Hex(`${cacheKey}\0${formatCacheKey}${revision ? `\0${revision}` : ''}`);
}

async function readPersistedFormattedState(cacheKey, formatCacheKey, entry, requireFull = false) {
  const cacheEpoch = getCommentCacheEpoch();
  if (!isCommentCachePersistEnabled() || !cacheKey || !formatCacheKey || getCacheTtlSeconds() <= 0) return null;
  if (!canUseLocalRedisCommentCache() && !canUseDiskCommentCache() && !canUseUpstashCommentCache()) return null;
  const hash = await formattedHash(cacheKey, formatCacheKey, entry?.revision);
  for (const tier of requireFull ? ['full'] : ['full', 'lite']) {
    const keys = tierKeys(FORMAT_KEY_PREFIX, 'f', hash, tier);
    const hit = await readLayeredPayload(keys.redisKey, keys.diskFileName, {
      matches: payload => payloadTier(payload) === tier && Boolean(payload.converted)
        && (!entry || ((payload.revision ?? null) === (entry.revision ?? null)
          && (entry.revision || (entry.tier === 'full' && payload.ts >= entry.timestamp)))),
    });
    if (cacheEpoch !== getCommentCacheEpoch()) return null;
    if (!hit) continue;
    const result = deserializeConvertedResult(hit.payload.converted);
    if (!result) continue;
    log('info', `[cache] L2 (${hit.source}) 命中${tier}格式缓存: "${cacheKey}" [${formatCacheKey}]`);
    return { result, tier };
  }
  return null;
}

export async function readPersistedFormattedCache(cacheKey, formatCacheKey) {
  const entry = getCommentCacheEntry(cacheKey) || await readPersistedCommentCacheState(cacheKey);
  return (await readPersistedFormattedState(cacheKey, formatCacheKey, entry))?.result ?? null;
}

export async function writePersistedFormattedCache(cacheKey, formatCacheKey, converted, {
  expectedEpoch = getCommentCacheEpoch(), tier = 'full', revision = getCommentCacheEntry(cacheKey)?.revision,
} = {}) {
  if (!isCommentCachePersistEnabled() || !cacheKey || !formatCacheKey || !converted) return false;
  if (expectedEpoch !== getCommentCacheEpoch()) return false;
  const serialized = serializeConvertedResult(converted);
  if (!serialized) return false;
  const hash = await formattedHash(cacheKey, formatCacheKey, revision);
  const keys = tierKeys(FORMAT_KEY_PREFIX, 'f', hash, tier);
  return trackPersistenceWrite(keys.redisKey, () => writeLayeredPayload(
    keys.redisKey, keys.diskFileName,
    { v: 1, ts: Date.now(), tier, revision, converted: serialized },
    { expectedEpoch },
  ));
}

export async function getCommentCacheStateWithL2(cacheKey) {
  const cacheEpoch = getCommentCacheEpoch();
  const requireFull = globals.danAnyMode === 'full';
  const l1 = getCommentCacheEntry(cacheKey);
  if (l1 && (l1.tier === 'full' || !requireFull)) return { comments: l1.comments, staleComments: null, videoDuration: l1.videoDuration, revision: l1.revision };
  const l1Stale = getStaleCommentCacheEntry(cacheKey);
  const l2 = await readPersistedCommentCacheState(cacheKey, { allowStale: true });
  if (cacheEpoch !== getCommentCacheEpoch()) return { comments: null, staleComments: null };
  // An in-flight request may have populated L1 while L2 was being read.
  const current = getCommentCacheEntry(cacheKey);
  if (current && current !== l1 && (current.tier === 'full' || !requireFull)) {
    return { comments: current.comments, staleComments: null, videoDuration: current.videoDuration, revision: current.revision };
  }
  if (l2) {
    if (l2.fresh && (l2.tier === 'full' || !requireFull)) {
      setCommentCache(cacheKey, l2.comments, { tier: l2.tier, revision: l2.revision,
        timestamp: l2.timestamp, expectedEpoch: cacheEpoch, videoDuration: l2.videoDuration });
      return { comments: l2.comments, staleComments: null, videoDuration: l2.videoDuration, revision: l2.revision };
    }
  }
  const stale = l1Stale && (!l2 || l1Stale.timestamp >= l2.timestamp) ? l1Stale : l2;
  return { comments: null, staleComments: stale?.comments ?? null, videoDuration: stale?.videoDuration, revision: stale?.revision,
    expired: Boolean(stale && !isTimestampFresh(stale.timestamp)) };
}

export async function getCommentCacheWithL2(cacheKey) {
  const { comments } = await getCommentCacheStateWithL2(cacheKey);
  return comments;
}

export async function getFormattedCommentCacheWithL2(cacheKey, formatCacheKey, { requireFull = false } = {}) {
  const l1 = getFormattedCommentCache(cacheKey, formatCacheKey);
  if (l1 && (l1.tier === 'full' || !requireFull)) return l1;
  const entry = getCommentCacheEntry(cacheKey);
  if (!entry) return null;
  const cacheEpoch = getCommentCacheEpoch();
  const l2 = await readPersistedFormattedState(cacheKey, formatCacheKey, entry, requireFull);
  if (!l2) return null;
  const stored = setFormattedCommentCache(cacheKey, formatCacheKey, l2.result, {
    tier: l2.tier, expectedGeneration: entry.generation, expectedEpoch: cacheEpoch,
  });
  return stored ? { ...l2, generation: entry.generation, commentTier: entry.tier } : null;
}

export async function clearPersistedCommentCache() {
  await Promise.allSettled([...pendingPersistenceWrites]);
  const tasks = [];

  if (canUseDiskCommentCache()) {
    tasks.push((async () => {
      const nodeMods = await getNodeModules();
      const dir = await getDiskCacheDir();
      if (!nodeMods || !dir) return;
      if (diskUsage?.dir === dir) diskUsage = null;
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
