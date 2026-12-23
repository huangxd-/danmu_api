// 5321 代理服务：畸形入参、目标公网校验、DNS 解析校验、3xx 内部跟随与回环监听声明
// 全部离线：内网目标校验在发起上游请求前完成，公网转发用 http.request mock 验证选项、重定向链与响应透传。

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { createProxyServer } from '../../utils/proxy-server-util.js';
import { withMockDns } from '../helpers/context.js';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

async function startProxy(t) {
  const server = createProxyServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

// 上游请求 mock：按顺序返回预设响应并记录每跳的 options 与请求体
function mockUpstreamHops(t, hops, protocol = http) {
  const calls = [];
  let hopIndex = 0;
  const requestMock = t.mock.method(protocol, 'request', (options, callback) => {
    const record = { options, body: '' };
    calls.push(record);
    const proxyReq = new PassThrough();
    proxyReq.on('data', chunk => { record.body += chunk.toString(); });
    const hop = hops[hopIndex++] || { statusCode: 200, headers: {}, body: 'ok' };
    process.nextTick(() => {
      const proxyRes = {
        statusCode: hop.statusCode,
        headers: hop.headers || {},
        resume() { record.discarded = true; },
        pipe(dest, opts) { dest.end(hop.body || ''); return dest; },
      };
      callback(proxyRes);
    });
    return proxyReq;
  });
  // 同一用例内多次模拟时显式恢复，避免嵌套 mock 相互覆盖
  calls.restore = () => requestMock.mock.restore();
  return calls;
}

test('5321 代理缺失与非法目标参数返回 400 而非抛错', async (t) => {
  const base = await startProxy(t);
  const missing = await fetch(`${base}/proxy`);
  assert.equal(missing.status, 400);
  assert.equal(await missing.text(), 'Bad Request: Missing URL parameter');

  const invalid = await fetch(`${base}/proxy?url=${encodeURIComponent('not-a-url')}`);
  assert.equal(invalid.status, 400);
  assert.equal(await invalid.text(), 'Bad Request: URL must point to a public host');

  const internalScheme = await fetch(`${base}/proxy?url=${encodeURIComponent('file:///etc/passwd')}`);
  assert.equal(internalScheme.status, 400, '非 http(s) 协议目标被拒绝');
});

test('5321 代理拒绝内网目标且不触达目标服务', async (t) => {
  const base = await startProxy(t);
  let hits = 0;
  const target = http.createServer((req, res) => { hits += 1; res.end('internal'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => target.close(resolve)));
  const blockedTargets = [
    `http://127.0.0.1:${target.address().port}/api/logs`,
    'http://169.254.169.254/latest/meta-data/',
    'http://intranet/x',
    'http://kubernetes.default.svc/api',
  ];
  for (const blocked of blockedTargets) {
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent(blocked)}`);
    assert.equal(response.status, 400, `${blocked} 应被拒绝`);
    assert.equal(await response.text(), 'Bad Request: URL must point to a public host');
  }
  assert.equal(hits, 0, '内网目标不应被转发');
});

test('5321 代理 DNS 解析到私网地址时返回 400 且不请求上游', async (t) => {
  const base = await startProxy(t);
  await withMockDns(async () => [{ address: '10.0.0.5', family: 4 }], async () => {
    const calls = mockUpstreamHops(t, []);
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://private-resolve.example/x')}`);
    assert.equal(response.status, 400);
    assert.equal(await response.text(), 'Bad Request: URL must point to a public host');
    assert.equal(calls.length, 0, '解析到私网地址时不得发起上游连接');
  });
});

test('5321 代理向公网目标转发并透传响应', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const calls = mockUpstreamHops(t, [
      { statusCode: 201, headers: { 'content-type': 'text/plain' }, body: 'origin-body' },
    ]);
    const target = 'http://api.example.com/v2/search?keyword=' + encodeURIComponent('中文');
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(response.status, 201);
    assert.equal(await response.text(), 'origin-body');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.hostname, 'api.example.com');
    assert.equal(calls[0].options.path, '/v2/search?keyword=%E4%B8%AD%E6%96%87');
    assert.equal(calls[0].options.headers.host, undefined, '转发前移除原始 Host 头');
  });
});

test('5321 代理向 HTTPS 公网目标转发并透传响应', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const calls = mockUpstreamHops(t, [
      { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'https-body' },
    ], https);
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('https://api.example.com/secure')}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'https-body');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.hostname, 'api.example.com');
    assert.equal(calls[0].options.port, 443);
    assert.equal(calls[0].options.path, '/secure');
  });
});

