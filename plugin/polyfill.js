/* danmu_api Loon 插件 polyfill（构建时作为 banner 注入 bundle 头部）
 * 2026-12-25 真机探针（debug 端点 hostGlobals）证实 Loon 宿主自带原生
 * URL/URLSearchParams/TextEncoder/TextDecoder/Headers/Response/Request/
 * AbortController/Blob/File/FormData/Buffer/btoa/atob/structuredClone/
 * queueMicrotask/crypto，原 900 余行对应 polyfill 为死代码，已删除。
 * 只保留宿主确实缺失/行为不同的部分：console 多参数与级别补齐、process、
 * setInterval 重复执行（Loon 原生只触发一次）、crypto.randomUUID 兜底、
 * fetch 占位（真桥在 http-util）。 */
(function () {
  var g = typeof globalThis !== 'undefined' ? globalThis : this;
  g.__PLUGIN__ = true; g.__PLUGIN_PLATFORM__ = '__PLUGIN_PLATFORM_VALUE__';

  function define(name, value) {
    if (typeof g[name] === 'undefined') {
      try { g[name] = value; } catch (e) { /* 只读全局时忽略 */ }
    }
    return g[name];
  }

  // ---------- console：Loon 只文档化了 console.log，补齐其余级别并合并多参数 ----------
  if (typeof g.console === 'undefined') g.console = { log: function () {} };
  var nativeLog = typeof g.console.log === 'function' ? g.console.log.bind(g.console) : function () {};
  function formatArg(arg) {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try { return JSON.stringify(arg); } catch (e) { return String(arg); }
  }
  g.console.log = function () {
    var args = Array.prototype.slice.call(arguments);
    if (args.length <= 1) return nativeLog(args[0]);
    return nativeLog(args.map(formatArg).join(' '));
  };
  ['info', 'warn', 'error', 'debug'].forEach(function (level) {
    if (typeof g.console[level] !== 'function') {
      g.console[level] = function () {
        var args = Array.prototype.slice.call(arguments);
        return nativeLog('[' + level + '] ' + args.map(formatArg).join(' '));
      };
    }
  });

  // ---------- process：env 由 runtime-entry 与持久化配置同步；无 versions.node，避免被误判为 Node ----------
  define('process', { env: {}, platform: '__PLUGIN_PLATFORM_VALUE__', versions: {} });

  // Loon 原生 setInterval 只触发一次；用 setTimeout 链模拟重复执行，clearInterval 同步接管。
  var intervalSeq = 0;
  var intervalTimers = {};
  g.setInterval = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var id = ++intervalSeq;
    var state = { cancelled: false, timer: null };
    intervalTimers[id] = state;
    var tick = function () {
      if (state.cancelled) return;
      try { fn.apply(null, args); } catch (e) { /* 定时任务异常不中断后续周期 */ }
      if (!state.cancelled) state.timer = setTimeout(tick, delay);
    };
    state.timer = setTimeout(tick, delay);
    return id;
  };
  g.clearInterval = function (id) {
    var state = intervalTimers[id];
    if (state) {
      state.cancelled = true;
      if (state.timer !== null && typeof g.clearTimeout === 'function') {
        try { g.clearTimeout(state.timer); } catch (e) {}
      }
      delete intervalTimers[id];
    }
  };

  // ---------- crypto.randomUUID 兜底（宿主 crypto 已证实存在） ----------
  if (g.crypto && typeof g.crypto.randomUUID !== 'function') {
    try {
      g.crypto.randomUUID = function () {
        var bytes = new Uint8Array(16);
        if (typeof g.crypto.getRandomValues === 'function') g.crypto.getRandomValues(bytes);
        else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = '';
        for (var j = 0; j < 16; j++) hex += ('0' + bytes[j].toString(16)).slice(-2);
        return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16)
          + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
      };
    } catch (e) { /* 原生 crypto 可能只读 */ }
  }

  // fetch 由 plugin/http-util.js 的 $httpClient 桥接在 runtime-entry 中安装；
  // 这里先占位，避免模块顶层引用时直接 ReferenceError。
  if (typeof g.fetch === 'undefined') {
    g.__PLUGIN_FETCH_PLACEHOLDER__ = true;
    g.fetch = function () {
      return Promise.reject(new Error('fetch is not available before plugin runtime initialization'));
    };
  }
})();
