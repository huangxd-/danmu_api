import test from 'node:test';
import assert from 'node:assert';
import { Globals } from '../../configs/globals.js';
import {
  DEFAULT_SOURCE_CHANNELS,
  parseSourceChannels,
  resolveSourceChannels,
  runChannelFallback,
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

test('runChannelFallback 跳过异常与空结果，全部失败时返回 null', async () => {
  Globals.init({ SOURCE_CHANNELS: 'iqiyi:br,z' });
  const tried = [];
  const { channel, result } = await runChannelFallback('iqiyi', {
    br: () => { tried.push('br'); throw new Error('network error'); },
    z: () => { tried.push('z'); return []; },
  });
  assert.deepEqual(tried, ['br', 'z']);
  assert.equal(channel, null);
  assert.equal(result, null);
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
