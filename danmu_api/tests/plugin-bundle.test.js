// 插件产物（Loon / Shadowrocket / Quantumult X 共用 plugin/ 适配层）：
// Node vm mock 宿主（Loon/Shadowrocket: $httpClient/$persistentStore/
// $argument；QX: $task.fetch/$prefs/$environment）跑三平台 bundle，
// 验证 ping、token、管理 UI、search→comment 链路（含 XML/ASS/二进制格式）、
// env 持久化、cron、--no-ui、descriptor/参数/缺失全局冷路径。
import test from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const repoRoot = new URL('../../', import.meta.url);

function build(args = [], script = 'build-loon-plugin.js') {
  execFileSync(process.execPath, [script, ...args], {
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
async function runBundle(bundle, { request = null, argument = {}, argumentRaw = null, store = new Map(), requests = [], urls = [], timerScale = 1, omitGlobals = false, logs = null, filename = 'danmu-plugin.js', httpClient = null } = {}) {
  let doneArg;
  let doneCount = 0;
  const context = vm.createContext({
    // Loon 宿主自带这些原生全局；omitGlobals 时不注入，验证 Shadowrocket
    // JSC 条件 polyfill 的冷路径（未缓存 search/comment）
    ...(omitGlobals ? {} : {
      URL, URLSearchParams, TextEncoder, TextDecoder, Headers, Response, Request,
      AbortController, AbortSignal, Blob, File, FormData, Buffer, btoa, atob,
      structuredClone, queueMicrotask, crypto: globalThis.crypto,
    }),
    console: {
      log: (...args) => { if (logs) logs.push(args.join(' ')); },
      info() {}, warn() {}, error() {}, debug() {},
    },
    // timerScale>1 时宿主计时器加速，固定预算的软截止可在测试里快速触发
    setTimeout: (fn, ms, ...args) => setTimeout(fn, Math.max(0, (ms || 0) / timerScale), ...args),
    clearTimeout,
    $argument: argumentRaw ?? {
      token: 'testtoken',
      adminToken: 'admintoken',
      SOURCE_ORDER: 'custom',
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
    $httpClient: httpClient || makeHttpClient(requests, urls),
    $done: arg => { doneCount++; doneArg = arg; },
    ...(request ? { $request: request } : {}),
  });
  new vm.Script(bundle, { filename }).runInContext(context, { timeout: 10000 });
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
  // 构建标记双平台统一自动生成（版本号+短SHA，本地 dev）：壳子 script
  // 引用带 ?v= 强制拉新版，bundle 内 checkpoint 标记同口径
  const loonDescriptor = await fs.readFile(new URL('../../dist/danmu-loon.plugin', import.meta.url), 'utf8');
  assert.match(loonDescriptor, /script\("danmu-loon\.js\?v=\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})"/);
  assert.ok(!loonDescriptor.includes('sources'), 'Loon descriptor 不得再有 sources 参数');
  assert.match(bundle, /\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})/);
  const store = new Map();
  const requests = [];

  const ping = await runBundle(bundle, { request: get('http://danmu.loon/ping'), store, requests });
  assert.strictEqual(ping.response.status, 200);
  const loonPing = JSON.parse(ping.response.body);
  assert.strictEqual(loonPing.platform, 'loon');
  // Loon ping 保持原形状：无 Shadowrocket 的 build 字段、无 lastRun
  assert.ok(!('build' in loonPing) && !('lastRun' in loonPing), ping.response.body);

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
  assert.match(ui.response.body, /\['node', 'loon', 'shadowrocket', 'quantumultx'\]\.includes\(deployPlatform\.toLowerCase\(\)\)/);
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
  assert.ok(!Object.keys(search.response.headers).some(key => key.toLowerCase() === 'content-length'),
    '响应头不得残留 content-length（大小写不敏感删除）');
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
    store, requests,
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body);
  const commentData = JSON.parse(comment.response.body);
  assert.strictEqual(commentData.comments[0].m, COMMENTS[0].m);

  const xml = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}?format=xml`),
    store, requests,
  });
  assert.strictEqual(xml.response.status, 200, xml.response.body);
  assert.match(xml.response.body, /<d p=/);

  const ass = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}?format=ass`),
    store, requests,
  });
  assert.strictEqual(ass.response.status, 200, ass.response.body);
  assert.match(ass.response.body, /\[Script Info\]/);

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
  assert.ok(![...store.keys()].some(key => key.endsWith(':lastRun')), [...store.keys()].join(','));
});

