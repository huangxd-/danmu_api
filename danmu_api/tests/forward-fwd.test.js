import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { brotliCompressSync } from 'node:zlib';
import { buildFwdSplitWidgets, FWD_WIDGET_SPECS } from '../../build-forward-fwd.js';
import { convertDanAny } from '../utils/dan-any.js';

function createStrictSandbox(code, filename) {
  const store = new Map();
  const context = vm.createContext({
    WebAssembly: undefined,
    console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(l => [l, () => {}])),
    Widget: {
      storage: {
        get: k => store.get(k) ?? null,
        set: (k, v) => store.set(k, v),
        remove: k => store.delete(k),
        clear: () => store.clear(),
      },
      http: {
        get: async () => assert.fail('Unexpected GET'),
        post: async () => assert.fail('Unexpected POST'),
      },
    },
  });
  new vm.Script(code, { filename }).runInContext(context, { timeout: 5000 });
  vm.runInContext('Globals.init({ LOG_LEVEL: "error" })', context);
  return context;
}

test('build-forward-fwd generates valid .fwd manifest and pure-JS static split widgets under 1 MB with no eval/WASM', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-fwd-test-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const baseUrl = 'https://cdn.example.test/fwd';
  const { manifestPath, manifest, results } = await buildFwdSplitWidgets({
    outDir: tmpDir,
    baseUrl,
  });

  assert.equal(results.length, FWD_WIDGET_SPECS.length);
  const diskManifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.deepEqual(diskManifest, manifest);
  assert.equal(manifest.widgets.length, 19);
  assert.equal(manifest.icon, `${baseUrl}/icon.png`);

  for (const item of manifest.widgets) {
    assert.ok(item.id.startsWith('forward.danmu.'));
    assert.ok(item.title.length > 0);
    assert.equal(item.requiredVersion, '0.0.2');
    assert.ok(item.url.startsWith(`${baseUrl}/widgets/`) && item.url.endsWith('.js'));
  }

  for (const built of results) {
    assert.ok(built.bytes <= 700_000, `${built.name} exceeds trimmed 700 KB budget: ${built.bytes}`);
    const code = await fs.readFile(built.file, 'utf8');
    assert.doesNotMatch(code, /\b(?:eval\s*\(|new\s+Function\s*\(|import\s*\()|^import\s|^export\s/m, built.name);
    for (const forbidden of [
      'danmu_api/apis/dandan-api.js',
      'danmu_api/configs/envs.js',
      'danmu_api/utils/merge-util.js',
      'danmu_api/utils/cache-util.js',
      'danmu_api/utils/redis-util.js',
      'danmu_api/utils/pipeline-trace.js',
      'forward/forward-widget.js',
    ]) {
      assert.ok(!built.inputs.includes(forbidden), `${built.name} must not bundle ${forbidden}`);
    }
  }

  // Verify representative split widgets in a strict no-WebAssembly / no-TextEncoder / no-fetch sandbox
  const loadWidget = async (name) => {
    const code = await fs.readFile(path.join(tmpDir, 'widgets', `${name}.js`), 'utf8');
    return createStrictSandbox(code, `${name}.js`);
  };

  // 1. tencent: gradient color_v2 + likes
  const tencentCtx = await loadWidget('tencent');
  assert.equal(tencentCtx.WidgetMetadata.id, 'forward.danmu.tencent');
  const qqOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("tencent").normalizeComments([{ id: "t1", time_offset: "4200", content: "腾讯纯JS分包", up_count: "33", content_style: JSON.stringify({ position: 2, gradient_colors: ["ff0000", "0000ff"] }) }], "tencent")',
    tencentCtx,
  )));
  assert.equal(qqOut.length, 1);
  assert.equal(qqOut[0].p, '4.20,1,16711680,[qq]');
  assert.equal(qqOut[0].like, 33);
  assert.equal(qqOut[0].color_v2, '16711680,255');

  // 2. migu: mode 5 top + likes (proves dan-any pure-JS adapter ran, not built-in fallback)
  const miguCtx = await loadWidget('migu');
  assert.equal(miguCtx.WidgetMetadata.id, 'forward.danmu.migu');
  const miguOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("migu").normalizeComments([{ commentId: "123", playtime: 7, type: "5", textcolor: "#00ff00", uid: "u1", msg: "咪咕分包顶部", praiseCount: 11 }], "migu")',
    miguCtx,
  )));
  assert.equal(miguOut[0].p, '7.00,5,65280,[migu]');
  assert.equal(miguOut[0].like, 11);

  // 3. hanjutv: gradient + _sourceLabel + likes
  const hanjuCtx = await loadWidget('hanjutv');
  const hanjuOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("hanjutv").normalizeComments([{ did: 1001, t: 2500, con: "韩剧分包", fs: 5, sc: 16711680, ec: 255, tp: 2, lc: 88, _sourceLabel: "韩小圈" }], "hanjutv")',
    hanjuCtx,
  )));
  assert.equal(hanjuOut[0].p, '2.50,5,16711680,[韩小圈]');
  assert.equal(hanjuOut[0].like, 88);
  assert.equal(hanjuOut[0].color_v2, '16711680,255');

  // 4. renren: adDurationMs shift + likes
  const renrenCtx = await loadWidget('renren');
  const renrenOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("renren").normalizeComments(Object.assign([{ d: "广告", p: "1,1,25,16777215,0,0,u,10,0,0,1" }, { d: "正片", p: "10,1,25,16711680,0,0,u,11,0,0,9" }], { adDurationMs: 2000 }), "renren")',
    renrenCtx,
  )));
  assert.equal(renrenOut.length, 1);
  assert.equal(renrenOut[0].p, '8.00,1,16711680,[renren]');
  assert.equal(renrenOut[0].like, 9);

  // 5. bilibili: binary bili.pb decoding
  const biliPbBase64 = Buffer.from((await convertDanAny({
    comments: [{ cid: 1, p: '3.5,5,16711680,u1', m: 'B站分包PB' }],
  }, 'bili.pb')).data).toString('base64');
  const biliCtx = await loadWidget('bilibili');
  biliCtx.Widget.http.get = async () => ({ statusCode: 200, data: biliPbBase64 });
  const biliOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("bilibili").getEpisodeSegmentDanmu({ url: "https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1&segment_index=1" })',
    biliCtx,
  )));
  assert.deepEqual(biliOut.map(c => [c.progress, c.mode, c.color, c.content]), [[3500, 5, 16711680, 'B站分包PB']]);

  // 6. iqiyi: Brotli + binary iqiyi.pb decoding
  const iqiyiPbBrBase64 = brotliCompressSync(Buffer.from((await convertDanAny({
    comments: [{ cid: 1, p: '6.0,4,255,u1', m: '爱奇艺分包PB' }],
  }, 'iqiyi.pb')).data)).toString('base64');
  const iqiyiCtx = await loadWidget('iqiyi');
  iqiyiCtx.Widget.http.get = async () => ({ statusCode: 200, data: iqiyiPbBrBase64 });
  const iqiyiOut = JSON.parse(JSON.stringify(await vm.runInContext(
    'getSourceByKey("iqiyi").getEpisodeSegmentDanmu({ url: "https://cmts.iqiyi.com/bullet/test.br" })',
    iqiyiCtx,
  )));
  assert.deepEqual(iqiyiOut.map(c => [c.showTime, c.ct, c.color, c.content]), [['6', 4, '0000ff', '爱奇艺分包PB']]);

  // Confirm no forbidden globals leaked in any split widget
  for (const ctx of [tencentCtx, miguCtx, hanjuCtx, renrenCtx, biliCtx, iqiyiCtx]) {
    for (const name of ['WebAssembly', 'fetch', 'process', 'Buffer', 'require', 'TextEncoder', 'TextDecoder']) {
      assert.equal(vm.runInContext(`typeof ${name}`, ctx), 'undefined');
    }
  }
});
