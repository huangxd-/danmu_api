import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from "../utils/log-util.js";
import { httpPost, buildQueryString } from "../utils/http-util.js";
import { convertToAsciiSum, md5 } from "../utils/codec-util.js";
import { hexToInt } from "../utils/danmu-util.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { getDeviceIdentity, deviceIdentityReady, rotateDeviceIdentity } from "../utils/device-identity-util.js";
import { printFirst200Chars, titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from "../utils/common-util.js";
import { SegmentListResponse } from '../models/dandan-model.js';
import { runChannelFallback } from '../utils/source-channels.js';

const WEB_SEARCH_KEY = "8a4af424bd714be5b2baacbe3cf5bbbe0131effeb92e99356ef1662884558f28";
// 上游会按 User-Agent 过滤网页搜索：不带浏览器 UA 时仍返回 msgType=0，但 searchResultList 恒为空。
const WEB_SEARCH_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const WEB_SEARCH_ORIGIN = "https://www.mddcloud.com.cn";

const SEARCH_RETRY_STATUS_CODES = [500, 502, 503, 504];
// 网页搜索接口按出口 IP 限流：请求稍密就返回 HTTP 403（无 body），冷却可达一分钟以上。
// 403 后直接熔断 90 秒不再请求（继续敲门只会延长冷却），期间搜索直接返回空。
const SEARCH_RATE_LIMIT_STATUS = 403;
const WEB_SEARCH_COOLDOWN_MS = 90_000;
// 成功响应后保持的最小请求间隔，避免连续搜索（Rex 多源/连续用例）把出口 IP 打进冷却
const SEARCH_MIN_INTERVAL_MS = 1500;
// 上游会在出口/时间窗内间歇性降级为 HTTP 200 + msgType=0 + 空 searchResultList。
// 原生搜索已作为主通道，网页兜底仍保持有界重试：5 次请求覆盖约 16.5s 恢复窗口，
// 首次间隔不少于 1s，避免短时间连续敲门放大限流。
const SEARCH_EMPTY_RETRY_DELAYS_MS = [1000, 2500, 5000, 8000];
// 单次搜索请求超时，避免退避重试期间被某个挂起连接拖住整个链路
const SEARCH_REQUEST_TIMEOUT_MS = 8000;

// App 协议常量（逆向自埋堆堆 Android 5.8.71，2026-12 最新版 APK 核对：
// 域名/路径/MD5 签名串/privateKey 均未变，仅版本号与 UA 中的 SDK_INT 需同步升级）
const APP_VERSION = "5.8.71";
const APP_PRIVATE_KEY = "e1be6b4cf4021b3d181170d1879a530a9e4130b69032144d5568abfd6cd6c1c2";

// deviceNum 是上游风控的唯一开关：
//   - 旧固定号 853BDD7A1DC011F1C341455071C03AEB 已被拉黑，所有 mob 接口一律返回
//     msgType=1001「不支持的资源」（HTTP 200，容易误判成接口下线）
//   - 真机 deviceNum 是设备标识 MD5 后大写 32 位 hex，持久化存 prefs 终身不变
//     （5.8.71 APK 核对）。这里每部署生成一份并落盘复用（见 device-identity-util，
//     可用 MAIDUIDUI_DEVICE_FILE 指定路径），避免每次重启换号形成 churn 信号；
//     被拉黑（msgType=1001）时才自动换号并落盘。落盘失败降级为进程内复用。
function generateDeviceNum() {
  const bytes = new Uint8Array(16);
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    webCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function getDeviceIdentityEntry() {
  return getDeviceIdentity("maiduidui", () => ({ deviceNum: generateDeviceNum() }), {
    envVar: "MAIDUIDUI_DEVICE_FILE",
    valueEnvVar: "MAIDUIDUI_DEVICE_IDENTITY",
    validate: (saved) => /^[0-9A-F]{32}$/.test(String(saved.deviceNum || "")),
  });
}

// 跨实例共享的“上次搜索结束时间”，同一进程内所有 maiduidui 实例串行节流
let lastSearchFinishedAt = 0;
// 网页搜索 403 熔断截止时间（模块级，IP 级冷却与实例无关）
let webSearchCooldownUntil = 0;
// 集列表缓存：vodUuid -> { timestamp, sactions }，集列表几乎不变，缓存 30 分钟
const EPISODES_CACHE_TTL_MS = 30 * 60_000;
const episodesCache = new Map();
// 退避等待实现：测试可替换为立即返回，避免真实 sleep 拖慢用例
let searchSleep = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds));

