import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Globals } from '../../configs/globals.js';
import MaiduiduiSource, {
  SEARCH_EMPTY_RETRY_DELAYS_MS,
  SEARCH_MIN_INTERVAL_MS,
  resetSearchThrottle,
  setSearchSleep,
} from '../../sources/maiduidui.js';
import { mockJsonResponse, resetSearchState, withMockFetch } from '../helpers/context.js';

const searchUrl = 'https://www.mddcloud.com.cn/oweApi/search/searchAllResultNew';
const webSearchKey = '8a4af424bd714be5b2baacbe3cf5bbbe0131effeb92e99356ef1662884558f28';
const fixedTime = 1795920308501;

// 搜索退避在真实运行中需要等待十几秒到一分钟，用例只校验重试策略，统一替换为立即返回
function useInstantSearchSleep(t) {
  const waits = [];
  resetSearchThrottle();
  setSearchSleep(async milliseconds => {
    waits.push(milliseconds);
  });
  t.after(() => {
    setSearchSleep(null);
    resetSearchThrottle();
  });
  return waits;
}

test('maiduidui web search payload matches the official signature fixture and preserves raw keywords', context => {
  context.mock.method(Date, 'now', () => fixedTime);
  const source = new MaiduiduiSource();

  assert.deepEqual(source.getWebSearchPayload('寻秦记'), {
    time: fixedTime,
    sign: '8de057eaf5170f7ca625a475b00d8785',
    data: { keyWord: '寻秦记' },
    reqEncrypt: 0,
    respEncrypt: 0,
  });
  for (const keyword of ['寻秦记(粤)', 'A&B + #中文', '100%']) {
    const payload = source.getWebSearchPayload(keyword);
    const expected = createHash('md5').update(`time:${fixedTime}|privateKey:${webSearchKey}|data:keyWord=${keyword}&`).digest('hex');
    assert.equal(payload.sign, expected);
    assert.equal(payload.data.keyWord, keyword);
  }
});

test('maiduidui app requests generate a random deviceNum', () => {
  Globals.init({});
  const generated = new MaiduiduiSource();
  const deviceNum = generated.getPlayload('/api/vod/listVodSactions.action', { vodUuid: 'x' }).deviceNum;
  assert.match(deviceNum, /^[0-9A-F]{32}$/);
  assert.notEqual(deviceNum, '853BDD7A1DC011F1C341455071C03AEB');
});

test('maiduidui searches the web endpoint and maps item vodType rather than outer group type', async context => {
  Globals.init({});
  context.mock.method(Date, 'now', () => fixedTime);
  const source = new MaiduiduiSource();
  const payload = {
    msgType: 0,
    status: true,
    data: { searchResultList: [
      { type: 3, resultData: [
        { name: '寻秦记(粤)', uuid: 'series', vodType: 0, materialName: '奇幻', yearName: '2001', downImage: 'https://example.test/cover.jpg' },
        { name: '寻秦记电影', uuid: 'movie', vodType: '1' },
        { name: '寻秦记的秘密', uuid: 'variety', vodType: 2 },
        { name: '花絮', uuid: 'clip', vodType: 3 },
        { name: '未知类型', uuid: 'unknown', vodType: 99 },
        ...[undefined, null, '', ' ', false, {}].map(vodType => ({ name: '无效类型', uuid: 'invalid', vodType })),
        { uuid: 'no-name', vodType: 0 },
        { name: 'no-uuid', vodType: 0 },
        null,
      ] },
      null,
      { type: 4, resultData: {} },
    ] },
  };
  const calls = [];
  const results = await withMockFetch(async (url, options) => {
    calls.push({ url, options });
    return mockJsonResponse(payload, url);
  }, () => source.search('寻秦记'));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, searchUrl);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.match(calls[0].options.headers['User-Agent'], /^Mozilla\/5\.0 /);
  assert.equal(calls[0].options.headers['Origin'], 'https://www.mddcloud.com.cn');
  assert.equal(calls[0].options.headers['Referer'], 'https://www.mddcloud.com.cn/search?q=%E5%AF%BB%E7%A7%A6%E8%AE%B0');
  assert.equal(calls[0].options.headers['Cache-Control'], 'no-cache');
  assert.deepEqual(JSON.parse(calls[0].options.body), source.getWebSearchPayload('寻秦记'));
  assert.deepEqual(results, [
    { name: '寻秦记(粤)', type: '剧集', year: '2001', img: 'https://example.test/cover.jpg', url: 'series' },
    { name: '寻秦记电影', type: '电影', year: null, img: undefined, url: 'movie' },
    { name: '寻秦记的秘密', type: '综艺', year: null, img: undefined, url: 'variety' },
  ]);
});

