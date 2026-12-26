import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { withMockFetch } from '../helpers/context.js';
import { importSourceDanAny } from '../../utils/dan-any.js';
import { resetShumeiBoxIdCache } from '../../utils/shumei-util.js';
import JcySource, {
  buildJcyLink,
  parseJcyId,
  parseJcySearchHtml,
  parseJcyDetailHtml,
  formatJcyComments,
  resetJcyAuth,
} from '../../sources/jcy.js';
import { getSourceByKey } from '../../sources/registry.js';

const SEARCH_HTML = `
<a href="/index.php/vod/detail/id/7040.html" title="我独自升级第二季-起于暗影-" class="module-poster-item module-item">
  <div class="module-item-cover"><div class="module-item-note">已完结</div>
    <div class="module-item-pic"><img data-original="https://img.test/7040.jpg" alt="我独自升级第二季-起于暗影-"></div>
  </div>
  <div class="module-poster-item-info"><div class="module-poster-item-title">我独自升级第二季-起于暗影-</div></div>
</a>`;

const DETAIL_HTML = `
<h1>我独自升级第二季-起于暗影-</h1>
<div id="panel1">
  <a class="module-play-list-link" href="/index.php/vod/play/id/7040/sid/1/nid/1.html" title="播放第01集"><span>第01集</span></a>
  <a class="module-play-list-link" href="/index.php/vod/play/id/7040/sid/1/nid/2.html" title="播放第02集"><span>第02集</span></a>
</div>`;

const DANMAKU_GROUPS = [
  { time: 8, list: [{ my: false, content: '滚动', color: '#ffffff' }, { my: true, content: '红色', color: '#FF0000' }] },
  { time: 12, list: [{ my: false, content: '半透明', color: '#80FF0000' }] },
];

function jsonResponse(data) {
  return { ok: true, status: 200, url: '', headers: new Headers(), text: async () => JSON.stringify(data) };
}

function htmlResponse(html) {
  return { ok: true, status: 200, url: '', headers: new Headers(), text: async () => html };
}

function mockFetch(overrides = {}, calls = []) {
  return async (url, init) => {
    const target = String(url);
    calls.push({ target, body: String(init?.body || '') });
    if (overrides[target]) return overrides[target](target);
    if (target.includes('fp-it.fengkongcloud.com/deviceprofile/v4')) {
      return jsonResponse({ code: 1100, detail: { deviceId: 'd'.repeat(88) } });
    }
    if (target.endsWith('/api/login/new/login')) {
      return jsonResponse({ code: 200, message: '操作成功', data: { token: 't'.repeat(36), riskStatus: 1 } });
    }
    if (target.endsWith('/api/bullet/searchForBulletComments')) {
      return jsonResponse({ code: 200, message: '操作成功', data: DANMAKU_GROUPS });
    }
    if (target.includes('/vod/search.html')) return htmlResponse(SEARCH_HTML);
    if (target.includes('/vod/detail/id/7040.html')) return htmlResponse(DETAIL_HTML);
    throw new Error(`unexpected fetch: ${target}`);
  };
}

test('jcy ID 解析、链接构造与 HTML 解析', () => {
  const link = buildJcyLink('7040', '1', '2', '第02集');
  assert.deepEqual(parseJcyId(link), { vodId: '7040', sid: '1', nid: '2', title: '第02集' });
  assert.deepEqual(parseJcyId('7040:1:2:%E7%AC%AC02%E9%9B%86'), { vodId: '7040', sid: '1', nid: '2', title: '第02集' });
  assert.equal(parseJcyId('invalid'), null);
  assert.equal(parseJcyId('jcy:7040:1:1:%ZZ').title, '%ZZ');

  const results = parseJcySearchHtml(SEARCH_HTML);
  assert.equal(results.length, 1);
  assert.equal(results[0].mediaId, '7040');
  assert.equal(results[0].title, '我独自升级第二季-起于暗影-');
  assert.equal(results[0].imageUrl, 'https://img.test/7040.jpg');

  const detail = parseJcyDetailHtml(DETAIL_HTML);
  assert.equal(detail.title, '我独自升级第二季-起于暗影-');
  assert.equal(detail.episodes.length, 2);
  assert.deepEqual(detail.episodes[0], { sid: '1', nid: '1', title: '第01集' });
});

test('jcy 搜索、选集与弹幕完整链路，登录态缓存且与 dan-any 对齐', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  resetShumeiBoxIdCache();
  resetJcyAuth();
  const calls = [];
  const fetchImpl = mockFetch({}, calls);
  const source = new JcySource();
  await withMockFetch(fetchImpl, async () => {
    const results = await source.search('我独自升级');
    assert.equal(results.length, 1);
    assert.equal(results[0].mediaId, '7040');

    const episodes = await source.getEpisodes('7040');
    assert.equal(episodes.length, 2);
    assert.equal(episodes[1].link, buildJcyLink('7040', '1', '2', '我独自升级第二季-起于暗影-'));

    const groups = await source.getEpisodeDanmu(episodes[0].link);
    const danmakuCall = calls.find(call => call.target.endsWith('/api/bullet/searchForBulletComments'));
    assert.equal(JSON.parse(danmakuCall.body).searchKeyword, '我独自升级第二季-起于暗影-');
    assert.equal(groups.length, 2);
    const formatted = source.formatComments(groups);
    assert.equal(formatted.length, 3);
    assert.equal(formatted[0].progress, 8000);
    assert.equal(formatted[0].mode, 1);
    assert.equal(formatted[1].color, 0xFF0000);
    assert.equal(formatted[2].color, 0xFF0000);

    const danAny = await importSourceDanAny('dan_any.adapter.jcy-json', {
      code: 200, message: '操作成功', data: groups,
    }, { platformTag: 'jcy' });
    assert.deepEqual(danAny.map(item => item.m), formatted.map(item => item.content));
    assert.deepEqual(danAny.map(item => Number(item.p.split(',')[1])), formatted.map(item => item.mode));
  });
  assert.equal(calls.filter(call => call.target.endsWith('/api/login/new/login')).length, 1, '弹幕请求共享一次登录');
});

