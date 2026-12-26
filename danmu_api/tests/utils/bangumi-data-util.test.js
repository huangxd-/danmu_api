// Bangumi Data：去重与缓存格式裁剪判定
// 由原单文件测试 worker.test.js 机械拆分而来，用例名与断言未做改动。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Globals } from '../../configs/globals.js';
import { Bangumi } from '../../models/dandan-model.js';
import { dedupeBangumiSearchResults, isCacheFormatOutdated, PRUNED_ITEM_FIELDS, clearBangumiDataCache, initBangumiData, searchBangumiData, getBangumiDataGeneration, getBackgroundDownload } from '../../utils/bangumi-data-util.js';
import { extendBangumiDownloadLifecycle } from '../../utils/bangumi-data-util.js';
import { normalizeTitleForMatch } from '../../utils/common-util.js';
import { withMockFetch } from '../helpers/context.js';

    
  // 测试 Bangumi Data 本地检索结果的同源去重
test('dedupeBangumiSearchResults should dedupe same-source results and skip tmdb', () => {
    const makeResult = (siteKey, siteId, titles) => ({ matchedSiteKey: siteKey, siteId, titles });

    // 同源多条目：保留标题精确命中检索词的一条，其余标题并入别名
    const merged = dedupeBangumiSearchResults([
      makeResult('anidb', '19242', ['Re：从零开始的异世界生活 第四季 丧失篇(2026)']),
      makeResult('anidb', '19242', ['Re：从零开始的异世界生活 第四季 夺还篇(2026)']),
    ], 'Re：从零开始的异世界生活 第四季 夺还篇(2026)');
    assert.equal(merged.length, 1, `Expected merged.length === 1, but got ${merged.length}`);
    assert.equal(merged[0].titles[0], 'Re：从零开始的异世界生活 第四季 夺还篇(2026)');
    assert.ok(merged[0].titles.includes('Re：从零开始的异世界生活 第四季 丧失篇(2026)'), 'Expected merged titles to include the secondary title');

    // tmdb 不参与去重，同 id 多条均保留
    const tmdbOnly = dedupeBangumiSearchResults([
      makeResult('tmdb', '123', ['标题A']),
      makeResult('tmdb', '123', ['标题B']),
    ], '检索词');
    assert.equal(tmdbOnly.length, 2, `Expected tmdbOnly.length === 2, but got ${tmdbOnly.length}`);

    // 不同源 id 空间重叠（同 siteId 不同 matchedSiteKey）不合并
    const crossSite = dedupeBangumiSearchResults([
      makeResult('anidb', '19242', ['丧失篇']),
      makeResult('bangumi', '19242', ['夺还篇']),
    ], '检索词');
    assert.equal(crossSite.length, 2, `Expected crossSite.length === 2, but got ${crossSite.length}`);
  });
test('Bangumi Data isCacheFormatOutdated 缓存未按当前规则裁剪时触发重新下载', () => {
  // 判定依据为缓存内登记的字段清单：缺少清单登记或清单与当前不一致时，缓存即缺少当前规则保留的字段
  assert.strictEqual(isCacheFormatOutdated({ items: [{ title: 'x', _flatText: 'x' }] }), true, '无字段清单登记的缓存需重新下载');
  assert.strictEqual(isCacheFormatOutdated({ items: [{ title: 'x' }], prunedFields: null }), true, '字段清单为空时需重新下载');
  assert.strictEqual(isCacheFormatOutdated({ items: [{ title: 'x' }], prunedFields: ['title', 'type'] }), true, '字段清单与当前不一致需重新下载');
  assert.strictEqual(isCacheFormatOutdated({ items: [{ title: 'x' }], prunedFields: PRUNED_ITEM_FIELDS }), false, '字段清单一致无需重新下载');
  assert.strictEqual(isCacheFormatOutdated({ items: [] }), false, '空缓存不触发');
  assert.strictEqual(isCacheFormatOutdated(null), false, '无缓存不触发');
});

test('extendBangumiDownloadLifecycle 在无在途或 ctx 缺失时不注册', async () => {
  const calls = [];
  extendBangumiDownloadLifecycle(null);
  extendBangumiDownloadLifecycle({ waitUntil: (p) => calls.push(p) });
  assert.strictEqual(calls.length, 0);
});

