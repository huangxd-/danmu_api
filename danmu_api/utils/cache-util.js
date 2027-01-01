import { globals } from '../configs/globals.js';
import { log } from './log-util.js'
import { Anime } from "../models/dandan-model.js";
import { simpleHash } from "./codec-util.js";
import { loadFavorites, resolveFavoriteForSearchKeyword, saveFavorites, stripSeasonSuffix, acceptsFavoriteRequest } from "./favorite-util.js";
import { bumpTraceSequence, getTraceRecords, replaceTraceRecords } from "./pipeline-trace.js";
import { standaloneServer } from './standalone-server.js';
let fs, path;
let nodeModulesPromise;
async function loadFileCacheModules() {
  if (globalThis.__FORWARD_WIDGET__ === true) {
    throw new Error('Forward does not support filesystem caches');
  } else {
    nodeModulesPromise ||= Promise.all([import('fs'), import('path')]).catch(error => {
      nodeModulesPromise = null;
      throw error;
    });
    [fs, path] = await nodeModulesPromise;
  }
}

// =====================
// cache数据结构处理函数
// =====================

// 用于存储最后一次搜索的上下文 (IP -> Context)
const lastSearchMap = new Map();

export function setLastSearch(ip, data) {
    lastSearchMap.set(ip, { ...data, timestamp: Date.now() });
    // 简单的清理逻辑：如果map太大，清理一半
    if (lastSearchMap.size > 200) {
        for (const [key, value] of lastSearchMap) {
            if (Date.now() - value.timestamp > 3600 * 1000) { // 清理超过1小时的
                lastSearchMap.delete(key);
            }
        }
    }
}

export function getLastSearch(ip) {
    return lastSearchMap.get(ip);
}

function getAnimeIdentityKey(anime) {
    if (!anime || typeof anime !== "object") {
        return "";
    }

    const sourcePrefix = anime.source ? String(anime.source) + ":" : "";

    if (anime.bangumiId !== undefined && anime.bangumiId !== null && String(anime.bangumiId) !== "") {
        return "bangumi:" + sourcePrefix + String(anime.bangumiId);
    }

    if (anime.animeId !== undefined && anime.animeId !== null && String(anime.animeId) !== "") {
        return "anime:" + sourcePrefix + String(anime.animeId);
    }

    return "";
}

function storeAnimeDetail(detailStore, anime) {
    if (!(detailStore instanceof Map) || !anime) {
        return;
    }

    const identityKey = getAnimeIdentityKey(anime);
    if (!identityKey) {
        return;
    }

    detailStore.set(identityKey, anime);
}

function* iterateDetailStore(detailStore) {
    if (!(detailStore instanceof Map)) {
        return;
    }

    const seen = new Set();
    for (const anime of detailStore.values()) {
        const identityKey = getAnimeIdentityKey(anime);
        if (identityKey && seen.has(identityKey)) {
            continue;
        }
        if (identityKey) {
            seen.add(identityKey);
        }
        yield anime;
    }
}

function collectUniqueAnimeDetails(detailStore) {
    const details = [];
    for (const anime of iterateDetailStore(detailStore)) {
        details.push(anime);
    }
    return details;
}

function getActiveSearchCacheEntries() {
    const now = Date.now();
    const activeEntries = [];

    for (const [keyword, cached] of globals.searchCache.entries()) {
        const cacheAgeMinutes = (now - cached.timestamp) / (1000 * 60);

        if (cacheAgeMinutes > globals.searchCacheMinutes) {
            globals.searchCache.delete(keyword);
            log("info", `[cache] Search cache for "${keyword}" expired after ${cacheAgeMinutes.toFixed(2)} minutes`);
            continue;
        }

        activeEntries.push(cached);
    }

    activeEntries.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return activeEntries;
}

// 清除 Map 中所有已超过 TTL 的过期条目
// 使用 Map 自身的迭代器遍历并删除，不依赖 getActiveSearchCacheEntries 的返回值
function sweepExpiredCache(cacheMap, cacheMinutes, cacheName) {
    const now = Date.now();
    let sweptCount = 0;

    for (const [key, entry] of cacheMap.entries()) {
        if (cacheMap === globals.searchCache && globals.favoriteCache instanceof Map && globals.favoriteCache.has(key)) {
            continue;
        }
        const ageMinutes = (now - entry.timestamp) / (1000 * 60);
        if (ageMinutes > cacheMinutes) {
            cacheMap.delete(key);
            sweptCount++;
        }
    }

    if (sweptCount > 0) {
        log("info", `[cache] ${cacheName} TTL 扫描完毕，已移除 ${sweptCount} 个过期条目，剩余 ${cacheMap.size} 个`);
    }
}

function matchesAnimeId(anime, idStr) {
    return String(anime?.animeId) === idStr || String(anime?.bangumiId) === idStr;
}

function findAnimeByIdInIterator(iterator, idStr, source = null) {
    let fallback = null;

    for (const anime of iterator) {
        if (!matchesAnimeId(anime, idStr)) {
            continue;
        }

        if (source && anime?.source === source) {
            return anime;
        }

        if (!fallback) {
            fallback = anime;
        }
    }

    return fallback;
}

function* detailSnapshots() {
    for (const cached of getActiveSearchCacheEntries()) {
        if (Array.isArray(cached.details)) yield cached.details;
    }

    // 收藏剧集的详情也纳入解析范围（永久缓存）
    if (globals.favoriteCache instanceof Map) {
        for (const cached of globals.favoriteCache.values()) {
            if (Array.isArray(cached.details)) yield cached.details;
        }
    }
}

export function* relatedAnimeDetails(animes, detailStore) {
    const anchors = new Set(animes.map(getAnimeIdentityKey).filter(Boolean));
    const seenSnapshots = new Set(animes);
    function* siblings(details) {
        for (const item of details) {
            if (seenSnapshots.has(item) || !getAnimeIdentityKey(item)) continue;
            seenSnapshots.add(item);
            yield item;
        }
    }
    if (detailStore instanceof Map) yield* siblings(detailStore.values());
    for (const details of detailSnapshots()) {
        if (details.some(item => anchors.has(getAnimeIdentityKey(item)))) yield* siblings(details);
    }
}

function* iterateSearchCacheDetails() {
    const seen = new Set();
    for (const details of detailSnapshots()) {
        for (const anime of details) {
            const identityKey = getAnimeIdentityKey(anime);
            if (identityKey && seen.has(identityKey)) continue;
            if (identityKey) seen.add(identityKey);
            yield anime;
        }
    }
}

export function resolveAnimeById(id, detailStore = null, source = null) {
    const idStr = String(id);

    let anime = findAnimeByIdInIterator(globals.animes, idStr, source);
    if (anime) {
        return anime;
    }

    anime = findAnimeByIdInIterator(iterateDetailStore(detailStore), idStr, source);
    if (anime) {
        return anime;
    }

    return findAnimeByIdInIterator(iterateSearchCacheDetails(), idStr, source);
}

export function resolveAnimeByIdFromDetailStore(id, detailStore = null, source = null) {
    const idStr = String(id);
    return findAnimeByIdInIterator(iterateDetailStore(detailStore), idStr, source);
}