test('Loon bundle: slow source soft deadline and hot search cache', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];
  const argument = { SOURCE_ORDER: 'custom,bilibili' };
  const url = `http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`;

  const startedAt = Date.now();
  const search = await runBundle(bundle, { request: get(url), store, requests, argument, timerScale: 10 });
  const coldMs = Date.now() - startedAt;
  assert.strictEqual(search.response.status, 200, search.response.body);
  assert.ok(JSON.parse(search.response.body).animes.length >= 1, '快源结果应保留');
  assert.ok(coldMs < 4000, `慢源不应拖过预算（计时缩放 10 倍），实际 ${coldMs}ms`);

  // debug 诊断端点已删除：请求应回 404，且不落诊断存储键
  for (const debugPath of ['plugin-http-log', 'loon-http-log']) {
    const debug = await runBundle(bundle, {
      request: get(`http://danmu.loon/testtoken/api/debug/${debugPath}`),
      store, requests, argument,
    });
    assert.strictEqual(debug.response.status, 404, `${debugPath} 应已删除: ${debug.response.body}`);
  }
  assert.ok(![...store.keys()].some(key => key.includes('http-log')), [...store.keys()].join(','));
  assert.ok(!bundle.includes('persistHttpDiagnostics'), '产物不应残留诊断落盘');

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

  // 单源覆盖请求不得落盘 searchCache：指纹仍是正常源集合，
  // 下次正常请求热缓存不被清掉
  const searchCacheRaw = store.get('danmu-loon:snap:searchCache');
  assert.strictEqual(typeof searchCacheRaw, 'string');
  assert.strictEqual(searchCacheRaw, JSON.stringify(JSON.parse(searchCacheRaw)),
    '快照落盘应为规范 JSON 字符串');
  assert.notStrictEqual(JSON.parse(searchCacheRaw).sourceOrder, 'custom,bilibili',
    '单源覆盖不得污染搜索缓存指纹');
  const upstreamAfterIsolated = requests.filter(path => path === '/api/v2/search/anime').length;
  const hotAfterIsolated = await runBundle(bundle, { request: get(base), store, requests, argument });
  assert.strictEqual(hotAfterIsolated.response.status, 200, hotAfterIsolated.response.body);
  assert.strictEqual(
    requests.filter(path => path === '/api/v2/search/anime').length,
    upstreamAfterIsolated,
    '单源排查后正常请求应仍命中热缓存',
  );

  // 初装默认与 Docker 一致：无 UI 覆盖时用服务端默认 4 源，
  // 搜索/弹幕缓存 3 分钟、VOD 超时 10000（envs.js 代码默认值，不注入覆盖）
  const unwrap = value => (value && typeof value === 'object' && 'value' in value ? value.value : value);
  const freshStore = new Map();
  const config = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: freshStore,
    argument: { SOURCE_ORDER: '', sources: 'custom' },
  });
  assert.strictEqual(config.response.status, 200, config.response.body);
  const freshEnvs = JSON.parse(config.response.body).envs;
  assert.deepStrictEqual(unwrap(freshEnvs.SOURCE_ORDER), ['douban', '360', 'renren', 'hanjutv'],
    `无 UI 覆盖应为 Docker 默认 4 源（旧 sources 参数残留忽略），实际 ${JSON.stringify(freshEnvs.SOURCE_ORDER)}`);
  assert.strictEqual(Number(unwrap(freshEnvs.SEARCH_CACHE_MINUTES)), 3);
  assert.strictEqual(Number(unwrap(freshEnvs.COMMENT_CACHE_MINUTES)), 3);
  assert.strictEqual(Number(unwrap(freshEnvs.VOD_REQUEST_TIMEOUT)), 10000);
  assert.ok(!Object.keys(freshEnvs).some(key => key.startsWith('LOON_')),
    '软截止预算已写死，配置里不应再有 LOON_* 预算项');

  // 启用源走管理 UI 保存的 env 覆盖；旧插件参数 sources 残留被忽略
  const uiStore = new Map([['danmu-loon:env-overrides', JSON.stringify({ SOURCE_ORDER: 'iqiyi,tencent' })]]);
  const paramConfig = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: uiStore,
    argument: { SOURCE_ORDER: '', sources: 'custom' },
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
    argument: { SOURCE_ORDER: '', SEARCH_CACHE_MINUTES: '30' },
  });
  assert.strictEqual(setCache.response.status, 200, setCache.response.body);
  const savedConfig = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'),
    store: freshStore,
    argument: { SOURCE_ORDER: '', SEARCH_CACHE_MINUTES: '30' },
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

  // cron 无到期收藏：跳过全量快照落盘，存储逐键不变
  const storeBeforeCron = new Map(store);
  const cron = await runBundle(bundle, { store });
  assert.strictEqual(Object.keys(cron).length, 0);
  assert.deepStrictEqual(store, storeBeforeCron, 'cron 无到期不应写快照键');

  // cron 有到期收藏：照常刷新并落盘
  const dueStore = new Map(store);
  dueStore.set('danmu-loon:snap:favoritesCache', JSON.stringify({
    '插件构建测试': {
      results: [], details: [], timestamp: Date.now(),
      refreshSchedule: {
        frequency: 'daily', time: '09:00', nextRunAt: Date.now() - 1000,
        retryAt: null, lastRunAt: null, lastStatus: '', lastError: '',
      },
    },
  }));
  const dueCron = await runBundle(bundle, { store: dueStore, requests: [] });
  assert.strictEqual(Object.keys(dueCron).length, 0);
  const favoritesAfter = JSON.parse(dueStore.get('danmu-loon:snap:favoritesCache'));
  assert.ok(favoritesAfter['插件构建测试'].refreshSchedule.lastRunAt > 0,
    'cron 有到期应刷新并落盘 lastRunAt');
});

test('Loon bundle: dirty-tracked snapshot save skips unchanged keys', async () => {
  build();
  const bundle = await fs.readFile(new URL('../../dist/danmu-loon.js', import.meta.url), 'utf8');
  class TrackingMap extends Map {
    constructor() { super(); this.writes = []; }
    set(key, value) { this.writes.push(key); return super.set(key, value); }
  }
  const store = new TrackingMap();
  const snapWrites = () => store.writes
    .filter(key => key.includes(':snap:'))
    .map(key => key.slice(key.indexOf(':snap:') + 6));

  // 首轮 search→bangumi→comment 建齐快照（首次运行无基线、全量落）
  const search = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
    store,
  });
  const animeId = JSON.parse(search.response.body).animes[0].animeId;
  const bangumi = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/bangumi/${animeId}`), store,
  });
  const episodeId = JSON.parse(bangumi.response.body).bangumi.episodes[0].episodeId;
  await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}`), store,
  });
  for (const key of ['animes', 'episodeIds', 'searchCache', 'favoritesCache']) {
    assert.ok(store.has(`danmu-loon:snap:${key}`), `首轮应落 ${key} 快照`);
  }

  // 同集 comment 再拉：animes/episodeIds/searchCache/favorites/lastSelect
  // 未变更应跳过 stringify 与写入，只落每请求必变的记录类键
  store.writes.length = 0;
  const logs = [];
  const comment = await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/comment/${episodeId}`), store, logs,
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body);
  const written = snapWrites();
  // lastSelectMap 由业务中途显式单键保存（强制落），不在尾部跳过断言内
  for (const key of ['animes', 'episodeIds', 'searchCache', 'favoritesCache']) {
    assert.ok(!written.includes(key), `未变更键 ${key} 不应重落，实际写入: ${written.join(',')}`);
  }
  assert.ok(written.includes('reqRecords'), `请求记录应落盘，实际写入: ${written.join(',')}`);
  const doneLine = logs.find(line => line.includes('checkpoint done'));
  const savedMatch = /saved=true\((\d+)\/10\)/.exec(doneLine || '');
  assert.ok(savedMatch && Number(savedMatch[1]) < 10, `checkpoint 应带落盘键数且 <10: ${doneLine}`);

  // 新关键词搜索：searchCache 变脏应落，favorites 仍跳过
  store.writes.length = 0;
  await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('另一部剧')}`),
    store,
  });
  assert.ok(snapWrites().includes('searchCache'), '新搜索应落 searchCache');
  assert.ok(!snapWrites().includes('favoritesCache'), '搜索不应重落 favoritesCache');

  // 单源排查：searchCache 落盘抑制不被脏标记绕过，热缓存不被污染
  store.writes.length = 0;
  await runBundle(bundle, {
    request: get(`http://danmu.loon/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('单源排查')}&plugin_sources=custom`),
    store,
  });
  assert.ok(!snapWrites().includes('searchCache'), '单源排查不应落 searchCache');
  const cachedRaw = store.get('danmu-loon:snap:searchCache');
  assert.ok(!cachedRaw.includes('单源排查'), '单源结果不应进热缓存快照');

  // 改配置后跨调用恢复（env 覆盖独立键，不受脏标记影响）
  const setEnv = await runBundle(bundle, {
    request: {
      url: 'http://danmu.loon/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'DANMU_OFFSET', value: '5' }),
    },
    store,
  });
  assert.strictEqual(setEnv.response.status, 200, setEnv.response.body);
  const config = await runBundle(bundle, {
    request: get('http://danmu.loon/admintoken/api/config'), store,
  });
  assert.strictEqual(String(JSON.parse(config.response.body).originalEnvVars.DANMU_OFFSET), '5');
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

