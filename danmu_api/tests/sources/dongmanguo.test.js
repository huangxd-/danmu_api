import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHmac, createHash, randomBytes } from 'node:crypto';
import { withMockFetch } from '../helpers/context.js';
import { importSourceDanAny } from '../../utils/dan-any.js';
import {
  DONGMANGUO_APP_ID,
  DONGMANGUO_BASE_PATH,
  DONGMANGUO_PAYLOADS,
  deriveBootstrapCandidates,
  esdkEncrypt,
  esdkDecrypt,
} from '../../utils/dongmanguo-esdk.js';
import DongmanguoSource, {
  buildDongmanguoLink,
  parseDongmanguoId,
  formatDongmanguoComments,
} from '../../sources/dongmanguo.js';
import { getSourceByKey } from '../../sources/registry.js';

const MASTER = 'dongmanguo-test-master-secret-key';
const SIGN = 'dongmanguo-test-sign-secret';

function buildStegoJpeg(config, timeSeconds) {
  const [cand] = deriveBootstrapCandidates(DONGMANGUO_PAYLOADS, DONGMANGUO_APP_ID, timeSeconds);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', cand.subarray(0, 32), iv);
  const clear = Buffer.from(JSON.stringify(config), 'utf8');
  const ct = Buffer.concat([cipher.update(clear), cipher.final()]);
  const mac = createHmac('sha256', cand.subarray(32, 64)).update(Buffer.concat([iv, ct])).digest();
  return Buffer.concat([
    Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]), Buffer.alloc(14), Buffer.from([0xFF, 0xD9]),
    Buffer.from([0x89, 0x50, 0x43, 0x47]),
    Buffer.from([(ct.length >>> 24) & 0xFF, (ct.length >>> 16) & 0xFF, (ct.length >>> 8) & 0xFF, ct.length & 0xFF]),
    iv, ct, mac,
  ]);
}

function mockBinaryResponse(bytes, headers = {}) {
  return {
    ok: true,
    status: 200,
    url: '',
    headers: new Headers(headers),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => '',
  };
}

function encryptResponse(data, nowSeconds) {
  return esdkEncrypt(Buffer.from(MASTER, 'ascii'), Buffer.from(JSON.stringify({
    timestamp: Date.now(), code: 200, success: true, msg: '操作成功', requestId: 'req-1', data,
  }), 'utf8'), nowSeconds);
}

function decodeRequest(bodyBase64, nowSeconds) {
  return JSON.parse(esdkDecrypt(Buffer.from(MASTER, 'ascii'), Buffer.from(bodyBase64, 'base64')).toString('utf8'));
}

test('dongmanguo ID 解析与链接构造', () => {
  assert.deepEqual(parseDongmanguoId('dongmanguo:318186725879181350:cn:3'), {
    videoId: '318186725879181350', playerCode: 'cn', episodeNum: 3,
  });
  assert.deepEqual(parseDongmanguoId('318186725879181350:newup-jp:12'), {
    videoId: '318186725879181350', playerCode: 'newup-jp', episodeNum: 12,
  });
  assert.deepEqual(parseDongmanguoId('318186725879181350'), {
    videoId: '318186725879181350', playerCode: '', episodeNum: null,
  });
  assert.equal(parseDongmanguoId('invalid'), null);
  assert.equal(parseDongmanguoId('318186725879181350:cn:0'), null);
  assert.equal(parseDongmanguoId('318186725879181350:cn:99999999999999999999999'), null);
  assert.equal(buildDongmanguoLink('318186725879181350', 'cn', 1), 'dongmanguo:318186725879181350:cn:1');
});

