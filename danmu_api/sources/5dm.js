import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from '../utils/log-util.js';
import { httpGet } from '../utils/http-util.js';
import { addAnime, removeEarliestAnime } from '../utils/cache-util.js';
import { SegmentListResponse } from '../models/dandan-model.js';
import { titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from '../utils/common-util.js';
import { generateValidStartDate } from '../utils/time-util.js';
import { importSourceDanAny } from '../utils/dan-any.js';

const BASE_URL = 'https://www.5dm.dev';
const SEARCH_CATEGORIES = '-1,4,3,11';
const REQUEST_TIMEOUT = 10000;
const DANMU_PLACEHOLDER = '文明追番，请勿剧透！';
const DANMU_MODE_MAP = {
  0: 1,
  1: 5,
  2: 4,
  right: 1,
  scroll: 1,
  top: 5,
  bottom: 4
};

function decodeHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function stripTags(value) {
  return decodeHtmlEntities(String(value ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function normalizePositiveInteger(value, fallback = null) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function normalizeDanmuMode(value) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : Number(value);
  return DANMU_MODE_MAP[key] ?? 1;
}

function normalizeDanmuColor(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.min(0xffffff, Math.trunc(value)));
  }

  const text = String(value ?? '').trim();
  const rgb = text.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const [red, green, blue] = rgb.slice(1, 4).map(part => Math.min(255, Number(part)));
    return red * 65536 + green * 256 + blue;
  }

  const hex = text.replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16);
  if (/^[0-9a-f]{8}$/i.test(hex)) return parseInt(hex.slice(-6), 16);
  return 0xffffff;
}

export default class FiveDmSource extends BaseSource {
  get headers() {
    return {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9'
    };
  }

  async requestHtml(url) {
    const response = await httpGet(url, {
      headers: this.headers,
      timeout: REQUEST_TIMEOUT
    });
    return typeof response?.data === 'string' ? response.data : '';
  }

  async requestJson(url, headers = {}) {
    const response = await httpGet(url, {
      headers: {
        ...this.headers,
        'Accept': 'application/json',
        ...headers
      },
      timeout: REQUEST_TIMEOUT
    });
    if (typeof response?.data === 'string') {
      try {
        return JSON.parse(response.data);
      } catch {
        return null;
      }
    }
    return response?.data;
  }

