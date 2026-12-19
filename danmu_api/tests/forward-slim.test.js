import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { brotliCompressSync } from 'node:zlib';
import { getAllSourceMetas } from '../sources/registry.js';
import { simplized, traditionalized } from '../utils/zh-util.js';
import { convertDanAny } from '../utils/dan-any.js';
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
      if (!debug) assert.ok(sizes[label] <= 1_000_000, `${sizes[label]} exceeds release budget`);
      const inputs = Object.keys(metadata.inputs);
      assert.ok(inputs.includes('forward/http-util.js'));
      assert.ok(inputs.includes('danmu_api/utils/http-shared.js'));
      assert.ok(!inputs.includes('danmu_api/utils/http-util.js'));
      assert.ok(!inputs.some(input => /node_modules\/(?:pako|node-fetch|redis)\//.test(input)));
      assert.ok(!inputs.some(input => /node_modules\/(?:@ani-uni\/dan-any|@dan-uni\/dan-any|@bufbuild\/protobuf)\//.test(input)));
      assert.ok(inputs.some(input => input.includes('brotli/dec/dictionary.bin.js')));
      assert.ok(inputs.some(input => input.includes('opencc-js/') && input.includes('STCharacters')));
      assert.ok(inputs.some(input => input.includes('opencc-js/') && input.includes('TSCharacters')));
      assert.ok(Object.values(metadata.outputs).every(output => output.imports.every(entry => !entry.external)));
      assert.doesNotMatch(bundle, /\bimport\s*\(|^import\s|^export\s/m);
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
      for (const name of ['fetch', 'process', 'Buffer', 'require', 'TextEncoder', 'TextDecoder']) {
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

    await suite.test(`${label} runs dan-any WASM via Widget.http scalar ABI inside stripped sandbox and falls back cleanly offline`, async () => {
      const wasmBase64 = (await fs.readFile(new URL('../../node_modules/@ani-uni/dan-any/moonbit-dist/full/dan-any-full.gc.wasm', import.meta.url))).toString('base64');
      const biliPbBase64 = Buffer.from((await convertDanAny({
        comments: [{ cid: 1, p: '3.5,5,16711680,u1', m: 'B站PB弹幕' }],
      }, 'bili.pb')).data).toString('base64');
      const iqiyiXmlBrBase64 = brotliCompressSync(Buffer.from(
        '<danmu><code>A00000</code><data><entry><int>0</int><list><bulletInfo><contentId>1</contentId><content>爱奇艺XML</content><showTime>6</showTime><color>00ff00</color><likeCount>13</likeCount></bulletInfo></list></entry></data></danmu>',
        'utf8',
      )).toString('base64');

      const context = createRuntime(bundle);
      const fetchedUrls = [];
      context.Widget.http.get = async (url, options) => {
        fetchedUrls.push({ url, base64Data: options?.base64Data });
        if (url.endsWith('.wasm')) return { statusCode: 200, data: wasmBase64 };
        if (url.includes('seg.so')) return { statusCode: 200, data: biliPbBase64 };
        if (url.includes('iqiyi.com')) return { statusCode: 200, data: iqiyiXmlBrBase64 };
        assert.fail(`Unexpected GET: ${url}`);
      };

      vm.runInContext('Globals.init({ LOG_LEVEL: "error", DAN_ANY_WASM_URL: "auto" })', context);
      const miguOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new MiguSource().normalizeComments([{ commentId: "123", playtime: 7, type: "5", textcolor: "#00ff00", uid: "u1", msg: "咪咕顶部", praiseCount: 11 }], "migu")',
        context,
      )));
      assert.equal(fetchedUrls.length, 1);
      assert.match(fetchedUrls[0].url, /^https:\/\/cdn\.jsdelivr\.net\/npm\/@ani-uni\/dan-any@.*\/dan-any-full\.gc\.wasm$/);
      assert.equal(fetchedUrls[0].base64Data, true);
      assert.equal(miguOut.length, 1);
      assert.equal(miguOut[0].p, '7.00,5,65280,[migu]');
      assert.equal(miguOut[0].like, 11);

      const hanjuOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new HanjutvSource().normalizeComments([{ did: 1001, t: 2500, con: "韩剧渐变", fs: 5, sc: 16711680, ec: 255, tp: 2, lc: 88, _sourceLabel: "韩小圈" }], "hanjutv")',
        context,
      )));
      assert.equal(hanjuOut[0].p, '2.50,5,16711680,[韩小圈]');
      assert.equal(hanjuOut[0].like, 88);
      assert.equal(hanjuOut[0].color_v2, '16711680,255');

      const renrenOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new RenrenSource().normalizeComments(Object.assign([{ d: "广告", p: "1,1,25,16777215,0,0,u,10,0,0,1" }, { d: "正片", p: "10,1,25,16711680,0,0,u,11,0,0,9" }], { adDurationMs: 2000 }), "renren")',
        context,
      )));
      assert.equal(renrenOut.length, 1);
      assert.equal(renrenOut[0].p, '8.00,1,16711680,[renren]');
      assert.equal(renrenOut[0].like, 9);

      const biliOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new BilibiliSource().getEpisodeSegmentDanmu({ url: "https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1&segment_index=1" })',
        context,
      )));
      assert.deepEqual(biliOut.map(c => [c.progress, c.mode, c.color, c.content]), [[3500, 5, 16711680, 'B站PB弹幕']]);

      const iqiyiOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new IqiyiSource().getEpisodeSegmentDanmu({ url: "https://cmts.iqiyi.com/bullet/test.br" })',
        context,
      )));
      assert.deepEqual(iqiyiOut, [{ content: '爱奇艺XML', showTime: '6', color: '00ff00', ct: 1, like: 13 }]);

      const xmlResp = await vm.runInContext(
        'formatDanmuResponse({ comments: [{ cid: 1, p: "1.5,1,16777215,u", m: "XML弹幕" }] }, "xml")',
        context,
      );
      const xmlText = await xmlResp.text();
      assert.ok(!xmlText.includes('dan_any'));
      assert.match(xmlText, /<d p="1\.50000,1,25,16777215,0,0,u,0">XML弹幕<\/d>/);
      assert.equal(fetchedUrls.filter(r => r.url.endsWith('.wasm')).length, 1);

      // Offline fallback: WASM + JS fetch failure falls back cleanly to built-in JS parser
      const offlineCtx = createRuntime(bundle);
      offlineCtx.Widget.http.get = async () => { throw new Error('offline'); };
      vm.runInContext('Globals.init({ LOG_LEVEL: "error", DAN_ANY_WASM_URL: "https://offline.test/dan-any.wasm" })', offlineCtx);
      const fallbackOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new MiguSource().normalizeComments([{ cid: "1", playtime: 7, textcolor: "00ff00", msg: "回退弹幕", praiseCount: 3 }], "migu")',
        offlineCtx,
      )));
      assert.equal(fallbackOut.length, 1);
      assert.equal(fallbackOut[0].m, '回退弹幕');
    });

    await suite.test(`${label} dynamically loads pure-JS dan-any adapters without WebAssembly and reuses Widget.sharedCache across fresh contexts`, async () => {
      const sharedStore = new Map();
      const makeNoWasmContext = () => {
        const store = new Map();
        const ctx = vm.createContext({
          WebAssembly: undefined,
          console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(lvl => [lvl, () => {}])),
          Widget: {
            storage: { get: k => store.get(k) ?? null, set: (k, v) => store.set(k, v), remove: k => store.delete(k), clear: () => store.clear() },
            sharedCache: {
              get: (ns, k) => sharedStore.get(`${ns}:${k}`) ?? null,
              set: (ns, k, v) => sharedStore.set(`${ns}:${k}`, v),
              remove: (ns, k) => sharedStore.delete(`${ns}:${k}`),
            },
            http: {
              get: async () => assert.fail('Unexpected GET'),
              post: async () => assert.fail('Unexpected POST'),
            },
          },
        });
        vm.runInContext(bundle, ctx, { timeout: 5000 });
        return ctx;
      };

      const ctx1 = makeNoWasmContext();
      const fetched = [];
      ctx1.Widget.http.get = async (url) => {
        fetched.push(url);
        const prefix = 'https://cdn.jsdelivr.net/npm/@dan-uni/dan-any@';
        assert.ok(url.startsWith(prefix), `Unexpected URL in no-WASM auto mode: ${url}`);
        const rel = url.slice(url.indexOf('/dist/') + 6);
        const text = await fs.readFile(new URL(`../../node_modules/@dan-uni/dan-any/dist/${rel}`, import.meta.url), 'utf8');
        return { statusCode: 200, data: text };
      };

      vm.runInContext('Globals.init({ LOG_LEVEL: "error", DAN_ANY_WASM_URL: "auto" })', ctx1);
      const miguOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new MiguSource().normalizeComments([{ commentId: "123", playtime: 7, type: "5", textcolor: "#00ff00", uid: "u1", msg: "纯JS咪咕顶部", praiseCount: 11 }], "migu")',
        ctx1,
      )));
      assert.equal(miguOut.length, 1);
      assert.equal(miguOut[0].p, '7.00,5,65280,[migu]');
      assert.equal(miguOut[0].like, 11);
      assert.ok(!fetched.some(u => u.endsWith('.wasm')), 'Must not fetch .wasm when WebAssembly is absent');

      const renrenOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new RenrenSource().normalizeComments(Object.assign([{ d: "广告", p: "1,1,25,16777215,0,0,u,10,0,0,1" }, { d: "正片", p: "10,1,25,16711680,0,0,u,11,0,0,9" }], { adDurationMs: 2000 }), "renren")',
        ctx1,
      )));
      assert.equal(renrenOut.length, 1);
      assert.equal(renrenOut[0].p, '8.00,1,16711680,[renren]');
      assert.equal(renrenOut[0].like, 9);

      const xmlResp = await vm.runInContext(
        'formatDanmuResponse({ comments: [{ cid: 1, p: "1.5,1,16777215,u", m: "纯JS XML" }] }, "xml")',
        ctx1,
      );
      const xmlText = await xmlResp.text();
      assert.ok(!xmlText.includes('dan_any'));
      assert.match(xmlText, /<d p="1\.50000,1,25,16777215,0,0,u,0">纯JS XML<\/d>/);

      for (const name of ['WebAssembly', 'fetch', 'process', 'Buffer', 'require', 'TextEncoder', 'TextDecoder']) {
        assert.equal(vm.runInContext(`typeof ${name}`, ctx1), 'undefined');
      }

      // Second fresh JSContext (simulating Forward recreating JSContext) must hit Widget.sharedCache with 0 HTTP requests
      const ctx2 = makeNoWasmContext();
      vm.runInContext('Globals.init({ LOG_LEVEL: "error", DAN_ANY_WASM_URL: "auto" })', ctx2);
      const cachedMiguOut = JSON.parse(JSON.stringify(await vm.runInContext(
        'new MiguSource().normalizeComments([{ commentId: "456", playtime: 9, type: "4", textcolor: "#0000ff", uid: "u2", msg: "缓存命中", praiseCount: 7 }], "migu")',
        ctx2,
      )));
      assert.equal(cachedMiguOut.length, 1);
      assert.equal(cachedMiguOut[0].p, '9.00,4,255,[migu]');
      assert.equal(cachedMiguOut[0].like, 7);
    });
  }
  assert.ok(sizes.release < sizes.debug);
});
