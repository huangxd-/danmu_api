import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { matchAnime } from '../../apis/dandan-api.js';
import BilibiliSource from '../../sources/bilibili.js';
import DoubanSource from '../../sources/douban.js';
import { runWithHttpCache } from '../../utils/http-util.js';
import AIClient from '../../utils/ai-util.js';
import { mockJsonResponse, resetSearchState, withMockFetch } from '../helpers/context.js';

const title = '星河漫游';
const chapters = [
  { title: title + '：启航', year: '2020', season: 12345 },
  { title: title + '：归途', year: '2025', season: 12345 },
];

async function replay(items, { reverse = false, slow, premiere, seasons, emptyResponses = 0 } = {}, run) {
  resetSearchState();
  Globals.envs.sourceOrderArr = ['douban'];
  Globals.envs.useBangumiData = false;
  Globals.lastSelectMap = new Map();
  Globals.aiValid = false;
  const rows = items.map((item, index) => ({
    layout: 'subject', type_name: '电视剧', target_id: String(index),
    target: { title: item.searchTitle || item.title, cover_url: 'cover-' + index }
  }));
  if (reverse) rows.reverse();
  const requests = [];
  const ready = Promise.withResolvers();
  await withMockFetch(async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/search')) return mockJsonResponse({ subjects: { items: rows } });
    if (pathname.includes('/movie/')) {
      const index = Number(pathname.split('/').pop());
      if (index === slow) {
        await ready.promise;
        await new Promise(resolve => setImmediate(resolve));
      } else {
        ready.resolve();
      }
      const item = items[index];
      if (item.failed) return mockJsonResponse({});
      return mockJsonResponse({
        title: item.title, year: item.year, genres: ['动画'], countries: ['中国'],
        vendors: [{ id: 'bilibili', uri: 'bilibili://bangumi/season/' + item.season }]
      });
    }
    const id = searchParams.get('season_id');
    requests.push(id);
    if (id === '12346' && emptyResponses > 0) {
      emptyResponses--;
      return mockJsonResponse({ code: 0, result: { episodes: [] } });
    }
    return mockJsonResponse({ code: 0, result: {
      title: seasons?.find(s => String(s.season_id) === id)?.season_title || title,
      seasons, publish: { pub_time: premiere },
      episodes: [1, 2, 3].map(n => ({ id: Number(id) * 10 + n, title: String(n) }))
    } });
  }, async () => {
    const results = [], details = new Map();
    const source = new DoubanSource(null, null, null, new BilibiliSource());
    const search = () => source.handleAnimes(rows, title, results, details, 1);
    await run({ search, requests, results, details });
  });
}

test('同一 B 站季的豆瓣篇章只写一次，候选与详情不受输入顺序、详情完成顺序影响', async () => {
  for (const reverse of [false, true]) {
    for (const slow of [0, 1]) {
      await replay(chapters, { reverse, slow }, async ({ search, requests, results, details }) => {
        await search();
        assert.deepEqual(requests, ['12345']);
        assert.equal(results.length, 1);
        const [anime] = results;
        assert.match(anime.animeTitle, /启航\(2020\)/);
        assert.deepEqual(anime.aliases, chapters.map(item => item.title));
        assert.equal(details.get('bangumi:bilibili:ss12345').animeTitle, anime.animeTitle);
        assert.equal(Globals.animes[0].animeTitle, anime.animeTitle);
        assert.equal(Globals.episodeIds.length, 3);
      });
    }
  }
});

test('首播时间优先选择已有篇章，保留不同季的独立年份及有效条目', async () => {
  const items = [...chapters, { title: title + '：新篇', year: '2026', season: 12346 },
    { title, failed: true }];
  await replay(items, { premiere: '2025-01-01 00:00:00' }, async ({ search, results, details }) => {
    await search();
    assert.equal(results.length, 2);
    assert.match(results.find(a => a.bangumiId === 'ss12345').animeTitle, /归途\(2025\)/);
    assert.match(results.find(a => a.bangumiId === 'ss12346').animeTitle, /新篇\(2026\)/);
    assert.equal(details.get('bangumi:bilibili:ss12345').imageUrl, 'cover-1');
  });
});