  parseEpisodeId(value) {
    const raw = decodeHtmlEntities(value).trim();
    const urlMatch = raw.match(/(?:^|\/\/)(?:www\.)?5dm\.dev\/[^?#]*\/dv(\d+)/i);
    if (urlMatch) {
      try {
        const parsed = new URL(raw);
        return {
          dv: urlMatch[1],
          line: normalizePositiveInteger(parsed.searchParams.get('line'), 1),
          link: normalizePositiveInteger(parsed.searchParams.get('link'), 1)
        };
      } catch {
        return { dv: urlMatch[1], line: 1, link: 1 };
      }
    }

    const withoutPrefix = raw.replace(/^5dm:/i, '');
    const parts = withoutPrefix.split(':');
    const dv = parts[0].replace(/^dv/i, '');
    if (!/^\d+$/.test(dv)) return null;
    return {
      dv,
      line: normalizePositiveInteger(parts[1], 1),
      link: normalizePositiveInteger(parts[2], 1)
    };
  }

  buildPageUrl(dv, line = 1, link = 1) {
    return `${BASE_URL}/end/dv${dv}?line=${line}&link=${link}`;
  }

  parsePlayerConfig(html) {
    const match = html.match(/<script[^>]*id=["']moe-player-config["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!match) return null;
    try {
      const config = JSON.parse(match[1]);
      const id = normalizePositiveInteger(config?.id);
      const line = normalizePositiveInteger(config?.line);
      const episode = normalizePositiveInteger(config?.episode);
      const rest = typeof config?.rest === 'string' ? decodeHtmlEntities(config.rest) : '';
      if (!id || !line || !episode || !rest) return null;
      return {
        ...config,
        id: String(id),
        line,
        episode,
        rest
      };
    } catch {
      return null;
    }
  }

  parseYear(html) {
    const tagList = html.match(/<div[^>]*class=["'][^"']*tag-list[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    const tagYear = (tagList?.[1] || '').match(/((?:19|20)\d{2})年/);
    if (tagYear) return tagYear[1];
    const timeYear = html.match(/<time[^>]*datetime=["']((?:19|20)\d{2})-/i);
    return timeYear?.[1] || '';
  }

  parseEpisodes(html, config) {
    const line = config.line;
    const rowPattern = new RegExp(`<tr[^>]*data-source-row=["']${line}["'][^>]*>([\\s\\S]*?)<\\/tr>`, 'i');
    const row = html.match(rowPattern)?.[1] || '';
    const episodes = [];
    const seen = new Set();
    const linkPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let match;

    while ((match = linkPattern.exec(row)) !== null) {
      const attributes = match[1];
      if (!/class=["'][^"']*multilink-btn/i.test(attributes)) continue;
      const href = decodeHtmlEntities(attributes.match(/\bhref=["']([^"']+)["']/i)?.[1] || '');
      if (!href) continue;

      let parsed;
      try {
        parsed = new URL(href, BASE_URL);
      } catch {
        continue;
      }
      const dv = parsed.pathname.match(/\/dv(\d+)/i)?.[1] || config.id;
      const episodeLine = normalizePositiveInteger(parsed.searchParams.get('line'), line);
      const link = normalizePositiveInteger(parsed.searchParams.get('link'));
      if (!dv || !link || seen.has(`${episodeLine}:${link}`)) continue;
      seen.add(`${episodeLine}:${link}`);

      const rawTitle = attributes.match(/\btitle=["']([^"']*)["']/i)?.[1] || match[2];
      const title = stripTags(rawTitle) || `第${link}集`;
      episodes.push({
        index: episodes.length,
        title,
        dv,
        line: episodeLine,
        link
      });
    }

    if (episodes.length === 0 && config.episodeTitle) {
      episodes.push({
        index: 0,
        title: String(config.episodeTitle),
        dv: config.id,
        line: config.line,
        link: config.episode
      });
    }

    return episodes.sort((left, right) => left.link - right.link)
      .map((episode, index) => ({ ...episode, index }));
  }

  async loadDetail(id, line = null, link = null) {
    const parsed = this.parseEpisodeId(id);
    if (!parsed) return { config: null, episodes: [], year: '', pageUrl: '' };
    const pageUrl = this.buildPageUrl(
      parsed.dv,
      line ?? parsed.line,
      link ?? parsed.link
    );
    const html = await this.requestHtml(pageUrl);
    const config = this.parsePlayerConfig(html);
    if (!config) return { config: null, episodes: [], year: this.parseYear(html), pageUrl };
    return {
      config,
      episodes: this.parseEpisodes(html, config),
      year: this.parseYear(html),
      pageUrl
    };
  }

  parseSearchResults(html) {
    const results = [];
    const seen = new Set();
    const cardPattern = /<article[^>]*class=["'][^"']*anime-card[^"']*["'][^>]*>([\s\S]*?)<\/article>/gi;
    let cardMatch;

    while ((cardMatch = cardPattern.exec(html)) !== null) {
      const card = cardMatch[1];
      const href = decodeHtmlEntities(card.match(/<a[^>]*href=["']([^"']+)["']/i)?.[1] || '');
      const id = href.match(/\/dv(\d+)/i)?.[1];
      if (!id || seen.has(id)) continue;

      const title = stripTags(card.match(/<h3[^>]*title=["']([^"']+)["']/i)?.[1]
        || card.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1]
        || '');
      if (!title) continue;

      const imageUrl = decodeHtmlEntities(
        card.match(/<img[^>]*(?:src|data-src)=["']([^"']+)["']/i)?.[1] || ''
      );
      const rating = Number(card.match(/class=["'][^"']*bgm-rating-value[^"']*["'][^>]*>([^<]+)/i)?.[1]) || 0;
      const status = stripTags(card.match(/class=["'][^"']*status-chip[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
      const episodeCount = Number(status.match(/(?:共|更新至)(\d+)集/)?.[1]) || 0;

      seen.add(id);
      results.push({
        id,
        name: title,
        imageUrl,
        type: '日漫',
        year: '',
        rating,
        episodeCount,
        aliases: []
      });
    }

    return results;
  }

  async search(keyword) {
    log('info', `[5dm] 开始搜索: ${keyword}`);
    try {
      const query = new URLSearchParams({
        cat: SEARCH_CATEGORIES,
        s: String(keyword),
        sort: 'date'
      });
      const html = await this.requestHtml(`${BASE_URL}/?${query.toString()}`);
      if (/Attention Required|cf-error-details|Sorry, you have been blocked/i.test(html)) {
        throw new Error('Cloudflare 风控拦截');
      }
      const results = this.parseSearchResults(html);
      log('info', `[5dm] 搜索完成，找到 ${results.length} 个结果`);
      return results;
    } catch (error) {
      log('warn', `[5dm] 搜索失败，源暂不可用: ${error.message}`);
      return [];
    }
  }

  async getEpisodes(id) {
    try {
      const detail = await this.loadDetail(id);
      return detail.config ? detail.episodes : [];
    } catch (error) {
      log('warn', `[5dm] 获取选集失败: ${error.message}`);
      return [];
    }
  }

  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    if (!Array.isArray(sourceAnimes)) return [];

    let filteredAnimes = sourceAnimes.filter(anime => titleMatches(anime.name, queryTitle, querySeason));
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const season = extractSeasonNumberFromAnimeTitle(anime.name).season;
        return season === resolvedQuerySeason || (resolvedQuerySeason === 1 && season === null);
      });
      if (seasonFiltered.length > 0) filteredAnimes = seasonFiltered;
    }

    const tmpAnimes = [];
    await Promise.all(filteredAnimes.map(async anime => {
      try {
        const detail = await this.loadDetail(anime.id);
        if (!detail.config || detail.episodes.length === 0) {
          log('info', `[5dm] 跳过不可播放条目: ${anime.name}`);
          return;
        }

        const dv = detail.config.id;
        const animeId = Number(dv);
        if (!Number.isFinite(animeId)) return;
        const year = detail.year || anime.year || '';
        const links = detail.episodes.map(episode => ({
          name: episode.title,
          url: `5dm:${dv}:${episode.line}:${episode.link}`,
          title: `【5dm】 ${episode.title}`
        }));
        const transformedAnime = {
          animeId,
          bangumiId: String(dv),
          animeTitle: `${anime.name}(${year || 'N/A'})【日漫】from 5dm`,
          aliases: anime.aliases || [],
          type: '日漫',
          typeDescription: '日漫',
          imageUrl: anime.imageUrl || '',
          startDate: year ? generateValidStartDate(year) : '',
          episodeCount: links.length,
          rating: anime.rating || 0,
          isFavorited: true,
          source: '5dm'
        };

        tmpAnimes.push(transformedAnime);
        addAnime({ ...transformedAnime, links }, detailStore);
        if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
      } catch (error) {
        log('warn', `[5dm] 处理 ${anime.name} 失败: ${error.message}`);
      }
    }));

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  normalizeComment(item, index) {
    let time;
    let type;
    let color;
    let content;
    let cid;

    if (Array.isArray(item)) {
      [time, type, color, , content] = item;
      cid = item.id ?? `${time}-${index}`;
    } else if (item && typeof item === 'object') {
      time = item.time ?? item.progress;
      type = item.type ?? item.position;
      color = item.color ?? item.bcolor;
      content = item.text ?? item.content;
      cid = item.id ?? item.cid ?? `${time}-${index}`;
    }

    const seconds = Number(time);
    const text = String(content ?? '').trim();
    if (!Number.isFinite(seconds) || seconds < 0 || !text || text === DANMU_PLACEHOLDER) return null;

    return {
      cid,
      p: `${seconds},${normalizeDanmuMode(type)},${normalizeDanmuColor(color)},[5dm]`,
      m: text
    };
  }

  normalizeDanmakuResponse(payload) {
    if (!payload || typeof payload !== 'object') return [];
    if (payload.code !== undefined && String(payload.code) !== '0') {
      log('warn', `[5dm] 弹幕接口返回异常: ${payload.message || payload.code}`);
      return [];
    }
    const list = Array.isArray(payload.data)
      ? payload.data
      : (Array.isArray(payload.records) ? payload.records : []);
    return list.map((item, index) => this.normalizeComment(item, index)).filter(Boolean);
  }

  async getEpisodeDanmu(id) {
    const parsed = this.parseEpisodeId(id);
    if (!parsed) return [];
    try {
      const detail = await this.loadDetail(parsed.dv, parsed.line, parsed.link);
      if (!detail.config) {
        log('info', `[5dm] 剧集暂不可访问: ${parsed.dv}/${parsed.line}/${parsed.link}`);
        return [];
      }
      const { config } = detail;
      const headers = {
        'Referer': this.buildPageUrl(config.id, config.line, config.episode)
      };
      if (config.nonce) headers['X-WP-Nonce'] = String(config.nonce);
      const payload = await this.requestJson(
        `${config.rest}?line=${config.line}&episode=${config.episode}`,
        headers
      );
      let comments = null;
      if (payload && typeof payload === 'object' && (payload.code === undefined || String(payload.code) === '0')) {
        try {
          const parsed = await importSourceDanAny('dan_any.adapter.5dm-json', payload, {
            platformTag: '5dm',
            extractLikes: false,
            formatTime: time => String(Number(time.toFixed(3))),
            postProcess: items => items.filter(item => item.m && item.m !== DANMU_PLACEHOLDER),
          });
          if (parsed !== null) {
            comments = parsed;
          }
        } catch (error) {
          log('warn', `[5dm] dan-any 5dm-json 解析失败，回退内置解析: ${error?.message || error}`);
        }
      }
      if (comments === null) {
        comments = this.normalizeDanmakuResponse(payload);
      }
      log('info', `[5dm] 获取到 ${comments.length} 条弹幕`);
      return comments;
    } catch (error) {
      log('warn', `[5dm] 获取弹幕失败: ${error.message}`);
      return [];
    }
  }

  async getEpisodeDanmuSegments(id) {
    return new SegmentListResponse({
      type: '5dm',
      segmentList: [{
        type: '5dm',
        segment_start: 0,
        segment_end: 30000,
        url: String(id)
      }]
    });
  }

  async getEpisodeSegmentDanmu(segment) {
    return this.getEpisodeDanmu(segment?.url || '');
  }

  formatComments(comments) {
    if (!Array.isArray(comments)) return [];
    return comments.filter(item => item && item.p && item.m);
  }
}
