import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals, globals } from '../../configs/globals.js';
import { md5 } from '../../utils/codec-util.js';
import { withMockFetch, mockJsonResponse } from '../helpers/context.js';
import YoukuSource, { isYoukuCdnTokenError } from '../../sources/youku.js';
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

function mockBinaryResponse(bytes) {
  const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return {
    ok: true,
    status: 200,
    url: '',
    headers: new Headers({ 'content-type': 'application/octet-stream' }),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    text: async () => '',
  };
}

function assertAppSegmentRequest(target, expected) {
  const url = new URL(target);
  assert.equal(`${url.origin}${url.pathname}`, 'https://api.bilibili.com/x/v2/dm/list/seg.so');
  assert.equal(url.hash, '');
  assert.equal(new Set(url.searchParams.keys()).size, url.searchParams.size, '请求参数不得重复');
  const { sign, ts, ...params } = Object.fromEntries(url.searchParams);
  assert.deepEqual(params, {
    access_key: expected.access_key,
    appkey: BilibiliSource.APP_KEY,
    build: '8140200',
    mobi_app: 'android',
    oid: expected.oid,
    ...(expected.pid ? { pid: expected.pid } : {}),
    platform: 'android',
    segment_index: expected.segment_index,
    type: '1',
  });
  assert.ok(Math.abs(Number(ts) - Math.floor(Date.now() / 1000)) < 5, `ts 应为当前时间: ${ts}`);
  const unsigned = Object.keys(params).concat('ts').sort().map(k => `${k}=${k === 'ts' ? ts : params[k]}`).join('&');
  assert.equal(sign, md5(unsigned + BilibiliSource.APP_SEC));
}

const WBI_IMG_KEY = '7cd084941338484aae1ad9425b84077c';
const WBI_SUB_KEY = '4932caff0ff746eab6f01bf08b70ac45';
const WBI_MIXIN_KEY = 'ea1db124af3c7062474693fa704f4ff8';
const WBI_VOUCHER_BODY = new TextEncoder().encode('{"code":0,"message":"0","ttl":1,"data":{"v_voucher":"voucher_x"}}');

function mockWbiNavResponse(target) {
  return mockJsonResponse({
    code: -101,
    message: '账号未登录',
    data: {
      wbi_img: {
        img_url: `https://i0.hdslb.com/bfs/wbi/${WBI_IMG_KEY}.png`,
        sub_url: `https://i0.hdslb.com/bfs/wbi/${WBI_SUB_KEY}.png`,
      },
    },
  }, String(target));
}

function assertWbiSegmentRequest(target, expected) {
  const url = new URL(target);
  assert.equal(`${url.origin}${url.pathname}`, 'https://api.bilibili.com/x/v2/dm/wbi/web/seg.so');
  const { w_rid, wts, ...params } = Object.fromEntries(url.searchParams);
  assert.deepEqual(params, { type: '1', ...expected });
  assert.ok(Math.abs(Number(wts) - Math.floor(Date.now() / 1000)) < 5, `wts 应为当前时间: ${wts}`);
  const sorted = Object.keys(params).concat('wts').sort().map(k => `${k}=${k === 'wts' ? wts : params[k]}`).join('&');
  assert.equal(w_rid, md5(sorted + WBI_MIXIN_KEY));
}

test('youku APK 通道返回 code=-1 时按数据结果回退到 CDN 通道', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:apk,cdn,web' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) {
      return mockResponse({ title: '测试', duration: 70 });
    }
    if (target.includes('log.mmstat.com')) {
      return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    }
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({ data: { result: JSON.stringify({ code: '-1', message: 'fail' }) } });
    }
    if (target.includes('mtop.youku.danmu.common.refreshAccessToken')) {
      return mockResponse({ data: { result: JSON.stringify({ listUrl: 'https://cdn.youku.test/danmu?token=x' }) } });
    }
    if (target.includes('cdn.youku.test/danmu')) {
      return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjQ3ODMyNjU3Mg==.html')
  );
  assert.equal(contents.length, 2);
  assert.equal(contents[0].content, 'CDN弹幕');
  assert.ok(calls.some(target => target.includes('refreshAccessToken')));
});

