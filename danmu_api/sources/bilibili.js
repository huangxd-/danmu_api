import { timelineLiteSync } from '@dan-uni/dan-any/lite/plugins/timeline';
import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from "../utils/log-util.js";
import { httpGet, httpGetWithStreamCheck } from "../utils/http-util.js";
import { parseDanmakuBase64, base64ToBytes, md5, convertToAsciiSum, decodeHtmlEntities } from "../utils/codec-util.js";
import { importSourceDanAny } from "../utils/dan-any.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { titleMatches, titleDecisionMeta, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle, extractEpisodeNumberFromTitle, withDubVersionLabel, stripDubVersionLabel, normalizeTitleForMatch, formatDubVersionTitle } from "../utils/common-util.js";
import { recordTitleDecision } from "../utils/pipeline-trace.js";
import { SegmentListResponse } from '../models/dandan-model.js';
import { simplized } from "../utils/zh-util.js";
import { getTmdbJaOriginalTitle, smartTitleReplace } from "../utils/tmdb-util.js";
import { searchBangumiData } from '../utils/bangumi-data-util.js';
import { resolveSourceChannels, runChannelFallback, parseChannelJson, assertChannelSuccess } from '../utils/source-channels.js';

const bilibiliSegmentContext = new WeakMap();
let wbiMixinKeyTask = null;

const BILIBILI_WEB_REFERER = 'https://www.bilibili.com/';
const BILIBILI_CREATOR_ORIGIN = 'https://member.bilibili.com';
const BILIBILI_CREATOR_API = 'https://api.bilibili.com/x/v2/dm/search';

function readProtobufVarint(bytes, pos) {
  let value = 0;
  let multiplier = 1;
  let count = 0;
  while (pos < bytes.length && count < 10) {
    const byte = bytes[pos++];
    count++;
    value += (byte & 0x7f) * multiplier;
    if (!(byte & 0x80)) {
      if (!Number.isSafeInteger(value)) return [null, pos];
      return [value, pos];
    }
    multiplier *= 128;
  }
  return [null, pos];
}

// BV1 的 9 位 Base58 数据包含一个 2^51 标记位；用 BigInt 避免 32 位位运算截断。
// 算法说明：https://github.com/SocialSisterYi/bilibili-API-collect/issues/740
export function bvidToAid(bvid) {
  if (typeof bvid !== 'string' || !/^BV1[0-9A-Za-z]{9}$/.test(bvid)) return undefined;
  const alphabet = 'FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf';
  const markerBit = 1n << 51n;
  let encoded = 0n;
  for (const position of [9, 7, 5, 6, 4, 8, 3, 10, 11]) {
    const digit = alphabet.indexOf(bvid[position]);
    if (digit < 0) return undefined;
    encoded = encoded * 58n + BigInt(digit);
  }
  if (encoded < markerBit || encoded >= markerBit * 2n) return undefined;
  const aid = (encoded - markerBit) ^ 23442827791579n;
  return aid > 0n ? aid.toString() : undefined;
}

// aid/cid 是标识符；先保留原始 JSON 中的整数，再解析其余字段。
// 匹配完整字符串 token，避免误改标题等字符串内出现的 JSON 片段。
function parseBilibiliVideoMetadata(raw) {
  if (typeof raw !== 'string') return raw;
  return JSON.parse(raw.replace(/("(?:\\.|[^"\\])*")(?:(\s*:\s*)(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?))?/g,
    (token, key, separator, number) => {
      if ((key === '"aid"' || key === '"cid"') && number && /^\d+$/.test(number)) {
        return key + separator + '"' + number + '"';
      }
      return token;
    }));
}

function normalizeBilibiliId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return undefined;
  if (!['number', 'bigint', 'string'].includes(typeof value)) return undefined;
  const id = String(value);
  return /^[1-9]\d*$/.test(id) ? id : undefined;
}

// 解析 DmWebViewReply.dmSge (field 4) → DmSegConfig{ pageSize(1, ms), total(2) }
export function parseDmSegConfig(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null;
  let pos = 0;
  let config = null;
  while (pos < bytes.length) {
    const before = pos;
    const [tag, next] = readProtobufVarint(bytes, pos);
    if (tag === null || next <= before || next > bytes.length) break;
    pos = next;
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      const [, valueNext] = readProtobufVarint(bytes, pos);
      if (valueNext === null || valueNext > bytes.length) break;
      pos = valueNext;
    } else if (wire === 2) {
      const [len, start] = readProtobufVarint(bytes, pos);
      if (len === null || start > bytes.length) break;
      const end = Math.min(start + len, bytes.length);
      if (field === 4) {
        let inner = start;
        let pageSize = 0;
        let total = 0;
        while (inner < end) {
          const innerBefore = inner;
          const [innerTag, innerNext] = readProtobufVarint(bytes, inner);
          if (innerTag === null || innerNext <= innerBefore || innerNext > end) break;
          inner = innerNext;
          const innerField = innerTag >>> 3;
          const innerWire = innerTag & 7;
          if (innerWire === 0) {
            const [value, valueNext] = readProtobufVarint(bytes, inner);
            if (value === null || valueNext > end) break;
            inner = valueNext;
            if (innerField === 1) pageSize = value;
            else if (innerField === 2) total = value;
          } else if (innerWire === 2) {
            const [innerLen, innerStart] = readProtobufVarint(bytes, inner);
            if (innerLen === null || innerStart > end) break;
            inner = Math.min(innerStart + innerLen, end);
          } else if (innerWire === 1) {
            inner += 8;
            if (inner > end) break;
          } else if (innerWire === 5) {
            inner += 4;
            if (inner > end) break;
          } else {
            break;
          }
          if (inner <= innerBefore) break;
        }
        config = { pageSize, total };
      }
      pos = end;
    } else if (wire === 5) pos += 4;
    else if (wire === 1) pos += 8;
    else break;
    if (pos > bytes.length) break;
  }
  return config;
}

// 两个标题去掉配音版本标注后是否一致，用于识别同一作品的不同配音季
const sameTitleExceptDubVersion = (left, right) => {
  const a = normalizeTitleForMatch(stripDubVersionLabel(left)).toLowerCase();
  const b = normalizeTitleForMatch(stripDubVersionLabel(right)).toLowerCase();
  return Boolean(a && a === b);
};

export function applyCombinedSegmentWindow(items, { start = 0, end = 0, offset = 0 } = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const records = [];
  for (let index = 0; index < items.length; index++) {
    const comment = items[index];
    if (!comment || typeof comment !== 'object') continue;
    let time = 0;
    if (comment.p && typeof comment.p === 'string') time = parseFloat(comment.p.split(',')[0]);
    else if (comment.t !== undefined) time = Number(comment.t);
    else if (comment.progress !== undefined) time = comment.progress / 1000;
    if (!Number.isFinite(time) || time < 0) continue;
    records.push({
      id: String(index),
      positionMs: Math.round(time * 1000),
      placement: 1,
      colorRgb: 16777215,
      gradEndRgb: -1,
      likeCount: -1,
      fontSize: 25,
      opacity: -1,
      sendTime: 0,
      author: '',
      text: '',
    });
  }
  const { records: processed } = timelineLiteSync(records, {
    clipStartMs: start * 1000,
    clipEndMs: end * 1000,
    offsetMs: (offset - start) * 1000,
    negativePolicy: 'clamp_zero',
    dedupe: false,
    sortByPosition: false,
  });
  const filtered = [];
  for (const rec of processed) {
    const comment = { ...items[Number(rec.id)] };
    const shiftedTime = rec.positionMs / 1000;
    if (comment.p && typeof comment.p === 'string') {
      const parts = comment.p.split(',');
      parts[0] = shiftedTime.toFixed(5);
      comment.p = parts.join(',');
    }
    if (comment.t !== undefined) comment.t = shiftedTime;
    if (comment.progress !== undefined) comment.progress = rec.positionMs;
    filtered.push(comment);
  }
  return filtered;
}

