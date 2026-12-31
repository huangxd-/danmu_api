// Loon 插件产物：Node vm mock Loon 宿主（$request/$done/$httpClient/
// $persistentStore/$argument）跑 dist/danmu-loon.js，验证
// ping、token、管理 UI、search→comment 链路（含 XML/ASS/二进制格式）、
// env 持久化、cron 不崩与 --no-ui 构建。
import test from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const repoRoot = new URL('../../', import.meta.url);

function build(args = []) {
  execFileSync(process.execPath, ['build-loon-plugin.js', ...args], {
    cwd: repoRoot,
    timeout: 60000,
    stdio: 'pipe',
  });
}

const COMMENTS = [{ p: '1,1,16777215', m: '插件构建回归测试' }];

function makeHttpClient(requests, urls = []) {
  const handler = (options, callback) => {
    const request = new URL(options.url);
    requests.push(request.pathname);
    urls.push(options.url);
    const reply = data => callback(null, { status: 200, headers: { 'content-type': 'application/json' } }, JSON.stringify(data));
    if (request.hostname === 'passport.bilibili.com') {
      reply({ code: 0, data: { url: 'https://example.invalid/qr', qrcode_key: 'testkey' } });
      return;
    }
    if (request.hostname.includes('bilibili.com')) {
      // 慢源模拟：永不回调，靠 Loon 单源软截止放弃等待
      return;
    }
    if (request.origin !== 'https://loon.test') {
      callback(new Error(`unexpected upstream: ${options.url}`));
      return;
    }
    if (request.pathname === '/api/v2/search/anime') {
      reply({ animes: [{
        animeId: 9001,
        bangumiId: '9001',
        animeTitle: '插件构建测试',
        startDate: '2026-01-01',
        type: 'tvseries',
        typeDescription: 'TV',
      }] });
    } else if (request.pathname === '/api/v2/bangumi/9001') {
      reply({ bangumi: { episodes: [{
        episodeId: 900101,
        episodeTitle: '第1集',
        episodeNumber: '1',
      }] } });
    } else if (request.pathname === '/api/v2/comment/900101') {
      reply({ comments: COMMENTS });
    } else {
      callback(new Error(`unexpected upstream path: ${request.pathname}`));
    }
  };
  return { get: handler, post: handler, put: handler, patch: handler, delete: handler };
}

// 每次调用一个全新 vm context（模拟 Loon 脚本冷启动），
// persistentStore 的 Map 可跨调用共享以验证落盘。
async function runBundle(bundle, { request = null, argument = {}, store = new Map(), requests = [], urls = [], timerScale = 1 } = {}) {
  let doneArg;
  let doneCount = 0;
  const context = vm.createContext({
    // 真机探针证实 Loon 宿主自带这些原生全局，vm 需注入以模拟宿主
    URL, URLSearchParams, TextEncoder, TextDecoder, Headers, Response, Request,
    AbortController, AbortSignal, Blob, File, FormData, Buffer, btoa, atob,
    structuredClone, queueMicrotask, crypto: globalThis.crypto,
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    // timerScale>1 时宿主计时器加速，固定预算的软截止可在测试里快速触发
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.max(0, (ms || 0) / timerScale), ...args),
    clearTimeout,
    $argument: {
      token: 'testtoken',
      adminToken: 'admintoken',
      sources: 'custom',
      CUSTOM_SOURCE_API_URL: 'https://loon.test',
      ...argument,
    },
    $persistentStore: {
      read: key => (store.has(key) ? store.get(key) : null),
      write: (value, key) => {
        if (value === undefined) store.delete(key);
        else store.set(key, value);
        return true;
      },
    },
    // 模拟宿主自带原生 fetch 但调用即失败（真机 Load failed）：垫片必须覆盖它
    fetch: () => Promise.reject(new Error('Load failed')),
    $httpClient: makeHttpClient(requests, urls),
    $done: arg => { doneCount++; doneArg = arg; },
    ...(request ? { $request: request } : {}),
  });
  new vm.Script(bundle, { filename: 'danmu-loon.js' }).runInContext(context, { timeout: 10000 });
  const deadline = Date.now() + 15000;
  while (doneCount === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.strictEqual(doneCount, 1, '$done 应恰好调用一次');
  return doneArg;
}