test('Shadowrocket bundle: descriptor, argument string and search-to-comment flow', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-shadowrocket.js'], 'build-shadowrocket-module.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  const descriptor = await fs.readFile(new URL('../../dist/danmu-shadowrocket.module', import.meta.url), 'utf8');

  // descriptor 解析断言：参数声明/占位、Host、MITM append、script-path 绝对
  // URL、argument 在脚本行末尾、pattern 只匹配假域名、cron 行完整
  assert.match(descriptor, /#!arguments=token:87654321,adminToken:\n/);
  assert.ok(!descriptor.includes('sources'), 'descriptor 不得再有 sources 参数');
  assert.ok(!descriptor.includes('danmuLimit'), 'descriptor 不得再有 danmuLimit 参数');
  assert.ok(!descriptor.includes('{{{engine}}}'), 'engine 应写死 webview、无占位');
  assert.match(descriptor, /\[Host\]\ndanmu\.shadowrocket = 127\.0\.0\.1/);
  assert.match(descriptor, /\[MITM\]\nhostname = %APPEND% danmu\.shadowrocket/);
  const scriptLines = descriptor.split('\n').filter(line => line.startsWith('danmu_api'));
  assert.strictEqual(scriptLines.length, 2);
  for (const line of scriptLines) {
    assert.match(line, /script-path=https:\/\/gist\.example\.invalid\/raw\/danmu-shadowrocket\.js\?v=\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7}),/);
    assert.ok(line.trimEnd().endsWith('}"'), `argument 应在脚本行末尾: ${line}`);
    assert.match(line, /engine=webview,/);
    assert.match(line, /\{\{\{token\}\}\}/);
  }
  assert.match(scriptLines[0], /type=http-request,pattern=\^http:\/\/danmu\\\.shadowrocket\//);
  assert.match(scriptLines[0], /requires-body=true/);
  assert.match(scriptLines[0], /timeout=60/);
  assert.match(scriptLines[1], /type=cron,cronexp=0 \*\/6 \* \* \*,wake-system=1,timeout=120/);
  // 模拟宿主参数替换后 argument 应是可解析 JSON，只剩 token/adminToken 两字段
  const argumentText = scriptLines[0].slice(scriptLines[0].indexOf('argument="') + 'argument="'.length, -1)
    .replaceAll('{{{token}}}', 'testtoken')
    .replaceAll('{{{adminToken}}}', 'admintoken');
  assert.deepStrictEqual(JSON.parse(argumentText), {
    token: 'testtoken', adminToken: 'admintoken',
  });

  const store = new Map();
  const requests = [];
  const logs = [];
  // $argument 为 JSON 字符串（Shadowrocket 形状）；旧 sources 参数残留忽略，
  // 源集合走 env 覆盖口径的 SOURCE_ORDER
  const argumentRaw = JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken', sources: 'bilibili', SOURCE_ORDER: 'custom',
    CUSTOM_SOURCE_API_URL: 'https://loon.test',
  });
  const run = options => runBundle(bundle, {
    store, requests, logs, argumentRaw, filename: 'danmu-shadowrocket.js', ...options,
  });

  const ping = await run({ request: get('http://danmu.shadowrocket/ping') });
  assert.strictEqual(ping.response.status, 200);
  const pingData = JSON.parse(ping.response.body);
  assert.strictEqual(pingData.platform, 'shadowrocket');
  assert.ok(pingData.version);
  assert.match(pingData.build, /^\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})$/, '构建标记应为版本号+短SHA（本地 dev）');
  assert.ok(!('lastRun' in pingData), 'ping 不得再带 lastRun 诊断字段');
  assert.ok(!/lastRun(?!At)|comment-segments/.test(bundle), '发布产物不得残留 lastRun 诊断代码');

  const wrongToken = await run({
    request: get('http://danmu.shadowrocket/wrongtoken/api/v2/search/anime?keyword=x'),
  });
  assert.strictEqual(wrongToken.response.status, 401);

  const ui = await run({ request: get('http://danmu.shadowrocket/admintoken/admin') });
  assert.strictEqual(ui.response.status, 200);
  assert.match(ui.response.body, /<html/i);
  assert.match(ui.response.body, /localDanmuIsCloud = false/);

  const search = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
  });
  assert.strictEqual(search.response.status, 200, search.response.body);
  const animeId = JSON.parse(search.response.body).animes[0].animeId;

  const bangumi = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/bangumi/${animeId}`),
  });
  assert.strictEqual(bangumi.response.status, 200, bangumi.response.body);
  const episodeId = JSON.parse(bangumi.response.body).bangumi.episodes[0].episodeId;

  for (const [format, pattern] of [['json', /插件构建回归测试/], ['xml', /<d p=/], ['ass', /\[Script Info\]/]]) {
    const comment = await run({
      request: get(`http://danmu.shadowrocket/testtoken/api/v2/comment/${episodeId}?format=${format}`),
    });
    assert.strictEqual(comment.response.status, 200, comment.response.body);
    assert.match(comment.response.body, pattern);
  }
  const binary = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/comment/${episodeId}?format=bili.pb`),
  });
  assert.notStrictEqual(binary.response.status, 200);
  assert.match(binary.response.body, /二进制|Shadowrocket/);

  // 存储前缀与日志检查点（不含 token）
  assert.ok([...store.keys()].length > 0);
  assert.ok([...store.keys()].every(key => key.startsWith('danmu-shadowrocket:')),
    [...store.keys()].join(','));
  assert.ok(logs.some(line => line.includes('[danmu-shadowrocket] checkpoint start')
    && /build=\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})/.test(line)), logs.join('\n'));
  assert.ok(logs.some(line => line.includes('checkpoint done') && line.includes('status=200') && !line.includes('count=')), logs.join('\n'));
  assert.ok(!logs.join('\n').includes('testtoken'), '日志不得含 token');

  const pingAfter = await run({ request: get('http://danmu.shadowrocket/ping') });
  assert.ok(!('lastRun' in JSON.parse(pingAfter.response.body)), 'ping 不得再带 lastRun');
  assert.ok(![...store.keys()].some(key => key.endsWith(':lastRun')), [...store.keys()].join(','));

  const cron = await run({});
  assert.strictEqual(Object.keys(cron).length, 0);
});

test('Shadowrocket bundle: no danmuLimit/engine params, DANMU_LIMIT default 0, saved override, Docker defaults', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  const unwrap = value => (value && typeof value === 'object' && 'value' in value ? value.value : value);
  const argumentFor = extra => JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken',
    CUSTOM_SOURCE_API_URL: 'https://loon.test', ...extra,
  });

  // 无 UI 覆盖 = Docker 默认 4 源；DANMU_LIMIT 不由插件注入、默认 0 不限；
  // 旧模块残留的 danmuLimit/engine/sources 参数传入应被忽略、不报错
  const freshStore = new Map();
  const config = await runBundle(bundle, {
    request: get('http://danmu.shadowrocket/admintoken/api/config'),
    store: freshStore, argumentRaw: argumentFor({ danmuLimit: '3', engine: 'jsc', sources: 'custom' }),
    filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(config.response.status, 200, config.response.body);
  const envs = JSON.parse(config.response.body).envs;
  assert.deepStrictEqual(unwrap(envs.SOURCE_ORDER), ['douban', '360', 'renren', 'hanjutv']);
  assert.strictEqual(Number(unwrap(envs.DANMU_LIMIT)), 0,
    '旧 danmuLimit 参数应被忽略，DANMU_LIMIT 默认 0 不限');
  assert.strictEqual(JSON.parse(config.response.body).envs.deployPlatform, 'shadowrocket');

  // 管理 UI 保存 DANMU_LIMIT=5 后生效（bodyBytes 形状），旧参数仍被忽略
  const setLimit = await runBundle(bundle, {
    request: {
      url: 'http://danmu.shadowrocket/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      bodyBytes: new TextEncoder().encode(JSON.stringify({ key: 'DANMU_LIMIT', value: '5' })),
    },
    store: freshStore, argumentRaw: argumentFor({ danmuLimit: '3', engine: 'jsc' }),
    filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(setLimit.response.status, 200, setLimit.response.body);
  const savedConfig = await runBundle(bundle, {
    request: get('http://danmu.shadowrocket/admintoken/api/config'),
    store: freshStore, argumentRaw: argumentFor({ danmuLimit: '3', engine: 'jsc' }),
    filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(Number(unwrap(JSON.parse(savedConfig.response.body).envs.DANMU_LIMIT)), 5,
    '管理 UI 已保存 DANMU_LIMIT 应生效');

  // 无任何上限配置时默认不限
  const unlimited = await runBundle(bundle, {
    request: get('http://danmu.shadowrocket/admintoken/api/config'),
    store: new Map(), argumentRaw: argumentFor({}),
    filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(Number(unwrap(JSON.parse(unlimited.response.body).envs.DANMU_LIMIT)), 0);
});

test('Shadowrocket bundle: missing host globals cold path via JSC polyfill', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];
  const argumentRaw = JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken', sources: 'bilibili', SOURCE_ORDER: 'custom',
    CUSTOM_SOURCE_API_URL: 'https://loon.test',
  });
  const run = options => runBundle(bundle, {
    store, requests, argumentRaw, omitGlobals: true,
    filename: 'danmu-shadowrocket.js', ...options,
  });

  const ping = await run({ request: get('http://danmu.shadowrocket/ping') });
  assert.strictEqual(JSON.parse(ping.response.body).platform, 'shadowrocket');

  // 冷路径：无缓存 search → bangumi → comment，全程靠 polyfill 全局
  const search = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
  });
  assert.strictEqual(search.response.status, 200, search.response.body);
  const animeId = JSON.parse(search.response.body).animes[0].animeId;
  const bangumi = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/bangumi/${animeId}`),
  });
  assert.strictEqual(bangumi.response.status, 200, bangumi.response.body);
  const episodeId = JSON.parse(bangumi.response.body).bangumi.episodes[0].episodeId;
  const comment = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/comment/${episodeId}`),
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body);
  assert.strictEqual(JSON.parse(comment.response.body).comments[0].m, COMMENTS[0].m);

  const ui = await run({ request: get('http://danmu.shadowrocket/admintoken/admin') });
  assert.strictEqual(ui.response.status, 200, ui.response.body.slice(0, 200));
});

test('Shadowrocket bundle: http-probe diagnostic endpoint removed', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-shadowrocket.js'], 'build-shadowrocket-module.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  assert.ok(!bundle.includes('http-probe'), '发布产物不得残留探针端点');
  const argumentRaw = JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken', sources: 'bilibili', SOURCE_ORDER: 'custom',
    CUSTOM_SOURCE_API_URL: 'https://loon.test',
  });
  const requests = [];
  const probe = await runBundle(bundle, {
    request: get('http://danmu.shadowrocket/testtoken/api/debug/http-probe?url=https%3A%2F%2Fexample.invalid%2F'),
    argumentRaw, requests, filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(probe.response.status, 404, probe.response.body);
  assert.match(probe.response.body, /Not found/);
  assert.strictEqual(requests.length, 0, '探针删除后不得再向任意 URL 发请求');
});

test('Shadowrocket bundle: http concurrency unlimited', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-shadowrocket.js'], 'build-shadowrocket-module.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  const store = new Map();
  const argumentRaw = JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken', sources: 'bilibili', SOURCE_ORDER: 'custom',
    CUSTOM_SOURCE_API_URL: 'https://loon.test',
  });
  const run = options => runBundle(bundle, {
    store, argumentRaw, filename: 'danmu-shadowrocket.js', ...options,
  });

  const ping = await run({ request: get('http://danmu.shadowrocket/ping') });
  assert.ok(!('lastRun' in JSON.parse(ping.response.body)), 'ping 不得再带 lastRun');

  const search = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
  });
  assert.strictEqual(search.response.status, 200, search.response.body);
  const animeId = JSON.parse(search.response.body).animes[0].animeId;
  const bangumi = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/bangumi/${animeId}`),
  });
  const episodeId = JSON.parse(bangumi.response.body).bangumi.episodes[0].episodeId;

  const comment = await run({
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/comment/${episodeId}`),
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body);
  assert.ok(![...store.keys()].some(key => key.endsWith(':lastRun')), [...store.keys()].join(','));

  // 并发不限流：与 Loon 一致，多源并行搜索时宿主同时在途的 $httpClient
  // 请求峰值可超过此前 32 的排队上限（腾讯分片同走此路径）
  let active = 0;
  let maxActive = 0;
  let totalCalls = 0;
  const slowClient = {};
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    slowClient[method] = (options, callback) => {
      totalCalls++;
      active++;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active--;
        callback(null, { status: 200, headers: { 'content-type': 'application/json' } }, '{}');
      }, 80);
    };
  }
  const manySources = 'tencent,iqiyi,youku,bilibili,imgo,migu,sohu,leshi,xigua,renren,hanjutv,bahamut,dandan,maiduidui,aiyifan,hongguo,animeko,lanerc,5dm,360';
  await runBundle(bundle, {
    request: get(`http://danmu.shadowrocket/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('并发上限测试')}`),
    store: new Map(),
    argumentRaw: JSON.stringify({
      token: 'testtoken', adminToken: 'admintoken', SOURCE_ORDER: `${manySources},${manySources}`,
    }),
    httpClient: slowClient,
    filename: 'danmu-shadowrocket.js',
  });
  assert.ok(totalCalls > 32, `应有超过 32 个上游请求，实际 ${totalCalls}`);
  assert.ok(maxActive > 32, `Shadowrocket 并发应不限流、峰值超过 32，实际峰值 ${maxActive}（总请求 ${totalCalls}）`);
});

