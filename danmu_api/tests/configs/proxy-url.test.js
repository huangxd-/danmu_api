// PROXY_URL 代理地址构造：正向代理回退 5321、万能/特定反代改写与优先级（特定 > 万能 > 正向）
// 全部离线：makeProxyUrl 仅做字符串/URL 改写，不发请求。

import test from 'node:test';
import assert from 'node:assert';
import { Globals, globals } from '../../configs/globals.js';

function withProxy(proxyUrl) {
  Globals.init({ LOG_LEVEL: 'error', PROXY_URL: proxyUrl });
}

test('makeProxyUrl 未配置或目标非法时原样返回', () => {
  withProxy('');
  assert.equal(globals.makeProxyUrl('https://api.gamer.com.tw/x'), 'https://api.gamer.com.tw/x');
  withProxy('http://127.0.0.1:7890');
  assert.equal(globals.makeProxyUrl('not a url'), 'not a url');
  assert.equal(globals.makeProxyUrl(''), '');
});

test('makeProxyUrl 正向代理回退到 5321 中转地址', () => {
  withProxy('http://127.0.0.1:7890');
  const target = 'https://api.gamer.com.tw/mobile_app/anime/v1/search.php?kw=%E8%86%BD';
  assert.equal(
    globals.makeProxyUrl(target),
    `http://127.0.0.1:5321/proxy?url=${encodeURIComponent(target)}`
  );
});

test('makeProxyUrl 使用服务实际绑定的回环端口', (t) => {
  const previousPort = Globals.loopbackProxyPort;
  t.after(() => { Globals.loopbackProxyPort = previousPort; });
  Globals.loopbackProxyPort = 45678;
  withProxy('http://127.0.0.1:7890');
  assert.equal(globals.makeProxyUrl('https://example.com/'), 'http://127.0.0.1:45678/proxy?url=https%3A%2F%2Fexample.com%2F');
});

test('makeProxyUrl 万能反代按前缀拼接目标地址', () => {
  withProxy('@https://universal.example/');
  assert.equal(
    globals.makeProxyUrl('https://api.bilibili.com/x/web-interface/search'),
    'https://universal.example/https://api.bilibili.com/x/web-interface/search'
  );
});

test('makeProxyUrl 特定反代改写协议、主机与路径前缀', () => {
  withProxy('bahamut@https://bahamut-proxy.example/bahamut,animeko@https://animeko-proxy.example/bgm');
  assert.equal(
    globals.makeProxyUrl('https://api.gamer.com.tw/mobile_app/anime/v1/search.php?kw=abc'),
    'https://bahamut-proxy.example/bahamut/mobile_app/anime/v1/search.php?kw=abc'
  );
  assert.equal(
    globals.makeProxyUrl('https://api.bgm.tv/v0/search/subjects?limit=20'),
    'https://animeko-proxy.example/bgm/v0/search/subjects?limit=20'
  );
});

test('makeProxyUrl 优先级：特定反代 > 万能反代 > 正向代理', () => {
  withProxy('http://127.0.0.1:7890,bahamut@https://bahamut-proxy.example/bahamut,@https://universal.example');
  assert.equal(
    globals.makeProxyUrl('https://api.gamer.com.tw/anime/v1/danmu.php?videoSn=1'),
    'https://bahamut-proxy.example/bahamut/anime/v1/danmu.php?videoSn=1',
    '命中特定反代时优先于万能反代与正向代理'
  );
  assert.equal(
    globals.makeProxyUrl('https://api.bilibili.com/x/web-interface/search'),
    'https://universal.example/https://api.bilibili.com/x/web-interface/search',
    '未命中特定反代时万能反代优先于正向代理'
  );
  assert.equal(
    globals.makeProxyUrl('https://5dm.dev/api'),
    'https://universal.example/https://5dm.dev/api',
    '非特定源域名同样先用万能反代'
  );
});

test('makeProxyUrl 特定反代无路径前缀时保持目标路径', () => {
  withProxy('bahamut@https://proxy.example.com');
  assert.equal(
    globals.makeProxyUrl('https://api.gamer.com.tw/anime/v1/video.php?videoSn=2'),
    'https://proxy.example.com/anime/v1/video.php?videoSn=2'
  );
});

test('makeProxyUrl dandan 特定反代仅匹配 danmaku-anywhere 镜像域名', () => {
  withProxy('dandan@https://dandan-proxy.example/ddp');
  assert.equal(
    globals.makeProxyUrl('https://api.danmaku.weeblify.app/ddp/v1?path=/v2/bangumi/18622'),
    'https://dandan-proxy.example/ddp/ddp/v1?path=/v2/bangumi/18622'
  );
  assert.equal(
    globals.makeProxyUrl('https://nipaplay.aimes-soft.com/dandanplay/api/v2/bangumi/18622'),
    'https://nipaplay.aimes-soft.com/dandanplay/api/v2/bangumi/18622',
    'NipaPlay 中转弹弹play服务端不命中 dandan 特定反代'
  );
  assert.equal(
    globals.makeProxyUrl('https://evil-weeblify.app/x'),
    'https://evil-weeblify.app/x',
    '非 weeblify.app 域名不命中 dandan 特定反代'
  );
});

test('makeProxyUrl 在 Vercel/Cloudflare 等 Serverless 平台不回退 127.0.0.1:5321，反代规则仍正常生效', () => {
  const prevPlatform = Globals.deployPlatform;
  try {
    const target = 'https://api.gamer.com.tw/mobile_app/anime/v1/search.php?kw=abc';
    for (const platform of ['vercel', 'cloudflare', 'netlify', 'edgeone']) {
      Globals.init({ LOG_LEVEL: 'error', PROXY_URL: 'http://127.0.0.1:7890' });
      Globals.deployPlatform = platform;
      assert.equal(globals.makeProxyUrl(target), target, `${platform} 无 5321 回环代理，应保持直连`);

      Globals.init({ LOG_LEVEL: 'error', PROXY_URL: 'http://127.0.0.1:7890,@https://universal.example' });
      Globals.deployPlatform = platform;
      assert.equal(
        globals.makeProxyUrl(target),
        `https://universal.example/${target}`,
        `${platform} 万能反代仍生效`
      );
    }
  } finally {
    Globals.init({ LOG_LEVEL: 'error' });
    Globals.deployPlatform = prevPlatform;
  }
});
