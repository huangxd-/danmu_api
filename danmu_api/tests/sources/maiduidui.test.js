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
const nativeSearchUrl = 'https://mob.mddcloud.com.cn/searchApi/search/getAllSearchResult4820.action';
// 原生搜索默认返回空（模拟境外 IP 降级），让用例走网页兜底；不计入网页请求数
function nativeEmptyResponse(url) {
  return String(url) === nativeSearchUrl ? mockJsonResponse({ msgType: 0, data: [] }, url) : null;
}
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
    return nativeEmptyResponse(url) || mockJsonResponse(payload, url);
  }, () => source.search('寻秦记'));

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, nativeSearchUrl);
  assert.equal(calls[1].url, searchUrl);
  assert.equal(calls[1].options.method, 'POST');
  assert.equal(calls[1].options.headers['Content-Type'], 'application/json');
  assert.match(calls[1].options.headers['User-Agent'], /^Mozilla\/5\.0 /);
  assert.match(calls[1].options.headers['User-Agent'], /Chrome\/158\./);
  assert.match(calls[1].options.headers['sec-ch-ua'], /Chromium";v="158"/);
  assert.equal(calls[1].options.headers['sec-ch-ua-mobile'], '?0');
  assert.equal(calls[1].options.headers['sec-ch-ua-platform'], '"macOS"');
  assert.equal(calls[1].options.headers['Origin'], 'https://www.mddcloud.com.cn');
  assert.equal(calls[1].options.headers['Referer'], 'https://www.mddcloud.com.cn/search?q=%E5%AF%BB%E7%A7%A6%E8%AE%B0');
  assert.equal(calls[1].options.headers['Cache-Control'], 'no-cache');
  assert.deepEqual(JSON.parse(calls[1].options.body), source.getWebSearchPayload('寻秦记'));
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
      const native = nativeEmptyResponse(url);
      if (native) return native;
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
  assert.ok(SEARCH_EMPTY_RETRY_DELAYS_MS.reduce((total, delay) => total + delay, 0) >= 15_000);
  let requests = 0;
  let logStart = 0;
  const results = await withMockFetch(async (url) => {
    const native = nativeEmptyResponse(url);
    if (native) return native;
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
  const recoveredAfterDegrade = await withMockFetch(async (url) => {
    const native = nativeEmptyResponse(url);
    if (native) return native;
    requests++;
    if (requests <= 2) {
      return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, searchUrl);
    }
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [
      { type: 3, resultData: [{ name: '寻秦记(粤)', uuid: 'series', vodType: 0 }] },
    ] } }, searchUrl);
  }, () => source.search('寻秦记'));
  assert.equal(requests, 3);
  assert.equal(recoveredAfterDegrade.length, 1);
  assert.match(
    Globals.logBuffer.slice(logStart).map(entry => entry.message).join('\n'),
    /搜索找到 1 个有效结果（空结果重试 2 次后恢复）/,
  );

  requests = 0;
  logStart = Globals.logBuffer.length;
  const finalResults = await withMockFetch(async (url) => {
    const native = nativeEmptyResponse(url);
    if (native) return native;
    requests++;
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, searchUrl);
  }, () => source.search('寻秦记'));
  assert.deepEqual(finalResults, []);
  assert.equal(requests, SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1);
  const emptyLogs = Globals.logBuffer.slice(logStart).map(entry => entry.message);
  SEARCH_EMPTY_RETRY_DELAYS_MS.forEach((delay, index) => {
    assert.match(emptyLogs.join('\n'), new RegExp(`上游搜索返回空 searchResultList（第 ${index + 1}/${SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1} 次），${delay}ms 后重试`));
  });
  assert.match(emptyLogs.join('\n'), new RegExp(`上游搜索连续 ${SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1} 次返回空 searchResultList \\(HTTP 200, msgType=0, keyword 3 字/非 ASCII 3 字`));
});