test('jcy 弹幕返回 5003 时刷新登录态并重试一次', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  resetShumeiBoxIdCache();
  resetJcyAuth();
  let loginCount = 0;
  let danmakuCount = 0;
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('fp-it.fengkongcloud.com/deviceprofile/v4')) return jsonResponse({ code: 1100, detail: { deviceId: 'd'.repeat(88) } });
    if (target.endsWith('/api/login/new/login')) {
      loginCount += 1;
      return jsonResponse({ code: 200, message: '操作成功', data: { token: `token-${loginCount}`, riskStatus: 1 } });
    }
    if (target.endsWith('/api/bullet/searchForBulletComments')) {
      danmakuCount += 1;
      if (danmakuCount === 1) return jsonResponse({ code: 5003, message: '未登录或登录已过期' });
      return jsonResponse({ code: 200, message: '操作成功', data: DANMAKU_GROUPS });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const source = new JcySource();
  const groups = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu(buildJcyLink('7040', '1', '1', '第01集')));
  assert.equal(groups.length, 2);
  assert.equal(loginCount, 2);
  assert.equal(danmakuCount, 2);
});

test('囧次元已在源注册表登记', () => {
  assert.ok(getSourceByKey('jcy') instanceof JcySource);
});

test('formatJcyComments 处理非法分组与颜色格式', () => {
  const result = formatJcyComments([
    { time: '8', list: [{ content: '短色', color: '#f00' }, { content: '八位', color: '#80FF0000' }, { content: '   ' }] },
    { time: 'x', list: [{ content: '无效时间', color: '#ffffff' }] },
    null,
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].progress, 8000);
  assert.equal(result[0].color, 0xFF0000);
  assert.equal(result[1].color, 0xFF0000);
});

test('jcy 搜索卡片与详情链接在属性顺序和内层 class 变化下仍可解析', () => {
  const card = `<div class="module-card-item module-item">
    <a href="/index.php/vod/detail/id/12914.html" class="module-card-item-poster">
      <div class="module-item-cover"><div class="module-item-note">已完结</div>
        <div class="module-item-pic"><img data-original="https://img.test/12914.jpg" alt="斗罗大陆"></div></div>
    </a>
    <div class="module-card-item-info">
      <div class="module-card-item-title"><a href="/index.php/vod/detail/id/12914.html"><strong>斗罗大陆</strong></a></div>
      <div class="module-info-item-content">2018 /大陆 / 国产动漫</div>
    </div>
    <div class="module-card-item-class">国漫</div>
  </div>`;
  const results = parseJcySearchHtml(card);
  assert.equal(results.length, 1);
  assert.deepEqual({ id: results[0].mediaId, title: results[0].title, year: results[0].year, type: results[0].type },
    { id: '12914', title: '斗罗大陆', year: 2018, type: '国漫' });
  assert.equal(results[0].imageUrl, 'https://img.test/12914.jpg');

  const detail = parseJcyDetailHtml(`<h1>斗罗大陆</h1>
    <a class="module-play-list-link" href="/index.php/vod/play/id/12914/sid/1/nid/3.html"><span>第03集</span></a>
    <a class="module-play-list-link" href="/index.php/vod/play/id/12914/sid/2/nid/3.html"><span>第03集</span></a>`);
  assert.equal(detail.episodes.length, 1);
  assert.deepEqual(detail.episodes[0], { sid: '1', nid: '3', title: '第03集' });
});

test('jcy 分段请求通过注册表分发并返回弹幕', async () => {
  Globals.init({ LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: '0', RATE_LIMIT_MAX_REQUESTS: '0' });
  resetShumeiBoxIdCache();
  resetJcyAuth();
  const { getSegmentComment } = await import('../../apis/dandan-api.js');
  const source = new JcySource();
  const segments = await source.getEpisodeDanmuSegments(buildJcyLink('7040', '1', '1', '我独自升级第二季-起于暗影-'));
  const response = await withMockFetch(mockFetch(), () => getSegmentComment(segments.segmentList[0], 'json'));
  const body = await response.json();
  assert.ok(body.comments.length >= 3);
});

test('jcy 标题尾部符号与 App 弹幕库不一致时回退去符号标题', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  resetShumeiBoxIdCache();
  resetJcyAuth();
  const attempted = [];
  const fetchImpl = async (url, init) => {
    const target = String(url);
    if (target.includes('fp-it.fengkongcloud.com/deviceprofile/v4')) return jsonResponse({ code: 1100, detail: { deviceId: 'd'.repeat(88) } });
    if (target.endsWith('/api/login/new/login')) return jsonResponse({ code: 200, message: '操作成功', data: { token: 't'.repeat(36) } });
    if (target.endsWith('/api/bullet/searchForBulletComments')) {
      const body = JSON.parse(String(init?.body || '{}'));
      attempted.push(body.searchKeyword);
      return jsonResponse({ code: 200, message: '操作成功', data: body.searchKeyword === '葬送的芙莉莲' ? DANMAKU_GROUPS : [] });
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const source = new JcySource();
  const groups = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu('jcy:1234:1:1:%E8%91%AC%E9%80%81%E7%9A%84%E8%8A%99%E8%8E%89%E8%8E%B2-'));
  assert.equal(groups.length, 2);
  assert.deepEqual(attempted, ['葬送的芙莉莲-', '葬送的芙莉莲']);
});
