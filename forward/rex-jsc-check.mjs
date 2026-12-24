import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { parse as parseEnv } from 'dotenv';
import { assertLiveResult, prepareLiveCase, redactLiveReport, redactLiveText, selectLiveCases } from './rex-jsc-cases.mjs';
import { formatLiveSummary, parseConcurrency, runLiveCases, runProcess, summarizeLiveResults } from './rex-jsc-runner.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const harness = path.join(root, 'forward', 'rex-jsc-harness.swift');
const bundle = path.join(root, 'dist', 'logvar-danmu.js');
const resultPrefix = '__REX_JSC_RESULT__';
const live = process.argv.includes('--live');
const options = {};
for (let index = 2; index < process.argv.length; index++) {
  const arg = process.argv[index];
  if (arg === '--live') continue;
  if (arg === '--list') { options.list = true; continue; }
  if (!['--sources', '--env-file', '--report', '--concurrency'].includes(arg) || !process.argv[index + 1] || process.argv[index + 1].startsWith('--')) {
    throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  options[arg.slice(2)] = process.argv[++index];
}
if (!live && Object.keys(options).length) throw new Error('Live options require --live');
const concurrency = parseConcurrency(options.concurrency);
const selectedCases = live ? selectLiveCases(options.sources) : [];
const liveEnv = { ...(options['env-file'] ? parseEnv(fs.readFileSync(options['env-file'])) : {}), ...process.env };
const cases = selectedCases.map(entry => prepareLiveCase(entry, liveEnv));
const secrets = cases.flatMap(entry => Object.values(entry.params));
const redact = value => redactLiveText(value, secrets);
// 默认不读本地 .env（见 README）；失败时提示，避免把「没带 Cookie/代理」误判成源回归。
const envFileHint = live && !options['env-file'] && fs.existsSync(path.join(root, 'config', '.env'))
  ? '\nHINT: config/.env exists but was not loaded; re-run with --env-file config/.env'
  : '';

if (options.list) {
  for (const entry of cases) console.log(`${entry.source}: ${entry.scope}${entry.skipReason ? ` — SKIP: ${entry.skipReason}` : ''}`);
  process.exit(0);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 20 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `command failed (${result.status}): ${command} ${args.join(' ')}\n${result.stdout || ''}\n${result.stderr || ''}`,
    );
  }
  return result;
}

function resolveSwiftCompiler() {
  const xcrun = spawnSync('xcrun', ['--sdk', 'macosx', '--find', 'swiftc'], { encoding: 'utf8' });
  if (xcrun.status === 0 && xcrun.stdout.trim()) return { command: 'xcrun', args: ['--sdk', 'macosx', 'swiftc'] };

  const swift = spawnSync('swiftc', ['--version'], { encoding: 'utf8' });
  if (swift.status === 0) return { command: 'swiftc', args: [] };
  return null;
}