test('maiduidui native search maps vodList and skips web search', async context => {
  Globals.init({ LOG_LEVEL: 'info' });
  resetSearchThrottle();
  const source = new MaiduiduiSource();
  const calls = [];
  const results = await withMockFetch(async (url, options) => {
    calls.push({ url, options });
    assert.equal(url, nativeSearchUrl);
    const payload = JSON.parse(options.body);
    assert.deepEqual(payload.data, { keyWord: '寻秦记' });
    assert.equal(payload.version, '5.8.71');
    assert.equal(options.headers.version, '5.8.71');
    assert.equal(options.headers['user-agent'], 'Mdd/5.8.71 (Android+34+)');
    return mockJsonResponse({ msgType: 0, data: [
      { vodList: [
        { name: '寻秦记(粤)', uuid: 'series', vodType: 0, yearName: '2001', downImage: 'https://example.test/cover.jpg' },
        { name: '花絮', uuid: 'clip', vodType: 3 },
      ] },
      { vodList: [{ name: '寻秦记电影', uuid: 'movie', vodType: 1 }] },
    ] }, url);
  }, () => source.search('寻秦记'));
  assert.equal(calls.length, 1);
  assert.deepEqual(results, [
    { name: '寻秦记(粤)', type: '剧集', year: '2001', img: 'https://example.test/cover.jpg', url: 'series' },
    { name: '寻秦记电影', type: '电影', year: null, img: undefined, url: 'movie' },
  ]);
});

test('maiduidui web search 403 trips a 90s circuit instead of retrying', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  useInstantSearchSleep(context);
  context.mock.method(console, 'error', () => {});
  const source = new MaiduiduiSource();
  let webRequests = 0;
  const handler = async (url) => {
    const native = nativeEmptyResponse(url);
    if (native) return native;
    webRequests++;
    return {
      ok: false,
      status: 403,
      url: searchUrl,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: async () => '',
    };
  };

  assert.deepEqual(await withMockFetch(handler, () => source.search('寻秦记')), []);
  assert.equal(webRequests, 1);
  const errors = Globals.logBuffer.filter(entry => entry.level === 'error').map(entry => entry.message).join('\n');
  assert.match(errors, /403.*熔断 90 秒/);

  // 熔断期内再次搜索不再请求网页接口（原生搜索仍会尝试）
  assert.deepEqual(await withMockFetch(handler, () => source.search('寻秦记')), []);
  assert.equal(webRequests, 1);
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
    if (url === nativeSearchUrl) {
      const action = new URL(url).pathname;
      assert.equal(options.headers.version, '5.8.71');
      const query = Object.entries(payload.data).map(([key, value]) => `${key}=${value}`).join('&');
      const raw = `os:Android|version:5.8.71|action:${action}|time:${fixedTime}|appToken:|privateKey:e1be6b4cf4021b3d181170d1879a530a9e4130b69032144d5568abfd6cd6c1c2|data:${query}&`;
      assert.equal(payload.sign, createHash('md5').update(raw).digest('hex'));
      assert.deepEqual(payload.data, { keyWord: '寻秦记' });
      return mockJsonResponse({ msgType: 0, data: [] }, url);
    }
    if (url === searchUrl) {
      return mockJsonResponse({ msgType: 0, data: { searchResultList: [{ type: 3, resultData: [
        { name: '寻秦记(普通话)', uuid: vodUuid, vodType: 0, yearName: '2001' },
      ] }] } }, url);
    }
    assert.equal(new URL(url).origin, 'https://mob.mddcloud.com.cn');
    assert.equal(options.headers.version, '5.8.71');
    const action = new URL(url).pathname;
    const query = Object.entries(payload.data).map(([key, value]) => `${key}=${value}`).join('&');
    const raw = `os:Android|version:5.8.71|action:${action}|time:${fixedTime}|appToken:|privateKey:e1be6b4cf4021b3d181170d1879a530a9e4130b69032144d5568abfd6cd6c1c2|data:${query}&`;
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

test('maiduidui 分片结果按 uuid 去重，消除 60 秒桶的 4 秒重叠', async () => {
  Globals.init({});
  const source = new MaiduiduiSource();
  source.getEpisodeDanmuSegments = async () => ({
    segmentList: [
      { segment_start: 0, segment_end: 60 },
      { segment_start: 60, segment_end: 120 },
    ],
  });
  source.getEpisodeSegmentDanmu = async (segment) => segment.segment_start === 0
    ? [{ uuid: 1, times: 56, content: 'A' }, { uuid: 2, times: 58, content: 'B' }]
    : [{ uuid: 2, times: 58, content: 'B' }, { uuid: 3, times: 61, content: 'C' }];
  const comments = await source.getEpisodeDanmu('https://www.mddcloud.com.cn/video/abc.html?uuid=def');
  assert.deepEqual(comments.map(item => item.uuid), [1, 2, 3]);
});

test('maiduidui web 空结果或熔断默认配置下回退到 app 通道', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  useInstantSearchSleep(context);
  const source = new MaiduiduiSource();
  const calls = [];
  const nativeResponse = { msgType: 0, data: [{ vodList: [
    { name: '寻秦记', uuid: 'series', vodType: 0, yearName: '2001' },
  ] }] };
  await withMockFetch(async (url) => {
    calls.push(String(url));
    if (String(url) === nativeSearchUrl) return mockJsonResponse(nativeResponse, url);
    return mockJsonResponse({ msgType: 0, data: { searchResultList: [] } }, url);
  }, async () => {
    Globals.init({ SOURCE_CHANNELS: 'maiduidui:web,app', LOG_LEVEL: 'error' });
    const results = await source.search('寻秦记');
    assert.equal(results.length, 1);
    assert.equal(results[0].name, '寻秦记');
  });
  assert.ok(calls.filter(url => url === searchUrl).length === SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1, 'web 空结果重试后回退 app');
  assert.equal(calls.at(-1), nativeSearchUrl, 'app 通道最终兜底');
  Globals.init({});
});

