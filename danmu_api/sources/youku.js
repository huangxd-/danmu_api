import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from "../utils/log-util.js";
import { buildQueryString, httpGet, httpPost } from "../utils/http-util.js";
import { printFirst200Chars, titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle, withDubVersionLabel, formatDubVersionTitle } from "../utils/common-util.js";
import { md5, convertToAsciiSum } from "../utils/codec-util.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { SegmentListResponse } from '../models/dandan-model.js';
import { resolveSourceChannels, runChannelFallback, parseChannelJson, assertChannelSuccess } from '../utils/source-channels.js';
import { assertDanAnyChannelConformity } from '../utils/dan-any.js';

const youkuSegmentContext = new WeakMap();
const YOUKU_APK_SALT = 'HsX7gMW8FvcHIPs4dgyxDrK7ff4ANJDj';
const YOUKU_WEB_SALT = 'MkmC9SoIw6xCkSKHhJ7b5D2r51kBiREr';
const YOUKU_MTOP_APP_KEY = '24679788';

// =====================
// 获取优酷弹幕
// =====================

/**
 * 生成本地兜底 cna。
 * 优酷弹幕接口只把 cna 当作请求体里的客户端标识（guid）回传，不校验其来源，
 * mmstat 域名被广告过滤/私人 DNS 拦截时可用本地生成值代替（详见 getEpisodeDanmuSegments）。
 */
function generateLocalCna() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(24);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let cna = '';
  for (const byte of bytes) {
    cna += chars[byte % chars.length];
  }
  return cna;
}

const YOUKU_MTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36';
const YOUKU_APK_CHANNELS = {
  apk: { salt: YOUKU_APK_SALT, ctype: "3002", cver: "3.0.9", extraBody: { aid: "", cid: "0", lid: "", ouid: "", num: 360, adid: "" } },
  web: { salt: YOUKU_WEB_SALT, ctype: 10004, cver: "v1.0", extraBody: {} },
};

function youkuUtf8ToLatin1(str) {
  let result = '';
  for (let i = 0; i < str.length; i++) {
    const charCode = str.charCodeAt(i);
    if (charCode > 255) result += encodeURIComponent(str[i]);
    else result += str[i];
  }
  return result;
}

function youkuBase64Encode(input) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  let buffer = 0;
  let bufferLength = 0;
  for (let i = 0; i < input.length; i++) {
    buffer = (buffer << 8) | input.charCodeAt(i);
    bufferLength += 8;
    while (bufferLength >= 6) {
      output += chars[(buffer >> (bufferLength - 6)) & 0x3F];
      bufferLength -= 6;
    }
  }
  if (bufferLength > 0) output += chars[(buffer << (6 - bufferLength)) & 0x3F];
  while (output.length % 4 !== 0) output += '=';
  return output;
}

function youkuMtopSign(ctx, data, t) {
  return md5([String(ctx._m_h5_tk).slice(0, 32), t, YOUKU_MTOP_APP_KEY, data].join('&')).toString().toLowerCase();
}

function youkuBuildMtopRequest(ctx, mat, channel) {
  const cfg = YOUKU_APK_CHANNELS[channel];
  const msg = {
    ctime: Date.now(),
    ctype: cfg.ctype,
    cver: cfg.cver,
    guid: ctx.cna,
    mat,
    mcount: 1,
    pid: 0,
    sver: "3.1.0",
    type: 1,
    vid: ctx.video_id,
    ...cfg.extraBody,
  };
  const msg_b64encode = youkuBase64Encode(youkuUtf8ToLatin1(JSON.stringify(msg)));
  msg.msg = msg_b64encode;
  msg.sign = md5(`${msg_b64encode}${cfg.salt}`).toString().toLowerCase();

  const data = JSON.stringify(msg);
  const t = Date.now();
  const params = {
    jsv: "2.5.6",
    appKey: YOUKU_MTOP_APP_KEY,
    t,
    sign: youkuMtopSign(ctx, data, t),
    api: "mopen.youku.danmu.list",
    v: "1.0",
    type: "originaljson",
    dataType: "jsonp",
    timeout: "20000",
    jsonpIncPrefix: "utility",
  };
  return { url: `${ctx.api_danmaku}?${buildQueryString(params)}`, data };
}

export function isYoukuCdnAuthError(error) {
  const status = error?.status ?? error?.statusCode ?? error?.response?.status;
  const message = String(error?.message || error || '');
  return status === 401 || status === 403
    || /HTTP error! status: (401|403)\b/.test(message);
}

