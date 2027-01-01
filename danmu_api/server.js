import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import { loadLegacyWeb } from './utils/legacy-web.js';
import { handleRequestWithTrace } from './worker.js';
import { handleDanAnyWebAsset } from './ui/web-assets.js';
import { Globals, globals } from './configs/globals.js';
import { Envs } from './configs/envs.js';
import { clearBangumiDataCache, initBangumiData, syncBangumiDataLifecycleOnConfigChange } from './utils/bangumi-data-util.js';
import { judgeRedisValid, initializePersistentCaches } from './utils/redis-util.js';
import { persistFavorites, refreshFavoriteByKeyword } from './apis/favorite-api.js';
import { flushPendingSearchPersistence } from './apis/dandan-api.js';
import { waitForPendingDanAnyUpgrades } from './utils/dan-any.js';
import { startFavoriteScheduler, stopFavoriteScheduler } from './utils/favorite-schedule-util.js';
import { formatHostForUrl, listenOnAllInterfaces } from './utils/server-listen-util.js';
import { createProxyServer } from './utils/proxy-server-util.js';
import { ensureRemoteTitleMapping } from './utils/remote-title-mapping-util.js';
import { ensureRemoteAutoMatchMapping } from './utils/auto-match-mapping-url-util.js';
import { standaloneServer } from './utils/standalone-server.js';

// 读取 Node HTTP 请求体的原始字节，避免多字节字符和上传文件在分块读取时被破坏。
async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const WebRequest = globalThis.Request ?? (await loadLegacyWeb()).Request;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 配置文件路径在项目根目录（server.js 的上一级目录）
const configDir = path.join(standaloneServer?.root ?? path.dirname(__dirname), 'config');
const configExampleDir = path.join(__dirname, '..', 'config_example');
const envPath = path.join(configDir, '.env');

// 保存系统环境变量的副本，确保它们具有最高优先级
const systemEnvBackup = { ...process.env };

// 注入到 Envs，供自定义规则变量读取时判定系统环境变量优先级（绕过 dotenv 注释截断）
Envs.systemEnvBackup = systemEnvBackup;


// 引入 zlib 模块，用于响应数据的 GZIP 压缩
// (注：zlib 已在顶部 import，此处保留原版注释意图说明)

// 在启动时检查并复制配置文件
checkAndCopyConfigFiles();

// 初始加载
loadEnv();

function detectNodeDeployPlatform() {
  if (process.env.SPACE_ID) {
    return "huggingface";
  }
  return "node";
}

function resolvePublicRequestProtocol(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === 'http' || forwardedProto === 'https') {
    return forwardedProto;
  }

  const configuredProto = String(process.env.DANMU_API_PUBLIC_PROTO || 'http')
    .trim()
    .toLowerCase();
  return configuredProto === 'https' ? 'https' : 'http';
}

/**
 * 检查并自动复制配置文件
 * 在Node环境下，如果config目录下没有.env，则自动从.env.example拷贝一份生成.env
 * 在Docker环境下，如果config目录不存在或缺少配置文件，则从config_example目录复制
 */
function checkAndCopyConfigFiles() {
  const envExamplePath = path.join(configDir, '.env.example');
  const configExampleEnvPath = path.join(configExampleDir, '.env.example');

  const envExists = fs.existsSync(envPath);
  const envExampleExists = fs.existsSync(envExamplePath);
  const configExampleExists = fs.existsSync(configExampleDir);
  const configExampleEnvExists = fs.existsSync(configExampleEnvPath);

  // 如果存在.env，则不需要复制
  if (envExists) {
    console.log('[server] Configuration files exist, skipping auto-copy');
    return;
  }

  // 首先尝试从config目录下的.env.example复制
  if (envExampleExists) {
    try {
      // 从.env.example复制到.env
      fs.copyFileSync(envExamplePath, envPath);
      console.log('[server] Copied .env.example to .env successfully');
    } catch (error) {
      console.log('[server] Error copying .env.example to .env:', error.message);
    }
  } 
  // 如果config目录下没有.env.example，但在config_example目录下有，则从config_example复制
  else if (configExampleExists && configExampleEnvExists) {
    try {
      // 确保config目录存在
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
        console.log('[server] Created config directory');
      }

      // 从config_example/.env.example复制到config/.env
      fs.copyFileSync(configExampleEnvPath, envPath);
      console.log('[server] Copied config_example/.env.example to config/.env successfully');
    } catch (error) {
      console.log('[server] Error copying config_example files to config directory:', error.message);
    }
  } else if (standaloneServer?.configExample) {
    try {
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(envPath, fs.readFileSync(standaloneServer.configExample), { flag: 'wx' });
    } catch (error) {
      console.log('[server] Error creating .env from bundled template:', error.message);
    }
  } else {
    console.log('[server] .env.example not found in config or config_example, cannot auto-copy');
  }
}