function setSearchSleep(sleepImpl) {
  searchSleep = typeof sleepImpl === "function" ? sleepImpl : (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds));
}

function resetSearchThrottle() {
  lastSearchFinishedAt = 0;
  webSearchCooldownUntil = 0;
  episodesCache.clear();
}

function getDeviceNum() {
  return getDeviceIdentityEntry().deviceNum;
}

// =====================
// 获取埋堆堆弹幕
// =====================
class MaiduiduiSource extends BaseSource {
  constructor() {
    super();
    
    this.domain = "https://mob.mddcloud.com.cn";
    this.headers = {
      "user-agent": `Mdd/${APP_VERSION} (Android+34+)`, // 5.8.71 真机 UA 为 Mdd/5.8.71 (Android+<SDK_INT>+)
      "Content-Type": "application/json",
      "version": APP_VERSION,
      "Referer": "mdd"
    }
  }

  getPlayload(urlSuffix, dataBody) {
    const time = Date.now();
    // 5.8.71 APK 核对：签名 data 按 key 字母序拼接（现有调用方插入序恰与字母序相同，
    // 改为字母序与真机一致且不破坏现有签名）
    const sortedData = Object.fromEntries(Object.entries(dataBody).sort(([a], [b]) => a.localeCompare(b)));
    const queryStr = buildQueryString(sortedData, false);

    const rawInput = (
      `os:Android|version:${APP_VERSION}|action:${urlSuffix}` +
      `|time:${time}|appToken:|privateKey:${APP_PRIVATE_KEY}` +
      `|data:${queryStr}&`
    );

    return {
      "channel": "1000",
      "data": dataBody,
      "deviceNum": getDeviceNum(),
      "deviceType": 0,
      "jsonSign": 0,
      "os": "Android",
      "sign": md5(rawInput),
      "sourceVersion": 0,
      "terminalType": "APP",
      "thirdStatus": 0,
      "time": time,
      "version": APP_VERSION,
      "visitorStatus": 0
    }
  }

  extractByRegex(url) {
    const vodUuidMatch = url.match(/\/video\/([a-f0-9]+)\.html/i);
    const uuidMatch = url.match(/[?&]uuid=([a-f0-9]+)/i);
    
    return {
        vodUuid: vodUuidMatch ? vodUuidMatch[1] : null,
        uuid: uuidMatch ? uuidMatch[1] : null,
        success: !!(vodUuidMatch && uuidMatch)
    };
  }

  // vodType 数字到类型名的映射（埋堆堆搜索接口已不返回 typeName 字符串，改用 vodType 数字）。
  // 按埋堆堆旧接口的 typeName 分类约定解释：0=剧集(正剧，多集), 1=电影, 2=综艺，3=短视频/花絮。
  // materialName 是题材标签（如“奇幻”“警匪”），不作为剧集/电影/综艺类型使用。
  static get VOD_TYPE_MAP() {
    return { 0: "剧集", 1: "电影", 2: "综艺" };
  }

  getWebSearchPayload(keyword) {
    const time = Date.now();
    const webToken = String(globals.maiduiduiWebToken || '').trim();
    const raw = webToken
      ? `webToken:${webToken}|time:${time}|privateKey:${WEB_SEARCH_KEY}|data:keyWord=${keyword}&`
      : `time:${time}|privateKey:${WEB_SEARCH_KEY}|data:keyWord=${keyword}&`;
    return {
      time,
      sign: md5(raw),
      data: { keyWord: keyword },
      reqEncrypt: 0,
      respEncrypt: 0,
      ...(webToken ? { webToken } : {}),
    };
  }

  getWebSearchHeaders(keyword) {
    const webToken = String(globals.maiduiduiWebToken || '').trim();
    return {
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "Cache-Control": "no-cache",
      "Content-Type": "application/json",
      "Origin": WEB_SEARCH_ORIGIN,
      "Pragma": "no-cache",
      "Referer": `${WEB_SEARCH_ORIGIN}/search?q=${encodeURIComponent(keyword)}`,
      "sec-ch-ua": '"Not_A Brand";v="24", "Chromium";v="158", "Google Chrome";v="158"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "User-Agent": WEB_SEARCH_USER_AGENT,
      ...(webToken ? { "Cookie": `wtkofmdd=${webToken}` } : {}),
    };
  }