test('youku mtop ret SUCCESS 且内层 code 为 0/1 在 APK、Web 中均视为成功', async () => {
  for (const channel of ['apk', 'web']) {
    for (const innerCode of [0, '0', 1, '1']) {
      Globals.init({ SOURCE_CHANNELS: `youku:${channel}` });
      const calls = [];
      const fetchImpl = async (url) => {
        const target = String(url);
        calls.push(target);
        if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
        if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
        if (target.includes('mtop.com.youku.aplatform.weakget')) {
          return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
        }
        if (target.includes('mopen.youku.danmu.list')) {
          return mockResponse({
            ret: ['SUCCESS::调用成功'],
            data: { result: JSON.stringify({ code: innerCode, message: 'success', data: { result: [{ playat: 1000, content: 'MTOP弹幕' }] } }) },
          });
        }
        throw new Error(`unexpected fetch: ${target}`);
      };
      const contents = await withMockFetch(fetchImpl, () =>
        new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
      );
      assert.equal(contents.length, 2, `${channel} code=${innerCode}`);
      assert.ok(contents.every(item => item.content === 'MTOP弹幕'), `${channel} code=${innerCode}`);
      assert.equal(calls.some(target => target.includes('refreshAccessToken')), false, `${channel} code=${innerCode} 成功时不应刷新令牌`);
      const mtopCalls = calls.filter(target => target.includes('mopen.youku.danmu.list'));
      assert.equal(mtopCalls.length, 2, `${channel} code=${innerCode} 每分片仅一次成功请求`);
      const params = new URL(mtopCalls[0]).searchParams;
      assert.equal(params.get('api'), 'mopen.youku.danmu.list');
    }
  }
  Globals.init({});
});

test('youku mtop 内层 code=1 但列表不是数组时仍判定失败并回退', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:apk,cdn' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ code: 1, message: 'success', data: { result: 'unexpected' } }) },
      });
    }
    if (target.includes('refreshAccessToken')) {
      return mockResponse({ ret: ['SUCCESS::调用成功'], data: { result: JSON.stringify({ code: '0', data: { listUrl: 'https://cdn.youku.test/danmu?token=x' } }) } });
    }
    if (target.includes('cdn.youku.test/danmu')) return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    throw new Error(`unexpected fetch: ${target}`);
  };
  Globals.logBuffer.length = 0;
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
  );
  assert.ok(contents.some(item => item.content === 'CDN弹幕'));
  assert.match(Globals.logBuffer.map(entry => entry.message).join('\n'), /mtop 内层返回不符合 youku-json 结构 \(列表类型=string\)/);
});

test('youku mtop 外层失败与内层业务失败错误文案可区分', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:apk' });
  Globals.logBuffer.length = 0;
  const makeFetch = (listPayload) => async (url) => {
    const target = String(url);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mopen.youku.danmu.list')) return mockResponse(listPayload);
    if (target.includes('refreshAccessToken')) {
      return mockResponse({ ret: ['SUCCESS::调用成功'], data: { result: JSON.stringify({ code: '0', data: {} }) } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const outerFetch = makeFetch({ ret: ['FAIL_SYS_TOKEN_EXOIRED::令牌过期'], data: {} });
  const outerSegments = await withMockFetch(outerFetch, () => new YoukuSource().getEpisodeDanmuSegments('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html'));
  const outerItems = await withMockFetch(outerFetch, () => new YoukuSource().getEpisodeSegmentDanmu(outerSegments.segmentList[0]));
  assert.deepEqual(outerItems, []);
  const outerLogs = Globals.logBuffer.map(entry => entry.message).join('\n');
  assert.match(outerLogs, /mtop 外层 上游返回非预期 code=FAIL_SYS_TOKEN_EXOIRED/);

  Globals.logBuffer.length = 0;
  const innerFetch = makeFetch({ ret: ['SUCCESS::调用成功'], data: { result: JSON.stringify({ code: 2, message: 'business fail' }) } });
  const innerSegments = await withMockFetch(innerFetch, () => new YoukuSource().getEpisodeDanmuSegments('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html'));
  const innerItems = await withMockFetch(innerFetch, () => new YoukuSource().getEpisodeSegmentDanmu(innerSegments.segmentList[0]));
  assert.deepEqual(innerItems, []);
  const innerLogs = Globals.logBuffer.map(entry => entry.message).join('\n');
  assert.match(innerLogs, /mtop 内层返回非预期 code=2 msg=business fail/);
});

test('youku refreshAccessToken ret SUCCESS 时解析 listUrl 并走 CDN', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:cdn' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 130 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mtop.youku.danmu.common.refreshAccessToken')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ code: '0', listUrl: 'https://cdn.youku.test/danmu?token=x' }) },
      });
    }
    if (target.includes('cdn.youku.test/danmu')) return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
  );
  assert.equal(contents.length, 3);
  assert.ok(contents.every(item => item.content === 'CDN弹幕'));
  assert.equal(calls.filter(target => target.includes('refreshAccessToken')).length, 1);
  assert.ok(calls.some(target => target.includes('cdn.youku.test/danmu')));
});

