import { globals } from '../configs/globals.js';
import { getPageTitle, jsonResponse, httpGet, sourceLogContext, runWithHttpCache, httpCacheContext, httpFailureContext, isHttpUrl, isPublicHttpUrl } from '../utils/http-util.js';
import { log, probeCommentResponse, probeRecoveryCandidates } from '../utils/log-util.js'
import { simplized } from '../utils/zh-util.js';
import { platformKey, platformTitleKey } from '../utils/platform-util.js';
import { setRedisKey, updateRedisCaches } from "../utils/redis-util.js";
import { setLocalRedisKey, updateLocalRedisCaches } from "../utils/local-redis-util.js";
import {
    setCommentCache, upgradeCommentCache, getCommentCacheEntry, getCommentCacheEpoch, isCommentCacheReusable,
    addAnime, findAnimeIdByCommentId, findTitleById, findUrlById, getCommentCache, getPreferAnimeId,
    getSearchCache, getExactMatchCache, matchSearchCacheKey, setMatchSearchCache, removeRelatedSearchCaches, relatedAnimeDetails, removeEarliestAnime, resolveAnimeById, resolveAnimeByIdFromDetailStore, setPreferByAnimeId, setPreferForTitle, setSearchCache, storeAnimeIdsToMap, writeCacheToFile,
    updateLocalCaches, setLastSearch, getLastSearch, findAnimeTitleById, findIndexById, hasSeasonSpecificPreference, hasLegacySeasonPreference, getAddAnimeError, mergeAddAnimeError,
    createRecoveryMatchCache, getCommentRefreshDelay, markCommentRefreshCooldown
} from "../utils/cache-util.js";
import { resolveFavoriteForSearchKeyword, resolveFileFavorite, fileFavoriteKey } from "../utils/favorite-util.js";
import { formatDanmuResponse, convertToDanmakuJson, prewarmCommentFormats } from "../utils/danmu-util.js";
import {
  canFitDanAnyFullTask,
  captureDanAnyDirectCalls,
  getActiveLifecycleContext,
  getDanAnyDualTrackSession,
  registerDualTrackFullBuilder,
  replayDirectDanAnyCalls,
  resolveEffectiveDanAnyMode,
  runWithDanAnyDualTrack,
  runWithDanAnyMode,
  scheduleDanAnyBackgroundTask,
  shouldAllowBackgroundFullUpgrade,
} from "../utils/dan-any.js";
import {
  getCommentCacheStateWithL2,
  writePersistedCommentCache,
} from "../utils/comment-cache-store.js";
import { resolveOffsetRule, applyOffset, stripLinkOffset, offsetDuration } from "../utils/offset-util.js";
import { filterMappingQualifierCandidates, filterMappingTargetCandidates, resolveAutoMatchMapping } from "../utils/auto-match-mapping-util.js";
import { ensureRemoteAutoMatchMapping, getEffectiveAutoMatchMappingRules } from "../utils/auto-match-mapping-url-util.js";
import { 
  extractEpisodeTitle, stripEpisodePlatform, convertChineseNumber, parseFileName, createDynamicPlatformOrder, normalizeTitleForMatch,
  extractYear, titleMatches, extractAnimeInfo, extractEpisodeNumberFromTitle, extractSeasonNumberFromAnimeTitle, extractSeasonZeroBaseTitle, extractAnimeTitle, formatDubVersionTitle
} from "../utils/common-util.js";
import { getTMDBChineseTitle, getTmdbSeasonBoundaries, resolveRecoveryContext, inspectRecoveryCandidate, isProvenWrongEpisode } from "../utils/tmdb-util.js";
import { applyMergeLogic, mergeDanmakuList, MERGE_DELIMITER, alignSourceTimelines, sanitizeUrl } from "../utils/merge-util.js";
import { getHanjutvSourceLabel } from "../utils/hanjutv-util.js";
import AIClient from '../utils/ai-util.js';
import { getSourceByKey, getSourceMetaByKey, getSourceLabel, getLogNameByKey } from "../sources/registry.js";
import { isHongguoPlayerUrl, isHongguoSeriesId } from "../sources/hongguo.js";
import BilibiliSource from "../sources/bilibili.js"; // resolveB23Link 为 BilibiliSource 实例方法，单测中仍需直接 new
import { Anime, AnimeMatch, Episodes, Bangumi } from "../models/dandan-model.js";
import { createPhaseTimer, describeConfigValue, maskCredentialParams, markStepActive, peekConfigEffects, traceStep, recordConfigEffect } from "../utils/pipeline-trace.js";
import { searchBangumiData, getBangumiDataGeneration } from '../utils/bangumi-data-util.js';

// =====================
// 兼容弹弹play接口
// =====================

// 所有弹幕源实例统一由 sources/registry.js 注册表管理并按依赖顺序实例化，
// 新增源只需在 registry.js 加一条配置，无需在此处 import / new / 维护 if/else 分发链。
// 下列局部变量保留与原变量名一致，供文件内既有的源实例引用直接使用（一次性从注册表取用）。
const kan360Source = getSourceByKey('360');
const vodSource = getSourceByKey('vod');
const renrenSource = getSourceByKey('renren');
const hanjutvSource = getSourceByKey('hanjutv');
const bahamutSource = getSourceByKey('bahamut');
const dandanSource = getSourceByKey('dandan');
const customSource = getSourceByKey('custom');
const tencentSource = getSourceByKey('tencent');
const youkuSource = getSourceByKey('youku');
const iqiyiSource = getSourceByKey('iqiyi');
const mangoSource = getSourceByKey('imgo');
const bilibiliSource = getSourceByKey('bilibili');
const miguSource = getSourceByKey('migu');
const sohuSource = getSourceByKey('sohu');
const leshiSource = getSourceByKey('leshi');
const xiguaSource = getSourceByKey('xigua');
const maiduiduiSource = getSourceByKey('maiduidui');
const aiyifanSource = getSourceByKey('aiyifan');
const hongguoSource = getSourceByKey('hongguo');
const animekoSource = getSourceByKey('animeko');
const lanercSource = getSourceByKey('lanerc');
const fiveDmSource = getSourceByKey('5dm');
const otherSource = getSourceByKey('other');
const localSource = getSourceByKey('local');
const doubanSource = getSourceByKey('douban');
const tmdbSource = getSourceByKey('tmdb');

// 用于聚合请求的去重Map
const PENDING_DANMAKU_REQUESTS = new Map();
// 高并发下按 cacheKey 合并同一资源的在途弹幕拉取（Single-Flight），避免缓存过期瞬间击穿上游
const IN_FLIGHT_COMMENT_FETCHES = new Map();
const recoveryMatchCache = createRecoveryMatchCache();

// Node 长驻环境下搜索持久化防抖合并，避免高并发写入 Redis/磁盘阻塞事件循环导致 504；
// Serverless 平台则通过 waitUntil 异步延续或并行落盘保证请求结束前完成。
let searchPersistTimer = null;
let searchPersistPromise = null;
let searchPersistRequested = false;

