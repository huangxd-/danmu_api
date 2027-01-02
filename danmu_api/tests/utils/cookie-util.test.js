// Bilibili 扫码登录平台门控：仅 Shadowrocket 的 QR generate/check 与
// Cookie 校验走 httpGet（插件版 fetch 垫片在 Shadowrocket webview 下曾
// 挂死整实例）；Loon/Node/其他部署保持原裸 fetch 路径。
// 区分方式：服务端 httpGet 底层 fetch 的 init 带 signal/redirect，
// 裸 fetch 的 init 只有 headers（校验另带 method: 'GET'）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCookieVerify, handleQRCheck, handleQRGenerate } from '../../utils/cookie-util.js';
import { globals } from '../../configs/globals.js';
import { withMockFetch } from '../helpers/context.js';

// 本文件默认按 Shadowrocket 平台跑；非 Shadowrocket 用例用 withPlatform 切换
globals.deployPlatform = 'shadowrocket';

async function withPlatform(platform, run) {
  const previous = globals.deployPlatform;
  globals.deployPlatform = platform;
  try {
    return await run();
  } finally {
    globals.deployPlatform = previous;
  }
}

function mockResponse(data, { status = 200, setCookies = [] } = {}) {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const sc of setCookies) headers.append('set-cookie', sc);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers,
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
    json: async () => (typeof data === 'string' ? JSON.parse(data) : data),
  };
}

async function readJson(response) {
  return JSON.parse(await response.text());
}

test('QR generate 成功返回 data 且请求 passport 接口（Shadowrocket 走 httpGet）', async () => {
  const urls = [];
  const inits = [];
  await withMockFetch(async (url, init) => {
    urls.push(String(url));
    inits.push(init);
    return mockResponse({
      code: 0,
      message: 'OK',
      data: { url: 'https://account.bilibili.com/h5/auth/scan-web?qrcode_key=testkey123', qrcode_key: 'testkey123' },
    });
  }, async () => {
    const result = await readJson(await handleQRGenerate());
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.qrcode_key, 'testkey123');
  });
  assert.strictEqual(urls.length, 1);
  assert.match(urls[0], /passport\.bilibili\.com\/x\/passport-login\/web\/qrcode\/generate/);
  // httpGet 底层 fetch 带超时 signal，裸 fetch 没有
  assert.ok(inits[0]?.signal instanceof AbortSignal);
});

test('QR generate 上游 code 非 0 时返回失败', async () => {
  await withMockFetch(async () => mockResponse({ code: -400, message: '请求错误' }), async () => {
    const response = await handleQRGenerate();
    assert.strictEqual(response.status, 500);
    const result = await readJson(response);
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.message, '请求错误');
  });
});

test('QR generate 请求抛错时返回失败且不挂死', async () => {
  await withMockFetch(async () => { throw new Error('network down'); }, async () => {
    const response = await handleQRGenerate();
    assert.strictEqual(response.status, 500);
    const result = await readJson(response);
    assert.strictEqual(result.success, false);
  });
});

test('QR check 登录成功从 Set-Cookie 提取 Cookie', async () => {
  await withMockFetch(async (url) => {
    assert.match(String(url), /qrcode\/poll\?qrcode_key=testkey123/);
    return mockResponse(
      { code: 0, data: { code: 0, message: '' } },
      {
        setCookies: [
          'SESSDATA=sess-value%2C123; Domain=.bilibili.com; Path=/; HttpOnly',
          'bili_jct=jct-value; Domain=.bilibili.com; Path=/',
          'DedeUserID=12345; Domain=.bilibili.com; Path=/',
          'DedeUserID__ckMd5=md5-value; Domain=.bilibili.com; Path=/',
          'sid=sid-value; Domain=.bilibili.com; Path=/',
        ],
      },
    );
  }, async () => {
    const request = { json: async () => ({ qrcode_key: 'testkey123' }) };
    const result = await readJson(await handleQRCheck(request));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.code, 0);
    assert.match(result.data.cookie, /SESSDATA=sess-value%2C123/);
    assert.match(result.data.cookie, /bili_jct=jct-value/);
    assert.match(result.data.cookie, /DedeUserID=12345/);
    assert.match(result.data.cookie, /DedeUserID__ckMd5=md5-value/);
    assert.match(result.data.cookie, /sid=sid-value/);
  });
});

test('QR check 无 Set-Cookie 时走 url 参数兜底', async () => {
  await withMockFetch(async () => mockResponse({
    code: 0,
    data: {
      code: 0,
      message: '',
      url: 'https://passport.biligame.com/x/passport-login/web/crossDomain?SESSDATA=url-sess&bili_jct=url-jct&DedeUserID=67890',
    },
  }), async () => {
    const request = { json: async () => ({ qrcodeKey: 'testkey123' }) };
    const result = await readJson(await handleQRCheck(request));
    assert.strictEqual(result.data.code, 0);
    assert.match(result.data.cookie, /SESSDATA=url-sess/);
    assert.match(result.data.cookie, /bili_jct=url-jct/);
    assert.match(result.data.cookie, /DedeUserID=67890/);
  });
});

