import test from 'node:test';
import assert from 'node:assert/strict';
import { brotliCompressSync } from 'node:zlib';
import { Globals } from '../../configs/globals.js';
import { convertDanAny, setDanAnyBackendForTest } from '../../utils/dan-any.js';
import FiveDmSource from '../../sources/5dm.js';
import AiyifanSource from '../../sources/aiyifan.js';
import AnimekoSource from '../../sources/animeko.js';
import BahamutSource from '../../sources/bahamut.js';
import BilibiliSource from '../../sources/bilibili.js';
import HanjutvSource from '../../sources/hanjutv.js';
import HongguoSource from '../../sources/hongguo.js';
import IqiyiSource from '../../sources/iqiyi.js';
import LanercSource from '../../sources/lanerc.js';
import LeshiSource from '../../sources/leshi.js';
import MaiduiduiSource from '../../sources/maiduidui.js';
import MangoSource from '../../sources/mango.js';
import MiguSource from '../../sources/migu.js';
import RenrenSource from '../../sources/renren.js';
import SohuSource from '../../sources/sohu.js';
import TencentSource from '../../sources/tencent.js';
import XiguaSource from '../../sources/xigua.js';
import YoukuSource from '../../sources/youku.js';
import { withMockFetch } from '../helpers/context.js';

const baseSample = {
  comments: [
    { cid: 101, p: '2.50,1,16711680,u1', m: '滚动弹幕' },
    { cid: 102, p: '5.00,5,65280,u2', m: '顶部弹幕' },
    { cid: 103, p: '8.25,4,255,u3', m: '底部弹幕' },
  ],
};

