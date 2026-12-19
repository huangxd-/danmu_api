import { globals } from '../configs/globals.js';
import { log } from './log-util.js';
import { normalizeFavoriteSchedule } from './favorite-schedule-util.js';
import { extractYear } from './common-util.js';

// =====================
// 永久收藏缓存工具：条目归一化、序列化恢复、标题索引匹配与增删刷新
// =====================

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const timestamp = Number(entry.timestamp) || Date.now();
  return {
    results: Array.isArray(entry.results) ? entry.results : [],
    details: Array.isArray(entry.details) ? entry.details : [],
    timestamp,
    // 旧缓存只有 timestamp；将其作为最近一次生成收藏快照的时间兼容恢复。
    lastRefreshAt: Number(entry.lastRefreshAt) || timestamp,
    refreshSchedule: normalizeFavoriteSchedule(entry.refreshSchedule),
    ...(entry.fileIdentity && typeof entry.fileIdentity.title === 'string' && Number.isInteger(entry.fileIdentity.year)
      ? { fileIdentity: {
        title: entry.fileIdentity.title, year: entry.fileIdentity.year,
        ...(Number.isInteger(entry.fileIdentity.season) && entry.fileIdentity.season >= 0 ? { season: entry.fileIdentity.season } : {})
      } } : {})
  };
}

function toFavoriteMap(value) {
  if (value instanceof Map) return new Map(value);

  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = {};
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return new Map();
  }

  const entries = Object.entries(parsed)
    .map(([keyword, entry]) => [String(keyword).trim(), normalizeEntry(entry)])
    .filter(([keyword, entry]) => keyword && entry);
  return new Map(entries);
}

// 从持久化快照恢复收藏。serverless 环境可不调用，继续使用实例内存。
export function loadFavorites(value = {}) {
  globals.favoriteCache = toFavoriteMap(value);
  markFavoriteCacheChanged();
  log('info', `[system] [favorite] Restored ${globals.favoriteCache.size} favorite entries`);
  return globals.favoriteCache;
}

// 返回可由 cache-util 持久化的普通对象快照。
export function saveFavorites() {
  if (!(globals.favoriteCache instanceof Map)) globals.favoriteCache = new Map();
  return Object.fromEntries(globals.favoriteCache.entries());
}

// 去掉关键词末尾的季节后缀 _S{n}，得到用于兜底匹配的剧名。
export function stripSeasonSuffix(keyword) {
  return String(keyword || '').replace(/_S\d+$/i, '').trim();
}

export function fileFavoriteKey(title, year) {
  return `${title} (${year})`;
}

export function favoriteSeasonConstraint(keyword, entry) {
  const suffix = String(keyword || '').match(/_S(\d+)$/i);
  return suffix ? Number(suffix[1]) : entry?.fileIdentity?.season ?? null;
}

export function acceptsFavoriteRequest(keyword, entry, year, season = null) {
  if (!year || !entry?.fileIdentity) return true;
  const constraint = favoriteSeasonConstraint(keyword, entry);
  return entry.fileIdentity.year === year && (season === null || constraint === null || constraint === season);
}

export function resolveFileFavorite(title, year, season, legacyTitles = []) {
  const exactTitles = [...new Set([...legacyTitles, fileFavoriteKey(title, year)])];
  for (const scoped of [true, false]) {
    for (const name of exactTitles) {
      const keyword = scoped ? `${name}_S${season}` : name;
      const entry = globals.favoriteCache.get(keyword);
      if (entry && acceptsFavoriteRequest(keyword, entry, year, season)) return { keyword, entry };
    }
    for (const [keyword, entry] of globals.favoriteCache) {
      const constraint = favoriteSeasonConstraint(keyword, entry);
      if (entry.fileIdentity?.title === title && entry.fileIdentity.year === year
          && (scoped ? constraint === season : constraint === null)) return { keyword, entry };
    }
  }
  for (const key of [`${title}_S${season}`, title]) {
    const entry = globals.favoriteCache.get(key);
    if (!entry?.fileIdentity && entry?.results?.length && entry.results.every(anime => extractYear(anime.animeTitle) === year)) return { keyword: key, entry };
  }
  return null;
}

function getEntryTitles(keyword, entry) {
  const titles = new Set([stripSeasonSuffix(keyword)]);
  for (const anime of Array.isArray(entry?.results) ? entry.results : []) {
    const title = stripSeasonSuffix(anime?.animeTitle);
    if (title) titles.add(title);
  }
  return [...titles].filter(title => title.length >= 2);
}

// 标题反查索引：以标题为键定位收藏，收藏表大时避免每次搜索全表扫描；
// 以版本号让索引在任意写操作后失效，读路径惰性重建
let favoriteTitleIndex = null;
let favoriteTitleIndexVersion = 0;
let favoriteCacheVersion = 0;

function markFavoriteCacheChanged() {
  favoriteCacheVersion++;
}

// 同一标题可能挂在多个收藏上（年份等约束各不相同），索引值保留全部候选关键字，
// 消费方按收藏表迭代顺序过滤，与线性扫描的首个命中语义一致
function getFavoriteTitleIndex() {
  if (favoriteTitleIndex && favoriteTitleIndexVersion === favoriteCacheVersion) {
    return favoriteTitleIndex;
  }
  const index = new Map();
  if (globals.favoriteCache instanceof Map) {
    for (const [favoriteKeyword, entry] of globals.favoriteCache.entries()) {
      // 收藏键去季后缀的精确标题不受最短长度限制（与精确相等匹配分支一致）；
      // results 中的标题沿用 getEntryTitles 的最短长度过滤，避免短关键词误复用
      const titles = new Set(getEntryTitles(favoriteKeyword, entry));
      const exactTitle = stripSeasonSuffix(favoriteKeyword);
      if (exactTitle) titles.add(exactTitle);
      for (const title of titles) {
        const keywords = index.get(title);
        if (keywords) keywords.push(favoriteKeyword);
        else index.set(title, [favoriteKeyword]);
      }
    }
  }
  favoriteTitleIndex = index;
  favoriteTitleIndexVersion = favoriteCacheVersion;
  return index;
}

