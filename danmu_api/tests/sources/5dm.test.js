import test from 'node:test';
import assert from 'node:assert/strict';
import FiveDmSource from '../../sources/5dm.js';
import { getSourceByKey } from '../../sources/registry.js';
import { getCommentByUrl, getSegmentComment } from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import { Envs } from '../../configs/envs.js';
import { resetSearchState } from '../helpers/context.js';

function searchHtml() {
  return `<article class="anime-card"><a href="https://www.5dm.dev/end/dv56872"><div class="card-cover"><img src="https://i1.wp.com/cover.jpg" alt="葬送的芙莉莲 第二季"><span class="bgm-rating-stamp" aria-label="评分 4.8"><span class="bgm-rating-value">4.8</span></span><span class="status-chip">已完结/共10集</span></div><h3 title="葬送的芙莉莲 第二季">葬送的芙莉莲 第二季</h3></a></article>`;
}

function config(overrides = {}) {
  return {
    id: 56062,
    line: 1,
    episode: 1,
    lineTitle: '动漫国&桜都/简体',
    episodeTitle: '第1集',
    rest: 'https://www.5dm.dev/wp-json/moe/v1/danmaku/56062',
    nonce: 'nonce-test',
    external_danmaku: null,
    ...overrides
  };
}

function detailHtml(cfg = config(), episodes = [1, 2, 3], year = '2025') {
  const configId = cfg?.id || 46210;
  const line = cfg?.line || 1;
  const row = episodes.map(link => (
    `<a class="multilink-btn" href="https://www.5dm.dev/end/dv${configId}?line=${line}&#038;link=${link}" title="第${link}集">第${link}集</a>`
  )).join('');
  const player = cfg ? `<script type="application/json" id="moe-player-config">${JSON.stringify(cfg)}</script>` : '';
  return `<html><head><title>测试</title></head><body>${player}<div class="tag-list"><a>${year}年7月夏季新番动画</a><a>奇幻</a></div><table><tbody><tr data-source-row="${line}"><td class="episode-grid">${row}</td></tr></tbody></table></body></html>`;
}

test.beforeEach(() => {
  resetSearchState();
});

test('5dm 搜索解析标题、评分、集数和封面', async () => {
  const source = new FiveDmSource();
  let requestedUrl = '';
  source.requestHtml = async url => {
    requestedUrl = url;
    return searchHtml();
  };

  const results = await source.search('葬送的芙莉莲');
  assert.match(requestedUrl, /^https:\/\/www\.5dm\.dev\/\?/);
  assert.match(requestedUrl, /cat=-1%2C4%2C3%2C11/);
  assert.match(requestedUrl, /s=%E8%91%AC%E9%80%81%E7%9A%84%E8%8A%99%E8%8E%89%E8%8E%B2/);
  assert.deepEqual(results[0], {
    id: '56872',
    name: '葬送的芙莉莲 第二季',
    imageUrl: 'https://i1.wp.com/cover.jpg',
    type: '日漫',
    year: '',
    rating: 4.8,
    episodeCount: 10,
    aliases: []
  });
});

test('5dm 搜索遇到上游拒绝时返回空结果', async () => {
  const source = new FiveDmSource();
  source.requestHtml = async () => {
    throw new Error('HTTP error! status: 403');
  };
  assert.deepEqual(await source.search('测试'), []);

  const challenged = new FiveDmSource();
  challenged.requestHtml = async () => '<title>Attention Required! | Cloudflare</title><div id="cf-error-details"></div>';
  assert.deepEqual(await challenged.search('测试'), []);
});

test('5dm 播放器配置解析主线路选集和年份', async () => {
  const source = new FiveDmSource();
  const calls = [];
  source.requestHtml = async url => {
    calls.push(url);
    return detailHtml(config({ episode: 2 }), [1, 2, 3], '2025');
  };

  const detail = await source.loadDetail('56062');
  assert.equal(detail.year, '2025');
  assert.equal(detail.config.id, '56062');
  assert.deepEqual(detail.episodes.map(item => item.title), ['第1集', '第2集', '第3集']);
  assert.deepEqual(detail.episodes.map(item => item.link), [1, 2, 3]);
  assert.deepEqual(calls, ['https://www.5dm.dev/end/dv56062?line=1&link=1']);
});

test('5dm 连载条目返回未知搜索集数时显示实际选集数', async () => {
  const source = new FiveDmSource();
  source.requestHtml = async () => detailHtml(config({ id: 58705, episode: 1 }), [1, 2, 3], '2026');

  const result = await source.handleAnimes([{
    id: '58705',
    name: '萤火虫的出嫁',
    imageUrl: 'https://i1.wp.com/cover.jpg',
    type: '日漫',
    year: '',
    rating: 5.1,
    episodeCount: 0,
    aliases: []
  }], '萤火虫的出嫁', [], new Map());

  assert.equal(result[0].episodeCount, 3);
  assert.equal(result[0].startDate, '2026-01-01T00:00:00Z');
});

test('5dm 没有有效播放器配置时跳过失效条目', async () => {
  const source = new FiveDmSource();
  source.requestHtml = async () => detailHtml(null);
  assert.deepEqual(await source.getEpisodes('46210'), []);
});

