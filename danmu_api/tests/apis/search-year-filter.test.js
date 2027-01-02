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
    // 返回带标题的原始候选，供跨季扩展推导最大季
    return records.map(anime => ({ animeTitle: anime.animeTitle }));
  });
  suite.mock.method(TencentSource.prototype, 'handleAnimes', async (_items, _title, results, details) => {
    for (const anime of records) {
      results.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });

  const run = async (keyword, animes, params = {}) => {
    resetFavoriteState({ LOG_LEVEL: 'error' });
    Globals.envs.sourceOrderArr = ['tencent'];
    searchCalls = [];
    records = animes;
    const url = new URL('http://localhost/api/v2/search/anime?keyword=' + encodeURIComponent(keyword));
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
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
  // 分隔符数字作品名（赛博朋克 2077 等）不被误剥离为年份，异年候选也不会被过滤
  const cyberpunk = candidate('赛博朋克：边缘行者(2022)【TV】from tencent', 960013);
  assert.deepEqual(await run('赛博朋克 2077', [cyberpunk]), [960013]);
  assert.deepEqual(searchCalls, ['赛博朋克 2077']);
  assert.deepEqual(await run('银翼杀手 2049', [candidate('银翼杀手 2049(2017)【电影】from tencent', 960014)]), [960014]);
  assert.deepEqual(searchCalls, ['银翼杀手 2049']);
  // 范围内纯年份作品名（1917/1923）不能当成年份过滤条件
  assert.deepEqual(await run('1917', [candidate('1917(2019)【电影】from tencent', 960005)]), [960005]);
  assert.deepEqual(searchCalls, ['1917']);
  assert.deepEqual(await run('1923', [candidate('1923(2022)【TV】from tencent', 960006)]), [960006]);
  assert.deepEqual(searchCalls, ['1923']);
  // 同年候选排在未标年份候选之前，避免自动匹配优先选中未标年份的异年版本
  assert.deepEqual(await run('碧蓝之海 2026', [undated, current]), [960002, 960003]);
  // 续季搜索：首播年份关键词不误杀年份晚于查询年份的续季候选，早于查询年份的仍过滤
  const season2 = candidate('碧蓝之海 第二季(2027)【TV】from tencent', 960007);
  const season2Old = candidate('碧蓝之海 第二季(2018)【TV】from tencent', 960012);
  const season2Result = await run('碧蓝之海 2026', [old, current, season2, season2Old], { season: 2 });
  assert.ok(season2Result.includes(960007), '续季晚于查询年份的候选保留');
  assert.ok(!season2Result.includes(960001), '早于查询年份的候选过滤');
  assert.ok(!season2Result.includes(960012), '续季早于查询年份的候选过滤');
  // 续季晚于查询年份的候选不被降级到未标年份组，保持原有季号顺序；未标年份仍排在最后
  assert.deepEqual(await run('碧蓝之海 2026', [season2, current, undated], { season: 2 }), [960007, 960002, 960003]);
  // 全角括号候选年份同样识别
  assert.deepEqual(await run('碧蓝之海 2026', [candidate('碧蓝之海（2018）【TV】from tencent', 960008), current]), [960002]);

  // 跨季扩展：扩展季的异年候选不进入响应也不写入季缓存
  const s2Old = candidate('碧蓝之海 第二季(2018)【TV】from tencent', 960009);
  const s2Current = candidate('碧蓝之海 第二季(2026)【TV】from tencent', 960010);
  const shortCurrent = { ...candidate('碧蓝之海(2026)【TV】from tencent', 960011), links: [candidate('x', 1).links[0]] };
  const expanded = await run('碧蓝之海 2026', [shortCurrent, s2Old, s2Current], { season: 1, episode: 3 });
  assert.ok(expanded.includes(960010), '扩展季同年候选返回');
  assert.ok(!expanded.includes(960009), '扩展季异年候选不进入响应');
  const cachedSeason2 = Globals.searchCache.get('碧蓝之海 2026_S2');
  assert.ok(cachedSeason2, '扩展季缓存已写入');
  assert.ok(!cachedSeason2.results.some(anime => anime.animeId === 960009), '异年候选不写入扩展季缓存');
  assert.ok(cachedSeason2.results.some(anime => anime.animeId === 960010), '同年候写入扩展季缓存');

  // 扩展季续季放宽：查询季号仍为首播季(s=1)，扩展季 s=2 的候选标下一年份应按扩展季规则保留
  const s2NextYear = candidate('碧蓝之海 第二季(2027)【TV】from tencent', 960015);
  const expandedNext = await run('碧蓝之海 2026', [shortCurrent, s2NextYear], { season: 1, episode: 3 });
  assert.ok(expandedNext.includes(960015), '扩展季下一年份续季候选返回');
  const cachedNext = Globals.searchCache.get('碧蓝之海 2026_S2');
  assert.ok(cachedNext?.results.some(anime => anime.animeId === 960015), '扩展季下一年份续季候选写入季缓存');
});