test('youku mtop ret SUCCESS 但内层业务 code 失败时仍回退下一通道', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:apk,cdn' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ code: '-1', message: 'business fail' }) },
      });
    }
    if (target.includes('refreshAccessToken')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ listUrl: 'https://cdn.youku.test/danmu?token=x' }) },
      });
    }
    if (target.includes('cdn.youku.test/danmu')) return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
  );
  assert.ok(contents.some(item => item.content === 'CDN弹幕'));
});

test('youku refreshAccessToken ret SUCCESS 但内层缺少 listUrl 仍按令牌失败处理', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:cdn,apk' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('refreshAccessToken')) {
      return mockResponse({ ret: ['SUCCESS::调用成功'], data: { result: JSON.stringify({ code: '0', data: {} }) } });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ code: '0', data: { result: [{ playat: 1000, content: 'APK兜底' }] } }) },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
  );
  assert.equal(contents[0].content, 'APK兜底');
  assert.ok(calls.some(target => target.includes('refreshAccessToken')));
});

test('youku refreshAccessToken 内层 code=1 仍按业务失败处理', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:cdn,apk' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('refreshAccessToken')) {
      return mockResponse({ ret: ['SUCCESS::调用成功'], data: { result: JSON.stringify({ code: 1, message: 'unexpected' }) } });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({
        ret: ['SUCCESS::调用成功'],
        data: { result: JSON.stringify({ code: 0, data: { result: [{ playat: 1000, content: 'APK兜底' }] } }) },
      });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjU3ODMyNjU3Mg==.html')
  );
  assert.equal(contents[0].content, 'APK兜底');
  assert.ok(calls.some(target => target.includes('refreshAccessToken')));
  assert.ok(!calls.some(target => target.includes('cdn.youku.test')));
});

test('xigua 配置 backup 优先时先请求备用主机', async () => {
  Globals.init({ SOURCE_CHANNELS: 'xigua:backup,main' });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return mockJsonResponse({ data: [{ danmaku_id: '1', offset_time: '1000', text: '测试' }] }, String(url));
  };
  const items = await withMockFetch(fetchImpl, () => new XiguaSource().getEpisodeSegmentDanmu({
    url: 'https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=1',
  }));
  assert.equal(items.length, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/api3-normal-c-hl\.ixigua\.com\/vapp\/danmaku\/list\/v1\//);
});

test('bilibili app 弹幕通道使用 BILIBILI_ACCESS_KEY 而非从 Cookie 猜测', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app', BILIBILI_ACCESS_KEY: 'access123', BILIBILI_COOKIE: 'bili_jct=0123456789abcdef0123456789abcdef' });
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '123', aid: '456', duration: 70 });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/v2/dm/web/view')) {
      return mockBinaryResponse(new Uint8Array(0));
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const segments = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1xx411c7mD')
  );
  assert.equal(segments.segmentList.length, 1);
  assert.match(segments.segmentList[0].url, /\/x\/v2\/dm\/list\/seg\.so\?/);
  assert.doesNotMatch(segments.segmentList[0].url, /access_key=/);
  assert.doesNotMatch(segments.segmentList[0].url, /0123456789abcdef/);
});

test('bilibili APP 签名与官方 appsign 向量一致', () => {
  const source = new BilibiliSource();
  assert.equal(source._signAppParams({
    appkey: BilibiliSource.APP_KEY, id: 114514, str: '1919810', test: 'いいよ，こいよ',
  }), '01479cf20504d865519ac50f33ba3a7d');
});

test('bilibili app 通道仅在实际取数时签名请求', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app', BILIBILI_ACCESS_KEY: 'access123' });
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '123', aid: '456', duration: 70 });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push({ target, headers: init?.headers || {} });
    if (target.includes('/x/v2/dm/web/view')) return mockBinaryResponse(new Uint8Array(0));
    if (target.includes('/x/v2/dm/list/seg.so')) return mockBinaryResponse(new Uint8Array(0));
    throw new Error(`unexpected fetch: ${target}`);
  };
  const { segmentList } = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1xx411c7mD')
  );
  assert.doesNotMatch(segmentList[0].url, /access_key=|platform=|sign=/);
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segmentList[0]));
  assert.deepEqual(items, []);
  const segmentCalls = calls.filter(call => call.target.includes('/x/v2/dm/list/seg.so'));
  assert.equal(segmentCalls.length, 1);
  assertAppSegmentRequest(segmentCalls[0].target, { access_key: 'access123', oid: '123', pid: '456', segment_index: '1' });
  assert.equal(segmentCalls[0].headers['User-Agent'], 'Mozilla/5.0 Android');
});