test('Shadowrocket bundle: tencent streaming sample, no L2 comment cache persistence', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-shadowrocket.js'], 'build-shadowrocket-module.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-shadowrocket.js', import.meta.url), 'utf8');
  const store = new Map();
  // 种子：腾讯剧集映射（comment 按 episodeId 解析）+ 旧版遗留的 L2 弹幕缓存
  store.set('danmu-shadowrocket:snap:episodeIds', JSON.stringify([
    { id: 10129, url: 'https://v.qq.com/x/cover/abc123/vid123456.html', title: '【qq】 第1集' },
  ]));
  store.set('danmu-shadowrocket:snap:episodeNum', '10129');
  store.set('danmu-shadowrocket:eph:comment-cache:c:legacy', JSON.stringify({ v: 1, ts: Date.now(), comments: [{ p: '1,1,1', m: '旧缓存' }] }));
  store.set('danmu-shadowrocket:eph:comment-cache:f:legacy', JSON.stringify({ v: 1, ts: Date.now(), converted: { type: 'json', data: {} } }));
  store.set('danmu-shadowrocket:ephemeral-index', JSON.stringify({
    'comment-cache:c:legacy': { exp: Date.now() + 3600_000, size: 10, at: Date.now() },
    'comment-cache:f:legacy': { exp: Date.now() + 3600_000, size: 10, at: Date.now() },
  }));

  const segmentTotal = 12;
  const perSegment = 1000;
  const handler = (options, callback) => {
    const url = new URL(options.url);
    const reply = (data, type = 'application/json') => callback(
      null, { status: 200, headers: { 'content-type': type } },
      typeof data === 'string' ? data : JSON.stringify(data));
    if (url.hostname === 'v.qq.com') {
      reply('<html><head><title>测试剧_腾讯视频</title></head></html>', 'text/html');
    } else if (url.pathname.startsWith('/barrage/base/')) {
      const segmentIndex = {};
      for (let i = 0; i < segmentTotal; i++) {
        segmentIndex[i] = { segment_name: `t/v1/${i * 30000}/${(i + 1) * 30000}`, segment_start: i * 30000 };
      }
      reply({ segment_index: segmentIndex });
    } else if (url.pathname.startsWith('/barrage/segment/')) {
      const seg = Number(url.pathname.split('/').at(-2)) / 30000;
      reply({
        barrage_list: Array.from({ length: perSegment }, (_, i) => ({
          time_offset: seg * 30000 + i * 30,
          content: `弹幕${seg}-${i}`,
          content_style: '',
          up_count: 0,
        })),
      });
    } else {
      callback(new Error(`unexpected upstream: ${options.url}`));
    }
  };
  const httpClient = { get: handler, post: handler, put: handler, patch: handler, delete: handler };
  // 上限由管理 UI 已保存的 DANMU_LIMIT=3 提供（sr5 起无 danmuLimit 参数，
  // 默认 0 不采样；用户在 UI 设上限时边下边采样仍受益）
  store.set('danmu-shadowrocket:env-overrides', JSON.stringify({ DANMU_LIMIT: '3' }));
  const argumentRaw = JSON.stringify({
    token: 'testtoken', adminToken: 'admintoken', SOURCE_ORDER: 'tencent',
  });
  const comment = await runBundle(bundle, {
    request: get('http://danmu.shadowrocket/testtoken/api/v2/comment/10129'),
    store, argumentRaw, httpClient, filename: 'danmu-shadowrocket.js',
  });
  assert.strictEqual(comment.response.status, 200, comment.response.body.slice(0, 300));
  const comments = JSON.parse(comment.response.body).comments;
  assert.ok(comments.length > 0 && comments.length <= 3000,
    `边下边采样后最终应约上限 3000 条，实际 ${comments.length}`);

  assert.ok(![...store.keys()].some(key => key.endsWith(':lastRun')), [...store.keys()].join(','));

  // 快照不含 comment 缓存；旧 L2 遗留被清且本次不新写
  const keys = [...store.keys()];
  assert.ok(!keys.some(key => key.includes('snap:comment')), keys.join(','));
  assert.ok(!keys.some(key => key.includes('comment-cache:')),
    `Shadowrocket 不应持久化 L2 弹幕缓存: ${keys.join(',')}`);
});

