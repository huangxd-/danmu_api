import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate, inflateRaw } from 'node:zlib';
import { adapterCatalog, FORMAT_ALIASES } from '@dan-uni/dan-any/adapters/catalog';
import { detectLiteSync, importLiteSync } from '@dan-uni/dan-any/lite/adapters/all';
import {
  ADAPTER_LOADERS,
  PLUGIN_LOADERS,
  selectAdapterIdsForFilename,
} from '@dan-uni/dan-any/lazy';
import {
  detectRuntimeProfile,
  detectWasmCapability,
  isMemoryUnderPressure as probeMemoryUnderPressure,
} from '@dan-uni/dan-any/runtime';
import { log } from './log-util.js';
import { runWithTrace } from './pipeline-trace.js';

const DDPLAY_ADAPTER_ID = 'dan_any.adapter.ddplay-json';
const BILI_XML_ADAPTER_ID = 'dan_any.adapter.bili-xml';
const ASS_ADAPTER_ID = 'dan_any.adapter.generic-ass';
const BINARY_ADAPTER_IDS = new Set(
  adapterCatalog.filter(entry => entry.payloadKind === 'binary').map(entry => entry.adapterId)
);
const TIMELINE_PLUGIN_ID = 'dan_any.plugin.timeline';
const NATIVE_DOWNGRADE_PLUGIN_ID = 'dan_any.plugin.native-downgrade';
const WEIGHT_FORMULA_PLUGIN_ID = 'dan_any.plugin.weight-formula';

function resolveBinaryFilename(format, entry) {
  const primaryExt = entry.primaryExtension || '.bin';
  return format.endsWith(primaryExt) ? format : `${format}${primaryExt}`;
}

const ADAPTER_BY_ID = new Map(adapterCatalog.map(entry => [entry.adapterId, entry]));

export const danAnyFormatCatalog = adapterCatalog
  .filter(entry => entry.canExport && entry.adapterId !== ASS_ADAPTER_ID)
  .map(entry => {
    const format = entry.shortFormat;
    const type = entry.payloadKind;
    return {
      format,
      adapterId: entry.adapterId,
      displayName: entry.displayName,
      type,
      contentType: type === 'text' ? `${entry.primaryMime || 'text/plain'}; charset=utf-8` : undefined,
      filename: type === 'binary' ? resolveBinaryFilename(format, entry) : undefined,
    };
  });

export const danAnyFormats = danAnyFormatCatalog.map(item => item.format);

const FORMAT_SPEC_MAP = new Map(danAnyFormatCatalog.map(item => [item.format, item]));

const textDecoder = new TextDecoder();

const danAnySessionStorage = new AsyncLocalStorage();
const lifecycleContextStorage = new AsyncLocalStorage();
const directCaptureStorage = new AsyncLocalStorage();
const pendingBackgroundTasks = new Map();
const pendingBackgroundTimers = new Set();
const backgroundTaskQueue = [];
let backgroundTaskRunning = false;

// Workers 运行时没有 import.meta.url，模块顶层直接 createRequire 会在启动校验阶段抛错
let nodeRequire;
function getNodeRequire() {
  if (nodeRequire === undefined) {
    try {
      nodeRequire = createRequire(import.meta.url || 'file:///worker.js');
    } catch {
      nodeRequire = null;
    }
  }
  return nodeRequire;
}

const MiB = 1024 * 1024;
const MAX_BACKGROUND_QUEUE_SIZE = 4;
const DEFAULT_RSS_PRESSURE_RATIO = 0.7;
const BALANCED_MAX_FULL_COMMENTS = 15000;
const FULL_TASK_BYTES_PER_COMMENT = 9 * 1024;
const FULL_TASK_HEAP_RESERVE_RATIO = 0.1;
const FULL_TASK_ABSOLUTE_BUDGET_BYTES = 2 * 1024 * MiB;
const DAN_ANY_JSON_WRAPPER_KEYS = new Set(['result', 'body', 'data', 'payload', 'comments', 'barrage_list']);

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