export function isYoukuCdnTokenError(error) {
  const message = String(error?.message || error || '');
  return isYoukuCdnAuthError(error) || error?.isYoukuCdnTokenFailure === true
    || /未返回 listUrl|token.*expired|invalid.*token/i.test(message);
}

async function youkuFetchCdnListUrl(ctx) {
  if (ctx.listUrl) return ctx.listUrl;
  if (ctx.cdnUnavailable) throw new Error('CDN 弹幕令牌不可用');
  if (ctx.cdnRetryAfter > Date.now()) throw new Error('CDN 弹幕令牌暂不可用');
  if (!ctx.listUrlPromise) {
    ctx.listUrlPromise = (async () => {
      const t = Date.now();
      const data = JSON.stringify({ vid: ctx.video_id });
      const params = {
        jsv: "2.5.6",
        appKey: YOUKU_MTOP_APP_KEY,
        t,
        sign: youkuMtopSign(ctx, data, t),
        api: "mtop.youku.danmu.common.refreshAccessToken",
        v: "1.0",
        type: "originaljson",
        dataType: "json",
      };
      const url = `https://acs.youku.com/h5/mtop.youku.danmu.common.refreshAccessToken/1.0/?${buildQueryString(params)}`;
      const res = await httpPost(url, buildQueryString({ data }), {
        headers: {
          "Cookie": `_m_h5_tk=${ctx._m_h5_tk};_m_h5_tk_enc=${ctx._m_h5_tk_enc};`,
          "Referer": "https://v.youku.com",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": YOUKU_MTOP_UA,
        },
        allow_redirects: false,
        retries: 1,
      });
      let payload;
      try {
        payload = parseChannelJson(res, '[youku] refreshAccessToken 外层');
        assertChannelSuccess(payload, { label: '[youku] refreshAccessToken 外层', allowedCodes: [0, '0', 'SUCCESS'] });
      } catch (error) {
        error.isYoukuCdnTokenFailure = true;
        throw error;
      }
      const rawResult = payload.data?.result;
      let result;
      try {
        result = typeof rawResult === "string" ? JSON.parse(rawResult) : rawResult;
      } catch {
        throw new Error('[youku] refreshAccessToken 内层 result 非合法 JSON');
      }
      if (!result || typeof result !== 'object') throw new Error('[youku] refreshAccessToken 内层响应缺少 result');
      if (result.code !== undefined && !['0', 0].includes(result.code)) {
        throw new Error(`[youku] refreshAccessToken 内层返回非预期 code=${result.code}${result.message ? ` msg=${result.message}` : ''}`);
      }
      const listUrl = result?.listUrl || result?.data?.listUrl;
      if (!listUrl) throw new Error('[youku] refreshAccessToken 内层未返回 listUrl');
      ctx.listUrl = listUrl;
      return listUrl;
    })().catch(error => {
      if (isYoukuCdnTokenError(error)) ctx.cdnUnavailable = true;
      else {
        const failures = ctx.cdnRetryFailures || 0;
        ctx.cdnRetryFailures = failures + 1;
        ctx.cdnRetryAfter = Date.now() + Math.min(5_000 * 2 ** failures, 30_000);
      }
      throw error;
    }).finally(() => { ctx.listUrlPromise = null; });
  }
  return await ctx.listUrlPromise;
}

function youkuCdnMatUrl(listUrl, mat) {
  return `${listUrl}${listUrl.includes('?') ? '&' : '?'}mat=${mat}&grade=0`;
}

function youkuExtractListUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('mat');
    parsed.searchParams.delete('grade');
    return parsed.toString();
  } catch {
    return '';
  }
}

