import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { brotliCompressSync } from 'node:zlib';
import { getAllSourceMetas } from '../sources/registry.js';
import { simplized, traditionalized } from '../utils/zh-util.js';
import * as serverHTTP from '../utils/http-util.js';
import * as sharedHTTP from '../utils/http-shared.js';

function createRuntime(bundle) {
  const store = new Map();
  const context = vm.createContext({
    console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level => [level, () => {}])),
    Widget: {
      storage: { get: key => store.get(key) ?? null, set: (key, value) => store.set(key, value), remove: key => store.delete(key), clear: () => store.clear() },
      http: {
        get: async () => assert.fail('Unexpected GET'),
        post: async () => assert.fail('Unexpected POST'),
      },
    },
  });
  vm.runInContext(bundle, context, { timeout: 5000 });
  vm.runInContext('Globals.init({ LOG_LEVEL: "error" })', context);
  return context;
}

test('server HTTP exports reuse the shared helpers without changing their public names', () => {
  for (const name of ['toLogSourceName', 'jsonResponse', 'xmlResponse', 'binResponse', 'buildQueryString', 'sortedQueryString', 'updateQueryString', 'getPathname']) {
    assert.equal(serverHTTP[name], sharedHTTP[name]);
  }
});

test('Forward slim release and readable debug preserve dependencies, names and transport behavior', async suite => {
  const sizes = {};
  for (const debug of [false, true]) {
    const label = debug ? 'debug' : 'release';
    execFileSync(process.execPath, ['build-forward-widget.js', ...(debug ? ['--debug'] : [])], {
      cwd: new URL('../../', import.meta.url), stdio: 'pipe', timeout: 30000,
    });
    const filename = new URL(`../../dist/logvar-danmu${debug ? '.debug' : ''}.js`, import.meta.url);
    const bundle = await fs.readFile(filename, 'utf8');
    const metadata = JSON.parse(await fs.readFile(new URL(`${filename.href}.meta.json`), 'utf8'));
    sizes[label] = Buffer.byteLength(bundle);

    await suite.test(`${label} dependency and size budget`, () => {
      assert.equal(metadata.finalBytes, sizes[label]);
      if (!debug) assert.ok(sizes[label] <= 5_000_000, `${sizes[label]} exceeds release budget`);
      const inputs = Object.keys(metadata.inputs);
      assert.ok(inputs.includes('forward/http-util.js'));
      assert.ok(inputs.includes('danmu_api/utils/http-shared.js'));
      assert.ok(!inputs.includes('danmu_api/utils/http-util.js'));
      assert.ok(!inputs.some(input => /node_modules\/(?:pako|node-fetch|redis)\//.test(input)));
      assert.ok(!inputs.some(input => /node_modules\/(?:@ani-uni\/dan-any|@bufbuild\/protobuf)\//.test(input)));
      const allowedLiteEntry = /\/dist\/(?:lite\.js|exports\/lite\/|api-[^/]+\.js|lite-[^/]+\.js|script-convert-[^/]+\.js|watermark-[^/]+\.js|runtime-[^/]+\.js)/;
      assert.ok(!inputs.some(input => /node_modules\/@dan-uni\/dan-any\//.test(input) && !allowedLiteEntry.test(input)));
      assert.ok(inputs.some(input => /@dan-uni\/dan-any\/dist\/|dan-any\/bindings\/js\/dist\//.test(input)));
      assert.ok(inputs.some(input => input.includes('brotli/dec/dictionary.bin.js')));
      assert.ok(!inputs.some(input => input.includes('opencc-js/')));
      assert.ok(Object.values(metadata.outputs).every(output => output.imports.every(entry => !entry.external)));
      assert.doesNotMatch(bundle.replace(/use import\(\) or register via \.\/lite\/adapters\/all/g, ''), /\bimport\s*\(|^import\s|^export\s/m);
      const context = createRuntime(bundle);
      for (const name of ['searchDanmu', 'getDetailById', 'getCommentsById', 'getDanmuWithSegmentTime']) {
        assert.equal(typeof context[name], 'function');
        assert.equal(context[name].name, name);
        assert.ok(context.WidgetMetadata.modules.some(module => module.functionName === name));
      }
      assert.equal(context.WidgetMetadata.id, debug ? 'forward.auto.danmu2.debug' : 'forward.auto.danmu2');
      assert.deepEqual(Array.from(vm.runInContext('SOURCE_REGISTRY.map(source => source.key)', context)), getAllSourceMetas().map(source => source.key));
      assert.equal(typeof context.__forwardDebugHttpGet, debug ? 'function' : 'undefined');
      assert.equal(typeof context.__forwardDebugHttpPost, debug ? 'function' : 'undefined');
      for (const name of ['fetch', 'process', 'Buffer', 'require']) {
        assert.equal(vm.runInContext(`typeof ${name}`, context), 'undefined');
      }
    });

    await suite.test(`${label} ASS remains JSON without loading the extension`, async () => {
      const context = createRuntime(bundle);
      const response = await vm.runInContext('formatDanmuResponse({ comments: [] }, "ass")', context);
      assert.deepEqual(JSON.parse(JSON.stringify(await response.json())), { comments: [] });
    });

    await suite.test(`${label} options, response identity and saved function references`, async () => {
      const context = createRuntime(bundle);
      const calls = [];
      const response = { status: 302, headers: { location: 'https://example.test/final' }, data: '' };
      context.Widget.http.get = async (url, options) => { calls.push({ method: 'GET', url, options }); return response; };
      context.Widget.http.post = async (url, body, options) => { calls.push({ method: 'POST', url, body, options }); return response; };
      const get = vm.runInContext('httpGet', context);
      const post = vm.runInContext('httpPost', context);
      const saved = vm.runInContext('hongguoNodeHttp', context);
      for (const allowRedirects of [undefined, false, true]) {
        const options = { headers: { Authorization: 'Bearer fixture' }, params: { key: '中文' }, encoding: 'gbk', base64Data: true, zlibMode: true, timeout: 1234, retries: 1, bypassCache: true, validStatusCodes: [302], signal: { aborted: false } };
        if (allowRedirects !== undefined) options.allow_redirects = allowRedirects;
        assert.equal(await get('https://example.test/get', options), response);
        assert.equal(await post('https://example.test/post', '{"text":"特殊#& 字符"}', options), response);
        assert.equal(await saved.get('https://example.test/saved', options), response);
        for (const call of calls.slice(-3)) assert.equal(call.options, options);
        assert.equal(calls.at(-2).body, '{"text":"特殊#& 字符"}');
      }
      context.Widget.http.get = async () => { throw new Error('fixture network failure'); };
      await assert.rejects(get('https://example.test/error'), /fixture network failure/);
      assert.equal(vm.runInContext('sourceLogContext.run("xigua", () => sourceLogContext.getStore())', context), 'xigua');
      assert.equal(vm.runInContext('sourceLogContext.getStore()', context), undefined);
      assert.equal(vm.runInContext('runWithHttpCache(() => httpCacheContext.getStore() instanceof Map)', context), true);
    });

    await suite.test(`${label} page titles and B station prefix checks`, async () => {
      const context = createRuntime(bundle);
      const check = vm.runInContext('httpGetWithStreamCheck', context);
      const pageTitle = vm.runInContext('getPageTitle', context);
      context.Widget.http.get = async () => ({ data: '<title>  中文&nbsp;&amp;&lt;&gt;&quot;&#39; </title>' });
      assert.equal(await pageTitle('https://example.test/title'), '中文 &<>"\'');
      context.Widget.http.get = async () => ({ data: '<html>no title</html>' });
      assert.equal(await pageTitle('https://example.test/title'), 'https://example.test/title');
      for (const data of ['{"season_id":12}', { season_id: 12 }]) {
        let prefix;
        context.Widget.http.get = async (url, options) => {
          assert.equal(options.timeout, 1234);
          return { statusCode: 200, data };
        };
        const result = await check('https://example.test/search', { sniffLimit: 10, timeout: 1234 }, text => { prefix = text; return true; });
        assert.equal(result.season_id, 12);
        assert.equal(prefix, '{"season_i');
      }
      context.Widget.http.get = async () => ({ status: 200, data: '暂无搜索结果' });
      assert.equal(await check('https://example.test/search', {}, text => !text.includes('暂无搜索结果')), null);
      const bilibili = vm.runInContext('new BilibiliSource()', context);
      const empty = await bilibili._fetchAppSearchWithStream('https://example.test/search', {}, 'fixture');
      assert.equal(empty.code, 0);
      assert.equal(empty.data.items.length, 0);
      assert.equal(await check('https://example.test/text'), '暂无搜索结果');
      context.Widget.http.get = async () => ({ statusCode: 503, data: 'upstream failure' });
      assert.equal(await check('https://example.test/error'), null);
      context.Widget.http.get = async () => { throw new Error('offline'); };
      assert.equal(await check('https://example.test/error'), null);
      assert.equal(await pageTitle('https://example.test/title'), 'https://example.test/title');
      context.Widget.http.get = async () => assert.fail('Aborted requests must not be sent');
      assert.equal(await check('https://example.test/abort', { signal: { aborted: true } }), null);
      const signal = { aborted: false };
      context.Widget.http.get = async () => { signal.aborted = true; return { data: '{}' }; };
      assert.equal(await check('https://example.test/abort', { signal }), null);
    });

    await suite.test(`${label} b23 redirects stay on Widget without dynamic imports`, async () => {
      const context = createRuntime(bundle);
      const source = vm.runInContext('new BilibiliSource()', context);
      const shortUrl = 'https://b23.tv/fixture';
      const target = 'https://www.bilibili.com/video/BVfixture';
      for (const headers of [{ location: target }, { Location: target }, new Headers({ location: target })]) {
        context.Widget.http.get = async (url, options) => {
          assert.equal(url, shortUrl);
          assert.equal(options.allow_redirects, false);
          assert.ok(options.validStatusCodes.includes(302));
          return { status: 302, headers };
        };
        assert.equal(await source.resolveB23Link(shortUrl), target);
      }
      context.Widget.http.get = async () => ({ status: 200, headers: {}, finalUrl: shortUrl });
      assert.equal(await source.resolveB23Link(shortUrl), shortUrl);
      context.Widget.http.get = async () => { throw new Error('offline'); };
      assert.equal(await source.resolveB23Link(shortUrl), shortUrl);
    });

    await suite.test(`${label} Chinese conversion, Brotli and class names survive compression`, async () => {
      const context = createRuntime(bundle);
      const simplify = vm.runInContext('simplized', context);
      const traditionalize = vm.runInContext('traditionalized', context);
      for (const value of ['来看能不能发弹幕', '乾坤與頭髮', '里面的软件与面条', '記憶體', '国王排名😀', '']) {
        assert.equal(simplify(value), simplized(value));
        assert.equal(traditionalize(value), traditionalized(value));
      }
      const iqiyi = vm.runInContext('new IqiyiSource()', context);
      const raw = Buffer.from('中文弹幕 Brotli dictionary regression '.repeat(16));
      const compressed = brotliCompressSync(raw);
      context.compressedBytes = Array.from(compressed);
      const bytes = vm.runInContext('new Uint8Array(compressedBytes)', context);
      assert.deepEqual(Buffer.from(await iqiyi._decompressBrotli(bytes)), raw);
      const leshi = vm.runInContext('new LeshiSource()', context);
      assert.equal(leshi.constructor.name, 'LeshiSource');
      const comment = leshi.formatComments([{ start: 1, txt: '保留类名', id: 'fixture' }])[0];
      assert.match(comment.p, /\[leshisource\]$/);
      assert.equal(comment.m, '保留类名');
    });
  }
  assert.ok(sizes.release < sizes.debug);
});