export function resolveEpisodeContextById(id, detailStore = null) {
    const commentId = Number(id);
    if (!Number.isFinite(commentId)) {
        return null;
    }

    const matchEpisode = (anime) => {
        if (!anime?.links || !Array.isArray(anime.links)) {
            return null;
        }

        const index = anime.links.findIndex(link => link.id === commentId);
        if (index === -1) {
            return null;
        }

        return {
            anime,
            link: anime.links[index],
            index
        };
    };

    for (const anime of globals.animes) {
        const result = matchEpisode(anime);
        if (result) {
            return result;
        }
    }

    for (const anime of iterateDetailStore(detailStore)) {
        const result = matchEpisode(anime);
        if (result) {
            return result;
        }
    }

    const seen = new Set();
    for (const anime of globals.animes) {
        const identityKey = getAnimeIdentityKey(anime);
        if (identityKey) {
            seen.add(identityKey);
        }
    }
    for (const anime of iterateDetailStore(detailStore)) {
        const identityKey = getAnimeIdentityKey(anime);
        if (identityKey) {
            seen.add(identityKey);
        }
    }

    for (const anime of iterateSearchCacheDetails()) {
        const identityKey = getAnimeIdentityKey(anime);
        if (identityKey && seen.has(identityKey)) {
            continue;
        }
        if (identityKey) {
            seen.add(identityKey);
        }

        const result = matchEpisode(anime);
        if (result) {
            return result;
        }
    }

    return null;
}
// 检查搜索缓存是否有效（未过期）
export function isSearchCacheValid(keyword, year = null) {
    if (resolveFavoriteForSearchKeyword(keyword, year)) {
        return true;
    }

    if (!globals.searchCache.has(keyword)) {
        return false;
    }

    const cached = globals.searchCache.get(keyword);
    const now = Date.now();
    const cacheAgeMinutes = (now - cached.timestamp) / (1000 * 60);

    if (cacheAgeMinutes > globals.searchCacheMinutes) {
        // 缓存已过期，删除它
        globals.searchCache.delete(keyword);
        log("info", `[cache] Search cache for "${keyword}" expired after ${cacheAgeMinutes.toFixed(2)} minutes`);
        return false;
    }

    return true;
}

// 获取搜索缓存
export function getSearchCache(keyword, detailsMap = null, year = null) {
    // 收藏剧集永久缓存优先命中（无 TTL、无数量上限）
    const favorite = resolveFavoriteForSearchKeyword(keyword, year);
    if (favorite) {
        const favoriteEntry = favorite.entry;
        log("info", `[cache] Using favorite cache for "${keyword}"`);
        if (detailsMap instanceof Map && Array.isArray(favoriteEntry.details)) {
            favoriteEntry.details.forEach(anime => {
                storeAnimeDetail(detailsMap, anime);
            });
        }
        return favoriteEntry.results;
    }

    if (isSearchCacheValid(keyword, year)) {
        log("info", `[cache] Using search cache for "${keyword}"`);
        const cached = globals.searchCache.get(keyword);

        if (detailsMap instanceof Map && Array.isArray(cached.details)) {
            cached.details.forEach(anime => {
                storeAnimeDetail(detailsMap, anime);
            });
        }

        return cached.results;
    }
    return null;
}

export function getExactMatchCache(key, detailsMap, year = null, season = null) {
    const storedFavorite = globals.favoriteCache.get(key);
    const favorite = acceptsFavoriteRequest(key, storedFavorite, year, season) ? storedFavorite : null;
    const entry = favorite || globals.searchCache.get(key);
    if (!entry || !Array.isArray(entry.results)) return null;
    if (!favorite && (!Number.isFinite(entry.timestamp) || Date.now() - entry.timestamp > globals.searchCacheMinutes * 60000)) return null;
    for (const anime of Array.isArray(entry.details) ? entry.details : []) storeAnimeDetail(detailsMap, anime);
    return { results: entry.results, favorite: Boolean(favorite) };
}

export function matchSearchCacheKey(title, year, season) {
    return JSON.stringify(['match', title, year, season]);
}

export function setMatchSearchCache(title, year, season, results, detailsMap, aliases = []) {
    const key = matchSearchCacheKey(title, year, season);
    setSearchCache(key, results, detailsMap);
    const cached = globals.searchCache.get(key);
    if (cached) {
        cached.matchCacheTitle = title;
        cached.matchCacheAliases = [...new Set(aliases.filter(Boolean))];
        cached.matchRequestYear = year;
    }
}

export function removeRelatedSearchCaches(keyword, { matchOnly = false, searchTitle = null } = {}) {
    const title = stripSeasonSuffix(keyword);
    const relatedTitles = new Set([title, searchTitle].filter(Boolean));
    if (!matchOnly) {
        for (const cached of globals.searchCache.values()) {
            if (cached.matchCacheAliases?.includes(title) && cached.matchCacheTitle) relatedTitles.add(cached.matchCacheTitle);
            if (cached.searchCacheAliases?.includes(title) && cached.searchCacheTitle) relatedTitles.add(cached.searchCacheTitle);
        }
    }
    for (const [key, cached] of globals.searchCache) {
        if (cached.matchCacheTitle === title || cached.matchCacheAliases?.includes(title)
            || (!matchOnly && (relatedTitles.has(cached.searchCacheTitle) || cached.searchCacheAliases?.includes(title) || relatedTitles.has(stripSeasonSuffix(key))))) {
            globals.searchCache.delete(key);
        }
    }
}

// 设置搜索缓存
export function setSearchCache(keyword, results, detailsMap = null) {
    const details = collectUniqueAnimeDetails(detailsMap);

    // 写入前先清理所有过期条目
    sweepExpiredCache(globals.searchCache, globals.searchCacheMinutes, 'searchCache');

    globals.searchCache.set(keyword, {
        results: results,
        details: details,
        timestamp: Date.now()
    });

    // TTL 清理后仍未降回上限，则按插入顺序移除最早条目作为安全兜底
    if (globals.searchCache.size > 500) {
        const oldestKey = globals.searchCache.keys().next().value;
        globals.searchCache.delete(oldestKey);
        log("info", `[cache] searchCache TTL清理后仍达上限，已移除最早条目: ${oldestKey}`);
    }

    log("info", `[cache] Cached search results for "${keyword}" (${results.length} animes)`);
}

let commentCacheGeneration = 0;
let commentCacheEpoch = 0;
const MAX_FORMATTED_CACHE_ENTRIES = 8;

const ASS_FORMAT_ENV_KEYS = [
    'assResolution',
    'assFontName',
    'assFontSize',
    'assOpacity',
    'assDisplayArea',
    'assTopArea',
    'assBottomIgnoreReserve',
    'assScrollDuration',
    'assStaticDuration',
    'assBold',
    'assOutline',
    'assLineGap',
    'assSideMargin',
];

export function isCommentCacheReusable(count) {
    const cacheMinutes = Number(globals.commentCacheMinutes) || 0;
    if (cacheMinutes <= 0) return false;
    const minCount = Math.max(0, globals.commentCacheMinCount || 0);
    return count > 0 && (minCount === 0 || count >= minCount);
}

export function buildFormatCacheKey(format, envs = {}) {
    if (format === 'ass' || format === 'generic.ass') {
        const signature = ASS_FORMAT_ENV_KEYS.map(key => `${key}=${envs?.[key] ?? ''}`).join('|');
        return `ass:${signature}`;
    }
    const embedMode = envs?.danAnyExportEmbed || 'default';
    return embedMode === 'default' ? format : `${format}:embed=${embedMode}`;
}

const MAX_STALE_COMMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_STALE_COMMENT_RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_STALE_COMMENT_ENTRIES = 200;
const staleCommentFallbackMap = new Map();
const commentRefreshCooldowns = { forced: new Map(), background: new Map() };
const commentRefreshCooldownMs = { forced: 30_000, background: 60_000 };
const MAX_COMMENT_REFRESH_COOLDOWNS = 1000;
let commentCacheAccess = 0;

export function getCommentRefreshDelay(cacheKey, kind) {
    const cooldowns = commentRefreshCooldowns[kind];
    const remaining = (cooldowns.get(cacheKey) ?? 0) - Date.now();
    if (remaining > 0) return remaining;
    cooldowns.delete(cacheKey);
    return 0;
}

export function markCommentRefreshCooldown(cacheKey, kind) {
    const cooldowns = commentRefreshCooldowns[kind];
    cooldowns.delete(cacheKey);
    cooldowns.set(cacheKey, Date.now() + commentRefreshCooldownMs[kind]);
    if (cooldowns.size > MAX_COMMENT_REFRESH_COOLDOWNS) cooldowns.delete(cooldowns.keys().next().value);
}