async function youkuRequestMtopMat(ctx, mat, channel) {
  const { url, data } = youkuBuildMtopRequest(ctx, mat, channel);
  const response = await httpPost(url, buildQueryString({ data }), {
    headers: {
      "Cookie": `_m_h5_tk=${ctx._m_h5_tk};_m_h5_tk_enc=${ctx._m_h5_tk_enc};`,
      "Referer": "https://v.youku.com",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": YOUKU_MTOP_UA,
    },
    allow_redirects: false,
    retries: 1,
  });
  const payload = parseChannelJson(response, '[youku] mtop 外层');
  assertChannelSuccess(payload, { label: '[youku] mtop 外层', allowedCodes: [0, '0', 'SUCCESS'] });
  const raw = payload.data?.result;
  if (!raw) {
    await assertDanAnyChannelConformity('dan_any.adapter.youku-json', payload, { label: '[youku] mtop 内层' });
    throw new Error('[youku] mtop 内层响应缺少 result');
  }
  let result;
  try {
    result = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('[youku] mtop 内层 result 非合法 JSON');
  }
  if (!result || typeof result !== 'object') throw new Error('[youku] mtop 内层 result 非对象');
  if (String(result.code) === "-1") throw new Error(`[youku] mtop 内层 code=-1: ${result.message || ''}`);
  if (result.code !== undefined && ![0, '0', 1, '1'].includes(String(result.code))) {
    throw new Error(`[youku] mtop 内层返回非预期 code=${result.code}${result.message ? ` msg=${result.message}` : ''}`);
  }
  const items = result.data?.result;
  if (!Array.isArray(items)) {
    const listType = items === null ? 'null' : typeof items;
    throw new Error(`[youku] mtop 内层返回不符合 youku-json 结构 (列表类型=${listType})`);
  }
  return items;
}

async function youkuRequestCdnMat(ctx, mat) {
  const request = async (listUrl) => await httpGet(youkuCdnMatUrl(listUrl, mat), {
    headers: { "Referer": "https://v.youku.com", "User-Agent": YOUKU_MTOP_UA },
    retries: 1,
  });
  let listUrl = await youkuFetchCdnListUrl(ctx);
  let response;
  try {
    response = await request(listUrl);
  } catch (error) {
    if (!isYoukuCdnAuthError(error)) throw error;
    ctx.listUrl = '';
    listUrl = await youkuFetchCdnListUrl(ctx);
    response = await request(listUrl);
  }
  if (response?.status === 401 || response?.status === 403 || /token.*expired|invalid.*token/i.test(JSON.stringify(response?.data || ''))) {
    ctx.listUrl = '';
    listUrl = await youkuFetchCdnListUrl(ctx);
    if (Array.isArray(ctx.segments)) {
      for (const segment of ctx.segments) {
        if (segment.channel === 'cdn') segment.url = youkuCdnMatUrl(listUrl, Math.round((Number(segment.segment_start) || 0) / 60));
      }
    }
    response = await request(listUrl);
  }
  const payload = parseChannelJson(response, '[youku] cdn');
  assertChannelSuccess(payload, { label: '[youku] cdn', allowedCodes: [0, '0', 1, '1'] });
  const items = payload?.data?.list ?? payload?.data?.result;
  if (!Array.isArray(items)) {
    await assertDanAnyChannelConformity('dan_any.adapter.youku-json', payload, { label: '[youku] cdn' });
    throw new Error('[youku] cdn 响应不符合 youku-json 结构');
  }
  return items;
}

export default class YoukuSource extends BaseSource {
  constructor() {
    super();
    // mmstat 取 cna 失败后置为 true，后续请求直接复用本地 cna，避免每次都等待失败请求超时
    this._useFallbackCna = false;
    this._fallbackCna = null;
  }

  _getFallbackCna() {
    if (!this._fallbackCna) {
      this._fallbackCna = generateLocalCna();
    }
    return this._fallbackCna;
  }

  _emptySegmentList() {
    return new SegmentListResponse({
      "type": "youku",
      "segmentList": []
    });
  }

  convertYoukuUrl(url) {
    // 使用正则表达式提取 vid 参数
    const vidMatch = url.match(/vid=([^&]+)/);
    if (!vidMatch || !vidMatch[1]) {
      return null; // 如果没有找到 vid 参数，返回 null
    }

    const vid = vidMatch[1];
    // 构造新的 URL
    return `https://v.youku.com/v_show/id_${vid}.html`;
  }

