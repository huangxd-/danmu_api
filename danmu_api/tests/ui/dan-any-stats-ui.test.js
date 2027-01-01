// 前端 dan-any 统计：danuni.v3.bundle 加载、统计渲染与资产服务

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { HTML_TEMPLATE } from '../../ui/template.js';
import { apitestJsContent } from '../../ui/js/apitest.js';
import { handleDanAnyWebAsset } from '../../ui/web-assets.js';
import { handleRequest } from '../../worker.js';

const getAsset = (path, method = 'GET', headers) => handleDanAnyWebAsset(method, new URL(path, 'http://localhost'), headers);

function extractFunction(source, name) {
    const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
}

test('弹幕详情注入 dan-any 统计桥接脚本与统计容器', () => {
    assert.match(HTML_TEMPLATE, /<!-- DAN_ANY_WEB_SCRIPT -->/);
    assert.match(apitestJsContent, /dan-any-stats-bridge|loadDanAnyAnalyticsForTest/);
    assert.match(apitestJsContent, /statsbundle=cached/);
    assert.doesNotMatch(apitestJsContent, /statsbundle=inline/);
    assert.match(apitestJsContent, /id="danmu-analytics"/);
    assert.match(apitestJsContent, /renderDanAnyAnalytics/);
    assert.doesNotMatch(apitestJsContent, /高能时刻|彩色占比/);
});

test('dan-any 统计渲染覆盖 dan-any analytics 维度', () => {
    const source = [
        extractFunction(apitestJsContent, 'escapeAnalyticsText'),
        extractFunction(apitestJsContent, 'renderDanAnyFieldCard'),
        extractFunction(apitestJsContent, 'renderDanAnyAnalytics'),
    ].join('\n');
    const elements = new Map();
    const makeElement = () => ({ innerHTML: '' });
    elements.set('danmu-analytics', makeElement());
    const context = vm.createContext({
        document: { getElementById: id => elements.get(id) },
        formatDuration: s => Math.floor(s) + 's',
        DAN_ANY_ANALYTICS_PLACEMENT_LABELS: { 1: '滚动', 3: '顶部', 4: '底部' },
        DAN_ANY_FIELD_COLORS: ['#60a5fa'],
        escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    });
    new vm.Script(source + '\nrenderDanAnyAnalytics;').runInContext(context);
    context.renderDanAnyAnalytics({
        heatmap: { points: [{ timeMs: 0, count: 1 }, { timeMs: 30000, count: 5 }] },
        content_stats: { entries: [{ text: '前方高能', count: 5 }] },
        field_stats: {
            placements: [{ key: 1, count: 4 }],
            colors: [{ key: '#ff0000', count: 2 }],
            fontSizes: [{ key: 25, count: 6 }],
            authors: [{ key: 'user1', count: 3 }],
            tags: [{ key: 1, count: 1 }],
            platforms: [{ key: 'bili', count: 6 }],
        },
        daily_heatmap: { days: [{ date: '2026-01-01', count: 6 }] },
    }, 'full');
    const html = elements.get('danmu-analytics').innerHTML;
    assert.match(html, /WASM Full/);
    assert.match(html, /高能进度条/);
    assert.match(html, /刷屏最多/);
    assert.match(html, /前方高能/);
    assert.match(html, /每日弹幕/);
    assert.match(html, /2026-01-01/);
    assert.match(html, /#ff0000/);
    assert.match(html, /滚动/);
    assert.match(html, /25px/);
    assert.match(html, /作者/);
    assert.doesNotMatch(html, /<h4>来源<\/h4>/);
    assert.match(html, /标签/);
    assert.match(html, /平台/);

    context.renderDanAnyAnalytics({ heatmap: {
        points: Array.from({ length: 61 }, (_, i) => ({ timeMs: i * 1000, count: i === 60 ? 7 : 0 })),
    }, field_stats: { sources: [{ key: 'local', count: 7 }] } }, 'lite');
    const fallbackHtml = elements.get('danmu-analytics').innerHTML;
    assert.match(fallbackHtml, /Lite JS/);
    assert.match(fallbackHtml, /60s · 7 条/);
    assert.match(fallbackHtml, /Lite 不提供标签与平台统计/);
    assert.match(fallbackHtml, /<h4>来源<\/h4>/);
    assert.doesNotMatch(fallbackHtml, /<h4>(标签|平台)<\/h4>/);
    // Untrusted text, attributes, colors and counts cannot create elements or event handlers.
    const attack = '<img src=x onerror="alert(1)">';
    context.renderDanAnyAnalytics({
        heatmap: { points: [] },
        content_stats: { entries: [{ text: attack, count: attack }] },
        field_stats: { authors: [{ key: attack, count: 1 }], colors: [{ key: '#000000; malicious', count: 1 }] },
        daily_heatmap: { days: [{ date: attack, count: 1 }] },
    }, 'full');
    const escapedHtml = elements.get('danmu-analytics').innerHTML;
    assert.doesNotMatch(escapedHtml, /<img|style="background:#000000; malicious"/);
    assert.match(escapedHtml, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

});

test('返回剧集列表时取消统计请求', () => {
    const controller = new AbortController();
    const state = { activeDanmuRequestId: 1, analyticsRequest: controller };
    let nextView;
    const context = vm.createContext({ danmuTestState: state, showDanmuView: ids => { nextView = ids[0]; } });
    const source = ['invalidateActiveDanmuRequest', 'backToEpisodeList']
        .map(name => extractFunction(apitestJsContent, name)).join('\n');
    new vm.Script(source + '\nbackToEpisodeList();').runInContext(context);
    assert.equal(controller.signal.aborted, true);
    assert.equal(state.activeDanmuRequestId, 0);
    assert.equal(state.analyticsRequest, null);
    assert.equal(nextView, 'manual-episode-list');
});

test('dan-any web 运行时资源按白名单提供', async () => {
    const entries = [
        ['dan-any-stats-bridge.js', 'text/javascript; charset=utf-8'],
        ['dan-any-lite.js', 'text/javascript; charset=utf-8'],
        ['dan-any-full.js', 'text/javascript; charset=utf-8'],
        ['dan-any-full.gc.wasm', 'application/wasm'],
        ['dan-any-full.wasm', 'application/wasm'],
    ];
    for (const [name, contentType] of entries) {
        const response = await getAsset('/ui/dan-any/' + name);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), contentType);
        assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
    const missing = await getAsset('/ui/dan-any/private.json');
    assert.equal(missing.status, 404);
    assert.equal(await getAsset('/api/config'), null);
    assert.equal(await getAsset('/ui/dan-any/dan-any-full.js', 'POST'), null);
    const lite = await getAsset('/ui/dan-any/dan-any-lite.js');
    assert.ok((await lite.arrayBuffer()).byteLength < 500000);
    const etag = lite.headers.get('etag');
    assert.ok(etag);
    const notModified = await getAsset('/ui/dan-any/dan-any-lite.js', 'GET', new Headers({ 'If-None-Match': etag }));
    assert.equal(notModified.status, 304);
    assert.equal((await notModified.arrayBuffer()).byteLength, 0);
    assert.equal((await getAsset('/ui/dan-any/dan-any-lite.js', 'GET', new Headers({ 'If-None-Match': '"wrong"' }))).status, 200);
});

test('面板生成不携带凭据的统计脚本地址，路径可公开加载', async () => {
    const env = { TOKEN: 'dashboard-fixture', LOG_LEVEL: 'error' };
    const html = await (await handleRequest(new Request('http://localhost/dashboard-fixture'), env, 'node', '127.0.0.1')).text();
    const [, scriptPath] = html.match(/<script defer src="(\/ui\/dan-any\/dan-any-stats-bridge\.js)"><\/script>/) ?? [];
    assert.ok(scriptPath);
    const response = await getAsset(scriptPath);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/javascript/);
    assert.ok(!html.includes("globals.currentToken"));
    const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(inlineScripts.length > 0);
    for (const script of inlineScripts) {
        assert.doesNotThrow(() => new Function(script));
    }
});

