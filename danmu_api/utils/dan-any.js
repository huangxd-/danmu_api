import { adapterCatalog } from '@dan-uni/dan-any/adapters/catalog';
import { log } from './log-util.js';
import { isPrintableUtf8, utf8BytesToText } from './codec-util.js';

const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';
const ASS_ADAPTER_ID = 'dan_any.adapter.generic-ass';
const TIMELINE_PLUGIN_ID = 'dan_any.plugin.timeline';
const WEIGHT_FORMULA_PLUGIN_ID = 'dan_any.plugin.weight-formula';

const JS_PLUGIN_LOADERS = {
  [TIMELINE_PLUGIN_ID]: () => import('@dan-uni/dan-any/plugins/timeline'),
  [WEIGHT_FORMULA_PLUGIN_ID]: () => import('@dan-uni/dan-any/plugins/weight-formula'),
};

const FORMAT_NAME_OVERRIDES = {
  'dan_any.adapter.bili-pb-bstar': 'bili.pb.bstar',
  'dan_any.adapter.bili-json-up': 'bili.json.up',
  'dan_any.adapter.bili-pb-command': 'bili.pb.command',
  'dan_any.adapter.danuni-v2-json': 'danuni.v2.json',
  'dan_any.adapter.danuni-v2-pb': 'danuni.v2.binpb',
  'dan_any.adapter.danuni-v3-bundle': 'danuni.v3.bundle',
};

const FORMAT_ALIASES = {
  'danuni.json': 'danuni.v2.json',
  'danuni.binpb': 'danuni.v2.binpb',
};

const JS_ADAPTER_LOADERS = {
  'dan_any.adapter.5dm-json': () => import('@dan-uni/dan-any/adapters/5dm/json'),
  'dan_any.adapter.aiyifan-json': () => import('@dan-uni/dan-any/adapters/aiyifan/json'),
  'dan_any.adapter.animeko-json': () => import('@dan-uni/dan-any/adapters/animeko/json'),
  'dan_any.adapter.animeko-sqlite': () => import('@dan-uni/dan-any/adapters/animeko/sqlite'),
  'dan_any.adapter.artplayer-json': () => import('@dan-uni/dan-any/adapters/artplayer/json'),
  'dan_any.adapter.baha-json': () => import('@dan-uni/dan-any/adapters/baha/json'),
  'dan_any.adapter.bili-json-up': () => import('@dan-uni/dan-any/adapters/bili/json-up'),
  'dan_any.adapter.bili-pb-bstar': () => import('@dan-uni/dan-any/adapters/bili/pb-bstar'),
  'dan_any.adapter.bili-pb-command': () => import('@dan-uni/dan-any/adapters/bili/pb-command'),
  'dan_any.adapter.bili-pb': () => import('@dan-uni/dan-any/adapters/bili/pb'),
  'dan_any.adapter.bili-xml': () => import('@dan-uni/dan-any/adapters/bili/xml'),
  'dan_any.adapter.danuni-v2-json': () => import('@dan-uni/dan-any/adapters/danuni/v2-json'),
  'dan_any.adapter.danuni-v2-pb': () => import('@dan-uni/dan-any/adapters/danuni/v2-pb'),
  'dan_any.adapter.danuni-v3-bundle': () => import('@dan-uni/dan-any/adapters/danuni/v3-bundle'),
  'dan_any.adapter.ddplay-json': () => import('@dan-uni/dan-any/adapters/ddplay/json'),
  'dan_any.adapter.dongmanguo-json': () => import('@dan-uni/dan-any/adapters/dongmanguo/json'),
  'dan_any.adapter.dplayer-json': () => import('@dan-uni/dan-any/adapters/dplayer/json'),
  'dan_any.adapter.generic-ass': () => import('@dan-uni/dan-any/adapters/generic/ass'),
  'dan_any.adapter.generic-delimited': () => import('@dan-uni/dan-any/adapters/generic/delimited'),
  'dan_any.adapter.hanjutv-json': () => import('@dan-uni/dan-any/adapters/hanjutv/json'),
  'dan_any.adapter.hongguo-json': () => import('@dan-uni/dan-any/adapters/hongguo/json'),
  'dan_any.adapter.iqiyi-pb': () => import('@dan-uni/dan-any/adapters/iqiyi/pb'),
  'dan_any.adapter.iqiyi-xml': () => import('@dan-uni/dan-any/adapters/iqiyi/xml'),
  'dan_any.adapter.jiongciyuan-json': () => import('@dan-uni/dan-any/adapters/jiongciyuan/json'),
  'dan_any.adapter.lanerc-json': () => import('@dan-uni/dan-any/adapters/lanerc/json'),
  'dan_any.adapter.leshi-json': () => import('@dan-uni/dan-any/adapters/leshi/json'),
  'dan_any.adapter.maiduidui-json': () => import('@dan-uni/dan-any/adapters/maiduidui/json'),
  'dan_any.adapter.mgtv-json': () => import('@dan-uni/dan-any/adapters/mgtv/json'),
  'dan_any.adapter.migu-json': () => import('@dan-uni/dan-any/adapters/migu/json'),
  'dan_any.adapter.renren-json': () => import('@dan-uni/dan-any/adapters/renren/json'),
  'dan_any.adapter.sohu-json': () => import('@dan-uni/dan-any/adapters/sohu/json'),
  'dan_any.adapter.tencent-json': () => import('@dan-uni/dan-any/adapters/tencent/json'),
  'dan_any.adapter.tencent-pb': () => import('@dan-uni/dan-any/adapters/tencent/pb'),
  'dan_any.adapter.tucao-xml': () => import('@dan-uni/dan-any/adapters/tucao/xml'),
  'dan_any.adapter.vod-json': () => import('@dan-uni/dan-any/adapters/vod/json'),
  'dan_any.adapter.xigua-json': () => import('@dan-uni/dan-any/adapters/xigua/json'),
  'dan_any.adapter.xigua-pb': () => import('@dan-uni/dan-any/adapters/xigua/pb'),
  'dan_any.adapter.youku-json': () => import('@dan-uni/dan-any/adapters/youku/json'),
};

