// 红果源：由剧集 ID 计算分段（无需联网）
// 由 danmu_api/tests/manual/live-source-checks.js 中无需联网的用例提取而来，用例名与断言未改。

import test, { beforeEach } from 'node:test';
import assert from 'node:assert';
import { brotliCompressSync } from 'node:zlib';
import { getSourceByKey } from '../../sources/registry.js';
import { Globals } from '../../configs/globals.js';
import { resetSearchState } from '../helpers/context.js';
import {
  createArgus, createLadon, buildGorgonSeed, transformGorgonSeed, signHongguoRequest,
  createHongguoEpisodeId, parseHongguoEpisodeId, createHongguoSeriesId, parseHongguoSeriesId,
  isHongguoSeriesId, isHongguoPlayerUrl, parseHongguoPlayerUrl, parseHongguoPlaybackHint, HongguoEpisodeUnresolved,
} from '../../sources/hongguo.js';
import HongguoSource, { resetHongguoRiskControl } from '../../sources/hongguo.js';
import { runWithDanAnyDualTrack, runWithDanAnyMode } from '../../utils/dan-any.js';

// 熔断是模块级状态，用例间重置避免互相污染
beforeEach(() => resetHongguoRiskControl());

const hongguoSource = getSourceByKey('hongguo');

test('hongguo empty episode failures are not cached and recover on the next request', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  const source = new HongguoSource();
  let recovered = false;
  let webCalls = 0;
  let apiCalls = 0;
  context.mock.method(globalThis, 'fetch', async () => {
    webCalls++;
    if (!recovered) throw new Error('web offline');
    return new Response('<html></html>');
  });
  source.request = async () => {
    apiCalls++;
    if (!recovered) throw new Error('api offline');
    return { data: { video_data: { video_list: [{ vid: '7000000000000000001', vid_index: 1, duration: 60 }] } } };
  };
  assert.equal((await source.getEpisodes('fixture')).episodes.length, 0);
  assert.equal(source.episodeListCache.has('fixture'), false);
  recovered = true;
  const details = await source.getEpisodes('fixture');
  assert.equal(details.episodes.length, 1);
  assert.equal(details.resolvedCount, 1);
  assert.equal(await source.getEpisodes('fixture'), details);
  assert.deepEqual({ webCalls, apiCalls }, { webCalls: 2, apiCalls: 2 });
});

test('hongguo rejects empty, partial, expired and insufficient episode caches', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  const now = 1795946181000;
  context.mock.method(Date, 'now', () => now);
  const valid = { index: 1, vid: '7000000000000000001', duration: 60 };
  const fixtures = [
    { value: { episodes: [], resolvedCount: 0 } },
    { value: { episodes: [valid, { vid: '__unresolved__' }], resolvedCount: 1 } },
    { value: { episodes: [{ vid: '__unresolved__' }], resolvedCount: 1 } },
    { value: { episodes: [valid], resolvedCount: 0 } },
    { value: { episodes: [valid], resolvedCount: 1 }, timestamp: now - 5 * 60_000 },
    { value: { episodes: [valid], resolvedCount: 1 }, timestamp: now + 1 },
    { value: { episodes: [valid], resolvedCount: 1 }, fallback: 2 },
  ];
  context.mock.method(globalThis, 'fetch', async () => new Response('<html></html>'));
  for (const fixture of fixtures) {
    const source = new HongguoSource();
    source.episodeListCache.set('fixture', { timestamp: now, ...fixture });
    let requests = 0;
    source.request = async () => { requests++; return { data: {} }; };
    const result = await source.getEpisodes('fixture', fixture.fallback || 0);
    assert.equal(requests, 1);
    assert.equal(result.episodes.length, fixture.fallback || 0);
    assert.equal(result.resolvedCount, 0);
    assert.equal(source.episodeListCache.has('fixture'), false);
  }
  const source = new HongguoSource();
  let requests = 0;
  source.request = async () => {
    requests++;
    return { data: { video_data: { episode_cnt: 2, video_list: [{ vid: valid.vid, vid_index: 1, duration: 60 }] } } };
  };
  assert.equal((await source.getEpisodes('partial')).resolvedCount, 1);
  assert.equal(source.episodeListCache.has('partial'), false);
  await source.getEpisodes('partial');
  assert.equal(requests, 2);
});

test('hongguo signed URLs use the selected device identity and Widget transport', async (t) => {
  const originalWidget = globalThis.Widget;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const source = new HongguoSource();
  const serverUrl = new URL(source.buildUrl('/novel/player/multi_video_detail/v1/'));
  // 每部署生成的持久化身份（7.4.9.32 APK 核对的自洽画像），不再是全网共用硬编码 ID
  assert.match(serverUrl.searchParams.get('device_id'), /^\d{16}$/);
  assert.match(serverUrl.searchParams.get('iid'), /^\d{16}$/);
  assert.match(serverUrl.searchParams.get('cdid'), /^[0-9a-f-]{36}$/i);
  assert.match(serverUrl.searchParams.get('openudid'), /^[0-9a-f]{16}$/i);
  assert.equal(serverUrl.searchParams.get('version_code'), '74932');
  assert.equal(serverUrl.searchParams.get('version_name'), '7.4.9.32');
  assert.equal(serverUrl.searchParams.get('channel'), 'update_64');
  assert.equal(serverUrl.searchParams.get('device_type'), '2211133C');
  assert.equal(serverUrl.searchParams.get('os_version'), '14');
  globalThis.fetch = async () => assert.fail('Widget request must not use fetch');
  globalThis.Widget = {http: {post: async (url, body, options) => {
    assert.doesNotMatch(url, /%2b/i);
    assert.match(url, /device_id=\d{16}/);
    assert.equal(options.headers['accept-encoding'], 'identity');
    assert.equal(options.headers.cookie, '', 'Rex 系统 Cookie 会污染红果请求，必须显式覆盖为空');
    const wireUrl = url.replace(/%2b/gi, '+');
    assert.equal(wireUrl, url);
    const fixed = {timestamp: 1700000000, headerByte2: 32, headerByte3: 224,
      ladonRandom: [1, 2, 3, 4], argusRandom: 287454020, argusSignCount: 4};
    assert.deepStrictEqual(
      signHongguoRequest(url, {headers: options.headers, ...fixed}),
      signHongguoRequest(wireUrl, {headers: options.headers, ...fixed}),
    );
    assert.equal(body, JSON.stringify({series_id: '7671966197985856536'}));
    return {statusCode: 200, data: {code: 0, data: {ok: true}}};
  }}};
  const result = await source.request('POST', '/novel/player/multi_video_detail/v1/', {
    body: {series_id: '7671966197985856536'},
  });
  assert.equal(result.data.ok, true);
});

test('hongguo only suppresses cookies for fqnovel Widget requests', async (t) => {
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const cookies = {};
  globalThis.Widget = {http: {
    post: async (url, body, options) => {
      cookies.api = options.headers.cookie;
      return {statusCode: 200, data: {code: 0, data: {ok: true}}};
    },
    get: async (url, options) => {
      cookies.web = options.headers.cookie;
      return {status: 200, data: {isSuccess: true, data: {items: [], has_more: false}}};
    },
  }};
  await source.request('POST', '/fixture', {body: {series_id: '1'}});
  await source.fetchWebCommentWindow({
    seriesId: '1',
    vid: 'v1_abc',
    webVid: 'v1_abc',
    duration: 60,
  }, 0);
  assert.equal(cookies.api, '');
  assert.equal(cookies.web, undefined, '网页站可能需要自己的 ttwid Cookie，不能覆盖');
});

test('hongguo keeps first-page search results when a later page fails', async (t) => {
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const source = new HongguoSource();
  source.throttle = async () => {};
  let calls = 0;
  const firstPage = {
    search_tabs: [{
      data: [{
        book_id: '7676706788724460568',
        search_high_light: {title: {text: '持械入宋：第二季'}},
        video_data: {episode_cnt: 100, video_detail: {series_title: '持械入宋：第二季'}},
      }],
      has_more: true,
      next_offset: 6,
      passback: '6',
      search_id: 'fixture',
    }],
  };
  globalThis.Widget = {http: {
    get: async (url, options) => {
      assert.match(url, /\/reading\/bookapi\/search\/tab\/v\?/);
      assert.match(url, /tab_type=11/);
      if (++calls === 1) return {status: 200, data: JSON.stringify(firstPage)};
      return {status: 200, data: '', headers: {'content-type': 'application/json'}};
    },
  }};
  assert.deepEqual(await source.search('持械入宋：第二季'), [{
    seriesId: '7676706788724460568',
    name: '持械入宋：第二季',
    episodeCount: 100,
    score: '',
    year: null,
    imageUrl: '',
  }]);
});

test('hongguo rotates device identity after an empty response and pins the working one', async (t) => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const deviceIds = [];
  globalThis.Widget = { http: { get: async (url) => {
    deviceIds.push(new URL(String(url)).searchParams.get('device_id'));
    // 空响应会先触发 transport 的 base64 重试（同一身份），之后才轮换身份
    if (deviceIds.length <= 2) return { status: 200, data: '' };
    return { status: 200, data: { code: 0, data: { ok: true } } };
  } } };

  assert.deepEqual(await source.request('GET', '/fixture'), { code: 0, data: { ok: true } });
  assert.equal(deviceIds.length, 3);
  assert.equal(deviceIds[0], deviceIds[1]);
  assert.notEqual(deviceIds[0], deviceIds[2]);
  assert.equal(source.preferredDeviceId, deviceIds[2]);

  assert.deepEqual(await source.request('GET', '/fixture'), { code: 0, data: { ok: true } });
  assert.equal(deviceIds.length, 4);
  assert.equal(deviceIds[3], deviceIds[2]);
});