test('bilibili 默认通道首选 web_wbi，签名仅在实际取数时生成', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '123', aid: '456', duration: 70 });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/web-interface/nav')) return mockWbiNavResponse(target);
    if (target.includes('/x/v2/dm/web/view')) return mockBinaryResponse(new Uint8Array(0));
    if (target.includes('/x/v2/dm/wbi/web/seg.so')) return mockBinaryResponse(new Uint8Array(0));
    throw new Error(`unexpected fetch: ${target}`);
  };
  const { segmentList } = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1xx411c7mD')
  );
  assert.equal(segmentList.length, 1);
  assert.equal(segmentList[0].channel, 'web_wbi');
  assert.match(segmentList[0].url, /^https:\/\/api\.bilibili\.com\/x\/v2\/dm\/web\/seg\.so\?/);
  assert.doesNotMatch(segmentList[0].url, /w_rid=|wts=/);
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segmentList[0]));
  assert.deepEqual(items, []);
  const wbiCalls = calls.filter(target => target.includes('/x/v2/dm/wbi/web/seg.so'));
  assert.equal(wbiCalls.length, 1);
  assertWbiSegmentRequest(wbiCalls[0], { oid: '123', pid: '456', segment_index: '1' });
  assert.equal(calls.filter(target => target.includes('/x/v2/dm/web/seg.so')).length, 0);
});

test('bilibili 默认通道 web_wbi 被风控时回退 app 并签名请求', async () => {
  Globals.init({ BILIBILI_ACCESS_KEY: 'access123' });
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '123', aid: '456', duration: 70 });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/web-interface/nav')) return mockWbiNavResponse(target);
    if (target.includes('/x/v2/dm/web/view')) return mockBinaryResponse(new Uint8Array(0));
    if (target.includes('/x/v2/dm/wbi/web/seg.so')) return mockBinaryResponse(WBI_VOUCHER_BODY);
    if (target.includes('/x/v2/dm/list/seg.so')) return mockBinaryResponse(new Uint8Array(0));
    throw new Error(`unexpected fetch: ${target}`);
  };
  const { segmentList } = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1xx411c7mD')
  );
  assert.equal(segmentList[0].channel, 'web_wbi');
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segmentList[0]));
  assert.deepEqual(items, []);
  const wbiCalls = calls.filter(target => target.includes('/x/v2/dm/wbi/web/seg.so'));
  assert.equal(wbiCalls.length, 1);
  assertWbiSegmentRequest(wbiCalls[0], { oid: '123', pid: '456', segment_index: '1' });
  const appCalls = calls.filter(target => target.includes('/x/v2/dm/list/seg.so'));
  assert.equal(appCalls.length, 1);
  assertAppSegmentRequest(appCalls[0], { access_key: 'access123', oid: '123', pid: '456', segment_index: '1' });
  assert.equal(calls.filter(target => target.includes('/x/v2/dm/web/seg.so')).length, 0);
});

test('bilibili 序列化后的 app 分段按原 query 重新签名且不带 hash 元数据', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app', BILIBILI_ACCESS_KEY: 'access123' });
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ target: String(url), headers: init?.headers || {} });
    return mockBinaryResponse(new Uint8Array(0));
  };
  const segment = JSON.parse(JSON.stringify({
    type: 'bilibili1',
    channel: 'app',
    segment_start: 0,
    segment_end: 70,
    url: 'https://api.bilibili.com/x/v2/dm/list/seg.so?type=1&oid=123&pid=456&segment_index=1#combine_start=0&combine_end=360&combine_offset=0',
  }));
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segment));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 1);
  assertAppSegmentRequest(calls[0].target, { access_key: 'access123', oid: '123', pid: '456', segment_index: '1' });
  assert.equal(calls[0].headers['User-Agent'], 'Mozilla/5.0 Android');
});

test('bilibili 序列化后的 app 分段已带旧签名且缺少 pid 时重建为唯一有效签名', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app', BILIBILI_ACCESS_KEY: 'access123' });
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return mockBinaryResponse(new Uint8Array(0));
  };
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu({
    type: 'bilibili1',
    channel: 'app',
    url: 'https://api.bilibili.com/x/v2/dm/list/seg.so?type=1&oid=123&segment_index=1&access_key=stale&appkey=stale&ts=1&sign=stale',
  }));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 1);
  assertAppSegmentRequest(calls[0], { access_key: 'access123', oid: '123', segment_index: '1' });
});

function serializedWbiSegment() {
  return JSON.parse(JSON.stringify({
    type: 'bilibili1',
    channel: 'web_wbi',
    segment_start: 0,
    segment_end: 70,
    url: 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=123&pid=456&segment_index=1#combine_start=0&combine_end=360&combine_offset=0',
  }));
}

