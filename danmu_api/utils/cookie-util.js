import { httpGet, jsonResponse } from './http-util.js';
import { log } from './log-util.js';
import { globals } from '../configs/globals.js';
import { HandlerFactory } from '../configs/handlers/handler-factory.js';

// ================================
// Bilibili Cookie 工具
// ================================

// 存储二维码登录会话（内存存储，仅用于短期轮询状态）
const qrLoginSessions = new Map();

/**
 * 从运行时环境获取当前已保存的 Cookie
 *
 * 说明：
 * - 不做任何“写入内存”持久化逻辑
 * - 仅从当前环境变量/进程环境/运行时配置中读取
 */
function getCookieFromRuntime() {
  // 1) 优先使用已加载到 globals 的配置（最常见）
  try {
    if (globals && typeof globals.bilibliCookie === 'string' && globals.bilibliCookie) {
      return globals.bilibliCookie;
    }
  } catch (_) {
    // ignore
  }

  // 2) 兜底：直接读运行时 env 对象或 process.env
  try {
    if (globals && globals.env && typeof globals.env.BILIBILI_COOKIE === 'string' && globals.env.BILIBILI_COOKIE) {
      return globals.env.BILIBILI_COOKIE;
    }
  } catch (_) {
    // ignore
  }

  if (typeof process !== 'undefined' && process.env && typeof process.env.BILIBILI_COOKIE === 'string' && process.env.BILIBILI_COOKIE) {
    return process.env.BILIBILI_COOKIE;
  }

  return '';
}

/**
 * 尝试从 Cookie 中解析过期时间（Unix 秒）
 *
 * 说明：
 * - B 站 SESSDATA 常见格式中会携带一个时间戳片段（不同场景可能不存在/格式不同）
 * - 解析失败时，为了兼容旧逻辑，返回“现在 + 30 天”的估算值
 */
function parseExpiresFromCookie(cookie) {
  try {
    const match = cookie.match(/SESSDATA=([^;]+)/);
    if (!match) {
      return Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60);
    }

    const sessDataRaw = match[1];
    const decoded = decodeURIComponent(sessDataRaw);

    // 提取可能的时间戳（10位或更长的纯数字段），取最接近“未来”的合理值
    const now = Math.floor(Date.now() / 1000);
    const candidates = (decoded.match(/\d{10,}/g) || [])
      .map(s => Number(s))
      .filter(n => Number.isFinite(n));

    // 只保留未来且不超过 10 年的候选值
    const tenYears = 10 * 365 * 24 * 60 * 60;
    const future = candidates.filter(n => n > now && n < now + tenYears);

    if (future.length > 0) {
      // 一般越大越接近真实过期时间
      return Math.max(...future);
    }

    // 兼容旧实现：如果逗号分割第二段是时间戳
    if (decoded.includes(',')) {
      const parts = decoded.split(',');
      if (parts.length > 1) {
        const ts = parseInt(parts[1], 10);
        if (!isNaN(ts) && ts > now) {
          return ts;
        }
      }
    }
  } catch (e) {
    // ignore
  }

  // fallback：估算 30 天
  return Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60);
}

// B站 Cookie 相关请求（扫码 generate/poll、nav 校验）的平台门控分发：
// 仅 Shadowrocket 走 httpGet——插件版裸 fetch 靠垫片桥接且带 binary-mode，
// Shadowrocket webview 下实测挂死整实例，httpGet 是各源已真机验证的路径。
// Loon/Node/其他部署保持原裸 fetch 路径与原错误分支，行为不变。
// globals.deployPlatform 由 worker 入口设置：插件传 loon/shadowrocket，
// Node 传 node，云部署为各自平台名。
function isShadowrocketPlatform() {
  return String(globals.deployPlatform || '').toLowerCase() === 'shadowrocket';
}

