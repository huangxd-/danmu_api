import test from 'node:test';
import assert from 'node:assert/strict';
import LanercSource, { normalizeLanercType } from '../../sources/lanerc.js';
import { getSourceByKey } from '../../sources/registry.js';
import { getSegmentComment } from '../../apis/dandan-api.js';
import { resetSearchState } from '../helpers/context.js';

function createTestSource() {
  const source = new LanercSource();
  source.host = 'https://api.test/';
  source.hostExpiresAt = Number.POSITIVE_INFINITY;
  return source;
}

test.beforeEach(() => {
  resetSearchState();
});

test('lanerc 搜索映射站点卡片字段', async () => {
  const source = createTestSource();
  const paths = [];
  source.requestJson = async path => {
    paths.push(path);
    return {
      search_vods: [{
        id: 2302,
        vod_name: '葬送的芙莉莲',
        vod_pic: 'https://img.example/cover.jpg',
        vod_class: '奇幻,冒险',
        vod_year: '2023',
        vod_score: '9.4'
      }]
    };
  };

  const results = await source.search('葬送的芙莉莲');
  assert.deepEqual(paths, [`app/vod/search?keyword=${encodeURIComponent('葬送的芙莉莲')}`]);
  assert.deepEqual(results[0], {
    id: '2302',
    name: '葬送的芙莉莲',
    imageUrl: 'https://img.example/cover.jpg',
    type: '日漫',
    year: '2023',
    rating: 9.4,
    aliases: []
  });
});

test('lanerc 将题材串归纳为单一类型标签', () => {
  assert.equal(normalizeLanercType('奇幻,冒险,励志,日本动漫'), '日漫');
  assert.equal(normalizeLanercType('奇幻,冒险'), '日漫');
  assert.equal(normalizeLanercType('国产动漫'), '国漫');
  assert.equal(normalizeLanercType('韩国动漫'), '韩漫');
  assert.equal(normalizeLanercType('欧美动漫'), '欧美动漫');
  assert.equal(normalizeLanercType('动画电影'), '动画电影');
});

test('lanerc 选集优先主线路，v2 详情失败时回退旧接口', async () => {
  const source = createTestSource();
  const mainDetail = {
    video_play_info: { vod_name: '作品', vod_year: '2024' },
    video_play_list: [
      {
        name: '备用线路',
        sort: '3000',
        video: [{ title: '备用01' }]
      },
      {
        name: 'LC - Main[暂不支持缓存]',
        sort: '2000',
        video: [{ title: '第01集' }, { title: '第02集' }]
      }
    ]
  };
  const paths = [];
  source.requestJson = async path => {
    paths.push(path);
    return mainDetail;
  };

  const episodes = await source.getEpisodes(2302);
  assert.deepEqual(episodes, [
    { index: 0, title: '第01集' },
    { index: 1, title: '第02集' }
  ]);
  assert.deepEqual(paths, ['app/v2/vod/2302']);

  const fallbackSource = createTestSource();
  const fallbackPaths = [];
  fallbackSource.requestJson = async path => {
    fallbackPaths.push(path);
    if (path.startsWith('app/v2/')) throw new Error('not found');
    return mainDetail;
  };
  assert.equal((await fallbackSource.getEpisodes(2302)).length, 2);
  assert.deepEqual(fallbackPaths, ['app/v2/vod/2302', 'app/getvod/2302']);
});

test('lanerc 生成标准条目和可回溯的分集链接', async () => {
  const source = createTestSource();
  source.getEpisodes = async () => [
    { index: 0, title: '第01集' },
    { index: 1, title: '第02集' }
  ];
  const animes = [];
  const details = new Map();
  const result = await source.handleAnimes([{
    id: '2302',
    name: '葬送的芙莉莲',
    imageUrl: 'https://img.example/cover.jpg',
    type: '奇幻,冒险',
    year: '2023',
    rating: 9.4,
    aliases: ['Frieren']
  }], '葬送的芙莉莲', animes, details);

  assert.equal(result.length, 1);
  assert.equal(result[0].animeTitle, '葬送的芙莉莲(2023)【日漫】from lanerc');
  assert.equal(result[0].source, 'lanerc');
  assert.equal(result[0].animeId, 2302);
  const detail = [...details.values()][0];
  assert.deepEqual(detail.links.map(link => link.url), ['lanerc:2302:0', 'lanerc:2302:1']);
  assert.equal(detail.links[1].title, '【lanerc】 第02集');
});