test('bilibili 序列化后的 web_wbi 分段按 WBI 签名请求且不带 hash 元数据', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/web-interface/nav')) return mockWbiNavResponse(target);
    return mockBinaryResponse(new Uint8Array(0));
  };
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(serializedWbiSegment()));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('/x/web-interface/nav'));
  assertWbiSegmentRequest(calls[1], { oid: '123', pid: '456', segment_index: '1' });
});

test('bilibili 序列化后的 web_wbi 分段已带旧 wts/w_rid 时按其余参数重新签名', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/web-interface/nav')) return mockWbiNavResponse(target);
    return mockBinaryResponse(new Uint8Array(0));
  };
  const segment = serializedWbiSegment();
  segment.url = segment.url.replace('&segment_index=1', '&segment_index=1&wts=1&w_rid=stale');
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segment));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 2);
  assertWbiSegmentRequest(calls[1], { oid: '123', pid: '456', segment_index: '1' });
});

test('bilibili 序列化后的 web_wbi 分段被风控时回退旧版 web 地址', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/x/web-interface/nav')) return mockWbiNavResponse(target);
    if (target.includes('/x/v2/dm/wbi/web/seg.so')) return mockBinaryResponse(WBI_VOUCHER_BODY);
    return mockBinaryResponse(new Uint8Array(0));
  };
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(serializedWbiSegment()));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 3);
  assertWbiSegmentRequest(calls[1], { oid: '123', pid: '456', segment_index: '1' });
  assert.equal(calls[2], 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=123&pid=456&segment_index=1');
});

test('bilibili 序列化后的 app 分段缺少 access_key 时保持原 URL 并记录 warn', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app' });
  const source = new BilibiliSource();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return mockBinaryResponse(new Uint8Array(0));
  };
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu({
    type: 'bilibili1',
    channel: 'app',
    url: 'https://api.bilibili.com/x/v2/dm/list/seg.so?type=1&oid=123&pid=456&segment_index=1',
  }));
  assert.deepEqual(items, []);
  assert.deepEqual(calls, ['https://api.bilibili.com/x/v2/dm/list/seg.so?type=1&oid=123&pid=456&segment_index=1']);
  assert.ok(globals.logBuffer.some(entry => entry.level === 'warn' && entry.message.includes('未配置 BILIBILI_ACCESS_KEY')));
});

test('bilibili 港澳台 App 搜索复用 APP 签名并使用 Java 风格 URL 编码', async () => {
  const accessKey = '0123456789abcdef0123456789abcdef';
  Globals.init({ BILIBILI_COOKIE: `SESSDATA=abc; access_key=${accessKey}`, PROXY_URL: 'bilibili@https://proxy.example' });
  const source = new BilibiliSource();
  const originalMakeProxyUrl = globals.makeProxyUrl;
  globals.makeProxyUrl = (targetUrl) => targetUrl;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    await withMockFetch(fetchImpl, () => source._searchOverseaRequest('测试 视频', 7, '', 'Original'));
  } finally {
    globals.makeProxyUrl = originalMakeProxyUrl;
  }
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]);
  assert.equal(`${url.origin}${url.pathname}`, 'https://app.bilibili.com/x/v2/search/type');
  const pairs = url.search.slice(1).split('&');
  const unsigned = pairs.filter(pair => !pair.startsWith('sign='));
  const params = Object.fromEntries(url.searchParams);
  assert.deepEqual(Object.keys(params).sort(), [
    'access_key', 'appkey', 'area', 'build', 'disable_rcmd', 'keyword', 'mobi_app', 'platform', 'sign', 'ts', 'type',
  ]);
  assert.equal(params.access_key, accessKey);
  assert.equal(params.appkey, BilibiliSource.APP_KEY);
  assert.equal(params.area, 'tw');
  assert.equal(params.build, '8140200');
  assert.equal(params.disable_rcmd, '1');
  assert.equal(params.mobi_app, 'android');
  assert.equal(params.platform, 'android');
  assert.equal(params.type, '7');
  assert.ok(Math.abs(Number(params.ts) - Math.floor(Date.now() / 1000)) < 5, `ts 应为当前时间: ${params.ts}`);
  assert.ok(unsigned.includes(`keyword=${encodeURIComponent('测试 视频').replace(/%20/g, '+')}`));
  assert.equal(url.searchParams.get('sign'), md5(unsigned.slice().sort().join('&') + BilibiliSource.APP_SEC));
});