  /**
   * 过滤优酷搜索项
   * @param {Object} component - 搜索组件
   * @param {string} keyword - 搜索关键词
   * @returns {Object|null} 过滤后的结果
   */
  filterYoukuSearchItem(component, keyword) {
    const commonData = component.commonData;
    if (!commonData || !commonData.titleDTO) {
      return null;
    }

    // 过滤非优酷内容
    if (commonData.isYouku !== 1 && commonData.hasYouku !== 1) {
      return null;
    }

    const title = commonData.titleDTO.displayName;

    // 过滤不相关内容
    const skipKeywords = ["中配版", "抢先看", "非正片", "解读", "揭秘", "赏析", "《"];
    if (skipKeywords.some(kw => title.includes(kw))) {
      return null;
    }

    // 提取年份
    const yearMatch = commonData.feature.match(/[12][890][0-9][0-9]/);
    const year = yearMatch ? parseInt(yearMatch[0]) : null;

    // 清理标题 (移除HTML标签和特殊符号)
    let cleanedTitle = title.replace(/<[^>]+>/g, '').replace(/【.+?】/g, '').trim().replace(/:/g, '：');

    // 提取媒体类型（参考 Python 版本的 _extract_media_type_from_response）
    let mediaType = "电视剧"; // 默认类型
    const cats = (commonData.cats || "").toLowerCase();
    const feature = (commonData.feature || "").toLowerCase();
    
    // 优先使用 cats 字段
    if (cats.includes("动漫") || cats.includes("anime")) {
      mediaType = "动漫";
    } else if (cats.includes("电影") || cats.includes("movie")) {
      mediaType = "电影";
    } else if (cats.includes("电视剧") || cats.includes("drama")) {
      mediaType = "电视剧";
    } else if (cats.includes("综艺") || cats.includes("variety")) {
      mediaType = "综艺";
    }
    // 备用：从 feature 字段提取
    else if (feature.includes("动漫")) {
      mediaType = "动漫";
    } else if (feature.includes("电影")) {
      mediaType = "电影";
    } else if (feature.includes("电视剧")) {
      mediaType = "电视剧";
    } else if (feature.includes("综艺")) {
      mediaType = "综艺";
    }

    return {
      provider: "youku",
      mediaId: commonData.showId,
      title: cleanedTitle,
      type: mediaType,
      year: year,
      imageUrl: commonData.posterDTO ? commonData.posterDTO.vThumbUrl : null,
      episodeCount: commonData.episodeTotal,
      cats: commonData.cats // 保存分类信息用于后续判断
    };
  }

  async search(keyword) {
    try {
      log("info", `[youku] 开始搜索: ${keyword}`);

      const encodedKeyword = encodeURIComponent(keyword);
      const encodedUA = encodeURIComponent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36");
      const searchUrl = `https://search.youku.com/api/search?keyword=${encodedKeyword}&userAgent=${encodedUA}&site=1&categories=0&ftype=0&ob=0&pg=1`;

      const response = await httpGet(searchUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
          'Accept': 'application/json',
          'Referer': 'https://www.youku.com/'
        }
      });

      if (!response || !response.data) {
        log("info", "[youku] 搜索响应为空");
        return [];
      }

      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      if (!data.pageComponentList) {
        log("info", "[youku] 搜索无结果");
        return [];
      }

      // 过滤和处理搜索结果
      const results = [];
      for (const component of data.pageComponentList) {
        const filtered = this.filterYoukuSearchItem(component, keyword);
        if (filtered) {
          results.push(filtered);
        }
      }