/**
 * 加载环境变量
 * 加载 .env 文件（低优先级），并在最后恢复系统环境变量的值以确保最高优先级
 */
function loadEnv() {
  try {
    // 加载 .env 文件（低优先级）
    dotenv.config({ path: envPath, override: true });

    // 最后，恢复系统环境变量的值，确保它们具有最高优先级
    for (const [key, value] of Object.entries(systemEnvBackup)) {
      process.env[key] = value;
    }

    // 解析 .env 原始内容，供支持自定义规则的变量绕过 dotenv 注释截断（保留 # 等字符）
    try {
      if (fs.existsSync(envPath)) {
        Envs.rawEnvValues = Envs.parseRawEnvText(fs.readFileSync(envPath, 'utf8'));
      }
    } catch (e) {
      // 原始解析失败不影响启动，相关变量回退到普通取值语义
    }

    console.log('[server] .env file loaded successfully');
  } catch (e) {
    console.log('[server] dotenv not available or .env file not found, using system environment variables');
  }
}

// 监听 .env 文件变化（仅在文件存在时）
let envWatcher = null;
let reloadTimer = null;
let mainServer = null;
let proxyServer = null;

/**
 * 设置 .env 文件监听器
 * 实现配置文件的热重载功能
 */
async function setupEnvWatcher() {
  const envExists = fs.existsSync(envPath);

  if (!envExists) {
    console.log('[server] .env not found, skipping file watcher');
    return;
  }

  try {
    const chokidarModule = await import('chokidar');
    const chokidar = chokidarModule.default || chokidarModule;

    const watchPaths = [];
    if (envExists) watchPaths.push(envPath);

    envWatcher = chokidar.watch(watchPaths, {
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 100,
        pollInterval: 100
      }
    });

    envWatcher.on('change', (changedPath) => {
      // 防抖：避免短时间内多次触发
      if (reloadTimer) {
        clearTimeout(reloadTimer);
      }

      reloadTimer = setTimeout(() => {
        const fileName = path.basename(changedPath);
        console.log(`[server] ${fileName} changed, reloading environment variables...`);

        // 读取新的配置文件内容
        try {
          const newEnvKeys = new Set();

          // 如果是 .env 文件变化
          if (changedPath === envPath && fs.existsSync(envPath)) {
            const envContent = fs.readFileSync(envPath, 'utf8');
            const lines = envContent.split('\n');

            // 解析 .env 文件中的所有键
            for (const line of lines) {
              const trimmed = line.trim();
              if (trimmed && !trimmed.startsWith('#')) {
                const match = trimmed.match(/^([^=]+)=/);
                if (match) {
                  newEnvKeys.add(match[1]);
                }
              }
            }
          }

          // 删除 process.env 中旧的键（不在新配置文件中的键）
          for (const key of Object.keys(process.env)) {
            if (!newEnvKeys.has(key)) {
              delete process.env[key];
            }
          }

          // 清除 dotenv 缓存并重新加载环境变量
          loadEnv();

          console.log('[server] Environment variables reloaded successfully');
          console.log('[server] Updated keys:', Array.from(newEnvKeys).join(', '));

          globals.reInit();
          void ensureRemoteAutoMatchMapping();

          // 配置变更后同步 Bangumi Data 生命周期：开启则立即确保缓存就绪（缺失则下载），
          // 关闭则释放缓存；先按真实配置同步内存开关，避免重载未刷新 globals 时状态滞后
          const bangumiEnabled = process.env.USE_BANGUMI_DATA === 'true' || process.env.USE_BANGUMI_DATA === true;
          globals.useBangumiData = bangumiEnabled;
          syncBangumiDataLifecycleOnConfigChange('node');

        } catch (error) {
          console.log('[server] Error reloading configuration files:', error.message);
        }

        reloadTimer = null;
      }, 200); // 200ms 防抖
    });

    envWatcher.on('unlink', (deletedPath) => {
      const fileName = path.basename(deletedPath);
      console.log(`[server] ${fileName} deleted, using remaining configuration files`);
    });

    envWatcher.on('error', (error) => {
      console.log('[server] File watcher error:', error.message);
    });

    const watchedFiles = watchPaths.map(p => path.basename(p)).join(' and ');
    console.log(`[server] Configuration file watcher started for: ${watchedFiles}`);
  } catch (e) {
    console.log('[server] chokidar not available, configuration hot reload disabled');
  }
}