test('豆瓣同季篇章在冷搜索、缓存及 AI 回退时均能按首播年份匹配', async t => {
  t.mock.method(AIClient.prototype, 'selectAnime', async () => null);
  await replay(chapters, { slow: 0, premiere: '2020-01-01 00:00:00' }, async ({ requests }) => {
    for (const ai of [false, false, true]) {
      Globals.aiValid = ai;
      Globals.aiMatchPrompt = 'offline';
      const url = new URL('http://localhost/api/v2/match');
      const req = new Request(url, { method: 'POST', body: JSON.stringify({ fileName: title + '(2020) S01E03' }) });
      const body = await (await matchAnime(url, req, 'offline')).json();
      assert.equal(body.isMatched, true);
      assert.match(body.matches[0].animeTitle, /启航\(2020\)/);
      assert.match(body.matches[0].url, /ep123453\?season_id=12345/);
    }
    assert.deepEqual(requests, ['12345']);
    assert.equal(AIClient.prototype.selectAnime.mock.callCount(), 1);
  });
});

const seasons = [
  { season_id: 12345, season_title: title },
  { season_id: 12346, season_title: title + '(中配)' },
];
const original = { title, year: '2020', season: 12345 };
const dub = { title: title + '：配音篇', year: '2021', season: 12346 };

test('两季均有直接候选时保留各自年份和别名，互相指向也只写一次', async () => {
  for (const slow of [0, 1]) {
    await replay([original, dub], { seasons, slow }, async ({ search, requests, results, details }) => {
      await search();
      assert.deepEqual(requests.sort(), ['12345', '12346']);
      assert.equal(Globals.episodeIds.length, 6);
      assert.equal(results.length, 2);
      const direct = results.find(item => item.bangumiId === 'ss12346');
      assert.match(direct.animeTitle, /配音篇.*\(2021\)/);
      assert.deepEqual(direct.aliases, [dub.title]);
      assert.equal(details.get('bangumi:bilibili:ss12346').animeTitle, direct.animeTitle);
    });
  }
});

test('豆瓣搜索名通过但详情名季号不符时，从有效季补回配音候选', async () => {
  const filtered = { ...dub, searchTitle: title, title: title + ' 第二季' };
  await replay([original, filtered], { seasons }, async ({ search, results, details, requests }) => {
    await search();
    assert.deepEqual(requests, ['12345', '12346']);
    const fallback = results.find(item => item.bangumiId === 'ss12346');
    assert.match(fallback.animeTitle, /国语版.*\(2020\)/);
    assert.equal(details.get('bangumi:bilibili:ss12346').animeTitle, fallback.animeTitle);
    assert.equal(Globals.episodeIds.length, 6);
  });
});

test('配音季首次两个接口均为空时允许补查一次，持续为空不生成候选', async () => {
  for (const emptyResponses of [2, 4]) {
    await replay([original, dub], { seasons, emptyResponses }, async ({ search, results, requests, details }) => {
      await runWithHttpCache(search);
      const recovered = emptyResponses === 2;
      assert.equal(requests.filter(id => id === '12346').length, recovered ? 3 : 4);
      assert.equal(results.length, recovered ? 2 : 1);
      assert.equal(details.has('bangumi:bilibili:ss12346'), recovered);
      assert.equal(Globals.episodeIds.length, recovered ? 6 : 3);
    });
  }
});

test('多个原声季指向同一配音季时固定补全来源，候选和详情一致', async () => {
  const other = { title: title + '：新篇', year: '2022', season: 12347 };
  const shared = [seasons[1], seasons[0], { season_id: other.season, season_title: title }];
  for (const slow of [0, 1]) {
    await replay([original, other], { seasons: shared, slow }, async ({ search, requests, results, details }) => {
      await search();
      assert.deepEqual(requests.sort(), ['12345', '12346', '12347']);
      const fallback = results.find(item => item.bangumiId === 'ss12346');
      assert.match(fallback.animeTitle, /国语版.*\(2020\)/);
      assert.equal(details.get('bangumi:bilibili:ss12346').animeTitle, fallback.animeTitle);
      assert.equal(Globals.episodeIds.length, 9);
    });
  }
});
