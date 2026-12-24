// HTTP 工具：httpPatch 与 GET/POST 行为一致
// 由原单文件测试 worker.test.js 机械拆分而来，用例名与断言未做改动。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import {
  httpGet, httpPatch, httpPut, httpDelete, jsonResponse, xmlResponse, binResponse, buildQueryString,
  sortedQueryString, updateQueryString, getPathname, toLogSourceName, runWithHttpCache,
  getPageTitle, httpGetWithStreamCheck, sourceLogContext, httpCacheContext, httpPost, isHttpUrl, isPublicHttpUrl,
  resolvePublicHttpTarget, createPinnedLookup, shouldSwitchRedirectToGet, getActiveSsrfPolicy, resolveEnvProxyUrl,
  httpFailureContext,
} from '../../utils/http-util.js';
import {
  parseIpCidrRule, parseIpCidrList, isIpInCidr, detectRuntimePlatformProfile, resolveSsrfPolicy,
} from '../../utils/http-shared-ssrf.js';
import { Globals } from '../../configs/globals.js';
import { mockJsonResponse, withMockFetch, withMockDns } from '../helpers/context.js';

test('httpPatch 的 allow_redirects 与 GET/POST 行为一致', async () => {
  let seenOptions = null;
  const capture = async (url, options) => { seenOptions = options; return mockJsonResponse({}, url); };

  await withMockFetch(capture, () => httpPatch('http://example.com/a', 'body', { allow_redirects: false }));
  assert.strictEqual(seenOptions.redirect, 'manual', '禁止重定向时使用 manual');

  await withMockFetch(capture, () => httpPatch('http://example.com/b', 'body', {}));
  assert.strictEqual(seenOptions.redirect, 'follow', '默认跟随重定向');
});

test('httpGet 重试成功后不计失败，最终失败只计一次', async () => {
  const successState = { failures: 0, lastError: null, hadSuccess: false };
  let calls = 0;
  const result = await httpFailureContext.run(successState, () => withMockFetch(
    async () => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error('first attempt timed out'), { cause: { code: 'ETIMEDOUT' } });
      }
      return new Response('[]', { status: 200 });
    },
    () => httpGet('https://retry.example.com/ok', { retries: 1, timeout: 1000 }),
  ));
  assert.deepStrictEqual(result.data, []);
  assert.strictEqual(successState.failures, 0, '中间失败次数不累计');
  assert.strictEqual(successState.hadSuccess, true, '记录曾成功响应');

  const failedState = { failures: 0, lastError: null, hadSuccess: false };
  calls = 0;
  await assert.rejects(
    httpFailureContext.run(failedState, () => withMockFetch(
      async () => {
        calls += 1;
        throw Object.assign(new Error('timeout'), { cause: { code: 'ETIMEDOUT' } });
      },
      () => httpGet('https://retry.example.com/fail', { retries: 1, timeout: 1000 }),
    )),
    /timeout/,
  );
  assert.strictEqual(calls, 2);
  assert.strictEqual(failedState.failures, 1, '重试耗尽后只记一次失败');
  assert.strictEqual(failedState.hadSuccess, false);
});

// ============================================================================
// http-util 纯 helper 与流式请求：全部离线（出网一律用 mock fetch / 内存 Response）
// ============================================================================

test('http-util buildQueryString 保持插入顺序并对键值编码', () => {
  assert.strictEqual(buildQueryString({ a: 1, b: '中文 值' }), 'a=1&b=%E4%B8%AD%E6%96%87%20%E5%80%BC');
  assert.strictEqual(buildQueryString({ a: 1, b: '中文 值' }, false), 'a=1&b=中文 值', 'encode=false 时原样拼接');
  assert.strictEqual(buildQueryString({ 'k e y': 'v&=x' }), 'k%20e%20y=v%26%3Dx', '键同样编码');
  assert.strictEqual(buildQueryString({ z: 1, a: 2 }), 'z=1&a=2', '不做 key 排序（顺序由调用方决定）');
  assert.strictEqual(buildQueryString({}), '');
});

test('http-util sortedQueryString 键排序并归一化布尔与空值', () => {
  assert.strictEqual(sortedQueryString({ b: 2, a: 1 }), 'a=1&b=2');
  assert.strictEqual(sortedQueryString({ flag: true, off: false }), 'flag=true&off=false', '布尔转字符串');
  assert.strictEqual(sortedQueryString({ a: null, b: undefined, c: 0 }), 'a=&b=&c=0', 'null/undefined 归一为空串');
  assert.strictEqual(sortedQueryString({ 'a key': '中 文' }), 'a%20key=%E4%B8%AD%20%E6%96%87', '键值都编码');
  assert.strictEqual(sortedQueryString(), '');
});

test('http-util updateQueryString 合并参数、覆盖同名键并保留 hash', () => {
  assert.strictEqual(updateQueryString('https://a.com/p?x=1&y=2', { y: 3, z: 4 }), 'https://a.com/p?x=1&y=3&z=4');
  assert.strictEqual(updateQueryString('https://a.com/p', { a: '中 文' }), 'https://a.com/p?a=%E4%B8%AD%20%E6%96%87');
  assert.strictEqual(updateQueryString('https://a.com/p?x=1#frag', { y: 2 }), 'https://a.com/p?x=1&y=2#frag',
    'hash 保留在末尾');
  assert.strictEqual(updateQueryString('https://a.com/p?x=1', {}), 'https://a.com/p?x=1', '未传入参数时保持原查询串');
});

