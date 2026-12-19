// 收藏搜索命中：标题反查索引的候选过滤与版本失效
// 全部离线：只操作 globals.favoriteCache，不联网、不读 config/.env。

import test from 'node:test';
import assert from 'node:assert';
import { loadFavorites, resolveFavoriteForSearchKeyword, addFavorite, removeFavorite } from '../../utils/favorite-util.js';
import { Globals } from '../../configs/globals.js';

function initFavorites() {
  Globals.init({ LOG_LEVEL: 'error' });
  Globals.favoriteCache = new Map();
}

const entryWithYear = (title, year) => ({
  results: [{ animeTitle: title }],
  details: [],
  fileIdentity: { title, year },
});

test('resolveFavoriteForSearchKeyword 按标题命中收藏并透传关键字与条目', () => {
  initFavorites();
  loadFavorites({ '某剧 第二季': { results: [{ animeTitle: '某剧 第二季' }], details: [] } });
  const hit = resolveFavoriteForSearchKeyword('某剧 第二季');
  assert.equal(hit.keyword, '某剧 第二季');
  assert.equal(hit.entry.results[0].animeTitle, '某剧 第二季');
});

test('带季后缀的短标题收藏键按去后缀精确匹配（不受最短长度过滤）', () => {
  initFavorites();
  loadFavorites({ 'X_S1': { results: [{ animeTitle: '测试' }], details: [] } });
  assert.equal(resolveFavoriteForSearchKeyword('X')?.keyword, 'X_S1', '单字符去后缀标题应能命中收藏键');
  // 单字符标题本身不建立包含兜底索引，避免误复用其它收藏
  loadFavorites({
    'X_S1': { results: [{ animeTitle: '测试' }], details: [] },
    '长标题': { results: [{ animeTitle: '某某剧 X 特别篇' }], details: [] },
  });
  assert.equal(resolveFavoriteForSearchKeyword('X')?.keyword, 'X_S1', '精确命中优先，且不因短标题索引误取其它收藏');
});

test('同一标题挂在多个年份收藏上时按年份过滤出首个满足约束的条目', () => {
  initFavorites();
  // 先插入 2020 版、后插入 2024 版，两条目共享标题
  loadFavorites({
    '某剧_S2': entryWithYear('某剧 第二季', 2020),
    '某剧 第二季(2024)': entryWithYear('某剧 第二季', 2024),
  });
  assert.equal(resolveFavoriteForSearchKeyword('某剧 第二季', 2024)?.keyword, '某剧 第二季(2024)');
  assert.equal(resolveFavoriteForSearchKeyword('某剧 第二季', 2020)?.keyword, '某剧_S2');
  // 反转插入顺序后命中结果不变（索引候选按收藏表迭代顺序过滤）
  loadFavorites({
    '某剧 第二季(2024)': entryWithYear('某剧 第二季', 2024),
    '某剧_S2': entryWithYear('某剧 第二季', 2020),
  });
  assert.equal(resolveFavoriteForSearchKeyword('某剧 第二季', 2024)?.keyword, '某剧 第二季(2024)');
  assert.equal(resolveFavoriteForSearchKeyword('某剧 第二季', 2020)?.keyword, '某剧_S2');
});

test('无年份查询返回迭代顺序首个命中，同标题双条目不带约束时命中首个', () => {
  initFavorites();
  loadFavorites({
    '某剧_S2': entryWithYear('某剧 第二季', 2024),
    '某剧 第二季(2024)': entryWithYear('某剧 第二季', 2024),
  });
  assert.equal(resolveFavoriteForSearchKeyword('某剧 第二季', null)?.keyword, '某剧_S2');
});

test('任意收藏写操作后索引失效，新增条目立即可命中', () => {
  initFavorites();
  loadFavorites({ '旧剧': { results: [{ animeTitle: '旧剧' }], details: [] } });
  assert.equal(resolveFavoriteForSearchKeyword('新剧'), null);
  addFavorite('新剧', { results: [{ animeTitle: '新剧' }], details: [] }, []);
  assert.ok(resolveFavoriteForSearchKeyword('新剧'), '写操作后索引应重建');
  removeFavorite('新剧');
  assert.equal(resolveFavoriteForSearchKeyword('新剧'), null, '删除后不应再命中');
});