test('dongmanguo bootstrap、搜索、选集与弹幕池完整链路', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const bootstrapImage = buildStegoJpeg({ masterSecret: MASTER, signSecret: SIGN, configVersion: 5 }, nowSeconds);
  const source = new DongmanguoSource();
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push({ url: target, headers: init?.headers || {}, method: init?.method || 'GET', body: init?.body || '' });
    if (target.includes('/auth/bootstrap.jpg')) {
      return mockBinaryResponse(bootstrapImage);
    }
    const body = decodeRequest(init.body, nowSeconds);
    if (target.endsWith('/video/search')) {
      return mockBinaryResponse(encryptResponse({
        videos: [{
          id: '318186725879181350', title: '名侦探柯南', totalEpisodes: 2,
          year: 1996, imageUrl: 'https://img.test/cover.jpg',
          player: [{ playerCode: 'cn' }, { playerCode: 'newup-jp' }],
        }],
        pageinfo: { total: 1, pages: 1, pageSize: 20, pageIndex: 1 },
      }, nowSeconds), { 'X-Encrypted': 'esdk-v3' });
    }
    if (target.endsWith('/resolve/episodes')) {
      assert.equal(body.playerCode, 'cn');
      return mockBinaryResponse(encryptResponse({
        episodes: [
          { code: 'cn', episodeNum: 1, displayName: '第1集', sourceId: 's1' },
          { code: 'cn', episodeNum: 2, displayName: '第2集', sourceId: 's2' },
        ],
      }, nowSeconds), { 'X-Encrypted': 'esdk-v3' });
    }
    if (target.endsWith('/comment/danmaku')) {
      assert.equal(body.videoId, '318186725879181350');
      const list = calls.filter(call => call.url.endsWith('/comment/danmaku')).length === 1
        ? []
        : [
          { id: '326765836264103946', text: '滚动', time: 325, color: '#FFFFFF', likes: 1, fontSize: 25, type: 0 },
          { id: '326765836264103947', text: '顶部', time: 1509, color: '#80FF0000', likes: 2, fontSize: 36, type: 1 },
          { id: '326765836264103948', text: '底部', time: 2000, color: '#FFFFFF', likes: 0, fontSize: 18, type: 2 },
        ];
      return mockBinaryResponse(encryptResponse({
        list, poolKey: 'video:318186725879181350', total: list.length,
      }, nowSeconds), { 'X-Encrypted': 'esdk-v3' });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };

  await withMockFetch(fetchImpl, async () => {
    const results = await source.search('名侦探柯南');
    assert.equal(results.length, 1);
    assert.equal(results[0].mediaId, '318186725879181350');
    assert.equal(results[0].year, 1996);
    const searchCall = calls.find(call => call.url.endsWith('/video/search'));
    assert.equal(decodeRequest(searchCall.body, nowSeconds).pageIndex, 1);
    const { 'X-Signature': signature, 'X-Timestamp': ts, 'X-Nonce': nonce } = searchCall.headers;
    assert.equal(signature, createHash('md5').update(`${ts}${nonce}${DONGMANGUO_APP_ID}${SIGN}`).digest('hex'));

    const episodes = await source.getEpisodes('dongmanguo:318186725879181350:cn:1');
    assert.equal(episodes.length, 2);
    assert.equal(episodes[0].link, 'dongmanguo:318186725879181350:cn:1');
    assert.equal(episodes[1].title, '第2集');

    const raw = await source.getEpisodeDanmu(episodes[0].link);
    assert.equal(raw.length, 3, '空列表应重试而不是当作无弹幕');
    assert.equal(raw.poolKey, 'video:318186725879181350');
    assert.equal(calls.filter(call => call.url.endsWith('/comment/danmaku')).length, 2);

    const formatted = source.formatComments(raw);
    assert.equal(formatted.length, 3);
    assert.equal(formatted[0].mode, 1);
    assert.equal(formatted[1].mode, 5);
    assert.equal(formatted[2].mode, 4);
    assert.equal(formatted[1].color, 0xFF0000);
    assert.equal(formatted[0].like_num, 1);
    assert.equal(formatted[0].like, 1);

    const danAny = await importSourceDanAny('dan_any.adapter.dongmanguo-json', {
      code: 200, success: true, data: { list: raw, poolKey: 'video:318186725879181350', total: 3 },
    }, { platformTag: 'dongmanguo' });
    assert.equal(danAny.length, 3);
    assert.deepEqual(danAny.map(item => item.m), formatted.map(item => item.content));
  });
});