async function persistSearchBackendsParallel() {
  const tasks = [];
  if (globals.localCacheValid) {
    tasks.push(updateLocalCaches().catch(error => log('warn', `[cache] 后台本地文件缓存写入失败: ${error?.message || error}`)));
  }
  if (globals.redisValid) {
    tasks.push(updateRedisCaches().catch(error => log('warn', `[cache] 后台 Upstash 缓存写入失败: ${error?.message || error}`)));
  }
  if (globals.localRedisValid) {
    tasks.push(updateLocalRedisCaches().catch(error => log('warn', `[cache] 后台本地 Redis 缓存写入失败: ${error?.message || error}`)));
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

function startCoalescedSearchPersist() {
  if (searchPersistPromise) return searchPersistPromise;
  searchPersistPromise = (async () => {
    try {
      while (searchPersistRequested) {
        searchPersistRequested = false;
        await persistSearchBackendsParallel();
      }
    } finally {
      searchPersistPromise = null;
    }
  })();
  return searchPersistPromise;
}

async function persistSearchCachesOptimized() {
  const hasAnyBackend = globals.localCacheValid || globals.redisValid || globals.localRedisValid;
  if (!hasAnyBackend) return;

  if (globals.deployPlatform === 'node') {
    searchPersistRequested = true;
    if (!searchPersistTimer && !searchPersistPromise) {
      searchPersistTimer = setTimeout(() => {
        searchPersistTimer = null;
        startCoalescedSearchPersist().catch(() => {});
      }, 250);
      searchPersistTimer?.unref?.();
    }
    return;
  }

  const lifecycleContext = getActiveLifecycleContext();
  if (typeof lifecycleContext?.waitUntil === 'function') {
    try {
      lifecycleContext.waitUntil(persistSearchBackendsParallel());
      return;
    } catch {}
  }
  await persistSearchBackendsParallel();
}

export async function flushPendingSearchPersistence() {
  if (searchPersistTimer) {
    clearTimeout(searchPersistTimer);
    searchPersistTimer = null;
  }
  if (searchPersistRequested || searchPersistPromise) {
    await startCoalescedSearchPersist();
  }
}

function shouldFallbackToStaleComments(freshComments, staleComments) {
  if (!Array.isArray(staleComments) || staleComments.length === 0) return false;
  const freshCount = Array.isArray(freshComments) ? freshComments.length : 0;
  if (freshCount === 0) return true;
  const minCount = Math.max(0, globals.commentCacheMinCount || 0);
  if (minCount > 0 && freshCount < minCount && staleComments.length > freshCount) {
    return true;
  }
  return false;
}

async function runSingleFlightCommentFetch(flightKey, fetchFn) {
  if (!flightKey) {
    const result = await fetchFn();
    return { ...result, shared: false };
  }
  // A Full request must not join an in-flight Lite fetch during a mode change.
  flightKey += `:${resolveEffectiveDanAnyMode(globals.danAnyMode)}:${getCommentCacheEpoch()}`;
  const existing = IN_FLIGHT_COMMENT_FETCHES.get(flightKey);
  if (existing) {
    log('info', `[cache] 合并并发弹幕请求 (single-flight): ${flightKey}`);
    const result = await existing;
    return { ...result, shared: true };
  }
  const promise = (async () => {
    try {
      return await fetchFn();
    } finally {
      if (IN_FLIGHT_COMMENT_FETCHES.get(flightKey) === promise) {
        IN_FLIGHT_COMMENT_FETCHES.delete(flightKey);
      }
    }
  })();
  IN_FLIGHT_COMMENT_FETCHES.set(flightKey, promise);
  const result = await promise;
  return { ...result, shared: false };
}

async function runCommentFetchWithConfiguredMode(fetchFn) {
  const mode = resolveEffectiveDanAnyMode(globals.danAnyMode);
  if (mode === 'full') {
    return { result: await runWithDanAnyMode('full', fetchFn), session: null, mode };
  }
  if (mode === 'lite') {
    return { result: await runWithDanAnyMode('lite', fetchFn), session: null, mode };
  }
  const dual = await runWithDanAnyDualTrack(fetchFn);
  return { result: dual.result, session: dual.session, mode: 'dual' };
}

async function runCommentFetchWithoutBackgroundUpgrade(fetchFn) {
  const mode = resolveEffectiveDanAnyMode(globals.danAnyMode) === 'full' ? 'full' : 'lite';
  return { result: await runWithDanAnyMode(mode, fetchFn), mode };
}

function resolveCommentCacheTier(fetchMode) {
  return fetchMode === 'full' ? 'full' : 'lite';
}

function persistCommentResult(fetchMode, cacheKey, comments, expectedEpoch, generation) {
  const tier = resolveCommentCacheTier(fetchMode);
  if (!cacheKey || !Array.isArray(comments) || !isCommentCacheReusable(comments.length)) return;
  const entry = getCommentCacheEntry(cacheKey);
  if (!entry || entry.generation !== generation || entry.comments !== comments) return;
  prewarmCommentFormats(cacheKey, entry, expectedEpoch, tier);
  const { revision, timestamp, videoDuration, replacesRevision } = entry;
  if (tier === 'lite' && globals.danAnyMode === 'dual' && replacesRevision === undefined) return;
  scheduleDanAnyBackgroundTask(`persist:${cacheKey}:${generation}`, async () => {
    await writePersistedCommentCache(cacheKey, comments, {
      expectedEpoch, tier, revision, timestamp, videoDuration, replacesRevision, expectedGeneration: generation,
    });
  }, { checkMemoryPressure: false });
}

function selectCachedComments(state, cacheKey, epoch, refresh) {
  if (state.forceRefresh) return null;
  if (state.cacheOnly && state.requestedRevision && state.requestedRevision !== state.revision) return null;
  if (state.comments !== null) return state.comments;
  if (!state.staleComments?.length || state.refresh) return null;
  if (state.cacheOnly) return state.staleComments;
  if (state.suppressRefresh) return state.staleComments;
  if (!state.expired) return null;
  if (getCommentRefreshDelay(cacheKey, 'background')) return state.staleComments;
  const scheduled = scheduleDanAnyBackgroundTask(`refresh:${cacheKey}:${epoch}`, async () => {
    if (getCommentCacheEpoch() !== epoch || !(globals.commentCacheMinutes > 0)) return;
    const hasFreshComments = () => {
      const entry = getCommentCacheEntry(cacheKey);
      return entry && (entry.tier === 'full' || globals.danAnyMode !== 'full');
    };
    if (hasFreshComments() || state.canRefresh?.() === false) return;
    try {
      await refresh({ cacheKey, comments: null, staleComments: state.staleComments, videoDuration: state.videoDuration, refresh: true });
    } finally {
      if (getCommentCacheEpoch() === epoch && !hasFreshComments()) markCommentRefreshCooldown(cacheKey, 'background');
    }
  }, { checkMemoryPressure: false });
  return scheduled ? state.staleComments : null;
}

async function getLocalCommentResponse(resourceKey, queryFormat, { cacheState, cacheEpoch, allowEmpty = false }) {
  const cacheKey = resolveCommentCacheKey(resourceKey);
  let comments;
  let cacheRevision;
  let stale = false;
  if (cacheState?.cacheOnly || cacheState?.suppressRefresh) {
    const state = { ...(await getCommentCacheStateWithL2(cacheKey)), cacheOnly: cacheState.cacheOnly,
      suppressRefresh: cacheState.suppressRefresh, requestedRevision: cacheState.requestedRevision };
    comments = selectCachedComments(state, cacheKey, cacheEpoch);
    if (comments != null) {
      cacheRevision = state.revision;
      stale = state.comments === null;
    }
  }
  if (!cacheState?.cacheOnly && comments == null) {
    comments = await localSource.getComments(resourceKey.slice(6), 'local');
    if (comments.length && globals.commentCacheMinutes > 0 && (!queryFormat || queryFormat.toLowerCase() === 'json')) {
      const generation = setCommentCache(cacheKey, comments, { tier: 'lite', expectedEpoch: cacheEpoch });
      const entry = generation && globals.commentCache.get(cacheKey);
      if (entry && isCommentCacheReusable(comments.length)) prewarmCommentFormats(cacheKey, entry, cacheEpoch);
    }
  }
  const count = comments?.length ?? 0;
  if (count === 0 && (!allowEmpty || cacheState?.cacheOnly)) {
    return { count, response: jsonResponse({ success: false, count, comments: [] }, 404) };
  }
  const response = await formatDanmuResponse(buildDanmuResponse({ count, comments }, null), queryFormat, {
    resourceKey, cacheKey, cacheEpoch, stale, cacheRevision,
  });
  return { count, response };
}

function buildSegmentCacheKey(segment) {
  const start = Number(segment?.segment_start);
  const end = Number(segment?.segment_end);
  return JSON.stringify([
    'segment',
    String(segment?.type || ''),
    Number.isFinite(start) ? start : null,
    Number.isFinite(end) ? end : null,
    resolveCommentCacheKey(segment?.url),
  ]);
}

function canRunBackgroundFullUpgrade(danmus, fetchMode, dualTrackSession) {
  if (fetchMode !== 'dual' || typeof dualTrackSession?.fullBuilder !== 'function') return false;
  if (!isCommentCacheReusable(danmus.length)) return false;
  if (!canFitDanAnyFullTask(danmus.length)) {
    log('warn', `[system] [dan-any] Full 升级预估超出当前 V8 堆预算，保留 Lite 缓存 (${danmus.length} 条)`);
    return false;
  }
  const explicitlyForcedDual = globals.danAnyMode === 'dual';
  if (!explicitlyForcedDual && !shouldAllowBackgroundFullUpgrade(danmus.length)) {
    return false;
  }
  return true;
}

function scheduleCommentFullUpgrade({
  cacheKey,
  generation,
  fullBuilder,
  applyPostOffsets,
  expectedEpoch,
  estimatedCommentCount,
}) {
  if (!cacheKey || typeof fullBuilder !== 'function' || generation == null) return false;

  scheduleDanAnyBackgroundTask(`comment:${cacheKey}`, async () => {
    let fullDanmus = await fullBuilder();
    if (fullDanmus && fullDanmus.comments) fullDanmus = fullDanmus.comments;
    if (!Array.isArray(fullDanmus) || fullDanmus.length === 0) return;
    if (typeof applyPostOffsets === 'function') {
      fullDanmus = applyPostOffsets(fullDanmus);
    }
    if (!Array.isArray(fullDanmus) || fullDanmus.length === 0) return;
    const nextGeneration = upgradeCommentCache(cacheKey, fullDanmus, { expectedGeneration: generation, expectedEpoch });
    if (!nextGeneration) return;
    const entry = getCommentCacheEntry(cacheKey);
    if (!entry || entry.generation !== nextGeneration) return;
    const { revision, timestamp, videoDuration } = entry;
    await writePersistedCommentCache(cacheKey, fullDanmus, { expectedEpoch, tier: 'full', revision, timestamp, videoDuration, expectedGeneration: nextGeneration });
    prewarmCommentFormats(cacheKey, entry, expectedEpoch, 'full');
  }, { estimatedCommentCount });
  return true;
}

// 统计源返回的原始候选数量，兼容数组与 VOD 多服务器返回结构
function countRawCandidates(searchResult) {
  if (!Array.isArray(searchResult)) return 0;
  let total = 0;
  for (const item of searchResult) {
    total += (item && Array.isArray(item.list)) ? item.list.length : 1;
  }
  return total;
}

export function resolveCommentCacheKey(url, offsetSignature = '') {
  const value = String(url || "");
  const baseKey = globals.hongguoMergeAllEpisodes
    && (value.includes("hongguo:") || /https?:\/\/(?:www\.)?hongguoduanju\.com(?::\d+)?\/player\//i.test(value))
    ? `${value}::hongguo-all-episodes`
    : url;
  const signature = String(offsetSignature || '');
  return signature ? JSON.stringify([baseKey, 'DANMU_OFFSET', signature]) : baseKey;
}

function normalizeDurationValue(rawValue) {
  const duration = Number(rawValue || 0);
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return duration > 6 * 60 * 60 ? duration / 1000 : duration;
}

function shouldIncludeVideoDuration(queryFormat, includeDuration = false) {
  if (!includeDuration) return false;
  const format = String(queryFormat || globals.danmuOutputFormat || 'json').toLowerCase();
  return ['json', 'json+statsbundle'].includes(format);
}

// 从本步骤尚未归并的配置生效记录中取最早的弹幕条数，作为处理前数量；无记录时返回 null
function stepEffectsRawDanmuCount() {
  for (const effect of peekConfigEffects()) {
    const value = effect.before?.['弹幕条数'];
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function buildDanmuResponse(data, videoDuration = null) {
  if (videoDuration === null) return data;
  return { videoDuration, ...data };
}

function extractDurationFromSegments(segmentResult) {
  const explicitDuration = normalizeDurationValue(segmentResult?.duration || segmentResult?.videoDuration || 0);
  if (explicitDuration > 0) return explicitDuration;

  const segmentList = Array.isArray(segmentResult?.segmentList) ? segmentResult.segmentList : [];
  if (!segmentList.length) return 0;

  let duration = 0;
  segmentList.forEach((segment) => {
    const normalized = normalizeDurationValue(segment?.segment_end || 0);
    if (normalized <= 0) return;
    if (normalized > duration) duration = normalized;
  });

  return duration > 0 ? duration : 0;
}

async function resolveUrlDuration(url) {
  if (String(url || '').startsWith('hongguo:') || isHongguoPlayerUrl(url)) {
    const segmentResult = await sourceLogContext.run('hongguo', () => hongguoSource.getComments(url, 'hongguo', true));
    return extractDurationFromSegments(segmentResult);
  }
  if (!/^https?:\/\//i.test(url)) return 0;

  try {
    let targetUrl = url;
    let segmentResult = null;

    if (targetUrl.includes('.qq.com')) {
      segmentResult = await sourceLogContext.run('tencent', () => tencentSource.getComments(targetUrl, 'qq', true));
    } else if (targetUrl.includes('.iqiyi.com')) {
      segmentResult = await sourceLogContext.run('iqiyi', () => iqiyiSource.getComments(targetUrl, 'qiyi', true));
    } else if (targetUrl.includes('.mgtv.com')) {
      segmentResult = await sourceLogContext.run('mango', () => mangoSource.getComments(targetUrl, 'imgo', true));
    } else if (targetUrl.includes('.bilibili.com') || targetUrl.includes('b23.tv')) {
      if (targetUrl.includes('b23.tv')) {
        targetUrl = await sourceLogContext.run('bilibili', () => bilibiliSource.resolveB23Link(targetUrl));
      }
      segmentResult = await sourceLogContext.run('bilibili', () => bilibiliSource.getComments(targetUrl, 'bilibili1', true));
    } else if (targetUrl.includes('.youku.com')) {
      segmentResult = await sourceLogContext.run('youku', () => youkuSource.getComments(targetUrl, 'youku', true));
    } else if (targetUrl.includes('.miguvideo.com')) {
      segmentResult = await sourceLogContext.run('migu', () => miguSource.getComments(targetUrl, 'migu', true));
    } else if (targetUrl.includes('.sohu.com')) {
      segmentResult = await sourceLogContext.run('sohu', () => sohuSource.getComments(targetUrl, 'sohu', true));
    } else if (targetUrl.includes('.le.com')) {
      segmentResult = await sourceLogContext.run('leshi', () => leshiSource.getComments(targetUrl, 'leshi', true));
    } else if (targetUrl.includes('.douyin.com') || targetUrl.includes('.ixigua.com')) {
      segmentResult = await sourceLogContext.run('xigua', () => xiguaSource.getComments(targetUrl, 'xigua', true));
    } else if (targetUrl.includes('.mddcloud.com.cn')) {
      segmentResult = await sourceLogContext.run('maiduidui', () => maiduiduiSource.getComments(targetUrl, 'maiduidui', true));
    } else if (targetUrl.includes('.yfsp.tv')) {
      segmentResult = await sourceLogContext.run('aiyifan', () => aiyifanSource.getComments(targetUrl, 'aiyifan', true));
    } else if (targetUrl.includes('5dm.dev')) {
      segmentResult = await sourceLogContext.run('5dm', () => fiveDmSource.getComments(targetUrl, '5dm', true));
    }

    return extractDurationFromSegments(segmentResult);
  } catch (error) {
    log('warn', `[system] [duration] 获取时长失败: ${error.message}`);
    return 0;
  }
}

function extractMergedUrls(url) {
  return String(url || '')
    .split(MERGE_DELIMITER)
    .map((part) => {
      const firstColonIndex = part.indexOf(':');
      if (firstColonIndex === -1) return part.trim();
      return part.slice(firstColonIndex + 1).trim();
    })
    .filter(Boolean);
}

async function resolveMergedDuration(url) {
  if (!url) return 0;

  try {
    // 单链接：时长按链接偏移换算到偏移后的时间轴末端
    if (!url.includes(MERGE_DELIMITER)) {
      const meta = stripLinkOffset(url);
      const sourceDuration = await resolveUrlDuration(meta.cleanUrl);
      return offsetDuration(sourceDuration, meta.offset, meta.percent);
    }

    // 合并链接的时长取各子链接偏移后时间轴末端的最大值，而非各子链接时长的简单取大
    const linkMetas = extractMergedUrls(url).map(stripLinkOffset);
    const durations = await Promise.all(linkMetas.map((meta) => resolveUrlDuration(meta.cleanUrl)));
    // 复用 offsetDuration 的端点语义计算各子链接末端，确保返回的合并时长与弹幕实际落点完全一致
    return linkMetas.reduce((maxEnd, meta, index) => {
      const end = offsetDuration(durations[index], meta.offset, meta.percent);
      return end > maxEnd ? end : maxEnd;
    }, 0);
  } catch (error) {
    log('warn', `[system] [duration] 获取时长失败: ${error.message}`);
    return 0;
  }
}

/**
 * 解析条目对应的偏移规则
 * @param {string} animeTitle 条目标题
 * @param {string} episodeTitle 集标题
 * @param {number} commentId 弹幕 ID
 * @param {string} source 来源
 * @returns {{ctx: Object|null, rule: Object|null, offset: number}} 匹配上下文、命中规则与偏移量
 */
function resolveCommentOffsetRule(animeTitle, episodeTitle, commentId, source) {
  if (!animeTitle || !episodeTitle || !(globals.danmuOffsetRules?.length > 0)) {
    return { ctx: null, rule: null, offset: 0 };
  }
  const { baseTitle, fullTitle, season, episode } = extractAnimeInfo(animeTitle, episodeTitle);
  const ctx = {
    anime: baseTitle,
    fullTitle,
    season: `S${String(season ?? 1).padStart(2, '0')}`,
    episode: `E${String(episode ?? findIndexById(commentId) + 1).padStart(2, '0')}`,
    source
  };
  const rule = resolveOffsetRule(globals.danmuOffsetRules, ctx);
  return { ctx, rule, offset: rule?.offset || 0 };
}

// 匹配年份函数，优先于季匹配
function matchYear(anime, queryYear) {
  if (!queryYear) {
    return true; // 如果没有查询年份，则视为匹配
  }
  
  const animeYear = extractYear(anime.animeTitle);
  if (!animeYear) {
    return true; // 如果动漫没有年份信息，则视为匹配（允许匹配）
  }
  
  return animeYear === queryYear;
}

// 在带有 SxxExx 的匹配请求中，电影通常也只有一个“第 1 集”链接，
// 会错误地抢在同名电视剧之前命中。优先使用详情中的有效集数，声明集数作为补充。
function isMovieMatchCandidate(anime) {
  const type = `${anime?.type || ''} ${anime?.typeDescription || ''}`;
  return /(电影|剧场版|movie|film)/i.test(type);
}

// 计算对外上报的集数：过滤只会减少可用集数，平台声明值更小时以声明值为准
export function resolveEpisodeCount(declaredCount, availableCount) {
  const declared = Number(declaredCount) || 0;
  const available = Number(availableCount) || 0;
  if (available <= 0) return declared;
  return declared > 0 ? Math.min(declared, available) : available;
}

// 按集标题过滤剧集
export function filterEpisodesByTitle(episodes) {
  return episodes.filter(episode => !globals.episodeTitleFilter.test(episode.episodeTitle ?? episode.title));
}

// 按集标题过滤剧集，并把过滤后的可用集数写回该动漫
export function applyEpisodeTitleFilter(anime, links) {
  const episodesList = filterEpisodesByTitle(links.map((link, index) => ({
    episodeId: link.id,
    episodeTitle: link.title,
    episodeNumber: index + 1
  })));
  anime.episodeCount = resolveEpisodeCount(anime.episodeCount, episodesList.length);
  return episodesList;
}

// 缓存命中的动漫按过滤后的可用集数上报集数，不改写缓存里的对象
export function withAvailableEpisodeCount(animes, resolveAnimeDetail) {
  if (!globals.enableAnimeEpisodeFilter) return animes;
  return animes.map(anime => {
    const animeData = resolveAnimeDetail(anime);
    if (!animeData || !animeData.links) return anime;
    const counted = { ...anime };
    applyEpisodeTitleFilter(counted, animeData.links);
    return counted;
  });
}

function getMatchEpisodeCount(anime, bangumiData) {
  // 部分源（如 360）会把同一部电影的多个平台链接都放进 links，
  // 不能把平台链接数当成电影集数。
  if (isMovieMatchCandidate(anime)) return 1;
  const episodes = bangumiData?.bangumi?.episodes;
  const filtered = Array.isArray(episodes)
    ? filterSameEpisodeTitle(filterEpisodesByTitle(episodes))
    : [];
  const declaredCount = Number(anime?.episodeCount) || 0;
  return Math.max(filtered.length, declaredCount);
}

function isSingleEpisodeMatchCandidate(anime, bangumiData) {
  // 只上传一集的本地电视剧仍按剧集参与源优先级匹配。
  if (anime?.source === 'local' && !isMovieMatchCandidate(anime)) return false;
  return getMatchEpisodeCount(anime, bangumiData) <= 1;
}

export function matchSeason(anime, queryTitle, season) {
  const originalTitle = String(anime?.animeTitle || '')
    .replace(/[（(]\s*(?:(?:19|20)\d{2}|N\/A)\s*[)）]/gi, ' ')
    .replace(/【[^】]+】\s*from\s+\S+\s*$/i, ' ')
    .replace(/【[^】]+】/g, ' ')
    .trim();
  // 本地上传的年份单独匹配，文件名中的年份不属于剧名或季号。
  const seasonQueryTitle = anime?.source === 'local'
    ? queryTitle.replace(/[（(]\s*(?:19|20)\d{2}\s*[）)]/g, '').trim()
    : queryTitle;
  const normalizedQueryTitle = normalizeTitleForMatch(seasonQueryTitle);
  if (!originalTitle || !normalizedQueryTitle) return false;

  const embeddedTitles = [...originalTitle.matchAll(/[（(]([^()（）]+)[)）]/g)].map(match => match[1].trim());
  const outerTitle = originalTitle.replace(/[（(][^()（）]+[)）]/g, ' ').trim();
  const titleParts = [...new Set([outerTitle, ...embeddedTitles, originalTitle].filter(Boolean))];
  const normalizedParts = titleParts.map(value => normalizeTitleForMatch(value)).filter(Boolean);
  const candidateInfo = extractSeasonNumberFromAnimeTitle(anime?.animeTitle || originalTitle);
  const candidateSeason = candidateInfo.season;
  const requestsSeasonZero = hasSeasonValue(season) && Number(season) === 0;

  const exactTitleMatch = normalizedParts.some(value => value === normalizedQueryTitle);
  const seasonZeroBaseMatched = requestsSeasonZero && candidateSeason === 0
    && extractSeasonZeroBaseTitle(candidateInfo.baseTitle) === extractSeasonZeroBaseTitle(seasonQueryTitle);
  const titleMatched = requestsSeasonZero
    ? seasonZeroBaseMatched
    : exactTitleMatch || normalizedParts.some(value => value.startsWith(normalizedQueryTitle));
  if (!titleMatched) return false;

  if (candidateSeason !== null) {
    if (Number(candidateSeason) === Number(season)) return true;
    // 纯数字作品名（如 "86"）的尾数不是季号，精确同名时仍按第 1 季处理。
    return exactTitleMatch && /^\d+$/.test(normalizedQueryTitle) && Number(season) === 1;
  }
  return Number(season) === 1 && exactTitleMatch;
}

function hasSeasonValue(season) {
  return season !== null && season !== undefined;
}

function parseOptionalNumber(value) {
  return value ? Number(value) : null;
}

function hasSeasonEpisode(season, episode) {
  return hasSeasonValue(season) && Number.isFinite(Number(episode)) && Number(episode) > 0;
}

function usesSeriesPreference(season, episode) {
  return hasSeasonEpisode(season, episode) && Number(season) !== 0;
}

function usesSeasonCacheChain(season) {
  return !hasSeasonValue(season) || Number(season) !== 0;
}

function candidatesForRequestedSeason(animes, season) {
  if (!hasSeasonValue(season) || Number(season) !== 0) return animes;
  return animes.filter(anime => resolveCandidateSeason(anime) === 0);
}

/**
 * 验证指定结果集中是否满足目标集数的需求
 * 依据目标平台偏好，推断核心数据源容量，决定是否需要触发跨季全量检索
 * @param {Array} animesList 动漫列表
 * @param {number|null} querySeason 目标季数
 * @param {number|null} queryEpisode 目标集数
 * @param {Map} requestAnimeDetailsMap 详情缓存字典
 * @param {string|null} targetPlatform 期望优先验证的目标平台
 * @returns {boolean} 是否满足需求
 */
function checkEpisodeSatisfied(animesList, querySeason, queryEpisode, requestAnimeDetailsMap, targetPlatform, unsatisfiedOut = null) {
  if (queryEpisode === null || querySeason === null) return true;
  const scopedAnimes = Number(querySeason) === 0
    ? animesList.filter(anime => resolveCandidateSeason(anime) === 0)
    : animesList;
  if (Number(querySeason) === 0 && scopedAnimes.length === 0) return false;

  let targetPlatforms = [];
  if (targetPlatform) {
    targetPlatforms = targetPlatform.split('&').map(s => s.trim().toLowerCase()).filter(s => s);
  }

  if (targetPlatforms.length === 0) {
    targetPlatforms = ['_any_'];
  }

  let allSatisfied = true;
  let anyPlatformHadData = false;

  for (const tPlat of targetPlatforms) {
    let isEpisodeSatisfied = false;
    const seasonCapacities = new Map();
    let platformHasData = false;
    const providedSources = new Set();

    for (const anime of scopedAnimes) {
      // 候选平台由番剧身份标签(标题 from 段或 source)与所挂集标签共同决定，使身份名(如tencent)与优选平台名(如qq)不一致但集上挂有目标标签的源也能被正确识别为该平台有数据
      const identityPlatform = extractPlatformFromTitle(anime.animeTitle) || anime.source;
      const bData = getBangumiDataForMatch(anime, requestAnimeDetailsMap);
      const epPlatforms = new Set();
      if (bData?.success && bData.bangumi?.episodes) {
        for (const ep of bData.bangumi.episodes) {
          const epPlat = extractEpisodeTitle(ep.episodeTitle);
          if (epPlat) epPlatforms.add(epPlat);
        }
      }
      const actualPlatform = [...new Set([identityPlatform, ...epPlatforms].filter(Boolean)
          .flatMap(p => p.split(/[&＆]/).map(s => s.trim().toLowerCase())).filter(s => s))].join('&');

      if (tPlat !== '_any_' && getPlatformMatchScore(actualPlatform, tPlat) === 0) {
        continue;
      }

      platformHasData = true;
      providedSources.add(anime.source);

      if (bData?.success && bData.bangumi?.episodes) {
        const validEps = filterEpisodesByTitle(bData.bangumi.episodes);
        const filtered = filterSameEpisodeTitle(validEps, {
          preferredPlatform: tPlat === '_any_' ? null : tPlat
        });

        if (filtered.some(ep => extractEpisodeNumberFromTitle(ep.episodeTitle) === queryEpisode)) {
          isEpisodeSatisfied = true;
          break;
        }

        const candidateTitles = [anime.animeTitle];
        if (anime.aliases && Array.isArray(anime.aliases)) candidateTitles.push(...anime.aliases);

        let sNum = null;
        for (const candTitle of candidateTitles) {
          if (!candTitle) continue;
          const s = extractSeasonNumberFromAnimeTitle(candTitle).season;
          if (s !== null) { sNum = s; break; }
        }
        if (sNum === null) sNum = 1;

        const currentMax = seasonCapacities.get(sNum) || 0;
        if (filtered.length > currentMax) {
          seasonCapacities.set(sNum, filtered.length);
        }
      }
    }

    if (!platformHasData) {
      continue;
    }
    anyPlatformHadData = true;

    if (!isEpisodeSatisfied) {
      let totalValidEpisodes = 0;
      for (const [sNum, capacity] of seasonCapacities) {
        // 仅累加不超过查询季号的容量，防止跳跃季（如别名指示S3但S2缺失）导致虚高
        if (sNum <= querySeason) {
          totalValidEpisodes += capacity;
        }
      }
      if (totalValidEpisodes < queryEpisode) {
        allSatisfied = false;
        if (unsatisfiedOut) {
          for (const s of providedSources) unsatisfiedOut.add(s);
        }
      }
    }
  }

  // 优先平台无匹配数据时回退到不区分平台重新检查全部可用数据
  if (!anyPlatformHadData && targetPlatform) {
    return checkEpisodeSatisfied(animesList, querySeason, queryEpisode, requestAnimeDetailsMap, null);
  }

  return allSatisfied;
}

// 源返回的条目标题统一配音版本标识：后续匹配、合并、配置项与展示都以归一标题运作
function normalizeDubVersionOnSourceResult(searchResult) {
  for (const anime of searchResult?.animes || []) {
    if (anime.title) anime.title = formatDubVersionTitle(anime.title);
    if (anime._displayTitle) anime._displayTitle = formatDubVersionTitle(anime._displayTitle);
    if (Array.isArray(anime.aliases)) anime.aliases = anime.aliases.map(alias => formatDubVersionTitle(alias));
  }
}

/**
 * 执行配置数据源的并发请求与解析逻辑
 * 负责将获取的源站数据映射、过滤，并存入目标季度的动漫结果集合中
 * 各源并发执行 handleAnimes，完成后按 SOURCE_ORDER 顺序合并结果，确保优先级
 * @param {Object} resultData 并发请求的原始返回数据集
 * @param {string} queryTitle 搜索关键词
 * @param {Array} targetAnimesList 目标存储列表
 * @param {Map} requestAnimeDetailsMap 详情缓存字典
 * @param {number|null} targetSeason 目标季数
 * @param {string|null} preferAnimeId 优选ID
 * @param {string|null} preferSource 优选源
 */
async function executeSourceHandlers(resultData, queryTitle, targetAnimesList, requestAnimeDetailsMap, targetSeason, preferAnimeId = null, preferSource = null) {
  // 仅处理resultData中存在数据的源，避免将undefined传入handleAnimes
  const activeSourceKeys = globals.sourceOrderArr.filter(key => resultData[key] !== undefined);
  const sourceTasks = [];

  for (const key of activeSourceKeys) {
    const isolatedAnimes = [];
    const isolatedDetailStore = new Map();
    const meta = getSourceMetaByKey(key);
    if (!meta) {
      log("warn", `[system] [searchAnime] 未注册的源键 "${key}"，已跳过 handleAnimes`);
      continue;
    }
    const searchResult = resultData[key];
    normalizeDubVersionOnSourceResult(searchResult);
    // 统一通过注册表适配器调用 handleAnimes，消除各源签名差异（vod 遍历、custom 少参等）
    const promise = sourceLogContext.run(meta.logName, () => meta.handleAdapter(meta.instance, searchResult, queryTitle, isolatedAnimes, isolatedDetailStore, targetSeason));
    sourceTasks.push({ key, animes: isolatedAnimes, detailStore: isolatedDetailStore, promise });
  }

  // 并发执行所有源的handleAnimes
  const results = await Promise.allSettled(sourceTasks.map(task => task.promise));

  // 按SOURCE_ORDER顺序合并各源的独立结果到目标容器
  // 先处理的源数据优先保留（animeId去重、detailStore键去重）
  const existingAnimeIds = new Set(targetAnimesList.map(a => a.animeId));

  for (let i = 0; i < sourceTasks.length; i++) {
    if (results[i].status === 'rejected') {
      log("error", `[system] [executeSourceHandlers] 源 ${sourceTasks[i].key} 处理失败: ${results[i].reason}`);
      continue;
    }

    const { animes: isolatedAnimes, detailStore: isolatedDetailStore } = sourceTasks[i];

    // 合并动漫结果列表（使用 Set 确保 O(1) 检索，优先源先入为主）
    for (const anime of isolatedAnimes) {
      if (!existingAnimeIds.has(anime.animeId)) {
        targetAnimesList.push(anime);
        existingAnimeIds.add(anime.animeId);
      }
    }

    // 合并详情缓存（键去重，先到先得）
    for (const [key, value] of isolatedDetailStore) {
      if (!requestAnimeDetailsMap.has(key)) {
        requestAnimeDetailsMap.set(key, value);
      }
    }
    // 逐源隔离的详情存储也会暂存 addAnime 失败原因，合并后由响应统一提示。
    mergeAddAnimeError(requestAnimeDetailsMap, isolatedDetailStore);
  }
}

// Extracted function for GET /api/v2/search/anime
export async function searchAnime(url, preferAnimeId = null, preferSource = null, detailStore = null, targetPlatform = null, forceRefresh = false, preference = resolveTitlePreference(url.searchParams.get('keyword'), undefined, parseOptionalNumber(url.searchParams.get('season'))), matchCacheFallback = null, recoveryOnly = false) {
  // 单次搜索请求内启用 HTTP 响应复用缓存: 作为各源通用的请求级复用安全网, 借助 AsyncLocalStorage 做请求级隔离
  if (httpCacheContext.getStore()) {
    return searchAnimeBody(url, preferAnimeId, preferSource, detailStore, targetPlatform, forceRefresh, preference, matchCacheFallback, recoveryOnly);
  }
  return runWithHttpCache(() => searchAnimeBody(url, preferAnimeId, preferSource, detailStore, targetPlatform, forceRefresh, preference, matchCacheFallback, recoveryOnly));
}

// 从详情缓存里解析动漫的详情数据
function resolveAnimeDetailForSearch(anime, requestAnimeDetailsMap) {
  return resolveCandidateDetail(anime, requestAnimeDetailsMap) || resolveCandidateDetail(anime, requestAnimeDetailsMap, resolveAnimeById);
}

function platformTitleKeys(title) {
  const key = platformTitleKey(title);
  const base = key.replace(/\s*(?:第[\d零一二三四五六七八九十百两]+[季期部]|(?<![a-z])(?:season|s|part)\s*\d+|(?<![a-z])(?:ova|oad|sp|specials?)|特别篇|特別篇|番外篇?)$/i, '');
  return base && base !== key ? [key, base] : [key];
}

function displayTitleNames(title) {
  if (!title) return [];
  const clean = title.replace(/【[^】]*】\s*from\s+[^【】]+$/i, '').trim();
  return clean === title ? [title] : [clean, clean.replace(/\s*[（(]\s*(?:(?:19|20)\d{2}|N\/A)?\s*[)）]$/i, '')];
}

function bareTitleSeason(key) {
  const suffix = key.match(/\s*\d+$/);
  if (!suffix || suffix.index === 0) return null;
  const season = extractSeasonNumberFromAnimeTitle(key).season;
  return season === Number(suffix[0]) ? { base: key.slice(0, suffix.index), season } : null;
}

export function resolveTitlePreference(title, mappedTitle, season, { episodeList = false } = {}) {
  const rules = globals.titlePlatformMap;
  if (!rules?.size || !title) return null;
  const titleKeys = platformTitleKeys(title);
  const ruleKey = titleKeys.find(key => rules.has(key));
  const bareRequest = !ruleKey && episodeList ? bareTitleSeason(titleKeys[0]) : null;
  const platform = rules.get(ruleKey ?? bareRequest?.base);
  // 请求剧名命中按剧优选规则时登记来源与结果；同名剧在匹配各轮反复求值由 sum 归并
  recordConfigEffect('TITLE_PLATFORM_MAP', {
    label: platform ? '按剧优选命中' : '按剧优选未命中',
    hit: Boolean(platform),
    sum: true,
    before: { title, matchedKey: ruleKey ?? bareRequest?.base ?? '' },
    after: { platform: platform || '' },
  });
  if (!platform) return null;
  const target = mappedTitle === undefined ? globals.resolveTitleMapping(title) : mappedTitle;
  const keys = new Set(target ? [...titleKeys, ...platformTitleKeys(target)] : titleKeys);
  if (bareRequest) keys.add(bareRequest.base);
  const requestedSeason = hasSeasonValue(season) ? season
    : bareRequest?.season || (titleKeys.length > 1 ? extractSeasonNumberFromAnimeTitle(title).season : null);
  const requestsSeasonZero = hasSeasonValue(requestedSeason) && Number(requestedSeason) === 0;
  const candidateSeasonMatches = (anime, anySeason) => {
    if (!hasSeasonValue(requestedSeason) || anySeason) return true;
    if (!requestsSeasonZero) return true;
    return resolveCandidateSeason(anime) === 0;
  };
  const matches = (anime, anySeason) => {
    if (bareRequest && (isMovieMatchCandidate(anime) || (!anySeason && resolveCandidateSeason(anime) !== requestedSeason))) return false;
    return [...displayTitleNames(anime.animeTitle), ...(anime.aliases || [])].some(name => {
      const [key, base] = platformTitleKeys(name);
      if (keys.has(key)) return candidateSeasonMatches(anime, anySeason);
      if (keys.has(base)) {
        return requestsSeasonZero
          ? candidateSeasonMatches(anime, anySeason)
          : !requestedSeason || anySeason || extractSeasonNumberFromAnimeTitle(key).season === requestedSeason;
      }
      if ((!episodeList && !hasSeasonValue(requestedSeason)) || (episodeList && isMovieMatchCandidate(anime))) return false;
      const candidate = bareTitleSeason(key);
      if (!candidate || !keys.has(candidate.base)) return false;
      return requestsSeasonZero
        ? candidateSeasonMatches(anime, anySeason)
        : !requestedSeason || anySeason || candidate.season === requestedSeason;
    });
  };
  return { platform, matches: anime => matches(anime, false), matchesSeries: anime => matches(anime, true) };
}

function orderByScore(items, scoreOf) {
  const scored = items.map(item => ({ item, score: scoreOf(item) }));
  if (scored.every(entry => entry.score === scored[0].score)) return items;
  return scored.sort((left, right) => right.score - left.score).map(entry => entry.item);
}

function orderSearchResults(animes, preference, getEpisodePlatforms, platform = preference?.platform) {
  if (!preference || animes.length < 2) return animes;
  return orderByScore(animes, anime => {
    if (!preference.matches(anime)) return 0;
    const tags = new Set(getEpisodePlatforms(anime));
    if (!tags.size) return scoreAnimePlatform(anime, platform);
    let best = 0;
    for (const tag of tags) best = Math.max(best, scoreAnimePlatform(anime, platform, tag));
    return best;
  });
}

async function searchAnimeBody(url, preferAnimeId, preferSource, detailStore, targetPlatform, forceRefresh, preference, matchCacheFallback, recoveryOnly = false) {
  let queryTitle = url.searchParams.get("keyword") || "";

  // 搜索·缓存查询 阶段开始：本阶段内的配置读取与查询预处理统一归属到此，便于排错定位
  markStepActive('搜索·缓存查询');
  const cacheStartedAt = Date.now();

  // 搜索词杂音清理：移除画质/配音/版本等杂音词后再提交源站搜索
  if (globals.titleNoiseFilter) {
    const noisyTitle = queryTitle;
    queryTitle = queryTitle.replace(globals.titleNoiseFilter, '').trim();
    if (noisyTitle !== queryTitle) {
      recordConfigEffect('TITLE_NOISE_FILTER', { label: '剧名杂音清理', before: noisyTitle, after: queryTitle, hit: true });
    }
  }

  let querySeason = url.searchParams.get("season");
  querySeason = querySeason ? parseInt(querySeason, 10) : null;
  let queryEpisode = url.searchParams.get("episode");
  queryEpisode = queryEpisode ? parseInt(queryEpisode, 10) : null;
  const hongguoSeriesId = /^\d{6,}$/.test(String(url.searchParams.get("hongguoSeriesId") || ""))
    ? String(url.searchParams.get("hongguoSeriesId"))
    : "";
  let tmdbSeasonBoundaries = null;
  log("info", `[system] [searchAnime] Search anime with keyword: ${queryTitle}, target season: ${querySeason}, target episode: ${queryEpisode}`);

  // 关键字为空直接返回，不用多余查询
  if (queryTitle === "") {
    traceStep('搜索·缓存查询', cacheStartedAt, { status: 'skip', reason: '关键字为空，直接返回空结果', inputs: { q: queryTitle }, outputs: { hit: false, finalCount: 0, count: 0 } });
    return jsonResponse({
      errorCode: 0,
      success: true,
      errorMessage: "",
      animes: [],
    });
  }

  // 如果启用了搜索关键字繁转简，则进行转换
  if (globals.animeTitleSimplified) {
    const simplifiedTitle = simplized(queryTitle);
    log("info", `[system] [searchAnime] searchAnime converted traditional to simplified: ${queryTitle} -> ${simplifiedTitle}`);
    if (queryTitle !== simplifiedTitle) {
      recordConfigEffect('ANIME_TITLE_SIMPLIFIED', { label: '剧名繁转简', before: queryTitle, after: simplifiedTitle, hit: true });
    }
    queryTitle = simplifiedTitle;
  }

  const requestAnimeDetailsMap = detailStore instanceof Map ? detailStore : new Map();
  const cacheKey = querySeason !== null ? `${queryTitle}_S${querySeason}` : queryTitle;
  const scopedCacheKey = season => matchCacheFallback?.year
    ? matchSearchCacheKey(queryTitle, matchCacheFallback.year, season) : null;
  const readExactCache = (key, details) => getExactMatchCache(key, details, matchCacheFallback?.year, querySeason);
  const readCache = key => getSearchCache(key, requestAnimeDetailsMap, matchCacheFallback?.year);
  const storeSearchResults = (season, results) => {
    if (matchCacheFallback?.deferCacheWrite) return;
    const key = season !== null ? `${queryTitle}_S${season}` : queryTitle;
    setSearchCache(key, results, requestAnimeDetailsMap);
    const scopedKey = scopedCacheKey(season);
    if (scopedKey) {
      const aliases = [...new Set([...(matchCacheFallback.titles || []), fileFavoriteKey(queryTitle, matchCacheFallback.year)])];
      const cached = globals.searchCache.get(key);
      cached.matchRequestYear = matchCacheFallback.year;
      cached.searchCacheTitle = queryTitle;
      cached.searchCacheAliases = aliases;
      setMatchSearchCache(queryTitle, matchCacheFallback.year, season, results, requestAnimeDetailsMap, aliases);
    }
  };
  const cachedEpisodeSatisfied = (results, details, key) => {
    const year = matchCacheFallback?.year;
    if (matchCacheFallback?.allowAi && globals.aiValid && globals.aiMatchPrompt
        && checkEpisodeSatisfied(results, querySeason, queryEpisode, details, targetPlatform)) return true;
    if (!year) return checkEpisodeSatisfied(results, querySeason, queryEpisode, details, targetPlatform);
    const sameYear = results.filter(anime => matchYear(anime, year));
    if (matchCacheFallback.offsets?.[String(querySeason)] !== undefined) {
      for (const anime of sameYear) {
        const data = getBangumiDataForMatch(anime, details);
        const episodes = filterEpisodesByTitle(data?.bangumi?.episodes || []);
        for (const platform of [...new Set([targetPlatform, null])]) {
          const options = { preferredPlatform: platform, sourceFallback: preference ? animePlatform(anime) : null, ordinalOnly: Boolean(preference) };
          const filtered = filterSameEpisodeTitle(episodes, options);
          const target = computeTargetEpisode(matchCacheFallback.offsets, querySeason, queryEpisode, filtered, queryEpisode);
          if (findEpisodeByNumber(filtered, queryEpisode, target, platform, options)) return true;
        }
      }
    }
    if (sameYear.length && checkEpisodeSatisfied(sameYear, querySeason, queryEpisode, details, targetPlatform)) return true;
    const cachedYear = globals.searchCache.get(key)?.matchRequestYear;
    if (cachedYear && cachedYear !== year) return false;
    if (!(querySeason > 1 && queryEpisode > 0) || matchCacheFallback.hasOffset) return false;
    const queryKey = normalizeTitleForMatch(stripMatchReleaseYear(queryTitle, year)).toLowerCase();
    return results.some(anime => {
      const candidateYear = extractYear(anime.animeTitle);
      if (!(candidateYear > year) || isMovieMatchCandidate(anime)
          || COMPATIBILITY_EXCLUDED_SERIES_PATTERN.test(`${anime.type || ''} ${anime.typeDescription || ''}`)
          || !matchesYearCompatibilityTitle(anime, queryKey, querySeason, candidateYear)) return false;
      const data = getBangumiDataForMatch(anime, details);
      const episodes = filterEpisodesByTitle(data?.bangumi?.episodes || []).filter(candidate =>
        matchesCompatibilityEpisodeSeason(candidate.episodeTitle ?? candidate.title ?? '', querySeason));
      return resolveCompatibilityTargetEpisodes(episodes, queryEpisode).length > 0;
    });
  };
  recordConfigEffect('SEARCH_CACHE_MINUTES', {
    label: '搜索缓存键与有效期', kind: 'stats',
    context: {
      搜索词: queryTitle,
      季: querySeason === null ? '未指定' : `第 ${querySeason} 季`,
      缓存键: cacheKey,
      有效期: `${globals.searchCacheMinutes} 分钟`,
    },
  });
  const resolveSearchAnimeDetail = anime => resolveAnimeDetailForSearch(anime, requestAnimeDetailsMap);
  const ordered = animes => orderSearchResults(animes, preference, anime => {
    const links = resolveSearchAnimeDetail(anime)?.links || [];
    const relevant = queryEpisode === null ? links : (groupEpisodeAlternatives(links).find(group => group.number === queryEpisode)?.indices || []).map(index => links[index]);
    return relevant.map(link => extractEpisodeTitle(link.title || ''));
  }, targetPlatform || preference?.platform);

  const legacyCacheResponse = (key, cached, details) => {
    for (const [id, value] of details) requestAnimeDetailsMap.set(id, value);
    matchCacheFallback.favorite = cached.favorite;
    const results = ordered(withAvailableEpisodeCount(cached.results, resolveSearchAnimeDetail));
    traceStep('搜索·缓存查询', cacheStartedAt, {
      status: 'hit', reason: '文件名清理前的同季精确缓存命中',
      inputs: { q: queryTitle, cacheKey: key },
      outputs: { hit: true, cachedCount: results.length, count: results.length }
    });
    return jsonResponse({ errorCode: 0, success: true, errorMessage: '', animes: results });
  };
  if (!forceRefresh) {
    const versioned = matchCacheFallback?.year
      ? resolveFileFavorite(queryTitle, matchCacheFallback.year, querySeason, matchCacheFallback.titles) : null;
    if (versioned?.entry.fileIdentity) {
      const details = new Map();
      const cached = readExactCache(versioned.keyword, details);
      if (cached) return legacyCacheResponse(versioned.keyword, cached, details);
    }
    for (const legacyTitle of matchCacheFallback?.titles || []) {
      const details = new Map();
      const key = `${legacyTitle}_S${querySeason}`;
      const seasonal = readExactCache(key, details);
      const genericDetails = new Map();
      const generic = readExactCache(legacyTitle, genericDetails);
      const scopedDetails = new Map();
      const scoped = legacyTitle === queryTitle && scopedCacheKey(querySeason)
        ? readExactCache(scopedCacheKey(querySeason), scopedDetails) : null;
      const cached = seasonal?.favorite ? seasonal : generic?.favorite ? generic : scoped || seasonal || generic;
      if (!cached) continue;
      if (cached === generic || cached === scoped) {
        details.clear();
        for (const [id, value] of cached === scoped ? scopedDetails : genericDetails) details.set(id, value);
      }
      const resolvedKey = cached === scoped ? scopedCacheKey(querySeason) : cached === generic ? legacyTitle : key;
      const satisfiedBy = results => legacyTitle === queryTitle
        ? cachedEpisodeSatisfied(results, details, resolvedKey)
        : checkEpisodeSatisfied(results, querySeason, queryEpisode, details, targetPlatform);
      let combined = cached.results;
      let satisfied = satisfiedBy(combined);
      if (!cached.favorite && usesSeasonCacheChain(querySeason)) {
        for (let nextSeason = querySeason + 1; !satisfied; nextSeason++) {
          const next = (legacyTitle === queryTitle && scopedCacheKey(nextSeason)
            ? readExactCache(scopedCacheKey(nextSeason), details) : null)
            || readExactCache(`${legacyTitle}_S${nextSeason}`, details);
          if (!next?.results.length) break;
          combined = [...combined, ...next.results];
          satisfied = satisfiedBy(combined);
        }
      }
      if (cached.favorite || satisfied) {
        return legacyCacheResponse(resolvedKey, { ...cached, results: combined }, details);
      }
    }
  }

  // 收藏缓存命中后必须直接返回，不能因目标集数判断继续请求外部源。
  if (!forceRefresh && resolveFavoriteForSearchKeyword(cacheKey, matchCacheFallback?.year)) {
    const favoriteResults = withAvailableEpisodeCount(readCache(cacheKey) || [], resolveSearchAnimeDetail);
    // 收藏缓存只存条目列表，季边界仍由标题推导，供跨季顺延区分正片与跨季合集
    const tmdbSeasonBoundaries = await getTmdbSeasonBoundaries(queryTitle);
    traceStep('搜索·缓存查询', cacheStartedAt, {
      status: 'hit', reason: '收藏缓存命中',
      inputs: { q: queryTitle, animeId: preferAnimeId ?? undefined, cacheKey },
      outputs: { hit: true, cachedCount: favoriteResults.length, count: favoriteResults.length },
    });
    return jsonResponse({
      errorCode: 0,
      success: true,
      errorMessage: "",
      animes: ordered(favoriteResults),
      tmdbSeasonBoundaries,
    });
  }

  // 检查普通搜索缓存；刷新收藏时显式跳过所有缓存。
  const scoped = !forceRefresh && scopedCacheKey(querySeason)
    ? readExactCache(scopedCacheKey(querySeason), requestAnimeDetailsMap) : null;
  let cachedResults = forceRefresh ? null : scoped?.results ?? readCache(cacheKey);
  let cachedKey = scoped ? scopedCacheKey(querySeason) : cacheKey;

  // 如果带季度的特定缓存未命中，尝试获取不带季度的通用搜索缓存
  if (!forceRefresh && cachedResults === null && hasSeasonValue(querySeason) && Number(querySeason) !== 0) {
    const genericCachedResults = readCache(queryTitle);
    if (genericCachedResults !== null) {
      log("info", `[system] [searchAnime] Cache miss for ${cacheKey}, fallback to generic cache for ${queryTitle}`);
      cachedResults = genericCachedResults;
      cachedKey = queryTitle;
    }
  }

  if (cachedResults !== null) {
    let satisfied = cachedEpisodeSatisfied(cachedResults, requestAnimeDetailsMap, cachedKey);
    if (satisfied) {
      const cachedAvailable = withAvailableEpisodeCount(cachedResults, resolveSearchAnimeDetail);
      traceStep('搜索·缓存查询', cacheStartedAt, {
        status: 'hit', reason: '普通搜索缓存命中',
        inputs: { q: queryTitle, animeId: preferAnimeId ?? undefined, cacheKey },
        outputs: { hit: true, cachedCount: cachedAvailable.length, count: cachedAvailable.length },
      });
      return jsonResponse({
        errorCode: 0,
        success: true,
        errorMessage: "",
        animes: ordered(withAvailableEpisodeCount(cachedResults, resolveSearchAnimeDetail)),
      });
    } else if (usesSeasonCacheChain(querySeason)) {
      // 当前季度缓存未能满足目标集数，尝试顺延加载后续季度的缓存拼接
      let currentS = querySeason + 1;
      let combinedCachedResults = [...cachedResults];
      let cacheMissed = false;
      
      while (!satisfied && !cacheMissed) {
        const nextCacheKey = `${queryTitle}_S${currentS}`;
        const nextScoped = scopedCacheKey(currentS) ? readExactCache(scopedCacheKey(currentS), requestAnimeDetailsMap) : null;
        const nextCache = nextScoped?.results ?? readCache(nextCacheKey);
        if (nextCache !== null && nextCache.length > 0) {
          combinedCachedResults.push(...nextCache);
          satisfied = cachedEpisodeSatisfied(combinedCachedResults, requestAnimeDetailsMap, cachedKey);
          currentS++;
        } else {
          cacheMissed = true; 
        }
      }
      
      if (satisfied) {
        log("info", `[system] [LogVar-API] Episode ${queryEpisode} satisfied by combining cached seasons S${querySeason} to S${currentS - 1}`);
        traceStep('搜索·缓存查询', cacheStartedAt, {
          status: 'hit', reason: '跨季缓存拼接命中',
          inputs: { q: queryTitle, animeId: preferAnimeId ?? undefined, cacheKey },
          outputs: { hit: true, cachedCount: combinedCachedResults.length, count: combinedCachedResults.length },
        });
        return jsonResponse({
          errorCode: 0,
          success: true,
          errorMessage: "",
          animes: ordered(withAvailableEpisodeCount(combinedCachedResults, resolveSearchAnimeDetail)),
        });
      }
      log("info", `[system] [LogVar-API] Episode ${queryEpisode} not satisfied in cache. Proceeding to network search.`);
    } else {
      log("info", `[system] [LogVar-API] S${querySeason} does not combine later season caches. Proceeding to network search.`);
    }
  }

  if (matchCacheFallback) requestAnimeDetailsMap.clear();
  traceStep('搜索·缓存查询', cacheStartedAt, { status: 'miss', reason: '缓存未命中，进入逐源检索', inputs: { q: queryTitle, animeId: preferAnimeId ?? undefined }, outputs: { hit: false, count: 0 } });

  const curAnimes = [];

  // 多链接合并解析：空格分隔的多个 URL → 聚合弹幕
  const urlRegex = /^(https?:\/\/)?([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,6}(:\d+)?(\/[^\s]*)?$/;
  const spaceSeparatedUrls = queryTitle.split(/\s+/).filter(u => {
    const cleanUrl = stripLinkOffset(u).cleanUrl;
    return urlRegex.test(cleanUrl);
  });
  if (spaceSeparatedUrls.length >= 2) {
    const mergeParts = spaceSeparatedUrls.map((singleUrl) => {
      const { source, realId } = resolveSourceAndRealId(singleUrl);
      return source ? `${source}:${realId}` : '';
    }).filter(Boolean);

    if (mergeParts.length >= 2) {
      const mergeUrl = mergeParts.join(MERGE_DELIMITER);

      // 逐链接获取网页标题，不可直连的平台跳过
      const titles = [];
      for (const singleUrl of spaceSeparatedUrls) {
        const { source } = resolveSourceAndRealId(singleUrl);
        if (source === 'animeko') {
          const bgmId = singleUrl.match(/(?:bgm\.tv|bangumi\.tv|bangumi\.lol|chii\.in)\/ep\/(\d+)/);
          titles.push(`【animeko】 BGMEp${bgmId ? bgmId[1] : '?'}`);
        } else if (source === 'bahamut') {
          titles.push(`【bahamut】 BahaSn${singleUrl.match(/sn=(\d+)/)?.[1] || '?'}`);
        } else {
          const pt = await sourceLogContext.run(getLogNameByKey(source), () => getPageTitle(stripLinkOffset(singleUrl).cleanUrl));
          titles.push(`【${source}】 ${pt}`);
        }
      }
      const mergedTitle = titles.join('＆');

      const tmpAnime = Anime.fromJson({
        "animeId": 0,
        "bangumiId": "0",
        "animeTitle": queryTitle,
        "type": "",
        "typeDescription": "链接合并",
        "imageUrl": "",
        "startDate": "",
        "episodeCount": 1,
        "rating": 0,
        "isFavorited": true
      });

      const links = [{
        "name": "手动合并弹幕",
        "url": mergeUrl,
        "title": mergedTitle
      }];
      curAnimes.push(tmpAnime);
      addAnime(Anime.fromJson({...tmpAnime, links: links}), requestAnimeDetailsMap);
      if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
      if (curAnimes.length !== 0) await persistSearchCachesOptimized();
      const responseAnimes = curAnimes.map(({ links, ...pureAnime }) => pureAnime);
      // 链接解析类响应恒有一条合成条目，缓存写入告警放进来会变成"成功却带错误"，此处不承载。
      return jsonResponse({
        errorCode: 0,
        success: true,
        errorMessage: "",
        animes: responseAnimes
      });
    }
  }

  // 单链接弹幕解析
  if (urlRegex.test(queryTitle)) {
    const tmpAnime = Anime.fromJson({
      "animeId": 0,
      "bangumiId": "0",
      "animeTitle": queryTitle,
      "type": "",
      "typeDescription": "链接解析",
      "imageUrl": "",
      "startDate": "",
      "episodeCount": 1,
      "rating": 0,
      "isFavorited": true
    });

    let platform = "unknown";
    if (queryTitle.includes(".qq.com")) {
      platform = "qq";
    } else if (queryTitle.includes(".iqiyi.com")) {
      platform = "qiyi";
    } else if (queryTitle.includes(".mgtv.com")) {
      platform = "imgo";
    } else if (queryTitle.includes(".youku.com")) {
      platform = "youku";
    } else if (queryTitle.includes(".bilibili.com") || queryTitle.includes('b23.tv')) {
      platform = "bilibili1";
    } else if (queryTitle.includes('.miguvideo.com')) {
      platform = "migu";
    } else if (queryTitle.includes('.sohu.com')) {
      platform = "sohu";
    } else if (queryTitle.includes('.le.com')) {
      platform = "leshi";
    } else if (queryTitle.includes('.douyin.com') || queryTitle.includes('.ixigua.com')) {
      platform = "xigua";
    } else if (queryTitle.includes('.mddcloud.com.cn')) {
      platform = "maiduidui";
    } else if (queryTitle.includes('.yfsp.tv')) {
      platform = "aiyifan";
    } else if (queryTitle.includes('5dm.dev')) {
      platform = "5dm";
    } else if (isHongguoPlayerUrl(queryTitle)) {
      platform = "hongguo";
    } else if (/(?:bgm|bangumi)\.(?:tv|lol)\/ep\/|chii\.in\/ep\//.test(queryTitle)) {
      platform = "animeko";
    } else if (queryTitle.includes('ani.gamer.com.tw')) {
      platform = "bahamut";
    }

    // 提取 animeko/bahamut 的视频标识符（无法直连获取网页标题）
    let extractedId = queryTitle;
    let pageTitle = queryTitle;
    if (platform === 'animeko') {
      const m = queryTitle.match(/(?:bgm\.tv|bangumi\.tv|bangumi\.lol|chii\.in)\/ep\/(\d+)/);
      extractedId = m ? m[1] : queryTitle;
      pageTitle = `BGMEp${extractedId}`;
    } else if (platform === 'bahamut') {
      const m = queryTitle.match(/sn=(\d+)/);
      extractedId = m ? m[1] : queryTitle;
      pageTitle = `BahaSn${extractedId}`;
    } else if (platform === 'hongguo') {
      pageTitle = '红果短剧';
    } else {
      // 将源标识符统一映射到日志标签规范名称；取标题前剥离 @偏移 后缀，避免带偏移的链接请求失败
      pageTitle = await sourceLogContext.run(getLogNameByKey(platform), () => getPageTitle(stripLinkOffset(queryTitle).cleanUrl));
    }

    const links = [{
      "name": "手动解析链接弹幕",
      "url": extractedId,
      "title": `【${platform}】 ${pageTitle}`
    }];
    curAnimes.push(tmpAnime);
    addAnime(Anime.fromJson({...tmpAnime, links: links}), requestAnimeDetailsMap);
    if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();

    // 如果有新的anime获取到，异步防抖/并行更新持久化缓存，避免阻塞响应
    if (curAnimes.length !== 0) {
      await persistSearchCachesOptimized();
    }

    // 构造响应 DTO：剥离合并产生的 links，确保接口纯净
    const responseAnimes = curAnimes.map(({ links, ...pureAnime }) => pureAnime);

    // 合并弹幕分支同样恒有一条合成条目，缓存写入告警不放进 errorMessage。
    return jsonResponse({
      errorCode: 0,
      success: true,
      errorMessage: "",
      animes: responseAnimes,
    });
  }

  const sourceSearchStartedAt = Date.now();
  try {
    // 根据 sourceOrderArr 动态构建逐源管道：每个源形成独立的 search → handleAnimes 流水线
    log("info", `[system] [LogVar-API] Search sourceOrderArr: ${globals.sourceOrderArr}`);

    // 搜索·逐源检索 阶段开始
    markStepActive('搜索·逐源检索');

    // 存储各源搜索结果的容器，供S2+季度扩展逻辑读取
    const resultData = {};

    // 源Key到对应搜索Promise的映射：统一从注册表查实例与日志标签，新增源无需改此处分发
    const sourceSearchMap = {};
    for (const source of globals.sourceOrderArr) {
      const meta = getSourceMetaByKey(source);
      if (!meta) {
        log("warn", `[system] [LogVar-API] 未注册的源键 "${source}"，已跳过`);
        continue;
      }
      const args = meta.extraSearchArgs
        ? [queryTitle, preferAnimeId, preferSource]
        : source === "hongguo" && hongguoSeriesId
          ? [queryTitle, { seriesId: hongguoSeriesId }]
          : [queryTitle];
      sourceSearchMap[source] = sourceLogContext.run(meta.logName, () => meta.instance.search(...args));
    }

    // 构建逐源管道：每个源 search 完成后，通过 executeSourceHandlers 处理 handleAnimes
    // 传入仅含当前源数据的 resultData，使 executeSourceHandlers 仅处理该源
    const pipelineTasks = globals.sourceOrderArr.map(source => {
      const isolatedAnimes = [];
      const isolatedDetailStore = new Map();
      const task = { key: source, animes: isolatedAnimes, detailStore: isolatedDetailStore, startedAt: Date.now(), elapsedMs: 0, promise: null };
      const pipelinePromise = sourceSearchMap[source].then(async searchResult => {
        resultData[source] = searchResult;
        await executeSourceHandlers({ [source]: searchResult }, queryTitle, isolatedAnimes, isolatedDetailStore, querySeason, preferAnimeId, preferSource);
      }).finally(() => {
        task.elapsedMs = Math.max(0, Math.round(Date.now() - task.startedAt));
      });
      task.promise = pipelinePromise;
      return task;
    });

    // 并发执行所有逐源管道，每个管道内部 search 完成后立即衔接 handleAnimes
    const pipelineResults = await Promise.allSettled(pipelineTasks.map(task => task.promise));

    // 按SOURCE_ORDER顺序合并各管道的独立结果到目标容器
    // 先处理的源数据优先保留（animeId去重、detailStore键去重）
    const existingAnimeIds = new Set(curAnimes.map(a => a.animeId));

    for (let i = 0; i < pipelineTasks.length; i++) {
      if (pipelineResults[i].status === 'rejected') {
        log("error", `[system] [searchAnime] 源 ${pipelineTasks[i].key} 管道处理失败: ${pipelineResults[i].reason}`);
        continue;
      }

      const { animes: isolatedAnimes, detailStore: isolatedDetailStore } = pipelineTasks[i];

      // 合并动漫结果列表（使用 Set 确保 O(1) 检索，优先源先入为主）
      for (const anime of isolatedAnimes) {
        if (!existingAnimeIds.has(anime.animeId)) {
          curAnimes.push(anime);
          existingAnimeIds.add(anime.animeId);
        }
      }

      // 合并详情缓存（键去重，先到先得）
      for (const [key, value] of isolatedDetailStore) {
        if (!requestAnimeDetailsMap.has(key)) {
          requestAnimeDetailsMap.set(key, value);
        }
      }
      // 逐源隔离的详情存储也会暂存 addAnime 失败原因，合并后由响应统一提示。
      mergeAddAnimeError(requestAnimeDetailsMap, isolatedDetailStore);
    }

    const perSourceRows = [];
    pipelineTasks.forEach((task, i) => {
      const result = pipelineResults[i];
      const status = result ? (result.status === 'fulfilled' ? 'ok' : 'rejected') : 'skipped';
      const rawCount = countRawCandidates(resultData[task.key]);
      const error = status === 'rejected' ? String(result.reason?.message || result.reason) : undefined;
      const kept = task.animes.length;
      const removedBy = Math.max(0, rawCount - kept);
      let note = '';
      if (error) note = error;
      else if (status === 'skipped') note = '未执行检索';
      else if (rawCount === 0) note = '未返回候选';
      else if (removedBy === 0) note = '候选全部保留';
      else note = `剔除 ${removedBy} 条`;
      // 豆瓣为聚合源：一个条目可联动多个平台产出，仅当产出数超过原始条目数时才需说明倒挂
      if (task.key === 'douban' && kept > rawCount) note += '（聚合产出）';
      perSourceRows.push({
        源: getSourceLabel(task.key),
        状态: status === 'rejected' ? '失败' : status === 'skipped' ? '未执行' : '成功',
        原始候选: rawCount,
        保留: kept,
        剔除: removedBy,
        '耗时(ms)': task.elapsedMs,
        说明: note,
      });
    });
    const rawTotal = perSourceRows.reduce((sum, row) => sum + row.原始候选, 0);
    const keptTotal = perSourceRows.reduce((sum, row) => sum + row.保留, 0);
    const droppedSources = perSourceRows.filter(row => row.状态 === '失败' || row.说明 === '未返回候选');
    recordConfigEffect('SOURCE_ORDER', {
      label: '逐源检索结果',
      kind: 'stats',
      context: {
        检索顺序: globals.sourceOrderArr.map(key => getSourceLabel(key)).join(' → '),
        源数量: globals.sourceOrderArr.length,
      },
      // 聚合源一个条目可联动多个平台产出，保留数可能多于原始候选数，需在摘要中说明避免读者误解
      summary: `${globals.sourceOrderArr.length} 个源共返回 ${rawTotal} 条候选，逐源保留 ${keptTotal} 条`
        + (keptTotal > rawTotal ? '（含聚合源联动产出）' : '')
        + (keptTotal !== curAnimes.length ? `，跨源去重后 ${curAnimes.length} 条` : '')
        + (droppedSources.length > 0 ? `，${droppedSources.length} 个源无结果` : ''),
      table: {
        columns: ['源', '状态', '原始候选', '保留', '剔除', '耗时(ms)', '说明'],
        rows: perSourceRows,
      },
    });
    traceStep('搜索·逐源检索', sourceSearchStartedAt, {
      status: curAnimes.length === 0 ? 'empty' : 'ok',
      reason: curAnimes.length === 0 ? '所有源均未返回可用候选' : undefined,
      inputs: { sources: globals.sourceOrderArr },
      outputs: { count: curAnimes.length },
    });

    // 缓存首季/默认请求结果，剥离附加链接
    if (curAnimes.length > 0) {
      storeSearchResults(querySeason, curAnimes.map(({ links, ...pureAnime }) => pureAnime));
    }

    // 搜索·结果合并与跨季扩展 阶段开始
    markStepActive('搜索·结果合并与跨季扩展');
    const mergeStartedAt = Date.now();
    const beforeExpansion = curAnimes.length;

    // 判断当前获取的季度是否已包含用户指定的集数
    const unsatisfiedPlatforms = new Set();
    const isEpisodeSatisfied = checkEpisodeSatisfied(curAnimes, querySeason, queryEpisode, requestAnimeDetailsMap, targetPlatform, unsatisfiedPlatforms);

    // 若未包含且用户指定了季度，推导最大季并扩展至后续季以辅助跨季匹配
    if (!recoveryOnly && !isEpisodeSatisfied && querySeason > 0) {
      let maxSeason = querySeason;
      for (const source of globals.sourceOrderArr) {
        const rawAnimes = resultData[source];
        if (Array.isArray(rawAnimes)) {
          for (const item of rawAnimes) {
            const list = (item && Array.isArray(item.list)) ? item.list : [item];
            for (const a of list) {
              if (!a) continue;
              // 用titleMatches过滤与查询无关的条目，仅从相关结果中提取季号
              const testTitle = a.animeTitle || a.title || a.name || a.name_cn || "";
              if (testTitle && !titleMatches(testTitle, queryTitle, null, true, 0.6)) continue;
              const s = extractSeasonNumberFromAnimeTitle(testTitle).season;
              if (s !== null && s > maxSeason) maxSeason = s;
            }
          }
        }
      }

      if (maxSeason > querySeason) {
        log("info", `[system] [LogVar-API] Episode ${queryEpisode} not satisfied in Season ${querySeason}. Parallel mapping to S${querySeason + 1}~S${maxSeason}...`);
        // 依据 bangumi-data 的 TMDB 季边界定位目标集所在季, 跨季扩展直接收敛至目标季并跳过无关中间季, 集数扣减交由 findCrossSeasonEpisodeMap 借 TMDB 边界完成
        let targetSeasons = [];
        if (globals.useBangumiData && queryEpisode) {
          tmdbSeasonBoundaries = await getTmdbSeasonBoundaries(queryTitle);
          if (tmdbSeasonBoundaries && tmdbSeasonBoundaries.length >= 2) {
            for (let i = tmdbSeasonBoundaries.length - 1; i >= 0; i--) {
              const b = tmdbSeasonBoundaries[i];
              if (queryEpisode >= b.startEpisode) {
                targetSeasons = [b.order];
                break;
              }
            }
          }
        }

        const expansionStart = targetSeasons.length > 0 ? Math.min(...targetSeasons) : querySeason + 1;
        const expansionEnd = targetSeasons.length > 0 ? Math.max(...targetSeasons) : maxSeason;
        recordConfigEffect('USE_BANGUMI_DATA', {
          label: 'Bangumi Data 季边界收敛',
          hit: targetSeasons.length > 0,
          before: { startSeason: querySeason + 1, endSeason: maxSeason },
          after: { startSeason: expansionStart, endSeason: expansionEnd, boundaryCount: tmdbSeasonBoundaries?.length || 0 },
        });

        const expandPromises = [];
        for (const source of globals.sourceOrderArr) {
          if (!resultData[source]) continue;
          // 在PLATFORM_ORDER模式下，跳过已满足平台的对应源；unsatisfied为空时不跳过
          if (targetPlatform && unsatisfiedPlatforms.size > 0 && !unsatisfiedPlatforms.has(source)) continue;
          // 源间并发、源内顺序，防止同源并发导致模块级缓存竞态
          expandPromises.push((async () => {
            const sourceResults = [];
            for (let s = expansionStart; s <= expansionEnd; s++) {
              const seasonAnimes = [];
              await executeSourceHandlers({ [source]: resultData[source] }, queryTitle, seasonAnimes, requestAnimeDetailsMap, s, preferAnimeId, preferSource);
              if (seasonAnimes.length > 0) {
                storeSearchResults(s, seasonAnimes.map(({ links, ...pureAnime }) => pureAnime));
              }
              sourceResults.push(seasonAnimes);
            }
            return sourceResults;
          })());
        }
        const expandedResults = (await Promise.all(expandPromises)).flat();
        for (const res of expandedResults) {
          curAnimes.push(...res);
        }
      }
    }

    const afterExpansion = curAnimes.length;
    traceStep('搜索·结果合并与跨季扩展', mergeStartedAt, {
      status: afterExpansion === 0 ? 'empty' : 'ok',
      reason: afterExpansion === 0 ? '跨季扩展后仍无候选' : undefined,
      inputs: { rawCount: beforeExpansion },
      outputs: { mergedCount: afterExpansion, crossSeasonApplied: afterExpansion > beforeExpansion, count: afterExpansion },
    });
  } catch (error) {
    log("error", "[system] [LogVar-API] 发生错误:", error);
    traceStep('搜索·检索异常', sourceSearchStartedAt, {
      status: 'fail',
      reason: '逐源检索或跨季扩展抛出异常，本次结果可能不完整',
      error: error?.message || String(error),
    });
  }

  // 搜索·源合并与过滤 阶段开始
  markStepActive('搜索·源合并与过滤');
  const filterStartedAt = Date.now();
  const countBeforeFilter = curAnimes.length;

  // 执行源合并逻辑（支持常规配对组和自定义规则表触发）
  const hasMergePairs = globals.mergeSourcePairs && globals.mergeSourcePairs.length > 0;
  const hasCustomRules = globals.customMergeRules && globals.customMergeRules.length > 0;
  if (hasMergePairs || hasCustomRules) {
    await applyMergeLogic(curAnimes, requestAnimeDetailsMap);
  }

  storeAnimeIdsToMap(curAnimes, queryTitle);

  // 如果启用了集标题过滤，则为每个动漫添加过滤后的 episodes
  if (globals.enableAnimeEpisodeFilter) {
    const validAnimes = [];
    const removedAnimeTitles = [];
    const removedEpisodeTitles = [];
    let episodeCountBefore = 0;
    let episodeCountAfter = 0;
    for (const anime of curAnimes) {
      // 首先检查剧名是否包含过滤关键词
      const animeTitle = anime.animeTitle || '';
      if (globals.animeTitleFilter && globals.animeTitleFilter.test(animeTitle)) {
        log("info", `[system] [searchAnime] Anime ${anime.animeId} filtered by name: ${animeTitle}`);
        removedAnimeTitles.push(animeTitle);
        continue; // 跳过该动漫
      }

      const animeData = resolveAnimeDetailForSearch(anime, requestAnimeDetailsMap);
      if (animeData && animeData.links) {
        const beforeEpisodeTitles = animeData.links.map(link => link.title || '');
        const episodesList = applyEpisodeTitleFilter(anime, animeData.links);
        const keptTitles = new Set(episodesList.map(episode => episode.episodeTitle));
        for (const title of beforeEpisodeTitles) {
          if (!keptTitles.has(title)) removedEpisodeTitles.push(title);
        }
        episodeCountBefore += animeData.links.length;
        episodeCountAfter += episodesList.length;

        log("info", `[system] [searchAnime] Anime ${anime.animeId} filtered episodes: ${episodesList.length}/${animeData.links.length}`);

        // 只有当过滤后还有有效剧集时才保留该动漫
        if (episodesList.length > 0) {
          validAnimes.push(anime);
        }
      }
    }
    // 用过滤后的动漫列表替换原列表
    curAnimes.length = 0;
    curAnimes.push(...validAnimes);
    recordConfigEffect('ANIME_TITLE_FILTER', {
      label: '剧名过滤',
      hit: removedAnimeTitles.length > 0,
      before: { animeCount: countBeforeFilter },
      after: { animeCount: validAnimes.length },
      removed: removedAnimeTitles.map(title => ({ value: title })),
      removedCount: removedAnimeTitles.length,
    });
    recordConfigEffect('EPISODE_TITLE_FILTER', {
      label: '集标题过滤',
      hit: removedEpisodeTitles.length > 0,
      before: { episodeCount: episodeCountBefore },
      after: { episodeCount: episodeCountAfter },
      removed: removedEpisodeTitles.map(title => ({ value: title })),
      removedCount: removedEpisodeTitles.length,
    });
  }

  const filtersApplied = [];
  if (hasMergePairs || hasCustomRules) filtersApplied.push('mergeSourcePairs/customMergeRules');
  if (globals.enableAnimeEpisodeFilter) filtersApplied.push('animeTitleFilter/episodeTitleFilter');
  traceStep('搜索·源合并与过滤', filterStartedAt, {
    status: curAnimes.length === 0 ? 'empty' : 'ok',
    reason: curAnimes.length === 0 && countBeforeFilter > 0 ? '剧名或集标题过滤后候选归零' : undefined,
    inputs: { filtersApplied, beforeCount: countBeforeFilter },
    outputs: { filteredCount: curAnimes.length, removedBy: countBeforeFilter - curAnimes.length, count: curAnimes.length },
  });

    // 搜索·持久化与响应 阶段开始
    markStepActive('搜索·持久化与响应');
    const persistStartedAt = Date.now();

    // 如果有新的anime获取到，异步防抖/并行更新持久化缓存，避免阻塞响应
    if (curAnimes.length !== 0) {
      await persistSearchCachesOptimized();
    }

    // 构造响应 DTO：剥离合并产生的 links，确保接口纯净
    const responseAnimes = curAnimes.map(({ links, ...pureAnime }) => pureAnime);

    // 缓存搜索结果
    if (responseAnimes.length > 0) {
      if (forceRefresh && !matchCacheFallback?.deferCacheWrite) removeRelatedSearchCaches(queryTitle, { matchOnly: true });
      storeSearchResults(querySeason, responseAnimes);
    }

    traceStep('搜索·持久化与响应', persistStartedAt, {
      status: responseAnimes.length === 0 ? 'empty' : 'ok',
      reason: responseAnimes.length === 0 ? '本次搜索未返回任何结果' : undefined,
      outputs: {
        finalCount: responseAnimes.length,
        // 结果为空时不写搜索缓存，下次请求会重新检索；有结果时命中缓存可省去逐源请求
        searchCacheWritten: responseAnimes.length > 0,
        count: responseAnimes.length,
      },
    });

    // errorMessage 只在"没有结果"时承载 addAnime 写入失败原因；结果可用时它不是错误而是提示，
    // 放进 errorMessage 会让按"非空即报错"判断的客户端误报。
    return jsonResponse({
      errorCode: 0,
      success: true,
      errorMessage: responseAnimes.length === 0 ? getAddAnimeError(requestAnimeDetailsMap) : "",
      animes: ordered(responseAnimes),
      tmdbSeasonBoundaries,
    });

}

function alignEpisodeGroupOrder(groups, entries) {
  const previousBySource = new Map();
  const successors = new Map();
  const predecessorCount = new Map();
  const groupAt = new Array(entries.length);
  for (const group of groups) {
    for (const index of group.indices) groupAt[index] = group;
  }
  let needsAlignment = false;
  entries.forEach(({ source }, index) => {
    const group = groupAt[index];
    const previous = previousBySource.get(source);
    previousBySource.set(source, group);
    if (!previous || previous === group) return;
    if (previous.indices[0] > group.indices[0]) needsAlignment = true;
    if (!successors.has(previous)) successors.set(previous, new Set());
    if (successors.get(previous).has(group)) return;
    successors.get(previous).add(group);
    predecessorCount.set(group, (predecessorCount.get(group) || 0) + 1);
  });
  if (!needsAlignment) return groups;
  const ordered = groups.filter(group => !predecessorCount.has(group));
  for (const group of ordered) {
    for (const next of successors.get(group) || []) {
      const remaining = predecessorCount.get(next) - 1;
      predecessorCount.set(next, remaining);
      if (!remaining) ordered.push(next);
    }
  }
  return ordered.length === groups.length ? ordered : groups;
}

function alignRepeatedEpisodeNames(entries) {
  const sources = new Map();
  for (const entry of entries) {
    if (!sources.has(entry.source)) sources.set(entry.source, { entries: [], counts: new Map() });
    const source = sources.get(entry.source);
    source.entries.push(entry);
    const count = (source.counts.get(entry.key) || 0) + 1;
    source.counts.set(entry.key, count);
    if (entry.named) entry.occurrence = count;
  }

  const references = new Map();
  for (const source of sources.values()) {
    for (const { key, occurrence } of source.entries) {
      if (occurrence !== 2) continue;
      const count = source.counts.get(key);
      const previous = references.get(key);
      const previousCount = previous?.counts.get(key) || 0;
      if (count > previousCount || (count === previousCount && source.entries.length > previous.entries.length)) references.set(key, source);
    }
  }
  if (!references.size) return;
  for (const source of sources.values()) {
    const targets = new Set();
    for (const [key, count] of source.counts) {
      const reference = references.get(key);
      if (reference && count < reference.counts.get(key)) targets.add(reference);
    }
    for (const reference of targets) {
      const aligned = new Map();
      let cursor = 0;
      const compatible = source.entries.every(entry => {
        if (source.counts.get(entry.key) > (reference.counts.get(entry.key) || 0)) return true;
        while (cursor < reference.entries.length && reference.entries[cursor].key !== entry.key) cursor++;
        if (cursor === reference.entries.length) return false;
        const candidate = reference.entries[cursor++];
        if (references.get(entry.key) === reference) aligned.set(entry, candidate.occurrence);
        return true;
      });
      if (compatible) {
        for (const [entry, occurrence] of aligned) entry.occurrence = occurrence;
      }
    }
  }
}

function groupEpisodeAlternatives(episodes, movie = false, numberFor = null) {
  const entries = episodes.map((episode, index) => {
    const taggedTitle = episode.episodeTitle ?? episode.title ?? '';
    const title = stripEpisodePlatform(taggedTitle);
    const number = numberFor?.(episode, index) ?? extractEpisodeNumberFromTitle(title, true);
    const issue = number === null ? null : /第\s*\d+\s*期/.exec(title);
    const suffix = issue && title.slice(issue.index + issue[0].length).trim();
    const part = suffix && (/^[（(]?\s*([上中下])(?:半[期场場]|[篇集部])?(?=$|[\s）):：、，,\-])/.exec(suffix) || /[（(]\s*([上中下])\s*[）)]$/.exec(suffix))?.[1];
    const named = number === null && !movie && Boolean(title);
    const key = part ? `issue:${number}:${part}` : number ?? (movie ? 'movie' : named ? `title:${title}` : `untitled:${index}`);
    return { key, number, issue, part, named, source: extractEpisodeTitle(taggedTitle) };
  });
  if (entries.some(entry => entry.named)) alignRepeatedEpisodeNames(entries);
  const groups = new Map();
  entries.forEach(({ key, number, issue, part, named, occurrence }, index) => {
    if (named) key = `${occurrence}:${key}`;
    if (!groups.has(key)) groups.set(key, { number, explicit: number !== null, issue: Boolean(issue), part, indices: [] });
    groups.get(key).indices.push(index);
  });

  let ordered = [...groups.values()];
  if (!movie && ordered.some(group => group.number === null)) ordered = alignEpisodeGroupOrder(ordered, entries);
  if (ordered.some(group => group.part)) {
    const issues = ordered.filter(group => group.issue).sort((left, right) =>
      left.number - right.number || ' 上中下'.indexOf(left.part || ' ') - ' 上中下'.indexOf(right.part || ' '));
    let nextIssue = 0;
    ordered = ordered.map(group => group.issue ? issues[nextIssue++] : group);
    for (const group of issues) group.explicit = false;
  }
  const used = new Set(ordered.filter(group => group.explicit).map(group => group.number));
  let next = 1;
  ordered.forEach((group, index) => {
    if (group.explicit) return;
    next = Math.max(next, index + 1);
    while (used.has(next)) next++;
    group.number = next++;
  });
  return ordered;
}

export function filterSameEpisodeTitle(filteredTmpEpisodes, options = {}) {
    const { preferredPlatform = null, sourceFallback = null, ordinalOnly = false } = options;
    if (ordinalOnly) {
        return (options.groups ?? groupEpisodeAlternatives(filteredTmpEpisodes)).map(({ indices, number, explicit }) => {
            const variants = indices.map(index => filteredTmpEpisodes[index]);
            const [selected] = rankEpisodeLinks(variants, preferredPlatform, sourceFallback);
            return { ...selected, episodeNumber: String(number), explicitNumber: explicit };
        });
    }
    const filteredEpisodes = filteredTmpEpisodes.filter((episode, index, episodes) => {
        // 查找当前 episode 标题是否在之前的 episodes 中出现过
        return !episodes.slice(0, index).some(prevEpisode => {
            return prevEpisode.episodeTitle === episode.episodeTitle;
        });
    });
    // 对聚合采集源（如360）中来自不同平台的同名集号做二次去重
    // 默认保留首次出现的条目；指定平台时保留该平台得分更高的代表条目。
    const selectedByNumber = new Map();
    const episodeNumber = episode => options.seasonNumbers?.get(episode.episodeId) ?? extractEpisodeNumberFromTitle(episode.episodeTitle);
    for (const episode of filteredEpisodes) {
        const num = episodeNumber(episode);
        if (num === null) continue;

        const selected = selectedByNumber.get(num);
        if (!selected) {
            selectedByNumber.set(num, episode);
            continue;
        }

        if (preferredPlatform) {
            const selectedScore = getPlatformMatchScore(extractEpisodeTitle(selected.episodeTitle) || sourceFallback, preferredPlatform);
            const candidateScore = getPlatformMatchScore(extractEpisodeTitle(episode.episodeTitle) || sourceFallback, preferredPlatform);
            if (candidateScore > selectedScore) {
                selectedByNumber.set(num, episode);
            }
        }
    }

    return filteredEpisodes.filter(ep => {
        const num = episodeNumber(ep);
        if (num === null) return true;
        return selectedByNumber.get(num) === ep;
    });
}

/**
 * 计算平台匹配得分 (新增函数 - 用于支持合并源模糊匹配和杂质过滤)
 * @param {string} candidatePlatform 候选平台字符串 (e.g., "bilibili&dandan")
 * @param {string} targetPlatform 目标配置字符串 (e.g., "bilibili1&dandan")
 * @returns {number} 得分：越高越好，0表示不匹配
 */
function getPlatformMatchScore(candidatePlatform, targetPlatform, normalizePart = platformKey) {
  if (!candidatePlatform || !targetPlatform) return 0;
  
  // 预处理：按半角/全角 & 分割，转小写去空格并去重，避免合并标题重复标签抬高杂质长度导致评分失真
  const cParts = [...new Set(candidatePlatform.split(/[&＆]/).map(normalizePart).filter(Boolean))];
  const tParts = [...new Set(targetPlatform.split(/[&＆]/).map(normalizePart).filter(Boolean))];
  
  let matchCount = 0;

  // 计算交集：统计有多少个目标平台在候选平台中存在
  // 使用 includes 进行模糊匹配，解决部分平台名称差异问题
  for (const tPart of tParts) {
    const isFound = cParts.some(cPart => 
        cPart === tPart || 
        (cPart.includes(tPart) && tPart.length > 2) || 
        (tPart.includes(cPart) && cPart.length > 2)
    );
    if (isFound) {
        matchCount++;
    }
  }
  
  if (matchCount === 0) return 0;

  // 评分公式：基于命中数计算权重，其次考虑候选长度（越短越好，即杂质越少分越高）
  // 示例: Target="bilibili"
  // Candidate="bilibili" -> Match=1, Len=1 -> 1000 - 1 = 999 (Best)
  // Candidate="animeko&bilibili" -> Match=1, Len=2 -> 1000 - 2 = 998 (Valid but lower score)
  return (matchCount * 1000) - cParts.length;
}

// 辅助函数：从标题中提取来源平台列表 (新增函数 - 适配合并源标题格式)
function extractPlatformFromTitle(title) {
    const match = title.match(/from\s+([a-zA-Z0-9&＆]+)/i);
    return match ? match[1] : null;
}

function legacyPlatformKey(part) {
  return part.trim().toLowerCase();
}

function animePlatform(anime) {
  return extractPlatformFromTitle(anime.animeTitle) || anime.source;
}

export function scoreAnimePlatform(anime, platform, episodePlatform, byEpisode = true) {
  if (!platform) return 0;
  const identity = animePlatform(anime);
  if (byEpisode) return getPlatformMatchScore(episodePlatform || identity, platform);
  return getPlatformMatchScore([identity, episodePlatform].filter(Boolean).join('&'), platform, legacyPlatformKey);
}

// 根据集数匹配episode（优先使用集标题中的集数，其次使用episodeNumber，最后使用数组索引）
function findEpisodeByNumber(filteredEpisodes, episode, targetEpisode, platform = null, { sourceFallback = null, ordinalOnly = false, exactOnly = false } = {}) {
  if (!filteredEpisodes || filteredEpisodes.length === 0) {
    return null;
  }
  
  // 如果指定了平台，先过滤出该平台的集数 (修改点：使用 getPlatformMatchScore 支持模糊匹配)
  let platformEpisodes = filteredEpisodes;
  if (platform) {
    platformEpisodes = filteredEpisodes.filter(ep => {
        const epTitlePlatform = extractEpisodeTitle(ep.episodeTitle);
        // 使用评分机制判断是否匹配，只要有分就保留
        return getPlatformMatchScore(epTitlePlatform || sourceFallback, platform) > 0;
    });
  }
  
  if (platformEpisodes.length === 0) {
    return null;
  }
  if (ordinalOnly && episode === targetEpisode) {
    return platformEpisodes.find(ep => (!exactOnly || ep.explicitNumber) && Number(ep.episodeNumber) === targetEpisode) || null;
  }
  
  // 策略1：从集标题中提取集数进行匹配
  for (const ep of platformEpisodes) {
    const extractedNumber = extractEpisodeNumberFromTitle(ep.episodeTitle, ordinalOnly);
    if (episode === targetEpisode && extractedNumber === targetEpisode) {
      log("info", `[system] [match] Found episode by title number: ${ep.episodeTitle} (extracted: ${extractedNumber})`);
      return ep;
    }
  }

  // 没有 offset 映射且标题含明确集号时，精确匹配失败就应视为目标集缺失。
  // 数组位置和生成的 episodeNumber 只能用于无集号标题或 offset 映射场景。
  const hasExplicitEpisodeNumbers = platformEpisodes.some(ep => extractEpisodeNumberFromTitle(ep.episodeTitle, ordinalOnly) !== null);
  const canUsePositionalFallback = episode !== targetEpisode || !hasExplicitEpisodeNumbers;

  if (canUsePositionalFallback) {
    // 策略2：使用数组索引
    if (targetEpisode > 0 && platformEpisodes.length >= targetEpisode) {
      const fallbackEp = platformEpisodes[targetEpisode - 1];
      // 本地上传可能只有第 5、10 集，已标明集数的资源不能按列表位置补成第 1、2 集。
      const numberedLocalEpisode = fallbackEp?.url?.startsWith('local:') && extractEpisodeNumberFromTitle(fallbackEp.episodeTitle, ordinalOnly) !== null;
      if (fallbackEp && !numberedLocalEpisode) {
        log("info", `[system] [match] Using fallback array index for episode ${targetEpisode}: ${fallbackEp.episodeTitle}`);
        return fallbackEp;
      }
    }

    // 策略3：使用episodeNumber字段匹配
    for (const ep of platformEpisodes) {
      if (ep.episodeNumber && parseInt(ep.episodeNumber, 10) === targetEpisode) {
        log("info", `[system] [match] Found episode by episodeNumber: ${ep.episodeTitle} (episodeNumber: ${ep.episodeNumber})`);
        return ep;
      }
    }
  }
  
  return null;
}

function rankEpisodeLinks(episodes, platform, sourceFallback) {
  if (!platform || episodes.length < 2) return episodes;
  return orderByScore(episodes, ep => getPlatformMatchScore(extractEpisodeTitle(ep.episodeTitle) || sourceFallback, platform));
}

function selectMovieEpisode(episodes, anime, platform, hasTitlePreference) {
  if (!platform) return episodes[0];
  if (hasTitlePreference) {
    const best = rankEpisodeLinks(episodes, platform, animePlatform(anime))[0];
    return best && scoreAnimePlatform(anime, platform, extractEpisodeTitle(best.episodeTitle)) > 0 ? best : null;
  }
  return episodes.find(ep => getPlatformMatchScore(extractEpisodeTitle(ep.episodeTitle), platform) > 0);
}

async function matchAniAndEpByAi(season, episode, year, searchData, title, req, dynamicPlatformOrder, preferAnimeId, detailStore, hasTitlePreference) {
  const aiBaseUrl = globals.aiBaseUrl;
  const aiModel = globals.aiModel;
  const aiApiKey = globals.aiApiKey;
  const aiMatchPrompt = globals.aiMatchPrompt;
  const preferredPlatform = dynamicPlatformOrder.find(platform => Boolean(platform)) || null;

  if (!globals.aiValid || !aiMatchPrompt || !searchData.animes.length) {
    log("warn", "[system] [match] AI configuration is incomplete, falling back to normal matching");
    return { resEpisode: null, resAnime: null };
  }

  const aiClient = new AIClient({
    apiKey: aiApiKey,
    baseURL: aiBaseUrl,
    model: aiModel,
    systemPrompt: aiMatchPrompt
  });

  const matchData = {
    title,
    season,
    episode,
    year,
    dynamicPlatformOrder,
    preferAnimeId,
    animes: searchData.animes.map(anime => {
      const normalizedAnimeTitle = anime.animeTitle || '';
      const match = normalizedAnimeTitle.match(/^(.*?)\(\d{4}\)/);
      const title = match ? match[1].trim() : normalizedAnimeTitle.split("(")[0].trim();
      return {
        animeId: anime.animeId,
        animeTitle: title,
        aliases: anime.aliases || [],
        type: anime.type,
        year: anime.startDate ? anime.startDate.slice(0, 4) : null,
        episodeCount: anime.episodeCount,
        source: anime.source
      };
    })
  };

  try {
    // userPrompt 只传入结构化数据
    const userPrompt = JSON.stringify(matchData, null, 2);

    const aiResponse = await aiClient.ask(userPrompt, { thinking: false });
    // const aiResponse = '{ "animeIndex": 0 }';
    log("info", `[system] [match] AI match response: ${aiResponse}`);

    let parsedResponse;
    try {
      const jsonMatch = aiResponse.match(/```json\s*([\s\S]*?)\s*```|```([\s\S]*?)\s*```|({[\s\S]*})/);
      const jsonString = jsonMatch ? (jsonMatch[1] || jsonMatch[2] || jsonMatch[3]) : aiResponse;
      parsedResponse = JSON.parse(jsonString.trim());
    } catch (parseError) {
      log("error", `[system] [match] Failed to parse AI response: ${parseError.message}`);
      return { resEpisode: null, resAnime: null };
    }

    const animeIndex = parsedResponse.animeIndex;

    if (animeIndex === null || animeIndex === undefined) {
      return { resEpisode: null, resAnime: null };
    }

    const selectedAnime = searchData.animes[animeIndex];
    if (!selectedAnime) {
      log("error", `[system] [match] AI returned invalid anime index: ${animeIndex}`);
      return { resEpisode: null, resAnime: null };
    }
    if (hasSeasonValue(season) && Number(season) === 0 && resolveCandidateSeason(selectedAnime) !== 0) {
      log('info', `[system] [match] AI selected a non-special candidate for S00: ${selectedAnime.animeTitle}`);
      return { resEpisode: null, resAnime: null };
    }

    // AI 有时会把同名电影选为首个候选；存在季集参数时交给常规匹配，
    // 让多集电视剧候选按季集和集数优先级决策，避免单集电影抢占 S01E01。
    const bangumiData = getBangumiDataForMatch(selectedAnime, detailStore);
    if (!bangumiData?.success || !bangumiData?.bangumi?.episodes) {
      return { resEpisode: null, resAnime: null };
    }

    const seasonCandidates = candidatesForRequestedSeason(searchData.animes, season);
    const hasSeriesCandidate = seasonCandidates.some(candidate => {
      const candidateData = getBangumiDataForMatch(candidate, detailStore);
      return !isMovieMatchCandidate(candidate) && getMatchEpisodeCount(candidate, candidateData) > 1;
    });
    if (hasSeasonEpisode(season, episode) && isSingleEpisodeMatchCandidate(selectedAnime, bangumiData) && hasSeriesCandidate) {
      log('info', '[system] [match] AI selected a single-episode candidate while series candidates exist; falling back to season/episode matching');
      return { resEpisode: null, resAnime: null };
    }

    let filteredEpisode = null;
    
    if (hasSeasonEpisode(season, episode)) {
        // 剧集模式逻辑
        const filteredTmpEpisodes = filterEpisodesByTitle(bangumiData.bangumi.episodes);
        const options = { preferredPlatform, sourceFallback: hasTitlePreference ? animePlatform(selectedAnime) : null, ordinalOnly: hasTitlePreference, exactOnly: hasTitlePreference, groups: searchData.seasonGroups?.get(selectedAnime) };
        const filteredEpisodes = filterSameEpisodeTitle(filteredTmpEpisodes, options);
        
        log("info", "[system] [match] 过滤后的集标题", filteredEpisodes.map(episode => episode.episodeTitle));

        // 匹配集数 (注意：findEpisodeByNumber 已增强支持模糊平台匹配)
        filteredEpisode = findEpisodeByNumber(filteredEpisodes, episode, episode, preferredPlatform, options);
    } else {
        // 电影模式逻辑
        if (bangumiData.bangumi.episodes.length > 0) {
          filteredEpisode = selectMovieEpisode(bangumiData.bangumi.episodes, selectedAnime, hasTitlePreference ? preferredPlatform : null, hasTitlePreference);
        }
    }

    return { resEpisode: filteredEpisode, resAnime: selectedAnime };
  } catch (error) {
    log("error", `[system] [match] AI matching failed: ${error.message}`);
    return { resEpisode: null, resAnime: null };
  }
}

function resolveCandidateDetail(anime, detailStore, resolve = resolveAnimeByIdFromDetailStore) {
  return resolve(anime?.bangumiId, detailStore, anime?.source) || resolve(anime?.animeId, detailStore, anime?.source);
}

export function getBangumiDataForMatch(anime, detailStore = null, preferredPlatform = null) {
  const detailAnime = resolveCandidateDetail(anime, detailStore);

  if (!detailAnime) {
    log("warn", `[system] [match] Missing request detail snapshot for anime ${anime?.animeId ?? anime?.bangumiId}`);
    return null;
  }

  return buildBangumiData(detailAnime, anime?.bangumiId || anime?.animeId || "", preferredPlatform);
}

function computeTargetEpisode(offsets, season, episode, filteredEpisodes, targetEpisode) {
  const seasonKey = String(season);
  const match = offsets[seasonKey].match(/^([^:]+):(.+)$/);
  const offsetEpisode = Number(match?.[1]) || 0;
  const offsetEpisodeTitle = match?.[2] || '';
  // 计算本次获取和保存的Episode差值
  const offset = episode - offsetEpisode;
  // 通过offsetEpisodeTitle获取保存的所在集index
  const offsetIndex = filteredEpisodes.findIndex(episode => episode.episodeTitle === offsetEpisodeTitle);
  if (offsetIndex !== -1) {
    // 计算本次获取的目标index
    targetEpisode = offsetIndex + offset + 1;
    log("info", `[system] [match] Applying offset "${offsets[seasonKey]}" for S${season}E${episode} -> ${targetEpisode}`);
  }
  return targetEpisode;
}

// 候选季号：取标题及别名中首个可识别的季号，均无法识别时按第 1 季处理
export function resolveCandidateSeason(anime) {
  const titles = [anime.animeTitle];
  if (anime.aliases && Array.isArray(anime.aliases)) titles.push(...anime.aliases);

  for (const candTitle of titles) {
    if (!candTitle) continue;
    const s = extractSeasonNumberFromAnimeTitle(candTitle).season;
    if (s !== null) return s;
  }
  return 1;
}

function inferSeasonOffset(ranges) {
  const relative = ranges.filter(range => range.seasonScoped || range.first === 1);
  const relativeEnd = relative.reduce((last, range) => Math.max(last, range.last), 0);
  const offsets = new Set();
  for (const range of ranges) {
    const count = range.numbers.size;
    if (range.seasonScoped || range.first <= 1 || count < 2 || count < relativeEnd || range.unnumbered || range.last - range.first + 1 !== count) continue;
    const mirror = relative.some(other => !other.unnumbered && other.last === count && other.numbers.size === count);
    if (mirror || range.first > count) offsets.add(range.first - 1);
  }
  return offsets.size === 1 ? [...offsets][0] : null;
}

function seasonScopedEpisodeNumber(title) {
  const match = stripEpisodePlatform(title).match(/(?:(?<![a-z])s(?:eason)?\s*\d+|第\s*[\d零一二三四五六七八九十百两]+\s*季)[\s._-]*(?:ep?\s*(\d+)|第\s*(\d+)\s*[集话回])/i);
  return match ? Number(match[1] ?? match[2]) : null;
}

function indexSeasonEpisodes(variants, knownOffset) {
  const byNumber = new Map();
  const groupsByAnime = new Map();
  const ranges = [];
  let length = 0;
  const catalogs = variants.map(({ anime, episodes, contextOnly }) => {
    const bySource = new Map();
    const tracks = episodes.map(episode => {
      const title = episode.episodeTitle ?? episode.title ?? '';
      const source = extractEpisodeTitle(title) || animePlatform(anime);
      const number = seasonScopedEpisodeNumber(title);
      const seasonScoped = number !== null;
      const key = `${seasonScoped}:${source}`;
      if (!bySource.has(key)) {
        const range = { first: Infinity, last: 0, numbers: new Set(), unnumbered: false, seasonScoped };
        bySource.set(key, range);
        ranges.push(range);
      }
      return { source, range: bySource.get(key), number };
    });
    const groups = groupEpisodeAlternatives(episodes, false, (_, index) => tracks[index].number);
    for (const { explicit, number, indices } of groups) {
      for (const index of indices) {
        const { range } = tracks[index];
        if (explicit) {
          range.first = Math.min(range.first, number);
          range.last = Math.max(range.last, number);
          range.numbers.add(number);
        } else range.unnumbered = true;
      }
    }
    return { anime, episodes, groups, tracks, contextOnly };
  });
  const offset = knownOffset === undefined ? inferSeasonOffset(ranges) : knownOffset;
  for (const { anime, episodes, groups, tracks, contextOnly } of catalogs) {
    const relativeGroups = new Map();
    for (const { explicit, number, indices } of groups) {
      for (const index of indices) {
        const { source, range } = tracks[index];
        const relativeNumber = explicit && !range.seasonScoped && offset !== null && range.first > offset ? number - offset : number;
        length = Math.max(length, relativeNumber);
        if (contextOnly) continue;
        const key = `${relativeNumber}:${explicit}`;
        if (!relativeGroups.has(key)) relativeGroups.set(key, { number: relativeNumber, explicit, indices: [] });
        relativeGroups.get(key).indices.push(index);
        if (!byNumber.has(relativeNumber)) byNumber.set(relativeNumber, []);
        byNumber.get(relativeNumber).push({ anime, episode: episodes[index], source, explicit });
      }
    }
    if (!contextOnly) groupsByAnime.set(anime, [...relativeGroups.values()]);
  }
  return { byNumber, groupsByAnime, length, offset };
}

function matchSpilloverVariants(candidates, platforms) {
  for (const exactOnly of [true, false]) {
    for (const platform of platforms) {
      let best = null;
      let bestScore = 0;
      for (const { anime, episode, source, explicit } of candidates) {
        if (exactOnly && !explicit) continue;
        const score = platform ? getPlatformMatchScore(source, platform) : 1;
        if (score > bestScore) {
          best = { resAnime: anime, resEpisode: episode };
          bestScore = score;
        }
      }
      if (best) return best;
    }
  }
  return null;
}

// 新编集版与总集篇按整部作品重新编排集号，其集数不能作为该季的标准容量
const RECAP_ANIME_TITLE_PATTERN = /新编集版|新編集版|总集篇|総集編|總集篇|合集|\brecap\b/i;

function buildSeasonIndexes(searchData, title, year, detailStore, matchesSeries) {
  const variants = [...matchingSeasonVariants(searchData, title, year, detailStore)];
  return indexSeriesSeasons(variants, searchData.tmdbSeasonBoundaries, matchesSeries, detailStore, year);
}

function indexSeriesSeasons(variants, boundaries, matchesSeries, detailStore, year) {
  const siblings = [];
  const lastUnbounded = variants.reduce((last, { season }) => season > last && !boundaries?.some(entry => entry.order === season) ? season : last, 1);
  if (matchesSeries && lastUnbounded > 1) {
    for (const anime of relatedAnimeDetails(variants.map(variant => variant.anime), detailStore)) {
      if (!anime.links?.length || anime.source === 'local' || isMovieMatchCandidate(anime) || !matchesSeries(anime) || !matchYear(anime, year)) continue;
      const season = resolveCandidateSeason(anime);
      if (season > lastUnbounded) continue;
      const episodes = filterEpisodesByTitle(anime.links);
      if (episodes.length) siblings.push({ anime, episodes, season, contextOnly: true });
    }
  }
  const variantsBySeason = new Map();
  for (const variant of [...variants, ...siblings]) {
    if (!variantsBySeason.has(variant.season)) variantsBySeason.set(variant.season, []);
    variantsBySeason.get(variant.season).push(variant);
  }
  const offsets = new Map([[1, 0]]);
  for (const boundary of boundaries || []) offsets.set(boundary.order, boundary.startEpisode - 1);
  const indexes = new Map();
  for (const season of [...variantsBySeason.keys()].sort((left, right) => left - right)) {
    const allCandidates = variantsBySeason.get(season);
    // 总集篇不参与集号索引；同季仅有总集篇候选时保留它们
    const regular = allCandidates.filter(variant => !(variant.recap ?? RECAP_ANIME_TITLE_PATTERN.test(variant.anime.animeTitle)));
    const candidates = regular.length ? regular : allCandidates;
    const index = indexSeasonEpisodes(candidates, offsets.get(season));
    if (index.groupsByAnime.size) indexes.set(season, index);
    if (index.offset !== null && !offsets.has(season + 1)) offsets.set(season + 1, index.offset + index.length);
  }
  return indexes;
}

function* matchingSeasonVariants(searchData, title, year, detailStore) {
  const normalizedTitle = normalizeTitleForMatch(title);

  for (const anime of searchData.animes) {
    // 本地列表仅代表已上传的集数，不能用它推算整季长度并跨季顺延。
    if (anime.source === 'local') continue;
    const candidateTitles = [anime.animeTitle];
    if (anime.aliases && Array.isArray(anime.aliases)) candidateTitles.push(...anime.aliases);

    let isBaseMatch = false;
    for (const candTitle of candidateTitles) {
      if (!candTitle) continue;
      if (normalizeTitleForMatch(candTitle).includes(normalizedTitle)) {
        if (!matchYear(anime, year)) continue;
        isBaseMatch = true;
        break;
      }
    }
    if (!isBaseMatch) continue;

    const sNum = resolveCandidateSeason(anime);

    const bangumiData = getBangumiDataForMatch(anime, detailStore);
    if (bangumiData?.success && bangumiData?.bangumi?.episodes) {
      const filteredTmpEpisodes = filterEpisodesByTitle(bangumiData.bangumi.episodes);
      if (filteredTmpEpisodes.length) yield { season: sNum, anime, episodes: filteredTmpEpisodes, recap: RECAP_ANIME_TITLE_PATTERN.test(anime.animeTitle) };
    }
  }
}

// 正片季条目内附带的 OVA/特番等附加集不参与季容量与顺延排位；整条目均为附加集时（如独立后续并入剧场版）原样保留
function trimSeasonCapacityEpisodes(episodes) {
  const numbered = episodes.filter(episode => extractEpisodeNumberFromTitle(episode.episodeTitle) !== null);
  return numbered.length ? numbered : episodes;
}

function findCrossSeasonEpisodeMap(searchData, title, year, season, episode, platform, detailStore, preference = null) {
  if (!hasSeasonEpisode(season, episode) || Number(season) === 0) return { resEpisode: null, resAnime: null };
  log("info", `[system] [spillover] 当前季集匹配策略失败 (S${season}E${episode})，正在进行跨季集数映射匹配...`);
  const seasonMap = new Map();
  const platforms = preference?.platforms;
  const seasonIndexes = platforms ? preference.seasonIndexes ?? buildSeasonIndexes(searchData, title, year, detailStore, preference.matchesSeries) : null;

  // 依据 TMDB 季边界推导「季号 -> 该季标准集数」, 使跨季顺延按剧集标准结构扣减而非依赖单源实际集数
  const boundaries = searchData.tmdbSeasonBoundaries;
  const seasonBoundaryCount = new Map();
  if (Array.isArray(boundaries) && boundaries.length >= 2) {
    for (let i = 0; i < boundaries.length; i++) {
      const cur = boundaries[i];
      const next = boundaries[i + 1];
      seasonBoundaryCount.set(cur.order, next ? next.startEpisode - cur.startEpisode : null);
    }
  }

  if (!platforms) {
    for (const { season: sNum, anime, episodes, recap } of matchingSeasonVariants(searchData, title, year, detailStore)) {
      const filteredEpisodes = trimSeasonCapacityEpisodes(filterSameEpisodeTitle(episodes, { preferredPlatform: platform }));
      if (filteredEpisodes.length > 0) {
        const existing = seasonMap.get(sNum);
        // 跨季合集与总集篇只在该季无正片候选时参与容量计算：有季边界时按超出标准集数识别，缺边界时按标题无季号且别名含多季识别
        const standardCount = seasonBoundaryCount.get(sNum);
        // 跨季合集：集号跨度超出本季标准容量（如第一季 24 集却收录到第 47 集）；绝对编号条目（如第二季 25~47）跨度仍在容量内
        // 末季或无季边界时按标题无季号且别名含多季识别；多源合并条目的别名汇总自各源，不参与该判定
        const episodeNumbers = filteredEpisodes.map(episode => extractEpisodeNumberFromTitle(episode.episodeTitle)).filter(number => number !== null);
        const episodeSpan = episodeNumbers.length ? Math.max(...episodeNumbers) - Math.min(...episodeNumbers) + 1 : null;
        const mergedAnime = Array.isArray(anime.mergedChildren) && anime.mergedChildren.length > 0;
        const aliasSeasons = new Set((anime.aliases || [])
          .map(alias => extractSeasonNumberFromAnimeTitle(alias).season).filter(season => season !== null));
        const oversized = standardCount > 0
          ? (episodeSpan !== null && episodeSpan > standardCount)
          : !mergedAnime && extractSeasonNumberFromAnimeTitle(anime.animeTitle).season === null && aliasSeasons.size > 1;
        const existingOversized = existing ? existing.oversized : null;
        const better = !existing
          || (existingOversized && !oversized)
          || (existingOversized === oversized && existing.recap && !recap)
          || (existingOversized === oversized && existing.recap === recap && filteredEpisodes.length > existing.episodes.length)
          // 同档同集数时按偏好平台匹配度择优，得分更高的条目优先
          || (existingOversized === oversized && existing.recap === recap && filteredEpisodes.length === existing.episodes.length
            && scoreAnimePlatform(anime, platform, null, false) > scoreAnimePlatform(existing.anime, platform, null, false));
        if (better) {
          seasonMap.set(sNum, { anime, episodes: filteredEpisodes, actualPlatform: animePlatform(anime), recap, oversized });
        }
      }
    }
  }

  let currentTargetEpisode = episode;
  let currentSeason = season;
  let bestRes = { anime: null, episode: null, score: 0 };
  // 顺延过程中每季的实际容量，供接口详情展示跨季路径
  const seasonTrail = [];

  while (seasonMap.has(currentSeason) || seasonIndexes?.has(currentSeason) || seasonBoundaryCount.has(currentSeason)) {
    const seasonData = seasonMap.get(currentSeason);
    const seasonIndex = seasonIndexes?.get(currentSeason);
    // 该季标准集数: 优先取 TMDB 边界推导值, 末季或边界缺失时回退至实际过滤后集数
    const boundaryCount = seasonBoundaryCount.get(currentSeason);

    // 中间季未拉取详情(已被 TMDB 边界跳过)时, 仅按其标准集数扣减以推进到目标季, 不参与实际集标题匹配
    if (!seasonData && !seasonIndex) {
      if (boundaryCount && boundaryCount > 0) {
        if (platforms && currentTargetEpisode <= boundaryCount) break;
        seasonTrail.push(`S${currentSeason}=${boundaryCount}`);
        currentTargetEpisode -= boundaryCount;
        currentSeason++;
        continue;
      }
      break;
    }

    if (seasonIndex) {
      const { byNumber, length } = seasonIndex;
      const seasonLength = boundaryCount > 0 ? boundaryCount : length;
      if (currentTargetEpisode <= seasonLength) {
        if (currentSeason > season && byNumber.has(currentTargetEpisode)) {
          const matched = matchSpilloverVariants(byNumber.get(currentTargetEpisode), platforms);
          if (matched) return { ...matched, seasonTrail: [...seasonTrail, `S${currentSeason}（命中）`] };
        }
        break;
      }
      seasonTrail.push(`S${currentSeason}=${seasonLength}`);
      currentTargetEpisode -= seasonLength;
      currentSeason++;
      continue;
    }

    const allEps = seasonData.episodes;
    const seasonEpisodeTotal = (boundaryCount && boundaryCount > 0) ? boundaryCount : allEps.length;

    let absoluteMatch = null;
    for (const ep of allEps) {
      const extNum = extractEpisodeNumberFromTitle(ep.episodeTitle);
      if (extNum === episode) { 
        absoluteMatch = ep;
        break;
      }
    }

    if (absoluteMatch) {
      if (platform && getPlatformMatchScore(extractEpisodeTitle(absoluteMatch.episodeTitle), platform) === 0) {
          currentSeason++;
          continue;
      }
      seasonTrail.push(`S${currentSeason}（命中）`);
      log("info", `[system] [spillover] 跨季溢出查找命中 (按绝对标题数字) -> 所在季：S${currentSeason} 集标题：${absoluteMatch.episodeTitle}`);
      bestRes = {
        anime: seasonData.anime,
        episode: absoluteMatch,
        score: platform ? getPlatformMatchScore(seasonData.actualPlatform, platform) : 1
      };
      break;
    }

    if (currentTargetEpisode > 0 && currentTargetEpisode <= allEps.length) {
      const targetEp = allEps[currentTargetEpisode - 1];
      if (targetEp) {
        if (platform && getPlatformMatchScore(extractEpisodeTitle(targetEp.episodeTitle), platform) === 0) {
          currentSeason++;
          continue;
        }
        seasonTrail.push(`S${currentSeason}（命中）`);
        log("info", `[system] [spillover] 跨季溢出查找命中 (按相对排位计算) -> 所在季：S${currentSeason} 集标题：${targetEp.episodeTitle}`);
        bestRes = {
          anime: seasonData.anime,
          episode: targetEp,
          score: platform ? getPlatformMatchScore(seasonData.actualPlatform, platform) : 1
        };
        break;
      }
    }

    // 目标集号超出实际集数但仍落在该季 TMDB 标准区间内: 真实集数偏短时返回该季最后一集, 避免无谓顺延至后续季
    if (currentTargetEpisode <= seasonEpisodeTotal) {
      const targetEp = allEps[allEps.length - 1];
      if (platform && getPlatformMatchScore(extractEpisodeTitle(targetEp.episodeTitle), platform) === 0) {
          currentSeason++;
          continue;
      }
      seasonTrail.push(`S${currentSeason}（命中）`);
      log("info", `[system] [spillover] 跨季溢出查找命中 (按相对排位计算) -> 所在季：S${currentSeason} 集标题：${targetEp.episodeTitle}`);
      bestRes = {
        anime: seasonData.anime,
        episode: targetEp,
        score: platform ? getPlatformMatchScore(seasonData.actualPlatform, platform) : 1
      };
      break;
    }

    seasonTrail.push(`S${currentSeason}=${seasonEpisodeTotal}`);
    log("info", `[system] [spillover] S${currentSeason} 顺延容量 ${seasonEpisodeTotal} 集，剩余目标集数为 ${currentTargetEpisode}，映射至 S${currentSeason + 1} 继续查找`);
    currentTargetEpisode -= seasonEpisodeTotal;
    currentSeason++;
  }

  return { resEpisode: bestRes.episode, resAnime: bestRes.anime, seasonTrail };
}

export async function matchAniAndEp(season, episode, year, searchData, title, req, platform, preferAnimeId, offsets, detailStore = null, hasTitlePreference = false, exactOnly = false) {
  // 定义最佳匹配结果容器
  let bestRes = {
    anime: null,
    episode: null,
    score: -9999 // 初始分数为极低值
  };
  // 记录每个候选的判定阶段，供接口详情说明最终选择
  const candidates = [];

  // 匹配·搜索与候选评分 阶段开始：本函数内的配置读取（如 REMEMBER_LAST_SELECT）归属到此
  markStepActive('匹配·搜索与候选评分');

  const normalizedTitle = normalizeTitleForMatch(title);
  const seasonCandidates = candidatesForRequestedSeason(searchData.animes, season);
  const hasMultiEpisodeCandidate = hasSeasonEpisode(season, episode) && seasonCandidates.some(candidate => {
    const candidateData = getBangumiDataForMatch(candidate, detailStore);
    return getMatchEpisodeCount(candidate, candidateData) > 1;
  });

  // 遍历所有搜索结果，寻找最佳匹配
  for (const anime of searchData.animes) {
    const candidateQueryTitle = anime.source === 'local'
      ? normalizeTitleForMatch(title.replace(/[（(]\s*(?:19|20)\d{2}\s*[）)]/g, '').trim())
      : normalizedTitle;

    let isMatch = false;
    let yearMismatch = false;

    // 构建待匹配的标题候选池 (主标题 + 所有别名)
    const candidateTitles = [anime.animeTitle];
    if (anime.aliases && Array.isArray(anime.aliases)) {
        candidateTitles.push(...anime.aliases);
    }

    // 1. 标题/年份/别名综合匹配检查
    for (const candTitle of candidateTitles) {
        if (!candTitle) continue;

        if (hasSeasonEpisode(season, episode)) {
            // 剧集模式
            if (normalizeTitleForMatch(candTitle).includes(candidateQueryTitle)) {
                // 年份匹配依然以原始 anime 为准，且年份匹配优先于季匹配
                if (!matchYear(anime, year)) {
                    yearMismatch = true;
                    log("info", `[system] [match] Year mismatch: anime year ${extractYear(anime.animeTitle)} vs query year ${year}`);
                    continue;
                }

                // 年份匹配通过后，再判断season
                const animeIsPrefer = 
                  globals.rememberLastSelect && 
                  preferAnimeId && 
                  (String(anime.bangumiId) === String(preferAnimeId) || 
                  String(anime.animeId) === String(preferAnimeId));

                // 构造一个虚拟的 anime 对象传入 matchSeason，这样当命中别名时，matchSeason 才能正确判断后缀
                const tempAnime = { ...anime, animeTitle: candTitle };
                
                const seasonOk = matchSeason(tempAnime, title, season);
                if (seasonOk || animeIsPrefer) {
                    isMatch = true;
                    break; // 别名命中跳出
                }
            }
        } else {
            // 电影模式
            const cleanTitle = candTitle.split("(")[0].trim();
            if (normalizeTitleForMatch(cleanTitle) === candidateQueryTitle) {
                // 年份匹配检查
                if (!matchYear(anime, year)) {
                    yearMismatch = true;
                    log("info", `[system] [match] Year mismatch: anime year ${extractYear(anime.animeTitle)} vs query year ${year}`);
                    continue;
                }
                isMatch = true;
                break; // 别名命中跳出
            }
        }
    }

    if (!isMatch) {
      const titleDetail = yearMismatch
        ? `标题匹配但年份不符：请求 ${year || '不限'}，候选 ${extractYear(anime.animeTitle) || '未知'}`
        : `标题与 ${candidateTitles.length} 个候选名称均未命中`;
      candidates.push({
        title: anime.animeTitle, source: anime.source,
        stage: yearMismatch ? '年份不符' : '标题未命中', detail: titleDetail,
      });
      continue;
    }

    // 2. 获取剧集详情 (无条件获取，确保数据完整性)
    const bangumiData = getBangumiDataForMatch(anime, detailStore);
    if (!bangumiData?.success || !bangumiData?.bangumi?.episodes) {
      candidates.push({ title: anime.animeTitle, source: anime.source, stage: '无分集' });
      continue;
    }

    // S01E01 不能仅凭“第 1 集”命中电影；只要搜索结果中存在多集候选，
    // 单集候选就不参与本轮季集匹配。这样不受平台顺序影响。
    if (hasMultiEpisodeCandidate && isSingleEpisodeMatchCandidate(anime, bangumiData) && (!exactOnly || isMovieMatchCandidate(anime))) {
      log('info', `[system] [match] Skip single-episode candidate for S${season}E${episode}: ${anime.animeTitle}`);
      candidates.push({ title: anime.animeTitle, source: anime.source, stage: '单集候选跳过' });
      continue;
    }
    
    // 输出匹配分数及原始数据日志
    log("info", "[system] [match] 判断剧集", `Anime: ${anime.animeTitle}`);
    log("info", "[system] [match]", bangumiData);

    let matchedEpisode = null;

    // 判定当前循环的 anime 是否为用户手动指定的优选偏好
    const isPreferredAnime = globals.rememberLastSelect && preferAnimeId != null && 
        (String(anime.bangumiId) === String(preferAnimeId) || String(anime.animeId) === String(preferAnimeId));

    if (hasSeasonEpisode(season, episode)) {
        // 剧集模式逻辑
        const filteredTmpEpisodes = filterEpisodesByTitle(bangumiData.bangumi.episodes);
        const options = { preferredPlatform: platform, sourceFallback: hasTitlePreference ? animePlatform(anime) : null, ordinalOnly: hasTitlePreference, exactOnly, groups: searchData.seasonGroups?.get(anime) };
        const filteredEpisodes = filterSameEpisodeTitle(filteredTmpEpisodes, options);
        
        log("info", "[system] [match] 过滤后的集标题", filteredEpisodes.map(episode => episode.episodeTitle));

        let targetEpisode = episode;
        if (offsets && offsets[String(season)] !== undefined) {
          targetEpisode = computeTargetEpisode(offsets, season, episode, filteredEpisodes, targetEpisode);
        }

        // 匹配集数
        matchedEpisode = findEpisodeByNumber(filteredEpisodes, episode, targetEpisode, platform, options);

        if (!matchedEpisode && !hasTitlePreference && platform && !scoreAnimePlatform(anime, platform, null, false)) {
            matchedEpisode = findEpisodeByNumber(filteredEpisodes, episode, targetEpisode, null, options);
        }

        // 如果当前是用户的优选偏好，但由于平台配置限制导致未命中目标平台，则放宽条件无视平台限制提取集数
        if (!matchedEpisode && isPreferredAnime) {
            log("info", `[system] [match] 优选剧集未命中目标平台 ${platform}，放宽条件提取集数`);
            matchedEpisode = findEpisodeByNumber(filteredEpisodes, episode, targetEpisode, null, options);
        }
    } else {
        // 电影模式逻辑
        const episodes = bangumiData.bangumi.episodes;
        matchedEpisode = selectMovieEpisode(episodes, anime, platform, hasTitlePreference);
        if (!matchedEpisode && isPreferredAnime && episodes.length) {
            log("info", `[system] [match] 优选电影未命中目标平台 ${platform}，放宽条件提取资源`);
            matchedEpisode = episodes[0];
        } else if (!matchedEpisode && platform && episodes.length) {
            // 候选存在但资源挂在其他平台，当前偏好组不可用
            candidates.push({ title: anime.animeTitle, source: anime.source, stage: '资源平台不匹配偏好组', detail: platform });
        }
    }

    if (!matchedEpisode) {
        // 候选通过标题校验但集数未对上：可能是季集号在候选中不存在，或资源平台与偏好组不符
        // 平台不匹配的候选已在电影分支记录，这里只补集数对不上的情况
        if (!candidates.some(item => item.title === anime.animeTitle && item.stage !== '参与评分')) {
          candidates.push({ title: anime.animeTitle, source: anime.source, stage: '无匹配集数', detail: platform ? `偏好组 ${platform}` : '' });
        }
    }

    // 3. 匹配结果处理与评分比较
    if (matchedEpisode) {
        // 计算当前匹配的得分
        const platformScore = platform ? scoreAnimePlatform(anime, platform, extractEpisodeTitle(matchedEpisode.episodeTitle), hasTitlePreference) : 1;
        let currentScore = platformScore;

        // 赋予手动指定偏好最高分数权重，确保其在多源匹配中具有绝对优先级
        if (isPreferredAnime) {
            currentScore += 9999;
        }

        // 比较并更新最佳结果。带季集时多集候选优先；单集候选仅作为兜底。
        const isSingleEpisodeCandidate = hasSeasonEpisode(season, episode) && isSingleEpisodeMatchCandidate(anime, bangumiData);
        if (isSingleEpisodeCandidate) {
            currentScore -= 100;
        } else if (hasSeasonEpisode(season, episode)) {
            currentScore += 100;
        }
        const detail = [
          platform ? `平台 ${platform} 计分 ${platformScore}` : '无平台偏好 +1',
          isPreferredAnime ? '手动优选 +9999' : null,
          isSingleEpisodeCandidate ? '单集兜底 -100' : (hasSeasonEpisode(season, episode) ? '多集 +100' : null),
          `合计 ${currentScore}`,
        ].filter(Boolean).join('、');
        candidates.push({
          title: anime.animeTitle,
          animeId: anime.animeId,
          source: anime.source,
          episodeTitle: matchedEpisode.episodeTitle,
          score: currentScore,
          stage: '参与评分',
          detail,
        });

        // 逻辑：如果有更好的分数，或者之前没有匹配到任何结果，则更新
        if (currentScore > bestRes.score) {
             bestRes = {
                anime: anime,
                episode: matchedEpisode,
                score: currentScore
            };
        }

        // 已命中最高优先级的手动优选，或不存在平台偏好且无待匹配的优选条目时立刻跳出查找
        if (isPreferredAnime || (!platform && !preferAnimeId && !isSingleEpisodeCandidate)) {
          break;
        }
        
        // 如果指定了平台偏好，则继续循环查找是否有得分更高的源（最小杂质匹配）
    }
  }

  //  跨季集数顺延映射匹配逻辑
  if (!hasTitlePreference && !bestRes.episode && hasSeasonEpisode(season, episode)) {
    const spilloverRes = findCrossSeasonEpisodeMap(searchData, title, year, season, episode, platform, detailStore);
    if (spilloverRes.resEpisode) {
      const spilloverScore = platform ? scoreAnimePlatform(spilloverRes.resAnime, platform, extractEpisodeTitle(spilloverRes.resEpisode.episodeTitle), hasTitlePreference) : 1;
      bestRes = {
        episode: spilloverRes.resEpisode,
        anime: spilloverRes.resAnime,
        score: spilloverScore,
        matchOrigin: 'spillover',
        seasonTrail: spilloverRes.seasonTrail
      };
      candidates.push({
        title: spilloverRes.resAnime?.animeTitle || title,
        animeId: spilloverRes.resAnime?.animeId,
        source: spilloverRes.resAnime?.source,
        episodeTitle: spilloverRes.resEpisode.episodeTitle,
        score: spilloverScore,
        stage: '跨季顺延命中',
        detail: `第 ${season} 季第 ${episode} 集顺延到候选剧集`,
      });
    }
  }

  // 指定平台偏好时仅当最佳结果真实命中该平台（得分 > 0）才视为有效匹配，否则视作该平台无可用源交由上层按 PLATFORM_ORDER 顺延到下一平台或回退默认匹配，避免首个命中标题但平台得分 0 的番剧被误判为该平台匹配而阻断后续平台递进
  if (platform && bestRes.score <= 0) {
    return { resEpisode: null, resAnime: null, candidates, seasonTrail: bestRes.seasonTrail };
  }

  return { resEpisode: bestRes.episode, resAnime: bestRes.anime, candidates, matchOrigin: bestRes.matchOrigin || 'direct', seasonTrail: bestRes.seasonTrail };
}

export async function fallbackMatchAniAndEp(searchData, req, season, episode, year, title, resEpisode, resAnime, offsets, detailStore = null, preference = null) {
  // 兜底先尝试季号与目标季一致的候选，全部落空后再退回不限季的取值逻辑，避免直接取到其它季的同集号
  const sameSeasonAnimes = [];
  const restAnimes = [];
  const seasonCandidates = candidatesForRequestedSeason(searchData.animes, season);
  for (const anime of seasonCandidates) {
    if (hasSeasonValue(season) && resolveCandidateSeason(anime) === Number(season)) {
      sameSeasonAnimes.push(anime);
    } else {
      restAnimes.push(anime);
    }
  }

  for (const anime of [...sameSeasonAnimes, ...restAnimes]) {
    // 年份匹配优先（如果提供了年份）
    if (year && !matchYear(anime, year)) {
      log("info", `[system] [match] Fallback: Year mismatch: anime year ${extractYear(anime.animeTitle)} vs query year ${year}`);
      continue;
    }
    if (hasSeasonValue(season) && Number(season) === 0) {
      const candidateTitles = [anime.animeTitle, ...(anime.aliases || [])];
      const matchesSpecialTitle = candidateTitles.some(candidateTitle => candidateTitle
        && matchSeason({ ...anime, animeTitle: candidateTitle }, title, season));
      if (!matchesSpecialTitle) continue;
    }
    
    const bangumiData = getBangumiDataForMatch(anime, detailStore);
    if (!bangumiData?.success || !bangumiData?.bangumi?.episodes) {
      continue;
    }
    log("info", "[system] [match]", bangumiData);
    if (hasSeasonEpisode(season, episode)) {
      // 过滤集标题正则条件的 episode
      const filteredTmpEpisodes = filterEpisodesByTitle(bangumiData.bangumi.episodes);

      // 过滤集标题一致的 episode，且保留首次出现的集标题的 episode
      const options = { ordinalOnly: Boolean(preference), groups: searchData.seasonGroups?.get(anime) };
      const filteredEpisodes = filterSameEpisodeTitle(filteredTmpEpisodes, options);

      log("info", "[system] [LogVar-API] 过滤后的集标题", filteredEpisodes.map(episode => episode.episodeTitle));

      let targetEpisode = episode;
      if (offsets && offsets[String(season)] !== undefined) {
        targetEpisode = computeTargetEpisode(offsets, season, episode, filteredEpisodes, targetEpisode);
      }

      // 使用新的集数匹配策略
      const matchedEpisode = findEpisodeByNumber(filteredEpisodes, episode, targetEpisode, null, options);
      if (matchedEpisode) {
        resEpisode = matchedEpisode;
        resAnime = anime;
        break;
      }
    } else {
      if (bangumiData.bangumi.episodes.length > 0) {
        resEpisode = bangumiData.bangumi.episodes[0];
        resAnime = anime;
        break;
      }
    }
  }

  // 跨季兜底溢出查找逻辑
  let isSpillover = false;
  let seasonTrail;
  if (!resEpisode && hasSeasonEpisode(season, episode)) {
    const spilloverRes = findCrossSeasonEpisodeMap(preference?.seriesData || searchData, title, year, season, episode, null, detailStore, preference);
    if (spilloverRes.resEpisode) {
      resEpisode = spilloverRes.resEpisode;
      resAnime = spilloverRes.resAnime;
      isSpillover = true;
      seasonTrail = spilloverRes.seasonTrail;
    }
  }

  return {resEpisode, resAnime, isSpillover, seasonTrail};
}

/**
 * 解析单个链接，返回源标识符和用于弹幕获取的 realId
 * @param {string} url
 * @returns {{source: string, realId: string}}
 */
function resolveSourceAndRealId(url) {
  if (String(url).startsWith('5dm:')) {
    return { source: '5dm', realId: url };
  }
  // Animeko: bgm.tv/bangumi.tv/chii.in/bangumi.lol/ep/xxx → animeko:xxx(@offset)
  const bgmMatch = url.match(/(?:bgm\.tv|bangumi\.tv|bangumi\.lol|chii\.in)\/ep\/(\d+)/);
  if (bgmMatch) {
    const { offset, percent } = stripLinkOffset(url);
    return { source: 'animeko', realId: bgmMatch[1] + (offset !== 0 ? `@${offset}${percent ? '%' : ''}` : '') };
  }
  // Bahamut: ani.gamer.com.tw/animeVideo.php?sn=xxx → bahamut:xxx(@offset)
  const bahaMatch = url.match(/ani\.gamer\.com\.tw\/animeVideo\.php\?sn=(\d+)/);
  if (bahaMatch) {
    const { offset, percent } = stripLinkOffset(url);
    return { source: 'bahamut', realId: bahaMatch[1] + (offset !== 0 ? `@${offset}${percent ? '%' : ''}` : '') };
  }
  // 其他平台：直接传递完整 URL
  const source = detectPlatformFromUrl(url);
  return { source, realId: url };
}

/**
 * 根据 URL 域名返回源标识符
 * @param {string} url
 * @returns {string}
 */
function detectPlatformFromUrl(url) {
  if (String(url).startsWith('hongguo:') || isHongguoPlayerUrl(url)) return 'hongguo';
  if (String(url).startsWith('jcy:')) return 'jcy';
  if (url.includes('.qq.com')) return 'tencent';
  if (url.includes('.iqiyi.com')) return 'iqiyi';
  if (url.includes('.mgtv.com')) return 'imgo';
  if (url.includes('.youku.com')) return 'youku';
  if (url.includes('.bilibili.com') || url.includes('b23.tv')) return 'bilibili';
  if (url.includes('.miguvideo.com')) return 'migu';
  if (url.includes('.sohu.com')) return 'sohu';
  if (url.includes('.le.com')) return 'leshi';
  if (url.includes('.douyin.com') || url.includes('.ixigua.com')) return 'xigua';
  if (url.includes('.mddcloud.com.cn')) return 'maiduidui';
  if (url.includes('.yfsp.tv')) return 'aiyifan';
  if (url.includes('5dm.dev')) return '5dm';
  return 'unknown';
}

function cleanSeriesFileTitle(title, year) {
  const withoutSeparator = title.replace(/\s+-\s*$/, '').trim();
  const yearSuffix = withoutSeparator.match(/(?:\((19\d{2}|20\d{2})\)|（(19\d{2}|20\d{2})）)$/);
  if (!yearSuffix || Number(yearSuffix[1] || yearSuffix[2]) !== year) return withoutSeparator || title;
  const base = withoutSeparator.slice(0, yearSuffix.index).trim();
  if (/[（(](?:19|20)\d{2}[)）]/.test(base)) return withoutSeparator || title;
  return base || title;
}

export async function extractTitleSeasonEpisode(cleanFileName) {
  // Emby 可能传入完整路径；自动匹配只处理最后一级真实文件名。
  const fileName = String(cleanFileName || '').split(/[\\/]/).pop().trim();
  const regex = /^(.+?)(?:[.\s_]+|(?<=\S)-|(?<=[)）]))S(\d+)E(\d+)/i;
  const match = fileName.match(regex);

  let title, season, episode, year;

  if (match) {
    // 匹配到 S##E## 格式
    title = match[1].trim();
    season = parseInt(match[2], 10);
    episode = parseInt(match[3], 10);

    // ============ 提取年份 =============
    // 从文件名中提取年份（支持多种格式：.2009、.2024、(2009)、(2024) 等）
    const yearMatch = fileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch) {
      year = parseInt(yearMatch[1], 10);
    }

    // ============ 新标题提取逻辑（重点）============
    // 目标：
    // 1. 优先保留最干净、最像剧名的那一段（通常是开头）
    // 2. 支持：纯中文、纯英文、中英混排、带年份的、中文+单个字母（如亲爱的X）
    // 3. 自动去掉后面的年份、技术参数等垃圾

    // 情况1：开头是中文（最常见的中文字幕组文件名）
    const chineseStart = title.match(/^[\u4e00-\u9fa5·]+[^.\r\n]*/); // 允许中文后面紧跟非.符号，如 亲爱的X、宇宙Marry Me?
    if (chineseStart) {
      title = chineseStart[0];
    }
    // 情况2：开头是英文（欧美剧常见，如 Blood.River）
    else if (/^[A-Za-z0-9]/.test(title)) {
      // 从开头一直取到第一个明显的技术字段或年份之前
      const engMatch = title.match(/^([A-Za-z0-9.&\s]+?)(?=\.\d{4}|$)/);
      if (engMatch) {
        title = engMatch[1].trim().replace(/[._]/g, ' '); // Blood.River → Blood River（也可以保留.看你喜好）
        // 如果你想保留原样点号，就去掉上面这行 replace
      }
    }
    // 情况3：中文+英文混排（如 爱情公寓.ipartment.2009）
    else {
      // 先尝试取到第一个年份或分辨率之前的所有内容，再优先保留中文开头部分
      const beforeYear = title.split(/\.(?:19|20)\d{2}|2160p|1080p|720p|H265|iPhone/)[0];
      const chineseInMixed = beforeYear.match(/^[\u4e00-\u9fa5·]+/);
      title = chineseInMixed ? chineseInMixed[0] : beforeYear.trim();
    }

    // 最后再保险清理一次常见的年份尾巴（防止漏网）
    title = title.replace(/\.\d{4}$/i, '').trim();
  } else {
    // 没有 S##E## 格式，尝试提取第一个片段作为标题
    // 匹配第一个中文/英文标题部分（在年份、分辨率等技术信息之前）
    const titleRegex = /^([^.\s]+(?:[.\s][^.\s]+)*?)(?:[.\s](?:\d{4}|(?:19|20)\d{2}|\d{3,4}p|S\d+|E\d+|WEB|BluRay|Blu-ray|HDTV|DVDRip|BDRip|x264|x265|H\.?264|H\.?265|AAC|AC3|DDP|TrueHD|DTS|10bit|HDR|60FPS))/i;
    const titleMatch = fileName.match(titleRegex);

    title = titleMatch ? titleMatch[1].replace(/[._]/g, ' ').trim() : fileName;
    season = null;
    episode = null;
    
    // 从文件名中提取年份
    const yearMatch = fileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch) {
      year = parseInt(yearMatch[1], 10);
    }
  }

  let legacyRequestTitle;
  if (match) {
    const cleanedTitle = cleanSeriesFileTitle(title, year);
    if (cleanedTitle !== title) {
      legacyRequestTitle = title;
      title = cleanedTitle;
    }
  }
  const requestTitle = title;
  // 外语标题转换中文：记录转换前后的标题与生效的开关，便于接口详情定位转换结果
  if (globals.titleToChinese) {
    const originalTitle = title;
    // 如果title中包含.，则用空格替换
    const queryTitle = legacyRequestTitle ? title : title.replace('.', ' ');
    title = await getTMDBChineseTitle(queryTitle, season, episode);
    recordConfigEffect('TITLE_TO_CHINESE', {
      label: '外语标题转中文',
      before: { title: originalTitle, queryTitle },
      after: { title },
      hit: title !== originalTitle,
    });
  }

  log("info", "[system] [match] Parsed title, season, episode, year", {title, season, episode, year});
  return {title, requestTitle, season, episode, year, ...(legacyRequestTitle && { legacyRequestTitle })};
}

export function buildSearchAnimeUrl(baseUrl, keyword, season, episode) {
  const searchUrl = new URL(baseUrl);
  const apiPrefix = searchUrl.pathname.replace(/\/(?:match|search\/episodes)$/, '');
  searchUrl.pathname = `${apiPrefix}/search/anime`;
  searchUrl.search = '';
  searchUrl.searchParams.set('keyword', keyword || '');
  if (season !== undefined && season !== null) {
    searchUrl.searchParams.set('season', String(season));
  }
  if (episode !== undefined && episode !== null) {
    searchUrl.searchParams.set('episode', String(episode));
  }
  return searchUrl;
}

async function selectAnimeMatch({ season, episode, year, searchData, title, req, dynamicPlatformOrder, preferAnimeId, offsets, detailStore, preference }) {
  const hasTitlePreference = Boolean(preference);
  const seasonCandidates = candidatesForRequestedSeason(searchData.animes, season);
  let directData = seasonCandidates === searchData.animes
    ? searchData : { ...searchData, animes: seasonCandidates };
  let seasonIndexes;
  if (preference && hasSeasonEpisode(season, episode)) {
    const hasLaterSeason = season > 1 && searchData.animes.some(anime => resolveCandidateSeason(anime) > 1);
    if (hasLaterSeason) seasonIndexes = buildSeasonIndexes(searchData, title, year, detailStore, preference.matchesSeries);
    directData = {
      ...directData,
      animes: seasonCandidates.filter(anime => preference.matches(anime) && (!hasLaterSeason || resolveCandidateSeason(anime) === season))
    };
    directData.seasonGroups = seasonIndexes?.get(season)?.groupsByAnime;
  }
  const aiMatchResult = await matchAniAndEpByAi(
    season, episode, year, directData, title, req, dynamicPlatformOrder, preferAnimeId, detailStore, hasTitlePreference
  );
  if (aiMatchResult.resAnime && aiMatchResult.resEpisode) {
    // AI 直接给出结果，没有逐平台评分
    return { resAnime: aiMatchResult.resAnime, resEpisode: aiMatchResult.resEpisode, spilloverMatched: false, platformAttempts: [], matchOrigin: 'ai' };
  }

  const platformAttempts = [];
  for (const exactOnly of (preference && hasSeasonEpisode(season, episode) ? [true, false] : [false])) {
    for (const platform of dynamicPlatformOrder) {
      const matched = await matchAniAndEp(
        season, episode, year, directData, title, req, platform, preferAnimeId, offsets, detailStore, hasTitlePreference, exactOnly
      );
      platformAttempts.push({
        platform: platform || '默认',
        selected: Boolean(matched.resAnime),
        candidates: matched.candidates || [],
      });
      if (matched.resAnime) {
        log("info", `[system] [match] Found match with platform: ${platform || 'default'}`);
        return { ...matched, spilloverMatched: false, platformAttempts, matchOrigin: matched.matchOrigin || 'direct' };
      }
    }
  }

  const { resAnime, resEpisode, isSpillover, seasonTrail } = await fallbackMatchAniAndEp(
    directData, req, season, episode, year, title, null, null, offsets, detailStore,
    preference && { seriesData: searchData, platforms: dynamicPlatformOrder, seasonIndexes, matchesSeries: preference.matchesSeries }
  );
  return { resAnime, resEpisode, spilloverMatched: isSpillover, platformAttempts, matchOrigin: isSpillover ? 'spillover' : 'fallback', seasonTrail };
}

function stripMatchReleaseYear(title, year) {
  return String(title || '').trim().replace(/[\s._-]+$/, '')
    .replace(new RegExp(`(?:[（(]\\s*${year}\\s*[)）]|[.\\s]${year})$`), '').trim();
}

const COMPATIBILITY_SEASON_PATTERN = /第\s*([0-9零一二三四五六七八九十百千壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]+)\s*[季期部]|(?<![a-z0-9])(?:s(?:eason)?|part)\s*(\d+)(?=$|[^a-z0-9]|e(?:p(?:isode)?)?\s*\d)|(?<![a-z0-9])(\d+)(?:st|nd|rd|th)\s*season(?![a-z0-9])|([\u2160-\u217B])/gi;
const COMPATIBILITY_EPISODE_SEASON_PATTERN = new RegExp(COMPATIBILITY_SEASON_PATTERN.source.replace('[季期部]', '季'), 'gi');
const COMPATIBILITY_EXCLUDED_SERIES_PATTERN = /(?<![A-Za-z])(?:movie|film|ova|oad|spin[- ]?off)(?![A-Za-z])|剧场版|劇場版|电影|電影|特别篇|特別篇|特别版|特別版|外传|外傳|番外/i;

function compatibilitySeasonNumber(chinese, numeric, ordinal, roman) {
  if (roman) {
    const code = roman.codePointAt(0);
    return code - (code >= 0x2170 ? 0x2170 : 0x2160) + 1;
  }
  return convertChineseNumber((chinese || numeric || ordinal).replace(/贰/g, '貳').replace(/叁/g, '參').replace(/陆/g, '陸'));
}

function extractCompatibilityEpisodeNumber(title) {
  const clean = stripEpisodePlatform(title ?? '').replace(COMPATIBILITY_EPISODE_SEASON_PATTERN, ' ');
  const explicit = clean.match(/(?<![a-z])(?:episode|ep|e)\s*([0-9]+)/i) || clean.match(/第\s*([0-9]+)\s*[集话回期]/);
  return explicit ? Number(explicit[1]) : extractEpisodeNumberFromTitle(clean, true);
}

function matchesCompatibilityEpisodeSeason(title, season) {
  const clean = stripEpisodePlatform(title ?? '');
  for (const match of clean.matchAll(COMPATIBILITY_EPISODE_SEASON_PATTERN)) {
    if (compatibilitySeasonNumber(...match.slice(1, 5)) !== season) return false;
  }
  return true;
}

function countCompatibilityEpisodes(episodes) {
  const seenTitles = new Set();
  const seenNumbers = new Set();
  let count = 0;
  for (const episode of episodes) {
    const title = episode.episodeTitle ?? episode.title ?? '';
    if (seenTitles.has(title)) continue;
    seenTitles.add(title);
    const number = extractEpisodeNumberFromTitle(title);
    if (number === null) {
      count++;
      continue;
    }
    if (!seenNumbers.has(number)) {
      seenNumbers.add(number);
      count++;
    }
  }
  return count;
}

function matchesYearCompatibilityTitle(anime, queryKey, season, year, allowImplicitFirst = false) {
  const seasons = new Set();
  let hasMatchingTitle = false;
  const aliases = Array.isArray(anime.aliases) ? anime.aliases : [];
  for (const name of [anime.animeTitle, ...aliases]) {
    const raw = String(name || '');
    const displayType = raw.match(/【([^】]*)】\s*from\s+[^【】]+$/i)?.[1];
    if (displayType && COMPATIBILITY_EXCLUDED_SERIES_PATTERN.test(displayType)) return false;
    const clean = stripMatchReleaseYear(raw.replace(/【[^】]*】\s*from\s+[^【】]+$/i, ''), year);
    const key = normalizeTitleForMatch(clean).toLowerCase();
    if (!key) continue;
    let hasExplicitSeason = false;
    const base = clean.replace(COMPATIBILITY_SEASON_PATTERN, (_marker, chinese, numeric, ordinal, roman) => {
      hasExplicitSeason = true;
      seasons.add(compatibilitySeasonNumber(chinese, numeric, ordinal, roman));
      return '';
    });
    let baseKey = normalizeTitleForMatch(base).toLowerCase();
    if (!hasExplicitSeason && key !== queryKey) {
      const suffix = baseKey.match(/(?<!\d)(\d{1,2})$|([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+)$/);
      if (suffix && baseKey.slice(0, suffix.index) === queryKey) {
        const suffixSeason = convertChineseNumber(suffix[0]);
        if (suffixSeason > 0) {
          seasons.add(suffixSeason);
          baseKey = queryKey;
        }
      }
    }
    if (baseKey !== queryKey && COMPATIBILITY_EXCLUDED_SERIES_PATTERN.test(base)) return false;
    if (key === queryKey || baseKey === queryKey) hasMatchingTitle = true;
  }
  return hasMatchingTitle && ((seasons.size === 1 && seasons.has(season))
    || (allowImplicitFirst && season === 1 && seasons.size === 0));
}

export function validateFavoriteRefresh(entry, results, details, requestedSeason = null, requestedEpisode = null) {
  const identity = entry.fileIdentity;
  if (!identity) return results;
  const queryKey = normalizeTitleForMatch(identity.title).toLowerCase();
  const knownVersions = new Map();
  for (const anime of entry.results || []) {
    const season = resolveCandidateSeason(anime);
    const year = extractYear(anime.animeTitle);
    if (!year || (identity.season != null && identity.season !== season)
        || !matchesYearCompatibilityTitle(anime, queryKey, season, year, true)) continue;
    if (!knownVersions.has(season)) knownVersions.set(season, new Set());
    knownVersions.get(season).add(year);
  }
  const accepted = [];
  for (const [season, previousYears] of knownVersions) {
    const candidates = results.filter(anime => {
      const year = extractYear(anime.animeTitle);
      if (!year || isMovieMatchCandidate(anime)
          || COMPATIBILITY_EXCLUDED_SERIES_PATTERN.test(`${anime.type || ''} ${anime.typeDescription || ''}`)
          || !matchesYearCompatibilityTitle(anime, queryKey, season, year, true)) return false;
      if (year !== identity.year && !(season > 1 && year > identity.year)) return false;
      const data = getBangumiDataForMatch(anime, details);
      const episodes = filterEpisodesByTitle(data?.bangumi?.episodes || []).filter(candidate =>
        matchesCompatibilityEpisodeSeason(candidate.episodeTitle ?? candidate.title ?? '', season));
      if (!episodes.length) return false;
      if (season === requestedSeason && requestedEpisode > 0) {
        return resolveCompatibilityTargetEpisodes(episodes, requestedEpisode).length > 0;
      }
      return year === identity.year || episodes.some(candidate => extractCompatibilityEpisodeNumber(candidate.episodeTitle) !== null);
    });
    const exactYear = candidates.filter(anime => extractYear(anime.animeTitle) === identity.year);
    const qualified = exactYear.length ? exactYear : candidates;
    const years = new Set(qualified.map(anime => extractYear(anime.animeTitle)));
    if (years.size !== 1 || !previousYears.has([...years][0])) return [];
    accepted.push(...qualified);
  }
  const allowed = new Set(accepted);
  return results.filter(anime => allowed.has(anime));
}

function resolveCompatibilityTargetEpisodes(episodes, episode) {
  const numberedEpisodes = [];
  const numbers = [];
  for (const candidateEpisode of episodes) {
    const number = extractCompatibilityEpisodeNumber(candidateEpisode.episodeTitle ?? candidateEpisode.title ?? '');
    if (number === null) continue;
    numberedEpisodes.push(candidateEpisode);
    numbers.push(number);
  }
  const groups = groupEpisodeAlternatives(numberedEpisodes, false, (_candidateEpisode, index) => numbers[index]);
  return groups
    .filter(group => group.number === episode && group.explicit)
    .flatMap(group => group.indices.map(index => ({
      episode: numberedEpisodes[index],
      platform: extractEpisodeTitle(numberedEpisodes[index].episodeTitle ?? numberedEpisodes[index].title ?? '')
    })));
}

function selectCompatibilityEpisode(targetVariants, platform, sourceFallback, isPreferred) {
  if (!platform) return targetVariants[0]?.episode || null;
  const ranked = targetVariants.map(variant => ({
    ...variant,
    score: getPlatformMatchScore(variant.platform || sourceFallback, platform)
  })).sort((left, right) => right.score - left.score);
  return ranked[0]?.score > 0 ? ranked[0].episode : (isPreferred ? targetVariants[0]?.episode || null : null);
}

function isSingleCompatibilityCandidate(anime, episodeCount) {
  if (anime?.source === 'local') return false;
  return Math.max(Number(anime?.episodeCount) || 0, episodeCount) <= 1;
}

function matchSeriesPremiereYear({ animes, title, season, episode, year, dynamicPlatformOrder, preferAnimeId, detailStore, preference }) {
  markStepActive('匹配·首播年份兼容');
  const startedAt = Date.now();
  const queryKey = normalizeTitleForMatch(stripMatchReleaseYear(title, year)).toLowerCase();
  const eligible = [];
  const years = new Set();
  let partialScan = false;
  let candidateCount = 0;
  for (const anime of animes) {
    const candidateYear = extractYear(anime.animeTitle);
    if (!queryKey || !candidateYear || candidateYear <= year || isMovieMatchCandidate(anime)) continue;
    if (COMPATIBILITY_EXCLUDED_SERIES_PATTERN.test(`${anime.type || ''} ${anime.typeDescription || ''}`)) continue;
    if (!matchesYearCompatibilityTitle(anime, queryKey, season, candidateYear)) continue;
    const data = getBangumiDataForMatch(anime, detailStore);
    if (!data?.success || !data.bangumi?.episodes) continue;
    const episodes = filterEpisodesByTitle(data.bangumi.episodes).filter(candidateEpisode =>
      matchesCompatibilityEpisodeSeason(candidateEpisode.episodeTitle ?? candidateEpisode.title ?? '', season));
    const targetVariants = resolveCompatibilityTargetEpisodes(episodes, episode);
    if (targetVariants.length === 0) continue;
    candidateCount++;
    years.add(candidateYear);
    if (years.size > 1) {
      partialScan = true;
      break;
    }
    eligible.push({
      anime,
      targetVariants,
      singleEpisode: isSingleCompatibilityCandidate(anime, countCompatibilityEpisodes(episodes))
    });
  }

  const candidateYears = [...years];
  const platformAttempts = [];
  let best = null;
  if (candidateYears.length === 1) {
    for (const platform of [...new Set([...dynamicPlatformOrder, null])]) {
      const candidates = [];
      let bestScore = -Infinity;
      for (const { anime, targetVariants, singleEpisode } of eligible) {
        const isPreferred = globals.rememberLastSelect && preferAnimeId != null &&
          (String(anime.bangumiId) === String(preferAnimeId) || String(anime.animeId) === String(preferAnimeId));
        const sourceFallback = preference ? animePlatform(anime) : null;
        const matchedEpisode = selectCompatibilityEpisode(targetVariants, platform, sourceFallback, isPreferred);
        if (!matchedEpisode) continue;
        const score = (platform ? scoreAnimePlatform(anime, platform, extractEpisodeTitle(matchedEpisode.episodeTitle), Boolean(preference)) : 1)
          + (isPreferred ? 9999 : 0) + (singleEpisode ? -100 : 100);
        candidates.push({
          title: anime.animeTitle, animeId: anime.animeId, source: anime.source,
          episodeTitle: matchedEpisode.episodeTitle, score, stage: '参与评分',
          detail: `首播年份兼容：${year} → ${candidateYears[0]}，严格匹配 S${season}E${episode}${isPreferred ? '，手动优选 +9999' : ''}`
        });
        if (score > bestScore) {
          best = { resAnime: anime, resEpisode: matchedEpisode };
          bestScore = score;
        }
      }
      platformAttempts.push({ platform: platform || '默认', selected: Boolean(best), candidates });
      if (best) break;
    }
  }

  const reason = best ? '首播年份兼容命中' : candidateYears.length > 1 ? '首播年份兼容存在多个年份版本，停止扫描并保留未匹配' : '首播年份兼容无合格候选';
  log('info', `[system] [match] ${reason}`, { title, season, episode, year, candidateYears, animeId: best?.resAnime.animeId });
  traceStep('匹配·首播年份兼容', startedAt, {
    status: best ? 'hit' : 'empty', reason,
    inputs: { title, season, episode, year },
    outputs: { candidateCount, candidateYears, partialScan, matched: Boolean(best), animeId: best?.resAnime.animeId }
  });
  markStepActive('匹配·搜索与候选评分');
  return { resAnime: null, resEpisode: null, ...best, spilloverMatched: false, platformAttempts };
}

async function executeMatchAttempt(options) {
  const recoveryData = {};
  const result = await executeMatchAttemptBody(options, recoveryData);
  return { ...result, recoveryData };
}

async function executeMatchAttemptBody({ req, title, preference, season, episode, year, preferredPlatform, preferAnimeId, preferSource, offsets, mapping, legacyCacheTitles, matchCacheYear }, recoveryData) {
  const dynamicPlatformOrder = createDynamicPlatformOrder(mapping?.targetPlatform, preferredPlatform, preference?.platform);
  const targetPlatform = dynamicPlatformOrder.length > 0 ? dynamicPlatformOrder[0] : null;
  const detailStore = new Map();
  const searchUrl = buildSearchAnimeUrl(req.url, title, season, episode);
  const matchCacheFallback = !mapping && (legacyCacheTitles?.length || matchCacheYear)
    ? { titles: legacyCacheTitles || [], year: matchCacheYear, offsets, allowAi: true, hasOffset: offsets?.[String(season)] !== undefined } : null;
  const searchRes = await searchAnime(searchUrl, preferAnimeId, preferSource, detailStore, targetPlatform, false, preference, matchCacheFallback);
  const searchData = await searchRes.json();
  Object.assign(recoveryData, { searchData, detailStore, dynamicPlatformOrder });
  log("info", `[system] [match] searchData: ${searchData.animes}`);
  log("info", `[system] [match] Dynamic platformOrder: ${dynamicPlatformOrder}`);
  log("info", `[system] [match] Preferred platform: ${targetPlatform || 'none'}`);

  // 本次尝试写入缓存时若失败（如剧集 ID 越界），带回原因，供"未匹配"时向调用方说明
  const cacheWarning = getAddAnimeError(detailStore);

  if (!searchData?.success || !Array.isArray(searchData.animes) || searchData.animes.length === 0) {
    return { resAnime: null, resEpisode: null, spilloverMatched: false, title, season, episode, cacheWarning, candidateCount: 0 };
  }

  const candidates = preference
    ? searchData.animes.filter(usesSeriesPreference(season, episode) ? preference.matchesSeries : preference.matches)
    : searchData.animes;
  const targetCandidates = mapping ? filterMappingTargetCandidates(candidates, mapping) : candidates;
  if (targetCandidates.length === 0) {
    return { resAnime: null, resEpisode: null, spilloverMatched: false, title, season, episode, cacheWarning, candidateCount: 0 };
  }

  const targetSearchData = { ...searchData, animes: targetCandidates };
  const candidatePasses = [];
  if (mapping?.targetYear || mapping?.targetType) {
    const qualified = filterMappingQualifierCandidates(targetCandidates, mapping);
    if (qualified.length > 0) {
      candidatePasses.push({
        searchData: { ...searchData, animes: qualified },
        year: mapping.targetYear || null,
        label: 'qualified'
      });
    }
  }
  candidatePasses.push({ searchData: targetSearchData, year: mapping ? null : year, label: 'fallback' });

  const failedPlatformAttempts = [];
  for (const pass of candidatePasses) {
    if (mapping && pass.label === 'fallback' && (mapping.targetYear || mapping.targetType)) {
      log('info', `[system] [auto-match-mapping] Relaxing target qualifiers for "${mapping.targetDisplayTitle}" while keeping the target title`);
    }
    const selected = await selectAnimeMatch({
      preference,
      season,
      episode,
      year: pass.year,
      searchData: pass.searchData,
      title,
      req,
      dynamicPlatformOrder,
      preferAnimeId,
      offsets,
      detailStore
    });
    if (selected.resAnime && selected.resEpisode) {
      if (mapping && pass.label === 'qualified') {
        log('info', `[system] [auto-match-mapping] Matched preferred target qualifiers for "${mapping.targetDisplayTitle}"`);
      }
      return { ...selected, title, season, episode, cacheWarning, candidateCount: targetCandidates.length, legacyFavorite: matchCacheFallback?.favorite };
    }
    failedPlatformAttempts.push(...selected.platformAttempts);
  }

  if (!mapping && year && season > 1 && episode > 0 && offsets?.[String(season)] === undefined) {
    const selected = matchSeriesPremiereYear({
      animes: targetCandidates, title, season, episode, year, dynamicPlatformOrder, preferAnimeId, detailStore, preference
    });
    failedPlatformAttempts.push(...selected.platformAttempts);
    if (selected.resAnime && selected.resEpisode) {
      return { ...selected, title, season, episode, cacheWarning, candidateCount: targetCandidates.length, platformAttempts: failedPlatformAttempts, legacyFavorite: matchCacheFallback?.favorite };
    }
  }

  return {
    resAnime: null, resEpisode: null, spilloverMatched: false, title, season, episode, cacheWarning,
    candidateCount: targetCandidates.length, platformAttempts: failedPlatformAttempts,
  };
}

// 逐轮展开各偏好组的候选与分数，标记最终选中项
// 每轮尝试独立成行，同一候选在不同偏好组的重复参与如实标为多轮
export function buildMatchScoring(platformAttempts, resAnime) {
  const rows = [];
  const counts = { 标题未命中: 0, 年份不符: 0, 无分集: 0, 单集候选跳过: 0, 无匹配集数: 0, 资源平台不匹配偏好组: 0 };
  for (const [attemptIndex, attempt] of (platformAttempts || []).entries()) {
    const selectedKey = attempt.selected && resAnime
      ? `${resAnime.animeTitle}|${resAnime.animeId ?? ''}|${resAnime.source ?? ''}`
      : null;
    const platformLabel = attempt.platform.split(/[&＆]/).map(name => name.trim()).filter(Boolean).join('、');
    // 每轮尝试单独成组，同一候选在不同偏好组的重复参与如实标为多轮，不合并成多个候选
    const attemptLabel = `第 ${attemptIndex + 1} 轮 · ${platformLabel}`;
    const scored = [];
    for (const candidate of attempt.candidates || []) {
      if (candidate.stage === '参与评分') {
        scored.push(candidate);
        continue;
      }
      counts[candidate.stage] = (counts[candidate.stage] || 0) + 1;
      if (candidate.stage === '跨季顺延命中') {
        // 顺延命中是候选来源而非淘汰原因：按最终结果标记是否被采用，说明只保留顺延去向
        const isSelected = Boolean(
          selectedKey
          && `${candidate.title}|${candidate.animeId ?? ''}|${candidate.source ?? ''}` === selectedKey
        );
        rows.push({
          平台尝试: attemptLabel,
          候选: candidate.title,
          命中集: candidate.episodeTitle || '—',
          分数: candidate.score ?? '—',
          结果: isSelected ? '选中' : '未选中',
          结果说明: candidate.detail || '—',
        });
        continue;
      }
      rows.push({
        平台尝试: attemptLabel,
        候选: candidate.title,
        命中集: '—',
        分数: '—',
        结果: candidate.stage,
        结果说明: [platformLabel + ' 偏好组下淘汰', candidate.detail].filter(Boolean).join('：'),
      });
    }
    scored.sort((a, b) => b.score - a.score);
    // 同分并列时由遍历顺序决定选中项，标明该依据，避免分数列无法解释选中
    const scoreTally = new Map();
    for (const candidate of scored) scoreTally.set(candidate.score, (scoreTally.get(candidate.score) || 0) + 1);
    for (const candidate of scored) {
      // 不同源可能返回相同标题的候选，选中判定须同时比对唯一标识
      const isSelected = Boolean(
        selectedKey
        && `${candidate.title}|${candidate.animeId ?? ''}|${candidate.source ?? ''}` === selectedKey
      );
      const tieNote = isSelected && scoreTally.get(candidate.score) > 1 ? '与同分候选并列，按候选顺序优先' : '';
      rows.push({
        平台尝试: attemptLabel,
        候选: candidate.title,
        命中集: candidate.episodeTitle || '—',
        分数: candidate.score,
        结果: isSelected ? '选中' : '未选中',
        结果说明: [candidate.detail, tieNote].filter(Boolean).join('；') || '—',
      });
    }
  }
  return { rows, counts };
}

// 归一化查询标题；record 为真时登记繁转简与杂音清理的生效明细
function prepareQueryTitle(title, record = false) {
  let normalized = String(title || '').trim();
  if (globals.animeTitleSimplified) {
    const simplified = simplized(normalized);
    if (record && simplified !== normalized) {
      recordConfigEffect('ANIME_TITLE_SIMPLIFIED', { label: '剧名繁转简', before: normalized, after: simplified, hit: true });
    }
    normalized = simplified;
  }
  if (globals.titleNoiseFilter) {
    const cleaned = normalized.replace(globals.titleNoiseFilter, '').trim();
    if (record && cleaned !== normalized) {
      recordConfigEffect('TITLE_NOISE_FILTER', { label: '剧名杂音清理', before: normalized, after: cleaned, hit: true });
    }
    normalized = cleaned;
  }
  return normalized;
}

function resolveLegacyMatchTitle(title) {
  const mapped = globals.resolveTitleMapping(title);
  if (mapped) log("info", `[system] [match] Title mapped from original: ${title} to: ${mapped}`);
  return prepareQueryTitle(mapped || title);
}

function exactLegacyTitleMapping(title) {
  if (!title) return null;
  const local = globals.titleMappingTable?.get(title);
  const mapped = local ?? globals.remoteTitleMappingTable?.get(title);
  if (mapped != null) recordConfigEffect(local != null ? 'TITLE_MAPPING_TABLE' : 'TITLE_MAPPING_TABLE_URL', {
    label: '清理前完整剧名精确映射', hit: true,
    before: { title }, after: { title: mapped, origin: local != null ? 'local' : 'remote' }
  });
  return mapped ?? null;
}

export function resolveFileTitleMapping(parsed, { legacyOnly = false } = {}) {
  if (parsed.legacyRequestTitle) {
    const legacyTitle = parsed.title !== parsed.requestTitle ? parsed.title : parsed.legacyRequestTitle;
    const mapped = globals.resolveTitleMapping(legacyTitle) ?? exactLegacyTitleMapping(parsed.legacyRequestTitle);
    if (mapped != null) return mapped;
  }
  if (legacyOnly) return null;
  return globals.resolveTitleMapping(parsed.title)
    ?? (parsed.legacyRequestTitle && parsed.title !== parsed.requestTitle ? globals.resolveTitleMapping(parsed.requestTitle) : null);
}

function resolveCleanedMatchPreference(parsed, title, season) {
  if (parsed.legacyRequestTitle) {
    const platform = globals.titlePlatformMap?.get(platformTitleKey(parsed.legacyRequestTitle));
    if (platform) {
      const preference = resolveTitlePreference(parsed.legacyRequestTitle, title, season);
      if (preference) return preference;
    }
  }
  return resolveTitlePreference(parsed.requestTitle, title, season);
}

function resolveCleanedManualKey(titles, season) {
  if (!globals.rememberLastSelect) return null;
  return titles.find(title => {
    const [animeId, source, offsets] = getPreferAnimeId(title, season);
    return animeId != null || source != null || offsets?.[String(season)] !== undefined;
  }) || null;
}

function findSeasonPreferenceTitle(titles, season) {
  if (!globals.rememberLastSelect) return null;
  for (const title of titles) {
    if (title && hasSeasonSpecificPreference(title, season)) return title;
  }
  return null;
}

function findLegacySeasonPreferenceTitle(titles, season) {
  for (const title of titles) {
    if (title && hasLegacySeasonPreference(title, season)) return title;
  }
  return null;
}

// Extracted function for POST /api/v2/match
export async function matchAnime(url, req, clientIp) {
  try {
    // 获取请求体
    const body = await req.json();

    // 验证请求体是否有效
    if (!body) {
      log("error", "[system] [match] Request body is empty");
      traceStep('匹配·参数校验', Date.now(), { status: 'fail', reason: '请求体为空' });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "Empty request body" },
        400
      );
    }

    // 处理请求体中的数据
    // 假设请求体包含一个字段，比如 { query: "anime name" }
    const { fileName } = body;
    if (!fileName) {
      log("error", "[system] [match] Missing fileName parameter in request body");
      traceStep('匹配·参数校验', Date.now(), { status: 'fail', reason: '缺少 fileName 参数' });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "Missing fileName parameter" },
        400
      );
    }

    // 匹配·文件名解析 阶段开始
    markStepActive('匹配·文件名解析');
    const matchParseStartedAt = Date.now();

    // 解析fileName，提取平台偏好
    const { cleanFileName, preferredPlatform } = parseFileName(fileName);
    log("info", `[system] [match] Processing anime match for query: ${fileName}`);
    log("info", `[system] [match] Parsed cleanFileName: ${cleanFileName}, preferredPlatform: ${preferredPlatform}`);

    const parsed = await extractTitleSeasonEpisode(cleanFileName);
    const originalTitle = prepareQueryTitle(parsed.title, true);
    const originalSeason = parsed.season;
    const originalEpisode = parsed.episode;
    const originalYear = parsed.year;

    traceStep('匹配·文件名解析', matchParseStartedAt, { status: 'ok', inputs: { fileName }, outputs: {
      title: parsed.title, season: parsed.season, episode: parsed.episode, year: parsed.year,
      ...(parsed.legacyRequestTitle && { legacyRequestTitle: parsed.legacyRequestTitle, requestTitle: parsed.requestTitle }),
      titleToChinese: globals.titleToChinese || undefined,
      convertedTitle: globals.titleToChinese && parsed.title !== parsed.requestTitle ? parsed.title : undefined
    } });

    const legacyParsedTitle = parsed.legacyRequestTitle
      ? (parsed.title !== parsed.requestTitle ? parsed.title : parsed.legacyRequestTitle) : null;
    const legacyPrimaryTitles = legacyParsedTitle
      ? [...new Set([prepareQueryTitle(legacyParsedTitle), legacyParsedTitle].filter(Boolean))] : [];
    const legacyRequestTitles = parsed.legacyRequestTitle
      ? [...new Set([...legacyPrimaryTitles, prepareQueryTitle(parsed.legacyRequestTitle), parsed.legacyRequestTitle].filter(Boolean))] : [];
    const preferenceTitles = [...new Set([
      ...legacyRequestTitles,
      originalTitle, parsed.title,
      ...(parsed.legacyRequestTitle ? [parsed.requestTitle] : [])
    ].filter(Boolean))];
    // 匹配·映射表加载 阶段开始
    markStepActive('匹配·映射表加载');
    const matchMappingStartedAt = Date.now();

    await ensureRemoteAutoMatchMapping();
    const effectiveRules = getEffectiveAutoMatchMappingRules();
    const localRuleCount = effectiveRules.filter(rule => rule.origin === 'local').length;
    const remoteRuleCount = effectiveRules.filter(rule => rule.origin === 'remote').length;
    let configuredMapping = null;
    let mappingRequestTitle = originalTitle;
    const mappingTitles = [...new Set([...legacyRequestTitles, originalTitle, ...(parsed.legacyRequestTitle ? [parsed.requestTitle] : [])])];
    for (const title of mappingTitles) {
      configuredMapping = resolveAutoMatchMapping(effectiveRules, { title, season: originalSeason, episode: originalEpisode });
      if (configuredMapping) {
        mappingRequestTitle = title;
        break;
      }
    }
    recordConfigEffect('AUTO_MATCH_MAPPING_TABLE', {
      label: '自动匹配映射规则命中',
      hit: Boolean(configuredMapping),
      before: {
        title: originalTitle, season: originalSeason, episode: originalEpisode,
        localRules: localRuleCount, remoteRules: remoteRuleCount,
      },
      after: configuredMapping ? {
        title: configuredMapping.targetTitle,
        season: configuredMapping.targetSeason,
        episode: configuredMapping.targetEpisode,
        platform: configuredMapping.targetPlatform || null,
        rule: configuredMapping.raw,
        origin: configuredMapping.origin,
      } : null,
    });
    recordConfigEffect('AUTO_MATCH_MAPPING_TABLE_URL', {
      label: '远程季集映射规则加载', kind: 'stats',
      hit: remoteRuleCount > 0,
      context: {
        地址: describeConfigValue('autoMatchMappingTableUrl', globals.autoMatchMappingTableUrl),
        远程规则数: remoteRuleCount,
      },
      summary: remoteRuleCount > 0 ? `从远程加载 ${remoteRuleCount} 条规则` : '远程规则为空',
    });
    const exactLegacyMapping = resolveFileTitleMapping(parsed, { legacyOnly: true });
    const legacyPreferenceKey = resolveCleanedManualKey(legacyRequestTitles, originalSeason);
    const hasLegacyMapping = exactLegacyMapping != null || (configuredMapping && legacyRequestTitles.includes(mappingRequestTitle));
    const manualTitles = legacyPreferenceKey ? [legacyPreferenceKey] : hasLegacyMapping ? legacyRequestTitles : preferenceTitles;
    const manualPreferenceTitle = findSeasonPreferenceTitle(legacyPrimaryTitles, originalSeason)
      || findSeasonPreferenceTitle(manualTitles, originalSeason);
    const mapping = manualPreferenceTitle ? null : configuredMapping;
    if (configuredMapping && manualPreferenceTitle) {
      log('info', `[system] [auto-match-mapping] Explicit manual preference for "${manualPreferenceTitle}" S${originalSeason} overrides rule "${configuredMapping.raw}"`);
    } else if (configuredMapping) {
      const legacyPreferenceTitle = findLegacySeasonPreferenceTitle(preferenceTitles, originalSeason);
      if (legacyPreferenceTitle) {
        log('info', `[system] [auto-match-mapping] Ignoring unmarked legacy preference for "${legacyPreferenceTitle}" S${originalSeason}`);
      }
    }

    traceStep('匹配·映射表加载', matchMappingStartedAt, {
      status: 'ok',
      inputs: {
        title: originalTitle, season: originalSeason, episode: originalEpisode,
        titleMappingTable: globals.titleMappingTable?.size ?? 0,
        titleMappingTableUrl: describeConfigValue('titleMappingTableUrl', globals.titleMappingTableUrl),
        autoMatchMappingTableUrl: describeConfigValue('autoMatchMappingTableUrl', globals.autoMatchMappingTableUrl),
        useBangumiData: globals.useBangumiData, titleToChinese: globals.titleToChinese,
      },
      outputs: { mappingHit: Boolean(mapping), candidate: mapping ? mapping.targetTitle : null },
    });

    // 匹配·搜索与候选评分 阶段开始
    markStepActive('匹配·搜索与候选评分');
    const matchScoreStartedAt = Date.now();

    let attempt;
    let mappingApplied = false;

    if (mapping) {
      const mappedTitle = prepareQueryTitle(mapping.targetTitle);
      log('info', `[system] [auto-match-mapping] ${originalTitle} S${originalSeason}E${originalEpisode} -> ${mappedTitle} S${mapping.targetSeason}E${mapping.targetEpisode}${mapping.targetPlatform ? ` @${mapping.targetPlatform}` : ''}`);
      attempt = await executeMatchAttempt({
        req,
        title: mappedTitle,
        preference: resolveCleanedMatchPreference(parsed, mappedTitle, mapping.targetSeason),
        season: mapping.targetSeason,
        episode: mapping.targetEpisode,
        year: mapping.targetYear,
        preferredPlatform,
        preferAnimeId: null,
        preferSource: null,
        offsets: null,
        mapping
      });
      mappingApplied = Boolean(attempt.resAnime && attempt.resEpisode);
      if (!mappingApplied) {
        log('warn', `[system] [auto-match-mapping] Target failed for "${mapping.raw}", falling back to original match`);
      }
    }

    if (!mappingApplied) {
      const cleanedMapping = parsed.legacyRequestTitle && exactLegacyMapping == null
        ? globals.resolveTitleMapping(parsed.title) ?? (parsed.title !== parsed.requestTitle ? globals.resolveTitleMapping(parsed.requestTitle) : null)
        : null;
      const title = parsed.legacyRequestTitle
        ? (manualPreferenceTitle ? originalTitle : prepareQueryTitle(exactLegacyMapping ?? cleanedMapping ?? parsed.title))
        : manualPreferenceTitle || resolveLegacyMatchTitle(parsed.title);
      const hasTitleMapping = !manualPreferenceTitle && (exactLegacyMapping != null || cleanedMapping != null);
      const preferenceKey = manualPreferenceTitle || (parsed.legacyRequestTitle && !hasTitleMapping
        ? legacyPreferenceKey || resolveCleanedManualKey([...preferenceTitles, title], originalSeason) : null) || title;
      const [preferAnimeId, preferSource, offsets] = globals.rememberLastSelect
        ? getPreferAnimeId(preferenceKey, originalSeason)
        : [null, null, null];
      log("info", `[system] [match] prefer animeId: ${preferAnimeId} from ${preferSource}`);
      const preference = resolveCleanedMatchPreference(parsed, title, originalSeason);
      const recoveryRequest = { title, season: originalSeason, episode: originalEpisode, year: originalYear };
      const recoveryEligible = globals.useBangumiData && !configuredMapping && !manualPreferenceTitle && !hasTitleMapping
        && !preference && !preferAnimeId && !preferSource && offsets?.[String(originalSeason)] === undefined;
      // 收藏命中只免除目标季的补搜（recoverNumberedMatch 内部处理），不豁免对已错集号的纠正
      const canRecover = Boolean(recoveryEligible);
      const recoveryTicket = canRecover && !globals.aiValid ? recoveryCacheTicket(recoveryRequest, preferredPlatform) : null;
      attempt = recoveryTicket ? recoveryMatchCache.read(recoveryTicket, recoveryCacheOptions) : null;
      if (attempt) log('info', '[system] [absolute-episode] Reusing verified recovery match', recoveryRequest);
      attempt ??= await executeMatchAttempt({
        req,
        title,
        preference,
        season: originalSeason,
        episode: originalEpisode,
        year: originalYear,
        preferredPlatform,
        preferAnimeId,
        preferSource,
        offsets,
        mapping: null,
        legacyCacheTitles: parsed.legacyRequestTitle && !hasTitleMapping ? legacyRequestTitles : null,
        matchCacheYear: originalSeason > 0 && originalEpisode > 0 ? originalYear : null
      });
      if (parsed.legacyRequestTitle && preferenceKey !== title && globals.rememberLastSelect) {
        attempt.preferenceKey = preferenceKey;
      }
      if (canRecover && attempt.matchOrigin !== 'recovery') {
        attempt = await recoverNumberedMatch(attempt, recoveryRequest, req, recoveryTicket);
      }
    }

    const { resAnime, resEpisode, spilloverMatched } = attempt;

    const { rows: scoringRows, counts: stageCounts } = buildMatchScoring(attempt.platformAttempts, resAnime);

    traceStep('匹配·搜索与候选评分', matchScoreStartedAt, {
      status: resAnime && resEpisode ? 'ok' : 'empty',
      reason: resAnime && resEpisode ? undefined : '候选评分未选出匹配结果',
      outputs: {
        candidateCount: attempt.candidateCount,
        matched: Boolean(resAnime && resEpisode),
        // 匹配来源（direct/spillover/recovery/ai/fallback）与顺延季路径，避免只看到最终条目而看不出走的是哪条路径
        matchOrigin: attempt.matchOrigin,
        // 顺延路径只在结果由顺延匹配得出时输出：编号纠正接管后该路径不代表最终命中集
        spilloverPath: attempt.matchOrigin === 'spillover' && attempt.seasonTrail?.length ? attempt.seasonTrail.join(' → ') : undefined,
        source: resAnime?.source,
        episodeId: resEpisode?.episodeId,
        mappingApplied,
        count: resAnime && resEpisode ? 1 : 0,
        ...stageCounts,
      },
      table: scoringRows.length > 0
        ? { columns: ['平台尝试', '候选', '命中集', '分数', '结果', '结果说明'], rows: scoringRows }
        : undefined,
    });

    // 匹配·结果组装 阶段开始
    markStepActive('匹配·结果组装');
    const matchAssembleStartedAt = Date.now();

    let resData = {
      "errorCode": 0,
      "success": true,
      "errorMessage": "",
      "isMatched": false,
      "matches": []
    };

    resData["isMatched"] = Boolean(resAnime && resEpisode);

    if (resEpisode) {
      if (clientIp && !spilloverMatched) {
        setLastSearch(clientIp, mappingApplied ? {
          title: mappingRequestTitle,
          season: originalSeason,
          episode: originalEpisode,
          episodeId: resEpisode.episodeId,
          autoMatchMappingApplied: true,
          mappingTargetTitle: mapping.targetTitle
        } : {
          title: attempt.preferenceKey || attempt.title,
          season: attempt.season,
          episode: attempt.episode,
          episodeId: resEpisode.episodeId
        });
      }
      resData["matches"] = [
        AnimeMatch.fromJson({
          "episodeId": resEpisode.episodeId,
          "animeId": resAnime.animeId,
          "animeTitle": resAnime.animeTitle,
          "episodeTitle": resEpisode.episodeTitle,
          "type": resAnime.type,
          "typeDescription": resAnime.typeDescription,
          "shift": 0,
          "imageUrl": resAnime.imageUrl,
          "url": resEpisode.url || ""
        })
      ]
    }

    // 与搜索接口一致：只有"没匹配上"才用 errorMessage 说明缓存写入失败的原因。
    if (resData["matches"].length === 0 && attempt.cacheWarning) {
      resData["errorMessage"] = attempt.cacheWarning;
    }

    if (resData["matches"] && resData["matches"].length > 0) {
      const favoriteTitle = mappingApplied ? mappingRequestTitle : attempt.title;
      const favoriteSeason = mappingApplied ? originalSeason : attempt.season;
      const favoriteKey = favoriteSeason !== null ? `${favoriteTitle}_S${favoriteSeason}` : favoriteTitle;
      const isFavorite = attempt.legacyFavorite ?? Boolean(resolveFavoriteForSearchKeyword(favoriteKey, originalYear));
      if (isFavorite) {
        resData["matches"] = resData["matches"].map(m => ({ ...m, isFavorite: true }));
      }
    }

    log("info", `[system] [match] resMatchData: ${resData}`);

    traceStep('匹配·结果组装', matchAssembleStartedAt, {
      status: resData.matches.length === 0 ? 'empty' : 'ok',
      reason: resData.matches.length === 0 ? '未组装出匹配结果' : undefined,
      outputs: {
        finalSubjectId: resAnime?.animeId,
        isMatched: Boolean(resAnime && resEpisode),
        // 用户最关心最终选中哪一条，标题与集名比数字 ID 更直观
        animeTitle: resData.matches[0]?.animeTitle,
        episodeTitle: resData.matches[0]?.episodeTitle,
        matchOrigin: attempt.matchOrigin,
        matchCount: resData.matches.length,
        count: resData.matches.length,
      },
    });

    // 示例返回
    return jsonResponse(resData);
  } catch (error) {
    // 处理匹配请求中的异常
    log("error", `[system] [match] Error processing match request: ${error.stack || error.message}`);
    traceStep('匹配·处理异常', Date.now(), {
      status: 'fail',
      reason: '匹配请求处理失败',
      error: error.message,
    });
    return jsonResponse(
      { errorCode: 400, success: false, errorMessage: error.message || "Invalid JSON body" },
      400
    );
  }
}

function recoveryCacheTicket(request, preferredPlatform) {
  return recoveryMatchCache.ticket({
    searchCache: globals.searchCache,
    request,
    preferredPlatform,
    signature: JSON.stringify([globals.envs, globals.aiValid], (_key, value) => value instanceof Map
      ? [...value] : value instanceof RegExp ? String(value) : value),
    generation: getBangumiDataGeneration()
  });
}

const recoveryCacheOptions = {
  ttlMs: () => globals.searchCacheMinutes * 60000,
  generation: getBangumiDataGeneration,
  current: ticket => recoveryCacheTicket(ticket.request, ticket.preferredPlatform),
  isFavorite: key => Boolean(resolveFavoriteForSearchKeyword(key)),
  isPlayable: attempt => {
    const episode = attempt.resEpisode;
    if (findUrlById(episode.episodeId) !== episode.url || findTitleById(episode.episodeId) !== episode.episodeTitle
        || findAnimeTitleById(episode.episodeId) !== attempt.resAnime.animeTitle) return false;
    const comments = getCommentCache(resolveCommentCacheKey(episode.url));
    return Array.isArray(comments) && comments.length > 0;
  }
};

async function recoverNumberedMatch(attempt, request, req, recoveryTicket) {
  if (attempt.resEpisode && !['spillover', 'fallback'].includes(attempt.matchOrigin)) return attempt;
  if (!Number.isSafeInteger(request.season) || request.season < 1 || !Number.isSafeInteger(request.episode) || request.episode < 1) return attempt;
  let context;
  try {
    context = resolveRecoveryContext(await searchBangumiData(request.title, ['tmdb']), request);
  } catch (error) {
    log('warn', `[system] [absolute-episode] Metadata unavailable: ${error.name}`);
    return attempt;
  }
  if (!context) return attempt;
  const { searchData, detailStore, dynamicPlatformOrder } = attempt.recoveryData;
  const episodesFor = anime => (getBangumiDataForMatch(anime, detailStore)?.bangumi?.episodes || [])
    .filter(episode => !globals.episodeTitleFilter.test(episode.episodeTitle));
  if (attempt.resEpisode) {
    const inspection = inspectRecoveryCandidate(attempt.resAnime, episodesFor(attempt.resAnime), context, request);
    if (!isProvenWrongEpisode(inspection, attempt.resEpisode)) return attempt;
  }
  const rejected = [];
  const collect = animes => {
    const candidates = [];
    for (const anime of animes) {
      if (globals.animeTitleFilter?.test(anime.animeTitle)) continue;
      const inspection = inspectRecoveryCandidate(anime, episodesFor(anime), context, request);
      if (!inspection.targets.length) rejected.push({ animeId: anime.animeId, reason: inspection.reason });
      for (const episode of inspection.targets) candidates.push({ resAnime: anime, resEpisode: episode });
    }
    return candidates;
  };
  let candidates = collect(searchData.animes || []);
  if (!candidates.length && !resolveFavoriteForSearchKeyword(`${request.title}_S${context.season}`)) {
    try {
      const targetDetails = new Map();
      const cached = getSearchCache(`${request.title}_S${context.season}`, targetDetails);
      for (const [key, value] of targetDetails) detailStore.set(key, value);
      candidates = collect(cached || []);
      if (!candidates.length) {
        targetDetails.clear();
        const searchUrl = buildSearchAnimeUrl(req.url, request.title, context.season, context.relativeEpisode);
        const response = await searchAnime(searchUrl, null, null, targetDetails, dynamicPlatformOrder[0] || null, true, undefined, null, true);
        const refreshed = await response.json();
        for (const [key, value] of targetDetails) detailStore.set(key, value);
        candidates = collect(refreshed.animes || []);
      }
    } catch (error) {
      log('warn', `[system] [absolute-episode] Target season search failed: ${error.name}`);
    }
  }
  const ordered = [];
  const seen = new Set();
  for (const platform of [...new Set([...dynamicPlatformOrder, null])]) {
    const ranked = candidates.map(candidate => {
      const identity = extractPlatformFromTitle(candidate.resAnime.animeTitle) || candidate.resAnime.source;
      const episodePlatform = extractEpisodeTitle(candidate.resEpisode.episodeTitle);
      const combined = [...new Set([identity, episodePlatform].filter(Boolean)
        .flatMap(value => value.split(/[&＆]/).map(part => part.trim().toLowerCase())))].join('&');
      return { candidate, score: platform ? getPlatformMatchScore(combined, platform) : 1 };
    }).filter(row => row.score > 0).sort((left, right) => right.score - left.score);
    for (const { candidate } of ranked) {
      const key = candidate.resEpisode.url || String(candidate.resEpisode.episodeId);
      if (!seen.has(key)) {
        seen.add(key);
        ordered.push(candidate);
      }
    }
  }
  const verifiedTicket = recoveryTicket ? recoveryMatchCache.capture(recoveryTicket) : null;
  const result = await probeRecoveryCandidates(ordered, candidate => probeCommentResponse(() =>
    getComment(`/api/v2/comment/${candidate.resEpisode.episodeId}`, 'json', false, null, false, true)));
  log('info', '[system] [absolute-episode] Recovery result', {
    request, tmdbId: context.boundary.tmdbId, season: context.season,
    episode: context.relativeEpisode, absoluteEpisode: context.absoluteEpisode,
    rejected, probes: result.diagnostics, matched: Boolean(result.selected)
  });
  const selectedStatus = result.diagnostics.findLast(entry => entry.episodeId === result.selected?.resEpisode.episodeId)?.status;
  const recovered = { ...attempt, resAnime: null, resEpisode: null, ...result.selected, spilloverMatched: false, matchOrigin: 'recovery',
    recoveryAvailable: selectedStatus === 'available', recoverySeason: context.season };
  if (verifiedTicket) recoveryMatchCache.write(verifiedTicket, recovered, recoveryCacheOptions);
  return recovered;
}

// Extracted function for GET /api/v2/search/episodes
export async function searchEpisodes(url) {
  let anime = url.searchParams.get("anime");
  const episode = url.searchParams.get("episode") || "";

  // 如果启用了搜索关键字繁转简，则进行转换
  if (globals.animeTitleSimplified) {
    const simplifiedTitle = simplized(anime);
    log("info", `[system] [episodes] searchEpisodes converted traditional to simplified: ${anime} -> ${simplifiedTitle}`);
    anime = simplifiedTitle;
  }

  log("info", `[system] [episodes] Search episodes with anime: ${anime}, episode: ${episode}`);

  if (!anime) {
    log("error", "[system] [episodes] Missing anime parameter");
    return jsonResponse(
      { errorCode: 400, success: false, errorMessage: "Missing anime parameter" },
      400
    );
  }

  // 先搜索动漫
  let searchUrl = buildSearchAnimeUrl(url, anime);
  const requestAnimeDetailsMap = new Map();

  const preference = resolveTitlePreference(anime, undefined, undefined, { episodeList: true });
  const searchRes = await searchAnime(searchUrl, null, null, requestAnimeDetailsMap, null, false, preference);
  const searchData = await searchRes.json();

  if (!searchData.success || !searchData.animes || searchData.animes.length === 0) {
    log("info", "[system] [episodes] No anime found for the given title");
    // 没有结果时，缓存写入失败才是调用方唯一能 actionable 的线索
    return jsonResponse({
      errorCode: 0,
      success: true,
      errorMessage: getAddAnimeError(requestAnimeDetailsMap),
      hasMore: false,
      animes: []
    });
  }

  const results = new Map();
  const catalogs = buildEpisodeCatalogs(searchData.animes, requestAnimeDetailsMap, preference, searchData.tmdbSeasonBoundaries, resolveAnimeById);

  // 分集·详情组装 阶段开始
  markStepActive('分集·详情组装');
  const episodesStartedAt = Date.now();

  // 遍历所有找到的动漫，获取它们的集数信息
  for (const { anime: animeItem, data, seasonNumbers } of catalogs) {
    let bangumiData = data;
    if (!bangumiData) {
      const bangumiUrl = new URL(`/bangumi/${animeItem.bangumiId}`, url.origin);
      const bangumiRes = await getBangumi(bangumiUrl.pathname, requestAnimeDetailsMap, animeItem.source, preference);
      bangumiData = await bangumiRes.json();
    }

    if (bangumiData.success && bangumiData.bangumi && bangumiData.bangumi.episodes) {
      let filteredEpisodes = bangumiData.bangumi.episodes;

      // 根据 episode 参数过滤集数
      if (episode) {
        if (episode === "movie") {
          // 仅保留剧场版结果
          filteredEpisodes = bangumiData.bangumi.episodes.filter(ep =>
            animeItem.typeDescription && (
              animeItem.typeDescription.includes("电影") ||
              animeItem.typeDescription.includes("剧场版") ||
              ep.episodeTitle.toLowerCase().includes("movie") ||
              ep.episodeTitle.includes("剧场版")
            )
          );
        } else if (/^\d+$/.test(episode)) {
          const targetEpisode = parseInt(episode);
          if (seasonNumbers && seasonNumbers.size > 0) {
            // 已按季内编号重排时，episodeNumber 才是播放器请求的集号
            filteredEpisodes = bangumiData.bangumi.episodes.filter(ep => parseInt(ep.episodeNumber) === targetEpisode);
          } else {
            // 纯数字：集标题中的集号唯一命中时按集号匹配，否则按 episodeNumber 字段匹配
            const episodesByTitleNumber = bangumiData.bangumi.episodes.filter(ep =>
              extractEpisodeNumberFromTitle(ep.episodeTitle) === targetEpisode
            );
            filteredEpisodes = episodesByTitleNumber.length === 1
              ? episodesByTitleNumber
              : bangumiData.bangumi.episodes.filter(ep => parseInt(ep.episodeNumber) === targetEpisode);
          }
        }
      }

      // 只有当过滤后还有集数时才添加到结果中
      if (filteredEpisodes.length > 0) {
        results.set(animeItem, Episodes.fromJson({
          animeId: animeItem.animeId,
          animeTitle: animeItem.animeTitle,
          type: animeItem.type,
          typeDescription: animeItem.typeDescription,
          episodes: filteredEpisodes.map(ep => ({
            episodeId: ep.episodeId,
            episodeTitle: ep.episodeTitle,
            url: ep.url || ""
          }))
        }));
      }
    }
  }

  const resultAnimes = orderSearchResults([...results.keys()], preference,
    item => results.get(item).episodes.map(ep => extractEpisodeTitle(ep.episodeTitle))).map(item => results.get(item));
  // 命中的集标题让用户直接看到请求的集数对应到哪些平台的哪一集，最多展示 5 条
  const matchedEpisodeTitles = [];
  for (const item of resultAnimes) {
    const title = item.episodes?.[0]?.episodeTitle;
    if (title && !matchedEpisodeTitles.includes(title)) matchedEpisodeTitles.push(title);
    if (matchedEpisodeTitles.length >= 5) break;
  }

  traceStep('分集·详情组装', episodesStartedAt, {
    status: resultAnimes.length === 0 ? 'empty' : 'ok',
    reason: resultAnimes.length === 0
      ? (episode ? `搜索结果中没有包含第 ${episode} 集的剧集` : '未找到匹配的剧集')
      : undefined,
    inputs: { anime, requestedEpisode: episode || '未指定', searchedAnime: searchData.animes.length },
    outputs: {
      animeCount: resultAnimes.length,
      episodeCount: resultAnimes.reduce((sum, a) => sum + (a.episodes?.length || 0), 0),
      matchedEpisodeTitles,
      count: resultAnimes.length,
    },
  });
  log("info", `[system] [episodes] Found ${resultAnimes.length} animes with filtered episodes`);

  return jsonResponse({
    errorCode: 0,
    success: true,
    errorMessage: "",
    animes: resultAnimes
  });
}

// Extracted function for GET /api/v2/bangumi/:animeId
export async function getBangumi(path, detailStore = null, source = null, preference) {
  const phase = createPhaseTimer();
  markStepActive('详情·剧集定位');
  const idParam = path.split("/").pop();
  const anime =
    resolveAnimeByIdFromDetailStore(idParam, detailStore, source) ||
    resolveAnimeById(idParam);

  phase('详情·剧集定位', {
    status: anime ? 'ok' : 'empty',
    reason: anime ? undefined : '缓存中不存在该剧集，可能已过期或未搜索过',
    inputs: { animeId: idParam, fromRequestStore: Boolean(detailStore) },
    outputs: anime
      ? { animeTitle: anime.animeTitle, sourceKey: anime.source, linkCount: anime.links?.length || 0, count: anime.links?.length || 0 }
      : { count: 0 },
  });

  if (!anime) {
    log("error", `[system] [bangumi] Anime with ID ${idParam} not found`);
    return jsonResponse(
      { errorCode: 404, success: false, errorMessage: "Anime not found", bangumi: null },
      404
    );
  }
  markStepActive('详情·响应组装');
  if (preference === undefined && globals.titlePlatformMap?.size) {
    for (const name of displayTitleNames(anime.animeTitle)) {
      preference = resolveTitlePreference(name, null, undefined, { episodeList: true });
      if (preference) break;
    }
  }
  const platform = preference?.matches(anime) ? preference.platform : null;
  let numbers;
  if (platform && anime.source !== 'local' && !isMovieMatchCandidate(anime) && resolveCandidateSeason(anime) > 1) {
    numbers = displaySeasonNumbers([anime], preference, null, detailStore).get(anime);
  }
  const bangumiData = buildBangumiData(anime, idParam, platform, numbers);
  phase('详情·响应组装', {
    status: bangumiData.success === false ? 'empty' : 'ok',
    reason: bangumiData.success === false ? bangumiData.errorMessage : undefined,
    inputs: { animeTitle: anime.animeTitle },
    outputs: { episodeCount: bangumiData.bangumi?.episodes?.length || 0, count: bangumiData.bangumi?.episodes?.length || 0 },
  });
  return jsonResponse(bangumiData);
}

export function* buildEpisodeCatalogs(animes, detailStore, preference, boundaries, resolveDetail = resolveAnimeByIdFromDetailStore) {
  const details = new Map(animes.map(anime => [anime, resolveCandidateDetail(anime, detailStore, resolveDetail)]));
  const byAnime = preference && displaySeasonNumbers(details.values(), preference, boundaries, detailStore);
  for (const [anime, detail] of details) {
    const seasonNumbers = byAnime?.get(detail);
    const platform = detail && preference?.matches(detail) ? preference.platform : null;
    yield { anime, seasonNumbers, data: detail && buildBangumiData(detail, anime.bangumiId ?? anime.animeId, platform, seasonNumbers) };
  }
}

function displaySeasonNumbers(details, preference, boundaries, detailStore) {
  const variants = [];
  const byAnime = new Map();
  for (const anime of details) {
    if (!anime?.links?.length || anime.source === 'local' || isMovieMatchCandidate(anime) || !preference.matchesSeries(anime)) continue;
    variants.push({ anime, season: resolveCandidateSeason(anime) });
  }
  if (!variants.some(({ season }) => season > 1)) return byAnime;
  for (const variant of variants) variant.episodes = filterEpisodesByTitle(variant.anime.links);
  for (const [season, index] of indexSeriesSeasons(variants.filter(variant => variant.episodes.length), boundaries, preference.matchesSeries, detailStore)) {
    if (season <= 1) continue;
    for (const [number, alternatives] of index.byNumber) {
      for (const { anime, episode, explicit } of alternatives) {
        if (!explicit) continue;
        if (!byAnime.has(anime)) byAnime.set(anime, new Map());
        byAnime.get(anime).set(episode.id, number);
      }
    }
  }
  return byAnime;
}

function orderEpisodeAlternatives(episodes, platform, anime, numbers) {
  if (!platform) return episodes;
  const movie = isMovieMatchCandidate(anime);
  const ordered = groupEpisodeAlternatives(episodes, movie, numbers && (episode => numbers.get(episode.episodeId)));
  const realigned = ordered.some((group, index) => index > 0 && group.indices[0] < ordered[index - 1].indices[0]);
  const result = [];
  for (const { indices, number, explicit } of ordered) {
    const variants = indices.map(index => episodes[index]);
    const ranked = rankEpisodeLinks(variants, platform, animePlatform(anime));
    ranked.forEach((episode, offset) => {
      result[realigned ? result.length : indices[offset]] = movie && !explicit ? episode : { ...episode, episodeNumber: String(number) };
    });
  }
  return result;
}

export function buildBangumiData(anime, idParam = "", preferredPlatform = null, seasonNumbers = null) {
  log("info", `[system] [bangumi] Fetched details for anime ID: ${idParam || anime.bangumiId}`);
  const localSeason = anime.source === 'local' ? (extractSeasonNumberFromAnimeTitle(anime.animeTitle).season ?? 1) : 1;

  // 构建 episodes 列表
  let episodesList = [];
  for (let i = 0; i < anime.links.length; i++) {
    const link = anime.links[i];
    episodesList.push({
      seasonId: `season-${anime.animeId}`,
      episodeId: link.id,
      episodeTitle: `${link.title}`,
      episodeNumber: `${anime.source === 'local' ? (extractEpisodeNumberFromTitle(link.title) ?? i + 1) : i + 1}`,
      airDate: anime.startDate,
      url: link.url || ""
    });
  }

  // 如果启用了集标题过滤，则应用过滤
  if (globals.enableAnimeEpisodeFilter) {
    const episodeTitlesBefore = episodesList.map(episode => episode.episodeTitle);
    const filteredEpisodes = filterEpisodesByTitle(episodesList);
    const keptTitles = new Set(filteredEpisodes.map(episode => episode.episodeTitle));
    const removedEpisodeTitles = episodeTitlesBefore.filter(title => !keptTitles.has(title));
    recordConfigEffect('EPISODE_TITLE_FILTER', {
      label: '集标题过滤',
      hit: removedEpisodeTitles.length > 0,
      before: { episodeCount: episodeTitlesBefore.length },
      after: { episodeCount: filteredEpisodes.length },
      removed: removedEpisodeTitles.map(title => ({ value: title })),
      removedCount: removedEpisodeTitles.length,
      sum: true,
    });
    episodesList = filteredEpisodes;
    log("info", `[system] [getBangumi] Episode filter enabled. Filtered episodes: ${episodesList.length}/${anime.links.length}`);

    // 如果过滤后没有有效剧集，返回错误
    if (episodesList.length === 0) {
      log("warn", `[system] [getBangumi] No valid episodes after filtering for anime ID ${idParam || anime.bangumiId}`);
      return {
        errorCode: 404,
        success: false,
        errorMessage: "No valid episodes after filtering",
        bangumi: null
      };
    }

    // 重新排序episodeNumber
    episodesList = episodesList.map((episode, index) => ({
      ...episode,
      episodeNumber: anime.source === 'local' ? episode.episodeNumber : `${index+1}`
    }));
  }

  const bangumi = Bangumi.fromJson({
    animeId: anime.animeId,
    bangumiId: anime.bangumiId,
    animeTitle: anime.animeTitle,
    imageUrl: anime.imageUrl,
    isOnAir: true,
    airDay: 1,
    isFavorited: anime.isFavorited,
    rating: anime.rating,
    type: anime.type,
    typeDescription: anime.typeDescription,
    seasons: [
      {
        id: `season-${anime.animeId}`,
        airDate: anime.startDate,
        name: `Season ${localSeason}`,
        episodeCount: globals.enableAnimeEpisodeFilter
          ? resolveEpisodeCount(anime.episodeCount, episodesList.length)
          : anime.episodeCount,
      },
    ],
    episodes: orderEpisodeAlternatives(episodesList, preferredPlatform, anime, seasonNumbers),
  });

  return {
    errorCode: 0,
    success: true,
    errorMessage: "",
    bangumi: bangumi
  };
}

/**
 * 处理聚合源弹幕获取
 * @param {string} url 聚合URL
 * @param {string|null} cacheKey 可选的已带偏移签名的缓存键
 * @returns {Promise<Array>} 合并后的弹幕列表
 */
async function fetchMergedComments(url, animeTitle, commentId) {
  const parts = url.split(MERGE_DELIMITER);
  const partMetas = parts.map((part) => {
    const firstColonIndex = part.indexOf(':');
    if (firstColonIndex === -1) {
      return {
        realId: '',
        logicalSource: '',
        sourceLabel: '',
      };
    }

    const sourceName = part.substring(0, firstColonIndex);
    let realId = part.substring(firstColonIndex + 1);
    
    // 提取链接尾部偏移值（@100/@-50 秒数偏移，@%30/@%-11 百分比偏移）
    const linkMeta = stripLinkOffset(realId);
    const manualOffset = linkMeta.offset;
    const manualOffsetPercent = linkMeta.percent;
    realId = linkMeta.cleanUrl;

    if (sourceName !== 'hanjutv') {
      return {
        realId,
        logicalSource: sourceName,
        sourceLabel: platformKey(sourceName),
        manualOffset,
        manualOffsetPercent,
      };
    }

    return {
      realId,
      logicalSource: 'hanjutv',
      sourceLabel: getHanjutvSourceLabel(realId),
      manualOffset,
      manualOffsetPercent,
    };
  });
  const sourceNames = partMetas.map(meta => meta.logicalSource).filter(Boolean);
  const realIds = partMetas.map(meta => meta.realId);
  const sourceTag = partMetas.map(meta => meta.sourceLabel).filter(Boolean).join('＆');

  log("info", `[merge] 开始获取 [${sourceTag}] 聚合弹幕...`);

  const stats = {};
  
  // 2. 构建任务工厂（延迟启动，到分组后再执行）
  const taskFactories = partMetas.map((meta) => {
    return async () => {
    const sourceName = meta.logicalSource;
    const sourceLabel = meta.sourceLabel || meta.logicalSource;
    // 日志标签取源的日志规范名，与请求作用域标签一致
    const sourceLogName = getLogNameByKey(sourceName);
    const realId = meta.realId;

    if (!sourceName || !realId) return [];

    // 构建去重Key
    const pendingKey = `${sourceName}:${realId}`;

    // 检查是否有正在进行的相同请求（请求合并）
    if (PENDING_DANMAKU_REQUESTS.has(pendingKey)) {
        log("info", `[merge] 复用正在进行的请求: ${pendingKey}`);
        try {
            const list = await PENDING_DANMAKU_REQUESTS.get(pendingKey);
            return list || [];
        } catch (e) {
            return [];
        }
    }

    // 定义请求任务
    const fetchTask = sourceLogContext.run(sourceLogName, async () => {
        const sourceInstance = getSourceByKey(sourceName);

        if (sourceInstance) {
          try {
            // b23.tv 短链需要先解析为完整 BV URL
            let resolvedId = realId;
            if (sourceName === 'bilibili' && String(resolvedId).includes('b23.tv')) {
              resolvedId = await bilibiliSource.resolveB23Link(resolvedId);
            }
            // 获取原始数据 -> 格式化
            const dualSession = getDanAnyDualTrackSession();
            const captured = await captureDanAnyDirectCalls(() => sourceInstance.getEpisodeDanmu(resolvedId, parts));
            const raw = captured.result;
            const directCalls = dualSession ? captured.directCalls : [];
            let formatted = sourceInstance.formatComments(raw);
            log("info", `[${sourceLogName}] 获取弹幕 ${formatted.length} 条`);
            
            // 应用手动偏移值
            let manualOffsetDuration = 0;
            if (meta.manualOffset && formatted && Array.isArray(formatted)) {
              if (meta.manualOffsetPercent) {
                const maxTime = Math.max(...formatted.map(d => parseFloat(String(d.p).split(',')[0]) || 0), 0);
                manualOffsetDuration = maxTime || 1;
                formatted = applyOffset(formatted, meta.manualOffset, { usePercent: true, videoDuration: manualOffsetDuration });
                log("info", `[${sourceLogName}] 应用百分比偏移 ${meta.manualOffset}s (时长=${maxTime}s)`);
              } else {
                formatted = applyOffset(formatted, meta.manualOffset);
                log("info", `[${sourceLogName}] 应用手动偏移 ${meta.manualOffset}s`);
              }
            }
            
            // 给合并工具里的每一条弹幕打上独立的原始源标签
            if (formatted && Array.isArray(formatted)) {
                formatted.forEach(item => {
                    if (!item._sourceLabel) item._sourceLabel = sourceLabel;
                });
            }

            stats[sourceLabel] = formatted.length;
            return {
              list: formatted,
              replay: directCalls.length > 0
                ? { sourceInstance, raw, directCalls, meta, sourceLabel, manualOffsetDuration }
                : null,
            };
          } catch (e) {
            log("error", `[merge] 获取 ${sourceLabel} 失败: ${e.message}`);
            stats[sourceLabel] = 0;
            return { list: [], replay: null };
          }
        }
        return { list: [], replay: null };
    });

    // 将任务加入队列
    PENDING_DANMAKU_REQUESTS.set(pendingKey, fetchTask);

    try {
        return await fetchTask;
    } finally {
        // 任务完成后移除队列
        PENDING_DANMAKU_REQUESTS.delete(pendingKey);
    }
    };
  });

  // 按平台分组执行：同平台（sourceName 相同）任务串行执行，每个间隔 1 秒，防止短时间内对同一个平台发起多次并发请求触发风控；不同平台仍并行执行。
  // taskFactories 而非直接 map(async) 确保任务在分组后才启动，避免 async 函数同步段在分组前就已执行。
  const sourceGroups = new Map();
  taskFactories.forEach((factory, i) => {
    const src = partMetas[i]?.logicalSource || 'unknown';
    if (!sourceGroups.has(src)) sourceGroups.set(src, []);
    sourceGroups.get(src).push({ factory, index: i });
  });
  const indexedResults = await Promise.all(
    Array.from(sourceGroups.values()).map(async (group) => {
      const items = [];
      for (let j = 0; j < group.length; j++) {
        items.push({ index: group[j].index, data: await group[j].factory() });
        if (j < group.length - 1) await new Promise(r => setTimeout(r, 1000));
      }
      return items;
    })
  );
  const orderedParts = indexedResults.flat().sort((a, b) => a.index - b.index).map(x => x.data);
  const results = orderedParts.map(item => (Array.isArray(item) ? item : (item?.list || [])));
  const replayParts = orderedParts.map(item => (item && !Array.isArray(item) ? item.replay : null));
  
  // 调用以dandan为基准的跨源时间轴对齐函数（仅当存在 dandan 源时执行）
  alignSourceTimelines(results, sourceNames, realIds);

  // 按来源分别应用弹幕时间偏移（对齐后、合并前）
  const appliedPartOffsets = new Array(results.length).fill(null);
  if (globals.danmuOffsetRules?.length > 0 && animeTitle && commentId) {
    const [, , episodeTitle] = findAnimeIdByCommentId(commentId);
    if (episodeTitle) {
      let { baseTitle, fullTitle, season, episode } = extractAnimeInfo(animeTitle, episodeTitle);
      season ??= 1;
      episode ||= findIndexById(commentId) + 1;
      const seasonStr = `S${season.toString().padStart(2, '0')}`;
      const episodeStr = `E${episode.toString().padStart(2, '0')}`;
      for (let idx = 0; idx < results.length; idx++) {
        const list = results[idx];
        const sourceName = sourceNames[idx];
        const offsetRule = resolveOffsetRule(globals.danmuOffsetRules, {
          anime: baseTitle,
          fullTitle,
          season: seasonStr,
          episode: episodeStr,
          source: sourceName
        });
        const offset = offsetRule?.offset || 0;
        const videoDuration = offset !== 0 && offsetRule?.usePercent ? await resolveUrlDuration(realIds[idx]) : 0;
        log("info", `[merge] [offset] [${sourceName}] ${fullTitle || baseTitle} ${offsetRule ? `命中偏移规则: ${offsetRule.raw}` : '未命中偏移规则'}`);
        if (offset !== 0) {
          appliedPartOffsets[idx] = { offset, usePercent: offsetRule?.usePercent, videoDuration };
          results[idx] = applyOffset(list, offset, {
            usePercent: offsetRule?.usePercent,
            videoDuration
          });
        }
      }
    }
  }

  if (replayParts.some(Boolean)) {
    const baseLists = results.map(list => list);
    registerDualTrackFullBuilder(async () => {
      const rebuilt = [];
      for (let idx = 0; idx < replayParts.length; idx++) {
        const spec = replayParts[idx];
        if (!spec) {
          rebuilt.push(baseLists[idx]);
          continue;
        }
        const fullRaw = await replayDirectDanAnyCalls(spec.raw, spec.directCalls);
        if (!fullRaw) {
          rebuilt.push(baseLists[idx]);
          continue;
        }
        let fullFormatted = spec.sourceInstance.formatComments(fullRaw);
        if (spec.meta.manualOffset && Array.isArray(fullFormatted)) {
          fullFormatted = spec.meta.manualOffsetPercent
            ? applyOffset(fullFormatted, spec.meta.manualOffset, { usePercent: true, videoDuration: spec.manualOffsetDuration })
            : applyOffset(fullFormatted, spec.meta.manualOffset);
        }
        if (Array.isArray(fullFormatted)) {
          fullFormatted.forEach(item => {
            if (!item._sourceLabel) item._sourceLabel = spec.sourceLabel;
          });
        }
        rebuilt.push(fullFormatted);
      }
      alignSourceTimelines(rebuilt, sourceNames, realIds);
      for (let idx = 0; idx < rebuilt.length; idx++) {
        const applied = appliedPartOffsets[idx];
        if (applied) {
          rebuilt[idx] = applyOffset(rebuilt[idx], applied.offset, {
            usePercent: applied.usePercent,
            videoDuration: applied.videoDuration,
          });
        }
      }
      let fullMerged = [];
      rebuilt.forEach(list => {
        fullMerged = mergeDanmakuList(fullMerged, list);
      });
      return convertToDanmakuJson(fullMerged, sourceTag);
    });
  }

  // 3. 合并数据
  let mergedList = [];
  results.forEach(list => {
    mergedList = mergeDanmakuList(mergedList, list);
  });

  const statDetails = Object.entries(stats).map(([k, v]) => `${k}: ${v}`).join(', ');
  log("info", `[merge] 聚合原始数据完成: 总计 ${mergedList.length} 条 (${statDetails})`);

  // 4. 统一处理（去重、过滤、转JSON）
  return convertToDanmakuJson(mergedList, sourceTag);
}

// 合并串片段与缓存链接按公网目标校验：裸 http(s) 链接与 source:realId 中可按 http(s) 解析的 realId
// 都须指向公网主机；纯 ID 型片段是内部路由标识（ID 拼入各源固定 API 基址），不做地址校验
function findUnsafeCommentTarget(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') return null;
  const parts = targetUrl.split(MERGE_DELIMITER).map(part => part.trim()).filter(Boolean);
  for (const part of parts) {
    if (isHttpUrl(part)) {
      if (!isPublicHttpUrl(part)) return part;
      continue;
    }
    const colonIndex = part.indexOf(':');
    if (colonIndex === -1) continue;
    const realId = stripLinkOffset(part.slice(colonIndex + 1)).cleanUrl;
    if (isHttpUrl(realId) && !isPublicHttpUrl(realId)) return realId;
  }
  return null;
}

// Extracted function for GET /api/v2/comment/:commentId
export async function getComment(path, queryFormat, segmentFlag, clientIp, includeDuration = false, probeOnly = false, cacheState = null) {
  const cacheEpoch = getCommentCacheEpoch();
  const phase = createPhaseTimer();
  markStepActive('弹幕·资源定位');
  const commentId = parseInt(path.split("/").pop());
  let animeTitle = findAnimeTitleById(commentId);
  let url = findUrlById(commentId);
  let title = findTitleById(commentId);
  let plat = title ? extractEpisodeTitle(title) : null;
  if (url?.startsWith('local:')) {
    phase('弹幕·资源定位', {
      status: 'ok', reason: '弹幕库 ID 指向本地资源，转由本地弹幕流程处理',
      inputs: { commentId }, outputs: { url: maskCredentialParams(url) },
    });
    return getCommentByUrl(url, queryFormat, segmentFlag, includeDuration, cacheState);
  }
  phase('弹幕·资源定位', {
    status: url ? 'ok' : 'empty',
    reason: url ? undefined : '该弹幕库 ID 未关联播放地址',
    inputs: { commentId },
    outputs: { animeTitle, episodeTitle: title, sourceKey: plat, url: maskCredentialParams(url) },
  });
  // 分段请求不会用到本地兜底结果，直接跳过这次全量扫描（本地资源多时它是白跑的开销）。
  markStepActive('弹幕·本地弹幕');
  const localResource = segmentFlag ? null : await (async () => {
    try {
      const { findLocalDanmu } = await import('../utils/local-danmu-store.js');
      const [localAnimeId] = findAnimeIdByCommentId(commentId);
      const localAnime = globals.animes.find(a => String(a.animeId) === String(localAnimeId));
      const matchTitle = extractAnimeTitle(animeTitle || '').split('【')[0].trim();
      const seasonSuffix = matchTitle.match(/\s*(?:第\s*[0-9一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+\s*[季期部]|(?:S(?:eason)?|Part)\s*\d+)\s*$/i);
      const season = seasonSuffix ? (extractSeasonNumberFromAnimeTitle(matchTitle).season ?? 1) : 1;
      return findLocalDanmu({
        videoId: String(commentId),
        title: seasonSuffix ? matchTitle.slice(0, seasonSuffix.index).trim() : matchTitle,
        year: extractYear(animeTitle || ''),
        type: localAnime?.typeDescription || localAnime?.type || '',
        season,
        episode: extractEpisodeNumberFromTitle(title || '')
      });
    } catch { return null; }
  })();
  if (localResource && !segmentFlag) {
    const { count, response } = await getLocalCommentResponse(`local:${localResource.resourceKey}`, queryFormat, {
      cacheState, cacheEpoch, allowEmpty: true,
    });
    phase('弹幕·本地弹幕', {
      status: count > 0 ? 'hit' : 'empty',
      reason: count > 0 ? '命中本地弹幕资源，直接返回本地弹幕' : '本地资源无弹幕',
      inputs: { resourceKey: localResource.resourceKey },
      outputs: { count },
    });
    return response;
  }
  phase('弹幕·本地弹幕', {
    status: segmentFlag ? 'skip' : 'miss',
    reason: segmentFlag ? '分段请求跳过本地弹幕扫描' : '未匹配到本地弹幕资源',
    inputs: { commentId, animeTitle },
    outputs: { found: false },
  });
  const shouldAttachDuration = shouldIncludeVideoDuration(queryFormat, includeDuration);
  log("info", "[system] [LogVar-API] comment url...", url);
  log("info", "[system] [LogVar-API] comment title...", title);
  log("info", "[system] [LogVar-API] comment platform...", plat);
  if (!url) {
    log("error", `[system] [LogVar-API] Comment with ID ${commentId} not found`);
    return jsonResponse({ count: 0, comments: [] }, 404);
  }
  const unsafeCommentTarget = findUnsafeCommentTarget(url);
  if (unsafeCommentTarget) {
    log("error", "[system] [LogVar-API] URL rejected: private or non-public network target is not allowed");
    phase('弹幕·资源定位', {
      status: 'fail',
      reason: '链接指向环回/内网等非公网地址，已拒绝',
      inputs: { commentId },
      outputs: { url: maskCredentialParams(unsafeCommentTarget) },
    });
    return jsonResponse(
      { errorCode: 400, success: false, errorMessage: "URL must point to a public host", count: 0, comments: [] },
      400
    );
  }
  log("info", `[system] [LogVar-API] Fetched comment ID: ${commentId}`);

  // 检查弹幕缓存（含 L2 持久化与过期兜底快照）
  markStepActive('弹幕·缓存查询');
  const cacheKey = resolveCommentCacheKey(url, globals.envs?.danmuOffset);
  const resolvedCacheState = cacheState?.cacheKey === cacheKey
    ? cacheState
    : { ...cacheState, ...(await getCommentCacheStateWithL2(cacheKey)) };
  const staleComments = resolvedCacheState.staleComments ?? (resolvedCacheState.forceRefresh ? resolvedCacheState.comments : null);
  const cachedComments = selectCachedComments(resolvedCacheState, cacheKey, cacheEpoch,
    state => getComment(path, 'json', false, clientIp, state.videoDuration > 0, false, state));
  const servingStale = cachedComments !== null && resolvedCacheState.comments === null;
  if (cachedComments !== null) {
    let videoDuration = shouldAttachDuration ? resolvedCacheState.videoDuration ?? null : null;
    if (shouldAttachDuration && videoDuration === null && !servingStale) {
      const [, cachedSource, cachedEpisodeTitle] = findAnimeIdByCommentId(commentId);
      const { rule, offset } = resolveCommentOffsetRule(animeTitle, cachedEpisodeTitle, commentId, cachedSource);
      videoDuration = offsetDuration(await resolveMergedDuration(url), offset, rule?.usePercent === true);
    }
    const responseData = buildDanmuResponse(
      { count: cachedComments.length, comments: cachedComments },
      videoDuration
    );
    recordConfigEffect('COMMENT_CACHE_MINUTES', {
      label: '弹幕缓存', kind: 'stats', hit: true,
      context: { 缓存键: cacheKey, 有效期: `${globals.commentCacheMinutes} 分钟` },
      summary: `命中缓存，直接返回 ${cachedComments.length} 条弹幕`,
    });
    phase('弹幕·缓存查询', {
      status: 'hit', reason: '弹幕缓存命中，直接返回缓存内容',
      inputs: { cacheKey }, outputs: { count: cachedComments.length },
    });
    return formatDanmuResponse(responseData, queryFormat, { resourceKey: `comment:${commentId}`, cacheKey, cacheEpoch, stale: servingStale,
      cacheRevision: resolvedCacheState.revision });
  }
  if (resolvedCacheState.cacheOnly) return jsonResponse({ success: false, count: 0, comments: [] }, 404);

  recordConfigEffect('COMMENT_CACHE_MINUTES', {
    label: '弹幕缓存', kind: 'stats', hit: false,
    context: { 缓存键: cacheKey, 有效期: `${globals.commentCacheMinutes} 分钟` },
    summary: '未命中缓存，继续抓取弹幕',
  });
  phase('弹幕·缓存查询', {
    status: 'miss', reason: '弹幕缓存未命中，开始向弹幕源请求',
    inputs: { cacheKey }, outputs: { count: 0 },
  });
  markStepActive('弹幕·抓取与过滤');

  log("info", "[system] [LogVar-API] 开始从本地请求弹幕...", url);
  let danmus = [];
  const durationPromise = shouldAttachDuration ? resolveMergedDuration(url) : null;

  // 提取单链接偏移值（@秒数 / @%百分比）
  const linkMeta = stripLinkOffset(url);
  const singleUrlOffset = linkMeta.offset;
  const singleUrlOffsetPercent = linkMeta.percent;
  const cleanUrl = linkMeta.cleanUrl;
  if (singleUrlOffset !== 0) {
    log("info", `[system] [LogVar-API] 检测到链接${singleUrlOffsetPercent ? '百分比' : ''}偏移: ${singleUrlOffset}s`);
  }

  const fetchEpisodeDanmus = async () => {
    let fetched = [];
    if (url && url.includes(MERGE_DELIMITER)) {
      fetched = await fetchMergedComments(url, animeTitle, commentId);
    } else {
      const commentUrl = cleanUrl;
      const isHongguoUrl = isHongguoPlayerUrl(commentUrl) || isHongguoSeriesId(commentUrl);

      if (url.includes('.qq.com')) {
        fetched = await sourceLogContext.run('tencent', () => tencentSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.iqiyi.com')) {
        fetched = await sourceLogContext.run('iqiyi', () => iqiyiSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.mgtv.com')) {
        fetched = await sourceLogContext.run('mango', () => mangoSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.bilibili.com') || url.includes('b23.tv')) {
        // 如果是 b23.tv 短链接，先解析为完整 URL
        let resolvedUrl = commentUrl;
        if (resolvedUrl.includes('b23.tv')) {
          resolvedUrl = await sourceLogContext.run('bilibili', () => bilibiliSource.resolveB23Link(resolvedUrl));
        }
        fetched = await sourceLogContext.run('bilibili', () => bilibiliSource.getComments(resolvedUrl, plat, segmentFlag));
      } else if (url.includes('.youku.com')) {
        fetched = await sourceLogContext.run('youku', () => youkuSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.miguvideo.com')) {
        fetched = await sourceLogContext.run('migu', () => miguSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.sohu.com')) {
        fetched = await sourceLogContext.run('sohu', () => sohuSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.le.com')) {
        fetched = await sourceLogContext.run('leshi', () => leshiSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.douyin.com') || url.includes('.ixigua.com')) {
        fetched = await sourceLogContext.run('xigua', () => xiguaSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.mddcloud.com.cn')) {
        fetched = await sourceLogContext.run('maiduidui', () => maiduiduiSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('.yfsp.tv')) {
        fetched = await sourceLogContext.run('aiyifan', () => aiyifanSource.getComments(commentUrl, plat, segmentFlag));
      } else if (url.includes('5dm.dev')) {
        fetched = await sourceLogContext.run('5dm', () => fiveDmSource.getComments(commentUrl, plat, segmentFlag));
      } else if (isHongguoUrl) {
        fetched = await sourceLogContext.run('hongguo', () => hongguoSource.getComments(commentUrl, 'hongguo', segmentFlag));
      } else if (/(?:bgm|bangumi)\.(?:tv|lol)\/ep\/|chii\.in\/ep\//.test(url)) {
        const bgmMatch = commentUrl.match(/(?:bgm\.tv|bangumi\.tv|bangumi\.lol|chii\.in)\/ep\/(\d+)/);
        fetched = await sourceLogContext.run('animeko', () => animekoSource.getComments(bgmMatch ? bgmMatch[1] : commentUrl, plat, segmentFlag));
      } else if (url.includes('ani.gamer.com.tw')) {
        const bahaMatch = commentUrl.match(/sn=(\d+)/);
        fetched = await sourceLogContext.run('bahamut', () => bahamutSource.getComments(bahaMatch ? bahaMatch[1] : commentUrl, plat, segmentFlag));
      }

      // 请求其他平台弹幕
      const urlPattern = /^(https?:\/\/)?([\w.-]+)\.([a-z]{2,})(\/.*)?$/i;
      if (!urlPattern.test(url) && !isHongguoUrl) {
        // 剥离单源 source:id 前缀（如 bahamut:50709 → 50709），使各源拿到真实 ID，与合并路径分割逻辑一致
        const sourceUrl = sanitizeUrl(commentUrl);
        // plat 值即源调度键名，直接从注册表查实例；未注册则跳过
        const platSource = getSourceByKey(plat);
        if (platSource) {
          fetched = await sourceLogContext.run(plat, () => platSource.getComments(sourceUrl, plat, segmentFlag));
        }
      }

      // 如果弹幕为空，则请求第三方弹幕服务器作为兜底
      if ((!fetched || fetched.length === 0) && urlPattern.test(url)) {
        fetched = await sourceLogContext.run('other', () => otherSource.getComments(url, "other_server", segmentFlag));
      }
    }
    return fetched;
  };

  let dualTrackSession = null;
  let fetchMode = 'full';
  let sharedFlight = false;
  let usedStaleFallback = false;
  if (segmentFlag) {
    const executed = await runCommentFetchWithoutBackgroundUpgrade(fetchEpisodeDanmus);
    danmus = executed.result;
    fetchMode = executed.mode;
  } else {
    try {
      const executed = await runSingleFlightCommentFetch(`comment:${cacheKey}`, () => runCommentFetchWithConfiguredMode(fetchEpisodeDanmus));
      danmus = executed.result;
      dualTrackSession = executed.session;
      fetchMode = executed.mode;
      sharedFlight = executed.shared;
    } catch (error) {
      if (Array.isArray(staleComments) && staleComments.length > 0) {
        log('warn', `[cache] 刷新弹幕失败，回退旧缓存 (${cacheKey}, ${staleComments.length} 条): ${error?.message || error}`);
        danmus = staleComments;
        usedStaleFallback = true;
      } else {
        throw error;
      }
    }
    const normalizedFresh = danmus && danmus.comments ? danmus.comments : danmus;
    if (!usedStaleFallback && shouldFallbackToStaleComments(normalizedFresh, staleComments)) {
      log('warn', `[cache] 刷新弹幕数量不足 (${Array.isArray(normalizedFresh) ? normalizedFresh.length : 0} 条)，回退旧缓存 (${cacheKey}, ${staleComments.length} 条)`);
      danmus = staleComments;
      usedStaleFallback = true;
    }
  }

  // 本步骤内部完成了屏蔽词、同时间点去重等处理，取各配置记录中最早登记的弹幕条数作为处理前数量，
  // 使诊断链能看到数量变化而不是三步相同
  phase('弹幕·抓取与过滤', {
    status: danmus.length === 0 ? 'empty' : 'ok',
    reason: danmus.length === 0 ? '所有弹幕源均未返回内容' : undefined,
    inputs: { sourceKey: plat || '按链接域名识别', 链接数: String(url || '').split(MERGE_DELIMITER).filter(Boolean).length, segment: segmentFlag },
    outputs: { rawCount: stepEffectsRawDanmuCount(), count: danmus.length },
  });

  // 单链接偏移值应用（合并链接已在 fetchMergedComments 中按来源分别应用，兜底旧缓存已含偏移）
  if (!usedStaleFallback && !(url && url.includes(MERGE_DELIMITER)) && singleUrlOffset !== 0 && danmus && Array.isArray(danmus) && danmus.length > 0) {
    if (singleUrlOffsetPercent) {
      const maxTime = Math.max(...danmus.map(d => parseFloat(String(d.p).split(',')[0]) || 0), 0);
      danmus = applyOffset(danmus, singleUrlOffset, { usePercent: true, videoDuration: maxTime || 1 });
      log("info", `[system] [LogVar-API] 应用链接百分比偏移 ${singleUrlOffset}s (时长=${maxTime}s)`);
    } else {
      danmus = applyOffset(danmus, singleUrlOffset);
      log("info", `[system] [LogVar-API] 应用链接偏移 ${singleUrlOffset}s`);
    }
  }

  const [animeId, source, episodeTitle, animeAliases] = findAnimeIdByCommentId(commentId);
  if (animeId && source && !probeOnly) {
    let lastTitle = null;
    let lastSeason = null;
    let offset = null;
    let lastSearchContext = null;

    if (clientIp && globals.rememberLastSelect) {
      const lastSearch = getLastSearch(clientIp);
      // lastSearch 仅在 Match/Search 时更新，小幻顺播下一集时不刷新。
      // 加 3 分钟 TTL 防止过期 episode 值导致错误偏移（如 E21 时搜的，20 分钟后顺播到 E24 时仍以 E21 为基准记录）。
      if (lastSearch && lastSearch.title
        && lastSearch.season !== null && lastSearch.season !== undefined
        && lastSearch.episode && episodeTitle) {
        if (Date.now() - lastSearch.timestamp < 180000) {
          lastSearchContext = lastSearch;
          const isAutomaticResult = lastSearch.episodeId !== null && lastSearch.episodeId !== undefined &&
            String(lastSearch.episodeId) === String(commentId);
          if (isAutomaticResult) {
            log('info', `[system] [match] Skip preference write for automatically returned episode ${commentId}`);
          } else {
            lastTitle = lastSearch.title;
            lastSeason = lastSearch.season;
            offset = `${lastSearch.episode}:${episodeTitle}`;
            log("info", `[system] [LogVar-API] Calculated episode offset for IP ${clientIp}: Query E${lastSearch.episode}, Selected ${episodeTitle} -> Offset ${offset} (Season ${lastSeason})`);
          }
        }
      }
    }

    log("info", `[system] [LogVar-API] animeTitle：${animeTitle}; lastTitle：${lastTitle}; titleMatches：${titleMatches(animeTitle, lastTitle, null, true)}`);

    // 校验番剧标题或别名是否匹配最新搜索/匹配上下文，别名检查用于兼容不同源对同一番剧的标题命名差异
    // 偏好记录使用非严格匹配（forceNonStrict=true），因为用户手动选择不应受严格标题匹配限制
    const titleOrAliasMatches = titleMatches(animeTitle, lastTitle, null, true) ||
        (Array.isArray(animeAliases) && animeAliases.some(alias => titleMatches(alias, lastTitle, null, true))) ||
        (lastSearchContext?.autoMatchMappingApplied && (
          titleMatches(animeTitle, lastSearchContext.mappingTargetTitle, null, true) ||
          (Array.isArray(animeAliases) && animeAliases.some(alias => titleMatches(alias, lastSearchContext.mappingTargetTitle, null, true)))
        ));

    if (titleOrAliasMatches && lastTitle) {
      if (lastSearchContext?.autoMatchMappingApplied) {
        log("info", `[system] [auto-match-mapping] Saving explicit mapped-result correction for "${lastTitle}" S${lastSeason}`);
        setPreferForTitle(lastTitle, animeId, source, lastSeason, offset);
      } else {
        log("info", `[system] [match] Saving explicit manual preference for "${lastTitle}" S${lastSeason}`);
        setPreferByAnimeId(animeId, source, lastSeason, offset);
      }
    }

    if (globals.localCacheValid && animeId) {
        writeCacheToFile('lastSelectMap', JSON.stringify(Object.fromEntries(globals.lastSelectMap)));
    }
    if (globals.redisValid && animeId) {
        setRedisKey('lastSelectMap', globals.lastSelectMap).catch(e => log("error", "[system] [LogVar-API] Redis set error", e));
    }
    if (globals.localRedisValid && animeId) {
        setLocalRedisKey('lastSelectMap', globals.lastSelectMap);
    }
  }

  // 应用弹幕时间偏移（合并源已在 fetchMergedComments 中按来源分别应用，兜底旧缓存已含偏移）
  let appliedRuleOffset = 0;
  let appliedRulePercent = false;
  let appliedRuleDuration = 0;
  let offsetMatchTitle = '';
  if (!usedStaleFallback && animeTitle && episodeTitle && !(url && url.includes(MERGE_DELIMITER))) {
    const { ctx, rule, offset } = resolveCommentOffsetRule(animeTitle, episodeTitle, commentId, source);
    // 记录参与匹配的剧名，未命中时用来说明规则与实际标题对不上
    if (ctx && !rule) offsetMatchTitle = ctx.fullTitle || ctx.anime || '';
    if (ctx) {
      // 无链接偏移时，请求已解析的时长与原始片长一致，直接复用，避免重复拉取分片列表
      const videoDuration = offset !== 0 && rule?.usePercent
        ? (singleUrlOffset === 0 && durationPromise ? await durationPromise : await resolveUrlDuration(cleanUrl))
        : 0;
      log("info", `[system] [offset] ${ctx.fullTitle || ctx.anime} ${rule ? `命中偏移规则: ${rule.raw}` : '未命中偏移规则'}`);
      if (offset !== 0) {
        danmus = applyOffset(danmus, offset, {
          usePercent: rule?.usePercent,
          videoDuration
        });
        appliedRuleOffset = offset;
        appliedRulePercent = rule?.usePercent === true;
        appliedRuleDuration = videoDuration;
      }
    }
  }

  markStepActive('弹幕·偏移处理');
  const offsetMissReason = offsetMatchTitle
    ? '偏移规则未命中，请核对 DANMU_OFFSET 中的剧名是否与实际剧名相符'
    : '未命中偏移规则或偏移量为 0';
  phase('弹幕·偏移处理', {
    status: 'ok',
    reason: appliedRuleOffset !== 0 ? '应用来源偏移规则' : offsetMissReason,
    // 实际剧名放在输入里：管理端可直接查看，非管理端按输入脱敏规则打码，避免从说明文本泄露
    inputs: { linkOffset: singleUrlOffset, ruleOffset: appliedRuleOffset, percent: appliedRulePercent, matchedTitle: offsetMatchTitle || undefined },
    outputs: { count: Array.isArray(danmus) ? danmus.length : 0 },
  });

  // 缓存弹幕结果（兜底旧弹幕与合并并发的复用请求不重复覆盖缓存）
  let canUpgrade = false;
  let cacheGeneration = null;
  if (!segmentFlag) {
    if (danmus && danmus.comments) danmus = danmus.comments;
    if (!Array.isArray(danmus)) danmus = [];
    if (!usedStaleFallback && !sharedFlight && danmus.length > 0) {
      if (isCommentCacheReusable(danmus.length) || !isCommentCacheReusable(staleComments?.length || 0)) {
        canUpgrade = canRunBackgroundFullUpgrade(danmus, fetchMode, dualTrackSession);
        const cacheTier = resolveCommentCacheTier(fetchMode);
        cacheGeneration = setCommentCache(cacheKey, danmus, {
          tier: cacheTier, expectedEpoch: cacheEpoch,
          replaceRevision: resolvedCacheState.forceRefresh ? resolvedCacheState.revision ?? null : undefined,
        });
      }
    }
  }

  let responseDuration = durationPromise ? await durationPromise : null;
  if (responseDuration !== null) {
    responseDuration = offsetDuration(responseDuration, appliedRuleOffset, appliedRulePercent);
  }
  const cachedEntry = globals.commentCache.get(cacheKey);
  if (cacheGeneration && cachedEntry?.generation === cacheGeneration && responseDuration !== null) cachedEntry.videoDuration = responseDuration;
  const responseData = buildDanmuResponse(
    { count: danmus.length, comments: danmus },
    responseDuration
  );
  markStepActive('弹幕·响应组装');
  phase('弹幕·响应组装', {
    status: danmus.length === 0 ? 'empty' : 'ok',
    reason: danmus.length === 0 ? '本次请求未返回任何弹幕' : undefined,
    inputs: { format: queryFormat || 'json', segment: segmentFlag },
    outputs: { count: danmus.length, duration: responseDuration },
  });
  const response = await formatDanmuResponse(responseData, queryFormat, {
    resourceKey: `comment:${commentId}`,
    cacheKey: (!segmentFlag && !usedStaleFallback) ? cacheKey : undefined,
    cacheEpoch,
    danAnyMode: usedStaleFallback ? 'lite' : (fetchMode === 'full' ? 'full' : 'lite'),
    skipFormatUpgrade: usedStaleFallback || sharedFlight || canUpgrade || fetchMode === 'lite',
  });

  if (!segmentFlag && !usedStaleFallback && !sharedFlight && danmus.length > 0) {
    persistCommentResult(fetchMode, cacheKey, danmus, cacheEpoch, cacheGeneration);
    if (canUpgrade) {
      const isMergedUrl = Boolean(url && url.includes(MERGE_DELIMITER));
      scheduleCommentFullUpgrade({
        cacheKey,
        generation: cacheGeneration,
        fullBuilder: dualTrackSession.fullBuilder,
        expectedEpoch: cacheEpoch,
        estimatedCommentCount: danmus.length,
        applyPostOffsets: (fullList) => {
          let adjusted = fullList;
          if (!isMergedUrl && singleUrlOffset !== 0 && Array.isArray(adjusted) && adjusted.length > 0) {
            if (singleUrlOffsetPercent) {
              const maxTime = Math.max(...adjusted.map(d => parseFloat(String(d.p).split(',')[0]) || 0), 0);
              adjusted = applyOffset(adjusted, singleUrlOffset, { usePercent: true, videoDuration: maxTime || 1 });
            } else {
              adjusted = applyOffset(adjusted, singleUrlOffset);
            }
          }
          if (!isMergedUrl && appliedRuleOffset !== 0 && Array.isArray(adjusted) && adjusted.length > 0) {
            adjusted = applyOffset(adjusted, appliedRuleOffset, {
              usePercent: appliedRulePercent,
              videoDuration: appliedRuleDuration,
            });
          }
          return adjusted;
        },
      });
    }
  }
  return response;
}

// Extracted function for GET /api/v2/comment?url=xxx or /api/v2/extcomment?url=xxx
export async function getCommentByUrl(videoUrl, queryFormat, segmentFlag, includeDuration = false, cacheState = null) {
  const cacheEpoch = getCommentCacheEpoch();
  const phase = createPhaseTimer();
  markStepActive('弹幕·地址解析');
  try {
    // 验证URL参数
    if (!videoUrl || typeof videoUrl !== 'string') {
      log("error", "[system] [LogVar-API] Missing or invalid url parameter");
      phase('弹幕·地址解析', {
        status: 'fail',
        reason: '缺少或无效的 url 参数',
        inputs: { url: maskCredentialParams(videoUrl) },
      });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "Missing or invalid url parameter", count: 0, comments: [] },
        400
      );
    }

    videoUrl = videoUrl.trim();
    if (videoUrl.startsWith('local:')) {
      const key = videoUrl.slice(6);
      if (segmentFlag) {
        const segments = await localSource.getComments(key, 'local', true);
        phase('弹幕·本地弹幕', {
          status: 'hit',
          reason: '本地资源返回分片列表',
          inputs: { url: maskCredentialParams(videoUrl) },
          outputs: { count: segments.segmentList.length },
        });
        return jsonResponse(segments);
      }
      const { count, response } = await getLocalCommentResponse(videoUrl, queryFormat, { cacheState, cacheEpoch });
      phase('弹幕·本地弹幕', {
        status: count > 0 ? 'hit' : 'miss',
        reason: count > 0 ? '命中本地弹幕资源' : '本地弹幕不存在',
        inputs: { url: maskCredentialParams(videoUrl) },
        outputs: count > 0 ? { count } : undefined,
      });
      return response;
    }

    // 验证URL格式
    if (!videoUrl.startsWith('http')) {
      log("error", "[system] [LogVar-API] Invalid url format, must start with http or https");
      phase('弹幕·地址解析', {
        status: 'fail',
        reason: 'url 必须以 http 或 https 开头',
        inputs: { url: maskCredentialParams(videoUrl) },
      });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "Invalid url format, must start with http or https", count: 0, comments: [] },
        400
      );
    }

    // SSRF 防护：合并串中可按 http(s) 访问的片段（含无 // 或反斜杠写法，按 URL 解析归一后判定）会被直接访问，必须指向公网主机；
    // 带 source:id 前缀的片段按 realId 是否为 http(s) 目标同样校验，纯 ID 型内部路由标识放行
    if (findUnsafeCommentTarget(videoUrl)) {
      log("error", "[system] [LogVar-API] URL rejected: private or non-public network target is not allowed");
      phase('弹幕·地址解析', {
        status: 'fail',
        reason: '链接指向环回/内网等非公网地址，已拒绝',
        inputs: { url: maskCredentialParams(videoUrl) },
      });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "URL must point to a public host", count: 0, comments: [] },
        400
      );
    }

    log("info", `[system] [LogVar-API] Processing comment request for URL: ${videoUrl}`);

    let url = videoUrl;
    const shouldAttachDuration = shouldIncludeVideoDuration(queryFormat, includeDuration);
    // 链接尾部的 @偏移 只接受 @秒数 或 @%秒数；写成 @30% 等会被当作地址的一部分传给源站并导致无结果
    const malformedOffset = /@\d+(?:\.\d+)?%$/.test(url)
      ? '链接偏移格式不支持 @30% 写法，百分比请写成 @%30'
      : '';
    phase('弹幕·地址解析', {
      status: 'ok',
      // 格式错误不改变流程，仅提示原因，避免用户把源站无结果误判为源故障
      reason: malformedOffset || undefined,
      inputs: { url: maskCredentialParams(url), format: queryFormat || 'json', segment: segmentFlag },
      outputs: { 链接数: String(url || '').split(MERGE_DELIMITER).filter(Boolean).length, attachDuration: shouldAttachDuration },
    });
    // 检查弹幕缓存（含 L2 持久化与过期兜底快照）
    markStepActive('弹幕·缓存查询');
    const cacheKey = resolveCommentCacheKey(url);
    const resolvedCacheState = cacheState?.cacheKey === cacheKey
      ? cacheState
      : { ...cacheState, ...(await getCommentCacheStateWithL2(cacheKey)) };
    const staleComments = resolvedCacheState.staleComments ?? (resolvedCacheState.forceRefresh ? resolvedCacheState.comments : null);
    const cachedComments = selectCachedComments(resolvedCacheState, cacheKey, cacheEpoch,
      state => getCommentByUrl(videoUrl, 'json', false, state.videoDuration > 0, state));
    const servingStale = cachedComments !== null && resolvedCacheState.comments === null;
    if (cachedComments !== null) {
      const responseData = buildDanmuResponse({
        errorCode: 0,
        success: true,
        errorMessage: "",
        count: cachedComments.length,
        comments: cachedComments
      }, shouldAttachDuration ? (resolvedCacheState.videoDuration ?? (!servingStale ? await resolveMergedDuration(url) : null)) : null);
      recordConfigEffect('COMMENT_CACHE_MINUTES', {
        label: '弹幕缓存', hit: true,
        before: { cacheKey, ttlMinutes: globals.commentCacheMinutes },
        after: { count: cachedComments.length },
      });
      phase('弹幕·缓存查询', {
        status: 'hit', reason: '弹幕缓存命中，直接返回缓存内容',
        inputs: { cacheKey }, outputs: { count: cachedComments.length },
      });
      return formatDanmuResponse(responseData, queryFormat, {
        resourceKey: stripLinkOffset(videoUrl).cleanUrl,
        cacheKey,
        cacheEpoch,
        stale: servingStale,
        cacheRevision: resolvedCacheState.revision,
      });
    }
    if (resolvedCacheState.cacheOnly) return jsonResponse({ success: false, count: 0, comments: [] }, 404);

    recordConfigEffect('COMMENT_CACHE_MINUTES', {
      label: '弹幕缓存', hit: false,
      before: { cacheKey, ttlMinutes: globals.commentCacheMinutes },
      after: { count: 0 },
    });
    phase('弹幕·缓存查询', {
      status: 'miss', reason: '弹幕缓存未命中，开始向弹幕源请求',
      inputs: { cacheKey }, outputs: { count: 0 },
    });
    markStepActive('弹幕·抓取与过滤');

    log("info", "[system] [LogVar-API] 开始从本地请求弹幕...", url);
    let danmus = [];
    const durationPromise = shouldAttachDuration ? resolveMergedDuration(url) : null;

    // 提取单链接偏移值（@秒数 / @%百分比）
    const linkMeta = stripLinkOffset(url);
    const singleUrlOffset = linkMeta.offset;
    const singleUrlOffsetPercent = linkMeta.percent;
    const cleanUrl = linkMeta.cleanUrl;
    if (singleUrlOffset !== 0) {
      log("info", `[system] [LogVar-API] 检测到链接${singleUrlOffsetPercent ? '百分比' : ''}偏移: ${singleUrlOffset}s`);
    }

    const fetchUrlDanmus = async () => {
      let fetched = [];
      // 根据URL域名判断平台并获取弹幕
      if (url.includes('.qq.com')) {
        fetched = await sourceLogContext.run('tencent', () => tencentSource.getComments(cleanUrl, "qq", segmentFlag));
      } else if (url.includes('.iqiyi.com')) {
        fetched = await sourceLogContext.run('iqiyi', () => iqiyiSource.getComments(cleanUrl, "qiyi", segmentFlag));
      } else if (url.includes('.mgtv.com')) {
        fetched = await sourceLogContext.run('mango', () => mangoSource.getComments(cleanUrl, "imgo", segmentFlag));
      } else if (url.includes('.bilibili.com') || url.includes('b23.tv')) {
        // 如果是 b23.tv 短链接，先解析为完整 URL
        let resolvedUrl = cleanUrl;
        if (resolvedUrl.includes('b23.tv')) {
          resolvedUrl = await sourceLogContext.run('bilibili', () => bilibiliSource.resolveB23Link(resolvedUrl));
        }
        fetched = await sourceLogContext.run('bilibili', () => bilibiliSource.getComments(resolvedUrl, "bilibili1", segmentFlag));
      } else if (url.includes('.youku.com')) {
        fetched = await sourceLogContext.run('youku', () => youkuSource.getComments(cleanUrl, "youku", segmentFlag));
      } else if (url.includes('.miguvideo.com')) {
        fetched = await sourceLogContext.run('migu', () => miguSource.getComments(cleanUrl, "migu", segmentFlag));
      } else if (url.includes('.sohu.com')) {
        fetched = await sourceLogContext.run('sohu', () => sohuSource.getComments(cleanUrl, "sohu", segmentFlag));
      } else if (url.includes('.le.com')) {
        fetched = await sourceLogContext.run('leshi', () => leshiSource.getComments(cleanUrl, "leshi", segmentFlag));
      } else if (url.includes('.douyin.com') || url.includes('.ixigua.com')) {
        fetched = await sourceLogContext.run('xigua', () => xiguaSource.getComments(cleanUrl, "xigua", segmentFlag));
      } else if (url.includes('.mddcloud.com.cn')) {
        fetched = await sourceLogContext.run('maiduidui', () => maiduiduiSource.getComments(cleanUrl, "maiduidui", segmentFlag));
      } else if (url.includes('.yfsp.tv')) {
        fetched = await sourceLogContext.run('aiyifan', () => aiyifanSource.getComments(cleanUrl, "aiyifan", segmentFlag));
      } else if (url.includes('5dm.dev')) {
        fetched = await sourceLogContext.run('5dm', () => fiveDmSource.getComments(cleanUrl, "5dm", segmentFlag));
      } else if (isHongguoPlayerUrl(cleanUrl)) {
        fetched = await sourceLogContext.run('hongguo', () => hongguoSource.getComments(cleanUrl, "hongguo", segmentFlag));
      } else {
        // 如果不是已知平台，尝试第三方弹幕服务器
        const urlPattern = /^(https?:\/\/)?([\w.-]+)\.([a-z]{2,})(\/.*)?$/i;
        if (urlPattern.test(cleanUrl)) {
          fetched = await sourceLogContext.run('other', () => otherSource.getComments(cleanUrl, "other_server", segmentFlag));
        }
      }
      return fetched;
    };

    let dualTrackSession = null;
    let fetchMode = 'full';
    let sharedFlight = false;
    let usedStaleFallback = false;
    const upstreamFailures = { failures: 0, lastError: null, hadSuccess: false };
    await httpFailureContext.run(upstreamFailures, async () => {
      if (segmentFlag) {
        const executed = await runCommentFetchWithoutBackgroundUpgrade(fetchUrlDanmus);
        danmus = executed.result;
        fetchMode = executed.mode;
      } else {
        try {
          const executed = await runSingleFlightCommentFetch(`url:${cacheKey}`, () => runCommentFetchWithConfiguredMode(fetchUrlDanmus));
          danmus = executed.result;
          dualTrackSession = executed.session;
          fetchMode = executed.mode;
          sharedFlight = executed.shared;
        } catch (error) {
          if (Array.isArray(staleComments) && staleComments.length > 0) {
            log('warn', `[cache] 刷新弹幕失败，回退旧缓存 (${cacheKey}, ${staleComments.length} 条): ${error?.message || error}`);
            danmus = staleComments;
            usedStaleFallback = true;
          } else {
            throw error;
          }
        }
        if (!usedStaleFallback && shouldFallbackToStaleComments(danmus, staleComments)) {
          log('warn', `[cache] 刷新弹幕数量不足 (${Array.isArray(danmus) ? danmus.length : 0} 条)，回退旧缓存 (${cacheKey}, ${staleComments.length} 条)`);
          danmus = staleComments;
          usedStaleFallback = true;
        }
      }
    });

    if (!usedStaleFallback && Array.isArray(danmus) && danmus.length === 0 && upstreamFailures.failures > 0 && !upstreamFailures.hadSuccess) {
      log('error', `[system] [LogVar-API] Upstream danmaku fetch failed (${upstreamFailures.failures} HTTP failures): ${upstreamFailures.lastError?.message || ''}`);
      phase('弹幕·抓取与过滤', {
        status: 'fail',
        reason: '上游弹幕请求均失败',
        error: upstreamFailures.lastError?.message,
      });
      return jsonResponse(
        { errorCode: 502, success: false, errorMessage: "Upstream danmaku fetch failed", count: 0, comments: [] },
        502
      );
    }

    log("info", `[system] [LogVar-API] Successfully fetched ${danmus.length} comments from URL`);

    phase('弹幕·抓取与过滤', {
      status: danmus.length === 0 ? 'empty' : 'ok',
      reason: usedStaleFallback ? '刷新失败或结果不足，已回退旧弹幕缓存' : (danmus.length === 0 ? '所有弹幕源均未返回内容' : undefined),
      inputs: { url: maskCredentialParams(cleanUrl), 链接数: String(url || '').split(MERGE_DELIMITER).filter(Boolean).length, segment: segmentFlag },
      outputs: { rawCount: stepEffectsRawDanmuCount(), count: danmus.length, linkOffset: singleUrlOffset, linkOffsetPercent: singleUrlOffsetPercent },
    });

    // 单链接偏移值应用（兜底旧缓存已含偏移）
    if (!usedStaleFallback && singleUrlOffset !== 0 && danmus && Array.isArray(danmus) && danmus.length > 0) {
      if (singleUrlOffsetPercent) {
        const maxTime = Math.max(...danmus.map(d => parseFloat(String(d.p).split(',')[0]) || 0), 0);
        danmus = applyOffset(danmus, singleUrlOffset, { usePercent: true, videoDuration: maxTime || 1 });
        log("info", `[system] [LogVar-API] 应用链接百分比偏移 ${singleUrlOffset}s (时长=${maxTime}s)`);
      } else {
        danmus = applyOffset(danmus, singleUrlOffset);
        log("info", `[system] [LogVar-API] 应用链接偏移 ${singleUrlOffset}s`);
      }
    }

    // 缓存弹幕结果（兜底旧弹幕与合并并发的复用请求不重复覆盖缓存）
    let canUpgrade = false;
    let cacheGeneration = null;
    if (!segmentFlag && !usedStaleFallback && !sharedFlight && Array.isArray(danmus) && danmus.length > 0) {
      if (isCommentCacheReusable(danmus.length) || !isCommentCacheReusable(staleComments?.length || 0)) {
        canUpgrade = canRunBackgroundFullUpgrade(danmus, fetchMode, dualTrackSession);
        const cacheTier = resolveCommentCacheTier(fetchMode);
        cacheGeneration = setCommentCache(cacheKey, danmus, {
          tier: cacheTier, expectedEpoch: cacheEpoch,
          replaceRevision: resolvedCacheState.forceRefresh ? resolvedCacheState.revision ?? null : undefined,
        });
      }
    }

    const responseDuration = durationPromise ? await durationPromise : null;
    const cachedEntry = globals.commentCache.get(cacheKey);
    if (cacheGeneration && cachedEntry?.generation === cacheGeneration && responseDuration !== null) cachedEntry.videoDuration = responseDuration;
    const responseData = buildDanmuResponse({
      errorCode: 0,
      success: true,
      errorMessage: "",
      count: danmus.length,
      comments: danmus
    }, responseDuration);
    markStepActive('弹幕·响应组装');
    phase('弹幕·响应组装', {
      status: danmus.length === 0 ? 'empty' : 'ok',
      reason: danmus.length === 0 ? '本次请求未返回任何弹幕' : undefined,
      inputs: { format: queryFormat || 'json' },
      outputs: { count: danmus.length },
    });
    const response = await formatDanmuResponse(responseData, queryFormat, {
      resourceKey: cleanUrl,
      cacheKey: (!segmentFlag && !usedStaleFallback) ? cacheKey : undefined,
      cacheEpoch,
      danAnyMode: usedStaleFallback ? 'lite' : (fetchMode === 'full' ? 'full' : 'lite'),
      skipFormatUpgrade: usedStaleFallback || sharedFlight || canUpgrade || fetchMode === 'lite',
    });

    if (!segmentFlag && !usedStaleFallback && !sharedFlight && Array.isArray(danmus) && danmus.length > 0) {
      persistCommentResult(fetchMode, cacheKey, danmus, cacheEpoch, cacheGeneration);
      if (canUpgrade) {
        scheduleCommentFullUpgrade({
          cacheKey,
          generation: cacheGeneration,
          fullBuilder: dualTrackSession.fullBuilder,
          expectedEpoch: cacheEpoch,
          estimatedCommentCount: danmus.length,
          applyPostOffsets: (fullList) => {
            if (singleUrlOffset === 0 || !Array.isArray(fullList) || fullList.length === 0) return fullList;
            if (singleUrlOffsetPercent) {
              const maxTime = Math.max(...fullList.map(d => parseFloat(String(d.p).split(',')[0]) || 0), 0);
              return applyOffset(fullList, singleUrlOffset, { usePercent: true, videoDuration: maxTime || 1 });
            }
            return applyOffset(fullList, singleUrlOffset);
          },
        });
      }
    }
    return response;
  } catch (error) {
    // 处理异常
    log("error", `[system] [LogVar-API] Failed to process comment by URL request: ${error.message}`);
    phase('弹幕·处理异常', {
      status: 'fail',
      reason: '弹幕地址处理失败',
      error: error.message,
    });
    return jsonResponse(
      { errorCode: 500, success: false, errorMessage: "Internal server error", count: 0, comments: [] },
      500
    );
  }
}

// Extracted function for GET /api/v2/segmentcomment
export async function getSegmentComment(segment, queryFormat, cacheState = null) {
  const cacheEpoch = getCommentCacheEpoch();
  const phase = createPhaseTimer();
  markStepActive('分段弹幕·请求解析');
  try {
    let url = segment.url;
    let platform = segment.type;

    // 验证URL参数
    if (!url || typeof url !== 'string') {
      log("error", "[system] [segmentcomment] Missing or invalid url parameter");
      phase('分段弹幕·请求解析', {
        status: 'fail',
        reason: '缺少或无效的 url 参数',
        inputs: { url: maskCredentialParams(url), platform },
      });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "Missing or invalid url parameter", count: 0, comments: [] },
        400
      );
    }

    url = url.trim();

    // SSRF 防护：可按 http(s) 访问的分段地址（含无 // 或反斜杠写法）必须指向公网主机；
    // custom/other/local/dandan 源的 segment.url 是纯 ID（由源处理器拼入固定 API 基址），保持原行为放行
    if (findUnsafeCommentTarget(url)) {
      log("error", "[system] [segmentcomment] URL rejected: private or non-public network target is not allowed");
      phase('分段弹幕·请求解析', {
        status: 'fail',
        reason: '链接指向环回/内网等非公网地址，已拒绝',
        inputs: { url: maskCredentialParams(url), platform },
      });
      return jsonResponse(
        { errorCode: 400, success: false, errorMessage: "URL must point to a public host", count: 0, comments: [] },
        400
      );
    }

    log("info", `[system] [segmentcomment] Processing segment comment request for URL: ${url}`);

    phase('分段弹幕·请求解析', {
      status: 'ok',
      inputs: { url: maskCredentialParams(url), platform, segmentStart: segment.segment_start, segmentEnd: segment.segment_end },
      outputs: { format: queryFormat || 'json' },
    });

    // 检查弹幕缓存（含 L2 持久化与过期兜底快照）
    markStepActive('分段弹幕·缓存查询');
    const cacheKey = buildSegmentCacheKey(segment);
    const resolvedCacheState = cacheState?.cacheKey === cacheKey ? cacheState : await getCommentCacheStateWithL2(cacheKey);
    const { staleComments } = resolvedCacheState;
    const cachedComments = selectCachedComments(resolvedCacheState, cacheKey, cacheEpoch,
      state => getSegmentComment(segment, 'json', state));
    if (cachedComments !== null) {
      const responseData = {
        errorCode: 0,
        success: true,
        errorMessage: "",
        count: cachedComments.length,
        comments: cachedComments
      };
      phase('分段弹幕·缓存查询', {
        status: 'hit', reason: '分段弹幕缓存命中',
        inputs: { cacheKey }, outputs: { count: cachedComments.length },
      });
      return formatDanmuResponse(responseData, queryFormat, {
        resourceKey: `${platform}:${stripLinkOffset(url).cleanUrl}`,
        cacheKey,
        cacheEpoch,
        stale: resolvedCacheState.comments === null,
      });
    }

    phase('分段弹幕·缓存查询', {
      status: 'miss', reason: '分段弹幕缓存未命中，开始向弹幕源请求',
      inputs: { cacheKey }, outputs: { count: 0 },
    });
    markStepActive('分段弹幕·抓取与过滤');

    log("info", `[system] [segmentcomment] 开始从本地请求分段弹幕... URL: ${url}`);
    const fetchSegmentByPlatform = async () => {
      // 根据平台调用相应的分段弹幕获取方法
      if (platform === "qq") {
        return sourceLogContext.run('tencent', () => tencentSource.getSegmentComments(segment));
      } else if (platform === "qiyi") {
        return sourceLogContext.run('iqiyi', () => iqiyiSource.getSegmentComments(segment));
      } else if (platform === "imgo") {
        return sourceLogContext.run('mango', () => mangoSource.getSegmentComments(segment));
      } else if (platform === "bilibili1") {
        return sourceLogContext.run('bilibili', () => bilibiliSource.getSegmentComments(segment));
      } else if (platform === "youku") {
        return sourceLogContext.run('youku', () => youkuSource.getSegmentComments(segment));
      } else if (platform === "migu") {
        return sourceLogContext.run('migu', () => miguSource.getSegmentComments(segment));
      } else if (platform === "sohu") {
        return sourceLogContext.run('sohu', () => sohuSource.getSegmentComments(segment));
      } else if (platform === "leshi") {
        return sourceLogContext.run('leshi', () => leshiSource.getSegmentComments(segment));
      } else if (platform === "xigua") {
        return sourceLogContext.run('xigua', () => xiguaSource.getSegmentComments(segment));
      } else if (platform === "maiduidui") {
        return sourceLogContext.run('maiduidui', () => maiduiduiSource.getSegmentComments(segment));
      } else if (platform === "aiyifan") {
        return sourceLogContext.run('aiyifan', () => aiyifanSource.getSegmentComments(segment));
      } else if (platform === "hongguo") {
        return sourceLogContext.run('hongguo', () => hongguoSource.getSegmentComments(segment));
      } else if (platform === "hanjutv") {
        return sourceLogContext.run('hanjutv', () => hanjutvSource.getSegmentComments(segment));
      } else if (platform === "bahamut") {
        return sourceLogContext.run('bahamut', () => bahamutSource.getSegmentComments(segment));
      } else if (platform === "renren") {
        return sourceLogContext.run('renren', () => renrenSource.getSegmentComments(segment));
      } else if (platform === "dandan") {
        return sourceLogContext.run('dandan', () => dandanSource.getSegmentComments(segment));
      } else if (platform === "animeko") {
        return sourceLogContext.run('animeko', () => animekoSource.getSegmentComments(segment));
      } else if (platform === "lanerc") {
        return sourceLogContext.run('lanerc', () => lanercSource.getSegmentComments(segment));
      } else if (platform === "5dm") {
        return sourceLogContext.run('5dm', () => fiveDmSource.getSegmentComments(segment));
      } else if (platform === "custom") {
        return sourceLogContext.run('custom', () => customSource.getSegmentComments(segment));
      } else if (platform === "local") {
        return sourceLogContext.run('local', () => localSource.getSegmentComments(segment));
      } else if (platform === "other_server") {
        return sourceLogContext.run('other', () => otherSource.getSegmentComments(segment));
      }
      const segmentSource = getSourceByKey(platform);
      if (segmentSource?.getSegmentComments) return sourceLogContext.run(platform, () => segmentSource.getSegmentComments(segment));
      return [];
    };

    let danmus = [];
    let dualTrackSession = null;
    let fetchMode = 'full';
    let sharedFlight = false;
    let usedStaleFallback = false;
    try {
      const executed = await runSingleFlightCommentFetch(`seg:${cacheKey}`, () => runCommentFetchWithConfiguredMode(fetchSegmentByPlatform));
      danmus = Array.isArray(executed.result) ? executed.result : [];
      dualTrackSession = executed.session;
      fetchMode = executed.mode;
      sharedFlight = executed.shared;
    } catch (error) {
      if (Array.isArray(staleComments) && staleComments.length > 0) {
        log('warn', `[cache] 刷新分段弹幕失败，回退旧缓存 (${cacheKey}, ${staleComments.length} 条): ${error?.message || error}`);
        danmus = staleComments;
        usedStaleFallback = true;
      } else {
        throw error;
      }
    }
    if (!usedStaleFallback && shouldFallbackToStaleComments(danmus, staleComments)) {
      log('warn', `[cache] 刷新分段弹幕数量不足 (${danmus.length} 条)，回退旧缓存 (${cacheKey}, ${staleComments.length} 条)`);
      danmus = staleComments;
      usedStaleFallback = true;
    }

    log("info", `[system] [segmentcomment] Successfully fetched ${danmus.length} segment comments from URL`);

    phase('分段弹幕·抓取与过滤', {
      status: danmus.length === 0 ? 'empty' : 'ok',
      reason: usedStaleFallback ? '刷新失败或结果不足，已回退旧弹幕缓存' : (danmus.length === 0 ? '该平台未返回分段弹幕' : undefined),
      inputs: { platform, url: maskCredentialParams(url) },
      outputs: { count: danmus.length },
    });

    // 缓存弹幕结果
    let canUpgrade = false;
    let cacheGeneration = null;
    if (!usedStaleFallback && !sharedFlight && danmus.length > 0) {
      if (isCommentCacheReusable(danmus.length) || !isCommentCacheReusable(staleComments?.length || 0)) {
        canUpgrade = canRunBackgroundFullUpgrade(danmus, fetchMode, dualTrackSession);
        const cacheTier = resolveCommentCacheTier(fetchMode);
        cacheGeneration = setCommentCache(cacheKey, danmus, {
          tier: cacheTier, expectedEpoch: cacheEpoch,
          replaceRevision: resolvedCacheState.forceRefresh ? resolvedCacheState.revision ?? null : undefined,
        });
      }
    }

    const responseData = {
      errorCode: 0,
      success: true,
      errorMessage: "",
      count: danmus.length,
      comments: danmus
    };
    markStepActive('分段弹幕·响应组装');
    phase('分段弹幕·响应组装', {
      status: danmus.length === 0 ? 'empty' : 'ok',
      inputs: { format: queryFormat || 'json' },
      outputs: { count: danmus.length },
    });
    const response = await formatDanmuResponse(responseData, queryFormat, {
      resourceKey: `${platform}:${stripLinkOffset(url).cleanUrl}`,
      cacheKey: !usedStaleFallback ? cacheKey : undefined,
      cacheEpoch,
      danAnyMode: usedStaleFallback ? 'lite' : (fetchMode === 'full' ? 'full' : 'lite'),
      skipFormatUpgrade: usedStaleFallback || sharedFlight || canUpgrade || fetchMode === 'lite',
    });

    if (!usedStaleFallback && !sharedFlight && danmus.length > 0) {
      persistCommentResult(fetchMode, cacheKey, danmus, cacheEpoch, cacheGeneration);
      if (canUpgrade) {
        scheduleCommentFullUpgrade({
          cacheKey,
          generation: cacheGeneration,
          fullBuilder: dualTrackSession.fullBuilder,
          expectedEpoch: cacheEpoch,
          estimatedCommentCount: danmus.length,
        });
      }
    }
    return response;
  } catch (error) {
    // 处理异常
    log("error", `[system] [segmentcomment] Failed to process segment comment request: ${error.message}`);
    phase('分段弹幕·处理异常', {
      status: 'fail',
      reason: '分段弹幕处理失败',
      error: error.message,
    });
    return jsonResponse(
      { errorCode: 500, success: false, errorMessage: "Internal server error", count: 0, comments: [] },
      500
    );
  }
}
