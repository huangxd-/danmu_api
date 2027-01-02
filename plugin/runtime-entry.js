// 插件入口（Loon/Shadowrocket/Quantumult X 共用）：假域名请求脚本拦截
// （danmu.loon / danmu.shadowrocket / danmu.qx）+ cron 收藏刷新。
// $request 转 worker handleRequestWithTrace 的 req 形状，$done 返回响应；
// 无 $request 时为 cron 入口，跑到期收藏定时刷新后 $done()。
// QX 差异：script-analyze-echo-response 的 $done 形状为
// {status:"HTTP/1.1 200 OK", headers, body}（官方 sample-echo-response
// 确认）；参数无 $argument，靠脚本 URL 的 #key=value 经
// $environment.variables（v1.5.6+）/ $environment.sourcePath 传递。
//
// 二进制限制：响应 body 是字符串，任意二进制（dan-any 二进制格式）
// 无法可靠承载，已在 plugin/dan-any.js 裁剪并明确报错；
// 文本响应（JSON/XML/ASS/HTML）按 UTF-8 字符串返回。
// 请求体同理：$request.body 是字符串（QX 另有 bodyBytes ArrayBuffer，
// 入口已兼容），multipart 上传文本类弹幕文件正常，二进制弹幕文件
// （.pb 等）可能被宿主解码损坏，属已知限制。
import { handleRequestWithTrace } from '../danmu_api/worker.js';
import { Globals, globals } from '../danmu_api/configs/globals.js';
import { installFetchShim, httpGet, httpPost } from './http-util.js';
import { readJson, STORAGE_KEYS } from './storage.js';
import { restoreSnapshots, saveAllSnapshots, setExpectedSourceOrder, setSearchCacheSaveSuppressed } from './persistence.js';
import { runDueFavoriteSchedules } from '../danmu_api/utils/favorite-schedule-util.js';
import { refreshFavoriteByKeyword, persistFavorites } from '../danmu_api/apis/favorite-api.js';
import { beginRequestBudget, clearRequestBudget, installSourceDeadlines } from './budget.js';
import { getAllSourceMetas, isRegisteredSource } from '../danmu_api/sources/registry.js';
import { PLATFORM, PLATFORM_NAME, FAKE_HOST, BUILD_MARKER, LOG_PREFIX, IS_QUANTUMULTX, IS_SHADOWROCKET } from './platform.js';

installSourceDeadlines(getAllSourceMetas());

installFetchShim();
// 红果源在 Widget.http 存在时走 base64 空响应恢复 + accept-encoding identity
// + fqnovel 空 cookie 覆盖路径，Loon 同样需要，故把 http 桥挂上去
if (!globalThis.Widget) globalThis.Widget = { http: { get: httpGet, post: httpPost } };

const ARGUMENT_ENV_MAP = {
  token: 'TOKEN',
  adminToken: 'ADMIN_TOKEN',
  // 模块参数只剩 token/adminToken：启用源在管理 UI 配置（env 覆盖
  // SOURCE_ORDER），默认走 envs.js Docker 4 源；engine 写死 webview、
  // 弹幕默认不限（DANMU_LIMIT 默认 0，上限在管理 UI 设置）；旧模块残留
  // 的 danmuLimit/engine/sources 参数不在映射表内、非全大写 env 名，自动忽略
};

