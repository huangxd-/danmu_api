import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as api from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import { getTMDBChineseTitle } from '../../utils/tmdb-util.js';
import { createTrace, finishTrace, runWithTrace, useAsyncLocalStorage } from '../../utils/pipeline-trace.js';
import { createTitleCleanupScenarios, createTitleCleanupCombinationScenarios, createTitleCleanupInteractionScenarios, createTitleCleanupStateScenarios, createTitleCleanupRunner, cleanupCandidate } from '../helpers/match-title-cleanup.js';

const baseline = JSON.parse(readFileSync(new URL('../fixtures/match-title-cleanup-baseline.json', import.meta.url), 'utf8'));

test('媒体库标题清理与旧键兼容（离线）', async suite => {
  const run = createTitleCleanupRunner(suite, api);
  const scenarios = createTitleCleanupScenarios();
  assert.equal(baseline.commit, '0d286794a13fee077e144d36196c27c0da0c3f7f');
  assert.equal(createHash('sha256').update(JSON.stringify(scenarios)).digest('hex'), baseline.inputsSha256);
  assert.equal(scenarios.length, 39);
  assert.deepEqual(scenarios.map(item => item.id), baseline.results.map(item => item.id));
  const changedMatchIds = new Set(['new-title-mapping', 'new-season-mapping', 'new-platform']);
  for (const [index, scenario] of scenarios.entries()) {
    await suite.test(`固定基准：${scenario.id}`, async () => {
      const before = baseline.results[index];
      const actual = await run(scenario);
      assert.equal(actual.status, 200);
      assert.equal(actual.body.isMatched, true);
      assert.equal(actual.body.matches[0].animeId, scenario.expectedId);
      assert.equal(actual.body.matches[0].episodeId, scenario.expectedId * 10 + scenario.expectedEpisode);
      assert.equal(actual.body.matches[0].isFavorite, scenario.expectedFavorite);
      if (before.body.isMatched && !changedMatchIds.has(scenario.id)) assert.deepEqual(actual.body, before.body);
      else assert.equal(scenario.preserve, false);
      assert.deepEqual(actual.calls.filter(call => call[0] === 'tmdb').map(call => call[1]), scenario.expectedTmdb);
      assert.deepEqual(actual.calls.filter(call => call[0] === 'source').map(call => call[1]), scenario.expectedSearch);
      assert.deepEqual(actual.calls.map(call => call[0]), before.calls.map(call => call[0]));
      if (scenario.preferences) {
        assert.equal(actual.selection.title, scenario.dirty);
        const previous = Globals.lastSelectMap.get(scenario.dirty);
        assert.ok(previous?.explicitBySeason?.['1']);
      }
      if (scenario.cache && !scenario.cache.expired) assert.ok(Globals.searchCache.has(scenario.cache.key));
      if (scenario.favorite) assert.ok(Globals.favoriteCache.has(scenario.favorite.key));
      if (scenario.expectedSearch.length) assert.ok(Globals.searchCache.has(`${scenario.expectedSearch[0]}_S1`));
    });
  }

  const combinations = createTitleCleanupCombinationScenarios();
  const oldCombinations = JSON.parse(readFileSync(new URL('../fixtures/match-title-cleanup-combinations.json', import.meta.url), 'utf8'));
  assert.equal(createHash('sha256').update(JSON.stringify(combinations)).digest('hex'), oldCombinations.inputsSha256);
  assert.equal(combinations.length, oldCombinations.results.length);
  for (const [index, scenario] of combinations.entries()) {
    await suite.test(`组合回归：${scenario.id}`, async () => {
      const before = oldCombinations.results[index];
      assert.equal(before.id, scenario.id);
      const actual = await run(scenario);
      assert.equal(actual.status, before.status);
      assert.deepEqual(actual.body, before.body);
      assert.equal(actual.body.matches[0].animeId, scenario.expectedId);
      assert.equal(actual.body.matches[0].episodeId, scenario.expectedId * 10 + scenario.expectedEpisode);
      assert.equal(actual.body.matches[0].isFavorite, scenario.expectedFavorite);
      assert.deepEqual(actual.calls.map(call => call[0]), before.calls.map(call => call[0]));
      assert.deepEqual(actual.calls.filter(call => call[0] === 'source').map(call => call[1]), scenario.expectedSearch);
      if (scenario.preferences || before.selection?.autoMatchMappingApplied) assert.deepEqual(actual.selection, before.selection);
    });
  }

  const interactions = createTitleCleanupInteractionScenarios();
  const oldInteractions = JSON.parse(readFileSync(new URL('../fixtures/match-title-cleanup-interactions.json', import.meta.url), 'utf8'));
  assert.equal(oldInteractions.commit, baseline.commit);
  assert.equal(createHash('sha256').update(JSON.stringify(interactions)).digest('hex'), oldInteractions.inputsSha256);
  assert.equal(interactions.length, 420);
  assert.equal(interactions.length, oldInteractions.results.length);
  const newlyEffectiveManualIds = new Set(['false/none/clean-explicit/none/true', 'true/none/clean-explicit/none/true']);
  for (const [index, scenario] of interactions.entries()) {
    await suite.test(`配置交叉回归：${scenario.id}`, async () => {
      const before = oldInteractions.results[index];
      assert.equal(before.id, scenario.id);
      assert.equal(before.body.isMatched, true);
      const actual = await run(scenario);
      assert.equal(actual.status, before.status);
      if (newlyEffectiveManualIds.has(scenario.id)) {
        assert.equal(before.body.matches[0].animeId, 936577);
        assert.equal(actual.body.isMatched, true);
        assert.equal(actual.body.matches[0].animeId, 936576);
        assert.equal(actual.body.matches[0].episodeId, 9365761);
        assert.equal(actual.selection.title, scenario.clean);
      } else assert.deepEqual(actual.body, before.body);
      assert.deepEqual(actual.calls.map(call => call[0]), before.calls.map(call => call[0]));
      assert.deepEqual(actual.calls.filter(call => call[0] === 'source').map(call => call[1]),
        before.calls.filter(call => call[0] === 'source').map(call => call[1] === scenario.dirty ? scenario.clean : call[1]));
      if (before.selection?.autoMatchMappingApplied) assert.deepEqual(actual.selection, before.selection);
    });
  }

  const stateScenarios = createTitleCleanupStateScenarios();
  const oldState = JSON.parse(readFileSync(new URL('../fixtures/match-title-cleanup-state.json', import.meta.url), 'utf8'));
  assert.equal(oldState.commit, baseline.commit);
  assert.equal(createHash('sha256').update(JSON.stringify(stateScenarios)).digest('hex'), oldState.inputsSha256);
  assert.equal(stateScenarios.length, oldState.results.length);
  for (const [index, scenario] of stateScenarios.entries()) {
    await suite.test(`历史上下文回归：${scenario.id}`, async () => {
      const before = oldState.results[index];
      assert.equal(before.id, scenario.id);
      const actual = await run(scenario);
      assert.equal(actual.status, before.status);
      assert.deepEqual(actual.body, before.body);
      assert.deepEqual(actual.calls.map(call => call[0]), before.calls.map(call => call[0]));
      if ((scenario.preferences?.length && scenario.env.REMEMBER_LAST_SELECT !== 'false') || before.selection?.autoMatchMappingApplied) {
        assert.deepEqual(actual.selection, before.selection);
      }
    });
  }

  await suite.test('不同年份连续请求保留各自结果、热缓存和普通搜索缓存', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    for (const mode of ['original', 'translated', 'mapped']) {
      const title = mode === 'translated' ? common.chinese : mode === 'mapped' ? 'Target A' : common.clean;
      for (const years of [[2019, 2020], [2020, 2019]]) {
        for (const [index, year] of [...years, ...years].entries()) {
          const anime = cleanupCandidate(title, year === 2019 ? 936576 : 936580, 'qq', year);
          const scenario = {
            ...common, fileName: `${common.clean} (${year}) - S01E01`, animes: [anime],
            translated: mode === 'translated' ? 'tolerant' : 'off',
            env: mode === 'mapped' ? { TITLE_MAPPING_TABLE: `${common.clean} (2019) -->Target A;${common.clean} (2020) -->Target A` } : {}
          };
          const actual = index === 0 ? await run(scenario) : await run.next(scenario);
          assert.equal(actual.body.matches[0]?.animeId, anime.animeId, `${mode}/${year}/${index}`);
          assert.equal(actual.body.matches[0]?.episodeId, anime.animeId * 10 + 1);
          assert.deepEqual(actual.calls.map(call => call[0]), [
            ...(mode === 'translated' ? ['tmdb'] : []), ...(index < 2 ? ['source', 'details'] : [])
          ]);
          assert.ok(Globals.searchCache.has(`${title}_S1`));
          for (const value of Globals.lastSelectMap.values()) {
            assert.equal(value.explicitBySeason, undefined);
            assert.equal(value.offsets, undefined);
          }
        }
      }
    }
  });

  await suite.test('按年份隔离缓存遵循过期与清空，仍可复用已有合格候选', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    const first = cleanupCandidate(common.clean);
    const second = cleanupCandidate(common.clean, 936580, 'qq', 2020);
    const firstRequest = { ...common, animes: [first, second] };
    const secondRequest = { fileName: 'Joy of Life (2020) - S01E01', animes: [second] };
    await run(firstRequest);
    const reused = await run.next(secondRequest);
    assert.equal(reused.body.matches[0]?.animeId, second.animeId);
    assert.equal(reused.calls.length, 0);
    for (const cached of Globals.searchCache.values()) cached.timestamp = 1;
    const expired = await run.next(secondRequest);
    assert.equal(expired.body.matches[0]?.animeId, second.animeId);
    assert.deepEqual(expired.calls.map(call => call[0]), ['source', 'details']);
    Globals.searchCache.clear();
    const cleared = await run.next(firstRequest);
    assert.equal(cleared.body.matches[0]?.animeId, first.animeId);
    assert.deepEqual(cleared.calls.map(call => call[0]), ['source', 'details']);
  });

  await suite.test('首播年份补偿热缓存不触发重复搜索', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    const anime = cleanupCandidate('Joy of Life 第三季', 936580, 'qq', 2024);
    const first = await run({ ...common, fileName: 'Joy of Life (2017) - S03E01', animes: [anime] });
    const next = await run.next({ fileName: 'Joy of Life (2017) - S03E02' });
    assert.equal(first.body.matches[0]?.episodeId, 9365801);
    assert.equal(next.body.matches[0]?.episodeId, 9365802);
    assert.equal(next.calls.length, 0);
  });

  await suite.test('不同首播年份的续季请求不复用另一年份请求生成的补偿缓存', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    for (const [index, year] of [2017, 2018, 2017, 2018].entries()) {
      const anime = cleanupCandidate('Joy of Life 第三季', year === 2017 ? 936580 : 936581, 'qq', year + 7);
      const scenario = { ...common, fileName: `Joy of Life (${year}) - S03E01`, animes: [anime] };
      const actual = index === 0 ? await run(scenario) : await run.next(scenario);
      assert.equal(actual.body.matches[0]?.animeId, anime.animeId);
      assert.deepEqual(actual.calls.map(call => call[0]), index < 2 ? ['source', 'details'] : []);
    }
  });

  await suite.test('旧通用缓存过期、缺集或错误年份不污染新请求', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    for (const cache of [
      { key: common.dirty, expired: true },
      { key: common.dirty, animes: [ { ...cleanupCandidate(common.clean, 936577), links: [] } ] },
      { key: 'Joy of Life (2020) -', animes: [cleanupCandidate(common.clean, 936577, 'qq', 2020)] }
    ]) {
      const actual = await run({ ...common, cache });
      assert.equal(actual.body.matches[0]?.animeId, 936576);
      assert.ok(actual.calls.some(call => call[0] === 'source'));
    }
  });

  await suite.test('处理后映射只继承实际输入的收藏标记', async () => {
    const common = scenarios.find(scenario => scenario.id === 'translation-disabled');
    const target = cleanupCandidate('Target A', 936578);
    const translated = await run({
      ...common, translated: 'tolerant', animes: [target],
      env: { AUTO_MATCH_MAPPING_TABLE: '庆余年 S01E01 -> Target A S01E02' },
      favorite: { key: `${common.dirty}_S1`, animes: [cleanupCandidate(common.clean)] }
    });
    assert.equal(translated.body.matches[0]?.episodeId, 9365782);
    assert.equal(translated.body.matches[0]?.isFavorite, undefined);
    const generic = await run({
      ...common, animes: [target], env: { AUTO_MATCH_MAPPING_TABLE: `${common.dirty} S01E01 -> Target A S01E02` },
      favorite: { key: common.dirty, animes: [cleanupCandidate(common.clean)] }
    });
    assert.equal(generic.body.matches[0]?.episodeId, 9365782);
    assert.equal(generic.body.matches[0]?.isFavorite, true);
  });

  await suite.test('只清理明确年份尾巴和独立分隔符，保留数字、标点及合法括号', async () => {
    Globals.init({ LOG_LEVEL: 'error', TITLE_TO_CHINESE: 'false' });
    for (const [fileName, title, year, changed] of [
      ['Joy of Life (2019) - S01E01', 'Joy of Life', 2019, true],
      ['Joy of Life（2019） - S01E01', 'Joy of Life', 2019, true],
      ['Joy of Life - S01E01', 'Joy of Life', undefined, true],
      ['Spider-Man (2019) - S01E01', 'Spider-Man', 2019, true],
      ['Dr. Stone (2019) - S01E01', 'Dr. Stone', 2019, true],
      ['The Office (US) (2005) - S01E01', 'The Office (US)', 2005, true],
      ['86 (2021) - S01E01', '86', 2021, true],
      ['测试剧(特别版) (2017) - S03E01', '测试剧(特别版)', 2017, true],
      ['测试剧(1984) (2017) - S03E01', '测试剧(1984) (2017)', 1984, true],
      ['测试剧(2017) (2017) - S03E01', '测试剧(2017) (2017)', 2017, true],
      ['Show- S01E01', 'Show-', undefined, false],
      ['Show (US) S01E01', 'Show (US)', undefined, false],
      ['Show (2019） S01E01', 'Show (2019）', 2019, false],
      ['Show (Special - Edition) - S01E01', 'Show (Special - Edition)', undefined, true],
      ['(2019) - S01E01', '(2019) -', 2019, false],
      ['Joy.of.Life.2019.S01E01', 'Joy of Life', 2019, false],
      ['Blood.River.2019.S01E01', 'Blood River', 2019, false]
    ]) {
      const parsed = await api.extractTitleSeasonEpisode(fileName);
      assert.equal(parsed.title, title, fileName);
      assert.equal(parsed.requestTitle, title, fileName);
      assert.equal(parsed.year, year, fileName);
      assert.equal(Boolean(parsed.legacyRequestTitle), changed, fileName);
      assert.equal(parsed.episode, 1);
    }
    const movie = await api.extractTitleSeasonEpisode('Show (2019).1080p.mkv');
    assert.equal(movie.title, 'Show (2019)');
    assert.equal(movie.season, null);
    assert.equal(movie.legacyRequestTitle, undefined);
  });

  await suite.test('原始查询的点号保留到TMDB，过滤规则仍在翻译之后执行', async () => {
    const common = scenarios[0];
    const dotted = await run({ ...common, fileName: 'Dr. Stone (2019) - S01E01', clean: 'Dr. Stone' });
    assert.equal(dotted.calls[0][1], 'Dr. Stone');
    const filtered = await run({ ...common, env: { TITLE_NOISE_FILTER: 'Life' } });
    assert.equal(filtered.calls[0][1], 'Joy of Life');
  });

  await suite.test('新旧规则的语言、来源、显式选择优先级和偏移均保留', async () => {
    const common = { ...scenarios[0], translated: 'off', animes: [cleanupCandidate('Target A', 936578), cleanupCandidate('Target B', 936579)] };
    const remote = await run({ ...common, remoteMappings: { [common.dirty]: 'Target A' }, env: { TITLE_MAPPING_TABLE: `${common.clean}->Target B` } });
    assert.equal(remote.calls[0][1], 'Target A');
    const local = await run({ ...common, remoteMappings: { [common.dirty]: 'Target B' }, env: { TITLE_MAPPING_TABLE: `${common.dirty}->Target A` } });
    assert.equal(local.calls[0][1], 'Target A');
    const translated = await run({ ...common, translated: 'tolerant', env: { TITLE_MAPPING_TABLE: `${common.clean}->Target B` } });
    assert.equal(translated.calls[1][1], 'Target B');
    const cleanManual = await run({ ...scenarios[0], translated: 'off', animes: [cleanupCandidate('Joy of Life'), cleanupCandidate('Joy of Life', 936577, 'qiyi')], preferences: [['Joy of Life', 936577, 'iqiyi', 1]] });
    assert.equal(cleanManual.body.matches[0].animeId, 936577);
    assert.equal(cleanManual.selection.title, 'Joy of Life');
    const manualTranslated = await run({ ...scenarios[0], animes: [cleanupCandidate('庆余年'), cleanupCandidate('庆余年', 936577, 'qiyi')], preferences: [[scenarios[0].dirty, 936577, 'iqiyi', 1]], env: { AUTO_MATCH_MAPPING_TABLE: 'Joy of Life S01E01 -> Target A S01E02' } });
    assert.equal(manualTranslated.body.matches[0].animeId, 936577);
    assert.equal(manualTranslated.calls[1][1], '庆余年');
    assert.equal(manualTranslated.selection.title, scenarios[0].dirty);
  });

  await suite.test('旧缓存精确复用且不污染干净键、映射目标和其他年份', async () => {
    const common = { ...scenarios[0], translated: 'off', animes: [cleanupCandidate('Joy of Life')] };
    const wrongYear = { key: 'Joy of Life (2020) -_S1', animes: [cleanupCandidate('Joy of Life', 936577, 'qiyi')] };
    const missed = await run({ ...common, favorite: wrongYear });
    assert.equal(missed.body.matches[0].animeId, 936576);
    assert.equal(missed.body.matches[0].isFavorite, undefined);
    assert.ok(missed.calls.some(call => call[0] === 'source'));
    const oldFavoriteFirst = await run({ ...common, cache: { key: 'Joy of Life_S1' }, favorite: { key: `${common.dirty}_S1`, animes: wrongYear.animes } });
    assert.equal(oldFavoriteFirst.body.matches[0].animeId, 936577);
    assert.equal(oldFavoriteFirst.body.matches[0].isFavorite, true);
    assert.equal(oldFavoriteFirst.calls.length, 0);
    const mapping = await run({ ...common, favorite: { key: `${common.dirty}_S1` }, env: { TITLE_MAPPING_TABLE: `${common.dirty}->Target A` }, animes: [cleanupCandidate('Target A', 936578)] });
    assert.equal(mapping.body.matches[0].animeId, 936578);
    assert.ok(mapping.calls.some(call => call[0] === 'source' && call[1] === 'Target A'));
    assert.equal(mapping.body.matches[0].isFavorite, undefined);
    const cleanFavorite = await run({ ...common, favorite: { key: 'Joy of Life_S1' }, cache: { key: `${common.dirty}_S1`, animes: wrongYear.animes } });
    assert.equal(cleanFavorite.body.matches[0].animeId, 936577);
    assert.equal(cleanFavorite.body.matches[0].isFavorite, undefined);
    assert.equal(cleanFavorite.calls.length, 0);
    const expiredOldCache = await run({ ...common, favorite: { key: 'Joy of Life_S1' }, cache: { key: `${common.dirty}_S1`, animes: wrongYear.animes, expired: true } });
    assert.equal(expiredOldCache.body.matches[0].animeId, 936576);
    assert.equal(expiredOldCache.body.matches[0].isFavorite, true);
    assert.equal(expiredOldCache.calls.length, 0);
    const shortOldCache = await run({
      ...common, fileName: 'Joy of Life (2019) - S01E03', favorite: { key: 'Joy of Life_S1' },
      cache: { key: `${common.dirty}_S1`, animes: wrongYear.animes.map(anime => ({ ...anime, links: anime.links.slice(0, 1) })) }
    });
    assert.equal(shortOldCache.body.matches[0].animeId, 936576);
    assert.equal(shortOldCache.body.matches[0].episodeId, 9365763);
    assert.equal(shortOldCache.body.matches[0].isFavorite, true);
    assert.equal(shortOldCache.calls.length, 0);
    const shortOldFavorite = await run({
      ...common, fileName: 'Joy of Life (2019) - S01E03', cache: { key: 'Joy of Life_S1' },
      favorite: { key: `${common.dirty}_S1`, animes: wrongYear.animes.map(anime => ({ ...anime, links: anime.links.slice(0, 1) })) }
    });
    assert.equal(shortOldFavorite.body.isMatched, false);
    assert.equal(shortOldFavorite.calls.length, 0);
    const wrongSeason = await run({ ...common, favorite: { key: `${common.dirty}_S2`, animes: wrongYear.animes } });
    assert.equal(wrongSeason.body.matches[0].animeId, 936576);
    assert.equal(wrongSeason.body.matches[0].isFavorite, undefined);
    assert.ok(wrongSeason.calls.some(call => call[0] === 'source'));
    const newTitleTarget = await run({ ...common, cache: { key: `${common.dirty}_S1` }, env: { TITLE_MAPPING_TABLE: `${common.clean}->Target A` }, animes: [cleanupCandidate('Target A', 936578)] });
    assert.equal(newTitleTarget.body.matches[0].animeId, 936578);
    assert.ok(newTitleTarget.calls.some(call => call[0] === 'source' && call[1] === 'Target A'));
  });

  await suite.test('普通搜索和公共TMDB翻译函数不继承文件名清理', async child => {
    const scenario = { ...scenarios[0], translated: 'off', animes: [cleanupCandidate('Joy of Life')] };
    await run(scenario);
    Globals.searchCache.clear();
    const sourceQueries = [];
    child.mock.method((await import('../../sources/tencent.js')).default.prototype, 'search', async keyword => {
      sourceQueries.push(keyword);
      return [];
    });
    const url = new URL('http://localhost/api/v2/search/anime');
    url.searchParams.set('keyword', scenario.dirty);
    await api.searchAnime(url);
    assert.deepEqual(sourceQueries, [scenario.dirty]);
    const tmdbQueries = [];
    child.mock.method(globalThis, 'fetch', async target => {
      const parsed = new URL(String(target));
      tmdbQueries.push([parsed.pathname, parsed.searchParams.get('query')]);
      return new Response(JSON.stringify({ results: [] }), { headers: { 'content-type': 'application/json' } });
    });
    assert.equal(await getTMDBChineseTitle(scenario.dirty, 1, 1), scenario.dirty);
    Globals.envs.titleToChinese = true;
    const movie = await api.extractTitleSeasonEpisode('Joy of Life (2019).1080p.mkv');
    assert.equal(movie.title, 'Joy of Life (2019)');
    assert.deepEqual(tmdbQueries, [['/3/search/tv', scenario.dirty], ['/3/search/movie', 'Joy of Life (2019)']]);
  });

  await suite.test('与续季首播年份兼容联动，翻译后仍执行严格补偿和安全过滤', async () => {
    const common = { ...scenarios[0], clean: 'Classroom of the Elite', chinese: '欢迎来到实力至上主义教室', translated: 'strict', fileName: 'Classroom of the Elite (2017) - S03E01' };
    const third = cleanupCandidate(`${common.chinese} 第三季`, 936580, 'qq', 2024);
    const matched = await run({ ...common, animes: [third] });
    assert.equal(matched.body.matches[0]?.animeId, third.animeId);
    assert.equal(matched.calls[0][1], common.clean);
    for (const animes of [
      [cleanupCandidate(`${common.chinese} 第二季`, 936581, 'qq', 2024)],
      [{ ...third, links: third.links.slice(1) }],
      [third, cleanupCandidate(`${common.chinese} 第三季`, 936581, 'qq', 2025)]
    ]) assert.equal((await run({ ...common, animes })).body.isMatched, false);
  });

  await suite.test('文件名追踪保留清理前后标题', async () => {
    useAsyncLocalStorage(AsyncLocalStorage);
    const trace = createTrace('POST', '/api/v2/match');
    await runWithTrace(trace, () => run(scenarios[0]));
    finishTrace(trace, false);
    const parsed = trace.steps.find(step => step.name === '匹配·文件名解析');
    assert.equal(parsed.outputs.legacyRequestTitle, 'Joy of Life (2019) -');
    assert.equal(parsed.outputs.requestTitle, 'Joy of Life');
    assert.equal(parsed.outputs.title, '庆余年');
    assert.equal(parsed.outputs.year, 2019);
    // 转换开关与结果在步骤输出中直接可见，不必从标题取值反推是否经过 TMDB
    assert.equal(parsed.outputs.titleToChinese, true);
    assert.equal(parsed.outputs.convertedTitle, '庆余年');
    const effect = (parsed.changes || []).find(change => change.config === 'TITLE_TO_CHINESE');
    // 查询词随处理前标题登记：与标题同走脱敏通道，非管理员视角不会从说明文字反推出标题
    assert.deepEqual(effect.before, { title: 'Joy of Life', queryTitle: 'Joy of Life' });
    assert.deepEqual(effect.after, { title: '庆余年' });
    assert.equal(effect.hit, true);
    assert.equal('summary' in effect, false);
    const config = trace.configs.titleToChinese;
    assert.equal(config.hit, true);
    assert.equal(config.effectStep, '匹配·文件名解析');
  });

  await suite.test('关闭外语标题转中文时不登记转换生效', async () => {
    useAsyncLocalStorage(AsyncLocalStorage);
    const trace = createTrace('POST', '/api/v2/match');
    await runWithTrace(trace, () => run({ ...scenarios[0], translated: 'off' }));
    finishTrace(trace, false);
    const parsed = trace.steps.find(step => step.name === '匹配·文件名解析');
    assert.equal(parsed.outputs.titleToChinese, undefined);
    assert.equal(parsed.outputs.convertedTitle, undefined);
    assert.equal((parsed.changes || []).some(change => change.config === 'TITLE_TO_CHINESE'), false);
  });
});