test('5321 代理内部跟随公网 307 重定向并校验每跳目标', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const calls = mockUpstreamHops(t, [
      { statusCode: 307, headers: { location: '/next' }, body: '' },
      { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'final-body' },
    ]);
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/start')}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'final-body');
    assert.equal(calls.length, 2, '代理应在内部完成跳转，不把 307 交给调用方');
    assert.equal(calls[1].options.path, '/next');
  });
});

test('5321 代理拒绝指向内网或解析到私网的重定向 Location', async (t) => {
  const base = await startProxy(t);
  await withMockDns(async host => (host === 'private-hop.example'
    ? [{ address: '10.1.2.3', family: 4 }]
    : [{ address: '93.184.216.34', family: 4 }]), async () => {
    for (const location of ['http://127.0.0.1:1/internal', 'http://private-hop.example/x']) {
      const calls = mockUpstreamHops(t, [
        { statusCode: 307, headers: { location }, body: '' },
      ]);
      try {
        const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/redir')}`);
        assert.equal(response.status, 502, `${location} 应返回 502`);
        assert.equal(await response.text(), 'Proxy Error: redirect target is not a public host');
        assert.equal(calls.length, 1, '不应请求被拒绝的重定向目标');
      } finally {
        calls.restore();
      }
    }
  });
});

test('5321 代理重定向超过跳数上限返回 502', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const calls = mockUpstreamHops(t, Array.from({ length: 30 }, () => ({
      statusCode: 307, headers: { location: '/loop' }, body: '',
    })));
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/loop-start')}`);
    assert.equal(response.status, 502);
    assert.equal(await response.text(), 'Proxy Error: too many redirects');
    assert.equal(calls.length, 21, '达到跳数上限即停止');
  });
});

test('5321 代理 307 保留 POST 方法与请求体，301 改写为 GET 丢弃请求体', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    for (const [statusCode, expectMethod, expectBody] of [[307, 'POST', 'payload-body'], [301, 'GET', '']]) {
      const calls = mockUpstreamHops(t, [
        { statusCode, headers: { location: '/next' }, body: '' },
        { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'done' },
      ]);
      try {
        const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/submit')}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: 'payload-body',
        });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), 'done');
        assert.equal(calls.length, 2);
        assert.equal(calls[1].options.method, expectMethod, `${statusCode} 后方法应为 ${expectMethod}`);
        assert.equal(calls[1].body, expectBody, `${statusCode} 后请求体应${expectBody ? '保留' : '丢弃'}`);
        if (statusCode === 307) assert.equal(calls[1].options.headers['content-type'], 'application/json', '307 保留请求体类型头');
        else assert.equal(calls[1].options.headers['content-type'], undefined, '301 丢弃请求体类型头');
      } finally {
        calls.restore();
      }
    }
  });
});

test('5321 代理 303 对 HEAD 保持原方法且 GET 保持 GET', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    for (const method of ['HEAD', 'GET']) {
      const calls = mockUpstreamHops(t, [
        { statusCode: 303, headers: { location: '/next' }, body: '' },
        { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: '' },
      ]);
      try {
        const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/start')}`, { method });
        assert.equal(response.status, 200);
        assert.equal(calls[1].options.method, method, `303 后 ${method} 保持不变`);
      } finally {
        calls.restore();
      }
    }
  });
});

test('5321 代理在 PROXY_URL 正向代理模式下转发公网请求', async (t) => {
  let forwardedConnect = '';
  const forwardProxy = http.createServer();
  forwardProxy.on('connect', (req, socket) => {
    forwardedConnect = req.url;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 17\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nvia-forward-proxy');
    });
  });
  await new Promise((resolve, reject) => {
    forwardProxy.once('error', reject);
    forwardProxy.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => forwardProxy.close(resolve)));
  const originalProxyUrl = process.env.PROXY_URL;
  process.env.PROXY_URL = `http://127.0.0.1:${forwardProxy.address().port}`;
  t.after(() => {
    if (originalProxyUrl === undefined) delete process.env.PROXY_URL;
    else process.env.PROXY_URL = originalProxyUrl;
  });

  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    t.mock.method(console, 'log', () => {});
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/forward?x=1')}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'via-forward-proxy');
    assert.equal(forwardedConnect, 'api.example.com:80', '正向代理以 CONNECT 建立到目标主机的隧道');
  });
});