// ---------- Quantumult X mock 宿主 ----------
// $task.fetch（Promise，statusCode/headers/body/bodyBytes，失败 reason.error）、
// $prefs、$environment.variables；故意不注入 $httpClient/$persistentStore/
// $argument，证明 QX 路径不依赖另两平台宿主 API。
function makeTaskFetch(requests, urls = [], seenOptions = []) {
  return options => {
    seenOptions.push(options);
    const request = new URL(options.url);
    requests.push(request.pathname);
    urls.push(options.url);
    const reply = data => {
      const body = JSON.stringify(data);
      return Promise.resolve({
        statusCode: 200,
        headers: { 'content-type': 'application/json' },
        body,
        bodyBytes: new TextEncoder().encode(body).buffer,
      });
    };
    if (request.hostname === 'passport.bilibili.com') {
      return reply({ code: 0, data: { url: 'https://example.invalid/qr', qrcode_key: 'testkey' } });
    }
    if (request.origin !== 'https://loon.test') {
      return Promise.reject({ error: `unexpected upstream: ${options.url}` });
    }
    if (request.pathname === '/api/v2/search/anime') {
      return reply({ animes: [{
        animeId: 9001, bangumiId: '9001', animeTitle: '插件构建测试',
        startDate: '2026-01-01', type: 'tvseries', typeDescription: 'TV',
      }] });
    }
    if (request.pathname === '/api/v2/bangumi/9001') {
      return reply({ bangumi: { episodes: [{
        episodeId: 900101, episodeTitle: '第1集', episodeNumber: '1',
      }] } });
    }
    if (request.pathname === '/api/v2/comment/900101') {
      return reply({ comments: COMMENTS });
    }
    return Promise.reject({ error: `unexpected upstream path: ${request.pathname}` });
  };
}