/**
 * 优雅关闭：清理文件监听器并关闭服务器
 */
let cleanupPromise = null;
function cleanupWatcher(exitCode = 0) {
  if (cleanupPromise) return cleanupPromise;
  cleanupPromise = (async () => {
    stopFavoriteScheduler();
    if (envWatcher) {
      console.log('[server] Closing file watcher...');
      envWatcher.close();
      envWatcher = null;
    }
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    const withTimeout = (promise, ms, label) => Promise.race([
      promise,
      new Promise(resolve => setTimeout(() => {
        console.warn(`[server] Shutdown timed out waiting for ${label} (${ms}ms)`);
        resolve();
      }, ms).unref()),
    ]);
    // 优雅关闭主服务器与代理服务器，限制总时长避免超过容器 grace period
    if (mainServer?.listening) {
      console.log('[server] Closing main server...');
      mainServer.closeIdleConnections?.();
      await withTimeout(new Promise(resolve => mainServer.close(() => {
        console.log('[server] Main server closed');
        resolve();
      })), 3000, 'main server');
    }
    if (proxyServer?.listening) {
      console.log('[server] Closing proxy server...');
      proxyServer.closeIdleConnections?.();
      await withTimeout(new Promise(resolve => proxyServer.close(() => {
        console.log('[server] Proxy server closed');
        resolve();
      })), 3000, 'proxy server');
    }
    try {
      await withTimeout(Promise.all([flushPendingSearchPersistence(), waitForPendingDanAnyUpgrades()]), 3000, 'pending persistence');
    } catch (error) {
      console.error('[server] Failed to flush pending persistence during shutdown:', error);
      exitCode ||= 1;
    }
    console.log('[server] Exit complete.');
    process.exit(exitCode);
  })();
  return cleanupPromise;
}

// 监听进程退出信号
process.on('SIGTERM', () => cleanupWatcher(0));
process.on('SIGINT', () => cleanupWatcher(0));

/**
 * 创建主业务服务器实例 (默认端口 9321，可通过 DANMU_API_PORT 配置)
 * 将 Node.js 请求转换为 Web API Request，并调用 worker.js 处理
 */
function createServer() {
  return http.createServer(async (req, res) => {
    try {
      // 构造完整的请求 URL，反向代理场景优先使用客户端原始协议
      const scheme = resolvePublicRequestProtocol(req);
      const fullUrl = `${scheme}://${req.headers.host}${req.url}`;

      // 获取请求客户端的ip，兼容反向代理场景
      let clientIp = 'unknown';
      
      // 优先级：X-Forwarded-For > X-Real-IP > 直接连接IP
      const forwardedFor = req.headers['x-forwarded-for'];
      if (forwardedFor) {
        // X-Forwarded-For 可能包含多个IP（代理链），第一个是真实客户端IP
        clientIp = forwardedFor.split(',')[0].trim();
        console.log(`[server] Using X-Forwarded-For IP: ${clientIp}`);
      } else if (req.headers['x-real-ip']) {
        clientIp = req.headers['x-real-ip'];
        console.log(`[server] Using X-Real-IP: ${clientIp}`);
      } else {
        // req.connection 在新版 Node 已废弃，改用 req.socket
        clientIp = req.socket.remoteAddress || 'unknown';
        console.log(`[server] Using direct connection IP: ${clientIp}`);
      }
      
      // 清理IPv6前缀（如果存在）
      if (clientIp && clientIp.startsWith('::ffff:')) {
        clientIp = clientIp.substring(7);
      }

      // 异步读取 POST/PUT 请求的请求体
      let body;
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
        body = await readRequestBody(req);
      }

      // 创建一个 Web API 兼容的 Request 对象
      const webRequest = new WebRequest(fullUrl, {
        method: req.method,
        headers: req.headers,
        body: body || undefined, // 对于 GET/HEAD 等请求，body 为 undefined
      });

      // 调用核心处理函数，并标识当前部署平台
      const webResponse = await handleDanAnyWebAsset(req.method, new URL(fullUrl), webRequest.headers)
        ?? await handleRequestWithTrace(webRequest, process.env, detectNodeDeployPlatform(), clientIp);

      // 将 Web API Response 对象转换为 Node.js 响应
      res.statusCode = webResponse.status;
      
      // 净化 Header：透传上游头信息，但强制移除传输相关字段 (Encoding/Length)
      // (防止 Node.js 自动解压后，Header 仍残留 Gzip 标识导致客户端解析乱码)
      webResponse.headers.forEach((value, key) => {
          const lowerKey = key.toLowerCase();
          if (lowerKey === 'content-encoding' || lowerKey === 'content-length') return;
          res.setHeader(key, value);
      });

      // [优化] GZIP 出口压缩策略
      // 触发条件：客户端支持 + 文本类型(XML/JSON) + 体积 > 1KB
      // 目的：在节省流量与 CPU 开销之间取得平衡，避免负优化小文件
      const acceptEncoding = req.headers['accept-encoding'] || '';
      const contentType = webResponse.headers.get('content-type') || '';

      const responseData = await webResponse.arrayBuffer();
      let buffer = Buffer.from(responseData);

      if (acceptEncoding.includes('gzip') && buffer.length > 1024 &&
          (contentType.includes('xml') || contentType.includes('json') || contentType.includes('text'))) {
          try {
              const compressed = zlib.gzipSync(buffer);
              res.setHeader('Content-Encoding', 'gzip');
              res.setHeader('Content-Length', compressed.length); // 更新为压缩后的大小
              buffer = compressed;
          } catch (error) {
              console.error('[GZIP] Compression failed, falling back to raw:', error.message);
          }
      }

      // 兜底处理：如果最终未压缩，必须补发原始数据的 Content-Length
      if (!res.hasHeader('Content-Length')) {
          res.setHeader('Content-Length', buffer.length);
      }

      // 发送响应数据
      res.end(buffer);
    } catch (error) {
      console.error('Server error:', error);
      res.statusCode = 500;
      res.end('Internal Server Error');
    }
  });
}

