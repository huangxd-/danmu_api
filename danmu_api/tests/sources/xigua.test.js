import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import XiguaSource from '../../sources/xigua.js';
import { runWithHttpCache } from '../../utils/http-util.js';
import { mockJsonResponse, withMockFetch } from '../helpers/context.js';

const searchHTML = '<section class="search-section"><h2 class="search-section-title">相关视频</h2><div class="s-long-video-card"><div class="s-long-video"><a href="/video/1"><h3 class="s-long-video-info-title"><span title="大宋提刑官"></span></h3><img src="//example.test/cover.jpg"><p>电视剧/中国大陆/2005</p></a></div></div></div></div>';

test('xigua retries a transient search HTTP failure without reusing the failed response cache', async () => {
  Globals.init({});
  const source = new XiguaSource();
  for (const status of [500, 502, 503, 504]) {
    let requests = 0;
    const results = await withMockFetch(async url => {
      requests++;
      return {
        ok: requests > 1,
        status: requests > 1 ? 200 : status,
        url,
        headers: new Headers(),
        text: async () => requests > 1 ? searchHTML : 'Internal Server Error',
      };
    }, () => runWithHttpCache(() => source.search('大宋提刑官')));
    assert.equal(requests, 2);
    assert.equal(results.length, 1);
    assert.equal(results[0].name, '大宋提刑官');
    assert.equal(results[0].url, 'https://m.ixigua.com/video/1');
  }
});

test('xigua bounds HTTP retries and does not retry empty search results or permanent HTTP failures', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  const source = new XiguaSource();
  for (const fixture of [
    { status: 500, body: 'Internal Server Error', requests: 2, error: /搜索 HTTP 500/ },
    { status: 403, body: 'Forbidden', requests: 1, error: /status: 403/ },
    { status: 200, body: '<html>没有相关视频</html>', requests: 1 },
    { status: 200, body: '{}', requests: 1, error: /HTML/ },
  ]) {
    let requests = 0;
    const start = Globals.logBuffer.length;
    const results = await withMockFetch(async url => {
      requests++;
      return { ok: fixture.status < 400, status: fixture.status, url, headers: new Headers(), text: async () => fixture.body };
    }, () => source.search('大宋提刑官'));
    assert.deepEqual(results, []);
    assert.equal(requests, fixture.requests);
    const errors = Globals.logBuffer.slice(start).filter(entry => entry.level === 'error');
    if (fixture.error) assert.match(errors.map(entry => entry.message).join('\n'), fixture.error);
    else assert.deepEqual(errors, []);
  }
});

test('xigua generates five-minute segments on the current danmaku host', async () => {
  Globals.init({});
  const source = new XiguaSource();
  source.getDetail = async () => 610.5;

  const result = await source.getEpisodeDanmuSegments('https://m.ixigua.com/video/6551333775337325060');

  assert.equal(result.type, 'xigua');
  assert.deepEqual(result.segmentList.map(segment => [segment.segment_start, segment.segment_end]), [
    [0, 300000], [300000, 600000], [600000, 610500],
  ]);
  for (const segment of result.segmentList) {
    assert.equal(segment.type, 'xigua');
    assert.equal(segment.url, `https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=6551333775337325060&start_time=${segment.segment_start}&end_time=${segment.segment_end}&format=json`);
  }
});

test('xigua rewrites only legacy danmaku hosts without changing cached segments or query encoding', async () => {
  Globals.init({});
  const source = new XiguaSource();
  const query = '?item_id=6551333775337325060&start_time=0&end_time=300000&format=json&extra=a%2Fb+c&extra=%26';
  const path = '/vapp/danmaku/list/v1/';
  const cases = [
    [`https://ib.snssdk.com${path}${query}`, `https://api.ixigua.com${path}${query}`],
    [`http://ib.snssdk.com${path}${query}`, `http://api.ixigua.com${path}${query}`],
    [`https://api.ixigua.com${path}${query}`, `https://api.ixigua.com${path}${query}`],
    [`https://ib.snssdk.com/other/${query}`, `https://ib.snssdk.com/other/${query}`],
    [`https://ib.snssdk.com${path}extra${query}`, `https://ib.snssdk.com${path}extra${query}`],
    [`https://ib.snssdk.com.example.test${path}${query}`, `https://ib.snssdk.com.example.test${path}${query}`],
    ['https://example.test/?url=https://ib.snssdk.com/vapp/danmaku/list/v1/', 'https://example.test/?url=https://ib.snssdk.com/vapp/danmaku/list/v1/'],
  ];
  const comments = [{ danmaku_id: '123', offset_time: '1500', text: '大宋提刑官' }];

  for (const [original, expected] of cases) {
    const calls = [];
    const segment = Object.freeze({ type: 'xigua', segment_start: 0, segment_end: 300000, url: original });
    const result = await withMockFetch(async url => {
      calls.push(url);
      return mockJsonResponse({ data: comments }, url);
    }, () => source.getEpisodeSegmentDanmu(segment));

    assert.deepEqual(calls, [expected]);
    assert.deepEqual(result, comments);
    assert.equal(segment.url, original);
  }
  assert.deepEqual(source.formatComments(comments), [{ cid: 123, p: '1.50,1,16777215,[xigua]', m: '大宋提刑官', t: 2 }]);
});

test('xigua accepts empty danmaku and logs upstream failures with their message', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  const source = new XiguaSource();
  const segment = { url: 'https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=6551333775337325060' };

  assert.deepEqual(await withMockFetch(async url => mockJsonResponse({ data: [] }, url), () => source.getEpisodeSegmentDanmu(segment)), []);

  const start = Globals.logBuffer.length;
  const error = new Error('upstream connection reset', { cause: { code: 'ECONNRESET' } });
  assert.deepEqual(await withMockFetch(async () => { throw error; }, () => source.getEpisodeSegmentDanmu(segment)), []);
  const failure = Globals.logBuffer.slice(start).find(entry => entry.message.includes('[xigua] 请求分片弹幕失败:'));
  assert.ok(failure);
  assert.match(failure.message, /upstream connection reset/);
  assert.match(failure.message, /ECONNRESET/);
});