const SUFFIX_CLEAN_REGEX = /(?:\s+|^)(?:第?\s*(?:\d+|[一二三四五六七八九十]+)\s*[季期部]|season\s*\d+|s\d+|part\s*\d+|act\s*\d+|phase\s*\d+|the\s+final\s+season|(?:movie|film|ova|oad|sp|剧场版|劇場版|续[篇集]|外传)(?![a-z]))|[:：~～]|\s+.*?篇|(?<=\s|^)\d+$/gi;

function makeFlatText(title, titleTranslate) {
  let str = title;
  if (titleTranslate) {
    for (const lang in titleTranslate) {
      for (const t of titleTranslate[lang]) str += t;
    }
  }
  return normalizeTitleForMatch(str).toLowerCase().replace(SUFFIX_CLEAN_REGEX, '');
}

function makeTestItem(title, id, site, titleTranslate, type = 'tv') {
  const item = { title, type, sites: [{ site, id }] };
  if (titleTranslate) item.titleTranslate = titleTranslate;
  item._flatText = makeFlatText(title, titleTranslate);
  return item;
}

const BIGRAM_TEST_ITEMS = [
  makeTestItem('葬送的芙莉莲', '1', 'bangumi', { 'zh-Hans': ['葬送的芙莉莲'], en: ['Frieren: Beyond Journey\'s End'] }),
  makeTestItem('Fate/stay night [Unlimited Blade Works]', '2', 'bangumi', { en: ['Fate stay night Unlimited Blade Works'] }),
  makeTestItem('Re：从零开始的异世界生活', '3', 'bangumi', { ja: ['Re:ゼロから始める異世界生活'] }),
  makeTestItem('孤独摇滚！', '4', 'bangumi', { ja: ['ぼっち・ざ・ろっく！'] }),
  makeTestItem('A Court of Mist and Fury', '5', 'tmdb', null, 'movie'),
];

async function withBangumiTestCache(items, fn, { noiseFilter = null, strictTitleMatch = false } = {}) {
  const cachePath = path.join(process.cwd(), '.cache', 'bangumi-data-cache.json');
  const hadCache = await fs.access(cachePath).then(() => true, () => false);
  const backup = hadCache ? await fs.readFile(cachePath) : null;
  const savedUseBangumiData = Globals.envs.useBangumiData;
  const savedNoiseFilter = Globals.envs.titleNoiseFilter;
  const savedStrictTitleMatch = Globals.envs.strictTitleMatch;
  const generationBefore = getBangumiDataGeneration();

  try {
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, JSON.stringify({ prunedFields: PRUNED_ITEM_FIELDS, items }));
    Globals.envs.useBangumiData = true;
    Globals.envs.titleNoiseFilter = noiseFilter;
    Globals.envs.strictTitleMatch = strictTitleMatch;
    await initBangumiData('node', true);
    assert.notStrictEqual(getBangumiDataGeneration(), generationBefore, '测试缓存应完成加载与索引重建');
    return await fn();
  } finally {
    Globals.envs.useBangumiData = savedUseBangumiData;
    Globals.envs.titleNoiseFilter = savedNoiseFilter;
    Globals.envs.strictTitleMatch = savedStrictTitleMatch;
    clearBangumiDataCache(false);
    const bg = getBackgroundDownload();
    if (bg) await bg.catch(() => {});
    if (hadCache) await fs.writeFile(cachePath, backup);
    else await fs.rm(cachePath, { force: true });
  }
}

test('searchBangumiData 二元组初筛覆盖中文、英文与短词查询', async () => {
  await withBangumiTestCache(BIGRAM_TEST_ITEMS, async () => {
    const cases = [
      ['葬送的芙莉莲', '葬送的芙莉莲'],
      ['Fate', 'Fate/stay night [Unlimited Blade Works]'],
      ['Re:', 'Re：从零开始的异世界生活'],
      ['a', null],
    ];
    for (const [keyword, expectedTitle] of cases) {
      const results = await searchBangumiData(keyword, ['bangumi', 'tmdb']);
      if (expectedTitle) {
        assert.ok(results.some(r => r.title === expectedTitle), `二元组查询 ${keyword} 应命中 ${expectedTitle}`);
      } else {
        assert.ok(Array.isArray(results), `短词或无结果查询 ${keyword} 应正常返回数组`);
      }
    }
    // 英文与中文长词通过二元组收窄后仍保持召回
    const frieren = await searchBangumiData('Frieren', ['bangumi']);
    assert.ok(frieren.some(r => r.title === '葬送的芙莉莲'));
    const rock = await searchBangumiData('孤独摇滚', ['bangumi']);
    assert.ok(rock.some(r => r.title === '孤独摇滚！'));
  });
});

