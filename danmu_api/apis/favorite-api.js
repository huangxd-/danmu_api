import { globals } from '../configs/globals.js';
import { getSearchCache, setSearchCache, updateLocalCaches, removeRelatedSearchCaches } from '../utils/cache-util.js';
import { jsonResponse } from '../utils/http-util.js';
import { log } from '../utils/log-util.js';
import { createPhaseTimer, markStepActive, recordConfigEffect, traceStep } from '../utils/pipeline-trace.js';
import { simplized } from '../utils/zh-util.js';
import { parseFileName } from '../utils/common-util.js';
import {
  addFavorite,
  listFavorites,
  refreshFavorite,
  removeFavorite,
  resolveFavoriteForKeyword,
  resolveFileFavorite,
  fileFavoriteKey,
  favoriteSeasonConstraint,
  stripSeasonSuffix
} from '../utils/favorite-util.js';
import { extractTitleSeasonEpisode, resolveFileTitleMapping, validateFavoriteRefresh, searchAnime } from './dandan-api.js';
import { createFavoriteSchedule } from '../utils/favorite-schedule-util.js';

const favoriteRefreshLocks = new Set();

function prepareFavoriteTitle(title) {
  if (globals.animeTitleSimplified) title = simplized(title);
  if (globals.titleNoiseFilter) title = title.replace(globals.titleNoiseFilter, '').trim();
  return title;
}

async function resolveTitleForFavorite(fileName) {
  const { cleanFileName } = parseFileName(fileName);
  const parsed = await extractTitleSeasonEpisode(cleanFileName);
  let { title, season, episode, year } = parsed;

  const mapped = resolveFileTitleMapping(parsed);
  title = prepareFavoriteTitle(mapped || title);

  const fileIdentity = !mapped && year && Number.isInteger(season) && season >= 0 && episode > 0 ? { title, year } : null;
  const legacyTitles = !mapped && parsed.legacyRequestTitle
    ? [...new Set([prepareFavoriteTitle(parsed.legacyRequestTitle), parsed.legacyRequestTitle])] : [];
  const existing = fileIdentity ? resolveFileFavorite(title, year, season, legacyTitles) : null;
  const favoriteName = existing?.keyword || (fileIdentity ? fileFavoriteKey(title, year) : title);
  const constraint = favoriteSeasonConstraint(favoriteName, existing?.entry);
  if (fileIdentity && constraint !== null) fileIdentity.season = constraint;
  return { title, season, episode, year, fileIdentity, favoriteName, existing };
}

function buildFavoriteSearchUrl(baseUrl, keyword, season, episode) {
  const searchUrl = new URL(baseUrl);
  searchUrl.pathname = searchUrl.pathname.replace(/\/api\/v2\/.*$/, '/api/v2/search/anime');
  searchUrl.search = '';
  searchUrl.searchParams.set('keyword', keyword || '');
  if (season !== undefined && season !== null) searchUrl.searchParams.set('season', String(season));
  if (episode !== undefined && episode !== null) searchUrl.searchParams.set('episode', String(episode));
  return searchUrl;
}

function cacheKeyFor(title, season) {
  return season !== null && season !== undefined ? `${title}_S${season}` : title;
}

function detailsFromMap(detailsMap) {
  return [...new Set(detailsMap instanceof Map ? detailsMap.values() : [])];
}

export async function persistFavorites() {
  if (globals.localCacheValid) await updateLocalCaches();
  if (globals.redisValid) {
    const { updateRedisCaches } = await import('../utils/redis-util.js');
    await updateRedisCaches();
  }
}

async function findSearchEntry(cacheKey, title, season, episode, url, year = null, existing = null) {
  if (existing) return existing.entry;
  const detailsMap = new Map();
  const cachedResults = year ? null : getSearchCache(cacheKey, detailsMap);
  if (cachedResults !== null) {
    return { results: cachedResults, details: detailsFromMap(detailsMap) };
  }

  const searchUrl = buildFavoriteSearchUrl(url, title, season, episode);
  const searchResponse = await searchAnime(searchUrl, null, null, detailsMap, null, false, null, year ? { year, titles: [] } : null);
  const searchData = await searchResponse.json();
  if (!searchData?.success || !Array.isArray(searchData.animes) || searchData.animes.length === 0) return null;

  const stored = !year && globals.searchCache instanceof Map ? globals.searchCache.get(cacheKey) : null;
  return {
    results: stored?.results || searchData.animes,
    details: stored?.details || detailsFromMap(detailsMap)
  };
}

