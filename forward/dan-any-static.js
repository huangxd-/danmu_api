import { stringToUtf8Bytes, utf8BytesToString } from '../danmu_api/utils/codec-util.js';
import { STATIC_ADAPTERS } from 'virtual:forward-static-adapters';

const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';

const LIKE_SIGNAL_SPECS = {
  bili: [['bili.elem', ['like_count']]],
  iqiyi: [['iqiyi.signals', ['likeCount', 'like_count']], ['iqiyi.raw', ['likeCount', 'like_count']]],
  tencent: [['tencent.signals', ['up_count']]],
  youku: [['youku.signals', ['voteUp']]],
  mgtv: [['mgtv.signals', ['v2_up_count', 'up']]],
  hanjutv: [['hanjutv.signals', ['lc']]],
  migu: [['migu.signals', ['praiseCount']]],
  sohu: [['sohu.signals', ['fcount']]],
  hongguo: [['hongguo.signals', ['digg_count']]],
  xigua: [['xigua.signals', ['digg_count']]],
  renren: [['renren.signals', ['like_count']]],
  aiyifan: [['aiyifan.signals', ['good']]],
  maiduidui: [['maiduidui.signals', ['likeNum']]],
};

export const danAnyFormats = [];
export const danAnyFormatCatalog = [];

function concatBytes(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i++) total += parts[i].length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], offset);
    offset += parts[i].length;
  }
  return out;
}

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Uint8Array.from(bytes);
}

function fieldVarint(fieldNum, value) {
  return concatBytes([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function readVarint(bytes, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < bytes.length) {
    const b = bytes[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7n;
    if (shift > 70n) break;
  }
  return [result, pos];
}

function forEachField(bytes, visitor) {
  let pos = 0;
  while (pos < bytes.length) {
    const [tag, afterTag] = readVarint(bytes, pos);
    pos = afterTag;
    const fieldNum = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      const [val, next] = readVarint(bytes, pos);
      pos = next;
      visitor(fieldNum, wireType, val);
    } else if (wireType === 1) {
      pos += 8;
    } else if (wireType === 2) {
      const [len, start] = readVarint(bytes, pos);
      const end = start + Number(len);
      if (end > bytes.length) break;
      visitor(fieldNum, wireType, bytes.subarray(start, end));
      pos = end;
    } else if (wireType === 5) {
      pos += 4;
    } else {
      break;
    }
  }
}

function decodeDanmakuContent(bytes) {
  let text = '';
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) {
      text = utf8BytesToString(val);
    } else if (field === 2 && wire === 2) {
      const parts = [];
      forEachField(val, (bf, bw, bv) => {
        if (bf === 1 && bw === 2) {
          forEachField(bv, (tf, tw, tv) => {
            if (tf === 1 && tw === 2) parts.push(utf8BytesToString(tv));
          });
        }
      });
      text = parts.join('');
    } else if (field === 3 && wire === 2) {
      text = utf8BytesToString(val);
    }
  });
  return text;
}

function decodeDanmakuRecord(bytes) {
  let id = '';
  let positionMs;
  let placement = 0;
  let colorArgb;
  let gradientStops;
  let text = '';

  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) {
      id = utf8BytesToString(val);
    } else if (field === 2 && wire === 2) {
      forEachField(val, (df, dw, dv) => {
        if (df === 1 && dw === 2) {
          positionMs = 0;
          forEachField(dv, (tf, tw, tv) => {
            if (tf === 1 && tw === 0) positionMs = Number(tv);
          });
        } else if (df === 4 && dw === 2) {
          forEachField(dv, (af, aw, av) => {
            if (af === 1 && aw === 0) placement = Number(av);
            else if (af === 2 && aw === 2) {
              forEachField(av, (ff, fw, fv) => {
                if (ff === 2 && fw === 0) colorArgb = Number(fv);
                else if (ff === 5 && fw === 2) {
                  const stops = [];
                  forEachField(fv, (gf, gw, gv) => {
                    if (gf === 1 && gw === 2) {
                      let stopColor = 0;
                      forEachField(gv, (sf, sw, sv) => {
                        if (sf === 1 && sw === 0) stopColor = Number(sv);
                      });
                      stops.push(stopColor);
                    }
                  });
                  if (stops.length >= 2) gradientStops = stops;
                }
              });
            }
          });
        } else if (df === 5 && dw === 2) {
          text = decodeDanmakuContent(dv);
        }
      });
    }
  });

  return { id, positionMs, placement, colorArgb, gradientStops, text };
}

