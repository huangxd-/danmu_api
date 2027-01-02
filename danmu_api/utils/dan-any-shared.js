// dan-any Lite 路径共享纯函数：服务端 dan-any.js 与 Loon 版 loon/dan-any.js 共用，
// 改记录映射/ASS 参数/XML 清洗只改这里，不再两处同步。
import { log } from './log-util.js';

export function placementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  if (placement === 2) return 6;
  return 1;
}

export function mapNormalizedItem({
  record,
  data,
  positionMs,
  mode,
  color,
  text,
  like,
  colorV2,
  index,
  platformTag,
  sourceLabel,
  formatTime,
  rawRecordMapper,
}) {
  const time = positionMs / 1000;
  if (rawRecordMapper) {
    return rawRecordMapper({ record, data, positionMs, time, mode, color, text, like, colorV2, index });
  }
  const numericId = Number(record.id);
  const cid = record.id && Number.isSafeInteger(numericId) ? numericId : (record.id || `${time}-${index}`);
  const formattedTime = formatTime ? formatTime(time) : time.toFixed(2);
  const tag = sourceLabel || platformTag;
  const p = tag ? `${formattedTime},${mode},${color},[${tag}]` : `${formattedTime},${mode},${color}`;
  return {
    cid,
    p,
    m: text,
    t: time,
    ...(like !== undefined ? { like } : {}),
    ...(colorV2 !== undefined ? { color_v2: colorV2 } : {}),
    ...(sourceLabel !== undefined ? { _sourceLabel: sourceLabel } : {}),
  };
}

export function looksLikeUtf16(bytes, littleEndian) {
  const n = bytes.length;
  if (n < 4 || n % 2 !== 0) return false;
  const limit = Math.min(n, 512);
  const pairs = limit / 2;
  let asciiText = 0;
  let lowNul = 0;
  for (let i = 0; i < limit; i += 2) {
    const u = littleEndian ? (bytes[i] | (bytes[i + 1] << 8)) : ((bytes[i] << 8) | bytes[i + 1]);
    if (u === 0 || u === 0xFFFE || u === 0xFFFF) return false;
    if (u < 0x20 && u !== 0x09 && u !== 0x0A && u !== 0x0D) return false;
    if (u >= 0xD800 && u <= 0xDBFF) {
      if (i + 2 < limit) {
        const next = littleEndian
          ? (bytes[i + 2] | (bytes[i + 3] << 8))
          : ((bytes[i + 2] << 8) | bytes[i + 3]);
        if (next < 0xDC00 || next > 0xDFFF) return false;
        i += 2;
        continue;
      }
      if (limit === n) return false;
    } else if (u >= 0xDC00 && u <= 0xDFFF) return false;
    if (u === 0x09 || u === 0x0A || u === 0x0D || (u >= 0x20 && u <= 0x7E)) asciiText++;
    else if ((u & 0xFF) === 0) lowNul++;
  }
  return asciiText >= 4 && asciiText * 4 >= pairs && asciiText > lowNul * 2;
}

const ASS_RESOLUTIONS = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};
const ASS_BASE_HEIGHT = 1080;
const ASS_BOTTOM_RESERVE_PX = 60;