/**
 * 启动服务器
 * 启动主业务服务器和代理服务器
 */
async function startServer() {
  console.log('[server] Starting server...');

  // 设置 .env 文件监听
  await setupEnvWatcher();

  // 初始化全局变量环境
  try {
    Globals.init(process.env);
  } catch (e) {
    console.error('[server] Globals init failed:', e);
  }

  // 启动主业务服务器（默认 9321，可通过 DANMU_API_PORT 覆盖）
  const configuredMainPort = Number.parseInt(process.env.DANMU_API_PORT ?? '', 10);
  const mainPort = Number.isNaN(configuredMainPort) ? 9321 : configuredMainPort;
  const proxyPort = mainPort === 0 ? 0 : Globals.loopbackProxyPort;
  proxyServer = createProxyServer();
  const proxyBinding = await new Promise((resolve, reject) => {
    proxyServer.once('error', reject);
    proxyServer.listen(proxyPort, '127.0.0.1', () => {
      proxyServer.off('error', reject);
      resolve(proxyServer.address());
    });
  });
  Globals.loopbackProxyPort = proxyBinding.port;
  console.log(`Proxy server running on http://${formatHostForUrl(proxyBinding.address)}:${proxyBinding.port}`);

  mainServer = createServer();
  const mainBinding = await listenOnAllInterfaces(mainServer, mainPort, {
    serviceName: 'main server'
  });
  console.log(`Server running on http://${formatHostForUrl(mainBinding.address)}:${mainBinding.port}`);
  if (detectNodeDeployPlatform() === 'node') {
    initializeNodeServices(mainBinding.port).catch(error => {
      console.error('[server] Node background services initialization failed:', error.message);
    });
  }

  // 异步初始化 Bangumi Data 缓存
  setTimeout(() => initBangumiData('node', true).catch(console.error), 1000);
}

async function initializeNodeServices(mainPort) {
  Globals.deployPlatform = 'node';
  await ensureRemoteTitleMapping();
  await ensureRemoteAutoMatchMapping();
  await initializeFavoriteScheduler(mainPort);
}

async function initializeFavoriteScheduler(mainPort) {
  await judgeRedisValid('/api/v2/favorite/list');
  await initializePersistentCaches('node');

  const refreshUrl = new URL(`http://127.0.0.1:${mainPort}/api/v2/favorite/refresh`);
  await startFavoriteScheduler({
    refresh: keyword => refreshFavoriteByKeyword(keyword, refreshUrl, { persist: false }),
    persist: persistFavorites
  });
  console.log('[server] Favorite scheduler started (Node/Docker only, Asia/Shanghai)');
}

// 启动
startServer().catch(error => {
  console.error('[server] Failed to start server:', error);
  cleanupWatcher(1);
});