test('http-util getPathname 支持带协议、无协议、无路径与带查询/片段', () => {
  assert.strictEqual(getPathname('https://a.com/b/c?x=1#h'), '/b/c');
  assert.strictEqual(getPathname('https://a.com'), '/', '无路径时返回根路径');
  assert.strictEqual(getPathname('https://a.com/'), '/');
  assert.strictEqual(getPathname('//cdn.a.com/x/y'), '/x/y', '协议相对地址');
  assert.strictEqual(getPathname('/only/path?q=1'), '/only/path');
  assert.strictEqual(getPathname('https://a.com/p#frag'), '/p');
});

test('http-util jsonResponse / xmlResponse / binResponse 的响应头与状态码', async () => {
  const json = jsonResponse({ ok: true, text: '中文' }, 201);
  assert.strictEqual(json.status, 201);
  assert.strictEqual(json.headers.get('content-type'), 'application/json');
  assert.strictEqual(json.headers.get('access-control-allow-origin'), '*');
  assert.deepStrictEqual(await json.json(), { ok: true, text: '中文' });

  const xml = xmlResponse('<?xml version="1.0"?><i><d p="1"/></i>', 200);
  assert.strictEqual(xml.headers.get('content-type'), 'application/xml');
  assert.strictEqual(await xml.text(), '<?xml version="1.0"?><i><d p="1"/></i>');
  assert.throws(() => xmlResponse('<i/>'), /Expected data to be an XML string/, '非 XML 前缀直接报错');
  assert.throws(() => xmlResponse(123), /Expected data to be an XML string/, '非字符串直接报错');

  const bin = binResponse(new Uint8Array([1, 2, 3]));
  assert.strictEqual(bin.headers.get('content-type'), 'application/octet-stream');
  assert.strictEqual(bin.headers.get('content-disposition'), 'attachment; filename="data.bin"', '默认文件名');
  const named = binResponse(new Uint8Array([0]), 'danmu.xml', 206);
  assert.strictEqual(named.status, 206);
  assert.strictEqual(named.headers.get('content-disposition'), 'attachment; filename="danmu.xml"');
});

test('http-util toLogSourceName 映射调度键到日志名', () => {
  assert.strictEqual(toLogSourceName('360'), '360kan');
  assert.strictEqual(toLogSourceName('imgo'), 'mango');
  assert.strictEqual(toLogSourceName('bilibili'), 'bilibili', '无映射时原样返回');
  assert.strictEqual(toLogSourceName(''), '');
});

test('http-util runWithHttpCache / sourceLogContext 提供请求级隔离的上下文', async () => {
  const seen = [];
  await Promise.all([
    runWithHttpCache(async () => {
      const store = httpCacheContext.getStore();
      store.set('k', 'first');
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(['first', store.get('k'), store.size]);
    }),
    runWithHttpCache(async () => {
      const store = httpCacheContext.getStore();
      seen.push(['second', store.get('k'), store.size]);
      store.set('k', 'second');
    }),
  ]);
  const byName = Object.fromEntries(seen.map(([name, value, size]) => [name, [value, size]]));
  assert.deepStrictEqual(byName.first, ['first', 1], '并发请求各持一个缓存 Map，互不串味');
  assert.deepStrictEqual(byName.second, [undefined, 0], '第二个请求看不到第一个请求写入的键');

  const returned = await runWithHttpCache(() => 'result');
  assert.strictEqual(returned, 'result', '透传回调返回值');

  assert.strictEqual(sourceLogContext.getStore(), undefined, '未进入上下文时无 store');
  await sourceLogContext.run('bili', async () => {
    assert.strictEqual(sourceLogContext.getStore(), 'bili');
  });
});

test('http-util getPageTitle 解析标题实体，异常时回退 URL', async () => {
  const html = '<html><head><title> 无职转生 &amp; 到了异世界 &quot;S2&quot; </title></head></html>';
  const ok = await withMockFetch(
    async (url) => new Response(html, { status: 200 }),
    () => getPageTitle('https://v.qq.com/x/cover/a.html'),
  );
  assert.strictEqual(ok, '无职转生 & 到了异世界 "S2"', '去除首尾空白并解码常用实体');

  const noTitle = await withMockFetch(
    async () => new Response('<html><body>no title</body></html>', { status: 200 }),
    () => getPageTitle('https://v.qq.com/x/cover/b.html'),
  );
  assert.strictEqual(noTitle, 'https://v.qq.com/x/cover/b.html', '无 title 时回退原始 URL');

  const failed = await withMockFetch(
    async () => { throw new Error('mock network down'); },
    () => getPageTitle('https://v.qq.com/x/cover/c.html'),
  );
  assert.strictEqual(failed, 'https://v.qq.com/x/cover/c.html', '请求失败时同样回退 URL');
});

test('http-util httpPut / httpDelete 的方法与 body 传递', async () => {
  const calls = [];
  const capture = async (url, options) => { calls.push({ url, method: options.method, body: options.body }); return mockJsonResponse({}, url); };

  await withMockFetch(capture, () => httpPut('http://example.com/p', 'payload'));
  await withMockFetch(capture, () => httpDelete('http://example.com/d'));
  assert.deepStrictEqual(calls.map((call) => call.method), ['PUT', 'DELETE']);
  assert.strictEqual(calls[0].body, 'payload', 'PUT 需要传 body');
  assert.strictEqual(calls[1].body, undefined, 'DELETE 不传 body');
});