// 返回 { viaHttpGet, data, headers }（Shadowrocket，data 为已解析 JSON）
// 或 { viaHttpGet: false, response }（其他部署，调用方按原代码处理 Response）。
async function biliGet(url, headers, fetchInit = {}) {
  if (isShadowrocketPlatform()) {
    const { data, headers: responseHeaders } = await httpGet(url, {
      headers,
      timeout: 10000,
      bypassCache: true,
    });
    return { viaHttpGet: true, data, headers: responseHeaders };
  }
  const response = await fetch(url, { ...fetchInit, headers });
  return { viaHttpGet: false, response };
}

/**
 * 验证 Cookie 有效性
 */
async function verifyCookieValidity(cookie) {
  if (!cookie) {
    return { isValid: false, error: '缺少Cookie' };
  }

  // 简单格式检查
  if (!cookie.includes('SESSDATA') || !cookie.includes('bili_jct')) {
    return { isValid: false, error: 'Cookie格式不完整（需要包含 SESSDATA 和 bili_jct）' };
  }

  try {
    const result = await biliGet('https://api.bilibili.com/x/web-interface/nav', {
      'Cookie': cookie,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://www.bilibili.com/',
      'Origin': 'https://www.bilibili.com',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }, { method: 'GET' });

    let data;
    if (result.viaHttpGet) {
      // Shadowrocket httpGet 非 2xx 直接抛错进 catch；data 为已解析 JSON，
      // 解析失败时为原文字符串。
      data = result.data;
      if (!data || typeof data !== 'object') {
        const text = typeof data === 'string' ? data : '';
        return { isValid: false, error: `验证响应解析失败：${text ? text.slice(0, 80) : '响应为空'}` };
      }
    } else {
      const response = result.response;

      // 非 2xx 直接报错（B站有时会返回风控页/HTML）
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        return {
          isValid: false,
          error: `验证请求失败：HTTP ${response.status}${text ? ' - ' + text.slice(0, 80) : ''}`
        };
      }

      try {
        data = await response.json();
      } catch (e) {
        const text = await response.text().catch(() => '');
        return { isValid: false, error: `验证响应解析失败：${text ? text.slice(0, 80) : e.message}` };
      }
    }

    // 登录成功
    if (data?.code === 0 && data?.data?.isLogin) {
      return {
        isValid: true,
        data: {
          uname: data.data.uname,
          mid: data.data.mid,
          face: data.data.face
        }
      };
    }

    // code=0 但未登录，message 经常是 "0"，需要单独处理
    if (data?.code === 0 && data?.data && data.data.isLogin === false) {
      return { isValid: false, error: '账号未登录（Cookie 已失效）' };
    }

    return { isValid: false, error: data?.message || 'Cookie无效或已过期' };
  } catch (error) {
    return { isValid: false, error: '验证请求失败: ' + error.message };
  }
}

/**
 * 统一 Cookie 校验响应
 */
async function buildCookieStatusResult(cookie, checked = 'saved') {
  if (!cookie) {
    return {
      success: true,
      data: {
        isValid: false,
        checked,
        error: '未配置Cookie'
      }
    };
  }

  const verifyResult = await verifyCookieValidity(cookie);

  if (!verifyResult.isValid) {
    return {
      success: true,
      data: {
        isValid: false,
        checked,
        error: verifyResult.error || 'Cookie无效或已失效'
      }
    };
  }

  return {
    success: true,
    data: {
      isValid: true,
      checked,
      uname: verifyResult.data?.uname || '未知用户',
      expiresAt: parseExpiresFromCookie(cookie)
    }
  };
}

/**
 * 获取当前保存的 Cookie 状态（读取环境变量）
 */
export async function handleCookieStatus() {
  try {
    const cookie = getCookieFromRuntime();
    const result = await buildCookieStatusResult(cookie, 'saved');
    return jsonResponse(result);
  } catch (error) {
    return jsonResponse({ success: false, message: error.message }, 500);
  }
}

/**
 * 校验指定 Cookie（用于前端输入框实时检测）
 *
 * - body.cookie 存在：校验该 cookie
 * - body.cookie 不存在/全为*：校验当前已保存 cookie
 */