function pluginArgumentEnv() {
  const env = {};
  let argument = typeof $argument !== 'undefined' ? $argument : null;
  if (!argument && IS_QUANTUMULTX && typeof $environment !== 'undefined' && $environment) {
    // QX 无 $argument：脚本 URL 的 #token=...&adminToken=... 经
    // $environment.variables（v1.5.6 build 918+）传入；旧版只有
    // $environment.sourcePath（整串路径含 hash），自行解析 hash 段。
    // variables 为空对象时同样回退 sourcePath：某版 QX 可能给 {} 而
    // hash 实际在 sourcePath 里，只认对象会让 token 静默变回默认值
    if ($environment.variables && typeof $environment.variables === 'object'
      && Object.keys($environment.variables).length) {
      argument = $environment.variables;
    } else if (typeof $environment.sourcePath === 'string' && $environment.sourcePath.includes('#')) {
      argument = $environment.sourcePath.slice($environment.sourcePath.indexOf('#') + 1);
    }
  }
  if (typeof argument === 'string') {
    try { argument = JSON.parse(argument); } catch {
      // 非 JSON 字符串兜底：key=value&key2=value2 形式（宿主传参形状未验证时降级）
      try {
        argument = Object.fromEntries(new URLSearchParams(argument));
        if (!Object.keys(argument).length) argument = null;
      } catch { argument = null; }
    }
  }
  if (argument && typeof argument === 'object') {
    for (const [key, value] of Object.entries(argument)) {
      if (value === undefined || value === null || String(value) === '') continue;
      const envKey = ARGUMENT_ENV_MAP[key] || (/^[A-Z][A-Z0-9_]*$/.test(key) ? key : null);
      if (envKey) env[envKey] = String(value);
    }
  }
  return env;
}

function buildEnv() {
  const overrides = readJson(STORAGE_KEYS.envOverrides, {});
  const env = { ...pluginArgumentEnv() };
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined || value === null) continue;
      env[key] = String(value);
    }
  }
  for (const key of Object.keys(env)) {
    if (env[key] === '') delete env[key];
  }
  // DANMU_LIMIT 不由插件注入：默认 0 不限（envs.js 代码默认值，与 Docker
  // 一致）；管理 UI 已保存覆盖在上面已合并、优先级最高，用户设了上限时
  // Shadowrocket/Quantumult X 腾讯边下边采样仍按 DANMU_LIMIT>0 门控受益。
  // 初装默认与 Docker 一致：未配置项不注入覆盖，直接用 envs.js 代码默认值
  // （SOURCE_ORDER=douban,360,renren,hanjutv、搜索/弹幕缓存 3 分钟、
  // VOD_REQUEST_TIMEOUT=10000）。插件参数与管理 UI 已保存的 env 覆盖仍优先。
  // search/match 软截止预算独立兜底：预算内单次 HTTP 超时压到剩余预算，
  // VOD 超时 10s 不会突破单源 8s 截止与总预算。
  // Envs.get / makeProxyUrl 等会直读 process.env，同步一份保持一致
  if (typeof process !== 'undefined' && process.env) {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, env);
  }
  return env;
}

// ---------- req facade（clone/json/text/formData 可重复读） ----------
function parseMultipart(bytes, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!boundaryMatch) throw new TypeError('multipart boundary missing');
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const text = new TextDecoder('utf-8').decode(bytes);
  const form = new FormData();
  for (const part of text.split(`--${boundary}`)) {
    if (!part || part === '--' || part === '--\r\n') continue;
    const trimmed = part.replace(/^\r\n/, '').replace(/\r\n$/, '');
    const headerEnd = trimmed.indexOf('\r\n\r\n');
    if (headerEnd < 0) continue;
    const headerText = trimmed.slice(0, headerEnd);
    const bodyText = trimmed.slice(headerEnd + 4);
    const disposition = /content-disposition:\s*form-data;([^\r\n]*)/i.exec(headerText)?.[1] || '';
    const name = /name="([^"]*)"/.exec(disposition)?.[1];
    if (!name) continue;
    const filename = /filename="([^"]*)"/.exec(disposition)?.[1];
    if (filename !== undefined) {
      const partType = /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1]?.trim() || 'application/octet-stream';
      form.append(name, new File([new TextEncoder().encode(bodyText)], filename, { type: partType }));
    } else {
      form.append(name, bodyText);
    }
  }
  return form;
}