test('http-util httpGetWithStreamCheck 流式读取、嗅探回调与错误处理', async () => {
  const jsonBody = { list: [1, 2, 3] };
  const parsed = await withMockFetch(
    async () => new Response(JSON.stringify(jsonBody), { status: 200 }),
    () => httpGetWithStreamCheck('http://example.com/j'),
  );
  assert.deepStrictEqual(parsed, jsonBody, 'JSON 响应解析为对象');

  const text = await withMockFetch(
    async () => new Response('plain body', { status: 200 }),
    () => httpGetWithStreamCheck('http://example.com/t'),
  );
  assert.strictEqual(text, 'plain body', '非 JSON 响应返回文本');

  let sniffed = null;
  const rejected = await withMockFetch(
    async () => new Response('<!DOCTYPE html><html>验证页</html>', { status: 200 }),
    () => httpGetWithStreamCheck('http://example.com/h', {}, (prefix) => { sniffed = prefix; return false; }),
  );
  assert.strictEqual(rejected, null, '嗅探回调否定时丢弃结果');
  assert.match(sniffed, /^<!DOCTYPE html>/, '回调拿到响应前缀用于判定');

  const serverError = await withMockFetch(
    async () => new Response('nope', { status: 500 }),
    () => httpGetWithStreamCheck('http://example.com/e'),
  );
  assert.strictEqual(serverError, null, '非 2xx 由内部捕获并返回 null（调用方以 null 表示本次无数据）');
});

test('httpGetWithStreamCheck 对公网重定向逐跳校验并拒绝内网目标', async () => {
  const requested = [];
  const mock = async (url, init) => {
    requested.push({ url, redirect: init?.redirect });
    if (url === 'https://origin.example.com/stream') {
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9321/internal' } });
    }
    return new Response('{"ok":true}', { status: 200 });
  };
  const result = await withMockFetch(mock, () => httpGetWithStreamCheck('https://origin.example.com/stream'));
  assert.strictEqual(result, null, '指向内网的重定向目标被拒绝且函数按失败返回 null');
  assert.deepStrictEqual(requested.map(item => item.url), ['https://origin.example.com/stream']);
  assert.strictEqual(requested[0].redirect, 'manual', '公网流式请求使用逐跳校验的 manual 重定向模式');
});

test('isPublicHttpUrl 放行公网 http(s) 链接', () => {
  assert.strictEqual(isPublicHttpUrl('https://www.bilibili.com/video/BV1xx?v=1'), true);
  assert.strictEqual(isPublicHttpUrl('http://v.qq.com/x/cover/a.html'), true);
  assert.strictEqual(isPublicHttpUrl('http://5dm.dev/x'), true);
  assert.strictEqual(isPublicHttpUrl('http://172.32.5.4/x'), true, '172.16-31 之外按公网处理');
  assert.strictEqual(isPublicHttpUrl('http://8.8.8.8/x'), true);
  assert.strictEqual(isPublicHttpUrl('http://[2001:db8::1]/x'), true, '2000::/3 公网 IPv6 放行');
  assert.strictEqual(isPublicHttpUrl('http://internal.host/x'), true);
});

test('isPublicHttpUrl 拒绝环回、内网、保留网段与非标准 IP 写法', () => {
  assert.strictEqual(isPublicHttpUrl('http://localhost:9321/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://foo.localhost/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://localhost./x'), false, '域名尾部根点仍指向环回');
  assert.strictEqual(isPublicHttpUrl('http://foo.localhost./x'), false, '根点写法仍属 localhost 域名族');
  assert.strictEqual(isPublicHttpUrl('http://nas.local./x'), false, '尾部根点的 .local 域名');
  assert.strictEqual(isPublicHttpUrl('http://svc.internal./x'), false, '尾部根点的 .internal 域名');
  assert.strictEqual(isPublicHttpUrl('http://nas.local/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://svc.internal/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://127.0.0.1/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://0.0.0.0/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://10.0.0.1/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://172.16.5.4/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://192.168.1.1/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://169.254.169.254/latest/meta-data'), false, '云元数据端点');
  assert.strictEqual(isPublicHttpUrl('http://100.100.100.100/x'), false, 'CGNAT 网段');
  assert.strictEqual(isPublicHttpUrl('http://2130706433/x'), false, '十进制整数 IP 写法');
  assert.strictEqual(isPublicHttpUrl('http://0x7f.0x00.0x00.1/x'), false, '十六进制段非纯数字按点分判断拒绝');
  assert.strictEqual(isPublicHttpUrl('http://[::1]/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://[fe80::1]/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://[fd00::1]/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://intranet/x'), false, '无点主机名依赖本机 hosts 或搜索域解析，不属于公网主机');
  assert.strictEqual(isPublicHttpUrl('http://intranet./x'), false, '尾部根点仍是无点主机名');
  assert.strictEqual(isPublicHttpUrl('http://redis:6379/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://metadata/x'), false);
  assert.strictEqual(isPublicHttpUrl('http://kubernetes.default.svc/api'), false, '集群内部服务域名后缀');
});

test('isHttpUrl 按 URL 解析语义识别可出网地址形态', () => {
  assert.strictEqual(isHttpUrl('https://v.qq.com/x/cover/a.html'), true);
  assert.strictEqual(isHttpUrl('https:127.0.0.1/x'), true, '缺 // 的 scheme 写法按 URL 解析仍是 http(s) 目标');
  assert.strictEqual(isHttpUrl('http:/127.0.0.1/x'), true);
  assert.strictEqual(isHttpUrl(String.raw`http:\127.0.0.1\x`), true, '反斜杠写法按 URL 解析归一为 http(s) 目标');
  assert.strictEqual(isHttpUrl('dandan:123'), false, 'source:id 片段是内部路由标识');
  assert.strictEqual(isHttpUrl('local:abc'), false);
  assert.strictEqual(isHttpUrl('custom:123'), false);
  assert.strictEqual(isHttpUrl('123'), false);
  assert.strictEqual(isHttpUrl('b23.tv/abc'), false);
  assert.strictEqual(isHttpUrl('file:///etc/passwd'), false);
});