function decodeOriginRecord(bytes) {
  let originId = '';
  let platform = '';
  const extensions = [];
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) originId = utf8BytesToString(val);
    else if (field === 2 && wire === 2) platform = utf8BytesToString(val);
    else if (field === 11 && wire === 2) {
      let payloadType = '';
      let data = null;
      forEachField(val, (ef, ew, ev) => {
        if (ef === 2 && ew === 2) payloadType = utf8BytesToString(ev);
        else if (ef === 4 && ew === 2) data = ev;
      });
      if (payloadType && data) extensions.push({ payloadType, data });
    }
  });
  return { originId, platform, extensions };
}

function decodeOriginLink(bytes) {
  let recordId = '';
  const originIds = [];
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) recordId = utf8BytesToString(val);
    else if (field === 2 && wire === 2) {
      forEachField(val, (af, aw, av) => {
        if (af === 1 && aw === 2) originIds.push(utf8BytesToString(av));
      });
    }
  });
  return { recordId, originIds };
}

function extractLikesFromBundle(origins, originLinks) {
  const likes = new Map();
  if (!origins.length || !originLinks.length) return likes;
  const originById = new Map(origins.map(o => [o.originId, o]));
  for (let i = 0; i < originLinks.length; i++) {
    const link = originLinks[i];
    for (let j = 0; j < link.originIds.length; j++) {
      const origin = originById.get(link.originIds[j]);
      if (!origin) continue;
      const specs = LIKE_SIGNAL_SPECS[origin.platform];
      if (!specs) continue;
      let found;
      for (let s = 0; s < specs.length && found === undefined; s++) {
        const [payloadType, keys] = specs[s];
        const ext = origin.extensions.find(item => item.payloadType === payloadType);
        if (!ext) continue;
        try {
          const parsed = JSON.parse(utf8BytesToString(ext.data));
          for (let k = 0; k < keys.length; k++) {
            const raw = parsed?.[keys[k]];
            if (raw === undefined || raw === null || raw === '') continue;
            const num = Number(raw);
            if (Number.isFinite(num) && num >= 0) {
              found = Math.trunc(num);
              break;
            }
          }
        } catch {
          // Ignore non-JSON extension payloads.
        }
      }
      if (found !== undefined) {
        const prev = likes.get(link.recordId);
        if (prev === undefined || found > prev) likes.set(link.recordId, found);
      }
    }
  }
  return likes;
}

function decodeBundle(bytes, wantLikes) {
  const records = [];
  const origins = [];
  const originLinks = [];
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) records.push(decodeDanmakuRecord(val));
    else if (wantLikes && field === 2 && wire === 2) origins.push(decodeOriginRecord(val));
    else if (wantLikes && field === 3 && wire === 2) originLinks.push(decodeOriginLink(val));
  });
  return {
    records,
    likesMap: wantLikes ? extractLikesFromBundle(origins, originLinks) : new Map(),
  };
}

function placementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  return 1;
}

export function getDanAnyBackend() {
  return 'forward-static-js';
}

export async function parseDanAny() {
  return null;
}