export async function handleFavoriteAdd(req, url) {
  const phase = createPhaseTimer();
  markStepActive('收藏·参数解析');
  try {
    const body = await req.json();
    const requestedKeyword = String(body?.keyword || '').trim();
    const fileName = String(body?.fileName || '').trim();
    if (!requestedKeyword && !fileName) {
      phase('收藏·参数解析', { status: 'fail', reason: '缺少 keyword 或 fileName 参数' });
      return jsonResponse({ success: false, message: '缺少 keyword 或 fileName 参数' }, 400);
    }

    let title;
    let season = null;
    let episode = null;
    let year = null;
    let fileContext = null;
    if (requestedKeyword) {
      title = requestedKeyword;
      if (globals.animeTitleSimplified) {
        const simplified = simplized(title);
        if (simplified !== title) {
          recordConfigEffect('ANIME_TITLE_SIMPLIFIED', {
            label: '剧名繁转简', hit: true, before: { title }, after: { title: simplified },
          });
          title = simplified;
        }
      }
      if (globals.titleNoiseFilter) {
        const cleaned = title.replace(globals.titleNoiseFilter, '').trim();
        if (cleaned !== title) {
          recordConfigEffect('TITLE_NOISE_FILTER', {
            label: '剧名杂音清理', hit: true, before: { title }, after: { title: cleaned },
          });
          title = cleaned;
        }
      }
    } else {
      fileContext = await resolveTitleForFavorite(fileName);
      ({ title, season, episode, year } = fileContext);
    }
    if (!title) {
      phase('收藏·参数解析', { status: 'fail', reason: '无法从文件名解析出剧名', inputs: { fileName } });
      return jsonResponse({ success: false, message: '无法解析剧名' }, 400);
    }

    phase('收藏·参数解析', {
      status: 'ok',
      inputs: { keyword: requestedKeyword, fileName },
      outputs: { title, season, episode },
    });

    markStepActive('收藏·缓存查找');
    const cacheKey = cacheKeyFor(title, season);
    const entry = await findSearchEntry(cacheKey, title, season, episode, url, Number.isInteger(season) && season >= 0 && episode > 0 ? year : null, fileContext?.existing);
    if (!entry?.results?.length) {
      phase('收藏·缓存查找', {
        status: 'miss', reason: '未找到该剧集的搜索结果，无法收藏',
        inputs: { cacheKey }, outputs: { count: 0 },
      });
      return jsonResponse({ success: false, message: '未找到该剧集搜索结果，无法收藏' }, 404);
    }

    phase('收藏·缓存查找', {
      status: 'hit', reason: '命中搜索缓存，可用于收藏',
      inputs: { cacheKey },
      // 该数量是可供收藏的候选数，不用 count 以免诊断按收藏条数表述
      outputs: { 可用候选数: entry.results.length },
    });

    const favoriteName = requestedKeyword || fileContext.favoriteName;
    const saved = fileContext?.existing ? fileContext.existing.entry : addFavorite(favoriteName, entry.results, entry.details);
    if (fileContext?.fileIdentity) saved.fileIdentity = fileContext.fileIdentity;
    await persistFavorites();
    markStepActive('收藏·写入');
    phase('收藏·写入', {
      status: 'ok',
      reason: '已收藏',
      inputs: { favoriteName },
      // 写入步骤的 count 是候选剧集数而非收藏条数，用明确字段名避免诊断误读为「返回 N 条收藏」
      outputs: { 写入剧集数: entry.results.length },
    });
    return jsonResponse({
      success: true,
      message: `已收藏「${favoriteName}」`,
      keyword: favoriteName,
      animeTitle: favoriteName,
      imageUrl: entry.results[0]?.imageUrl || '',
      isFavorite: true
    });
  } catch (error) {
    log('error', `[system] [favorite] add failed: ${error.message}`);
    phase('收藏·新增', { status: 'fail', reason: '收藏失败', error: error.message });
    return jsonResponse({ success: false, message: `收藏失败: ${error.message}` }, 500);
  }
}