test('iqiyi .br 通道无数据时按整集回退重建 .z 分片，不混用 60s/300s 粒度', async () => {
  const { deflateSync } = await import('node:zlib');
  const xml = '<?xml version="1.0"?><danmu><data><entry><list><bulletInfo><content>Z弹幕</content><showTime>5</showTime><color>ff0000</color><contentType>100</contentType><position>100</position><likeCount>2</likeCount></bulletInfo></list></entry></data></danmu>';
  const zBytes = deflateSync(Buffer.from(xml, 'utf8'));
  Globals.init({ SOURCE_CHANNELS: 'iqiyi:br,z', IQIYI_CONCURRENCY: '2' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.startsWith('https://www.iqiyi.com/v_')) {
      return mockResponse('<html><title>测试剧集</title></html>');
    }
    if (target.includes('pcw-api.iq.com/api/decode/')) {
      return mockResponse({ data: '1078946400' });
    }
    if (target.includes('pcw-api.iqiyi.com/video/video/baseinfo/')) {
      return mockResponse({ data: { durationSec: 320 } });
    }
    if (target.includes('cmts.iqiyi.com') && target.endsWith('.br')) {
      return { ok: false, status: 404, url: target, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(0), text: async () => '' };
    }
    if (target.includes('cmts.iqiyi.com') && target.endsWith('300_1.z')) {
      return mockBinaryResponse(zBytes);
    }
    if (target.includes('cmts.iqiyi.com') && target.endsWith('.z')) {
      return mockBinaryResponse(deflateSync(Buffer.from('<danmu><data></data></danmu>', 'utf8')));
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const comments = await withMockFetch(fetchImpl, () =>
    new IqiyiSource().getEpisodeDanmu('https://www.iqiyi.com/v_1078946400.html')
  );
  assert.equal(comments.length, 1);
  assert.equal(comments[0].content, 'Z弹幕');
  assert.equal(comments[0].ct, 5);
  assert.ok(calls.some(target => target.endsWith('.br')));
  const zCalls = calls.filter(target => target.endsWith('.z'));
  assert.equal(zCalls.length, 2, '320 秒应只请求 2 个 300 秒 .z 分片');
});

test('xigua 仅配置 backup 时不请求主主机且空分片不触发备用主机', async () => {
  Globals.init({ SOURCE_CHANNELS: 'xigua:backup,main' });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return mockJsonResponse({ data: [] }, String(url));
  };
  const items = await withMockFetch(fetchImpl, () => new XiguaSource().getEpisodeSegmentDanmu({
    url: 'https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=1',
  }));
  assert.deepEqual(items, []);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/api3-normal-c-hl\.ixigua\.com\//);

  Globals.init({ SOURCE_CHANNELS: 'xigua:backup' });
  calls.length = 0;
  await withMockFetch(fetchImpl, () => new XiguaSource().getEpisodeSegmentDanmu({
    url: 'https://api.ixigua.com/vapp/danmaku/list/v1/?item_id=1',
  }));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^https:\/\/api3-normal-c-hl\.ixigua\.com\//);
});

test('mango web ctl 失败时回退 opbarrage 且 opbarrage 主通道的 web 回退不重复 URL', async () => {
  Globals.init({ SOURCE_CHANNELS: 'mango:web,opbarrage' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('pcweb.api.mgtv.com/video/info')) {
      return mockResponse({ data: { info: { time: '00:01:30' } } });
    }
    if (target.includes('getctlbarrage')) throw new Error('ctl unavailable');
    if (target.includes('/cdn/opbarrage')) {
      return mockResponse({ data: { items: [{ timepoint: 1, content: 'OP弹幕' }] } });
    }
    if (target.includes('galaxy.bz.mgtv.com/rdbarrage')) {
      return mockResponse({ data: { items: [{ timepoint: 2, content: 'WEB弹幕' }] } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const source = new MangoSource();
  const segments = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.mgtv.com/b/1/2.html')
  );
  assert.equal(segments.segmentList[0].channel, 'opbarrage');
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segments.segmentList[0]));
  assert.equal(items.length, 1);
  assert.equal(items[0].content, 'WEB弹幕');

  Globals.init({ SOURCE_CHANNELS: 'mango:opbarrage,web' });
  calls.length = 0;
  const opSegments = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.mgtv.com/b/1/2.html')
  );
  const opUrl = opSegments.segmentList[0].url;
  calls.length = 0;
  const fetchWeb = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('rdbarrage')) return mockResponse({ data: { items: [] } });
    if (target.includes('/cdn/opbarrage')) return { ok: true, status: 200, data: '', headers: new Headers() };
    throw new Error(`unexpected fetch: ${target}`);
  };
  await withMockFetch(fetchWeb, () => source.getEpisodeSegmentDanmu(opSegments.segmentList[0]));
  const distinct = [...new Set(calls)];
  assert.equal(distinct.length, 2);
  assert.equal(distinct[0], opUrl);
  assert.match(distinct[1], /rdbarrage/);
});