export function resolveAssParams(envs) {
  const number = (key, fallback, min, max) => {
    const raw = envs[key];
    if (raw == null || String(raw).trim() === '') return fallback;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= min && value <= max) return value;
    log('warn', `[system] [ass] Invalid ${key}; using ${fallback}`);
    return fallback;
  };
  const boolean = (key, fallback) => {
    const raw = envs[key];
    if (raw == null || String(raw).trim() === '') return fallback;
    const text = String(raw).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'off'].includes(text)) return false;
    log('warn', `[system] [ass] Invalid ${key}; using ${fallback}`);
    return fallback;
  };
  const resolutionKey = String(envs.assResolution ?? '').trim().toLowerCase();
  const resolution = ASS_RESOLUTIONS[resolutionKey];
  if (!resolution && resolutionKey) {
    log('warn', `[system] [ass] Invalid ASS_RESOLUTION "${envs.assResolution}"; using 1080p`);
  }
  const { width: playResX, height: playResY } = resolution || ASS_RESOLUTIONS['1080p'];
  const fontSize = number('assFontSize', 40, 12, 96);
  const outline = Math.max(0, number('assOutline', 2, 0, 10));
  const lineGap = Math.max(0, number('assLineGap', 2, 0, 20));
  const sideMargin = Math.max(0, number('assSideMargin', 2, 0, 20));
  const fontName = String(envs.assFontName ?? '').replace(/[,\r\n]/g, ' ').trim() || 'Microsoft YaHei';
  const opacity = Math.round(number('assOpacity', 100, 0, 100));
  const displayArea = number('assDisplayArea', 40, 10, 100);
  const scrollArea = displayArea / 100;
  const topArea = number('assTopArea', 0, 0, 100) / 100 || scrollArea;
  const bottomIgnoreReserve = boolean('assBottomIgnoreReserve', false);
  const scrollTimeMs = Math.round(number('assScrollDuration', 10, 1, 30) * 1000);
  const fixTimeMs = Math.round(number('assStaticDuration', 5, 0, 30) * 1000);
  const bold = boolean('assBold', false);

  return {
    playResX,
    playResY,
    referenceHeight: ASS_BASE_HEIGHT,
    fontName,
    fontSize,
    outline,
    lineGap,
    sideMargin,
    opacity,
    scrollArea,
    topArea,
    bottomIgnoreReserve,
    bottomReservePx: ASS_BOTTOM_RESERVE_PX,
    scrollTimeMs,
    fixTimeMs,
    bold,
  };
}

export function commentsToLiteRecords(comments, { forAss = false, hideStatic = false } = {}) {
  const records = [];
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i];
    if (!comment || typeof comment !== 'object') continue;
    const parts = String(comment.p ?? '').split(',');
    const rawTime = comment.t ?? parts[0];
    const time = Number(rawTime);
    const rawMode = Number(parts[1]);
    let text = String(comment.m ?? '');
    if (forAss) {
      text = text.replace(/[\x00-\x1F\x7F]/g, ' ');
      if (String(rawTime).trim() === '' || !Number.isFinite(time) || time < 0 || ![1, 4, 5].includes(rawMode) || !text.trim()) {
        continue;
      }
      if (hideStatic && (rawMode === 4 || rawMode === 5)) continue;
    } else if (!Number.isFinite(time) || time < 0) {
      continue;
    }

    const placement = rawMode === 4 ? 4 : rawMode === 5 ? 3 : rawMode === 6 ? 2 : 1;
    const color = Number(parts[2]);
    let colorRgb = Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;
    let gradientStops = [];
    if (typeof comment.color_v2 === 'string' && comment.color_v2.includes(',')) {
      const stops = comment.color_v2.split(',');
      gradientStops = stops.map(value => Number(value.trim()))
        .filter(value => Number.isInteger(value) && value >= 0 && value <= 0xFFFFFF);
      if (gradientStops.length >= 2) colorRgb = gradientStops[0];
    }
    const gradEndRgb = gradientStops.length >= 2 ? gradientStops.at(-1) : -1;

    const rawLike = Number(comment.like);
    const likeCount = Number.isFinite(rawLike) && rawLike >= 0 ? Math.trunc(rawLike) : -1;
    const author = parts[3] ?? '';
    const id = comment.cid !== undefined && comment.cid !== null ? String(comment.cid) : '';

    records.push({
      id,
      positionMs: Math.round(time * 1000),
      placement,
      colorRgb,
      gradEndRgb,
      likeCount,
      fontSize: forAss ? 0 : 25,
      opacity: -1,
      sendTime: 0,
      author,
      text,
    });
  }
  return records;
}


export function sanitizeXmlText(value) {
  let result = '';
  for (const char of String(value ?? '')) {
    const code = char.codePointAt(0);
    if (code === 0x09 || code === 0x0A || code === 0x0D
      || (code >= 0x20 && code <= 0xD7FF)
      || (code >= 0xE000 && code <= 0xFFFD)
      || (code >= 0x10000 && code <= 0x10FFFF)) {
      result += char;
    }
  }
  return result;
}

export function sanitizeXmlComment(comment) {
  if (!comment || typeof comment !== 'object') return comment;
  return {
    ...comment,
    ...(typeof comment.m === 'string' ? { m: sanitizeXmlText(comment.m) } : {}),
    ...(typeof comment.p === 'string' ? { p: sanitizeXmlText(comment.p) } : {}),
  };
}
