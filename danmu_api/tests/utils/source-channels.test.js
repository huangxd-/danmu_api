import test from 'node:test';
import assert from 'node:assert';
import { Globals } from '../../configs/globals.js';
import {
  DEFAULT_SOURCE_CHANNELS,
  parseSourceChannels,
  resolveSourceChannels,
  runChannelFallback,
  parseChannelJson,
  assertChannelSuccess,
} from '../../utils/source-channels.js';

test('parseSourceChannels 解析多源通道并忽略空项', () => {
  assert.deepEqual(
    parseSourceChannels('bilibili:web,app,creator; youku:apk,cdn,web ;;iqiyi:z;'),
    { bilibili: ['web', 'app', 'creator'], youku: ['apk', 'cdn', 'web'], iqiyi: ['z'] }
  );
  assert.deepEqual(parseSourceChannels(''), {});
});

test('resolveSourceChannels 按用户配置顺序并去重', () => {
  Globals.init({ SOURCE_CHANNELS: 'youku:web,apk,web;iqiyi:z' });
  assert.deepEqual(resolveSourceChannels('youku'), ['web', 'apk']);
  assert.deepEqual(resolveSourceChannels('iqiyi'), ['z']);
  assert.deepEqual(resolveSourceChannels('tencent'), DEFAULT_SOURCE_CHANNELS.tencent);
});

test('resolveSourceChannels bilibili 默认顺序为 web_wbi、app、web，creator 仅显式配置时启用', () => {
  Globals.init({});
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web_wbi', 'web']);
  Globals.init({ BILIBILI_ACCESS_KEY: 'k', BILIBILI_COOKIE: 'SESSDATA=abc' });
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web_wbi', 'app', 'web']);
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web_wbi,creator', BILIBILI_COOKIE: 'SESSDATA=abc' });
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web_wbi', 'creator']);
});

test('resolveSourceChannels 需要登录态的通道仅在 Cookie 含 SESSDATA 时启用', () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:creator,web' });
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web']);

  Globals.init({ SOURCE_CHANNELS: 'bilibili:creator,web', BILIBILI_COOKIE: 'bili_jct=abc123; buvid3=xyz' });
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web']);

  Globals.init({ SOURCE_CHANNELS: 'bilibili:creator,web', BILIBILI_COOKIE: 'SESSDATA=test' });
  assert.deepEqual(resolveSourceChannels('bilibili'), ['creator', 'web']);
});

test('runChannelFallback 按配置顺序回退到首个有效结果', async () => {
  Globals.init({ SOURCE_CHANNELS: 'mango:opbarrage,web' });
  const tried = [];
  const { channel, result } = await runChannelFallback('mango', {
    web: () => { tried.push('web'); return ['web']; },
    opbarrage: () => { tried.push('opbarrage'); return ['opbarrage']; },
  });
  assert.deepEqual(tried, ['opbarrage']);
  assert.equal(channel, 'opbarrage');
  assert.deepEqual(result, ['opbarrage']);
});

test('runChannelFallback 空数组视为成功响应，异常或无响应才回退下一通道', async () => {
  Globals.init({ SOURCE_CHANNELS: 'iqiyi:br,z' });
  const tried = [];
  const { channel, result } = await runChannelFallback('iqiyi', {
    br: () => { tried.push('br'); return []; },
    z: () => { tried.push('z'); return ['fallback']; },
  });
  assert.deepEqual(tried, ['br']);
  assert.equal(channel, 'br');
  assert.deepEqual(result, []);

  const tried2 = [];
  const failed = await runChannelFallback('iqiyi', {
    br: () => { tried2.push('br'); throw new Error('network error'); },
    z: () => { tried2.push('z'); return null; },
  });
  assert.deepEqual(tried2, ['br', 'z']);
  assert.equal(failed.channel, null);
  assert.equal(failed.result, null);
});

test('resolveSourceChannels 忽略未知通道且凭据门控失败时回退默认通道', () => {
  Globals.init({ SOURCE_CHANNELS: 'aiyifan:weeb;bilibili:app' });
  assert.deepEqual(resolveSourceChannels('aiyifan'), ['app', 'web']);
  assert.deepEqual(resolveSourceChannels('bilibili'), ['web_wbi', 'web']);
});

test('runChannelFallback 兼容字符串 label 参数', async () => {
  Globals.init({ SOURCE_CHANNELS: 'mango:opbarrage,web' });
  const { channel } = await runChannelFallback('mango', {
    opbarrage: () => ['op'],
    web: () => ['web'],
  }, 'segment=0');
  assert.equal(channel, 'opbarrage');
});

test('Forward 运行时跳过 iqiyi z 通道（无 zlib 解压能力）', () => {
  Globals.init({ SOURCE_CHANNELS: 'iqiyi:br,z' });
  const previous = globalThis.__FORWARD_WIDGET__;
  globalThis.__FORWARD_WIDGET__ = true;
  try {
    assert.deepEqual(resolveSourceChannels('iqiyi'), ['br']);
  } finally {
    if (previous === undefined) delete globalThis.__FORWARD_WIDGET__;
    else globalThis.__FORWARD_WIDGET__ = previous;
  }
});

test('parseChannelJson 解析字符串 JSON 并为畸形响应保留通道标签', () => {
  assert.deepEqual(parseChannelJson({ data: '{"code":0,"data":[]}' }, '[test]'), { code: 0, data: [] });
  assert.throws(() => parseChannelJson({ data: '' }, '[test]'), /\[test\] 上游响应为空/);
  assert.throws(() => parseChannelJson({ data: '{bad' }, '[test]'), /\[test\] 上游响应非 JSON/);
  assert.throws(() => parseChannelJson({ data: 123 }, '[test]'), /\[test\] 上游响应非对象/);
});

test('assertChannelSuccess 识别 code、mtop ret 数组与 mango status', () => {
  assert.doesNotThrow(() => assertChannelSuccess({ code: 0, data: { items: [] } }, { label: '[test]' }));
  assert.doesNotThrow(() => assertChannelSuccess({ ret: ['0'], data: {} }, { label: '[test]' }));
  assert.doesNotThrow(() => assertChannelSuccess({ ret: ['0::success'], data: {} }, { label: '[test]' }));
  assert.doesNotThrow(() => assertChannelSuccess({ status: 0, data: { items: [] } }, { label: '[test]' }));
  assert.doesNotThrow(() => assertChannelSuccess({ code: 1, data: { list: [] } }, { label: '[test]', allowedCodes: [1] }));
  assert.throws(() => assertChannelSuccess({ ret: ['-1'], msg: 'fail' }, { label: '[test]' }), /非预期 code=-1 msg=fail/);
  assert.throws(() => assertChannelSuccess({ status: 5000, msg: 'rate limited', data: { items: [] } }, { label: '[test]' }), /非预期 code=5000/);
  assert.throws(() => assertChannelSuccess({ msg: 'service unavailable' }, { label: '[test]' }), /非预期 msg=service unavailable/);
});