export function getCommentCacheBudgetBytes() {
    return (Number(globals.commentCacheMaxMb) || 64) * 1024 * 1024;
}

function estimateCommentCacheBytes(value) {
    if (value instanceof Uint8Array) return value.byteLength;
    if (typeof value === 'string') return value.length * 2;
    return (JSON.stringify(value)?.length || 0) * 2;
}

function touchCommentCache(map, key, entry) {
    entry.lastUsed = ++commentCacheAccess;
    map.delete(key);
    map.set(key, entry);
}

function trimCommentCache() {
    for (const [key, entry] of staleCommentFallbackMap) {
        if (!isCommentEntryStaleRetainable(entry)) staleCommentFallbackMap.delete(key);
    }
    const maps = [globals.commentCache, staleCommentFallbackMap];
    let size = 0;
    for (const map of maps) {
        for (const entry of map.values()) {
            entry.cacheBytes ??= estimateCommentCacheBytes(entry.comments);
            size += entry.cacheBytes;
        }
    }
    const limit = getCommentCacheBudgetBytes();
    while (size > limit || maps[0].size > 500 || maps[1].size > MAX_STALE_COMMENT_ENTRIES) {
        const first = maps.map(map => {
            let leastUsed;
            for (const entry of map) {
                if (!leastUsed || (entry[1].lastUsed ?? 0) < (leastUsed[1].lastUsed ?? 0)) leastUsed = entry;
            }
            return leastUsed;
        });
        const index = maps[0].size > 500 ? 0 : maps[1].size > MAX_STALE_COMMENT_ENTRIES ? 1
            : !first[0] || (first[1] && (first[1][1].lastUsed ?? 0) < (first[0][1].lastUsed ?? 0)) ? 1 : 0;
        const [key, entry] = first[index];
        size -= entry.cacheBytes;
        maps[index].delete(key);
    }
}

export function getCommentStaleRetentionMs() {
    const ttlMs = Math.max(0, Number(globals.commentCacheMinutes) || 0) * 60_000;
    if (ttlMs <= 0) return 0;
    return Math.min(MAX_STALE_COMMENT_RETENTION_MS, Math.max(MIN_STALE_COMMENT_RETENTION_MS, ttlMs * 12));
}

function isCommentEntryStaleRetainable(entry) {
    if (!entry || !Array.isArray(entry.comments) || entry.comments.length === 0) return false;
    const retentionMs = getCommentStaleRetentionMs();
    if (retentionMs <= 0) return false;
    return (Date.now() - entry.timestamp) <= retentionMs;
}

function rememberStaleCommentEntry(videoUrl, entry) {
    if (!videoUrl || !isCommentEntryStaleRetainable(entry)) return;
    staleCommentFallbackMap.set(videoUrl, entry);
}

export function getCommentCacheEpoch() {
    return commentCacheEpoch;
}

export function clearCommentCache() {
    commentCacheEpoch++;
    globals.commentCache = new Map();
    staleCommentFallbackMap.clear();
    commentRefreshCooldowns.forced.clear();
    commentRefreshCooldowns.background.clear();
    return commentCacheEpoch;
}

// 检查弹幕缓存是否有效（未过期）
export function isCommentCacheValid(videoUrl) {
    if (!(globals.commentCacheMinutes > 0) || !globals.commentCache.has(videoUrl)) {
        return false;
    }

    const cached = globals.commentCache.get(videoUrl);
    const commentCount = Array.isArray(cached.comments) ? cached.comments.length : 0;
    const minCount = Math.max(0, globals.commentCacheMinCount || 0);

    if (minCount > 0 && commentCount < minCount) {
        rememberStaleCommentEntry(videoUrl, cached);
        globals.commentCache.delete(videoUrl);
        trimCommentCache();
        log("info", `[cache] Comment cache for "${videoUrl}" has only ${commentCount} comments (minimum ${minCount}), refreshing`);
        return false;
    }

    const now = Date.now();
    const cacheAgeMinutes = (now - cached.timestamp) / (1000 * 60);

    if (cacheAgeMinutes > globals.commentCacheMinutes) {
        // 过期条目移出主缓存（保持原有删除语义），同时暂存至兜底池供刷新失败时回退
        rememberStaleCommentEntry(videoUrl, cached);
        globals.commentCache.delete(videoUrl);
        trimCommentCache();
        log("info", `[cache] Comment cache for "${videoUrl}" expired after ${cacheAgeMinutes.toFixed(2)} minutes`);
        return false;
    }

    return true;
}

export function getStaleCommentCacheEntry(videoUrl) {
    const cached = globals.commentCache.get(videoUrl);
    if (isCommentEntryStaleRetainable(cached)) return cached;
    const stale = staleCommentFallbackMap.get(videoUrl);
    if (!isCommentEntryStaleRetainable(stale)) {
        staleCommentFallbackMap.delete(videoUrl);
        return null;
    }
    touchCommentCache(staleCommentFallbackMap, videoUrl, stale);
    return stale;
}

export function getStaleCommentCache(videoUrl) {
    return getStaleCommentCacheEntry(videoUrl)?.comments ?? null;
}

export function getCommentCacheEntry(videoUrl) {
    if (!isCommentCacheValid(videoUrl)) {
        return null;
    }
    const entry = globals.commentCache.get(videoUrl);
    if (!entry.tier) entry.tier = 'full';
    if (!(entry.formatted instanceof Map)) entry.formatted = new Map();
    touchCommentCache(globals.commentCache, videoUrl, entry);
    return entry;
}

// 获取弹幕缓存
export function getCommentCache(videoUrl) {
    if (isCommentCacheValid(videoUrl)) {
        log("info", `[cache] Using comment cache for "${videoUrl}"`);
        const entry = globals.commentCache.get(videoUrl);
        touchCommentCache(globals.commentCache, videoUrl, entry);
        return entry.comments;
    }
    return null;
}