test('isPublicHttpUrl 按 URL 解析归一后判定缺 // 的 scheme 写法', () => {
  assert.strictEqual(isPublicHttpUrl('https:127.0.0.1/x'), false);
  assert.strictEqual(isPublicHttpUrl('http:/127.0.0.1/x'), false);
  assert.strictEqual(isPublicHttpUrl(String.raw`http:\127.0.0.1\x`), false);
  assert.strictEqual(isPublicHttpUrl('https:v.qq.com/x'), true);
});

test('isPublicHttpUrl 拒绝非法输入与非 http(s) 协议', () => {
  assert.strictEqual(isPublicHttpUrl(''), false);
  assert.strictEqual(isPublicHttpUrl('not-a-url'), false);
  assert.strictEqual(isPublicHttpUrl('file:///etc/passwd'), false);
  assert.strictEqual(isPublicHttpUrl('ftp://a.com/x'), false);
  assert.strictEqual(isPublicHttpUrl(null), false);
  assert.strictEqual(isPublicHttpUrl(undefined), false);
  assert.strictEqual(isPublicHttpUrl(123), false);
});


test('httpGet 对公网初始地址逐跳校验重定向目标，拒绝内网重定向', async () => {
  const calls = [];
  const redirectTo = target => async (url, init) => {
    calls.push({ url, redirect: init?.redirect });
    if (url === 'https://origin.example.com/start') return new Response(null, { status: 302, headers: { location: target } });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };

  // 公网 → 公网：逐跳跟随
  calls.length = 0;
  const ok = await withMockFetch(redirectTo('https://cdn.example.com/final'), () => httpGet('https://origin.example.com/start'));
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(calls.map(item => item.url), ['https://origin.example.com/start', 'https://cdn.example.com/final']);
  assert.strictEqual(calls[0].redirect, 'manual', '公网初始地址由逐跳校验跟随重定向');

  // 公网 → 内网：拒绝且不请求内网目标
  calls.length = 0;
  await assert.rejects(
    withMockFetch(redirectTo('http://127.0.0.1:9321/api/logs'), () => httpGet('https://origin.example.com/start')),
    /Redirect target is not a public http\(s\) host/
  );
  assert.deepStrictEqual(calls.map(item => item.url), ['https://origin.example.com/start']);

  // 公网 → 无点主机名：拒绝
  calls.length = 0;
  await assert.rejects(
    withMockFetch(redirectTo('http://intranet/x'), () => httpGet('https://origin.example.com/start')),
    /Redirect target is not a public http\(s\) host/
  );

  // 内网/自建服务初始地址（管理员配置的 custom 源等）：保持原跟随行为
  calls.length = 0;
  await withMockFetch(redirectTo('http://127.0.0.1:9321/next'), () => httpGet('http://127.0.0.1:9321/api/v2/search/anime'));
  assert.strictEqual(calls[0].redirect, 'follow', '内网初始地址保持 follow');
});

test('httpGet 跨源重定向不携带凭据请求头', async () => {
  const headerLog = [];
  const mock = async (url, init) => {
    headerLog.push({ url, headers: init?.headers || {} });
    if (url === 'https://origin.example.com/start') return new Response(null, { status: 302, headers: { location: 'https://other.example.com/final' } });
    return new Response('{}', { status: 200 });
  };
  await withMockFetch(mock, () => httpGet('https://origin.example.com/start', {
    headers: { Authorization: 'Bearer secret-token', Cookie: 'sid=1', 'X-Trace': 'keep' },
  }));
  assert.strictEqual(headerLog[0].headers.Authorization, 'Bearer secret-token', '首跳携带原请求头');
  assert.strictEqual(headerLog[1].headers.Authorization, undefined, '跨源跳转移除 Authorization');
  assert.strictEqual(headerLog[1].headers.Cookie, undefined, '跨源跳转移除 Cookie');
  assert.strictEqual(headerLog[1].headers['X-Trace'], 'keep', '非凭据请求头保留');
});


test('httpGet 重定向相对 Location 同源跟随并保留凭据头，非 http 协议目标拒绝', async () => {
  const seen = [];
  const mock = async (url, init) => {
    seen.push({ url, headers: init?.headers || {} });
    if (url === 'https://origin.example.com/start') {
      return new Response(null, { status: 302, headers: { location: '/next' } });
    }
    return new Response('{"ok":true}', { status: 200 });
  };
  await withMockFetch(mock, () => httpGet('https://origin.example.com/start', {
    headers: { Authorization: 'Bearer same-origin' },
  }));
  assert.deepStrictEqual(seen.map(item => item.url), ['https://origin.example.com/start', 'https://origin.example.com/next']);
  assert.strictEqual(seen[1].headers.Authorization, 'Bearer same-origin', '同源相对跳转保留凭据头');

  for (const location of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,x']) {
    await assert.rejects(
      withMockFetch(async () => new Response(null, { status: 302, headers: { location } }), () => httpGet('https://origin.example.com/start')),
      /Redirect target is not a public http\(s\) host/,
      `${location} 应被拒绝`
    );
  }
});

test('httpGet 重定向超过跳数上限时拒绝', async () => {
  let calls = 0;
  const mock = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: 'https://origin.example.com/loop' } });
  };
  await assert.rejects(
    withMockFetch(mock, () => httpGet('https://origin.example.com/start')),
    /Too many redirects/
  );
  assert.ok(calls > 1, '多次跳转后才触发上限');
});

