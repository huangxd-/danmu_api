import { Globals } from '../danmu_api/configs/globals.js';
import { base64ToBytes, stringToUtf8Bytes, utf8BytesToString } from '../danmu_api/utils/codec-util.js';
import { httpGet } from '../danmu_api/utils/http-util.js';
import { log } from '../danmu_api/utils/log-util.js';

const DAN_ANY_VERSION = typeof danAnyWasmVersion !== 'undefined' ? danAnyWasmVersion : '3.4.2';
const SHARED_CACHE_NS = `danmu_api.dan_any.v${DAN_ANY_VERSION}`;
const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';
const AD_OFFSET_PLUGIN_ID = 'dan_any.plugin.ad-offset';
const WEIGHT_FORMULA_PLUGIN_ID = 'dan_any.plugin.weight-formula';
const ABI_VERSION = 1;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const GC_PROBE = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x5f, 0x01, 0x7f, 0x00,
]);

const ADAPTER_SUBPATHS = {
  'dan_any.adapter.5dm-json': 'exports/adapters/5dm/json/index.js',
  'dan_any.adapter.aiyifan-json': 'exports/adapters/aiyifan/json/index.js',
  'dan_any.adapter.animeko-json': 'exports/adapters/animeko/json/index.js',
  'dan_any.adapter.artplayer-json': 'exports/adapters/artplayer/json/index.js',
  'dan_any.adapter.baha-json': 'exports/adapters/baha/json/index.js',
  'dan_any.adapter.bili-pb': 'exports/adapters/bili/pb/index.js',
  'dan_any.adapter.bili-pb-bstar': 'exports/adapters/bili/pb-bstar/index.js',
  'dan_any.adapter.bili-xml': 'exports/adapters/bili/xml/index.js',
  'dan_any.adapter.ddplay-json': 'exports/adapters/ddplay/json/index.js',
  'dan_any.adapter.dplayer-json': 'exports/adapters/dplayer/json/index.js',
  'dan_any.adapter.hanjutv-json': 'exports/adapters/hanjutv/json/index.js',
  'dan_any.adapter.hongguo-json': 'exports/adapters/hongguo/json/index.js',
  'dan_any.adapter.iqiyi-pb': 'exports/adapters/iqiyi/pb/index.js',
  'dan_any.adapter.iqiyi-xml': 'exports/adapters/iqiyi/xml/index.js',
  'dan_any.adapter.lanerc-json': 'exports/adapters/lanerc/json/index.js',
  'dan_any.adapter.leshi-json': 'exports/adapters/leshi/json/index.js',
  'dan_any.adapter.maiduidui-json': 'exports/adapters/maiduidui/json/index.js',
  'dan_any.adapter.mgtv-json': 'exports/adapters/mgtv/json/index.js',
  'dan_any.adapter.migu-json': 'exports/adapters/migu/json/index.js',
  'dan_any.adapter.renren-json': 'exports/adapters/renren/json/index.js',
  'dan_any.adapter.sohu-json': 'exports/adapters/sohu/json/index.js',
  'dan_any.adapter.tencent-json': 'exports/adapters/tencent/json/index.js',
  'dan_any.adapter.tencent-pb': 'exports/adapters/tencent/pb/index.js',
  'dan_any.adapter.tucao-xml': 'exports/adapters/tucao/xml/index.js',
  'dan_any.adapter.vod-json': 'exports/adapters/vod/json/index.js',
  'dan_any.adapter.xigua-json': 'exports/adapters/xigua/json/index.js',
  'dan_any.adapter.xigua-pb': 'exports/adapters/xigua/pb/index.js',
  'dan_any.adapter.youku-json': 'exports/adapters/youku/json/index.js',
};

const PLUGIN_SUBPATHS = {
  [AD_OFFSET_PLUGIN_ID]: 'exports/plugins/ad-offset/index.js',
  [WEIGHT_FORMULA_PLUGIN_ID]: 'exports/plugins/weight-formula/index.js',
};

export const danAnyFormats = [];
export const danAnyFormatCatalog = [];

let cachedSetting = null;
let wasmAbiPromise = null;
let jsComponents = new Map();
let activeBackend = null;

