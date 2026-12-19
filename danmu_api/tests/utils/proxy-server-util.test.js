// 5321 代理服务：畸形入参、目标公网校验、回环监听声明与公网转发透传
// 全部离线：内网目标校验在发起上游请求前完成，公网转发用 http.request mock 验证选项与响应透传。

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { createProxyServer } from '../../utils/proxy-server-util.js';

async function startProxy(t) {
  const server = createProxyServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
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

test('5321 代理向公网目标转发并透传响应', async (t) => {
  const base = await startProxy(t);
  const seen = [];
  t.mock.method(http, 'request', (options, callback) => {
    seen.push(options);
    const proxyReq = new PassThrough();
    const proxyRes = Readable.from(['origin-body']);
    proxyRes.statusCode = 201;
    proxyRes.headers = { 'content-type': 'text/plain' };
    callback(proxyRes);
    return proxyReq;
  });
  const target = 'http://api.example.com/v2/search?keyword=' + encodeURIComponent('中文');
  const response = await fetch(`${base}/proxy?url=${encodeURIComponent(target)}`);
  assert.equal(response.status, 201);
  assert.equal(await response.text(), 'origin-body');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].hostname, 'api.example.com');
  assert.equal(seen[0].path, '/v2/search?keyword=%E4%B8%AD%E6%96%87');
  assert.equal(seen[0].headers.host, undefined, '转发前移除原始 Host 头');
});

test('5321 代理上游请求抛错时返回 500 而非未捕获异常', async (t) => {
  const base = await startProxy(t);
  t.mock.method(http, 'request', () => { throw new Error('boom'); });
  const response = await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/x')}`);
  assert.equal(response.status, 500);
  assert.equal(await response.text(), 'Proxy Error');
});

test('5321 代理日志遮蔽目标 URL 的凭据查询参数', async (t) => {
  const base = await startProxy(t);
  const logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(http, 'request', (options, callback) => {
    const proxyReq = new PassThrough();
    const proxyRes = Readable.from(['ok']);
    proxyRes.statusCode = 200;
    proxyRes.headers = {};
    callback(proxyRes);
    return proxyReq;
  });
  await fetch(`${base}/proxy?url=${encodeURIComponent('http://api.example.com/x?token=secret123&kw=1')}`);
  const targetLog = logs.find(line => line.includes('[Proxy Server] Target URL:'));
  assert.ok(targetLog, '应输出目标 URL 日志');
  assert.ok(!targetLog.includes('secret123'), '目标 URL 凭据参数应被遮蔽');
  assert.ok(targetLog.includes('token=***'));
});

test('server.js 启动 5321 代理仅监听回环地址', () => {
  const source = fs.readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
  assert.match(source, /proxyServer\.listen\(5321, '127\.0\.0\.1'/);
  assert.doesNotMatch(source, /listenOnAllInterfaces\(proxyServer/);
  assert.match(source, /import \{ createProxyServer \} from '\.\/utils\/proxy-server-util\.js'/);
});