test('dongmanguo bootstrap 诱饵节点自动回退到下一个节点', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const bootstrapImage = buildStegoJpeg({ masterSecret: MASTER, signSecret: SIGN }, nowSeconds);
  let hostIndex = 0;
  const fetchImpl = async (url, init) => {
    const target = String(url);
    if (target.includes('/auth/bootstrap.jpg')) {
      hostIndex += 1;
      return mockBinaryResponse(hostIndex === 1 ? Buffer.from([0xFF, 0xD8, 0xFF, 0xD9, 0, 0, 0, 0]) : bootstrapImage);
    }
    assert.match(target, /rgxbm\.xiaoxiangkj\.com/);
    return mockBinaryResponse(encryptResponse({ list: [{ time: 100, text: '弹幕', color: '#FFFFFF' }] }, nowSeconds), { 'X-Encrypted': 'esdk-v3' });
  };
  const source = new DongmanguoSource();
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu('318186725879181350'));
  assert.equal(items.length, 1);
  assert.equal(items[0].text, '弹幕');
});

test('动漫共和国已在源注册表与配置列表中登记', () => {
  const source = getSourceByKey('dongmanguo');
  assert.ok(source instanceof DongmanguoSource);
});

test('formatDongmanguoComments 兼容 ARGB、短 hex 与数字时间字符串', () => {
  const result = formatDongmanguoComments([
    { id: 1, text: 'a', time: '1008', color: '#F00' },
    { id: 2, text: 'b', time: 2000, color: '80FF0000', type: 7 },
    { id: 3, text: '   ', time: 3000 },
    { id: 4, text: 'c', time: null },
    { id: 5, text: 'd', time: 4000, fontSize: 99, likes: 3 },
    null,
  ]);
  assert.equal(result.length, 3);
  assert.equal(result[0].progress, 1008);
  assert.equal(result[0].color, 0xFF0000);
  assert.equal(result[1].color, 0xFF0000);
  assert.equal(result[1].mode, 1);
  assert.equal(result[2].fontSize, 25);
  assert.equal(result[2].like, 3);
});

test('dongmanguo 解密失败时按节点顺序回退并刷新 bootstrap', async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const bootstrapImage = buildStegoJpeg({ masterSecret: MASTER, signSecret: SIGN }, nowSeconds);
  const calls = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('/auth/bootstrap.jpg')) return mockBinaryResponse(bootstrapImage);
    if (target.includes('qbfbf.zshtys888.com')) {
      return mockBinaryResponse(Buffer.from('decoy-ciphertext-payload-0123456789'), { 'X-Encrypted': 'esdk-v3' });
    }
    assert.match(target, /rgxbm\.xiaoxiangkj\.com/);
    return mockBinaryResponse(encryptResponse({ list: [{ time: 100, text: '回退弹幕', color: '#FFFFFF' }] }, nowSeconds), { 'X-Encrypted': 'esdk-v3' });
  };
  const source = new DongmanguoSource();
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu('318186725879181350'));
  assert.equal(items.length, 1);
  assert.equal(items[0].text, '回退弹幕');
  assert.equal(source.bootstrapState.host, 'https://rgxbm.xiaoxiangkj.com');
});

test('dongmanguo handleAnimes 对超出 JS 安全整数的 videoId 使用稳定 animeId 并保留集标题前缀', async () => {
  const { Globals } = await import('../../configs/globals.js');
  const { convertToAsciiSum } = await import('../../utils/codec-util.js');
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new DongmanguoSource();
  source.getEpisodes = async () => ([{
    vid: '362548032721436672', id: '362548032721436672:newup-jp:1', title: '第01集',
    link: buildDongmanguoLink('362548032721436672', 'newup-jp', 1),
  }]);
  const animes = [];
  await source.handleAnimes([{
    provider: 'dongmanguo', mediaId: '362548032721436672', title: 'FX战士久留美', year: 2026,
    imageUrl: '', episodeCount: 12, player: [{ playerCode: 'newup-jp' }],
  }], 'FX战士久留美', animes);
  assert.equal(animes.length, 1);
  assert.equal(animes[0].animeId, convertToAsciiSum('dongmanguo:362548032721436672'));
  assert.equal(animes[0].bangumiId, '362548032721436672');
  const saved = Globals.animes.find(a => a.bangumiId === '362548032721436672');
  assert.ok(saved, '应写入全局 anime 缓存');
  assert.equal(saved.links[0].title, '【dongmanguo】 第01集');
});