function resolveFormatName(entry) {
  return FORMAT_NAME_OVERRIDES[entry.adapterId]
    ?? entry.npmPath.replace(/^adapters\//, '').replace(/\//g, '.');
}

function resolveResultType(entry) {
  if (entry.mimes.includes('application/json')) return 'json';
  if (entry.mimes.includes('application/xml') || entry.mimes.includes('text/xml')) return 'xml';
  if (entry.mimes.some(mime => mime.startsWith('text/'))) return 'text';
  return 'binary';
}

function resolveBinaryFilename(format, entry) {
  const primaryExt = entry.extensions[0] || '.bin';
  return format.endsWith(primaryExt) ? format : `${format}${primaryExt}`;
}

const ADAPTER_BY_ID = new Map(adapterCatalog.map(entry => [entry.adapterId, entry]));

export const danAnyFormatCatalog = adapterCatalog
  .filter(entry => entry.canExport && entry.adapterId !== ASS_ADAPTER_ID)
  .map(entry => {
    const format = resolveFormatName(entry);
    const type = resolveResultType(entry);
    return {
      format,
      adapterId: entry.adapterId,
      displayName: entry.displayName,
      type,
      contentType: type === 'text' ? `${entry.mimes[0] || 'text/plain'}; charset=utf-8` : undefined,
      filename: type === 'binary' ? resolveBinaryFilename(format, entry) : undefined,
    };
  });

export const danAnyFormats = danAnyFormatCatalog.map(item => item.format);

const FORMAT_SPEC_MAP = new Map(danAnyFormatCatalog.map(item => [item.format, item]));

const textDecoder = new TextDecoder();

let preferredBackend = 'auto';
let runtimePromise = null;
let activeBackend = null;

function shouldPreferWasm() {
  if (typeof WebAssembly === 'undefined') return false;
  if (globalThis.navigator?.userAgent === 'Cloudflare-Workers') return false;
  const proc = globalThis.process;
  if (typeof proc?.versions?.node === 'string' && typeof proc.getBuiltinModule !== 'function') {
    return false;
  }
  return true;
}

async function createWasmRuntime() {
  const [pkg, timelinePb, weightFormulaPb] = await Promise.all([
    import('@ani-uni/dan-any'),
    import('@ani-uni/dan-any/gen/dan_any/v3/timeline_pb.js'),
    import('@ani-uni/dan-any/gen/dan_any/v3/weight_formula_pb.js'),
  ]);
  const client = await pkg.createClient();
  return {
    backend: 'wasm',
    pkg,
    timelinePb,
    weightFormulaPb,
    client,
    async ensureAdapter() {},
    async ensurePlugin() {},
    async ensureAdaptersForDetect() {},
    async ensureAllAdapters() {},
  };
}

async function createJsRuntime() {
  const [pkg, timelinePb, weightFormulaPb] = await Promise.all([
    import('@dan-uni/dan-any'),
    import('@dan-uni/dan-any/gen/dan_any/v3/timeline_pb.js'),
    import('@dan-uni/dan-any/gen/dan_any/v3/weight_formula_pb.js'),
  ]);
  const client = pkg.createClient();
  const pending = new Map();
  const pendingPlugins = new Map();

  async function ensureAdapter(adapterId) {
    let task = pending.get(adapterId);
    if (!task) {
      const loader = JS_ADAPTER_LOADERS[adapterId];
      if (!loader) throw new Error(`Unsupported dan-any adapter: ${adapterId}`);
      task = loader().then(mod => {
        client.use(mod.component);
      });
      pending.set(adapterId, task);
    }
    try {
      await task;
    } catch (error) {
      pending.delete(adapterId);
      throw error;
    }
  }

  async function ensurePlugin(pluginId) {
    let task = pendingPlugins.get(pluginId);
    if (!task) {
      const loader = JS_PLUGIN_LOADERS[pluginId];
      if (!loader) throw new Error(`Unsupported dan-any plugin: ${pluginId}`);
      task = loader().then(mod => {
        client.registerPluginModule(mod.PLUGIN_ID || pluginId, mod.component);
      });
      pendingPlugins.set(pluginId, task);
    }
    try {
      await task;
    } catch (error) {
      pendingPlugins.delete(pluginId);
      throw error;
    }
  }

  async function ensureAdaptersForDetect(filename = '') {
    const clean = String(filename || '').toLowerCase().replace(/\.(?:gz|zz|z|br)$/, '');
    const matched = adapterCatalog.filter(entry =>
      entry.extensions.some(ext => ext && clean.endsWith(ext.toLowerCase())),
    );
    const targets = matched.length > 0 ? matched : adapterCatalog;
    await Promise.all(targets.map(entry => ensureAdapter(entry.adapterId)));
  }

  async function ensureAllAdapters() {
    await Promise.all(adapterCatalog.map(entry => ensureAdapter(entry.adapterId)));
  }

  return {
    backend: 'js',
    pkg,
    timelinePb,
    weightFormulaPb,
    client,
    ensureAdapter,
    ensurePlugin,
    ensureAdaptersForDetect,
    ensureAllAdapters,
  };
}

async function initRuntime() {
  if (preferredBackend === 'wasm') {
    const runtime = await createWasmRuntime();
    activeBackend = runtime.backend;
    return runtime;
  }
  if (preferredBackend === 'js') {
    const runtime = await createJsRuntime();
    activeBackend = runtime.backend;
    return runtime;
  }
  if (shouldPreferWasm()) {
    try {
      const runtime = await createWasmRuntime();
      activeBackend = runtime.backend;
      return runtime;
    } catch (error) {
      log('warn', `[system] [dan-any] WASM backend unavailable (${error?.message || error}); falling back to JS backend`);
    }
  }
  const runtime = await createJsRuntime();
  activeBackend = runtime.backend;
  return runtime;
}

function getRuntime() {
  if (!runtimePromise) {
    runtimePromise = initRuntime().catch(error => {
      runtimePromise = null;
      activeBackend = null;
      throw error;
    });
  }
  return runtimePromise;
}

export function getDanAnyBackend() {
  return activeBackend;
}

export function setDanAnyBackendForTest(mode = 'auto') {
  preferredBackend = mode;
  runtimePromise = null;
  activeBackend = null;
}

function extractRecordText(content) {
  const body = content?.body;
  if (!body) return '';
  if (body.case === 'text') return String(body.value ?? '');
  if (body.case === 'richText') {
    return (body.value?.blocks || [])
      .map(block => (block?.block?.case === 'text' ? String(block.block.value ?? '') : ''))
      .join('');
  }
  // native 是平台原生高级弹幕的原始字节（如 B 站 mode 7 的 JSON），必须按 UTF-8 解码；
  // 直接 String(Uint8Array) 只会得到 "91,34,48,..." 这类字节值文本。非文本载荷丢弃。
  if (body.case === 'native') {
    const bytes = body.value;
    return isPrintableUtf8(bytes) ? utf8BytesToText(bytes) : '';
  }
  return '';
}

function placementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  return 1;
}