async function runBundleQx(bundle, { request = null, store = new Map(), requests = [], urls = [], seenOptions = [], omitGlobals = false, logs = null, variables = null, sourcePath = null, taskFetch = null, prefsFailKeys = null } = {}) {
  let doneArg;
  let doneCount = 0;
  const context = vm.createContext({
    ...(omitGlobals ? {} : {
      URL, URLSearchParams, TextEncoder, TextDecoder, Headers, Response, Request,
      AbortController, AbortSignal, Blob, File, FormData, Buffer, btoa, atob,
      structuredClone, queueMicrotask, crypto: globalThis.crypto,
    }),
    console: {
      log: (...args) => { if (logs) logs.push(args.join(' ')); },
      info() {}, warn() {}, error() {}, debug() {},
    },
    setTimeout, clearTimeout,
    $environment: {
      ...(variables !== null || !sourcePath ? { variables: variables ?? {
        token: 'testtoken', adminToken: 'admintoken',
        SOURCE_ORDER: 'custom', CUSTOM_SOURCE_API_URL: 'https://loon.test',
      } } : {}),
      ...(sourcePath ? { sourcePath } : {}),
    },
    $prefs: {
      valueForKey: key => (store.has(key) ? store.get(key) : null),
      setValueForKey: (value, key) => {
        if (prefsFailKeys?.some(suffix => key.endsWith(suffix))) return false;
        if (value === undefined) store.delete(key);
        else store.set(key, value);
        return true;
      },
      removeValueForKey: key => { store.delete(key); return true; },
    },
    $task: { fetch: taskFetch || makeTaskFetch(requests, urls, seenOptions) },
    $notify() {},
    fetch: () => Promise.reject(new Error('Load failed')),
    $done: arg => { doneCount++; doneArg = arg; },
    ...(request ? { $request: request } : {}),
  });
  new vm.Script(bundle, { filename: 'danmu-quantumultx.js' }).runInContext(context, { timeout: 10000 });
  const deadline = Date.now() + 15000;
  while (doneCount === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.strictEqual(doneCount, 1, '$done 应恰好调用一次');
  return doneArg;
}

test('Quantumult X bundle: descriptor, ping, token, UI and search-to-comment flow', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-quantumultx.js'], 'build-quantumultx.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');
  const descriptor = await fs.readFile(new URL('../../dist/danmu-quantumultx.conf', import.meta.url), 'utf8');

  // descriptor 断言：rewrite/task/filter/mitm 四段、script 绝对地址带
  // ?v= 与 #token/adminToken hash 参数、cron 6 小时、hostname danmu.qx
  assert.match(descriptor, /\[rewrite_local\]\n\^http:\/\/danmu\\\.qx\/ url script-analyze-echo-response https:\/\/gist\.example\.invalid\/raw\/danmu-quantumultx\.js\?v=\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})#token=87654321&adminToken=\n/);
  assert.match(descriptor, /\[task_local\]\n0 \*\/6 \* \* \* https:\/\/gist\.example\.invalid\/raw\/danmu-quantumultx\.js\?v=[^#\s]+#token=87654321&adminToken=, tag=danmu_api_cron, enabled=true/);
  assert.match(descriptor, /\[filter_local\]\nhost, danmu\.qx, direct/);
  assert.match(descriptor, /\[mitm\]\nhostname = danmu\.qx/);
  assert.ok(!/lastRun(?!At)|comment-segments/.test(bundle), '发布产物不得残留 lastRun 诊断代码');
  assert.ok(!descriptor.includes('danmuLimit') && !descriptor.includes('sources'),
    'descriptor 不得有 danmuLimit/sources 参数');

  const store = new Map();
  const requests = [];
  const logs = [];
  const seenOptions = [];
  const run = options => runBundleQx(bundle, { store, requests, logs, seenOptions, ...options });

  const ping = await run({ request: get('http://danmu.qx/ping') });
  assert.strictEqual(ping.status, 'HTTP/1.1 200 OK', '$done status 应为整行');
  const pingData = JSON.parse(ping.body);
  assert.strictEqual(pingData.platform, 'quantumultx');
  assert.match(pingData.build, /^\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})$/);
  assert.ok(!('lastRun' in pingData));

  const wrongToken = await run({
    request: get('http://danmu.qx/wrongtoken/api/v2/search/anime?keyword=x'),
  });
  assert.strictEqual(wrongToken.status, 'HTTP/1.1 401 Unauthorized');

  const ui = await run({ request: get('http://danmu.qx/admintoken/admin') });
  assert.strictEqual(ui.status, 'HTTP/1.1 200 OK');
  assert.match(ui.body, /<html/i);
  assert.match(ui.body, /localDanmuIsCloud = false/, 'QX 应为本地持久化平台');

  const urls = [];
  const search = await runBundleQx(bundle, {
    request: get(`http://danmu.qx/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
    store, requests, urls, seenOptions,
  });
  assert.strictEqual(search.status, 'HTTP/1.1 200 OK', search.body);
  assert.ok(urls.some(url => url.includes(encodeURIComponent('插件构建测试'))), urls.join(' '));
  assert.ok(!urls.some(url => url.includes('%25E6')), '已编码关键词不得二次编码');
  const animeId = JSON.parse(search.body).animes[0].animeId;

  const bangumi = await run({
    request: get(`http://danmu.qx/testtoken/api/v2/bangumi/${animeId}`),
  });
  assert.strictEqual(bangumi.status, 'HTTP/1.1 200 OK', bangumi.body);
  const episodeId = JSON.parse(bangumi.body).bangumi.episodes[0].episodeId;

  for (const [format, pattern] of [['json', /插件构建回归测试/], ['xml', /<d p=/], ['ass', /\[Script Info\]/]]) {
    const comment = await run({
      request: get(`http://danmu.qx/testtoken/api/v2/comment/${episodeId}?format=${format}`),
    });
    assert.strictEqual(comment.status, 'HTTP/1.1 200 OK', comment.body);
    assert.match(comment.body, pattern);
  }
  const binary = await run({
    request: get(`http://danmu.qx/testtoken/api/v2/comment/${episodeId}?format=bili.pb`),
  });
  assert.notStrictEqual(binary.status, 'HTTP/1.1 200 OK');
  assert.match(binary.body, /二进制|Quantumult X/);

  // B 站扫码走裸 fetch 垫片（底层 $task.fetch 桥接），不扩 httpGet 门控
  const qr = await run({
    request: {
      url: 'http://danmu.qx/admintoken/api/cookie/qr/generate',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
  });
  assert.strictEqual(qr.status, 'HTTP/1.1 200 OK', qr.body);
  assert.strictEqual(JSON.parse(qr.body).success, true);

  // $task.fetch 请求形状：method/headers/opts.redirection/auto-cookie
  assert.ok(seenOptions.length > 0);
  assert.ok(seenOptions.every(option => option.opts && option.opts['auto-cookie'] === false
    && typeof option.opts.redirection === 'boolean' && option.method),
  JSON.stringify(seenOptions[0]));

  // 存储前缀 danmu-qx:、不落 L2 弹幕缓存、日志检查点不含 token
  assert.ok([...store.keys()].length > 0);
  assert.ok([...store.keys()].every(key => key.startsWith('danmu-qx:')), [...store.keys()].join(','));
  assert.ok(![...store.keys()].some(key => key.includes('comment-cache:')),
    'QX 不应持久化 L2 弹幕缓存');
  assert.ok(logs.some(line => line.includes('[danmu-qx] checkpoint start')
    && /build=\d+\.\d+\.\d+\+(?:dev|[0-9a-f]{7})/.test(line)), logs.join('\n'));
  assert.ok(!logs.join('\n').includes('testtoken'), '日志不得含 token');

  // cron 无 $request：$done() 无参结束
  const cron = await run({});
  assert.strictEqual(cron, undefined);
});

test('Quantumult X bundle: env override persists via $prefs, Docker defaults, sourcePath params', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');
  const unwrap = value => (value && typeof value === 'object' && 'value' in value ? value.value : value);

  // 初装默认与 Docker 一致（hash 参数只有 token/adminToken 时）
  const freshStore = new Map();
  const config = await runBundleQx(bundle, {
    request: get('http://danmu.qx/admintoken/api/config'),
    store: freshStore,
    variables: { token: 'testtoken', adminToken: 'admintoken' },
  });
  assert.strictEqual(config.status, 'HTTP/1.1 200 OK', config.body);
  const envs = JSON.parse(config.body).envs;
  assert.deepStrictEqual(unwrap(envs.SOURCE_ORDER), ['douban', '360', 'renren', 'hanjutv']);
  assert.strictEqual(Number(unwrap(envs.DANMU_LIMIT)), 0, '弹幕默认不限');
  assert.strictEqual(envs.deployPlatform, 'quantumultx');

  // 管理 UI 保存 env 覆盖落 $prefs，跨调用读回且优先于 hash 参数
  const setEnv = await runBundleQx(bundle, {
    request: {
      url: 'http://danmu.qx/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      bodyBytes: new TextEncoder().encode(JSON.stringify({ key: 'DANMU_OFFSET', value: '3' })).buffer,
    },
    store: freshStore,
    variables: { token: 'testtoken', adminToken: 'admintoken', DANMU_OFFSET: '9' },
  });
  assert.strictEqual(setEnv.status, 'HTTP/1.1 200 OK', setEnv.body);
  assert.ok(freshStore.has('danmu-qx:env-overrides'), [...freshStore.keys()].join(','));
  const savedConfig = await runBundleQx(bundle, {
    request: get('http://danmu.qx/admintoken/api/config'),
    store: freshStore,
    variables: { token: 'testtoken', adminToken: 'admintoken', DANMU_OFFSET: '9' },
  });
  assert.strictEqual(String(JSON.parse(savedConfig.body).originalEnvVars.DANMU_OFFSET), '3',
    '已保存 env 覆盖应优先于 hash 参数');

  // 管理 UI 保存 DANMU_LIMIT=5 后生效且优先于 hash 参数里的旧值
  const setLimit = await runBundleQx(bundle, {
    request: {
      url: 'http://danmu.qx/admintoken/api/env/set',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      bodyBytes: new TextEncoder().encode(JSON.stringify({ key: 'DANMU_LIMIT', value: '5' })).buffer,
    },
    store: freshStore,
    variables: { token: 'testtoken', adminToken: 'admintoken', DANMU_LIMIT: '9' },
  });
  assert.strictEqual(setLimit.status, 'HTTP/1.1 200 OK', setLimit.body);
  const limitConfig = await runBundleQx(bundle, {
    request: get('http://danmu.qx/admintoken/api/config'),
    store: freshStore,
    variables: { token: 'testtoken', adminToken: 'admintoken', DANMU_LIMIT: '9' },
  });
  assert.strictEqual(Number(unwrap(JSON.parse(limitConfig.body).envs.DANMU_LIMIT)), 5,
    '管理 UI 已保存 DANMU_LIMIT 应优先于 hash 参数');

  // 旧版 QX 无 $environment.variables：回退解析 sourcePath 的 hash
  const legacy = await runBundleQx(bundle, {
    request: get('http://danmu.qx/admintoken/api/config'),
    store: new Map(),
    sourcePath: 'https://gist.example.invalid/raw/danmu-quantumultx.js?v=1.23.2+dev#token=testtoken&adminToken=admintoken',
  });
  assert.strictEqual(legacy.status, 'HTTP/1.1 200 OK', legacy.body);
  assert.strictEqual(JSON.parse(legacy.body).envs.deployPlatform, 'quantumultx');

  // variables 为空对象时同样回退 sourcePath hash，token 不得静默变默认值
  const emptyVars = await runBundleQx(bundle, {
    request: get('http://danmu.qx/admintoken/api/config'),
    store: new Map(),
    variables: {},
    sourcePath: 'https://gist.example.invalid/raw/danmu-quantumultx.js?v=1.23.2+dev#token=testtoken&adminToken=admintoken',
  });
  assert.strictEqual(emptyVars.status, 'HTTP/1.1 200 OK', emptyVars.body);
  assert.strictEqual(JSON.parse(emptyVars.body).envs.deployPlatform, 'quantumultx');
});