function makeRequestFacade({ url, method, headers, bodyBytes }) {
  const headerMap = {};
  for (const [key, value] of Object.entries(headers || {})) {
    headerMap[String(key).toLowerCase()] = String(value);
  }
  const facade = {
    url,
    method,
    headers: {
      get(name) { return headerMap[String(name).toLowerCase()] ?? null; },
      has(name) { return String(name).toLowerCase() in headerMap; },
      entries() { return Object.entries(headerMap)[Symbol.iterator](); },
      forEach(callback) { for (const [key, value] of Object.entries(headerMap)) callback(value, key, this); },
    },
    clone() { return makeRequestFacade({ url, method, headers, bodyBytes }); },
    async text() { return new TextDecoder('utf-8').decode(bodyBytes); },
    async json() { return JSON.parse(await facade.text()); },
    async arrayBuffer() {
      return bodyBytes.buffer.slice(bodyBytes.byteOffset, bodyBytes.byteOffset + bodyBytes.byteLength);
    },
    async formData() {
      const contentType = headerMap['content-type'] || '';
      if (contentType.includes('multipart/form-data')) return parseMultipart(bodyBytes, contentType);
      if (contentType.includes('application/x-www-form-urlencoded')) {
        const form = new FormData();
        for (const [key, value] of new URLSearchParams(await facade.text())) form.append(key, value);
        return form;
      }
      throw new TypeError(`Unsupported form content-type: ${contentType || '(none)'}`);
    },
  };
  return facade;
}

function bodyToBytes(body) {
  if (body === undefined || body === null) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  // 跨 realm ArrayBuffer 按形状识别（QX $request.bodyBytes）
  if (body && typeof body === 'object' && typeof body.byteLength === 'number'
    && typeof body.slice === 'function') return new Uint8Array(body);
  if (Array.isArray(body)) return Uint8Array.from(body);
  return new TextEncoder().encode(String(body));
}

// 落盘结果 checkpoint 形状：saved=true(落盘键数/总键数) /
// saved=false(失败键,…)(落盘键数/总键数) / 跳过落盘不打。脏标记
// 落盘后键数 < 总数属正常（未变更键跳过），真机据此确认优化生效
function savedField(result) {
  if (!result) return null;
  const count = `(${result.savedKeys ?? 0}/${result.totalKeys ?? 0})`;
  return result.ok ? `true${count}` : `false(${result.failedKeys.join(',')})${count}`;
}

function checkpoint(stage, fields = {}) {
  const parts = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${value}`);
  console.log(`${LOG_PREFIX} checkpoint ${stage}${parts.length ? ' ' + parts.join(' ') : ''}`);
}

const STATUS_TEXT = {
  200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently',
  302: 'Found', 304: 'Not Modified', 307: 'Temporary Redirect',
  308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized',
  403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed',
  408: 'Request Timeout', 409: 'Conflict', 413: 'Payload Too Large',
  429: 'Too Many Requests', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

function doneResponse(status, headers, bodyText) {
  if (IS_QUANTUMULTX) {
    // QX echo-response 形状：status 为整行 "HTTP/1.1 <code> <text>"
    $done({ status: `HTTP/1.1 ${status} ${STATUS_TEXT[status] || ''}`.trimEnd(), headers, body: bodyText });
    return;
  }
  $done({ response: { status, headers, body: bodyText } });
}

function doneCron() {
  // QX task 官方以 $done() 结束；Loon/Shadowrocket 保持 $done({})
  if (IS_QUANTUMULTX) $done();
  else $done({});
}

function doneJson(status, data) {
  doneResponse(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, JSON.stringify(data));
}

// waitUntil 任务有界等待：后台落盘/AI 验证不拖死响应，超时直接返回
async function settleTasks(tasks, timeoutMs = 1000) {
  if (!tasks.length) return;
  let timer;
  try {
    await Promise.race([
      Promise.allSettled(tasks),
      new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
    ]);
  } finally {
    // 任务先完成时清掉超时定时器，避免脚本上下文被无谓拖住满 timeoutMs
    clearTimeout(timer);
  }
}

async function handleCron(env) {
  Globals.init(env);
  globals.deployPlatform = PLATFORM;
  setExpectedSourceOrder(env.SOURCE_ORDER);
  restoreSnapshots();
  const results = await runDueFavoriteSchedules({
    favoriteCache: globals.favoriteCache,
    refresh: keyword => refreshFavoriteByKeyword(keyword, new URL(`http://${FAKE_HOST}/`)),
    persist: () => persistFavorites(),
  });
  // 无到期收藏时跳过全量快照落盘（schedule 归一化不落盘无碍，下次
  // cron 重新归一化），避免每 6 小时空转写 10 个键叠加夜间唤醒
  const saved = results.length ? saveAllSnapshots() : null;
  checkpoint('cron-done', { saved: savedField(saved), results: JSON.stringify(results) });
  console.log(`${LOG_PREFIX} cron favorite refresh: ${JSON.stringify(results)}`);
  doneCron();
}