test('hongguo recovers an empty Widget response through base64 data', async (t) => {
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const source = new HongguoSource();
  source.throttle = async () => {};
  let calls = 0;
  globalThis.Widget = {http: {get: async (url, options) => {
    calls++;
    if (options.base64Data) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json', 'content-length': '26' },
        data: Buffer.from(JSON.stringify({ code: 0, data: { ok: true } })).toString('base64'),
      };
    }
    return {status: 200, headers: { 'content-type': 'application/json' }, data: ''};
  }}};
  assert.deepEqual(await source.request('GET', '/fixture'), {code: 0, data: {ok: true}});
  assert.equal(calls, 2);
});

test('hongguo decodes Brotli-compressed base64 Widget data', async (t) => {
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const payload = brotliCompressSync(Buffer.from(JSON.stringify({ code: 0, data: { ok: true } })));
  globalThis.Widget = {http: {get: async (url, options) => {
    if (options.base64Data) {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: payload.toString('base64'),
      };
    }
    return {status: 200, headers: { 'content-type': 'application/json' }, data: ''};
  }}};
  assert.deepEqual(await source.request('GET', '/fixture'), {code: 0, data: {ok: true}});
});

test('hongguo rotates device identity on an explicit device rejection', async (t) => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const deviceIds = [];
  globalThis.Widget = { http: { get: async (url) => {
    deviceIds.push(new URL(String(url)).searchParams.get('device_id'));
    if (deviceIds.length === 1) return { status: 200, data: { code: 53, message: 'device_id is invalid' } };
    return { status: 200, data: { code: 0, data: { ok: true } } };
  } } };

  assert.deepEqual(await source.request('GET', '/fixture'), { code: 0, data: { ok: true } });
  assert.equal(deviceIds.length, 2);
  assert.equal(new Set(deviceIds).size, 2);
  assert.equal(source.preferredDeviceId, deviceIds[1]);
});

test('hongguo rotates once then enters cooldown when the new identity is also rejected', async (t) => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const deviceIds = [];
  const hosts = [];
  globalThis.Widget = { http: { get: async (url) => {
    const parsed = new URL(String(url));
    deviceIds.push(parsed.searchParams.get('device_id'));
    hosts.push(parsed.host);
    return { status: 200, data: '' };
  } } };

  // 单身份：首次空响应换新身份重试一次，再失败即熔断，不再多设备×多主机敲门
  await assert.rejects(source.request('GET', '/fixture'), /空响应/);
  // 每轮空响应含 transport 的 base64 重试：2 身份 × 2 次，主机不切换
  assert.equal(deviceIds.length, 4);
  assert.equal(new Set(deviceIds).size, 2);
  assert.equal(new Set(hosts).size, 1);
  // 熔断期内 search 直接返回空，不发请求
  assert.deepEqual(await source.search('熔断测试'), []);
  assert.equal(deviceIds.length, 4);
});

test('hongguo validates Rex statusCode instead of silently accepting HTTP failures', () => {
  assert.throws(() => hongguoSource.parseApiResponse({statusCode: 403, data: {code: 0}}), /HTTP 403/);
  assert.throws(() => hongguoSource.parseApiResponse({statusCode: 200, data: ''}), /HTTP 200/);
});

test('hongguo merged collection exposes the real episode count before download', async (t) => {
  resetSearchState();
  const previousMergeAll = Globals.envs.hongguoMergeAllEpisodes;
  Globals.envs.hongguoMergeAllEpisodes = true;
  t.after(() => {
    Globals.envs.hongguoMergeAllEpisodes = previousMergeAll;
    resetSearchState();
  });
  t.mock.method(hongguoSource, 'getEpisodes', async () => ({
    episodes: [
      { index: 1, vid: 'v1', duration: 30, commentCount: 1 },
      { index: 2, vid: 'v2', duration: 30, commentCount: 2 },
      { index: 3, vid: 'v3', duration: 30, commentCount: 3 },
    ],
    year: 2026,
    imageUrl: '',
  }));

  const detailStore = new Map();
  const results = await hongguoSource.handleAnimes([
    { seriesId: 'collection-1', name: '合集测试', episodeCount: 3, year: 2026, imageUrl: '' },
  ], '合集测试', [], detailStore);
  assert.equal(results.length, 1);
  assert.equal(results[0].episodeCount, 3);
  const detail = [...detailStore.values()][0];
  assert.equal(detail.episodeCount, 3);
  assert.equal(detail.links.length, 1);
  assert.match(detail.links[0].title, /全集（共3集）/);
});

test('hongguo handleAnimes fetches details concurrently with at most 3 in flight', async (t) => {
  resetSearchState();
  t.after(() => resetSearchState());
  const source = new HongguoSource();
  const inFlightSeries = new Set();
  let peak = 0;
  const requested = [];
  t.mock.method(source, 'getEpisodes', async (seriesId) => {
    requested.push(seriesId);
    inFlightSeries.add(seriesId);
    peak = Math.max(peak, inFlightSeries.size);
    await new Promise(resolve => setTimeout(resolve, 10));
    inFlightSeries.delete(seriesId);
    return {
      episodes: [{ index: 1, vid: `vid-${seriesId}`, duration: 30, commentCount: null }],
      year: 2026,
      imageUrl: '',
    };
  });

  const candidates = Array.from({ length: 8 }, (_, index) => ({
    seriesId: `81000000000000${String(index).padStart(4, '0')}`,
    name: `季测试：第${index + 1}季`,
    episodeCount: 1,
    year: 2026,
    imageUrl: '',
  }));
  const results = await source.handleAnimes(candidates, '季测试', [], new Map());

  assert.equal(peak, 3);
  assert.deepEqual(requested.slice().sort(), candidates.map((item) => item.seriesId).sort());
  assert.equal(new Set(requested).size, candidates.length);
  assert.deepEqual(results.map((item) => item.bangumiId), candidates.map((item) => item.seriesId));
});

test('hongguo handleAnimes rejects without writing details when one detail request fails', async (t) => {
  resetSearchState();
  t.after(() => resetSearchState());
  const source = new HongguoSource();
  t.mock.method(source, 'getEpisodes', async (seriesId) => {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (seriesId.endsWith('0001')) throw new Error('detail failed');
    return {
      episodes: [{ index: 1, vid: `vid-${seriesId}`, duration: 30, commentCount: null }],
      year: 2026,
      imageUrl: '',
    };
  });

  const detailStore = new Map();
  await assert.rejects(
    source.handleAnimes([
      { seriesId: '8200000000000000000', name: '季测试：第一季', episodeCount: 1, year: 2026, imageUrl: '' },
      { seriesId: '8200000000000000001', name: '季测试：第二季', episodeCount: 1, year: 2026, imageUrl: '' },
    ], '季测试', [], detailStore),
    /detail failed/,
  );
  assert.equal(detailStore.size, 0);
});

test('hongguo comment windows reuse pending and completed requests', async (t) => {
  hongguoSource.commentWindowCache.clear();
  hongguoSource.pendingCommentWindows.clear();
  let requests = 0;
  t.mock.method(hongguoSource, 'request', async () => {
    requests++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return {
      code: 0,
      data: {
        data_list: [],
        common_list_info: { cursor: '', has_more: false },
        extra: { next_query_danmaku_list_time: 30000 },
      },
    };
  });
  const info = { seriesId: 'series-cache', vid: 'vid-cache', duration: 30 };
  const [first, second] = await Promise.all([
    hongguoSource.fetchCommentWindow(info, 0, ''),
    hongguoSource.fetchCommentWindow(info, 0, ''),
  ]);
  const third = await hongguoSource.fetchCommentWindow(info, 0, '');
  assert.equal(requests, 1);
  assert.deepEqual(first, second);
  assert.deepEqual(second, third);
});

