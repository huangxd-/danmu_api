import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from '../utils/log-util.js';
import { httpGet } from '../utils/http-util.js';
import { addAnime, removeEarliestAnime } from '../utils/cache-util.js';
import { SegmentListResponse } from '../models/dandan-model.js';
import { titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from '../utils/common-util.js';
import { generateValidStartDate } from '../utils/time-util.js';
import {
  LANERC_DOH_NAMES,
  LANERC_DOH_RESOLVERS,
  LANERC_FALLBACK_HOSTS,
  createLanercHealthPath,
  createLanercSignedPath,
  decodeLanercResponse,
  decryptLanercDohText,
  lanercColorToDecimal,
  normalizeLanercHost,
  unwrapLanercData
} from '../utils/lanerc-util.js';

const HOST_CACHE_TTL = 10 * 60 * 1000;
const REQUEST_TIMEOUT = 8000;
const HOST_PROBE_TIMEOUT = 3500;

export function normalizeLanercType(value) {
  const text = String(value || '');
  if (/国产|国漫|中国动画|大陆动画|大陆动漫/.test(text)) return '国漫';
  if (/韩国|韩漫/.test(text)) return '韩漫';
  if (/欧美|美国|欧美动画/.test(text)) return '欧美动漫';
  if (/动画电影|剧场版/.test(text)) return '动画电影';
  return '日漫';
}

// =====================
// 获取 Lanerc 弹幕
// =====================

export default class LanercSource extends BaseSource {
  constructor() {
    super();
    this.host = '';
    this.hostExpiresAt = 0;
    this.hostPromise = null;
  }

  get headers() {
    return {
      'Content-Type': 'application/json',
      'User-Agent': 'Dart/3.9.2'
    };
  }

  async probeHost(host) {
    try {
      const { data } = await httpGet(`${host}${createLanercHealthPath()}`, {
        headers: this.headers,
        timeout: HOST_PROBE_TIMEOUT
      });
      const response = typeof data === 'string' ? JSON.parse(data) : data;
      return !!response && (
        response.status === true ||
        String(response.status).toLowerCase() === 'true' ||
        [0, 200, 201].includes(Number(response.code))
      );
    } catch {
      return false;
    }
  }

  async discoverHost() {
    for (const resolver of LANERC_DOH_RESOLVERS) {
      for (const name of LANERC_DOH_NAMES) {
        try {
          const { data } = await httpGet(
            `${resolver}resolve?name=${encodeURIComponent(name)}&type=TXT`,
            {
              headers: { Accept: 'application/dns-json' },
              timeout: HOST_PROBE_TIMEOUT
            }
          );
          const response = typeof data === 'string' ? JSON.parse(data) : data;
          const answers = Array.isArray(response?.Answer)
            ? response.Answer
            : (response?.Answer ? [response.Answer] : []);
          for (const answer of answers) {
            const host = normalizeLanercHost(decryptLanercDohText(answer?.data));
            if (host && await this.probeHost(host)) {
              log('info', `[lanerc] DNS 发现可用节点: ${host}`);
              return host;
            }
          }
        } catch (error) {
          log('debug', `[lanerc] DNS 节点发现失败 (${name}): ${error.message}`);
        }
      }
    }

    for (const candidate of LANERC_FALLBACK_HOSTS) {
      const host = normalizeLanercHost(candidate);
      if (host && await this.probeHost(host)) {
        log('info', `[lanerc] 使用备用节点: ${host}`);
        return host;
      }
    }
    return '';
  }

  async getApiHost(refresh = false) {
    if (refresh) {
      this.host = '';
      this.hostExpiresAt = 0;
    }
    if (this.host && this.hostExpiresAt > Date.now()) {
      return this.host;
    }
    if (!this.hostPromise) {
      this.hostPromise = (async () => {
        const host = await this.discoverHost();
        if (!host) {
          throw new Error('未找到可用的 Lanerc API 节点');
        }
        this.host = host;
        this.hostExpiresAt = Date.now() + HOST_CACHE_TTL;
        return host;
      })();
    }
    try {
      return await this.hostPromise;
    } finally {
      this.hostPromise = null;
    }
  }

  async requestAtHost(host, path) {
    const { data } = await httpGet(`${host}${createLanercSignedPath(path)}`, {
      headers: this.headers,
      timeout: REQUEST_TIMEOUT
    });
    const decoded = decodeLanercResponse(data);
    if (!decoded || typeof decoded !== 'object') {
      throw new Error('Lanerc 响应无法解析');
    }
    if (Number(decoded.code) >= 400) {
      throw new Error(decoded.msg || `Lanerc 接口返回 ${decoded.code}`);
    }
    return unwrapLanercData(decoded);
  }

  async requestJson(path) {
    let host = await this.getApiHost();
    try {
      return await this.requestAtHost(host, path);
    } catch (error) {
      log('warn', `[lanerc] 请求失败，重新发现节点后重试: ${error.message}`);
      host = await this.getApiHost(true);
      return await this.requestAtHost(host, path);
    }
  }

  async search(keyword) {
    log('info', `[lanerc] 开始搜索: ${keyword}`);
    try {
      const data = await this.requestJson(`app/vod/search?keyword=${encodeURIComponent(keyword)}`);
      const items = Array.isArray(data?.search_vods)
        ? data.search_vods
        : (Array.isArray(data) ? data : []);
      const results = items.map(item => ({
        id: String(item?.id ?? item?.vod_id ?? ''),
        name: String(item?.vod_name ?? item?.name ?? ''),
        imageUrl: String(item?.vod_pic ?? item?.pic ?? ''),
        type: normalizeLanercType(item?.vod_class ?? item?.type_name),
        year: String(item?.vod_year ?? ''),
        rating: Number(item?.vod_score) || 0,
        aliases: String(item?.vod_sub ?? '').split(/[,/]/).map(value => value.trim()).filter(Boolean)
      })).filter(item => item.id && item.name);
      log('info', `[lanerc] 搜索完成，找到 ${results.length} 个结果`);
      return results;
    } catch (error) {
      log('error', `[lanerc] 搜索失败: ${error.message}`);
      return [];
    }
  }

  normalizeEpisode(raw, index) {
    if (raw && typeof raw === 'object') {
      return {
        index,
        title: String(raw.title ?? raw.name ?? `第${index + 1}集`)
      };
    }
    const text = String(raw ?? '').trim();
    if (!text) return null;
    const title = text.split('$')[0].trim();
    return {
      index,
      title: title || `第${index + 1}集`
    };
  }

  parseVideoList(value) {
    if (Array.isArray(value)) return value;
    if (value === null || value === undefined || value === '') return [];
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // 旧详情里也常见以 # 分隔的字符串
      }
      return value.split('#');
    }
    return [];
  }

  extractEpisodes(detail) {
    const lines = Array.isArray(detail?.video_play_list)
      ? [...detail.video_play_list].sort((a, b) => {
        const left = Number(a?.sort);
        const right = Number(b?.sort);
        return (Number.isFinite(left) ? left : 0) - (Number.isFinite(right) ? right : 0);
      })
      : [];
    const line = lines.find(item => /LC\s*-?\s*Main/i.test(String(item?.name ?? item?.title ?? ''))) || lines[0];
    if (!line) return [];

    return this.parseVideoList(line.video)
      .map((raw, index) => this.normalizeEpisode(raw, index))
      .filter(Boolean);
  }

  async getEpisodes(id) {
    let detail;
    try {
      detail = await this.requestJson(`app/v2/vod/${encodeURIComponent(id)}`);
    } catch (error) {
      log('warn', `[lanerc] v2 详情失败，尝试旧接口: ${error.message}`);
      detail = await this.requestJson(`app/getvod/${encodeURIComponent(id)}`);
    }
    if (!detail?.video_play_info && !Array.isArray(detail?.video_play_list)) {
      detail = await this.requestJson(`app/getvod/${encodeURIComponent(id)}`);
    }
    return this.extractEpisodes(detail);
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
        const episodes = await this.getEpisodes(anime.id);
        if (episodes.length === 0) return;

        const links = episodes.map(episode => ({
          name: episode.title,
          url: `lanerc:${anime.id}:${episode.index}`,
          title: `【lanerc】 ${episode.title}`
        }));
        const animeId = Number(anime.id);
        if (!Number.isFinite(animeId)) return;

        const year = anime.year || null;
        const type = normalizeLanercType(anime.type);
        const transformedAnime = {
          animeId,
          bangumiId: String(anime.id),
          animeTitle: `${anime.name}(${year || 'N/A'})【${type}】from lanerc`,
          aliases: anime.aliases || [],
          type,
          typeDescription: type,
          imageUrl: anime.imageUrl || '',
          startDate: year ? generateValidStartDate(year) : '',
          episodeCount: links.length,
          rating: anime.rating || 0,
          isFavorited: true,
          source: 'lanerc'
        };

        tmpAnimes.push(transformedAnime);
        addAnime({ ...transformedAnime, links }, detailStore);
        if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
      } catch (error) {
        log('error', `[lanerc] 处理 ${anime.name} 失败: ${error.message}`);
      }
    }));

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  parseEpisodeId(value) {
    const raw = String(value || '').trim().replace(/^lanerc:/, '');
    const separator = raw.lastIndexOf(':');
    if (separator === -1) {
      return { contentId: raw, episodeIndex: 0 };
    }
    const episodeIndex = Number(raw.slice(separator + 1));
    return {
      contentId: raw.slice(0, separator),
      episodeIndex: Number.isFinite(episodeIndex) && episodeIndex >= 0 ? episodeIndex : 0
    };
  }

  mergeBarrages(data) {
    const merged = [
      ...(Array.isArray(data?.old_barrages) ? data.old_barrages : []),
      ...(Array.isArray(data?.new_barrages) ? data.new_barrages : [])
    ];
    const seen = new Set();
    return merged.filter(item => {
      if (!item || typeof item !== 'object') return false;
      const key = item.id !== null && item.id !== undefined
        ? `id:${item.id}`
        : `${item.second}|${item.position}|${item.bcolor}|${item.content}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async getEpisodeDanmu(id) {
    const { contentId, episodeIndex } = this.parseEpisodeId(id);
    if (!contentId) return [];
    try {
      const data = await this.requestJson(
        `app/chat/barragev2?vid=${encodeURIComponent(contentId)}&vod=${episodeIndex + 1}`
      );
      const comments = this.mergeBarrages(data);
      log('info', `[lanerc] 获取到 ${comments.length} 条弹幕`);
      return comments;
    } catch (error) {
      log('warn', `[lanerc] 获取弹幕失败: ${error.message}`);
      return [];
    }
  }

  async getEpisodeDanmuSegments(id) {
    return new SegmentListResponse({
      type: 'lanerc',
      segmentList: [{
        type: 'lanerc',
        segment_start: 0,
        segment_end: 30000,
        url: String(id)
      }]
    });
  }

  async getEpisodeSegmentDanmu(segment) {
    return this.getEpisodeDanmu(segment?.url || '');
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.lanerc-json',
      payload: { old_barrages: [], new_barrages: comments },
      options: { platformTag: 'lanerc', extractLikes: false },
    };
  }

  formatComments(comments) {
    if (!Array.isArray(comments)) return [];
    const modeMap = { 0: 1, 1: 5, 2: 4 };

    return comments.map((item, index) => {
      const time = Number(item?.second);
      const content = String(item?.content ?? '').trim();
      if (!Number.isFinite(time) || time < 0 || !content) return null;

      return {
        cid: item.id ?? `${time}-${index}`,
        p: `${time},${modeMap[Number(item.position)] || 1},${lanercColorToDecimal(item.bcolor)},[lanerc]`,
        m: content
      };
    }).filter(Boolean);
  }
}
