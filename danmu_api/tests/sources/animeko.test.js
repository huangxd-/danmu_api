// Animeko 源：镜像域名路由、发布页回退与条目年份补齐
// 通过 mock fetch 与条目数据验证搜索/详情节点选择、备用域名切换与标题年份。

import test from 'node:test';
import assert from 'node:assert';
import AnimekoSource from '../../sources/animeko.js';
import { BUILTIN_MIRROR_API_BASE, resetMirrorState } from '../../utils/animeko-util.js';
import { MIRROR_PUBLISH_API, apiMirror, publishPayload } from '../helpers/animeko.js';
import { withMockFetch, mockJsonResponse, resetSearchState } from '../helpers/context.js';

const OFFICIAL = 'https://api.bgm.tv';

function searchPayload(name) {
  return { data: [{ id: 1, name, name_cn: name, date: '2024-01-01', type: 2 }] };
}

// 统一的请求分发：发布页、镜像域名、官方域名与 Animeko 弹幕节点
function createDispatch({ publishMirrors }) {
  const calls = [];
  const dispatch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET' });

    if (target.startsWith(MIRROR_PUBLISH_API)) {
      return mockJsonResponse(publishPayload(publishMirrors), target);
    }

    if (target.includes('api.animeko.org') || target.includes('myani.org') || target.includes('openani.org')) {
      return { ok: false, status: 503, headers: new Headers(), text: async () => 'unavailable' };
    }

    if (target.startsWith(BUILTIN_MIRROR_API_BASE)) {
      return { ok: false, status: 502, headers: new Headers(), text: async () => 'bad gateway' };
    }

    if (target.startsWith(OFFICIAL)) {
      return mockJsonResponse(searchPayload('测试条目'), target);
    }

    return { ok: false, status: 500, headers: new Headers(), text: async () => 'unexpected' };
  };
  return { calls, dispatch };
}

async function runHandleAnimes(searchItem, episodes = []) {
  const source = new AnimekoSource();
  source.getEpisodes = async () => episodes.length > 0 ? episodes : [
    { id: 1, sort: '1', ep: '1', type: 0, name: '', name_cn: '', airdate: '' },
  ];
  const transformed = source.transformResults([searchItem]);
  const curAnimes = [];
  const details = new Map();
  await source.handleAnimes(transformed, searchItem.name_cn || searchItem.name, curAnimes, details);
  return { curAnimes, details, transformed };
}

test.beforeEach(() => {
  resetSearchState();
  resetMirrorState();
});

test('animeko search 优先使用内置镜像域名', async () => {
  const source = new AnimekoSource();
  const calls = [];

  await withMockFetch(async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET' });

    if (target.startsWith(BUILTIN_MIRROR_API_BASE)) {
      return mockJsonResponse(searchPayload('测试条目'), target);
    }
    return { ok: false, status: 503, headers: new Headers(), text: async () => 'unavailable' };
  }, () => source.search('测试条目'));

  const mirrorCall = calls.find(c => c.url.startsWith(BUILTIN_MIRROR_API_BASE));
  assert.ok(mirrorCall, '内置镜像域名被请求');
  assert.strictEqual(mirrorCall.method, 'POST', '搜索走 POST 接口');
  assert.ok(!calls.some(c => c.url.startsWith(OFFICIAL)), '镜像可用时不请求官方域名');
});

test('animeko search 内置镜像失败时切换至发布页备用域名', async () => {
  const source = new AnimekoSource();
  const { calls, dispatch } = createDispatch({
    publishMirrors: [apiMirror('backup', 800, ['api.backup.example'])],
  });

  const result = await withMockFetch(async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET' });

    if (target.startsWith('https://api.backup.example')) {
      return mockJsonResponse(searchPayload('测试条目'), target);
    }
    return dispatch(url, options);
  }, () => source.search('测试条目'));

  assert.strictEqual(result.length, 1, '备用域名返回搜索结果');
  assert.ok(calls.some(c => c.url.startsWith(MIRROR_PUBLISH_API)), '请求过发布页');
  assert.ok(calls.some(c => c.url.startsWith('https://api.backup.example')), '备用域名被请求');
  assert.ok(!calls.some(c => c.url.startsWith(OFFICIAL)), '备用域名可用时不请求官方域名');
});

test('animeko search 镜像域名全部失败时降级至官方域名', async () => {
  const source = new AnimekoSource();
  const { calls, dispatch } = createDispatch({
    publishMirrors: [apiMirror('backup', 800, ['api.backup.example'])],
  });

  const result = await withMockFetch(dispatch, () => source.search('测试条目'));

  assert.strictEqual(result.length, 1, '官方域名返回搜索结果');
  assert.ok(calls.some(c => c.url.startsWith(OFFICIAL)), '官方域名被请求');
});