const get = url => ({ url, method: 'GET', headers: {} });

test('Loon bundle: ping, token, UI and search-to-comment flow', async () => {
  build();
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];

  const ping = await runBundle(bundle, { request: get('http://danmu.loon/ping'), store, requests });
  assert.strictEqual(ping.response.status, 200);
  assert.strictEqual(JSON.parse(ping.response.body).platform, 'loon');

  const wrongToken = await runBundle(bundle, {
    request: get('http://danmu.loon/wrongtoken/api/v2/search/anime?keyword=x'),
    store, requests,
  });
  assert.strictEqual(wrongToken.response.status, 401);

  const ui = await runBundle(bundle, { request: get('http://danmu.loon/admintoken/admin'), store, requests });
  assert.strictEqual(ui.response.status, 200);
  assert.match(ui.response.body, /<html/i);
  // loon 为本地持久化平台：UI 配置检查应与 node 同等放行，
  // 不得要求 DEPLOY_PLATFROM_PROJECT/TOKEN；本地弹幕不得误判云端
  assert.match(ui.response.body, /\['node', 'loon'\]\.includes\(deployPlatform\.toLowerCase\(\)\)/);
  assert.match(ui.response.body, /localDanmuIsCloud = false/);

  const urls = [];
  const search = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
    store, requests, urls,
  });
  // 上游 URL 的已编码关键词不得被二次编码（%E6 -> %25E6 会让上游收到乱码）
  assert.ok(urls.some(url => url.includes(encodeURIComponent('插件构建测试'))), urls.join(' '));
  assert.ok(!urls.some(url => url.includes('%25E6')), urls.join(' '));
  assert.strictEqual(search.response.status, 200, search.response.body);
  const searchData = JSON.parse(search.response.body);
  assert.strictEqual(searchData.success, true);
  assert.ok(searchData.animes.length >= 1);
  const animeId = searchData.animes[0].animeId;

  const bangumi = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/bangumi/${animeId}`),
    store, requests,
  });
  assert.strictEqual(bangumi.response.status, 200, bangumi.response.body);
  const episodeId = JSON.parse(bangumi.response.body).bangumi.episodes[0].episodeId;

  const comment = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}`),
    store, requests, argument: { COMMENT_CACHE_MIN_COUNT: "0" },
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body);
  const commentData = JSON.parse(comment.response.body);
  assert.strictEqual(commentData.comments[0].m, COMMENTS[0].m);

  const xml = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}?format=xml`),
    store, requests, argument: { COMMENT_CACHE_MIN_COUNT: "0" },
  });
  assert.strictEqual(xml.response.status, 200, xml.response.body);
  assert.match(xml.response.body, /<d p=/);

  const ass = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}?format=ass`),
    store, requests, argument: { COMMENT_CACHE_MIN_COUNT: "0" },
  });
  assert.strictEqual(ass.response.status, 200, ass.response.body);
  assert.match(ass.response.body, /\[Script Info\]/);

  // 每次 runBundle 都是冷启动；同一视频与格式应复用 Lite L2。
  const xmlAgain = await runBundle(bundle, {
    request: get('http://danmu.loon/testtoken/api/v2/comment/' + episodeId + '?format=xml'),
    store, requests, argument: { COMMENT_CACHE_MIN_COUNT: '0' },
  });
  assert.equal(xmlAgain.response.body, xml.response.body);
  assert.equal(requests.filter(path => path === '/api/v2/comment/900101').length, 1);
  const l2 = [...store.entries()].filter(([key]) => key.startsWith('danmu-loon:eph:comment-cache:'))
    .map(([, value]) => JSON.parse(value));
  const raw = l2.find(value => value.v === 2 && typeof value.bundle === 'string');
  assert.equal(raw?.tier, 'lite');
  assert.ok(raw?.revision);
  assert.ok(l2.some(value => value.converted && value.tier === 'lite' && value.revision === raw.revision));

  const binary = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}?format=bili.pb`),
    store, requests,
  });
  assert.notStrictEqual(binary.response.status, 200, '二进制格式应明确报错而非回退 JSON');
  assert.match(binary.response.body, /二进制|Loon/);

  const qr = await runBundle(bundle, {
    request: {
      url: 'http://danmu.loon/admintoken/api/cookie/qr/generate',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
    store, requests,
  });
  assert.strictEqual(qr.response.status, 200, qr.response.body);
  assert.strictEqual(JSON.parse(qr.response.body).success, true, '扫码生成应走 $httpClient 桥而非宿主原生 fetch');

  assert.ok(requests.includes('/api/v2/search/anime'));
  assert.ok(requests.includes('/api/v2/comment/900101'));
});

test('Loon bundle: slow source soft deadline and hot search cache', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];
  const argument = { sources: 'custom,bilibili' };
  const url = `http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`;

  const startedAt = Date.now();
  const search = await runBundle(bundle, { request: get(url), store, requests, argument, timerScale: 10 });
  const coldMs = Date.now() - startedAt;
  assert.strictEqual(search.response.status, 200, search.response.body);
  assert.ok(JSON.parse(search.response.body).animes.length >= 1, '快源结果应保留');
  assert.ok(coldMs < 4000, `慢源不应拖过预算（计时缩放 10 倍），实际 ${coldMs}ms`);

  const debug = await runBundle(bundle, {
    request: get('http://danmu.loon/testtoken/api/debug/loon-http-log'),
    store, requests, argument,
  });
  assert.strictEqual(debug.response.status, 200, debug.response.body);
  const diagnostics = JSON.parse(debug.response.body).previous;
  assert.ok(
    diagnostics.sources.some(item => item.source === 'bilibili' && item.stage === 'search' && item.timedOut && item.capMs === 8000),
    '诊断应记录 bilibili search 软截止且单源截止为固定 8000ms',
  );
  assert.strictEqual(diagnostics.budget?.budgetMs, 15000, 'search 总预算应为固定 15000ms');

  const upstreamSearches = requests.filter(path => path === '/api/v2/search/anime').length;
  const hotStartedAt = Date.now();
  const hot = await runBundle(bundle, { request: get(url), store, requests, argument });
  assert.strictEqual(hot.response.status, 200, hot.response.body);
  assert.ok(JSON.parse(hot.response.body).animes.length >= 1);
  assert.ok(Date.now() - hotStartedAt < 3000, '热搜应走跨调用 searchCache');
  assert.strictEqual(
    requests.filter(path => path === '/api/v2/search/anime').length,
    upstreamSearches,
    '热搜不应再打上游 search',
  );
});

test('Loon bundle: search cache is scoped to source set, fresh-install defaults match Docker', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];
  const keyword = encodeURIComponent('插件构建测试');
  const base = `http://danmu.loon/testtoken/api/v2/search/anime?keyword=${keyword}`;
  const argument = {};

  const first = await runBundle(bundle, { request: get(base), store, requests, argument });
  assert.strictEqual(first.response.status, 200, first.response.body);
  const upstreamAfterFirst = requests.filter(path => path === '/api/v2/search/anime').length;
  assert.ok(upstreamAfterFirst >= 1);

  // 同源集合热搜走缓存
  const hot = await runBundle(bundle, { request: get(base), store, requests, argument });
  assert.strictEqual(hot.response.status, 200, hot.response.body);
  assert.strictEqual(requests.filter(path => path === '/api/v2/search/anime').length, upstreamAfterFirst);

  // 换源集合（loon_sources 隔离）不得命中旧源集合的缓存冒充结果，必须重新上游搜索
  const isolated = await runBundle(bundle, {
    request: get(`${base}&loon_sources=custom,bilibili,custom`),
    store, requests, argument, timerScale: 10,
  });
  assert.strictEqual(isolated.response.status, 200, isolated.response.body);
  assert.ok(
    requests.filter(path => path === '/api/v2/search/anime').length > upstreamAfterFirst,
    '源集合变化后应重新搜索而非命中旧缓存',
  );

  // 初装默认与 Docker 一致：sources 留空且无 UI 覆盖时用服务端默认 4 源，
  // 搜索/弹幕缓存 3 分钟、VOD 超时 10000（envs.js 代码默认值，不注入覆盖）
  const unwrap = value => (value && typeof value === 'object' && 'value' in value ? value.value : value);
  const freshStore = new Map();
  const config = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: freshStore,
    argument: { sources: '' },
  });
  assert.strictEqual(config.response.status, 200, config.response.body);
  const freshEnvs = JSON.parse(config.response.body).envs;
  assert.deepStrictEqual(unwrap(freshEnvs.SOURCE_ORDER), ['douban', '360', 'renren', 'hanjutv'],
    `留空应为 Docker 默认 4 源，实际 ${JSON.stringify(freshEnvs.SOURCE_ORDER)}`);
  assert.strictEqual(Number(unwrap(freshEnvs.SEARCH_CACHE_MINUTES)), 3);
  assert.strictEqual(Number(unwrap(freshEnvs.COMMENT_CACHE_MINUTES)), 3);
  assert.strictEqual(Number(unwrap(freshEnvs.VOD_REQUEST_TIMEOUT)), 10000);
  assert.ok(!Object.keys(freshEnvs).some(key => key.startsWith('LOON_')),
    '软截止预算已写死，配置里不应再有 LOON_* 预算项');

  // 已保存配置仍优先于默认：插件参数 sources 覆盖默认源集合
  const paramConfig = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: new Map(),
    argument: { sources: 'iqiyi,tencent' },
  });
  assert.deepStrictEqual(unwrap(JSON.parse(paramConfig.response.body).envs.SOURCE_ORDER), ['iqiyi', 'tencent']);

  // 管理 UI 保存的 env 覆盖优先于默认与插件参数
  const setCache = await runBundle(bundle, {
    request: {
      url: 'http://danmu.loon/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'SEARCH_CACHE_MINUTES', value: '45' }),
    },
    store: freshStore,
    argument: { sources: '', SEARCH_CACHE_MINUTES: '30' },
  });
  assert.strictEqual(setCache.response.status, 200, setCache.response.body);
  const savedConfig = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: freshStore,
    argument: { sources: '', SEARCH_CACHE_MINUTES: '30' },
  });
  assert.strictEqual(Number(unwrap(JSON.parse(savedConfig.response.body).envs.SEARCH_CACHE_MINUTES)), 45,
    '已保存 env 覆盖应优先于 Docker 默认');
});