test('maiduidui distinguishes empty searches from business errors and malformed responses', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  useInstantSearchSleep(context);
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  const cases = [
    { body: { msgType: 0, data: { searchResultList: [] } }, error: false, requests: SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1 },
    { body: { msgType: 0, data: { searchResultList: [{ resultData: [] }] } }, error: false, requests: SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1 },
    { body: { msgType: 1011, status: true, msg: '签名错误！', data: { searchResultList: [] } }, error: /1011.*签名错误/, requests: 1 },
    { body: { status: true, data: { searchResultList: [] } }, error: /msgType/, requests: 1 },
    { body: { msgType: 0, data: null }, error: /searchResultList/, requests: 1 },
    { body: { msgType: 0, data: { searchResultList: {} } }, error: /searchResultList/, requests: 1 },
    { body: '<html>gateway error</html>', error: /getMaiduiduiAnimes error/, requests: 1 },
  ];
  for (const { body, error, requests: requestsExpected } of cases) {
    const start = Globals.logBuffer.length;
    let requests = 0;
    assert.deepEqual(await withMockFetch(async url => {
      requests++;
      return mockJsonResponse(body, url);
    }, () => source.search('寻秦记')), []);
    assert.equal(requests, requestsExpected);
    const errors = Globals.logBuffer.slice(start).filter(entry => entry.level === 'error');
    if (error) assert.match(errors.map(entry => entry.message).join('\n'), error);
    else assert.deepEqual(errors, []);
  }
  assert.deepEqual(await withMockFetch(async () => { throw new Error('search unavailable'); }, () => source.search('寻秦记')), []);
  assert.match(Globals.logBuffer.at(-1).message, /search unavailable/);
});

test('maiduidui retries transient empty searches before returning no matches', async context => {
  Globals.init({ LOG_LEVEL: 'info' });
  useInstantSearchSleep(context);
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  let requests = 0;
  let logStart = 0;
  const results = await withMockFetch(async () => {
    requests++;
    if (requests === 1) {
      return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, searchUrl);
    }
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [
      { type: 3, resultData: [{ name: '寻秦记(普通话)', uuid: 'series', vodType: 0 }] },
    ] } }, searchUrl);
  }, () => source.search('寻秦记'));

  assert.equal(requests, 2);
  assert.deepEqual(results, [
    { name: '寻秦记(普通话)', type: '剧集', year: null, img: undefined, url: 'series' },
  ]);

  requests = 0;
  logStart = Globals.logBuffer.length;
  const recoveredAfterDegrade = await withMockFetch(async () => {
    requests++;
    if (requests <= 3) {
      return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, searchUrl);
    }
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [
      { type: 3, resultData: [{ name: '寻秦记(粤)', uuid: 'series', vodType: 0 }] },
    ] } }, searchUrl);
  }, () => source.search('寻秦记'));
  assert.equal(requests, 4);
  assert.equal(recoveredAfterDegrade.length, 1);
  assert.match(
    Globals.logBuffer.slice(logStart).map(entry => entry.message).join('\n'),
    /搜索找到 1 个有效结果（空结果重试 3 次后恢复）/,
  );

  requests = 0;
  logStart = Globals.logBuffer.length;
  const finalResults = await withMockFetch(async () => {
    requests++;
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, searchUrl);
  }, () => source.search('寻秦记'));
  assert.deepEqual(finalResults, []);
  assert.equal(requests, SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1);
  const emptyLogs = Globals.logBuffer.slice(logStart).map(entry => entry.message);
  SEARCH_EMPTY_RETRY_DELAYS_MS.forEach((delay, index) => {
    assert.match(emptyLogs.join('\n'), new RegExp(`上游搜索返回空 searchResultList（第 ${index + 1}/${SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1} 次），${delay}ms 后重试`));
  });
  assert.match(emptyLogs.join('\n'), new RegExp(`上游搜索连续 ${SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1} 次返回空 searchResultList \\(HTTP 200, msgType=0\\)`));
});

test('maiduidui backs off through IP rate limiting and recovers search results', async context => {
  Globals.init({ LOG_LEVEL: 'info' });
  const waits = useInstantSearchSleep(context);
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  let requests = 0;
  const logStart = Globals.logBuffer.length;

  const results = await withMockFetch(async () => {
    requests++;
    if (requests <= 2) {
      return {
        ok: false,
        status: 403,
        url: searchUrl,
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => '',
      };
    }
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [
      { type: 3, resultData: [{ name: '寻秦记(粤)', uuid: 'series', vodType: 0 }] },
    ] } }, searchUrl);
  }, () => source.search('寻秦记'));

  assert.equal(requests, 3);
  assert.deepEqual(results, [
    { name: '寻秦记(粤)', type: '剧集', year: null, img: undefined, url: 'series' },
  ]);
  assert.ok(waits.includes(SEARCH_EMPTY_RETRY_DELAYS_MS[0]));
  assert.ok(waits.includes(SEARCH_EMPTY_RETRY_DELAYS_MS[1]));
  const logs = Globals.logBuffer.slice(logStart).map(entry => entry.message).join('\n');
  assert.match(logs, /网页搜索被限流 \(HTTP 403\)，600ms 后重试（第 1\/\d+ 次）/);
  assert.match(logs, /搜索找到 1 个有效结果（空结果重试 2 次后恢复）/);
});

