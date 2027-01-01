import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { once } from 'node:events';
import { Agent, createServer } from 'node:http';
import { connect } from 'node:net';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { Globals } from '../../configs/globals.js';
import { httpGet } from '../../utils/http-util.js';
import { configureStandaloneServer } from '../../utils/standalone-server.js';

const [major, minor] = process.versions.node.split('.').map(Number);
const usesLegacyFetch = major < 20 || (major === 20 && minor < 19);

test('the legacy Node HTTP path keeps multiple Set-Cookie values', { skip: !usesLegacyFetch }, async t => {
  Globals.init({ LOG_LEVEL: 'error' });
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail('legacy HTTP must not use native fetch');
  t.after(() => { globalThis.fetch = nativeFetch; });
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('set-cookie', ['first=1; Path=/', 'second=2; Path=/']);
    res.end('{"ok":true}');
  }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const response = await httpGet(`http://127.0.0.1:${server.address().port}`, { retries: 0 });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { ok: true });
  assert.match(response.headers['set-cookie'], /first=1/);
  assert.match(response.headers['set-cookie'], /second=2/);
});

function useCompatibilityTransport(t) {
  configureStandaloneServer({ undici: {} });
  t.after(() => configureStandaloneServer(null));
  t.mock.method(globalThis, 'fetch', () => assert.fail('compatibility transport must not use native fetch'));
}

test('the compatibility transport connects using validated DNS records', async t => {
  Globals.init({ LOG_LEVEL: 'error', SSRF_CHECK_MODE: 'strict', NODE_USE_ENV_PROXY: 'false' });
  useCompatibilityTransport(t);
  const host = 'runtime.example.test';
  const records = [{ address: '8.8.4.4', family: 4 }];
  const dnsLookup = t.mock.method(dns, 'lookup', async (hostname, options) => {
    assert.equal(hostname, host);
    assert.equal(options.all, true);
    return records;
  });
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ host: req.headers.host }));
  }).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const { port } = server.address();
  const createConnection = t.mock.method(Agent.prototype, 'createConnection', options => {
    assert.equal(options.host, host);
    assert.equal(Number(options.port), port);
    let pinnedRecords;
    options.lookup(host, { all: true }, (error, addresses) => {
      assert.ifError(error);
      pinnedRecords = addresses;
    });
    assert.deepEqual(pinnedRecords, records);
    return connect({ host: '127.0.0.1', port });
  });
  const response = await httpGet(`http://${host}:${port}/`, { retries: 0 });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { host: `${host}:${port}` });
  assert.equal(dnsLookup.mock.callCount(), 1);
  assert.equal(createConnection.mock.callCount(), 1);
});

test('the compatibility transport keeps the configured environment proxy', async t => {
  const proxy = 'http://127.0.0.1:49190';
  Globals.init({ LOG_LEVEL: 'error', NODE_USE_ENV_PROXY: 'true', HTTPS_PROXY: proxy, NO_PROXY: 'unrelated.invalid' });
  useCompatibilityTransport(t);
  const connectProxy = t.mock.method(HttpsProxyAgent.prototype, 'connect', async function (_req, options) {
    assert.equal(this.proxy.origin, proxy);
    assert.equal(options.host, 'runtime.example.test');
    throw new Error('proxy fixture stopped before opening a socket');
  });
  await assert.rejects(httpGet('https://runtime.example.test/', { retries: 0 }), /proxy fixture stopped/);
  assert.equal(connectProxy.mock.callCount(), 1);
});
