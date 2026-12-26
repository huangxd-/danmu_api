import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, createHmac, generateKeyPairSync, randomBytes, sign as signPayload } from 'node:crypto';
import { Globals } from '../../configs/globals.js';
import { convertToAsciiSum } from '../../utils/codec-util.js';
import { withMockFetch } from '../helpers/context.js';
import { importSourceDanAny } from '../../utils/dan-any.js';
import {
  JCY_APP_ID,
  JCY_ADDRESSING_APP_ID,
  JCY_PAYLOADS,
  JCY_PAYLOAD_VERSION,
  assembleJcyBootstrapVersion,
  canonicalJson,
  jcyFingerprintHeaders,
  maesEncrypt,
  verifyJcyAddressing,
} from '../../utils/jcy-esdk.js';
import {
  deriveBootstrapCandidates,
  esdkEncrypt,
  esdkDecrypt,
} from '../../utils/dongmanguo-esdk.js';
import JcySource, {
  buildJcyLink,
  parseJcyId,
  formatJcyComments,
} from '../../sources/jcy.js';
import { getSourceByKey } from '../../sources/registry.js';

const MASTER = 'jcy-test-master-secret-key';
const SIGN = 'jcy-test-sign-secret';
const DEVICE_SECRET = 'jcy-device-secret-0123456789abcdef';
const TABLE = 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba9876543210+/';
const HMAC_SECRET = 'ab'.repeat(32);
const BOOTSTRAP_CONFIG = {
  masterSecret: MASTER,
  signSecret: SIGN,
  keyVersion: '7',
  fpAlgo: { version: '2', hmacSecret: HMAC_SECRET },
  mbase64Table: { tableStr: TABLE },
};

function makeSigningKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { publicKeyBase64: der.subarray(der.length - 32).toString('base64'), privateKey };
}