function formatGradientColorV2(gradient) {
  const stops = gradient?.stops;
  if (!Array.isArray(stops) || stops.length < 2) return undefined;
  return stops.map(stop => (stop.colorArgb >>> 0) & 0xFFFFFF).join(',');
}

export async function importSourceDanAny(adapterId, input, options = {}) {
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
  const payload = typeof input === 'string' || input instanceof Uint8Array
    ? input
    : JSON.stringify(input);
  if (typeof payload === 'string' && !payload.trim()) return [];
  if (payload instanceof Uint8Array && payload.length === 0) return [];

  const runtime = await getRuntime();
  const { pkg, client, timelinePb, weightFormulaPb } = runtime;
  await runtime.ensureAdapter(adapterId);

  let bundleBytes = await client.importBytes(payload, adapterId);

  if (Number.isFinite(adDurationMs) && adDurationMs > 0) {
    await runtime.ensurePlugin(TIMELINE_PLUGIN_ID);
    const offsetCfg = pkg.toBinary(
      timelinePb.TimelineConfigSchema,
      pkg.create(timelinePb.TimelineConfigSchema, {
        offsetMs: -BigInt(Math.trunc(adDurationMs)),
      }),
    );
    const offsetResp = client.plugin(TIMELINE_PLUGIN_ID, 'apply', offsetCfg, bundleBytes);
    if (offsetResp?.outputBundle?.length) {
      bundleBytes = offsetResp.outputBundle;
    }
  }

  let likesMap = new Map();
  if (extractLikes) {
    await runtime.ensurePlugin(WEIGHT_FORMULA_PLUGIN_ID);
    const likeResp = client.plugin(WEIGHT_FORMULA_PLUGIN_ID, 'extract_like_counts', new Uint8Array(0), bundleBytes);
    if (likeResp?.report?.length) {
      const report = pkg.fromBinary(weightFormulaPb.LikeCountReportSchema, likeResp.report);
      for (const entry of report.entries || []) {
        likesMap.set(entry.recordId, Number(entry.likeCount));
      }
    }
  }

  const bundle = pkg.fromBinary(pkg.v3.DanmakuBundleSchema, bundleBytes);

  const results = [];
  for (let index = 0; index < (bundle.records || []).length; index++) {
    const record = bundle.records[index];
    const data = record?.data;
    const positionMs = data?.time?.positionMs;
    if (positionMs === undefined || positionMs === null) continue;
    const text = extractRecordText(data?.content);
    if (!text.trim()) continue;

    const time = positionMs / 1000;
    const mode = overrideMode ?? placementToMode(data?.appearance?.placement);
    const colorArgb = data?.appearance?.font?.colorArgb;
    const defaultColor = colorArgb !== undefined && colorArgb !== null ? ((colorArgb >>> 0) & 0xFFFFFF) : 16777215;
    const color = overrideColor !== undefined ? overrideColor : defaultColor;
    const colorV2 = preserveGradient ? formatGradientColorV2(data?.appearance?.font?.gradient) : undefined;
    const like = likesMap.has(record.id) ? likesMap.get(record.id) : undefined;

    if (rawRecordMapper) {
      const mapped = rawRecordMapper({ record, data, positionMs, time, mode, color, text, like, colorV2, index });
      if (mapped) results.push(mapped);
      continue;
    }

    const numericId = Number(record.id);
    const cid = record.id && Number.isSafeInteger(numericId) ? numericId : (record.id || `${time}-${index}`);
    const formattedTime = formatTime ? formatTime(time) : time.toFixed(2);
    const tag = sourceLabel || platformTag;
    const p = tag ? `${formattedTime},${mode},${color},[${tag}]` : `${formattedTime},${mode},${color}`;
    const item = {
      cid,
      p,
      m: text,
      t: time,
      ...(like !== undefined ? { like } : {}),
      ...(colorV2 !== undefined ? { color_v2: colorV2 } : {}),
      ...(sourceLabel !== undefined ? { _sourceLabel: sourceLabel } : {}),
    };
    results.push(item);
  }
  return results;
}