export function handleFavoriteList() {
  const listStartedAt = Date.now();
  // Node/Docker 可以使用本地文件缓存；无持久化存储的 serverless 实例
  // 会在冷启动或实例切换后丢失收藏，因此不向前端开放收藏写入按钮。
  const favoriteSupported = globals.deployPlatform === 'node' || globals.redisValid === true;
  const favorites = listFavorites();
  traceStep('收藏·列表', listStartedAt, {
    status: 'ok',
    inputs: { favoriteSupported },
    outputs: { count: favorites.length },
  });
  return jsonResponse({
    success: true,
    favoriteSupported,
    favoriteSupportMessage: favoriteSupported
      ? ''
      : '当前云部署未配置 Redis，收藏功能不可用。请配置 UPSTASH_REDIS_REST_URL 和 UPSTASH_REDIS_REST_TOKEN 后重新部署。',
    // Loon 插件由 cron 脚本跑到期刷新，与 Node 的进程内定时器等价
    scheduledRefreshSupported: globals.deployPlatform === 'node' || globals.deployPlatform === 'loon',
    favorites
  });
}

export async function handleFavoriteSchedule(req) {
  const scheduleStartedAt = Date.now();
  if (globals.deployPlatform !== 'node' && globals.deployPlatform !== 'loon') {
    traceStep('收藏·定时刷新', scheduleStartedAt, { status: 'skip', reason: '定时刷新仅支持 Node/Docker 或 Loon 插件部署' });
    return jsonResponse({ success: false, message: '定时刷新仅支持 Node/Docker 或 Loon 插件部署' }, 501);
  }

  try {
    const body = await req.json();
    const keyword = String(body?.keyword || '').trim();
    if (!keyword) {
      traceStep('收藏·定时刷新', scheduleStartedAt, { status: 'fail', reason: '缺少 keyword 参数' });
      return jsonResponse({ success: false, message: '缺少 keyword 参数' }, 400);
    }

    const resolved = resolveFavoriteForKeyword(keyword);
    if (!resolved) {
      traceStep('收藏·定时刷新', scheduleStartedAt, { status: 'miss', reason: '未找到该收藏', inputs: { keyword } });
      return jsonResponse({ success: false, message: '未找到该收藏' }, 404);
    }

    if (body.schedule === null) {
      resolved.entry.refreshSchedule = null;
      await persistFavorites();
      traceStep('收藏·定时刷新', scheduleStartedAt, {
        status: 'ok', reason: '关闭定时刷新',
        inputs: { keyword, schedule: null },
        outputs: { refreshSchedule: null },
      });
      return jsonResponse({ success: true, message: '已关闭定时刷新', refreshSchedule: null });
    }

    const created = createFavoriteSchedule(body.schedule);
    if (!created.valid) {
      traceStep('收藏·定时刷新', scheduleStartedAt, { status: 'fail', reason: created.message, inputs: { keyword, schedule: body.schedule } });
      return jsonResponse({ success: false, message: created.message }, 400);
    }
    resolved.entry.refreshSchedule = created.value;
    await persistFavorites();
    traceStep('收藏·定时刷新', scheduleStartedAt, {
      status: 'ok', reason: '设置定时刷新',
      inputs: { keyword, schedule: body.schedule },
      outputs: { refreshSchedule: created.value },
    });
    return jsonResponse({
      success: true,
      message: '定时刷新设置成功',
      refreshSchedule: created.value
    });
  } catch (error) {
    log('error', `[system] [favorite] schedule failed: ${error.message}`);
    traceStep('收藏·定时刷新', scheduleStartedAt, {
      status: 'fail', reason: '设置定时刷新失败', error: error.message,
    });
    return jsonResponse({ success: false, message: `设置定时刷新失败: ${error.message}` }, 500);
  }
}

