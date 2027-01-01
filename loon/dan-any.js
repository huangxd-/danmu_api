// Loon 版 dan-any：构建时替换 danmu_api/utils/dan-any.js。
// 只保留 dan-any Lite（纯 JS）路径：ASS/XML/JSON/text 格式真实转换，
// importSourceDanAny/parseDanAny 走 lite adapter。裁剪：Full/WASM 引擎、
// 双轨后台升级、二进制导出格式（bili.pb 等 6 个，$done 响应体无法可靠
// 承载任意二进制，见 runtime-entry 说明）——请求二进制格式明确报错，
// 不静默回退 JSON。catalog 同步剔除二进制格式，UI/env 不再展示。
import { adapterCatalog, FORMAT_ALIASES } from '@dan-uni/dan-any/adapters/catalog';
import { createLiteClient, liteAll } from '@dan-uni/dan-any/lite/all';
import { detectLiteSync, importLiteSync } from '@dan-uni/dan-any/lite/adapters/all';
import { log } from '../danmu_api/utils/log-util.js';
import { decompressBrotli } from '../danmu_api/utils/codec-util.js';
import { AsyncLocalStorage } from './stubs.js';
import { nativeDowngradeLiteSync } from '@dan-uni/dan-any/lite/plugins/native-downgrade';
import {
  placementToMode, mapNormalizedItem, looksLikeUtf16,
  resolveAssParams, commentsToLiteRecords, sanitizeXmlText, sanitizeXmlComment,
} from '../danmu_api/utils/dan-any-shared.js';

const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';
const ASS_ADAPTER_ID = 'dan_any.adapter.generic-ass';

const ADAPTER_BY_ID = new Map(adapterCatalog.map(entry => [entry.adapterId, entry]));

export const danAnyFormatCatalog = adapterCatalog
  .filter(entry => entry.canExport && entry.adapterId !== ASS_ADAPTER_ID && entry.payloadKind !== 'binary')
  .map(entry => ({
    format: entry.shortFormat,
    adapterId: entry.adapterId,
    displayName: entry.displayName,
    type: entry.payloadKind,
    contentType: entry.payloadKind === 'text' ? `${entry.primaryMime || 'text/plain'}; charset=utf-8` : undefined,
    filename: undefined,
  }));

export const danAnyFormats = danAnyFormatCatalog.map(item => item.format);
const FORMAT_SPEC_MAP = new Map(danAnyFormatCatalog.map(item => [item.format, item]));
const BINARY_FORMATS = new Set(
  adapterCatalog.filter(entry => entry.payloadKind === 'binary').map(entry => entry.shortFormat),
);

const textDecoder = new TextDecoder();
let liteClient = null;
function lite() {
  if (!liteClient) liteClient = createLiteClient().use(liteAll);
  return liteClient;
}

// ---------- 配置/模式（恒 lite） ----------
let configuredExportEmbed = 'default';
let configuredNativeDowngrade = 'raw_text';
export function configureDanAny({ exportEmbed, nativeDowngrade } = {}) {
  if (['raw_text', 'drop', 'off'].includes(nativeDowngrade)) configuredNativeDowngrade = nativeDowngrade;
  if (exportEmbed) configuredExportEmbed = exportEmbed;
}
export function getDanAnyBackend() { return 'js'; }
export function selectDanAnyBackend() { return 'js'; }
export function setDanAnyBackendForTest() {}
export function getHostResourceProfile() {
  return { tier: 'constrained', memoryLimitMB: 128, cpuCount: 1, runtime: 'loon' };
}
export function setHostResourceProfileForTest() {}
export function setMemoryUsageForTest() {}
export function isMemoryUnderPressure() { return false; }
export function canFitDanAnyFullTask() { return false; }
export function resolveEffectiveDanAnyMode() { return 'lite'; }
export function shouldAllowBackgroundFullUpgrade() { return false; }

