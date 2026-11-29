import { execFile } from 'node:child_process';

export function parseConcurrency(value = '4') {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new Error('--concurrency must be a positive safe integer');
  }
  return Number(value);
}

export function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      encoding: 'utf8',
      timeout: 180000,
      maxBuffer: 20 * 1024 * 1024,
      killSignal: 'SIGKILL',
      ...options,
    }, (error, stdout, stderr) => {
      if (error) {
        error.message += `\nstdout:\n${stdout}\nstderr:\n${stderr}`;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

export function runLiveCases(cases, execute, concurrency = 4) {
  const limit = parseConcurrency(concurrency);
  const results = new Array(cases.length);
  const pending = [];
  cases.forEach((entry, index) => {
    if (entry.skipReason) {
      results[index] = { source: entry.source, scope: entry.scope, status: 'skip', reason: entry.skipReason };
    } else {
      pending.push({ entry, index });
    }
  });
  const activeProxies = new Set();
  let running = 0;

  return new Promise(resolve => {
    const dispatch = () => {
      while (running < limit) {
        const available = pending.findIndex(({ entry }) => !entry.params?.proxyUrl || !activeProxies.has(entry.params.proxyUrl));
        if (available < 0) break;
        const { entry, index } = pending.splice(available, 1)[0];
        const proxy = entry.params?.proxyUrl;
        if (proxy) activeProxies.add(proxy);
        running++;
        const finish = result => {
          results[index] = result;
          if (proxy) activeProxies.delete(proxy);
          running--;
          dispatch();
        };
        Promise.resolve().then(() => execute(entry)).then(finish, error => finish({
          source: entry.source,
          scope: entry.scope,
          status: 'fail',
          error: String(error?.message || error),
        }));
      }
      if (pending.length === 0 && running === 0) resolve(results);
    };
    dispatch();
  });
}

export function summarizeLiveResults(results) {
  const passed = results.filter(item => item.status === 'pass').length;
  const failed = results.filter(item => item.status === 'fail').length;
  const skipped = results.filter(item => item.status === 'skip').length;
  return { passed, failed, skipped, exitCode: failed > 0 ? 1 : 0 };
}

export function formatLiveSummary(results) {
  const { passed, failed, skipped } = summarizeLiveResults(results);
  const sources = status => results.filter(item => item.status === status).map(item => item.source).join(', ') || '无';
  return [
    `SUMMARY: ${passed} PASS, ${failed} FAIL, ${skipped} SKIP (total ${results.length})`,
    `成功源 (PASS): ${sources('pass')}`,
    `失败源 (FAIL): ${sources('fail')}`,
    `跳过源 (SKIP): ${sources('skip')}`,
  ].join('\n');
}