function parseHarnessResult(result, label) {
  const line = result.stdout.split(/\r?\n/).find(item => item.startsWith(resultPrefix));
  if (!line) {
    throw new Error(
      `${label}: missing ${resultPrefix} output.\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
  return JSON.parse(line.slice(resultPrefix.length));
}

function assertSandboxGlobals(data, label) {
  for (const key of ['process', 'buffer', 'require', 'fetch', 'module', 'exports']) {
    assert.equal(data.preGlobals[key], 'undefined', `${label}: ${key} must be absent before the bundle loads`);
    assert.equal(data.postGlobals[key], 'undefined', `${label}: ${key} must remain absent after the bundle loads`);
  }
  assert.equal(data.preGlobals.urlSearchParams, 'undefined', `${label}: host URLSearchParams must be absent`);
  assert.equal(data.postGlobals.urlSearchParams, 'function', `${label}: bundle URLSearchParams polyfill must load`);
  for (const key of ['textEncoder', 'textDecoder']) {
    assert.equal(data.preGlobals[key], 'undefined', `${label}: host ${key} must be absent before the bundle loads`);
    assert.equal(data.postGlobals[key], 'function', `${label}: bundle ${key} polyfill must load`);
  }
}

function diagnostics(data) {
  const attempts = (data?.segmentAttempts || []).map(item => `E${item.episode || 1}@${item.segmentTime}s=${item.count} (${item.samplingPhase})`).join(', ');
  const requests = (data?.requestDetails || []).slice(-12).map(item =>
    `${item.method} ${item.status ?? 'ERR'} ${item.host}${item.path} (${item.bytes ?? '?'} bytes, ${item.durationMs}ms, code=${item.upstreamCode ?? '-'})${item.error ? ` ${item.error}` : ''}`,
  ).join('\n');
  const logs = (data?.logs || []).map(entry => `[${entry.level}] ${entry.message}`).join('\n');
  return redact([attempts, requests, logs].filter(Boolean).join('\n'));
}

if (process.platform !== 'darwin') {
  console.log('SKIP: Rex JavaScriptCore test requires macOS.');
  process.exit(0);
}

const swiftCompiler = resolveSwiftCompiler();
if (!swiftCompiler) {
  console.error('Rex JavaScriptCore test requires Swift/Xcode. Install Xcode Command Line Tools.');
  process.exit(1);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'danmu-rex-jsc-'));
const moduleCache = path.join(tempRoot, 'swift-module-cache');
fs.mkdirSync(moduleCache, { recursive: true });

try {
  run(process.execPath, ['build-forward-widget.js']);

  const env = {
    ...process.env,
    SWIFT_MODULE_CACHE_PATH: moduleCache,
  };
  const executable = path.join(tempRoot, 'rex-jsc-harness');
  run(swiftCompiler.command, [
    ...swiftCompiler.args,
    '-O', '-module-cache-path', moduleCache,
    '-framework', 'JavaScriptCore', '-lcompression', harness, '-o', executable,
  ], { env });

  if (live) {
    console.log(`LIVE: concurrency=${concurrency}, segments=3+3 (source-specific caps preserved)`);
    for (const entry of cases) {
      if (entry.skipReason) {
        console.log(`SKIP: ${entry.source} [${entry.scope}] — ${entry.skipReason}`);
      }
    }
    const results = await runLiveCases(cases, async entry => {
      const { source, scope } = entry;
      const startedAt = Date.now();
      console.log(`RUN: ${source} [${scope}]`);
      let data;
      try {
        const casePath = path.join(tempRoot, `${source}.json`);
        fs.writeFileSync(casePath, JSON.stringify(entry), { mode: 0o600 });
        const result = await runProcess(executable, [bundle, '--live', casePath], { cwd: root, env });
        data = parseHarnessResult(result, `Rex JSC live ${source}`);
        assertLiveResult(data, entry);
        assertSandboxGlobals(data, `Rex JSC live ${source}`);
        console.log(`PASS: ${source} [${scope}] (${data.searchCount} candidates, ${data.episodeCount} episodes, ${data.segmentCount} segments, ${data.finalCount} danmaku, ${Date.now() - startedAt}ms)`);
        return { source, scope, status: 'pass', durationMs: Date.now() - startedAt, data };
      } catch (error) {
        const message = redact(error.message);
        console.error(`FAIL: ${source} [${scope}] ${message}\n${diagnostics(data)}${envFileHint}`);
        return { source, scope, status: 'fail', durationMs: Date.now() - startedAt, error: message, data };
      }
    }, concurrency);
    if (options.report) {
      const report = redactLiveReport({ engine: 'macOS JavaScriptCore + simulated Widget (not Rex iOS)', concurrency, results }, secrets);
      fs.writeFileSync(options.report, JSON.stringify(report, null, 2), { mode: 0o600 });
    }
    const { exitCode } = summarizeLiveResults(results);
    console.log(formatLiveSummary(results));
    process.exitCode = exitCode;
  } else {
    const fixtureRequests = [];
    const fixtureServer = http.createServer((request, response) => {
      fixtureRequests.push(request.url);
      if (request.url === '/redirect') {
        response.writeHead(302, { location: '/target' });
        response.end();
      } else if (request.url === '/target') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'redirect reached' }));
      } else {
        response.writeHead(404);
        response.end();
      }
    });
    let result;
    try {
      await new Promise((resolve, reject) => {
        fixtureServer.once('error', reject);
        fixtureServer.listen(0, '127.0.0.1', resolve);
      });
      const fixtureURL = `http://127.0.0.1:${fixtureServer.address().port}`;
      result = await runProcess(executable, [bundle, '--http-fixture-url', fixtureURL], { cwd: root, env, timeout: 60000 });
    } finally {
      fixtureServer.closeAllConnections();
      await new Promise(resolve => fixtureServer.close(resolve));
    }
    const data = parseHarnessResult(result, 'Rex JSC offline');
    if (!data.ok) throw new Error(data.error || 'Unknown JavaScriptCore test failure');
    assert.equal(data.mode, 'offline');
    assertSandboxGlobals(data, 'Rex JSC offline');
    assert.deepEqual(fixtureRequests, ['/redirect', '/target', '/redirect', '/redirect', '/target', '/redirect']);
    assert.deepEqual(data.httpTransport, [
      { status: 200, location: '', body: 'redirect reached', error: null },
      { status: 302, location: '/target', body: null, error: null },
      { status: 200, location: '', body: 'redirect reached', error: null },
      { status: 302, location: '/target', body: null, error: null },
    ]);
    assert.deepEqual(data.upstreamCodes, {
      number: 401, numericString: '0000', enum: 'TOKEN_EXPIRED', login: null, redirectedLogin: null,
      longCode: null, tokenBody: null, object: null, boolean: null,
    });
    const decodedTitle = { title: '风生水起' };
    assert.deepEqual(data.httpDecoding, {
      gbk: decodedTitle,
      gb2312: decodedTitle,
      auto: decodedTitle,
      header: decodedTitle,
      utf8: decodedTitle,
      autoDefault: decodedTitle,
      jsonp: 'jsonp({"title":"风生水起"})',
      lossyUtf8: 'a\uFFFDb',
      base64: Buffer.from([0xb7, 0xe7, 0xc9, 0xfa, 0xcb, 0xae, 0xc6, 0xf0]).toString('base64'),
      invalidEncodingRejected: true,
      invalidGBKRejected: true,
    });
    assert.deepEqual(data.polyfill, {
      start: '0',
      end: '20',
      name: '王国 排名',
      missing: null,
      keys: ['combine_start', 'combine_end', 'name'],
      text: 'combine_start=0&combine_end=20&name=%E7%8E%8B%E5%9B%BD+%E6%8E%92%E5%90%8D',
      size: 3,
    });
    assert.equal(data.masked, 'https://example.test/x?sign=***&from=rex');
    assert.deepEqual(data.requests, [
      '/api/v2/search/anime',
      '/api/v2/bangumi/9001',
      '/api/v2/comment/900101',
    ]);
    assert.equal(data.searchCount, 1);
    assert.deepEqual(data.searchIds, [9001]);
    assert.equal(data.episodeCount, 1);
    assert.equal(data.episodeIds.length, 1);
    assert.equal(Number.isInteger(data.episodeIds[0]), true);
    assert.equal(data.segmentCount, 1);
    assert.equal(data.finalCount, 1);
    assert.equal(data.finalComment, 'JSC Rex probe');

    console.log('PASS: JavaScriptCore Rex sandbox full-chain, HTTP decoding, redirect policy and safe diagnostics');
  }
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}