test('QR check 等待扫码不返回 cookie，缺参数返回 400', async () => {
  await withMockFetch(async () => mockResponse({ code: 0, data: { code: 86101, message: '未扫码' } }), async () => {
    const request = { json: async () => ({ qrcode_key: 'testkey123' }) };
    const result = await readJson(await handleQRCheck(request));
    assert.strictEqual(result.data.code, 86101);
    assert.strictEqual(result.data.cookie, undefined);
  });

  const badRequest = { json: async () => ({}) };
  const response = await handleQRCheck(badRequest);
  assert.strictEqual(response.status, 400);
});

// Cookie 校验（nav 接口）同样平台门控：Shadowrocket 走 httpGet，其余裸 fetch。
const VERIFY_COOKIE = 'SESSDATA=sess-value; bili_jct=jct-value';
const verifyRequest = () => ({ json: async () => ({ cookie: VERIFY_COOKIE }) });

test('Cookie 校验成功返回 isValid 与用户名且带 Cookie 头请求 nav', async () => {
  const seen = [];
  await withMockFetch(async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers || {}, init });
    return mockResponse({ code: 0, data: { isLogin: true, uname: '测试用户', mid: 12345, face: 'https://example.invalid/face.jpg' } });
  }, async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.isValid, true);
    assert.strictEqual(result.data.checked, 'input');
    assert.strictEqual(result.data.uname, '测试用户');
  });
  assert.strictEqual(seen.length, 1);
  assert.match(seen[0].url, /api\.bilibili\.com\/x\/web-interface\/nav/);
  assert.strictEqual(seen[0].headers.Cookie, VERIFY_COOKIE);
  assert.ok(seen[0].init?.signal instanceof AbortSignal);
});

test('Cookie 校验未登录返回 isValid false', async () => {
  await withMockFetch(async () => mockResponse({ code: 0, message: '0', data: { isLogin: false } }), async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.isValid, false);
    assert.match(result.data.error, /账号未登录/);
  });
});

test('Cookie 校验请求失败返回 isValid false 不抛错', async () => {
  await withMockFetch(async () => { throw new Error('network down'); }, async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.isValid, false);
    assert.match(result.data.error, /验证请求失败/);
  });

  // 非 2xx（风控页）同样进请求失败分支
  await withMockFetch(async () => mockResponse('<html>风控</html>', { status: 412 }), async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.data.isValid, false);
    assert.match(result.data.error, /验证请求失败/);
  });

  // 200 但响应非 JSON 进解析失败分支
  await withMockFetch(async () => mockResponse('<html>not json</html>'), async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.data.isValid, false);
    assert.match(result.data.error, /验证响应解析失败/);
  });
});

// ---- 非 Shadowrocket（Node/Loon）：保持原裸 fetch 路径与原错误文案 ----

test('Node 平台 QR generate 走裸 fetch（init 只有 headers）', async () => {
  const inits = [];
  await withPlatform('node', () => withMockFetch(async (url, init) => {
    inits.push(init);
    return mockResponse({
      code: 0,
      message: 'OK',
      data: { url: 'https://account.bilibili.com/h5/auth/scan-web?qrcode_key=testkey123', qrcode_key: 'testkey123' },
    });
  }, async () => {
    const result = await readJson(await handleQRGenerate());
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.data.qrcode_key, 'testkey123');
  }));
  assert.strictEqual(inits.length, 1);
  assert.strictEqual(inits[0]?.signal, undefined);
  assert.deepStrictEqual(Object.keys(inits[0]), ['headers']);
});

test('Loon 平台 QR check 走裸 fetch 且原 Set-Cookie 提取不变', async () => {
  const seen = [];
  await withPlatform('loon', () => withMockFetch(async (url, init) => {
    seen.push({ url: String(url), init });
    return mockResponse(
      { code: 0, data: { code: 0, message: '' } },
      {
        setCookies: [
          'SESSDATA=sess-value%2C123; Domain=.bilibili.com; Path=/; HttpOnly',
          'bili_jct=jct-value; Domain=.bilibili.com; Path=/',
          'DedeUserID=12345; Domain=.bilibili.com; Path=/',
        ],
      },
    );
  }, async () => {
    const request = { json: async () => ({ qrcode_key: 'a+b/c=' }) };
    const result = await readJson(await handleQRCheck(request));
    assert.strictEqual(result.data.code, 0);
    assert.match(result.data.cookie, /SESSDATA=sess-value%2C123/);
    assert.match(result.data.cookie, /bili_jct=jct-value/);
    assert.match(result.data.cookie, /DedeUserID=12345/);
  }));
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].init?.signal, undefined);
  // 原路径 poll URL 不做 encodeURIComponent
  assert.ok(seen[0].url.endsWith('qrcode_key=a+b/c='));
});

test('Node 平台 Cookie 校验走裸 fetch 且非 2xx 文案为原格式', async () => {
  const inits = [];
  await withPlatform('node', () => withMockFetch(async (url, init) => {
    inits.push(init);
    return mockResponse('<html>风控</html>', { status: 412 });
  }, async () => {
    const result = await readJson(await handleCookieVerify(verifyRequest()));
    assert.strictEqual(result.data.isValid, false);
    assert.strictEqual(result.data.error, '验证请求失败：HTTP 412 - <html>风控</html>');
  }));
  assert.strictEqual(inits.length, 1);
  assert.strictEqual(inits[0]?.signal, undefined);
  assert.strictEqual(inits[0]?.method, 'GET');
  assert.strictEqual(inits[0]?.headers.Cookie, VERIFY_COOKIE);
});