export async function parseDanAny(input, options = {}) {
  const { filename = '', contentType = '', maxLines = 200000 } = options;
  const runtime = await getRuntime();
  const { client } = runtime;

  await runtime.ensureAdaptersForDetect(filename);
  const detectOpts = {
    ...(filename ? { filename } : {}),
    ...(contentType ? { contentType } : {}),
  };
  let detected = await client.detect(input, detectOpts);
  let adapterId = detected.candidates?.[0]?.adapterId;

  if (!adapterId && runtime.backend === 'js') {
    await runtime.ensureAllAdapters();
    detected = await client.detect(input, detectOpts);
    adapterId = detected.candidates?.[0]?.adapterId;
  }
  if (!adapterId) return null;

  await runtime.ensureAdapter(adapterId);
  const bundle = await client.import(input, adapterId, detectOpts);
  const comments = [];
  for (const record of bundle.records || []) {
    if (comments.length >= maxLines) break;
    const data = record?.data;
    const positionMs = data?.time?.positionMs;
    if (positionMs === undefined || positionMs === null) continue;
    const text = extractRecordText(data?.content).trim();
    if (!text) continue;
    const time = positionMs / 1000;
    const mode = placementToMode(data?.appearance?.placement);
    const colorArgb = data?.appearance?.font?.colorArgb;
    const color = colorArgb !== undefined && colorArgb !== null ? (colorArgb & 0xFFFFFF) : 16777215;
    comments.push({ p: `${time.toFixed(2)},${mode},${color}`, m: text });
  }

  const entry = ADAPTER_BY_ID.get(adapterId);
  const format = entry ? resolveFormatName(entry) : adapterId.replace(/^dan_any\.adapter\./, '');
  return { adapterId, format, comments };
}