test('httpGet 公网重定向取消响应体流而不是完整读取 body', async () => {
  const chunks = Array.from({ length: 30 }, () => new Uint8Array(1024));
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled > chunks.length) { controller.close(); return; }
      controller.enqueue(chunks[pulled - 1]);
    },
    cancel() { cancelled = true; },
  });
  const mock = async (url) => {
    if (url === 'https://origin.example.com/start') {
      return new Response(stream, { status: 302, headers: { location: '/next' } });
    }
    return new Response('{"ok":true}', { status: 200 });
  };
  const res = await withMockFetch(mock, () => httpGet('https://origin.example.com/start'));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(cancelled, true, '重定向响应体应被 cancel 丢弃');
  assert.ok(pulled < chunks.length, `重定向响应体不应被完整读取（pulled=${pulled}）`);
});

test('resolvePublicHttpTarget 解析 DNS 并拒绝非公网解析结果', async () => {
  const publicTarget = await withMockDns(
    async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ],
    () => resolvePublicHttpTarget('https://cdn.example.com/a')
  );
  assert.strictEqual(publicTarget.host, 'cdn.example.com');
  assert.deepStrictEqual(
    publicTarget.addresses,
    ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'],
    '返回全部已校验地址供连接固定'
  );

  const literal = await resolvePublicHttpTarget('http://8.8.8.8/a');
  assert.strictEqual(literal.addresses, null, '字面 IP 无需 DNS 固定');

  for (const records of [
    [{ address: '127.0.0.1', family: 4 }],
    [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.8', family: 4 }],
    [{ address: '::1', family: 6 }],
  ]) {
    await assert.rejects(
      withMockDns(async () => records, () => resolvePublicHttpTarget('http://rebind.example.com/x')),
      /resolves to a non-public address/,
      `${JSON.stringify(records)} 应被拒绝`
    );
  }

  await assert.rejects(
    withMockDns(
      async () => { throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' }); },
      () => resolvePublicHttpTarget('http://missing.example.com/x')
    ),
    /DNS resolution failed/
  );
  await assert.rejects(
    withMockDns(
      async () => { throw Object.assign(new Error('system failure'), { code: 'EAI_SYSTEM' }); },
      () => resolvePublicHttpTarget('http://lookup-fail.example.com/x')
    ),
    /DNS resolution failed/,
    '带错误码的 DNS 解析失败必须拒绝而不是退回未固定连接'
  );
  await assert.rejects(
    withMockDns(async () => [], () => resolvePublicHttpTarget('http://empty.example.com/x')),
    /DNS resolution returned no address/
  );

  for (const [label, dnsLookup] of [
    ['无错误码', async () => { throw new Error('dns module unavailable'); }],
    ['未实现错误码', async () => { throw Object.assign(new Error('not implemented'), { code: 'ERR_NOT_IMPLEMENTED' }); }],
  ]) {
    const degraded = await withMockDns(dnsLookup, () => resolvePublicHttpTarget('https://runtime-fallback.example.com/x'));
    assert.strictEqual(degraded.addresses, null, `${label}时退化为仅主机字符串校验`);
  }

  let lookups = 0;
  await assert.rejects(
    withMockDns(async () => { lookups += 1; return []; }, () => resolvePublicHttpTarget('http://intranet/x')),
    /URL is not a public http\(s\) host/
  );
  assert.strictEqual(lookups, 0, '主机字符串校验不通过时不触发 DNS 查询');
});

test('httpGet 解析 DNS 校验全部地址并固定连接，解析到内网时不发请求', async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, init });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };

  let lookupArgs = null;
  const ok = await withMockFetch(mockFetch, () => httpGet('http://cdn.example.com/a'), {
    dnsLookup: async (host, options) => {
      lookupArgs = { host, options };
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(lookupArgs.host, 'cdn.example.com');
  assert.deepStrictEqual(lookupArgs.options, { all: true, verbatim: true }, '解析全部 A/AAAA 并保持返回顺序');
  assert.ok(seen[0].init.dispatcher, '原生 fetch 分支使用按已校验 IP 建连的 dispatcher');

  let calls = 0;
  await assert.rejects(
    withMockFetch(
      async () => { calls += 1; return new Response('{}', { status: 200 }); },
      () => httpGet('http://127.0.0.1.nip.io:9321/x?.qq.com'),
      { dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }] }
    ),
    /resolves to a non-public address/
  );
  assert.strictEqual(calls, 0, 'DNS 解析到内网时不应发出请求');

  let lookupFailFetches = 0;
  await assert.rejects(
    withMockFetch(
      async () => { lookupFailFetches += 1; return new Response('{}', { status: 200 }); },
      () => httpGet('http://lookup-fail.example.com/x'),
      { dnsLookup: async () => { throw Object.assign(new Error('system failure'), { code: 'EAI_SYSTEM' }); } }
    ),
    /DNS resolution failed/
  );
  assert.strictEqual(lookupFailFetches, 0, 'DNS 解析失败时不应退回未固定连接的请求');

  const manual = [];
  const manualResponse = await withMockFetch(
    async (url, init) => {
      manual.push({ url, redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:9321/internal' } });
    },
    () => httpGet('http://rebind.example.com/redirect', { allow_redirects: false, validStatusCodes: [302] }),
    { dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }] }
  );
  assert.strictEqual(manualResponse.status, 302, 'allow_redirects=false 时返回首个 3xx 响应');
  assert.deepStrictEqual(manual.map(item => item.url), ['http://rebind.example.com/redirect'], '不跟随重定向目标');
  assert.strictEqual(manual[0].redirect, 'manual');
});

