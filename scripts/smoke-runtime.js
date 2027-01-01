import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const standalone = process.argv.includes('--standalone');
const dir = await mkdtemp(join(tmpdir(), 'danmu-runtime-smoke-'));
let child;
let output = '';
try {
  const binary = process.platform === 'win32' ? 'danmu-api.exe' : 'danmu-api';
  if (standalone) {
    await copyFile(join(root, 'dist', binary), join(dir, binary));
    assert.deepEqual(await readdir(dir), [binary]);
  } else {
    await cp(join(root, 'danmu_api'), join(dir, 'danmu_api'), { recursive: true });
    await copyFile(join(root, 'package.json'), join(dir, 'package.json'));
    await symlink(join(root, 'node_modules'), join(dir, 'node_modules'), 'junction');
    await mkdir(join(dir, 'config'));
    await copyFile(join(root, 'config/.env.example'), join(dir, 'config/.env.example'));
  }
  await mkdir(join(dir, '.cache'));
  child = spawn(standalone ? join(dir, binary) : process.execPath, standalone ? [] : ['danmu_api/server.js'], {
    cwd: dir,
    env: {
      ...Object.fromEntries(['HOME', 'SystemRoot', 'TMPDIR'].filter(key => process.env[key]).map(key => [key, process.env[key]])),
      PATH: standalone ? '' : (process.env.PATH ?? ''),
      DANMU_API_PORT: '0', TOKEN: 'runtime-smoke', ADMIN_TOKEN: 'runtime-smoke-admin', SOURCE_ORDER: 'local',
      RATE_LIMIT_MAX_REQUESTS: '0', USE_BANGUMI_DATA: 'false', LOG_LEVEL: 'warn', LOCAL_CACHE_ENABLED: 'true',
      DAN_ANY_MODE: 'full', DAN_ANY_BACKEND: standalone ? 'wasm' : 'js',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  closed.catch(() => {});
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', data => { output = (output + data).slice(-16000); });
  }
  const { port, proxyPort } = await Promise.race([
    (async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const ready = output.match(/^Server running on http:\/\/[^\n]+:(\d+)\r?\n/m);
        const proxy = output.match(/^Proxy server running on http:\/\/127\.0\.0\.1:(\d+)\r?\n/m);
        if (ready && proxy) return { port: Number(ready[1]), proxyPort: Number(proxy[1]) };
        await sleep(100, undefined, { ref: false });
      }
      throw new Error('Server did not become ready');
    })(),
    closed.then(([code, signal]) => { throw new Error(`Server exited before readiness (${code ?? signal})`); }),
  ]);
  assert.ok(proxyPort > 0);
  assert.notEqual(proxyPort, port);
  const proxy = await fetch(`http://127.0.0.1:${proxyPort}/proxy`, { signal: AbortSignal.timeout(10000) });
  assert.equal(proxy.status, 400);
  await proxy.text();
  const base = `http://127.0.0.1:${port}`;
  const get = (path, options = {}) => fetch(base + path, { ...options, signal: AbortSignal.timeout(10000) });
  assert.equal((await get('/runtime-smoke/api/config')).status, 200);
  const config = join(dir, 'config', '.env');
  assert.ok((await readFile(config, 'utf8')).includes('SOURCE_ORDER'));
  const setEnv = (action, value) => get(`/runtime-smoke-admin/api/env/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: 'DANMU_LIMIT', value }),
  });
  const setting = await setEnv('set', '17');
  assert.equal(setting.status, 200, await setting.text());
  assert.match(await readFile(config, 'utf8'), /^DANMU_LIMIT=17$/m);
  const deletion = await setEnv('del');
  assert.equal(deletion.status, 200, await deletion.text());
  assert.doesNotMatch(await readFile(config, 'utf8'), /^DANMU_LIMIT=/m);

  const upload = new FormData();
  for (const [key, value] of Object.entries({ title: 'Runtime smoke test', year: '2024', type: 'tv', episode: '1' })) upload.set(key, value);
  upload.set('file', new Blob(['<i><d p="1,1,25,16777215,0,0,test,1">Runtime fixture</d></i>']), 'fixture.xml');
  const result = await get('/runtime-smoke-admin/api/local-danmu/upload', { method: 'POST', body: upload });
  const uploaded = await result.json();
  assert.equal(result.status, 200, JSON.stringify(uploaded));
  const comments = '/runtime-smoke/api/v2/comment?url=' + encodeURIComponent(`local:${uploaded.resource.resourceKey}`);
  const ass = await get(`${comments}&format=ass`);
  assert.equal(ass.status, 200);
  assert.match(await ass.text(), /^Dialogue:.*Runtime fixture/m);
  const stats = await get(`${comments}&format=json&statsbundle=true`);
  assert.equal(stats.status, 200);
  assert.equal(stats.headers.get('content-type'), 'application/octet-stream');
  assert.ok((await stats.arrayBuffer()).byteLength > 0);
  assert.doesNotMatch(output, /WASM backend unavailable/);
  let records;
  for (let attempt = 0; attempt < 40; attempt++) {
    records = await readFile(join(dir, '.cache', 'reqRecords'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (records) break;
    await sleep(50);
  }
  const stored = JSON.parse(records ?? 'null');
  const requests = typeof stored === 'string' ? JSON.parse(stored) : stored;
  assert.ok(Array.isArray(requests) && requests.length > 0, 'request records were not persisted');

  for (const name of ['dan-any-stats-bridge.js', 'dan-any-lite.js', 'dan-any-full.js', 'dan-any-full.gc.wasm', 'dan-any-full.wasm']) {
    const path = `/ui/dan-any/${name}`;
    const asset = await get(path);
    const wasm = name.endsWith('.wasm');
    assert.equal(asset.status, 200, name);
    assert.match(asset.headers.get('content-type') ?? '', wasm ? /^application\/wasm$/ : /^text\/javascript\b/);
    const bytes = new Uint8Array(await asset.arrayBuffer());
    assert.ok(bytes.length > 0, name);
    if (wasm) assert.deepEqual([...bytes.slice(0, 4)], [0, 97, 115, 109]);
    const etag = asset.headers.get('etag');
    assert.ok(etag, name);
    assert.equal((await get(path, { headers: { 'If-None-Match': etag } })).status, 304, name);
  }
  assert.equal((await get('/ui/dan-any/not-an-asset.js')).status, 404);
  console.log(`${standalone ? 'Standalone executable' : process.version}: startup, config, local upload, ASS, DanUni V3, persistence and ${standalone ? 'embedded ' : ''}web assets OK`);
} catch (error) {
  process.stderr.write(output);
  throw error;
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await closed; } finally { clearTimeout(timer); }
  }
  await rm(dir, { recursive: true, force: true });
}
