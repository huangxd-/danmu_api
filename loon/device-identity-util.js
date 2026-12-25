// Loon 版 device-identity-util：构建时替换 danmu_api/utils/device-identity-util.js。
// 设备身份（红果/埋堆堆）落 $persistentStore，生成一次终身复用；
// 被上游拉黑时 rotate 换新并落盘。接口与原实现一致。
import { readJson, writeJson, STORAGE_KEYS } from './storage.js';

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