test('httpPost 与 GET 共用逐跳校验：307 保留方法与请求体，301 改 GET，跨源去凭据', async () => {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers || {} });
    if (url === 'https://origin.example.com/submit') {
      return new Response(null, { status: 307, headers: { location: 'https://other.example.com/next' } });
    }
    return new Response('{"ok":true}', { status: 200 });
  };
  const result = await withMockFetch(mock, () => httpPost('https://origin.example.com/submit', '{"secret":1}', {
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token', Cookie: 'sid=1', 'X-Trace': 'keep' },
  }));
  assert.strictEqual(result.status, 200);
  assert.strictEqual(calls[1].method, 'POST', '307 保留方法');
  assert.strictEqual(calls[1].body, '{"secret":1}', '307 保留请求体');
  assert.strictEqual(calls[1].headers['Content-Type'], 'application/json');
  assert.strictEqual(calls[1].headers.Authorization, undefined, '跨源跳转移除 Authorization');
  assert.strictEqual(calls[1].headers.Cookie, undefined, '跨源跳转移除 Cookie');
  assert.strictEqual(calls[1].headers['X-Trace'], 'keep', '非凭据请求头保留');

  const blocked = [];
  await assert.rejects(
    withMockFetch(async (url) => {
      blocked.push(url);
      if (url === 'https://origin.example.com/submit') {
        return new Response(null, { status: 307, headers: { location: 'http://127.0.0.1:9321/internal' } });
      }
      return new Response('{}', { status: 200 });
    }, () => httpPost('https://origin.example.com/submit', '{"secret":1}')),
    /Redirect target is not a public http\(s\) host/
  );
  assert.deepStrictEqual(blocked, ['https://origin.example.com/submit'], 'POST 请求体与凭据不应转发到内网');

  const converted = [];
  await withMockFetch(async (url, init) => {
    converted.push({ url, method: init?.method, body: init?.body, headers: init?.headers || {} });
    if (url === 'https://origin.example.com/old') {
      return new Response(null, { status: 301, headers: { location: '/new' } });
    }
    return new Response('{"ok":true}', { status: 200 });
  }, () => httpPost('https://origin.example.com/old', '{"secret":1}', {
    headers: { 'Content-Type': 'application/json', 'Content-Length': '13', 'Transfer-Encoding': 'chunked' },
  }));
  assert.strictEqual(converted[1].method, 'GET', '301 的 POST 改 GET');
  assert.strictEqual(converted[1].body, undefined, '改 GET 后丢弃请求体');
  assert.strictEqual(converted[1].headers['Content-Type'], undefined, '改 GET 后移除请求体相关头');
  assert.strictEqual(converted[1].headers['Content-Length'], undefined);
  assert.strictEqual(converted[1].headers['Transfer-Encoding'], undefined, '改 GET 后移除分块传输头');
});