test('bilibili 仅配置 app 但缺少 access_key 时回退 web 分段', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:app' });
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '123', aid: '456', duration: 70 });
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return mockBinaryResponse(new Uint8Array(0));
  };
  const segments = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1xx411c7mD')
  );
  assert.equal(segments.segmentList.length, 1);
  assert.match(segments.segmentList[0].url, /\/x\/v2\/dm\/web\/seg\.so\?/);
});

test('youku cdn 令牌刷新失败时按配置回退 apk 且不逐分片重复刷新', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:cdn,apk', YOUKU_CONCURRENCY: '2' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push({ target, body: String(init?.body || '') });
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('refreshAccessToken')) throw new Error('token refresh failed');
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({ data: { result: JSON.stringify({ code: '0', data: { result: [{ playat: 1000, content: 'APK弹幕' }] } }) } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjQ3ODMyNjU3Mg==.html')
  );
  assert.ok(contents.length > 0);
  assert.equal(contents[0].content, 'APK弹幕');
  const refreshCalls = calls.filter(call => call.target.includes('refreshAccessToken'));
  assert.ok(refreshCalls.length >= 1 && refreshCalls.length <= 2, '令牌刷新失败后不再逐分片重复请求');
  const mtopCalls = calls.filter(call => call.target.includes('mopen.youku.danmu.list'));
  assert.ok(mtopCalls.length > 0);
  for (const { target, body } of mtopCalls) {
    const params = new URL(target).searchParams;
    const dataParam = new URLSearchParams(body).get('data');
    const expected = md5(['token123_456', params.get('t'), '24679788', dataParam].join('&')).toString().toLowerCase();
    assert.equal(params.get('sign'), expected);
  }
});

test('youku cdn 并发分片共享单次令牌刷新', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:cdn,apk', YOUKU_CONCURRENCY: '4' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push({ target, body: String(init?.body || '') });
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 180 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('refreshAccessToken')) {
      await new Promise(resolve => setTimeout(resolve, 10));
      return mockResponse({ data: { result: JSON.stringify({ listUrl: 'https://cdn.youku.test/danmu?token=x' }) } });
    }
    if (target.includes('cdn.youku.test/danmu')) {
      return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const source = new YoukuSource();
  const segments = await withMockFetch(fetchImpl, () =>
    source.getEpisodeDanmuSegments('https://v.youku.com/v_show/id_XNjQ3ODMyNjU3Mg==.html')
  );
  assert.equal(segments.segmentList.length, 3);
  assert.equal(calls.filter(call => call.target.includes('refreshAccessToken')).length, 1);
  assert.ok(segments.segmentList.every(segment => segment.url.includes('token=x')));
});