const BILIBILI_WEB_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// =====================
// 获取b站弹幕
// =====================
export default class BilibiliSource extends BaseSource {
  // WBI 签名相关常量
  static WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  static WBI_MIXIN_KEY_CACHE_TTL = 3600; // 缓存1小时
  static WBI_MIXIN_KEY_TABLE = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52
  ];

  // APP 签名相关常量 (Android 粉版 - 港澳台搜索用)
  static APP_KEY = '1d8b6e7d45233436';
  static APP_SEC = '560c52ccd288fed045859ed18bffd973';

  // 解析 b23.tv 短链接
  async resolveB23Link(shortUrl) {
    let timeoutId;
    // b23.tv 解析的入参与跳转目标都限定 B 站域名族，防止短链接被用作内网跳板
    const isBilibiliHost = (u) => {
      try {
        const host = new URL(u).hostname.toLowerCase();
        return host === 'b23.tv' || host === 'bilibili.com'
          || host.endsWith('.b23.tv') || host.endsWith('.bilibili.com');
      } catch {
        return false;
      }
    };
    if (!isBilibiliHost(shortUrl)) {
      log("error", `[bilibili] b23.tv 解析入参不是 B 站域名，已拒绝: ${shortUrl}`);
      return shortUrl;
    }
    try {
      log("info", `[bilibili] 正在解析 b23.tv 短链接: ${shortUrl}`);

      // b23.tv 第一跳会在 Location 中给出真实 B 站地址。
      // 只读取第一跳，避免继续访问最终页面时被 B 站页面风控返回 412。
      const timeout = parseInt(globals.vodRequestTimeout || '5000', 10) || 5000;
      let location;
      let responseUrl;
      if (globalThis.__FORWARD_WIDGET__ === true) {
        const response = await httpGet(shortUrl, {
          headers: { 'User-Agent': BILIBILI_WEB_USER_AGENT },
          timeout,
          allow_redirects: false,
          validStatusCodes: [301, 302, 303, 307, 308],
        });
        location = response.headers?.get?.('location') || response.headers?.get?.('Location')
          || response.headers?.location || response.headers?.Location;
        responseUrl = response.finalUrl || response.url;
      } else {
        const controller = new AbortController();
        timeoutId = setTimeout(() => controller.abort(), timeout);
        const fetchFn = typeof fetch === 'function' ? fetch : (await import('node-fetch')).default;
        const response = await fetchFn(shortUrl, {
          method: 'GET',
          headers: {
            "User-Agent": BILIBILI_WEB_USER_AGENT,
          },
          signal: controller.signal,
          redirect: 'manual'
        });
        location = response.headers?.get?.('location') || response.headers?.get?.('Location');
        responseUrl = response.url;
      }
      const finalUrl = location ? new URL(location, shortUrl).toString() : responseUrl;
      if (finalUrl && finalUrl !== shortUrl) {
        if (!isBilibiliHost(finalUrl)) {
          log("error", `[bilibili] b23.tv 跳转目标不是 B 站域名，已拒绝: ${finalUrl}`);
          return shortUrl;
        }
        log("info", `[bilibili] b23.tv 短链接已解析为: ${finalUrl}`);
        return finalUrl;
      }

      log("error", "[bilibili] 无法解析 b23.tv 短链接");
      return shortUrl; // 如果解析失败，返回原 URL
    } catch (error) {
      log("error", "[bilibili] 解析 b23.tv 短链接失败:", error);
      return shortUrl; // 如果出错，返回原 URL
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  /**
   * 获取 WBI mixin key（带缓存）
   */
  async _getWbiMixinKey() {
    const now = Math.floor(Date.now() / 1000);
    const cache = BilibiliSource.WBI_MIXIN_KEY_CACHE;

    if (cache.key && (now - cache.timestamp < BilibiliSource.WBI_MIXIN_KEY_CACHE_TTL)) {
      return cache.key;
    }

    if (!wbiMixinKeyTask) {
      wbiMixinKeyTask = this._fetchWbiMixinKey().finally(() => { wbiMixinKeyTask = null; });
    }
    return wbiMixinKeyTask;
  }

  async _fetchWbiMixinKey() {
    log("info", "[bilibili] WBI mixin key 已过期或不存在，正在获取新的...");

    try {
      const navResp = await httpGet("https://api.bilibili.com/x/web-interface/nav", {
        headers: {
          "User-Agent": BILIBILI_WEB_USER_AGENT,
          "Referer": BILIBILI_WEB_REFERER,
          "Cookie": globals.bilibliCookie || ""
        }
      });

      const data = typeof navResp.data === "string" ? JSON.parse(navResp.data) : navResp.data;

      // 未登录时 nav 返回 code=-101，但 data.wbi_img 依然下发真实密钥；
      // 不能因 code 非 0 就丢弃它改用写死的旧 fallback——旧 mixin 签名
      // 与当前密钥不一致，搜索会被风控/空结果（Loon 无 Cookie 时必现，
      // 本地 node 配了 Cookie 时 code=0 故不暴露）。
      const wbiImg = data.data?.wbi_img || {};
      const imgUrl = wbiImg.img_url || "";
      const subUrl = wbiImg.sub_url || "";

      const imgKey = imgUrl.split('/').pop()?.split('.')[0] || "";
      const subKey = subUrl.split('/').pop()?.split('.')[0] || "";

      if ((imgKey + subKey).length < 64) {
        log("error", "[bilibili] 获取 WBI 密钥失败:", data.message);
        return "dba4a5925b345b4598b7452c75070bca"; // Fallback
      }

      const mixinKey = BilibiliSource.WBI_MIXIN_KEY_TABLE
        .map(i => (imgKey + subKey)[i])
        .join('')
        .substring(0, 32);

      BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: mixinKey, timestamp: Math.floor(Date.now() / 1000) };

      log("info", "[bilibili] 成功获取新的 WBI mixin key");
      return mixinKey;
    } catch (error) {
      log("error", "[bilibili] 获取 WBI 密钥失败:", error.message);
      return "dba4a5925b345b4598b7452c75070bca"; // Fallback
    }
  }

  /**
   * 对参数进行 WBI 签名
   */
  _getWbiSignedParams(params, mixinKey) {
    const signedParams = { ...params };
    signedParams.wts = Math.floor(Date.now() / 1000);
    for (const key of Object.keys(signedParams)) {
      signedParams[key] = String(signedParams[key] ?? "").replace(/[!'()*]/g, "");
    }

    // 按键名排序
    const sortedKeys = Object.keys(signedParams).sort();
    const queryParts = sortedKeys.map(key => `${encodeURIComponent(key)}=${encodeURIComponent(signedParams[key])}`);

    const query = queryParts.join('&');
    const signedQuery = query + mixinKey;
    const wRid = md5(signedQuery);

    signedParams.w_rid = wRid;
    return signedParams;
  }

  async _buildWbiSegmentUrl(params) {
    const signed = this._getWbiSignedParams(params, await this._getWbiMixinKey());
    return `https://api.bilibili.com/x/v2/dm/wbi/web/seg.so?${Object.keys(signed)
      .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(signed[key])}`)
      .join('&')}`;
  }

  /**
   * 按类型搜索
   */
  async _searchByType(keyword, searchType, mixinKey) {
    try {
      log("info", `[bilibili] 搜索类型 '${searchType}'，关键词 '${keyword}'`);

      const searchParams = { keyword, search_type: searchType };
      const signedParams = this._getWbiSignedParams(searchParams, mixinKey);

      const queryString = Object.keys(signedParams)
        .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(signedParams[key])}`)
        .join('&');

      const url = `https://api.bilibili.com/x/web-interface/wbi/search/type?${queryString}`;

      const response = await httpGet(url, {
        headers: {
          "User-Agent": BILIBILI_WEB_USER_AGENT,
          "Referer": BILIBILI_WEB_REFERER,
          "Cookie": globals.bilibliCookie || ""
        }
      });

      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      if (data.code !== 0 || !data.data?.result) {
        log("info", `[bilibili] 类型 '${searchType}' 无结果 (Code: ${data.code})`);
        return [];
      }

      const results = [];
      for (const item of data.data.result) {
        const mediaId = item.season_id ? `ss${item.season_id}` : item.bvid ? `bv${item.bvid}` : "";
        if (!mediaId) continue;

        // 提取媒体类型（参考 bilibili.py 和优化后的 youku.js）
        const mediaType = this._extractMediaType(item.season_type_name);
        const episodeCount = mediaType === "电影" ? 1 : (item.ep_size || 0);

        // 提取年份
        let year = null;
        try {
          if (item.pubdate) {
            if (typeof item.pubdate === 'number') {
              year = new Date(item.pubdate * 1000).getFullYear();
            } else if (typeof item.pubdate === 'string' && item.pubdate.length >= 4) {
              year = parseInt(item.pubdate.substring(0, 4));
            }
          } else if (item.pubtime) {
            year = new Date(item.pubtime * 1000).getFullYear();
          }
        } catch (e) {
          // 忽略年份解析错误
        }

        // 清理标题，移除 HTML 标签并解码 HTML 实体
        const cleanedTitle = decodeHtmlEntities((item.title || "").replace(/<[^>]+>/g, ''))
          .replace(/:/g, '：')
          .trim();

        // 清洗原标题，移除 HTML 标签并解码 HTML 实体
        const cleanedOrgTitle = decodeHtmlEntities((item.org_title || "").replace(/<[^>]+>/g, ''))
          .trim();

        const resultItem = {
          provider: "bilibili",
          mediaId,
          mdId: item.media_id ? `md${item.media_id}` : null,
          title: cleanedTitle,
		  org_title: cleanedOrgTitle,
          type: mediaType,
          year,
          imageUrl: item.cover || null,
          episodeCount
        };

        // 如果搜索结果自带分集信息（Web端特性），挂载到对象上
        if (item.eps && item.eps.length > 0) {
            resultItem._eps = item.eps;
        }

        results.push(resultItem);
      }

      log("info", `[bilibili] 类型 '${searchType}' 找到 ${results.length} 个结果`);
      return results;
    } catch (error) {
      log("error", `[bilibili] 搜索类型 '${searchType}' 失败:`, error.message);
      return [];
    }
  }

  /**
   * 从 season_type_name 提取媒体类型
   * B站 API 返回的类型包括：电影、番剧、国创、纪录片、综艺、电视剧等
   * @param {string} seasonTypeName - API 返回的 season_type_name
   * @returns {string} 标准化的媒体类型
   */
  _extractMediaType(seasonTypeName) {
    const typeName = (seasonTypeName || "").toLowerCase();

    // 电影类型
    if (typeName.includes("电影") || typeName.includes("movie")) {
      return "电影";
    }

    // 动漫类型（包括番剧和国创）
    if (typeName.includes("番剧") || typeName.includes("国创") || 
        typeName.includes("动漫") || typeName.includes("anime")) {
      return "动漫";
    }

    // 纪录片类型
    if (typeName.includes("纪录片") || typeName.includes("documentary")) {
      return "纪录片";
    }

    // 综艺类型
    if (typeName.includes("综艺") || typeName.includes("variety")) {
      return "综艺";
    }

    // 电视剧类型
    if (typeName.includes("电视剧") || typeName.includes("剧集") || 
        typeName.includes("drama") || typeName.includes("tv")) {
      return "电视剧";
    }

    // 默认返回电视剧（最常见的类型）
    return "电视剧";
  }

  async search(keyword) {
    let localMatches = [];
    if (globals.useBangumiData) {
      // 获取本地匹配条目
      localMatches = await searchBangumiData(keyword, [
        'bilibili', 'bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw'
      ]);
      log("info", `[bilibili] Bangumi-Data 本地命中 ${localMatches.length} 条数据（检索词：${keyword}）`);
    }

    // 筛选出港澳台相关的本地匹配项
    const localOverseas = localMatches.filter(m => 
      ['bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw'].includes(m.matchedSiteKey)
    );

    try {
      log("info", `[bilibili] 开始搜索: ${keyword}`);
      const mixinKey = await this._getWbiMixinKey();

      // 执行并行网络搜索任务
      const t1 = this._searchByType(keyword, "media_bangumi", mixinKey);
      const t2 = this._searchByType(keyword, "media_ft", mixinKey);

      let t3 = Promise.resolve([]);
      if (this._hasBilibiliProxy()) {
        log("info", `[bilibili] 检测到代理配置，启用港澳台并行搜索`);
        // 如果本地存在港澳台数据，则完全代替海外番剧搜索请求(Type 7)
        t3 = this._searchOversea(keyword, localOverseas.length > 0);
      }

      // 等待所有网络请求完成
      let networkResults = (await Promise.all([t1, t2, t3])).flat();

      const finalResults = [];
      const seenIds = new Set();
      const consumedLocalMdIds = new Set();

      // 对齐 Bangumi Data 进行信息强化
      for (const item of networkResults) {
        if (!item || (!item.mediaId && !item.season_id)) continue;

        // 对齐逻辑：优先精准匹配 mdId，其次降级匹配原名
        const matchedLocal = 
            localMatches.find(m => item.mdId && item.mdId === `md${m.siteId}`) || 
            localMatches.find(m => item.org_title && m.title === item.org_title);

        if (matchedLocal) {
            const displayTitle = matchedLocal.titles.find(t => t && t.includes(keyword)) || matchedLocal.titles[1] || matchedLocal.title;
            const finalTitle = displayTitle + (matchedLocal.titleSuffix || '');

            // 使用本地数据完全替换标题、展示标题与别名池
            item.title = finalTitle;
            item._displayTitle = finalTitle; 
            item.aliases = [...matchedLocal.titles]; 
            item.type = matchedLocal.typeStr || item.type;
            item.isLocalPriority = true;

            consumedLocalMdIds.add(`md${matchedLocal.siteId}`);
            log("info", `[bilibili] 网络结果 [${item.title}] 成功对齐本地 Bangumi-Data 数据`);
        }

        const idKey = item.mediaId || (item.season_id ? `ss${item.season_id}` : null);
        if (idKey && seenIds.has(idKey)) continue;
        if (idKey) seenIds.add(idKey);

        finalResults.push(item);
      }

      // 处理本地遗珠：补全网络搜索未覆盖的本地条目
      const missingLocalMatches = localMatches.filter(m => !consumedLocalMdIds.has(`md${m.siteId}`));
      if (missingLocalMatches.length > 0) {
          // 按是否携带 season_id 分流：本地已有时直接用 season_id 构建，无需请求 md→season_id 转换接口
          const missingWithSeason = missingLocalMatches.filter(m => m.season_id);
          const missingWithoutSeason = missingLocalMatches.filter(m => !m.season_id);

          if (missingWithSeason.length > 0) {
              log("info", `[bilibili] 从本地 Bangumi-Data 补充 ${missingWithSeason.length} 条缺漏记录并请求详情....（包含 season_id ）`);

              for (const m of missingWithSeason) {
                  const displayTitle = m.titles.find(t => t && t.includes(keyword)) || m.titles[1] || m.title;
                  const finalTitle = displayTitle + (m.titleSuffix || '');
                  const item = {
                    provider: "bilibili",
                    mediaId: `ss${m.season_id}`,
                    mdId: `md${m.siteId}`,
                    title: finalTitle,
                    org_title: m.title,
                    aliases: [...m.titles],
                    _displayTitle: finalTitle,
                    type: m.typeStr,
                    year: m.begin ? parseInt(m.begin.substring(0, 4)) : null,
                    imageUrl: "",
                    episodeCount: 0,
                    isOversea: ['bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw'].includes(m.matchedSiteKey),
                    isLocalPriority: true
                  };
                  const idKey = item.mediaId;
                  if (idKey && !seenIds.has(idKey)) {
                      seenIds.add(idKey);
                      finalResults.unshift(item);
                  }
              }
          }

          // 无 season_id 的条目回退到原流程：请求详情接口完成 md → season_id 转换
          if (missingWithoutSeason.length > 0) {
              log("info", `[bilibili] 从本地 Bangumi-Data 补充 ${missingWithoutSeason.length} 条缺漏记录并请求详情...`);

              const missingPromises = missingWithoutSeason.map(async (m) => {
                  const mediaInfo = await this._resolveMediaInfo(m.siteId);
                  const displayTitle = m.titles.find(t => t && t.includes(keyword)) || m.titles[1] || m.title;
                  const finalTitle = displayTitle + (m.titleSuffix || '');

                  return {
                    provider: "bilibili",
                    mediaId: mediaInfo.seasonId || `md${m.siteId}`,
                    mdId: `md${m.siteId}`,
                    title: finalTitle,
                    org_title: m.title,
                    aliases: [...m.titles],
                    _displayTitle: finalTitle,
                    type: m.typeStr,
                    year: m.begin ? parseInt(m.begin.substring(0, 4)) : null,
                    imageUrl: mediaInfo.cover,
                    episodeCount: 0,
                    isOversea: ['bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw'].includes(m.matchedSiteKey),
                    isLocalPriority: true
                  };
              });

              const missingResults = await Promise.all(missingPromises);
              for (const item of missingResults) {
                  const idKey = item.mediaId;
                  if (idKey && seenIds.has(idKey)) continue;
                  if (idKey) {
                    seenIds.add(idKey);
                    finalResults.unshift(item);
                  }
              }
          }
      }

      log("info", `[bilibili] 搜索完成，找到 ${finalResults.length} 个有效结果`);
      return finalResults;

    } catch (error) {
      log("error", "[bilibili] 搜索出错:", error.message);
      return [];
    }
  }

  /**
   * 将 media_id 转换为 season_id 并提取封面
   * @param {string|number} mediaId - B站 md 号
   * @returns {Promise<{seasonId: string|null, cover: string}>}
   */
  async _resolveMediaInfo(mediaId) {
    try {
      const res = await httpGet(`https://api.bilibili.com/pgc/review/user?media_id=${mediaId}`);
      const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      if (data.code === 0 && data.result && data.result.media) {
        const media = data.result.media;
        return {
          seasonId: `ss${media.season_id}`,
          cover: media.cover || media.horizontal_picture || ""
        };
      }
    } catch (e) {
      log("error", `[bilibili] 获取媒体信息失败 (md${mediaId}):`, e.message);
    }
    return { seasonId: null, cover: "" };
  }

  /**
   * 按集号升序排列分集：集号全部可提取时按集号排序，否则按备用比较器排列
   * @param {Array} episodes - 分集数组
   * @param {Function} getNumber - 取集号来源的函数
   * @param {Function|null} fallback - 集号无法提取时的备用比较器
   */
  _sortEpisodesByNumber(episodes, getNumber, fallback = null) {
    const numbers = episodes.map(getNumber);
    if (numbers.every(number => number !== null)) {
      episodes.forEach((episode, i) => episode._sortKey = numbers[i]);
      episodes.sort((a, b) => a._sortKey - b._sortKey);
    } else if (fallback) {
      episodes.sort(fallback);
    }
  }

  /**
   * 获取番剧分集列表
   * @param {string|number} seasonId - B站 season_id
   * @returns {Promise<Array>}
   */
  async _getPgcEpisodes(seasonId) {
    let rawEpisodes = [];
    // 增加 Section 接口作为回退，解决港澳台个别条目分集不显式输出
    const apis = [
        `https://api.bilibili.com/pgc/view/web/season?season_id=${seasonId}`,
        `https://api.bilibili.com/pgc/web/season/section?season_id=${seasonId}`
    ];

    for (const url of apis) {
        try {
            const response = await httpGet(url, {
                headers: {
                "User-Agent": BILIBILI_WEB_USER_AGENT,
                "Referer": BILIBILI_WEB_REFERER,
                "Cookie": globals.bilibliCookie || ""
                }
            });

            const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

            if (data.code === 0 && data.result) {
                // 优先从 main_section 获取分集，兼容 view 和 section 接口
                rawEpisodes = data.result.main_section?.episodes || data.result.episodes || [];
                // 从详情接口提取番剧主封面，供搜索结果未提供 imageUrl 时使用
                if (data.result.cover) rawEpisodes._cover = data.result.cover;
                // 季标题带配音版本标注（如「假面骑士ZZZ（中配）」），供标题标注与版本辨识使用
                if (data.result.title) rawEpisodes._seasonTitle = data.result.title;
                // 同 tv id 下的兄弟季，用于识别同一作品的原声季与配音季
                if (Array.isArray(data.result.seasons)) rawEpisodes._seasons = data.result.seasons;
                if (rawEpisodes.length > 0) break;
            }
        } catch(e) {
            // 忽略错误，尝试下一个接口
        }
    }

    if (rawEpisodes.length === 0) {
        log("error", `[bilibili] 获取番剧分集失败 (season_id=${seasonId}): 所有接口均无数据`);
        return [];
    }

    // 预告集与正片共用集号：B 站用 badge 标注预告；badge 缺失时要求 section_type 为 1 且标题为
    // 「第N集预告」这类形态，正片标题以「预告」结尾（如「来自杀手的预告」）不会被排除
    const isPreviewEpisode = ep => {
      if (ep.badge === '预告') return true;
      if (ep.section_type !== 1) return false;
      const title = String(ep.show_title || ep.title || '').trim();
      return title === '预告' || /^(?:第\s*)?\d+\s*[集话話期]?\s*预告$/.test(title);
    };
    const playableEpisodes = rawEpisodes.filter(ep => !isPreviewEpisode(ep));
    if (playableEpisodes.length > 0 && playableEpisodes.length < rawEpisodes.length) {
      log("info", `[bilibili] 去掉 ${rawEpisodes.length - playableEpisodes.length} 个预告集`);
    }

    const episodes = (playableEpisodes.length > 0 ? playableEpisodes : rawEpisodes).map((ep, index) => {
        let displayTitle = "";

        if (ep.show_title) {
            displayTitle = ep.show_title;
        } else {
            const epIndex = ep.title || String(index + 1);
            const longTitle = ep.long_title || "";
            displayTitle = /^\d+(\.\d+)?$/.test(epIndex) ? `第${epIndex}话` : epIndex;
            if (longTitle && longTitle !== epIndex) {
                displayTitle += ` ${longTitle}`;
            }
        }

        return {
            vid: `${ep.aid},${ep.cid}`,
            id: ep.id,
            title: displayTitle.trim(),
            link: `https://www.bilibili.com/bangumi/play/ep${ep.id}`
        };
    });

    // 详情接口的分集顺序与底层主键 ep_id 均可能与集号不一致（ep_id 常随集号递减）；
    // 优先按标题中的集号升序，任一集无法提取集号时保持接口返回顺序
    this._sortEpisodesByNumber(episodes, episode => extractEpisodeNumberFromTitle(episode.title));

    // 将详情接口封面、季标题与兄弟季列表转移到返回数组（.map() 产生新数组，不会继承原数组属性）
    if (rawEpisodes._cover) episodes._cover = rawEpisodes._cover;
    if (rawEpisodes._seasonTitle) episodes._seasonTitle = rawEpisodes._seasonTitle;
    if (rawEpisodes._seasons) episodes._seasons = rawEpisodes._seasons;

    log("info", `[bilibili] 获取到 ${episodes.length} 个番剧分集`);
    return episodes;
  }

  /**
   * 获取普通视频分集列表
   */
  async _getUgcEpisodes(bvid) {
    try {
      const url = `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`;

      const response = await httpGet(url, {
        headers: {
          "User-Agent": BILIBILI_WEB_USER_AGENT,
          "Referer": BILIBILI_WEB_REFERER,
          "Cookie": globals.bilibliCookie || ""
        }
      });

      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      if (data.code !== 0 || !data.data) {
        log("error", `[bilibili] 获取视频分集失败 (bvid=${bvid}):`, data.message);
        return [];
      }

      const pages = data.data.pages || [];

      if (pages.length === 0) {
        log("info", `[bilibili] 视频 bvid=${bvid} 无分集数据`);
        return [];
      }

      const episodes = pages.map((page, index) => ({
        vid: `${data.data.aid},${page.cid}`,
        id: page.cid,
        title: (page.part || `P${page.page}`).trim(),
        link: `https://www.bilibili.com/video/${bvid}?p=${page.page}`
      }));

      log("info", `[bilibili] 获取到 ${episodes.length} 个视频分集`);
      return episodes;
    } catch (error) {
      log("error", `[bilibili] 获取视频分集出错 (bvid=${bvid}):`, error.message);
      return [];
    }
  }

  async getEpisodes(id) {
    if (id.startsWith('md')) {
      const mediaId = id.substring(2);
      const mediaInfo = await this._resolveMediaInfo(mediaId);
      if (mediaInfo.seasonId) {
        const episodes = await this._getPgcEpisodes(mediaInfo.seasonId.substring(2));
        episodes._cover = mediaInfo.cover;
        return episodes;
      }
      return [];
    }

    if (id.startsWith('ss')) {
      const seasonId = id.substring(2);
      return await this._getPgcEpisodes(seasonId);
    } else if (id.startsWith('bv')) {
      const bvid = id.substring(2);
      return await this._getUgcEpisodes(bvid);
    }

    log("error", `[bilibili] 不支持的 ID 格式: ${id}`);
    return [];
  }

  /**
   * 处理搜索结果
   * @param {Array} sourceAnimes 原始数据
   * @param {string} queryTitle 关键词
   * @param {Array} curAnimes 结果池
   * @param {Map} detailStore 详情缓存
   * @param {number|null} querySeason 目标季度
   */
  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    const tmpAnimes = [];

    // 添加错误处理，确保sourceAnimes是数组
    if (!sourceAnimes || !Array.isArray(sourceAnimes)) {
      log("error", "[bilibili] sourceAnimes is not a valid array");
      return [];
    }

    // 提取并备份原始标题与接口提取的 org_title 作为别名
    sourceAnimes.forEach(anime => {
      anime.aliases = anime.aliases || [];
      if (anime.title && !anime.aliases.includes(anime.title)) {
        anime.aliases.push(anime.title);
      }
      if (anime.org_title && !anime.aliases.includes(anime.org_title)) {
        anime.aliases.push(anime.org_title);
      }
    });

    // 应用tmdb智能标题替换
    const cnAlias = sourceAnimes.length > 0 ? sourceAnimes[0]._tmdbCnAlias : null;
    smartTitleReplace(sourceAnimes, cnAlias);

    // 基础标题与季度匹配过滤
    // 港澳台资源不做严格标题匹配，其他资源根据当前标题或别名池（已包含原标题和 org_title）验证查询匹配度
    let filteredAnimes = sourceAnimes.filter(anime => {
        if (anime.isOversea) {
            // 直接放行也是一种判定结果，登记后接口详情才能解释该候选为何被保留
            recordTitleDecision({
                ...titleDecisionMeta(),
                group: anime.title, value: anime.title, source: 'bilibili', query: queryTitle,
                matched: true, reason: '港澳台资源不做标题匹配，直接保留',
            });
            return true;
        }
        return titleMatches(anime.title, queryTitle, querySeason, false, 0.8, anime.title)
            || (anime.aliases && anime.aliases.some(alias => titleMatches(alias, queryTitle, querySeason, false, 0.8, anime.title)));
    });

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const titleToCheck = anime._displayTitle || anime.title;
        const s = extractSeasonNumberFromAnimeTitle(titleToCheck).season;
        return s === resolvedQuerySeason || (resolvedQuerySeason === 1 && s === null);
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[bilibili] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    const processPromises = filteredAnimes.map(async (anime) => {
        try {
          let links = [];

          // 如果 content 包含"查看全部"，说明搜索结果给的 eps 是残缺预览调用 getEpisodes 获取完整列表
          const isIncomplete = anime.checkMore?.content?.includes("查看全部");

          // 优先使用搜索结果中自带的分集信息 (港澳台/WBI结果)
          if (anime._eps && anime._eps.length > 0 && !isIncomplete) {
             links = anime._eps.map((ep, index) => {
               let realVal;
               if (anime.isOversea && ep.position) {
                   realVal = ep.position.toString();
               } else {
                   realVal = ep.index_title || ep.index || (index + 1).toString();
               }

               const epIndex = ep.title || ep.index_title || realVal;
               const longTitle = ep.long_title || "";

               let displayTitle = /^\d+(\.\d+)?$/.test(epIndex) ? `第${epIndex}话` : epIndex;
               if (longTitle && longTitle !== epIndex) displayTitle += ` ${longTitle}`;

               const epId = ep.id || ep.param;
               let linkUrl = `https://www.bilibili.com/bangumi/play/ep${epId}?season_id=${anime.mediaId.substring(2)}`;

               // 传递区域标记，供后续提取视频信息使用
               if (anime.isOversea) linkUrl += "&area=hkmt";

               return {
                 name: realVal,
                 url: linkUrl,
                 title: `【bilibili1】 ${displayTitle.trim()}`,
                 _id: parseInt(epId, 10) || 0
               };
             });

             // 优先从 index_title 提取集号排序，任一无法提取则退回到 ep_id 排序
             this._sortEpisodesByNumber(links, link => extractEpisodeNumberFromTitle(link.name), (a, b) => a._id - b._id);

             log("info", `[bilibili] 直接使用搜索结果中的 ${links.length} 集分集`);
          } else {
             const eps = await this.getEpisodes(anime.mediaId);
             if (eps.length === 0) {
               log("info", `[bilibili] ${anime.title} 无分集，跳过`);
               return;
             }
             // 使用详情接口返回的番剧主封面填充搜索结果未提供的 imageUrl
             if (eps._cover) anime.imageUrl = eps._cover;
             // 豆瓣链路的条目用季标题补配音版本标注，并保留兄弟季供另一配音季参与候选
             if (anime.fromDouban) {
               if (eps._seasonTitle) anime._seasonLabelSource = eps._seasonTitle;
               if (eps._seasons?.length) anime._seasonSiblings = eps._seasons;
             }
             links = eps.map((ep, index) => {
                let linkUrl = ep.link + `?season_id=${anime.mediaId.substring(2)}`;
                // 传递区域标记
                if (anime.isOversea) linkUrl += "&area=hkmt";
                return {
                    name: `${index + 1}`,
                    url: linkUrl,
                    title: `【bilibili1】 ${ep.title}`
                };
             });
             // 分集顺序沿用 _getPgcEpisodes 按集号排好的顺序
          }

          if (links.length === 0) return;

          const numericAnimeId = convertToAsciiSum(anime.mediaId);

          // 优先使用tmdb智能标题替换的标题，否则对原标题进行繁转简处理；豆瓣链路的条目补配音版本标注
          const displayTitle = anime.fromDouban && anime._seasonLabelSource
            ? withDubVersionLabel(anime._displayTitle || simplized(anime.title), anime._seasonLabelSource)
            : anime._displayTitle || simplized(anime.title);

          const transformedAnime = {
            animeId: numericAnimeId,
            bangumiId: anime.mediaId,
            animeTitle: `${formatDubVersionTitle(displayTitle)}(${anime.year || 'N/A'})【${anime.type}】from bilibili`,
            type: anime.type,
            typeDescription: anime.type,
            imageUrl: anime.imageUrl,
            startDate: generateValidStartDate(anime.year),
            episodeCount: links.length,
            rating: 0,
            isFavorited: true,
            source: "bilibili",
            aliases: anime.aliases 
          };

          tmpAnimes.push(transformedAnime);
          addAnime({ ...transformedAnime, links }, detailStore);

          // 豆瓣链路的 vendor 可能指向配音季，同一作品的另一配音季一并作为候选，使两个版本都可选
          if (anime.fromDouban && anime._seasonSiblings?.length && anime._seasonLabelSource) {
            const selfSeasonId = String(anime.mediaId).replace(/^ss/, '');
            // 兄弟季的 season_title 与季详情的完整标题不同（「ZZZ(中配)」对「假面骑士ZZZ（中配）」），
            // 版本比对取当前季在兄弟季列表中的季名，去标注后与其它季名比较
            const selfSeason = anime._seasonSiblings.find(item => String(item.season_id) === selfSeasonId);
            const selfSeasonTitle = selfSeason?.season_title || anime._seasonLabelSource;
            const sibling = anime._seasonSiblings.find(item => String(item.season_id) !== selfSeasonId
              && sameTitleExceptDubVersion(item.season_title, selfSeasonTitle));
            if (sibling) {
              const siblingEps = await this.getEpisodes(`ss${sibling.season_id}`);
              if (siblingEps.length > 0) {
                const siblingLinks = siblingEps.map((ep, index) => ({
                  name: String(index + 1),
                  url: `${ep.link}?season_id=${sibling.season_id}`,
                  title: `【bilibili1】 ${ep.title}`
                }));
                const siblingAnime = {
                  ...transformedAnime,
                  animeId: convertToAsciiSum(`ss${sibling.season_id}`),
                  bangumiId: `ss${sibling.season_id}`,
                  // 兄弟季的季名常为系列简称（「ZZZ」），标题以当前条目的去标注标题为基，再叠加该季自己的标注
                  animeTitle: `${formatDubVersionTitle(withDubVersionLabel(stripDubVersionLabel(displayTitle), sibling.season_title))}(${anime.year || 'N/A'})【${anime.type}】from bilibili`,
                  aliases: [anime.title, sibling.season_title].filter(Boolean),
                  episodeCount: siblingLinks.length,
                };
                tmpAnimes.push(siblingAnime);
                addAnime({ ...siblingAnime, links: siblingLinks }, detailStore);
              }
            }
          }

          if (globals.animes.length > globals.MAX_ANIMES) {
            removeEarliestAnime();
          }
        } catch (error) {
          log("error", `[bilibili] 处理 ${anime.title} 失败:`, error.message);
        }
      });

    await Promise.all(processPromises);

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return tmpAnimes;
  }

  // 提取视频信息的公共方法
  async _extractVideoInfo(id) {
    log("info", "[bilibili] 提取B站视频信息...", id);

    const api_video_info = "https://api.bilibili.com/x/web-interface/view";
    const api_epid_cid = "https://api.bilibili.com/pgc/view/web/season";

    // 解析 URL 获取必要参数
    const regex = /^(https?:\/\/[^\/]+)(\/[^?#]*)/;
    const match = id.match(regex);

    let path;
    if (match) {
      path = match[2].split('/').filter(Boolean);  // 分割路径并去掉空字符串
      path.unshift("");
      log("info", "[bilibili] ", path);
    } else {
      log("error", '[bilibili] Invalid URL');
      return null;
    }

    let cid, aid, duration, title;

    // ep/ss 共用番剧元数据校验；无有效 cid 时不能发起弹幕请求。
    const acceptEpisode = (ep, episodeTitle) => {
      const candidateCid = normalizeBilibiliId(ep?.cid);
      if (!candidateCid) return false;
      cid = candidateCid;
      aid = normalizeBilibiliId(ep.aid) || bvidToAid(ep.bvid);
      const durationMs = Number(ep.duration);
      duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : 0;
      title = episodeTitle;
      return true;
    };

    // 普通投稿视频
    if (id.includes("video/")) {
      try {
        // 获取查询字符串部分（从 `?` 开始的部分）
        const queryString = id.split('?')[1];

        // 如果查询字符串存在，则查找参数 p
        let p = 1; // 默认值为 1
        if (queryString) {
            const params = queryString.split('&'); // 按 `&` 分割多个参数
            for (let param of params) {
              const [key, value] = param.split('='); // 分割每个参数的键值对
              if (key === 'p') {
                p = value || 1; // 如果找到 p，使用它的值，否则使用默认值
              }
            }
        }
        log("info", `[bilibili] p: ${p}`);

        let videoInfoUrl;
        if (id.includes("BV")) {
          videoInfoUrl = `${api_video_info}?bvid=${path[2]}`;
        } else {
          aid = normalizeBilibiliId(path[2].substring(2));
          videoInfoUrl = `${api_video_info}?aid=${path[2].substring(2)}`;
        }

        const res = await httpGet(videoInfoUrl, {
          rawData: true,
          headers: {
            "Content-Type": "application/json",
            "User-Agent": BILIBILI_WEB_USER_AGENT,
          },
        });

        const data = parseBilibiliVideoMetadata(res.data);
        if (data.code !== 0) {
          log("error", "[bilibili] 获取普通投稿视频信息失败:", data.message);
          return null;
        }

        duration = data.data.pages[p - 1].duration;
        cid = normalizeBilibiliId(data.data.pages[p - 1].cid);
        aid = normalizeBilibiliId(data.data.aid) || aid || bvidToAid(data.data.bvid) || bvidToAid(path[2]);
      } catch (error) {
        log("error", "[bilibili] 请求普通投稿视频信息失败:", error);
        return null;
      }

    // 番剧 - ep格式
    } else if (id.includes("bangumi/") && id.includes("ep")) {
      try {
        const epid = path.slice(-1)[0].slice(2);

        // 解析特殊参数：season_id 和 area 标记
        const urlParams = id.split('?')[1] || "";
        let seasonId = null, isOversea = false;
        urlParams.split('&').forEach(p => { 
            const [k, v] = p.split('='); 
            if (k === 'season_id') seasonId = v; 
            if (k === 'area' && v === 'hkmt') isOversea = true; 
        });

        let success = false;
        // 轨道一：直连模式 (非港澳台标记)
        if (!isOversea) {
            const res = await httpGet(`${api_epid_cid}?ep_id=${epid}`, {
               rawData: true,
               headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" }
            });
            const data = parseBilibiliVideoMetadata(res.data);
            if (data.code === 0 && data.result) {
               const ep = data.result.episodes.find(e => e.id == epid);
               success = acceptEpisode(ep, ep?.share_copy);
            }
        }

        // 轨道二：代理模式 (港澳台标记 或 直连失败且有seasonId)
        if ((!success || isOversea) && seasonId && this._hasBilibiliProxy()) {
            // 尝试 View 接口 (必须走代理)
            try {
                const proxyUrl = this._makeProxyUrl(`https://api.bilibili.com/pgc/view/web/season?season_id=${seasonId}`);
                const res = await httpGet(proxyUrl, { rawData: true, headers: { "Cookie": globals.bilibliCookie || "", "User-Agent": "Mozilla/5.0" } });
                const data = parseBilibiliVideoMetadata(res.data);
                if (data.code === 0 && data.result) {
                    const ep = (data.result.episodes || data.result.main_section?.episodes || []).find(e => e.id == epid);
                    success = acceptEpisode(ep, ep?.long_title);
                }
            } catch(e) {}
        }

        // 尝试 Section 接口作为回退，直连不走代理，无代理时也能覆盖 Bangumi Data 补充的港澳台条目
        if (!success && seasonId) {
            try {
                const res = await httpGet(`https://api.bilibili.com/pgc/web/season/section?season_id=${seasonId}`, { rawData: true, headers: { "User-Agent": "Mozilla/5.0", "Cookie": globals.bilibliCookie||"" } });
                const data = parseBilibiliVideoMetadata(res.data);
                if (data.code === 0 && data.result?.main_section?.episodes) {
                    const ep = data.result.main_section.episodes.find(e => e.id == epid);
                    success = acceptEpisode(ep, ep?.long_title);
                }
            } catch(e) {}
        }

        if (!cid) {
          log("error", "[bilibili] 未找到匹配的番剧集信息");
          return null;
        }

      } catch (error) {
        log("error", "[bilibili] 请求番剧视频信息失败:", error);
        return null;
      }

    // 番剧 - ss格式
    } else if (id.includes("bangumi/") && id.includes("ss")) {
      try {
        const ssid = path.slice(-1)[0].slice(2).split('?')[0]; // 移除可能的查询参数
        const ssInfoUrl = `${api_epid_cid}?season_id=${ssid}`;

        log("info", `[bilibili] 获取番剧信息: season_id=${ssid}`);

        const res = await httpGet(ssInfoUrl, {
          rawData: true,
          headers: {
            "Content-Type": "application/json",
            "User-Agent": BILIBILI_WEB_USER_AGENT,
          },
        });

        const data = parseBilibiliVideoMetadata(res.data);
        if (data.code !== 0) {
          log("error", "[bilibili] 获取番剧视频信息失败:", data.message);
          return null;
        }

        // 检查是否有episodes数据
        if (!data.result.episodes || data.result.episodes.length === 0) {
          log("error", "[bilibili] 番剧没有可用的集数");
          return null;
        }

        // 默认获取第一集的弹幕
        const firstEpisode = data.result.episodes[0];
        if (!acceptEpisode(firstEpisode, firstEpisode?.share_copy)) {
          log("error", "[bilibili] 番剧第一集没有有效 cid");
          return null;
        }

        log("info", `[bilibili] 使用第一集: ${title}, cid=${cid}`);

      } catch (error) {
        log("error", "[bilibili] 请求番剧视频信息失败:", error);
        return null;
      }

    } else {
      log("error", "[bilibili] 不支持的B站视频网址，仅支持普通视频(av,bv)、剧集视频(ep,ss)");
      return null;
    }

    log("info", `[bilibili] 提取视频信息完成: cid=${cid}, aid=${aid}, duration=${duration}`);

    if (!cid) return null;
    return { cid, aid, duration, title };
  }

  async getEpisodeDanmu(id) {
    log("info", "[bilibili] 开始从本地请求B站弹幕...", id);

    // 获取弹幕分段数据
    const segmentResult = await this.getEpisodeDanmuSegments(id);
    if (!segmentResult || !segmentResult.segmentList || segmentResult.segmentList.length === 0) {
      return [];
    }

    const segmentList = segmentResult.segmentList;
    log("info", `[bilibili] 弹幕分段数量: ${segmentList.length}`);

    // 分批并发请求，防止请求过多
    const BATCH_SIZE = 6;
    let contents = [];

    for (let i = 0; i < segmentList.length; i += BATCH_SIZE) {
        const batch = segmentList.slice(i, i + BATCH_SIZE);
        const promises = batch.map(segment => this.getEpisodeSegmentDanmu(segment).then(d => ({status: 'ok', value: d})).catch(e => ({status: 'err', error: e})));

        const results = await Promise.all(promises);
        let stop = false;

        for (const res of results) {
            if (res.status === 'ok' && res.value) {
                contents.push(...res.value);
            } else {
                // 请求失败视为视频结束（熔断机制）
                log("info", "[bilibili] 捕获到分段请求出错，说明请求完毕，停止后续请求");
                stop = true;
            }
        }
        if (stop) break;
    }

    if (contents.length === 0) {
      const ctx = segmentList.map(segment => bilibiliSegmentContext.get(segment)).find(Boolean);
      const channels = resolveSourceChannels('bilibili');
      if (ctx?.cid && channels.includes('creator') && segmentList[0]?.channel !== 'creator') {
        try {
          const creatorItems = await this.fetchCreatorDanmu(ctx.cid);
          if (creatorItems.length > 0) return creatorItems;
        } catch (error) {
          log("warn", `[bilibili] creator 通道回退失败: ${error?.message || error}`);
        }
      }
    }

    return contents;
  }

  /**
   * 获取视频的分段信息，支持解析常规视频（/video/BV）与合并分P请求（/combine?cid）
   * 对于合并分P，将其拆解为标准分段任务队列并注入时间轴平移元数据
   */
  async getEpisodeDanmuSegments(id) {
    log("info", "[bilibili] 获取B站弹幕分段列表...", id);

    // 解析合并分P请求，直接转化为标准分段列表返回，由后续并发池统一处理
    if (typeof id === 'string' && id.includes('/combine?')) {
      const segmentList = [];
      let currentOffset = 0;
      let totalDuration = 0;
      const urlStr = id.startsWith('http') ? id : `https://www.bilibili.com${id}`;
      const urlObj = new URL(urlStr);

      for (const [key, value] of urlObj.searchParams.entries()) {
        if (!key.startsWith('cid')) continue;
        const cid = key.substring(3);
        const [startStr, endStr] = value.split('-');
        const start = parseFloat(startStr) || 0;
        const end = parseFloat(endStr) || 0;
        const duration = end - start;

        if (duration <= 0) continue;

        totalDuration += duration;
        const maxLen = Math.ceil(end / 360);

        for (let i = 0; i < maxLen; i++) {
          // 采用 URL Hash 携带平移元数据，穿透防污染的模型序列化屏障
          const metadataHash = `#combine_start=${start}&combine_end=${end}&combine_offset=${currentOffset}`;

          segmentList.push({
            "type": "bilibili1",
            "segment_start": i * 360,
            "segment_end": Math.min((i + 1) * 360, end),
            "url": `https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${cid}&segment_index=${i + 1}${metadataHash}`
          });
        }
        currentOffset += duration; // 为下一个 CID 累积偏移时间
      }

      return new SegmentListResponse({
        "type": "bilibili1",
        "duration": totalDuration,
        "segmentList": segmentList
      });
    }

    // 提取视频信息
    const videoInfo = await this._extractVideoInfo(id);
    if (!videoInfo) {
      return new SegmentListResponse({
        "type": "bilibili1",
        "segmentList": []
      });
    }

    const { cid, aid, duration } = videoInfo;
    log("info", `[bilibili] 视频信息: cid=${cid}, aid=${aid}, duration=${duration}`);

    const accessKey = String(globals.bilibiliAccessKey || '').trim();

    const fetchDmViewConfig = async () => {
      try {
        const viewUrl = `https://api.bilibili.com/x/v2/dm/web/view?type=1&oid=${cid}${aid ? `&pid=${aid}` : ''}`;
        const resp = await httpGet(viewUrl, {
          headers: {
            "User-Agent": BILIBILI_WEB_USER_AGENT,
            "Referer": BILIBILI_WEB_REFERER,
            "Cookie": globals.bilibliCookie || "",
          },
          base64Data: true,
          retries: 1,
        });
        const config = resp?.data ? parseDmSegConfig(base64ToBytes(resp.data)) : null;
        if (config?.pageSize > 0) {
          return { segmentSize: Math.round(config.pageSize / 1000), total: config.total || 0 };
        }
      } catch (error) {
        log("info", `[bilibili] 获取弹幕元数据配置失败，回退默认分段: ${error?.message || error}`);
      }
      return null;
    };

    const buildSegments = (channel, segmentSize, maxLen) => {
      const segmentList = [];
      for (let i = 0; i < maxLen; i += 1) {
        const index = i + 1;
        const segment = {
          type: "bilibili1",
          channel,
          segment_start: i * segmentSize,
          segment_end: duration > 0 ? Math.min(index * segmentSize, duration) : index * segmentSize,
          url: channel === "app"
            ? `https://api.bilibili.com/x/v2/dm/list/seg.so?type=1&oid=${cid}${aid ? `&pid=${aid}` : ''}&segment_index=${index}`
            : `https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${cid}${aid ? `&pid=${aid}` : ''}&segment_index=${index}`,
        };
        segmentList.push(segment);
      }
      const response = new SegmentListResponse({
        type: "bilibili1",
        duration: duration > 0 ? duration : 0,
        segmentList,
      });
      response.segmentList.forEach((segment, index) => {
        bilibiliSegmentContext.set(segment, { cid, aid, index: index + 1 })
      });
      return response;
    };

    const buildMetaSegments = async (channel) => {
      if (channel === "app" && !accessKey) {
        channel = resolveSourceChannels('bilibili')[0] || 'web';
      }
      const view = await fetchDmViewConfig();
      const segmentSize = view?.segmentSize || 360;
      // dm/web/view 缺少 pid（aid）时可能返回默认 total=100，而非实际分段数。
      let maxLen, countSource;
      if (aid && view?.total > 0) {
        maxLen = view.total;
        countSource = "view.total (pid)";
      } else if (duration > 0) {
        maxLen = Math.ceil(duration / segmentSize);
        countSource = "duration";
      } else if (view?.total) {
        maxLen = view.total;
        countSource = "view.total (fallback)";
      } else {
        maxLen = 36;
        countSource = "default (fallback)";
      }
      log("info", `[bilibili] ${channel} 分段: segmentSize=${segmentSize}, maxLen=${maxLen}, source=${countSource}`);
      return buildSegments(channel, segmentSize, maxLen);
    };

    const buildCreatorSegments = () => new SegmentListResponse({
      type: "bilibili1",
      duration: duration > 0 ? duration : 0,
      segmentList: [{
        type: "bilibili1",
        channel: "creator",
        segment_start: 0,
        segment_end: duration > 0 ? duration : 0,
        url: BILIBILI_CREATOR_API,
        cid: String(cid),
        aid: aid ? String(aid) : undefined,
      }],
    });

    const primaryChannel = resolveSourceChannels("bilibili")[0] || "web";
    if (primaryChannel === "creator") return buildCreatorSegments();
    return await buildMetaSegments(primaryChannel);
  }

  async fetchCreatorDanmu(cid) {
    const pageSize = 50;
    const maxPages = 200;
    const concurrency = 2;
    const fetchPage = async (pn) => {
      const params = new URLSearchParams({
        oid: String(cid),
        type: '1',
        keyword: '',
        order: 'ctime',
        sort: 'desc',
        pn: String(pn),
        ps: String(pageSize),
        cp_filter: 'false',
      });
      let res;
      try {
        res = await httpGet(`${BILIBILI_CREATOR_API}?${params}`, {
          headers: {
            "User-Agent": BILIBILI_WEB_USER_AGENT,
            "Origin": BILIBILI_CREATOR_ORIGIN,
            "Referer": `${BILIBILI_CREATOR_ORIGIN}/`,
            "Cookie": globals.bilibliCookie || "",
          },
          retries: 1,
        });
        const payload = parseChannelJson(res, '[bilibili] creator');
        assertChannelSuccess(payload, { label: '[bilibili] creator' });
        if (!Array.isArray(payload?.data?.result)) {
          throw new Error(`[bilibili] creator 分页 ${pn} 响应不符合结构`);
        }
        return { pn, payload };
      } catch (error) {
        const message = String(error?.message || error);
        if (/HTTP error! status: (401|403)\b/.test(message) || /非预期 code=|响应不符合结构|上游响应/.test(message)) {
          error.isCreatorBusinessError = true;
        }
        throw error;
      }
    };

    const first = await fetchPage(1);
    const firstCount = first.payload.data.result.length;
    const total = Number(first.payload.data?.page?.total) || 0;
    const totalPages = firstCount < pageSize
      ? 1
      : total > firstCount
        ? Math.min(maxPages, Math.ceil(total / pageSize))
        : maxPages;
    const pages = [first];
    for (let start = 2; start <= totalPages; start += concurrency) {
      const batch = [];
      for (let pn = start; pn < Math.min(start + concurrency, totalPages + 1); pn += 1) batch.push(pn);
      const settled = await Promise.allSettled(batch.map(fetchPage));
      let shortPage = false;
      for (const entry of settled) {
        if (entry.status === 'rejected') {
          if (entry.reason?.isCreatorBusinessError) throw entry.reason;
          log('warn', `[bilibili] creator 分页失败: ${entry.reason?.message || entry.reason}`);
          continue;
        }
        pages.push(entry.value);
        if (entry.value.payload.data.result.length < pageSize) shortPage = true;
      }
      if (shortPage) break;
    }
    pages.sort((a, b) => a.pn - b.pn);
    const result = [];
    for (const { payload } of pages) {
      for (const item of payload.data.result) {
        const colorHex = String(item.color ?? 'ffffff').replace(/^#/, '');
        result.push({
          id: item.id,
          progress: Number(item.progress) || 0,
          mode: Number(item.mode) || 1,
          color: parseInt(colorHex, 16) || 0xffffff,
          content: item.msg,
          like_num: Number(item.like_count) || 0,
        });
      }
    }
    return result;
  }

  /**
   * 获取单段弹幕数据
   * 包含就地拦截元数据并进行时间轴平移与截取的能力
   */
  async getEpisodeSegmentDanmu(segment) {
    if (segment.channel === 'creator') {
      return await this.fetchCreatorDanmu(segment.cid);
    }

    // 提取被附加到 URL hash 中的元数据
    const urlObj = new URL(segment.url);
    let combinePostProcess;
    if (urlObj.hash && urlObj.hash.includes('combine_offset')) {
      const hashParams = new URLSearchParams(urlObj.hash.substring(1));
      const start = parseFloat(hashParams.get('combine_start')) || 0;
      const end = parseFloat(hashParams.get('combine_end')) || 0;
      const offset = parseFloat(hashParams.get('combine_offset')) || 0;
      combinePostProcess = (items) => applyCombinedSegmentWindow(items, { start, end, offset });
    }

    const parsePayload = async (response) => {
      if (!response?.data) return [];
      let parsed = null;
      try {
        parsed = await importSourceDanAny('dan_any.adapter.bili-pb', base64ToBytes(response.data), {
          extractLikes: true,
          preserveGradient: true,
          rawRecordMapper: ({ record, positionMs, mode, color, text, like, colorV2 }) => ({
            id: record.id,
            progress: positionMs,
            mode,
            color,
            content: text,
            like_num: like ?? 0,
            ...(colorV2 ? { color_v2: colorV2 } : {}),
          }),
          postProcess: combinePostProcess,
        });
      } catch (error) {
        log("warn", `[bilibili] dan-any bili-pb 解析失败，回退内置解析: ${error?.message || error}`);
      }
      if (parsed !== null) return parsed;
      const fallback = parseDanmakuBase64(response.data);
      if (fallback.length === 0) {
        throw new Error('[bilibili] 分片 dan-any 未发现符合项');
      }
      return combinePostProcess ? combinePostProcess(fallback) : fallback;
    };

    const ctx = bilibiliSegmentContext.get(segment);
    const accessKey = String(globals.bilibiliAccessKey || '').trim();
    if (!ctx) {
      const urlParams = Object.fromEntries(urlObj.searchParams);
      delete urlParams.sign;
      delete urlParams.w_rid;
      const hasSegmentParams = Boolean(urlParams.oid && urlParams.segment_index);
      const request = (requestUrl) => httpGet(requestUrl, {
        headers: {
          "User-Agent": segment.channel === 'app' ? "Mozilla/5.0 Android" : BILIBILI_WEB_USER_AGENT,
          "Referer": BILIBILI_WEB_REFERER,
          "Cookie": globals.bilibliCookie
        },
        base64Data: true,
        retries: 1,
      });
      if (segment.channel === 'app' && accessKey && hasSegmentParams) {
        return await parsePayload(await request(this._buildAppSegmentUrl(urlParams, accessKey)));
      }
      if (segment.channel === 'web_wbi' && hasSegmentParams) {
        try {
          return await parsePayload(await request(await this._buildWbiSegmentUrl(urlParams)));
        } catch (error) {
          log("warn", `[bilibili] web_wbi 分段失败，回退 web: ${error?.message || error}`);
        }
      }
      return await parsePayload(await request(segment.url.split('#')[0]));
    }

    const segmentParams = {
      type: 1,
      oid: ctx.cid,
      ...(ctx.aid ? { pid: ctx.aid } : {}),
      segment_index: ctx.index,
    };
    const buildUrl = async (channel) => {
      if (channel === 'app') return this._buildAppSegmentUrl(segmentParams, accessKey);
      if (channel === 'web_wbi') return await this._buildWbiSegmentUrl(segmentParams);
      return `https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=${ctx.cid}${ctx.aid ? `&pid=${ctx.aid}` : ''}&segment_index=${ctx.index}`;
    };

    const fetchChannel = (channel) => async () => {
      if (channel === 'app' && !accessKey) throw new Error('缺少 BILIBILI_ACCESS_KEY');
      const response = await httpGet(await buildUrl(channel), {
        headers: {
          "User-Agent": channel === 'app'
            ? "Mozilla/5.0 Android"
            : BILIBILI_WEB_USER_AGENT,
          "Referer": BILIBILI_WEB_REFERER,
          "Cookie": globals.bilibliCookie,
        },
        base64Data: true,
        retries: 1,
      });
      return await parsePayload(response);
    };

    const { result } = await runChannelFallback("bilibili", {
      web_wbi: fetchChannel("web_wbi"),
      web: fetchChannel("web"),
      app: fetchChannel("app"),
    }, { label: `cid=${ctx.cid} index=${ctx.index}`, throwOnError: true });
    return result || [];
  }

  formatComments(comments) {
    return comments.map(c => {
        c.like = c.like_num;
        return c;
    });
  }

  // 构建代理URL
  _makeProxyUrl(targetUrl) {
    return globals.makeProxyUrl(targetUrl);
  }

  // 检查是否配置了B站专用代理
  _hasBilibiliProxy() {
    return (globals.proxyUrl || '').split(',').some(p => {
        const t = p.trim();
        return t.startsWith('bilibili@') || t.startsWith('@');
    });
  }

  // APP接口专用 URL 编码
  _javaUrlEncode(str) {
    return encodeURIComponent(str)
      .replace(/!/g, '%21')
      .replace(/'/g, '%27')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/\*/g, '%2A')
      .replace(/%20/g, '+');
  }

  _stringifyAppParams(params) {
    return Object.keys(params)
      .sort()
      .map(k => `${k}=${this._javaUrlEncode(String(params[k]))}`)
      .join('&');
  }

  _signAppParams(params) {
    return md5(this._stringifyAppParams(params) + BilibiliSource.APP_SEC);
  }

  // seg.so 仅在 platform=android 时校验 access_key，缺失则按匿名返回
  _buildAppSignedQuery(params) {
    const signed = {
      ...params,
      mobi_app: 'android',
      platform: 'android',
      build: '8140200',
      ts: Math.floor(Date.now() / 1000),
      appkey: BilibiliSource.APP_KEY,
    };
    return `${this._stringifyAppParams(signed)}&sign=${this._signAppParams(signed)}`;
  }

  _buildAppSegmentUrl(params, accessKey) {
    return `https://api.bilibili.com/x/v2/dm/list/seg.so?${this._buildAppSignedQuery({ ...params, access_key: accessKey })}`;
  }

  // 港澳台代理搜索请求
  async _searchOverseaRequest(keyword, appType, webSearchType, label="Original", signal = null) {
    const rawCookie = globals.bilibliCookie || "";
    const akMatch = rawCookie.match(/([0-9a-fA-F]{32})/);
    const proxy = (globals.proxyUrl||'').includes('bilibili@') || (globals.proxyUrl||'').includes('@');
    if (!proxy) return [];

    // 1. 尝试 App 接口
    if (akMatch) {
        log("info", `[bilibili][${label}] 检测到 Access Key，启用 APP 端接口模式 (Type: ${appType})...`);
        try {
            const params = { keyword, type: appType, area: 'tw', mobi_app: 'android', platform: 'android', build: '8140200', ts: Math.floor(Date.now()/1000), appkey: BilibiliSource.APP_KEY, access_key: akMatch[1], disable_rcmd: 1 };
            const qs = Object.keys(params).sort().map(k => `${k}=${this._javaUrlEncode(String(params[k]))}`).join('&');
            const sign = md5(qs + BilibiliSource.APP_SEC);

            const target = `https://app.bilibili.com/x/v2/search/type?${qs}&sign=${sign}`;
            const url = globals.makeProxyUrl(target);

            const data = await this._fetchAppSearchWithStream(url, { "User-Agent": "Mozilla/5.0 Android", "X-From-Biliroaming": "1.0.0" }, label, signal);

            if (data && data.code === 0) {
                // 兼容 items (影视/综艺) 和 result (番剧) 两种字段结构，提取返回的 org_title 字段
                return (data.data?.items || data.data?.result || data.data || [])
                    .filter(i => i.goto !== 'recommend_tips' && i.area !== '漫游' && i.badge !== '公告')
                    .map(i => ({
                        provider: "bilibili",
                        mediaId: i.season_id ? `ss${i.season_id}` : (i.uri.match(/season\/(\d+)/)?.[1] ? `ss${i.uri.match(/season\/(\d+)/)[1]}` : ""),
                        title: decodeHtmlEntities((i.title||"").replace(/<[^>]+>/g,'')).trim(),
                        org_title: decodeHtmlEntities((i.org_title||"").replace(/<[^>]+>/g,'')).trim(),
                        type: this._extractMediaType(i.season_type_name),
                        year: i.ptime ? new Date(i.ptime*1000).getFullYear() : null,
                        imageUrl: i.cover||i.pic||"",
                        episodeCount: 0,
                        _eps: i.episodes || i.episodes_new,
						checkMore: i.check_more,
                        isOversea: true
                    })).filter(i => i.mediaId);
            }
            if (data && data.code !== 0) log("warn", `[bilibili] App 接口返回错误 Code ${data.code}: ${data.message}`);
        } catch(e) {
            if (e.name === 'AbortError') throw e;
            log("error", `[bilibili] App 接口请求异常: ${e.message}`);
        }
        log("info", `[bilibili] App 接口请求失败，自动降级至 Web 接口...`);
    } else {
        log("info", `[bilibili][${label}] 未检测到 Access Key，启用 Web 端接口模式 (Type: ${webSearchType})...`);
    }

    // 2. Web 接口兜底
    try {
        const params = { keyword, search_type: webSearchType, area: 'tw', page: 1, order: 'totalrank', __refresh__: true, _timestamp: Date.now() };
        const qs = Object.keys(params).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&');

        const target = `https://api.bilibili.com/x/web-interface/search/type?${qs}`;
        const url = globals.makeProxyUrl(target);

        const res = await httpGet(url, { 
            headers: { "User-Agent": "Mozilla/5.0", "Cookie": globals.bilibliCookie||"", "X-From-Biliroaming": "1.0.0" },
            signal: signal 
        });
        const data = typeof res.data==="string"?JSON.parse(res.data):res.data;

        if (data.code !== 0) {
            log("warn", `[bilibili] Web 接口返回错误 Code ${data.code}: ${data.message}`);
            return [];
        }
        if(data.data?.result) {
            // 在 Web Fallback 提取并清洗 org_title 字段
            return data.data.result.filter(i => i.url?.includes("bilibili.com") && (!i.areas?.includes("漫游"))).map(i => ({
                provider: "bilibili", 
                mediaId: i.season_id ? `ss${i.season_id}` : "", 
                mdId: i.media_id ? `md${i.media_id}` : null,
                title: decodeHtmlEntities((i.title||"").replace(/<[^>]+>/g,'')).trim(),
                org_title: decodeHtmlEntities((i.org_title || "").replace(/<[^>]+>/g,'')).trim(),
                type: this._extractMediaType(i.season_type_name),
                year: i.pubtime?new Date(i.pubtime*1000).getFullYear():null,
                imageUrl: i.cover||null,
                episodeCount: i.ep_size||0,
				_eps: i.eps,
				isOversea: true
            })).filter(i => i.mediaId);
        }
    } catch(e) {
        if (e.name === 'AbortError') throw e;
        log("error", `[bilibili] Web 接口请求异常: ${e.message}（如果是-500/-502说明只是风控）`);
    }
    return [];
  }

  // 综合港澳台搜索入口
  async _searchOversea(keyword, skipAnime = false) {
      const tmdbAbortController = new AbortController();

      // 根据本地数据命中情况动态配置类型搜索，若本地有数据则由本地补全，不再请求 B 站番剧搜索接口
      const searchConfigs = skipAnime 
          ? [{ appType: 8, webType: 'media_ft' }]
          : [{ appType: 7, webType: 'media_bangumi' }, { appType: 8, webType: 'media_ft' }];

      // 1. 原始关键词搜索 (并发执行所有类型，增加间隔延迟)
      const t1 = Promise.all(searchConfigs.map(async (conf, index) => {
          if (index > 0) await new Promise(r => setTimeout(r, index * 300)); // 错峰请求避免风控
          return this._searchOverseaRequest(keyword, conf.appType, conf.webType, "Original");
      })).then(results => {
          const flatResults = results.flat();
          if(flatResults.length) tmdbAbortController.abort(); 
          // 挂载原始 keyword
          flatResults.forEach(i => i._originalQuery = keyword); 
          return flatResults; 
      }).catch(()=>[]);

      // 2. TMDB 辅助搜索
      const t2 = globals.tmdbApiKey ? (new Promise(r=>setTimeout(r,100)).then(async ()=>{
          // 获取 TMDB 原名及别名
          const tmdbResult = await getTmdbJaOriginalTitle(keyword, tmdbAbortController.signal, "Bilibili");

          if (tmdbResult && tmdbResult.title && tmdbResult.title !== keyword) {
             const { title: tmdbTitle, cnAlias } = tmdbResult;

             // 使用日语原名进行并发搜索 (包含番剧和影视，增加间隔延迟)
             const tmdbPromises = searchConfigs.map(async (conf, index) => {
                 if (index > 0) await new Promise(r => setTimeout(r, index * 300)); // 错峰请求避免风控
                 return this._searchOverseaRequest(tmdbTitle, conf.appType, conf.webType, "TMDB", tmdbAbortController.signal);
             });

             const results = (await Promise.all(tmdbPromises)).flat();

             // 注入上下文信息，包括别名
             results.forEach(r => {
                 r._originalQuery = keyword;
                 r._searchUsedTitle = tmdbTitle;
                 r._tmdbCnAlias = cnAlias; 
             });
             return results;
          }
          return [];
      }).catch(()=>[])) : Promise.resolve([]);

      return (await Promise.all([t1, t2])).flat();
  }

  // APP搜索流式嗅探，针对 B 站港澳台无结果时返回的大体积推荐数据
  async _fetchAppSearchWithStream(url, headers, label, signal) {
    if (typeof httpGetWithStreamCheck !== 'function') return null;

    let trusted = false;
    let isNoResult = false; // 标记是否为"无结果"中断

    const result = await httpGetWithStreamCheck(url, { 
        headers: headers,
        sniffLimit: 8192,
        signal: signal 
    }, (chunk) => {
        if (trusted) return true;
        if (chunk.includes('"goto":"recommend_tips"') || chunk.includes('暂无搜索结果')) {
            log("info", `[bilibili][${label}] 嗅探到无效数据，中断`); 
            isNoResult = true; // 标记为无结果
            return false;
        }
        if (chunk.includes('"season_id"') || chunk.includes('"episodes"')) trusted = true;
        return true;
    });

    // 如果是无结果导致的中断，构造一个伪造的空成功响应
    if (isNoResult) {
        return { code: 0, data: { items: [] } };
    }

    return result;
  }
}
