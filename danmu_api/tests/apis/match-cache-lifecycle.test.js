import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as api from '../../apis/dandan-api.js';
import { handleFavoriteAdd, handleFavoriteRemove, handleFavoriteRefresh } from '../../apis/favorite-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import { addFavorite } from '../../utils/favorite-util.js';
import { setSearchCache } from '../../utils/cache-util.js';
import { favoriteSearchResult } from '../helpers/favorites.js';
import { createTitleCleanupScenarios, createTitleCleanupRunner, cleanupCandidate } from '../helpers/match-title-cleanup.js';

const post = (action, body) => new Request(`http://localhost/api/v2/${action}`, { method: 'POST', body: JSON.stringify(body) });

test('跨命名格式、候选约束与收藏缓存生命周期', async suite => {
  const run = createTitleCleanupRunner(suite, api);
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const original = cleanupCandidate(common.clean);
  const second = cleanupCandidate(common.clean, 936580, 'qq', 2020);
  const other = cleanupCandidate(common.clean, 936577, 'qiyi');

  for (const firstDotted of [false, true]) {
    for (const years of [[2019, 2020], [2020, 2019]]) {
      await suite.test(`混合命名连续请求：${firstDotted}/${years.join('/')}`, async () => {
        for (const [index, year] of [...years, ...years].entries()) {
          const dotted = (index % 2 === 0) === firstDotted;
          const fileName = dotted ? `Joy.of.Life.${year}.S01E01` : `Joy of Life (${year}) - S01E01`;
          const anime = year === 2019 ? original : second;
          const scenario = { ...common, fileName, animes: [anime] };
          const actual = index === 0 ? await run(scenario) : await run.next(scenario);
          assert.equal(actual.body.matches[0]?.animeId, anime.animeId);
          assert.deepEqual(actual.calls.map(call => call[0]), index < 2 ? ['source', 'details'] : []);
        }
      });
    }
  }

  for (const firstDotted of [false, true]) {
    for (const reverse of [false, true]) {
      await suite.test(`缓存年份和目标集必须属于同一候选：${firstDotted}/${reverse}`, async () => {
        const short = { ...second, links: second.links.slice(0, 1), episodeCount: 1 };
        const animes = reverse ? [short, original] : [original, short];
        await run({ ...common, fileName: firstDotted ? 'Joy.of.Life.2019.S01E01' : common.fileName, animes });
        const next = await run.next({ fileName: 'Joy of Life (2020) - S01E02', animes: [second] });
        assert.equal(next.body.matches[0]?.episodeId, 9365802);
        assert.deepEqual(next.calls.map(call => call[0]), ['source', 'details']);
      });
    }
  }

  await suite.test('同年隔离缓存也不能用异年候选的集数掩盖缺集', async () => {
    await run({ ...common, animes: [{ ...original, links: original.links.slice(0, 1), episodeCount: 1 }, second] });
    const next = await run.next({ fileName: 'Joy of Life (2019) - S01E02', animes: [original] });
    assert.equal(next.body.matches[0]?.episodeId, 9365762);
    assert.deepEqual(next.calls.map(call => call[0]), ['source', 'details']);
  });

  await suite.test('删除年份收藏清理共享缓存并保留另一年份隔离快照', async () => {
    await run({ ...common, animes: [original] });
    await run.next({ fileName: 'Joy of Life (2020) - S01E01', animes: [second] });
    const unrelated = cleanupCandidate('Another Show', 936590);
    setSearchCache('Another Show_S1', [favoriteSearchResult(unrelated)], new Map([[String(unrelated.animeId), unrelated]]));
    const add = post('favorite/add', { fileName: common.fileName });
    const added = await (await handleFavoriteAdd(add, new URL(add.url))).json();
    assert.equal(added.success, true);
    assert.equal(Globals.favoriteCache.get(added.keyword).results[0].animeId, original.animeId);
    const removed = await handleFavoriteRemove(post('favorite/remove', { keyword: added.keyword }));
    assert.equal(removed.status, 200);
    assert.deepEqual([...Globals.searchCache.keys()], ['["match","Joy of Life",2020,1]', 'Another Show_S1']);
    const next = await run.next({ ...common, animes: [other] });
    assert.equal(next.body.matches[0]?.animeId, other.animeId);
    assert.deepEqual(next.calls.map(call => call[0]), ['source', 'details']);
  });

  await suite.test('成功强刷替换隔离快照，失败强刷保留原结果', async child => {
    await run({ ...common, animes: [original] });
    let records = [other];
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      for (const anime of records) {
        results.push(anime);
        details.set(String(anime.animeId), anime);
      }
    });
    const url = new URL('http://localhost/api/v2/search/anime?keyword=Joy%20of%20Life&season=1&episode=1');
    const refreshed = await (await api.searchAnime(url, null, null, new Map(), null, true, null)).json();
    assert.equal(refreshed.animes[0]?.animeId, other.animeId);
    const next = await run.next({ animes: [other] });
    assert.equal(next.body.matches[0]?.animeId, other.animeId);
    assert.equal(next.calls.length, 0);
    records = [];
    const failed = await (await api.searchAnime(url, null, null, new Map(), null, true, null)).json();
    assert.equal(failed.animes.length, 0);
    const retained = await run.next({ animes: [] });
    assert.equal(retained.body.matches[0]?.animeId, other.animeId);
    assert.equal(retained.calls.length, 0);
  });

  await suite.test('强制刷新不被通用缓存短路，收藏刷新后删除不恢复旧版本', async child => {
    await run({ ...common, animes: [original] });
    setSearchCache(common.clean, [favoriteSearchResult(original)], new Map([[String(original.animeId), original]]));
    addFavorite(common.clean, [favoriteSearchResult(original)], [original]);
    const handle = child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      results.push(other);
      details.set(String(other.animeId), other);
    });
    const refresh = post('favorite/refresh', { fileName: common.fileName });
    assert.equal((await handleFavoriteRefresh(refresh, new URL(refresh.url))).status, 200);
    assert.equal(handle.mock.callCount(), 1);
    assert.equal(Globals.favoriteCache.get(common.clean).results[0].animeId, other.animeId);
    assert.equal((await handleFavoriteRemove(post('favorite/remove', { keyword: common.clean }))).status, 200);
    assert.equal(Globals.searchCache.size, 0);
    const next = await run.next({ animes: [other] });
    assert.equal(next.body.matches[0]?.animeId, other.animeId);
    assert.deepEqual(next.calls.map(call => call[0]), ['source']);
    assert.equal(handle.mock.callCount(), 2);
  });

  for (const remote of [false, true]) {
    await suite.test(`收藏文件名增删刷新兼容旧精确映射：${remote}`, async () => {
      const target = cleanupCandidate('Target A', 936578);
      await run({
        ...common, animes: [target],
        env: remote ? {} : { TITLE_MAPPING_TABLE: `${common.dirty}->Target A;${common.clean}->Target B` },
        remoteMappings: remote ? { [common.dirty]: 'Target A' } : {}
      });
      const add = post('favorite/add', { fileName: common.fileName });
      const added = await (await handleFavoriteAdd(add, new URL(add.url))).json();
      assert.equal(added.keyword, 'Target A');
      addFavorite(common.clean, [favoriteSearchResult(other)], [other]);
      const refresh = post('favorite/refresh', { fileName: common.fileName });
      assert.equal((await handleFavoriteRefresh(refresh, new URL(refresh.url))).status, 200);
      assert.equal((await handleFavoriteRemove(post('favorite/remove', { fileName: common.fileName }))).status, 200);
      assert.equal(Globals.favoriteCache.has('Target A'), false);
      assert.equal(Globals.favoriteCache.has(common.clean), true);
    });
  }

  await suite.test('收藏译名自己的映射仍先于旧原始名，keyword 不应用文件名映射', async () => {
    const target = cleanupCandidate('Target A', 936578);
    await run({ ...common, translated: 'tolerant', animes: [target], env: { TITLE_MAPPING_TABLE: `庆余年->Target A;${common.dirty}->Target B` } });
    const add = post('favorite/add', { fileName: common.fileName });
    assert.equal((await (await handleFavoriteAdd(add, new URL(add.url))).json()).keyword, 'Target A');
    const keyword = post('favorite/add', { keyword: common.dirty });
    assert.equal((await (await handleFavoriteAdd(keyword, new URL(keyword.url))).json()).keyword, common.dirty);
  });

  await suite.test('同名不同年份并发冷请求和反向热请求隔离', async child => {
    await run({ ...common, animes: [] });
    const context = new AsyncLocalStorage();
    let entered = 0;
    let release;
    const barrier = new Promise(resolve => { release = resolve; });
    const search = child.mock.method(TencentSource.prototype, 'search', async () => {
      const year = context.getStore();
      if (++entered === 2) release();
      await barrier;
      return [year];
    });
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (years, _title, results, details) => {
      for (const year of years) {
        const anime = year === 2019 ? original : second;
        results.push(anime);
        details.set(String(anime.animeId), anime);
      }
    });
    const request = year => context.run(year, async () => {
      const req = post('match', { fileName: `Joy of Life (${year}) - S01E01` });
      return (await api.matchAnime(new URL(req.url), req, `parallel-${year}`)).json();
    });
    assert.deepEqual((await Promise.all([2019, 2020].map(request))).map(body => body.matches[0]?.animeId), [936576, 936580]);
    assert.equal(search.mock.callCount(), 2);
    assert.deepEqual((await Promise.all([2020, 2019].map(request))).map(body => body.matches[0]?.animeId), [936580, 936576]);
    assert.equal(search.mock.callCount(), 2);
  });
});
