import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { formatLiveSummary, parseConcurrency, runLiveCases, runProcess, summarizeLiveResults } from '../../forward/rex-jsc-runner.mjs';

const entry = (source, proxyUrl = '') => ({ source, scope: 'full-chain', params: { proxyUrl } });
const pass = item => ({ source: item.source, scope: item.scope, status: 'pass' });
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('Rex live concurrency defaults to four and accepts only positive safe integers', () => {
  assert.equal(parseConcurrency(), 4);
  assert.equal(parseConcurrency('1'), 1);
  assert.equal(parseConcurrency('12'), 12);
  for (const value of ['0', '-1', '1.5', '2abc', 'NaN', 'Infinity', '', ' ', '1e2', '0x4', '9007199254740992']) {
    assert.throws(() => parseConcurrency(value), /positive safe integer/);
  }
});

test('Rex live rejects invalid CLI concurrency before launching a build or harness', () => {
  const launcher = new URL('../../forward/rex-jsc-check.mjs', import.meta.url);
  for (const value of ['0', '-1', '1.5', 'wrong']) {
    const result = spawnSync(process.execPath, [launcher.pathname, '--live', '--list', '--concurrency', value], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--concurrency must be a positive safe integer/);
    assert.doesNotMatch(result.stdout, /RUN:|PASS:|bundle created/);
  }
  const missing = spawnSync(process.execPath, [launcher.pathname, '--live', '--concurrency'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /incomplete option/);
});

test('Rex live CLI lists dandan as skipped until both credentials are supplied without exposing them', () => {
  const launcher = new URL('../../forward/rex-jsc-check.mjs', import.meta.url);
  for (const [account, password, missing] of [
    ['', '', 'DANDANPLAY_ACCOUNT, DANDANPLAY_PASSWORD'],
    ['fixture-account', '', 'DANDANPLAY_PASSWORD'],
    ['', 'fixture-password', 'DANDANPLAY_ACCOUNT'],
    ['fixture-account', '   ', 'DANDANPLAY_PASSWORD'],
    ['fixture-account', 'fixture-password', null],
  ]) {
    const result = spawnSync(process.execPath, [launcher.pathname, '--live', '--sources', 'dandan', '--list'], {
      encoding: 'utf8',
      env: { ...process.env, DANDANPLAY_ACCOUNT: account, DANDANPLAY_PASSWORD: password },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `dandan: full-chain${missing ? ` — SKIP: 缺少配置：${missing}` : ''}`);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-account|fixture-password/);
  }
});

test('Rex live pool enforces its default limit and reports original order after reverse completion', async () => {
  const cases = Array.from({ length: 6 }, (_, index) => entry(String(index)));
  const gates = cases.map(() => deferred());
  const started = [];
  const completed = [];
  let active = 0;
  let peak = 0;
  const task = runLiveCases(cases, async item => {
    started.push(item.source);
    peak = Math.max(peak, ++active);
    await gates[Number(item.source)].promise;
    active--;
    completed.push(item.source);
    return pass(item);
  });
  await nextTurn();
  assert.deepEqual(started, ['0', '1', '2', '3']);
  gates[3].resolve();
  await nextTurn();
  assert.deepEqual(started, ['0', '1', '2', '3', '4']);
  gates[4].resolve();
  await nextTurn();
  assert.equal(started.at(-1), '5');
  for (const index of [5, 2, 1, 0]) {
    gates[index].resolve();
    await nextTurn();
  }
  const results = await task;
  assert.equal(peak, 4);
  assert.deepEqual(completed, ['3', '4', '5', '2', '1', '0']);
  assert.deepEqual(results.map(item => item.source), cases.map(item => item.source));
});

test('Rex live serial mode and all-skipped cases do not allocate extra slots', async () => {
  const cases = [{ ...entry('skip'), skipReason: 'policy' }, entry('first'), entry('second')];
  const first = deferred();
  const started = [];
  const task = runLiveCases(cases, async item => {
    started.push(item.source);
    if (item.source === 'first') await first.promise;
    return pass(item);
  }, 1);
  await nextTurn();
  assert.deepEqual(started, ['first']);
  first.resolve();
  const results = await task;
  assert.deepEqual(started, ['first', 'second']);
  assert.deepEqual(summarizeLiveResults(results), { passed: 2, failed: 0, skipped: 1, exitCode: 0 });
  const skips = await runLiveCases([cases[0]], () => assert.fail('skipped source must not start'));
  assert.equal(skips[0].status, 'skip');
  assert.deepEqual(await runLiveCases([], () => assert.fail('empty pool must not start')), []);
});

test('Rex live proxy locks serialize identical values without blocking other proxies or direct sources', async () => {
  const cases = [entry('a', 'proxy-a'), entry('b', 'proxy-a'), entry('c', 'proxy-b'), entry('d'), entry('e')];
  const gates = Object.fromEntries(cases.map(item => [item.source, deferred()]));
  const started = [];
  const locks = new Set();
  const task = runLiveCases(cases, async item => {
    const proxy = item.params.proxyUrl;
    assert.ok(!proxy || !locks.has(proxy), 'same proxy overlapped');
    if (proxy) locks.add(proxy);
    started.push(item.source);
    await gates[item.source].promise;
    if (proxy) locks.delete(proxy);
    return pass(item);
  }, 4);
  await nextTurn();
  assert.deepEqual(started, ['a', 'c', 'd', 'e']);
  gates.c.resolve();
  await nextTurn();
  assert.equal(started.includes('b'), false);
  gates.a.resolve();
  await nextTurn();
  assert.equal(started.at(-1), 'b');
  for (const gate of Object.values(gates)) gate.resolve();
  assert.equal(summarizeLiveResults(await task).exitCode, 0);
});

test('Rex live process timeout kills only that child and releases its proxy for later tasks', async () => {
  const cases = [entry('timeout', 'shared'), entry('after-timeout', 'shared'), entry('throw'), entry('success')];
  let timedOut = false;
  const results = await runLiveCases(cases, async item => {
    if (item.source === 'throw') throw new Error('expected task failure');
    if (item.source === 'timeout') {
      try {
        await runProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 150 });
        assert.fail('child must time out');
      } catch (error) {
        assert.equal(error.killed, true);
        assert.equal(error.signal, 'SIGKILL');
        timedOut = true;
        throw error;
      }
    }
    if (item.source === 'after-timeout') assert.equal(timedOut, true);
    const output = await runProcess(process.execPath, ['-e', 'process.stdout.write("done")']);
    assert.equal(output.stdout, 'done');
    return pass(item);
  }, 2);
  assert.deepEqual(results.map(item => item.status), ['fail', 'pass', 'fail', 'pass']);
  assert.deepEqual(summarizeLiveResults(results), { passed: 2, failed: 2, skipped: 0, exitCode: 1 });
});