// ---------- 生命周期/会话上下文 ----------
const lifecycleStorage = new AsyncLocalStorage();
const sessionStorage = new AsyncLocalStorage();
const captureStorage = new AsyncLocalStorage();

export function runWithLifecycleContext(lifecycleContext, fn) {
  return lifecycleStorage.run(lifecycleContext || null, fn);
}
export function getActiveLifecycleContext() {
  return lifecycleStorage.getStore() || null;
}
export function getActiveDanAnyMode() {
  return sessionStorage.getStore()?.mode || null;
}
export function getDanAnyDualTrackSession() { return null; }
export function runWithDanAnyMode(mode, fn) {
  return sessionStorage.run({ mode: 'lite' }, fn);
}
export async function runWithDanAnyDualTrack(fn) {
  const result = await sessionStorage.run({ mode: 'lite' }, fn);
  return { result, session: null };
}
export async function captureDanAnyDirectCalls(fn) {
  const capture = { directCalls: [], suppressed: false };
  const result = await captureStorage.run(capture, fn);
  return { result, directCalls: capture.directCalls };
}
export function withDanAnyDirectCaptureSuppressed(fn) {
  const capture = captureStorage.getStore();
  if (!capture) return fn();
  const previous = capture.suppressed;
  capture.suppressed = true;
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(
        value => { capture.suppressed = previous; return value; },
        error => { capture.suppressed = previous; throw error; },
      );
    }
    capture.suppressed = previous;
    return result;
  } catch (error) {
    capture.suppressed = previous;
    throw error;
  }
}
export function registerDualTrackFullBuilder() {}
export async function replayDirectDanAnyCalls() { return null; }

// 后台任务：无常驻进程，立即执行并注册 waitUntil，响应前由 entry 有界等待。
const pendingTasks = new Set();
export function scheduleDanAnyBackgroundTask(taskKey, taskFn) {
  const task = Promise.resolve()
    .then(taskFn)
    .catch(error => log('warn', `[system] [dan-any] 后台任务 ${taskKey} 失败: ${error?.message || error}`))
    .finally(() => pendingTasks.delete(task));
  pendingTasks.add(task);
  try { getActiveLifecycleContext()?.waitUntil?.(task); } catch { /* waitUntil 不可用时靠 entry settle */ }
  return task;
}
export async function waitForPendingDanAnyUpgrades() {
  await Promise.allSettled([...pendingTasks]);
}
export function clearPendingDanAnyUpgrades() {}

// ---------- 记录映射（与原 dan-any.js lite 路径一致） ----------


export async function importSourceDanAny(adapterId, input, options = {}) {
  if (input === null || input === undefined) return [];
  if (typeof input === 'string' && !input.trim()) return [];
  if (input instanceof Uint8Array && input.length === 0) return [];
  const {
    platformTag = '', sourceLabel, adDurationMs = 0, extractLikes = true,
    preserveGradient = false, formatTime, overrideMode, overrideColor,
    rawRecordMapper, postProcess,
  } = options;
  const isObjectInput = typeof input !== 'string' && !(input instanceof Uint8Array);
  const imported = isObjectInput
    ? lite().importObject(input, adapterId)
    : lite().import(input, adapterId);
  const { records } = nativeDowngradeLiteSync(imported, { policy: configuredNativeDowngrade });
  const adOffset = Number.isFinite(adDurationMs) && adDurationMs > 0 ? Math.trunc(adDurationMs) : 0;
  const results = [];
  for (let index = 0; index < records.length; index++) {
    const rec = records[index];
    if (!rec) continue;
    let positionMs = rec.positionMs;
    if (positionMs === undefined || positionMs === null) continue;
    if (adOffset > 0) {
      if (positionMs < adOffset) continue;
      positionMs -= adOffset;
    }
    const text = String(rec.text ?? '');
    if (!text.trim()) continue;
    const mode = overrideMode ?? placementToMode(rec.placement);
    const defaultColor = Number.isFinite(rec.colorRgb) ? (rec.colorRgb & 0xFFFFFF) : 0xFFFFFF;
    const color = overrideColor !== undefined ? overrideColor : defaultColor;
    const colorV2 = preserveGradient && Number.isFinite(rec.gradEndRgb) && rec.gradEndRgb >= 0
      ? `${defaultColor},${rec.gradEndRgb & 0xFFFFFF}`
      : undefined;
    const like = extractLikes && Number.isFinite(rec.likeCount) && rec.likeCount >= 0 ? rec.likeCount : undefined;
    const item = mapNormalizedItem({
      record: rec, data: null, positionMs, mode, color, text, like, colorV2, index,
      platformTag, sourceLabel, formatTime, rawRecordMapper,
    });
    if (item) results.push(item);
  }
  return typeof postProcess === 'function' ? postProcess(results) : results;
}