test('createPinnedLookup 按 options.all 返回 IPv4/IPv6 地址记录', () => {
  const lookup = createPinnedLookup(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
  const calls = [];
  lookup('cdn.example.com', { all: false }, (...args) => calls.push(args));
  assert.deepStrictEqual(calls[0], [null, '93.184.216.34', 4], '单地址模式返回首个 IPv4 地址与 family');
  lookup('cdn.example.com', { all: true }, (...args) => calls.push(args));
  assert.deepStrictEqual(calls[1], [null, [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ]], 'all 模式返回全部已校验地址记录');
});

test('shouldSwitchRedirectToGet 按状态码与方法决定是否改写为 GET', () => {
  assert.equal(shouldSwitchRedirectToGet(303, 'POST'), true);
  assert.equal(shouldSwitchRedirectToGet(303, 'PUT'), true);
  assert.equal(shouldSwitchRedirectToGet(303, 'GET'), false, '303 的 GET 保持 GET');
  assert.equal(shouldSwitchRedirectToGet(303, 'HEAD'), false, '303 的 HEAD 保持 HEAD');
  assert.equal(shouldSwitchRedirectToGet(301, 'POST'), true);
  assert.equal(shouldSwitchRedirectToGet(302, 'POST'), true);
  assert.equal(shouldSwitchRedirectToGet(301, 'GET'), false);
  assert.equal(shouldSwitchRedirectToGet(302, 'HEAD'), false);
  assert.equal(shouldSwitchRedirectToGet(307, 'POST'), false, '307 保留 POST 方法');
  assert.equal(shouldSwitchRedirectToGet(308, 'POST'), false, '308 保留 POST 方法');
});

test('CIDR 解析与匹配覆盖 IPv4、IPv6、IPv4 映射地址与非法输入', () => {
  assert.deepStrictEqual(parseIpCidrRule('198.18.0.0/15'), { ip: '198.18.0.0', prefix: 15, family: 4 });
  assert.deepStrictEqual(parseIpCidrRule('198.18.0.1'), { ip: '198.18.0.1', prefix: 32, family: 4 });
  assert.deepStrictEqual(parseIpCidrRule('fc00::/18'), { ip: 'fc00::', prefix: 18, family: 6 });
  assert.deepStrictEqual(parseIpCidrRule('[fdfe:dcba:9876::1]'), { ip: 'fdfe:dcba:9876::1', prefix: 128, family: 6 });
  assert.strictEqual(parseIpCidrRule(':::/0'), null);
  assert.strictEqual(parseIpCidrRule('198.18.0.0/33'), null);
  assert.strictEqual(parseIpCidrRule('fc00::/129'), null);

  assert.strictEqual(isIpInCidr('198.18.0.23', '198.18.0.0', 15), true);
  assert.strictEqual(isIpInCidr('198.19.255.254', '198.18.0.0', 15), true);
  assert.strictEqual(isIpInCidr('::ffff:198.18.0.23', '198.18.0.0', 15), true);
  assert.strictEqual(isIpInCidr('198.20.0.1', '198.18.0.0', 15), false);
  assert.strictEqual(isIpInCidr('fc00::12', 'fc00::', 18), true);
  assert.strictEqual(isIpInCidr('fd00::12', 'fc00::', 18), false);
  assert.strictEqual(isIpInCidr('fdfe:dcba:9876::1', 'fdfe:dcba:9876::', 64), true);

  assert.deepStrictEqual(parseIpCidrList('none'), { rules: [], disableDefault: true, invalid: [] });
  assert.deepStrictEqual(parseIpCidrList('100.64.0.0/10,bad/99;fc00::/18'), {
    rules: [
      { ip: '100.64.0.0', prefix: 10, family: 4 },
      { ip: 'fc00::', prefix: 18, family: 6 },
    ],
    disableDefault: false,
    invalid: ['bad/99'],
  });
});

test('自建 Node 环境 auto 模式放行透明代理 FakeIP DNS 且跳过 IP 固定，但拒绝 FakeIP 字面 URL 与真实私网', async () => {
  const prevPlatform = Globals.deployPlatform;
  try {
    Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'auto', SSRF_ALLOW_CIDRS: '' });
    Globals.deployPlatform = 'node';

    // URL 字面 IP 无论是否属 FakeIP 段一律拒绝
    assert.strictEqual(isPublicHttpUrl('http://198.18.0.1/x'), false);
    assert.strictEqual(isPublicHttpUrl('http://[fc00::1]/x'), false);
    assert.strictEqual(isPublicHttpUrl('http://[fdfe:dcba:9876::1]/x'), false);

    // DNS 解析命中标准 FakeIP 段（IPv4、IPv6、双栈、IPv4 映射）时放行且不固定 IP
    for (const records of [
      [{ address: '198.18.0.23', family: 4 }],
      [{ address: '198.18.0.23', family: 4 }, { address: 'fc00::23', family: 6 }],
      [{ address: 'fdfe:dcba:9876::23', family: 6 }],
      [{ address: '::ffff:198.18.0.23', family: 6 }],
    ]) {
      const target = await withMockDns(
        async () => records,
        () => resolvePublicHttpTarget('https://api.themoviedb.org/3/search/tv', 'URL', { env: {} })
      );
      assert.strictEqual(target.addresses, null, `${JSON.stringify(records)} 命中 FakeIP 应放行且跳过 IP 固定`);
    }

    // httpGet 命中 FakeIP 时不挂载 pinnedLookup dispatcher
    const seen = [];
    const ok = await withMockFetch(
      async (url, init) => {
        seen.push({ url, dispatcher: init?.dispatcher });
        return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
      },
      () => httpGet('https://api.bilibili.com/x/web-interface/view'),
      { dnsLookup: async () => [{ address: '198.18.0.45', family: 4 }] }
    );
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(seen[0].dispatcher, undefined, 'FakeIP 不应绑定 pinnedLookup dispatcher');

    // 混杂真实私网/环回/元数据/普通 ULA 时仍全部拒绝
    for (const records of [
      [{ address: '198.18.0.23', family: 4 }, { address: '127.0.0.1', family: 4 }],
      [{ address: '198.18.0.23', family: 4 }, { address: '169.254.169.254', family: 4 }],
      [{ address: 'fd12:3456:789a::1', family: 6 }],
    ]) {
      await assert.rejects(
        withMockDns(async () => records, () => resolvePublicHttpTarget('https://evil.example/x', 'URL', { env: {} })),
        /resolves to a non-public address/
      );
    }
  } finally {
    Globals.init({ LOG_LEVEL: 'error' });
    Globals.deployPlatform = prevPlatform;
  }
});

test('Vercel/Netlify/EdgeOne/Cloudflare/HuggingFace/Lambda/PaaS 等云与 Serverless 容器自动收紧为纯严格策略', async () => {
  const cases = [
    { label: 'Vercel 环境变量', input: { deployPlatform: 'node', env: { VERCEL: '1' } }, serverless: true, platform: 'vercel' },
    { label: 'Vercel deployPlatform', input: { deployPlatform: 'vercel', env: {} }, serverless: true, platform: 'vercel' },
    { label: 'Netlify 生产环境', input: { deployPlatform: 'node', env: { NETLIFY: 'true' } }, serverless: true, platform: 'netlify' },
    { label: 'EdgeOne SCF', input: { deployPlatform: 'node', env: { SCF_RUNTIME: 'Nodejs18' } }, serverless: true, platform: 'edgeone' },
    { label: 'Cloudflare deployPlatform', input: { deployPlatform: 'cloudflare', env: {} }, serverless: true, platform: 'cloudflare' },
    { label: 'HuggingFace Space', input: { deployPlatform: 'node', env: { SPACE_ID: 'u/s' } }, serverless: false, platform: 'huggingface' },
    { label: 'AWS Lambda', input: { deployPlatform: 'node', env: { AWS_LAMBDA_FUNCTION_NAME: 'fn' } }, serverless: true, platform: 'aws-lambda' },
    { label: 'Google Cloud Run', input: { deployPlatform: 'node', env: { K_SERVICE: 'danmu' } }, serverless: true, platform: 'cloud-run' },
    { label: 'Fly.io PaaS', input: { deployPlatform: 'node', env: { FLY_APP_NAME: 'danmu' } }, serverless: false, platform: 'paas' },
  ];

  for (const item of cases) {
    const profile = detectRuntimePlatformProfile(item.input);
    assert.strictEqual(profile.platform, item.platform, `${item.label} 识别平台`);
    assert.strictEqual(profile.isManagedCloud, true, `${item.label} 归为托管云环境`);
    assert.strictEqual(profile.isServerless, item.serverless, `${item.label} Serverless 标记`);
    assert.strictEqual(profile.allowDefaultFakeIpDns, false, `${item.label} 不启用默认 FakeIP 白名单`);
    assert.strictEqual(profile.supportsLoopbackProxy, !item.serverless, `${item.label} 回环代理支持判定`);

    const policy = resolveSsrfPolicy({ mode: 'auto', ...item.input });
    assert.deepStrictEqual(policy.allowCidrs, [], `${item.label} auto 模式白名单为空`);

    await assert.rejects(
      withMockDns(
        async () => [{ address: '198.18.0.23', family: 4 }],
        () => resolvePublicHttpTarget('https://api.example.com/x', 'URL', { policy })
      ),
      /resolves to a non-public address/,
      `${item.label} 应拒绝 FakeIP DNS 解析结果`
    );
  }

  // Netlify 本地调试（NETLIFY_LOCAL=true）按自建环境处理
  const localNetlify = detectRuntimePlatformProfile({ deployPlatform: 'node', env: { NETLIFY: 'true', NETLIFY_LOCAL: 'true' } });
  assert.strictEqual(localNetlify.isManagedCloud, false);
  assert.strictEqual(localNetlify.allowDefaultFakeIpDns, true);
});