export async function handleCookieVerify(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch (_) {
      body = {};
    }

    const rawCookie = typeof body.cookie === 'string' ? body.cookie.trim() : '';
    const useSaved = !rawCookie || /^\*+$/.test(rawCookie);

    const cookie = useSaved ? getCookieFromRuntime() : rawCookie;
    const checked = useSaved ? 'saved' : 'input';

    const result = await buildCookieStatusResult(cookie, checked);
    return jsonResponse(result);
  } catch (error) {
    return jsonResponse({ success: false, message: error.message }, 500);
  }
}

const BILI_QR_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Referer': 'https://www.bilibili.com/'
};

// 错误文本可能内嵌完整 URL（含 qrcode_key），进日志前统一脱敏
function redactQrSecrets(text) {
  return String(text || '').replace(/qrcode_key=[^&\s'")]+/g, 'qrcode_key=***');
}

/**
 * 生成二维码
 *
 * 请求经 biliGet 平台门控：仅 Shadowrocket 走 httpGet（裸 fetch 垫片在
 * 其 webview 下实测挂死整实例），Loon/Node/其他部署保持原裸 fetch。
 */
export async function handleQRGenerate() {
  const viaShadowrocket = isShadowrocketPlatform();
  if (viaShadowrocket) log('info', '[cookie] 开始生成 Bilibili 登录二维码');
  try {
    const result = await biliGet(
      'https://passport.bilibili.com/x/passport-login/web/qrcode/generate',
      BILI_QR_HEADERS
    );
    const data = result.viaHttpGet ? result.data : await result.response.json();

    if (result.viaHttpGet ? (data?.code !== 0 || !data?.data?.qrcode_key) : data.code !== 0) {
      if (viaShadowrocket) log('error', `[cookie] 生成二维码失败: code=${data?.code ?? 'unknown'}`);
      return jsonResponse({ success: false, message: data?.message || '生成二维码失败' }, 500);
    }

    // 记录会话
    qrLoginSessions.set(data.data.qrcode_key, {
      createTime: Date.now(),
      status: 'generated'
    });

    if (viaShadowrocket) log('info', '[cookie] 二维码生成成功，等待扫码');
    return jsonResponse({
      success: true,
      data: data.data
    });
  } catch (error) {
    if (!viaShadowrocket) {
      return jsonResponse({ success: false, message: error.message }, 500);
    }
    log('error', `[cookie] 生成二维码请求失败: ${redactQrSecrets(error.message)}`);
    return jsonResponse({ success: false, message: redactQrSecrets(error.message) }, 500);
  }
}

/**
 * 从响应头 Set-Cookie 提取登录所需 Cookie
 *
 * 非 Shadowrocket 裸 fetch 路径的原实现，保持不变。
 */
function extractLoginCookieFromResponse(response) {
  const cookieMap = new Map();

  // 兼容 Cloudflare Workers / Node(undici) 的 Headers.getSetCookie()
  let setCookies = [];
  try {
    if (response?.headers && typeof response.headers.getSetCookie === 'function') {
      setCookies = response.headers.getSetCookie() || [];
    } else {
      const sc = response?.headers?.get?.('set-cookie');
      if (sc) setCookies = [sc];
    }
  } catch (_) {
    setCookies = [];
  }

  // 解析 name=value
  for (const sc of setCookies) {
    if (!sc || typeof sc !== 'string') continue;
    const first = sc.split(';')[0];
    const idx = first.indexOf('=');
    if (idx <= 0) continue;
    const name = first.slice(0, idx).trim();
    const value = first.slice(idx + 1).trim();
    if (!name) continue;
    cookieMap.set(name, value);
  }

  const sess = cookieMap.get('SESSDATA');
  const biliJct = cookieMap.get('bili_jct');
  const dede = cookieMap.get('DedeUserID');
  const dedeMd5 = cookieMap.get('DedeUserID__ckMd5');
  const sid = cookieMap.get('sid');

  if (!sess) {
    return null;
  }

  // 组装 Cookie（最小可用集合 + 常见字段）
  const parts = [`SESSDATA=${sess}`];
  if (biliJct) parts.push(`bili_jct=${biliJct}`);
  if (dede) parts.push(`DedeUserID=${dede}`);
  if (dedeMd5) parts.push(`DedeUserID__ckMd5=${dedeMd5}`);
  if (sid) parts.push(`sid=${sid}`);

  return parts.join('; ');
}

/**
 * 从 httpGet 返回的 headers 普通对象提取登录所需 Cookie
 *
 * 仅 Shadowrocket 路径使用：插件版 httpGet headers 为小写键普通对象，
 * 多条 set-cookie 以换行合并（宿主也可能逗号合并）。
 */
function extractLoginCookieFromHeaders(headers) {
  const cookieMap = new Map();
  const LOGIN_COOKIE_NAMES = new Set(['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']);

  let setCookies = [];
  try {
    if (headers && typeof headers.getSetCookie === 'function') {
      setCookies = headers.getSetCookie() || [];
    } else if (headers && typeof headers.get === 'function') {
      const sc = headers.get('set-cookie');
      if (sc) setCookies = [sc];
    } else if (headers && typeof headers === 'object') {
      const key = Object.keys(headers).find(k => k.toLowerCase() === 'set-cookie');
      const sc = key ? headers[key] : null;
      if (Array.isArray(sc)) setCookies = sc;
      else if (sc) setCookies = [String(sc)];
    }
  } catch (_) {
    setCookies = [];
  }

  // 先按换行/逗号（后跟 name=）拆多条合并，再逐段解析 name=value，
  // 只收登录所需字段，Domain/Path/Expires 等属性段自动忽略；
  // 这样服务端 ';' 合并成一条时也能把后面的 bili_jct 等一并收齐。
  for (const sc of setCookies) {
    if (!sc || typeof sc !== 'string') continue;
    for (const piece of sc.split(/\n|,(?=\s*[A-Za-z0-9_]+=)/)) {
      for (const segment of piece.split(';')) {
        const idx = segment.indexOf('=');
        if (idx <= 0) continue;
        const name = segment.slice(0, idx).trim();
        if (!LOGIN_COOKIE_NAMES.has(name)) continue;
        const value = segment.slice(idx + 1).trim();
        if (value) cookieMap.set(name, value);
      }
    }
  }

  const sess = cookieMap.get('SESSDATA');
  const biliJct = cookieMap.get('bili_jct');
  const dede = cookieMap.get('DedeUserID');
  const dedeMd5 = cookieMap.get('DedeUserID__ckMd5');
  const sid = cookieMap.get('sid');

  if (!sess) {
    return null;
  }

  // 组装 Cookie（最小可用集合 + 常见字段）
  const parts = [`SESSDATA=${sess}`];
  if (biliJct) parts.push(`bili_jct=${biliJct}`);
  if (dede) parts.push(`DedeUserID=${dede}`);
  if (dedeMd5) parts.push(`DedeUserID__ckMd5=${dedeMd5}`);
  if (sid) parts.push(`sid=${sid}`);

  return parts.join('; ');
}

/**
 * 检查二维码扫描状态
 */
export async function handleQRCheck(request) {
  let qrcodeKey = null;
  const viaShadowrocket = isShadowrocketPlatform();
  try {
    const body = await request.json();
    qrcodeKey = body.qrcodeKey || body.qrcode_key;

    if (!qrcodeKey) {
      return jsonResponse({ success: false, message: '缺少qrcodeKey参数' }, 400);
    }

    // Shadowrocket 路径对 qrcode_key 编码且插件版 httpGet 日志自带脱敏；
    // 非 Shadowrocket 保持原裸 fetch URL 拼法不变。
    const poll = await biliGet(
      viaShadowrocket
        ? `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`
        : `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${qrcodeKey}`,
      BILI_QR_HEADERS
    );
    const data = poll.viaHttpGet ? poll.data : await poll.response.json();

    let cookie = null;

    // 登录成功
    if (data?.data?.code === 0) {
      // 优先从 Set-Cookie 里拿
      cookie = poll.viaHttpGet
        ? extractLoginCookieFromHeaders(poll.headers)
        : extractLoginCookieFromResponse(poll.response);

      // 兜底：极少数情况下可能从 url 参数拿到（保留旧逻辑）
      if (!cookie && data?.data?.url) {
        try {
          const url = new URL(data.data.url);
          const params = new URLSearchParams(url.search);
          const SESSDATA = decodeURIComponent(params.get('SESSDATA') || '');
          const bili_jct = decodeURIComponent(params.get('bili_jct') || '');
          const DedeUserID = decodeURIComponent(params.get('DedeUserID') || '');

          if (SESSDATA) {
            const parts = [`SESSDATA=${SESSDATA}`];
            if (bili_jct) parts.push(`bili_jct=${bili_jct}`);
            if (DedeUserID) parts.push(`DedeUserID=${DedeUserID}`);
            cookie = parts.join('; ');
          }
        } catch (_) {
          // ignore
        }
      }
    }

    const result = {
      success: true,
      data: {
        code: data?.data?.code,
        message: data?.data?.message || ''
      }
    };

    if (cookie) {
      result.data.cookie = cookie;
    }

    // 仅 Shadowrocket 打扫码状态日志；轮询等待态（86101）不打避免刷屏
    if (viaShadowrocket && data?.data?.code === 0) {
      log('info', `[cookie] 扫码登录成功，Cookie ${cookie ? '已提取' : '提取失败'}`);
    } else if (viaShadowrocket && data?.data?.code !== 86101 && data?.data?.code !== 86090) {
      log('info', `[cookie] 扫码状态 code=${data?.data?.code ?? 'unknown'}`);
    }

    return jsonResponse(result);
  } catch (error) {
    if (!viaShadowrocket) {
      return jsonResponse({ success: false, message: error.message }, 500);
    }
    log('error', `[cookie] 检查扫码状态失败: ${redactQrSecrets(error.message)}`);
    return jsonResponse({ success: false, message: redactQrSecrets(error.message) }, 500);
  } finally {
    // 检查完成后清理会话记录，防止长期运行后内存累积
    if (qrcodeKey) {
      qrLoginSessions.delete(qrcodeKey);
    }
  }
}

/**
 * 保存 Cookie（写入环境变量 BILIBILI_COOKIE）
 *
 * 重要：
 * - 不再写入 Globals/内存变量做“伪持久化”
 * - 与其它环境变量保持一致：通过 handler.setEnv 写入各部署平台
 */
export async function handleCookieSave(request) {
  try {
    const body = await request.json();
    const cookie = (body.cookie || '').trim();

    if (!cookie) {
      return jsonResponse({ success: false, message: '缺少cookie参数' }, 400);
    }

    if (!cookie.includes('SESSDATA') || !cookie.includes('bili_jct')) {
      return jsonResponse({ success: false, message: 'Cookie格式不正确' }, 400);
    }

    const verifyResult = await verifyCookieValidity(cookie);

    if (!verifyResult.isValid) {
      return jsonResponse({
        success: false,
        message: 'Cookie验证失败: ' + (verifyResult.error || '无效')
      }, 400);
    }

    // 与其它环境变量保持一致：调用各平台 handler 写入
    const deployPlatform = globals.deployPlatform;
    const handler = await HandlerFactory.getHandler(deployPlatform);
    if (!handler) {
      return jsonResponse({
        success: false,
        message: `Cookie保存失败：不支持的部署平台 ${deployPlatform || 'unknown'}`
      }, 400);
    }
    const ok = await handler.setEnv('BILIBILI_COOKIE', cookie);

    if (!ok) {
      return jsonResponse({ success: false, message: 'Cookie保存失败：环境变量写入失败' }, 500);
    }

    return jsonResponse({
      success: true,
      data: {
        uname: verifyResult.data?.uname
      },
      message: 'Cookie保存成功'
    });
  } catch (error) {
    return jsonResponse({ success: false, message: error.message }, 500);
  }
}