function readSharedCache(key) {
  try {
    if (typeof Widget !== 'undefined' && Widget?.sharedCache && typeof Widget.sharedCache.get === 'function') {
      const value = Widget.sharedCache.get(SHARED_CACHE_NS, key);
      if (typeof value === 'string' && value.length > 0) return value;
    }
  } catch {
    // Ignore unsupported or failed sharedCache reads.
  }
  return null;
}

function writeSharedCache(key, value) {
  try {
    if (typeof Widget !== 'undefined' && Widget?.sharedCache && typeof Widget.sharedCache.set === 'function') {
      Widget.sharedCache.set(SHARED_CACHE_NS, key, value);
    }
  } catch {
    // Ignore quota or unsupported sharedCache writes.
  }
}

function supportsWasm() {
  return typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function';
}

function supportsWasmGc() {
  try {
    return supportsWasm() && typeof WebAssembly.validate === 'function' && WebAssembly.validate(GC_PROBE);
  } catch {
    return false;
  }
}

function parseBackendConfig(rawSetting) {
  const value = String(rawSetting ?? '').trim();
  if (!value) return { mode: 'off', wasmUrls: [], jsBaseUrls: [] };
  const lower = value.toLowerCase();
  if (lower === 'off' || lower === 'false' || lower === 'none' || lower === '0') {
    return { mode: 'off', wasmUrls: [], jsBaseUrls: [] };
  }

  const wasmFile = supportsWasmGc() ? 'dan-any-full.gc.wasm' : 'dan-any-full.wasm';
  const jsdelivrWasm = `https://cdn.jsdelivr.net/npm/@ani-uni/dan-any@${DAN_ANY_VERSION}/moonbit-dist/full/${wasmFile}`;
  const unpkgWasm = `https://unpkg.com/@ani-uni/dan-any@${DAN_ANY_VERSION}/moonbit-dist/full/${wasmFile}`;
  const jsdelivrJs = `https://cdn.jsdelivr.net/npm/@dan-uni/dan-any@${DAN_ANY_VERSION}/dist`;
  const unpkgJs = `https://unpkg.com/@dan-uni/dan-any@${DAN_ANY_VERSION}/dist`;

  if (lower === 'auto') {
    return { mode: 'auto', wasmUrls: [jsdelivrWasm, unpkgWasm], jsBaseUrls: [jsdelivrJs, unpkgJs] };
  }
  if (lower === 'js') {
    return { mode: 'js', wasmUrls: [], jsBaseUrls: [jsdelivrJs, unpkgJs] };
  }
  if (lower === 'wasm') {
    return { mode: 'wasm', wasmUrls: [jsdelivrWasm, unpkgWasm], jsBaseUrls: [] };
  }
  if (lower === 'jsdelivr') {
    return { mode: 'auto', wasmUrls: [jsdelivrWasm], jsBaseUrls: [jsdelivrJs] };
  }
  if (lower === 'unpkg') {
    return { mode: 'auto', wasmUrls: [unpkgWasm], jsBaseUrls: [unpkgJs] };
  }
  if (/\.wasm(?:[?#]|$)/i.test(value) || value.includes('{file}')) {
    return { mode: 'wasm', wasmUrls: [value.replace(/\{file\}/g, wasmFile)], jsBaseUrls: [] };
  }
  const base = value.replace(/\/+$/, '');
  return {
    mode: 'auto',
    wasmUrls: [`${base}/${wasmFile}`],
    jsBaseUrls: [base],
  };
}

function getCurrentSetting() {
  return String(Globals.env?.DAN_ANY_BACKEND ?? Globals.env?.DAN_ANY_WASM_URL ?? '').trim();
}

function ensureSessionConfig() {
  const setting = getCurrentSetting();
  if (cachedSetting !== setting) {
    cachedSetting = setting;
    wasmAbiPromise = null;
    jsComponents = new Map();
    activeBackend = null;
  }
  return parseBackendConfig(setting);
}

// ---- Minimal Protobuf wire codec (zero external dependencies) ----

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
  if (typeof value === 'bigint') {
    let v = value;
    while (v >= 0x80n) {
      bytes.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    bytes.push(Number(v));
  } else {
    let v = value >>> 0;
    while (v >= 0x80) {
      bytes.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    bytes.push(v);
  }
  return Uint8Array.from(bytes);
}

function encodeSint64(value) {
  const v = BigInt(Math.trunc(value));
  return encodeVarint(v >= 0n ? (v << 1n) : (((-v) << 1n) - 1n));
}

function fieldVarint(fieldNum, value) {
  return concatBytes([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function fieldSint64(fieldNum, value) {
  return concatBytes([encodeVarint((fieldNum << 3) | 0), encodeSint64(value)]);
}

function fieldBytes(fieldNum, bytes) {
  return concatBytes([encodeVarint((fieldNum << 3) | 2), encodeVarint(bytes.length), bytes]);
}

function fieldString(fieldNum, str) {
  return fieldBytes(fieldNum, stringToUtf8Bytes(str));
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

function decodeResponse(bytes) {
  let status = 0;
  let error = '';
  let data = new Uint8Array(0);
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 0) status = Number(val);
    else if (field === 2 && wire === 2) error = utf8BytesToString(val);
    else if (field === 4 && wire === 2) {
      forEachField(val, (innerField, innerWire, innerVal) => {
        if (innerField === 1 && innerWire === 2) data = innerVal;
      });
    }
  });
  return { status, error, data };
}

function encodePluginRequest(pluginId, method, payload, config) {
  const parts = [fieldString(1, pluginId), fieldString(2, method), fieldBytes(3, payload)];
  if (config && config.length > 0) parts.push(fieldBytes(4, config));
  return concatBytes(parts);
}

function decodePluginResponse(bytes) {
  let status = 0;
  let outputBundle = new Uint8Array(0);
  let report = new Uint8Array(0);
  let error = '';
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 0) status = Number(val);
    else if (field === 2 && wire === 2) outputBundle = val;
    else if (field === 3 && wire === 2) report = val;
    else if (field === 4 && wire === 2) error = utf8BytesToString(val);
  });
  return { status, outputBundle, report, error };
}

function decodeLikeCountReport(bytes) {
  const likes = new Map();
  forEachField(bytes, (field, wire, val) => {
    if (field !== 1 || wire !== 2) return;
    let recordId = '';
    let likeCount = 0;
    forEachField(val, (ef, ew, ev) => {
      if (ef === 1 && ew === 2) recordId = utf8BytesToString(ev);
      else if (ef === 2 && ew === 0) likeCount = Number(ev);
    });
    if (recordId) likes.set(recordId, likeCount);
  });
  return likes;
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

function decodeDanmakuBundleRecords(bytes) {
  const records = [];
  forEachField(bytes, (field, wire, val) => {
    if (field === 1 && wire === 2) records.push(decodeDanmakuRecord(val));
  });
  return records;
}

// ---- Dynamic WASM Backend (Scalar ABI v1) ----

async function instantiateWasm(bytes) {
  if (bytes.length < 4 || WASM_MAGIC.some((b, idx) => bytes[idx] !== b)) {
    throw new Error('Invalid WebAssembly magic bytes');
  }
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const e = instance.exports;
  if (typeof e?.dan_any_abi_version !== 'function' || typeof e?.dan_any_process !== 'function') {
    throw new Error('Missing dan-any scalar ABI exports');
  }
  const version = e.dan_any_abi_version();
  if (version !== ABI_VERSION) {
    throw new Error(`Unsupported dan-any ABI version: ${version}`);
  }
  return {
    process(request) {
      e.dan_any_release();
      const cap = e.dan_any_alloc(request.length);
      if (cap !== request.length) throw new Error(`dan-any alloc mismatch: ${cap}/${request.length}`);
      for (let i = 0; i < request.length; i++) e.dan_any_input_write_byte(i, request[i]);
      const status = e.dan_any_process(request.length);
      if (status !== 0) throw new Error(`dan-any ABI transport error: ${status}`);
      const len = e.dan_any_result_len();
      const out = new Uint8Array(len);
      for (let i = 0; i < len; i++) out[i] = e.dan_any_result_read_byte(i);
      return out;
    },
  };
}

async function loadWasmAbi(config) {
  if (!supportsWasm() || !config.wasmUrls.length) return null;
  const cacheKey = `wasm:${supportsWasmGc() ? 'gc' : 'linear'}:${config.wasmUrls[0]}`;
  const cachedB64 = readSharedCache(cacheKey);
  if (cachedB64) {
    try {
      const abi = await instantiateWasm(base64ToBytes(cachedB64));
      activeBackend = 'forward-wasm';
      return abi;
    } catch {
      // Cache corrupted or incompatible; re-fetch below.
    }
  }

  let lastError = null;
  for (const url of config.wasmUrls) {
    try {
      const response = await httpGet(url, { base64Data: true, timeout: 15000 });
      const status = Number(response?.statusCode ?? response?.status ?? 200);
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
      let bytes = null;
      let rawB64 = null;
      if (response?.data instanceof Uint8Array) bytes = response.data;
      else if (response?.data instanceof ArrayBuffer) bytes = new Uint8Array(response.data);
      else if (typeof response?.data === 'string' && response.data.length > 0) {
        rawB64 = response.data;
        bytes = base64ToBytes(rawB64);
      }
      if (!bytes || bytes.length < 4) throw new Error('Empty WASM response');
      const abi = await instantiateWasm(bytes);
      if (rawB64) writeSharedCache(cacheKey, rawB64);
      activeBackend = 'forward-wasm';
      log('info', `[Forward] [dan-any] WASM 后端已就绪: ${url}`);
      return abi;
    } catch (error) {
      lastError = error;
    }
  }
  log('warn', `[Forward] [dan-any] WASM 加载失败: ${lastError?.message || lastError}`);
  return null;
}

async function getWasmAbi(config) {
  if (config.mode === 'js' || config.mode === 'off') return null;
  if (!wasmAbiPromise) wasmAbiPromise = loadWasmAbi(config);
  return wasmAbiPromise;
}

function callWasmComponent(abi, componentId, payload, config) {
  const innerParts = [fieldString(1, componentId), fieldBytes(2, payload)];
  if (config && config.length > 0) innerParts.push(fieldBytes(4, config));
  const req = fieldBytes(8, concatBytes(innerParts));
  const resp = decodeResponse(abi.process(req));
  if (resp.status !== 0) {
    throw new Error(`dan-any ABI error ${resp.status}: ${resp.error}`);
  }
  return resp.data;
}

// ---- Dynamic Pure-JS Backend (On-Demand Standalone Component Loader) ----

class LocalTextEncoder {
  encode(str) {
    return stringToUtf8Bytes(String(str ?? ''));
  }
}

class LocalTextDecoder {
  decode(input) {
    if (!input) return '';
    if (input instanceof Uint8Array) return utf8BytesToString(input);
    if (ArrayBuffer.isView(input)) return utf8BytesToString(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    if (input instanceof ArrayBuffer) return utf8BytesToString(new Uint8Array(input));
    return '';
  }
}

function makeModuleNamespace(getters) {
  const ns = Object.setPrototypeOf({}, null);
  for (const key in getters) {
    Object.defineProperty(ns, key, { get: getters[key], enumerable: true });
  }
  return ns;
}

function evalRolldownComponent(code) {
  const bindings = Object.create(null);
  let rest = String(code || '');
  const kwImport = ['imp', 'ort'].join('');
  const kwExport = ['exp', 'ort'].join('');
  const importRe = new RegExp(`^\\s*${kwImport}(?:\\s*\\{([^}]*)\\}\\s*from\\s*)?["']([^"']+)["']\\s*;\\s*`);
  let match;
  while ((match = rest.match(importRe))) {
    const specList = match[1] || '';
    const fromPath = match[2];
    const isRuntime = fromPath.includes('rolldown-runtime');
    for (const part of specList.split(',').map(s => s.trim()).filter(Boolean)) {
      const pieces = part.split(/\s+as\s+/);
      const localName = (pieces[1] || pieces[0]).trim();
      bindings[localName] = isRuntime ? makeModuleNamespace : (() => {});
    }
    rest = rest.slice(match[0].length);
  }

  const exportMatch = rest.match(new RegExp(`${kwExport}\\s*\\{([^}]*)\\}\\s*;?\\s*$`));
  if (!exportMatch) throw new Error('Invalid dan-any JS module format');
  const returnEntries = exportMatch[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(part => {
      const pieces = part.split(/\s+as\s+/);
      const local = pieces[0].trim();
      const exported = (pieces[1] || local).trim();
      return `${JSON.stringify(exported)}:${local}`;
    })
    .join(',');

  const body = `${rest.slice(0, exportMatch.index)}\nreturn {${returnEntries}};`;
  const paramNames = Object.keys(bindings);
  const paramValues = paramNames.map(name => bindings[name]);
  const factory = new Function(...paramNames, 'TextEncoder', 'TextDecoder', body);
  const exportsObj = factory(...paramValues, LocalTextEncoder, LocalTextDecoder);

  if (exportsObj?.component && typeof exportsObj.component === 'object') {
    return exportsObj.component;
  }
  for (const val of Object.values(exportsObj || {})) {
    if (val && typeof val === 'object' && (typeof val.component_import === 'function' || typeof val.component_call === 'function')) {
      return val;
    }
  }
  throw new Error('dan-any JS module missing component export');
}

async function fetchJsText(relPath, baseUrls) {
  const cacheKey = `js:${baseUrls[0]}:${relPath}`;
  const cached = readSharedCache(cacheKey);
  if (cached) return cached;

  let lastError = null;
  for (const base of baseUrls) {
    const url = `${base}/${relPath}`;
    try {
      const response = await httpGet(url, { timeout: 15000 });
      const status = Number(response?.statusCode ?? response?.status ?? 200);
      if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
      const text = typeof response?.data === 'string' ? response.data : '';
      if (!text || text.trimStart().startsWith('<')) throw new Error('Invalid JS response');
      writeSharedCache(cacheKey, text);
      return text;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(`Failed to fetch JS module: ${relPath}`);
}

async function loadJsComponent(id, isPlugin, config) {
  if (!config.jsBaseUrls.length) return null;
  let task = jsComponents.get(id);
  if (!task) {
    task = (async () => {
      const subpath = isPlugin ? PLUGIN_SUBPATHS[id] : ADAPTER_SUBPATHS[id];
      if (!subpath) return null;
      let code = await fetchJsText(subpath, config.jsBaseUrls);
      if (isPlugin) {
        const slug = id.replace(/^dan_any\.plugin\./, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const chunkMatch = code.match(new RegExp(`from\\s*["']\\.\\.\\/\\.\\.\\/\\.\\.\\/(${slug}-[^"']+\\.js)["']`));
        if (chunkMatch) {
          code = await fetchJsText(chunkMatch[1], config.jsBaseUrls);
        }
      }
      const component = evalRolldownComponent(code);
      if (!activeBackend) activeBackend = 'forward-js';
      log('info', `[Forward] [dan-any] 纯 JS 组件已就绪: ${id}`);
      return component;
    })().catch(error => {
      jsComponents.delete(id);
      log('warn', `[Forward] [dan-any] 纯 JS 组件加载失败 (${id}): ${error?.message || error}`);
      return null;
    });
    jsComponents.set(id, task);
  }
  return task;
}

// ---- Unified Execution (WASM first, dynamic pure-JS fallback) ----

async function getExecutor(config) {
  const abi = await getWasmAbi(config);
  if (abi) {
    return {
      async importAdapter(adapterId, payloadBytes) {
        return callWasmComponent(abi, adapterId, payloadBytes);
      },
      async exportAdapter(adapterId, bundleBytes, exportConfig) {
        return callWasmComponent(abi, `${adapterId}:export`, bundleBytes, exportConfig);
      },
      async runPlugin(pluginId, method, bundleBytes, pluginConfig) {
        const raw = callWasmComponent(abi, pluginId, encodePluginRequest(pluginId, method, bundleBytes, pluginConfig));
        const resp = decodePluginResponse(raw);
        if (resp.status !== 0) throw new Error(`dan-any plugin error ${resp.status}: ${resp.error}`);
        return resp;
      },
    };
  }
  if (config.mode === 'wasm' || !config.jsBaseUrls.length) return null;
  return {
    async importAdapter(adapterId, payloadBytes) {
      const comp = await loadJsComponent(adapterId, false, config);
      if (!comp || typeof comp.component_import !== 'function') return null;
      return comp.component_import(payloadBytes, 0n, new Uint8Array(0));
    },
    async exportAdapter(adapterId, bundleBytes, exportConfig) {
      const comp = await loadJsComponent(adapterId, false, config);
      if (!comp || typeof comp.component_export !== 'function') return null;
      return comp.component_export(bundleBytes, exportConfig || new Uint8Array(0));
    },
    async runPlugin(pluginId, method, bundleBytes, pluginConfig) {
      const comp = await loadJsComponent(pluginId, true, config);
      if (!comp || typeof comp.component_call !== 'function') return null;
      const raw = comp.component_call(encodePluginRequest(pluginId, method, bundleBytes, pluginConfig));
      const resp = decodePluginResponse(raw);
      if (resp.status !== 0) throw new Error(`dan-any plugin error ${resp.status}: ${resp.error}`);
      return resp;
    },
  };
}

function placementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  return 1;
}

export function getDanAnyBackend() {
  return activeBackend;
}

export async function parseDanAny() {
  return null;
}

export async function importSourceDanAny(adapterId, input, options = {}) {
  const config = ensureSessionConfig();
  if (config.mode === 'off') return null;
  const exec = await getExecutor(config);
  if (!exec) return null;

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

  let bundleBytes = await exec.importAdapter(adapterId, payloadBytes);
  if (!bundleBytes) return null;

  if (Number.isFinite(adDurationMs) && adDurationMs > 0) {
    const offsetCfg = fieldSint64(4, -Math.trunc(adDurationMs));
    const offsetResp = await exec.runPlugin(AD_OFFSET_PLUGIN_ID, 'apply', bundleBytes, offsetCfg);
    if (offsetResp?.outputBundle?.length > 0) {
      bundleBytes = offsetResp.outputBundle;
    }
  }

  let likesMap = new Map();
  if (extractLikes) {
    const likeResp = await exec.runPlugin(WEIGHT_FORMULA_PLUGIN_ID, 'extract_like_counts', bundleBytes);
    if (likeResp?.report?.length > 0) {
      likesMap = decodeLikeCountReport(likeResp.report);
    }
  }

  const records = decodeDanmakuBundleRecords(bundleBytes);
  const results = [];
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.positionMs === undefined) continue;
    if (!record.text.trim()) continue;

    const time = record.positionMs / 1000;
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
        positionMs: record.positionMs,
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
  const config = ensureSessionConfig();
  if (config.mode === 'off') return null;
  const exec = await getExecutor(config);
  if (!exec) return null;

  const inputBytes = stringToUtf8Bytes(JSON.stringify({
    count: danmuData.comments.length,
    comments: danmuData.comments,
  }));
  const bundleBytes = await exec.importAdapter(DDPLAY_ADAPTER_ID, inputBytes);
  if (!bundleBytes) return null;

  if (format === 'xml') {
    const cfg = concatBytes([fieldVarint(1, 2), fieldVarint(5, 1)]);
    const out = await exec.exportAdapter(BILI_XML_ADAPTER_ID, bundleBytes, cfg);
    return out ? { type: 'xml', data: utf8BytesToString(out) } : null;
  }
  if (format === 'bili.xml') {
    const out = await exec.exportAdapter(BILI_XML_ADAPTER_ID, bundleBytes);
    return out ? { type: 'xml', data: utf8BytesToString(out) } : null;
  }
  if (format === 'ddplay.json') {
    const cfg = fieldVarint(6, 1);
    const out = await exec.exportAdapter(DDPLAY_ADAPTER_ID, bundleBytes, cfg);
    return out ? { type: 'json', data: JSON.parse(utf8BytesToString(out)) } : null;
  }
  return null;
}
