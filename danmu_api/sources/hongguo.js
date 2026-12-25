import BaseSource from "./base.js";
import { globals } from "../configs/globals.js";
import { log } from "../utils/log-util.js";
import { httpGet, httpPost, buildQueryString } from "../utils/http-util.js";
import {
  aesCbcEncrypt,
  base64ToBytes,
  bytesToHex,
  bytesToBase64,
  convertToAsciiSum,
  decompressBrotli,
  hexToBytes,
  md5,
  pkcs7Pad,
  sm3Bytes,
  stringToUtf8Bytes,
  utf8BytesToString,
} from "../utils/codec-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { getDeviceIdentity, deviceIdentityReady, rotateDeviceIdentity, saveDeviceIdentity } from "../utils/device-identity-util.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { getDanAnyDualTrackSession, importSourceDanAny } from "../utils/dan-any.js";
import { signHongguoPortableRequest } from "../utils/hongguo-portable-sign.js";
import { titleMatches, normalizeTitleForMatch } from "../utils/common-util.js";
import { SegmentListResponse } from "../models/dandan-model.js";

// Keep the server transport separate from the Forward widget transport. The
// widget build rewrites direct httpGet/httpPost calls to Widget.http, but
// signed Hongguo requests must forward their JSON body and auth headers
// byte-for-byte.
export const hongguoNodeHttp = Object.freeze({ get: httpGet, post: httpPost });

function shouldSkipSourceCacheForDualUpgrade() {
  const session = getDanAnyDualTrackSession();
  return session?.mode === 'lite' && session?.upgradable === true;
}

// 身份参数按红果短剧 7.4.9.32 APK（2026-12 最新版）逆向核对：
// aid/app_name/网关/接口路径未变；真实渠道 update_64，UA 模板 novelread/<版本> (Linux; Android <版本>; <机型>)。
// sinfonlinec 主机在新版 APK 中 0 命中、已下线，轮换到它纯浪费重试，故移除。
const HONGGUO_DEVICE_MODEL = "2211133C"; // 小米 13，与 Android 14 搭配合理
const CLIENT_CONFIG = {
  apiHosts: Object.freeze([
    "api5-normal-sinfonlinea.fqnovel.com",
    "api5-normal-lf.fqnovel.com",
    "api5-normal-lq.fqnovel.com",
    "api5-normal-sinfonlineb.fqnovel.com",
    "api5-normal-hl.fqnovel.com",
  ]),
  baseQuery: {
    aid: "8662",
    app_name: "novelread",
    version_code: "74932",
    version_name: "7.4.9.32",
    channel: "update_64",
    device_platform: "android",
    device_type: HONGGUO_DEVICE_MODEL,
    os_version: "14",
    update_version_code: "74932",
  },
  sessionHeaders: {
    "user-agent": `novelread/7.4.9.32 (Linux; Android 14; ${HONGGUO_DEVICE_MODEL})`,
    "accept-encoding": "gzip",
    "x-tt-store-region": "cn-sh",
    "x-tt-store-region-src": "uid",
    "passport-sdk-version": "5051452",
    "sdk-version": "2",
  },
};

// 设备身份：真机走 device_register 拿 device_id+iid，本地另有 cdid/openudid 并持久化。
// 旧实现 3 个硬编码 device_id 全网共用，服务端按 ID 聚合 QPS 一封全封；改为每部署
// 生成一份并落盘复用（见 device-identity-util，可用 HONGGUO_DEVICE_FILE 指定路径），
// 被封时才换新。未实测项：自生成 ID 未经 device_register 注册，服务端是否查注册记录
// 无法静态确认；格式按字节系常规（device_id/iid 16 位数字串、cdid UUID、openudid 16 位 hex）。
function randomNumericId() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b, i) => String(i === 0 ? (b % 9) + 1 : b % 10)).join("");
}

function generateHongguoIdentity() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const cdid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return {
    deviceId: randomNumericId(),
    iid: randomNumericId(),
    cdid,
    openudid: hex.slice(0, 16),
  };
}

function getHongguoIdentity() {
  return getDeviceIdentity("hongguo", generateHongguoIdentity, {
    envVar: "HONGGUO_DEVICE_FILE",
    valueEnvVar: "HONGGUO_DEVICE_IDENTITY",
    validate: (saved) => /^\d{16}$/.test(String(saved.deviceId || ""))
      && /^\d{16}$/.test(String(saved.iid || ""))
      && /^[0-9a-f-]{36}$/i.test(String(saved.cdid || ""))
      && /^[0-9a-f]{16}$/i.test(String(saved.openudid || "")),
  });
}

const HONGGUO_REGISTER_HOSTS = Object.freeze([
  "log5-applog.fqnovel.com",
  "log5-applog-lf.fqnovel.com",
  "log5-applog-lq.fqnovel.com",
]);
const HONGGUO_REGISTER_UA = "com.phoenix.read/74932 (Linux; U; Android 14; zh_CN; 2211133C; Build/UKQ1.230804.001;tt-ok/3.12.13.20)";
let hongguoRegisterPromise = null;

function randomUuid() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function extractHongguoRegisterCookie(headers) {
  const values = typeof headers?.getSetCookie === "function"
    ? headers.getSetCookie()
    : [getHeader(headers, "set-cookie")];
  const text = values.filter(Boolean).join("; ");
  const installId = text.match(/(?:^|;\s*)install_id=([^;]+)/)?.[1];
  const ttreq = text.match(/(?:^|;\s*)ttreq=([^;]+)/)?.[1];
  return {
    cookieInstallId: installId ? decodeURIComponent(installId) : "",
    ttreq: ttreq ? decodeURIComponent(ttreq) : "",
  };
}

async function registerHongguoDevice(identity, deadline = Infinity) {
  const genTime = Date.now();
  const reqId = randomUuid();
  const header = {
    display_name: "红果免费短剧",
    aid: 8662,
    app_version: "7.4.9.32",
    version_code: 74932,
    manifest_version_code: 74932,
    update_version_code: 74932,
    channel: "update_64",
    package: "com.phoenix.read",
    app_language: "zh",
    os: "Android",
    os_version: "14",
    os_api: 34,
    device_model: HONGGUO_DEVICE_MODEL,
    device_brand: "Xiaomi",
    device_manufacturer: "Xiaomi",
    cpu_abi: "arm64-v8a",
    density_dpi: 460,
    resolution: "1080*2400",
    language: "zh",
    timezone: 8,
    access: "wifi",
    openudid: identity.openudid,
    clientudid: identity.cdid,
    cdid: identity.cdid,
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    sim_region: "cn",
    device_platform: "android",
    not_request_sender: 0,
    is_system_app: 0,
    sdk_flavor: "cnInner",
    sig_hash: "56a962410c494bbaf0b58dba20cae56f",
  };
  const payload = JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: genTime });
  for (const host of HONGGUO_REGISTER_HOSTS) {
    if (Date.now() >= deadline) break;
    try {
      const url = `https://${host}/service/2/device_register/?req_id=${reqId}&_rticket=${genTime}`;
      const res = await hongguoNodeHttp.post(url, payload, {
        headers: {
          "user-agent": HONGGUO_REGISTER_UA,
          "content-type": "application/json; charset=utf-8",
          "x-ss-req-ticket": String(genTime),
          "x-vc-bdturing-sdk-version": "4.0.3.cn",
          "x-ss-stub": md5(stringToUtf8Bytes(payload)).toUpperCase(),
        },
        timeout: Math.max(1, Math.min(4000, deadline - Date.now())),
      });
      const data = typeof res?.data === "string" ? JSON.parse(res.data) : res?.data;
      const deviceId = String(data?.device_id_str || data?.device_id || "");
      const installId = String(data?.install_id_str || data?.install_id || "");
      if (!deviceId || deviceId === "0" || !installId || installId === "0") continue;
      const { cookieInstallId, ttreq } = extractHongguoRegisterCookie(res?.headers);
      Object.assign(identity, {
        deviceId,
        iid: cookieInstallId || installId,
        ttreq,
        registered: true,
        ...(data?.klink_egdi ? { klinkEgdi: String(data.klink_egdi) } : {}),
      });
      await saveDeviceIdentity("hongguo");
      return identity;
    } catch (error) {
      log("info", `[Hongguo] 设备注册 ${host} 失败: ${error?.message || error}`);
    }
  }
  return null;
}

let hongguoRegisterCooldownUntil = 0;
let hongguoRegisterFailures = 0;

export function resetHongguoRegisterCooldown() {
  hongguoRegisterCooldownUntil = 0;
  hongguoRegisterFailures = 0;
}

async function ensureHongguoRegistered(deadline = Infinity) {
  const identity = getHongguoIdentity();
  await deviceIdentityReady("hongguo");
  if (identity.registered && identity.ttreq) return identity;
  if (Date.now() < hongguoRegisterCooldownUntil || Date.now() >= deadline) return null;
  if (!hongguoRegisterPromise) {
    hongguoRegisterPromise = registerHongguoDevice(identity, deadline)
      .then(result => {
        if (result) {
          hongguoRegisterFailures = 0;
          hongguoRegisterCooldownUntil = 0;
        } else {
          hongguoRegisterFailures += 1;
          const backoffMs = Math.min(30_000 * 2 ** (hongguoRegisterFailures - 1), 300_000);
          hongguoRegisterCooldownUntil = Date.now() + backoffMs;
          log("warn", `[Hongguo] 设备注册失败，冷却 ${Math.round(backoffMs / 1000)}s`);
        }
        return result;
      })
      .finally(() => { hongguoRegisterPromise = null; });
  }
  return await hongguoRegisterPromise;
}

function hongguoReadingCookie(identity) {
  if (!identity?.registered || !identity.ttreq) return "";
  return `install_id=${identity.iid}; ttreq=${identity.ttreq}`;
}

