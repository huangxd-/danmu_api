import { log } from './log-util.js';

const identityStore = new Map(); // key -> { identity, factory, validate, envVar, valueEnvVar, ready, envOverride }

function resolveEnvIdentity(valueEnvVar, validate) {
  const raw = valueEnvVar && typeof process !== "undefined" ? process.env?.[valueEnvVar] : "";
  if (!raw) return { applied: false, identity: null };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && validate(parsed)) {
      return { applied: true, identity: parsed };
    }
    log('warn', `[system] 设备身份环境变量 ${valueEnvVar} 无效，已忽略`);
  } catch {
    log('warn', `[system] 设备身份环境变量 ${valueEnvVar} 不是合法 JSON，已忽略`);
  }
  return { applied: false, identity: null };
}

function resolveIdentityFile(key, envVar, fs, path) {
  const envPath = envVar && typeof process !== "undefined" ? process.env?.[envVar] : "";
  if (envPath) return { file: envPath, createDir: true };
  if (typeof process === "undefined" || typeof process.cwd !== "function") return null;
  const cacheDir = path.join(process.cwd(), ".cache");
  if (!fs.existsSync(cacheDir)) return null;
  return { file: path.join(cacheDir, `${key}-device-identity.json`), createDir: false };
}

async function loadNodeModules() {
  // 与 cache-util 相同写法：Forward 构建时 define 注入 __FORWARD_WIDGET__=true，
  // esbuild 可静态消除 fs/path 动态导入分支
  if (globalThis.__FORWARD_WIDGET__ === true) {
    throw new Error('Forward does not support filesystem caches');
  } else {
    return Promise.all([import('fs'), import('path')]);
  }
}

async function persistIdentity(entry) {
  try {
    const [fs, path] = await loadNodeModules();
    const target = resolveIdentityFile(entry.key, entry.envVar, fs, path);
    if (!target) return;
    if (target.createDir) fs.mkdirSync(path.dirname(target.file), { recursive: true });
    const temporary = `${target.file}.tmp-${typeof process !== "undefined" ? process.pid : 0}`;
    fs.writeFileSync(temporary, JSON.stringify(entry.identity), "utf8");
    fs.renameSync(temporary, target.file);
  } catch {
    // 落盘失败静默降级：身份仍在进程内复用
  }
}

async function loadIdentity(entry) {
  try {
    const [fs, path] = await loadNodeModules();
    const target = resolveIdentityFile(entry.key, entry.envVar, fs, path);
    if (!target) return;
    if (fs.existsSync(target.file)) {
      const saved = JSON.parse(fs.readFileSync(target.file, "utf8"));
      if (saved && typeof saved === "object" && entry.validate(saved)) {
        // 原地合并，之前已拿到 identity 引用的调用方也能看到持久化身份
        Object.assign(entry.identity, saved);
        return;
      }
    }
    await persistIdentity(entry);
  } catch {
    // 读取/解析失败静默降级为进程内新生成的身份
  }
}

/**
 * 取（或生成）某源的设备身份。同步返回进程内身份，落盘身份异步加载后原地合并；
 * 调用方在发请求前可 await deviceIdentityReady(key) 确保用的是持久化身份。
 */
export function getDeviceIdentity(key, factory, { envVar = "", valueEnvVar = "", validate = () => true } = {}) {
  let entry = identityStore.get(key);
  if (!entry) {
    const env = resolveEnvIdentity(valueEnvVar, validate);
    entry = {
      key, factory, validate, envVar, valueEnvVar,
      identity: env.applied ? env.identity : factory(),
      envOverride: env.applied,
      ready: null,
    };
    entry.ready = env.applied ? Promise.resolve() : loadIdentity(entry);
    identityStore.set(key, entry);
  }
  return entry.identity;
}

export function deviceIdentityReady(key) {
  return identityStore.get(key)?.ready || Promise.resolve();
}

/** 身份在运行期被服务端更新后重新落盘。 */
export function saveDeviceIdentity(key) {
  const entry = identityStore.get(key);
  return entry ? persistIdentity(entry) : Promise.resolve();
}

/** 身份被上游拉黑时换新并落盘（调用方负责限频，避免 churn）。 */
export function rotateDeviceIdentity(key) {
  const entry = identityStore.get(key);
  if (!entry) return null;
  if (entry.envOverride) {
    log('warn', `[system] 设备身份 ${key} 由环境变量指定，跳过轮换`);
    return entry.identity;
  }
  Object.assign(entry.identity, entry.factory());
  entry.ready = persistIdentity(entry);
  return entry.identity;
}

// 测试隔离：清掉进程内身份，下次 getDeviceIdentity 重新生成
export function resetDeviceIdentity(key) {
  if (key) identityStore.delete(key);
  else identityStore.clear();
}
