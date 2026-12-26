import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from '../utils/log-util.js';
import { httpGet, httpPost } from '../utils/http-util.js';
import { base64ToBytes } from '../utils/codec-util.js';
import { addAnime, removeEarliestAnime } from '../utils/cache-util.js';
import { titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from '../utils/common-util.js';
import { convertToAsciiSum } from '../utils/codec-util.js';
import { generateValidStartDate } from '../utils/time-util.js';
import { randomBytes, createHash } from 'node:crypto';
import {
  DONGMANGUO_APP_ID,
  DONGMANGUO_API_HOSTS,
  DONGMANGUO_BASE_PATH,
  DONGMANGUO_UA,
  deriveBootstrapCandidates,
  decodeBootstrapImage,
  esdkEncrypt,
  esdkDecrypt,
} from '../utils/dongmanguo-esdk.js';

const DANMAKU_RETRY_DELAYS_MS = [0, 500, 1000];

export function buildDongmanguoLink(videoId, playerCode = '', episodeNum = 1) {
  return `dongmanguo:${videoId}:${playerCode || ''}:${episodeNum || 1}`;
}

export function parseDongmanguoId(id) {
  const text = String(id || '').trim().replace(/^dongmanguo:/i, '');
  const match = text.match(/^(\d{6,})(?::([^:]*))?(?::(\d+))?$/);
  if (!match) return null;
  const episodeNum = match[3] ? Number(match[3]) : null;
  if (episodeNum !== null && (!Number.isSafeInteger(episodeNum) || episodeNum < 1)) return null;
  return {
    videoId: match[1],
    playerCode: match[2] || '',
    episodeNum,
  };
}

function parseDongmanguoColor(raw) {
  const hex = String(raw || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) {
    return parseInt([...hex].map(ch => ch + ch).join(''), 16) | 0xFF000000;
  }
  if (/^[0-9a-f]{4}$/i.test(hex)) {
    return parseInt([...hex.slice(1)].map(ch => ch + ch).join(''), 16)
      | (parseInt(hex.slice(0, 1).repeat(2), 16) << 24);
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) return parseInt(hex, 16) | 0xFF000000;
  if (/^[0-9a-f]{8}$/i.test(hex)) return parseInt(hex, 16) >>> 0;
  return 0xFFFFFFFF;
}

export function formatDongmanguoComments(comments) {
  if (!Array.isArray(comments)) return [];
  const result = [];
  for (const item of comments) {
    if (!item || typeof item !== 'object') continue;
    if (item.time === null || item.time === undefined || item.time === '') continue;
    const positionMs = Number(item.time);
    const text = String(item.text ?? '');
    if (!Number.isFinite(positionMs) || positionMs < 0 || !text.trim()) continue;
    const type = Number(item.type) || 0;
    const mode = type === 1 ? 5 : type === 2 ? 4 : 1;
    const fontSizeValue = Number(item.fontSize);
    const fontSize = [18, 25, 36].includes(fontSizeValue) ? fontSizeValue : 25;
    const like = Number(item.likes) || 0;
    result.push({
      id: item.id,
      progress: positionMs,
      mode,
      color: (parseDongmanguoColor(item.color) & 0xFFFFFF) >>> 0,
      content: text,
      like,
      like_num: like,
      fontSize,
    });
  }
  return result;
}

export default class DongmanguoSource extends BaseSource {
  constructor() {
    super();
    this.bootstrapState = null;
    this.bootstrapPromise = null;
    this.bootstrapGeneration = 0;
  }

  appHeaders() {
    return {
      'User-Agent': DONGMANGUO_UA,
      'Accept': 'application/json',
      'X-App-Id': DONGMANGUO_APP_ID,
      'X-Platform': 'android',
    };
  }

  async ensureBootstrap(excludeHost = null) {
    if (!excludeHost && this.bootstrapState) return this.bootstrapState;
    if (!excludeHost && this.bootstrapPromise) return await this.bootstrapPromise;
    const gen = ++this.bootstrapGeneration;
    this.bootstrapPromise = (async () => {
      const cachedHost = this.bootstrapState?.host;
      const preferredHost = cachedHost && !cachedHost.startsWith('http://') && cachedHost !== excludeHost ? [cachedHost] : [];
      const hosts = [...preferredHost, ...DONGMANGUO_API_HOSTS.filter(host => host !== excludeHost)];
      for (const candidate of [...new Set(hosts)]) {
        try {
          if (candidate.startsWith('http://')) {
            log('warn', `[dongmanguo] bootstrap 节点 ${candidate} 为明文 http，仅作兜底并校验隐写配置完整性`);
          }
          const url = `${candidate}${DONGMANGUO_BASE_PATH}/auth/bootstrap.jpg?appId=${DONGMANGUO_APP_ID}&_t=${Date.now()}`;
          const res = await httpGet(url, {
            headers: this.appHeaders(),
            base64Data: true,
            timeout: 12000,
            retries: 0,
          });
          const image = Buffer.from(base64ToBytes(res.data));
          const config = decodeBootstrapImage(image, deriveBootstrapCandidates());
          if (typeof config?.masterSecret !== 'string' || !config.masterSecret
            || typeof config?.signSecret !== 'string' || !config.signSecret) continue;
          if (gen !== this.bootstrapGeneration) return this.bootstrapState;
          this.bootstrapState = {
            host: candidate,
            masterSecret: Buffer.from(config.masterSecret, 'ascii'),
            signSecret: String(config.signSecret),
            configVersion: config.configVersion,
          };
          return this.bootstrapState;
        } catch (error) {
          log('info', `[dongmanguo] bootstrap ${candidate} 失败: ${error?.message || error}`);
        }
      }
      throw new Error('[dongmanguo] bootstrap 所有节点均不可用');
    })().finally(() => {
      if (gen === this.bootstrapGeneration) this.bootstrapPromise = null;
    });
    return await this.bootstrapPromise;
  }

  async call(path, payload, excludeHost = null) {
    const state = await this.ensureBootstrap(excludeHost);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const body = esdkEncrypt(state.masterSecret, Buffer.from(JSON.stringify(payload), 'utf8'), nowSeconds);
    const ts = String(Date.now());
    const nonce = randomBytes(16).toString('hex');
    const headers = {
      ...this.appHeaders(),
      'Content-Type': 'application/octet-stream',
      'X-Timestamp': ts,
      'X-Nonce': nonce,
      'X-Signature': createHash('md5').update(`${ts}${nonce}${DONGMANGUO_APP_ID}${state.signSecret}`).digest('hex'),
      'X-Request-Id': randomBytes(8).toString('hex'),
      'X-Session-Id': randomBytes(8).toString('hex'),
      'X-Trace-Id': randomBytes(16).toString('hex'),
      'X-Span-Id': randomBytes(8).toString('hex'),
    };
    let res;
    let out;
    try {
      res = await httpPost(`${state.host}${DONGMANGUO_BASE_PATH}${path}`, body, {
        headers,
        base64Data: true,
        timeout: 15000,
        retries: 0,
      });
      const encrypted = String(res.headers?.['x-encrypted'] || res.headers?.['X-Encrypted'] || '').toLowerCase() === 'esdk-v3';
      const clear = encrypted
        ? esdkDecrypt(state.masterSecret, Buffer.from(base64ToBytes(res.data)))
        : Buffer.from(base64ToBytes(res.data));
      out = JSON.parse(clear.toString('utf8'));
    } catch (error) {
      if (excludeHost) throw error;
      this.bootstrapGeneration += 1;
      this.bootstrapState = null;
      return await this.call(path, payload, state.host);
    }
    if (Number(out.code) !== 200 || Number(out.status ?? 200) !== 200) {
      throw new Error(`[dongmanguo] ${path} 上游返回非预期 code=${out.code} msg=${out.msg || ''}`);
    }
    return out.data || {};
  }

  async search(keyword) {
    log('info', `[dongmanguo] 开始搜索: ${keyword}`);
    try {
      const data = await this.call('/video/search', { keyword: String(keyword), pageIndex: 1, pageSize: 20 });
      const videos = Array.isArray(data.videos) ? data.videos : [];
      return videos.filter(v => v && v.id).map(v => ({
        provider: 'dongmanguo',
        mediaId: String(v.id),
        title: String(v.title || ''),
        year: v.year || v.publishYear || null,
        imageUrl: v.imageUrl || v.cover || v.pic || '',
        episodeCount: Number(v.totalEpisodes) || 0,
        player: Array.isArray(v.player) ? v.player : [],
      }));
    } catch (error) {
      log('warn', `[dongmanguo] 搜索失败: ${error?.message || error}`);
      return [];
    }
  }

  async getEpisodes(id) {
    const parsed = parseDongmanguoId(id);
    if (!parsed) return [];
    try {
      const payload = { videoId: parsed.videoId };
      if (parsed.playerCode) payload.playerCode = parsed.playerCode;
      const data = await this.call('/resolve/episodes', payload);
      const episodes = Array.isArray(data.episodes) ? data.episodes : [];
      return episodes.filter(ep => ep && ep.episodeNum != null).map(ep => {
        const playerCode = ep.code || parsed.playerCode || '';
        const episodeNum = Number(ep.episodeNum) || 1;
        return {
          vid: String(parsed.videoId),
          id: `${parsed.videoId}:${playerCode}:${episodeNum}`,
          title: String(ep.displayName || `第${episodeNum}集`),
          link: buildDongmanguoLink(parsed.videoId, playerCode, episodeNum),
        };
      });
    } catch (error) {
      log('warn', `[dongmanguo] 获取选集失败: ${error?.message || error}`);
      return [];
    }
  }

  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    if (!Array.isArray(sourceAnimes)) return [];
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);
    const filtered = sourceAnimes.filter(anime => titleMatches(anime.title, queryTitle, querySeason));
    const tmpAnimes = [];
    await Promise.all(filtered.map(async anime => {
      try {
        if (resolvedQuerySeason !== null) {
          const season = extractSeasonNumberFromAnimeTitle(anime.title).season;
          if (season !== resolvedQuerySeason && !(resolvedQuerySeason === 1 && season === null)) return;
        }
        const playerCode = anime.player?.[0]?.playerCode || '';
        const episodes = await this.getEpisodes(buildDongmanguoLink(anime.mediaId, playerCode, 1));
        if (!episodes.length) return;
        const year = anime.year || 'N/A';
        const links = episodes.map(ep => ({
          name: ep.title,
          url: ep.link,
          title: `【dongmanguo】 ${ep.title}`,
        }));
        const transformedAnime = {
          animeId: convertToAsciiSum(`dongmanguo:${anime.mediaId}`),
          bangumiId: anime.mediaId,
          animeTitle: `${anime.title}(${year})【动漫】from dongmanguo`,
          aliases: [],
          type: '动漫',
          typeDescription: '动漫',
          imageUrl: anime.imageUrl || '',
          startDate: anime.year ? generateValidStartDate(anime.year) : '',
          episodeCount: links.length,
          rating: 0,
          isFavorited: true,
          source: 'dongmanguo',
        };
        tmpAnimes.push(transformedAnime);
        addAnime({ ...transformedAnime, links }, detailStore);
        if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
      } catch (error) {
        log('warn', `[dongmanguo] 处理 ${anime.title} 失败: ${error?.message || error}`);
      }
    }));
    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  async fetchDanmakuPool(id) {
    const parsed = parseDongmanguoId(id);
    if (!parsed) throw new Error(`[dongmanguo] 无法解析剧集 ID: ${id}`);
    const payload = { videoId: parsed.videoId };
    if (parsed.playerCode) payload.playerCode = parsed.playerCode;
    if (parsed.episodeNum) payload.episodeNum = parsed.episodeNum;
    let data = {};
    for (let attempt = 0; attempt < DANMAKU_RETRY_DELAYS_MS.length; attempt += 1) {
      const delay = DANMAKU_RETRY_DELAYS_MS[attempt];
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      data = await this.call('/comment/danmaku', payload);
      if (Array.isArray(data.list) && data.list.length > 0) break;
      log('info', `[dongmanguo] 弹幕池返回空列表，重试 ${attempt + 1}/${DANMAKU_RETRY_DELAYS_MS.length}`);
    }
    return { ...data, videoId: parsed.videoId };
  }

  async getEpisodeDanmu(id) {
    try {
      const data = await this.fetchDanmakuPool(id);
      const list = Array.isArray(data.list) ? data.list : [];
      list.poolKey = data.poolKey || `video:${data.videoId || ''}`;
      return list;
    } catch (error) {
      log('warn', `[dongmanguo] 获取弹幕失败: ${error?.message || error}`);
      return [];
    }
  }

  async getEpisodeDanmuSegments(id) {
    const parsed = parseDongmanguoId(id);
    if (!parsed) return { type: 'dongmanguo', segmentList: [] };
    return {
      type: 'dongmanguo',
      segmentList: [{
        type: 'dongmanguo',
        url: buildDongmanguoLink(parsed.videoId, parsed.playerCode, parsed.episodeNum || 1),
        segment_start: 0,
        segment_end: 0,
      }],
    };
  }

  async getEpisodeSegmentDanmu(segment) {
    return await this.getEpisodeDanmu(segment.url);
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.dongmanguo-json',
      payload: {
        code: 200,
        success: true,
        msg: '操作成功',
        data: { list: comments, poolKey: comments.poolKey || '', total: comments.length },
      },
      options: { platformTag: 'dongmanguo', extractLikes: true },
    };
  }

  formatComments(comments) {
    return formatDongmanguoComments(comments);
  }
}