test('maiduidui reports the IP rate limit instead of degrading to an empty result', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  const waits = useInstantSearchSleep(context);
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  let requests = 0;

  const results = await withMockFetch(async () => {
    requests++;
    return {
      ok: false,
      status: 403,
      url: searchUrl,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => '',
    };
  }, () => source.search('寻秦记'));

  assert.deepEqual(results, []);
  assert.equal(requests, SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1);
  assert.deepEqual(waits, SEARCH_EMPTY_RETRY_DELAYS_MS);
  const errors = Globals.logBuffer.filter(entry => entry.level === 'error').map(entry => entry.message).join('\n');
  assert.match(errors, /403.*按出口 IP 限流/);
});

test('maiduidui throttles consecutive web searches to avoid triggering the IP rate limit', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  context.mock.method(globalThis, 'setTimeout', () => 0);
  const waits = useInstantSearchSleep(context);
  let now = 1_800_000_000_000;
  context.mock.method(Date, 'now', () => now);

  await withMockFetch(async url => mockJsonResponse({ msgType: 0, data: { searchResultList: [
    { type: 3, resultData: [{ name: '寻秦记(粤)', uuid: 'series', vodType: 0 }] },
  ] } }, url), () => source.search('寻秦记'));

  // 第一次搜索结束后节流时钟被记录，立刻再搜索应等待剩余间隔
  now += 100;
  await withMockFetch(async url => mockJsonResponse({ msgType: 0, data: { searchResultList: [
    { type: 3, resultData: [{ name: '寻秦记(粤)', uuid: 'series', vodType: 0 }] },
  ] } }, url), () => source.search('寻秦记'));

  const throttleWait = waits.find(ms => ms < SEARCH_MIN_INTERVAL_MS);
  assert.equal(throttleWait, SEARCH_MIN_INTERVAL_MS - 100);
});

test('maiduidui web search feeds existing APP detail and barrage requests without changing their signatures', async context => {
  resetSearchState();
  context.mock.method(Date, 'now', () => fixedTime);
  const source = new MaiduiduiSource();
  const vodUuid = 'ff8080817410d5a5017490f5f4d311de';
  const uuid = 'ff8080817410d5a5017490f5f4d311df';
  const calls = [];
  const results = await withMockFetch(async (url, options) => {
    calls.push(url);
    const payload = JSON.parse(options.body);
    if (url === searchUrl) {
      return mockJsonResponse({ msgType: 0, data: { searchResultList: [{ type: 3, resultData: [
        { name: '寻秦记(普通话)', uuid: vodUuid, vodType: 0, yearName: '2001' },
      ] }] } }, url);
    }
    assert.equal(new URL(url).origin, 'https://mob.mddcloud.com.cn');
    assert.equal(options.headers.version, '5.8.35');
    const action = new URL(url).pathname;
    const query = Object.entries(payload.data).map(([key, value]) => `${key}=${value}`).join('&');
    const raw = `os:Android|version:5.8.35|action:${action}|time:${fixedTime}|appToken:|privateKey:e1be6b4cf4021b3d181170d1879a530a9e4130b69032144d5568abfd6cd6c1c2|data:${query}&`;
    assert.equal(payload.sign, createHash('md5').update(raw).digest('hex'));
    assert.match(payload.deviceNum, /^[0-9A-F]{32}$/);
    assert.equal(payload.terminalType, 'APP');
    assert.equal(payload.reqEncrypt, undefined);
    if (action === '/api/vod/listVodSactions.action') {
      assert.deepEqual(payload.data, { hasIntroduction: 0, vodUuid });
      return mockJsonResponse({ msgType: 0, data: [{ name: '寻秦记(普通话)01', uuid, duration: 61 }] }, url);
    }
    assert.equal(action, '/api/barrage/vodBarrage396.action');
    assert.deepEqual(payload.data, { sactionUuid: uuid, times: 0, vodUuid });
    return mockJsonResponse({ msgType: 0, data: [{ barrageList: [{ uuid: '1', times: 2, color: '#FFFFFF', content: '测试弹幕' }] }] }, url);
  }, async () => {
    const matches = await source.search('寻秦记');
    const animes = [];
    const details = new Map();
    await source.handleAnimes(matches, '寻秦记', animes, details);
    assert.equal(animes.length, 1);
    assert.equal(animes[0].episodeCount, 1);
    const detail = [...details.values()][0];
    assert.equal(detail.links[0].url, `https://www.mddcloud.com.cn/video/${vodUuid}.html?uuid=${uuid}`);
    const segments = await source.getComments(detail.links[0].url, 'maiduidui', true);
    assert.equal(segments.type, 'maiduidui');
    assert.deepEqual(segments.segmentList.map(segment => [segment.segment_start, segment.segment_end]), [[0, 60], [60, 61]]);
    return source.getSegmentComments(segments.segmentList[0]);
  });

  assert.equal(calls.length, 4);
  assert.equal(results.length, 1);
  assert.equal(results[0].m, '测试弹幕');
  assert.match(results[0].p, /^2\.00,1,16777215,\[maiduidui\]$/);
});