      log("info", `[youku] 搜索找到 ${results.length} 个有效结果`);
      return results;

    } catch (error) {
      log("error", "[youku] 搜索出错:", error.message);
      return [];
    }
  }

  // 分集接口不返回剧名，剧集 show 详情标题带配音版本标注（如「假面骑士加布 中配版」）；
  // 豆瓣链路的条目缺少版本标识，只有该链路会额外请求一次
  async getShowName(showId) {
    if (!showId) return null;
    const url = `https://openapi.youku.com/v2/shows/show.json?client_id=53e6cc67237fc59a&package=com.huawei.hwvplayer.youku&show_id=${showId}`;
    try {
      const response = await httpGet(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }
      });
      const data = typeof response?.data === 'string' ? JSON.parse(response.data) : response?.data;
      return data?.name || null;
    } catch (error) {
      log('error', '[youku] 获取剧集标题失败:', error.message);
      return null;
    }
  }

  async getEpisodes(id) {
    try {
      log("info", `[youku] 获取分集列表: show_id=${id}`);

      // 第一步：获取第一页以确定总数
      const pageSize = 100;
      const firstPage = await this._getEpisodesPage(id, 1, pageSize);

      if (!firstPage || !firstPage.videos || firstPage.videos.length === 0) {
        log("info", "[youku] 未找到分集信息");
        return [];
      }

      let allEpisodes = [...firstPage.videos];
      const totalCount = firstPage.total;

      // 第二步：如果有多页，并发获取剩余页面
      if (totalCount > pageSize) {
        const totalPages = Math.ceil(totalCount / pageSize);
        log("info", `[youku] 检测到 ${totalCount} 个分集，将并发请求 ${totalPages} 页`);

        const pagePromises = [];
        for (let page = 2; page <= totalPages; page++) {
          pagePromises.push(this._getEpisodesPage(id, page, pageSize));
        }

        const results = await Promise.allSettled(pagePromises);
        for (let i = 0; i < results.length; i++) {
          const result = results[i];
          if (result.status === 'fulfilled' && result.value && result.value.videos) {
            allEpisodes.push(...result.value.videos);
          } else if (result.status === 'rejected') {
            log("error", `[youku] 获取分集页面 ${i + 2} 失败:`, result.reason);
          }
        }

        log("info", `[youku] 并发获取完成，共获取 ${allEpisodes.length} 个分集`);
      }

      log("info", `[youku] 共获取 ${allEpisodes.length} 集`);
      return allEpisodes;

    } catch (error) {
      log("error", "[youku] 获取分集出错:", error.message);
      return [];
    }
  }

  async _getEpisodesPage(showId, page, pageSize) {
    const url = `https://openapi.youku.com/v2/shows/videos.json?client_id=53e6cc67237fc59a&package=com.huawei.hwvplayer.youku&ext=show&show_id=${showId}&page=${page}&count=${pageSize}`;

    const response = await httpGet(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      }
    });

    if (!response || !response.data) {
      return null;
    }

    const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
    return data;
  }

  /**
   * 处理搜索结果
   * @param {Array} sourceAnimes 原始数据
   * @param {string} queryTitle 关键词
   * @param {Array} curAnimes 结果池
   * @param {Map|null} detailStore 详情缓存
   * @param {number|null} querySeason 目标季度
   */
  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    const tmpAnimes = [];

    // 添加错误处理，确保sourceAnimes是数组
    if (!sourceAnimes || !Array.isArray(sourceAnimes)) {
      log("error", "[youku] sourceAnimes is not a valid array");
      return [];
    }

    // 基础标题与季度匹配过滤
    let filteredAnimes = sourceAnimes.filter(s => titleMatches(s.title, queryTitle, querySeason));

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const s = extractSeasonNumberFromAnimeTitle(anime.title).season;
        return s === resolvedQuerySeason || (resolvedQuerySeason === 1 && s === null);
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[youku] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    const processYoukuAnimes = await Promise.all(filteredAnimes.map(async (anime) => {
        try {
          const eps = await this.getEpisodes(anime.mediaId);

          // 提取媒体类型
          const mediaType = this._extractMediaType(anime.cats, anime.type);

          // 处理和格式化分集
          const formattedEps = this._processAndFormatEpisodes(eps, mediaType);

          let links = [];
          for (const ep of formattedEps) {
            const fullUrl = ep.link || `https://v.youku.com/v_show/id_${ep.vid}.html`;
            links.push({
              "name": (ep.displayNumber ?? ep.episodeIndex).toString(),
              "url": fullUrl,
              "title": `【youku】 ${ep.title}`
            });
          }

          if (links.length > 0) {
            // 豆瓣链路的条目用剧集标题补配音版本标注，官方源条目标题来自平台搜索，不额外请求
            const displayTitle = anime.fromDouban
              ? withDubVersionLabel(anime.title, await this.getShowName(anime.mediaId))
              : anime.title;
            const numericAnimeId = convertToAsciiSum(anime.mediaId);
            let transformedAnime = {
              animeId: numericAnimeId,
              bangumiId: anime.mediaId,
              animeTitle: `${formatDubVersionTitle(displayTitle)}(${anime.year || 'N/A'})【${anime.type}】from youku`,
              type: anime.type,
              typeDescription: anime.type,
              imageUrl: anime.imageUrl,
              startDate: generateValidStartDate(anime.year),
              episodeCount: links.length,
              rating: 0,
              isFavorited: true,
              source: "youku",
            };

            tmpAnimes.push(transformedAnime);
            addAnime({...transformedAnime, links: links}, detailStore);

            if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
          }
        } catch (error) {
          log("error", `[youku] Error processing anime: ${error.message}`);
        }
      })
    );

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return processYoukuAnimes;
  }

  /**
   * 处理和格式化分集列表
   * @param {Array} rawEpisodes - 原始分集数据
   * @param {string} mediaType - 媒体类型 (variety/movie/drama/anime)
   * @returns {Array} 格式化后的分集列表
   */
  _processAndFormatEpisodes(rawEpisodes, mediaType = 'variety') {
    let filteredEpisodes = [...rawEpisodes];

    // 格式化分集标题
    const formattedEpisodes = filteredEpisodes.map((ep, index) => {
      const episodeIndex = index + 1;
      const officialNumber = /^\d+$/.test(String(ep.seq ?? '')) && Number(ep.seq) > 0 ? Number(ep.seq) : null;
      const title = this._formatEpisodeTitle(ep, episodeIndex, mediaType, officialNumber);

      // 平台集号与数组索引分开保留：展示与集数比对用平台集号，排序仍用索引
      return {
        vid: ep.id,
        title: title,
        episodeIndex: episodeIndex,
        displayNumber: officialNumber,
        link: ep.link
      };
    });

    return formattedEpisodes;
  }

  /**
   * 根据媒体类型格式化分集标题
   * @param {Object} ep - 分集对象
   * @param {number} episodeIndex - 分集索引
   * @param {string} mediaType - 媒体类型
   * @param {number|null} officialNumber - 平台标注的集号，跳过集数时与索引不同
   * @returns {string} 格式化后的标题
   */
  _formatEpisodeTitle(ep, episodeIndex, mediaType, officialNumber = null) {
    // 清理 displayName (移除日期前缀)
    let cleanDisplayName = ep.displayName || ep.title;
    const datePattern = /^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?=(?:第\d+期))|^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*:\s*/;
    cleanDisplayName = cleanDisplayName.replace(datePattern, '').trim();

    // 电影：直接使用原始标题
    if (mediaType === 'movie') {
      return cleanDisplayName;
    }

    // 综艺：使用 "第N期" 格式
    if (mediaType === 'variety') {
      const periodMatch = cleanDisplayName.match(/第(\d+)期/);
      if (periodMatch) {
        return `第${periodMatch[1]}期 ${ep.published?.split(' ')[0] ?? ''} ${cleanDisplayName}`;
      } else {
        return `第${episodeIndex}期 ${ep.published?.split(' ')[0] ?? ''} ${cleanDisplayName}`;
      }
    }

    // 电视剧/动漫：优先用平台集号，跳过集数时数组索引会与官方编号错位
    if (/^第\d+集/.test(cleanDisplayName)) {
      return cleanDisplayName;
    } else {
      return `第${officialNumber ?? episodeIndex}集 ${cleanDisplayName}`;
    }
  }

  /**
   * 从分类信息中提取媒体类型（参考 Python 版本的 _extract_media_type_from_response）
   * @param {string} cats - 分类字符串
   * @param {string} feature - 特征字符串
   * @returns {string} 媒体类型 (variety/movie/anime/drama)
   */
  _extractMediaType(cats, feature) {
    const catsLower = (cats || '').toLowerCase();
    const featureLower = (feature || '').toLowerCase();

    // 优先使用 cats 字段
    if (catsLower.includes('综艺') || catsLower.includes('variety')) {
      return 'variety';
    } else if (catsLower.includes('电影') || catsLower.includes('movie')) {
      return 'movie';
    } else if (catsLower.includes('动漫') || catsLower.includes('anime')) {
      return 'anime';
    } else if (catsLower.includes('电视剧') || catsLower.includes('drama')) {
      return 'drama';
    }
    
    // 备用：从 feature 字段提取
    if (featureLower.includes('综艺')) {
      return 'variety';
    } else if (featureLower.includes('电影')) {
      return 'movie';
    } else if (featureLower.includes('动漫')) {
      return 'anime';
    } else if (featureLower.includes('电视剧')) {
      return 'drama';
    }

    // 默认返回电视剧类型
    return 'drama';
  }

   async getEpisodeDanmu(id) {
    log("info", "[youku] 开始从本地请求优酷弹幕...", id);

    if (!id) {
      return [];
    }

    // 获取分片URL列表
    const segmentListResponse = await this.getEpisodeDanmuSegments(id);
    const segmentList = segmentListResponse?.segmentList ?? [];

    if (segmentList.length === 0) {
      log("info", "[youku] 未获取到弹幕分片，返回空结果");
      return [];
    }

    let contents = [];

    // 并发限制（可通过环境变量 YOUKU_CONCURRENCY 配置，默认 8）
    const concurrency = Math.max(1, Number(globals.youkuConcurrency) || 8);
    const segments = [...segmentList];

    for (let i = 0; i < segments.length; i += concurrency) {
      const batch = segments.slice(i, i + concurrency).map(segment => this.getEpisodeSegmentDanmu(segment));

      try {
        const settled = await Promise.allSettled(batch);
        for (const s of settled) {
          if (s.status === "fulfilled" && Array.isArray(s.value)) {
            contents = contents.concat(s.value);
          }
        }
      } catch (e) {
        log("error", "[youku] 优酷分段批量请求失败:", e.message);
      }
    }

    printFirst200Chars(contents);

    return contents;
  }

  async getEpisodeDanmuSegments(id) {
    log("info", "[youku] 获取优酷弹幕分段列表...", id);

    if (!id) {
      return this._emptySegmentList();
    }

    // 处理302场景
    // https://v.youku.com/video?vid=XNjQ4MTIwOTE2NA==&tpa=dW5pb25faWQ9MTAyMjEzXzEwMDAwNl8wMV8wMQ需要转成https://v.youku.com/v_show/id_XNjQ4MTIwOTE2NA==.html
    if (id.includes("youku.com/video?vid")) {
        id = this.convertYoukuUrl(id);
    }

    if (!id) {
      log("error", "[youku] Invalid URL");
      return this._emptySegmentList();
    }

    // 弹幕和视频信息 API 基础地址
    const api_video_info = "https://openapi.youku.com/v2/videos/show.json";
    const api_danmaku = "https://acs.youku.com/h5/mopen.youku.danmu.list/1.0/";

    // 手动解析 URL（没有 URL 对象的情况下）
    const regex = /^(https?:\/\/[^\/]+)(\/[^?#]*)/;
    const match = id.match(regex);

    let path;
    if (match) {
      path = match[2].split('/').filter(Boolean);  // 分割路径并去掉空字符串
      path.unshift("");
      log("info", "[youku]", path);
    } else {
      log("error", "[youku] Invalid URL");
      return this._emptySegmentList();
    }
    const video_id = path[path.length - 1].split(".")[0].slice(3);

    log("info", `[youku] video_id: ${video_id}`);

    // 获取页面标题和视频时长
    let res;
    try {
      const videoInfoUrl = `${api_video_info}?client_id=53e6cc67237fc59a&video_id=${video_id}&package=com.huawei.hwvplayer.youku&ext=show`;
      res = await httpGet(videoInfoUrl, {
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36",
        },
        allow_redirects: false
      });
    } catch (error) {
      log("error", "[youku] 请求视频信息失败:", error);
      return this._emptySegmentList();
    }

    let data;
    try {
      data = typeof res?.data === "string" ? JSON.parse(res.data) : res?.data;
    } catch (error) {
      log("error", "[youku] 视频信息解析失败:", error.message);
      return this._emptySegmentList();
    }
    if (!data) {
      log("error", "[youku] 视频信息为空");
      return this._emptySegmentList();
    }
    const title = data.title;
    const duration = Number(data.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      log("error", `[youku] 视频时长无效: ${data.duration}`);
      return this._emptySegmentList();
    }
    log("info", `[youku] 标题: ${title}, 时长: ${duration}`);

    const mtopHeaders = {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36",
    };

    // 获取 cna：mmstat 域名常被广告过滤/私人 DNS 拦截，
    // 首次失败后改用本地生成的等价格式 cna 兜底，之后不再请求该域名
    let cna = null;
    let _m_h5_tk_enc = null, _m_h5_tk = null;
    if (this._useFallbackCna) {
      cna = this._getFallbackCna();
    } else {
      try {
        const cnaUrl = "https://log.mmstat.com/eg.js";
        const cnaRes = await httpGet(cnaUrl, {
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36",
          },
          allow_redirects: false
        });
        const etag = cnaRes?.headers?.["etag"] || cnaRes?.headers?.["Etag"];
        if (typeof etag === "string" && etag.trim()) {
          cna = etag.replace(/^"|"$/g, '');
        }
      } catch (error) {
        log("info", `[youku] 获取 cna 失败，切换本地生成值兜底: ${error.message}`);
      }
      if (!cna) {
        this._useFallbackCna = true;
        cna = this._getFallbackCna();
        log("info", `[youku] 使用本地生成 cna 兜底: ${cna}`);
      }
    }

    // 获取 tk_enc / _m_h5_tk（mtop 签名 token 由服务端下发，无法本地生成）
    try {
      const tkEncUrl = "https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=24679788";
      let tkEncRes;
      while (!tkEncRes) {
        tkEncRes = await httpGet(tkEncUrl, {
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36",
          },
          allow_redirects: false
        });
      }
      const tkEncSetCookie = tkEncRes?.headers?.["set-cookie"] || tkEncRes?.headers?.["Set-Cookie"] || "";

      // 获取 _m_h5_tk_enc
      const tkEncMatch = tkEncSetCookie.match(/_m_h5_tk_enc=([^;]+)/);
      _m_h5_tk_enc = tkEncMatch ? tkEncMatch[1] : null;

      // 获取 _m_h5_tkh
      const tkH5Match = tkEncSetCookie.match(/_m_h5_tk=([^;]+)/);
      _m_h5_tk = tkH5Match ? tkH5Match[1] : null;

      log("info", `[youku] _m_h5_tk_enc: ${_m_h5_tk_enc}`);
      log("info", `[youku] _m_h5_tk: ${_m_h5_tk}`);
    } catch (error) {
      log("error", "[youku] 获取 tk_enc 失败:", error);
      return this._emptySegmentList();
    }

    if (!_m_h5_tk || !_m_h5_tk_enc) {
      log("error", "[youku] 未获取到有效的 mtop token，跳过弹幕请求");
      return this._emptySegmentList();
    }

    const step = 60; // 每60秒一个分段
    const max_mat = Math.ceil(duration / step);
    const mats = Array.from({ length: max_mat }, (_, i) => i);

    const ctx = {
      video_id, cna, _m_h5_tk, _m_h5_tk_enc, duration, mats, step, api_danmaku,
      listUrl: "", listUrlPromise: null, segments: [],
    };
    let segmentList = [];
    for (const channel of resolveSourceChannels("youku")) {
      try {
        if (channel === "cdn") await youkuFetchCdnListUrl(ctx);
        const list = [];
        for (const mat of mats) {
          const request = channel === "cdn" ? null : youkuBuildMtopRequest(ctx, mat, channel);
          const segment = {
            type: "youku",
            channel,
            segment_start: mat * step,
            segment_end: Math.min((mat + 1) * step, duration),
            url: channel === "cdn" ? youkuCdnMatUrl(ctx.listUrl, mat) : request.url,
            ...(channel === "cdn" ? {} : { data: request.data, _m_h5_tk, _m_h5_tk_enc }),
            cna, video_id, api_danmaku,
          };
          youkuSegmentContext.set(segment, ctx);
          list.push(segment);
        }
        ctx.segments = list;
        segmentList = list;
        break;
      } catch (error) {
        log("warn", `[youku] ${channel} 通道分片构造失败，尝试下一通道: ${error?.message || error}`);
      }
    }
    if (segmentList.length === 0) return this._emptySegmentList();
    const response = new SegmentListResponse({ type: "youku", segmentList });
    response.segmentList.forEach(segment => youkuSegmentContext.set(segment, ctx));
    ctx.segments = response.segmentList;
    return response;
  }

  async getEpisodeSegmentDanmu(segment) {
    const ctx = youkuSegmentContext.get(segment) || {
      _m_h5_tk: segment._m_h5_tk,
      _m_h5_tk_enc: segment._m_h5_tk_enc,
      cna: segment.cna,
      video_id: segment.video_id,
      api_danmaku: segment.api_danmaku,
      listUrl: segment.channel === "cdn" ? youkuExtractListUrl(segment.url) : "",
    };
    const mat = Math.round((Number(segment.segment_start) || 0) / 60);
    log("info", "[youku] 开始从本地请求优酷分段弹幕...", segment.url);

    const { result } = await runChannelFallback("youku", {
      apk: () => youkuRequestMtopMat(ctx, mat, "apk"),
      cdn: () => youkuRequestCdnMat(ctx, mat),
      web: () => youkuRequestMtopMat(ctx, mat, "web"),
    }, { label: `mat=${mat}` });

    return result || [];
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.youku-json',
      payload: { data: { result: JSON.stringify({ data: { result: comments } }) } },
      options: { platformTag: 'youku', extractLikes: true },
    };
  }

  formatComments(comments) {
    return comments.map(item => {
      const content = {
        timepoint: 0,
        ct: 1,
        size: 25,
        color: 16777215,
        unixtime: Math.floor(Date.now() / 1000),
        uid: 0,
        content: "",
      };
      content.timepoint = Number(item.playat) / 1000 || 0;
      let prop = null;
      try {
        prop = item.propertis ? JSON.parse(item.propertis) : null;
      } catch (error) {
        log("info", `[youku] 弹幕属性解析失败，已忽略颜色/位置: ${error.message}`);
      }
      if (prop?.color) {
        content.color = typeof prop.color === 'string' 
          ? parseInt(prop.color, 10) 
          : prop.color;
      }
      if (prop?.pos) {
        const pos = prop.pos;
        if (pos === 1) content.ct = 5;
        else if (pos === 2) content.ct = 4;
      }
      content.content = item.content;
      content.like = item.extFields?.voteUp ?? 0;
      return content;
    });
  }
}