test('youku apk 上游畸形响应经 dan-any 判定无符合项后回退 cdn', async () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:apk,cdn' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('openapi.youku.com/v2/videos/show.json')) return mockResponse({ title: '测试', duration: 70 });
    if (target.includes('log.mmstat.com')) return mockResponse('', { etag: '"maQrIwQESUACASdE0z2p2AgV"' });
    if (target.includes('mtop.com.youku.aplatform.weakget')) {
      return mockResponse({}, { 'set-cookie': '_m_h5_tk=token123_456;Path=/;_m_h5_tk_enc=enc123;Path=/' });
    }
    if (target.includes('mopen.youku.danmu.list')) {
      return mockResponse({ data: { result: JSON.stringify({ code: '0', data: { result: 'unexpected' } }) } });
    }
    if (target.includes('refreshAccessToken')) {
      return mockResponse({ data: { result: JSON.stringify({ listUrl: 'https://cdn.youku.test/danmu?token=x' }) } });
    }
    if (target.includes('cdn.youku.test/danmu')) {
      return mockResponse({ code: 1, data: { list: [{ playat: 1000, content: 'CDN弹幕' }] } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const contents = await withMockFetch(fetchImpl, () =>
    new YoukuSource().getEpisodeDanmu('https://v.youku.com/v_show/id_XNjQ3ODMyNjU3Mg==.html')
  );
  assert.ok(contents.some(item => item.content === 'CDN弹幕'));
  assert.ok(calls.some(target => target.includes('refreshAccessToken')));
});

test('mango 上游非预期 code/msg 与畸形响应均回退到 opbarrage 通道', async () => {
  Globals.init({ SOURCE_CHANNELS: 'mango:web,opbarrage' });
  const calls = [];
  let rdbarrageCalls = 0;
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('pcweb.api.mgtv.com/video/info')) return mockResponse({ data: { info: { time: '00:01:30' } } });
    if (target.includes('getctlbarrage')) return mockResponse({ status: 5000, msg: 'ctl unavailable' });
    if (target.includes('galaxy.bz.mgtv.com/rdbarrage')) {
      rdbarrageCalls += 1;
      return mockResponse(rdbarrageCalls === 1 ? { status: 5000, msg: 'rate limited' } : { status: 0, foo: 'bar' });
    }
    if (target.includes('/cdn/opbarrage')) {
      return mockResponse({ data: { items: [{ timepoint: 1, content: 'OP弹幕' }] } });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const source = new MangoSource();
  for (let i = 0; i < 2; i += 1) {
    const segments = await withMockFetch(fetchImpl, () =>
      source.getEpisodeDanmuSegments('https://www.mgtv.com/b/1/2.html')
    );
    const items = await withMockFetch(fetchImpl, () => source.getEpisodeSegmentDanmu(segments.segmentList[0]));
    assert.equal(items.length, 1);
    assert.equal(items[0].content, 'OP弹幕');
  }
  assert.ok(calls.filter(target => target.includes('rdbarrage')).length >= 2);
});

async function waitUntil(predicate) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('waitUntil timed out');
}

test('bilibili 创作中心分页并发请求并在 total 缺失时按短页收尾', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:creator', BILIBILI_COOKIE: 'SESSDATA=abc' });
  const calls = [];
  const release = [];
  const fetchImpl = async (url) => {
    const pn = Number(new URL(url).searchParams.get('pn'));
    calls.push(pn);
    if (pn <= 3) await new Promise(resolve => release.push(resolve));
    return mockResponse({
      code: 0,
      data: {
        page: { total: 0 },
        result: pn < 3
          ? Array.from({ length: 50 }, (_, i) => ({ id: pn * 100 + i, msg: `p${pn}-${i}`, progress: i }))
          : [{ id: 301, msg: 'p3-0', progress: 0 }],
      },
    });
  };
  const promise = withMockFetch(fetchImpl, () => new BilibiliSource().fetchCreatorDanmu('12345'));
  await waitUntil(() => calls.includes(1));
  release[0]();
  await waitUntil(() => calls.includes(3));
  assert.ok(release.length >= 3, '第 2、3 页应同时发起');
  release[1]();
  release[2]();
  const items = await promise;
  assert.equal(items.length, 101);
  assert.equal(items[0].content, 'p1-0');
  assert.equal(items[100].content, 'p3-0');
});

test('bilibili 创作中心后续分页业务错误触发通道异常，网络错误仅跳过该页', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:creator', BILIBILI_COOKIE: 'SESSDATA=abc' });
  const makeFetch = (page3) => async (url) => {
    const pn = Number(new URL(url).searchParams.get('pn'));
    if (pn === 3) return await page3(pn);
    return mockResponse({
      code: 0,
      data: {
        page: { total: 200 },
        result: Array.from({ length: 50 }, (_, i) => ({ id: pn * 100 + i, msg: `p${pn}-${i}`, progress: i })),
      },
    });
  };
  await assert.rejects(
    () => withMockFetch(makeFetch(async () => mockResponse({ code: -412, msg: 'risk control' })), () =>
      new BilibiliSource().fetchCreatorDanmu('12345')),
    /非预期 code=-412/
  );
  const items = await withMockFetch(makeFetch(async () => { throw new Error('ECONNRESET'); }), () =>
    new BilibiliSource().fetchCreatorDanmu('12345'));
  assert.equal(items.length, 150);
  assert.ok(!items.some(item => item.content.startsWith('p3-')));
});

test('youku CDN 令牌失效语义仅覆盖鉴权错误与缺失 listUrl', () => {
  assert.equal(isYoukuCdnTokenError(new Error('HTTP error! status: 401')), true);
  assert.equal(isYoukuCdnTokenError(new Error('HTTP error! status: 403')), true);
  assert.equal(isYoukuCdnTokenError(new Error('refreshAccessToken 未返回 listUrl')), true);
  const businessError = new Error('[youku] refreshAccessToken 上游返回非预期 code=-1');
  businessError.isYoukuCdnTokenFailure = true;
  assert.equal(isYoukuCdnTokenError(businessError), true);
  assert.equal(isYoukuCdnTokenError(Object.assign(new Error('auth'), { statusCode: 401 })), true);
  assert.equal(isYoukuCdnTokenError(new Error('HTTP error! status: 503')), false);
  assert.equal(isYoukuCdnTokenError(new Error('ECONNRESET')), false);
});