export async function importSourceDanAny(adapterId, input, options = {}) {
  const comp = STATIC_ADAPTERS[adapterId];
  if (!comp || typeof comp.component_import !== 'function') return null;

  const {
    platformTag = '',
    sourceLabel,
    adDurationMs = 0,
    extractLikes = true,
    preserveGradient = false,
    formatTime,
    overrideMode,
    overrideColor,
    rawRecordMapper,
  } = options;

  if (input === null || input === undefined) return [];
  const payloadBytes = input instanceof Uint8Array
    ? input
    : stringToUtf8Bytes(typeof input === 'string' ? input : JSON.stringify(input));
  if (payloadBytes.length === 0) return [];

  const bundleBytes = comp.component_import(payloadBytes, 0n, new Uint8Array(0));
  if (!bundleBytes || bundleBytes.length === 0) return [];

  const { records, likesMap } = decodeBundle(bundleBytes, extractLikes);
  const shiftMs = Number.isFinite(adDurationMs) && adDurationMs > 0 ? Math.trunc(adDurationMs) : 0;
  const results = [];

  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.positionMs === undefined) continue;
    if (!record.text.trim()) continue;

    let positionMs = record.positionMs;
    if (shiftMs > 0) {
      if (positionMs < shiftMs) continue;
      positionMs -= shiftMs;
    }

    const time = positionMs / 1000;
    const mode = overrideMode ?? placementToMode(record.placement);
    const defaultColor = record.colorArgb !== undefined ? ((record.colorArgb >>> 0) & 0xFFFFFF) : 16777215;
    const color = overrideColor !== undefined ? overrideColor : defaultColor;
    const colorV2 = preserveGradient && record.gradientStops
      ? record.gradientStops.map(c => (c >>> 0) & 0xFFFFFF).join(',')
      : undefined;
    const like = likesMap.has(record.id) ? likesMap.get(record.id) : undefined;

    if (rawRecordMapper) {
      const mapped = rawRecordMapper({
        record,
        data: null,
        positionMs,
        time,
        mode,
        color,
        text: record.text,
        like,
        colorV2,
        index,
      });
      if (mapped) results.push(mapped);
      continue;
    }

    const numericId = Number(record.id);
    const cid = record.id && Number.isSafeInteger(numericId) ? numericId : (record.id || `${time}-${index}`);
    const formattedTime = formatTime ? formatTime(time) : time.toFixed(2);
    const tag = sourceLabel || platformTag;
    const p = tag ? `${formattedTime},${mode},${color},[${tag}]` : `${formattedTime},${mode},${color}`;
    results.push({
      cid,
      p,
      m: record.text,
      t: time,
      ...(like !== undefined ? { like } : {}),
      ...(colorV2 !== undefined ? { color_v2: colorV2 } : {}),
      ...(sourceLabel !== undefined ? { _sourceLabel: sourceLabel } : {}),
    });
  }
  return results;
}

export async function convertDanAny(danmuData, format) {
  if (typeof format !== 'string' || !format || format === 'ass' || format === 'generic.ass') return null;
  if (!Array.isArray(danmuData?.comments)) return null;
  const ddplay = STATIC_ADAPTERS[DDPLAY_ADAPTER_ID];
  if (!ddplay || typeof ddplay.component_import !== 'function') return null;

  const inputBytes = stringToUtf8Bytes(JSON.stringify({
    count: danmuData.comments.length,
    comments: danmuData.comments,
  }));
  const bundleBytes = ddplay.component_import(inputBytes, 0n, new Uint8Array(0));
  if (!bundleBytes || bundleBytes.length === 0) return null;

  if (format === 'xml' || format === 'bili.xml') {
    const biliXml = STATIC_ADAPTERS[BILI_XML_ADAPTER_ID];
    if (!biliXml || typeof biliXml.component_export !== 'function') return null;
    const cfg = format === 'xml'
      ? concatBytes([fieldVarint(1, 2), fieldVarint(5, 1)])
      : new Uint8Array(0);
    const out = biliXml.component_export(bundleBytes, cfg);
    return out ? { type: 'xml', data: utf8BytesToString(out) } : null;
  }
  if (format === 'ddplay.json' && typeof ddplay.component_export === 'function') {
    const out = ddplay.component_export(bundleBytes, fieldVarint(6, 1));
    return out ? { type: 'json', data: JSON.parse(utf8BytesToString(out)) } : null;
  }
  return null;
}
