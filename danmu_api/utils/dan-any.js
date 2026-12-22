import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { adapterCatalog } from '@dan-uni/dan-any/adapters/catalog';
import { log } from './log-util.js';
import { runWithTrace } from './pipeline-trace.js';

const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';
const ASS_ADAPTER_ID = 'dan_any.adapter.generic-ass';
const TIMELINE_PLUGIN_ID = 'dan_any.plugin.timeline';
const NATIVE_DOWNGRADE_PLUGIN_ID = 'dan_any.plugin.native-downgrade';
const WEIGHT_FORMULA_PLUGIN_ID = 'dan_any.plugin.weight-formula';

const WASM_GC_PROBE = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x5f, 0x01, 0x7f, 0x00,
]);

const JS_PLUGIN_LOADERS = {
  [TIMELINE_PLUGIN_ID]: () => import('@dan-uni/dan-any/plugins/timeline'),
  [NATIVE_DOWNGRADE_PLUGIN_ID]: () => import('@dan-uni/dan-any/plugins/native-downgrade'),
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

const danAnySessionStorage = new AsyncLocalStorage();
const lifecycleContextStorage = new AsyncLocalStorage();
const directCaptureStorage = new AsyncLocalStorage();
const nodeRequire = createRequire(import.meta.url);
const pendingBackgroundTasks = new Map();
const pendingBackgroundTimers = new Set();
const backgroundTaskQueue = [];
let backgroundTaskRunning = false;

const MiB = 1024 * 1024;
const LOW_MEMORY_LIMIT_MB = 1024;
const BALANCED_MEMORY_LIMIT_MB = 2048;
const MAX_BACKGROUND_QUEUE_SIZE = 4;
const DEFAULT_RSS_PRESSURE_RATIO = 0.7;
const BALANCED_MAX_FULL_COMMENTS = 15000;
const FULL_TASK_BYTES_PER_COMMENT = 9 * 1024;
const FULL_TASK_HEAP_RESERVE_RATIO = 0.1;

let testBackendOverride = null;
let testHostProfileOverride = null;
let testMemoryUsageOverride = null;
let cachedHostProfile = null;
let configuredMode = 'auto';
let configuredBackend = 'auto';
let configuredNativeDowngrade = 'raw_text';
let configuredExportEmbed = 'default';
let wasmRuntimePromise = null;
let jsRuntimePromise = null;
let activeBackend = null;
let jsLitePromise = null;
let wasmLitePromise = null;

function effectivePreferredBackend() {
  return testBackendOverride ?? configuredBackend;
}

function readCgroupMemoryLimitBytes() {
  const proc = globalThis.process;
  try {
    const fs = typeof proc?.getBuiltinModule === 'function'
      ? proc.getBuiltinModule('node:fs')
      : nodeRequire('node:fs');
    for (const filePath of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
      if (!fs.existsSync(filePath)) continue;
      const raw = String(fs.readFileSync(filePath, 'utf8')).trim();
      if (!raw || raw === 'max') continue;
      const bytes = Number(raw);
      // Linux cgroup v1 无限制时常为 ~9e18，大于 1 PiB 视为未设置上限
      if (Number.isFinite(bytes) && bytes >= 64 * MiB && bytes < 1024 * 1024 * 1024 * MiB) {
        return bytes;
      }
    }
  } catch {}
  return null;
}

function readV8HeapStatistics() {
  const proc = globalThis.process;
  if (typeof proc?.versions?.node !== 'string') return null;
  try {
    const v8 = typeof proc.getBuiltinModule === 'function'
      ? proc.getBuiltinModule('node:v8')
      : nodeRequire('node:v8');
    const stats = v8.getHeapStatistics?.();
    return Number.isFinite(stats?.heap_size_limit) && stats.heap_size_limit > 0
      ? stats
      : null;
  } catch {
    return null;
  }
}

function detectHostResourceProfileUncached() {
  if (globalThis.navigator?.userAgent === 'Cloudflare-Workers') {
    return { tier: 'constrained', memoryLimitMB: 128, cpuCount: 1, runtime: 'workers' };
  }
  const proc = globalThis.process;
  if (typeof proc?.versions?.node !== 'string') {
    return { tier: 'constrained', memoryLimitMB: 256, cpuCount: 1, runtime: 'edge' };
  }

  let totalMemBytes = null;
  let cpuCount = 1;
  try {
    const os = typeof proc.getBuiltinModule === 'function'
      ? proc.getBuiltinModule('node:os')
      : nodeRequire('node:os');
    totalMemBytes = os.totalmem();
    cpuCount = typeof os.availableParallelism === 'function'
      ? os.availableParallelism()
      : (Array.isArray(os.cpus?.()) ? os.cpus().length : 1);
  } catch {}

  const cgroupBytes = readCgroupMemoryLimitBytes();
  let effectiveBytes = totalMemBytes;
  if (cgroupBytes !== null) {
    effectiveBytes = effectiveBytes !== null ? Math.min(effectiveBytes, cgroupBytes) : cgroupBytes;
  }

  const heapStats = readV8HeapStatistics();
  if (heapStats) {
    effectiveBytes = effectiveBytes !== null
      ? Math.min(effectiveBytes, heapStats.heap_size_limit)
      : heapStats.heap_size_limit;
  }

  const memoryLimitMB = effectiveBytes !== null ? Math.round(effectiveBytes / MiB) : 512;
  const heapLimitMB = heapStats ? Math.round(heapStats.heap_size_limit / MiB) : null;
  const tier = (memoryLimitMB <= LOW_MEMORY_LIMIT_MB || cpuCount <= 1)
    ? 'constrained'
    : (memoryLimitMB <= BALANCED_MEMORY_LIMIT_MB || cpuCount <= 2)
      ? 'balanced'
      : 'high';

  return { tier, memoryLimitMB, heapLimitMB, cpuCount, runtime: 'node' };
}

export function getHostResourceProfile() {
  if (testHostProfileOverride) return testHostProfileOverride;
  if (!cachedHostProfile) {
    cachedHostProfile = detectHostResourceProfileUncached();
  }
  return cachedHostProfile;
}

export function setHostResourceProfileForTest(profile = null) {
  testHostProfileOverride = profile;
  if (profile === null) cachedHostProfile = null;
}

export function setMemoryUsageForTest(fn = null) {
  testMemoryUsageOverride = fn;
}

export function isMemoryUnderPressure(profile = getHostResourceProfile(), thresholdRatio = DEFAULT_RSS_PRESSURE_RATIO) {
  const memFn = testMemoryUsageOverride || (typeof process !== 'undefined' && typeof process.memoryUsage === 'function' ? () => process.memoryUsage() : null);
  if (!memFn || !profile?.memoryLimitMB) return false;
  try {
    const usage = memFn();
    const rssMB = (usage?.rss || 0) / MiB;
    return rssMB >= profile.memoryLimitMB * thresholdRatio;
  } catch {
    return false;
  }
}

export function canFitDanAnyFullTask(commentCount, profile = getHostResourceProfile()) {
  if (!Number.isFinite(commentCount) || commentCount <= 0) return true;
  const memoryUsage = testMemoryUsageOverride
    ? testMemoryUsageOverride()
    : (typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
      ? process.memoryUsage()
      : null);
  if (!memoryUsage) return false;

  const estimatedBytes = Math.ceil(commentCount * FULL_TASK_BYTES_PER_COMMENT);
  let checkedBudget = false;
  if (Number.isFinite(profile?.heapLimitMB) && profile.heapLimitMB > 0) {
    const usedHeapBytes = Number.isFinite(memoryUsage.heapUsed)
      ? memoryUsage.heapUsed
      : memoryUsage.rss;
    if (!Number.isFinite(usedHeapBytes)) return false;
    const heapLimitBytes = profile.heapLimitMB * MiB;
    const reserveBytes = Math.ceil(heapLimitBytes * FULL_TASK_HEAP_RESERVE_RATIO);
    if (estimatedBytes + usedHeapBytes + reserveBytes > heapLimitBytes) return false;
    checkedBudget = true;
  }
  if (Number.isFinite(profile?.memoryLimitMB) && profile.memoryLimitMB > 0) {
    const usedMemoryBytes = Number.isFinite(memoryUsage.rss)
      ? memoryUsage.rss
      : memoryUsage.heapUsed;
    if (!Number.isFinite(usedMemoryBytes)) return false;
    const memoryLimitBytes = profile.memoryLimitMB * MiB;
    const reserveBytes = Math.ceil(memoryLimitBytes * FULL_TASK_HEAP_RESERVE_RATIO);
    if (estimatedBytes + usedMemoryBytes + reserveBytes > memoryLimitBytes) return false;
    checkedBudget = true;
  }
  return checkedBudget;
}

export function resolveEffectiveDanAnyMode(requestedMode = configuredMode, profile = getHostResourceProfile()) {
  const mode = String(requestedMode || configuredMode || 'auto').toLowerCase();
  if (mode === 'lite' || mode === 'full' || mode === 'dual') return mode;
  return profile.tier === 'constrained' ? 'lite' : 'dual';
}

export function shouldAllowBackgroundFullUpgrade(commentCount = 0, profile = getHostResourceProfile()) {
  if (profile.tier === 'constrained') return false;
  if (profile.tier === 'balanced' && commentCount > BALANCED_MAX_FULL_COMMENTS) return false;
  const ratio = profile.tier === 'balanced' ? 0.6 : DEFAULT_RSS_PRESSURE_RATIO;
  if (isMemoryUnderPressure(profile, ratio)) return false;
  return true;
}

export function configureDanAny({
  mode,
  backend,
  nativeDowngrade,
  exportEmbed,
} = {}) {
  if (mode === 'auto' || mode === 'dual' || mode === 'lite' || mode === 'full') {
    configuredMode = mode;
  }
  if (backend === 'auto' || backend === 'wasm' || backend === 'js') {
    configuredBackend = backend;
  }
  if (nativeDowngrade === 'raw_text' || nativeDowngrade === 'drop' || nativeDowngrade === 'off') {
    configuredNativeDowngrade = nativeDowngrade;
  }
  if (exportEmbed === 'default' || exportEmbed === 'embed' || exportEmbed === 'lossy' || exportEmbed === 'none') {
    configuredExportEmbed = exportEmbed;
  }
}

function supportsWasmGc() {
  try {
    return typeof WebAssembly !== 'undefined' && WebAssembly.validate(WASM_GC_PROBE);
  } catch {
    return false;
  }
}

function canLoadWasm() {
  if (typeof WebAssembly === 'undefined') return false;
  if (globalThis.navigator?.userAgent === 'Cloudflare-Workers') return false;
  return true;
}

function detectRuntimeWasmCapability() {
  if (!canLoadWasm()) return 'none';
  return supportsWasmGc() ? 'wasm-gc' : 'wasm-linear';
}

function isBinaryAdapter(adapterId) {
  if (!adapterId) return false;
  const canonical = adapterId.startsWith('dan_any.adapter.')
    ? adapterId
    : `dan_any.adapter.${adapterId}`;
  const entry = ADAPTER_BY_ID.get(canonical);
  return entry ? resolveResultType(entry) === 'binary' : false;
}

function isAssAdapter(adapterId) {
  return adapterId === ASS_ADAPTER_ID || adapterId === 'generic-ass';
}

export function selectDanAnyBackend({
  engine = 'full',
  op = 'import',
  adapterId = '',
  isObjectInput = false,
  capability = detectRuntimeWasmCapability(),
  hostProfile = getHostResourceProfile(),
} = {}) {
  const preferred = effectivePreferredBackend();
  if (preferred === 'wasm') return 'wasm';
  if (preferred === 'js') return 'js';

  // 低内存/低配设备（≤ 1024 MiB 或单核或 Workers）始终避免预热/加载任何 WASM 模块，防止常驻与峰值 OOM
  if (hostProfile?.tier === 'constrained') {
    return 'js';
  }

  if (engine === 'full') {
    // Full WASM 仅在支持 WasmGC 且内存未承压时启用；线性 WASM 内存只涨不还且更慢，走 JS
    if (capability !== 'wasm-gc') return 'js';
    return isMemoryUnderPressure(hostProfile) ? 'js' : 'wasm';
  }

  if (capability === 'none') return 'js';

  // 中配设备若不支持 WasmGC 或内存偏紧，Lite 侧不额外预热线性 WASM，复用已加载的 Lite JS 省内存
  if (hostProfile?.tier === 'balanced' && (capability !== 'wasm-gc' || isMemoryUnderPressure(hostProfile, 0.6))) {
    return 'js';
  }

  if (op === 'import') {
    if (isObjectInput) return 'js';
    return isBinaryAdapter(adapterId) ? 'wasm' : 'js';
  }

  if (op === 'export') {
    if (isAssAdapter(adapterId) || isBinaryAdapter(adapterId)) return 'wasm';
    return 'js';
  }

  if (op === 'transcode') {
    return 'wasm';
  }

  return 'js';
}

function getJsLiteRuntime() {
  if (!jsLitePromise) {
    jsLitePromise = import('@dan-uni/dan-any/lite').catch(error => {
      jsLitePromise = null;
      throw error;
    });
  }
  return jsLitePromise;
}

function getWasmLiteRuntime() {
  if (!wasmLitePromise) {
    wasmLitePromise = import('@ani-uni/dan-any/lite')
      .then(async mod => {
        await mod.readyLite();
        return mod;
      })
      .catch(error => {
        wasmLitePromise = null;
        throw error;
      });
  }
  return wasmLitePromise;
}

async function getLiteRuntimeForTask(task) {
  const backend = selectDanAnyBackend({ ...task, engine: 'lite' });
  if (backend === 'wasm') {
    if (testBackendOverride === 'wasm') {
      return { backend: 'wasm', lite: await getWasmLiteRuntime() };
    }
    try {
      return { backend: 'wasm', lite: await getWasmLiteRuntime() };
    } catch (error) {
      log('warn', `[system] [dan-any] Lite WASM backend unavailable (${error?.message || error}); falling back to JS lite`);
    }
  }
  return { backend: 'js', lite: await getJsLiteRuntime() };
}

async function createWasmRuntime() {
  const [pkg, timelinePb, nativeDowngradePb, weightFormulaPb] = await Promise.all([
    import('@ani-uni/dan-any'),
    import('@ani-uni/dan-any/gen/dan_any/v3/timeline_pb.js'),
    import('@ani-uni/dan-any/gen/dan_any/v3/native_downgrade_pb.js'),
    import('@ani-uni/dan-any/gen/dan_any/v3/weight_formula_pb.js'),
  ]);
  const client = await pkg.createClient();
  return {
    backend: 'wasm',
    pkg,
    timelinePb,
    nativeDowngradePb,
    weightFormulaPb,
    client,
    async ensureAdapter() {},
    async ensurePlugin() {},
    async ensureAdaptersForDetect() {},
    async ensureAllAdapters() {},
  };
}

async function createJsRuntime() {
  const [pkg, timelinePb, nativeDowngradePb, weightFormulaPb] = await Promise.all([
    import('@dan-uni/dan-any'),
    import('@dan-uni/dan-any/gen/dan_any/v3/timeline_pb.js'),
    import('@dan-uni/dan-any/gen/dan_any/v3/native_downgrade_pb.js'),
    import('@dan-uni/dan-any/gen/dan_any/v3/weight_formula_pb.js'),
  ]);
  const client = pkg.createClient();
  const loadedModules = new Map();
  const registeredAdapters = new Set();
  const pendingPlugins = new Map();

  function loadAdapterModule(adapterId) {
    let task = loadedModules.get(adapterId);
    if (!task) {
      const loader = JS_ADAPTER_LOADERS[adapterId];
      if (!loader) throw new Error(`Unsupported dan-any adapter: ${adapterId}`);
      task = loader().catch(error => {
        loadedModules.delete(adapterId);
        throw error;
      });
      loadedModules.set(adapterId, task);
    }
    return task;
  }

  async function ensureAdapter(adapterId) {
    if (registeredAdapters.has(adapterId)) return;
    const mod = await loadAdapterModule(adapterId);
    if (!registeredAdapters.has(adapterId)) {
      client.use(mod.component);
      registeredAdapters.add(adapterId);
    }
  }

  async function ensureAdaptersInOrder(entries) {
    const mods = await Promise.all(entries.map(entry => loadAdapterModule(entry.adapterId)));
    for (let i = 0; i < entries.length; i++) {
      const adapterId = entries[i].adapterId;
      if (!registeredAdapters.has(adapterId)) {
        client.use(mods[i].component);
        registeredAdapters.add(adapterId);
      }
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
    await ensureAdaptersInOrder(targets);
  }

  async function ensureAllAdapters() {
    await ensureAdaptersInOrder(adapterCatalog);
  }

  return {
    backend: 'js',
    pkg,
    timelinePb,
    nativeDowngradePb,
    weightFormulaPb,
    client,
    ensureAdapter,
    ensurePlugin,
    ensureAdaptersForDetect,
    ensureAllAdapters,
  };
}

function getWasmFullRuntime() {
  if (!wasmRuntimePromise) {
    wasmRuntimePromise = createWasmRuntime().catch(error => {
      wasmRuntimePromise = null;
      throw error;
    });
  }
  return wasmRuntimePromise;
}

function getJsFullRuntime() {
  if (!jsRuntimePromise) {
    jsRuntimePromise = createJsRuntime().catch(error => {
      jsRuntimePromise = null;
      throw error;
    });
  }
  return jsRuntimePromise;
}

async function getRuntime() {
  const preferred = effectivePreferredBackend();
  if (preferred === 'wasm') {
    if (testBackendOverride === 'wasm') {
      const runtime = await getWasmFullRuntime();
      activeBackend = runtime.backend;
      return runtime;
    }
    try {
      const runtime = await getWasmFullRuntime();
      activeBackend = runtime.backend;
      return runtime;
    } catch (error) {
      log('warn', `[system] [dan-any] WASM backend unavailable (${error?.message || error}); falling back to JS backend`);
    }
  }
  if (preferred === 'js') {
    const runtime = await getJsFullRuntime();
    activeBackend = runtime.backend;
    return runtime;
  }
  if (selectDanAnyBackend({ engine: 'full', op: 'import' }) === 'wasm') {
    try {
      const runtime = await getWasmFullRuntime();
      activeBackend = runtime.backend;
      return runtime;
    } catch (error) {
      log('warn', `[system] [dan-any] WASM backend unavailable (${error?.message || error}); falling back to JS backend`);
    }
  }
  const runtime = await getJsFullRuntime();
  activeBackend = runtime.backend;
  return runtime;
}

export function getDanAnyBackend() {
  return activeBackend;
}

export function setDanAnyBackendForTest(mode = 'auto') {
  testBackendOverride = mode === 'auto' ? null : mode;
  activeBackend = null;
}

export function runWithLifecycleContext(lifecycleContext, fn) {
  return lifecycleContextStorage.run(lifecycleContext || null, fn);
}

export function getActiveLifecycleContext() {
  return lifecycleContextStorage.getStore() || null;
}

export function getActiveDanAnyMode() {
  return danAnySessionStorage.getStore()?.mode || null;
}

export function getDanAnyDualTrackSession() {
  return danAnySessionStorage.getStore() || null;
}

export async function captureDanAnyDirectCalls(fn) {
  const context = { directCalls: [], suppressed: false };
  const result = await directCaptureStorage.run(context, fn);
  return { result, directCalls: context.directCalls };
}

export function withDanAnyDirectCaptureSuppressed(fn) {
  const current = directCaptureStorage.getStore();
  return directCaptureStorage.run({ ...current, suppressed: true }, fn);
}

export function runWithDanAnyMode(mode, fn) {
  return danAnySessionStorage.run({
    mode: mode === 'lite' ? 'lite' : 'full',
    upgradable: false,
    directCalls: [],
    fullBuilder: null,
    suppressDirectCapture: false,
  }, fn);
}

export async function runWithDanAnyDualTrack(fn) {
  const session = {
    mode: 'lite',
    upgradable: true,
    directCalls: [],
    fullBuilder: null,
    suppressDirectCapture: false,
  };
  const result = await danAnySessionStorage.run(session, fn);
  return { result, session };
}

export function registerDualTrackFullBuilder(builder) {
  const session = danAnySessionStorage.getStore();
  if (session && session.mode === 'lite' && session.upgradable && typeof builder === 'function') {
    session.fullBuilder = builder;
  }
}

function drainBackgroundTaskQueue() {
  if (backgroundTaskRunning || backgroundTaskQueue.length === 0) return;
  backgroundTaskRunning = true;
  const item = backgroundTaskQueue.shift();

  const timer = setTimeout(async () => {
    pendingBackgroundTimers.delete(timer);
    try {
      if (item.checkMemoryPressure && isMemoryUnderPressure(getHostResourceProfile(), item.pressureRatio)) {
        log('warn', `[system] [dan-any] 当前内存水位偏高，跳过后台全量计算 (${item.taskKey})`);
      } else if (
        item.estimatedCommentCount !== null
        && !canFitDanAnyFullTask(item.estimatedCommentCount)
      ) {
        log('warn', `[system] [dan-any] Full 任务预估超出当前 V8 堆预算，跳过 (${item.taskKey}, ${item.estimatedCommentCount} 条)`);
      } else {
        await runWithTrace(null, () => runWithDanAnyMode('full', item.taskFn));
      }
    } catch (error) {
      log('warn', `[system] [dan-any] 后台全量计算失败 (${item.taskKey}): ${error?.message || error}`);
    } finally {
      if (pendingBackgroundTasks.get(item.taskKey) === item.promise) {
        pendingBackgroundTasks.delete(item.taskKey);
      }
      item.resolve();
      backgroundTaskRunning = false;
      drainBackgroundTaskQueue();
    }
  }, 0);
  pendingBackgroundTimers.add(timer);
}

export function scheduleDanAnyBackgroundTask(taskKey, taskFn, options = {}) {
  if (!taskKey || typeof taskFn !== 'function') return null;
  const existing = pendingBackgroundTasks.get(taskKey);
  if (existing) return existing;

  // 有界串行队列：防止高并发下同时堆积多个持有大数组闭包的后台 Full 任务触发 1GB OOM
  while (backgroundTaskQueue.length >= MAX_BACKGROUND_QUEUE_SIZE) {
    const dropped = backgroundTaskQueue.shift();
    if (dropped) {
      log('warn', `[system] [dan-any] 后台任务队列已满，丢弃最早任务 (${dropped.taskKey})`);
      if (pendingBackgroundTasks.get(dropped.taskKey) === dropped.promise) {
        pendingBackgroundTasks.delete(dropped.taskKey);
      }
      dropped.resolve();
    }
  }

  const lifecycleContext = lifecycleContextStorage.getStore();
  let resolveTask;
  const promise = new Promise(resolve => {
    resolveTask = resolve;
  });

  const profile = getHostResourceProfile();
  const entry = {
    taskKey,
    taskFn,
    promise,
    resolve: resolveTask,
    checkMemoryPressure: options.checkMemoryPressure !== false,
    pressureRatio: options.pressureRatio ?? (profile.tier === 'balanced' ? 0.6 : DEFAULT_RSS_PRESSURE_RATIO),
    estimatedCommentCount: Number.isFinite(options.estimatedCommentCount)
      ? options.estimatedCommentCount
      : null,
  };

  pendingBackgroundTasks.set(taskKey, promise);
  backgroundTaskQueue.push(entry);
  drainBackgroundTaskQueue();

  if (typeof lifecycleContext?.waitUntil === 'function') {
    try {
      lifecycleContext.waitUntil(promise);
    } catch (error) {
      log('warn', `[system] [dan-any] waitUntil 注册失败 (${taskKey}): ${error?.message || error}`);
    }
  }
  return promise;
}

export async function waitForPendingDanAnyUpgrades() {
  while (pendingBackgroundTasks.size > 0) {
    await Promise.allSettled([...pendingBackgroundTasks.values()]);
  }
}

export function clearPendingDanAnyUpgrades() {
  for (const timer of pendingBackgroundTimers) {
    clearTimeout(timer);
  }
  pendingBackgroundTimers.clear();
  while (backgroundTaskQueue.length > 0) {
    const dropped = backgroundTaskQueue.shift();
    dropped?.resolve?.();
  }
  backgroundTaskRunning = false;
  pendingBackgroundTasks.clear();
}

export function getPendingDanAnyUpgradeCount() {
  return pendingBackgroundTasks.size;
}

export async function replayDirectDanAnyCalls(raw, directCalls) {
  if (!Array.isArray(raw) || !Array.isArray(directCalls) || directCalls.length === 0) return null;
  const itemToSlot = new Map();
  for (const call of directCalls) {
    for (const item of call.liteResult || []) {
      if (item && typeof item === 'object') itemToSlot.set(item, call);
    }
  }
  const hasMatchedItems = raw.some(item => item && typeof item === 'object' && itemToSlot.has(item));
  const hasOnlyEmptySlots = directCalls.every(call => (call.liteResult || []).length === 0);
  if (!hasMatchedItems && !hasOnlyEmptySlots) return null;

  const fullResults = new Map();
  for (const call of directCalls) {
    const parsed = await importSourceDanAny(call.adapterId, call.input, {
      ...call.options,
      mode: 'full',
    });
    fullResults.set(call, Array.isArray(parsed) ? parsed : (call.liteResult || []));
  }

  const emitted = new Set();
  const fullRaw = [];
  for (const item of raw) {
    const slot = item && typeof item === 'object' ? itemToSlot.get(item) : null;
    if (slot) {
      if (!emitted.has(slot)) {
        emitted.add(slot);
        fullRaw.push(...(fullResults.get(slot) || []));
      }
    } else {
      fullRaw.push(item);
    }
  }
  for (const call of directCalls) {
    if (!emitted.has(call) && (call.liteResult || []).length === 0) {
      fullRaw.push(...(fullResults.get(call) || []));
    }
  }
  return fullRaw;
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
  return '';
}

async function applyNativeDowngradeIfNeeded(runtime, bundleBytes, modeOverride) {
  if (!(bundleBytes instanceof Uint8Array) || bundleBytes.length === 0) return bundleBytes;
  const downgradeMode = modeOverride || configuredNativeDowngrade;
  if (downgradeMode === 'off') return bundleBytes;
  const { pkg, client, nativeDowngradePb } = runtime;
  const summary = client.batchSummary(bundleBytes, { include: ['advanced'] });
  if (!summary?.advancedRecords) return bundleBytes;
  await runtime.ensurePlugin(NATIVE_DOWNGRADE_PLUGIN_ID);
  const onUnparseable = downgradeMode === 'drop'
    ? nativeDowngradePb.NativeDowngradeUnparseable.DROP
    : nativeDowngradePb.NativeDowngradeUnparseable.RAW_TEXT;
  const downgradeCfg = pkg.toBinary(
    nativeDowngradePb.NativeDowngradeConfigSchema,
    pkg.create(nativeDowngradePb.NativeDowngradeConfigSchema, {
      target: nativeDowngradePb.NativeDowngradeTarget.TEXT,
      onUnparseable,
    }),
  );
  const downgradeResp = client.plugin(NATIVE_DOWNGRADE_PLUGIN_ID, 'apply', downgradeCfg, bundleBytes);
  return downgradeResp?.outputBundle?.length ? downgradeResp.outputBundle : bundleBytes;
}

function placementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  return 1;
}

function litePlacementToMode(placement) {
  if (placement === 4) return 4;
  if (placement === 3) return 5;
  if (placement === 2) return 6;
  return 1;
}

function formatGradientColorV2(gradient) {
  const stops = gradient?.stops;
  if (!Array.isArray(stops) || stops.length < 2) return undefined;
  return stops.map(stop => (stop.colorArgb >>> 0) & 0xFFFFFF).join(',');
}

function mapNormalizedItem({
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

async function importSourceDanAnyLite(adapterId, input, options) {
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
    postProcess,
  } = options;

  let records;
  const isObjectInput = typeof input !== 'string' && !(input instanceof Uint8Array);
  const { lite } = await getLiteRuntimeForTask({ op: 'import', adapterId, isObjectInput });
  if (isObjectInput) {
    records = typeof lite.importLiteObjectSync === 'function'
      ? lite.importLiteObjectSync(input, adapterId)
      : await lite.importLiteObject(input, adapterId);
  } else {
    records = typeof lite.importLiteSync === 'function'
      ? lite.importLiteSync(input, adapterId)
      : await lite.importLite(input, adapterId);
  }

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

    const mode = overrideMode ?? litePlacementToMode(rec.placement);
    const defaultColor = Number.isFinite(rec.colorRgb) ? (rec.colorRgb & 0xFFFFFF) : 0xFFFFFF;
    const color = overrideColor !== undefined ? overrideColor : defaultColor;
    const colorV2 = preserveGradient && Number.isFinite(rec.gradEndRgb) && rec.gradEndRgb >= 0
      ? `${defaultColor},${rec.gradEndRgb & 0xFFFFFF}`
      : undefined;
    const like = extractLikes && Number.isFinite(rec.likeCount) && rec.likeCount >= 0
      ? rec.likeCount
      : undefined;

    const item = mapNormalizedItem({
      record: rec,
      data: null,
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
    });
    if (item) results.push(item);
  }

  return typeof postProcess === 'function' ? postProcess(results) : results;
}

export async function importSourceDanAny(adapterId, input, options = {}) {
  if (input === null || input === undefined) return [];
  if (typeof input === 'string' && !input.trim()) return [];
  if (input instanceof Uint8Array && input.length === 0) return [];

  const session = danAnySessionStorage.getStore();
  const mode = options.mode || session?.mode || 'full';

  if (mode === 'lite') {
    const liteResults = await importSourceDanAnyLite(adapterId, input, options);
    const capture = directCaptureStorage.getStore();
    if (session && session.mode === 'lite' && session.upgradable && !capture?.suppressed) {
      const call = {
        adapterId,
        input,
        options: { ...options, mode: 'full' },
        liteResult: liteResults,
      };
      if (capture) capture.directCalls.push(call);
      else if (!session.suppressDirectCapture) session.directCalls.push(call);
    }
    return liteResults;
  }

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
    postProcess,
  } = options;

  const payload = typeof input === 'string' || input instanceof Uint8Array
    ? input
    : JSON.stringify(input);
  if (typeof payload === 'string' && !payload.trim()) return [];
  if (payload instanceof Uint8Array && payload.length === 0) return [];
  const countableInput = Array.isArray(input)
    ? input
    : (Array.isArray(input?.comments) ? input.comments : null);
  if (countableInput && !canFitDanAnyFullTask(countableInput.length)) {
    log('warn', `[system] [dan-any] Full 导入预估超出当前 V8 堆预算，跳过 (${countableInput.length} 条)`);
    throw new Error(`Full dan-any import exceeds the available heap budget (${countableInput.length} comments)`);
  }

  const runtime = await getRuntime();
  const { pkg, client, timelinePb, weightFormulaPb } = runtime;
  await runtime.ensureAdapter(adapterId);

  let bundleBytes = await client.importBytes(payload, adapterId);
  bundleBytes = await applyNativeDowngradeIfNeeded(runtime, bundleBytes);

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

    const modeValue = overrideMode ?? placementToMode(data?.appearance?.placement);
    const colorArgb = data?.appearance?.font?.colorArgb;
    const defaultColor = colorArgb !== undefined && colorArgb !== null ? ((colorArgb >>> 0) & 0xFFFFFF) : 16777215;
    const color = overrideColor !== undefined ? overrideColor : defaultColor;
    const colorV2 = preserveGradient ? formatGradientColorV2(data?.appearance?.font?.gradient) : undefined;
    const like = likesMap.has(record.id) ? likesMap.get(record.id) : undefined;

    const item = mapNormalizedItem({
      record,
      data,
      positionMs,
      mode: modeValue,
      color,
      text,
      like,
      colorV2,
      index,
      platformTag,
      sourceLabel,
      formatTime,
      rawRecordMapper,
    });
    if (item) results.push(item);
  }
  return typeof postProcess === 'function' ? postProcess(results) : results;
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
  let bundleBytes = await client.importBytes(input, adapterId, detectOpts);
  bundleBytes = await applyNativeDowngradeIfNeeded(runtime, bundleBytes);
  const bundle = runtime.pkg.fromBinary(runtime.pkg.v3.DanmakuBundleSchema, bundleBytes);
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