// 搜索只能用完整标题命中收藏，避免短关键词误复用更长标题的收藏结果。
// 季度缓存键和收藏结果中的完整标题仍视为同一部剧。
export function resolveFavoriteForSearchKeyword(keyword, year = null) {
  const key = String(keyword || '').trim();
  if (!key || !(globals.favoriteCache instanceof Map) || globals.favoriteCache.size === 0) return null;

  const season = key.match(/_S(\d+)$/i)?.[1];
  const accepts = (keyword, entry) => acceptsFavoriteRequest(keyword, entry, year, season === undefined ? null : Number(season));
  if (globals.favoriteCache.has(key) && accepts(key, globals.favoriteCache.get(key))) {
    return { keyword: key, entry: globals.favoriteCache.get(key) };
  }

  const queryTitle = stripSeasonSuffix(key);
  if (!queryTitle) return null;

  for (const favoriteKeyword of getFavoriteTitleIndex().get(queryTitle) || []) {
    const entry = globals.favoriteCache.get(favoriteKeyword);
    if (entry && accepts(favoriteKeyword, entry)) {
      return { keyword: favoriteKeyword, entry };
    }
  }
  return null;
}

// 先精确匹配关键词，再按收藏键和收藏结果中的剧名做包含兜底。
export function resolveFavoriteForKeyword(keyword) {
  const key = String(keyword || '').trim();
  if (!key || !(globals.favoriteCache instanceof Map) || globals.favoriteCache.size === 0) return null;

  if (globals.favoriteCache.has(key)) {
    return { keyword: key, entry: globals.favoriteCache.get(key) };
  }

  const queryTitle = stripSeasonSuffix(key);
  if (queryTitle.length < 2) return null;

  for (const [favoriteKeyword, entry] of globals.favoriteCache.entries()) {
    const matched = getEntryTitles(favoriteKeyword, entry).some(title =>
      queryTitle.includes(title) || title.includes(queryTitle)
    );
    if (matched) return { keyword: favoriteKeyword, entry };
  }
  return null;
}

export function addFavorite(keyword, results, details = []) {
  const key = String(keyword || '').trim();
  if (!key) return null;
  if (!(globals.favoriteCache instanceof Map)) globals.favoriteCache = new Map();

  const now = Date.now();
  const entry = normalizeEntry({ results, details, timestamp: now, lastRefreshAt: now });
  globals.favoriteCache.set(key, entry);
  markFavoriteCacheChanged();
  log('info', `[system] [favorite] Added favorite "${key}" with ${entry.results.length} results`);
  return entry;
}

export function removeFavorite(keyword) {
  const resolved = resolveFavoriteForKeyword(keyword);
  if (!resolved) return false;

  globals.favoriteCache.delete(resolved.keyword);
  markFavoriteCacheChanged();
  log('info', `[system] [favorite] Removed favorite "${resolved.keyword}"`);
  return true;
}

// 用强制搜索得到的新快照覆盖收藏，保留原收藏键以避免刷新时产生重复项。
export function refreshFavorite(keyword, results, details = []) {
  const resolved = resolveFavoriteForKeyword(keyword);
  const key = resolved?.keyword || stripSeasonSuffix(keyword);
  if (!key) return null;

  const now = Date.now();
  const entry = normalizeEntry({
    results,
    details,
    timestamp: Number(resolved?.entry?.timestamp) || now,
    lastRefreshAt: now,
    refreshSchedule: resolved?.entry?.refreshSchedule || null,
    ...(resolved?.entry?.fileIdentity && { fileIdentity: resolved.entry.fileIdentity })
  });
  if (!(globals.favoriteCache instanceof Map)) globals.favoriteCache = new Map();
  globals.favoriteCache.set(key, entry);
  markFavoriteCacheChanged();
  log('info', `[system] [favorite] Refreshed favorite "${key}" with ${entry.results.length} results`);
  return entry;
}

export function listFavorites() {
  if (!(globals.favoriteCache instanceof Map)) return [];

  const items = [];
  for (const [keyword, entry] of globals.favoriteCache.entries()) {
    const results = Array.isArray(entry?.results) ? entry.results : [];
    const primary = results[0] || {};
    const sources = [...new Set(results.map(anime => anime?.source).filter(Boolean))];
    const episodeCount = results.reduce((sum, anime) => sum + (Number(anime?.episodeCount) || 0), 0);

    items.push({
      keyword,
      animeTitle: keyword,
      source: sources.join('、'),
      sources,
      imageUrl: primary.imageUrl || '',
      episodeCount,
      resultsCount: results.length,
      timestamp: Number(entry?.timestamp) || 0,
      lastRefreshAt: Number(entry?.lastRefreshAt) || Number(entry?.timestamp) || 0,
      refreshSchedule: normalizeFavoriteSchedule(entry?.refreshSchedule)
    });
  }

  return items.sort((a, b) => b.lastRefreshAt - a.lastRefreshAt);
}

// 兼容内部旧调用名称。
export function getFavoriteEntry(keyword) {
  return globals.favoriteCache instanceof Map ? globals.favoriteCache.get(String(keyword || '').trim()) || null : null;
}

export function getFavoriteEntryForKeyword(keyword) {
  return resolveFavoriteForKeyword(keyword)?.entry || null;
}
