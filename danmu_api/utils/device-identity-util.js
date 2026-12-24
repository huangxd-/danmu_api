// 设备身份持久化工具
// =====================
// 真实 App 的设备标识是安装后生成一次、终身复用（埋堆堆 deviceNum 存 prefs、
// 红果 device_id/iid 走 device_register 后落盘）。服务端模拟时若全网共用硬编码
// ID 会被按 ID 聚合风控，每次重启换新号又形成「一 IP 多设备」churn 信号。
// 这里为每个源生成一份本部署专属身份并尽量落盘复用：
//   - 优先用环境变量指定的 JSON 值覆盖身份（如 MAIDUIDUI_DEVICE_IDENTITY）
//   - 其次用环境变量指定的文件路径（如 MAIDUIDUI_DEVICE_FILE / HONGGUO_DEVICE_FILE）
//   - 否则仅当项目已有 .cache 目录时写入 .cache/<key>-device-identity.json
//     （与 cache-util 的通用文件缓存约定一致，不擅自建目录）
//   - 只读/无状态部署（Cloudflare Workers、Forward widget 等）无 fs 或写失败时
//     静默降级为进程内身份，绝不抛错影响主链路。

const identityStore = new Map(); // key -> { identity, factory, validate, envVar, valueEnvVar, ready }

function resolveEnvIdentity(valueEnvVar, validate) {
  const raw = valueEnvVar && typeof process !== "undefined" ? process.env?.[valueEnvVar] : "";
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) && validate(parsed) ? parsed : null;
  } catch {
    return null;
  }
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
  const fromEnv = resolveEnvIdentity(valueEnvVar, validate);
  if (!entry) {
    entry = { key, factory, validate, envVar, valueEnvVar, identity: fromEnv || factory(), ready: null };
    entry.ready = fromEnv ? Promise.resolve() : loadIdentity(entry);
    identityStore.set(key, entry);
  } else if (fromEnv) {
    Object.assign(entry.identity, fromEnv);
  }
  return entry.identity;
}

export function deviceIdentityReady(key) {
  return identityStore.get(key)?.ready || Promise.resolve();
}

/** 身份被上游拉黑时换新并落盘（调用方负责限频，避免 churn）。 */
export function rotateDeviceIdentity(key) {
  const entry = identityStore.get(key);
  if (!entry) return null;
  Object.assign(entry.identity, entry.factory());
  entry.ready = persistIdentity(entry);
  return entry.identity;
}

// 测试隔离：清掉进程内身份，下次 getDeviceIdentity 重新生成
export function resetDeviceIdentity(key) {
  if (key) identityStore.delete(key);
  else identityStore.clear();
}