test('animeko search 发布页无可用备用域名时直接降级至官方域名', async () => {
  const source = new AnimekoSource();
  const { calls, dispatch } = createDispatch({
    publishMirrors: [apiMirror('builtin', 1000, ['api.agm.lat'])],
  });

  const result = await withMockFetch(dispatch, () => source.search('测试条目'));

  assert.strictEqual(result.length, 1);
  assert.ok(calls.some(c => c.url.startsWith(OFFICIAL)), '官方域名被请求');
});

test('animeko getEpisodes 详情链路的镜像节点失败后切换至备用域名', async () => {
  const source = new AnimekoSource();
  const calls = [];

  const result = await withMockFetch(async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, method: options.method || 'GET' });

    if (target.startsWith(MIRROR_PUBLISH_API)) {
      return mockJsonResponse(publishPayload([apiMirror('backup', 800, ['api.backup.example'])]), target);
    }

    if (target.includes('api.animeko.org') || target.includes('myani.org') || target.includes('openani.org')) {
      return { ok: false, status: 503, headers: new Headers(), text: async () => 'unavailable' };
    }

    if (target.startsWith('https://api.backup.example')) {
      if (target.includes('/v0/episodes')) {
        return mockJsonResponse({ data: [{ id: 900, sort: 1, ep: 1, type: 0, name: '第一话' }] }, target);
      }
      if (target.includes('/subjects')) {
        return mockJsonResponse({ data: [] }, target);
      }
    }

    return { ok: false, status: 502, headers: new Headers(), text: async () => 'bad gateway' };
  }, () => source.getEpisodes(12345));

  assert.strictEqual(result.length, 1, '备用域名返回剧集列表');
  assert.strictEqual(result[0].id, 900);
  assert.ok(calls.some(c => c.url.startsWith('https://api.backup.example')), '备用域名被请求');
  assert.ok(calls.some(c => c.url.startsWith(BUILTIN_MIRROR_API_BASE)), '内置镜像域名先被尝试');
});

test('animeko V0 扁平 infobox 剧场版上映年度补齐年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 172724, type: 2, name: '三毛流浪记', name_cn: '三毛流浪记', platform: '剧场版', date: null,
    infobox: [{ key: '中文名', value: '三毛流浪记' }, { key: '上映年度', value: '1958年' }],
  });

  assert.strictEqual(transformed[0].releaseYear, '1958');
  assert.strictEqual(curAnimes[0].animeTitle, '三毛流浪记(1958)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '1958-01-01T00:00:00Z');
});

test('animeko V2 模板 infobox 剧场版上映年度补齐年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 172724, type: 2, name: '三毛流浪记', name_cn: '三毛流浪记', platform: 'Movie', airDate: '',
    infobox: { template: 'Infobox animanga/Movie', fields: [{ key: '上映年度', values: [{ v: '1958年' }] }] },
  });

  assert.strictEqual(transformed[0].releaseYear, '1958');
  assert.strictEqual(curAnimes[0].animeTitle, '三毛流浪记(1958)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '1958-01-01T00:00:00Z');
});

test('animeko 剧集类型 V0 infobox 放送开始补齐年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 148319, type: 2, name: '三毛流浪记', name_cn: '三毛流浪记', platform: 'TV', date: null,
    infobox: [{ key: '放送开始', value: '2006年1月26日' }],
  });

  assert.strictEqual(transformed[0].releaseYear, '2006');
  assert.strictEqual(curAnimes[0].animeTitle, '三毛流浪记(2006)【TV动画】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '2006-01-01T00:00:00Z');
});

test('animeko 剧集类型 V2 infobox 放送开始补齐年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 148319, type: 2, name: '三毛流浪记', name_cn: '三毛流浪记', platform: 1, airDate: '',
    infobox: { template: 'Infobox animanga/TVAnime', fields: [{ key: '放送开始', values: [{ v: '2006年1月26日' }] }] },
  });

  assert.strictEqual(transformed[0].releaseYear, '2006');
  assert.strictEqual(curAnimes[0].animeTitle, '三毛流浪记(2006)【TV动画】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '2006-01-01T00:00:00Z');
});

