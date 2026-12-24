import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { md5 } from '../../utils/codec-util.js';
import { withMockFetch, mockJsonResponse } from '../helpers/context.js';
import YoukuSource from '../../sources/youku.js';
import IqiyiSource from '../../sources/iqiyi.js';
import TencentSource from '../../sources/tencent.js';
import MangoSource from '../../sources/mango.js';
import BilibiliSource from '../../sources/bilibili.js';
import XiguaSource from '../../sources/xigua.js';

function mockResponse(data, headers = {}) {
  return {
    ok: true,
    status: 200,
    url: '',
    headers: new Headers(headers),
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

test('youku 默认 APK 通道使用官方签名盐与 ctype 3002', async () => {
  Globals.init({});
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    const body = String(init?.body || '');
    calls.push({ target, body });
    if (target.includes('openapi.youku.com/v2/videos/show.json')) {
      return mockResponse({ title: '测试', duration: 70 });
    }
    if (target.includes('log.mmstat.com')) {
      return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    }
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const segments = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmuSegments('https://v.youku.com/v_show/id_XNjQ3ODMyNjU3Mg==.html')
  );
  assert.equal(segments.segmentList.length, 2);
  assert.ok(segments.segmentList.every(s => s.channel === 'apk'));
  const payload = JSON.parse(segments.segmentList[0].data);
  assert.equal(payload.ctype, '3002');
  assert.equal(payload.cver, '3.0.9');
  assert.equal(payload.num, 360);
  assert.equal(payload.sign, md5(payload.msg + 'HsX7gMW8FvcHIPs4dgyxDrK7ff4ANJDj'));
});

test('iqiyi 用户选择 z 通道时生成 300 秒无签名 .z 分片', async () => {
  Globals.init({ SOURCE_CHANNELS: 'iqiyi:z' });
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('pcw-api.iq.com/api/decode/')) return mockResponse({ data: '1078946400' });
    if (target.includes('pcw-api.iqiyi.com/video/video/baseinfo/')) {
      return mockResponse({ data: { durationSec: 370 } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const segments = await withMockFetch(fetchImpl, () =>
    new IqiyiSource().getEpisodeDanmuSegments('https://www.iqiyi.com/v_1078946400.html')
  );
  assert.equal(segments.segmentList.length, 2);
  assert.ok(segments.segmentList.every(s => s.channel === 'z'));
  assert.equal(segments.segmentList[0].url, 'https://cmts.iqiyi.com/bullet/64/00/1078946400_300_1.z');
});

test('tencent 用户选择 pb 通道时生成 app PB 分片 URL', async () => {
  Globals.init({ SOURCE_CHANNELS: 'tencent:pb' });
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('dm.video.qq.com/barrage/base/')) {
      return mockResponse({ segment_index: { '0': { segment_start: 0, segment_name: '0-30000' } } });
    }
    if (target.includes('vv.video.qq.com/getinfo')) return mockResponse({ td: '30' });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const segments = await withMockFetch(fetchImpl, () =>
    new TencentSource().getEpisodeDanmuSegments('https://v.qq.com/x/cover/test/w41030yqiqq.html', false)
  );
  assert.equal(segments.segmentList[0].channel, 'pb');
  assert.match(segments.segmentList[0].url, /^https:\/\/dm\.video\.qq\.com\/barrage\/app\/segment\//);
});

test('mango 用户选择 opbarrage 通道时生成官方服务端分页 URL', async () => {
  Globals.init({ SOURCE_CHANNELS: 'mango:opbarrage' });
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('pcweb.api.mgtv.com/video/info')) return mockResponse({ data: { info: { time: '00:01:30' } } });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const segments = await withMockFetch(fetchImpl, () =>
    new MangoSource().getEpisodeDanmuSegments('https://www.mgtv.com/b/123/456.html')
  );
  assert.equal(segments.segmentList.length, 2);
  assert.ok(segments.segmentList.every(s => s.channel === 'opbarrage'));
  assert.equal(segments.segmentList[0].url, 'https://galaxy.bz.mgtv.com/cdn/opbarrage?vid=456&pid=&cid=123&ticket=&time=0&allowedRC=1');
});

test('bilibili 创作中心通道映射官方 JSON 弹幕字段', async () => {
  Globals.init({ BILIBILI_COOKIE: 'SESSDATA=test' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return mockJsonResponse({
      code: 0,
      data: {
        page: { num: 1, size: 50, total: 1 },
        result: [{ id: 99, progress: 12500, mode: 5, color: 'FF0000', msg: '测试弹幕', like_count: 7 }],
      },
    }, String(url));
  };
  const items = await withMockFetch(fetchImpl, () => new BilibiliSource().fetchCreatorDanmu(12345));
  assert.deepEqual(items, [{
    id: 99, progress: 12500, mode: 5, color: 0xff0000, content: '测试弹幕', like_num: 7,
  }]);
  assert.match(calls[0].url, /api\.bilibili\.com\/x\/v2\/dm\/search\?/);
  assert.equal(calls[0].init.headers.Origin, 'https://member.bilibili.com');
});

test('xigua 弹幕请求携带官方移动 Referer', async () => {
  Globals.init({});
  let headers;
  const fetchImpl = async (url, init) => {
    headers = init?.headers;
    return mockJsonResponse({ data: [{ danmaku_id: '1', offset_time: '1000', text: '测试' }] }, String(url));
  };
  const items = await withMockFetch(fetchImpl, () => new XiguaSource().getEpisodeSegmentDanmu({
    url: 'https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=1',
  }));
  assert.equal(items.length, 1);
  assert.equal(headers.referer, 'https://m.ixigua.com/');
});
