import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../../apis/dandan-api.js';
import { handleFavoriteAdd, handleFavoriteRefresh, handleFavoriteRemove, refreshFavoriteByKeyword } from '../../apis/favorite-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import { addFavorite, loadFavorites, saveFavorites } from '../../utils/favorite-util.js';
import { favoriteSearchResult } from '../helpers/favorites.js';
import { createTitleCleanupScenarios, createTitleCleanupRunner, cleanupCandidate } from '../helpers/match-title-cleanup.js';

const request = (action, body) => new Request(`http://localhost/api/v2/favorite/${action}`, { method: 'POST', body: JSON.stringify(body) });
const addFile = async fileName => {
  const req = request('add', { fileName });
  const response = await handleFavoriteAdd(req, new URL(req.url));
  assert.equal(response.status, 200);
  return response.json();
};

test('分季收藏身份和刷新写入保护', async suite => {
  const run = createTitleCleanupRunner(suite, api);
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const first = cleanupCandidate(common.clean);
  const second = cleanupCandidate(`${common.clean} 第二季`, 936590);

  for (const reverse of [false, true]) {
    await suite.test(`两个旧分季收藏升级、恢复后各自命中：${reverse}`, async () => {
      const records = [{ key: `${common.dirty}_S1`, animes: [first] }, { key: `${common.dirty}_S2`, animes: [second] }];
      await run({ ...common, animes: [], favorites: reverse ? [...records].reverse() : records });
      for (const season of [1, 2]) {
        const added = await addFile(`${common.dirty} S0${season}E01`);
        assert.equal(added.keyword, `${common.dirty}_S${season}`);
      }
      loadFavorites(JSON.parse(JSON.stringify(saveFavorites())));
      Globals.searchCache.clear();
      assert.equal(Globals.favoriteCache.get(`${common.dirty}_S1`).fileIdentity.season, 1);
      assert.equal(Globals.favoriteCache.get(`${common.dirty}_S2`).fileIdentity.season, 2);
      for (const season of [2, 1, 2]) {
        const actual = await run.next({ fileName: `Joy.of.Life.2019.S0${season}E01`, animes: [] });
        assert.equal(actual.body.matches[0]?.animeId, season === 1 ? first.animeId : second.animeId);
        assert.equal(actual.body.matches[0]?.isFavorite, true);
        assert.equal(actual.calls.length, 0);
      }
      const removed = await handleFavoriteRemove(request('remove', { fileName: `${common.dirty} S02E01` }));
      assert.equal(removed.status, 200);
      assert.deepEqual([...Globals.favoriteCache.keys()], [`${common.dirty}_S1`]);
      const missing = await run.next({ fileName: `${common.dirty} S02E01`, animes: [second] });
      assert.equal(missing.body.matches[0]?.animeId, second.animeId);
      assert.equal(missing.body.matches[0]?.isFavorite, undefined);
      assert.ok(missing.calls.some(call => call[0] === 'source'));
    });
  }

  await suite.test('旧身份缺少season字段时仍尊重键上的季号，精确分季先于整剧', async () => {
    await run({ ...common, animes: [], favorites: [
      { key: `${common.dirty}_S1`, animes: [first] },
      { key: `${common.dirty}_S2`, animes: [second] },
      { key: 'Joy of Life (2019)', animes: [first] }
    ] });
    for (const entry of Globals.favoriteCache.values()) entry.fileIdentity = { title: common.clean, year: 2019 };
    loadFavorites(JSON.parse(JSON.stringify(saveFavorites())));
    const actual = await run.next({ fileName: `${common.dirty} S02E01`, animes: [] });
    assert.equal(actual.body.matches[0]?.animeId, second.animeId);
    assert.equal(actual.calls.length, 0);
  });

  await suite.test('S00 收藏保留第0季身份并可持久化恢复', async () => {
    const special = cleanupCandidate(`${common.clean} OVA`, 936599);
    await run({
      ...common,
      animes: [],
      cache: { key: `${common.clean}_S0`, animes: [special] },
      favorite: { key: `${common.clean} (2019)`, animes: [special] }
    });
    const favorite = Globals.favoriteCache.get(`${common.clean} (2019)`);
    favorite.fileIdentity = { title: common.clean, year: 2019, season: 0 };

    const added = await addFile(`${common.dirty} S00E01`);
    assert.equal(added.keyword, `${common.clean} (2019)`);
    assert.equal(Globals.favoriteCache.get(added.keyword).fileIdentity.season, 0);

    loadFavorites(JSON.parse(JSON.stringify(saveFavorites())));
    assert.equal(Globals.favoriteCache.get(added.keyword).fileIdentity.season, 0);
  });

  await suite.test('整剧收藏仍可包含多季，不被再次按文件名收藏缩为单季', async () => {
    await run({ ...common, animes: [], favorite: { key: common.dirty, animes: [first, second] } });
    await addFile(common.fileName);
    await addFile(`${common.dirty} S02E01`);
    assert.equal(Globals.favoriteCache.size, 1);
    assert.equal(Globals.favoriteCache.get(common.dirty).fileIdentity.season, undefined);
    const actual = await run.next({ fileName: `${common.dirty} S02E01`, animes: [] });
    assert.equal(actual.body.matches[0]?.animeId, second.animeId);
    assert.equal(actual.calls.length, 0);
  });

  await suite.test('未绑定身份的旧keyword收藏刷新仍沿用原行为', async child => {
    await run({ ...common, animes: [], favorite: { key: 'manual_S2', animes: [second] } });
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details, season) => {
      assert.equal(season, null);
      results.push(first);
      details.set(String(first.animeId), first);
    });
    await refreshFavoriteByKeyword('manual_S2', new URL('http://localhost/api/v2/favorite/refresh'), { persist: false });
    assert.equal(Globals.favoriteCache.get('manual_S2').fileIdentity, undefined);
    assert.equal(Globals.favoriteCache.get('manual_S2').results[0].animeId, first.animeId);
  });

  for (const mode of ['keyword', 'fileName']) {
    for (const failure of ['wrong-year', 'wrong-season', 'unrelated', 'no-year', 'empty']) {
      await suite.test(`刷新不合格快照保持收藏和搜索缓存：${mode}/${failure}`, async child => {
        await run({ ...common, animes: [first] });
        const added = await addFile(common.fileName);
        const oldFavorites = JSON.stringify(saveFavorites());
        const oldCaches = JSON.stringify([...Globals.searchCache]);
        const wrong = {
          'wrong-year': [cleanupCandidate(common.clean, 936591, 'qq', 2020)],
          'wrong-season': [second],
          unrelated: [cleanupCandidate('Another Show', 936592)],
          'no-year': [{ ...first, animeTitle: 'Joy of Life【TV】from tencent' }],
          empty: []
        }[failure];
        child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
          for (const anime of wrong) {
            results.push(anime);
            details.set(String(anime.animeId), anime);
          }
        });
        const req = request('refresh', mode === 'keyword' ? { keyword: added.keyword } : { fileName: common.fileName });
        const response = await handleFavoriteRefresh(req, new URL(req.url));
        assert.equal(response.status, 404);
        assert.equal(JSON.stringify(saveFavorites()), oldFavorites);
        assert.equal(JSON.stringify([...Globals.searchCache]), oldCaches);
      });
    }
  }

  await suite.test('分季关键词刷新传递季号，仅保存合格同季同年新源', async child => {
    await run({ ...common, animes: [], favorite: { key: `${common.dirty}_S2`, animes: [second] } });
    const added = await addFile(`${common.dirty} S02E01`);
    const updated = cleanupCandidate(`${common.clean} 第二季`, 936593, 'qiyi');
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details, season) => {
      assert.equal(season, 2);
      for (const anime of [first, updated, cleanupCandidate(`${common.clean} 第二季`, 936594, 'qq', 2020)]) {
        results.push(anime);
        details.set(String(anime.animeId), anime);
      }
    });
    await refreshFavoriteByKeyword(added.keyword, new URL('http://localhost/api/v2/favorite/refresh'), { persist: false });
    const entry = Globals.favoriteCache.get(added.keyword);
    assert.deepEqual(entry.results.map(anime => anime.animeId), [updated.animeId]);
    assert.equal(entry.fileIdentity.season, 2);
  });

  await suite.test('整剧刷新缺失已收藏季度时保持完整旧快照，完整多季更新成功', async child => {
    await run({ ...common, animes: [], favorite: { key: common.dirty, animes: [first, second] } });
    const added = await addFile(common.fileName);
    const previous = JSON.stringify(saveFavorites());
    let records = [first];
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      for (const anime of records) {
        results.push(anime);
        details.set(String(anime.animeId), anime);
      }
    });
    await assert.rejects(refreshFavoriteByKeyword(added.keyword, new URL('http://localhost/api/v2/favorite/refresh'), { persist: false }), { status: 404 });
    assert.equal(JSON.stringify(saveFavorites()), previous);
    records = [first, second];
    await refreshFavoriteByKeyword(added.keyword, new URL('http://localhost/api/v2/favorite/refresh'), { persist: false });
    assert.deepEqual(Globals.favoriteCache.get(added.keyword).results.map(anime => anime.animeId), [first.animeId, second.animeId]);
  });

  await suite.test('刷新期间删除收藏，不重新创建被删除的收藏或写回搜索缓存', async child => {
    await run({ ...common, animes: [first] });
    const added = await addFile(common.fileName);
    let entered;
    let release;
    const started = new Promise(resolve => { entered = resolve; });
    const barrier = new Promise(resolve => { release = resolve; });
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      entered();
      await barrier;
      results.push(first);
      details.set(String(first.animeId), first);
    });
    const req = request('refresh', { keyword: added.keyword });
    const refreshing = handleFavoriteRefresh(req, new URL(req.url));
    await started;
    assert.equal((await handleFavoriteRemove(request('remove', { keyword: added.keyword }))).status, 200);
    release();
    assert.equal((await refreshing).status, 409);
    assert.equal(Globals.favoriteCache.size, 0);
    assert.equal(Globals.searchCache.size, 0);
  });

  await suite.test('首播年份收藏只返回另一个季版本时，保留旧快照而非猜测新版', async child => {
    const third = cleanupCandidate(`${common.clean} 第三季`, 936595, 'qq', 2024);
    await run({ ...common, fileName: 'Joy of Life (2017) - S03E01', animes: [third] });
    const added = await addFile('Joy of Life (2017) - S03E01');
    const previous = JSON.stringify(saveFavorites());
    const cached = JSON.stringify([...Globals.searchCache]);
    child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
      const anime = cleanupCandidate(`${common.clean} 第三季`, 936598, 'qq', 2025);
      results.push(anime);
      details.set(String(anime.animeId), anime);
    });
    const req = request('refresh', { keyword: added.keyword });
    assert.equal((await handleFavoriteRefresh(req, new URL(req.url))).status, 404);
    assert.equal(JSON.stringify(saveFavorites()), previous);
    assert.equal(JSON.stringify([...Globals.searchCache]), cached);
  });

  for (const ambiguous of [false, true]) {
    await suite.test(`续季首播年份收藏刷新：${ambiguous ? '歧义保留旧快照' : '当前季年份允许更新'}`, async child => {
      const third = cleanupCandidate(`${common.clean} 第三季`, 936595, 'qq', 2024);
      const updated = cleanupCandidate(`${common.clean} 第三季`, 936596, 'qiyi', 2024);
      await run({ ...common, fileName: 'Joy of Life (2017) - S03E01', animes: [third] });
      const added = await addFile('Joy of Life (2017) - S03E01');
      const previous = JSON.stringify(saveFavorites());
      child.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
        for (const anime of ambiguous ? [updated, cleanupCandidate(`${common.clean} 第三季`, 936597, 'qq', 2025)] : [updated]) {
          results.push(anime);
          details.set(String(anime.animeId), anime);
        }
      });
      const req = request('refresh', { keyword: added.keyword });
      const response = await handleFavoriteRefresh(req, new URL(req.url));
      assert.equal(response.status, ambiguous ? 404 : 200);
      if (ambiguous) assert.equal(JSON.stringify(saveFavorites()), previous);
      else assert.deepEqual(Globals.favoriteCache.get(added.keyword).results.map(anime => anime.animeId), [updated.animeId]);
    });
  }
});
