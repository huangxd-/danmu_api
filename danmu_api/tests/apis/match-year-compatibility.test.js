import test from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { extractTitleSeasonEpisode, matchAnime } from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import AIClient from '../../utils/ai-util.js';
import { getLastSearch, setPreferForTitle } from '../../utils/cache-util.js';
import { addFavorite } from '../../utils/favorite-util.js';
import { createTrace, finishTrace, runWithTrace, useAsyncLocalStorage } from '../../utils/pipeline-trace.js';
import { createFavoriteAnime, favoriteSearchResult, resetFavoriteState } from '../helpers/favorites.js';
import { mockPublicDns } from '../helpers/context.js';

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

test('recovery preserves ordinary matches, priorities and request state', async suite => {
  const originalDirectory = process.cwd();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-recovery-'));
  await fs.mkdir(path.join(directory, '.cache'));
  process.chdir(directory);
  const { rezeroBangumiData } = await import('../helpers/context.js');
  await fs.writeFile(path.join(directory, '.cache/bangumi-data-cache.json'), JSON.stringify(rezeroBangumiData()));
  suite.after(async () => { process.chdir(originalDirectory); await fs.rm(directory, { recursive: true, force: true }); });
  const { Globals } = await import('../../configs/globals.js');
  const { matchAnime, getComment } = await import('../../apis/dandan-api.js');
  const { getSourceByKey } = await import('../../sources/registry.js');
  const { initBangumiData, clearBangumiDataCache } = await import('../../utils/bangumi-data-util.js');
  const { setPreferForTitle, getLastSearch, setSearchCache } = await import('../../utils/cache-util.js');
  const { addFavorite } = await import('../../utils/favorite-util.js');
  const { httpGet } = await import('../../utils/http-util.js');
  const { default: AIClient } = await import('../../utils/ai-util.js');
  const title = 'Re：从零开始的异世界生活';
  const source = getSourceByKey('tencent');
  let catalog = [];
  let provider;
  let searchPayload = [{}];
  let aiIndex = null;
  let commentState = new Map();
  let beforeComments;
  let calls;
  suite.mock.method(globalThis, 'fetch', async input => {
    calls.http++;
    if (String(input).includes('network-error')) throw new Error('network failure');
    return new Response('{}');
  });
  mockPublicDns(suite);
  suite.mock.method(source, 'search', async query => { calls.search.push(query); return searchPayload; });
  suite.mock.method(source, 'handleAnimes', async (_data, _query, animes, details, season) => {
    calls.details.push(season);
    for (const anime of provider ? provider(season) : catalog) {
      animes.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });
  suite.mock.method(AIClient.prototype, 'ask', async () => { calls.ai++; return JSON.stringify({ animeIndex: aiIndex }); });
  for (const key of ['tencent', 'youku', 'iqiyi']) {
    suite.mock.method(getSourceByKey(key), 'getComments', async url => {
      calls.comments.push(url);
      if (beforeComments) await beforeComments();
      const state = commentState.get(key) || 'available';
      try { await httpGet(`https://fixture.invalid/${state === 'failed' ? 'network-error' : 'comments'}`); } catch { return []; }
      return state === 'empty' ? [] : [{ p: '1,1,16777215,test', m: url }];
    });
  }
  suite.mock.method(getSourceByKey('other'), 'getComments', async () => []);
  const makeAnime = (name, season, start = 1, count = 24, sourceKey = 'tencent', id = 990031) => {
    const platforms = { tencent: ['qq', 'v.qq.com'], youku: ['youku', 'v.youku.com'], iqiyi: ['qiyi', 'www.iqiyi.com'] };
    const [platform, host] = platforms[sourceKey];
    const years = { 1: '2016-04-03', 2: '2020-07-08', 3: '2024-10-02', 4: '2026-04-08' };
    return { animeId: id, bangumiId: String(id), animeTitle: name, type: 'tvseries', source: sourceKey, startDate: years[season], episodeCount: count,
      links: Array.from({ length: count }, (_, index) => ({ id: id * 1000 + index, title: `【${platform}】 第${start + index}集`, url: `https://${host}/fixture/s${season}e${start + index}.html?id=${id}` })) };
  };
  const reset = async (env = {}) => {
    Globals.init({ LOG_LEVEL: 'error', USE_BANGUMI_DATA: 'true', TMDB_API_KEY: '', TITLE_TO_CHINESE: 'false', REMEMBER_LAST_SELECT: 'true', COMMENT_CACHE_MIN_COUNT: '0', PLATFORM_ORDER: '', TITLE_MAPPING_TABLE: '', AUTO_MATCH_MAPPING_TABLE: '', ...env });
    Globals.deployPlatform = 'node';
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.aiValid = false;
    Globals.animes = []; Globals.episodeIds = []; Globals.episodeNum = 10001;
    Globals.searchCache = new Map(); Globals.commentCache = new Map(); Globals.favoriteCache = new Map(); Globals.lastSelectMap = new Map();
    Globals.localCacheValid = false; Globals.redisValid = false; Globals.localRedisValid = false;
    provider = null; aiIndex = null; commentState = new Map(); beforeComments = null; searchPayload = [{}];
    calls = { search: [], details: [], comments: [], ai: 0, http: 0 };
    await initBangumiData('node', true);
  };
  const run = async (fileName, client = 'recovery-client') => {
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName }) });
    return (await matchAnime(new URL(request.url), request, client)).json();
  };

  await suite.test('300 deterministic direct-match cases retain responses and call counts with Bangumi Data enabled', async () => {
    for (let index = 0; index < 300; index++) {
      const season = index % 2 ? 4 : 1;
      const episode = index % 12 + 1;
      const name = season === 1 ? title : `${title} 第四季`;
      catalog = [makeAnime(name, season)];
      if (index % 3 === 0) catalog[0].links.forEach((link, ordinal) => { link.title = `【qq】剧情标题${String.fromCharCode(0x4e00 + ordinal)}`; });
      const env = { PLATFORM_ORDER: index % 5 === 0 ? 'qq' : '' };
      await reset({ ...env, USE_BANGUMI_DATA: 'false' });
      const baseline = await run(`${title} S${season}E${episode}`);
      const baselineCalls = structuredClone(calls);
      await reset(env);
      const actual = await run(`${title} S${season}E${episode}`);
      assert.deepEqual(actual, baseline, `case=${index}`);
      assert.deepEqual(calls, baselineCalls, `calls case=${index}`);
      assert.equal(actual.isMatched, true);
      assert.equal(calls.comments.length, 0);
    }
  });

  await suite.test('full-series direct numbering and AI successful selections are not probed', async () => {
    await reset(); catalog = [makeAnime(title, 1, 1, 90)];
    assert.match((await run(`${title} S1E84`)).matches[0].episodeTitle, /第84集/);
    assert.equal(calls.comments.length, 0);
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4)];
    Globals.aiValid = true; aiIndex = 0;
    assert.equal((await run(`${title} S4E18`)).isMatched, true);
    assert.equal(calls.ai, 1); assert.equal(calls.comments.length, 0);
  });

  await suite.test('real Re:Zero fixture maps S1E84 to S4E18 and ignores spinoffs', async () => {
    await reset();
    catalog = [
      makeAnime(`${title} 休息时间 第四季`, 4, 1, 24, 'tencent', 990041),
      makeAnime(`${title} 第四季 Part 2`, 4, 1, 24, 'tencent', 990042),
      makeAnime(`${title} 第四季`, 4)
    ];
    const result = await run(`${title} S1E84`);
    assert.equal(result.isMatched, true);
    assert.equal(result.matches[0].animeId, 990031);
    assert.match(result.matches[0].episodeTitle, /第18集/);
    const comments = await (await getComment(`/api/v2/comment/${result.matches[0].episodeId}`, 'json', false, 'recovery-client')).json();
    assert.equal(comments.comments.length, 1);
  });

  await suite.test('explicit mappings, title mappings, manual selections and favorites stay on the old path', async () => {
    catalog = [makeAnime(`${title} 第四季`, 4)];
    await reset({ AUTO_MATCH_MAPPING_TABLE: `${title} S1E84 -> ${title} S4E18` });
    assert.match((await run(`${title} S1E84`)).matches[0].episodeTitle, /第18集/);
    assert.equal(calls.comments.length, 0);
    await reset({ TITLE_MAPPING_TABLE: `别名->${title}` });
    assert.equal((await run('别名 S4E18')).isMatched, true);
    assert.equal(calls.comments.length, 0);
    await reset();
    setPreferForTitle(title, catalog[0].animeId, 'tencent', 1, '84:【qq】 第18集');
    await run(`${title} S1E84`);
    assert.equal(calls.comments.length, 0);
    await reset();
    addFavorite(`${title}_S1`, catalog.map(({ links, ...anime }) => anime), catalog);
    const before = JSON.stringify([...Globals.favoriteCache]);
    await run(`${title} S1E84`);
    // 收藏命中不触发目标季补搜；未直接匹配时允许对目标集做一次弹幕校验以纠正跨季集号
    assert.deepEqual(calls.search, []);
    assert.equal(calls.comments.length, 1);
    assert.match(calls.comments[0], /s4e18\.html/);
    assert.equal(JSON.stringify([...Globals.favoriteCache]), before);
  });

  await suite.test('empty first source follows platform priority rather than candidate order', async () => {
    await reset({ PLATFORM_ORDER: 'qq,qiyi,youku' });
    catalog = [makeAnime(`${title} 第四季`, 4), makeAnime(`${title} 第四季`, 4, 1, 24, 'youku', 990032), makeAnime(`${title} 第四季`, 4, 1, 24, 'iqiyi', 990033)];
    commentState.set('tencent', 'empty');
    const result = await run(`${title} S1E84`);
    assert.equal(result.matches[0].animeId, 990033);
    assert.equal(calls.comments.length, 2);
    assert.match(calls.comments[1], /iqiyi/);
    assert.equal(Globals.lastSelectMap.get(title)?.explicitBySeason, undefined);
    assert.equal(getLastSearch('recovery-client').season, 1);
    assert.equal(getLastSearch('recovery-client').episode, 84);
  });

  await suite.test('swallowed network failure is unknown, all confirmed-empty sources are unmatched', async () => {
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4)];
    commentState.set('tencent', 'failed');
    assert.match((await run(`${title} S1E84`)).matches[0].episodeTitle, /第18集/);
    await reset(); commentState.set('tencent', 'empty');
    assert.equal((await run(`${title} S1E84`)).isMatched, false);
  });

  await suite.test('season-scoped cumulative numbers recover without changing the original request', async () => {
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4, 67, 24)];
    const result = await run(`${title} S1E84`);
    assert.match(result.matches[0].episodeTitle, /第84集/);
    assert.equal(getLastSearch('recovery-client').episode, 84);
  });

  await suite.test('at most one additional target-season search and no cross-season cache write', async () => {
    await reset();
    provider = season => season === 4 ? [makeAnime(`${title} 第四季`, 4)] : [];
    const result = await run(`${title} S1E84`);
    assert.equal(result.isMatched, true);
    assert.deepEqual(calls.details, [1, 4]);
    assert.equal(Globals.searchCache.has(`${title}_S1`), false);
    assert.equal(Globals.searchCache.has(`${title}_S4`), true);
    const before = structuredClone(calls);
    assert.deepEqual(await run(`${title} S1E84`, 'repeat-client'), result);
    assert.deepEqual(calls, before);
    assert.equal(getLastSearch('repeat-client').season, 1);
    assert.equal(getLastSearch('repeat-client').episode, 84);
    assert.match((await run(`${title} S1E85`)).matches[0].episodeTitle, /第19集/);
    assert.deepEqual(calls.details, [1, 4, 1], 'the next episode reuses the verified target-season catalog');
    assert.equal(calls.comments.length, 2);
  });

  await suite.test('cross-season capacity sums only seasons up to the query season', async () => {
    // 同季存在指向更高季的条目时，第一季按自身 24 集顺延，目标集落在第二季第 2 集
    await reset({ USE_BANGUMI_DATA: 'false' });
    catalog = [
      makeAnime(title, 1, 1, 24, 'tencent', 990051),
      makeAnime(`${title} 第二季`, 2, 1, 24, 'tencent', 990052),
      makeAnime(`${title} 第三季`, 3, 1, 12, 'tencent', 990053)
    ];
    const result = await run(`${title} S1E26`);
    assert.equal(result.isMatched, true);
    assert.equal(result.matches[0].animeId, 990052);
    assert.match(result.matches[0].episodeTitle, /第2集/);
  });

  await suite.test('a single-episode movie entry does not occupy the TV season slot', async () => {
    // 同季同时存在单集剧场版与 TV 系列时，顺延按集数更多的 TV 系列计算
    await reset({ USE_BANGUMI_DATA: 'false' });
    catalog = [
      makeAnime(`${title} 剧场版(2025)`, 1, 1, 1, 'tencent', 990061),
      makeAnime(title, 1, 1, 24, 'tencent', 990062),
      makeAnime(`${title} 第二季`, 2, 1, 12, 'tencent', 990063)
    ];
    const result = await run(`${title} S1E26`);
    assert.equal(result.isMatched, true);
    assert.equal(result.matches[0].animeId, 990063);
    assert.match(result.matches[0].episodeTitle, /第2集/);
  });

  await suite.test('cross-season extension derives the target season only from related results', async () => {
    // 无关条目的高季号不影响顺延结果，且不为无关季额外拉取详情
    await reset({ USE_BANGUMI_DATA: 'false' });
    catalog = [
      makeAnime(title, 1, 1, 24, 'tencent', 990071),
      makeAnime(`${title} 第二季`, 2, 1, 12, 'tencent', 990072),
      makeAnime('无关作品 第五季', 1, 1, 12, 'tencent', 990073)
    ];
    const result = await run(`${title} S1E26`);
    assert.equal(result.isMatched, true);
    assert.equal(result.matches[0].animeId, 990072);
    assert.match(result.matches[0].episodeTitle, /第2集/);
    assert.ok(calls.details.length <= 2, `跨季不应因无关条目反复拉取详情，实际 ${JSON.stringify(calls.details)}`);
  });

  await suite.test('a zero-score platform hit does not block PLATFORM_ORDER progression', async () => {
    // 首个命中标题但集标签不属于偏好平台的番剧得分 0，应视作该平台无源并顺延到下一平台
    await reset({ USE_BANGUMI_DATA: 'false', PLATFORM_ORDER: 'qiyi' });
    catalog = [
      makeAnime(title, 1, 1, 12, 'tencent', 990081),
      makeAnime(title, 1, 1, 12, 'iqiyi', 990082)
    ];
    const result = await run(`${title} S1E01`);
    assert.equal(result.isMatched, true);
    assert.equal(result.matches[0].animeId, 990082, '偏好平台 qiyi 应命中 iqiyi 条目，而非先到先得的 tencent 条目');
  });

  await suite.test('cross-season spillover exposes each season capacity and the hit season', async () => {
    await reset({ USE_BANGUMI_DATA: 'false' });
    catalog = [
      makeAnime(title, 1, 1, 12, 'tencent', 990091),
      makeAnime(`${title} 第二季`, 2, 1, 12, 'tencent', 990092)
    ];
    // 该套用例的 run 不产出流水线追踪，这里单独建立追踪以断言顺延路径
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E14` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990092);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    // 第一季 12 集扣减后命中第二季，路径同时给出每季容量与命中季
    assert.equal(step.outputs.spilloverPath, 'S1=12 → S2（命中）');
  });

  await suite.test('cross-season spillover prefers the absolute episode number when a later season carries it', async () => {
    await reset({ USE_BANGUMI_DATA: 'false' });
    // 第二季条目自带绝对编号 14 起的集标题，请求的 S1E14 应先按绝对集号命中第 14 集，而非按相对排位取第 2 集
    catalog = [
      makeAnime(title, 1, 1, 12, 'tencent', 990091),
      makeAnime(`${title} 第二季`, 2, 14, 12, 'tencent', 990092)
    ];
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E14` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990092);
    assert.match(body.matches[0].episodeTitle, /第14集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    assert.equal(step.outputs.spilloverPath, 'S1=12 → S2（命中）');
  });

  await suite.test('cross-season spillover marks the hit season when a source lists fewer episodes than the TMDB standard', async () => {
    await reset();
    // TMDB 边界给出第一季 25 集；源上第一季只登记 15 集，请求 S01E20 超出源实际集数但仍落在第一季标准区间内
    catalog = [
      makeAnime(title, 1, 1, 15, 'tencent', 990093),
      makeAnime(`${title} 第四季`, 4, 1, 3, 'tencent', 990094)
    ];
    // 检索结果需携带后续季标题，才会触发按 TMDB 边界收敛的跨季扩展
    searchPayload = catalog.map(anime => ({ animeTitle: anime.animeTitle }));
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E20` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990093);
    // 源集数偏短时取该季最后一集，路径同样以命中季收尾
    assert.match(body.matches[0].episodeTitle, /第15集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    assert.equal(step.outputs.spilloverPath, 'S1（命中）');
  });

  await suite.test('cross-season spillover path is withheld once numbered recovery takes over', async () => {
    await reset();
    // 第四季实际只登记 3 集，请求的 S01E55 扣减后落在第四季第 5 集，该集不存在，顺延命中结果由编号纠正接管
    catalog = [
      makeAnime(title, 1, 1, 25, 'tencent', 990093),
      makeAnime(`${title} 第四季`, 4, 1, 3, 'tencent', 990094)
    ];
    // 检索结果需携带后续季标题，才会触发按 TMDB 边界收敛的跨季扩展
    searchPayload = catalog.map(anime => ({ animeTitle: anime.animeTitle }));
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E55` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'recovery');
    assert.equal(step.outputs.spilloverPath, undefined);
  });

  await suite.test('cross-season spillover advances by TMDB capacity when the target exceeds the current season', async () => {
    await reset();
    // TMDB 边界给出第一季 25 集、第二季 13 集；源上第一季只登记 15 集，请求的 S01E30 仍应按 25 集扣减后命中第二季第 5 集
    catalog = [
      makeAnime(title, 1, 1, 15, 'tencent', 990093),
      makeAnime(`${title} 第二季`, 2, 1, 13, 'tencent', 990095)
    ];
    // 检索结果需携带后续季标题，才会触发按 TMDB 边界收敛的跨季扩展
    searchPayload = catalog.map(anime => ({ animeTitle: anime.animeTitle }));
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E30` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990095);
    assert.match(body.matches[0].episodeTitle, /第5集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    // 路径按 TMDB 标准容量扣减，而非第二季实际登记的 13 集
    assert.equal(step.outputs.spilloverPath, 'S1=25 → S2（命中）');
  });

  await suite.test('cross-season spillover under a title platform preference reports the hit season', async () => {
    // 按剧优选命中时走偏好路径的季索引顺延，与非偏好路径一致地给出顺延路径
    await reset({ USE_BANGUMI_DATA: 'false', TITLE_PLATFORM_MAP: `${title}->qq`, PLATFORM_ORDER: 'qq' });
    catalog = [
      makeAnime(title, 1, 1, 12, 'tencent', 990071),
      makeAnime(`${title} 第二季`, 2, 1, 12, 'tencent', 990072)
    ];
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E14` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990072);
    assert.match(body.matches[0].episodeTitle, /第2集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    assert.equal(step.outputs.spilloverPath, 'S1=12 → S2（命中）');
  });

  await suite.test('cross-season spillover under a title platform preference advances by TMDB capacity', async () => {
    // 偏好路径同样按 TMDB 标准容量扣减：第一季 25 集、第二季 13 集，请求 S01E30 扣减后命中第二季第 5 集
    await reset({ TITLE_PLATFORM_MAP: `${title}->qq`, PLATFORM_ORDER: 'qq' });
    catalog = [
      makeAnime(title, 1, 1, 25, 'tencent', 990071),
      makeAnime(`${title} 第二季`, 2, 1, 13, 'tencent', 990072)
    ];
    // 检索结果需携带后续季标题，才会触发按 TMDB 边界收敛的跨季扩展
    searchPayload = catalog.map(anime => ({ animeTitle: anime.animeTitle }));
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E30` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990072);
    assert.match(body.matches[0].episodeTitle, /第5集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    assert.equal(step.outputs.spilloverPath, 'S1=25 → S2（命中）');
  });

  await suite.test('cross-season spillover keeps the recap edition out of the season capacity without TMDB boundaries', async () => {
    await reset({ USE_BANGUMI_DATA: 'false' });
    // 新编集版把全季重编为 44 集：缺季边界时仍应以正片 25 集作第一季容量，S01E84 才能落到第四季第18集
    catalog = [
      makeAnime(`${title} 新编集版`, 1, 1, 44, 'tencent', 990081),
      makeAnime(title, 1, 1, 25, 'tencent', 990082),
      makeAnime(`${title} 第二季`, 2, 1, 25, 'tencent', 990083),
      makeAnime(`${title} 第三季`, 3, 1, 16, 'tencent', 990084),
      makeAnime(`${title} 第四季`, 4, 1, 18, 'tencent', 990085)
    ];
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E84` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990085);
    assert.match(body.matches[0].episodeTitle, /第18集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    // 首季按正片 25 集扣减，而非新编集版的 44 集
    assert.equal(step.outputs.spilloverPath, 'S1=25 → S2=25 → S3=16 → S4（命中）');
  });

  await suite.test('cross-season expansion records the boundary converged target season', async () => {
    await reset();
    // 检索结果含第三季标题（maxSeason=3），请求的 S01E30 落在 TMDB 第二季边界内，扩展应只收敛到第二季并跳过第三季
    catalog = [
      makeAnime(title, 1, 1, 25, 'tencent', 990093),
      makeAnime(`${title} 第二季`, 2, 1, 13, 'tencent', 990095),
      makeAnime(`${title} 第三季`, 3, 1, 8, 'tencent', 990096)
    ];
    searchPayload = catalog.map(anime => ({ animeTitle: anime.animeTitle }));
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E30` }) });
    await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const expansion = trace.steps.find(item => item.name === '搜索·结果合并与跨季扩展');
    assert.equal(expansion.outputs.crossSeasonApplied, true);
    const effect = (expansion.changes || []).find(change => change.config === 'USE_BANGUMI_DATA');
    assert.equal(effect.label, 'Bangumi Data 季边界收敛');
    assert.equal(effect.hit, true);
    // 默认扩展区间为 S2~S3，按季边界收敛后只拉取目标季 S2
    assert.deepEqual(effect.before, { startSeason: 2, endSeason: 3 });
    assert.equal(effect.after.startSeason, 2);
    assert.equal(effect.after.endSeason, 2);
    assert.equal(effect.after.boundaryCount, 7);
  });

  await suite.test('cross-season spillover uses the boundaries derived for the favorite cache', async () => {
    await reset();
    // 收藏缓存含全季条目；第一季实际 15 集而 TMDB 标准 25 集，只有按边界扣减才能把 S01E30 落到第二季第5集
    catalog = [
      makeAnime(title, 1, 1, 15, 'tencent', 990093),
      makeAnime(`${title} 第二季`, 2, 1, 13, 'tencent', 990095)
    ];
    addFavorite(`${title}_S1`, catalog.map(({ links, ...anime }) => anime), catalog);
    const trace = createTrace('POST', '/api/v2/match');
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S1E30` }) });
    const response = await runWithTrace(trace, () => matchAnime(new URL(request.url), request, 'trail-client'));
    finishTrace(trace, false);
    const body = await response.json();
    assert.equal(body.isMatched, true);
    assert.equal(body.matches[0].animeId, 990095);
    assert.match(body.matches[0].episodeTitle, /第5集/);
    const step = trace.steps.find(item => item.name === '匹配·搜索与候选评分');
    assert.equal(step.outputs.matchOrigin, 'spillover');
    // 第一季按边界 25 集扣减后命中第二季
    assert.equal(step.outputs.spilloverPath, 'S1=25 → S2（命中）');
    // 收藏命中不触发目标季补搜
    assert.deepEqual(calls.search, []);
  });

  await suite.test('proven positional E17/E19 substitutions are rejected instead of restoring a wrong hit', async () => {
    for (const short of [true, false]) {
      catalog = [makeAnime(title, 1, 1, 25), makeAnime(`${title} 第二季`, 2, 1, short ? 17 : 25, 'tencent', 990032)];
      if (!short) catalog[1].links = catalog[1].links.filter(link => !link.title.includes('第18集'));
      await reset({ USE_BANGUMI_DATA: 'false' });
      await run(`${title} S1E43`);
      await reset();
      const corrected = await run(`${title} S1E43`);
      assert.equal(corrected.isMatched, false);
      assert.equal(calls.comments.length, 0);
    }
  });

  await suite.test('a wrong-season fallback is replaced only with a verified episode', async () => {
    catalog = [makeAnime(`${title} 第三季`, 3, 1, 24)];
    await reset({ USE_BANGUMI_DATA: 'false' });
    const old = await run(`${title} S4E18`);
    assert.match(old.matches[0].animeTitle, /第三季/);
    await reset();
    provider = () => calls.details.length === 1 ? catalog : [makeAnime(`${title} 第四季`, 4, 1, 24, 'iqiyi', 990033)];
    const corrected = await run(`${title} S4E18`);
    assert.match(corrected.matches[0].animeTitle, /第四季/);
    assert.match(corrected.matches[0].episodeTitle, /第18集/);
    assert.equal(calls.comments.length, 1);
    assert.deepEqual(calls.details, [4, 4]);
  });

  await suite.test('recovery uses the existing time offset and cache pipeline without applying offsets twice', async () => {
    await reset({ DANMU_OFFSET: `${title}/S04/E18:5` });
    catalog = [makeAnime(`${title} 第四季`, 4)];
    const result = await run(`${title} S1E84`);
    const response = await getComment(`/api/v2/comment/${result.matches[0].episodeId}`, 'json', false, 'recovery-client');
    assert.equal((await response.json()).comments[0].p.split(',')[0], '6.00');
    assert.equal(calls.comments.length, 1);
  });

  await suite.test('metadata ambiguity and version mismatch preserve existing fallback behavior', async () => {
    for (const fileName of ['没有季边界 S1E27', `${title}.2019.S1E84`]) {
      catalog = fileName.startsWith('没有') ? [makeAnime('没有季边界', 1, 1, 13), makeAnime('没有季边界 第二季', 2)] : [makeAnime(`${title} 第四季(2019)`, 4)];
      await reset({ USE_BANGUMI_DATA: 'false' }); const baseline = await run(fileName);
      await reset(); const actual = await run(fileName);
      assert.deepEqual(actual, baseline);
      assert.equal(calls.comments.length, 0);
    }
  });

  await suite.test('warm requests reuse successful probes and never write explicit preferences', async () => {
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4)];
    const first = await run(`${title} S1E84`);
    const before = structuredClone(calls);
    Globals.reInit(); Globals.envs.sourceOrderArr = ['tencent'];
    const second = await run(`${title} S1E84`);
    assert.deepEqual(second, first); assert.equal(calls.comments.length, 1);
    assert.deepEqual(calls, before, 'the second recovery must not search or probe again');
    const preference = JSON.stringify([...Globals.lastSelectMap]);
    await getComment(`/api/v2/comment/${first.matches[0].episodeId}`, 'json', false, 'recovery-client');
    assert.equal(JSON.stringify([...Globals.lastSelectMap]), preference);
    const ordinary = await run(`${title} S4E18`, 'ordinary-client');
    assert.equal(ordinary.isMatched, true); assert.equal(calls.comments.length, 1);
    assert.equal(getLastSearch('ordinary-client').season, 4);
    assert.equal(getLastSearch('recovery-client').season, 1);
  });

  await suite.test('default comment threshold may refetch and concurrent clients retain their contexts', async () => {
    await reset({ COMMENT_CACHE_MIN_COUNT: '100' }); catalog = [makeAnime(`${title} 第四季`, 4)];
    const first = await run(`${title} S1E84`, 'first');
    await getComment(`/api/v2/comment/${first.matches[0].episodeId}`, 'json', false, 'first');
    assert.equal(calls.comments.length, 2);
    setSearchCache(`${title}_S4`, catalog.map(({ links, ...anime }) => anime), new Map(catalog.map(anime => [String(anime.animeId), anime])));
    await Promise.all([run(`${title} S1E84`, 'first'), run(`${title} S4E18`, 'second')]);
    assert.equal(getLastSearch('first').episode, 84);
    assert.equal(getLastSearch('second').episode, 18);
    assert.equal(Globals.lastSelectMap.get(title)?.explicitBySeason, undefined);
  });

  await suite.test('search and comment cache invalidation prevent a stale recovery fast path', async () => {
    for (const mutation of [
      () => Globals.searchCache.clear(),
      () => { for (const entry of Globals.searchCache.values()) entry.timestamp = 0; },
      () => Globals.commentCache.clear(),
      () => { for (const entry of Globals.commentCache.values()) entry.timestamp = 0; },
      () => clearBangumiDataCache(false),
      () => { Globals.envs.danmuOffset = `${title}/S04/E18:5`; }
    ]) {
      await reset();
      provider = season => season === 4 ? [makeAnime(`${title} 第四季`, 4)] : [];
      const first = await run(`${title} S1E84`);
      const before = calls.search.length;
      mutation();
      assert.deepEqual(await run(`${title} S1E84`), first);
      assert.ok(calls.search.length > before, String(mutation));
    }
  });

  await suite.test('platform changes, explicit mappings and manual offsets override cached recovery', async () => {
    await reset({ PLATFORM_ORDER: 'qq,qiyi' });
    catalog = [makeAnime(`${title} 第四季`, 4), makeAnime(`${title} 第四季`, 4, 1, 24, 'iqiyi', 990033)];
    assert.equal((await run(`${title} S1E84`)).matches[0].animeId, 990031);
    Globals.envs.platformOrderArr = ['qiyi', 'qq', null];
    assert.equal((await run(`${title} S1E84`)).matches[0].animeId, 990033);
    assert.equal(calls.comments.length, 2);
    Globals.env = { ...Globals.env, AUTO_MATCH_MAPPING_TABLE: `${title} S1E84 -> ${title} S4E19` };
    Globals.reInit(); Globals.envs.sourceOrderArr = ['tencent'];
    assert.match((await run(`${title} S1E84`)).matches[0].episodeTitle, /第19集/);
    assert.equal(calls.comments.length, 2);
    setPreferForTitle(title, catalog[0].animeId, 'tencent', 1, '84:【qq】 第20集');
    assert.match((await run(`${title} S1E84`)).matches[0].episodeTitle, /第20集/);
    assert.equal(calls.comments.length, 2);
  });

  await suite.test('AI and favorite selections are not bypassed by a previous recovery', async () => {
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4)];
    await run(`${title} S1E84`);
    Globals.aiValid = true; aiIndex = 0;
    await run(`${title} S1E84`);
    assert.ok(calls.ai > 0);
    Globals.aiValid = false;
    catalog = [makeAnime(title, 1, 1, 90, 'iqiyi', 990033)];
    addFavorite(`${title}_S1`, catalog.map(({ links, ...anime }) => anime), catalog);
    const before = structuredClone(calls);
    const favorites = JSON.stringify([...Globals.favoriteCache]);
    const result = await run(`${title} S1E84`);
    assert.equal(result.matches[0].animeId, 990033);
    assert.match(result.matches[0].episodeTitle, /第84集/);
    assert.deepEqual(calls, before);
    assert.equal(JSON.stringify([...Globals.favoriteCache]), favorites);
  });

  await suite.test('network unknown and below-threshold comments do not suppress subsequent retries', async () => {
    for (const state of ['failed', 'available']) {
      await reset({ COMMENT_CACHE_MIN_COUNT: '100' });
      provider = season => season === 4 ? [makeAnime(`${title} 第四季`, 4)] : [];
      commentState.set('tencent', state);
      const first = await run(`${title} S1E84`);
      assert.equal(first.isMatched, true);
      const before = calls.search.length;
      assert.deepEqual(await run(`${title} S1E84`), first);
      assert.ok(calls.search.length > before);
      assert.equal(calls.comments.length, 2);
    }
  });

  await suite.test('a warm recovery cannot override a request for a different release year', async () => {
    await reset();
    provider = season => season === 4 ? [makeAnime(`${title} 第四季`, 4)] : [];
    assert.equal((await run(`${title}.2016.S1E84`)).isMatched, true);
    const before = calls.search.length;
    assert.equal((await run(`${title}.2019.S1E84`)).isMatched, false);
    assert.ok(calls.search.length > before);
    assert.equal(calls.comments.length, 1);
  });

  await suite.test('catalog refresh during a probe is not hidden by the completed recovery', async () => {
    await reset(); catalog = [makeAnime(`${title} 第四季`, 4)];
    let started;
    let release;
    const probing = new Promise(resolve => { started = resolve; });
    const pending = new Promise(resolve => { release = resolve; });
    beforeComments = () => { started(); return pending; };
    const first = run(`${title} S1E84`);
    await probing;
    const complete = makeAnime(title, 1, 1, 90, 'iqiyi', 990033);
    setSearchCache(`${title}_S1`, [complete], new Map([[String(complete.animeId), complete]]));
    release();
    assert.match((await first).matches[0].episodeTitle, /第18集/);
    const next = await run(`${title} S1E84`);
    assert.equal(next.matches[0].animeId, 990033);
    assert.match(next.matches[0].episodeTitle, /第84集/);
    assert.equal(calls.comments.length, 1);
  });
});