function hongguoReadingNonce() {
  const bytes = new Uint8Array(4);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${Date.now()}-${new Uint32Array(bytes.buffer)[0] % 2147483647}`;
}

// 风控熔断：收到空响应/设备拒绝/服务端冷却指令后进入全局冷却期，期内 search 直接
// 返回缓存/空，不再走 suggest→官网→SSR 级联敲门。冷却 60s 起、指数增长、上限 300s，
// 成功请求后清零等级。
let hongguoCooldownUntil = 0;
let hongguoCooldownLevel = 0;

function noteHongguoRiskControl(serverCoolDownMs = 0) {
  const backoffMs = Math.min(60_000 * 2 ** hongguoCooldownLevel, 300_000);
  hongguoCooldownLevel += 1;
  hongguoCooldownUntil = Date.now() + Math.max(serverCoolDownMs, backoffMs);
  log("warn", `[Hongguo] 进入风控熔断，冷却 ${Math.round((hongguoCooldownUntil - Date.now()) / 1000)}s`);
  return hongguoCooldownUntil;
}

function resetHongguoRiskControl() {
  hongguoCooldownUntil = 0;
  hongguoCooldownLevel = 0;
}

function maskHongguoDeviceId(value) {
  const text = String(value || "");
  return text.length <= 4 ? "****" : `***${text.slice(-4)}`;
}

function createRotatableDeviceError(message, name) {
  const error = new Error(message);
  if (name) error.name = name;
  error.rotateDevice = true;
  return error;
}

const WEB_ORIGIN = "https://hongguoduanju.com";
const WEB_BROWSER_HEADERS = Object.freeze({
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  referer: `${WEB_ORIGIN}/`,
  "x-xs-from-web": "1",
  "accept-language": "zh-CN,zh;q=0.9",
});

function parseWebSearchResults(html) {
  const marker = '"searchList":';
  const start = html.indexOf(marker);
  if (start < 0) return [];
  let i = start + marker.length;
  while (i < html.length && /\s/.test(html[i])) i++;
  if (html[i] !== "[") return [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let end = i;
  for (; end < html.length; end++) {
    const ch = html[end];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) break;
  }
  try { return JSON.parse(html.slice(i, end + 1)); } catch { return []; }
}

// 红果搜索会混入 UGC 合集，不能把它们当作短剧继续处理
function isCollectionSearchEntry(...entries) {
  return entries.some((entry) => {
    if (!entry || typeof entry !== "object") return false;
    if (Number(entry.content_type) === 1003) return true;
    const tag = entry.tag_info && entry.tag_info.text;
    return String(tag || "").replace(/\s+/g, "") === "合集";
  });
}

// 归一化网页搜索接口（/api/search/result/）返回的单条结果
function normalizeWebSearchItem(item) {
  if (!item || typeof item !== "object") return null;
  const data = item.video_data || {};
  const detail = data.video_detail || item.video_detail || {};
  if (isCollectionSearchEntry(item, data, detail)) return null;
  const seriesId = String(data.series_id || item.keyword || "");
  const name = String(data.series_name || data.series_title || item.name || "").trim();
  const episodeCount = Number(data.episode_cnt) || 0;
  if (!seriesId || !name || episodeCount <= 0) return null;
  return {
    seriesId,
    name,
    episodeCount,
    score: "",
    year: extractYearFromTimestamp(data.create_time),
    imageUrl: extractImageUrl(data.series_cover),
  };
}

// 解析网页搜索接口（/api/search/result/）的响应，兼容对象与字符串（HTML/文本）两种入参
function parseWebSearchApi(payload) {
  let result = payload;
  if (typeof result === "string") {
    const text = result.trim();
    if (!text) return [];
    try { result = JSON.parse(text); } catch { return []; }
  }
  const list = result && Array.isArray(result.searchList)
    ? result.searchList
    : (Array.isArray(result) ? result : []);
  return list.map(normalizeWebSearchItem).filter(Boolean);
}

function parseWebSeriesDetail(html) {
  const marker = '"seriesDetail":';
  const start = html.indexOf(marker);
  if (start < 0) return null;
  let i = start + marker.length;
  while (i < html.length && /\s/.test(html[i])) i++;
  if (html[i] !== "{") return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let end = i;
  for (; end < html.length; end++) {
    const ch = html[end];
    if (quoted) { if (escaped) escaped = false; else if (ch === "\\") escaped = true; else if (ch === '"') quoted = false; continue; }
    if (ch === '"') quoted = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) break;
  }
  try { return JSON.parse(html.slice(i, end + 1)); } catch { return null; }
}

const HONGGUO_UNRESOLVED_VID = "__unresolved__";

export class HongguoEpisodeUnresolved extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "HongguoEpisodeUnresolved";
    Object.assign(this, details);
  }
}

function isHongguoWebVid(value) {
  return /^v1_[A-Za-z0-9_-]+$/.test(String(value || ""));
}

function isUsableHongguoVid(value) {
  return /^\d{10,}$/.test(String(value || "")) || isHongguoWebVid(value);
}

function normalizeHongguoEpisodeCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

function extractHongguoDetailMeta(detail = {}, fallbackCount = 0) {
  const episodeInfo = detail && detail.series_episode_info || {};
  const totalCount = Math.max(
    normalizeHongguoEpisodeCount(episodeInfo.episode_total_cnt),
    normalizeHongguoEpisodeCount(episodeInfo.episode_cnt),
    normalizeHongguoEpisodeCount(detail && detail.episode_cnt),
    normalizeHongguoEpisodeCount(fallbackCount),
  );
  const accessibleCount = normalizeHongguoEpisodeCount(detail && detail.accessible_episode_cnt);
  return {
    totalCount,
    accessibleCount: accessibleCount ? Math.min(accessibleCount, totalCount || accessibleCount) : 0,
  };
}

function normalizeHongguoWebEpisode(item, fallbackIndex) {
  const value = item && typeof item === "object" ? item : {};
  const vid = typeof item === "object"
    ? (value.vid || value.video_id || value.id || "")
    : item;
  if (!vid) return null;
  const index = Number(value.vid_index || value.video_index || value.index) || fallbackIndex;
  const normalizedVid = String(vid);
  return {
    index,
    vid: normalizedVid,
    webVid: isHongguoWebVid(normalizedVid) ? normalizedVid : "",
    title: String(value.episode_title || value.title || "").trim().slice(0, 30),
    duration: Math.max(0, Number(value.duration || value.video_duration) || 0),
    commentCount: value.comment_count == null ? null : Math.max(0, Number(value.comment_count) || 0),
    imageUrl: extractImageUrl(value.episode_cover || value.cover),
    verified: isUsableHongguoVid(normalizedVid),
  };
}

function mergeHongguoEpisodes({ totalCount = 0, apiEpisodes = [], ssrEpisodes = [] } = {}) {
  const byIndex = new Map();
  const add = (episode) => {
    if (!episode || !Number.isSafeInteger(episode.index) || episode.index <= 0) return;
    const existing = byIndex.get(episode.index);
    if (!existing) {
      byIndex.set(episode.index, episode);
      return;
    }
    const existingNumeric = /^\d{10,}$/.test(String(existing.vid || ""));
    const incomingNumeric = /^\d{10,}$/.test(String(episode.vid || ""));
    const vid = existingNumeric
      ? existing.vid
      : (incomingNumeric ? episode.vid : (existing.vid || episode.vid));
    byIndex.set(episode.index, {
      ...existing,
      ...episode,
      vid,
      webVid: existing.webVid || episode.webVid || (isHongguoWebVid(existing.vid) ? existing.vid : ""),
      title: existing.title || episode.title,
      duration: existing.duration || episode.duration,
      commentCount: existing.commentCount == null ? episode.commentCount : existing.commentCount,
      imageUrl: existing.imageUrl || episode.imageUrl,
      verified: isUsableHongguoVid(vid),
    });
  };
  apiEpisodes.forEach(add);
  ssrEpisodes.forEach(add);
  const count = Math.max(totalCount, apiEpisodes.length, ssrEpisodes.length, ...byIndex.keys());
  const episodes = [];
  for (let index = 1; index <= count; index++) {
    const known = byIndex.get(index);
    if (known && isUsableHongguoVid(known.vid)) {
      episodes.push({
        ...known,
        index,
        webVid: known.webVid || (isHongguoWebVid(known.vid) ? known.vid : ""),
        verified: true,
      });
      continue;
    }
    episodes.push({
      index,
      vid: HONGGUO_UNRESOLVED_VID,
      webVid: "",
      title: "",
      duration: 0,
      commentCount: null,
      imageUrl: "",
      verified: false,
    });
  }
  return episodes;
}

function getResponseStatus(response) {
  const status = response && (response.status != null ? response.status : response.statusCode);
  return status != null && Number.isFinite(Number(status)) ? Number(status) : null;
}

function utf8ByteLength(value) {
  if (value == null) return 0;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return 0;
  if (typeof TextEncoder === "function") return new TextEncoder().encode(text).length;
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

function getForwardWidgetHttp() {
  const api = typeof globalThis !== "undefined" && globalThis.Widget && globalThis.Widget.http;
  return api && typeof api === "object" ? api : null;
}

function describeSigningHeaders(headers) {
  const labels = [
    ["x-ss-stub", "stub"],
    ["X-Argus", "argus"],
    ["X-Gorgon", "gorgon"],
    ["X-Khronos", "khronos"],
    ["X-Ladon", "ladon"],
  ];
  return labels
    .filter(([name]) => Boolean(getHeader(headers, name)))
    .map(([, label]) => label)
    .join(",") || "none";
}

function isEmptyResponseData(data) {
  if (data == null || data === "") return true;
  return typeof data === "object" && Object.keys(data).length === 0;
}

function looksLikeTextPayload(value) {
  const text = String(value || "").trimStart();
  return text.startsWith("{") || text.startsWith("[");
}

function decodeWidgetPayloadBytes(bytes) {
  const text = utf8BytesToString(bytes);
  try {
    JSON.parse(text);
    return text;
  } catch { /* 可能是压缩数据，继续尝试解压 */ }
  try {
    const restored = utf8BytesToString(decompressBrotli(bytes));
    JSON.parse(restored);
    return restored;
  } catch { /* 不是 Brotli 压缩的 JSON 时保留 UTF-8 解码结果 */ }
  return text;
}

function decodeBase64WidgetResponse(response) {
  if (!response || typeof response.data !== "string" || !response.data) return response;
  if (looksLikeTextPayload(response.data)) return response;
  try {
    const bytes = base64ToBytes(response.data);
    if (!bytes.length) return response;
    return { ...response, data: decodeWidgetPayloadBytes(bytes) };
  } catch (error) {
    log("warn", `[Hongguo] base64 response decode failed: ${error.message}`);
    return response;
  }
}

function isFqnovelHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
    return host === "fqnovel.com" || host.endsWith(".fqnovel.com");
  } catch {
    return false;
  }
}

// 签名 API 超时预算：单主机 8s、单次 request() 跨主机总计 20s。
// 旧实现单主机 30s × 5 主机串行，线路不通时详情要等约 160s 才失败（2026-12-23 live 实测）。
const HONGGUO_API_HOST_TIMEOUT_MS = 8_000;
const HONGGUO_API_TOTAL_TIMEOUT_MS = 20_000;

async function hongguoTransportRequest(method, url, { headers = {}, body = null, timeout = HONGGUO_API_HOST_TIMEOUT_MS } = {}) {
  const widgetHttp = getForwardWidgetHttp();
  const canUseWidgetHttp = widgetHttp && (
    method === "GET" ? typeof widgetHttp.get === "function" : typeof widgetHttp.post === "function"
  );
  const transport = canUseWidgetHttp ? "widget-http" : "fetch";
  // Rex 的 URLSession 会自动带上 fqnovel.com 的系统 Cookie（尤其是 install_id），
  // 服务端遇到这类 Cookie 会返回 200 + 0 字节。显式空 Cookie 头可覆盖系统 Cookie 存储。
  const targetHeaders = canUseWidgetHttp
    ? {
        ...headers,
        "accept-encoding": "identity",
        ...(isFqnovelHost(url) ? { cookie: headers.cookie || "" } : {}),
      }
    : headers;
  const send = (targetHeaders, sendTimeout) => method === "GET"
    ? widgetHttp.get(url, { headers: targetHeaders, timeout: sendTimeout })
    : widgetHttp.post(url, body, { headers: targetHeaders, timeout: sendTimeout });
  let response;
  try {
    if (canUseWidgetHttp) {
      const startedAt = Date.now();
      response = await send(targetHeaders, timeout);
      if (isEmptyResponseData(response && response.data)) {
        // base64 重试与首发共享同一主机超时预算，不再叠加一轮完整 timeout
        const retryTimeout = Math.max(1, timeout - (Date.now() - startedAt));
        const rawResponse = method === "GET"
          ? await widgetHttp.get(url, { headers: targetHeaders, timeout: retryTimeout, base64Data: true })
          : await widgetHttp.post(url, body, { headers: targetHeaders, timeout: retryTimeout, base64Data: true });
        const decodedResponse = decodeBase64WidgetResponse(rawResponse);
        response = decodedResponse;
        if (!isEmptyResponseData(decodedResponse && decodedResponse.data)) {
          log("warn", `[Hongguo] transport=${transport} method=${method} recovered empty response via base64`);
        }
      }
    } else {
      response = method === "GET"
        ? await hongguoNodeHttp.get(url, { headers, timeout })
        : await hongguoNodeHttp.post(url, body, { headers, timeout });
    }
  } catch (error) {
    log("warn", `[Hongguo] transport=${transport} method=${method} error=${error && error.name || "Error"}`);
    // 标记网络层错误：request() 只对这类错误切换线路，业务/风控错误不换主机
    if (error && typeof error === "object") error.networkError = true;
    throw error;
  }
  const status = getResponseStatus(response);
  const bytes = utf8ByteLength(response && response.data);
  const encoding = getHeader(response && response.headers, "content-encoding") || "none";
  const contentLength = getHeader(response && response.headers, "content-length") || "none";
  const contentType = getHeader(response && response.headers, "content-type") || "none";
  log("info", `[Hongguo] transport=${transport} method=${method} status=${status == null ? "unknown" : status} bytes=${bytes} encoding=${encoding} length=${contentLength} type=${contentType} signing=${describeSigningHeaders(targetHeaders)}`);
  return response;
}

const COMMENT_SOURCE = 601;
const SERVER_CHANNEL = 1000;
const COMMENT_WINDOW_MS = 30_000;
const COMMENT_COUNT = 90;
const COMMENT_CONCURRENCY = 3;
// 详情接口单次约 2 秒，逐部串行会让一次搜索等待十几秒；小并发兼顾速度与风控
const DETAIL_CONCURRENCY = 3;
const COMMENT_WINDOW_CACHE_MAX = 2000;
const SERIES_DANMU_CACHE_MAX = 50;
// 弹幕请求的最小节流间隔（毫秒），随机抖动避免固定节律被平台识别
const COMMENT_THROTTLE_MS = 180;
const COMMENT_THROTTLE_JITTER_MS = 240;
const MAX_SEARCH_ITEMS = 20;
const IMAGE_SHRINK =
  "W3siaW1hZ2VfdHlwZSI6MywiaW1hZ2Vfd2lkdGgiOjkwMCwic2hyaW5rX3R5cGUiOjN9LHsiaW1h\n" +
  "Z2VfdHlwZSI6NCwiaW1hZ2Vfd2lkdGgiOjU0LCJzaHJpbmtfdHlwZSI6NH1d\n";

const SIGN_KEY = hexToBytes("ac1adaae95a7af94a5114ab3b3a97dd80050aa0a39314c40528caec95256c28c");
const ARGUS_HEADER = hexToBytes("3ccc");
const ARGUS_PREFIX = hexToBytes("a6e783ee7001100918");
const ARGUS_SUFFIX = hexToBytes("567b");
const ARGUS_XOR_WORD = hexToBytes("d04ffdff");
const LICENSE_ID = 1611921764;
const METASEC_APP_ID = 3019;
const SDK_VERSION = 135135744;
const COUNTER_VALUE = 1388734;
const SIMON_Z = word64(0x046d678b, 0x3dc94c3a);

function concatBytes(...parts) {
  const arrays = parts.map((part) => part instanceof Uint8Array ? part : new Uint8Array(part || []));
  const output = new Uint8Array(arrays.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of arrays) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function randomBytes(length) {
  const output = new Uint8Array(length);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(output);
    return output;
  }
  for (let i = 0; i < length; i++) output[i] = Math.floor(Math.random() * 256);
  return output;
}

function reverseBytes(bytes) {
  const output = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) output[i] = bytes[bytes.length - i - 1];
  return output;
}

function getHeader(headers, name) {
  const expected = String(name).toLowerCase();
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === expected && value != null) return String(value);
  }
  return "";
}

function getQueryString(url) {
  const text = String(url || "");
  const question = text.indexOf("?");
  if (question < 0) return "";
  const hash = text.indexOf("#", question);
  return text.slice(question + 1, hash < 0 ? undefined : hash);
}

function getQueryParam(url, name) {
  const expected = String(name);
  for (const pair of getQueryString(url).split("&")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    const key = separator < 0 ? pair : pair.slice(0, separator);
    if (decodeURIComponent(key) === expected) {
      return decodeURIComponent(separator < 0 ? "" : pair.slice(separator + 1));
    }
  }
  return null;
}

function encodeVarint(value) {
  let remaining = Number(value);
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new RangeError("protobuf varint must be a safe non-negative integer");
  const output = [];
  while (remaining >= 0x80) {
    output.push((remaining % 0x80) | 0x80);
    remaining = Math.floor(remaining / 0x80);
  }
  output.push(remaining);
  return new Uint8Array(output);
}

function pbVarint(field, value) {
  return concatBytes(encodeVarint(field * 8), encodeVarint(value));
}

function pbBytes(field, value) {
  const encoded = value instanceof Uint8Array ? value : stringToUtf8Bytes(String(value));
  return concatBytes(encodeVarint(field * 8 + 2), encodeVarint(encoded.length), encoded);
}

function word64(lo, hi) {
  return { lo: lo >>> 0, hi: hi >>> 0 };
}

function xor64(...values) {
  let lo = 0;
  let hi = 0;
  for (const value of values) {
    lo ^= value.lo;
    hi ^= value.hi;
  }
  return word64(lo, hi);
}

function and64(a, b) {
  return word64(a.lo & b.lo, a.hi & b.hi);
}

function not64(value) {
  return word64(~value.lo, ~value.hi);
}

function add64(a, b) {
  const lo = (a.lo + b.lo) >>> 0;
  return word64(lo, (a.hi + b.hi + (lo < a.lo ? 1 : 0)) >>> 0);
}

function rol64(value, count) {
  const shift = ((count % 64) + 64) % 64;
  if (shift === 0) return word64(value.lo, value.hi);
  if (shift < 32) {
    return word64(
      (value.lo << shift) | (value.hi >>> (32 - shift)),
      (value.hi << shift) | (value.lo >>> (32 - shift)),
    );
  }
  if (shift === 32) return word64(value.hi, value.lo);
  const rest = shift - 32;
  return word64(
    (value.hi << rest) | (value.lo >>> (32 - rest)),
    (value.lo << rest) | (value.hi >>> (32 - rest)),
  );
}

function ror64(value, count) {
  return rol64(value, 64 - (count % 64));
}

function readWord64LE(bytes, offset = 0) {
  const lo = (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
  const hi = (bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24)) >>> 0;
  return word64(lo, hi);
}

function writeWord64LE(output, offset, value) {
  for (let i = 0; i < 4; i++) {
    output[offset + i] = (value.lo >>> (i * 8)) & 0xff;
    output[offset + 4 + i] = (value.hi >>> (i * 8)) & 0xff;
  }
}

function simonZBit(index) {
  return word64(index < 32 ? (SIMON_Z.lo >>> index) & 1 : (SIMON_Z.hi >>> (index - 32)) & 1, 0);
}

function simonRoundKeys(key) {
  const words = Array.from({ length: 4 }, (_, index) => readWord64LE(key, index * 8));
  for (let index = 4; index < 72; index++) {
    let mixed = xor64(ror64(words[index - 1], 3), words[index - 3]);
    mixed = xor64(mixed, ror64(mixed, 1));
    words.push(xor64(not64(words[index - 4]), mixed, simonZBit((index - 4) % 62), word64(3, 0)));
  }
  return words;
}

function simonEncrypt(block, roundKeys) {
  let left = readWord64LE(block, 0);
  let right = readWord64LE(block, 8);
  for (const key of roundKeys) {
    const oldRight = right;
    const nonlinear = and64(rol64(right, 1), rol64(right, 8));
    right = xor64(left, nonlinear, rol64(right, 2), key);
    left = oldRight;
  }
  const output = new Uint8Array(16);
  writeWord64LE(output, 0, left);
  writeWord64LE(output, 8, right);
  return output;
}

function argusProtobuf(query, stub, timestamp, options) {
  const bodyInput = /^[0-9a-f]{32}$/i.test(stub) ? hexToBytes(stub) : new Uint8Array(16);
  const randomValue = options.argusRandom == null ? readWord32LE(randomBytes(4)) : options.argusRandom >>> 0;
  const signCount = options.argusSignCount == null ? 2 + (randomBytes(1)[0] % 49) * 2 : options.argusSignCount;
  const nested = concatBytes(
    pbVarint(1, signCount),
    pbVarint(2, COUNTER_VALUE),
    pbVarint(3, COUNTER_VALUE),
    pbVarint(4, COUNTER_VALUE),
  );
  return concatBytes(
    pbVarint(1, 0x20200929 * 2),
    pbVarint(2, 2),
    pbVarint(3, randomValue),
    pbBytes(4, METASEC_APP_ID),
    pbBytes(6, LICENSE_ID),
    // 注意：以下两个标识是旧版 metasec SDK 的内嵌值（7.4.9.32 的 libmetasec_ml 已是
    // v04.10.03.04，且签名头多了 Helios/Medusa/x-security-argus）。没有新版样本值时
    // 不要乱改——改错比落后更假；纯 JS 补齐新签名头不现实（native 混淆生成）。
    pbBytes(7, "6.8.1.32"),
    pbBytes(8, "v04.07.01-ml-android"),
    pbVarint(9, SDK_VERSION),
    pbBytes(10, new Uint8Array(8)),
    pbVarint(12, timestamp * 2),
    pbBytes(13, sm3Bytes(bodyInput).slice(0, 6)),
    pbBytes(14, sm3Bytes(stringToUtf8Bytes(query)).slice(0, 6)),
    pbBytes(15, nested),
    pbBytes(20, "none"),
    pbVarint(21, 738),
  );
}

function readWord32LE(bytes) {
  return (bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0;
}

export function createArgus(query, stub, timestamp, options = {}) {
  const protobuf = pkcs7Pad(argusProtobuf(query, stub, timestamp, options));
  const simonKey = sm3Bytes(concatBytes(SIGN_KEY, ARGUS_HEADER, ARGUS_SUFFIX, SIGN_KEY));
  const roundKeys = simonRoundKeys(simonKey);
  const encrypted = [];
  for (let offset = 0; offset < protobuf.length; offset += 16) {
    encrypted.push(simonEncrypt(protobuf.slice(offset, offset + 16), roundKeys));
  }

  const xorKey = concatBytes(ARGUS_XOR_WORD, ARGUS_XOR_WORD);
  const encoded = concatBytes(xorKey, ...encrypted);
  for (let index = 8; index < encoded.length; index++) encoded[index] ^= encoded[index % 8];
  const container = concatBytes(ARGUS_PREFIX, reverseBytes(encoded), ARGUS_SUFFIX);
  const key = hexToBytes(md5(SIGN_KEY.slice(0, 16)));
  const iv = hexToBytes(md5(SIGN_KEY.slice(16)));
  return bytesToBase64(concatBytes(ARGUS_HEADER, aesCbcEncrypt(container, key, iv)));
}

function ladonRoundKeys(randomPrefix, aid) {
  const asciiDigest = stringToUtf8Bytes(md5(concatBytes(randomPrefix, stringToUtf8Bytes(String(aid)))));
  const table = new Uint8Array(288);
  table.set(asciiDigest);
  const queue = Array.from({ length: 4 }, (_, index) => readWord64LE(table, index * 8));
  let left = queue.shift();
  let right = queue.shift();
  for (let index = 0; index < 0x22; index++) {
    const mixed = xor64(add64(ror64(right, 8), left), word64(index, 0));
    queue.push(mixed);
    left = xor64(mixed, ror64(left, 61));
    writeWord64LE(table, (index + 1) * 8, left);
    right = queue.shift();
  }
  return Array.from({ length: 0x22 }, (_, index) => readWord64LE(table, index * 8));
}

function ladonEncryptBlock(block, roundKeys) {
  let left = readWord64LE(block, 0);
  let right = readWord64LE(block, 8);
  for (const key of roundKeys) {
    right = xor64(key, add64(left, ror64(right, 8)));
    left = xor64(right, ror64(left, 61));
  }
  const output = new Uint8Array(16);
  writeWord64LE(output, 0, left);
  writeWord64LE(output, 8, right);
  return output;
}

export function createLadon(timestamp, aid, options = {}) {
  const randomPrefix = options.ladonRandom == null
    ? randomBytes(4)
    : new Uint8Array(options.ladonRandom);
  if (randomPrefix.length !== 4) throw new RangeError("ladonRandom must be four bytes");
  const data = stringToUtf8Bytes(`${timestamp}-${LICENSE_ID}-${METASEC_APP_ID}`);
  const paddedSize = Math.ceil(data.length / 16) * 16;
  const padded = new Uint8Array(paddedSize);
  padded.set(data);
  const padding = 16 - (data.length % 16);
  if (data.length + padding <= paddedSize) padded.fill(padding, data.length);
  const roundKeys = ladonRoundKeys(randomPrefix, aid);
  const ciphertext = [];
  for (let offset = 0; offset < padded.length; offset += 16) {
    ciphertext.push(ladonEncryptBlock(padded.slice(offset, offset + 16), roundKeys));
  }
  return bytesToBase64(concatBytes(randomPrefix, ...ciphertext));
}

function md5Prefix(value) {
  const bytes = value instanceof Uint8Array ? value : stringToUtf8Bytes(String(value));
  return hexToBytes(md5(bytes)).slice(0, 4);
}

export function buildGorgonSeed(url, { headers = {}, body = null, khronos } = {}) {
  if (!Number.isInteger(khronos) || khronos < 0 || khronos > 0xffffffff) {
    throw new RangeError("khronos must be an unsigned 32-bit integer");
  }
  const stub = getHeader(headers, "x-ss-stub").trim();
  let bodyPrefix = new Uint8Array(4);
  if (/^[0-9a-f]{32}$/i.test(stub)) bodyPrefix = hexToBytes(stub.slice(0, 8));
  else if (body != null) {
    const bodyBytes = body instanceof Uint8Array ? body : stringToUtf8Bytes(String(body));
    if (bodyBytes.length > 0) bodyPrefix = md5Prefix(bodyBytes);
  }
  const cookie = getHeader(headers, "cookie");
  const timestamp = new Uint8Array([
    (khronos >>> 24) & 0xff,
    (khronos >>> 16) & 0xff,
    (khronos >>> 8) & 0xff,
    khronos & 0xff,
  ]);
  return concatBytes(
    md5Prefix(getQueryString(url)),
    bodyPrefix,
    cookie ? md5Prefix(cookie) : new Uint8Array(4),
    new Uint8Array([0x00, 0x01, 0x07, 0x04]),
    timestamp,
  );
}

function reverseBits(value) {
  let result = ((value << 1) & 0xaa) | ((value >>> 1) & 0x55);
  result = ((result << 2) & 0xcc) | ((result >>> 2) & 0x33);
  return ((result << 4) | (result >>> 4)) & 0xff;
}

export function transformGorgonSeed(seed, { headerByte2, headerByte3, parameter = 0 } = {}) {
  const input = seed instanceof Uint8Array ? seed : new Uint8Array(seed || []);
  if (input.length !== 20) throw new TypeError("seed must contain 20 bytes");
  const key = new Uint8Array([0x4a, parameter & 0xff, 0x16, headerByte3, 0x47, 0x6c, parameter >>> 8, headerByte2]);
  const sbox = Uint8Array.from({ length: 256 }, (_, index) => index);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + sbox[i] + key[i & 7]) & 0xff;
    sbox[i] = sbox[j];
  }
  const payload = new Uint8Array(input);
  let i = 0;
  j = 0;
  for (let offset = 0; offset < payload.length; offset++) {
    i = (i + 1) & 0xff;
    j = (j + sbox[i]) & 0xff;
    sbox[i] = sbox[j];
    payload[offset] ^= sbox[(sbox[i] + sbox[j]) & 0xff];
  }
  const lengthMask = (~payload.length) & 0xff;
  for (let offset = 0; offset < payload.length; offset++) {
    const swappedNibbles = ((payload[offset] << 4) | (payload[offset] >>> 4)) & 0xff;
    payload[offset] = reverseBits(swappedNibbles ^ payload[(offset + 1) % payload.length]) ^ lengthMask;
  }
  return concatBytes(new Uint8Array([0x84, 0x04, headerByte2, headerByte3, parameter & 0xff, parameter >>> 8]), payload);
}

export function signHongguoRequest(url, options = {}) {
  const timestamp = options.timestamp == null
    ? (options.khronos == null ? Math.floor(Date.now() / 1000) : options.khronos)
    : options.timestamp;
  if (!Number.isInteger(timestamp) || timestamp < 0 || timestamp > 0xffffffff) {
    throw new RangeError("timestamp must be an unsigned 32-bit integer");
  }
  const aid = parseInt(getQueryParam(url, "aid"), 10);
  if (!Number.isSafeInteger(aid)) throw new TypeError("signed URL must contain a numeric aid parameter");
  const random = randomBytes(2);
  const headerByte2 = options.headerByte2 == null ? ((random[0] % 7) + 1) << 5 : options.headerByte2;
  const headerByte3 = options.headerByte3 == null ? 0xe0 | (random[1] & 0x0f) : options.headerByte3;
  const headers = options.headers || {};
  const seed = buildGorgonSeed(url, { headers, body: options.body, khronos: timestamp });
  return {
    "X-Argus": createArgus(getQueryString(url), getHeader(headers, "x-ss-stub").trim(), timestamp, options),
    "X-Gorgon": bytesToHex(transformGorgonSeed(seed, { headerByte2, headerByte3, parameter: options.parameter || 0 })),
    "X-Khronos": String(timestamp),
    "X-Ladon": createLadon(timestamp, aid, options),
  };
}

export function createHongguoEpisodeId(seriesId, vid, durationSeconds) {
  return `hongguo:v1:${encodeURIComponent(String(seriesId))}:${encodeURIComponent(String(vid))}:${Math.max(0, Math.trunc(Number(durationSeconds) || 0))}`;
}

export function createHongguoSeriesId(seriesId) {
  return `hongguo:series:v1:${encodeURIComponent(String(seriesId))}`;
}

export function parseHongguoSeriesId(value) {
  const rawValue = String(value || "").split("#", 1)[0];
  const match = rawValue.match(/^hongguo:series:v1:([^:]+)$/);
  if (!match) throw new Error("无效的红果全集 ID");
  return { seriesId: decodeURIComponent(match[1]) };
}

export function isHongguoSeriesId(value) {
  try {
    parseHongguoSeriesId(value);
    return true;
  } catch {
    return false;
  }
}

export function parseHongguoEpisodeId(value) {
  const rawValue = String(value || "").split("#", 1)[0];
  const match = rawValue.match(/^hongguo:v1:([^:]+):([^:]+):(\d+)$/);
  if (!match) throw new Error("无效的红果剧集 ID");
  return {
    seriesId: decodeURIComponent(match[1]),
    vid: decodeURIComponent(match[2]),
    duration: Number(match[3]),
  };
}

export function parseHongguoPlayerUrl(value) {
  const normalized = String(value || "")
    .trim()
    .replace(/@%?-?\d+(?:\.\d+)?$/, "");
  if (normalized.split("#", 1)[0].startsWith("hongguo:v1:")) {
    const info = parseHongguoEpisodeId(normalized);
    return { seriesId: info.seriesId, vid: info.vid };
  }
  const match = normalized.match(
    /^https?:\/\/(?:www\.)?hongguoduanju\.com(?::\d+)?\/player\/(\d+)\/(\d+)\/?(?:\?[^#]*)?(?:#.*)?$/i,
  );
  if (!match) throw new Error("无效的红果短剧播放链接");
  return { seriesId: match[1], vid: match[2] };
}

export function isHongguoPlayerUrl(value) {
  try {
    parseHongguoPlayerUrl(value);
    return true;
  } catch {
    return false;
  }
}

export function parseHongguoPlaybackHint(value) {
  const text = String(value || "").trim();
  const native = text.match(/^(?:hguo|hongguo):(\d{6,})(?:\|[^#]*)?$/i);
  if (native) return { seriesId: native[1] };
  try {
    const player = parseHongguoPlayerUrl(text);
    return { seriesId: player.seriesId, vid: player.vid };
  } catch {
    return null;
  }
}

function extractImageUrl(value) {
  if (typeof value === "string") {
    const url = value.trim();
    return url.startsWith("//") ? `https:${url}` : url;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const url = extractImageUrl(item);
      if (url) return url;
    }
    return "";
  }
  if (!value || typeof value !== "object") return "";
  for (const key of ["url", "main_url", "download_url", "url_list", "urlList", "urls"]) {
    const url = extractImageUrl(value[key]);
    if (url) return url;
  }
  return "";
}

function extractYearFromTimestamp(...values) {
  for (const value of values) {
    if (value == null || value === "") continue;
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
    const milliseconds = timestamp >= 1e12 ? timestamp : timestamp * 1000;
    const year = new Date(milliseconds).getUTCFullYear();
    if (year >= 1900 && year <= 2100) return year;
  }
  return null;
}

function parseSearchCell(cell) {
  const seriesId = cell && (cell.book_id || cell.search_result_id);
  if (!seriesId) return null;
  const detail = cell.video_detail || {};
  let videoData = cell.video_data;
  if (Array.isArray(videoData)) videoData = videoData[0] || {};
  if (!videoData || typeof videoData !== "object") videoData = {};
  const inner = videoData.video_detail || {};
  const albumInfo = videoData.album_info || inner.album_info || detail.album_info || {};
  if (isCollectionSearchEntry(cell, videoData, detail, inner, albumInfo)) return null;
  const episodeCount = detail.episode_cnt || videoData.episode_cnt || inner.episode_cnt || albumInfo.episode_cnt || 0;
  if (!episodeCount) return null;
  const highlighted = cell.search_high_light && cell.search_high_light.title && cell.search_high_light.title.text;
  const title = String(highlighted || detail.series_title || videoData.title || inner.series_title || albumInfo.title || "")
    .replace(/<[^>]+>/g, "")
    .trim();
  if (!title) return null;
  return {
    seriesId: String(seriesId),
    name: title,
    episodeCount: Number(episodeCount) || 0,
    score: videoData.score || inner.score || albumInfo.score || "",
    year: extractYearFromTimestamp(
      albumInfo.create_time,
      inner.create_time,
      videoData.create_time,
      detail.create_time,
      cell.create_time,
    ),
    imageUrl: extractImageUrl(
      inner.series_cover || videoData.cover || detail.series_cover || albumInfo.cover || cell.series_cover || cell.cover,
    ),
  };
}

const AGGREGATE_SEARCH_CELL_NAMES = new Set(["系列剧", "其他版本"]);

// 只有带内嵌数据且名称匹配的 cell 才是聚合卡片；其余 show_type=612 的 cell 仍按常规结果解析，
// 避免把普通搜索结果整体当成卡片丢掉
function isAggregateSearchCell(cell) {
  if (!cell || typeof cell !== "object" || Number(cell.show_type) !== 612) return false;
  if (!AGGREGATE_SEARCH_CELL_NAMES.has(String(cell.cell_name || "").trim())) return false;
  const lynxData = cell.lynx_data;
  if (typeof lynxData === "string") return lynxData.trim() !== "";
  return Boolean(lynxData && typeof lynxData === "object");
}

function parseAggregateSearchCells(cell) {
  try {
    if (!isAggregateSearchCell(cell)) return [];

    let lynxData = cell.lynx_data;
    if (typeof lynxData === "string") {
      const text = lynxData.trim();
      if (!text) return [];
      try { lynxData = JSON.parse(text); } catch { return []; }
    }
    if (!lynxData || typeof lynxData !== "object") return [];
    const cellDataList = Array.isArray(lynxData.cell_data) ? lynxData.cell_data : [];
    const results = [];
    for (const cellData of cellDataList) {
      if (!cellData || typeof cellData !== "object") continue;
      if (isCollectionSearchEntry(cellData)) continue;
      const rawVideoData = cellData.video_data;
      const videoDataList = Array.isArray(rawVideoData)
        ? rawVideoData
        : (rawVideoData && typeof rawVideoData === "object" ? [rawVideoData] : []);
      for (const videoData of videoDataList) {
        if (!videoData || typeof videoData !== "object") continue;
        const detail = videoData.video_detail && typeof videoData.video_detail === "object"
          ? videoData.video_detail
          : {};
        const albumInfo = videoData.album_info && typeof videoData.album_info === "object"
          ? videoData.album_info
          : (detail.album_info && typeof detail.album_info === "object" ? detail.album_info : {});
        if (isCollectionSearchEntry(videoData, detail, cellData, albumInfo)) continue;
        if (videoData.series_id == null || String(videoData.series_id).trim() === "") continue;
        const title = String(detail.series_title || videoData.title || "")
          .replace(/<[^>]+>/g, "")
          .trim();
        if (!title) continue;
        const episodeCount = Number(videoData.episode_cnt ?? detail.episode_cnt);
        if (!Number.isFinite(episodeCount) || episodeCount <= 0) continue;
        results.push({
          seriesId: String(videoData.series_id),
          name: title,
          episodeCount,
          score: videoData.score || detail.score || "",
          year: extractYearFromTimestamp(
            albumInfo.create_time,
            detail.create_time,
            videoData.create_time,
            cellData.create_time,
            cell.create_time,
          ),
          imageUrl: extractImageUrl(videoData.cover || detail.series_cover),
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}

function parseSearchCellItems(cell) {
  if (isAggregateSearchCell(cell)) return parseAggregateSearchCells(cell);
  const item = parseSearchCell(cell);
  return item ? [item] : [];
}

// App 搜索接口被风控拦成空响应时，联想接口仍可用：query_result_v2 的 keyword 即剧集 ID
function normalizeSuggestSearchItem(item) {
  if (!item || typeof item !== "object") return null;
  const videoData = item.video_data && typeof item.video_data === "object" ? item.video_data : {};
  const seriesId = String(item.keyword || videoData.series_id || "").trim();
  if (!/^\d{6,}$/.test(seriesId)) return null;
  if (isCollectionSearchEntry(item, videoData)) return null;
  const name = String(item.name || videoData.title || "").replace(/<[^>]+>/g, "").trim();
  if (!name) return null;
  return {
    seriesId,
    name,
    episodeCount: Number(videoData.episode_cnt) || 0,
    score: videoData.score || "",
    year: extractYearFromTimestamp(videoData.create_time),
    imageUrl: extractImageUrl(videoData.cover || videoData.horiz_cover),
  };
}

// 联想接口每次固定返回约 10 条且无翻页，系列剧的季会漏掉。
// 只有原标题去掉季号后仍等于搜索词的多季候选才算同系列，避免把外传、衍生剧当成缺季。
const MAX_SUGGEST_EXPANSION_QUERIES = 2;

function getSuggestSeasonSiblings(candidates, keyword) {
  const queryKey = normalizeTitleForMatch(keyword);
  if (!queryKey) return [];
  const seasonMarker = /(?:season|s|第)\s*[0-9一二三四五六七八九十百]+\s*(?:季|期|部(?!分))?/i;
  const siblingTitles = new Set();
  let seasonalCount = 0;
  for (const candidate of candidates) {
    const marker = candidate.name.match(seasonMarker);
    if (!marker) continue;
    const baseKey = normalizeTitleForMatch(candidate.name.replace(new RegExp(seasonMarker.source, "gi"), ""));
    if (baseKey !== queryKey) continue;
    seasonalCount++;
    // 保留冒号等分隔符样式：同名不同剧场版会用「剧名：第N季」与「剧名第N季」两套写法
    siblingTitles.add(candidate.name.slice(0, marker.index).replace(/\s+$/, ""));
  }
  if (seasonalCount < 2) return [];
  return [...siblingTitles]
    .filter((base) => normalizeTitleForMatch(base) === queryKey)
    .sort((left, right) => Number(left !== keyword) - Number(right !== keyword) || left.length - right.length)
    .slice(0, MAX_SUGGEST_EXPANSION_QUERIES)
    .map((base) => `${base}第`);
}

function appendSuggestItems(results, seen, payload) {
  const list = payload && payload.data && Array.isArray(payload.data.query_result_v2)
    ? payload.data.query_result_v2
    : [];
  let added = 0;
  for (const item of list) {
    if (results.length >= MAX_SEARCH_ITEMS) break;
    const candidate = normalizeSuggestSearchItem(item);
    if (!candidate || seen.has(candidate.seriesId)) continue;
    seen.add(candidate.seriesId);
    results.push(candidate);
    added++;
  }
  return added;
}

function parseDanmuResponse(payload) {
  const output = [];
  const data = payload && payload.data;
  for (const item of (data && data.data_list) || []) {
    const comment = item.comment || {};
    const common = comment.common || {};
    const content = common.content || {};
    const expand = comment.expand || {};
    const text = String(content.text || "").trim();
    const offsetMs = Number(expand.offset_time);
    if (!text || !Number.isFinite(offsetMs)) continue;
    output.push({
      commentId: String(comment.comment_id || ""),
      offsetMs: Math.max(0, Math.trunc(offsetMs)),
      text,
      diggCount: Math.max(0, Math.trunc(Number((comment.stat || {}).digg_count) || 0)),
    });
  }
  return output;
}

function dedupeDanmus(items) {
  const seen = new Map();
  for (const item of items) {
    const key = item.commentId ? `id:${item.commentId}` : `anonymous:${item.offsetMs}:${item.text}`;
    seen.set(key, item);
  }
  return [...seen.values()].sort((a, b) => a.offsetMs - b.offsetMs || a.commentId.localeCompare(b.commentId) || a.text.localeCompare(b.text));
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  let firstError = null;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await mapper(items[index], index);
      } catch (error) {
        if (!firstError) firstError = error;
      }
    }
  });
  await Promise.all(workers);
  if (firstError) throw firstError;
  return results;
}

function getFragmentNumber(value, name) {
  const hashIndex = String(value || "").indexOf("#");
  if (hashIndex < 0) return null;
  const expected = String(name);
  const fragment = String(value).slice(hashIndex + 1);
  for (const pair of fragment.split("&")) {
    const separator = pair.indexOf("=");
    const key = separator < 0 ? pair : pair.slice(0, separator);
    if (decodeURIComponent(key) !== expected) continue;
    const number = Number(decodeURIComponent(separator < 0 ? "" : pair.slice(separator + 1)));
    return Number.isFinite(number) ? number : null;
  }
  return null;
}

export { resetHongguoRiskControl };

export default class HongguoSource extends BaseSource {
  constructor() {
    super();
    this.preferredApiHost = CLIENT_CONFIG.apiHosts[0];
    this.searchCache = new Map(); // keyword -> { timestamp, results }，成功 5 分钟 / 空结果 60 秒
    this.nextRequestAt = 0;
    this.playerEpisodeResolutions = new Map();
    this.activeCommentRequests = 0;
    this.commentRequestWaiters = [];
    this.lastDanmu = [];
    this.durationCache = new Map();
    this.pendingEpisodeDanmu = new Map();
    this.commentWindowCache = new Map();
    this.pendingCommentWindows = new Map();
    this.pendingSeriesDanmu = new Map();
    this.seriesDanmuCache = new Map();
    this.episodeListCache = new Map();
  }

  buildUrl(path, extraQuery = {}, apiHost = this.preferredApiHost) {
    const identity = getHongguoIdentity();
    const query = {
      ...CLIENT_CONFIG.baseQuery,
      ...extraQuery,
      device_id: identity.deviceId,
      iid: identity.iid,
      cdid: identity.cdid,
      openudid: identity.openudid,
      _rticket: String(Date.now()),
    };
    return `https://${apiHost || CLIENT_CONFIG.apiHosts[0]}${path}?${buildQueryString(query)}`;
  }

  // 当前设备身份（单身份，被封时换新落盘）；preferredDeviceId 供日志/测试观察
  get preferredDeviceId() {
    return getHongguoIdentity().deviceId;
  }

  getApiHosts() {
    const preferred = this.preferredApiHost;
    if (!preferred || !CLIENT_CONFIG.apiHosts.includes(preferred)) return [...CLIENT_CONFIG.apiHosts];
    return [preferred, ...CLIENT_CONFIG.apiHosts.filter((host) => host !== preferred)];
  }

  parseApiResponse(response) {
    const statusCode = getResponseStatus(response);
    const status = statusCode == null ? "未知 HTTP 状态" : `HTTP ${statusCode}`;
    if (!response || !("data" in response)) throw new Error(`无效响应 (${status})`);
    if (Number.isFinite(statusCode) && (statusCode < 200 || statusCode >= 300)) {
      throw new Error(`接口返回 ${status}`);
    }
    if (typeof response.data !== "string") {
      if (!response.data || typeof response.data !== "object") {
        if (response.data == null || response.data === "") {
          throw createRotatableDeviceError(`接口返回空响应 (${status})`, "HongguoEmptyResponseError");
        }
        throw new Error(`无效响应 (${status})`);
      }
      return response.data;
    }

    const text = response.data.trim();
    if (!text) throw createRotatableDeviceError(`接口返回空响应 (${status})`, "HongguoEmptyResponseError");
    try {
      const result = JSON.parse(text);
      if (!result || typeof result !== "object") throw new Error("JSON 根节点不是对象");
      return result;
    } catch (error) {
      throw new Error(`接口返回无效 JSON (${status}): ${error.message}`);
    }
  }

  async throttle(baseMs = 600, jitterMs = 401) {
    const now = Date.now();
    const scheduled = Math.max(now, this.nextRequestAt);
    this.nextRequestAt = scheduled + baseMs + Math.floor(Math.random() * jitterMs);
    if (scheduled > now) await sleep(scheduled - now);
  }

  checkResponse(payload) {
    if (!payload || typeof payload !== "object") throw new Error("平台返回了无效响应");
    const code = payload.code;
    if (code == null || code === 0) return;
    const message = String(payload.message || payload.msg || "未知错误");
    const normalizedMessage = message.toLowerCase();
    const deviceRejected = Number(code) === 53 ||
      ["device_id", "device id", "设备id", "设备标识", "设备身份"].some((word) => normalizedMessage.includes(word));
    if (deviceRejected) {
      throw createRotatableDeviceError(`设备身份被拒绝 code=${code}: ${message}`, "HongguoDeviceRejectedError");
    }
    const authFailed = [401, 403, 8, 1001].includes(Number(code)) ||
      ["token", "login", "登录", "未登录", "expire"].some((word) => normalizedMessage.includes(word));
    if (authFailed) throw new Error(`鉴权失败 code=${code}: ${message}`);
    // 频控冷却指令：服务端以 JSON 返回 {"min_ban_time": 3, "max_ban_time": 5, "ban_rate": 0}
    let coolDownMs = 0;
    try {
      const detail = JSON.parse(message);
      if (detail && typeof detail === "object") {
        coolDownMs = Math.max(0, Number(detail.min_ban_time) || Number(detail.max_ban_time) || 0) * 1000;
      }
    } catch { /* message 不是 JSON 时忽略 */ }
    if (coolDownMs > 0) {
      const error = new Error(`风控冷却: 需暂停 ${Math.round(coolDownMs / 1000)}s (code=${code})`);
      error.coolDownMs = coolDownMs;
      return error;
    }
    throw new Error(`风控或平台异常 code=${code}: ${message}`);
  }

  async request(method, path, { body = null, extraQuery = {}, comment = false } = {}) {
    getHongguoIdentity();
    await deviceIdentityReady("hongguo");
    const isSearchPath = String(path || "").startsWith("/reading/bookapi/search/");
    // 跨主机总预算：注册、换身份重试都计入同一预算，避免串行叠加超时
    const deadline = Date.now() + HONGGUO_API_TOTAL_TIMEOUT_MS;
    let activeReadingIdentity = isSearchPath
      ? await ensureHongguoRegistered(deadline)
      : null;
    let activeReadingCookie = hongguoReadingCookie(activeReadingIdentity);
    const payload = body == null ? null : JSON.stringify(body);
    const failures = [];
    // 单身份：被封（空响应/设备拒绝）时换新身份落盘并重试一次，再失败就熔断，
    // 不再像旧实现那样 3 设备 × 6 主机 × 3 次在封禁期内持续敲门。
    // 主机切换只对网络层错误；业务/风控错误换主机无意义（冷却与主机无关）。
    let rotated = false;
    const hosts = isSearchPath
      ? ["api5-normal-sinfonlinec.fqnovel.com", ...this.getApiHosts().filter(host => host !== "api5-normal-sinfonlinec.fqnovel.com")]
      : this.getApiHosts();
    while (true) {
      let rotateAndRetry = false;
      for (const apiHost of hosts) {
        if (Date.now() >= deadline) break;
        try {
          const headers = {};
          for (const [key, value] of Object.entries(CLIENT_CONFIG.sessionHeaders)) {
            if (value) headers[key] = String(value);
          }
          headers["content-type"] = "application/json; charset=utf-8";
          if (comment) {
            headers["comment-source"] = String(COMMENT_SOURCE);
            headers["server-channel"] = String(SERVER_CHANNEL);
            headers["x-ss-stub"] = "";
          } else if (payload != null) {
            headers["x-ss-stub"] = md5(stringToUtf8Bytes(payload)).toUpperCase();
          }
          const releaseCommentSlot = comment ? await this.acquireCommentSlot() : null;
          let response;
          try {
            // 先节流再生成 URL/签名，避免排队等待让 _rticket 与 X-Khronos 滞后于真实发送时间
            if (comment) await this.throttle(COMMENT_THROTTLE_MS, COMMENT_THROTTLE_JITTER_MS);
            else await this.throttle();
            let url;
            if (isSearchPath) {
              const identity = getHongguoIdentity();
              const pairs = Object.entries({
                ...CLIENT_CONFIG.baseQuery,
                ...extraQuery,
                device_id: identity.deviceId,
                iid: identity.iid,
                cdid: identity.cdid,
                openudid: identity.openudid,
                os: "android",
                dpi: "460",
                resolution: "1080*2400",
                host_abi: "arm64-v8a",
              });
              const portable = signHongguoPortableRequest(
                path, pairs, Date.now(), identity.deviceId,
                CLIENT_CONFIG.baseQuery.version_name, method === "GET" ? null : payload
              );
              url = `https://${apiHost}${path}?${portable.query}`;
              Object.assign(headers, portable.headers);
              headers["x-ss-dp"] = "8662";
              if (activeReadingCookie) {
                headers.cookie = activeReadingCookie;
                headers["x-reading-request"] = hongguoReadingNonce();
                headers["x-vc-bdturing-sdk-version"] = "4.0.3.cn";
                headers.lc = activeReadingIdentity.lc || "cn-sh";
              }
            } else {
              url = this.buildUrl(path, extraQuery, apiHost);
              Object.assign(headers, signHongguoRequest(url, { headers }));
            }
            if (Date.now() >= deadline) break;
            response = await hongguoTransportRequest(method, url, {
              headers,
              body: method === "GET" ? null : payload,
              timeout: Math.max(1, Math.min(HONGGUO_API_HOST_TIMEOUT_MS, deadline - Date.now())),
            });
          } finally {
            if (releaseCommentSlot) releaseCommentSlot();
          }
          const result = this.parseApiResponse(response);
          const responseError = this.checkResponse(result);
          if (responseError) throw responseError;
          this.preferredApiHost = apiHost;
          hongguoCooldownLevel = 0;
          return result;
        } catch (error) {
          const message = error && error.message ? error.message : String(error);
          failures.push({ host: apiHost, message });
          if (error && error.coolDownMs) {
            // 服务端冷却指令：立即熔断，不重试、不换主机
            noteHongguoRiskControl(error.coolDownMs);
            throw error;
          }
          if (error && error.rotateDevice) {
            if (isSearchPath && Date.now() < hongguoRegisterCooldownUntil) {
              noteHongguoRiskControl();
              throw error;
            }
            if (!rotated) {
              rotated = true;
              rotateAndRetry = true;
              const oldId = maskHongguoDeviceId(getHongguoIdentity().deviceId);
              rotateDeviceIdentity("hongguo");
              await deviceIdentityReady("hongguo");
              if (isSearchPath) {
                activeReadingIdentity = await ensureHongguoRegistered(deadline);
                activeReadingCookie = hongguoReadingCookie(activeReadingIdentity);
              }
              log("warn", `[Hongguo] 设备身份 ${oldId} 不可用，已换新身份重试一次: ${message}`);
            } else {
              noteHongguoRiskControl();
              throw error;
            }
            break;
          }
          if (error && error.networkError) {
            log("warn", `[Hongguo] ${apiHost} 网络错误，切换线路: ${message}`);
            continue;
          }
          throw error;
        }
      }
      if (rotateAndRetry) continue;
      break;
    }
    if (failures.length === 0 && Date.now() >= deadline) {
      const timeoutError = new Error(`红果请求超时，总预算 ${HONGGUO_API_TOTAL_TIMEOUT_MS}ms 已用尽`);
      timeoutError.name = "HongguoTimeoutError";
      throw timeoutError;
    }
    const details = failures.map(({ host, message }) => `${host}: ${message}`).join(" | ");
    const requestError = new Error(`红果请求失败，${failures.length} 条线路均不可用: ${details}`);
    requestError.name = "HongguoHostError";
    requestError.failures = failures;
    throw requestError;
  }

  async search(keyword, hint = null) {
    // 带播放链接提示时直达详情，不走搜索缓存/熔断
    if (hint && /^\d{6,}$/.test(String(hint.seriesId || ""))) {
      return this.searchUncached(keyword, hint);
    }
    const cacheKey = String(keyword || "").trim();
    const cached = this.searchCache.get(cacheKey);
    const cacheTtlMs = cached && cached.results.length > 0 ? 5 * 60_000 : 60_000;
    if (cached && Date.now() - cached.timestamp < cacheTtlMs) return cached.results;
    if (Date.now() < hongguoCooldownUntil) {
      log("info", `[Hongguo] 风控熔断期内（剩余 ${Math.ceil((hongguoCooldownUntil - Date.now()) / 1000)}s），搜索直接返回${cached ? "过期缓存" : "空"}`);
      return cached ? cached.results : [];
    }
    const results = await this.searchUncached(keyword, hint);
    this.searchCache.set(cacheKey, { timestamp: Date.now(), results });
    return results;
  }

  async searchUncached(keyword, hint = null) {
    const hintedSeriesId = hint && /^\d{6,}$/.test(String(hint.seriesId || ""))
      ? String(hint.seriesId)
      : "";
    if (hintedSeriesId) {
      try {
        const details = await this.getEpisodes(hintedSeriesId);
        if (details && details.episodes.length) {
          log("info", `[Hongguo] 使用播放链接提示的剧集ID: ${hintedSeriesId}`);
          return [{
            seriesId: hintedSeriesId,
            name: String(keyword || "").trim(),
            episodeCount: details.totalCount || details.episodes.length,
            score: "",
            year: details.year,
            imageUrl: details.imageUrl,
          }];
        }
      } catch (error) {
        log("warn", `[Hongguo] 播放链接提示的剧集ID不可用: ${error.message}`);
      }
    }
    try {
      const results = [];
      const seen = new Set();
      let offset = 0;
      let passback = "";
      let searchId = "";
      try {
        // 翻页上限 4（MAX_SEARCH_ITEMS 本就封顶 20），减少风控面
        for (let page = 0; page < 4 && results.length < MAX_SEARCH_ITEMS; page++) {
          const params = {
            query: keyword,
            tab_name: "feed",
            tab_type: "11",
            search_source: "1",
            offset: String(offset),
            count: "20",
            use_correct: "true",
            user_is_login: "0",
            bookshelf_search_plan: "4",
          };
          if (passback) params.passback = passback;
          if (searchId) params.search_id = searchId;
          const payload = await this.request("GET", "/reading/bookapi/search/tab/v", { extraQuery: params });
          const tabs = payload.search_tabs || [];
          if (!tabs.length) break;
          const tab = tabs.find(item => String(item.tab_type) === "11") || tabs[0];
          const data = tab.data || [];
          for (const cell of data) {
            for (const item of parseSearchCellItems(cell)) {
              if (!item || seen.has(item.seriesId)) continue;
              seen.add(item.seriesId);
              results.push(item);
              if (results.length >= MAX_SEARCH_ITEMS) break;
            }
            if (results.length >= MAX_SEARCH_ITEMS) break;
          }
          offset = tab.next_offset == null ? offset : tab.next_offset;
          passback = tab.passback || passback;
          searchId = tab.search_id || searchId;
          if (!tab.has_more || !data.length) break;
        }
      } catch (error) {
        if (!results.length) throw error;
        log("warn", `[Hongguo] app search stopped after ${results.length} results: ${error.message}`);
      }
      if (results.length) {
        log("info", `[Hongguo] 搜索找到 ${results.length} 个结果`);
        return results;
      }
    } catch (error) { log("warn", `[Hongguo] app search unavailable: ${error.message}`); }
    try {
      // App 搜索接口返回空响应时联想接口通常仍可用，用剧集 ID 列表兜底，集数交给详情接口补全
      const results = [];
      const seen = new Set();
      const suggestQuery = (keyword) => ({
        q: keyword,
        bookshelf_search_plan: "4",
        bookstore_tab: "16",
        count: "0",
        need_personal_recommend: "1",
        need_preload: "true",
        search_source: "1",
        tab_name: "feed",
      });
      const payload = await this.request("GET", "/reading/bookapi/search/suggest/v", {
        extraQuery: suggestQuery(keyword),
      });
      appendSuggestItems(results, seen, payload);
      if (results.length) {
        // 联想接口单次只给约 10 条，多季短剧会漏季；确认是同系列后再用「剧名第」补查
        const extraQueries = getSuggestSeasonSiblings(results, keyword);
        const extraPayloads = await Promise.allSettled(extraQueries.map((query) => this.request(
          "GET", "/reading/bookapi/search/suggest/v", { extraQuery: suggestQuery(query) },
        )));
        for (const [index, extra] of extraPayloads.entries()) {
          if (extra.status === "rejected") {
            log("warn", `[Hongguo] 补查联想关键词失败 ${extraQueries[index]}: ${extra.reason && extra.reason.message}`);
            continue;
          }
          appendSuggestItems(results, seen, extra.value);
        }
        log("info", `[Hongguo] 联想搜索兜底找到 ${results.length} 个结果`);
        return results;
      }
    } catch (error) { log("warn", `[Hongguo] suggest search unavailable: ${error.message}`); }
    try {
      // 官网搜索接口已纳入风控，仅作为 App 搜索无结果时的兜底
      const results = [];
      const seen = new Set();
      for (let page = 1; page <= 3 && results.length < MAX_SEARCH_ITEMS; page++) {
        const url = `${WEB_ORIGIN}/api/search/result/?query=${encodeURIComponent(keyword)}&page=${page}`;
        const response = await httpGet(url, {
          headers: { ...WEB_BROWSER_HEADERS, accept: "application/json, text/plain, */*" },
          timeout: 30000,
        });
        const items = parseWebSearchApi(response.data);
        for (const item of items) {
          if (seen.has(item.seriesId)) continue;
          seen.add(item.seriesId);
          results.push(item);
          if (results.length >= MAX_SEARCH_ITEMS) break;
        }
        if (items.length === 0) break;
      }
      if (results.length) return results;
    } catch (error) { log("warn", `[Hongguo] web search unavailable: ${error.message}`); }
    try {
      // 进一步兜底：部分环境下搜索页仍以 SSR 形式内嵌 searchList
      const response = await httpGet(`${WEB_ORIGIN}/search/${encodeURIComponent(keyword)}`, {
        headers: {
          ...WEB_BROWSER_HEADERS,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        timeout: 30000,
      });
      const items = parseWebSearchResults(typeof response.data === "string" ? response.data : "")
        .map(normalizeWebSearchItem).filter(Boolean);
      if (items.length) return items.slice(0, MAX_SEARCH_ITEMS);
    } catch (error) { log("warn", `[Hongguo] web search SSR unavailable: ${error.message}`); }
    log("info", `[Hongguo] 搜索未找到结果: ${keyword}`);
    return [];
  }

  async getEpisodes(seriesId, fallbackEpisodeCount = 0) {
    const cacheKey = String(seriesId);
    const cached = this.episodeListCache.get(cacheKey);
    const cachedEpisodes = cached?.value?.episodes;
    const cacheAge = cached ? Date.now() - cached.timestamp : -1;
    if (Array.isArray(cachedEpisodes) && cachedEpisodes.length > 0
        && cached.value.resolvedCount === cachedEpisodes.length
        && cachedEpisodes.every(episode => isUsableHongguoVid(episode?.vid))
        && cacheAge >= 0 && cacheAge < 5 * 60_000 && cachedEpisodes.length >= fallbackEpisodeCount) {
      return cached.value;
    }
    this.episodeListCache.delete(cacheKey);

    const body = {
      biz_param: {
        detail_page_version: 0,
        disable_digg_stat: false,
        disable_video_relate_book: false,
        image_shrink_datas_str: IMAGE_SHRINK,
        need_all_video_definition: false,
        need_mp4_align: false,
        screen_width_px: "900",
        source: 7,
        use_os_player: false,
        use_server_dns: false,
      },
      series_id: String(seriesId),
    };

    const parseApiEpisodes = (payload) => {
      const responseData = payload && payload.data || {};
      const entry = responseData[String(seriesId)] || responseData;
      const videoData = entry && entry.video_data || {};
      const episodes = (videoData.video_list || []).map((item, position) => ({
        index: Number(item.vid_index) || position + 1,
        vid: String(item.vid || ""),
        title: String(item.episode_title || "").trim().slice(0, 30),
        duration: Math.max(0, Number(item.duration) || 0),
        commentCount: item.comment_count == null ? null : Math.max(0, Number(item.comment_count) || 0),
        imageUrl: extractImageUrl(item.episode_cover || item.cover),
        verified: Boolean(item.vid),
      })).filter((item) => item.vid).sort((a, b) => a.index - b.index);
      if (!episodes.length) return null;
      return {
        episodes,
        year: extractYearFromTimestamp(videoData.create_time),
        imageUrl: extractImageUrl(videoData.series_cover) ||
          (episodes.find((episode) => episode.imageUrl) || {}).imageUrl ||
          "",
        totalCount: Math.max(
          normalizeHongguoEpisodeCount(videoData.episode_cnt),
          normalizeHongguoEpisodeCount(videoData.series_episode_info?.episode_total_cnt),
          normalizeHongguoEpisodeCount(videoData.series_episode_info?.episode_cnt),
          episodes.length,
        ),
      };
    };

    let ssrDetail = null;
    let ssrEpisodes = [];
    let ssrMeta = { totalCount: 0, accessibleCount: 0 };
    try {
      const response = await httpGet(`${WEB_ORIGIN}/detail?series_id=${encodeURIComponent(seriesId)}`, { headers: { accept: "text/html" }, timeout: 30000 });
      ssrDetail = parseWebSeriesDetail(typeof response.data === "string" ? response.data : "");
      ssrMeta = extractHongguoDetailMeta(ssrDetail, fallbackEpisodeCount);
      if (ssrDetail && Array.isArray(ssrDetail.vid_list)) {
        ssrEpisodes = ssrDetail.vid_list.map((item, index) => normalizeHongguoWebEpisode(item, index + 1)).filter(Boolean);
      }
    } catch (error) { log("warn", `[Hongguo] web detail unavailable: ${error.message}`); }

    let apiResult = null;
    try {
      apiResult = parseApiEpisodes(await this.request("POST", "/novel/player/multi_video_detail/v1/", { body }));
      if (!apiResult) log("warn", `[Hongguo] API detail returned no episodes for series ${seriesId}`);
    } catch (error) {
      log("warn", `[Hongguo] API detail unavailable: ${error.message}`);
    }

    const totalCount = Math.max(
      ssrMeta.totalCount,
      apiResult && apiResult.totalCount || 0,
      fallbackEpisodeCount,
      ssrEpisodes.length,
      apiResult && apiResult.episodes.length || 0,
    );
    const episodes = mergeHongguoEpisodes({
      totalCount,
      apiEpisodes: apiResult && apiResult.episodes || [],
      ssrEpisodes,
    });
    const resolvedCount = episodes.filter((episode) => episode.vid !== HONGGUO_UNRESOLVED_VID).length;
    const source = !resolvedCount
      ? "placeholder"
      : apiResult
        ? (resolvedCount === episodes.length ? "api" : "merged")
        : "ssr";
    log("info", `[Hongguo] detail series=${seriesId} episodeCount=${episodes.length} accessibleCount=${ssrMeta.accessibleCount} resolvedCount=${resolvedCount} source=${source}`);
    const result = {
      episodes,
      year: Number.isInteger(apiResult && apiResult.year)
        ? apiResult.year
        : extractYearFromTimestamp(ssrDetail && ssrDetail.create_time),
      imageUrl: (apiResult && apiResult.imageUrl) || extractImageUrl(ssrDetail && ssrDetail.series_cover) || "",
      totalCount: episodes.length,
      resolvedCount,
      source,
    };
    if (episodes.length > 0 && resolvedCount === episodes.length) {
      this.episodeListCache.set(cacheKey, { value: result, timestamp: Date.now() });
    } else {
      this.episodeListCache.delete(cacheKey);
    }
    while (this.episodeListCache.size > SERIES_DANMU_CACHE_MAX) {
      this.episodeListCache.delete(this.episodeListCache.keys().next().value);
    }
    return result;
  }

  async resolveEpisodeInfo(value) {
    let raw = typeof value === "object" && value !== null
      ? String(value.url || value.id || value.value || "")
      : String(value || "");
    raw = raw.trim();
    const embedded = raw.match(/hongguo:v1:[^\s#]+:[^\s#]+:\d+/);
    if (embedded) {
      try { return parseHongguoEpisodeId(embedded[0]); } catch { /* continue */ }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      if (raw.split("#", 1)[0].startsWith("hongguo:v1:")) return parseHongguoEpisodeId(raw);
      try {
        const decoded = decodeURIComponent(raw);
        if (decoded === raw) break;
        raw = decoded;
      } catch { break; }
    }

    const player = parseHongguoPlayerUrl(raw);
    const cacheKey = `${player.seriesId}:${player.vid}`;
    let resolution = this.playerEpisodeResolutions.get(cacheKey);
    if (!resolution) {
      resolution = (async () => {
        const details = await this.getEpisodes(player.seriesId);
        const episode = details.episodes.find((item) => item.vid === player.vid);
        if (!episode) {
          throw new Error(`播放链接中的 vid ${player.vid} 不属于剧集 ${player.seriesId}`);
        }
        return {
          seriesId: player.seriesId,
          vid: player.vid,
          duration: episode.duration,
        };
      })();
      this.playerEpisodeResolutions.set(cacheKey, resolution);
    }

    try {
      return await resolution;
    } catch (error) {
      if (this.playerEpisodeResolutions.get(cacheKey) === resolution) {
        this.playerEpisodeResolutions.delete(cacheKey);
      }
      throw error;
    }
  }

  createCommentSlotRelease() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.commentRequestWaiters.shift();
      if (next) {
        next(this.createCommentSlotRelease());
      } else {
        this.activeCommentRequests--;
      }
    };
  }

  async acquireCommentSlot() {
    if (this.activeCommentRequests < COMMENT_CONCURRENCY) {
      this.activeCommentRequests++;
      return this.createCommentSlotRelease();
    }
    return new Promise((resolve) => this.commentRequestWaiters.push(resolve));
  }

  resolveSeriesId(value) {
    if (isHongguoSeriesId(value)) return parseHongguoSeriesId(value).seriesId;
    if (String(value || "").split("#", 1)[0].startsWith("hongguo:v1:")) {
      return parseHongguoEpisodeId(value).seriesId;
    }
    return parseHongguoPlayerUrl(value).seriesId;
  }

  shouldMergeAllEpisodes(value) {
    return isHongguoSeriesId(value) || Boolean(globals.hongguoMergeAllEpisodes);
  }

  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    if (!Array.isArray(sourceAnimes)) return [];
    const transformed = [];
    const filtered = sourceAnimes.filter((item) => titleMatches(item.name, queryTitle, querySeason));
    // 详情并发获取，任一部失败仍按原语义整体失败；卡片组装保持原始候选顺序
    const detailsList = await mapWithConcurrency(filtered, DETAIL_CONCURRENCY,
      (anime) => this.getEpisodes(anime.seriesId, anime.episodeCount));
    for (const [index, anime] of filtered.entries()) {
      const details = detailsList[index];
      const episodes = details.episodes;
      const links = globals.hongguoMergeAllEpisodes && episodes.length
        ? [{
            name: `全集（共${episodes.length}集）`,
            url: createHongguoSeriesId(anime.seriesId),
            title: `【hongguo】 全集（共${episodes.length}集）`,
          }]
        : episodes.map((episode) => {
            const unresolved = episode.vid === HONGGUO_UNRESOLVED_VID;
            const episodeTitle = `第${episode.index}集${episode.title ? ` ${episode.title}` : ""}${unresolved ? "（视频ID待解析）" : ""}`;
            return {
              name: episodeTitle,
              url: createHongguoEpisodeId(anime.seriesId, episode.vid, episode.duration),
              title: `【hongguo】 ${episodeTitle}`,
            };
          });
      if (!links.length) continue;
      const year = Number.isInteger(anime.year)
        ? anime.year
        : (Number.isInteger(details.year) ? details.year : null);
      const item = {
        animeId: convertToAsciiSum(anime.seriesId),
        bangumiId: String(anime.seriesId),
        animeTitle: `${anime.name}${year ? `(${year})` : ""}【短剧】from hongguo`,
        type: "短剧",
        typeDescription: "短剧",
        imageUrl: anime.imageUrl || details.imageUrl || "",
        startDate: generateValidStartDate(year),
        episodeCount: episodes.length,
        rating: Number(anime.score) || 0,
        isFavorited: true,
        source: "hongguo",
      };
      transformed.push(item);
      addAnime({ ...item, links }, detailStore);
      if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
    }
    this.sortAndPushAnimesByYear(transformed, curAnimes);
    return transformed;
  }

  buildCommentBody(info, startMs, cursor) {
    return {
      comment_source: COMMENT_SOURCE,
      server_channel: SERVER_CHANNEL,
      group_id: info.vid,
      group_type: 30,
      comment_type: 20,
      sort: 1,
      business_param: {
        book_id: info.seriesId,
        start_offset_time: Math.max(0, Math.trunc(startMs)),
        playlet_item_duration: Math.max(0, Math.trunc(info.duration * 1000)),
        need_danmaku_guide_type: [1, 3, 4, 2],
      },
      count: COMMENT_COUNT,
      cursor: String(cursor || ""),
      aid: Number(CLIENT_CONFIG.baseQuery.aid),
      compliance_status: 0,
    };
  }

  async fetchWebCommentWindow(info, startMs) {
    const itemId = info.webVid || (isHongguoWebVid(info.vid) ? info.vid : "");
    if (!itemId) throw new TypeError("网页弹幕缺少 v1 播放令牌");
    const windowStartMs = Math.max(0, Math.trunc(Number(startMs) || 0));
    const durationMs = Math.max(0, Number(info.duration) || 0) * 1000;
    const windowEndMs = durationMs > windowStartMs
      ? Math.min(windowStartMs + 60_000, durationMs)
      : windowStartMs + 60_000;
    const durationSeconds = Math.max(1, Math.ceil((durationMs || windowEndMs) / 1000));
    const query = [
      `series_id=${encodeURIComponent(String(info.seriesId))}`,
      `item_id=${encodeURIComponent(itemId)}`,
      `start_time=${Math.floor(windowStartMs / 1000)}`,
      `end_time=${Math.ceil(windowEndMs / 1000)}`,
      `video_duration=${durationSeconds}`,
      "count=50",
      "offset=0",
    ].join("&");
    const url = `${WEB_ORIGIN}/api/pc/danmaku?${query}`;
    // 网页弹幕接口已纳入风控：与签名弹幕共用并发槽 + 节流，不再裸奔直连
    const releaseCommentSlot = await this.acquireCommentSlot();
    let response;
    try {
      await this.throttle(COMMENT_THROTTLE_MS, COMMENT_THROTTLE_JITTER_MS);
      response = await hongguoTransportRequest("GET", url, {
        headers: { ...WEB_BROWSER_HEADERS, accept: "application/json, text/plain, */*" },
        timeout: 30000,
      });
    } finally {
      releaseCommentSlot();
    }
    let payload = response && response.data;
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload); } catch { payload = null; }
    }
    const status = getResponseStatus(response);
    if (status != null && (status < 200 || status >= 300)) throw new Error(`网页弹幕接口返回 HTTP ${status}`);
    if (!payload || typeof payload !== "object") throw new Error("网页弹幕接口返回空响应");
    if (payload.isSuccess === false) throw new Error(payload.message || "网页弹幕接口请求失败");
    const data = payload.data && typeof payload.data === "object" ? payload.data : {};
    let comments = null;
    try {
      const parsed = await importSourceDanAny('dan_any.adapter.hongguo-json', payload, {
        extractLikes: true,
        rawRecordMapper: ({ record, positionMs, text, like }) => ({
          commentId: String(record.id || ""),
          offsetMs: Math.max(0, positionMs),
          text: text.trim(),
          diggCount: like ?? 0,
        }),
        postProcess: items => items.filter((comment) => comment.text && comment.offsetMs >= windowStartMs && comment.offsetMs < windowEndMs),
      });
      if (parsed !== null) {
        comments = parsed;
      }
    } catch (error) {
      log("warn", `[Hongguo] dan-any hongguo-json 网页弹幕解析失败，回退内置解析: ${error?.message || error}`);
    }
    if (comments === null) {
      const items = Array.isArray(data.items) ? data.items : [];
      comments = items.map((item) => {
        const offsetMs = Number(item && item.offset_time_ms);
        return {
          commentId: String(item && item.id || ""),
          offsetMs: Number.isFinite(offsetMs)
            ? Math.max(0, offsetMs)
            : Math.max(0, Number(item && item.offset_time || 0) * 1000),
          text: String(item && item.content || "").trim(),
          diggCount: Math.max(0, Number(item && item.digg_count) || 0),
        };
      }).filter((comment) => comment.text && comment.offsetMs >= windowStartMs && comment.offsetMs < windowEndMs);
    }
    let nextStart = Number(data.next_query_time_ms);
    if (!Number.isFinite(nextStart) || nextStart <= windowStartMs) nextStart = windowEndMs;
    return {
      comments,
      nextStart,
      cursor: String(data.next_offset == null ? 0 : data.next_offset),
      offset: Number(data.next_offset) || 0,
      hasMore: Boolean(data.has_more),
    };
  }

  async fetchCommentWindow(info, startMs, cursor = "") {
    const webVid = info.webVid || (isHongguoWebVid(info.vid) ? info.vid : "");
    const cacheKey = `${info.seriesId}:${webVid || info.vid}:${webVid ? "web" : "signed"}:${Math.max(0, Math.trunc(startMs))}:${String(cursor || "")}`;
    const cached = this.commentWindowCache.get(cacheKey);
    if (cached) {
      this.commentWindowCache.delete(cacheKey);
      this.commentWindowCache.set(cacheKey, cached);
      return cached;
    }
    const pending = this.pendingCommentWindows.get(cacheKey);
    if (pending) return pending;

    const task = (async () => {
      if (webVid) return await this.fetchWebCommentWindow({ ...info, vid: webVid, webVid }, startMs);
      const path = `/novel/commentapi/comment/list/${encodeURIComponent(info.vid)}/v1/`;
      const payload = await this.request("POST", path, {
        body: this.buildCommentBody(info, startMs, cursor),
        comment: true,
      });
      const data = payload.data || {};
      const listInfo = data.common_list_info || {};
      const extra = data.extra || {};
      let nextStart = Number(extra.next_query_danmaku_list_time);
      if (!Number.isFinite(nextStart)) nextStart = startMs + COMMENT_WINDOW_MS;
      if (nextStart <= startMs) nextStart = startMs + COMMENT_WINDOW_MS;
      let parsedComments = null;
      try {
        parsedComments = await importSourceDanAny('dan_any.adapter.hongguo-json', payload, {
          extractLikes: true,
          rawRecordMapper: ({ record, positionMs, text, like }) => ({
            commentId: String(record.id || ""),
            offsetMs: Math.max(0, positionMs),
            text: text.trim(),
            diggCount: like ?? 0,
          }),
        });
      } catch (error) {
        log("warn", `[Hongguo] dan-any hongguo-json 签名弹幕解析失败，回退内置解析: ${error?.message || error}`);
      }
      const result = {
        comments: parsedComments ?? parseDanmuResponse(payload),
        nextStart,
        cursor: String(listInfo.cursor || ""),
        hasMore: Boolean(listInfo.has_more),
      };
      if (!shouldSkipSourceCacheForDualUpgrade()) {
        this.commentWindowCache.set(cacheKey, result);
        while (this.commentWindowCache.size > COMMENT_WINDOW_CACHE_MAX) {
          this.commentWindowCache.delete(this.commentWindowCache.keys().next().value);
        }
      }
      return result;
    })().finally(() => {
      this.pendingCommentWindows.delete(cacheKey);
    });
    this.pendingCommentWindows.set(cacheKey, task);
    return task;
  }

  async getDanmuForEpisode(info) {
    const webVid = info.webVid || (isHongguoWebVid(info.vid) ? info.vid : "");
    const numericVid = /^\d{10,}$/.test(String(info.vid || "")) ? String(info.vid) : "";
    if (webVid) {
      try {
        const comments = await this.collectDanmuForEpisode({ ...info, vid: webVid, webVid });
        if (comments.length || !numericVid) return comments;
        log("warn", `[Hongguo] 网页弹幕无结果，回退签名接口 vid=${numericVid.slice(0, 8)}…`);
      } catch (error) {
        if (!numericVid) throw error;
        log("warn", `[Hongguo] 网页弹幕失败，回退签名接口: ${error.message}`);
      }
    }
    return await this.collectDanmuForEpisode({ ...info, vid: numericVid || info.vid, webVid: "" });
  }

  async collectDanmuForEpisode(info) {
    const durationMs = info.duration * 1000;
    const comments = [];
    const seenMarkers = new Set();
    let startMs = 0;
    let cursor = "";
    const maxRequests = Math.max(1, Math.ceil(durationMs / COMMENT_WINDOW_MS) + 5);
    for (let requestIndex = 0; requestIndex < maxRequests; requestIndex++) {
      const marker = `${startMs}:${cursor}`;
      if (seenMarkers.has(marker)) break;
      seenMarkers.add(marker);
      const page = await this.fetchCommentWindow(info, startMs, cursor);
      comments.push(...page.comments);
      if (durationMs && page.nextStart >= durationMs) break;
      if (!page.hasMore && !durationMs) break;
      startMs = page.nextStart;
      cursor = page.cursor;
    }
    return comments;
  }

  async getSeriesDanmu(seriesId) {
    const normalizedSeriesId = String(seriesId);
    const cached = this.seriesDanmuCache.get(normalizedSeriesId);
    const cacheTtlMs = Math.max(1, Number(globals.commentCacheMinutes) || 3) * 60_000;
    if (cached && Date.now() - cached.timestamp <= cacheTtlMs) {
      this.seriesDanmuCache.delete(normalizedSeriesId);
      this.seriesDanmuCache.set(normalizedSeriesId, cached);
      log("info", `[Hongguo] 使用全集弹幕缓存: ${normalizedSeriesId} (${cached.comments.length} 条)`);
      return cached.comments;
    }
    if (cached) this.seriesDanmuCache.delete(normalizedSeriesId);
    const pending = this.pendingSeriesDanmu.get(normalizedSeriesId);
    if (pending) {
      log("info", `[Hongguo] 复用进行中的全集弹幕请求: ${normalizedSeriesId}`);
      return pending;
    }

    const task = (async () => {
      const details = await this.getEpisodes(normalizedSeriesId);
      let cumulativeMs = 0;
      const episodeTasks = details.episodes.map((episode) => {
        const episodeTask = { episode, offsetMs: cumulativeMs };
        cumulativeMs += Math.max(0, Number(episode.duration) || 0) * 1000;
        return episodeTask;
      });
      let completed = 0;
      const groupedResults = await mapWithConcurrency(episodeTasks, COMMENT_CONCURRENCY, async ({ episode, offsetMs }) => {
        if (episode.vid === HONGGUO_UNRESOLVED_VID) {
          completed++;
          log("warn", `[Hongguo] 全集第${episode.index || "?"}集缺少视频ID，已跳过`);
          return { comments: [], error: null, skipped: true };
        }
        if (episode.commentCount === 0) {
          completed++;
          log("info", `[Hongguo] 全集弹幕进度 ${completed}/${episodeTasks.length}: 第${episode.index || completed}集明确无弹幕，已跳过`);
          return { comments: [], error: null, skipped: true };
        }
        try {
          const episodeComments = await this.getDanmuForEpisode({
            seriesId: normalizedSeriesId,
            vid: episode.vid,
            duration: episode.duration,
          });
          return {
            comments: episodeComments.map((comment) => ({
              ...comment,
              offsetMs: comment.offsetMs + offsetMs,
            })),
            error: null,
            skipped: false,
          };
        } catch (error) {
          log("warn", `[Hongguo] 全集第${episode.index || "?"}集弹幕抓取失败，继续其余剧集: ${error.message}`);
          return { comments: [], error, skipped: false };
        } finally {
          completed++;
          if (completed === episodeTasks.length || completed % 10 === 0) {
            log("info", `[Hongguo] 全集弹幕进度 ${completed}/${episodeTasks.length}`);
          }
        }
      });
      const attempted = groupedResults.filter((result) => !result.skipped);
      const failed = attempted.filter((result) => result.error);
      if (attempted.length > 0 && failed.length === attempted.length) throw failed[0].error;
      if (failed.length > 0) {
        log("warn", `[Hongguo] 全集弹幕部分完成: ${failed.length}/${attempted.length} 集抓取失败`);
      }
      const comments = dedupeDanmus(groupedResults.flatMap((result) => result.comments));
      if (!shouldSkipSourceCacheForDualUpgrade()) {
        this.seriesDanmuCache.set(normalizedSeriesId, { comments, timestamp: Date.now() });
        while (this.seriesDanmuCache.size > SERIES_DANMU_CACHE_MAX) {
          this.seriesDanmuCache.delete(this.seriesDanmuCache.keys().next().value);
        }
      }
      return comments;
    })().finally(() => {
      this.pendingSeriesDanmu.delete(normalizedSeriesId);
    });
    this.pendingSeriesDanmu.set(normalizedSeriesId, task);
    return task;
  }

  async getEpisodeDanmu(id) {
    try {
      if (this.shouldMergeAllEpisodes(id)) {
        return await this.getSeriesDanmu(this.resolveSeriesId(id));
      }
      const info = await this.resolveEpisodeInfo(id);
      if (info.vid === HONGGUO_UNRESOLVED_VID) {
        throw new HongguoEpisodeUnresolved("红果选集仅返回集数，视频ID未解析（接口可能被宿主网络拦截）", {
          seriesId: info.seriesId,
          episodeIndex: info.index || null,
        });
      }
      const cacheKey = `${info.seriesId}:${info.vid}`;
      // in-flight 去重：同一集并发请求只抓取一次，避免重复命中接口加重风控
      const pending = this.pendingEpisodeDanmu.get(cacheKey);
      if (pending) {
        log("info", `[Hongguo] 复用进行中的整段弹幕请求: ${cacheKey}`);
        return pending;
      }
      const task = (async () => {
        const comments = dedupeDanmus(await this.getDanmuForEpisode(info));
        if (!info.duration && comments.length) {
          const maxOffset = Math.max(...comments.map((item) => Number(item.offsetMs) || 0));
          if (maxOffset > 0) this.durationCache.set(cacheKey, Math.ceil(maxOffset / 1000) + 30);
        }
        this.lastDanmu = comments;
        return comments;
      })().catch((error) => {
        // 仅网络/风控等抓取阶段失败才允许回退 lastDanmu
        const fetchError = new Error(`弹幕抓取失败: ${error.message}`);
        fetchError.danmuFetchFailed = true;
        throw fetchError;
      }).finally(() => {
        this.pendingEpisodeDanmu.delete(cacheKey);
      });
      this.pendingEpisodeDanmu.set(cacheKey, task);
      return task;
    } catch (error) {
      log("error", `[Hongguo] 获取弹幕失败(${String(id).slice(0, 80)}): ${error.message}`);
      if (error instanceof HongguoEpisodeUnresolved) throw error;
      // 链接/ID 解析失败等不应回退旧数据，避免误报并重复输出；仅抓取失败时回退最近一次成功结果
      if (error.danmuFetchFailed && this.lastDanmu && this.lastDanmu.length) return this.lastDanmu;
      return [];
    }
  }

  async getEpisodeDanmuSegments(id) {
    try {
      if (this.shouldMergeAllEpisodes(id)) {
        return await this.getSeriesDanmuSegments(this.resolveSeriesId(id));
      }
      const info = await this.resolveEpisodeInfo(id);
      if (info.vid === HONGGUO_UNRESOLVED_VID) {
        throw new HongguoEpisodeUnresolved("红果选集仅返回集数，视频ID未解析（接口可能被宿主网络拦截）", {
          seriesId: info.seriesId,
          episodeIndex: info.index || null,
        });
      }
      const episodeId = createHongguoEpisodeId(info.seriesId, info.vid, info.duration);
      const segmentList = [];
      // 详情页偶尔没有对应播放器页（通常是后续集），用 10 分钟窗口覆盖短剧常见时长；
      // 弹幕接口会在无更多数据时提前停止，不会实际请求完整 10 分钟。
      let effectiveDuration = info.duration > 0 ? info.duration : this.durationCache.get(`${info.seriesId}:${info.vid}`) || 0;
      if (!effectiveDuration) {
        const comments = await this.getDanmuForEpisode(info);
        const maxOffset = comments.reduce((max, item) => Math.max(max, Number(item.offsetMs) || 0), 0);
        effectiveDuration = maxOffset > 0 ? Math.ceil(maxOffset / 1000) + 30 : 600;
        this.durationCache.set(`${info.seriesId}:${info.vid}`, effectiveDuration);
      }
      for (let start = 0; start < effectiveDuration; start += COMMENT_WINDOW_MS / 1000) {
        segmentList.push({
          type: "hongguo",
          segment_start: start,
          segment_end: Math.min(start + COMMENT_WINDOW_MS / 1000, effectiveDuration),
          url: `${episodeId}#segment=${start}`,
        });
      }
      return new SegmentListResponse({ type: "hongguo", segmentList, duration: effectiveDuration });
    } catch (error) {
      log("error", `[Hongguo] 创建弹幕分段失败: ${error.message}`);
      if (error instanceof HongguoEpisodeUnresolved) throw error;
      return new SegmentListResponse({ type: "hongguo", segmentList: [] });
    }
  }

  async getSeriesDanmuSegments(seriesId) {
    const details = await this.getEpisodes(seriesId);
    const segmentList = [];
    let cumulativeSeconds = 0;
    for (const episode of details.episodes) {
      const unresolved = episode.vid === HONGGUO_UNRESOLVED_VID;
      const duration = unresolved ? 0 : Math.max(0, Number(episode.duration) || 600);
      if (unresolved) {
        log("warn", `[Hongguo] 第${episode.index || "?"}集缺少视频ID，跳过分段创建`);
        continue;
      }
      if (episode.commentCount !== 0) {
        const episodeId = createHongguoEpisodeId(seriesId, episode.vid, duration);
        for (let start = 0; start < duration; start += COMMENT_WINDOW_MS / 1000) {
          const end = Math.min(start + COMMENT_WINDOW_MS / 1000, duration);
          segmentList.push({
            type: "hongguo",
            segment_start: cumulativeSeconds + start,
            segment_end: cumulativeSeconds + end,
            url: `${episodeId}#segment=${start}&offset=${cumulativeSeconds}`,
          });
        }
      }
      cumulativeSeconds += duration;
    }
    return new SegmentListResponse({ type: "hongguo", segmentList, duration: cumulativeSeconds });
  }

  async getEpisodeSegmentDanmu(segment) {
    try {
      const segmentUrl = typeof segment === "string" ? segment : segment.url;
      const info = await this.resolveEpisodeInfo(segmentUrl);
      const globalOffsetSeconds = Math.max(0, getFragmentNumber(segmentUrl, "offset") || 0);
      const fragmentStart = getFragmentNumber(segmentUrl, "segment");
      const localStartSeconds = Math.max(0, fragmentStart == null
        ? Number(segment.segment_start || 0) - globalOffsetSeconds
        : fragmentStart);
      const segmentDurationSeconds = typeof segment === "string" ? COMMENT_WINDOW_MS / 1000 : Math.max(0, Number(segment.segment_end) - Number(segment.segment_start));
      const localEndSeconds = Math.min(info.duration > 0 ? info.duration : localStartSeconds + segmentDurationSeconds, localStartSeconds + segmentDurationSeconds);
      const startMs = localStartSeconds * 1000;
      const endMs = Math.max(startMs, localEndSeconds * 1000);
      const page = await this.fetchCommentWindow(info, startMs, "");
      const offsetMs = globalOffsetSeconds * 1000;
      return dedupeDanmus(page.comments
        .filter((item) => item.offsetMs >= startMs && item.offsetMs < endMs)
        .map((item) => ({ ...item, offsetMs: item.offsetMs + offsetMs })));
    } catch (error) {
      log("error", `[Hongguo] 获取分段弹幕失败: ${error.message}`);
      return [];
    }
  }

  formatComments(comments) {
    return comments.map((comment) => ({
      p: `${(comment.offsetMs / 1000).toFixed(2)},1,16777215,[hongguo]`,
      m: comment.text,
      t: comment.offsetMs / 1000,
      like: comment.diggCount,
    }));
  }
}
