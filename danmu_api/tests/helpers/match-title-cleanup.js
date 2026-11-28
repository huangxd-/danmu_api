import { Globals } from '../../configs/globals.js';
import { Envs } from '../../configs/envs.js';
import TencentSource from '../../sources/tencent.js';
import AIClient from '../../utils/ai-util.js';
import { addFavorite } from '../../utils/favorite-util.js';
import { getLastSearch, setSearchCache, setPreferForTitle } from '../../utils/cache-util.js';
import { createFavoriteAnime, favoriteSearchResult, resetFavoriteState } from './favorites.js';

export function cleanupCandidate(title, id = 936576, platform = 'qq', year = 2019) {
  const anime = createFavoriteAnime(`${title}(${year})【TV】from ${platform === 'qq' ? 'tencent' : 'iqiyi'}`, 3, id);
  anime.source = platform === 'qq' ? 'tencent' : 'iqiyi';
  anime.links.forEach(link => { link.title = link.title.replace('qq', platform); });
  return anime;
}

export function createTitleCleanupScenarios() {
  const dirty = 'Joy of Life (2019) -';
  const clean = 'Joy of Life';
  const chinese = '庆余年';
  const common = {
    fileName: `${dirty} S01E01 - Episode 1 [WEBDL-2160p][AAC 2.0][HDR10][HEVC]-DBTV`,
    clean, chinese, dirty, translated: 'tolerant', sourceMode: 'all',
    animes: [cleanupCandidate(chinese)], env: {}, preserve: true,
    expectedId: 936576, expectedEpisode: 1, expectedTmdb: [clean], expectedSearch: [chinese]
  };
  const scenario = (id, overrides = {}) => ({ ...structuredClone(common), id, ...overrides });
  const untranslated = { translated: 'off', animes: [cleanupCandidate(clean)], expectedTmdb: [], expectedSearch: [clean] };
  const originals = [cleanupCandidate(clean), cleanupCandidate(clean, 936577, 'qiyi')];
  const targets = [cleanupCandidate('Target A', 936578), cleanupCandidate('Target B', 936579)];
  const scenarios = [
    scenario('original-tolerated'),
    scenario('original-strict-tmdb', { translated: 'strict', sourceMode: 'clean', preserve: false }),
    scenario('fullwidth', { fileName: 'Joy of Life（2019） - S01E01', dirty: 'Joy of Life（2019） -' }),
    scenario('no-year-separator', { fileName: 'Joy of Life - S01E01', dirty: 'Joy of Life -' }),
    scenario('attached-year', { fileName: 'Joy of Life(2019) S01E01', dirty: 'Joy of Life(2019)' }),
    scenario('year-without-separator', { fileName: 'Joy of Life (2019) S01E01', dirty: 'Joy of Life (2019)' }),
    scenario('dot-format', { fileName: 'Joy.of.Life.2019.S01E01', dirty: clean }),
    scenario('no-noise', { fileName: 'Joy of Life S01E01', dirty: clean }),
    scenario('translation-disabled', untranslated),
    scenario('translation-empty', { ...untranslated, translated: 'empty', expectedTmdb: [clean] }),
    scenario('translation-failure', { ...untranslated, translated: 'error', expectedTmdb: [clean] }),
    scenario('noise-filter-after-translation', { env: { TITLE_NOISE_FILTER: String.raw`[\s.]*[（(](?:19|20)\d{2}[)）][\s.\-]*$` } }),
    scenario('chinese-filename', { fileName: '庆余年 (2019) - S01E01', dirty: '庆余年 (2019) -', clean: chinese, expectedTmdb: [] }),
    scenario('old-title-mapping', { ...untranslated, animes: targets, env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` }, expectedId: 936578, expectedSearch: ['Target A'] }),
    scenario('new-title-mapping', { ...untranslated, animes: targets, env: { TITLE_MAPPING_TABLE: `${clean}->Target B` }, preserve: false, expectedId: 936579, expectedSearch: ['Target B'] }),
    scenario('conflicting-title-mapping', { ...untranslated, animes: targets, env: { TITLE_MAPPING_TABLE: `${dirty}->Target A;${clean}->Target B` }, expectedId: 936578, expectedSearch: ['Target A'] }),
    scenario('old-title-mapping-translated', { animes: targets, env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` }, preserve: false, expectedId: 936578, expectedSearch: ['Target A'] }),
    scenario('old-season-mapping', { ...untranslated, animes: targets, env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` }, expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A'] }),
    scenario('new-season-mapping', { ...untranslated, animes: targets, env: { AUTO_MATCH_MAPPING_TABLE: `${clean} S01E01 -> Target B S01E02` }, preserve: false, expectedId: 936579, expectedEpisode: 2, expectedSearch: ['Target B'] }),
    scenario('conflicting-season-mapping', { ...untranslated, animes: targets, env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02;${clean} S01E01 -> Target B S01E03` }, expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A'] }),
    scenario('old-platform', { ...untranslated, animes: originals, env: { TITLE_PLATFORM_MAP: `${dirty}->qiyi` }, preserve: false, expectedId: 936577 }),
    scenario('new-platform', { ...untranslated, animes: originals, env: { TITLE_PLATFORM_MAP: `${clean}->qiyi` }, preserve: false, expectedId: 936577 }),
    scenario('conflicting-platform-translated', { animes: [cleanupCandidate(chinese), cleanupCandidate(chinese, 936577, 'qiyi')], env: { TITLE_PLATFORM_MAP: `${dirty}->qiyi;${clean}->qq` }, expectedId: 936577 }),
    scenario('request-platform-first', { fileName: `${dirty} S01E01 @qq`, animes: [cleanupCandidate(chinese), cleanupCandidate(chinese, 936577, 'qiyi')], env: { TITLE_PLATFORM_MAP: `${dirty}->qiyi;${clean}->qiyi` } }),
    scenario('translated-rule-not-inherited', { animes: [cleanupCandidate(chinese), cleanupCandidate(chinese, 936577, 'qiyi')], env: { TITLE_PLATFORM_MAP: `${chinese}->qiyi` } }),
    scenario('old-manual', { ...untranslated, animes: originals, preferences: [[dirty, 936577, 'iqiyi', 1]], expectedId: 936577, preserve: false }),
    scenario('conflicting-manual', { ...untranslated, animes: originals, preferences: [[dirty, 936577, 'iqiyi', 1], [clean, 936576, 'tencent', 1]], expectedId: 936577, preserve: false }),
    scenario('manual-offset', { ...untranslated, animes: originals, preferences: [[dirty, 936576, 'tencent', 1, '1:【qq】 第2集']], expectedEpisode: 2 }),
    scenario('manual-before-mapping', { ...untranslated, animes: originals, preferences: [[dirty, 936576, 'tencent', 1]], env: { AUTO_MATCH_MAPPING_TABLE: `${clean} S01E01 -> Target B S01E02` } }),
    scenario('old-cache', { ...untranslated, cache: { key: `${dirty}_S1` }, expectedSearch: [] }),
    scenario('old-favorite', { ...untranslated, favorite: { key: `${dirty}_S1` }, expectedSearch: [], expectedFavorite: true }),
    scenario('expired-old-cache', { ...untranslated, cache: { key: `${dirty}_S1`, expired: true } }),
    scenario('other-season-cache', { ...untranslated, cache: { key: `${dirty}_S2` } }),
    scenario('other-year-cache', { ...untranslated, cache: { key: 'Joy of Life (2020) -_S1' } }),
    scenario('mapping-does-not-use-original-cache', { ...untranslated, cache: { key: `${dirty}_S1`, animes: originals }, animes: targets, env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` }, expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A'] })
  ];
  for (const [id, name] of [['hyphen-title', 'Spider-Man'], ['dotted-title', 'Dr. Stone'], ['numeric-title', '86'], ['parenthesized-title', 'The Office (US)']]) {
    scenarios.push(scenario(id, { fileName: `${name} (2019) - S01E01`, clean: name, dirty: `${name} (2019) -`, translated: 'off', animes: [cleanupCandidate(name)], expectedTmdb: [], expectedSearch: [name] }));
  }
  return scenarios;
}

export function createTitleCleanupCombinationScenarios() {
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const { dirty, clean } = common;
  const original = cleanupCandidate(clean);
  const originalPreferred = cleanupCandidate(clean, 936577, 'qiyi');
  const target = cleanupCandidate('Target A', 936578);
  const otherTarget = cleanupCandidate('Target A', 936579, 'qiyi');
  const noise = { TITLE_NOISE_FILTER: String.raw`\s*\(高清\)` };
  const scenario = (id, overrides) => ({ ...structuredClone(common), id, ...overrides });
  return [
    scenario('filtered-old-season-rule', {
      fileName: 'Joy of Life (高清) (2019) - S01E01',
      env: { ...noise, AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02;${clean} S01E01 -> Target A S01E03` },
      animes: [otherTarget, target], expectedId: 936579, expectedEpisode: 2, expectedSearch: ['Target A']
    }),
    scenario('simplified-old-season-rule', {
      fileName: '慶餘年 (2019) - S01E01',
      env: { ANIME_TITLE_SIMPLIFIED: 'true', AUTO_MATCH_MAPPING_TABLE: '庆余年 (2019) - S01E01 -> Target A S01E02' },
      animes: [target], expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A']
    }),
    scenario('mapped-target-preference-before-original-default', {
      env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` },
      preferences: [['Target A', 936578, 'tencent', 1], [dirty, 936579, 'iqiyi', null]],
      animes: [otherTarget, target], expectedId: 936578, expectedSearch: ['Target A']
    }),
    scenario('mapped-target-offset-before-original-default', {
      env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` },
      preferences: [['Target A', 936578, 'tencent', 1, '1:【qq】 第2集'], [dirty, 936579, 'iqiyi', null]],
      animes: [otherTarget, target], expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A']
    }),
    scenario('unpreferred-mapping-does-not-inherit-original-default', {
      env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` }, preferences: [[dirty, 936579, 'iqiyi', null]],
      animes: [target, otherTarget], expectedId: 936578, expectedSearch: ['Target A']
    }),
    scenario('mapped-original-favorite-mark', {
      env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` },
      favorite: { key: `${dirty}_S1`, animes: [original] },
      animes: [target], expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A'], expectedFavorite: true
    }),
    scenario('filtered-mapped-original-favorite-mark', {
      fileName: 'Joy of Life (高清) (2019) - S01E01',
      env: { ...noise, AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` },
      favorite: { key: `${dirty}_S1`, animes: [original] },
      animes: [target], expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A'], expectedFavorite: true
    }),
    scenario('old-favorite-before-clean-search-cache', {
      favorite: { key: `${dirty}_S1`, animes: [originalPreferred] }, cache: { key: `${clean}_S1`, animes: [original] },
      expectedId: 936577, expectedSearch: [], expectedFavorite: true
    }),
    scenario('filtered-old-favorite-before-clean-search-cache', {
      fileName: 'Joy of Life (高清) (2019) - S01E01', env: noise,
      favorite: { key: `${dirty}_S1`, animes: [originalPreferred] }, cache: { key: `${clean}_S1`, animes: [original] },
      expectedId: 936577, expectedSearch: [], expectedFavorite: true
    }),
    scenario('filtered-old-normal-cache', {
      fileName: 'Joy of Life (高清) (2019) - S01E01', env: noise,
      cache: { key: `${dirty}_S1`, animes: [originalPreferred] }, expectedId: 936577, expectedSearch: []
    }),
    scenario('old-default-before-clean-season-preference', {
      preferences: [[dirty, 936577, 'iqiyi', null], [clean, 936576, 'tencent', 1]],
      animes: [original, originalPreferred], expectedId: 936577
    }),
    scenario('old-default-does-not-block-season-mapping', {
      preferences: [[dirty, 936577, 'iqiyi', null], [clean, 936576, 'tencent', 1]],
      env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` },
      animes: [target], expectedId: 936578, expectedEpisode: 2, expectedSearch: ['Target A']
    }),
    scenario('old-explicit-preference-before-season-mapping', {
      preferences: [[dirty, 936577, 'iqiyi', 1], [clean, 936576, 'tencent', 1]],
      env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` },
      animes: [original, originalPreferred], expectedId: 936577
    }),
    scenario('both-old-and-clean-favorites', {
      favorites: [{ key: `${dirty}_S1`, animes: [originalPreferred] }, { key: `${clean}_S1`, animes: [original] }],
      expectedId: 936577, expectedSearch: [], expectedFavorite: true
    })
  ];
}

export function createTitleCleanupInteractionScenarios() {
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const { dirty, clean } = common;
  const original = cleanupCandidate(clean);
  const originalPreferred = cleanupCandidate(clean, 936577, 'qiyi');
  const target = cleanupCandidate('Target A', 936578);
  const otherTarget = cleanupCandidate('Target A', 936579, 'qiyi');
  const scenarios = [];
  for (const filtered of [false, true]) {
    for (const mapping of ['none', 'title', 'season']) {
      for (const preference of ['none', 'old-default', 'old-explicit', 'target-explicit', 'old-default-target', 'clean-explicit', 'old-default-clean']) {
        for (const caches of ['none', 'old-cache', 'old-favorite', 'old-favorite-clean-cache', 'clean-favorite-old-cache']) {
          for (const reverse of [false, true]) {
            const env = filtered ? { TITLE_NOISE_FILTER: String.raw`\s*\(高清\)` } : {};
            if (mapping === 'title') env.TITLE_MAPPING_TABLE = `${dirty}->Target A`;
            if (mapping === 'season') env.AUTO_MATCH_MAPPING_TABLE = `${dirty} S01E01 -> Target A S01E02`;
            const scenario = {
              ...structuredClone(common), id: [filtered, mapping, preference, caches, reverse].join('/'),
              fileName: filtered ? 'Joy of Life (高清) (2019) - S01E01' : common.fileName,
              env, animes: mapping === 'none' ? [original, originalPreferred] : [target, otherTarget], preferences: []
            };
            if (reverse) scenario.animes = [...scenario.animes].reverse();
            const oldId = mapping === 'none' ? 936577 : 936579;
            if (preference.includes('old-default')) scenario.preferences.push([dirty, oldId, 'iqiyi', null]);
            if (preference === 'old-explicit') scenario.preferences.push([dirty, oldId, 'iqiyi', 1]);
            if (preference === 'target-explicit' || preference === 'old-default-target') scenario.preferences.push(['Target A', 936578, 'tencent', 1]);
            if (preference === 'clean-explicit' || preference === 'old-default-clean') scenario.preferences.push([clean, 936576, 'tencent', 1]);
            if (caches === 'old-cache') scenario.cache = { key: `${dirty}_S1`, animes: [originalPreferred] };
            if (caches === 'old-favorite' || caches === 'old-favorite-clean-cache') scenario.favorite = { key: `${dirty}_S1`, animes: [originalPreferred] };
            if (caches === 'old-favorite-clean-cache') scenario.cache = { key: `${clean}_S1`, animes: [original] };
            if (caches === 'clean-favorite-old-cache') {
              scenario.favorite = { key: `${clean}_S1`, animes: [original] };
              scenario.cache = { key: `${dirty}_S1`, animes: [originalPreferred] };
            }
            scenarios.push(scenario);
          }
        }
      }
    }
  }
  return scenarios;
}

export function createTitleCleanupStateScenarios() {
  const common = createTitleCleanupScenarios().find(scenario => scenario.id === 'translation-disabled');
  const { dirty, clean } = common;
  const original = cleanupCandidate(clean);
  const preferred = cleanupCandidate(clean, 936577, 'qiyi');
  const target = cleanupCandidate('Target A', 936578);
  const chinese = cleanupCandidate('庆余年', 936582);
  const chinesePreferred = cleanupCandidate('庆余年', 936583, 'qiyi');
  const filteredDirty = 'Joy of Life (高清) (2019) -';
  const noise = { TITLE_NOISE_FILTER: String.raw`\s*\(高清\)` };
  const scenario = (id, overrides) => ({ ...structuredClone(common), id, ...overrides });
  const next = cleanupCandidate(`${clean} 第二季`, 936580);
  next.links.forEach((link, index) => { link.title = `【qq】 第${index + 4}集`; });
  return [
    scenario('old-generic-cache', { cache: { key: dirty, animes: [preferred] }, animes: [original] }),
    scenario('old-generic-favorite', { favorite: { key: dirty, animes: [preferred] }, animes: [original] }),
    scenario('generic-favorite-before-season-cache', { favorite: { key: dirty, animes: [preferred] }, cache: { key: `${dirty}_S1`, animes: [original] } }),
    scenario('translated-cache-before-raw-cache', { translated: 'tolerant', caches: [{ key: `${dirty}_S1`, animes: [chinesePreferred] }, { key: '庆余年_S1', animes: [chinese] }] }),
    scenario('translated-favorite-before-raw-cache', { translated: 'tolerant', cache: { key: `${dirty}_S1`, animes: [chinesePreferred] }, favorite: { key: '庆余年_S1', animes: [chinese] } }),
    scenario('translated-manual-before-raw-manual', { translated: 'tolerant', preferences: [['庆余年', 936582, 'tencent', 1], [dirty, 936583, 'iqiyi', 1]], animes: [chinese, chinesePreferred] }),
    scenario('prepared-manual-before-raw-manual', { fileName: `${filteredDirty} S01E01`, env: noise, preferences: [[dirty, 936576, 'tencent', 1], [filteredDirty, 936577, 'iqiyi', 1]], animes: [original, preferred] }),
    scenario('prepared-cache-before-raw-cache', { fileName: `${filteredDirty} S01E01`, env: noise, caches: [{ key: `${dirty}_S1`, animes: [original] }, { key: `${filteredDirty}_S1`, animes: [preferred] }] }),
    scenario('prepared-rule-before-raw-rule', { fileName: `${filteredDirty} S01E01`, env: { ...noise, AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02;${filteredDirty} S01E01 -> Target A S01E03` }, animes: [target] }),
    scenario('translated-rule-before-raw-rule', { translated: 'tolerant', env: { AUTO_MATCH_MAPPING_TABLE: `庆余年 S01E01 -> Target A S01E02;${dirty} S01E01 -> Target A S01E03` }, animes: [target] }),
    scenario('translated-manual-before-raw-mapping', { translated: 'tolerant', env: { TITLE_MAPPING_TABLE: `${dirty}->Target A` }, preferences: [['庆余年', 936583, 'iqiyi', 1]], animes: [chinese, chinesePreferred, target] }),
    scenario('translated-title-mapping-before-raw-mapping', { translated: 'tolerant', env: { TITLE_MAPPING_TABLE: `庆余年->Target A;${dirty}->Target B` }, animes: [target, cleanupCandidate('Target B', 936579)] }),
    scenario('raw-default-does-not-hide-prepared-explicit', { fileName: `${filteredDirty} S01E01`, env: { ...noise, AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Target A S01E02` }, preferences: [[filteredDirty, 936579, 'iqiyi', null], [dirty, 936576, 'tencent', 1]], animes: [original, preferred, target] }),
    scenario('old-cross-season-cache', { fileName: 'Joy of Life - S01E04', caches: [{ key: 'Joy of Life -_S1', animes: [original] }, { key: 'Joy of Life -_S2', animes: [next] }], animes: [original] }),
    scenario('failed-season-mapping-fallback', { env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S01E01 -> Missing S01E02` }, animes: [original] }),
    scenario('season-zero-mapping', { fileName: `${dirty} S00E01`, env: { AUTO_MATCH_MAPPING_TABLE: `${dirty} S00E01 -> Target A S01E02` }, animes: [target] }),
    scenario('disabled-selection-memory', { env: { REMEMBER_LAST_SELECT: 'false' }, preferences: [[dirty, 936577, 'iqiyi', 1, '1:【qiyi】 第2集']], animes: [original, preferred] })
  ];
}