async function main() {
  const startedAt = Date.now();
  checkpoint('start', { platform: PLATFORM, version: Globals.VERSION, build: BUILD_MARKER });
  const env = buildEnv();
  const request = typeof $request !== 'undefined' ? $request : null;
  if (!request || !request.url) {
    await handleCron(env);
    return;
  }

  let url = String(request.url);
  const method = String(request.method || 'GET').toUpperCase();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    doneJson(400, { success: false, errorCode: 400, errorMessage: `Invalid request url: ${url}` });
    return;
  }

  // /ping 健康检查（兼容 danmu-lite）；/<token>/ping 亦可
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (method === 'GET' && (parsed.pathname === '/ping'
    || (segments.length === 2 && segments[1] === 'ping'
      && (segments[0] === (env.TOKEN || '87654321') || segments[0] === env.ADMIN_TOKEN)))) {
    doneJson(200, {
      success: true,
      platform: PLATFORM,
      version: Globals.VERSION,
      // build 为 Shadowrocket/Quantumult X 版本确认字段；Loon ping 保持原形状
      ...(IS_SHADOWROCKET || IS_QUANTUMULTX ? { build: BUILD_MARKER } : {}),
      message: `danmu_api ${PLATFORM_NAME} plugin is running`,
    });
    return;
  }
  // /admin 别名到管理 UI 根路径（worker 只有 GET /）
  if (parsed.pathname === '/admin') {
    parsed.pathname = '/';
    url = parsed.toString();
  } else if (segments.length === 2 && segments[1] === 'admin') {
    parsed.pathname = `/${segments[0]}/`;
    url = parsed.toString();
  }

  // loon_sources 查询参数覆盖启用源（正式功能：单源隔离排查/播放器按源调用，
  // 仅接受已注册源键，token 路径鉴权仍由 worker 负责）
  const pluginSources = parsed.searchParams.get('plugin_sources') || parsed.searchParams.get('loon_sources');
  let pluginSourcesOverride = false;
  if (pluginSources) {
    const keys = [...new Set(pluginSources.split(',').map(key => key.trim()).filter(key => isRegisteredSource(key)))];
    if (keys.length) {
      pluginSourcesOverride = true;
      env.SOURCE_ORDER = keys.join(',');
      if (typeof process !== 'undefined' && process.env) process.env.SOURCE_ORDER = env.SOURCE_ORDER;
    }
    parsed.searchParams.delete('plugin_sources');
    parsed.searchParams.delete('loon_sources');
    url = parsed.toString();
  }

  // search/match 总预算：慢源舍弃提前交卷，见 budget.js
  const pathText = parsed.pathname;
  const budgetKind = /\/(match|fongmi\/danmaku|danmaku)(\/|$)/.test(pathText)
    ? 'match'
    : (/\/search\/(anime|episodes)(\/|$)/.test(pathText) ? 'search' : null);
  beginRequestBudget(budgetKind);

  setExpectedSourceOrder(env.SOURCE_ORDER);
  // 单源覆盖请求全程抑制 searchCache 落盘，保住正常源集合的热缓存指纹
  setSearchCacheSaveSuppressed(pluginSourcesOverride);
  restoreSnapshots();
  const tasks = [];
  const lifecycleContext = {
    waitUntil(promise) {
      tasks.push(Promise.resolve(promise).catch(() => {}));
    },
  };
  const headers = request.headers || {};
  const clientIp = headers['x-forwarded-for'] || headers['X-Forwarded-For'] || 'unknown';
  const req = makeRequestFacade({
    url,
    method,
    headers,
    bodyBytes: bodyToBytes(request.bodyBytes ?? request.body),
  });

  let response;
  try {
    response = await handleRequestWithTrace(req, env, PLATFORM, String(clientIp).split(',')[0].trim() || 'unknown', lifecycleContext);
  } catch (error) {
    console.log(`${LOG_PREFIX} handleRequest failed: ${error?.stack || error}`);
    clearRequestBudget();
    saveAllSnapshots();
    doneJson(500, { success: false, errorCode: 500, errorMessage: String(error?.message || error) });
    return;
  }

  const responseHeaders = {};
  response.headers.forEach((value, key) => { responseHeaders[key] = value; });
  // body 可能被下方兜底改写，旧长度/编码必须删；键名大小写不敏感
  // （worker 头若为 Title-Case 写法，只删小写键会残留旧长度）
  for (const key of Object.keys(responseHeaders)) {
    const lower = key.toLowerCase();
    if (lower === 'content-length' || lower === 'content-encoding') delete responseHeaders[key];
  }
  let bodyText = await response.text();

  // /api/logs、/api/reqrecords 空体兜底：真机曾返回空响应无 JSON，
  // 用恢复的 logBuffer/reqRecords 拼装，保证管理页可读
  if (method === 'GET' && pathText.endsWith('/api/logs') && !bodyText.trim()) {
    const lines = (globals.logBuffer || []).slice(-200)
      .map(entry => `[${entry.timestamp}] ${entry.level}: ${entry.message}`);
    bodyText = lines.join('\n') || '(no logs yet)';
    responseHeaders['content-type'] = 'text/plain; charset=utf-8';
  }
  if (method === 'GET' && pathText.endsWith('/api/reqrecords') && !bodyText.trim()) {
    bodyText = JSON.stringify({
      records: [...(globals.reqRecords || [])].reverse(),
      todayReqNum: globals.todayReqNum || 0,
    });
    responseHeaders['content-type'] = 'application/json; charset=utf-8';
  }

  await settleTasks(tasks);
  clearRequestBudget();
  // 只读管理接口跳过全量快照落盘（大 JSON 序列化+写入曾拖慢响应）；
  // 业务请求照常落盘保证缓存/收藏/本地弹幕跨调用
  const readOnlyAdmin = method === 'GET'
    && /^\/(?:[^/]+\/)?(?:api\/(?:logs|reqrecords|config|interface-detail(?:\/[^/]+)?)|admin)?\/?$/.test(pathText);
  const saved = readOnlyAdmin ? null : saveAllSnapshots();
  checkpoint('done', {
    path: pathText.replace(/^\/[^/]+/, '/<token>'),
    status: response.status,
    ms: Date.now() - startedAt,
    saved: savedField(saved),
  });
  doneResponse(response.status, responseHeaders, bodyText);
}

main().catch(error => {
  console.log(`${LOG_PREFIX} fatal: ${error?.stack || error}`);
  try {
    if (typeof $request !== 'undefined' && $request?.url) {
      doneJson(500, { success: false, errorCode: 500, errorMessage: String(error?.message || error) });
    } else {
      doneCron();
    }
  } catch { /* $done 已调用或宿主异常时无可挽回 */ }
});