test('14 个 JSON 平台源通过 BaseSource.normalizeComments 直接走对应 dan-any 适配器解析', async () => {
  Globals.init({ LOG_LEVEL: 'error', CONVERT_COLOR: 'default' });

  const cases = [
    {
      name: 'aiyifan',
      source: new AiyifanSource(),
      raw: [{ guid: 'g1', second: 12.5, position: 1, color: '#ff0000', contxt: '爱壹帆', good: 15 }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '12.50,5,16711680,[aiyifan]');
        assert.equal(out[0].m, '爱壹帆');
        assert.equal(out[0].like, 15);
      },
    },
    {
      name: 'animeko',
      source: new AnimekoSource(),
      raw: [{ id: 'a1', danmakuInfo: { playTime: 1500, location: 'TOP', color: 255, text: 'animeko' } }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '1.50,5,255,[animeko]');
        assert.equal(out[0].m, 'animeko');
      },
    },
    {
      name: 'bahamut',
      source: new BahamutSource(),
      raw: [{ sn: 10, time: 15, position: 1, color: '#FF0000', text: '巴哈', size: 1, userid: 'u' }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '1.50,5,16711680,[bahamut]');
        assert.equal(out[0].m, '巴哈');
      },
    },
    {
      name: 'hanjutv',
      source: new HanjutvSource(),
      raw: [
        { did: 1001, t: 2500, con: '韩小圈', fs: 5, sc: 16711680, ec: 255, tp: 2, lc: 88, _sourceLabel: '韩小圈' },
        { did: 1002, t: 3500, con: '极速版', fs: 5, sc: 65280, ec: 65280, tp: 1, lc: 12, _sourceLabel: '极速版' },
      ],
      check: (out) => {
        assert.equal(out.length, 2);
        assert.equal(out[0].p, '2.50,5,16711680,[韩小圈]');
        assert.equal(out[0].like, 88);
        assert.equal(out[0].color_v2, '16711680,255');
        assert.equal(out[0]._sourceLabel, '韩小圈');
        assert.equal(out[1].p, '3.50,1,65280,[极速版]');
        assert.equal(out[1].like, 12);
        assert.equal(out[1]._sourceLabel, '极速版');
      },
    },
    {
      name: 'lanerc',
      source: new LanercSource(),
      raw: [
        { id: 1, second: 8.04, position: 0, bcolor: '#80ff0000', content: '滚动' },
        { id: 2, second: 9, position: 1, bcolor: '#00ff00', content: '顶部' },
      ],
      check: (out) => {
        assert.equal(out.length, 2);
        assert.equal(out[0].p, '8.04,1,16711680,[lanerc]');
        assert.equal(out[1].p, '9.00,5,65280,[lanerc]');
      },
    },
    {
      name: 'leshi',
      source: new LeshiSource(),
      raw: [{ _id: '1234567890123456789', position: 1, start: '12.5', color: 'ff0000', font: 'm', txt: '乐视' }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '12.50,5,16711680,[leshi]');
        assert.equal(out[0].m, '乐视');
      },
    },
    {
      name: 'maiduidui',
      source: new MaiduiduiSource(),
      raw: [{ uuid: 'm1', times: 6.5, color: '#00ff00', colorList: ['#00ff00', '#0000ff'], barrageUuid: 1, content: '埋堆堆', likeNum: 4 }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '6.00,1,65280,[maiduidui]');
        assert.equal(out[0].m, '埋堆堆');
        assert.equal(out[0].like, 4);
        assert.equal(out[0].color_v2, '65280,255');
      },
    },
    {
      name: 'mango',
      source: new MangoSource(),
      raw: [{ id: 'mg1', time: 3500, content: '芒果', uid: 1, v2_position: 1, v2_color: { color_left: { r: 255, g: 0, b: 0 }, color_right: { r: 0, g: 0, b: 255 } }, v2_up_count: 20 }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '3.50,5,16711680,[imgo]');
        assert.equal(out[0].like, 20);
        assert.equal(out[0].color_v2, '16711680,255');
      },
    },
    {
      name: 'migu',
      source: new MiguSource(),
      raw: [{ commentId: '123', playtime: 7, type: '5', textcolor: '#00ff00', uid: 'u1', msg: '咪咕顶部', praiseCount: 11 }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '7.00,5,65280,[migu]');
        assert.equal(out[0].m, '咪咕顶部');
        assert.equal(out[0].like, 11);
      },
    },
    {
      name: 'renren',
      source: new RenrenSource(),
      raw: Object.assign(
        [
          { d: '广告期丢弃', p: '1,1,25,16777215,0,0,u,10,0,0,1' },
          { d: '正片弹幕', p: '10,1,25,16711680,0,0,u,11,0,0,9' },
        ],
        { adDurationMs: 2000, episodeId: '40356-100' },
      ),
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '8.00,1,16711680,[renren]');
        assert.equal(out[0].m, '正片弹幕');
        assert.equal(out[0].like, 9);
      },
    },
    {
      name: 'sohu',
      source: new SohuSource(),
      raw: [{ i: 's1', v: 12, c: '搜狐', fcount: 6, uid: 'u', created: 1700000000, t: { c: '#ff0000', p: 4 } }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '12.00,1,16711680,[sohu]');
        assert.equal(out[0].like, 6);
      },
    },
    {
      name: 'tencent',
      source: new TencentSource(),
      raw: [{ id: 't1', time_offset: '4200', content: '腾讯', up_count: '33', content_style: JSON.stringify({ position: 2, gradient_colors: ['ff0000', '0000ff'] }) }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '4.20,1,16711680,[qq]');
        assert.equal(out[0].like, 33);
        assert.equal(out[0].color_v2, '16711680,255');
      },
    },
    {
      name: 'xigua',
      source: new XiguaSource(),
      raw: [{ danmaku_id: '123', offset_time: 1500, text: '西瓜', digg_count: 2 }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '1.50,1,16777215,[xigua]');
        assert.equal(out[0].m, '西瓜');
        assert.equal(out[0].like, 2);
      },
    },
    {
      name: 'youku',
      source: new YoukuSource(),
      raw: [{ id: 1, playat: 5500, content: '优酷', propertis: JSON.stringify({ color: 16711680, pos: 1 }), extFields: { voteUp: 18 } }],
      check: (out) => {
        assert.equal(out.length, 1);
        assert.equal(out[0].p, '5.50,1,16711680,[youku]');
        assert.equal(out[0].like, 18);
      },
    },
  ];

  for (const backend of ['wasm', 'js']) {
    setDanAnyBackendForTest(backend);
    try {
      for (const item of cases) {
        const out = await item.source.normalizeComments(item.raw, item.name);
        item.check(out);
      }
    } finally {
      setDanAnyBackendForTest('auto');
    }
  }
});