test('5dm 生成标准条目和原生分集链接', async () => {
  const source = new FiveDmSource();
  source.requestHtml = async () => detailHtml(config({ episode: 2 }), [1, 2], '2025');
  const animes = [];
  const details = new Map();

  const result = await source.handleAnimes([{
    id: '56062',
    name: '沉默魔女的秘密',
    imageUrl: 'https://i1.wp.com/cover.jpg',
    type: '日漫',
    year: '',
    rating: 4.6,
    aliases: []
  }], '沉默魔女的秘密', animes, details);

  assert.equal(result.length, 1);
  assert.equal(result[0].animeTitle, '沉默魔女的秘密(2025)【日漫】from 5dm');
  assert.equal(result[0].animeId, 56062);
  assert.equal(result[0].source, '5dm');
  assert.equal(result[0].episodeCount, 2);
  const detail = [...details.values()][0];
  assert.deepEqual(detail.links.map(link => link.url), ['5dm:56062:1:1', '5dm:56062:1:2']);
  assert.equal(detail.links[1].title, '【5dm】 第2集');
});

test('5dm 转换数组和对象弹幕、模式、颜色与占位文本', async () => {
  const source = new FiveDmSource();
  let requestUrl = '';
  let requestHeaders = {};
  source.requestHtml = async () => detailHtml(config({ episode: 7, episodeTitle: '第7集' }));
  source.requestJson = async (url, headers) => {
    requestUrl = url;
    requestHeaders = headers;
    return {
      code: 0,
      data: [
        [8.04, 0, 16777215, '0', '滚动'],
        [9, 1, '#ff0000', 'u', '顶部'],
        [10, 2, 255, 'u', '底部'],
        { id: 5, time: 11.5, type: 'bottom', color: 'rgb(0,255,0)', text: '对象' },
        [12, 0, 16777215, 'u', '文明追番，请勿剧透！'],
        [13, 0, 16777215, 'u', '']
      ]
    };
  };

  const comments = await source.getEpisodeDanmu('5dm:56062:1:7');
  assert.equal(requestUrl, 'https://www.5dm.dev/wp-json/moe/v1/danmaku/56062?line=1&episode=7');
  assert.equal(requestHeaders.Referer, 'https://www.5dm.dev/end/dv56062?line=1&link=7');
  assert.equal(requestHeaders['X-WP-Nonce'], 'nonce-test');
  assert.deepEqual(comments.map(item => item.p), [
    '8.04,1,16777215,[5dm]',
    '9,5,16711680,[5dm]',
    '10,4,255,[5dm]',
    '11.5,4,65280,[5dm]'
  ]);
  assert.deepEqual(comments.map(item => item.m), ['滚动', '顶部', '底部', '对象']);
});

test('5dm 单集不可访问或响应异常时返回空弹幕', async () => {
  const missing = new FiveDmSource();
  missing.requestHtml = async () => detailHtml(null);
  assert.deepEqual(await missing.getEpisodeDanmu('5dm:46210:1:1'), []);

  const forbidden = new FiveDmSource();
  forbidden.requestHtml = async () => detailHtml(config());
  forbidden.requestJson = async () => ({ code: 'moe_forbidden', message: '此剧集暂不可访问', data: { status: 403 } });
  assert.deepEqual(await forbidden.getEpisodeDanmu('5dm:56062:1:1'), []);
});

test('5dm 返回单个全量分片并支持分段分发', async () => {
  const source = new FiveDmSource();
  source.requestHtml = async () => detailHtml(config({ episode: 7 }));
  source.requestJson = async () => ({ code: 0, data: [[1, 0, 16777215, '0', '分片']] });

  const segments = await source.getEpisodeDanmuSegments('5dm:56062:1:7');
  assert.equal(segments.type, '5dm');
  assert.equal(segments.segmentList[0].url, '5dm:56062:1:7');
  assert.equal((await source.getEpisodeSegmentDanmu(segments.segmentList[0]))[0].m, '分片');
});

test('5dm 直接播放页链接和分段接口可路由', async () => {
  const source = getSourceByKey('5dm');
  const originalHtml = source.requestHtml;
  const originalJson = source.requestJson;
  source.requestHtml = async () => detailHtml(config({ episode: 1 }), [1], '2025');
  source.requestJson = async () => ({ code: 0, data: [[1, 0, 16777215, '0', '直接链接']] });

  try {
    const response = await getCommentByUrl('https://www.5dm.dev/end/dv56062?line=1&link=1', 'json', false);
    const body = await response.json();
    assert.equal(body.count, 1);
    assert.equal(body.comments[0].m, '直接链接');

    const segmentResponse = await getSegmentComment({
      type: '5dm',
      segment_start: 0,
      segment_end: 30000,
      url: '5dm:56062:1:7'
    }, 'json');
    const segmentBody = await segmentResponse.json();
    assert.equal(segmentBody.count, 1);
    assert.equal(segmentBody.comments[0].p, '1.00,1,16777215,[5dm]');
  } finally {
    source.requestHtml = originalHtml;
    source.requestJson = originalJson;
  }
});

test('5dm 已注册且默认不加入源排序', () => {
  Globals.init({});
  assert.ok(getSourceByKey('5dm') instanceof FiveDmSource);
  assert.ok(Envs.ALLOWED_PLATFORMS.includes('5dm'));
  assert.ok(Envs.ALLOWED_SOURCES.includes('5dm'));
  assert.ok(Envs.MERGE_ALLOWED_SOURCES.includes('5dm'));
  assert.ok(!Globals.envs.sourceOrderArr.includes('5dm'));
});