  // 把搜索条目（原生 vodList / 网页 resultData 同构）映射为统一 anime 结构：
  // 按 vodType 数字过滤正剧/电影/综艺，materialName 是题材标签不作类型使用。
  mapSearchItems(vodList, animes) {
    for (const vodItem of Array.isArray(vodList) ? vodList : []) {
      if (!vodItem?.name || !vodItem?.uuid) continue;
      if (typeof vodItem.vodType !== "number"
        && (typeof vodItem.vodType !== "string" || !vodItem.vodType.trim())) continue;
      const vodType = Number(vodItem.vodType);
      // 仅保留映射表中的正剧、电影和综艺；未收录的类型（如短视频/花絮 3）直接过滤。
      if (!Number.isInteger(vodType) || !Object.prototype.hasOwnProperty.call(MaiduiduiSource.VOD_TYPE_MAP, vodType)) continue;
      animes.push({
        name: vodItem.name,
        type: MaiduiduiSource.VOD_TYPE_MAP[vodType],
        year: vodItem.yearName || null,
        img: vodItem.downImage,
        url: vodItem.uuid
      });
    }
    return animes;
  }

  // App 接口统一 POST：等持久化设备身份加载完再发；msgType=1001（deviceNum 被拉黑）
  // 时自动换号落盘并重试一次（只重试一次防 churn）。返回解析后的响应体，空响应返回 null。
  async postApp(urlSuffix, dataBody, { retries } = {}) {
    getDeviceIdentityEntry();
    await deviceIdentityReady("maiduidui");
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await httpPost(`${this.domain}${urlSuffix}`, JSON.stringify(this.getPlayload(urlSuffix, dataBody)), {
        headers: this.headers,
        ...(retries == null ? {} : { retries }),
      });
      if (!response || !response.data) return null;
      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
      if (Number(data?.msgType) === 1001 && attempt === 0) {
        log("warn", `[maiduidui] ${urlSuffix} 返回 1001，deviceNum=…${getDeviceNum().slice(-4)} 疑似被拉黑，换新设备号重试一次`);
        rotateDeviceIdentity("maiduidui");
        await deviceIdentityReady("maiduidui");
        continue;
      }
      return data;
    }
    return null;
  }

  // 原生搜索（5.8.71 APK 核对）：App 搜索走 mob 域 /searchApi/search/getAllSearchResult4820.action，
  // data 只有一个 keyWord 字段、走现有 App 签名，不经过按 IP 限流的 www 网页搜索。
  // 注意 /api/module/search.action 已被服务端退役（实测 msgType=1010「请升级到最新版本」），不要用。
  // 未实测项：本机出口实测 msgType=0 但 data=[]（疑似境外 IP 降级），data 结构按 APK 模型解析：
  // data 是 SearchResultModel 数组，每项含 vodList，VodItem 字段 name/uuid/vodType/downImage/yearName。
  async searchNative(keyword) {
    const urlSuffix = "/searchApi/search/getAllSearchResult4820.action";
    const data = await this.postApp(urlSuffix, { keyWord: keyword });
    if (!data) return null;
    if (!this.assertAppResponse(data, urlSuffix)) return null;
    if (!Array.isArray(data.data) || data.data.length === 0) return null;
    const animes = [];
    for (const group of Array.isArray(data.data) ? data.data : []) {
      this.mapSearchItems(group?.vodList, animes);
    }
    return animes.length > 0 ? animes : null;
  }

  async search(keyword) {
    try {
      const { result } = await runChannelFallback("maiduidui", {
        app: () => this.searchNative(keyword),
        web: () => this.searchWeb(keyword),
      }, { label: `keyword=${keyword}`, throwOnError: true });
      return result || [];
    } catch (error) {
      log("error", "[maiduidui] getMaiduiduiAnimes error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return [];
    }
  }

  async searchWeb(keyword) {
    // 403 熔断期内直接返回空，不再请求网页搜索接口
    if (Date.now() < webSearchCooldownUntil) {
      log("info", `[maiduidui] 网页搜索处于 403 熔断期（剩余 ${Math.ceil((webSearchCooldownUntil - Date.now()) / 1000)}s），跳过请求`);
      return null;
    }
    const searchUrl = "https://www.mddcloud.com.cn/oweApi/search/searchAllResultNew";

    let data;
    let requestCount = 0;
    const maxAttempts = SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1;
    const throttleWaitMs = lastSearchFinishedAt + SEARCH_MIN_INTERVAL_MS - Date.now();
    if (throttleWaitMs > 0) await searchSleep(throttleWaitMs);
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) await searchSleep(SEARCH_EMPTY_RETRY_DELAYS_MS[attempt - 1]);

        requestCount = attempt + 1;
        let response;
        try {
          response = await httpPost(searchUrl, JSON.stringify(this.getWebSearchPayload(keyword)), {
            headers: this.getWebSearchHeaders(keyword),
            timeout: SEARCH_REQUEST_TIMEOUT_MS
          });
        } catch (error) {
          const errorStatus = Number(error?.status ?? String(error?.message || "").match(/status:\s*(\d+)/)?.[1] ?? 0);
          if (errorStatus !== SEARCH_RATE_LIMIT_STATUS) throw error;
          // 403 是 IP 冷却：立即熔断 90 秒，不再重试敲门延长冷却
          webSearchCooldownUntil = Date.now() + WEB_SEARCH_COOLDOWN_MS;
          throw new Error(`搜索 HTTP ${SEARCH_RATE_LIMIT_STATUS}: 网页搜索接口按出口 IP 限流，已熔断 ${WEB_SEARCH_COOLDOWN_MS / 1000} 秒`);
        }

        const status = Number(response?.statusCode ?? response?.status ?? 200);
        if (attempt === 0 && SEARCH_RETRY_STATUS_CODES.includes(status)) {
          log("warn", `[maiduidui] 搜索 HTTP ${status}，重试一次`);
          continue;
        }
        if (status >= 400) throw new Error(`搜索 HTTP ${status}`);

        if (!response || !response.data) {
          log("info", "[maiduidui] 搜索响应为空");
          return null;
        }

        data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
        if (data?.msgType !== 0) {
          if (Number(data?.msgType) === 1011) {
            log("warn", "[maiduidui] 网页搜索签名已失效 (msgType=1011)，请更新 WEB_SEARCH_KEY 或改用 app 通道");
          }
          throw new Error(`搜索失败 (msgType=${data?.msgType}): ${data?.msg || "未知错误"}`);
        }
        if (!Array.isArray(data?.data?.searchResultList)) {
          throw new Error("搜索响应缺少有效的 searchResultList 数组");
        }
        const hasSearchItems = data.data.searchResultList.some(typeItem =>
          Array.isArray(typeItem?.resultData) && typeItem.resultData.length > 0
        );
        if (hasSearchItems) break;

        if (attempt === maxAttempts - 1) {
          // 空结果的两种来源要能区分：关键词被改写（长度/编码异常）和上游按出口 IP 软性降级。
          // 把关键词长度与响应字节数一起打出来，便于下次失败时直接判断属于哪一种。
          const label = String(keyword ?? "");
          const nonAscii = Array.from(label).filter(ch => ch.codePointAt(0) > 0x7f).length;
          log("info", `[maiduidui] 上游搜索连续 ${maxAttempts} 次返回空 searchResultList (HTTP ${status}, msgType=0, keyword ${label.length} 字/非 ASCII ${nonAscii} 字, ${response?.bytes ?? "?"} bytes)，按风控软降级返回无响应`);
          return null;
        }
        log("info", `[maiduidui] 上游搜索返回空 searchResultList（第 ${attempt + 1}/${maxAttempts} 次），${SEARCH_EMPTY_RETRY_DELAYS_MS[attempt]}ms 后重试`);
      }
    } finally {
      lastSearchFinishedAt = Date.now();
    }

    const animes = [];
    for (const typeItem of data.data.searchResultList) {
      this.mapSearchItems(typeItem?.resultData, animes);
    }

    const retryNote = requestCount > 1 ? `（空结果重试 ${requestCount - 1} 次后恢复）` : "";
    log("info", `[maiduidui] 搜索找到 ${animes.length} 个有效结果${retryNote}`);
    return animes.length > 0 ? animes : null;
  }

  // 统一校验 App 接口返回：把上游风控/协议错误暴露成可读日志，避免静默当成「没数据」
  assertAppResponse(data, action) {
    const msgType = Number(data?.msgType);
    if (msgType === 0) return true;
    if (msgType === 1001) {
      log("error", `[maiduidui] ${action} 返回 1001「不支持的资源」：deviceNum=…${getDeviceNum().slice(-4)} 大概率已被上游风控拉黑（换号重试后仍失败）`);
    } else {
      log("warn", `[maiduidui] ${action} 调用失败 (msgType=${msgType}): ${data?.msg || "未知错误"}`);
    }
    return false;
  }

  // 集列表原始数据（带 30 分钟缓存）：getDetail 与 getEpisodes 共用，避免重复打上游
  async fetchSactions(vodUuid) {
    const cached = episodesCache.get(vodUuid);
    if (cached && Date.now() - cached.timestamp < EPISODES_CACHE_TTL_MS) return cached.sactions;
    const urlSuffix = "/api/vod/listVodSactions.action";
    const data = await this.postApp(urlSuffix, { "hasIntroduction": 0, "vodUuid": vodUuid });
    if (!data) return null;
    if (!this.assertAppResponse(data, urlSuffix)) return null;
    const sactions = Array.isArray(data.data) ? data.data : [];
    if (sactions.length > 0) episodesCache.set(vodUuid, { timestamp: Date.now(), sactions });
    return sactions;
  }

  async getDetail(id) {
    try {
      const idInfo = this.extractByRegex(id);
      const sactions = await this.fetchSactions(idInfo.vodUuid);
      if (!sactions) {
        log("info", "[maiduidui] 获取详情信息响应为空");
        return 0;
      }
      for (const epInfo of sactions) {
        if (epInfo.uuid === idInfo.uuid) {
          return epInfo.duration;
        }
      }
      return 0;
    } catch (error) {
      log("error", "[maiduidui] getMaiduiduiDetail error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return 0;
    }
  }

  async getEpisodes(id) {
    try {
      const sactions = await this.fetchSactions(id);
      if (!sactions) {
        log("info", "[maiduidui] 获取集信息响应为空");
        return [];
      }
      return sactions.map(epInfo => ({
        title: epInfo.name,
        episodeId: epInfo.uuid
      }));
    } catch (error) {
      log("error", "[maiduidui] getMaiduiduiEposides error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return [];
    }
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
      log("error", "[maiduidui] sourceAnimes is not a valid array");
      return [];
    }

    // 基础标题与季度匹配过滤
    let filteredAnimes = sourceAnimes.filter(s => titleMatches(s.name, queryTitle, querySeason));

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const s = extractSeasonNumberFromAnimeTitle(anime.name).season;
        return s === resolvedQuerySeason || (resolvedQuerySeason === 1 && s === null);
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[maiduidui] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    // 限并发拉详情（最多 3 个并行），避免搜索结果多时瞬时请求量触发风控
    const processOne = async (anime) => {
        try {
          const eps = await this.getEpisodes(anime.url);
          let links = [];
          for (const ep of eps) {
            const epTitle = ep.title;
            links.push({
              "name": epTitle,
              "url": `https://www.mddcloud.com.cn/video/${anime.url}.html?uuid=${ep.episodeId}`,
              "title": `【maiduidui】 ${epTitle}`
            });
          }

          if (links.length > 0) {
            // 新搜索接口不再返回 yearName，year 可能为 null；为 null 时标题不显示年份括号
            const yearPart = anime.year ? `(${anime.year})` : '';
            let transformedAnime = {
              animeId: convertToAsciiSum(anime.url),
              bangumiId: anime.url,
              animeTitle: `${anime.name}${yearPart}【${anime.type}】from maiduidui`,
              type: anime.type,
              typeDescription: anime.type,
              imageUrl: anime.img,
              startDate: generateValidStartDate(anime.year),
              episodeCount: links.length,
              rating: 0,
              isFavorited: true,
              source: "maiduidui",
            };

            tmpAnimes.push(transformedAnime);

            addAnime({...transformedAnime, links: links}, detailStore);

            if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
          }
        } catch (error) {
          log("error", `[maiduidui] Error processing anime: ${error.message}`);
        }
    };
    const processMaiduiduiAnimes = [];
    let nextIndex = 0;
    await Promise.all(Array.from({ length: Math.min(3, filteredAnimes.length) }, async () => {
      while (nextIndex < filteredAnimes.length) {
        const anime = filteredAnimes[nextIndex++];
        processMaiduiduiAnimes.push(await processOne(anime));
      }
    }));

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);

    return processMaiduiduiAnimes;
  }

  async getEpisodeDanmu(id) {
    log("info", "[maiduidui] 开始从本地请求埋堆堆弹幕...", id);
    
    // 获取弹幕分段数据
    const segmentResult = await this.getEpisodeDanmuSegments(id);
    if (!segmentResult || !segmentResult.segmentList || segmentResult.segmentList.length === 0) {
      return [];
    }

    const segmentList = segmentResult.segmentList;
    log("info", `[maiduidui] 弹幕分段数量: ${segmentList.length}`);

    // 并发请求所有弹幕段，限制并发数量为4（20 并发瞬时打满是典型爬虫形态，易触发风控）
    const MAX_CONCURRENT = 4;
    const allComments = [];
    
    // 将segmentList分批处理，每批最多MAX_CONCURRENT个请求
    for (let i = 0; i < segmentList.length; i += MAX_CONCURRENT) {
      const batch = segmentList.slice(i, i + MAX_CONCURRENT);
      
      // 并发处理当前批次的请求
      const batchPromises = batch.map(segment => this.getEpisodeSegmentDanmu(segment));
      const batchResults = await Promise.allSettled(batchPromises);
      
      // 处理结果
      for (let j = 0; j < batchResults.length; j++) {
        const result = batchResults[j];
        const segment = batch[j];
        const start = segment.segment_start;
        const end = segment.segment_end;
        
        if (result.status === 'fulfilled') {
          const comments = result.value;
          
          if (comments && comments.length > 0) {
            allComments.push(...comments);
          }
        } else {
          log("error", `[maiduidui] 获取弹幕段失败 (${start}-${end}s):`, result.reason.message);
        }
      }
      
      // 批次之间稍作延迟，避免过于频繁的请求
      if (i + MAX_CONCURRENT < segmentList.length) {
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }

    if (allComments.length === 0) {
      log("info", `[maiduidui] 埋堆堆: 该视频暂无弹幕数据 (vid=${id})`);
      return [];
    }

    // 60 秒桶窗口 [times-4, times+55] 存在 4 秒重叠，按 uuid 去重
    const seenUuid = new Set();
    const deduped = allComments.filter(item => {
      const key = item?.uuid;
      if (key === undefined || key === null || key === "") return true;
      if (seenUuid.has(key)) return false;
      seenUuid.add(key);
      return true;
    });

    printFirst200Chars(deduped);

    return deduped;
  }

  async getEpisodeDanmuSegments(id) {
    log("info", "[maiduidui] 获取埋堆堆弹幕分段列表...", id);

    const idInfo = this.extractByRegex(id);
    const uuid = idInfo.uuid;
    const duration = await this.getDetail(id);
    log("info", "[maiduidui] uuid:", uuid);
    log("info", "[maiduidui] duration:", duration);

    const segmentDuration = 60; // 每个分片1分钟
    const segmentList = [];

    for (let i = 0; i < duration; i += segmentDuration) {
      const segmentStart = i;
      const segmentEnd = Math.min(i + segmentDuration, duration); // 不超过总时长
      
      segmentList.push({
        "type": "maiduidui",
        "segment_start": segmentStart,
        "segment_end": segmentEnd,
        "url": id
      });
    }

    return new SegmentListResponse({
      "type": "maiduidui",
      "segmentList": segmentList
    });
  }

  async getEpisodeSegmentDanmu(segment) {
    try {
      const idInfo = this.extractByRegex(segment.url);
      const uuid = idInfo.uuid;
      const vodUuid = idInfo.vodUuid;

      const urlSuffix = "/api/barrage/vodBarrage396.action";
      const dataBody = {
        "sactionUuid": uuid,
        "times": segment.segment_start,
        "vodUuid": vodUuid
      };

      const parsedData = await this.postApp(urlSuffix, dataBody, { retries: 1 });

      // 处理响应数据并返回 contents 格式的弹幕
      let contents = [];
      if (parsedData) {
        if (!this.assertAppResponse(parsedData, urlSuffix)) return [];
        const danmakuList = Array.isArray(parsedData.data) ? parsedData.data : [];
        danmakuList.forEach(danmakuItem => {
          if (Array.isArray(danmakuItem?.barrageList)) contents.push(...danmakuItem.barrageList);
        });
      }

      return contents;
    } catch (error) {
      log("error", "[maiduidui] 请求分片弹幕失败:", error);
      return []; // 返回空数组而不是抛出错误，保持与getEpisodeDanmu一致的行为
    }
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.maiduidui-json',
      payload: comments,
      options: { platformTag: 'maiduidui', extractLikes: true, preserveGradient: true },
    };
  }

  formatComments(comments) {
    return comments.map(c => ({
      cid: Number(c.uuid),
      p: `${(c.times).toFixed(2)},1,${hexToInt(String(c.color || '').replace("#", ""))},[maiduidui]`,
      m: c.content,
      t: c.times
    }));
  }

}

export default MaiduiduiSource;

export { SEARCH_EMPTY_RETRY_DELAYS_MS, SEARCH_REQUEST_TIMEOUT_MS, SEARCH_MIN_INTERVAL_MS, WEB_SEARCH_COOLDOWN_MS, setSearchSleep, resetSearchThrottle };