test('未验证的云与插件部署不注入统计脚本', async () => {
    const env = { TOKEN: 'dashboard-no-assets', LOG_LEVEL: 'error' };
    for (const platform of ['loon', 'surge', 'forward', 'vercel', 'netlify', 'cloudflare', 'edgeone']) {
        const html = await (await handleRequest(new Request('http://localhost/dashboard-no-assets'), env, platform, '127.0.0.1')).text();
        assert.doesNotMatch(html, /<script defer src="\/ui\/dan-any\/dan-any-stats-bridge\.js"/, platform);
    }
});

test('缺少统计运行时时不会注入统计容器或再次请求弹幕', () => {
    const view = extractFunction(apitestJsContent, 'fetchDanmuForTest');
    assert.match(view, /supportsDetailedStats = .*Boolean\(window\.danAnyStatsRuntime\)/);
    assert.match(view, /forceRefresh \? '&refresh_cache=1' : ''/);
    assert.match(view, /onclick="refreshDanmuForTest\(\)"/);
    assert.match(view, /renderDanmuList\(\);[\s\S]*if \(supportsDetailedStats && cacheRevision\) \{\s*void loadDanAnyAnalyticsForTest/);
    const source = extractFunction(apitestJsContent, 'loadDanAnyAnalyticsForTest');
    assert.match(source, /if \(!runtime\) return/);
    assert.match(source, /statsbundle=cached/);
    assert.match(source, /response\.arrayBuffer\(\)/);
});
