import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const seriesId = '7671966197985856542';
const vid = '7000000000000000070';
const url = `hongguo:v1:${seriesId}:${vid}:90`;
const clock = 1795946181000;
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));

async function createRuntime(bundle, store = new Map(), seed = true) {
  const context = vm.createContext({
    console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level => [level, () => {}])),
    Widget: {
      storage: {
        get: key => clone(store.get(key) ?? null),
        set: (key, value) => store.set(key, clone(value)),
        remove: key => store.delete(key),
        clear: () => store.clear(),
      },
      http: { get: async () => assert.fail('Unexpected GET'), post: async () => assert.fail('Unexpected POST') },
    },
  });
  vm.runInContext(bundle, context, { timeout: 5000 });
  context.testNow = clock;
  vm.runInContext('Date.now = () => testNow', context);
  await vm.runInContext('initGlobals()', context);
  context.fixtureUrl = url;
  if (seed) {
    vm.runInContext(`addAnime({
      animeId: 99001, bangumiId: "${seriesId}", animeTitle: "红果缓存回归【短剧】from hongguo",
      source: "hongguo", type: "短剧", links: [{ title: "【hongguo】 第70集", url: fixtureUrl }]
    })`, context);
  }
  const source = vm.runInContext('getSourceByKey("hongguo")', context);
  const calls = { episodes: 0, segments: 0, comments: 0 };
  source.getEpisodes = async () => { calls.episodes++; throw new Error('upstream detail offline'); };
  const getSegments = source.getEpisodeDanmuSegments.bind(source);
  source.getEpisodeDanmuSegments = async value => { calls.segments++; return getSegments(value); };
  source.fetchCommentWindow = async () => {
    calls.comments++;
    return { comments: [1, 31, 61].map(offset => ({ commentId: String(offset), offsetMs: offset * 1000, text: `弹幕${offset}`, diggCount: 0 })) };
  };
  const commentId = vm.runInContext('Globals.animes[0]?.links[0].id', context);
  const params = { title: '红果缓存回归', type: 'tv', season: 1, episode: 70, sourceOrder: 'hongguo', hongguoMergeAllEpisodes: 'false', commentId };
  context.fixtureParams = params;
  const key = vm.runInContext('getSegmentCacheKey(fixtureParams)', context);
  return { context, store, source, calls, params, key };
}