test('animeko 精确日期优先于 infobox 年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 231261, type: 2, name: '哪吒之魔童降世', name_cn: '哪吒之魔童降世', platform: 'Movie',
    date: '2019-07-26',
    infobox: [{ key: '上映年度', value: '2000年' }],
  });

  assert.strictEqual(transformed[0].releaseYear, '');
  assert.strictEqual(curAnimes[0].animeTitle, '哪吒之魔童降世(2019)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '2019-07-26');
});

test('animeko 集 airdate 优先于 infobox 年份', async () => {
  const { curAnimes } = await runHandleAnimes({
    id: 231262, type: 2, name: '哪吒之魔童降世', name_cn: '哪吒之魔童降世', platform: 'Movie',
    date: '',
    infobox: [{ key: '上映年度', value: '2000年' }],
  }, [{ id: 1, sort: '1', ep: '1', type: 0, name: '', name_cn: '', airdate: '2019-07-26' }]);

  assert.strictEqual(curAnimes[0].animeTitle, '哪吒之魔童降世(2019)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '2019-07-26');
});

test('animeko 占位日期按 infobox 年份补齐', async () => {
  const cases = [
    { field: 'airDate', value: '*', year: '1958', key: '上映年度', dateValue: '1958年' },
    { field: 'airDate', value: '0000-00-00', year: '1958', key: '上映年度', dateValue: '1958年' },
    { field: 'date', value: '*', year: '2006', key: '放送开始', dateValue: '2006年1月26日' },
  ];
  for (const { field, value, year, key, dateValue } of cases) {
    const { curAnimes, transformed } = await runHandleAnimes({
      id: 172724, type: 2, name: '占位条目', name_cn: '占位条目', platform: 'Movie',
      [field]: value,
      infobox: [{ key, value: dateValue }],
    });
    assert.strictEqual(transformed[0].releaseYear, year);
    assert.strictEqual(curAnimes[0].animeTitle, `占位条目(${year})【剧场版】from animeko`);
    assert.strictEqual(curAnimes[0].startDate, `${year}-01-01T00:00:00Z`);
  }
});

test('animeko 占位日期优先使用集 airdate', async () => {
  const { curAnimes } = await runHandleAnimes({
    id: 172725, type: 2, name: '占位条目', name_cn: '占位条目', platform: 'Movie',
    airDate: '*',
    infobox: [{ key: '上映年度', value: '2000年' }],
  }, [{ id: 1, sort: '1', ep: '1', type: 0, name: '', name_cn: '', airdate: '2019-07-26' }]);

  assert.strictEqual(curAnimes[0].animeTitle, '占位条目(2019)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '2019-07-26');
});

test('animeko infobox 年份值含前导空格时正常提取', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 172726, type: 2, name: '空格条目', name_cn: '空格条目', platform: 'Movie', date: null,
    infobox: [{ key: '上映年度', value: ' 1958年' }],
  });

  assert.strictEqual(transformed[0].releaseYear, '1958');
  assert.strictEqual(curAnimes[0].animeTitle, '空格条目(1958)【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '1958-01-01T00:00:00Z');
});

test('animeko 无日期与 infobox 年份时保留空年份', async () => {
  const { curAnimes, transformed } = await runHandleAnimes({
    id: 999999, type: 2, name: '无年份条目', name_cn: '无年份条目', platform: 'Movie', date: null,
    infobox: [{ key: '备注', value: '无' }],
  });

  assert.strictEqual(transformed[0].releaseYear, '');
  assert.strictEqual(curAnimes[0].animeTitle, '无年份条目()【剧场版】from animeko');
  assert.strictEqual(curAnimes[0].startDate, '');
});

test('animeko 异常 infobox 结构不抛错并正确提取可用年份', async () => {
  const cases = [
    { infobox: 'bad', expected: '' },
    { infobox: { fields: 'bad' }, expected: '' },
    { infobox: [{ key: '上映年度', value: '*' }], expected: '' },
    { infobox: [{ key: '上映年度', value: [{ v: '1958年' }] }], expected: '1958' },
    { infobox: { fields: [{ key: '放送开始', values: [] }] }, expected: '' },
  ];
  for (const { infobox, expected } of cases) {
    const { curAnimes, transformed } = await runHandleAnimes({
      id: 999998, type: 2, name: '边缘条目', name_cn: '边缘条目', platform: 'Movie', date: null, infobox,
    });
    assert.strictEqual(transformed[0].releaseYear, expected);
    assert.strictEqual(curAnimes[0].animeTitle, `边缘条目(${expected})【剧场版】from animeko`);
    assert.strictEqual(curAnimes[0].startDate, expected ? `${expected}-01-01T00:00:00Z` : '');
  }
});

