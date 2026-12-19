import { Globals } from '../danmu_api/configs/globals.js';
import { addAnime, findAnimeById, findEpisodeById } from '../danmu_api/utils/cache-util.js';
import { log } from '../danmu_api/utils/log-util.js';
import { simplized } from '../danmu_api/utils/zh-util.js';
import { SPLIT_SOURCES } from 'virtual:split-sources';

const wv = typeof widgetVersion !== 'undefined' ? widgetVersion : Globals.VERSION;
const widgetId = typeof __FORWARD_SPLIT_ID__ !== 'undefined' ? __FORWARD_SPLIT_ID__ : 'forward.danmu.split';
const widgetTitle = typeof __FORWARD_SPLIT_TITLE__ !== 'undefined' ? __FORWARD_SPLIT_TITLE__ : '弹幕分包';
const widgetDescription = typeof __FORWARD_SPLIT_DESCRIPTION__ !== 'undefined' ? __FORWARD_SPLIT_DESCRIPTION__ : '独立弹幕源插件（dan-any 纯 JS 内置）';
const extraGlobalParams = typeof __FORWARD_SPLIT_EXTRA_PARAMS__ !== 'undefined' ? __FORWARD_SPLIT_EXTRA_PARAMS__ : [];

const sourceInstances = new Map();
for (const meta of SPLIT_SOURCES) {
  sourceInstances.set(meta.key, meta.create());
}
const primaryMeta = SPLIT_SOURCES[0];

const SEGMENT_CACHE_KEY_PREFIX = `fwd.split.seg.${widgetId}`;
const segmentMemoryCache = new Map();

function buildSegmentCacheKey(params) {
  const id = params.tmdbId || params.title || 'default';
  const season = params.season ?? '';
  const episode = params.episode ?? '';
  return `${SEGMENT_CACHE_KEY_PREFIX}:${id}:${season}:${episode}`;
}

function readSegmentRecord(key) {
  const mem = segmentMemoryCache.get(key);
  if (mem) return mem;
  try {
    if (typeof Widget !== 'undefined' && Widget?.storage?.get) {
      const raw = Widget.storage.get(key);
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && Array.isArray(parsed.segmentList)) {
          segmentMemoryCache.set(key, parsed);
          return parsed;
        }
      }
    }
  } catch {
    // Ignore storage read errors.
  }
  return null;
}

function writeSegmentRecord(key, record) {
  segmentMemoryCache.set(key, record);
  try {
    if (typeof Widget !== 'undefined' && Widget?.storage?.set) {
      Widget.storage.set(key, JSON.stringify(record));
    }
  } catch {
    // Ignore storage write errors.
  }
}

function initFromParams(params = {}) {
  const env = {
    SOURCE_ORDER: params.sourceOrder || SPLIT_SOURCES.map(s => s.key).join(','),
  };
  if (params.bilibiliCookie !== undefined) env.BILIBILI_COOKIE = params.bilibiliCookie;
  if (params.proxyUrl !== undefined) env.PROXY_URL = params.proxyUrl;
  if (params.tmdbApiKey !== undefined) env.TMDB_API_KEY = params.tmdbApiKey;
  if (params.dandanplayAccount !== undefined) env.DANDANPLAY_ACCOUNT = params.dandanplayAccount;
  if (params.dandanplayPassword !== undefined) env.DANDANPLAY_PASSWORD = params.dandanplayPassword;
  if (params.customSourceApiUrl !== undefined) env.CUSTOM_SOURCE_API_URL = params.customSourceApiUrl;
  if (params.otherServer !== undefined) env.OTHER_SERVER = params.otherServer;
  if (params.blockedWords !== undefined) env.BLOCKED_WORDS = params.blockedWords;
  if (params.groupMinute !== undefined) env.GROUP_MINUTE = params.groupMinute;
  if (params.danmuLimit !== undefined) env.DANMU_LIMIT = params.danmuLimit;
  if (params.danmuSimplifiedTraditional !== undefined) env.DANMU_SIMPLIFIED_TRADITIONAL = params.danmuSimplifiedTraditional;
  if (params.convertTopBottomToScroll !== undefined) env.CONVERT_TOP_BOTTOM_TO_SCROLL = params.convertTopBottomToScroll;
  if (params.convertColor !== undefined) env.CONVERT_COLOR = params.convertColor;
  if (params.colorPool !== undefined) env.COLOR_POOL = params.colorPool;
  if (params.likeSwitch !== undefined) env.LIKE_SWITCH = params.likeSwitch;
  if (params.hongguoMergeAllEpisodes !== undefined) env.HONGGUO_MERGE_ALL_EPISODES = params.hongguoMergeAllEpisodes;
  if (params.animeTitleSimplified !== undefined) env.ANIME_TITLE_SIMPLIFIED = params.animeTitleSimplified;
  if (params.strictTitleMatch !== undefined) env.STRICT_TITLE_MATCH = params.strictTitleMatch;
  Globals.init(env);
}

function resolveSource(key) {
  if (key && sourceInstances.has(key)) return { meta: SPLIT_SOURCES.find(s => s.key === key), instance: sourceInstances.get(key) };
  return { meta: primaryMeta, instance: sourceInstances.get(primaryMeta.key) };
}

function extractEpisodeNumber(title, index) {
  const match = String(title || '').match(/(?:第\s*(\d+)\s*[集话話期]|E(?:P)?\s*(\d+))/i);
  if (match) return String(Number(match[1] || match[2]));
  return String(index + 1);
}