test('Loon bundle: env override persists across invocations, cron completes', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();

  const setEnv = await runBundle(bundle, {
    request: {
      url: 'http://danmu.loon/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'DANMU_OFFSET', value: '3' }),
    },
    store,
  });
  assert.strictEqual(setEnv.response.status, 200, setEnv.response.body);
  assert.ok([...store.keys()].some(key => key.includes('env')), 'env 覆盖应落 persistentStore');

  const config = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store,
  });
  assert.strictEqual(config.response.status, 200, config.response.body);
  const configData = JSON.parse(config.response.body);
  assert.strictEqual(configData.envs.deployPlatform, 'loon');
  assert.strictEqual(String(configData.originalEnvVars.DANMU_OFFSET), '3', 'env 编辑应读回');

  const deploy = await runBundle(bundle, {
    request: { url: 'http://danmu.loon/admintoken/api/deploy', method: 'POST', headers: {}, body: '{}' },
    store,
  });
  assert.strictEqual(deploy.response.status, 200, deploy.response.body);
  assert.match(deploy.response.body, /no redeployment needed/);

  const cron = await runBundle(bundle, { store });
  assert.strictEqual(Object.keys(cron).length, 0);
});

test('Loon bundle: --no-ui build serves explicit stub and API still works', async () => {
  build(['--no-ui']);
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();

  const ui = await runBundle(bundle, { request: get('http://danmu.loon/admintoken/admin'), store });
  assert.strictEqual(ui.response.status, 200);
  assert.match(ui.response.body, /--no-ui/);

  const ping = await runBundle(bundle, { request: get('http://danmu.loon/ping'), store });
  assert.strictEqual(ping.response.status, 200);

  // 还原默认（带 UI）产物供装机
  build();
});