function resolveAssParams(envs) {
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

  return {
    playResX,
    playResY,
    fontName,
    scaledFontSize,
    outline,
    lineGap,
    sideMargin,
    opacity,
    scrollArea,
    bottomReservePx,
    scrollTimeMs,
    fixTimeMs,
    bold,
  };
}

function commentsToLiteRecords(comments, { forAss = false } = {}) {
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
    } else if (!Number.isFinite(time) || time < 0) {
      continue;
    }

    const placement = rawMode === 4 ? 4 : rawMode === 5 ? 3 : rawMode === 6 ? 2 : 1;
    const color = Number(parts[2]);
    const colorRgb = Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;

    let gradEndRgb = -1;
    if (typeof comment.color_v2 === 'string' && comment.color_v2.includes(',')) {
      const stops = comment.color_v2.split(',');
      const endColor = Number(stops[stops.length - 1]);
      if (Number.isInteger(endColor) && endColor >= 0 && endColor <= 0xFFFFFF && endColor !== colorRgb) {
        gradEndRgb = endColor;
      }
    }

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

async function convertAssLite(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const params = resolveAssParams(envs);
  const records = commentsToLiteRecords(danmuData.comments, { forAss: true });
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: ASS_ADAPTER_ID });
  const exportOpts = {
    assPlayResX: params.playResX,
    assPlayResY: params.playResY,
    assFontName: params.fontName,
    assBaseFontSize: params.scaledFontSize,
    assBold: params.bold,
    assOutline: params.outline,
    assOpacity: params.opacity,
    assBottomReservePx: params.bottomReservePx,
    assScrollArea: params.scrollArea,
    assScrollTimeMs: params.scrollTimeMs,
    assFixTimeMs: params.fixTimeMs,
    assLineGap: params.lineGap,
    assSideMargin: params.sideMargin,
    assDropOverflow: true,
    lossyMarker: false,
  };
  const data = typeof lite.exportLiteTextSync === 'function'
    ? lite.exportLiteTextSync(records, ASS_ADAPTER_ID, exportOpts)
    : await lite.exportLiteText(records, ASS_ADAPTER_ID, exportOpts);
  return { type: 'ass', data };
}

