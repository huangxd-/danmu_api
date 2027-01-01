import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fetchWeb } from '../../utils/legacy-web.js';

const url = 'data:text/plain,web-runtime';
const moduleUrl = new URL('../../utils/legacy-web.js', import.meta.url).href;

test('fetchWeb prefers the native Fetch API', async t => {
  const response = new Response('native');
  const nativeFetch = globalThis.fetch;
  const fetch = t.mock.fn(async () => response);
  globalThis.fetch = fetch;
  t.after(() => { globalThis.fetch = nativeFetch; });
  const init = { method: 'GET' };
  assert.equal(await fetchWeb(url, init), response);
  assert.deepEqual(fetch.mock.calls[0].arguments, [url, init]);
});

test('fetchWeb loads the optional implementation without native fetch', () => {
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', `
    globalThis.fetch = undefined;
    const { fetchWeb } = await import(${JSON.stringify(moduleUrl)});
    console.log(await (await fetchWeb(${JSON.stringify(url)})).text());
  `], { encoding: 'utf8', timeout: 5000 });
  assert.equal(stdout.trim(), 'web-runtime');
});
