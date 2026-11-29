import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../apis/dandan-api.js';
import { handleFavoriteAdd, handleFavoriteRemove, handleFavoriteRefresh, refreshFavoriteByKeyword } from '../../apis/favorite-api.js';
import { Globals } from '../../configs/globals.js';
import AIClient from '../../utils/ai-util.js';
import TencentSource from '../../sources/tencent.js';
import { addFavorite, loadFavorites, saveFavorites } from '../../utils/favorite-util.js';
import { setSearchCache } from '../../utils/cache-util.js';
import { favoriteSearchResult } from '../helpers/favorites.js';
import { createTitleCleanupScenarios, createTitleCleanupRunner, cleanupCandidate } from '../helpers/match-title-cleanup.js';

const post = (action, body) => new Request(`http://localhost/api/v2/favorite/${action}`, { method: 'POST', body: JSON.stringify(body) });
const addFile = async fileName => {
  const request = post('add', { fileName });
  const response = await handleFavoriteAdd(request, new URL(request.url));
  assert.equal(response.status, 200);
  return response.json();
};

test('收藏版本身份与缓存手动/AI兼容', async suite => {
  const run = createTitleCleanupRunner(suite, api);
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const original = cleanupCandidate(common.clean);
  const second = cleanupCandidate(common.clean, 936580, 'qq', 2020);

  for (const translated of [false, true]) {
    await suite.test(`文件名收藏不同年份并存、重启恢复与单独删除：${translated}`, async () => {
      const title = translated ? common.chinese : common.clean;
      const records = [cleanupCandidate(title), cleanupCandidate(title, 936580, 'qq', 2020)];
      const keys = [];
      for (const [index, year] of [2019, 2020].entries()) {
        const scenario = { ...common, translated: translated ? 'tolerant' : 'off', fileName: `Joy of Life (${year}) - S01E01`, animes: [records[index]] };
        const actual = index === 0 ? await run(scenario) : await run.next(scenario);
        assert.equal(actual.body.matches[0]?.animeId, records[index].animeId);
        keys.push((await addFile(scenario.fileName)).keyword);
      }
      assert.notEqual(keys[0], keys[1]);
      assert.equal(Globals.favoriteCache.size, 2);
      loadFavorites(JSON.parse(JSON.stringify(saveFavorites())));
      Globals.searchCache.clear();
      for (const [index, year] of [2019, 2020].entries()) {
        const actual = await run.next({ fileName: `Joy.of.Life.${year}.S01E02`, animes: [] });
        assert.equal(actual.body.matches[0]?.episodeId, records[index].animeId * 10 + 2);
        assert.equal(actual.body.matches[0]?.isFavorite, true);
        assert.deepEqual(actual.calls.map(call => call[0]), translated ? ['tmdb'] : []);
      }
      const missing = await run.next({ fileName: 'Joy of Life (2019) - S01E99', animes: [] });
      assert.equal(missing.body.isMatched, false);
      assert.equal(missing.calls.some(call => call[0] === 'source'), false);
      const removed = await handleFavoriteRemove(post('remove', { fileName: 'Joy of Life (2019) - S01E01' }));
      assert.equal(removed.status, 200);
      assert.deepEqual([...Globals.favoriteCache.keys()], [keys[1]]);
    });
  }

  for (const seasonal of [false, true]) {
    await suite.test(`旧收藏再次添加保持键与刷新计划：${seasonal}`, async () => {
      const key = common.dirty + (seasonal ? '_S1' : '');
      await run({ ...common, animes: [], favorite: { key, animes: [original] } });
      const schedule = { frequency: 'daily', time: '03:00' };
      Globals.favoriteCache.get(key).refreshSchedule = schedule;
      const added = await addFile(common.fileName);
      assert.equal(added.keyword, key);
      assert.deepEqual([...Globals.favoriteCache.keys()], [key]);
      assert.deepEqual(Globals.favoriteCache.get(key).refreshSchedule, schedule);
    });
  }

  await suite.test('新版本收藏按关键词刷新使用干净搜索词，保留自身键', async child => {
    await run({ ...common, animes: [original] });
    const added = await addFile(common.fileName);
    const updated = cleanupCandidate(common.clean, 936577, 'qiyi');
    const queries = [];
    child.mock.method(TencentSource.prototype, 'search', async title => { queries.push(title); return [{}]; });
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      results.push(updated);
      details.set(String(updated.animeId), updated);
    });
    await refreshFavoriteByKeyword(added.keyword, new URL('http://localhost/api/v2/favorite/refresh'), { persist: false });
    assert.deepEqual(queries, [common.clean]);
    assert.deepEqual([...Globals.favoriteCache.keys()], [added.keyword]);
    assert.equal(Globals.favoriteCache.get(added.keyword).results[0].animeId, updated.animeId);
    const request = post('refresh', { fileName: common.fileName });
    assert.equal((await handleFavoriteRefresh(request, new URL(request.url))).status, 200);
    assert.equal(Globals.favoriteCache.size, 1);
  });

  await suite.test('删除旧名收藏清理普通和隔离缓存，但不删除其他剧', async () => {
    await run({ ...common, animes: [original] });
    addFavorite(common.dirty, [favoriteSearchResult(original)], [original]);
    setSearchCache('Another Show_S1', [], new Map());
    assert.equal((await handleFavoriteRemove(post('remove', { keyword: common.dirty }))).status, 200);
    assert.deepEqual([...Globals.searchCache.keys()], ['Another Show_S1']);
    const updated = cleanupCandidate(common.clean, 936577, 'qiyi');
    const next = await run.next({ animes: [updated] });
    assert.equal(next.body.matches[0]?.animeId, updated.animeId);
    assert.deepEqual(next.calls.map(call => call[0]), ['source', 'details']);
  });

  await suite.test('缓存命中使用实际手动偏移目标而非原集号', async () => {
    const long = { ...original, episodeCount: 6, links: Array.from({ length: 6 }, (_, index) => ({ ...original.links[0], id: 9365761 + index, title: `【qq】 第${index + 1}集` })) };
    const actual = await run({
      ...common, fileName: 'Joy.of.Life.2020.S01E06', animes: [],
      cache: { key: `${common.clean}_S1`, animes: [long, second] },
      preferences: [[common.clean, second.animeId, 'tencent', 1, '6:【qq】 第1集']]
    });
    assert.equal(actual.body.matches[0]?.episodeId, 9365801);
    assert.equal(actual.calls.length, 0);
    const missing = await run.next({ fileName: 'Joy.of.Life.2020.S01E10', animes: [] });
    assert.equal(missing.body.isMatched, false);
    assert.deepEqual(missing.calls.map(call => call[0]), ['source', 'details']);
  });

  await suite.test('AI开启时旧缓存候选仍交给原AI流程，关闭时严格检查年份', async child => {
    await run({ ...common, fileName: 'Joy.of.Life.2020.S01E01', animes: [] });
    setSearchCache(`${common.clean}_S1`, [favoriteSearchResult(original)], new Map([[String(original.animeId), original]]));
    Globals.aiValid = true;
    Globals.aiMatchPrompt = 'offline';
    const ask = child.mock.method(AIClient.prototype, 'ask', async () => '{"animeIndex":0}');
    const actual = await run.next({ fileName: 'Joy.of.Life.2020.S01E01', animes: [] });
    assert.equal(actual.body.matches[0]?.animeId, original.animeId);
    assert.equal(actual.calls.length, 0);
    assert.equal(ask.mock.callCount(), 1);
    Globals.aiValid = false;
    const strict = await run.next({ animes: [second] });
    assert.equal(strict.body.matches[0]?.animeId, second.animeId);
    assert.deepEqual(strict.calls.map(call => call[0]), ['source', 'details']);
    assert.equal(ask.mock.callCount(), 1);
  });

  await suite.test('不带年份的keyword收藏维持整剧语义，升级旧干净名收藏后不串年份', async () => {
    await run({ ...common, animes: [original] });
    const request = post('add', { keyword: common.clean });
    const added = await (await handleFavoriteAdd(request, new URL(request.url))).json();
    assert.equal(added.keyword, common.clean);
    assert.equal(Globals.favoriteCache.get(common.clean).fileIdentity, undefined);
    const rebound = await addFile(common.fileName);
    assert.equal(rebound.keyword, common.clean);
    assert.equal(Globals.favoriteCache.size, 1);
    const next = await run.next({ fileName: 'Joy of Life (2020) - S01E01', animes: [second] });
    assert.equal(next.body.matches[0]?.animeId, second.animeId);
    assert.equal(next.body.matches[0]?.isFavorite, undefined);
    const secondAdded = await addFile('Joy of Life (2020) - S01E01');
    assert.notEqual(secondAdded.keyword, common.clean);
    assert.equal(Globals.favoriteCache.size, 2);
    assert.equal((await handleFavoriteRemove(post('remove', { fileName: 'Joy of Life (2021) - S01E01' }))).status, 404);
    assert.equal(Globals.favoriteCache.size, 2);
  });

  await suite.test('首播年份收藏不被候选季年份重新绑定', async () => {
    const sequel = cleanupCandidate(`${common.clean} 第三季`, 936590, 'qq', 2024);
    await run({ ...common, fileName: 'Joy of Life (2017) - S03E01', animes: [sequel] });
    const first = await addFile('Joy of Life (2017) - S03E01');
    const current = await run.next({ fileName: 'Joy of Life (2024) - S03E01', animes: [sequel] });
    assert.equal(current.body.matches[0]?.animeId, sequel.animeId);
    const later = await addFile('Joy of Life (2024) - S03E01');
    assert.notEqual(first.keyword, later.keyword);
    assert.equal(Globals.favoriteCache.get(first.keyword).fileIdentity.year, 2017);
    assert.equal(Globals.favoriteCache.get(later.keyword).fileIdentity.year, 2024);
  });

  await suite.test('AI拒绝旧候选时只调用一次并沿用原普通匹配回退', async child => {
    await run({ ...common, fileName: 'Joy.of.Life.2020.S01E01', animes: [] });
    setSearchCache(`${common.clean}_S1`, [favoriteSearchResult(original)], new Map([[String(original.animeId), original]]));
    Globals.aiValid = true;
    Globals.aiMatchPrompt = 'offline';
    const ask = child.mock.method(AIClient.prototype, 'ask', async () => '{"animeIndex":null}');
    const actual = await run.next({ animes: [] });
    assert.equal(actual.body.isMatched, false);
    assert.equal(actual.calls.length, 0);
    assert.equal(ask.mock.callCount(), 1);
  });
});