function buildStegoJpeg(config, timeSeconds, appId = JCY_APP_ID) {
  const [candidate] = deriveBootstrapCandidates(JCY_PAYLOADS, appId, timeSeconds);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc', candidate.subarray(0, 32), iv);
  const clear = Buffer.from(JSON.stringify(config), 'utf8');
  const ct = Buffer.concat([cipher.update(clear), cipher.final()]);
  const mac = createHmac('sha256', candidate.subarray(32, 64)).update(Buffer.concat([iv, ct])).digest();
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

function mockJsonResponse(data, url) {
  return {
    ok: true,
    status: 200,
    url,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(data),
  };
}

function mockTextResponse(text, url) {
  return {
    ok: true,
    status: 200,
    url,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  };
}

function encryptEnvelope(data, key, nowSeconds, code = 200) {
  return esdkEncrypt(Buffer.from(key), Buffer.from(JSON.stringify({
    timestamp: Date.now(), code, success: code === 200, msg: '操作成功', requestId: 'req-1', data,
  }), 'utf8'), nowSeconds);
}

function encryptRawEnvelope(jsonText, key, nowSeconds) {
  return esdkEncrypt(Buffer.from(key), Buffer.from(jsonText, 'utf8'), nowSeconds);
}

function decodeRequest(bodyBase64, key) {
  return JSON.parse(esdkDecrypt(Buffer.from(key), Buffer.from(bodyBase64, 'base64')).toString('utf8'));
}

function buildResolveEnvelope(privateKey, { bases } = {}) {
  const unsigned = {
    schema: 'addressing/v1',
    tenant_id: 3500710872285186n,
    app_id: BigInt(JCY_ADDRESSING_APP_ID),
    config_version: '0.8.4',
    ttl: 604800,
    endpoints: {
      polyvision: bases || [
        { protocol: 'https', host: 'poly.test', port: 443, priority: 0, weight: 100 },
        { protocol: 'http', host: '1.14.219.185', port: 7090, priority: 0, weight: 100 },
      ],
    },
  };
  const signature = signPayload(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64');
  const data = { ...unsigned, signed: true, signature, key_id: 'key01' };
  return { code: 0, message: 'success', data };
}

function jsonWithBigInts(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return `[${value.map(jsonWithBigInts).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${jsonWithBigInts(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function buildResolveJson(privateKey, { bases } = {}) {
  return jsonWithBigInts(buildResolveEnvelope(privateKey, { bases }));
}

function buildFetchImpl({ privateKey, nowMs, onCall, bases } = {}) {
  const nowSeconds = Math.floor(nowMs / 1000);
  const bootstrapImage = buildStegoJpeg(BOOTSTRAP_CONFIG, nowSeconds);
  return async (url, init) => {
    const target = String(url);
    const headers = init?.headers || {};
    if (target.includes('/api/v1/resolve')) {
      assert.equal(new URL(target).searchParams.get('app_id'), JCY_ADDRESSING_APP_ID);
      return mockTextResponse(buildResolveJson(privateKey, { bases }), target);
    }
    if (target.includes('/auth/bootstrap.jpg')) {
      const parsed = new URL(target);
      assert.equal(parsed.searchParams.get('appId'), JCY_APP_ID);
      assert.equal(parsed.searchParams.get('sv'), String(assembleJcyBootstrapVersion(JCY_PAYLOAD_VERSION)));
      return mockBinaryResponse(bootstrapImage, { date: new Date(nowMs).toUTCString() });
    }
    if (target.endsWith('/auth/negotiate')) {
      const body = decodeRequest(init.body, MASTER);
      assert.equal(body.platform, 'Android');
      assert.match(body.deviceId, /^[0-9a-f]{32}$/);
      assert.equal(headers['X-Key-Version'], '7');
      return mockBinaryResponse(encryptEnvelope(
        { deviceId: body.deviceId, deviceSecret: DEVICE_SECRET, keyVersion: '8' },
        MASTER,
        nowSeconds,
      ));
    }
    const body = decodeRequest(init.body, DEVICE_SECRET);
    const ts = headers['X-Timestamp'];
    const nonce = headers['X-Nonce'];
    assert.equal(headers['X-Signature'], createHash('md5').update(`${ts}${nonce}${JCY_APP_ID}${SIGN}`).digest('hex'));
    assert.equal(headers['X-Key-Version'], '8');
    assert.equal(headers['X-FP-Algo'], '2');
    assert.match(headers['X-Device-Id'], /^[0-9a-f]{32}$/);
    assert.equal(headers['X-FP-Sign'], createHmac('sha256', Buffer.from(HMAC_SECRET, 'hex')).update(headers['X-Device-Fingerprint']).digest('hex'));
    return onCall({ target, body, headers, nowSeconds });
  };
}

test('jcy ID 解析与链接构造', () => {
  assert.equal(buildJcyLink('362548032721436672', 'cycani', 2), 'jcy:362548032721436672:cycani:2');
  assert.deepEqual(parseJcyId('jcy:362548032721436672:cycani:2'), {
    videoId: '362548032721436672', playerCode: 'cycani', episodeNum: 2,
  });
  assert.deepEqual(parseJcyId('362548032721436672'), {
    videoId: '362548032721436672', playerCode: '', episodeNum: null,
  });
  assert.equal(parseJcyId('invalid'), null);
  assert.equal(parseJcyId('362548032721436672:cycani:0'), null);
  assert.equal(parseJcyId('362548032721436672:cycani:99999999999999999999999'), null);
});

test('jcy 寻址签名校验与 bootstrap 版本派生', () => {
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const envelope = buildResolveEnvelope(privateKey);
  const result = verifyJcyAddressing(envelope.data, { signingPublicKey: publicKeyBase64, addressingAppId: JCY_ADDRESSING_APP_ID });
  assert.deepEqual(result.bases, ['https://poly.test', 'http://1.14.219.185:7090']);
  assert.equal(result.ttl, 3600);

  assert.throws(() => verifyJcyAddressing({ ...envelope.data, app_id: 'bad' }, {
    signingPublicKey: publicKeyBase64,
    addressingAppId: JCY_ADDRESSING_APP_ID,
  }), /寻址签名无效/);
  const tampered = { ...envelope.data, ttl: 120 };
  assert.throws(() => verifyJcyAddressing(tampered, {
    signingPublicKey: publicKeyBase64,
    addressingAppId: JCY_ADDRESSING_APP_ID,
  }), /寻址签名校验失败/);
  assert.equal(assembleJcyBootstrapVersion('9b538b49'), 1);
});

test('jcy 寻址过滤内网、回环与本地服务域名节点', () => {
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const envelope = buildResolveEnvelope(privateKey, {
    bases: [
      { protocol: 'https', host: '127.0.0.1', port: 443, priority: 0 },
      { protocol: 'http', host: '192.168.1.10', port: 8080, priority: 0 },
      { protocol: 'http', host: '10.0.0.5', port: 8080, priority: 0 },
      { protocol: 'http', host: '169.254.169.254', port: 80, priority: 0 },
      { protocol: 'https', host: '[::1]', port: 443, priority: 0 },
      { protocol: 'https', host: 'redis.internal', port: 443, priority: 0 },
      { protocol: 'https', host: 'localhost', port: 443, priority: 0 },
      { protocol: 'https', host: 'poly.public.test', port: 443, priority: 1 },
    ],
  });
  const result = verifyJcyAddressing(envelope.data, {
    signingPublicKey: publicKeyBase64,
    addressingAppId: JCY_ADDRESSING_APP_ID,
  });
  assert.deepEqual(result.bases, ['https://poly.public.test']);

  const privateOnly = buildResolveEnvelope(privateKey, {
    bases: [{ protocol: 'https', host: '127.0.0.1', port: 443, priority: 0 }],
  });
  assert.throws(() => verifyJcyAddressing(privateOnly.data, {
    signingPublicKey: publicKeyBase64,
    addressingAppId: JCY_ADDRESSING_APP_ID,
  }), /寻址未返回可用节点/);
});

test('jcy MAES 加密与设备指纹头与固定向量一致', () => {
  const key = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
  const encrypted = maesEncrypt(Buffer.from('jcy-fingerprint-vector-payload-0123456789', 'utf8'), key);
  assert.equal(encrypted.toString('hex'), 'eea258c8d2128461033efda3df956839bd506bcc7c3b453193e05b2ea9f8c670b58d83ef8144739606d27ca4091e358b');
  const headers = jcyFingerprintHeaders({
    mbase64Table: { tableStr: TABLE },
    fpAlgo: { hmacSecret: key.toString('hex'), version: 3 },
  }, 'a1b2c3d4e5f60718293a4b5c6d7e8f90', 1767225600000);
  assert.equal(headers['X-Device-Id'], 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
  assert.equal(headers['X-FP-Algo'], '3');
  assert.equal(headers['X-FP-Sign'], '1cbb9f8509948a8f219c27aee8bb47798432b97d8fb46c9cf1c8aa29a3484bf1');
  assert.ok(headers['X-Device-Fingerprint'].length > 64);
});

test('jcy 寻址、bootstrap、协商、搜索、选集与弹幕池完整链路', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const calls = [];
  let danmakuCount = 0;
  const fetchImpl = buildFetchImpl({
    privateKey,
    nowMs,
    onCall: ({ target, body }) => {
      calls.push({ target, body });
      const nowSeconds = Math.floor(nowMs / 1000);
      if (target.endsWith('/video/search')) {
        assert.equal(body.keyword, 'FX战士久留美');
        assert.equal(body.pageIndex, 1);
        return mockBinaryResponse(encryptRawEnvelope(
          '{"timestamp":1,"code":200,"success":true,"msg":"操作成功","requestId":"r1","data":{"videos":[{"id":363684657632575492,"title":"FX战士久留美","year":2026,"coverUrl":"https://img.test/fx.jpg","totalEpisodes":2,"categoryName":"日漫","player":[{"playerCode":"cycani"}]}],"pageinfo":{"total":1,"pages":1,"pageSize":10,"pageIndex":1}}}',
          DEVICE_SECRET,
          nowSeconds,
        ));
      }
      if (target.endsWith('/video/detail')) {
        assert.equal(body.videoId, '363684657632575492');
        return mockBinaryResponse(encryptEnvelope({
          video: {
            id: '363684657632575492', title: 'FX战士久留美', year: 2026,
            coverUrl: 'https://img.test/fx.jpg', totalEpisodes: 2,
            player: [{ playerCode: 'cycani' }, { playerCode: 'backup' }],
          },
        }, DEVICE_SECRET, nowSeconds));
      }
      if (target.endsWith('/resolve/episodes')) {
        assert.equal(body.videoId, '363684657632575492');
        assert.equal(body.code, 'cycani');
        return mockBinaryResponse(encryptEnvelope({
          episodes: [
            { code: 'cycani', episodeNum: 1, displayName: '第01集' },
            { code: 'cycani', episodeNum: 2, episodeName: '第02集' },
            { code: 'cycani', episodeNum: 2, displayName: '重复集' },
            { code: 'other', episodeNum: 3, displayName: '其他线路' },
          ],
        }, DEVICE_SECRET, nowSeconds));
      }
      if (target.endsWith('/comment/danmaku')) {
        danmakuCount += 1;
        assert.equal(body.videoId, '363684657632575492');
        assert.equal(body.playerCode, 'cycani');
        assert.equal(body.episodeNum, 2);
        const list = danmakuCount === 1 ? [] : [
          { id: '381926977131802624', text: '滚动', time: 325, color: '#FFFFFF', likes: 1, fontSize: 25, type: 0 },
          { id: '381926977131802625', text: '顶部', time: 1509, color: '#80FF0000', likes: 2, fontSize: 36, type: 1 },
          { id: '381926977131802626', text: '底部', time: 2000, color: '#F00', likes: 0, fontSize: 18, type: 2 },
        ];
        return mockBinaryResponse(encryptEnvelope({
          list, poolKey: 'video:363684657632575492', total: list.length,
        }, DEVICE_SECRET, nowSeconds));
      }
      throw new Error(`unexpected fetch: ${target}`);
    },
  });

  const source = new JcySource({ signingPublicKey: publicKeyBase64 });
  let negotiateCount = 0;
  const wrappedFetch = async (url, init) => {
    if (String(url).endsWith('/auth/negotiate')) negotiateCount += 1;
    return fetchImpl(url, init);
  };
  await withMockFetch(wrappedFetch, async () => {
    const results = await source.search('FX战士久留美');
    assert.equal(results.length, 1);
    assert.equal(results[0].mediaId, '363684657632575492');
    assert.equal(results[0].year, 2026);
    assert.equal(results[0].type, '日漫');
    assert.deepEqual(results[0].player, [{ playerCode: 'cycani' }]);

    const episodes = await source.getEpisodes('jcy:363684657632575492');
    assert.equal(episodes.length, 2);
    assert.equal(episodes[0].link, 'jcy:363684657632575492:cycani:1');
    assert.equal(episodes[1].title, '第02集');
    assert.equal(episodes[1].link, 'jcy:363684657632575492:cycani:2');

    const raw = await source.getEpisodeDanmu(episodes[1].link);
    assert.equal(raw.length, 3, '空弹幕池应重试');
    assert.equal(raw.poolKey, 'video:363684657632575492');

    const formatted = source.formatComments(raw);
    assert.equal(formatted.length, 3);
    assert.equal(formatted[0].progress, 325);
    assert.equal(formatted[0].mode, 1);
    assert.equal(formatted[0].like_num, 1);
    assert.equal(formatted[1].mode, 5);
    assert.equal(formatted[1].color, 0xFF0000);
    assert.equal(formatted[1].fontSize, 36);
    assert.equal(formatted[2].mode, 4);
    assert.equal(formatted[2].color, 0xFF0000);

    const danAny = await importSourceDanAny('dan_any.adapter.dongmanguo-json', {
      code: 200, success: true, data: { list: raw, poolKey: 'video:363684657632575492', total: 3 },
    }, { platformTag: 'jcy', extractLikes: true });
    assert.equal(danAny.length, 3);
    assert.deepEqual(danAny.map(item => item.m), formatted.map(item => item.content));
    assert.deepEqual(danAny.map(item => Number(item.p.split(',')[1])), formatted.map(item => item.mode));
  });
  assert.equal(negotiateCount, 1, '同会话内业务请求共享一次协商');
  assert.equal(calls.filter(call => call.target.endsWith('/comment/danmaku')).length, 2);
});

test('jcy 设备指纹头按协商设备与时间戳生成', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const source = new JcySource({ signingPublicKey: publicKeyBase64 });
  let deviceId = '';
  const fetchImpl = buildFetchImpl({
    privateKey,
    nowMs,
    onCall: ({ target, headers }) => {
      deviceId = headers['X-Device-Id'];
      const expected = jcyFingerprintHeaders(BOOTSTRAP_CONFIG, deviceId, Number(headers['X-Timestamp']));
      assert.equal(headers['X-Device-Fingerprint'], expected['X-Device-Fingerprint']);
      assert.equal(headers['X-FP-Sign'], expected['X-FP-Sign']);
      assert.equal(headers['X-FP-Algo'], expected['X-FP-Algo']);
      assert.equal(headers['X-Device-Id'], expected['X-Device-Id']);
      assert.equal(target, 'https://poly.test/api/v1/app/client/video/search');
      return mockBinaryResponse(encryptEnvelope({ videos: [] }, DEVICE_SECRET, Math.floor(nowMs / 1000)));
    },
  });
  const results = await withMockFetch(fetchImpl, () => source.search('测试'));
  assert.deepEqual(results, []);
  assert.match(deviceId, /^[0-9a-f]{32}$/);
});

test('jcy 业务返回 401 时刷新会话并重试一次', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const nowSeconds = Math.floor(nowMs / 1000);
  let negotiateCount = 0;
  let searchCount = 0;
  const fetchImpl = async (url, init) => {
    const target = String(url);
    if (target.includes('/api/v1/resolve')) return mockTextResponse(buildResolveJson(privateKey), target);
    if (target.includes('/auth/bootstrap.jpg')) {
      return mockBinaryResponse(buildStegoJpeg(BOOTSTRAP_CONFIG, nowSeconds), { date: new Date(nowMs).toUTCString() });
    }
    if (target.endsWith('/auth/negotiate')) {
      negotiateCount += 1;
      const body = decodeRequest(init.body, MASTER);
      return mockBinaryResponse(encryptEnvelope(
        { deviceId: body.deviceId, deviceSecret: DEVICE_SECRET, keyVersion: '8' }, MASTER, nowSeconds,
      ));
    }
    searchCount += 1;
    if (searchCount === 1) {
      return mockBinaryResponse(encryptEnvelope({ error: 'unauthorized' }, DEVICE_SECRET, nowSeconds, 401));
    }
    return mockBinaryResponse(encryptEnvelope({
      videos: [{ id: '363684657632575492', title: '恢复', year: 2026 }],
    }, DEVICE_SECRET, nowSeconds));
  };
  const source = new JcySource({ signingPublicKey: publicKeyBase64 });
  const results = await withMockFetch(fetchImpl, () => source.search('测试'));
  assert.equal(results.length, 1);
  assert.equal(results[0].title, '恢复');
  assert.equal(negotiateCount, 2);
  assert.equal(searchCount, 2);
});

test('jcy bootstrap 节点失败时自动回退到下一个节点', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const nowSeconds = Math.floor(nowMs / 1000);
  let bootstrapCount = 0;
  const fetchImpl = async (url, init) => {
    const target = String(url);
    if (target.includes('/api/v1/resolve')) return mockTextResponse(buildResolveJson(privateKey), target);
    if (target.includes('/auth/bootstrap.jpg')) {
      bootstrapCount += 1;
      const image = bootstrapCount === 1
        ? Buffer.from([0xFF, 0xD8, 0xFF, 0xD9, 0, 0, 0, 0])
        : buildStegoJpeg(BOOTSTRAP_CONFIG, nowSeconds);
      return mockBinaryResponse(image, { date: new Date(nowMs).toUTCString() });
    }
    if (target.endsWith('/auth/negotiate')) {
      const body = decodeRequest(init.body, MASTER);
      return mockBinaryResponse(encryptEnvelope(
        { deviceId: body.deviceId, deviceSecret: DEVICE_SECRET, keyVersion: '8' }, MASTER, nowSeconds,
      ));
    }
    assert.match(target, /^http:\/\/1\.14\.219\.185:7090/);
    assert.doesNotThrow(() => decodeRequest(init.body, DEVICE_SECRET));
    return mockBinaryResponse(encryptEnvelope({
      list: [{ id: '1', text: '回退弹幕', time: 100, color: '#FFFFFF', fontSize: 25 }],
    }, DEVICE_SECRET, nowSeconds));
  };
  const source = new JcySource({ signingPublicKey: publicKeyBase64 });
  const items = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu('jcy:363684657632575492:cycani:1'));
  assert.equal(items.length, 1);
  assert.equal(items[0].text, '回退弹幕');
  assert.equal(source.session.base, 'http://1.14.219.185:7090');
});

test('囧次元已在源注册表登记', () => {
  assert.ok(getSourceByKey('jcy') instanceof JcySource);
});

test('formatJcyComments 处理类型、颜色格式与非法项', () => {
  const result = formatJcyComments([
    { id: '1', text: '滚动', time: 325, color: '#FFFFFF', likes: 1, fontSize: 25, type: 0 },
    { id: '2', text: '短色', time: '1008', color: '#F00', type: 1 },
    { id: '3', text: '八位', time: 2000, color: '#80FF0000', type: 2 },
    { id: '4', text: '非法字号', time: 4000, fontSize: 99 },
    { id: '5', text: '   ', time: 3000 },
    { id: '6', text: '未知类型', time: 5000, type: 7 },
    { id: '7', text: '无效时间', time: null },
    null,
  ]);
  assert.equal(result.length, 5);
  assert.equal(result[0].mode, 1);
  assert.equal(result[0].like, 1);
  assert.equal(result[0].like_num, 1);
  assert.equal(result[1].progress, 1008);
  assert.equal(result[1].mode, 5);
  assert.equal(result[1].color, 0xFF0000);
  assert.equal(result[2].mode, 4);
  assert.equal(result[2].color, 0xFF0000);
  assert.equal(result[3].fontSize, 25);
  assert.equal(result[4].mode, 1);
  assert.equal(result[4].color, 0xFFFFFF);
});

test('jcy handleAnimes 使用稳定 animeId 并保留集标题前缀', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new JcySource();
  source.getEpisodes = async () => ([{
    vid: '362548032721436672', id: '362548032721436672:cycani:1', title: '第01集',
    link: buildJcyLink('362548032721436672', 'cycani', 1),
  }]);
  const animes = [];
  await source.handleAnimes([{
    provider: 'jcy', mediaId: '362548032721436672', title: 'FX战士久留美', year: 2026,
    type: '日漫', typeDescription: '日漫', imageUrl: '', episodeCount: 12,
    player: [{ playerCode: 'cycani' }],
  }], 'FX战士久留美', animes);
  assert.equal(animes.length, 1);
  assert.equal(animes[0].animeId, convertToAsciiSum('jcy:362548032721436672'));
  assert.equal(animes[0].bangumiId, '362548032721436672');
  assert.equal(animes[0].animeTitle, 'FX战士久留美(2026)【日漫】from jcy');
  const saved = Globals.animes.find(a => a.bangumiId === '362548032721436672');
  assert.ok(saved, '应写入全局 anime 缓存');
  assert.equal(saved.links[0].title, '【jcy】 第01集');
});

test('jcy 分段请求通过注册表分发并返回弹幕', async () => {
  Globals.init({ LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: '0', RATE_LIMIT_MAX_REQUESTS: '0' });
  const { publicKeyBase64, privateKey } = makeSigningKey();
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const nowSeconds = Math.floor(nowMs / 1000);
  const fetchImpl = buildFetchImpl({
    privateKey,
    nowMs,
    onCall: ({ target }) => {
      if (target.endsWith('/video/detail')) {
        return mockBinaryResponse(encryptEnvelope({
          video: { id: '363684657632575492', player: [{ playerCode: 'cycani' }] },
        }, DEVICE_SECRET, nowSeconds));
      }
      return mockBinaryResponse(encryptEnvelope({
        list: [
          { id: '1', text: '弹幕1', time: 100, color: '#FFFFFF', fontSize: 25 },
          { id: '2', text: '弹幕2', time: 200, color: '#FFFFFF', fontSize: 25 },
        ],
        poolKey: 'video:363684657632575492', total: 2,
      }, DEVICE_SECRET, nowSeconds));
    },
  });
  const { getSegmentComment } = await import('../../apis/dandan-api.js');
  const source = getSourceByKey('jcy');
  source.protocol.signingPublicKey = publicKeyBase64;
  source.session = null;
  source.sessionPromise = null;
  const body = await withMockFetch(fetchImpl, async () => {
    const segments = await source.getEpisodeDanmuSegments(buildJcyLink('363684657632575492', '', 1));
    const response = await getSegmentComment(segments.segmentList[0], 'json');
    return await response.json();
  });
  assert.equal(body.comments.length, 2);
});