const ASS_RESOLUTIONS = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};
const ASS_BASE_HEIGHT = 1080;
const ASS_BOTTOM_RESERVE_PX = 60;

async function convertAss(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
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
  const scale = playResY / ASS_BASE_HEIGHT;
  const scaleValue = value => Math.round(value * scale * 1000) / 1000;
  const fontSize = number('assFontSize', 40, 12, 96);
  const scaledFontSize = Math.max(1, Math.round(fontSize * scale));
  const outline = Math.max(0, scaleValue(number('assOutline', 2, 0, 10)));
  const lineGap = Math.max(0, scaleValue(number('assLineGap', 2, 0, 20)));
  const sideMargin = Math.max(0, scaleValue(number('assSideMargin', 2, 0, 20)));
  const fontName = String(envs.assFontName ?? '').replace(/[,\r\n]/g, ' ').trim() || 'Microsoft YaHei';
  const opacity = Math.round(number('assOpacity', 100, 0, 100));
  const displayArea = number('assDisplayArea', 40, 10, 100);
  const scrollArea = displayArea / 100;
  const bottomReservePx = Math.round(ASS_BOTTOM_RESERVE_PX * scale);
  const scrollTimeMs = Math.round(number('assScrollDuration', 10, 1, 30) * 1000);
  const fixTimeMs = Math.round(number('assStaticDuration', 5, 1, 30) * 1000);
  const bold = boolean('assBold', false);

  const comments = danmuData.comments.flatMap(comment => {
    const parts = String(comment?.p ?? '').split(',');
    const rawTime = comment?.t ?? parts[0];
    const time = Number(rawTime);
    const mode = Number(parts[1]);
    const text = String(comment?.m ?? '').replace(/[\x00-\x1F\x7F]/g, ' ');
    if (String(rawTime).trim() === '' || !Number.isFinite(time) || time < 0 || ![1, 4, 5].includes(mode) || !text.trim()) return [];
    const color = Number(parts[2]);
    const rgb = Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;
    return [{ ...comment, p: `${time},${mode},${rgb},${parts[3] || 'ass'}`, m: text }];
  });

  const runtime = await getRuntime();
  await Promise.all([
    runtime.ensureAdapter(DDPLAY_ADAPTER_ID),
    runtime.ensureAdapter(ASS_ADAPTER_ID),
  ]);
  const { pkg, client } = runtime;
  const bundle = await client.importBytes(
    JSON.stringify({ count: comments.length, comments }),
    DDPLAY_ADAPTER_ID,
  );
  const config = pkg.toBinary(
    pkg.ass.AssOptionsSchema,
    pkg.create(pkg.ass.AssOptionsSchema, {
      playResX,
      playResY,
      fontName,
      baseFontSize: scaledFontSize,
      fontSizeMode: pkg.ass.AssFontSizeMode.OVERRIDE,
      bold,
      overrideBold: true,
      outline,
      opacity,
      overrideOpacity: true,
      bottomReservePx,
      scrollArea,
      scrollTimeMs,
      fixTimeMs,
      lineGap,
      sideMargin,
      maxDelayMs: 0,
      dropOverflow: true,
      includeRaw: false,
    }),
  );
  const bytes = client.export(bundle, ASS_ADAPTER_ID, undefined, { config });
  return { type: 'ass', data: textDecoder.decode(bytes) };
}