test('Quantumult X bundle: missing host globals cold path via JSC polyfill', async () => {
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');
  const store = new Map();
  const requests = [];
  const run = options => runBundleQx(bundle, { store, requests, omitGlobals: true, ...options });

  const ping = await run({ request: get('http://danmu.qx/ping') });
  assert.strictEqual(JSON.parse(ping.body).platform, 'quantumultx');

  const search = await run({
    request: get(`http://danmu.qx/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
  });
  assert.strictEqual(search.status, 'HTTP/1.1 200 OK', search.body);
  const animeId = JSON.parse(search.body).animes[0].animeId;
  const bangumi = await run({
    request: get(`http://danmu.qx/testtoken/api/v2/bangumi/${animeId}`),
  });
  assert.strictEqual(bangumi.status, 'HTTP/1.1 200 OK', bangumi.body);
  const episodeId = JSON.parse(bangumi.body).bangumi.episodes[0].episodeId;
  const comment = await run({
    request: get(`http://danmu.qx/testtoken/api/v2/comment/${episodeId}`),
  });
  assert.strictEqual(comment.status, 'HTTP/1.1 200 OK', comment.body);
  assert.strictEqual(JSON.parse(comment.body).comments[0].m, COMMENTS[0].m);

  const ui = await run({ request: get('http://danmu.qx/admintoken/admin') });
  assert.strictEqual(ui.status, 'HTTP/1.1 200 OK', ui.body.slice(0, 200));
});

test('Quantumult X bundle: http-probe diagnostic endpoint removed', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-quantumultx.js'], 'build-quantumultx.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');
  assert.ok(!bundle.includes('http-probe'), '发布产物不得残留探针端点');
  const requests = [];
  const probe = await runBundleQx(bundle, {
    request: get('http://danmu.qx/testtoken/api/debug/http-probe?url=https%3A%2F%2Fexample.invalid%2F'),
    requests,
  });
  assert.strictEqual(probe.status, 'HTTP/1.1 404 Not Found', probe.body);
  assert.match(probe.body, /Not found/);
  assert.strictEqual(requests.length, 0, '探针删除后不得再向任意 URL 发请求');
});