test('hongguo 显式 Lite 会话保留分页与全集源缓存', async (t) => {
  hongguoSource.commentWindowCache.clear();
  hongguoSource.pendingCommentWindows.clear();
  hongguoSource.seriesDanmuCache.clear();
  hongguoSource.pendingSeriesDanmu.clear();
  t.after(() => {
    hongguoSource.commentWindowCache.clear();
    hongguoSource.pendingCommentWindows.clear();
    hongguoSource.seriesDanmuCache.clear();
    hongguoSource.pendingSeriesDanmu.clear();
  });

  let windowRequests = 0;
  t.mock.method(hongguoSource, 'request', async () => {
    windowRequests++;
    return {
      code: 0,
      data: {
        data_list: [],
        common_list_info: { cursor: '', has_more: false },
        extra: { next_query_danmaku_list_time: 30000 },
      },
    };
  });
  const info = { seriesId: 'series-lite-cache', vid: 'vid-lite-cache', duration: 30 };
  await runWithDanAnyMode('lite', async () => {
    await hongguoSource.fetchCommentWindow(info, 0, '');
    await hongguoSource.fetchCommentWindow(info, 0, '');
  });
  assert.equal(windowRequests, 1, '显式 Lite 不应禁用分页缓存');

  let episodeFetches = 0;
  t.mock.method(hongguoSource, 'getEpisodes', async () => ({
    episodes: [{ index: 1, vid: 'series-lite-vid', duration: 30, commentCount: 1 }],
  }));
  t.mock.method(hongguoSource, 'getDanmuForEpisode', async () => {
    episodeFetches++;
    return [{ commentId: 'lite-cache', text: '缓存', offsetMs: 1000, diggCount: 0 }];
  });
  await runWithDanAnyMode('lite', async () => {
    await hongguoSource.getSeriesDanmu('series-lite-cache');
    await hongguoSource.getSeriesDanmu('series-lite-cache');
  });
  assert.equal(episodeFetches, 1, '显式 Lite 不应禁用全集缓存');
});

test('hongguo dual 可升级 Lite 前台跳过分页与全集源缓存', async (t) => {
  hongguoSource.commentWindowCache.clear();
  hongguoSource.pendingCommentWindows.clear();
  hongguoSource.seriesDanmuCache.clear();
  hongguoSource.pendingSeriesDanmu.clear();
  t.after(() => {
    hongguoSource.commentWindowCache.clear();
    hongguoSource.pendingCommentWindows.clear();
    hongguoSource.seriesDanmuCache.clear();
    hongguoSource.pendingSeriesDanmu.clear();
  });

  let windowRequests = 0;
  t.mock.method(hongguoSource, 'request', async () => {
    windowRequests++;
    return {
      code: 0,
      data: {
        data_list: [],
        common_list_info: { cursor: '', has_more: false },
        extra: { next_query_danmaku_list_time: 30000 },
      },
    };
  });
  const info = { seriesId: 'series-dual-cache', vid: 'vid-dual-cache', duration: 30 };
  await runWithDanAnyDualTrack(async () => {
    await hongguoSource.fetchCommentWindow(info, 0, '');
    await hongguoSource.fetchCommentWindow(info, 0, '');
  });
  assert.equal(windowRequests, 2, 'dual Lite 前台不应写入分页缓存');

  let episodeFetches = 0;
  t.mock.method(hongguoSource, 'getEpisodes', async () => ({
    episodes: [{ index: 1, vid: 'series-dual-vid', duration: 30, commentCount: 1 }],
  }));
  t.mock.method(hongguoSource, 'getDanmuForEpisode', async () => {
    episodeFetches++;
    return [{ commentId: 'dual-cache', text: '缓存', offsetMs: 1000, diggCount: 0 }];
  });
  await runWithDanAnyDualTrack(async () => {
    await hongguoSource.getSeriesDanmu('series-dual-cache');
    await hongguoSource.getSeriesDanmu('series-dual-cache');
  });
  assert.equal(episodeFetches, 2, 'dual Lite 前台不应写入全集缓存');
});

test('hongguo collection skips confirmed empty episodes and keeps partial successes', async (t) => {
  hongguoSource.pendingSeriesDanmu.clear();
  hongguoSource.seriesDanmuCache.clear();
  const getEpisodes = t.mock.method(hongguoSource, 'getEpisodes', async () => ({
    episodes: [
      { index: 1, vid: 'empty', duration: 30, commentCount: 0 },
      { index: 2, vid: 'failed', duration: 30, commentCount: 2 },
      { index: 3, vid: 'success', duration: 30, commentCount: null },
    ],
  }));
  const fetched = [];
  t.mock.method(hongguoSource, 'getDanmuForEpisode', async (info) => {
    fetched.push(info.vid);
    if (info.vid === 'failed') throw new Error('upstream failed');
    return [{ commentId: 'ok', text: 'success', offsetMs: 5000, diggCount: 0 }];
  });
  const comments = await hongguoSource.getSeriesDanmu('series-partial');
  assert.deepEqual(fetched.sort(), ['failed', 'success']);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].offsetMs, 65000);
  const cachedComments = await hongguoSource.getSeriesDanmu('series-partial');
  assert.deepEqual(cachedComments, comments);
  assert.equal(getEpisodes.mock.callCount(), 1);
  assert.deepEqual(fetched.sort(), ['failed', 'success']);
  const segments = await hongguoSource.getSeriesDanmuSegments('series-partial');
  assert.deepEqual(segments.segmentList.map(item => [item.segment_start, item.segment_end]), [
    [30, 60],
    [60, 90],
  ]);
  assert.equal(segments.duration, 90);
  assert.equal(getEpisodes.mock.callCount(), 2);
});

test('GET hongguo danmu segments', async () => {
  const episodeId = 'hongguo:v1:series-1:vid-1:60';
  const res = await hongguoSource.getComments(episodeId, 'hongguo', true);
  assert.equal(res.type, 'hongguo');
  assert.equal(res.duration, 60);
  assert.equal(res.segmentList.length, 2);
  assert.notEqual(res.segmentList[0].url, res.segmentList[1].url);
});

