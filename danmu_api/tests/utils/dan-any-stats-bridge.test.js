// dan-any 浏览器统计运行时：danuni.v3.bundle 解析与 Full/Lite 统计一致性

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const webUrl = new URL('../../ui/web/ui/dan-any/', import.meta.url).href;

test('取消统计会停止后台计算，下次请求可重新启动', async () => {
    const script = new URL('dan-any-stats-bridge.js', webUrl);
    const workers = [];
    class FakeWorker {
        constructor(src) {
            assert.equal(src, script.href);
            workers.push(this);
        }
        postMessage(data) { this.request = data; }
        terminate() { this.terminated = true; }
    }
    const window = {};
    vm.runInNewContext(await readFile(script, 'utf8'), {
        window, Worker: FakeWorker, document: { currentScript: { src: script.href } },
    });
    const runtime = window.danAnyStatsRuntime;
    const controller = new AbortController();
    const pending = runtime.computeDanAnyStats(new Uint8Array([1]), {}, controller.signal);
    assert.ok(workers[0].request.id);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(workers[0].terminated, true);

    const next = runtime.computeDanAnyStats(new Uint8Array([2]), {});
    const result = { engine: 'lite', reports: {} };
    workers[1].onmessage({ data: { id: workers[1].request.id, result } });
    assert.equal(await next, result);
});

test('dan-any Lite web 资源只依赖 danuni.v3.bundle 适配器', async () => {
    const lite = await import(webUrl + 'dan-any-lite.js');
    const client = lite.createLiteClient().use(lite.danuniV3BundleComponent);
    const records = [
        {
            id: '1', positionMs: 1000, placement: 1, colorRgb: 16777215,
            gradEndRgb: -1, likeCount: -1, fontSize: 25, opacity: -1,
            sendTime: 1735689600, author: '', text: '前方高能',
        },
        {
            id: '2', positionMs: 31000, placement: 3, colorRgb: 16711680,
            gradEndRgb: -1, likeCount: -1, fontSize: 25, opacity: -1,
            sendTime: 1735689600, author: '', text: '前方高能',
        },
    ];
    const bytes = client.export(records, 'dan_any.adapter.danuni-v3-bundle');
    const imported = client.import(bytes, 'dan_any.adapter.danuni-v3-bundle');
    assert.equal(imported.length, 2);
    assert.equal(imported[1].text, '前方高能');
    assert.equal(imported[1].placement, 3);
    const heatmap = lite.heatmapLiteSync(imported, { granularityMs: 30000, videoDurationMs: 60000 });
    assert.equal(heatmap.points.find(p => p.timeMs === 30000).count, 1);
    const content = lite.contentStatsLiteSync(imported, { topN: 10 });
    assert.deepEqual(content.entries, [{ text: '前方高能', count: 2 }]);
    assert.equal(lite.fieldStatsLiteSync(imported, { topN: 10 }).colors.length, 2);
});

test('dan-any stats bridge 在 Full 不可用时回退 Lite JS', async () => {
    globalThis.window = globalThis;
    globalThis.document = { currentScript: { src: webUrl + 'dan-any-stats-bridge.js' } };
    globalThis.location = { origin: new URL(webUrl).origin };
    await import(webUrl + 'dan-any-stats-bridge.js');
    const lite = await import(webUrl + 'dan-any-lite.js');
    const client = lite.createLiteClient().use(lite.danuniV3BundleComponent);
    const records = [{ id: '1', positionMs: 1000, placement: 1, colorRgb: 16777215, gradEndRgb: -1, likeCount: -1, fontSize: 25, opacity: -1, sendTime: 1735689600, author: '', text: '测试' }];
    const bytes = client.export(records, 'dan_any.adapter.danuni-v3-bundle');
    const result = await globalThis.window.danAnyStatsRuntime.computeDanAnyStats(bytes, { videoDurationMs: 60000, targetBuckets: 60 });
    assert.equal(result.engine, 'lite');
    assert.equal(result.reports.heatmap.totalRecords, 1);
    assert.equal(result.reports.heatmap.points.length, 61);
    assert.deepEqual(result.reports.content_stats.entries, [{ text: '测试', count: 1 }]);
    assert.deepEqual(result.reports.field_stats.colors, [{ key: '#ffffff', count: 1 }]);
    assert.deepEqual(result.reports.daily_heatmap.days, [{ date: '2025-01-01', count: 1 }]);
});

