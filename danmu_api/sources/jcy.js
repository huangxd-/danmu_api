import { randomBytes, createHash } from 'node:crypto';
import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from '../utils/log-util.js';
import { httpGet, httpPost } from '../utils/http-util.js';
import { base64ToBytes, convertToAsciiSum } from '../utils/codec-util.js';
import { addAnime, removeEarliestAnime } from '../utils/cache-util.js';
import { titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from '../utils/common-util.js';
import { generateValidStartDate } from '../utils/time-util.js';
import {
  JCY_APP_ID,
  JCY_ADDRESSING_APP_ID,
  JCY_BASE_PATH,
  JCY_SEEDS,
  JCY_UA,
  JCY_PAYLOADS,
  JCY_PAYLOAD_VERSION,
  JCY_CERTIFICATE,
  JCY_SIGNING_PUBLIC_KEY,
  assembleJcyBootstrapVersion,
  validateJcyBootstrap,
  verifyJcyAddressing,
  jcyFingerprintHeaders,
} from '../utils/jcy-esdk.js';
import {
  deriveBootstrapCandidates,
  decodeBootstrapImage,
  esdkEncrypt,
  esdkDecrypt,
} from '../utils/dongmanguo-esdk.js';

const JCY_DANMAKU_RETRY_DELAYS_MS = [0, 500, 1000];
const JCY_INIT_TIMEOUT_MS = 30_000;
const JCY_SEARCH_MAX_PAGES = 3;
const JCY_SEARCH_PAGE_SIZE = 10;
const JCY_MAX_SEARCH_ITEMS = 32;

export function buildJcyLink(videoId, playerCode = '', episodeNum = 1) {
  return `jcy:${videoId}:${playerCode || ''}:${episodeNum || 1}`;
}

export function parseJcyId(id) {
  const text = String(id || '').trim().replace(/^jcy:/i, '');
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

function parseJsonPreservingBigInts(text, { asBigInt = false } = {}) {
  const source = String(text);
  let out = '';
  let i = 0;
  let inString = false;
  while (i < source.length) {
    const ch = source[i];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        if (i + 1 < source.length) out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      let j = i;
      if (source[j] === '-') j += 1;
      const digitsStart = j;
      while (j < source.length && source[j] >= '0' && source[j] <= '9') j += 1;
      const digitCount = j - digitsStart;
      let isIntegerToken = true;
      if (source[j] === '.' || source[j] === 'e' || source[j] === 'E') {
        isIntegerToken = false;
        while (j < source.length && /[0-9eE+\-.]/.test(source[j])) j += 1;
      }
      const token = source.slice(i, j);
      if (isIntegerToken && digitCount >= 16) {
        out += asBigInt ? `"__JCY_BIGINT__${token}"` : `"${token}"`;
      } else {
        out += token;
      }
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return JSON.parse(out, asBigInt
    ? (key, value) => (typeof value === 'string' && value.startsWith('__JCY_BIGINT__')
      ? BigInt(value.slice('__JCY_BIGINT__'.length))
      : value)
    : undefined);
}

function parseJcyColor(raw) {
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

export function formatJcyComments(comments) {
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
      color: (parseJcyColor(item.color) & 0xFFFFFF) >>> 0,
      content: text,
      like,
      like_num: like,
      fontSize,
    });
  }
  return result;
}

export default class JcySource extends BaseSource {
  constructor(options = {}) {
    super();
    this.protocol = {
      addressingAppId: JCY_ADDRESSING_APP_ID,
      appId: JCY_APP_ID,
      seeds: JCY_SEEDS,
      payloads: JCY_PAYLOADS,
      payloadVersion: JCY_PAYLOAD_VERSION,
      signingPublicKey: JCY_SIGNING_PUBLIC_KEY,
      certificate: JCY_CERTIFICATE,
      ...options,
    };
    this.session = null;
    this.sessionPromise = null;
    this.sessionGeneration = 0;
    this.pendingExcluded = null;
  }

  baseHeaders(extra = {}) {
    return {
      'User-Agent': JCY_UA,
      'X-App-Id': this.protocol.appId,
      'X-Platform': 'Android',
      ...extra,
    };
  }

  async discoverBases(deadline = Date.now() + JCY_INIT_TIMEOUT_MS) {
    let lastError;
    for (const seed of this.protocol.seeds.slice(0, 4)) {
      try {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const url = new URL('/api/v1/resolve', seed);
        url.searchParams.set('app_id', this.protocol.addressingAppId);
        const res = await httpGet(url.href, {
          headers: { 'User-Agent': JCY_UA },
          timeout: Math.min(8000, remaining),
          retries: 0,
          rawData: true,
        });
        const envelope = parseJsonPreservingBigInts(res.data, { asBigInt: true });
        return verifyJcyAddressing(envelope.data, this.protocol);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('[jcy] 寻址服务暂时不可用');
  }

  async initialize(excludedBases = new Set()) {
    const deadline = Date.now() + JCY_INIT_TIMEOUT_MS;
    const { bases, ttl } = await this.discoverBases(deadline);
    let lastError;
    const bootstrapVersion = assembleJcyBootstrapVersion(this.protocol.payloadVersion);
    for (const base of bases) {
      if (excludedBases.has(base)) continue;
      try {
        const now = Date.now();
        if (now >= deadline) throw new Error('[jcy] 初始化超时');
        const url = new URL(`${JCY_BASE_PATH}/auth/bootstrap.jpg`, base);
        url.searchParams.set('appId', this.protocol.appId);
        url.searchParams.set('sv', String(bootstrapVersion));
        url.searchParams.set('_t', String(now));
        const res = await httpGet(url.href, {
          headers: this.baseHeaders(),
          base64Data: true,
          timeout: Math.min(12000, Math.max(1000, deadline - now)),
          retries: 0,
        });
        const serverDate = Date.parse(res.headers?.date || '');
        const serverTime = Number.isFinite(serverDate) ? serverDate : now;
        const clockOffset = serverTime - now;
        const config = validateJcyBootstrap(decodeBootstrapImage(
          Buffer.from(base64ToBytes(res.data)),
          deriveBootstrapCandidates(this.protocol.payloads, this.protocol.appId, Math.trunc(serverTime / 1000))
        ));
        const masterKey = Buffer.from(config.masterSecret);
        const deviceId = randomBytes(16).toString('hex');
        const timestamp = Date.now() + clockOffset;
        const negotiateRes = await httpPost(`${base}${JCY_BASE_PATH}/auth/negotiate`, esdkEncrypt(
          masterKey,
          Buffer.from(JSON.stringify({ deviceId, platform: 'Android' })),
          Math.trunc(timestamp / 1000)
        ), {
          headers: this.baseHeaders({
            'X-Key-Version': String(config.keyVersion),
            'Content-Type': 'application/octet-stream',
          }),
          base64Data: true,
          timeout: Math.min(12000, Math.max(1000, deadline - Date.now())),
          retries: 0,
        });
        const envelope = this.decodeEnvelope(negotiateRes, masterKey);
        const data = envelope.data;
        if (!data || typeof data.deviceSecret !== 'string' || data.keyVersion === undefined
          || (data.deviceId != null && data.deviceId !== deviceId)) {
          throw new Error('[jcy] 设备协商响应无效');
        }
        return {
          base,
          config,
          deviceId,
          key: Buffer.from(data.deviceSecret),
          keyVersion: String(data.keyVersion),
          clockOffset,
          expiresAt: Date.now() + ttl * 1000,
        };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error('[jcy] 匿名初始化暂时不可用');
  }

  async ensureSession(excludedBase = null) {
    if (this.session && this.session.expiresAt > Date.now()) return this.session;
    if (!this.sessionPromise) {
      const excluded = new Set(excludedBase ? [excludedBase] : []);
      this.pendingExcluded = excluded;
      const gen = this.sessionGeneration;
      this.sessionPromise = this.initialize(excluded).then(session => {
        if (gen === this.sessionGeneration) this.session = session;
        return session;
      }).finally(() => {
        this.sessionPromise = null;
        this.pendingExcluded = null;
      });
    } else if (excludedBase) {
      this.pendingExcluded?.add(excludedBase);
    }
    return await this.sessionPromise;
  }

  decodeEnvelope(response, key) {
    const packet = Buffer.from(base64ToBytes(response.data));
    let envelope;
    try {
      if (packet[0] === 3) {
        envelope = parseJsonPreservingBigInts(esdkDecrypt(key, packet).toString('utf8'));
      } else {
        envelope = parseJsonPreservingBigInts(packet.toString('utf8'));
      }
    } catch {
      const error = new Error('[jcy] 响应解密或完整性校验失败');
      error.refreshable = true;
      error.protocolFailure = true;
      throw error;
    }
    if (!envelope || typeof envelope !== 'object') {
      const error = new Error('[jcy] 响应格式无效');
      error.refreshable = true;
      error.protocolFailure = true;
      throw error;
    }
    const refreshable = [401, 403].includes(Number(envelope.code));
    if (Number(envelope.code) !== 200 || !Object.hasOwn(envelope, 'data')) {
      const error = new Error(`[jcy] 接口业务校验失败 code=${envelope.code} msg=${envelope.msg || envelope.message || ''}`);
      error.refreshable = refreshable;
      error.business = true;
      throw error;
    }
    if (envelope.data?.success === false) {
      const error = new Error(`[jcy] 接口业务返回失败 msg=${envelope.data?.message || ''}`);
      error.refreshable = refreshable;
      error.business = true;
      throw error;
    }
    return envelope;
  }

  async call(path, payload, excludeBase = null) {
    let failedBase = excludeBase;
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession(failedBase);
      const retryingSameBase = Boolean(failedBase);
      const timestamp = Date.now() + session.clockOffset;
      const nonce = randomBytes(16).toString('hex');
      const signature = createHash('md5').update(`${timestamp}${nonce}${this.protocol.appId}${session.config.signSecret}`).digest('hex');
      const body = esdkEncrypt(
        session.key,
        Buffer.from(JSON.stringify(payload)),
        Math.trunc(timestamp / 1000)
      );
      try {
        const res = await httpPost(`${session.base}${JCY_BASE_PATH}${path}`, body, {
          headers: this.baseHeaders({
            'X-Key-Version': session.keyVersion,
            'Content-Type': 'application/octet-stream',
            'X-Signature': signature,
            'X-Timestamp': String(timestamp),
            'X-Nonce': nonce,
            ...jcyFingerprintHeaders(session.config, session.deviceId, timestamp, this.protocol.certificate),
          }),
          base64Data: true,
          timeout: 15000,
          retries: 0,
        });
        const envelope = this.decodeEnvelope(res, session.key);
        return envelope.data || {};
      } catch (error) {
        lastError = error;
        const status = Number(String(error?.message || '').match(/status:\s*(\d+)/i)?.[1]) || 0;
        const connectionFailure = !error?.business && !error?.protocolFailure && status === 0;
        const refreshable = connectionFailure || error?.refreshable === true || [401, 403].includes(status);
        if (this.session === session && (connectionFailure || attempt === 0 && refreshable)) this.session = null;
        if (attempt === 0 && refreshable) {
          if (connectionFailure && !retryingSameBase) {
            failedBase = session.base;
          } else {
            this.sessionGeneration += 1;
          }
          continue;
        }
        throw error;
      }
    }
    throw lastError || new Error(`[jcy] ${path} 请求失败`);
  }

  async search(keyword) {
    log('info', `[jcy] 开始搜索: ${keyword}`);
    try {
      const results = [];
      const seen = new Set();
      for (let page = 1; page <= JCY_SEARCH_MAX_PAGES; page += 1) {
        const data = await this.call('/video/search', {
          keyword: String(keyword),
          pageIndex: page,
          pageSize: JCY_SEARCH_PAGE_SIZE,
          categoryId: '',
          tags: '',
          seriesMerge: 0,
        });
        const videos = Array.isArray(data.videos) ? data.videos : [];
        for (const v of videos) {
          if (!v || !v.id) continue;
          const mediaId = String(v.id);
          if (seen.has(mediaId)) continue;
          seen.add(mediaId);
          results.push({
            provider: 'jcy',
            mediaId,
            title: String(v.title || ''),
            year: v.year || v.publishYear || null,
            imageUrl: v.coverUrl || v.posterUrl || v.pic || v.cover || '',
            note: v.updateSchedule || v.customText || '',
            type: v.categoryName || '动漫',
            typeDescription: v.categoryName || '动漫',
            episodeCount: Number(v.totalEpisodes) || 0,
            player: Array.isArray(v.player) ? v.player : [],
          });
          if (results.length >= JCY_MAX_SEARCH_ITEMS) return results;
        }
        if (videos.length < JCY_SEARCH_PAGE_SIZE) break;
      }
      return results;
    } catch (error) {
      log('warn', `[jcy] 搜索失败: ${error?.message || error}`);
      return [];
    }
  }

  async getPlayerCode(videoId, preferred = '') {
    if (preferred) return preferred;
    const detail = await this.getDetail(videoId);
    const players = Array.isArray(detail.video?.player) ? detail.video.player : [];
    return String(players[0]?.playerCode || '');
  }

  async getDetail(videoId) {
    return await this.call('/video/detail', { videoId: String(videoId) });
  }

  async getEpisodes(id) {
    const parsed = parseJcyId(id);
    if (!parsed) return [];
    try {
      const playerCode = await this.getPlayerCode(parsed.videoId, parsed.playerCode);
      const payload = { videoId: parsed.videoId, code: playerCode };
      const data = await this.call('/resolve/episodes', payload);
      const episodes = Array.isArray(data.episodes) ? data.episodes : [];
      const seen = new Set();
      const result = [];
      for (const ep of episodes) {
        if (!ep || ep.episodeNum === null || ep.episodeNum === undefined) continue;
        if (ep.code && playerCode && String(ep.code) !== String(playerCode)) continue;
        const code = String(ep.code || playerCode || '');
        const episodeNum = Number(ep.episodeNum);
        if (!Number.isSafeInteger(episodeNum) || episodeNum < 1 || seen.has(episodeNum)) continue;
        seen.add(episodeNum);
        const title = String(ep.displayName || ep.episodeName || `第${episodeNum}集`);
        result.push({
          vid: String(parsed.videoId),
          id: `${parsed.videoId}:${code}:${episodeNum}`,
          title,
          link: buildJcyLink(parsed.videoId, code, episodeNum),
        });
      }
      return result;
    } catch (error) {
      log('warn', `[jcy] 获取选集失败: ${error?.message || error}`);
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
        const preferredPlayer = anime.player?.[0]?.playerCode || '';
        const episodes = await this.getEpisodes(buildJcyLink(anime.mediaId, preferredPlayer, 1));
        if (!episodes.length) return;
        const year = anime.year || 'N/A';
        const links = episodes.map(ep => ({
          name: ep.title,
          url: ep.link,
          title: `【jcy】 ${ep.title}`,
        }));
        const transformedAnime = {
          animeId: convertToAsciiSum(`jcy:${anime.mediaId}`),
          bangumiId: anime.mediaId,
          animeTitle: `${anime.title}(${year})【${anime.type || '动漫'}】from jcy`,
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
    }));
    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  async fetchDanmakuPool(id) {
    const parsed = parseJcyId(id);
    if (!parsed) throw new Error(`[jcy] 无法解析剧集 ID: ${id}`);
    let lastError;
    for (let attempt = 0; attempt < JCY_DANMAKU_RETRY_DELAYS_MS.length; attempt += 1) {
      const delay = JCY_DANMAKU_RETRY_DELAYS_MS[attempt];
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const playerCode = await this.getPlayerCode(parsed.videoId, parsed.playerCode);
        const payload = {
          videoId: parsed.videoId,
          playerCode,
          episodeNum: parsed.episodeNum || 1,
        };
        const data = await this.call('/comment/danmaku', payload);
        if (Array.isArray(data.list) && data.list.length > 0) return { ...data, videoId: parsed.videoId };
        lastError = new Error('[jcy] 弹幕池返回空列表');
        if (attempt + 1 < JCY_DANMAKU_RETRY_DELAYS_MS.length) {
          log('info', `[jcy] 弹幕池返回空列表，重试 ${attempt + 1}/${JCY_DANMAKU_RETRY_DELAYS_MS.length}`);
        }
      } catch (error) {
        lastError = error;
        if (attempt + 1 >= JCY_DANMAKU_RETRY_DELAYS_MS.length) throw error;
        log('warn', `[jcy] 获取弹幕失败，重试 ${attempt + 1}/${JCY_DANMAKU_RETRY_DELAYS_MS.length}: ${error?.message || error}`);
      }
    }
    if (lastError && lastError.message !== '[jcy] 弹幕池返回空列表') throw lastError;
    return { list: [], total: 0, poolKey: `video:${parsed.videoId}`, videoId: parsed.videoId };
  }

  async getEpisodeDanmu(id) {
    try {
      const data = await this.fetchDanmakuPool(id);
      const list = Array.isArray(data.list) ? data.list : [];
      list.poolKey = data.poolKey || `video:${data.videoId || ''}`;
      return list;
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
      segmentList: [{
        type: 'jcy',
        url: buildJcyLink(parsed.videoId, parsed.playerCode, parsed.episodeNum || 1),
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
      options: { platformTag: 'jcy', extractLikes: true },
    };
  }

  formatComments(comments) {
    return formatJcyComments(comments);
  }
}