function readFallbackHeapLimitMB() {
  try {
    const require = getNodeRequire();
    if (!require) return undefined;
    const limit = require('node:v8').getHeapStatistics?.()?.heap_size_limit;
    return Number.isFinite(limit) && limit > 0 ? Math.round(limit / MiB) : undefined;
  } catch {
    return undefined;
  }
}

export function getHostResourceProfile() {
  if (testHostProfileOverride) return testHostProfileOverride;
  if (!cachedHostProfile) {
    const heapLimitMB = typeof process?.versions?.node === 'string'
      && typeof process.getBuiltinModule !== 'function'
      ? readFallbackHeapLimitMB()
      : undefined;
    cachedHostProfile = detectRuntimeProfile(heapLimitMB ? { heapLimitMB } : undefined);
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
  if (testMemoryUsageOverride) {
    if (!profile?.memoryLimitMB) return false;
    try {
      const usage = testMemoryUsageOverride();
      const rssPressure = (usage?.rss || 0) / MiB >= profile.memoryLimitMB * thresholdRatio;
      const heapPressure = Number.isFinite(profile.heapLimitMB)
        && (usage?.heapUsed || 0) / MiB >= profile.heapLimitMB * thresholdRatio;
      return rssPressure || heapPressure;
    } catch {
      return false;
    }
  }
  return probeMemoryUnderPressure(profile, thresholdRatio);
}

export function canFitDanAnyFullTask(commentCount, profile = getHostResourceProfile()) {
  if (!Number.isFinite(commentCount) || commentCount <= 0) return true;
  const memoryUsage = testMemoryUsageOverride
    ? testMemoryUsageOverride()
    : (typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
      ? process.memoryUsage()
      : null);
  const estimatedBytes = Math.ceil(commentCount * FULL_TASK_BYTES_PER_COMMENT);
  if (estimatedBytes > FULL_TASK_ABSOLUTE_BUDGET_BYTES) return false;
  if (!memoryUsage) {
    // 边缘运行时无 process.memoryUsage：按设备内存上限做保守估算，避免 Full 全面失败关闭
    const limitBytes = (profile?.memoryLimitMB || 512) * MiB;
    const reserveBytes = Math.ceil(limitBytes * FULL_TASK_HEAP_RESERVE_RATIO);
    return estimatedBytes <= Math.max(0, limitBytes - reserveBytes);
  }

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

function isBinaryAdapter(adapterId) {
  if (!adapterId) return false;
  const canonical = adapterId.startsWith('dan_any.adapter.')
    ? adapterId
    : `dan_any.adapter.${adapterId}`;
  const entry = ADAPTER_BY_ID.get(canonical);
  return entry ? entry.payloadKind === 'binary' : false;
}

function isAssAdapter(adapterId) {
  return adapterId === ASS_ADAPTER_ID || adapterId === 'generic-ass';
}

function adapterSupportsExportField(adapterId, field) {
  return ADAPTER_BY_ID.get(adapterId)?.exportOptions?.fields?.includes(field) === true;
}

function estimateDanAnyCommentCount(input, options = {}) {
  const explicitCount = Number(options.estimatedCommentCount);
  if (Number.isFinite(explicitCount) && explicitCount >= 0) return Math.trunc(explicitCount);
  if (Array.isArray(input)) return input.length;
  if (input === null || input === undefined) return 0;
  if (input instanceof Uint8Array) return null;
  if (typeof input !== 'object' && typeof input !== 'string') return null;

  let maxArrayLength = 0;
  let visited = 0;
  const seen = new WeakSet();
  const visit = (value, depth = 0, key = '') => {
    if (value === null || value === undefined || visited++ >= 10000 || depth > 12) return;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const mayContainPayload = depth === 0 || DAN_ANY_JSON_WRAPPER_KEYS.has(key);
      if (mayContainPayload && trimmed.length > 1 && (trimmed[0] === '{' || trimmed[0] === '[')) {
        try {
          visit(JSON.parse(trimmed), depth + 1, key);
        } catch {
          // Plain string payloads are counted by the serialized-length fallback below.
        }
      }
      return;
    }
    if (typeof value !== 'object' || value instanceof Uint8Array) return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      maxArrayLength = Math.max(maxArrayLength, value.length);
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [childKey, child] of Object.entries(value)) visit(child, depth + 1, childKey);
  };
  visit(input);
  if (maxArrayLength > 0) return maxArrayLength;

  try {
    const serialized = typeof input === 'string' ? input : JSON.stringify(input);
    if (!serialized) return 0;
    return Math.ceil(serialized.length / FULL_TASK_BYTES_PER_COMMENT);
  } catch {
    return null;
  }
}

