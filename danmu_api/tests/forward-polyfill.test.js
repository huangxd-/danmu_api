import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

test('Forward polyfill 保留常用 URLSearchParams/URL/Response/AbortSignal API', async () => {
  const source = await fs.readFile(new URL('../../forward/custom-polyfill.js', import.meta.url), 'utf8');
  const sandbox = { console };
  vm.createContext(sandbox);

  vm.runInContext(`${source}
    globalThis.__polyfillResult = (async () => {
      const params = new URLSearchParams('b=2&a=1&a=2');
      const forEachValues = [];
      params.forEach((value, key) => forEachValues.push(\`\${key}:\${value}\`));
      params.sort();

      const url = new URL('https://example.com:8443/path?q=1#hash');
      const response = new Response('{"ok":true}', {
        status: 201,
        statusText: 'Created',
        url: url.href,
        headers: { 'x-test': '1' },
      });
      const clone = response.clone();
      await response.text();
      let cloneAfterRead = false;
      try {
        response.clone();
      } catch (error) {
        cloneAfterRead = error instanceof TypeError;
      }

      const controller = new AbortController();
      const abortEvents = [];
      controller.signal.onabort = () => abortEvents.push('onabort');
      controller.signal.addEventListener('abort', () => abortEvents.push('listener'));
      controller.abort();

      return {
        all: params.getAll('a'),
        forEachValues,
        sorted: params.toString(),
        values: [...params.values()],
        iterated: [...params],
        href: url.href,
        origin: url.origin,
        objectUrl: URL.createObjectURL({}).startsWith('blob:'),
        response: {
          status: response.status,
          statusText: response.statusText,
          type: response.type,
          url: response.url,
          redirected: response.redirected,
          bodyUsed: response.bodyUsed,
          cloneStatus: clone.status,
          cloneText: await clone.text(),
          cloneAfterRead,
        },
        signal: { aborted: controller.signal.aborted, abortEvents },
      };
    })();
  `, sandbox, { filename: 'custom-polyfill.js' });

  const result = JSON.parse(JSON.stringify(await sandbox.__polyfillResult));
  assert.deepEqual(result, {
    all: ['1', '2'],
    forEachValues: ['b:2', 'a:1', 'a:2'],
    sorted: 'a=1&a=2&b=2',
    values: ['1', '2', '2'],
    iterated: [['a', '1'], ['a', '2'], ['b', '2']],
    href: 'https://example.com:8443/path?q=1#hash',
    origin: 'https://example.com:8443',
    objectUrl: true,
    response: {
      status: 201,
      statusText: 'Created',
      type: 'default',
      url: 'https://example.com:8443/path?q=1#hash',
      redirected: false,
      bodyUsed: true,
      cloneStatus: 201,
      cloneText: '{"ok":true}',
      cloneAfterRead: true,
    },
    signal: { aborted: true, abortEvents: ['onabort', 'listener'] },
  });
});