test('searchBangumiData 无匹配核心词与清空缓存后回退单字路径', async () => {
  await withBangumiTestCache(BIGRAM_TEST_ITEMS, async () => {
    // 二元组不存在时回退单字交集，不应遗漏包含匹配候选
    assert.deepStrictEqual(await searchBangumiData('芙莉莲', ['bangumi']).then(r => r.map(x => x.title)), ['葬送的芙莉莲']);
    assert.deepStrictEqual(await searchBangumiData('zzzz不存在', ['bangumi']), []);

    // 清空缓存后磁盘文件仍在，下一次搜索会重新走磁盘加载并重建索引
    await withMockFetch(async () => { throw new Error('unexpected fetch'); }, async () => {
      clearBangumiDataCache(false);
      await initBangumiData('node', true);
      const reloaded = await searchBangumiData('葬送的芙莉莲', ['bangumi']);
      assert.ok(reloaded.some(r => r.title === '葬送的芙莉莲'), '清空缓存后由磁盘重建索引恢复检索');
    });
  });
});

test('searchBangumiData 严格标题匹配切换不复用旧查询缓存', async () => {
  await withBangumiTestCache(BIGRAM_TEST_ITEMS, async () => {
    const loose = await searchBangumiData('葬送', ['bangumi']);
    assert.ok(loose.some(r => r.title === '葬送的芙莉莲'), '宽松模式包含匹配命中');

    Globals.envs.strictTitleMatch = true;
    const strict = await searchBangumiData('葬送', ['bangumi']);
    assert.deepStrictEqual(strict, [], '严格模式不得复用宽松模式查询缓存');
  });
});

test('dedupeBangumiSearchResults 预计算精确匹配标记后排序行为不变', () => {
  const makeResult = (siteKey, siteId, titles) => ({ matchedSiteKey: siteKey, siteId, titles });
  const results = [
    makeResult('anidb', '201', ['葬送的芙莉莲 第二季']),
    makeResult('anidb', '202', ['葬送的芙莉莲']),
    makeResult('anidb', '203', ['葬送のフリーレン']),
    makeResult('bangumi', '204', ['葬送的芙莉莲']),
  ];
  const deduped = dedupeBangumiSearchResults(results, '葬送的芙莉莲');
  assert.strictEqual(deduped.length, 4);
  assert.strictEqual(deduped[0].siteId, '202', '精确命中优先于非精确命中');
  assert.strictEqual(deduped[1].siteId, '204', '精确命中之间保持原有相对顺序');
  assert.deepStrictEqual(deduped.slice(2).map(r => r.siteId), ['201', '203']);
  assert.strictEqual(normalizeTitleForMatch('葬送的芙莉莲'), '葬送的芙莉莲');
});

test('dedupeBangumiSearchResults 英文标题精确匹配优先排序', () => {
  const makeResult = (siteKey, siteId, titles) => ({ matchedSiteKey: siteKey, siteId, titles });
  const results = [
    makeResult('anidb', '201', ['Frieren Beyond']),
    makeResult('anidb', '202', ['Frieren']),
  ];
  const deduped = dedupeBangumiSearchResults(results, 'Frieren');
  assert.deepStrictEqual(deduped.map(r => r.siteId), ['202', '201']);
  assert.deepStrictEqual(dedupeBangumiSearchResults(results.slice().reverse(), 'Frieren').map(r => r.siteId), ['202', '201']);
});

test('searchBangumiData 切换 TITLE_NOISE_FILTER 不复用旧查询缓存', async () => {
  await withBangumiTestCache(BIGRAM_TEST_ITEMS, async () => {
    Globals.envs.titleNoiseFilter = /[（(\[［]真彩[\])）］]/gi;
    const loose = await searchBangumiData('葬送（真彩）', ['bangumi']);
    assert.ok(loose.some(r => r.title === '葬送的芙莉莲'), '默认杂音过滤应命中');

    Globals.envs.titleNoiseFilter = /NOISE_NEVER_MATCH/;
    const strict = await searchBangumiData('葬送（真彩）', ['bangumi']);
    assert.deepStrictEqual(strict, [], '杂音过滤变更后不得复用旧查询缓存');
  });
});
