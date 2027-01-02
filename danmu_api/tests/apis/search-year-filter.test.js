// 搜索关键词带年份时：按去年份后的剧名检索源站，并按年份过滤候选项
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchAnime } from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import { resetFavoriteState, createFavoriteAnime } from '../helpers/favorites.js';

function candidate(title, id) {
  const anime = createFavoriteAnime(title, 2, id);
  anime.links.forEach((link, index) => { link.title = `【qq】 第${index + 1}集`; });
  return anime;
}

test('搜索词年份剥离后检索并按候选年份过滤', async suite => {
  let searchCalls;
  let records;
  suite.mock.method(globalThis, 'fetch', async () => {
    throw new Error('不得发起外部网络请求');
  });
  suite.mock.method(TencentSource.prototype, 'search', async keyword => {
    searchCalls.push(keyword);
    return [{}];
  });
  suite.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
    for (const anime of records) {
      results.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });

  const run = async (keyword, animes) => {
    resetFavoriteState({ LOG_LEVEL: 'error' });
    Globals.envs.sourceOrderArr = ['tencent'];
    searchCalls = [];
    records = animes;
    const url = new URL('http://localhost/api/v2/search/anime?keyword=' + encodeURIComponent(keyword));
    const response = await searchAnime(url);
    assert.equal(response.status, 200);
    return (await response.json()).animes.map(anime => anime.animeId);
  };

  const old = candidate('碧蓝之海(2018)【TV】from tencent', 960001);
  const current = candidate('碧蓝之海(2026)【TV】from tencent', 960002);
  const undated = candidate('碧蓝之海【TV】from tencent', 960003);

  // issue 场景：加入 2026 仍能搜到 2026 作品，且不混入其他年份
  assert.deepEqual(await run('碧蓝之海(2026)', [old, current]), [960002]);
  assert.deepEqual(searchCalls, ['碧蓝之海']);
  assert.deepEqual(await run('碧蓝之海 2026', [old, current]), [960002]);
  assert.deepEqual(searchCalls, ['碧蓝之海']);
  assert.deepEqual(await run('碧蓝之海（2026）', [old, current]), [960002]);
  // 无年份候选无法排除，保留；年份不匹配的候选被过滤
  assert.deepEqual(await run('碧蓝之海 2026', [old, current, undated]), [960002, 960003]);
  // 不带年份时保持原有全部返回行为
  assert.deepEqual(await run('碧蓝之海', [old, current, undated]), [960001, 960002, 960003]);
  assert.deepEqual(searchCalls, ['碧蓝之海']);
  // 数字标题不被误认作年份
  assert.deepEqual(await run('2077', [candidate('2077(2020)【TV】from tencent', 960004)]), [960004]);
  assert.deepEqual(searchCalls, ['2077']);
});