test('Rex live process runner rejects missing binaries, nonzero exits, and oversized output', async () => {
  await assert.rejects(runProcess('/nonexistent/rex-jsc-harness', []), /ENOENT/);
  await assert.rejects(runProcess(process.execPath, ['-e', 'process.stderr.write("upstream failed"); process.exit(7)']), /upstream failed/);
  await assert.rejects(runProcess(process.execPath, ['-e', 'process.stdout.write("x".repeat(10000))'], { maxBuffer: 1000 }), /maxBuffer/);
});

test('Rex live final summary lists sources by status in selected order without exposing diagnostics', () => {
  const results = [
    { source: 'bilibili', status: 'pass' },
    { source: 'sohu', status: 'fail', error: 'private-diagnostic' },
    { source: 'vod', status: 'skip', reason: 'private-config' },
    { source: 'tencent', status: 'pass' },
    { source: 'migu', status: 'fail' },
    { source: 'other', status: 'skip' },
  ];
  assert.equal(formatLiveSummary(results), [
    'SUMMARY: 2 PASS, 2 FAIL, 2 SKIP (total 6)',
    '成功源 (PASS): bilibili, tencent',
    '失败源 (FAIL): sohu, migu',
    '跳过源 (SKIP): vod, other',
  ].join('\n'));
  assert.equal(summarizeLiveResults(results).exitCode, 1);
});

test('Rex live final summary explicitly reports empty categories for empty and single-status results', () => {
  assert.equal(formatLiveSummary([]), [
    'SUMMARY: 0 PASS, 0 FAIL, 0 SKIP (total 0)',
    '成功源 (PASS): 无',
    '失败源 (FAIL): 无',
    '跳过源 (SKIP): 无',
  ].join('\n'));
  for (const status of ['pass', 'fail', 'skip']) {
    const results = [{ source: 'sample', status }];
    const lines = formatLiveSummary(results).split('\n');
    for (const [index, category] of ['pass', 'fail', 'skip'].entries()) {
      assert.ok(lines[index + 1].endsWith(category === status ? ': sample' : ': 无'));
    }
    assert.equal(summarizeLiveResults(results).exitCode, status === 'fail' ? 1 : 0);
  }
});
