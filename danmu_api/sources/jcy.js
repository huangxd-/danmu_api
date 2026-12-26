import { randomBytes, randomUUID } from 'node:crypto';
import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from '../utils/log-util.js';
import { httpGet, httpPost } from '../utils/http-util.js';
import { convertToAsciiSum, decodeHtmlEntities } from '../utils/codec-util.js';
import { addAnime, removeEarliestAnime } from '../utils/cache-util.js';
import { titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from '../utils/common-util.js';
import { generateValidStartDate } from '../utils/time-util.js';
import { getShumeiBoxId } from '../utils/shumei-util.js';

const JCY_API_BASE = 'https://new-tv.tiankongshuyu.cn';
const JCY_WEB_BASE = 'https://www.jcydm1.com';
const JCY_WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const JCY_SEARCH_MAX_PAGES = 3;
const JCY_MAX_SEARCH_ITEMS = 32;
const JCY_DETAIL_CONCURRENCY = 4;
const JCY_MAX_DETAIL_CACHE = 200;
const JCY_DANMAKU_SPAN_SECONDS = 3600;

let jcyAuth = null;
let jcyAuthPromise = null;
let jcyAuthGeneration = 0;

export function resetJcyAuth() {
  jcyAuth = null;
  jcyAuthPromise = null;
  jcyAuthGeneration += 1;
}

export function buildJcyLink(vodId, sid, nid, title = '') {
  return `jcy:${vodId}:${sid || ''}:${nid || ''}:${encodeURIComponent(title)}`;
}

export function parseJcyId(id) {
  const text = String(id || '').trim().replace(/^jcy:/i, '');
  const match = text.match(/^(\d+)(?::(\d*))?(?::(\d*))?(?::(.*))?$/);
  if (!match) return null;
  let title = match[4] || '';
  try {
    title = decodeURIComponent(title);
  } catch { /* 保留原始文本 */ }
  return {
    vodId: match[1],
    sid: match[2] || '',
    nid: match[3] || '',
    title,
  };
}

function stripTags(value) {
  return decodeHtmlEntities(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function hasClassTag(tag, name) {
  const cls = String(tag).match(/\bclass=["']([^"']*)["']/i)?.[1] || '';
  return cls.split(/\s+/).includes(name);
}

export function parseJcySearchHtml(html) {
  const text = String(html || '');
  const anchors = [];
  for (const match of text.matchAll(/<(?:div|a)\b[^>]*>/gi)) {
    if (hasClassTag(match[0], 'module-card-item') || hasClassTag(match[0], 'module-poster-item')) {
      anchors.push({ index: match.index, tag: match[0] });
    }
  }
  const results = [];
  const seen = new Set();
  for (let i = 0; i < anchors.length; i += 1) {
    const start = anchors[i].index;
    const end = i + 1 < anchors.length ? anchors[i + 1].index : Math.min(text.length, start + 4000);
    const chunk = text.slice(start, end);
    const idMatch = chunk.match(/\/index\.php\/vod\/detail\/id\/(\d+)\.html/i);
    if (!idMatch || seen.has(idMatch[1])) continue;
    const titleMatch = chunk.match(/module-(?:card-item|poster-item)-title[^>]*>([\s\S]*?)<\/div>/i)
      || anchors[i].tag.match(/\btitle=["']([^"']*)["']/i)
      || chunk.match(/<img[^>]*alt=["']([^"']*)["']/i);
    const title = stripTags(titleMatch?.[1] || '');
    if (!title) continue;
    seen.add(idMatch[1]);
    const imageUrl = chunk.match(/data-original=["']([^"']+)["']/i)?.[1] || '';
    const classText = stripTags(chunk.match(/module-card-item-class[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');
    const infoText = stripTags(chunk.match(/module-info-item-content[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');
    const note = stripTags(chunk.match(/module-item-note[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '');
    const yearMatch = infoText.match(/(?:19|20)\d{2}/);
    const type = classText.includes('日') ? '日漫'
      : classText.includes('国') ? '国漫'
        : classText.includes('剧场') ? '剧场版' : '动漫';
    results.push({
      provider: 'jcy',
      mediaId: idMatch[1],
      title,
      year: yearMatch ? Number(yearMatch[0]) : null,
      imageUrl,
      note,
      type,
      typeDescription: classText || type,
      episodeCount: 0,
    });
  }
  return results;
}

export function parseJcyDetailHtml(html) {
  const title = stripTags(String(html || '').match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
  const episodes = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    const tag = match[0].match(/^<a\b[^>]*>/i)?.[0] || '';
    if (!hasClassTag(tag, 'module-play-list-link')) continue;
    const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1] || '';
    const pathMatch = href.match(/\/vod\/play\/id\/(\d+)\/sid\/(\d+)\/nid\/(\d+)\.html/i);
    if (!pathMatch) continue;
    if (seen.has(pathMatch[3])) continue;
    seen.add(pathMatch[3]);
    const label = stripTags(match[1]) || stripTags(tag.match(/\btitle=["']([^"']*)["']/i)?.[1]) || `第${pathMatch[3]}集`;
    episodes.push({ sid: pathMatch[2], nid: pathMatch[3], title: label });
  }
  episodes.sort((a, b) => Number(a.nid) - Number(b.nid));
  return { title, episodes };
}

export function formatJcyComments(groups) {
  if (!Array.isArray(groups)) return [];
  const result = [];
  let index = 0;
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue;
    const seconds = Number(group.time);
    if (!Number.isFinite(seconds) || seconds < 0 || !Array.isArray(group.list)) continue;
    for (const item of group.list) {
      if (!item || typeof item !== 'object') continue;
      const text = String(item.content ?? '');
      if (!text.trim()) continue;
      const hex = String(item.color || '').trim().replace(/^#/, '');
      let color = 0xFFFFFF;
      if (/^[0-9a-f]{6}$/i.test(hex)) color = parseInt(hex, 16);
      else if (/^[0-9a-f]{8}$/i.test(hex)) color = parseInt(hex.slice(2), 16);
      else if (/^[0-9a-f]{3}$/i.test(hex)) color = parseInt([...hex].map(ch => ch + ch).join(''), 16);
      result.push({
        id: `${seconds}-${index}`,
        progress: Math.round(seconds * 1000),
        mode: 1,
        color: color & 0xFFFFFF,
        content: text,
        like_num: 0,
      });
      index += 1;
    }
  }
  return result;
}

async function buildJcyAuth(forceRefresh) {
  const boxId = await getShumeiBoxId({ forceRefresh });
  const oaid = randomUUID();
  const deviceId = randomBytes(8).toString('hex');
  const headers = {
    'Content-type': 'application/json;charset=UTF-8',
    'appName': encodeURIComponent('囧次元'),
    'appPackageName': 'com.mating.hszzs',
    'channel': '5029',
    'subChannelId': '48378',
    'deviceId': deviceId,
    'deviceBrand': 'Google',
    'deviceModel': 'sdk_gphone64_x86_64',
    'product_id': '22',
    'adId': '248',
    'oaid': oaid,
    'umid': '',
    'boxid': boxId,
    'imei': deviceId,
    'version': '2308',
    'versionName': '2.3.0.8',
    'satoken': '',
  };
  const res = await httpPost(`${JCY_API_BASE}/api/login/new/login`, JSON.stringify({
    boxId, oaid, deviceBrand: 'Google', channel: '5029', deviceModel: 'sdk_gphone64_x86_64', adBool: '0', versionId: '1', adId: '248',
  }), { headers, timeout: 15000, retries: 0 });
  const payload = typeof res?.data === 'string' ? JSON.parse(res.data) : res.data;
  if (Number(payload?.code) !== 200 || !payload?.data?.token) {
    throw new Error(`[jcy] 匿名登录失败 code=${payload?.code} ${payload?.message || ''}`);
  }
  return { boxId, token: String(payload.data.token), headers };
}

async function ensureJcyAuth(forceRefresh = false) {
  if (!forceRefresh && jcyAuth) return jcyAuth;
  if (!forceRefresh && jcyAuthPromise) return await jcyAuthPromise;
  const gen = ++jcyAuthGeneration;
  let current;
  current = (async () => {
    try {
      const auth = await buildJcyAuth(forceRefresh);
      if (gen === jcyAuthGeneration) jcyAuth = auth;
      return auth;
    } catch (error) {
      if (forceRefresh || !/设备|box|登录|风控|risk/i.test(error?.message || '')) throw error;
      log('warn', `[jcy] 匿名登录被拒，刷新设备指纹重试: ${error?.message || error}`);
      const auth = await buildJcyAuth(true);
      if (gen === jcyAuthGeneration) jcyAuth = auth;
      return auth;
    }
  })().finally(() => { if (jcyAuthPromise === current) jcyAuthPromise = null; });
  jcyAuthPromise = current;
  return await current;
}

async function jcyApiPost(path, body, { forceAuth = false } = {}) {
  const auth = await ensureJcyAuth(forceAuth);
  const res = await httpPost(`${JCY_API_BASE}${path}`, JSON.stringify(body), {
    headers: { ...auth.headers, satoken: auth.token },
    timeout: 15000,
    retries: 1,
  });
  const payload = typeof res?.data === 'string' ? JSON.parse(res.data) : res.data;
  if (Number(payload?.code) === 5003 && !forceAuth) {
    resetJcyAuth();
    return await jcyApiPost(path, body, { forceAuth: true });
  }
  if (Number(payload?.code) !== 200) {
    throw new Error(`[jcy] ${path} code=${payload?.code} ${payload?.message || ''}`);
  }
  return payload;
}

export default class JcySource extends BaseSource {
  constructor() {
    super();
    this.detailCache = new Map();
  }

  webHeaders() {
    return {
      'User-Agent': JCY_WEB_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': `${JCY_WEB_BASE}/`,
    };
  }

  async fetchSearchPage(keyword, page) {
    const query = new URLSearchParams({ wd: String(keyword) });
    if (page > 1) query.set('page', String(page));
    const html = await httpGet(`${JCY_WEB_BASE}/index.php/vod/search.html?${query}`, {
      headers: this.webHeaders(),
      timeout: 15000,
      retries: 1,
    });
    const text = typeof html?.data === 'string' ? html.data : String(html?.data ?? '');
    return parseJcySearchHtml(text);
  }

  async search(keyword) {
    log('info', `[jcy] 开始搜索: ${keyword}`);
    try {
      const results = [];
      const seen = new Set();
      for (let page = 1; page <= JCY_SEARCH_MAX_PAGES; page += 1) {
        const items = await this.fetchSearchPage(keyword, page);
        for (const item of items) {
          if (seen.has(item.mediaId)) continue;
          seen.add(item.mediaId);
          results.push(item);
        }
        if (items.length < 16 || results.length >= JCY_MAX_SEARCH_ITEMS) break;
      }
      return results;
    } catch (error) {
      log('warn', `[jcy] 搜索失败: ${error?.message || error}`);
      return [];
    }
  }

  async loadDetail(vodId) {
    const cached = this.detailCache.get(String(vodId));
    if (cached && Date.now() - cached.timestamp < 10 * 60_000) return cached.value;
    const res = await httpGet(`${JCY_WEB_BASE}/index.php/vod/detail/id/${vodId}.html`, {
      headers: this.webHeaders(),
      timeout: 15000,
      retries: 1,
    });
    const value = parseJcyDetailHtml(typeof res?.data === 'string' ? res.data : String(res?.data ?? ''));
    this.detailCache.set(String(vodId), { timestamp: Date.now(), value });
    if (this.detailCache.size > JCY_MAX_DETAIL_CACHE) {
      this.detailCache.delete(this.detailCache.keys().next().value);
    }
    return value;
  }

  async getEpisodes(id) {
    const parsed = parseJcyId(id);
    if (!parsed) return [];
    try {
      const detail = await this.loadDetail(parsed.vodId);
      return detail.episodes.map(episode => ({
        vid: parsed.vodId,
        id: `${parsed.vodId}:${episode.sid}:${episode.nid}`,
        title: episode.title,
        link: buildJcyLink(parsed.vodId, episode.sid, episode.nid, detail.title || ''),
      }));
    } catch (error) {
      log('warn', `[jcy] 获取选集失败: ${error?.message || error}`);
      return [];
    }
  }

  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    if (!Array.isArray(sourceAnimes)) return [];
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);
    const filtered = sourceAnimes.filter(anime => titleMatches(anime.title, queryTitle, querySeason)).slice(0, JCY_MAX_SEARCH_ITEMS);
    const tmpAnimes = [];
    const processAnime = async (anime) => {
      try {
        if (resolvedQuerySeason !== null) {
          const season = extractSeasonNumberFromAnimeTitle(anime.title).season;
          if (season !== resolvedQuerySeason && !(resolvedQuerySeason === 1 && season === null)) return;
        }
        const episodes = await this.getEpisodes(anime.mediaId);
        if (!episodes.length) return;
        const links = episodes.map(episode => ({
          name: episode.title,
          url: episode.link,
          title: `【jcy】 ${episode.title}`,
        }));
        const transformedAnime = {
          animeId: convertToAsciiSum(`jcy:${anime.mediaId}`),
          bangumiId: String(anime.mediaId),
          animeTitle: `${anime.title}(${anime.year || 'N/A'})【${anime.type || '动漫'}】from jcy`,
          aliases: [],
          type: anime.type || '动漫',
          typeDescription: anime.typeDescription || anime.type || '动漫',
          imageUrl: anime.imageUrl || '',
          startDate: anime.year ? generateValidStartDate(anime.year) : '',
          episodeCount: links.length,
          rating: 0,
          isFavorited: true,
          source: 'jcy',
        };
        tmpAnimes.push(transformedAnime);
        addAnime({ ...transformedAnime, links }, detailStore);
        if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
      } catch (error) {
        log('warn', `[jcy] 处理 ${anime.title} 失败: ${error?.message || error}`);
      }
    };
    for (let i = 0; i < filtered.length; i += JCY_DETAIL_CONCURRENCY) {
      await Promise.all(filtered.slice(i, i + JCY_DETAIL_CONCURRENCY).map(processAnime));
    }
    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  async resolveTitle(parsed) {
    const title = String(parsed.title || '').trim();
    if (title) return title;
    try {
      const detail = await this.loadDetail(parsed.vodId);
      return String(detail.title || '').trim();
    } catch { /* 详情页不可用时返回空标题 */ }
    return '';
  }

  async fetchDanmakuGroups(id) {
    const parsed = parseJcyId(id);
    if (!parsed) throw new Error(`[jcy] 无法解析剧集 ID: ${id}`);
    const title = await this.resolveTitle(parsed);
    if (!title) throw new Error(`[jcy] 无法确定作品名: ${id}`);
    // MacCMS 标题常带首尾符号（如「葬送的芙莉莲-」），App 弹幕库按精确标题挂载，需依次尝试去符号变体
    const candidates = [...new Set([title, title.replace(/^[-_~\s]+|[-_~\s]+$/g, '').trim()].filter(Boolean))];
    for (let i = 0; i < candidates.length; i += 1) {
      const payload = await jcyApiPost('/api/bullet/searchForBulletComments', {
        searchKeyword: candidates[i],
        openTime: 0,
        closeTime: JCY_DANMAKU_SPAN_SECONDS,
      });
      const groups = Array.isArray(payload.data) ? payload.data : [];
      if (groups.length > 0) return groups;
      if (i + 1 < candidates.length) {
        log('info', `[jcy] 标题「${candidates[i]}」无弹幕，尝试去符号变体「${candidates[i + 1]}」`);
      }
    }
    return [];
  }

  async getEpisodeDanmu(id) {
    try {
      return await this.fetchDanmakuGroups(id);
    } catch (error) {
      log('warn', `[jcy] 获取弹幕失败: ${error?.message || error}`);
      return [];
    }
  }

  async getEpisodeDanmuSegments(id) {
    const parsed = parseJcyId(id);
    if (!parsed) return { type: 'jcy', segmentList: [] };
    return {
      type: 'jcy',
      segmentList: [{ type: 'jcy', url: String(id), segment_start: 0, segment_end: 0 }],
    };
  }

  async getEpisodeSegmentDanmu(segment) {
    return await this.getEpisodeDanmu(segment.url);
  }

  buildDanAnyPayload(groups) {
    return {
      adapterId: 'dan_any.adapter.jcy-json',
      payload: { code: 200, message: '操作成功', data: groups },
      options: { platformTag: 'jcy' },
    };
  }

  formatComments(groups) {
    return formatJcyComments(groups);
  }
}