export async function handleFavoriteRemove(req) {
  const phase = createPhaseTimer();
  markStepActive('收藏·删除');
  try {
    const body = await req.json();
    let keyword = String(body?.keyword || body?.title || body?.fileName || '').trim();
    if (!keyword) {
      phase('收藏·删除', { status: 'fail', reason: '缺少 keyword 参数' });
      return jsonResponse({ success: false, message: '缺少 keyword 参数' }, 400);
    }

    if (body?.fileName && !body?.keyword && !body?.title) {
      const parsed = await resolveTitleForFavorite(keyword);
      if (parsed.fileIdentity && !parsed.existing) return jsonResponse({ success: false, message: '未找到该收藏' }, 404);
      keyword = parsed.favoriteName;
    }

    const resolved = resolveFavoriteForKeyword(keyword);
    if (!resolved || !removeFavorite(resolved.keyword)) {
      phase('收藏·删除', { status: 'miss', reason: '未找到该收藏', inputs: { keyword } });
      return jsonResponse({ success: false, message: '未找到该收藏' }, 404);
    }

    removeRelatedSearchCaches(resolved.keyword, { searchTitle: resolved.entry.fileIdentity?.title });
    await persistFavorites();
    phase('收藏·删除', {
      status: 'ok',
      reason: '已删除收藏',
      inputs: { keyword },
      outputs: { removed: resolved.keyword },
    });
    return jsonResponse({ success: true, message: '已删除收藏' });
  } catch (error) {
    log('error', `[system] [favorite] remove failed: ${error.message}`);
    phase('收藏·删除', { status: 'fail', reason: '删除收藏失败', error: error.message });
    return jsonResponse({ success: false, message: `删除收藏失败: ${error.message}` }, 500);
  }
}

async function refreshFavoriteResolved(fileName, requestedKeyword, url) {
    let title;
    let season = null;
    let episode = null;
    let cacheKey;
    if (fileName) {
      const parsed = await resolveTitleForFavorite(fileName);
      ({ title, season, episode } = parsed);
      cacheKey = parsed.favoriteName;
    } else {
      const resolved = resolveFavoriteForKeyword(requestedKeyword);
      cacheKey = resolved?.keyword || requestedKeyword;
      title = resolved?.entry.fileIdentity?.title || stripSeasonSuffix(cacheKey);
    }

    const resolved = resolveFavoriteForKeyword(cacheKey);
    if (!resolved) {
      const error = new Error('未找到该收藏');
      error.status = 404;
      throw error;
    }
    const previousEntry = resolved.entry;
    const identity = previousEntry.fileIdentity;
    const constraint = identity ? favoriteSeasonConstraint(resolved.keyword, previousEntry) : null;
    if (constraint !== null) season = constraint;

    const detailsMap = new Map();
    const searchUrl = buildFavoriteSearchUrl(url, title, season, episode);
    const searchResponse = await searchAnime(searchUrl, null, null, detailsMap, null, true, null, identity ? { deferCacheWrite: true } : null);
    const searchData = await searchResponse.json();
    if (!searchData?.success || !Array.isArray(searchData.animes) || searchData.animes.length === 0) {
      const error = new Error('刷新失败：未找到该剧集搜索结果');
      error.status = 404;
      throw error;
    }

    const validationEntry = identity && constraint !== null
      ? { ...previousEntry, fileIdentity: { ...identity, season: constraint } } : previousEntry;
    const results = validateFavoriteRefresh(validationEntry, searchData.animes, detailsMap, season, episode);
    if (!results.length) throw Object.assign(new Error('刷新失败：无法确认原收藏的剧名、季度和年份版本，已保留旧快照'), { status: 404 });
    if (globals.favoriteCache.get(resolved.keyword) !== previousEntry) throw Object.assign(new Error('收藏在刷新期间发生变化，请重试'), { status: 409 });
    if (identity) {
      const identities = new Set(results.map(anime => `${anime.source}:${anime.bangumiId || anime.animeId}`));
      for (const [key, anime] of detailsMap) {
        if (!identities.has(`${anime.source}:${anime.bangumiId || anime.animeId}`)) detailsMap.delete(key);
      }
      removeRelatedSearchCaches(title, { matchOnly: true });
      setSearchCache(cacheKeyFor(title, season), results, detailsMap);
    }
    const stored = !identity && globals.searchCache instanceof Map ? globals.searchCache.get(cacheKeyFor(title, season)) : null;
    refreshFavorite(cacheKey, stored?.results || results, stored?.details || detailsFromMap(detailsMap));
    const animeTitle = results[0]?.animeTitle || title;
    return { cacheKey, animeTitle };
}