function normalizeLiteInput(input) {
  // 无 zlib：gzip/zlib/brotli 压缩的本地弹幕文件无法解压（裁剪注明），
  // 其余 BOM/UTF-16 归一化与原实现一致。
  let bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input));
  if (bytes.length >= 2 && ((bytes[0] === 0x1F && bytes[1] === 0x8B)
    || (bytes[0] === 0x78 && [0x01, 0x5E, 0x9C, 0xDA].includes(bytes[1])))) {
    return null;
  }
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return bytes.subarray(3);
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (looksLikeUtf16(bytes, true)) return new TextDecoder('utf-16le').decode(bytes);
  if (looksLikeUtf16(bytes, false)) return new TextDecoder('utf-16be').decode(bytes);
  return bytes;
}

export async function parseDanAny(input, options = {}) {
  const { filename = '', contentType = '', maxLines = 200000 } = options;
  const detectOpts = {
    ...(filename ? { filename } : {}),
    ...(contentType ? { contentType } : {}),
  };
  const liteInput = normalizeLiteInput(input);
  if (liteInput === null) return null;
  try {
    const adapterId = detectLiteSync(liteInput, detectOpts);
    if (!adapterId) return null;
    const records = nativeDowngradeLiteSync(importLiteSync(liteInput, adapterId, detectOpts), { policy: configuredNativeDowngrade }).records;
    const comments = [];
    for (const rec of records) {
      if (comments.length >= maxLines) break;
      const text = String(rec.text ?? '').trim();
      if (!text) continue;
      const time = (Number(rec.positionMs) || 0) / 1000;
      const mode = placementToMode(rec.placement);
      const color = Number.isFinite(rec.colorRgb) ? (rec.colorRgb & 0xFFFFFF) : 0xFFFFFF;
      comments.push({ p: `${time.toFixed(2)},${mode},${color}`, m: text });
    }
    const entry = ADAPTER_BY_ID.get(adapterId);
    const format = entry ? entry.shortFormat : adapterId.replace(/^dan_any\.adapter\./, '');
    return { adapterId, format, comments };
  } catch (error) {
    log('warn', `[system] [dan-any] Lite 解析失败: ${error?.message || error}`);
    return null;
  }
}

// ---------- ASS / XML / 其他格式导出（lite） ----------


function convertAssLite(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const params = resolveAssParams(envs);
  const records = commentsToLiteRecords(danmuData.comments, { forAss: true });
  const data = lite().exportText(records, ASS_ADAPTER_ID, {
    assPlayResX: params.playResX,
    assPlayResY: params.playResY,
    assFontName: params.fontName,
    assBaseFontSize: params.fontSize,
    assBold: params.bold,
    assOutline: params.outline,
    assOpacity: params.opacity,
    assBottomReservePx: params.bottomReservePx,
    assReferenceHeight: params.referenceHeight,
    assScrollArea: params.scrollArea,
    assTopArea: params.topArea,
    assBottomIgnoreReserve: params.bottomIgnoreReserve,
    assScrollTimeMs: params.scrollTimeMs,
    assFixTimeMs: params.fixTimeMs,
    assLineGap: params.lineGap,
    assSideMargin: params.sideMargin,
    assDropOverflow: true,
    lossyMarker: false,
  });
  return { type: 'ass', data };
}