const commonGlobalParams = [
  ...extraGlobalParams,
  { name: 'blockedWords', title: '屏蔽词列表（逗号分隔，支持 /正则/）', type: 'input', value: '' },
  { name: 'groupMinute', title: '合并去重分钟数（默认 1，0 关闭）', type: 'input', value: '1' },
  { name: 'danmuLimit', title: '弹幕数量限制（单位千条，0 不限制）', type: 'input', value: '0' },
  {
    name: 'danmuSimplifiedTraditional',
    title: '弹幕简繁体转换',
    type: 'input',
    value: 'default',
    placeholders: [
      { title: '不转换', value: 'default' },
      { title: '繁转简', value: 'simplified' },
      { title: '简转繁', value: 'traditional' },
    ],
  },
  { name: 'convertTopBottomToScroll', title: '顶/底弹幕转滚动（true/false）', type: 'input', value: 'false' },
  { name: 'convertColor', title: '弹幕颜色模式（default/white/color）', type: 'input', value: 'default' },
  { name: 'likeSwitch', title: '点赞数显示开关（true/false）', type: 'input', value: 'true' },
];

const WidgetMetadata = {
  id: widgetId,
  title: widgetTitle,
  version: wv,
  requiredVersion: '0.0.2',
  description: widgetDescription,
  author: 'danmu_api',
  site: 'https://github.com/huangxd-/danmu_api',
  globalParams: commonGlobalParams,
  modules: [
    { id: 'searchDanmu', title: '搜索弹幕', functionName: 'searchDanmu', type: 'danmu', params: [] },
    { id: 'getDetail', title: '获取详情', functionName: 'getDetailById', type: 'danmu', params: [] },
    { id: 'getComments', title: '获取弹幕', functionName: 'getCommentsById', type: 'danmu', params: [] },
    { id: 'getDanmuWithSegmentTime', title: '获取指定时刻弹幕', functionName: 'getDanmuWithSegmentTime', type: 'danmu', params: [] },
  ],
};

async function searchDanmu(params = {}) {
  initFromParams(params);
  const rawTitle = String(params.title || '').trim();
  if (!rawTitle) return { animes: [] };
  const queryTitle = Globals.animeTitleSimplified ? simplized(rawTitle) : rawTitle;
  const targetSeason = params.season !== undefined && params.season !== null && params.season !== ''
    ? Number(params.season)
    : null;

  const animes = [];
  const detailStore = new Map();
  const activeKeys = Globals.sourceOrderArr.length
    ? Globals.sourceOrderArr.filter(k => sourceInstances.has(k))
    : SPLIT_SOURCES.map(s => s.key);

  for (const key of activeKeys) {
    const { meta, instance } = resolveSource(key);
    try {
      const results = await instance.search(queryTitle);
      if (Array.isArray(results) && results.length > 0) {
        if (meta.customHandle) {
          await instance.handleAnimes(results, queryTitle, animes, detailStore);
        } else {
          await instance.handleAnimes(results, queryTitle, animes, detailStore, targetSeason);
        }
      }
    } catch (error) {
      log('warn', `[Forward:${widgetId}] search(${key}) 失败: ${error?.message || error}`);
    }
  }
  return { animes };
}

async function getDetailById(params = {}) {
  initFromParams(params);
  const anime = findAnimeById(params.animeId);
  if (!anime || !Array.isArray(anime.links)) return [];
  return anime.links.map((link, index) => ({
    episodeId: link.id,
    episodeTitle: link.title || `第${index + 1}集`,
    episodeNumber: extractEpisodeNumber(link.title, index),
    url: link.url,
  }));
}

async function getCommentsById(params = {}) {
  initFromParams(params);
  const commentId = params.commentId;
  if (!commentId) return [];

  const cacheKey = buildSegmentCacheKey(params);
  const ep = findEpisodeById(commentId);
  const targetUrl = ep?.url || String(commentId);
  const anime = findAnimeById(params.animeId);
  const { meta, instance } = resolveSource(anime?.source);

  const segmentResp = await instance.getComments(targetUrl, meta.key, true);
  const segmentList = Array.isArray(segmentResp?.segmentList) ? segmentResp.segmentList : [];
  writeSegmentRecord(cacheKey, {
    commentId: String(commentId),
    sourceKey: meta.key,
    segmentList,
  });
  return segmentList;
}

async function getDanmuWithSegmentTime(params = {}) {
  initFromParams(params);
  const cacheKey = buildSegmentCacheKey(params);
  const cached = readSegmentRecord(cacheKey);
  if (!cached || !Array.isArray(cached.segmentList) || cached.segmentList.length === 0) {
    return { count: 0, comments: [] };
  }

  const time = Number(params.segmentTime) || 0;
  const segment = cached.segmentList.find(s => time >= Number(s.segment_start) && time < Number(s.segment_end))
    || cached.segmentList[0];
  const { instance } = resolveSource(cached.sourceKey);
  const comments = await instance.getSegmentComments(segment);
  const list = Array.isArray(comments) ? comments : [];
  return { count: list.length, comments: list };
}

function getSourceByKey(key) {
  return sourceInstances.get(key) || null;
}

Object.assign(globalThis, {
  WidgetMetadata,
  Globals,
  addAnime,
  getSourceByKey,
  searchDanmu,
  getDetailById,
  getCommentsById,
  getDanmuWithSegmentTime,
});