function newCommentRevision() {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}-${commentCacheGeneration}`;
}

// 设置弹幕缓存
export function setCommentCache(videoUrl, comments, options = {}) {
    if (!(globals.commentCacheMinutes > 0)) return null;
    if (options.expectedEpoch !== undefined && options.expectedEpoch !== commentCacheEpoch) return null;
    // 写入前先清理主缓存中的过期条目（过期条目自动转入兜底池）
    const now = Date.now();
    const expireMs = globals.commentCacheMinutes * 60 * 1000;
    for (const [key, value] of globals.commentCache.entries()) {
        if (value && (now - value.timestamp > expireMs)) {
            rememberStaleCommentEntry(key, value);
            globals.commentCache.delete(key);
        }
    }

    const tier = options.tier === 'lite' ? 'lite' : 'full';
    const existing = globals.commentCache.get(videoUrl);
    if (options.replaceRevision !== undefined && existing && existing.revision !== options.replaceRevision) return null;
    // A late Lite result cannot displace a still-valid Full result.
    if (options.replaceRevision === undefined && existing?.tier !== 'lite' && existing && tier === 'lite' && isCommentCacheValid(videoUrl)) return null;
    const cacheBytes = estimateCommentCacheBytes(comments);
    if (cacheBytes > getCommentCacheBudgetBytes()) return null;
    const formatHits = existing?.formatHits ?? staleCommentFallbackMap.get(videoUrl)?.formatHits;
    staleCommentFallbackMap.delete(videoUrl);
    const generation = ++commentCacheGeneration;
    touchCommentCache(globals.commentCache, videoUrl, {
        comments,
        timestamp: options.timestamp ?? now,
        videoDuration: options.videoDuration,
        tier,
        revision: options.revision === undefined ? newCommentRevision() : options.revision,
        replacesRevision: options.replaceRevision,
        generation,
        formatted: new Map(),
        formatHits: formatHits ?? new Map(),
        cacheBytes,
    });
    trimCommentCache();

    log("info", `[cache] Cached comments for "${videoUrl}" (${comments.length} comments, tier=${tier})`);
    return generation;
}

export function upgradeCommentCache(videoUrl, comments, options = {}) {
    if (!Array.isArray(comments) || comments.length === 0) return null;
    if (options.expectedEpoch !== undefined && options.expectedEpoch !== commentCacheEpoch) return null;
    const existing = globals.commentCache.get(videoUrl);
    if (!existing) return null;
    if (options.expectedGeneration !== undefined && existing.generation !== options.expectedGeneration) {
        return null;
    }
    const cacheAgeMinutes = (Date.now() - existing.timestamp) / (1000 * 60);
    if (cacheAgeMinutes > globals.commentCacheMinutes) {
        globals.commentCache.delete(videoUrl);
        return null;
    }

    const nextGeneration = ++commentCacheGeneration;
    const cacheBytes = estimateCommentCacheBytes(comments);
    if (cacheBytes > getCommentCacheBudgetBytes()) return null;
    touchCommentCache(globals.commentCache, videoUrl, {
        comments,
        timestamp: existing.timestamp,
        videoDuration: existing.videoDuration,
        tier: 'full',
        revision: newCommentRevision(),
        generation: nextGeneration,
        formatted: new Map(),
        formatHits: existing.formatHits ?? new Map(),
        cacheBytes,
    });
    trimCommentCache();
    log("info", `[cache] Upgraded comment cache for "${videoUrl}" from ${existing.tier || 'lite'} to full (${comments.length} comments)`);
    return nextGeneration;
}

export function getFormattedCommentCache(videoUrl, formatKey) {
    if (!videoUrl || !formatKey) return null;
    const entry = getCommentCacheEntry(videoUrl);
    if (!entry) return null;
    const cached = entry.formatted.get(formatKey);
    if (!cached) return null;
    entry.formatted.delete(formatKey);
    entry.formatted.set(formatKey, cached);
    return {
        result: cached.result,
        tier: cached.tier,
        generation: entry.generation,
        commentTier: entry.tier,
    };
}

export function setFormattedCommentCache(videoUrl, formatKey, result, options = {}) {
    if (!videoUrl || !formatKey || !result) return false;
    if (options.expectedEpoch !== undefined && options.expectedEpoch !== commentCacheEpoch) return false;
    const entry = globals.commentCache.get(videoUrl);
    if (!entry) return false;
    if (options.expectedGeneration !== undefined && entry.generation !== options.expectedGeneration) {
        return false;
    }
    if (!(entry.formatted instanceof Map)) entry.formatted = new Map();
    const tier = options.tier === 'lite' ? 'lite' : 'full';
    const current = entry.formatted.get(formatKey);
    if (current?.tier === 'full' && tier === 'lite') return false;

    const bytes = estimateCommentCacheBytes(result.data);
    const baseBytes = entry.cacheBytes ?? estimateCommentCacheBytes(entry.comments);
    const nextBytes = baseBytes - (current?.bytes ?? 0) + bytes;
    const oldestFormat = !current && entry.formatted.size >= MAX_FORMATTED_CACHE_ENTRIES
        ? entry.formatted.keys().next().value : null;
    const evictedBytes = oldestFormat === null ? 0 : entry.formatted.get(oldestFormat)?.bytes ?? 0;
    if (nextBytes - evictedBytes > getCommentCacheBudgetBytes()) return false;
    if (oldestFormat !== null) entry.formatted.delete(oldestFormat);
    entry.formatted.delete(formatKey);
    entry.formatted.set(formatKey, { result, tier, bytes });
    entry.cacheBytes = nextBytes - evictedBytes;
    touchCommentCache(globals.commentCache, videoUrl, entry);
    trimCommentCache();
    return true;
}

export function getPrewarmedCommentFormats() {
    return ['danuni.v3.bundle', ...new Set(String(globals.commentCachePrewarmFormats ?? 'json,xml')
        .split(',').map(format => format.trim().toLowerCase()).filter(format => format && !['none', 'danuni.v3.bundle'].includes(format)))]
        .slice(0, MAX_FORMATTED_CACHE_ENTRIES);
}

export function trackCommentFormatRequest(entry, format) {
    if (format.length > 64 || !/^[a-z0-9._-]+$/.test(format)) return false;
    if (getPrewarmedCommentFormats().includes(format)) return true;
    entry.formatHits ??= new Map();
    const count = (entry.formatHits.get(format) ?? 0) + 1;
    entry.formatHits.delete(format);
    entry.formatHits.set(format, Math.min(count, 2));
    if (entry.formatHits.size > 32) entry.formatHits.delete(entry.formatHits.keys().next().value);
    return count >= 2;
}

// 清理计数器时也要保留仍被索引或详情引用的 ID 上界。
export function getEpisodeIdFloor() {
    let maxId = 10001;
    const include = episode => {
        if (Number.isSafeInteger(episode?.id) && episode.id >= 0) maxId = Math.max(maxId, episode.id);
    };
    const includeDetails = details => {
        if (!Array.isArray(details)) return;
        for (const anime of details) {
            if (Array.isArray(anime?.links)) anime.links.forEach(include);
        }
    };
    globals.episodeIds.forEach(include);
    includeDetails(globals.animes);
    if (globals.favoriteCache instanceof Map) {
        for (const cached of globals.favoriteCache.values()) includeDetails(cached?.details);
    }
    const now = Date.now();
    if (globals.searchCache instanceof Map) {
        for (const cached of globals.searchCache.values()) {
            if ((now - cached?.timestamp) / 60000 > globals.searchCacheMinutes) continue;
            includeDetails(cached?.details);
        }
    }
    return maxId;
}

// 对外单集调用独立校正；addAnime 的同步批次只需校正一次。
export function addEpisode(url, title) {
    globals.episodeNum = Math.max(globals.episodeNum, getEpisodeIdFloor());
    return allocateEpisode(url, title);
}

// 添加元素到 episodeIds：检查 url 是否存在，若不存在则以自增 id 添加
function allocateEpisode(url, title) {
    // 检查是否已存在相同的 url 和 title
    const existingEpisode = globals.episodeIds.find(episode => episode.url === url && episode.title === title);
    if (existingEpisode) {
        if (!Number.isSafeInteger(existingEpisode.id) || existingEpisode.id < 0
          || globals.episodeIds.some(episode => episode.id === existingEpisode.id && episode.url !== url)) {
            throw new Error('剧集 ID 映射无效，请清理剧集缓存后重试');
        }
        log("info", `[cache] Episode with URL ${url} and title ${title} already exists in episodeIds, returning existing episode.`);
        return existingEpisode; // 返回已存在的 episode
    }

    const nextId = globals.episodeNum + 1;
    if (!Number.isSafeInteger(nextId) || nextId >= Number.MAX_SAFE_INTEGER) throw new Error('剧集 ID 超出安全范围，请清理剧集缓存后重试');
    globals.episodeNum = nextId;
    const newEpisode = { id: nextId, url: url, title: title };

    // 添加新对象
    globals.episodeIds.push(newEpisode);

    log("info", `[cache] Added to episodeIds: ${JSON.stringify(newEpisode)}`);
    return newEpisode; // 返回新添加的对象
}

// 删除指定 URL 的对象从 episodeIds
export function removeEpisodeByUrl(url) {
    const initialLength = globals.episodeIds.length;
    globals.episodeIds = globals.episodeIds.filter(episode => episode.url !== url);
    const removedCount = initialLength - globals.episodeIds.length;
    if (removedCount > 0) {
        log("info", `[cache] Removed ${removedCount} episode(s) from episodeIds with URL: ${url}`);
        return true;
    }
    log("error", `[cache] No episode found in episodeIds with URL: ${url}`);
    return false;
}

// 根据 ID 查找 URL
export function findUrlById(id) {
    const episode = globals.episodeIds.find(episode => episode.id === id);
    if (episode) {
        log("info", `[cache] Found URL for ID ${id}: ${episode.url}`);
        return episode.url;
    }

    const resolved = resolveEpisodeContextById(id);
    if (resolved?.link?.url) {
        log("info", `[cache] Found URL for ID ${id} via cached anime details: ${resolved.link.url}`);
        return resolved.link.url;
    }

    log("error", `[cache] No URL found for ID: ${id}`);
    return null;
}

// 根据 ID 查找 episodeIds 数组下标
export function findIndexById(id) {
    const index = globals.episodeIds.findIndex(episode => episode.id === id);
    if (index !== -1) {
        log("info", `[cache] Found index for ID ${id}: ${index}`);
        return index;
    }

    const resolved = resolveEpisodeContextById(id);
    if (resolved) {
        log("info", `[cache] Found index for ID ${id} via cached anime details: ${resolved.index}`);
        return resolved.index;
    }

    log("error", `[cache] No index found for ID: ${id}`);
    return -1;
}

// 根据 ID 查找 TITLE
export function findTitleById(id) {
    const episode = globals.episodeIds.find(episode => episode.id === id);
    if (episode) {
        log("info", `[cache] Found TITLE for ID ${id}: ${episode.title}`);
        return episode.title;
    }

    const resolved = resolveEpisodeContextById(id);
    if (resolved?.link?.title) {
        log("info", `[cache] Found TITLE for ID ${id} via cached anime details: ${resolved.link.title}`);
        return resolved.link.title;
    }

    log("error", `[cache] No TITLE found for ID: ${id}`);
    return null;
}

// 根据 ID 查找 animeTitle
export function findAnimeTitleById(id) {
    const resolved = resolveEpisodeContextById(id);
    if (resolved?.anime?.animeTitle) {
        log("info", `[cache] Found animeTitle for ID ${id}: ${resolved.anime.animeTitle}`);
        return resolved.anime.animeTitle;
    }

    log("error", `[cache] No animeTitle found for ID: ${id}`);
    return null;
}

// addAnime 失败时除日志外，把可操作原因记录在请求级 detailStore 上（Map 对象上的自有属性，
// 不是 Map 条目，因此不会被 collectUniqueAnimeDetails 收进全局搜索缓存），供响应层提示用户。
export function getAddAnimeError(detailStore) {
    return detailStore instanceof Map ? (detailStore.__addAnimeError || '') : '';
}

// 逐源隔离的详情存储也要把失败原因合并到请求级存储；先到先得，只保留第一条。
export function mergeAddAnimeError(target, source) {
    if (source instanceof Map && target instanceof Map && !getAddAnimeError(target)) {
        const message = getAddAnimeError(source);
        if (message) target.__addAnimeError = message;
    }
    return target;
}

// 添加 anime 对象到 animes，并将其 links 添加到 episodeIds
export function addAnime(anime, detailStore = null) {
    anime = Anime.fromJson(anime);
    const previousEpisodeCount = globals.episodeIds.length;
    let previousEpisodeNum = globals.episodeNum;
    let allocationComplete = false;
    try {
        // 确保 anime 有 links 属性且是数组
        if (!anime.links || !Array.isArray(anime.links)) {
            log("error", `[cache] Invalid or missing links in anime: ${JSON.stringify(anime)}`);
            return false;
        }

        globals.episodeNum = Math.max(globals.episodeNum, getEpisodeIdFloor());
        previousEpisodeNum = globals.episodeNum; // 分配失败不能回退到既有引用上界以下。
        // 同步批次内部自增，避免每集重复扫描全部引用。
        const newLinks = [];
        anime.links.forEach(link => {
            if (link.url) {
                const episode = allocateEpisode(link.url, link.title);
                if (episode) {
                    newLinks.push(episode); // 仅添加成功添加的 episode
                }
            } else {
                log("error", `[cache] Invalid link in anime, missing url: ${JSON.stringify(link)}`);
            }
        });

        // 创建新的 anime 副本
        const animeCopy = Anime.fromJson({ ...anime, links: newLinks });
        allocationComplete = true;

        // 当前请求内额外保留一份详情，避免被全局数量上限裁剪后丢失
        storeAnimeDetail(detailStore, animeCopy);

        // 检查是否已存在相同 animeId 的 anime
        const existingAnimeIndex = globals.animes.findIndex(a => a.animeId === anime.animeId);

        if (existingAnimeIndex !== -1) {
            // 如果存在，先删除旧的
            globals.animes.splice(existingAnimeIndex, 1);
            log("info", `[cache] Removed old anime at index: ${existingAnimeIndex}`);
        }

        // 将新的添加到数组末尾（最新位置）
        globals.animes.push(animeCopy);
        log("info", `[cache] Added anime to latest position: ${anime.animeId}`);

        // 检查是否超过 MAX_ANIMES，超过则删除最早的
        if (globals.animes.length > globals.MAX_ANIMES) {
            const removeSuccess = removeEarliestAnime();
            if (!removeSuccess) {
                log("error", "[cache] Failed to remove earliest anime, but continuing");
            }
        }

        return true;
    } catch (error) {
        if (!allocationComplete) {
            // 分配过程同步执行，尚未发布详情；只回滚本次追加的 ID，保留既有映射。
            globals.episodeIds.length = previousEpisodeCount;
            globals.episodeNum = previousEpisodeNum;
        }
        log("error", `[cache] addAnime failed: ${error.message}`);
        if (detailStore instanceof Map) detailStore.__addAnimeError = error.message;
        return false;
    } finally {
        // 诊断日志只用于排查，不能反过来把已经写入成功的 anime 判成失败：
        // 外部恢复的历史快照里可能残留 links 为 null 的条目，序列化会抛错。
        try {
            log("info", `[cache] animes: ${JSON.stringify(
              globals.animes.map(anime => ({
                links: anime.links,
                animeId: anime.animeId,
                bangumiId: anime.bangumiId,
                animeTitle: anime.animeTitle
              })),
              (key, value) => key === "links" ? (Array.isArray(value) ? value.length : 0) : value
            )}`);
        } catch (error) {
            log("warn", `[cache] animes 诊断序列化失败: ${error.message}`);
        }
    }
}
// 删除最早添加的 anime，并从 episodeIds 删除其 links 中的 url
export function removeEarliestAnime() {
    if (globals.animes.length === 0) {
        log("error", "[cache] No animes to remove.");
        return false;
    }

    // 移除最早的 anime（第一个元素）
    const removedAnime = globals.animes.shift();
    log("info", `[cache] Removed earliest anime: ${JSON.stringify(removedAnime)}`);

    // 从 episodeIds 删除该 anime 的所有 links 中的 url
    if (removedAnime.links && Array.isArray(removedAnime.links)) {
        removedAnime.links.forEach(link => {
            if (link.url) {
                removeEpisodeByUrl(link.url);
            }
        });
    }

    return true;
}

// 将所有动漫的 animeId 存入 lastSelectMap 的 animeIds 数组中
export function storeAnimeIdsToMap(curAnimes, key) {
    const uniqueAnimeIds = new Set();
    
    const oldValue = globals.lastSelectMap.get(key);
    
    // 保留旧的 animeIds，确保包含全量季度的 ID 列表不被单季度搜索结果覆盖
    if (oldValue && Array.isArray(oldValue.animeIds)) {
        for (const id of oldValue.animeIds) {
            uniqueAnimeIds.add(id);
        }
    }

    for (const anime of curAnimes) {
        uniqueAnimeIds.add(anime.animeId);
    }

    // 保存旧的 prefer/source/offsets/explicitBySeason（兼容旧结构）
    const oldPrefer = oldValue?.prefer;
    const oldSource = oldValue?.source;
    const oldPreferBySeason = oldValue?.preferBySeason;
    const oldSourceBySeason = oldValue?.sourceBySeason;
    const oldOffsets = oldValue?.offsets;
    const oldExplicitBySeason = oldValue?.explicitBySeason;

    const preferBySeason = oldPreferBySeason ? { ...oldPreferBySeason } : {};
    const sourceBySeason = oldSourceBySeason ? { ...oldSourceBySeason } : {};

    if (oldPrefer !== undefined) {
        preferBySeason.default = oldPrefer;
    }
    if (oldSource !== undefined) {
        sourceBySeason.default = oldSource;
    }

    // 如果key已存在，先删除它（为了更新顺序，保证 FIFO）
    if (globals.lastSelectMap.has(key)) {
        globals.lastSelectMap.delete(key);
    }

    // 添加新记录，保留prefer字段
    globals.lastSelectMap.set(key, {
        animeIds: [...uniqueAnimeIds],
        ...(Object.keys(preferBySeason).length > 0 && { preferBySeason }),
        ...(Object.keys(sourceBySeason).length > 0 && { sourceBySeason }),
        ...(oldOffsets !== undefined && { offsets: oldOffsets }),
        ...(oldExplicitBySeason !== undefined && { explicitBySeason: { ...oldExplicitBySeason } })
    });

    // 检查是否超过 MAX_LAST_SELECT_MAP，超过则删除最早的
    if (globals.lastSelectMap.size > globals.MAX_LAST_SELECT_MAP) {
        const firstKey = globals.lastSelectMap.keys().next().value;
        globals.lastSelectMap.delete(firstKey);
        log("info", `[cache] Removed earliest entry from lastSelectMap: ${firstKey}`);
    }
}

// 根据给定的 commentId 查找对应的 animeId
export function findAnimeIdByCommentId(commentId) {
  const resolved = resolveEpisodeContextById(commentId);
  if (resolved) {
    // 返回别名列表以支持跨源标题差异的偏好记录校验
    return [resolved.anime.animeId, resolved.anime.source, resolved.link.title, resolved.anime.aliases || []];
  }
  return [null, null, null, []];
}

// 通过 animeId 查找 lastSelectMap 中 animeIds 包含该 animeId 的 key，并设置其 prefer 为 animeId
export function setPreferByAnimeId(animeId, source, season = null, offset = null) {
  for (const [key, value] of globals.lastSelectMap.entries()) {
    if (value.animeIds && value.animeIds.includes(animeId)) {
      const seasonKey = season === null ? 'default' : String(season);
      value.preferBySeason = value.preferBySeason || {};
      value.sourceBySeason = value.sourceBySeason || {};
      value.preferBySeason[seasonKey] = animeId;
      value.sourceBySeason[seasonKey] = source;
      value.explicitBySeason = value.explicitBySeason || {};
      value.explicitBySeason[seasonKey] = true;
      if (season !== null && offset !== null) {
        value.offsets = value.offsets || {};
        value.offsets[seasonKey] = offset;
      }
      globals.lastSelectMap.set(key, value); // 确保更新被保存
      return key; // 返回被修改的 key
    }
  }
  return null; // 如果没有找到匹配的 key，返回 null
}

export function setPreferForTitle(title, animeId, source, season = null, offset = null) {
  const key = String(title || '').trim();
  if (!key || animeId === null || animeId === undefined) return null;

  const oldValue = globals.lastSelectMap.get(key) || {};
  const animeIds = new Set(Array.isArray(oldValue.animeIds) ? oldValue.animeIds : []);
  animeIds.add(animeId);
  const seasonKey = season === null ? 'default' : String(season);
  const preferBySeason = { ...(oldValue.preferBySeason || {}), [seasonKey]: animeId };
  const sourceBySeason = { ...(oldValue.sourceBySeason || {}), [seasonKey]: source };
  const explicitBySeason = { ...(oldValue.explicitBySeason || {}), [seasonKey]: true };
  const offsets = { ...(oldValue.offsets || {}) };
  if (season !== null && offset !== null) offsets[seasonKey] = offset;

  if (globals.lastSelectMap.has(key)) globals.lastSelectMap.delete(key);
  globals.lastSelectMap.set(key, {
    animeIds: [...animeIds],
    preferBySeason,
    sourceBySeason,
    explicitBySeason,
    ...(Object.keys(offsets).length > 0 && { offsets })
  });

  if (globals.lastSelectMap.size > globals.MAX_LAST_SELECT_MAP) {
    globals.lastSelectMap.delete(globals.lastSelectMap.keys().next().value);
  }
  return key;
}

export function hasSeasonSpecificPreference(title, season) {
  if (season === null || season === undefined) return false;
  const value = globals.lastSelectMap.get(String(title || '').trim());
  if (!value) return false;
  const seasonKey = String(season);
  return value.explicitBySeason?.[seasonKey] === true;
}

export function hasLegacySeasonPreference(title, season) {
  if (season === null || season === undefined) return false;
  const value = globals.lastSelectMap.get(String(title || '').trim());
  if (!value) return false;
  const seasonKey = String(season);
  const hasOwn = object => object && Object.prototype.hasOwnProperty.call(object, seasonKey);
  const hasRecord = hasOwn(value.preferBySeason) || hasOwn(value.sourceBySeason) || hasOwn(value.offsets);
  return Boolean(hasRecord && value.explicitBySeason?.[seasonKey] !== true);
}

// 通过 title 查询优选 animeId（按 season 维度）
export function getPreferAnimeId(title, season = null) {
  const value = globals.lastSelectMap.get(title);
  if (!value) {
    return [null, null, null];
  }

  const seasonKey = season === null ? 'default' : String(season);
  const preferBySeason = value.preferBySeason || {};
  const sourceBySeason = value.sourceBySeason || {};

  const prefer = preferBySeason[seasonKey] ?? preferBySeason.default ?? value.prefer ?? null;
  const source = sourceBySeason[seasonKey] ?? sourceBySeason.default ?? value.source ?? null;
  const offsets = value.offsets || null;

  return [prefer, source, offsets];
}

// 清理所有过期的 IP 记录（超过 1 分钟没有请求的 IP）
// 每次限流检查都会调用全表扫描，按最小间隔节流：间隔内的调用直接跳过（短时间内重复清理无新增可清）
const IP_CLEANUP_MIN_INTERVAL = 10 * 1000;
let lastIpCleanupAt = 0;

export function cleanupExpiredIPs(currentTime) {
  if (currentTime - lastIpCleanupAt < IP_CLEANUP_MIN_INTERVAL) return;
  lastIpCleanupAt = currentTime;
  const oneMinute = 60 * 1000;
  let cleanedCount = 0;

  for (const [ip, timestamps] of globals.requestHistory.entries()) {
    const validTimestamps = timestamps.filter(ts => currentTime - ts <= oneMinute);
    if (validTimestamps.length === 0) {
      globals.requestHistory.delete(ip);
      cleanedCount++;
      log("info", `[system] [Rate Limit] Cleaned up expired IP record: ${ip}`);
    } else if (validTimestamps.length < timestamps.length) {
      globals.requestHistory.set(ip, validTimestamps);
    }
  }

  if (cleanedCount > 0) {
    log("info", `[system] [Rate Limit] Cleanup completed: removed ${cleanedCount} expired IP records`);
  }
}

export const queryCacheKeys = [
  'animes', 'episodeIds', 'episodeNum', 'reqRecords', 'lastSelectMap', 'todayReqNum', 'pipelineTraces'
];

// 请求记录先去重再截断：同一 requestId 只保留最新一条，无 requestId 的记录不参与去重
function restoreRequestRecords(list) {
  if (!Array.isArray(list)) return [];
  const seenIds = new Set();
  const kept = [];
  for (let index = list.length - 1; index >= 0 && kept.length < globals.MAX_RECORDS; index--) {
    const record = list[index];
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const requestId = record.requestId == null ? '' : String(record.requestId);
    if (requestId) {
      if (seenIds.has(requestId)) continue;
      seenIds.add(requestId);
    }
    kept.push(record);
  }
  return kept.reverse();
}

// 取待持久化的取值：追踪记录由 pipeline-trace 持有，其余读取全局变量
export function cacheSnapshotValue(key) {
  return key === 'pipelineTraces' ? getTraceRecords() : globals[key];
}

// 业务可以降级到内存；未成功读取的后端在本进程内保持只读，避免覆盖未知快照。
export function canPersistCacheKey(key, backend) {
  if (key === 'favoriteCache' || key === 'favoritesCache') return globals.favoriteCacheWritable[backend] !== false;
  return !queryCacheKeys.includes(key)
    || (globals.queryCacheInitialized && globals.queryCacheWritable[backend] === true);
}

// 只在启动时选择一次内存快照；各后端仍独立确认自身数据与写入资格。
export async function restoreQueryCache(backend, read, hashes, restored = {}, isCurrent = () => true) {
  if (globals.queryCacheWritable[backend] !== undefined) return;
  globals.queryCacheWritable[backend] = false;
  const values = await read(queryCacheKeys);
  if (!isCurrent()) throw new Error('缓存连接已切换');
  if (!Array.isArray(values) || values.length !== queryCacheKeys.length) {
    throw new Error('查询缓存响应不完整');
  }
  let damaged = false;
  const snapshot = values.map((raw, index) => {
    const key = queryCacheKeys[index];
    try {
      if (raw instanceof Error) throw raw;
      if (raw === null) return { key };
      if (typeof raw !== 'string') throw new Error('响应无效');
      const value = JSON.parse(raw);
      const valid = ['animes', 'episodeIds', 'reqRecords', 'pipelineTraces'].includes(key)
        ? Array.isArray(value)
        : ['episodeNum', 'todayReqNum'].includes(key)
          ? Number.isSafeInteger(value) && value >= 0 && (key !== 'episodeNum' || value < Number.MAX_SAFE_INTEGER)
          : value !== null && typeof value === 'object' && !Array.isArray(value);
      if (!valid) throw new Error('数据类型无效');
      return { key, value, hash: simpleHash(raw) };
    } catch (error) {
      if (backend !== 'file') throw error;
      // 先保留原文件，备份失败则不允许写回这个后端。
      if (!backupQueryCacheFile(key)) throw new Error(`无法备份损坏缓存 ${key}`);
      damaged ||= ['animes', 'episodeIds', 'episodeNum'].includes(key);
      log('warn', `[cache] ${key} 损坏，已保留备份并跳过: ${error.message}`);
      return { key };
    }
  });
  const data = Object.fromEntries(snapshot.filter(item => item.value !== undefined).map(item => [item.key, item.value]));
  // 已知计数器和 ID 上界跨后端取最大值，不能随快照优先级回退。
  let maxId = Math.max(10001, globals.episodeNum, data.episodeNum || 0);
  const links = (data.animes || []).flatMap(anime => Array.isArray(anime?.links) ? anime.links : []);
  for (const episode of [...(data.episodeIds || []), ...links]) {
    if (Number.isSafeInteger(episode?.id)) maxId = Math.max(maxId, episode.id);
  }
  // 同一快照内也可能有部分写入；冲突映射不能拼接，更不能写回其他后端。
  const episodes = new Map();
  for (const episode of [...(data.episodeIds || []), ...links]) {
    if (!Number.isSafeInteger(episode?.id) || episode.id < 0 || episode.id >= Number.MAX_SAFE_INTEGER || typeof episode.url !== 'string'
      || (episodes.has(episode.id) && episodes.get(episode.id).url !== episode.url)) {
      log('warn', `[cache] ${backend} 剧集 ID 映射无效或冲突，已保留该后端，尝试其他快照`);
      return;
    }
    episodes.set(episode.id, episode);
  }
  // 校验整个后端后才提交计数器和 hash；无效快照不能先污染全局状态。
  globals.episodeNum = maxId;
  restored.idFloorKnown ||= data.episodeNum !== undefined || episodes.size > 0;
  restored.damagedIds ||= damaged;
  for (const { key, hash } of snapshot) {
    delete hashes[key];
    if (hash !== undefined) hashes[key] = hash;
  }
  globals.queryCacheWritable[backend] = true;
  if (globals.queryCacheInitialized) return;
  // 有详情和链接的快照优先于只有索引/残缺详情的快照；不跨后端拼接这两个关联键。
  const rank = data.animes?.length && links.length ? 2 : data.animes?.length || episodes.size ? 1 : 0;
  if (rank > (restored.episodes || 0)) {
    globals.animes = data.animes || [];
    globals.episodeIds = [...episodes.values()];
    restored.episodes = rank;
  }
  // 偏好和辅助记录可分别回退；空数组/对象和计数器本身不抢占整组恢复。
  for (const key of ['lastSelectMap', 'reqRecords', 'todayReqNum']) {
    const value = data[key];
    const hasData = key === 'lastSelectMap' ? value && Object.keys(value).length > 0
      : key === 'reqRecords' ? value?.length > 0 : value > 0;
    if (!restored[key] && hasData) {
      globals[key] = key === 'lastSelectMap'
        ? new Map(Object.entries(value))
        : key === 'reqRecords'
          ? restoreRequestRecords(value)
          : value;
      restored[key] = true;
    }
  }
  // 追踪记录与请求记录同源恢复，序号由追踪模块接续
  if (!restored.pipelineTraces && Array.isArray(data.pipelineTraces) && data.pipelineTraces.length > 0) {
    replaceTraceRecords(data.pipelineTraces);
    restored.pipelineTraces = true;
  }
  // 仅有请求记录时也要抬高序号下限，避免新请求与历史记录指向同一条详情
  for (const record of globals.reqRecords || []) bumpTraceSequence(record?.requestId);
}

const backedUpCacheFiles = new Set();
const backupRetryAfter = new Map();
let cacheFileSequence = 0;
function backupQueryCacheFile(key) {
  const cacheFilePath = path.join(getDirname(), '..', '..', '.cache', key);
  if (backedUpCacheFiles.has(cacheFilePath) || !fs.existsSync(cacheFilePath)) return true;
  if (Date.now() < (backupRetryAfter.get(cacheFilePath) || 0)) return false;
  const backup = `${cacheFilePath}.bak-${Date.now()}-${process.pid}-${++cacheFileSequence}`;
  const temporary = `${backup}.tmp`;
  try {
    fs.copyFileSync(cacheFilePath, temporary, fs.constants.COPYFILE_EXCL);
    fs.renameSync(temporary, backup);
    // 只轮换程序生成的备份；新备份确认成功后才删除旧文件，跨重启最多保留两份。
    const directory = path.dirname(cacheFilePath);
    const backups = fs.readdirSync(directory)
      .filter(name => name.startsWith(`${key}.bak-`) && /^\d+-\d+(?:-\d+)?$/.test(name.slice(`${key}.bak-`.length)))
      .map(name => ({ name, mtime: fs.statSync(path.join(directory, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
    for (const old of backups.slice(2)) fs.unlinkSync(path.join(directory, old.name));
    backedUpCacheFiles.add(cacheFilePath);
    backupRetryAfter.delete(cacheFilePath);
    if (backedUpCacheFiles.size === 1) log('info', `[cache] 已保留覆盖前的查询缓存: ${backup}`);
    return true;
  } catch (error) {
    // 不放行覆盖；短暂磁盘故障冷却后可重试，不随每次请求重复打印堆栈。
    for (const target of [temporary, backup]) {
      try { fs.unlinkSync(target); } catch {}
    }
    backupRetryAfter.set(cacheFilePath, Date.now() + 30000);
    log('warn', `[cache] ${key} 备份失败，30 秒后重试，原文件保持不变: ${error.message}`);
    return false;
  }
}

// 获取当前文件目录的兼容方式
export function getDirname() {
  // Bun exposes __dirname in ESM too; only retain the old CJS path on Node.
  if (!standaloneServer && typeof process.versions?.bun === 'undefined' && typeof __dirname !== 'undefined') {
    // CommonJS 环境 (Vercel)
    return __dirname;
  }
  // ES Module 环境 (本地)
  // 假设 cache-util.js 在 danmu_api/utils/ 目录下
  return path.join(process.cwd(), 'danmu_api', 'utils');
}

// 从本地缓存目录读取缓存数据
export function readCacheFromFile(key) {
  const cacheFilePath = path.join(getDirname(), '..', '..', '.cache', `${key}`);
  try {
    const fileContent = fs.readFileSync(cacheFilePath, 'utf8');
    return JSON.parse(fileContent);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// 将缓存数据写入本地缓存文件
export function writeCacheToFile(key, value, { force = false } = {}) {
  if (globals.localCacheEnabled === false || (!force && !canPersistCacheKey(key, 'file'))) return false;
  const cacheFilePath = path.join(getDirname(), '..', '..', '.cache', `${key}`);
  if (queryCacheKeys.includes(key) && !backupQueryCacheFile(key)) return false;
  const temporaryPath = `${cacheFilePath}.tmp-${process.pid}-${++cacheFileSequence}`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporaryPath, cacheFilePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  return true;
}

// 从本地获取缓存
export async function getLocalCaches(restored = {}) {
  if (globals.localCacheEnabled === false) return true;
  let success = true;
  try {
    await loadFileCacheModules();
    await restoreQueryCache('file', keys => keys.map(key => {
      try {
        const raw = readCacheFromFile(key);
        return raw == null ? null : typeof raw === 'string' ? raw : JSON.stringify(raw);
      } catch (error) {
        return error;
      }
    }), globals.localFileHashes, restored);
  } catch (error) {
    log('error', `[cache] 查询缓存恢复失败: ${error.message}`);
    success = false;
  }
  if (!globals.localCacheInitialized) {
    globals.favoriteCacheWritable.file = false;
    try {
      await loadFileCacheModules();
      const raw = readCacheFromFile('favoritesCache');
      if (raw !== null) {
        const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('收藏缓存数据类型无效');
        loadFavorites(value);
        globals.localFileHashes.favoriteCache = simpleHash(JSON.stringify(saveFavorites()));
      }
      globals.favoriteCacheWritable.file = true;
    } catch (error) {
      log('error', `[cache] 收藏缓存恢复失败，暂停文件收藏写入至重启: ${error.message}`);
      success = false;
    } finally {
      globals.localCacheInitialized = true;
    }
  }
  return success;
}

// 更新本地缓存
export async function updateLocalCaches({ keys, force = false } = {}) {
  if (globals.localCacheEnabled === false) return true;
  try {
    await loadFileCacheModules();
    log("info", '[cache] updateLocalCaches start.');
    const updates = [];
    let saved = true;

    // 检查每个变量的哈希值
    const variables = [
      { key: 'animes', value: globals.animes },
      { key: 'episodeIds', value: globals.episodeIds },
      { key: 'episodeNum', value: globals.episodeNum },
      { key: 'reqRecords', value: globals.reqRecords },
      { key: 'pipelineTraces', value: getTraceRecords() },
      { key: 'lastSelectMap', value: globals.lastSelectMap },
      { key: 'todayReqNum', value: globals.todayReqNum },
      { key: 'favoritesCache', value: globals.favoriteCache }
    ];

    for (const { key, value } of variables) {
      if (keys && !keys.includes(key)) continue;
      if (!force && !canPersistCacheKey(key, 'file')) { saved = false; continue; }
      // 对于 lastSelectMap（Map 对象），需要转换为普通对象后再序列化
      const serializedValue = key === 'lastSelectMap'
        ? JSON.stringify(Object.fromEntries(value))
        : key === 'favoritesCache'
          ? JSON.stringify(saveFavorites())
          : JSON.stringify(value);
      const currentHash = simpleHash(serializedValue);
      const hashKey = key === 'favoritesCache' ? 'favoriteCache' : key;
      if (force || currentHash !== globals.localFileHashes[hashKey]) {
        if (!writeCacheToFile(key, serializedValue, { force })) { saved = false; continue; }
        globals.localFileHashes[hashKey] = currentHash;
        updates.push({ key });
      }
    }

    // 输出更新日志
    if (updates.length > 0) {
      log("info", `[cache] Updated local caches for keys: ${updates.map(u => u.key).join(', ')}`);
    } else {
      log("info", '[cache] No changes detected, skipping local cache update.');
    }

    return saved;
  } catch (error) {
    log("error", `[cache] updateLocalCaches failed: ${error.message}`, error.stack);
    log("error", `[cache] Error details - Name: ${error.name}, Cause: ${error.cause ? error.cause.message : 'N/A'}`);
    return false;
  }
}

// 判断是否有效的本地缓存目录
export async function judgeLocalCacheValid(urlPath, deployPlatform) {
  if (globals.localCacheEnabled === false) {
    globals.localCacheValid = false;
    return;
  }
  if (deployPlatform === 'node') {
    try {
      await loadFileCacheModules();

      if (!globals.localCacheValid && urlPath !== "/favicon.ico" && urlPath !== "/robots.txt") {
        const cacheDirPath = path.join(getDirname(), '..', '..', '.cache');

        if (fs.existsSync(cacheDirPath)) {
          globals.localCacheValid = true;
        } else {
          globals.localCacheValid = false;
        }
      }
    } catch (error) {
      log("warn", "[cache] Node.js modules not available:", error.message);
      globals.localCacheValid = false;
    }
  }
}

export function createRecoveryMatchCache({ now = Date.now, limit = 500 } = {}) {
  const stores = new WeakMap();
  const keyFor = ticket => JSON.stringify([ticket.request.title, ticket.request.season, ticket.request.episode, ticket.request.year ?? null, ticket.preferredPlatform || null]);
  const catalogSnapshot = ticket => [...ticket.searchCache].filter(([key]) =>
    key === ticket.request.title || key.startsWith(`${ticket.request.title}_S`))
    .map(([key, entry]) => ({ key, entry, timestamp: entry.timestamp }));
  const unchanged = (ticket, snapshot) => {
    const current = catalogSnapshot(ticket);
    return current.length === snapshot.length && snapshot.every(row => {
      const entry = ticket.searchCache.get(row.key);
      return entry === row.entry && entry?.timestamp === row.timestamp;
    });
  };
  const validTicket = (ticket, options) => {
    const current = options.current(ticket);
    return current && current.store === ticket.store && current.searchCache === ticket.searchCache && current.signature === ticket.signature
      && options.generation() === ticket.generation;
  };
  return {
    ticket(input) {
      let store = stores.get(input.searchCache);
      if (!store || store.signature !== input.signature || store.generation !== input.generation) {
        store = { signature: input.signature, generation: input.generation, entries: new Map() };
        stores.set(input.searchCache, store);
      }
      return { ...input, store };
    },
    capture(ticket) {
      return { ...ticket, catalogs: catalogSnapshot(ticket) };
    },
    read(ticket, options) {
      const key = keyFor(ticket);
      const cached = ticket.store.entries.get(key);
      if (!cached) return null;
      const ttl = options.ttlMs();
      if (!(ttl > 0) || !validTicket(ticket, options) || now() - cached.timestamp >= ttl
          || !unchanged(ticket, cached.catalogs)
          || cached.catalogs.some(row => now() - row.timestamp >= ttl)
          || options.isFavorite(`${ticket.request.title}_S${cached.attempt.recoverySeason}`)
          || !options.isPlayable(cached.attempt)) {
        ticket.store.entries.delete(key);
        return null;
      }
      return structuredClone(cached.attempt);
    },
    write(ticket, attempt, options) {
      if (!attempt.recoveryAvailable || !(options.ttlMs() > 0) || !validTicket(ticket, options)
          || options.isFavorite(`${ticket.request.title}_S${attempt.recoverySeason}`) || !options.isPlayable(attempt)) return;
      const catalogs = ticket.catalogs;
      if (!catalogs?.length || !unchanged(ticket, catalogs)) return;
      const { recoveryData, ...result } = attempt;
      for (const [key, cached] of ticket.store.entries) {
        if (now() - cached.timestamp >= options.ttlMs()) ticket.store.entries.delete(key);
      }
      ticket.store.entries.set(keyFor(ticket), { timestamp: now(), catalogs, attempt: structuredClone(result) });
      while (ticket.store.entries.size > limit) ticket.store.entries.delete(ticket.store.entries.keys().next().value);
    }
  };
}