function convertLegacyXmlLite(danmuData) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const records = commentsToLiteRecords(danmuData.comments.map(sanitizeXmlComment));
  const data = lite().exportText(records, BILI_XML_ADAPTER_ID, { biliXmlLegacyP8: true, lossyMarker: false });
  return { type: 'xml', data };
}

export async function convertDanAny(danmuData, format, envs = {}) {
  if (typeof format !== 'string' || !format) return null;
  const canonicalFormat = FORMAT_ALIASES[format] ?? format;
  if (BINARY_FORMATS.has(canonicalFormat)) {
    throw new Error(`Loon 插件不支持二进制弹幕格式 ${format}（$done 响应体限制），请改用 json/xml/ass 等文本格式`);
  }
  if (format === 'ass' || format === 'generic.ass') return convertAssLite(danmuData, envs);
  if (format === 'xml') return convertLegacyXmlLite(danmuData);
  const spec = FORMAT_SPEC_MAP.get(canonicalFormat);
  if (!spec) return null;
  if (!Array.isArray(danmuData?.comments)) return null;
  const comments = spec.type === 'xml' ? danmuData.comments.map(sanitizeXmlComment) : danmuData.comments;
  const records = commentsToLiteRecords(comments);
  const embedSetting = envs?.danAnyExportEmbed || configuredExportEmbed;
  const exportOpts = {
    ...(spec.adapterId === DDPLAY_ADAPTER_ID ? { ddplayEmitColorV2: true } : {}),
    lossyMarker: false,
    ...(embedSetting === 'lossy' || embedSetting === 'none' ? { embedMode: embedSetting } : {}),
  };
  const bytes = lite().export(records, spec.adapterId, exportOpts);
  if (spec.type === 'json') return { type: 'json', data: JSON.parse(textDecoder.decode(bytes)) };
  if (spec.type === 'xml') return { type: 'xml', data: textDecoder.decode(bytes) };
  return { type: 'text', data: textDecoder.decode(bytes), contentType: spec.contentType };
}

// ---------- #621 新增导出面 ----------
export async function assertDanAnyChannelConformity(adapterId, payload, { label = '' } = {}) {
  if (payload === null || payload === undefined) return null;
  let parsed;
  try {
    parsed = await withDanAnyDirectCaptureSuppressed(() =>
      importSourceDanAny(adapterId, payload, { mode: 'lite' }));
  } catch (error) {
    throw new Error(`${label || adapterId} dan-any 未发现符合项: ${error?.message || error}`, { cause: error });
  }
  if (parsed === null) return null;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${label || adapterId} dan-any 未发现符合项`);
  }
  return parsed;
}

export async function decompressDanAnyBytes(input, { filename = '', codecHint = '' } = {}) {
  if (!(input instanceof Uint8Array) || input.length === 0) return null;
  const hint = String(codecHint || '').toUpperCase();
  const isGzip = hint === 'GZIP' || (input[0] === 0x1F && input[1] === 0x8B);
  const isZlib = hint === 'ZLIB' || (input[0] === 0x78 && [0x01, 0x5E, 0x9C, 0xDA].includes(input[1]));
  const isBrotli = hint === 'BROTLI' || filename.split(/[?#]/)[0].toLowerCase().endsWith('.br');
  try {
    if (isBrotli && !isGzip && !isZlib) return decompressBrotli(input);
    if ((isGzip || isZlib) && typeof DecompressionStream === 'function') {
      const stream = new Blob([input]).stream()
        .pipeThrough(new DecompressionStream(isGzip ? 'gzip' : 'deflate'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (hint === 'NONE' || (!isGzip && !isZlib && !isBrotli)) return input;
  } catch (error) {
    log('warn', `[system] [dan-any] Loon 弹幕流解压失败: ${error?.message || error}`);
  }
  return null;
}