// 基准结论的优先级判断（上游 README + 本机 scripts/bench.mjs 校准）：
// - Full：WasmGC 全面优于 JS；线性 WASM 不启用
// - Lite：process / JSON·XML 导入导出 / 对象直通以 JS 更快；
//         二进制导入、ASS 与二进制导出、transcode 仅 WasmGC 收益超过冷启动
function benchmarkWinsWasm(engine, op, adapterId, isObjectInput, capability) {
  if (capability === 'none' || isObjectInput) return false;
  if (engine === 'full') return capability === 'wasm-gc';
  if (op === 'import') return isBinaryAdapter(adapterId);
  if (op === 'export') return isAssAdapter(adapterId) || isBinaryAdapter(adapterId);
  if (op === 'transcode') return capability === 'wasm-gc';
  return false;
}

export function selectDanAnyBackend({
  engine = 'full',
  op = 'import',
  adapterId = '',
  isObjectInput = false,
  capability = detectWasmCapability(),
  hostProfile = getHostResourceProfile(),
} = {}) {
  const preferred = effectivePreferredBackend();
  if (preferred === 'wasm' || preferred === 'js') return preferred;
  if (hostProfile?.tier === 'constrained') return 'js';
  if (!benchmarkWinsWasm(engine, op, adapterId, isObjectInput, capability)) return 'js';

  // 选中 WASM 后验证资源：内存水位、堆预算与线性 WASM 的设备档位
  if (capability === 'wasm-linear' && hostProfile?.tier !== 'high') return 'js';
  if (isMemoryUnderPressure(hostProfile)) return 'js';
  if (engine === 'full' && !canFitDanAnyFullTask(2000, hostProfile)) return 'js';
  return 'wasm';
}

function getJsLiteRuntime() {
  if (!jsLitePromise) {
    jsLitePromise = import('@dan-uni/dan-any/lite/all')
      .then(mod => mod.createLiteClient().use(mod.liteAll))
      .catch(error => {
        jsLitePromise = null;
        throw error;
      });
  }
  return jsLitePromise;
}