test('Quantumult X bundle: http concurrency unlimited', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-quantumultx.js'], 'build-quantumultx.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');

  // 并发不限流：与 Loon/Shadowrocket 一致，腾讯 60 个分片并行下载时宿主
  // 同时在途的 $task.fetch 峰值应超过此前 32 的排队上限
  const store = new Map();
  store.set('danmu-qx:snap:episodeIds', JSON.stringify([
    { id: 10129, url: 'https://v.qq.com/x/cover/abc123/vid123456.html', title: '【qq】 第1集' },
  ]));
  store.set('danmu-qx:snap:episodeNum', '10129');
  const segmentTotal = 60;
  let active = 0;
  let maxActive = 0;
  let segmentCalls = 0;
  const taskFetch = options => {
    const url = new URL(options.url);
    const reply = (data, type = 'application/json') => {
      const body = typeof data === 'string' ? data : JSON.stringify(data);
      return Promise.resolve({
        statusCode: 200,
        headers: { 'content-type': type },
        body,
        bodyBytes: new TextEncoder().encode(body).buffer,
      });
    };
    if (url.hostname === 'v.qq.com') {
      return reply('<html><head><title>测试剧_腾讯视频</title></head></html>', 'text/html');
    }
    if (url.pathname.startsWith('/barrage/base/')) {
      const segmentIndex = {};
      for (let i = 0; i < segmentTotal; i++) {
        segmentIndex[i] = { segment_name: `t/v1/${i * 30000}/${(i + 1) * 30000}`, segment_start: i * 30000 };
      }
      return reply({ segment_index: segmentIndex });
    }
    if (url.pathname.startsWith('/barrage/segment/')) {
      segmentCalls++;
      active++;
      maxActive = Math.max(maxActive, active);
      const seg = Number(url.pathname.split('/').at(-2)) / 30000;
      return new Promise(resolve => setTimeout(() => {
        active--;
        resolve(reply({
          barrage_list: [{ time_offset: seg * 30000, content: `弹幕${seg}`, content_style: '', up_count: 0 }],
        }));
      }, 100));
    }
    return Promise.reject({ error: `unexpected upstream: ${options.url}` });
  };
  const comment = await runBundleQx(bundle, {
    request: get('http://danmu.qx/testtoken/api/v2/comment/10129'),
    store,
    variables: { token: 'testtoken', adminToken: 'admintoken' },
    taskFetch,
  });
  assert.strictEqual(comment.status, 'HTTP/1.1 200 OK', comment.body.slice(0, 300));
  assert.strictEqual(segmentCalls, segmentTotal);
  assert.ok(maxActive > 32, `QX 并发应不限流、峰值超过 32，实际峰值 ${maxActive}（分片请求 ${segmentCalls}）`);
  assert.strictEqual(JSON.parse(comment.body).comments.length, segmentTotal);
});

test('Quantumult X bundle: host timeout normalized to AbortError fast retry, save failure keys in checkpoint', async () => {
  build(['--script-url', 'https://gist.example.invalid/raw/danmu-quantumultx.js'], 'build-quantumultx.js');
  const bundle = await fs.readFile(new URL('../../dist/danmu-quantumultx.js', import.meta.url), 'utf8');
  const store = new Map();

  // 先走通 search→bangumi 建立 custom 分集映射
  const search = await runBundleQx(bundle, {
    request: get(`http://danmu.qx/testtoken/api/v2/search/anime?keyword=${encodeURIComponent('插件构建测试')}`),
    store,
  });
  assert.strictEqual(search.status, 'HTTP/1.1 200 OK', search.body);
  const animeId = JSON.parse(search.body).animes[0].animeId;
  const bangumi = await runBundleQx(bundle, {
    request: get(`http://danmu.qx/testtoken/api/v2/bangumi/${animeId}`),
    store,
  });
  assert.strictEqual(bangumi.status, 'HTTP/1.1 200 OK', bangumi.body);
  const episodeId = JSON.parse(bangumi.body).bangumi.episodes[0].episodeId;

  // comment 上游恒回宿主超时 reason：归一 AbortError 后 retries=1 走
  // 100ms 快重试（普通错误退避 1000ms），两次请求且总耗时明显低于 1 秒；
  // 同时让 snap:reqRecords 落盘失败（每请求必变、脏标记必落），
  // checkpoint 应带失败键名；animes 本轮未变更会被脏标记跳过、不尝试写
  let commentCalls = 0;
  const logs = [];
  const startedAt = Date.now();
  const comment = await runBundleQx(bundle, {
    request: get(`http://danmu.qx/testtoken/api/v2/comment/${episodeId}`),
    store,
    logs,
    prefsFailKeys: ['snap:reqRecords'],
    taskFetch: options => {
      if (new URL(options.url).pathname.startsWith('/api/v2/comment/')) {
        commentCalls++;
        return Promise.reject({ error: 'The request timed out.' });
      }
      return Promise.reject({ error: `unexpected upstream: ${options.url}` });
    },
  });
  const elapsed = Date.now() - startedAt;
  assert.strictEqual(comment.status, 'HTTP/1.1 200 OK', comment.body.slice(0, 300));
  assert.strictEqual(commentCalls, 2, '超时应重试一次');
  assert.ok(elapsed < 800, `AbortError 应快重试，总耗时 ${elapsed}ms`);
  assert.ok(logs.some(line => line.includes('checkpoint done') && line.includes('saved=false(reqRecords)')),
    `checkpoint 应带落盘失败键名: ${logs.join(' | ')}`);
});