async function convertLegacyXml(danmuData) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const runtime = await getRuntime();
  await Promise.all([
    runtime.ensureAdapter(DDPLAY_ADAPTER_ID),
    runtime.ensureAdapter(BILI_XML_ADAPTER_ID),
  ]);
  const { pkg, client } = runtime;
  const bundle = await client.importBytes(
    JSON.stringify({ count: danmuData.comments.length, comments: danmuData.comments }),
    DDPLAY_ADAPTER_ID,
  );
  const config = pkg.toBinary(
    pkg.adapterOptions.AdapterExportOptionsSchema,
    pkg.create(pkg.adapterOptions.AdapterExportOptionsSchema, {
      embedMode: pkg.adapterOptions.ExportEmbedMode.NONE,
      biliXmlLegacyP8: true,
    }),
  );
  const bytes = client.export(bundle, BILI_XML_ADAPTER_ID, undefined, { config });
  return { type: 'xml', data: textDecoder.decode(bytes) };
}

export async function convertDanAny(danmuData, format, envs = {}) {
  if (typeof format !== 'string' || !format) return null;
  if (format === 'ass' || format === 'generic.ass') return convertAss(danmuData, envs);
  if (format === 'xml') return convertLegacyXml(danmuData);

  const canonicalFormat = FORMAT_ALIASES[format] ?? format;
  const spec = FORMAT_SPEC_MAP.get(canonicalFormat);
  if (!spec) return null;
  if (!Array.isArray(danmuData?.comments)) return null;

  const runtime = await getRuntime();
  await Promise.all([
    runtime.ensureAdapter(DDPLAY_ADAPTER_ID),
    runtime.ensureAdapter(spec.adapterId),
  ]);

  const { pkg, client } = runtime;
  const input = JSON.stringify({
    count: danmuData.comments.length,
    comments: danmuData.comments,
  });
  const bundle = await client.importBytes(input, DDPLAY_ADAPTER_ID);

  let exportOptions;
  if (spec.adapterId === DDPLAY_ADAPTER_ID) {
    exportOptions = {
      config: pkg.toBinary(
        pkg.adapterOptions.AdapterExportOptionsSchema,
        pkg.create(pkg.adapterOptions.AdapterExportOptionsSchema, {
          ddplayEmitColorV2: true,
        }),
      ),
    };
  }
  const bytes = client.export(bundle, spec.adapterId, undefined, exportOptions);

  if (spec.type === 'json') {
    return { type: 'json', data: JSON.parse(textDecoder.decode(bytes)) };
  }
  if (spec.type === 'xml') {
    return { type: 'xml', data: textDecoder.decode(bytes) };
  }
  if (spec.type === 'text') {
    return { type: 'text', data: textDecoder.decode(bytes), contentType: spec.contentType };
  }
  return {
    type: 'binary',
    data: bytes,
    filename: format === 'danuni.binpb' ? 'danuni.binpb' : spec.filename,
  };
}