async function convertAss(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const params = resolveAssParams(envs);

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
      playResX: params.playResX,
      playResY: params.playResY,
      fontName: params.fontName,
      baseFontSize: params.scaledFontSize,
      fontSizeMode: pkg.ass.AssFontSizeMode.OVERRIDE,
      bold: params.bold,
      overrideBold: true,
      outline: params.outline,
      opacity: params.opacity,
      overrideOpacity: true,
      bottomReservePx: params.bottomReservePx,
      scrollArea: params.scrollArea,
      scrollTimeMs: params.scrollTimeMs,
      fixTimeMs: params.fixTimeMs,
      lineGap: params.lineGap,
      sideMargin: params.sideMargin,
      maxDelayMs: 0,
      dropOverflow: true,
      includeRaw: false,
    }),
  );
  const bytes = client.export(bundle, ASS_ADAPTER_ID, undefined, { config });
  return { type: 'ass', data: textDecoder.decode(bytes) };
}

async function convertLegacyXmlLite(danmuData) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const records = commentsToLiteRecords(danmuData.comments);
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: BILI_XML_ADAPTER_ID });
  const exportOpts = { biliXmlLegacyP8: true, lossyMarker: false };
  const data = typeof lite.exportLiteTextSync === 'function'
    ? lite.exportLiteTextSync(records, BILI_XML_ADAPTER_ID, exportOpts)
    : await lite.exportLiteText(records, BILI_XML_ADAPTER_ID, exportOpts);
  return { type: 'xml', data };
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
      lossyMarker: false,
    }),
  );
  const bytes = client.export(bundle, BILI_XML_ADAPTER_ID, undefined, { config });
  return { type: 'xml', data: textDecoder.decode(bytes) };
}