test('lanerc 合并新旧弹幕、去重并按模式转换颜色和时间', async () => {
  const source = createTestSource();
  const paths = [];
  source.requestJson = async path => {
    paths.push(path);
    return {
      old_barrages: [
        { id: 1, second: 8.04, position: 0, bcolor: '#80ff0000', content: '滚动' },
        { id: 2, second: 9, position: 1, bcolor: '#00ff00', content: '顶部' },
        { id: 3, second: 10, position: 2, bcolor: 255, content: '底部' }
      ],
      new_barrages: [
        { id: 1, second: 8.04, position: 0, bcolor: '#80ff0000', content: '滚动' },
        { id: 4, second: 11, position: 0, bcolor: '#ffffff', content: '' }
      ]
    };
  };

  const comments = await source.getEpisodeDanmu('lanerc:2302:2');
  assert.deepEqual(paths, ['app/chat/barragev2?vid=2302&vod=3']);
  assert.equal(comments.length, 4);
  const formatted = source.formatComments(comments);
  assert.equal(formatted.length, 3);
  assert.deepEqual(formatted.map(item => item.p), [
    '8.04,1,16711680,[lanerc]',
    '9,5,65280,[lanerc]',
    '10,4,255,[lanerc]'
  ]);
  assert.deepEqual(formatted.map(item => item.m), ['滚动', '顶部', '底部']);
});

test('lanerc 请求失败和空响应返回空数组', async () => {
  const failed = createTestSource();
  failed.requestJson = async () => { throw new Error('offline'); };
  assert.deepEqual(await failed.getEpisodeDanmu('2302:0'), []);

  const empty = createTestSource();
  empty.requestJson = async () => ({});
  assert.deepEqual(await empty.getEpisodeDanmu('2302:0'), []);
});

test('lanerc 合并路径可直接传入 contentId:episodeIndex', async () => {
  const source = createTestSource();
  const paths = [];
  source.requestJson = async path => {
    paths.push(path);
    return {};
  };
  await source.getEpisodeDanmu('2302:4');
  assert.deepEqual(paths, ['app/chat/barragev2?vid=2302&vod=5']);
});

test('lanerc 返回单个全量分片并可从分片地址取弹幕', async () => {
  const source = createTestSource();
  source.requestJson = async () => ({
    old_barrages: [{ id: 1, second: 1, position: 0, bcolor: '#ffffff', content: '测试' }]
  });
  const segments = await source.getEpisodeDanmuSegments('lanerc:2302:0');
  assert.equal(segments.type, 'lanerc');
  assert.equal(segments.segmentList.length, 1);
  assert.equal(segments.segmentList[0].url, 'lanerc:2302:0');
  assert.equal((await source.getEpisodeSegmentDanmu(segments.segmentList[0])).length, 1);
});

test('lanerc 分段接口按 platform 正确分发', async () => {
  const source = getSourceByKey('lanerc');
  const original = source.requestJson;
  source.host = 'https://api.test/';
  source.hostExpiresAt = Number.POSITIVE_INFINITY;
  source.requestJson = async () => ({
    old_barrages: [{ id: 1, second: 1, position: 0, bcolor: '#ffffff', content: '分发测试' }]
  });
  try {
    const response = await getSegmentComment({
      type: 'lanerc',
      segment_start: 0,
      segment_end: 30000,
      url: '2302:0'
    }, 'json');
    const body = await response.json();
    assert.equal(body.count, 1);
    assert.equal(body.comments[0].m, '分发测试');
  } finally {
    source.requestJson = original;
  }
});