test('Full WASM 与 Lite JS 保留片尾时间桶、位置和颜色', async (t) => {
    const liteRuntime = globalThis.window.danAnyStatsRuntime;
    const lite = await import(webUrl + 'dan-any-lite.js');
    const client = lite.createLiteClient().use(lite.danuniV3BundleComponent);
    const records = [{ id: 'a', positionMs: 59800, placement: 3, colorRgb: 0xff0000, gradEndRgb: -1, fontSize: 25, opacity: -1, sendTime: 1735689600, author: '', text: '片尾' }];
    const bytes = client.export(records, lite.danuniV3BundleComponent.find(entry => entry.kind === 'exporter').id);
    const options = { videoDurationMs: 60000, targetBuckets: 60 };
    const liteResult = await liteRuntime.computeDanAnyStats(bytes, options);

    t.mock.method(globalThis, 'fetch', async url => new Response(await readFile(new URL(url)), {
        headers: { 'content-type': 'application/wasm' },
    }));
    await import(webUrl + 'dan-any-stats-bridge.js?full');
    const fullResult = await globalThis.window.danAnyStatsRuntime.computeDanAnyStats(bytes, options);
    assert.equal(fullResult.engine, 'full');
    assert.equal(liteResult.engine, 'lite');
    for (const { reports } of [fullResult, liteResult]) {
        assert.equal(reports.heatmap.points.length, 61);
        assert.equal(reports.heatmap.points.find(point => point.timeMs === 59000)?.count, 1);
        assert.deepEqual(reports.field_stats.placements, [{ key: 3, count: 1 }]);
        assert.deepEqual(reports.field_stats.colors, [{ key: '#ff0000', count: 1 }]);
    }
});

test('Worker 首次崩溃时立即使用保留的 Bundle 在主线程回退，并记住 Full 初始化失败', async (t) => {
    const previousWorker = globalThis.Worker;
    const workers = [];
    globalThis.Worker = class {
        constructor() { workers.push(this); }
        postMessage(data, transfer) {
            if (transfer) this.request = structuredClone(data, { transfer });
        }
        terminate() { this.terminated = true; }
    };
    t.after(() => {
        if (previousWorker === undefined) delete globalThis.Worker;
        else globalThis.Worker = previousWorker;
    });
    let wasmAttempts = 0;
    t.mock.method(globalThis, 'fetch', async () => {
        wasmAttempts++;
        throw new Error('WASM blocked by CSP');
    });
    await import(webUrl + 'dan-any-stats-bridge.js?worker-error');
    const runtime = globalThis.window.danAnyStatsRuntime;
    const lite = await import(webUrl + 'dan-any-lite.js');
    const client = lite.createLiteClient().use(lite.danuniV3BundleComponent);
    const bytes = client.export([{ positionMs: 1000, placement: 1, text: 'fallback', colorRgb: 0xffffff }], 'dan_any.adapter.danuni-v3-bundle');
    const byteLength = bytes.byteLength;
    const pending = runtime.computeDanAnyStats(bytes, { targetBuckets: 5 });
    assert.equal(bytes.byteLength, byteLength, '调用方的 Bundle 不应被 transfer detach');
    assert.equal(workers[0].request.bytes.byteLength, byteLength);
    workers[0].onerror({ preventDefault() {} });
    const result = await pending;
    assert.equal(workers[0].terminated, true);
    assert.equal(result.engine, 'lite');
    assert.equal(result.reports.content_stats.entries[0].text, 'fallback');
    assert.equal((await runtime.computeDanAnyStats(bytes, { targetBuckets: 5 })).engine, 'lite');
    assert.equal(workers.length, 1);
    assert.equal(wasmAttempts, 1, 'Full 初始化失败后不重复加载 WASM');
});