test('bilibili / iqiyi / 5dm / hongguo 源直接通过 dan-any 对应适配器解析真实载荷（WASM 与 JS 一致）', async () => {
  Globals.init({ LOG_LEVEL: 'error' });

  const biliPbBytes = (await convertDanAny(baseSample, 'bili.pb')).data;
  const iqiyiXmlText = '<danmu><code>A00000</code><data><entry><int>0</int><list><bulletInfo><contentId>1</contentId><content>爱奇艺XML</content><showTime>5</showTime><color>ff0000</color><likeCount>9</likeCount></bulletInfo></list></entry></data></danmu>';
  const iqiyiPbBytes = (await convertDanAny(baseSample, 'iqiyi.pb')).data;

  const runAll = async () => {
    // 1. bilibili seg.so PB
    const bili = new BilibiliSource();
    const biliRes = await withMockFetch(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
      arrayBuffer: async () => biliPbBytes.buffer.slice(biliPbBytes.byteOffset, biliPbBytes.byteOffset + biliPbBytes.byteLength),
    }), () => bili.getEpisodeSegmentDanmu({ url: 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1&segment_index=1' }));

    // 2. iqiyi XML & PB (Brotli)
    const iqiyi = new IqiyiSource();
    const iqiyiXmlBr = brotliCompressSync(Buffer.from(iqiyiXmlText, 'utf8'));
    const iqiyiXmlRes = await withMockFetch(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
      arrayBuffer: async () => iqiyiXmlBr.buffer.slice(iqiyiXmlBr.byteOffset, iqiyiXmlBr.byteOffset + iqiyiXmlBr.byteLength),
    }), () => iqiyi.getEpisodeSegmentDanmu({ url: 'https://cmts.iqiyi.com/bullet/test_xml.br' }));

    const iqiyiPbBr = brotliCompressSync(Buffer.from(iqiyiPbBytes));
    const iqiyiPbRes = await withMockFetch(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
      arrayBuffer: async () => iqiyiPbBr.buffer.slice(iqiyiPbBr.byteOffset, iqiyiPbBr.byteOffset + iqiyiPbBr.byteLength),
    }), () => iqiyi.getEpisodeSegmentDanmu({ url: 'https://cmts.iqiyi.com/bullet/test_pb.br' }));

    // 3. 5dm
    const fiveDm = new FiveDmSource();
    fiveDm.loadDetail = async () => ({ config: { id: '56062', line: 1, episode: 7, rest: 'https://www.5dm.dev/wp-json/moe/v1/danmaku/56062', nonce: 'n' } });
    fiveDm.requestJson = async () => ({ code: 0, data: [[8.04, 0, 16777215, '0', '5dm弹幕'], [9, 0, 16777215, '0', '文明追番，请勿剧透！']] });
    const fiveDmRes = await fiveDm.getEpisodeDanmu('5dm:56062:1:7');

    // 4. hongguo (App payload)
    const hongguo = new HongguoSource();
    hongguo.request = async () => ({
      code: 0,
      data: {
        data_list: [{
          comment: {
            comment_id: 'hg-1',
            common: { content: { text: '红果弹幕' } },
            expand: { offset_time: 3200 },
            stat: { digg_count: 14 },
          },
        }],
        common_list_info: { cursor: '', has_more: false },
        extra: {},
      },
    });
    const hgWindow = await hongguo.fetchCommentWindow({ seriesId: 's1', vid: '12345678901' }, 0, '');

    return { biliRes, iqiyiXmlRes, iqiyiPbRes, fiveDmRes, hgComments: hgWindow.comments };
  };

  let wasmOut;
  let jsOut;
  try {
    setDanAnyBackendForTest('wasm');
    wasmOut = await runAll();
    setDanAnyBackendForTest('js');
    jsOut = await runAll();
  } finally {
    setDanAnyBackendForTest('auto');
  }

  assert.deepEqual(jsOut, wasmOut);
  assert.deepEqual(wasmOut.biliRes.map(c => [c.progress, c.mode, c.color, c.content]), [
    [2500, 1, 16711680, '滚动弹幕'],
    [5000, 5, 65280, '顶部弹幕'],
    [8250, 4, 255, '底部弹幕'],
  ]);
  assert.deepEqual(wasmOut.iqiyiXmlRes, [{ content: '爱奇艺XML', showTime: '5', color: 'ff0000', ct: 1, like: 9 }]);
  assert.deepEqual(wasmOut.iqiyiPbRes.map(c => [c.showTime, c.ct, c.color, c.content]), [
    ['2.5', 1, 'ff0000', '滚动弹幕'],
    ['5', 5, '00ff00', '顶部弹幕'],
    ['8.25', 4, '0000ff', '底部弹幕'],
  ]);
  assert.equal(wasmOut.fiveDmRes.length, 1);
  assert.equal(wasmOut.fiveDmRes[0].m, '5dm弹幕');
  assert.deepEqual(wasmOut.hgComments, [{ commentId: 'hg-1', offsetMs: 3200, text: '红果弹幕', diggCount: 14 }]);
});