export async function refreshFavoriteByKeyword(keyword, url, { persist = true } = {}) {
  const resolved = resolveFavoriteForKeyword(keyword);
  const lockKey = resolved?.keyword || String(keyword || '').trim();
  if (!lockKey) throw Object.assign(new Error('未找到该收藏'), { status: 404 });
  if (favoriteRefreshLocks.has(lockKey)) {
    throw Object.assign(new Error('该收藏正在刷新，请稍后再试'), { status: 409 });
  }

  favoriteRefreshLocks.add(lockKey);
  try {
    const result = await refreshFavoriteResolved('', lockKey, url);
    if (persist) await persistFavorites();
    return result;
  } finally {
    favoriteRefreshLocks.delete(lockKey);
  }
}

export async function handleFavoriteRefresh(req, url) {
  const phase = createPhaseTimer();
  markStepActive('收藏·刷新');
  try {
    const body = await req.json();
    const fileName = String(body?.fileName || '').trim();
    const requestedKeyword = String(body?.keyword || '').trim();
    if (!fileName && !requestedKeyword) {
      phase('收藏·刷新', { status: 'fail', reason: '缺少 fileName 或 keyword 参数' });
      return jsonResponse({ success: false, message: '缺少 fileName 或 keyword 参数' }, 400);
    }

    let result;
    if (requestedKeyword) {
      result = await refreshFavoriteByKeyword(requestedKeyword, url);
    } else {
      const parsed = await resolveTitleForFavorite(fileName);
      const lockKey = parsed.fileIdentity ? parsed.existing?.keyword : resolveFavoriteForKeyword(parsed.favoriteName)?.keyword;
      if (!lockKey) {
        phase('收藏·刷新', { status: 'miss', reason: '未找到该收藏', inputs: { fileName } });
        return jsonResponse({ success: false, message: '未找到该收藏' }, 404);
      }
      if (favoriteRefreshLocks.has(lockKey)) {
        phase('收藏·刷新', { status: 'fail', reason: '该收藏正在刷新，请稍后再试', inputs: { keyword: lockKey } });
        return jsonResponse({ success: false, message: '该收藏正在刷新，请稍后再试' }, 409);
      }
      favoriteRefreshLocks.add(lockKey);
      try {
        result = await refreshFavoriteResolved(fileName, '', url);
        await persistFavorites();
      } finally {
        favoriteRefreshLocks.delete(lockKey);
      }
    }
    phase('收藏·刷新', {
      status: 'ok',
      reason: '已刷新收藏',
      inputs: { keyword: requestedKeyword, fileName },
      outputs: { animeTitle: result.animeTitle },
    });
    return jsonResponse({ success: true, message: `已刷新收藏「${result.animeTitle}」` });
  } catch (error) {
    log('error', `[system] [favorite] refresh failed: ${error.message}`);
    // refreshFavoriteByKeyword 以带 status 的错误表达未找到与并发刷新，统一在此留痕
    const reason = error.status === 404
      ? '未找到该收藏'
      : error.status === 409
        ? '该收藏正在刷新，请稍后再试'
        : '刷新收藏失败';
    phase('收藏·刷新', {
      status: error.status === 409 ? 'fail' : 'miss',
      reason,
      error: error.message,
    });
    return jsonResponse({ success: false, message: `刷新收藏失败: ${error.message}` }, error.status || 500);
  }
}