export function createTitleCleanupRunner(context, api) {
  const previousEnv = process.env;
  const previousGlobals = { ...Globals };
  const previousEnvs = { env: Envs.env, systemEnvBackup: Envs.systemEnvBackup, rawEnvValues: Envs.rawEnvValues };
  process.env = {};
  Envs.systemEnvBackup = null;
  Envs.rawEnvValues = null;
  context.after(() => {
    process.env = previousEnv;
    Object.assign(Globals, previousGlobals);
    Object.assign(Envs, previousEnvs);
  });
  let current;
  let calls;
  context.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(String(target));
    if (url.hostname !== 'api.tmdb.org' || url.pathname !== '/3/search/tv') {
      calls.push(['unexpected', url.hostname, url.pathname]);
      throw new Error('Unexpected offline request');
    }
    const query = url.searchParams.get('query');
    calls.push(['tmdb', query]);
    if (current.translated === 'error') return new Response('{}', { status: 503 });
    const translated = current.translated === 'tolerant' || (current.translated === 'strict' && query === current.clean);
    return new Response(JSON.stringify({ results: translated ? [{ id: 576, original_name: current.clean, name: current.chinese }] : [] }), { headers: { 'content-type': 'application/json' } });
  });
  context.mock.method(TencentSource.prototype, 'search', async (keyword, preferId, preferSource) => {
    calls.push(['source', keyword, preferId ?? null, preferSource ?? null]);
    return current.sourceMode === 'clean' && ![current.clean, current.chinese].includes(keyword) ? [] : [{}];
  });
  context.mock.method(TencentSource.prototype, 'handleAnimes', async (items, title, results, details) => {
    calls.push(['details', title]);
    if (!items.length) return;
    for (const anime of current.animes) {
      results.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });
  context.mock.method(AIClient.prototype, 'ask', async () => {
    calls.push(['ai']);
    throw new Error('AI must not run');
  });
  const requestMatch = async () => {
    const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: current.fileName }) });
    const response = await api.matchAnime(new URL(request.url), request, 'cleanup-576');
    const body = await response.json();
    const history = getLastSearch('cleanup-576');
    const { timestamp, ...selection } = history || {};
    return { status: response.status, body, calls, selection: body.isMatched ? selection : null };
  };
  const run = async scenario => {
    current = structuredClone(scenario);
    calls = [];
    resetFavoriteState({
      LOG_LEVEL: 'error', TITLE_TO_CHINESE: current.translated === 'off' ? 'false' : 'true', TMDB_API_KEY: 'offline-576',
      USE_BANGUMI_DATA: 'false', TITLE_NOISE_FILTER: '', ANIME_TITLE_SIMPLIFIED: 'false',
      TITLE_MAPPING_TABLE: '', TITLE_MAPPING_TABLE_URL: '', AUTO_MATCH_MAPPING_TABLE: '', AUTO_MATCH_MAPPING_TABLE_URL: '',
      TITLE_PLATFORM_MAP: '', PLATFORM_ORDER: '', REMEMBER_LAST_SELECT: 'true', ...current.env
    });
    Globals.lastSelectMap = new Map();
    Globals.remoteTitleMappingTable = new Map(Object.entries(current.remoteMappings || {}));
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.aiValid = false;
    Globals.redisValid = false;
    Globals.localRedisValid = false;
    Globals.logBuffer = [];
    for (const preference of current.preferences || []) setPreferForTitle(...preference);
    for (const kind of ['cache', 'favorite']) {
      for (const entry of current[`${kind}s`] || [current[kind]].filter(Boolean)) {
        const animes = entry.animes || current.animes;
        if (kind === 'favorite') addFavorite(entry.key, animes.map(favoriteSearchResult), animes);
        else {
          setSearchCache(entry.key, animes.map(favoriteSearchResult), new Map(animes.map(anime => [String(anime.animeId), anime])));
          if (entry.expired) Globals.searchCache.get(entry.key).timestamp = 1;
        }
      }
    }
    return requestMatch();
  };
  run.next = async overrides => {
    current = { ...current, ...structuredClone(overrides) };
    calls = [];
    return requestMatch();
  };
  return run;
}
