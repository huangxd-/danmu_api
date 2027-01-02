// 插件构建时替换模块合集：esbuild 把多个原模块路径都映射到本文件，
// 导出面为各原模块的并集（无同名冲突）。合并前是 6 个小文件
// （async-hooks/node-crypto/proxy-server/bangumi-data/device-identity/
// handler-factory），逻辑不变，只减少文件数与重复的头注释/import。
// 默认导出为 node:crypto 垫片对象（仓内 `import crypto from 'node:crypto'`）。
import { PLATFORM, PLATFORM_NAME } from './platform.js';
import BaseHandler from '../danmu_api/configs/handlers/base-handler.js';
import { sha256 } from '../danmu_api/utils/codec-util.js';
import { readJson, writeJson, hasPersistentStore, STORAGE_KEYS } from './storage.js';

// ---- 原 plugin/async-hooks.js ----
export class AsyncLocalStorage {
  constructor() {
    this._store = undefined;
  }

  run(store, callback, ...args) {
    const previous = this._store;
    this._store = store;
    try {
      const result = callback(...args);
      if (result && typeof result.then === 'function') {
        const restore = () => { if (this._store === store) this._store = previous; };
        return result.then(
          value => { restore(); return value; },
          error => { restore(); throw error; },
        );
      }
      this._store = previous;
      return result;
    } catch (error) {
      this._store = previous;
      throw error;
    }
  }

  getStore() {
    return this._store;
  }

  enterWith(store) {
    this._store = store;
  }

  disable() {
    this._store = undefined;
  }
}


// ---- 原 plugin/node-crypto.js ----
export function createHash(algorithm) {
  if (String(algorithm).toLowerCase() !== 'sha256') {
    throw new Error(`${PLATFORM_NAME} 构建不支持的 hash 算法: ${algorithm}`);
  }
  const chunks = [];
  return {
    update(data) {
      chunks.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
      return this;
    },
    digest(encoding = 'hex') {
      const bytes = new TextEncoder().encode(chunks.join(''));
      let latin1 = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        latin1 += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      const hex = sha256(latin1).map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (encoding === 'hex') return hex;
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return out;
    },
  };
}

export function randomUUID() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export default { createHash, randomUUID };

// ---- 原 plugin/proxy-server-util.js ----
export function createProxyServer() {
  throw new Error(`${PLATFORM_NAME} 插件不支持正向代理服务（出口由 ${PLATFORM_NAME} 规则/节点决定）`);
}

// ---- 原 plugin/bangumi-data-util.js ----
export const PRUNED_ITEM_FIELDS = ['title', 'type', 'sites', 'begin', 'end', 'titleTranslate', '_flatText'];

export function getBangumiDataGeneration() { return 0; }
export async function ensureBangumiDataReady() { return false; }
export function syncBangumiDataLifecycleOnConfigChange() {}
export function getBackgroundDownload() { return null; }
export function extendBangumiDownloadLifecycle() {}
export function isCacheFormatOutdated() { return false; }
export async function initBangumiData() { return false; }
export async function searchBangumiData() { return []; }
export function dedupeBangumiSearchResults(results) { return Array.isArray(results) ? results : []; }
export function clearBangumiDataCache() {}

// ---- 原 plugin/device-identity-util.js ----
const identityStore = new Map();

function loadAll() {
  const all = readJson(STORAGE_KEYS.deviceIdentity, {});
  return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
}

function persist(entry) {
  try {
    const all = loadAll();
    all[entry.key] = entry.identity;
    writeJson(STORAGE_KEYS.deviceIdentity, all, 50_000);
  } catch { /* 落盘失败静默降级为进程内身份 */ }
}

export function getDeviceIdentity(key, factory, { validate = () => true } = {}) {
  let entry = identityStore.get(key);
  if (!entry) {
    entry = { key, factory, validate, identity: factory(), ready: Promise.resolve() };
    const saved = loadAll()[key];
    if (saved && typeof saved === 'object' && validate(saved)) {
      Object.assign(entry.identity, saved);
    } else {
      persist(entry);
    }
    identityStore.set(key, entry);
  }
  return entry.identity;
}

export function deviceIdentityReady(key) {
  return identityStore.get(key)?.ready || Promise.resolve();
}

export function saveDeviceIdentity(key) {
  const entry = identityStore.get(key);
  if (entry) persist(entry);
  return Promise.resolve();
}

export function rotateDeviceIdentity(key) {
  const entry = identityStore.get(key);
  if (!entry) return null;
  Object.assign(entry.identity, entry.factory());
  persist(entry);
  return entry.identity;
}

export function resetDeviceIdentity(key) {
  if (key) identityStore.delete(key);
  else identityStore.clear();
}

// ---- 原 plugin/handler-factory.js ----
export class PluginHandler extends BaseHandler {
  async setEnv(key, value) {
    const overrides = readJson(STORAGE_KEYS.envOverrides, {});
    overrides[key] = String(value);
    if (!writeJson(STORAGE_KEYS.envOverrides, overrides)) return undefined;
    return this.updateLocalEnv(key, String(value));
  }

  async addEnv(key, value) {
    return this.setEnv(key, value);
  }

  async delEnv(key) {
    const overrides = readJson(STORAGE_KEYS.envOverrides, {});
    delete overrides[key];
    if (!writeJson(STORAGE_KEYS.envOverrides, overrides)) return undefined;
    // 删除只删 UI 覆盖层，回落到插件参数/默认值（runtime-entry 合并顺序保证）
    return this.delLocalEnv(key);
  }

  async checkParams() {
    return hasPersistentStore();
  }

  async deploy() {
    throw new Error(`${PLATFORM_NAME} 插件无需部署：配置修改已即时生效并持久化到本机`);
  }
}

export class HandlerFactory {
  static async getHandler() {
    return new PluginHandler();
  }

  static getSupportedPlatforms() {
    return [PLATFORM];
  }
}