test('5321 代理跨源重定向移除凭据请求头', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const calls = mockUpstreamHops(t, [
      { statusCode: 302, headers: { location: 'http://other.example.com/final' }, body: '' },
      { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'ok' },
    ]);
    await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/start')}`, {
      headers: { Authorization: 'Bearer secret', Cookie: 'sid=1', 'X-Trace': 'keep' },
    });
    assert.equal(calls[1].options.headers.authorization, undefined, '跨源跳转移除 Authorization');
    assert.equal(calls[1].options.headers.cookie, undefined, '跨源跳转移除 Cookie');
    assert.equal(calls[1].options.headers['x-trace'], 'keep', '非凭据请求头保留');
  });
});

test('5321 代理上游请求抛错时返回 500 而非未捕获异常', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    t.mock.method(http, 'request', () => { throw new Error('boom'); });
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/x')}`);
    assert.equal(response.status, 500);
    assert.equal(await response.text(), 'Proxy Error');
  });
});

test('5321 代理日志遮蔽目标 URL 的凭据查询参数', async (t) => {
  const base = await startProxy(t);
  await withMockDns(publicDns, async () => {
    const logs = [];
    t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
    mockUpstreamHops(t, [{ statusCode: 200, headers: {}, body: 'ok' }]);
    await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/x?token=secret123&kw=1')}`);
    const targetLog = logs.find(line => line.includes('[Proxy Server] Target URL:'));
    assert.ok(targetLog, '应输出目标 URL 日志');
    assert.ok(!targetLog.includes('secret123'), '目标 URL 凭据参数应被遮蔽');
    assert.ok(targetLog.includes('token=***'));
  });
});

test('5321 代理在 PROXY_URL 正向代理模式下跳过本地 DNS 校验（兼容 FakeIP 与本地无直连解析），但仍拒绝非公网字面目标', async (t) => {
  let forwardedConnect = '';
  const forwardProxy = http.createServer();
  forwardProxy.on('connect', (req, socket) => {
    forwardedConnect = req.url;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => {
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: 14\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nfakeip-forward');
    });
  });
  await new Promise((resolve, reject) => {
    forwardProxy.once('error', reject);
    forwardProxy.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => forwardProxy.close(resolve)));
  const originalProxyUrl = process.env.PROXY_URL;
  process.env.PROXY_URL = `http://127.0.0.1:${forwardProxy.address().port}`;
  t.after(() => {
    if (originalProxyUrl === undefined) delete process.env.PROXY_URL;
    else process.env.PROXY_URL = originalProxyUrl;
  });

  const base = await startProxy(t);
  let dnsCalls = 0;
  await withMockDns(async () => {
    dnsCalls += 1;
    throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  }, async () => {
    t.mock.method(console, 'log', () => {});
    const ok = await fetch(`${base}/proxy?url=${encodeURIComponent('http://ani.gamer.com.tw/anime')}`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'fakeip-forward');
    assert.equal(forwardedConnect, 'ani.gamer.com.tw:80');
    assert.equal(dnsCalls, 0, '正向代理模式不应触发本地 DNS 解析');

    const blockedLiteral = await fetch(`${base}/proxy?url=${encodeURIComponent('http://198.18.0.1/x')}`);
    assert.equal(blockedLiteral.status, 400, '正向代理模式仍拒绝 FakeIP 字面量');
    const blockedLoopback = await fetch(`${base}/proxy?url=${encodeURIComponent('http://127.0.0.1:9321/api/logs')}`);
    assert.equal(blockedLoopback.status, 400, '正向代理模式仍拒绝回环地址');
  });
});

test('5321 代理直连模式在自建环境放行 FakeIP DNS 且不固定 lookup', async (t) => {
  const base = await startProxy(t);
  await withMockDns(async () => [{ address: '198.18.0.23', family: 4 }], async () => {
    const calls = mockUpstreamHops(t, [
      { statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'via-fakeip' },
    ]);
    const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/fakeip')}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'via-fakeip');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.lookup, undefined, 'FakeIP 不应附加 pinned lookup');
  });
});

test('server.js 启动 5321 代理仅监听回环地址', () => {
  const source = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(source, /proxyServer\.listen\(5321, '127\.0\.0\.1'/);
  assert.doesNotMatch(source, /listenOnAllInterfaces\(proxyServer/);
  assert.match(source, /import \{ createProxyServer \} from '\.\/utils\/proxy-server-util\.js'/);
});