test('maiduidui web 过滤后无有效项或熔断时仍可回退 app 通道', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  useInstantSearchSleep(context);
  const source = new MaiduiduiSource();
  const nativeResponse = { msgType: 0, data: [{ vodList: [
    { name: '寻秦记', uuid: 'series', vodType: 0 },
  ] }] };
  const webBlankType = { msgType: 0, data: { searchResultList: [
    { resultData: [{ name: '过滤项', uuid: 'x', vodType: 99 }] },
  ] } };
  const calls = [];
  await withMockFetch(async (url) => {
    calls.push(String(url));
    if (String(url) === nativeSearchUrl) return mockJsonResponse(nativeResponse, url);
    return mockJsonResponse(webBlankType, url);
  }, async () => {
    Globals.init({ SOURCE_CHANNELS: 'maiduidui:web,app', LOG_LEVEL: 'error' });
    const results = await source.search('寻秦记');
    assert.equal(results.length, 1);
    assert.equal(results[0].name, '寻秦记');
  });
  assert.equal(calls.at(-1), nativeSearchUrl, 'web 过滤为空后回退 app');
  Globals.init({});
});

test('maiduidui SOURCE_CHANNELS restricts search to configured channel', async () => {
  const source = new MaiduiduiSource();
  const calls = [];
  const nativeResponse = { msgType: 0, data: [{ vodList: [
    { name: '寻秦记', uuid: 'series', vodType: 0, yearName: '2001' },
  ] }] };
  const webResponse = { msgType: 0, status: true, data: { searchResultList: [
    { resultData: [{ name: '网页结果', uuid: 'web-series', vodType: 0 }] },
  ] } };
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return String(url) === nativeSearchUrl
      ? mockJsonResponse(nativeResponse, url)
      : mockJsonResponse(webResponse, url);
  };

  Globals.init({ SOURCE_CHANNELS: 'maiduidui:app' });
  const appResults = await withMockFetch(fetchImpl, () => source.search('寻秦记'));
  assert.equal(appResults.length, 1);
  assert.equal(appResults[0].name, '寻秦记');
  assert.deepEqual(calls, [nativeSearchUrl]);

  calls.length = 0;
  Globals.init({ SOURCE_CHANNELS: 'maiduidui:web' });
  const webResults = await withMockFetch(fetchImpl, () => source.search('寻秦记'));
  assert.equal(webResults.length, 1);
  assert.equal(webResults[0].name, '网页结果');
  assert.deepEqual(calls, [searchUrl]);
});

test('maiduidui webToken signs web search payload and sends wtkofmdd cookie', () => {
  Globals.init({ MAIDUIDUI_WEB_TOKEN: 'login-token-xyz' });
  const source = new MaiduiduiSource();
  const payload = source.getWebSearchPayload('寻秦记');
  const expected = createHash('md5')
    .update(`webToken:login-token-xyz|time:${payload.time}|privateKey:${webSearchKey}|data:keyWord=寻秦记&`)
    .digest('hex');
  assert.equal(payload.sign, expected);
  assert.equal(payload.webToken, 'login-token-xyz');
  assert.equal(source.getWebSearchHeaders('寻秦记').Cookie, 'wtkofmdd=login-token-xyz');
  Globals.init({});
});
