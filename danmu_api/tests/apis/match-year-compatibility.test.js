import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { extractTitleSeasonEpisode, matchAnime } from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import AIClient from '../../utils/ai-util.js';
import { getLastSearch, setPreferForTitle } from '../../utils/cache-util.js';
import { addFavorite } from '../../utils/favorite-util.js';
import { createTrace, finishTrace, runWithTrace, useAsyncLocalStorage } from '../../utils/pipeline-trace.js';
import { createFavoriteAnime, favoriteSearchResult, resetFavoriteState } from '../helpers/favorites.js';

function candidate(title = '测试剧 第三季(2024)【TV】from tencent', id = 935750, labels = ['【qq】第1集', '【qq】第2集', '【qq】第3集']) {
  const anime = createFavoriteAnime(title, labels.length, id);
  anime.links.forEach((link, index) => { link.title = labels[index]; });
  return anime;
}

test('首播年份兼容仅在原匹配失败后严格补偿目标季集（离线）', async suite => {
  useAsyncLocalStorage(AsyncLocalStorage);
  let records;
  let searchCalls;
  let aiCalls;
  let aiIndex;
  let networkCalls;
  const previousPreferences = Globals.lastSelectMap;
  const previousAiValid = Globals.aiValid;
  const previousAiPrompt = Globals.aiMatchPrompt;
  suite.after(() => {
    Globals.lastSelectMap = previousPreferences;
    Globals.aiValid = previousAiValid;
    Globals.aiMatchPrompt = previousAiPrompt;
  });
  suite.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    throw new Error('不得发起外部网络请求');
  });
  suite.mock.method(TencentSource.prototype, 'search', async keyword => {
    searchCalls.push(keyword);
    return [{}];
  });
  suite.mock.method(TencentSource.prototype, 'handleAnimes', async (_source, title, results, details) => {
    for (const anime of typeof records === 'function' ? records(title) : records) {
      results.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });
  suite.mock.method(AIClient.prototype, 'ask', async () => {
    aiCalls++;
    return JSON.stringify({ animeIndex: aiIndex });
  });

  async function run({ fileName = '测试剧.2017.S03E01', animes = [candidate()], env = {}, ai = false, select = null, prepare = null } = {}) {
    resetFavoriteState({
      LOG_LEVEL: 'error', ANIME_TITLE_SIMPLIFIED: 'false', TITLE_TO_CHINESE: 'false', USE_BANGUMI_DATA: 'false',
      TMDB_API_KEY: '', TITLE_MAPPING_TABLE: '', TITLE_MAPPING_TABLE_URL: '', AUTO_MATCH_MAPPING_TABLE: '',
      AUTO_MATCH_MAPPING_TABLE_URL: '', TITLE_PLATFORM_MAP: '', PLATFORM_ORDER: '', REMEMBER_LAST_SELECT: 'true',
      ...env
    });
    Globals.lastSelectMap = new Map();
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.aiValid = ai;
    Globals.aiMatchPrompt = '离线匹配';
    records = animes;
    searchCalls = [];
    aiCalls = 0;
    networkCalls = 0;
    aiIndex = select;
    if (prepare) prepare();
    const manualPreferences = () => [...Globals.lastSelectMap].flatMap(([key, { animeIds, ...selection }]) =>
      Object.keys(selection).length ? [[key, selection]] : []);
    const preferences = structuredClone(manualPreferences());
    const previousSearch = getLastSearch('year-compatibility');
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'year-compatibility'));
    finishTrace(trace, false);
    assert.equal(response.status, 200);
    assert.equal(networkCalls, 0);
    assert.deepEqual(manualPreferences(), preferences, '自动补偿不得写入手动偏好');
    const body = await response.json();
    if (!body.isMatched) assert.deepEqual(getLastSearch('year-compatibility'), previousSearch);
    assert.deepEqual(Object.keys(body).sort(), ['errorCode', 'errorMessage', 'isMatched', 'matches', 'success']);
    return { body, trace, compatibility: trace.steps.find(step => step.name === '匹配·首播年份兼容') };
  }

  await suite.test('issue 原始英文文件名、中文及括号标题正确匹配，保留解析与搜索关键词', async () => {
    const issueName = 'Classroom of the Elite (2017) - S03E01 - 026 - The Strongest Principle [Bluray-1080p]-ADE.mkv';
    const anime = candidate('欢迎来到实力至上主义教室 第三季(2024)【TV】from tencent');
    anime.aliases = ['Classroom of the Elite'];
    for (const [fileName, target] of [
      [issueName, anime],
      ['欢迎来到实力至上主义教室（2017） - S03E01', anime],
      ['测试剧(特别版) (2017) - S03E01', candidate('测试剧(特别版) 第三季(2024)【TV】from tencent')],
      ['测试剧2020.2017.S03E01', candidate('测试剧2020 第三季(2024)【TV】from tencent')],
      ['86 (2017) - S03E01', candidate('86 第三季(2024)【TV】from tencent')],
      ['测试剧.2017.S03E01', candidate('测试剧Ⅲ(2024)【TV】from tencent')],
      ['测试剧.2017.S03E01', candidate('测试剧ⅲ(2024)【TV】from tencent')],
      ['Test Show.2017.S03E01', candidate('Test Show Season 3(2024)【TV】from tencent')],
      ['Test Show.2017.S03E01', candidate('Test Show 3rd Season(2024)【TV】from tencent')],
      ['测试剧.2017.S03E01', candidate('测试剧3(2024)【TV】from tencent')]
    ]) {
      const { body, trace, compatibility } = await run({ fileName, animes: [target] });
      assert.equal(body.matches[0]?.animeId, target.animeId, fileName);
      assert.equal(body.matches[0]?.episodeId, target.links[0].id);
      assert.equal(compatibility?.status, 'hit');
      assert.deepEqual(compatibility.outputs.candidateYears, [2024]);
      const parsed = await extractTitleSeasonEpisode(fileName);
      assert.equal(parsed.year, 2017);
      assert.equal(parsed.season, 3);
      assert.equal(parsed.episode, 1);
      assert.deepEqual(searchCalls, [parsed.title]);
      assert.equal(aiCalls, 0);
      assert.equal(getLastSearch('year-compatibility').title, parsed.title);
      assert.equal(getLastSearch('year-compatibility').episodeId, target.links[0].id);
      const scoring = trace.steps.find(step => step.name === '匹配·搜索与候选评分');
      assert.ok(scoring.table.rows.some(row => row.结果 !== '选中'));
      assert.ok(scoring.table.rows.some(row => row.结果 === '选中' && row.结果说明.includes('首播年份兼容')));
    }
  });

  await suite.test('严格年份已有命中不被较新候选抢占，与结果顺序及平台偏好无关', async () => {
    const sameYear = candidate('测试剧 第三季(2017)【TV】from tencent', 935751);
    const newer = candidate();
    newer.source = 'iqiyi';
    newer.links.forEach(link => { link.title = link.title.replace('qq', 'qiyi'); });
    for (const animes of [[newer, sameYear], [sameYear, newer]]) {
      const { body, compatibility } = await run({ animes, env: { PLATFORM_ORDER: 'qiyi' } });
      assert.equal(body.matches[0]?.animeId, sameYear.animeId);
      assert.equal(body.matches[0]?.episodeId, sameYear.links[0].id);
      assert.equal(compatibility, undefined);
    }
  });

  await suite.test('不同标题、季号、类型、年份与缺集均不能由补偿放行', async () => {
    const cases = [
      candidate('测试剧 第二季(2024)【TV】from tencent'),
      candidate('测试剧(2024)【TV】from tencent'),
      candidate('其他剧 第三季(2024)【TV】from tencent'),
      candidate('测试剧外传 第三季(2024)【TV】from tencent'),
      candidate('测试剧(特别版) 第三季(2024)【TV】from tencent'),
      { ...candidate('测试剧 第三季 剧场版(2024)【TV】from tencent'), aliases: ['测试剧'] },
      { ...candidate('测试剧 第三季 外传(2024)【TV】from tencent'), aliases: ['测试剧'] },
      { ...candidate('测试剧 第三季 Movie(2024)【TV】from tencent'), aliases: ['测试剧'] },
      { ...candidate(), type: 'movie', typeDescription: '剧场版' },
      candidate('测试剧 第三季(2016)【TV】from tencent'),
      candidate(undefined, 935750, ['【qq】S02E01', '【qq】S02E02']),
      candidate(undefined, 935750, ['【qq】第2集', '【qq】第3集']),
      candidate(undefined, 935750, ['【qq】序章', '【qq】开篇', '【qq】终章']),
      candidate(undefined, 935750, ['【qq】第1集预告', '【qq】第2集']),
      { ...candidate(), aliases: ['测试剧 第二季'] }
    ];
    for (const anime of cases) {
      const { body, compatibility } = await run({ animes: [anime], env: { EPISODE_TITLE_FILTER: '预告' } });
      assert.equal(body.isMatched, false, anime.animeTitle + JSON.stringify(anime.links));
      assert.equal(compatibility?.outputs.candidateCount, 0);
    }
    const { body } = await run({ fileName: 'Classroom of the Elite (2017) - S03E01', animes: [candidate('欢迎来到实力至上主义教室 第三季(2024)【TV】from tencent')] });
    assert.equal(body.isMatched, false);
    const movieTitle = await run({ fileName: '电影少女.2017.S03E01', animes: [candidate('电影少女 第三季(2024)【TV】from tencent')] });
    assert.equal(movieTitle.body.matches[0]?.animeId, 935750);
  });

  await suite.test('跨语言的类型标记和明确季号冲突不能被基础别名绕过', async () => {
    const titleVariants = [
      '示例剧 第三季 剧场版(2024)【TV】from tencent',
      '示例剧 第三季(2024)【剧场版】from tencent',
      '示例剧 第三季 外传(2024)【TV】from tencent',
      '示例剧 第三季 特别篇(2024)【TV】from tencent',
      '示例剧 第三季 OVA(2024)【TV】from tencent',
      '示例剧 第三季 OAD(2024)【TV】from tencent',
      '示例剧 第三季 Spin-off(2024)【TV】from tencent',
      '示例剧 第三季 第二季(2024)【TV】from tencent'
    ];
    for (const title of titleVariants) {
      const anime = { ...candidate(title), aliases: ['Example Show'] };
      const { body } = await run({ fileName: 'Example Show (2017) - S03E01', animes: [anime] });
      assert.equal(body.isMatched, false, title);
    }
    for (const alias of ['Example Season 2', 'Example 2nd Season', '別名 第二季']) {
      const { body } = await run({ animes: [{ ...candidate(), aliases: ['测试剧', alias] }] });
      assert.equal(body.isMatched, false, alias);
    }
    for (const type of ['OVA', 'OAD', '外传', '特别篇']) {
      const { body } = await run({ animes: [{ ...candidate(), type }] });
      assert.equal(body.isMatched, false, type);
    }
    const englishTitle = await run({ fileName: 'Movie Girl.2017.S03E01', animes: [candidate('Movie Girl Season 3(2024)【TV】from tencent')] });
    assert.equal(englishTitle.body.isMatched, true);
  });

  await suite.test('显式分集季号必须一致，不能因排列顺序串到另一季', async () => {
    for (const labels of [
      ['【qq】S02E01', '【qq】S03E01', '【qq】S03E02'],
      ['【qq】S03E01', '【qq】S02E01', '【qq】S03E02'],
      ['【qq】s02e01', '【qq】s03e01']
    ]) {
      const anime = candidate(undefined, 935750, labels);
      const { body } = await run({ animes: [anime] });
      const expectedIndex = labels.findIndex(label => /S03E01/i.test(label));
      assert.equal(body.matches[0]?.episodeId, anime.links[expectedIndex].id);
      assert.match(body.matches[0]?.episodeTitle, /S03E01/i);
    }
    const seasonWords = candidate(undefined, 935751, ['【qq】Season 2 Episode 1', '【qq】Season 3 Episode 1']);
    const { body } = await run({ animes: [seasonWords] });
    assert.equal(body.matches[0]?.episodeId, seasonWords.links[1].id);
    for (const labels of [
      ['【qq】第二季 第1集', '【qq】第三季 第1集'],
      ['【qq】第贰季 第1集', '【qq】第叁季 第1集'],
      ['【qq】2nd Season Episode 1', '【qq】3rd Season Episode 1'],
      ['【qq】Ⅱ EP01', '【qq】ⅲ EP01'],
      ['【qq】S03E01 S02', '【qq】S03E01'],
      ['【qq】Season 3 Season 2 Episode 1', '【qq】Season 3 Episode 1']
    ]) {
      const anime = candidate(undefined, 935751, labels);
      const matched = await run({ animes: [anime] });
      assert.equal(matched.body.matches[0]?.episodeId, anime.links[1].id, labels.join(','));
    }
    const onlyWrongSeason = await run({ animes: [candidate(undefined, 935751, ['【qq】第二季 第1集', '【qq】S03E01 S02'])] });
    assert.equal(onlyWrongSeason.body.isMatched, false);
  });

  await suite.test('普通别名数字与数字剧名不会制造虚假季号冲突', async () => {
    const numericAlias = candidate(undefined, 935750, undefined);
    numericAlias.aliases = ['Example', 'Example 2'];
    const first = await run({ animes: [numericAlias] });
    assert.equal(first.body.matches[0]?.episodeId, numericAlias.links[0].id);

    const english = candidate('示例剧 第三季(2024)【TV】from tencent', 935751);
    english.aliases = ['Example Show', 'Example Show 3rd Season'];
    const second = await run({ fileName: 'Example Show (2017) - S03E01', animes: [english] });
    assert.equal(second.body.matches[0]?.episodeId, english.links[0].id);

    const numbered = candidate('八六 第三季(2024)【TV】from tencent', 935752);
    numbered.aliases = ['86'];
    const third = await run({ fileName: '八六 (2017) - S03E01', animes: [numbered] });
    assert.equal(third.body.matches[0]?.episodeId, numbered.links[0].id);
    for (const alias of ['Class86', 'Glass3', 'Example 2', '86']) {
      const result = await run({ animes: [{ ...candidate(), aliases: [alias] }] });
      assert.equal(result.body.isMatched, true, alias);
    }
    const ordinalOnly = { ...candidate('示例剧 第三季(2024)【TV】from tencent'), aliases: ['Example Show 3rd Season'] };
    const ordinal = await run({ fileName: 'Example Show (2017) - S03E01', animes: [ordinalOnly] });
    assert.equal(ordinal.body.isMatched, true);
    const unrelatedNumber = await run({ fileName: 'Class.2017.S03E01', animes: [{ ...candidate(), aliases: ['Class86'] }] });
    assert.equal(unrelatedNumber.body.isMatched, false);
  });

  await suite.test('多年份歧义先于平台和手动优选，同年份多源可选择', async () => {
    const newer = candidate('测试剧 第三季(2025)【TV】from tencent', 935751);
    const { body, compatibility } = await run({
      animes: [candidate(), newer], env: { PLATFORM_ORDER: 'qq' },
      prepare: () => setPreferForTitle('测试剧', newer.animeId, newer.source, 3)
    });
    assert.equal(body.isMatched, false);
    assert.deepEqual(compatibility.outputs.candidateYears, [2024, 2025]);
    assert.match(compatibility.reason, /多个年份版本/);
    const missing = candidate('测试剧 第三季(2025)【TV】from tencent', 935751, ['【qq】第2集']);
    const valid = await run({ animes: [missing, candidate()] });
    assert.equal(valid.body.matches[0]?.animeId, 935750);
    const stopped = await run({ animes: [candidate(), newer, candidate('测试剧 第三季(2026)【TV】from tencent', 935752)] });
    assert.equal(stopped.body.isMatched, false);
    assert.equal(stopped.compatibility.outputs.partialScan, true);
    assert.equal(stopped.compatibility.outputs.candidateCount, 2);
    assert.deepEqual(stopped.compatibility.outputs.candidateYears, [2024, 2025]);
    assert.match(stopped.compatibility.reason, /停止扫描/);
    assert.equal(valid.compatibility.outputs.partialScan, false);
  });

  await suite.test('重复平台不虚增单集评分，保留声明集数和本地源规则', async () => {
    const single = candidate(undefined, 935751, ['【qq】第1集', '【qiyi】第1集', '【qq】第1集']);
    const multiple = candidate(undefined, 935752, ['【qq】第1集', '【qq】第2集']);
    for (const declaredCount of [0, 1]) {
      const { body } = await run({ animes: [{ ...single, episodeCount: declaredCount }, multiple] });
      assert.equal(body.matches[0]?.animeId, multiple.animeId);
    }
    const declared = await run({ animes: [{ ...single, episodeCount: 12 }, multiple] });
    assert.equal(declared.body.matches[0]?.animeId, single.animeId);
    const local = await run({ animes: [{ ...single, source: 'local', episodeCount: 1 }, multiple] });
    assert.equal(local.body.matches[0]?.animeId, single.animeId);
  });

  await suite.test('复用原分组语义：综艺上中下不冒充整集，无集号不按位置补齐', async () => {
    for (const labels of [
      ['【qq】第1期上', '【qq】第1期下', '【qq】第2期上'],
      ['【qq】第1期（上）', '【qq】第1期（下）'],
      ['【qq】开篇', '【qq】续篇', '【qq】第2集'],
      ['【qq】Season 3 开篇', '【qq】Season 3 续篇']
    ]) {
      const { body } = await run({ animes: [candidate(undefined, 935751, labels)], env: { EPISODE_TITLE_FILTER: '^$' } });
      assert.equal(body.isMatched, false, labels.join(','));
    }
    const wholeIssue = candidate(undefined, 935751, ['【qq】第1期', '【qiyi】第1期', '【qq】第2期']);
    const matched = await run({ animes: [wholeIssue], fileName: '测试剧.2017.S03E01 @qiyi', env: { EPISODE_TITLE_FILTER: '^$' } });
    assert.equal(matched.body.matches[0]?.episodeId, wholeIssue.links[1].id);
  });

  await suite.test('同年候选保持请求、按剧、全局平台及手动优选顺序，缺集不猜位置', async () => {
    const qq = candidate();
    const qiyi = candidate('测试剧 第三季(2024)【TV】from iqiyi', 935751, ['【qiyi】第1集', '【qiyi】第2集']);
    qiyi.source = 'iqiyi';
    for (const [env, suffix, expected] of [
      [{}, '', qq],
      [{ PLATFORM_ORDER: 'qiyi' }, '', qiyi],
      [{ PLATFORM_ORDER: 'qiyi', TITLE_PLATFORM_MAP: '测试剧->qq' }, '', qq],
      [{ PLATFORM_ORDER: 'qq', TITLE_PLATFORM_MAP: '测试剧->qq' }, ' @qiyi', qiyi],
      [{ PLATFORM_ORDER: 'imgo' }, '', qq]
    ]) {
      const { body } = await run({ fileName: `测试剧.2017.S03E01${suffix}`, animes: [qq, qiyi], env });
      assert.equal(body.matches[0]?.animeId, expected.animeId);
    }
    const preferred = await run({ animes: [qq, qiyi], prepare: () => setPreferForTitle('测试剧', qiyi.animeId, qiyi.source, 3) });
    assert.equal(preferred.body.matches[0]?.animeId, qiyi.animeId);
    const manualOverridesPlatform = await run({ animes: [qq, qiyi], env: { PLATFORM_ORDER: 'qq' }, prepare: () => setPreferForTitle('测试剧', qiyi.animeId, qiyi.source, 3) });
    assert.equal(manualOverridesPlatform.body.matches[0]?.animeId, qiyi.animeId);
    const aggregated = candidate('测试剧 第三季(2024)【TV】from 360', 935752, ['【imgo】第1集', '【qq】第1集', '【imgo】第3集', '【qq】第2集']);
    aggregated.source = '360';
    const selectedPlatform = await run({ fileName: '测试剧.2017.S03E01 @qq', animes: [aggregated] });
    assert.equal(selectedPlatform.body.matches[0]?.episodeId, aggregated.links[1].id);
    const missingPlatform = await run({ fileName: '测试剧.2017.S03E02 @imgo', animes: [aggregated] });
    assert.equal(missingPlatform.body.matches[0]?.episodeId, aggregated.links[3].id);
  });

  await suite.test('补偿按整剧与按剧规则保持合并源的平台评分', async () => {
    const partial = candidate('测试剧 第三季(2024)【TV】from dandan&bilibili', 935751, ['【dandan&bilibili】第1集', '【dandan】第2集']);
    partial.source = 'dandan';
    const full = candidate('测试剧 第三季(2024)【TV】from dandan&bilibili', 935752, ['【dandan&bilibili】第1集', '【dandan&bilibili】第2集']);
    full.source = 'dandan';
    for (const [env, expected] of [
      [{ PLATFORM_ORDER: 'dandan&bilibili1' }, partial],
      [{ TITLE_PLATFORM_MAP: '测试剧->dandan&bilibili1' }, full]
    ]) {
      const { body } = await run({ fileName: '测试剧.2017.S03E02', animes: [partial, full], env });
      assert.equal(body.matches[0]?.animeId, expected.animeId);
      assert.equal(body.matches[0]?.episodeId, expected.links[1].id);
    }
  });

  await suite.test('第一季、电影模式、无年份、候选无年份及旧 fallback 命中保持不变', async () => {
    for (const fileName of ['测试剧.2017.S01E01', '测试剧.2017.1080p.mkv']) {
      const { body, compatibility } = await run({ fileName, animes: [candidate('测试剧(2024)【TV】from tencent')] });
      assert.equal(body.isMatched, false);
      assert.equal(compatibility, undefined);
    }
    for (const [fileName, anime] of [
      ['测试剧.S03E01', candidate()],
      ['测试剧.2017.S03E01', candidate('测试剧 第三季【TV】from tencent')],
      ['测试剧.2017.S03E01', candidate('其他剧 第二季(2017)【TV】from tencent')]
    ]) {
      const { body, compatibility } = await run({ fileName, animes: [anime] });
      assert.equal(body.matches[0]?.animeId, anime.animeId);
      assert.equal(compatibility, undefined);
    }
  });

  await suite.test('AI 命中保持不变，AI 未命中只调用一次后进入补偿', async () => {
    const aiMatch = await run({ animes: [candidate('其他剧 第二季(2024)【TV】from tencent')], ai: true, select: 0 });
    assert.equal(aiMatch.body.isMatched, true);
    assert.equal(aiMatch.compatibility, undefined);
    assert.equal(aiCalls, 1);
    const aiMiss = await run({ ai: true });
    assert.equal(aiMiss.body.isMatched, true);
    assert.equal(aiMiss.compatibility.status, 'hit');
    assert.equal(aiCalls, 1);
    assert.deepEqual(searchCalls, ['测试剧']);
  });

  await suite.test('当前季手动偏移禁止补偿，其他季偏移不影响', async () => {
    const blocked = await run({ prepare: () => setPreferForTitle('测试剧', 935750, 'tencent', 3, '1:第1集') });
    assert.equal(blocked.body.isMatched, false);
    assert.equal(blocked.compatibility, undefined);
    const allowed = await run({ prepare: () => setPreferForTitle('测试剧', 935750, 'tencent', 2, '1:第1集') });
    assert.equal(allowed.body.isMatched, true);
    assert.equal(allowed.compatibility.status, 'hit');
  });

  await suite.test('不扩展跨季顺延，原有同年顺延保持不变', async () => {
    for (const year of [2017, 2024]) {
      const second = candidate(`测试剧 第二季(${year})【TV】from tencent`, 935751);
      const third = candidate(`测试剧 第三季(${year})【TV】from tencent`, 935752);
      const { body, compatibility } = await run({ fileName: '测试剧.2017.S02E04', animes: [second, third] });
      assert.equal(body.isMatched, year === 2017);
      if (year === 2017) {
        assert.equal(body.matches[0]?.animeId, third.animeId);
        assert.equal(body.matches[0]?.episodeId, third.links[0].id);
        assert.equal(compatibility, undefined);
      } else assert.equal(compatibility.outputs.candidateCount, 0);
    }
  });

  await suite.test('显式映射目标不启用补偿，目标失败后原始请求可补偿', async () => {
    const target = candidate('目标剧 第三季(2024)【TV】from tencent', 935751);
    const original = candidate();
    const env = { AUTO_MATCH_MAPPING_TABLE: '测试剧 S03E01 -> 目标剧(2017) S03E01' };
    const matched = await run({ animes: [target], env });
    assert.equal(matched.body.matches[0]?.animeId, target.animeId);
    assert.equal(matched.compatibility, undefined);
    assert.equal(getLastSearch('year-compatibility').autoMatchMappingApplied, true);
    const fallback = await run({ animes: title => title.includes('目标剧') ? [] : [original], env });
    assert.equal(fallback.body.matches[0]?.animeId, original.animeId);
    assert.equal(fallback.compatibility.status, 'hit');
    assert.equal(getLastSearch('year-compatibility').autoMatchMappingApplied, undefined);
  });

  await suite.test('收藏缓存命中后补偿沿用收藏标记与最近搜索，不增加搜索', async () => {
    const anime = candidate();
    const { body, compatibility } = await run({ prepare: () => addFavorite('测试剧_S3', [favoriteSearchResult(anime)], [anime]) });
    assert.equal(body.matches[0]?.isFavorite, true);
    assert.equal(body.matches[0]?.shift, 0);
    assert.equal(compatibility.status, 'hit');
    assert.equal(getLastSearch('year-compatibility').episodeId, anime.links[0].id);
    assert.deepEqual(searchCalls, []);
    assert.equal(aiCalls, 0);
  });
});