test('hongguo app search is primary and skips web fallback', async (t) => {
  const source = new HongguoSource();
  const request = t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        book_id: '7699120345449499672',
        video_detail: { series_title: '全员请长假，我反手注销了公司', episode_cnt: 95 },
        video_data: { create_time: '1792591145' },
      }],
      has_more: false,
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when app search succeeds');
  try {
    const results = await source.search('逆转');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].seriesId, '7699120345449499672');
    assert.strictEqual(results[0].name, '全员请长假，我反手注销了公司');
    assert.strictEqual(results[0].episodeCount, 95);
    assert.equal(request.mock.callCount(), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search filters UGC collections but keeps short dramas', async (t) => {
  const source = new HongguoSource();
  const request = t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        book_id: 'collection-by-type',
        search_high_light: { title: { text: '潮与虎' } },
        video_detail: { series_title: '潮与虎', episode_cnt: 71 },
        video_data: { content_type: '1003', episode_cnt: 71 },
      }, {
        book_id: 'collection-by-tag',
        search_high_light: { title: { text: '凡人修仙传' } },
        video_detail: { series_title: '凡人修仙传', episode_cnt: 12 },
        video_data: {
          content_type: 1001,
          tag_info: { text: ' 合 集 ' },
          episode_cnt: 12,
        },
      }, {
        book_id: 'short-drama',
        search_high_light: { title: { text: '请君入我怀' } },
        video_detail: { series_title: '请君入我怀', episode_cnt: 62 },
        video_data: { content_type: 1, episode_cnt: 62 },
      }],
      has_more: false,
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when app search has short dramas');
  try {
    const results = await source.search('请君入我怀');
    assert.deepEqual(results.map((item) => item.seriesId), ['short-drama']);
    assert.equal(request.mock.callCount(), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search continues pagination after filtering collections', async (t) => {
  const source = new HongguoSource();
  let calls = 0;
  const request = t.mock.method(source, 'request', async (_method, _path, options = {}) => {
    calls++;
    if (calls === 1) {
      return {
        search_tabs: [{
          data: [{
            book_id: 'collection-first-page',
            search_high_light: { title: { text: '潮与虎' } },
            video_detail: { series_title: '潮与虎', episode_cnt: 71 },
            video_data: { content_type: 1003, tag_info: { text: '合集' }, episode_cnt: 71 },
          }],
          has_more: true,
          next_offset: 10,
          passback: '10',
          search_id: 'fixture',
        }],
      };
    }
    assert.equal(options.extraQuery.offset, '10');
    return {
      search_tabs: [{
        data: [{
          book_id: 'short-drama-next-page',
          search_high_light: { title: { text: '请君入我怀' } },
          video_detail: { series_title: '请君入我怀', episode_cnt: 62 },
          video_data: { content_type: 1, episode_cnt: 62 },
        }],
        has_more: false,
      }],
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run after a matching next page');
  try {
    const results = await source.search('请君入我怀');
    assert.deepEqual(results.map((item) => item.seriesId), ['short-drama-next-page']);
    assert.equal(request.mock.callCount(), 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search expands series and other-version aggregate cards', async (t) => {
  const source = new HongguoSource();
  const request = t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        book_id: '7671966197985856536',
        search_high_light: { title: { text: '持械入宋' } },
        video_detail: { series_title: '持械入宋：第一季', episode_cnt: 100 },
        video_data: { content_type: 1004, episode_cnt: 100 },
      }, {
        show_type: 612,
        cell_name: '系列剧',
        lynx_data: JSON.stringify({
          cell_data: [{
            video_data: [{
              series_id: '7676706788724460568',
              title: '持械入宋：第二季',
              content_type: 1004,
              episode_cnt: 100,
              cover: '//img.example/second.jpg',
              score: '9.2',
              video_detail: {
                series_title: '持械入宋：第二季',
                episode_cnt: 100,
                create_time: '1767225600',
              },
            }, {
              series_id: '7678620970638134334',
              title: '持械入宋：第三季',
              content_type: 1004,
              episode_cnt: 100,
              score: '9.1',
              create_time: '1767225600',
              video_detail: {
                series_title: '持械入宋：第三季',
                episode_cnt: 100,
                series_cover: 'https://img.example/third.jpg',
              },
            }, {
              series_id: '7676706788724460568',
              title: '持械入宋：第二季',
              episode_cnt: 100,
              video_detail: { series_title: '持械入宋：第二季', episode_cnt: 100 },
            }, {
              series_id: '7680845974494776345',
              title: '持械入宋：第四季',
              content_type: 1004,
              episode_cnt: 100,
              video_detail: { series_title: '持械入宋：第四季', episode_cnt: 100 },
            }],
          }],
        }),
      }, {
        show_type: '612',
        cell_name: '其他版本',
        lynx_data: {
          cell_data: [{
            video_data: {
              series_id: '7666404568275635224',
              title: '持械入宋',
              content_type: 1,
              episode_cnt: 138,
              video_detail: { series_title: '持械入宋', episode_cnt: 138 },
            },
          }, {
            video_data: [{
              series_id: '7675687876633316377',
              title: '持械入宋第二季',
              content_type: 6,
              episode_cnt: 143,
              video_detail: { series_title: '持械入宋第二季', episode_cnt: 143 },
            }, {
              series_id: '7688266096150858776',
              title: '持械入宋第三季',
              content_type: 1004,
              episode_cnt: 341,
              video_detail: { series_title: '持械入宋第三季', episode_cnt: 341 },
            }],
          }],
        },
      }],
      has_more: false,
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when app aggregate cards return results');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map(item => item.seriesId), [
      '7671966197985856536',
      '7676706788724460568',
      '7678620970638134334',
      '7680845974494776345',
      '7666404568275635224',
      '7675687876633316377',
      '7688266096150858776',
    ]);
    assert.deepEqual(results.map(item => item.name), [
      '持械入宋',
      '持械入宋：第二季',
      '持械入宋：第三季',
      '持械入宋：第四季',
      '持械入宋',
      '持械入宋第二季',
      '持械入宋第三季',
    ]);
    assert.deepEqual(results.map(item => item.episodeCount), [100, 100, 100, 100, 138, 143, 341]);
    const secondSeason = results[1];
    assert.equal(secondSeason.score, '9.2');
    assert.equal(secondSeason.year, 2026);
    assert.equal(secondSeason.imageUrl, 'https://img.example/second.jpg');
    const thirdSeason = results[2];
    assert.equal(thirdSeason.year, 2026);
    assert.equal(thirdSeason.imageUrl, 'https://img.example/third.jpg');
    assert.equal(request.mock.callCount(), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search safely skips invalid aggregate payloads and keeps other cells', async (t) => {
  const source = new HongguoSource();
  const request = t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        show_type: 612,
        cell_name: '系列剧',
      }, {
        show_type: 612,
        cell_name: '系列剧',
        lynx_data: '{invalid json',
      }, {
        show_type: 612,
        cell_name: '热门推荐',
        book_id: 'regular-cell-with-card-show-type',
        video_detail: { series_title: '常规结果兜底', episode_cnt: 12 },
        video_data: { episode_cnt: 12 },
      }, {
        show_type: 612,
        cell_name: '其他版本',
        lynx_data: '{"cell_data":[{"video_data":[',
      }, {
        show_type: 612,
        cell_name: '其他版本',
        lynx_data: {
          cell_data: [{
            video_data: [{
              title: '缺剧集ID',
              episode_cnt: 10,
            }, {
              series_id: 'missing-title',
              episode_cnt: 10,
            }, {
              series_id: 'missing-count',
              title: '缺集数',
            }],
          }, {
            video_data: {
              series_id: 'valid-embedded',
              title: '有效内嵌条目',
              episode_cnt: 16,
              video_detail: { series_title: '有效内嵌条目', episode_cnt: 16 },
            },
          }],
        },
      }],
      has_more: false,
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when a valid app result exists');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map(item => item.seriesId), [
      'regular-cell-with-card-show-type',
      'valid-embedded',
    ]);
    assert.equal(results[0].name, '常规结果兜底');
    assert.equal(request.mock.callCount(), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search filters collections embedded in aggregate cards', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        show_type: 612,
        cell_name: '系列剧',
        lynx_data: {
          cell_data: [{
            video_data: [{
              series_id: 'embedded-collection-type',
              title: '合集类型',
              content_type: 1003,
              episode_cnt: 20,
              video_detail: { series_title: '合集类型', episode_cnt: 20 },
            }, {
              series_id: 'embedded-collection-tag',
              title: '合集标签',
              content_type: 1004,
              episode_cnt: 20,
              tag_info: { text: ' 合 集 ' },
              video_detail: { series_title: '合集标签', episode_cnt: 20 },
            }, {
              series_id: 'embedded-collection-detail-tag',
              title: '详情合集标签',
              content_type: 1004,
              episode_cnt: 20,
              video_detail: {
                series_title: '详情合集标签',
                episode_cnt: 20,
                tag_info: { text: '合集' },
              },
            }, {
              series_id: 'embedded-short-drama',
              title: '正常短剧',
              content_type: 1004,
              episode_cnt: 20,
              video_detail: { series_title: '正常短剧', episode_cnt: 20 },
            }],
          }],
        },
      }],
      has_more: false,
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when embedded short dramas exist');
  try {
    const results = await source.search('短剧');
    assert.deepEqual(results.map(item => item.seriesId), ['embedded-short-drama']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo app search caps aggregate card candidates at MAX_SEARCH_ITEMS', async (t) => {
  const source = new HongguoSource();
  const request = t.mock.method(source, 'request', async () => ({
    search_tabs: [{
      data: [{
        show_type: 612,
        cell_name: '系列剧',
        lynx_data: {
          cell_data: [{
            video_data: Array.from({ length: 25 }, (_, index) => ({
              series_id: `81000000000000${String(index).padStart(4, '0')}`,
              title: `第${index + 1}季`,
              episode_cnt: 10,
              video_detail: { series_title: `第${index + 1}季`, episode_cnt: 10 },
            })),
          }],
        },
      }],
      has_more: true,
      next_offset: 10,
      passback: '10',
      search_id: 'fixture',
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when aggregate candidates exist');
  try {
    const results = await source.search('持械入宋');
    assert.equal(results.length, 20);
    assert.deepEqual(
      results.map(item => item.seriesId),
      Array.from({ length: 20 }, (_, index) => `81000000000000${String(index).padStart(4, '0')}`),
    );
    assert.equal(request.mock.callCount(), 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo web search is a fallback and sends browser headers', async (t) => {
  const source = new HongguoSource();
  const appRequest = t.mock.method(source, 'request', async () => ({ search_tabs: [] }));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: { ...options.headers } });
    return {
      ok: true,
      status: 200,
      url: String(url),
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({
        searchList: [{
          video_data: {
            series_id: '7699120345449499672',
            series_title: '全员请长假，我反手注销了公司',
            episode_cnt: 95,
            create_time: '1792591145',
          },
        }],
      }),
    };
  };

  try {
    const results = await source.search('逆转');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].seriesId, '7699120345449499672');
    assert.strictEqual(results[0].name, '全员请长假，我反手注销了公司');
    assert.strictEqual(results[0].episodeCount, 95);
    assert.equal(appRequest.mock.callCount(), 2);

    assert.ok(calls.length > 0);
    for (const call of calls) {
      assert.match(call.url, /^https:\/\/hongguoduanju\.com\/api\/search\/result\//);
      assert.match(call.headers['user-agent'], /^Mozilla\/5\.0/);
      assert.doesNotMatch(call.headers['user-agent'], /com\.phoenix\.read/);
      assert.strictEqual(call.headers.referer, 'https://hongguoduanju.com/');
      assert.strictEqual(call.headers.accept, 'application/json, text/plain, */*');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo web search filters explicitly marked collection results', async (t) => {
  const source = new HongguoSource();
  const appRequest = t.mock.method(source, 'request', async () => ({ search_tabs: [] }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    url: String(url),
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify({
      searchList: [{
        video_data: {
          series_id: 'collection-by-type',
          series_title: '潮与虎',
          episode_cnt: 71,
          content_type: 1003,
        },
      }, {
        video_data: {
          series_id: 'collection-by-tag',
          series_title: '凡人修仙传',
          episode_cnt: 12,
          content_type: 1001,
          tag_info: { text: '合集' },
        },
      }, {
        video_data: {
          series_id: 'short-drama',
          series_title: '请君入我怀',
          episode_cnt: 62,
          content_type: 1,
        },
      }],
    }),
  });
  try {
    const results = await source.search('请君入我怀');
    assert.deepEqual(results.map((item) => item.seriesId), ['short-drama']);
    assert.equal(appRequest.mock.callCount(), 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo SSR search fallback sends browser headers for HTML', async (t) => {
  const source = new HongguoSource();
  const appRequest = t.mock.method(source, 'request', async () => ({ search_tabs: [] }));
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), headers: { ...options.headers } });
    if (String(url).includes('/api/search/result/')) {
      return {
        ok: false,
        status: 403,
        url: String(url),
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({ code: 'search_rejected' }),
      };
    }
    return {
      ok: true,
      status: 200,
      url: String(url),
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => '<script>{"searchList":[{"video_data":{"series_id":"7450384880434678809",' +
        '"series_title":"逆转","episode_cnt":100,"create_time":"1734677907"}}]}</script>',
    };
  };

  try {
    const results = await source.search('逆转');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].seriesId, '7450384880434678809');
    assert.strictEqual(calls.length, 2);
    assert.equal(appRequest.mock.callCount(), 2);

    const fallbackCall = calls[1];
    assert.match(fallbackCall.url, /^https:\/\/hongguoduanju\.com\/search\//);
    assert.match(fallbackCall.headers['user-agent'], /^Mozilla\/5\.0/);
    assert.strictEqual(fallbackCall.headers.referer, 'https://hongguoduanju.com/');
    assert.strictEqual(
      fallbackCall.headers.accept,
      'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// 以下为红果源的纯函数用例：签名算法、gorgon 种子与剧集/全集 ID 编解码，全部离线。
test('hongguo suggest search fills candidates when app search returns no tabs', async (t) => {
  const source = new HongguoSource();
  const calls = [];
  const request = t.mock.method(source, 'request', async (_method, path, options = {}) => {
    calls.push({ path, extraQuery: options.extraQuery });
    if (path === '/reading/bookapi/search/tab/v') return { search_tabs: [] };
    if (path === '/reading/bookapi/search/suggest/v') {
      if (options.extraQuery.q === '持械入宋第') return { data: { query_result_v2: [] } };
      if (options.extraQuery.q === '持械入宋：第') return { data: { query_result_v2: [] } };
      return {
        data: {
          query_result_v2: [{
            name: '持械入宋：第一季',
            keyword: '7671966197985856536',
            video_data: {
              episode_cnt: 100,
              content_type: 1004,
              create_time: '1730000000',
              cover: '//p.example.com/a.jpg',
            },
          }, {
            name: '持械入宋第二季',
            keyword: '7675687876633316377',
            video_data: { content_type: 1004 },
          }],
        },
      };
    }
    assert.fail('unexpected request path ' + path);
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map((item) => item.seriesId), [
      '7671966197985856536',
      '7675687876633316377',
    ]);
    assert.deepEqual(results.map((item) => item.name), ['持械入宋：第一季', '持械入宋第二季']);
    assert.deepEqual(results.map((item) => item.episodeCount), [100, 0]);
    assert.strictEqual(results[0].imageUrl, 'https://p.example.com/a.jpg');
    assert.strictEqual(results[0].year, 2024);
    assert.deepEqual(calls.map((call) => call.path), [
      '/reading/bookapi/search/tab/v',
      '/reading/bookapi/search/suggest/v',
      '/reading/bookapi/search/suggest/v',
      '/reading/bookapi/search/suggest/v',
    ]);
    assert.deepEqual(calls[1].extraQuery.q, '持械入宋');
    assert.deepEqual(calls[2].extraQuery.q, '持械入宋第');
    assert.deepEqual(calls[3].extraQuery.q, '持械入宋：第');
    assert.equal(request.mock.callCount(), 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest search filters collections, search terms and duplicates', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'request', async (_method, path) => {
    if (path === '/reading/bookapi/search/tab/v') return { search_tabs: [] };
    return {
      data: {
        query_result_v2: [{
          name: '凡人修仙传',
          keyword: '7685678098913709080',
          video_data: { content_type: 1003, episode_cnt: 20 },
        }, {
          name: '潮与虎',
          keyword: '7700000000000000001',
          video_data: { content_type: 1001, tag_info: { text: ' 合 集 ' }, episode_cnt: 5 },
        }, {
          name: '持械入宋：第十二季',
          keyword: '1_2fa90b1c9d',
          video_data: { episode_cnt: 12 },
        }, {
          keyword: '7699999999999999999',
          video_data: { episode_cnt: 12 },
        }, {
          name: '持械入宋：第五季',
          keyword: '7683455900727659545',
          video_data: { content_type: 1004 },
        }, {
          name: '持械入宋：第五季（重复）',
          keyword: '7683455900727659545',
          video_data: { content_type: 1004 },
        }],
      },
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map((item) => item.seriesId), ['7683455900727659545']);
    assert.deepEqual(results.map((item) => item.name), ['持械入宋：第五季']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest search empty or rejected payload falls back to web search', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'request', async (_method, path) => {
    if (path === '/reading/bookapi/search/tab/v') throw new Error('接口返回空响应 (HTTP 200)');
    return { data: { query_result_v2: 'unexpected' } };
  });
  const originalFetch = globalThis.fetch;
  let appSearchAttempts = 0;
  globalThis.fetch = async (url) => {
    if (!String(url).includes('/api/search/result/')) throw new Error('unexpected web url');
    appSearchAttempts++;
    return {
      ok: true,
      status: 200,
      url: String(url),
      headers: new Headers({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({
        searchList: [{
          video_data: {
            series_id: '7699120345449499672',
            series_title: '持械入宋：第一季',
            episode_cnt: 100,
            create_time: '1792591145',
          },
        }],
      }),
    };
  };
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map((item) => item.seriesId), ['7699120345449499672']);
    assert.ok(appSearchAttempts > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest search caps candidates at MAX_SEARCH_ITEMS', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'request', async (_method, path) => {
    if (path === '/reading/bookapi/search/tab/v') return { search_tabs: [] };
    return {
      data: {
        query_result_v2: Array.from({ length: 25 }, (_, index) => ({
          name: '持械入宋第' + (index + 1) + '季',
          keyword: String(8100000000000000000n + BigInt(index)),
          video_data: { content_type: 1004 },
        })),
      },
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('持械入宋');
    assert.equal(results.length, 20);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest search expands missing seasons for a multi-season series', async (t) => {
  const source = new HongguoSource();
  const queries = [];
  t.mock.method(source, 'request', async (_method, path, options = {}) => {
    if (path === '/reading/bookapi/search/tab/v') throw new Error('接口返回空响应 (HTTP 200)');
    const query = options.extraQuery.q;
    queries.push(query);
    if (query === '持械入宋') {
      return {
        data: {
          query_result_v2: [{
            name: '持械入宋：第一季',
            keyword: '7671966197985856536',
            video_data: { content_type: 1004 },
          }, {
            name: '持械入宋第二季',
            keyword: '7675687876633316377',
            video_data: { content_type: 1004 },
          }, {
            name: '持械入宋：第三季',
            keyword: '7678620970638134334',
            video_data: { content_type: 1004 },
          }, {
            name: '持械入宋：宣和铁骑第二季',
            keyword: '7669326837289339928',
            video_data: { content_type: 1004 },
          }],
        },
      };
    }
    assert.ok(['持械入宋第', '持械入宋：第'].includes(query), `unexpected expansion query ${query}`);
    if (query === '持械入宋：第') {
      return {
        data: {
          query_result_v2: [{
            name: '持械入宋：第二季',
            keyword: '7676706788724460568',
            video_data: { content_type: 1004 },
          }],
        },
      };
    }
    return {
      data: {
        query_result_v2: [{
          name: '持械入宋：第四季',
          keyword: '7680845974494776345',
          video_data: { content_type: 1004 },
        }, {
          name: '持械入宋：第一季',
          keyword: '7671966197985856536',
          video_data: { content_type: 1004 },
        }, {
          name: '持械入宋：第十季',
          keyword: '7697209269287914521',
          video_data: { content_type: 1004 },
        }],
      },
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map((item) => item.seriesId), [
      '7671966197985856536',
      '7675687876633316377',
      '7678620970638134334',
      '7669326837289339928',
      '7680845974494776345',
      '7697209269287914521',
      '7676706788724460568',
    ]);
    assert.deepEqual(queries.slice().sort(), ['持械入宋', '持械入宋第', '持械入宋：第'].sort());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest search skips season expansion when the query is not a series', async (t) => {
  const source = new HongguoSource();
  const queries = [];
  t.mock.method(source, 'request', async (_method, path, options = {}) => {
    if (path === '/reading/bookapi/search/tab/v') return { search_tabs: [] };
    queries.push(options.extraQuery.q);
    return {
      data: {
        query_result_v2: [{
          name: '凡人修仙传：我有一尊造化仙鼎',
          keyword: '7714688790358412350',
          video_data: { content_type: 1 },
        }, {
          name: '凡人修仙传奇之韩立',
          keyword: '7451587023011318808',
          video_data: { content_type: 1 },
        }, {
          name: '凡人修仙传：外门杂役第一季',
          keyword: '7700446963799428121',
          video_data: { content_type: 1 },
        }, {
          name: '凡人修仙传：第二季',
          keyword: '7710582996796984345',
          video_data: { content_type: 1 },
        }],
      },
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('凡人修仙传');
    assert.equal(results.length, 4);
    assert.deepEqual(queries, ['凡人修仙传']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo suggest season expansion keeps results when the extra query fails', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'request', async (_method, path, options = {}) => {
    if (path === '/reading/bookapi/search/tab/v') return { search_tabs: [] };
    const query = options.extraQuery.query;
    if (query === '持械入宋第') throw new Error('补查接口异常');
    return {
      data: {
        query_result_v2: [{
          name: '持械入宋：第一季',
          keyword: '7671966197985856536',
          video_data: { content_type: 1004 },
        }, {
          name: '持械入宋：第二季',
          keyword: '7676706788724460568',
          video_data: { content_type: 1004 },
        }],
      },
    };
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('web fallback must not run when suggest returns candidates');
  try {
    const results = await source.search('持械入宋');
    assert.deepEqual(results.map((item) => item.seriesId), [
      '7671966197985856536',
      '7676706788724460568',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('hongguo createArgus 注入随机数后稳定，随 query/stub/时间戳变化', () => {
  // argusProtobuf 内部有随机字段（可签次数与随机值），注入 argusRandom/argusSignCount 后整体可复现
  const fixed = { argusRandom: 0x11223344, argusSignCount: 4 };
  const query = '/api/v1/episode';
  const stub = 'a'.repeat(32);
  const first = createArgus(query, stub, 1700000000, fixed);
  assert.match(first, /^[A-Za-z0-9+/]+={0,2}$/, '输出为 base64');
  assert.strictEqual(createArgus(query, stub, 1700000000, fixed), first, '同入参同注入随机数必须得到同一签名');
  assert.notStrictEqual(createArgus('/api/v1/other', stub, 1700000000, fixed), first, 'query 参与签名');
  assert.notStrictEqual(createArgus(query, 'b'.repeat(32), 1700000000, fixed), first, 'stub 参与签名');
  assert.notStrictEqual(createArgus(query, stub, 1700000001, fixed), first, '时间戳参与签名');
  assert.notStrictEqual(createArgus(query, stub, 1700000000, { ...fixed, argusRandom: 0x55667788 }), first,
    '注入的随机值参与签名');
});

test('hongguo createLadon 注入随机前缀后确定，且校验前缀长度', () => {
  const options = { ladonRandom: [1, 2, 3, 4] };
  const first = createLadon(1700000000, 12345, options);
  assert.strictEqual(createLadon(1700000000, 12345, options), first, '同入参同随机前缀必须稳定');
  assert.notStrictEqual(createLadon(1700000000, 54321, options), first, 'aid 参与加密');
  assert.notStrictEqual(createLadon(1700000001, 12345, options), first, '时间戳参与加密');
  assert.notStrictEqual(createLadon(1700000000, 12345, { ladonRandom: [1, 2, 3, 5] }), first, '随机前缀参与加密');
  assert.match(first, /^[A-Za-z0-9+/]+={0,2}$/, '输出为 base64');
  assert.throws(() => createLadon(1700000000, 12345, { ladonRandom: [1, 2, 3] }), RangeError,
    '随机前缀必须是 4 字节');
});

test('hongguo buildGorgonSeed 生成 20 字节种子并校验 khronos', () => {
  const url = 'https://api.hongguoduanju.com/api/v1/episode?aid=123&vid=456';
  const seed = buildGorgonSeed(url, { headers: {}, body: null, khronos: 1700000000 });
  assert.ok(seed instanceof Uint8Array);
  assert.strictEqual(seed.length, 20, 'query(4) + body(4) + cookie(4) + 固定 4 + 时间戳(4)');
  assert.strictEqual(Buffer.from(seed.slice(16)).toString('hex'), (1700000000 >>> 0).toString(16).padStart(8, '0'),
    '末尾 4 字节为大端 khronos');
  assert.strictEqual(Buffer.from(buildGorgonSeed(url, { headers: {}, body: null, khronos: 1700000000 })).toString('hex'),
    Buffer.from(seed).toString('hex'), '同入参稳定');

  const withStub = buildGorgonSeed(url, { headers: { 'x-ss-stub': 'c'.repeat(32) }, body: null, khronos: 1700000000 });
  assert.notStrictEqual(Buffer.from(withStub).toString('hex'), Buffer.from(seed).toString('hex'), 'stub 参与种子');
  const withBody = buildGorgonSeed(url, { headers: {}, body: '{"a":1}', khronos: 1700000000 });
  assert.notStrictEqual(Buffer.from(withBody).toString('hex'), Buffer.from(seed).toString('hex'), 'body 摘要参与种子');
  const withCookie = buildGorgonSeed(url, { headers: { cookie: 'sid=abc' }, body: null, khronos: 1700000000 });
  assert.notStrictEqual(Buffer.from(withCookie).toString('hex'), Buffer.from(seed).toString('hex'), 'cookie 摘要参与种子');

  for (const khronos of [-1, 1.5, 0x1_0000_0000, '1700000000', null, undefined]) {
    assert.throws(() => buildGorgonSeed(url, { khronos }), RangeError, `khronos=${String(khronos)} 非法`);
  }
});

test('hongguo transformGorgonSeed 产出 26 字节并回填 header 字段', () => {
  const seed = new Uint8Array(20).map((_, i) => i + 1);
  const out = transformGorgonSeed(seed, { headerByte2: 0x21, headerByte3: 0xe3, parameter: 0x1234 });
  assert.strictEqual(out.length, 26, '6 字节头 + 20 字节载荷');
  assert.deepStrictEqual(Array.from(out.slice(0, 6)), [0x84, 0x04, 0x21, 0xe3, 0x34, 0x12], '头部为大端 parameter');
  assert.strictEqual(Buffer.from(out).toString('hex'),
    Buffer.from(transformGorgonSeed(seed, { headerByte2: 0x21, headerByte3: 0xe3, parameter: 0x1234 })).toString('hex'),
    '同入参稳定');
  assert.notStrictEqual(Buffer.from(transformGorgonSeed(seed, { headerByte2: 0x22, headerByte3: 0xe3 })).toString('hex'),
    Buffer.from(out).toString('hex'), 'headerByte2 参与变换');
  assert.notStrictEqual(Buffer.from(transformGorgonSeed(seed, { headerByte2: 0x21, headerByte3: 0xe4 })).toString('hex'),
    Buffer.from(out).toString('hex'), 'headerByte3 参与变换');
  assert.throws(() => transformGorgonSeed(new Uint8Array(19), {}), TypeError, '种子必须是 20 字节');
});

test('hongguo signHongguoRequest 生成四个签名头且参数可复现', () => {
  const url = 'https://api.hongguoduanju.com/api/v1/episode?aid=123456&vid=789';
  // X-Argus / X-Ladon 内部含随机字段，注入后整个签名集合可完整复现
  const options = {
    timestamp: 1700000000, headerByte2: 0x21, headerByte3: 0xe3,
    ladonRandom: [9, 8, 7, 6], argusRandom: 0x11223344, argusSignCount: 4,
  };
  const headers = signHongguoRequest(url, options);
  assert.deepStrictEqual(Object.keys(headers).sort(),
    ['X-Argus', 'X-Gorgon', 'X-Khronos', 'X-Ladon'], '四个签名头缺一不可');
  assert.strictEqual(headers['X-Khronos'], '1700000000');
  assert.match(headers['X-Gorgon'], /^[0-9a-f]{52}$/, 'X-Gorgon 为 26 字节十六进制');
  assert.match(headers['X-Argus'], /^[A-Za-z0-9+/]+={0,2}$/);
  assert.deepStrictEqual(signHongguoRequest(url, options), headers, '同入参同注入随机数必须完全复现');

  assert.notStrictEqual(signHongguoRequest(url, { ...options, parameter: 7 })['X-Gorgon'], headers['X-Gorgon'],
    'parameter 影响 X-Gorgon');
  assert.throws(() => signHongguoRequest('https://api.hongguoduanju.com/api/v1/episode?vid=789', options),
    TypeError, '缺少数值 aid 时必须报错');
  assert.throws(() => signHongguoRequest(url, { timestamp: -1 }), RangeError, '时间戳必须是无符号 32 位');
});

test('hongguo 剧集/全集 ID 编解码往返（含特殊字符与偏移后缀）', () => {
  const episodeId = createHongguoEpisodeId('series-1', 'vid-1', 60.9);
  assert.strictEqual(episodeId, 'hongguo:v1:series-1:vid-1:60', '时长向下取整');
  assert.deepStrictEqual(parseHongguoEpisodeId(episodeId), { seriesId: 'series-1', vid: 'vid-1', duration: 60 });
  assert.deepStrictEqual(parseHongguoEpisodeId(`${episodeId}#seg-2`), { seriesId: 'series-1', vid: 'vid-1', duration: 60 },
    '解析时忽略 # 之后的定位信息');
  assert.deepStrictEqual(parseHongguoEpisodeId(createHongguoEpisodeId('剧名:特别篇', 'vid:1', -5)),
    { seriesId: '剧名:特别篇', vid: 'vid:1', duration: 0 }, '特殊字符需转义，负时长归零');

  const seriesId = createHongguoSeriesId('series:1');
  assert.strictEqual(seriesId, 'hongguo:series:v1:series%3A1');
  assert.deepStrictEqual(parseHongguoSeriesId(seriesId), { seriesId: 'series:1' });
  assert.strictEqual(isHongguoSeriesId(seriesId), true);
  assert.strictEqual(isHongguoSeriesId(episodeId), false, '剧集 ID 不是全集 ID');
  assert.strictEqual(isHongguoSeriesId('random'), false);

  assert.throws(() => parseHongguoEpisodeId('hongguo:v1:a:b'), /无效的红果剧集 ID/);
  assert.throws(() => parseHongguoEpisodeId(''), /无效的红果剧集 ID/);
  assert.throws(() => parseHongguoSeriesId('hongguo:v1:a:b:1'), /无效的红果全集 ID/);
});

test('hongguo parseHongguoPlayerUrl 支持播放页、剧集 ID 与偏移后缀', () => {
  const playerUrl = 'https://www.hongguoduanju.com/player/1234/5678/?foo=bar#hash';
  assert.deepStrictEqual(parseHongguoPlayerUrl(playerUrl), { seriesId: '1234', vid: '5678' });
  assert.deepStrictEqual(parseHongguoPlayerUrl('http://hongguoduanju.com:8080/player/1234/5678'),
    { seriesId: '1234', vid: '5678' }, '支持 http、自定义端口与省略 www');

  const episodeId = createHongguoEpisodeId('series-1', 'vid-1', 60);
  assert.deepStrictEqual(parseHongguoPlayerUrl(episodeId), { seriesId: 'series-1', vid: 'vid-1' });
  for (const suffix of ['@90', '@%50', '@-30', '@% -30'.replace(' ', '')]) {
    assert.deepStrictEqual(parseHongguoPlayerUrl(`${playerUrl}${suffix}`), { seriesId: '1234', vid: '5678' },
      `偏移后缀 ${suffix} 不参与解析`);
  }

  assert.strictEqual(isHongguoPlayerUrl(playerUrl), true);
  assert.strictEqual(isHongguoPlayerUrl('https://example.com/player/1/2'), false);
  assert.strictEqual(isHongguoPlayerUrl(''), false);
  assert.throws(() => parseHongguoPlayerUrl('https://www.hongguoduanju.com/player/1234'), /无效的红果短剧播放链接/);
});

test('hongguo parseHongguoPlaybackHint 识别 Rex 原生播放地址', () => {
  assert.deepStrictEqual(parseHongguoPlaybackHint('hguo:7676706788724460568|2|32'),
    { seriesId: '7676706788724460568' });
  assert.deepStrictEqual(parseHongguoPlaybackHint('hongguo:7676706788724460568'),
    { seriesId: '7676706788724460568' });
  assert.deepStrictEqual(parseHongguoPlaybackHint('https://hongguoduanju.com/player/1234/5678'),
    { seriesId: '1234', vid: '5678' });
  assert.equal(parseHongguoPlaybackHint('https://v.qq.com/x/cover/example.html'), null);
});

test('hongguo search 优先使用播放链接提示的剧集 ID', async (t) => {
  const source = new HongguoSource();
  t.mock.method(source, 'getEpisodes', async (seriesId) => {
    assert.equal(seriesId, '7676706788724460568');
    return {
      episodes: [{ index: 1, vid: '7000000000000000001', duration: 60 }],
      totalCount: 100,
      year: 2026,
      imageUrl: 'https://example.test/cover.jpg',
    };
  });
  const results = await source.search('持械入宋：第二季', { seriesId: '7676706788724460568' });
  assert.deepStrictEqual(results, [{
    seriesId: '7676706788724460568',
    name: '持械入宋：第二季',
    episodeCount: 100,
    score: '',
    year: 2026,
    imageUrl: 'https://example.test/cover.jpg',
  }]);
});

test('hongguo getEpisodes keeps the SSR total when vid_list only contains free episodes', async () => {
  const originalFetch = globalThis.fetch;
  const seriesId = '7671966197985856536';
  const html = `<script>{"seriesDetail":{"episode_cnt":100,"accessible_episode_cnt":5,"series_name":"持械入宋：第一季","series_cover":"https://example.test/cover.jpg","series_episode_info":{"episode_cnt":100,"episode_total_cnt":100,"series_status":1},"vid_list":["7000000000000000001","7000000000000000002","7000000000000000003","7000000000000000004","7000000000000000005"]}}</script>`;
  globalThis.fetch = async (url) => {
    if (String(url).includes(`/detail?series_id=${seriesId}`)) {
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).includes('/novel/player/multi_video_detail/v1/')) {
      return new Response('', { status: 200 });
    }
    throw new Error(`Unexpected Hongguo request: ${url}`);
  };

  try {
    const details = await hongguoSource.getEpisodes(seriesId);
    assert.equal(details.episodes.length, 100);
    assert.equal(details.episodes[69].index, 70);
    assert.equal(details.episodes[69].vid, '__unresolved__');
    assert.equal(details.resolvedCount, 5);
    assert.equal(details.source, 'ssr');
  } finally {
    globalThis.fetch = originalFetch;
    hongguoSource.episodeListCache.delete(seriesId);
  }
});

test('hongguo getEpisodes preserves encrypted SSR v1 vids for the web danmaku API', async () => {
  const originalFetch = globalThis.fetch;
  const seriesId = '7671966197985856538';
  const html = `<script>{"seriesDetail":{"episode_cnt":100,"accessible_episode_cnt":5,"series_name":"持械入宋：第一季","series_cover":"https://example.test/cover.jpg","series_episode_info":{"episode_cnt":100,"episode_total_cnt":100,"series_status":1},"vid_list":["v1_abc","v1_def","v1_ghi","v1_jkl","v1_mno"]}}</script>`;
  globalThis.fetch = async (url) => {
    if (String(url).includes(`/detail?series_id=${seriesId}`)) {
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).includes('/novel/player/multi_video_detail/v1/')) {
      return new Response('', { status: 200 });
    }
    throw new Error(`Unexpected Hongguo request: ${url}`);
  };

  try {
    const details = await hongguoSource.getEpisodes(seriesId);
    assert.equal(details.episodes.length, 100);
    assert.equal(details.episodes[0].vid, 'v1_abc');
    assert.equal(details.episodes[0].webVid, 'v1_abc');
    assert.equal(details.episodes[69].vid, '__unresolved__');
    assert.equal(details.resolvedCount, 5);
    assert.equal(details.source, 'ssr');
  } finally {
    globalThis.fetch = originalFetch;
    hongguoSource.episodeListCache.delete(seriesId);
  }
});

test('hongguo signed detail uses Widget.http without losing headers or double-encoding the body', async () => {
  const originalFetch = globalThis.fetch;
  const originalWidget = globalThis.Widget;
  const seriesId = '7671966197985856539';
  const html = `<script>{"seriesDetail":{"episode_cnt":100,"accessible_episode_cnt":5,"series_cover":"https://example.test/cover.jpg","series_episode_info":{"episode_cnt":100,"episode_total_cnt":100},"vid_list":["v1_abc","v1_def","v1_ghi","v1_jkl","v1_mno"]}}</script>`;
  const videoList = Array.from({ length: 100 }, (_, index) => ({
    vid: `70000000000000${String(index + 1).padStart(5, '0')}`,
    vid_index: index + 1,
    duration: index === 69 ? 60 : 90,
    comment_count: index === 69 ? 1037 : 2,
  }));
  const calls = [];
  globalThis.fetch = async (url) => {
    assert.doesNotMatch(String(url), /fqnovel/);
    if (String(url).includes(`/detail?series_id=${seriesId}`)) {
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    throw new Error(`Unexpected fetch request: ${url}`);
  };
  globalThis.Widget = {
    http: {
      post: async (url, body, options) => {
        calls.push({ url, body, options });
        return {
          status: 200,
          data: {
            code: 0,
            data: {
              [seriesId]: {
                video_data: {
                  episode_cnt: 100,
                  create_time: '1790000000',
                  series_cover: 'https://example.test/api-cover.jpg',
                  video_list: videoList,
                },
              },
            },
          },
        };
      },
    },
  };

  try {
    const details = await hongguoSource.getEpisodes(seriesId);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /multi_video_detail/);
    assert.equal(typeof calls[0].body, 'string');
    const parsedBody = JSON.parse(calls[0].body);
    assert.equal(parsedBody.series_id, seriesId);
    assert.equal(calls[0].body, JSON.stringify(parsedBody), 'request body must stay as one raw JSON string');
    for (const header of ['x-ss-stub', 'X-Argus', 'X-Gorgon', 'X-Khronos', 'X-Ladon']) {
      assert.ok(calls[0].options.headers[header], `${header} must be forwarded to Widget.http`);
    }
    assert.equal(details.episodes.length, 100);
    assert.equal(details.episodes[0].vid, videoList[0].vid);
    assert.equal(details.episodes[0].webVid, 'v1_abc');
    assert.equal(details.episodes[69].vid, '7000000000000000070');
    assert.equal(details.episodes[69].duration, 60);
    assert.equal(details.episodes[69].commentCount, 1037);
    assert.equal(details.resolvedCount, 100);
    assert.equal(details.source, 'api');
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
    hongguoSource.episodeListCache.delete(seriesId);
  }
});

test('hongguo v1 web tokens fetch, paginate, and dedupe PC danmaku', async () => {
  const originalFetch = globalThis.fetch;
  const originalWidget = globalThis.Widget;
  const seriesId = '7671966197985856540';
  const webVid = 'v1_web-token';
  const requests = [];
  globalThis.fetch = async (url) => {
    throw new Error(`Unexpected fetch request: ${url}`);
  };
  globalThis.Widget = {
    http: {
      get: async (url) => {
        const parsed = new URL(url);
        const startTime = Number(parsed.searchParams.get('start_time'));
        requests.push({
          itemId: parsed.searchParams.get('item_id'),
          startTime,
          offset: parsed.searchParams.get('offset'),
        });
        const items = startTime === 0
          ? [
              { id: 'c1', offset_time_ms: '500', content: '网页弹幕一' },
              { id: 'c2', offset_time_ms: '1500', content: '网页弹幕二' },
              { id: 'c2', offset_time_ms: '1500', content: '网页弹幕二' },
            ]
          : [{ id: 'c3', offset_time_ms: '31000', content: '网页弹幕三' }];
        return {
          status: 200,
          data: {
            isSuccess: true,
            data: {
              items,
              has_more: true,
              next_offset: 0,
              next_query_time_ms: startTime === 0 ? '30000' : '60000',
            },
          },
        };
      },
    },
  };

  try {
    hongguoSource.commentWindowCache.clear();
    hongguoSource.pendingCommentWindows.clear();
    hongguoSource.durationCache.clear();
    hongguoSource.lastDanmu = [];
    const episodeId = createHongguoEpisodeId(seriesId, webVid, 60);
    const comments = await hongguoSource.getEpisodeDanmu(episodeId);
    assert.deepStrictEqual(comments.map(item => [item.commentId, item.offsetMs, item.text]), [
      ['c1', 500, '网页弹幕一'],
      ['c2', 1500, '网页弹幕二'],
      ['c3', 31000, '网页弹幕三'],
    ]);
    assert.deepStrictEqual(requests, [
      { itemId: webVid, startTime: 0, offset: '0' },
      { itemId: webVid, startTime: 30, offset: '0' },
    ]);

    const segments = await hongguoSource.getEpisodeDanmuSegments(episodeId);
    assert.equal(segments.duration, 60);
    assert.deepStrictEqual(segments.segmentList.map(item => [item.segment_start, item.segment_end]), [
      [0, 30],
      [30, 60],
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
    hongguoSource.commentWindowCache.clear();
    hongguoSource.pendingCommentWindows.clear();
    hongguoSource.durationCache.clear();
  }
});

test('hongguo unresolved episodes raise a named error with series context', async () => {
  hongguoSource.episodeListCache.clear();
  const seriesId = '7671966197985856541';
  const episodeId = createHongguoEpisodeId(seriesId, '__unresolved__', 0);
  await assert.rejects(
    () => hongguoSource.getEpisodeDanmuSegments(episodeId),
    (error) => {
      assert.ok(error instanceof HongguoEpisodeUnresolved);
      assert.equal(error.seriesId, seriesId);
      return /视频ID未解析/.test(error.message);
    },
  );
});

test('hongguo getEpisodes merges the signed API video list with SSR metadata', async () => {
  const originalFetch = globalThis.fetch;
  const seriesId = '7671966197985856537';
  const html = `<script>{"seriesDetail":{"episode_cnt":100,"accessible_episode_cnt":5,"series_name":"持械入宋：第一季","series_cover":"https://example.test/cover.jpg","series_episode_info":{"episode_cnt":100,"episode_total_cnt":100,"series_status":1},"vid_list":["v1_abc","v1_def","v1_ghi","v1_jkl","v1_mno"]}}</script>`;
  const videoList = Array.from({ length: 100 }, (_, index) => ({
    vid: `70000000000000${String(index + 1).padStart(5, '0')}`,
    vid_index: index + 1,
    duration: 60,
    comment_count: index === 69 ? 1037 : 1,
  }));
  globalThis.fetch = async (url) => {
    if (String(url).includes(`/detail?series_id=${seriesId}`)) {
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (String(url).includes('/novel/player/multi_video_detail/v1/')) {
      return new Response(JSON.stringify({
        code: 0,
        data: {
          [seriesId]: {
            video_data: {
              episode_cnt: 100,
              create_time: '1790000000',
              series_cover: 'https://example.test/api-cover.jpg',
              video_list: videoList,
            },
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected Hongguo request: ${url}`);
  };

  try {
    const details = await hongguoSource.getEpisodes(seriesId);
    assert.equal(details.episodes.length, 100);
    assert.equal(details.episodes[0].vid, '7000000000000000001', 'signed API vid takes precedence over SSR placeholder vid');
    assert.equal(details.episodes[0].duration, 60);
    assert.deepStrictEqual(details.episodes[69], {
      index: 70,
      vid: '7000000000000000070',
      webVid: '',
      title: '',
      duration: 60,
      commentCount: 1037,
      imageUrl: '',
      verified: true,
    });
    assert.equal(details.resolvedCount, 100);
    assert.equal(details.source, 'api');
  } finally {
    globalThis.fetch = originalFetch;
    hongguoSource.episodeListCache.delete(seriesId);
  }
});

test('hongguo signed API requests use an 8s per-host timeout within a 20s total budget', async (t) => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new HongguoSource();
  source.throttle = async () => {};
  const originalWidget = globalThis.Widget;
  t.after(() => {
    if (originalWidget === undefined) delete globalThis.Widget;
    else globalThis.Widget = originalWidget;
  });
  const timeouts = [];
  const hosts = [];
  globalThis.Widget = { http: { get: async (url, options) => {
    hosts.push(new URL(String(url)).host);
    timeouts.push(options.timeout);
    throw new Error('connect timeout');
  } } };

  await assert.rejects(source.request('GET', '/fixture'), /条线路均不可用/);
  // 5 条线路都试，但每条最多 8s（旧实现 30s × 5 串行约 160s 才失败）
  assert.equal(new Set(hosts).size, 5);
  assert.ok(timeouts.every(timeout => timeout > 0 && timeout <= 8_000), `timeouts: ${timeouts}`);
});

test('hongguo search registers device and sends install_id/ttreq cookie with light-sign headers', async t => {
  const { resetDeviceIdentity } = await import('../../utils/device-identity-util.js');
  const { resetHongguoRegisterCooldown } = await import('../../sources/hongguo.js');
  const { mockPublicDns, withMockFetch, mockJsonResponse } = await import('../helpers/context.js');
  mockPublicDns(t);
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'hongguo-identity-'));
  process.env.HONGGUO_DEVICE_FILE = join(dir, 'identity.json');
  resetDeviceIdentity('hongguo');
  resetHongguoRegisterCooldown();
  t.after(() => {
    delete process.env.HONGGUO_DEVICE_FILE;
    resetDeviceIdentity('hongguo');
    resetHongguoRegisterCooldown();
    rmSync(dir, { recursive: true, force: true });
  });

  const source = new HongguoSource();
  source.throttle = async () => {};
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push({ url: target, headers: init?.headers || {} });
    if (target.includes('/service/2/device_register/')) {
      return {
        ok: true, status: 200,
        headers: new Headers({ 'set-cookie': 'install_id=1905892595382586; ttreq=abc123' }),
        text: async () => JSON.stringify({
          device_id_str: '1905892595378490', install_id_str: '1905892595382586', klink_egdi: 'edg',
        }),
      };
    }
    if (target.includes('/reading/bookapi/search/tab/v')) return mockJsonResponse({ search_tabs: [] }, target);
    throw new Error(`unexpected fetch: ${target}`);
  };
  await withMockFetch(fetchImpl, () => source.request('GET', '/reading/bookapi/search/tab/v', {
    extraQuery: { query: '测试' },
  }));
  const registerCall = calls.find(call => call.url.includes('/service/2/device_register/'));
  assert.ok(registerCall);
  assert.match(registerCall.url, /req_id=/);
  const searchCall = calls.find(call => call.url.includes('/reading/bookapi/search/tab/v'));
  assert.equal(searchCall.headers.cookie, 'install_id=1905892595382586; ttreq=abc123');
  assert.match(searchCall.headers['x-reading-request'], /^\d+-\d+$/);
  assert.match(searchCall.headers['x-ss-req-ticket'], /^\d+$/);
  assert.equal(searchCall.headers.lc, 'cn-sh');
});

test('hongguo device registration failure enters cooldown instead of repeating on every request', async t => {
  const { resetDeviceIdentity } = await import('../../utils/device-identity-util.js');
  const { resetHongguoRegisterCooldown } = await import('../../sources/hongguo.js');
  const { mockPublicDns, withMockFetch, mockJsonResponse } = await import('../helpers/context.js');
  mockPublicDns(t);
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'hongguo-identity-'));
  process.env.HONGGUO_DEVICE_FILE = join(dir, 'identity.json');
  resetDeviceIdentity('hongguo');
  resetHongguoRegisterCooldown();
  t.after(() => {
    delete process.env.HONGGUO_DEVICE_FILE;
    resetDeviceIdentity('hongguo');
    resetHongguoRegisterCooldown();
    rmSync(dir, { recursive: true, force: true });
  });

  const source = new HongguoSource();
  source.throttle = async () => {};
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/service/2/device_register/')) {
      return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({}) };
    }
    if (target.includes('/reading/bookapi/search/tab/v')) return mockJsonResponse({ search_tabs: [] }, target);
    throw new Error(`unexpected fetch: ${target}`);
  };
  for (let i = 0; i < 2; i += 1) {
    await withMockFetch(fetchImpl, () => source.request('GET', '/reading/bookapi/search/tab/v', {
      extraQuery: { query: '测试' },
    }));
  }
  assert.equal(calls.filter(url => url.includes('/service/2/device_register/')).length, 3);
  assert.equal(calls.filter(url => url.includes('/reading/bookapi/search/tab/v')).length, 2);
});