test('Forward hongguo selection bindings avoid network validation in both builds', async suite => {
  for (const debug of [false, true]) {
    execFileSync(process.execPath, ['build-forward-widget.js', ...(debug ? ['--debug'] : [])], {
      cwd: new URL('../../', import.meta.url), stdio: 'pipe', timeout: 30000,
    });
    const bundle = await fs.readFile(new URL(`../../dist/logvar-danmu${debug ? '.debug' : ''}.js`, import.meta.url), 'utf8');
    const label = debug ? 'debug' : 'release';

    await suite.test(`${label} fresh caches and per-segment reads do not load episodes`, async () => {
      const { context, store, source, calls, params, key } = await createRuntime(bundle);
      source.episodeListCache.set(seriesId, { timestamp: clock - 6 * 60_000, value: { episodes: [] } });
      assert.equal((await context.getCommentsById(params)).length, 3);
      assert.deepEqual(store.get(key).hongguoEpisodeBinding, { seriesId, vid, episode: 70 });
      assert.equal((await context.getCommentsById({ ...params, commentId: String(params.commentId) })).length, 3);
      context.testNow += 6 * 60_000;
      for (const segmentTime of [0, 30, 60]) {
        const result = await context.getDanmuWithSegmentTime({ ...params, segmentTime });
        assert.equal(result.count, 1);
      }
      assert.deepEqual(calls, { episodes: 0, segments: 1, comments: 3 });
    });

    await suite.test(`${label} bound identity survives renumbering, local removal and cold starts`, async () => {
      const runtime = await createRuntime(bundle);
      const { context, store, params, key } = runtime;
      await context.getCommentsById(params);
      vm.runInContext('Globals.episodeIds[0].title="【hongguo】 第71集"; Globals.animes[0].links[0].title="【hongguo】 第71集";', context);
      assert.equal((await context.getCommentsById(params)).length, 3);
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 })).count, 1);
      store.set('episodeIds', []);
      store.set('animes', []);
      const cold = await createRuntime(bundle, store, false);
      assert.equal((await cold.context.getCommentsById(params)).length, 3);
      cold.context.testNow += 301 * 60_000;
      assert.equal((await cold.context.getDanmuWithSegmentTime({ ...params, segmentTime: 30 })).count, 1);
      assert.equal(cold.calls.episodes, 0);
      assert.equal(cold.calls.segments, 1);
      assert.deepEqual(store.get(key).hongguoEpisodeBinding, { seriesId, vid, episode: 70 });
    });

    await suite.test(`${label} expired segment-list refresh uses its bound vid, not a reassigned comment ID`, async () => {
      const { context, store, params, key, calls } = await createRuntime(bundle);
      await context.getCommentsById(params);
      vm.runInContext('Globals.episodeIds[0].url="hongguo:v1:other-series:7000000000000000099:90"; Globals.episodeIds[0].title="【hongguo】 第99集";', context);
      context.testNow += 301 * 60_000;
      const segments = await context.getCommentsById(params);
      assert.ok(segments.every(segment => segment.url.startsWith(url)));
      assert.deepEqual(store.get(key).hongguoEpisodeBinding, { seriesId, vid, episode: 70 });
      assert.equal(calls.episodes, 0);
      assert.equal(calls.segments, 2);
    });

    await suite.test(`${label} legacy records use local evidence and otherwise warn without fetching details`, async () => {
      const { context, store, params, key, calls } = await createRuntime(bundle);
      await context.getCommentsById(params);
      const record = store.get(key);
      delete record.hongguoEpisodeBinding;
      vm.runInContext('Globals.episodeIds[0].id=String(Globals.episodeIds[0].id)', context);
      assert.equal((await context.getCommentsById(params)).length, 3);
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 })).count, 1);
      vm.runInContext('Globals.episodeIds=[]; Globals.animes=[]; Globals.searchCache.clear()', context);
      assert.equal((await context.getCommentsById(params)).length, 3);
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 30 })).count, 1);
      assert.match(vm.runInContext('Globals.logBuffer.map(entry=>entry.message).join("\\n")', context), /缺少可验证的本地集号/);
      assert.equal(calls.episodes, 0);
    });

    await suite.test(`${label} known wrong selections reject before overwriting old cache`, async () => {
      const { context, store, params, key, calls } = await createRuntime(bundle);
      await context.getCommentsById(params);
      const record = clone(store.get(key));
      vm.runInContext('Globals.episodeIds.push({id:12345,title:"【hongguo】 第71集",url:"hongguo:v1:other-series:7000000000000000071:90"})', context);
      await assert.rejects(context.getCommentsById({ ...params, commentId: '12345' }), /本地选集指向第71集/);
      assert.deepEqual(store.get(key), record);
      const wrongKeyParams = { ...params, episode: 71 };
      context.wrongKeyParams = wrongKeyParams;
      const wrongKey = vm.runInContext('getSegmentCacheKey(wrongKeyParams)', context);
      store.set(wrongKey, clone(record));
      await assert.rejects(context.getDanmuWithSegmentTime({ ...wrongKeyParams, segmentTime: 0 }), /本地选集指向第70集/);
      assert.deepEqual(store.get(wrongKey), record);
      delete store.get(key).hongguoEpisodeBinding;
      vm.runInContext('Globals.episodeIds[0].title="【hongguo】 第71集"', context);
      const legacyRecord = clone(store.get(key));
      await assert.rejects(context.getCommentsById(params), /本地选集指向第71集/);
      await assert.rejects(context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 }), /本地选集指向第71集/);
      assert.deepEqual(store.get(key), legacyRecord);
      assert.equal(calls.episodes, 0);
      assert.equal(calls.segments, 1);
    });

    await suite.test(`${label} new bindings require source titles, not player numbers or array positions`, async () => {
      for (const title of ['正片70', '【other】 第70集', '【hongguo】 特别篇 第70集']) {
        const { context, store, params, key, calls } = await createRuntime(bundle);
        context.fixtureTitle = title;
        vm.runInContext('Globals.episodeIds[0].title=fixtureTitle; Globals.animes[0].links[0].title=fixtureTitle', context);
        assert.equal((await context.getCommentsById(params)).length, 3);
        assert.equal(store.get(key).hongguoEpisodeBinding, undefined);
        assert.equal(calls.episodes, 0);
      }
      const { context, store, params, key, calls } = await createRuntime(bundle);
      const webVid = 'v1_fixture-token';
      context.webUrl = `hongguo:v1:${seriesId}:${webVid}:90`;
      vm.runInContext('Globals.episodeIds[0].url=webUrl; Globals.episodeIds[0].id=String(Globals.episodeIds[0].id); Globals.animes[0].links[0].url=webUrl', context);
      assert.equal((await context.getCommentsById({ ...params, commentId: String(params.commentId) })).length, 3);
      assert.deepEqual(store.get(key).hongguoEpisodeBinding, { seriesId, vid: webVid, episode: 70 });
      assert.equal(calls.episodes, 0);
    });

    await suite.test(`${label} stale or malformed binding cannot override unrelated segment identity`, async () => {
      const { context, store, params, key } = await createRuntime(bundle);
      await context.getCommentsById(params);
      const record = store.get(key);
      record.hongguoEpisodeBinding = { seriesId: 'wrong', vid, episode: 71 };
      assert.equal((await context.getCommentsById(params)).length, 3);
      record.hongguoEpisodeBinding = { seriesId, vid, episode: '71' };
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 })).count, 1);
    });

    await suite.test(`${label} range and comment refreshes retain identity and expired-cache fallback`, async () => {
      const { context, store, source, params, key, calls } = await createRuntime(bundle);
      await context.getCommentsById(params);
      store.get(key).segmentList = store.get(key).segmentList.slice(0, 1);
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 30 })).count, 1);
      assert.equal(calls.segments, 2);
      context.testNow += 2 * 60_000;
      let attempts = 0;
      const originalFetch = source.fetchCommentWindow;
      source.fetchCommentWindow = async (...args) => ++attempts === 1 ? { comments: [] } : originalFetch(...args);
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 60 })).count, 1);
      assert.equal(calls.segments, 3);
      context.testNow += 301 * 60_000;
      source.getEpisodeDanmuSegments = async () => { throw new Error('segment refresh offline'); };
      assert.equal((await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 })).count, 1);
      assert.equal(calls.episodes, 0);
      assert.deepEqual(store.get(key).hongguoEpisodeBinding, { seriesId, vid, episode: 70 });
    });

    await suite.test(`${label} unresolved IDs, missing episode numbers and other source modes keep their behavior`, async () => {
      const { context, source, params, store, key, calls } = await createRuntime(bundle);
      vm.runInContext('Globals.episodeIds[0].url="hongguo:v1:123:__unresolved__:0"', context);
      await assert.rejects(context.getCommentsById(params), /视频ID未解析/);
      assert.equal(store.has(key), false);
      vm.runInContext('Globals.episodeIds[0].url=fixtureUrl', context);
      for (const episode of [undefined, 0, 'invalid', 1.5]) {
        const args = { ...params, episode };
        assert.equal((await context.getCommentsById(args)).length, 3);
      }
      source.getSeriesDanmuSegments = async () => ({ type: 'hongguo', segmentList: [{ type: 'hongguo', segment_start: 0, segment_end: 30, url: `${url}#segment=0` }] });
      assert.equal((await context.getCommentsById({ ...params, episode: 1, hongguoMergeAllEpisodes: 'true' })).length, 1);
      vm.runInContext('Globals.episodeIds[0].url="hongguo:series:v1:123"; Globals.episodeIds[0].title="【hongguo】 全集（共70集）"', context);
      assert.equal((await context.getCommentsById({ ...params, episode: 2 })).length, 1);
      vm.runInContext('Globals.episodeIds[0].url="https://v.qq.com/x/cover/a/b.html"; Globals.episodeIds[0].title="【qq】 第1集"; getSourceByKey("tencent").getEpisodeDanmuSegments=async()=>({segmentList:[{type:"qq",segment_start:0,segment_end:30,url:"https://example.test/segment"}]})', context);
      assert.equal((await context.getCommentsById({ ...params, episode: 3 })).length, 1);
      assert.equal(calls.episodes, 0);
    });
  }
});
