import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('recovery preserves ordinary matches, priorities and request state', async suite => {
  const originalDirectory = process.cwd();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-recovery-'));
  await fs.mkdir(path.join(directory, '.cache'));
  process.chdir(directory);
  const { rezeroBangumiData } = await import('./tests/helpers/context.js');
  await fs.writeFile(path.join(directory, '.cache/bangumi-data-cache.json'), JSON.stringify(rezeroBangumiData()));
  suite.after(async () => { process.chdir(originalDirectory); await fs.rm(directory, { recursive: true, force: true }); });
  const { Globals } = await import('./configs/globals.js');
  const { matchAnime, getComment } = await import('./apis/dandan-api.js');
  const { getSourceByKey } = await import('./sources/registry.js');
  const { initBangumiData, clearBangumiDataCache } = await import('./utils/bangumi-data-util.js');
  const { setPreferForTitle, getLastSearch, setSearchCache } = await import('./utils/cache-util.js');
  const { addFavorite } = await import('./utils/favorite-util.js');
  const { httpGet } = await import('./utils/http-util.js');
  const { default: AIClient } = await import('./utils/ai-util.js');
  const title = 'Re：从零开始的异世界生活';
  const source = getSourceByKey('tencent');
  let catalog = [];
  let provider;
  let aiIndex = null;
  let commentState = new Map();
  let beforeComments;
  let calls;
  suite.mock.method(globalThis, 'fetch', async input => {
    calls.http++;
    if (String(input).includes('network-error')) throw new Error('network failure');
    return new Response('{}');
  });
  suite.mock.method(source, 'search', async query => { calls.search.push(query); return [{}]; });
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
    provider = null; aiIndex = null; commentState = new Map(); beforeComments = null;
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
    assert.deepEqual(calls.search, []); assert.equal(calls.comments.length, 0);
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