function getWasmLiteRuntime() {
  if (!wasmLitePromise) {
    wasmLitePromise = import('@ani-uni/dan-any/lite/all')
      .then(mod => mod.createLiteClient())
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
      const loader = ADAPTER_LOADERS[adapterId];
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
      const loader = PLUGIN_LOADERS[pluginId];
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
    const ids = selectAdapterIdsForFilename(String(filename || ''));
    const targets = ids
      .map(id => ADAPTER_BY_ID.get(id))
      .filter(Boolean);
    await ensureAdaptersInOrder(targets.length > 0 ? targets : adapterCatalog);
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

async function buildNativeDowngradeStep(runtime, bundleBytes, modeOverride) {
  if (!(bundleBytes instanceof Uint8Array) || bundleBytes.length === 0) return null;
  const downgradeMode = modeOverride || configuredNativeDowngrade;
  if (downgradeMode === 'off') return null;
  const { pkg, client, nativeDowngradePb } = runtime;
  const summary = client.batchSummary(bundleBytes, { include: ['advanced'] });
  if (!summary?.advancedRecords) return null;
  await runtime.ensurePlugin(NATIVE_DOWNGRADE_PLUGIN_ID);
  const onUnparseable = downgradeMode === 'drop'
    ? nativeDowngradePb.NativeDowngradeUnparseable.DROP
    : nativeDowngradePb.NativeDowngradeUnparseable.RAW_TEXT;
  return {
    pluginId: NATIVE_DOWNGRADE_PLUGIN_ID,
    method: 'apply',
    config: pkg.toBinary(
      nativeDowngradePb.NativeDowngradeConfigSchema,
      pkg.create(nativeDowngradePb.NativeDowngradeConfigSchema, {
        target: nativeDowngradePb.NativeDowngradeTarget.TEXT,
        onUnparseable,
      }),
    ),
  };
}

async function applyNativeDowngradeIfNeeded(runtime, bundleBytes, modeOverride) {
  const step = await buildNativeDowngradeStep(runtime, bundleBytes, modeOverride);
  if (!step) return bundleBytes;
  const resp = runtime.client.plugin(step.pluginId, step.method, step.config, bundleBytes);
  return resp?.outputBundle?.length ? resp.outputBundle : bundleBytes;
}

function placementToMode(placement) {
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
    records = lite.importObject(input, adapterId);
  } else {
    let importInput = input;
    if (input instanceof Uint8Array) {
      const binary = BINARY_ADAPTER_IDS.has(adapterId) || /\.(?:pb|binpb|sqlite|db)$/i.test(options.filename || '');
      const normalized = await normalizeDanAnyLiteInput(input, options.filename || '', {
        binary,
        codecHint: options.codecHint || '',
        forcedLite: true,
      });
      if (normalized === null && detectDanAnyCodecHint(input, options.filename || '', options.codecHint || '')) return [];
      importInput = typeof normalized === 'string'
        ? new TextEncoder().encode(normalized)
        : normalized || input;
    }
    records = lite.import(importInput, adapterId);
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

    const mode = overrideMode ?? placementToMode(rec.placement);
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

export async function assertDanAnyChannelConformity(adapterId, payload, { label = '' } = {}) {
  if (payload === null || payload === undefined) return null;
  let parsed;
  try {
    parsed = await withDanAnyDirectCaptureSuppressed(() =>
      importSourceDanAny(adapterId, payload, { mode: 'lite' })
    );
  } catch (error) {
    throw new Error(`${label || adapterId} dan-any 未发现符合项: ${error?.message || error}`, { cause: error });
  }
  if (parsed === null) return null;
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${label || adapterId} dan-any 未发现符合项`);
  }
  return parsed;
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

  const estimatedCommentCount = estimateDanAnyCommentCount(input, options);
  if (estimatedCommentCount !== null && !canFitDanAnyFullTask(estimatedCommentCount)) {
    if (mode === 'full') {
      log('warn', `[system] [dan-any] Full 导入预估超出当前 V8 堆预算，跳过 (${estimatedCommentCount} 条)`);
      throw new Error(`Full dan-any import exceeds the available heap budget (${estimatedCommentCount} comments)`);
    }
    log('warn', `[system] [dan-any] Full 导入预估超出当前 V8 堆预算，回退 Lite (${estimatedCommentCount} 条)`);
    return importSourceDanAnyLite(adapterId, input, options);
  }
  const payload = typeof input === 'string' || input instanceof Uint8Array
    ? input
    : JSON.stringify(input);
  const importOpts = {};
  if (options.filename) importOpts.filename = options.filename;
  if (payload instanceof Uint8Array) {
    const hint = detectDanAnyCodecHint(payload, options.filename || '', options.codecHint || '');
    if (hint && hint !== 'NONE') importOpts.codecHint = hint.toLowerCase();
  }

  const runtime = await getRuntime();
  const { pkg, client, timelinePb, weightFormulaPb } = runtime;
  await runtime.ensureAdapter(adapterId);

  let bundleBytes = await client.importBytes(payload, adapterId, importOpts);
  const steps = [];
  const downgradeStep = await buildNativeDowngradeStep(runtime, bundleBytes);
  if (downgradeStep) steps.push(downgradeStep);

  if (Number.isFinite(adDurationMs) && adDurationMs > 0) {
    await runtime.ensurePlugin(TIMELINE_PLUGIN_ID);
    steps.push({
      pluginId: TIMELINE_PLUGIN_ID,
      method: 'apply',
      config: pkg.toBinary(
        timelinePb.TimelineConfigSchema,
        pkg.create(timelinePb.TimelineConfigSchema, {
          offsetMs: -BigInt(Math.trunc(adDurationMs)),
        }),
      ),
    });
  }

  if (extractLikes) {
    await runtime.ensurePlugin(WEIGHT_FORMULA_PLUGIN_ID);
    steps.push({
      pluginId: WEIGHT_FORMULA_PLUGIN_ID,
      method: 'extract_like_counts',
      config: new Uint8Array(0),
    });
  }

  let likesMap = new Map();
  if (steps.length > 0) {
    const digestMode = steps.some(step => step.pluginId === WEIGHT_FORMULA_PLUGIN_ID)
      ? 'once_at_end'
      : 'skip_for_view';
    const result = client.runPipeline(bundleBytes, steps, { digestMode });
    if (result?.bundle?.length) bundleBytes = result.bundle;
    const likeReport = result?.stepReports?.find(step => step.pluginId === WEIGHT_FORMULA_PLUGIN_ID);
    if (likeReport?.report?.length) {
      const report = pkg.fromBinary(weightFormulaPb.LikeCountReportSchema, likeReport.report);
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

function looksLikeUtf16(bytes, littleEndian) {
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

const MAX_DAN_ANY_DECOMPRESSED_BYTES = 64 * 1024 * 1024;

function looksLikePlaintextDanmaku(bytes) {
  const offset = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
  const limit = Math.min(bytes.length, offset + 512);
  let leading = 0;
  let printable = 0;
  for (let i = offset; i < limit; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b === 0x09 || b === 0x0A || b === 0x0D || (b >= 0x20 && b <= 0x7E) || b >= 0x80) printable++;
    else return false;
    if (!leading && b !== 0x20 && b !== 0x09 && b !== 0x0A && b !== 0x0D) leading = b;
  }
  return printable * 10 >= (limit - offset) * 9
    && (leading === 0x3C || leading === 0x7B || leading === 0x5B || (leading >= 0x41 && leading <= 0x7A));
}

/** 低配设备、显式 Lite 或 dual-track 前台 Lite 会话用 node:zlib 直接解压，避免预热 Full/WASM。 */
function shouldUseNodeZlib() {
  return getActiveDanAnyMode() === 'lite'
    || resolveEffectiveDanAnyMode() === 'lite'
    || getHostResourceProfile()?.tier === 'constrained';
}

const asyncGunzip = promisify(gunzip);
const asyncInflate = promisify(inflate);
const asyncInflateRaw = promisify(inflateRaw);
const asyncBrotliDecompress = promisify(brotliDecompress);

const VALID_DAN_ANY_CODEC_HINTS = new Set(['GZIP', 'ZLIB', 'DEFLATE', 'BROTLI', 'NONE']);
const ZLIB_DECOMPRESS_OPTIONS = { maxOutputLength: MAX_DAN_ANY_DECOMPRESSED_BYTES };

async function decompressNodeZlib(bytes, codecHint) {
  if (!codecHint || codecHint === 'NONE') return bytes;
  try {
    switch (codecHint) {
      case 'GZIP': return await asyncGunzip(bytes, ZLIB_DECOMPRESS_OPTIONS);
      case 'ZLIB': return await asyncInflate(bytes, ZLIB_DECOMPRESS_OPTIONS);
      case 'DEFLATE': return await asyncInflateRaw(bytes, ZLIB_DECOMPRESS_OPTIONS);
      case 'BROTLI': return await asyncBrotliDecompress(bytes, ZLIB_DECOMPRESS_OPTIONS);
      default: return bytes;
    }
  } catch (error) {
    log('warn', `[system] [dan-any] node:zlib 弹幕流解压失败: ${error?.message || error}`);
    return looksLikePlaintextDanmaku(bytes) ? bytes : null;
  }
}

function detectDanAnyCodecHint(bytes, filename = '', explicitHint = '') {
  const normalized = typeof explicitHint === 'string' ? explicitHint.toUpperCase() : '';
  if (VALID_DAN_ANY_CODEC_HINTS.has(normalized)) return normalized;
  if (bytes.length >= 2 && bytes[0] === 0x1F && bytes[1] === 0x8B) return 'GZIP';
  if (bytes.length >= 2 && bytes[0] === 0x78 && [0x01, 0x5E, 0x9C, 0xDA].includes(bytes[1])) return 'ZLIB';
  if (filename.split(/[?#]/)[0].toLowerCase().endsWith('.br')) return 'BROTLI';
  return '';
}

/** 解压弹幕流；brotli / raw deflate 需提供 filename 或 codecHint。 */
export async function decompressDanAnyBytes(input, { filename = '', codecHint = '', preferNodeZlib = false } = {}) {
  if (!(input instanceof Uint8Array) || input.length === 0) return null;
  const hint = detectDanAnyCodecHint(input, filename, codecHint);
  if (preferNodeZlib || shouldUseNodeZlib()) return await decompressNodeZlib(input, hint);
  if (hint === 'NONE') return input;
  try {
    const runtime = await getRuntime();
    const { pkg, client } = runtime;
    const codecNames = pkg.parser.Codec;
    const resolvedCodec = typeof hint === 'string' ? codecNames[hint] : undefined;
    const codec = typeof resolvedCodec === 'number' && resolvedCodec !== codecNames.UNKNOWN ? resolvedCodec : undefined;
    const request = pkg.create(pkg.RequestSchema, {
      payload: {
        case: 'normalizeInput',
        value: pkg.create(pkg.NormalizeInputRequestSchema, {
          data: input,
          filename,
          codecHint: codec,
          decodeTextEncoding: false,
        }),
      },
    });
    const response = pkg.fromBinary(pkg.ResponseSchema, client.process(pkg.toBinary(pkg.RequestSchema, request)));
    if (response?.payload?.case !== 'normalizeInput') return null;
    const data = response.payload.value?.data;
    return data instanceof Uint8Array && data.length > 0 ? data : null;
  } catch (error) {
    log('warn', `[system] [dan-any] 弹幕流解压失败: ${error?.message || error}`);
    return looksLikePlaintextDanmaku(input) ? input : null;
  }
}

async function normalizeDanAnyLiteInput(input, filename = '', { binary = false, codecHint = '', forcedLite = false } = {}) {
  if (!forcedLite && /\.(?:ass|ssa)$/i.test(filename.split(/[?#]/)[0])) return null;
  let bytes = input instanceof Uint8Array ? input : Buffer.from(String(input), 'utf8');
  if (input instanceof Uint8Array) {
    const hint = detectDanAnyCodecHint(bytes, filename, codecHint);
    if (hint && hint !== 'NONE') {
      const normalized = await decompressNodeZlib(bytes, hint);
      if (!normalized) return null;
      bytes = normalized;
    }
  }
  if (binary) return bytes;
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
  if (input instanceof Uint8Array) {
    const hint = detectDanAnyCodecHint(input, filename, options.codecHint || '');
    if (hint && hint !== 'NONE') detectOpts.codecHint = hint.toLowerCase();
  }
  const forcedLite = resolveEffectiveDanAnyMode() === 'lite' || getActiveDanAnyMode() === 'lite';
  const binary = BINARY_ADAPTER_IDS.has(detectLiteSync(input, detectOpts) || '')
    || /\.(?:pb|binpb|sqlite|db)$/i.test(filename.split(/[?#]/)[0]);
  const liteInput = await normalizeDanAnyLiteInput(input, filename, {
    binary,
    codecHint: options.codecHint || '',
    forcedLite,
  });
  if (liteInput !== null) {
    try {
      const adapterId = detectLiteSync(liteInput, detectOpts);
      if (adapterId) {
        const records = importLiteSync(liteInput, adapterId, detectOpts);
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
        if (comments.length > 0) return { adapterId, format, comments };
        if (forcedLite) return { adapterId, format, comments };
      }
    } catch (error) {
      log('warn', `[system] [dan-any] Lite 解析失败，回退 Full: ${error?.message || error}`);
    }
  }
  if (forcedLite) return null;

  const runtime = await getRuntime();
  const { client } = runtime;

  await runtime.ensureAdaptersForDetect(filename);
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
  const format = entry ? entry.shortFormat : adapterId.replace(/^dan_any\.adapter\./, '');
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
  const fixTimeMs = Math.round(number('assStaticDuration', 5, 1, 30) * 1000);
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

async function convertAssLite(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const params = resolveAssParams(envs);
  const records = commentsToLiteRecords(danmuData.comments, { forAss: true });
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: ASS_ADAPTER_ID });
  const exportOpts = {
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
  };
  const data = lite.exportText(records, ASS_ADAPTER_ID, exportOpts);
  return { type: 'ass', data };
}

function buildFullBundleFromComments(runtime, comments) {
  const bundle = runtime.client.importRecords(commentsToFullBundleRecords(comments), { platform: 'ddplay' });
  // colorArgb 高 8 位对应 ASS 透明度，也与既有 ddplay-json 导入保持一致
  for (const record of bundle.records || []) {
    const font = record?.data?.appearance?.font;
    if (font && Number.isFinite(font.colorArgb)) font.colorArgb = (font.colorArgb & 0xFFFFFF) >>> 0;
  }
  return runtime.pkg.fillBundleDigests(bundle);
}

function commentsToFullBundleRecords(comments) {
  return comments.map((comment, index) => {
    const parts = String(comment?.p ?? '').split(',');
    const time = Number(comment?.t ?? parts[0]);
    const mode = Number(parts[1]);
    const color = Number(parts[2]);
    const rgb = Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;
    const gradientStops = typeof comment?.color_v2 === 'string' && comment.color_v2.includes(',')
      ? comment.color_v2.split(',').map(v => Number(v.trim())).filter(v => Number.isInteger(v) && v >= 0 && v <= 0xFFFFFF)
      : [];
    const author = parts[3] ?? '';
    return {
      id: String(comment?.cid ?? index + 1),
      positionMs: Math.max(0, Math.round(time * 1000)),
      placement: mode === 4 ? 4 : mode === 5 ? 3 : mode === 6 ? 2 : 1,
      colorRgb: gradientStops.length >= 2 ? gradientStops[0] : rgb,
      gradEndRgb: gradientStops.length >= 2 ? gradientStops.at(-1) : -1,
      likeCount: Number.isFinite(comment?.like) && comment.like >= 0 ? Math.trunc(comment.like) : -1,
      fontSize: 25,
      opacity: -1,
      sendTime: 0,
      author,
      text: String(comment?.m ?? ''),
    };
  });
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
  await runtime.ensureAdapter(ASS_ADAPTER_ID);
  const { pkg, client } = runtime;
  const bundle = buildFullBundleFromComments(runtime, comments);
  const config = pkg.toBinary(
    pkg.ass.AssOptionsSchema,
    pkg.create(pkg.ass.AssOptionsSchema, {
      playResX: params.playResX,
      playResY: params.playResY,
      fontName: params.fontName,
      baseFontSize: params.fontSize,
      fontSizeMode: pkg.ass.AssFontSizeMode.OVERRIDE,
      bold: params.bold,
      overrideBold: true,
      outline: params.outline,
      opacity: params.opacity,
      overrideOpacity: true,
      bottomReservePx: params.bottomReservePx,
      scrollArea: params.scrollArea,
      topArea: params.topArea,
      bottomIgnoreReserve: params.bottomIgnoreReserve,
      scrollTimeMs: params.scrollTimeMs,
      fixTimeMs: params.fixTimeMs,
      lineGap: params.lineGap,
      sideMargin: params.sideMargin,
      referenceHeight: params.referenceHeight,
      maxDelayMs: 0,
      dropOverflow: true,
      includeRaw: false,
    }),
  );
  const bytes = client.export(bundle, ASS_ADAPTER_ID, undefined, { config });
  return { type: 'ass', data: textDecoder.decode(bytes) };
}

function sanitizeXmlText(value) {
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

function sanitizeXmlComment(comment) {
  if (!comment || typeof comment !== 'object') return comment;
  return {
    ...comment,
    ...(typeof comment.m === 'string' ? { m: sanitizeXmlText(comment.m) } : {}),
    ...(typeof comment.p === 'string' ? { p: sanitizeXmlText(comment.p) } : {}),
  };
}

function buildConvertedResult(spec, format, bytes) {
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

async function convertLegacyXmlLite(danmuData) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const records = commentsToLiteRecords(danmuData.comments.map(sanitizeXmlComment));
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: BILI_XML_ADAPTER_ID });
  const exportOpts = { biliXmlLegacyP8: true, lossyMarker: false };
  const data = lite.exportText(records, BILI_XML_ADAPTER_ID, exportOpts);
  return { type: 'xml', data };
}

async function convertLegacyXml(danmuData) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const runtime = await getRuntime();
  await runtime.ensureAdapter(BILI_XML_ADAPTER_ID);
  const { pkg, client } = runtime;
  const bundle = buildFullBundleFromComments(runtime, danmuData.comments.map(sanitizeXmlComment));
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

  const comments = spec.type === 'xml' ? danmuData.comments.map(sanitizeXmlComment) : danmuData.comments;
  const records = commentsToLiteRecords(comments);
  const { lite } = await getLiteRuntimeForTask({ op: 'export', adapterId: spec.adapterId });
  const embedSetting = envs?.danAnyExportEmbed || configuredExportEmbed;
  const supportsEmbed = adapterSupportsExportField(spec.adapterId, 'embed_mode');
  const exportOpts = {
    ...(spec.adapterId === DDPLAY_ADAPTER_ID ? { ddplayEmitColorV2: true } : {}),
    ...(supportsEmbed ? { lossyMarker: false } : {}),
    ...(supportsEmbed && (embedSetting === 'lossy' || embedSetting === 'none') ? { embedMode: embedSetting } : {}),
  };
  const bytes = lite.export(records, spec.adapterId, exportOpts);
  return buildConvertedResult(spec, format, bytes);
}

export async function convertDanAny(danmuData, format, envs = {}, options = {}) {
  if (typeof format !== 'string' || !format) return null;
  const mode = options.mode || getActiveDanAnyMode() || 'full';
  if (mode === 'lite') {
    return convertDanAnyLite(danmuData, format, envs);
  }
  if (Array.isArray(danmuData?.comments) && !canFitDanAnyFullTask(danmuData.comments.length)) {
    if (mode === 'full') {
      log('warn', `[system] [dan-any] Full 导出预估超出当前 V8 堆预算，跳过 (${danmuData.comments.length} 条)`);
      throw new Error(`Full dan-any export exceeds the available heap budget (${danmuData.comments.length} comments)`);
    }
    log('warn', `[system] [dan-any] Full 导出预估超出当前 V8 堆预算，回退 Lite (${danmuData.comments.length} 条)`);
    return convertDanAnyLite(danmuData, format, envs);
  }

  if (format === 'ass' || format === 'generic.ass') return convertAss(danmuData, envs);
  if (format === 'xml') return convertLegacyXml(danmuData);

  const canonicalFormat = FORMAT_ALIASES[format] ?? format;
  const spec = FORMAT_SPEC_MAP.get(canonicalFormat);
  if (!spec) return null;
  if (!Array.isArray(danmuData?.comments)) return null;

  const runtime = await getRuntime();
  await runtime.ensureAdapter(spec.adapterId);

  const { pkg, client } = runtime;
  const comments = spec.type === 'xml' ? danmuData.comments.map(sanitizeXmlComment) : danmuData.comments;
  const bundle = buildFullBundleFromComments(runtime, comments);

  const exportEmbedSetting = envs?.danAnyExportEmbed || configuredExportEmbed;
  const exportConfigInit = {};
  if (spec.adapterId === DDPLAY_ADAPTER_ID) {
    exportConfigInit.ddplayEmitColorV2 = true;
  }
  if (adapterSupportsExportField(spec.adapterId, 'embed_mode')) {
    if (exportEmbedSetting === 'embed') {
      exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.EMBED;
      exportConfigInit.lossyMarker = false;
    } else if (exportEmbedSetting === 'lossy') {
      exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.LOSSY;
    } else if (exportEmbedSetting === 'none') {
      exportConfigInit.embedMode = pkg.adapterOptions.ExportEmbedMode.NONE;
      exportConfigInit.lossyMarker = false;
    }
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
  return buildConvertedResult(spec, format, bytes);
}