async function convertDanAnyLite(danmuData, format, envs = {}) {
  if (format === 'ass' || format === 'generic.ass') return convertAssLite(danmuData, envs);
  if (format === 'xml') return convertLegacyXmlLite(danmuData);

  const canonicalFormat = FORMAT_ALIASES[format] ?? format;
  const spec = FORMAT_SPEC_MAP.get(canonicalFormat);
  if (!spec) return null;
  if (!Array.isArray(danmuData?.comments)) return null;

  const records = commentsToLiteRecords(danmuData.comments);
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: spec.adapterId });
  const exportOpts = {
    ...(spec.adapterId === DDPLAY_ADAPTER_ID ? { ddplayEmitColorV2: true } : {}),
    lossyMarker: false,
  };
  const bytes = typeof lite.exportLiteSync === 'function'
    ? lite.exportLiteSync(records, spec.adapterId, exportOpts)
    : await lite.exportLite(records, spec.adapterId, exportOpts);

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

export async function convertDanAny(danmuData, format, envs = {}, options = {}) {
  if (typeof format !== 'string' || !format) return null;
  const mode = options.mode || getActiveDanAnyMode() || 'full';
  if (mode === 'lite') {
    return convertDanAnyLite(danmuData, format, envs);
  }
  if (Array.isArray(danmuData?.comments) && !canFitDanAnyFullTask(danmuData.comments.length)) {
    log('warn', `[system] [dan-any] Full 导出预估超出当前 V8 堆预算，跳过 (${danmuData.comments.length} 条)`);
    throw new Error(`Full dan-any export exceeds the available heap budget (${danmuData.comments.length} comments)`);
  }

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

  const exportEmbedSetting = envs?.danAnyExportEmbed || configuredExportEmbed;
  const exportConfigInit = {};
  if (spec.adapterId === DDPLAY_ADAPTER_ID) {
    exportConfigInit.ddplayEmitColorV2 = true;
  }
  if (exportEmbedSetting === 'embed') {
    exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.EMBED;
    exportConfigInit.lossyMarker = false;
  } else if (exportEmbedSetting === 'lossy') {
    exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.LOSSY;
  } else if (exportEmbedSetting === 'none') {
    exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.NONE;
    exportConfigInit.lossyMarker = false;
  }
  const exportOptions = Object.keys(exportConfigInit).length > 0
    ? {
        config: pkg.toBinary(
          pkg.adapterOptions.AdapterExportOptionsSchema,
          pkg.create(pkg.adapterOptions.AdapterExportOptionsSchema, exportConfigInit),
        ),
      }
    : undefined;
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