test('SSRF_CHECK_MODE=strict / host-only 与 SSRF_ALLOW_CIDRS 生效边界', async () => {
  const prevPlatform = Globals.deployPlatform;
  try {
    Globals.deployPlatform = 'node';

    // strict 模式关闭默认 FakeIP 白名单
    Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'strict', SSRF_ALLOW_CIDRS: '' });
    await assert.rejects(
      withMockDns(
        async () => [{ address: '198.18.0.23', family: 4 }],
        () => resolvePublicHttpTarget('https://api.example.com/x', 'URL', { env: {} })
      ),
      /resolves to a non-public address/
    );

    // auto + SSRF_ALLOW_CIDRS=none 同样关闭默认 FakeIP 白名单
    Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'auto', SSRF_ALLOW_CIDRS: 'none' });
    await assert.rejects(
      withMockDns(
        async () => [{ address: '198.18.0.23', family: 4 }],
        () => resolvePublicHttpTarget('https://api.example.com/x', 'URL', { env: {} })
      ),
      /resolves to a non-public address/
    );

    // 自定义 SSRF_ALLOW_CIDRS 仅放行 DNS 解析，仍拦截字面 IP
    Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'strict', SSRF_ALLOW_CIDRS: '100.64.0.0/10' });
    const customAllowed = await withMockDns(
      async () => [{ address: '100.64.0.5', family: 4 }],
      () => resolvePublicHttpTarget('https://tailscale.example.com/x', 'URL', { env: {} })
    );
    assert.strictEqual(customAllowed.addresses, null);
    assert.strictEqual(isPublicHttpUrl('http://100.64.0.5/x'), false);

    // host-only 跳过 DNS 解析，但保留 URL 主机校验与重定向拦截
    Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'host-only', SSRF_ALLOW_CIDRS: '' });
    let lookups = 0;
    const hostOnlyTarget = await withMockDns(
      async () => { lookups += 1; return [{ address: '10.0.0.5', family: 4 }]; },
      () => resolvePublicHttpTarget('https://split-dns.example.com/x', 'URL', { env: {} })
    );
    assert.strictEqual(lookups, 0, 'host-only 不触发 DNS 查询');
    assert.strictEqual(hostOnlyTarget.addresses, null);
    await assert.rejects(
      () => resolvePublicHttpTarget('http://127.0.0.1/x', 'URL', { env: {} }),
      /is not a public http\(s\) host/
    );
  } finally {
    Globals.init({ LOG_LEVEL: 'error' });
    Globals.deployPlatform = prevPlatform;
  }
});

test('NODE_USE_ENV_PROXY=1 时尊重 HTTP_PROXY/HTTPS_PROXY/NO_PROXY 并跳过本地 DNS 校验', async () => {
  assert.strictEqual(
    resolveEnvProxyUrl('https://api.example.com/x', { HTTPS_PROXY: 'http://127.0.0.1:7890' }),
    null,
    '未显式开启 NODE_USE_ENV_PROXY 时不隐式接管代理'
  );
  const env = {
    NODE_USE_ENV_PROXY: '1',
    HTTPS_PROXY: 'http://127.0.0.1:7890',
    NO_PROXY: 'direct.example.com,.cn',
  };
  assert.strictEqual(resolveEnvProxyUrl('https://api.themoviedb.org/3/tv', env), 'http://127.0.0.1:7890');
  assert.strictEqual(resolveEnvProxyUrl('https://direct.example.com/a', env), null);
  assert.strictEqual(resolveEnvProxyUrl('https://api.bilibili.cn/a', env), null);

  let lookups = 0;
  const proxied = await withMockDns(
    async () => { lookups += 1; throw Object.assign(new Error('nxdomain'), { code: 'ENOTFOUND' }); },
    () => resolvePublicHttpTarget('https://api.themoviedb.org/3/tv', 'URL', { env })
  );
  assert.strictEqual(lookups, 0, '命中环境变量代理时跳过本地 DNS 查询');
  assert.strictEqual(proxied.viaEnvProxy, true);
  assert.strictEqual(proxied.envProxyUrl, 'http://127.0.0.1:7890');
  assert.strictEqual(proxied.addresses, null);

  // 非公网字面目标即便走环境变量代理仍被拒绝
  await assert.rejects(
    () => resolvePublicHttpTarget('http://127.0.0.1:9321/api/logs', 'URL', { env }),
    /is not a public http\(s\) host/
  );
  assert.strictEqual(getActiveSsrfPolicy({ env: { VERCEL: '1' }, deployPlatform: 'node' }).profile.platform, 'vercel');
});
