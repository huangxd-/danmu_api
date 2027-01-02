// 自动匹配接口 POST /api/v2/match 的离线端到端测试：请求校验、响应契约、fileName 解析、平台优选、映射、spillover、AI 与收藏联动
// 全部用例只依赖打桩的源实例与本地缓存，不发起任何真实网络请求。

import test from 'node:test';
import assert from 'node:assert';
import { getBangumi, matchAnime, searchAnime, searchEpisodes } from '../../apis/dandan-api.js';
import { getFongmiDanmaku } from '../../apis/clients/fongmi-api.js';
import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import AIClient from '../../utils/ai-util.js';
import { addFavorite } from '../../utils/favorite-util.js';
import { getLastSearch, setLastSearch, setSearchCache } from '../../utils/cache-util.js';
import { parseResponse, withMockFetch } from '../helpers/context.js';
import { createFavoriteAnime, favoriteSearchResult, resetFavoriteState } from '../helpers/favorites.js';

test('POST /api/v2/match 自动匹配接口（离线）', async t => {

  const originalSearch = TencentSource.prototype.search;
  const originalHandleAnimes = TencentSource.prototype.handleAnimes;
  const originalGetComments = TencentSource.prototype.getComments;
  const originalAiAsk = AIClient.prototype.ask;
  const originalAiValid = Globals.aiValid;
  const originalAiMatchPrompt = Globals.aiMatchPrompt;

  // 打桩状态：scenario 决定造哪些候选，episodeCount 决定候选集数
  let scenario = 'basic';
  let episodeCount = 3;
  let searchCalls = [];

  const addCandidate = (results, details, anime) => {
    results.push(anime);
    details.set(String(anime.animeId), anime);
  };

  const createAggregatedAnime = (animeId, animeTitle, entries) => ({
    animeId,
    bangumiId: String(animeId),
    animeTitle,
    aliases: [],
    source: '360',
    type: 'tvseries',
    typeDescription: 'TV',
    startDate: '2026-01-01T00:00:00.000Z',
    episodeCount: entries.length,
    links: entries.map((entry, index) => ({
      id: animeId * 10 + index + 1,
      title: entry.title,
      url: entry.url
    }))
  });

  TencentSource.prototype.search = async (keyword, preferAnimeId, preferSource) => {
    searchCalls.push({ keyword, preferAnimeId, preferSource });
    return [{ keyword }];
  };

  TencentSource.prototype.handleAnimes = async (_source, title, results, details) => {
    if (scenario === 'empty') return;
    if (scenario === 'cacheWarning') {
      // 隔离 detailStore 上的缓存写入失败原因会被合并回主 detailStore
      details.__addAnimeError = 'mock 缓存写入失败';
      return;
    }
    if (scenario === 'platform') {
      const qqAnime = createFavoriteAnime(title, episodeCount, 930004);
      const qiyiAnime = createFavoriteAnime(title, episodeCount, 930005);
      qiyiAnime.source = 'iqiyi';
      qiyiAnime.links.forEach(link => { link.title = link.title.replace('【qq】', '【qiyi】'); });
      addCandidate(results, details, qqAnime);
      addCandidate(results, details, qiyiAnime);
      return;
    }
    if (scenario === 'aggregatedPlatform') {
      addCandidate(results, details, createAggregatedAnime(930070, '平台测试', [
        { title: '【imgo】 第1集', url: 'https://www.mgtv.com/b/test/1.html' },
        { title: '【qq】 第1集', url: 'https://v.qq.com/x/cover/test/1.html' },
        { title: '【qq】 第2集', url: 'https://v.qq.com/x/cover/test/2.html' }
      ]));
      return;
    }
    if (scenario === 'mergedPlatform') {
      const single = createFavoriteAnime(title, episodeCount, 930090);
      const merged = createFavoriteAnime(title, episodeCount, 930091);
      merged.source = 'tencent&bilibili';
      merged.links.forEach(link => { link.title = link.title.replace('qq', 'tencent＆bilibili'); });
      addCandidate(results, details, single);
      addCandidate(results, details, merged);
      return;
    }
    if (scenario === 'aggregatedMissingPlatform') {
      addCandidate(results, details, createAggregatedAnime(930071, '平台测试', [
        { title: '【imgo】 第1集', url: 'https://www.mgtv.com/b/test/1.html' },
        { title: '【qq】 第2集', url: 'https://v.qq.com/x/cover/test/2.html' }
      ]));
      return;
    }
    if (scenario === 'aggregatedSpillover') {
      addCandidate(results, details, createAggregatedAnime(930080, '平台测试(2026)【TV动画】from 360',
        Array.from({ length: 13 }, (_, index) => ({
          title: `【imgo】 第${index + 1}集`,
          url: `https://www.mgtv.com/b/test/s1-${index + 1}.html`
        }))
      ));
      addCandidate(results, details, createAggregatedAnime(930081, '平台测试 第二季(2026)【TV动画】from 360', [
        { title: '【imgo】 第1集', url: 'https://www.mgtv.com/b/test/s2-1.html' },
        { title: '【qq】 第1集', url: 'https://v.qq.com/x/cover/test/s2-1.html' },
        { title: '【qq】 第2集', url: 'https://v.qq.com/x/cover/test/s2-2.html' }
      ]));
      return;
    }
    if (scenario === 'year') {
      addCandidate(results, details, createFavoriteAnime('剧名(1999)【TV】from tencent', 3, 930010));
      addCandidate(results, details, createFavoriteAnime('剧名(2000)【TV】from tencent', 3, 930011));
      return;
    }
    if (scenario === 'year2000') {
      addCandidate(results, details, createFavoriteAnime('剧名(2000)【TV】from tencent', 3, 930011));
      return;
    }
    if (scenario === 'twoSeasons') {
      // 两个候选的标题都不含季号，resolveCandidateSeason 都解析为第 1 季
      addCandidate(results, details, createFavoriteAnime('测试剧 第二季', 12, 930020));
      addCandidate(results, details, createFavoriteAnime('测试剧 第三季', 12, 930021));
      return;
    }
    if (scenario === 'recapVsRegular') {
      // 同季两个候选：总集篇重排集号且集数更多，正片集数少，顺延应按正片容量计算
      addCandidate(results, details, createFavoriteAnime('测试剧 新编集版', 30, 930030));
      addCandidate(results, details, createFavoriteAnime('测试剧', 12, 930031));
      addCandidate(results, details, createFavoriteAnime('测试剧 第二季', 12, 930032));
      return;
    }
    if (scenario === 'compositeVsRegular') {
      // 跨季合集把后续季集号并入同一条目且别名混有多季，同季有正片时按正片容量顺延
      const composite = createFavoriteAnime('测试剧(2020)【TV动画】from qq', 30, 930040);
      composite.aliases = ['测试剧', '测试剧 第二季', '测试剧 第三季'];
      // 集号避开常规范围，使请求只能经跨季顺延命中，而非直接命中该条目
      composite.links.forEach((link, index) => { link.title = `【qq】 第${100 + index}集`; });
      addCandidate(results, details, composite);
      addCandidate(results, details, createFavoriteAnime('测试剧', 12, 930041));
      addCandidate(results, details, createFavoriteAnime('测试剧 第二季', 12, 930042));
      return;
    }
    if (scenario === 'mergedAliasSeasons') {
      // 第二季同时有多源合并条目与单源条目，合并条目别名汇总自各源会含多个季号，不应因此被判为跨季合集
      addCandidate(results, details, createFavoriteAnime('测试剧(2026)【TV动画】from dandan', 12, 930056));
      const merged = createFavoriteAnime('测试剧 第二季(2026)【TV动画】from dandan&renren', 24, 930057);
      merged.aliases = ['测试剧 第二季', '测试剧 第三季'];
      merged.mergedChildren = [{ animeId: 930058, animeTitle: '测试剧 第二季(2026)【TV动画】from renren', source: 'renren', episodes: 24 }];
      addCandidate(results, details, merged);
      const single = createFavoriteAnime('测试剧 第二季(2026)【动画】from renren', 12, 930059);
      single.aliases = ['测试剧 第二季'];
      addCandidate(results, details, single);
      return;
    }
    if (scenario === 'allOvaEpisodes') {
      // 整条目集标题均无集号（独立后续以 O1~O5 并入剧场版），不能因过滤集号而清空
      const movie = createFavoriteAnime('测试剧 剧场版(2025)【剧场版】from qq', 6, 930050);
      movie.links.forEach((link, index) => {
        link.title = index === 0 ? '【qq】 剧场版' : `【qq】 O${index} 独立后续`;
      });
      addCandidate(results, details, movie);
      return;
    }
    if (scenario === 'cacheWarningHit') {
      details.__addAnimeError = 'mock 缓存写入失败';
      addCandidate(results, details, createFavoriteAnime(title, episodeCount, 930003));
      return;
    }
    addCandidate(results, details, createFavoriteAnime(title, episodeCount, 930003));
  };

  TencentSource.prototype.getComments = async () => [{ p: '1,1,16777215', m: 'x' }];
  AIClient.prototype.ask = async () => { throw new Error('AI 不应在未开启时被调用'); };

  // 每个用例开始都重置全局状态；requestHistory 清空保证不会提前命中测试外的最近搜索记录
  const runMatch = async ({
    env = {},
    clientIp = '127.0.0.1',
    body = {},
    scn = 'basic',
    epCount = 3,
    ai = null,
    table = '',
    prepare = null
  } = {}) => {
    resetFavoriteState({
      AUTO_MATCH_MAPPING_TABLE: table,
      ANIME_TITLE_SIMPLIFIED: 'false',
      LOG_LEVEL: 'error',
      ...env
    });
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.requestHistory = new Map();
    scenario = scn;
    episodeCount = epCount;
    searchCalls = [];
    Globals.aiValid = ai === null ? false : true;
    if (ai !== null) Globals.aiMatchPrompt = ai;
    if (prepare) prepare();
    const request = new Request('http://localhost/api/v2/match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const response = await matchAnime(new URL(request.url), request, clientIp);
    return { status: response.status, body: await parseResponse(response) };
  };

  const runRawBody = async (rawBody, clientIp = 'raw-ip') => {
    resetFavoriteState({ AUTO_MATCH_MAPPING_TABLE: '', LOG_LEVEL: 'error' });
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.requestHistory = new Map();
    scenario = 'basic';
    episodeCount = 3;
    Globals.aiValid = false;
    const request = new Request('http://localhost/api/v2/match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody
    });
    const response = await matchAnime(new URL(request.url), request, clientIp);
    return { status: response.status, body: await parseResponse(response) };
  };

  try {
    await t.test('A 请求校验：非法 JSON、空请求体与缺失 fileName', async () => {
      const invalidJson = await runRawBody('not-json', 'a1-ip');
      assert.equal(invalidJson.status, 400);
      assert.equal(invalidJson.body.success, false);
      assert.equal(invalidJson.body.errorCode, 400);
      assert.equal(typeof invalidJson.body.errorMessage, 'string');
      assert.ok(invalidJson.body.errorMessage.length > 0);

      const nullBody = await runRawBody('null', 'a2-ip');
      assert.equal(nullBody.status, 400);
      assert.deepStrictEqual(nullBody.body, {
        errorCode: 400,
        success: false,
        errorMessage: 'Empty request body'
      });

      const missingFileName = await runMatch({ body: {}, clientIp: 'a3-ip' });
      assert.equal(missingFileName.status, 400);
      assert.deepStrictEqual(missingFileName.body, {
        errorCode: 400,
        success: false,
        errorMessage: 'Missing fileName parameter'
      });
    });

    await t.test('A 额外字段被忽略：只读 fileName', async () => {
      const fileName = '无忧渡.S01E01.2160p.WEB-DL.H265.DDP.5.1';
      const onlyFileName = await runMatch({ body: { fileName }, clientIp: 'a4a-ip' });
      const withExtras = await runMatch({
        body: { fileName, matchMode: 'fileNameOnly', fileHash: 'deadbeef', fileSize: 0, videoDuration: 0 },
        clientIp: 'a4b-ip'
      });

      assert.equal(withExtras.status, 200);
      assert.equal(withExtras.body.isMatched, true);
      assert.deepStrictEqual(withExtras.body, onlyFileName.body);
    });

    await t.test('B 响应契约：命中时字段与源候选一致且 shift 为 0', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '无忧渡.S01E01.2160p.WEB-DL.H265.DDP.5.1' },
        clientIp: 'b1-ip'
      });

      assert.equal(status, 200);
      assert.equal(body.errorCode, 0);
      assert.equal(body.success, true);
      assert.equal(body.isMatched, true);
      assert.equal(body.errorMessage, '');
      assert.equal(body.matches.length, 1);

      const [match] = body.matches;
      assert.deepStrictEqual(match, {
        episodeId: 9300031,
        animeId: 930003,
        animeTitle: '无忧渡',
        episodeTitle: '【qq】 第1集',
        type: 'tvseries',
        typeDescription: 'TV',
        shift: 0,
        imageUrl: 'https://example.com/favorite.jpg',
        url: 'https://v.qq.com/x/cover/favorite/ep1.html'
      });
    });

    await t.test('B 空候选：不匹配且不写最近搜索', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'b2-ip',
        scn: 'empty'
      });

      assert.equal(status, 200);
      assert.equal(body.errorCode, 0);
      assert.equal(body.success, true);
      assert.equal(body.isMatched, false);
      assert.deepStrictEqual(body.matches, []);
      assert.equal(body.errorMessage, '');
      assert.equal(getLastSearch('b2-ip'), undefined);
    });

    await t.test('C fileName 解析：搜索关键词与集号', async () => {
      const { body } = await runMatch({
        body: { fileName: '无忧渡.S01E01.2160p.WEB-DL.H265.DDP.5.1' },
        clientIp: 'c1-ip'
      });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
      assert.equal(body.matches[0].episodeTitle, '【qq】 第1集');
      assert.deepStrictEqual(searchCalls.map(call => call.keyword), ['无忧渡']);
    });

    await t.test('C/G 平台优选：@qiyi 选中 qiyi 候选，无 @ 时选中 qq 候选', async () => {
      const preferred = await runMatch({
        body: { fileName: '航海王 S01E01 @qiyi' },
        clientIp: 'c2-ip',
        scn: 'platform'
      });
      // 平台标签由 parseFileName 剥离，不进搜索关键词；preferredPlatform 变为平台遍历首位
      assert.deepStrictEqual(preferred.body.matches[0], {
        episodeId: 9300051,
        animeId: 930005,
        animeTitle: '航海王',
        episodeTitle: '【qiyi】 第1集',
        type: 'tvseries',
        typeDescription: 'TV',
        shift: 0,
        imageUrl: 'https://example.com/favorite.jpg',
        url: 'https://v.qq.com/x/cover/favorite/ep1.html'
      });
      assert.deepStrictEqual(searchCalls.map(call => call.keyword), ['航海王']);
      assert.equal(searchCalls[0].preferSource, undefined);

      const noPreference = await runMatch({
        body: { fileName: '航海王 S01E01' },
        clientIp: 'g1-ip',
        scn: 'platform'
      });
      assert.equal(noPreference.body.matches[0].animeId, 930004);
      assert.equal(noPreference.body.matches[0].episodeTitle, '【qq】 第1集');
    });

    await t.test('按剧平台优先于全局，支持别名、映射和请求覆盖，不影响其他剧', async () => {
      const env = { TITLE_PLATFORM_MAP: '航海王->iqiyi;另一部->youku', PLATFORM_ORDER: 'qq' };
      for (const [fileName, extraEnv, animeId] of [
        ['航海王 S01E02', {}, 930005],
        ['航海王 S01E01 @qq', {}, 930004],
        ['航海王外传 S01E01', {}, 930004],
        ['海贼王 S01E01', { TITLE_MAPPING_TABLE: '海贼王->航海王' }, 930004],
        ['海贼王 S01E01', { TITLE_MAPPING_TABLE: '海贼王->航海王', TITLE_PLATFORM_MAP: '海贼王->qiyi' }, 930005],
        ['另一部 S01E01', { PLATFORM_ORDER: 'qiyi,qq' }, 930005]
      ]) {
        const { body } = await runMatch({ body: { fileName }, env: { ...env, ...extraEnv }, scn: 'platform' });
        assert.equal(body.matches[0]?.animeId, animeId, fileName);
      }
      for (const [rule, animeId] of [['', 930004], [' @qiyi', 930005]]) {
        const { body } = await runMatch({ body: { fileName: '海贼王 S01E01' }, env, scn: 'platform', table: '海贼王 S01E01 -> 航海王 S01E01' + rule });
        assert.equal(body.matches[0]?.animeId, animeId);
      }
    });

    await t.test('只给 A 配芒果：B 的自动匹配、分集、普通搜索和电视候选与未配置时完全一致', async () => {
      const titleA = '山城旧事';
      const titleB = '白帆航线';
      const titles = [titleA, titleB, `${titleA}【外传】`, `${titleA} from Mars`, `${titleA}（外传）`];
      const entries = [
        { title: '【qq】 第1集', url: 'https://v.qq.com/x/cover/test/1.html' },
        { title: '【imgo】 第1集', url: 'https://www.mgtv.com/b/test/1.html' }
      ];
      const records = titles.map((title, index) => createAggregatedAnime(935000 + index, title, entries));
      const details = new Map(records.map(record => [String(record.animeId), record]));
      const snapshot = async (rule, title, candidates = records) => {
        resetFavoriteState({ TITLE_PLATFORM_MAP: rule, TITLE_MAPPING_TABLE: '', AUTO_MATCH_MAPPING_TABLE: '', LOG_LEVEL: 'error' });
        Globals.aiValid = false;
        const results = candidates.map(favoriteSearchResult);
        for (const key of new Set([title, `${title}_S1`, titleA, title.replace(/[^\p{L}\p{N}]/gu, '')])) setSearchCache(key, results, details);
        const request = new Request('http://localhost/api/v2/match', { method: 'POST', body: JSON.stringify({ fileName: `${title} S01E01` }) });
        const searchUrl = new URL('http://localhost/api/v2/search/anime?keyword=' + encodeURIComponent(title));
        const episodesUrl = new URL('http://localhost/api/v2/search/episodes?episode=1&anime=' + encodeURIComponent(title));
        const tvUrl = new URL('http://localhost/danmaku?episode=第1集&name=' + encodeURIComponent(title));
        return {
          match: (await (await matchAnime(new URL(request.url), request, 'tv-ip')).json()).matches,
          search: (await (await searchAnime(searchUrl)).json()).animes,
          episodes: (await (await searchEpisodes(episodesUrl)).json()).animes,
          tv: await (await getFongmiDanmaku(tvUrl, new Request(tvUrl))).json()
        };
      };
      const rule = `${titleA}->imgo`;
      for (const title of titles.slice(1)) assert.deepEqual(await snapshot(rule, title), await snapshot('', title), title);
      const onlyOther = await snapshot('', titleB, [records[0]]);
      assert.deepEqual(await snapshot(rule, titleB, [records[0]]), onlyOther);
      const onlyUnrelated = await snapshot(rule, titleA, [records[1]]);
      assert.deepEqual(onlyUnrelated.match, []);
      assert.deepEqual(onlyUnrelated.tv, []);
      const enabled = await snapshot(rule, titleA);
      assert.equal(enabled.match[0]?.episodeTitle, '【imgo】 第1集');
      assert.equal(enabled.tv[0]?.name, `${titleA} - 【imgo】 第1集`);
      assert.equal(enabled.episodes.find(anime => anime.animeTitle === titleB).episodes[0].episodeTitle, '【qq】 第1集');
      assert.equal((await snapshot('', titleA)).match[0]?.episodeTitle, '【qq】 第1集');
    });

    await t.test('按剧选择合并源时优先命中完整组合而非首个单源', async () => {
      const { body } = await runMatch({
        body: { fileName: '航海王 S01E02' }, scn: 'mergedPlatform',
        env: { TITLE_PLATFORM_MAP: '航海王->bilibili1&qq', PLATFORM_ORDER: 'qq' }
      });
      assert.equal(body.matches[0]?.episodeId, 9300912);
    });

    await t.test('FongMi 先播原剧再播外传，共用同一个搜索缓存也不继承芒果优先级', async () => {
      const title = '山城旧事';
      const original = createFavoriteAnime(title, 2, 935100);
      const mango = createFavoriteAnime(title, 2, 935101);
      mango.source = 'imgo';
      mango.links = mango.links.map(link => ({ ...link, title: link.title.replace('【qq】', '【imgo】') }));
      resetFavoriteState({ TITLE_PLATFORM_MAP: `${title}->imgo`, LOG_LEVEL: 'error' });
      const records = [original, mango];
      setSearchCache(title, records.map(favoriteSearchResult), new Map(records.map(record => [String(record.animeId), record])));
      const first = async name => {
        const url = new URL('http://localhost/danmaku?episode=第1集&name=' + encodeURIComponent(name));
        return (await (await getFongmiDanmaku(url, new Request(url))).json())[0].name;
      };
      assert.equal(await first(title), `${title} - 【imgo】 第1集`);
      assert.equal(await first(`${title}（外传）`), `${title} - 【qq】 第1集`);
      assert.equal(await first(title), `${title} - 【imgo】 第1集`);
    });

    await t.test('搜索在实时、缓存和收藏命中时都置顶首选合并源，不改写原顺序', async () => {
      const keyword = '航海王';
      resetFavoriteState({ SOURCE_ORDER: 'tencent', TITLE_PLATFORM_MAP: '航海王->qq&bilibili1', LOG_LEVEL: 'error' });
      scenario = 'mergedPlatform';
      searchCalls = [];
      const url = new URL('http://localhost/api/v2/search/anime?keyword=' + keyword);
      const ids = async () => (await (await searchAnime(url)).json()).animes.map(item => item.animeId);
      const expected = [930091, 930090];
      assert.deepEqual(await ids(), expected);
      assert.deepEqual(await ids(), expected);
      assert.equal(searchCalls.length, 1);
      const cached = Globals.searchCache.get(keyword);
      assert.deepEqual(cached.results.map(item => item.animeId), [...expected].reverse());
      addFavorite(keyword, cached.results, cached.details);
      assert.deepEqual(await ids(), expected);
      Globals.envs.titlePlatformMap.clear();
      assert.deepEqual(await ids(), [...expected].reverse());
      assert.equal(searchCalls.length, 1);
    });

    await t.test('不用 match 的播放器：详情、按集搜索和 FongMi 首选同集来源，缺集时回退', async () => {
      resetFavoriteState({ SOURCE_ORDER: 'tencent', TITLE_PLATFORM_MAP: '平台测试->qq', LOG_LEVEL: 'error' });
      scenario = 'aggregatedPlatform';
      const details = new Map();
      const url = new URL('http://localhost/api/v2/search/anime?keyword=平台测试');
      await searchAnime(url, null, null, details);
      const episodes = async number => (await (await searchEpisodes(new URL('http://localhost/api/v2/search/episodes?anime=平台测试&episode=' + number))).json()).animes[0].episodes;
      const ids = entries => entries.map(entry => entry.episodeId);
      assert.deepEqual(ids(await episodes(1)), [9300702, 9300701]);
      assert.deepEqual(ids(await episodes(2)), [9300703]);
      const detail = await (await getBangumi('/bangumi/930070', details)).json();
      assert.deepEqual(ids(detail.bangumi.episodes), [9300702, 9300701, 9300703]);
      assert.deepEqual(detail.bangumi.episodes.map(entry => entry.episodeNumber), ['1', '1', '2']);
      const fongmi = new URL('http://localhost/danmaku?name=平台测试&episode=第1集');
      const items = await (await getFongmiDanmaku(fongmi, new Request(fongmi))).json();
      assert.match(items[0].url, /comment\/9300702\?/);
      Globals.envs.titlePlatformMap.set('平台测试', 'imgo');
      assert.deepEqual(ids(await episodes(1)), [9300701, 9300702]);
      assert.deepEqual(ids(await episodes(2)), [9300703]);
    });

    await t.test('C/G 聚合源平台去重：保留目标平台且命中精确集号', async () => {
      const preferred = await runMatch({
        body: { fileName: '平台测试 S01E01 @qq' },
        clientIp: 'c2a-ip',
        scn: 'aggregatedPlatform'
      });
      assert.equal(preferred.body.isMatched, true);
      assert.equal(preferred.body.matches[0].episodeId, 9300702);
      assert.equal(preferred.body.matches[0].episodeTitle, '【qq】 第1集');
      assert.equal(preferred.body.matches[0].url, 'https://v.qq.com/x/cover/test/1.html');

      const noPreference = await runMatch({
        body: { fileName: '平台测试 S01E01' },
        clientIp: 'c2b-ip',
        scn: 'aggregatedPlatform'
      });
      assert.equal(noPreference.body.isMatched, true);
      assert.equal(noPreference.body.matches[0].episodeId, 9300701);
      assert.equal(noPreference.body.matches[0].episodeTitle, '【imgo】 第1集');
    });

    await t.test('C/G 目标平台缺少目标集时不按数组位置错配', async () => {
      const { body } = await runMatch({
        body: { fileName: '平台测试 S01E01 @qq' },
        clientIp: 'c2c-ip',
        scn: 'aggregatedMissingPlatform'
      });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300711);
      assert.equal(body.matches[0].episodeTitle, '【imgo】 第1集');
      assert.notEqual(body.matches[0].episodeId, 9300712);
    });

    await t.test('C 只有标题：季集为 null 且仍能命中', async () => {
      const { body } = await runMatch({ body: { fileName: '无忧渡' }, clientIp: 'c3-ip' });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
      const lastSearch = getLastSearch('c3-ip');
      assert.equal(lastSearch.title, '无忧渡');
      assert.equal(lastSearch.season, null);
      assert.equal(lastSearch.episode, null);
      assert.equal(lastSearch.episodeId, 9300031);
    });

    await t.test('C 年份过滤：命中同年候选，只有异年候选时不匹配', async () => {
      const matched = await runMatch({
        body: { fileName: '剧名(1999) S01E01' },
        clientIp: 'c4-ip',
        scn: 'year'
      });
      assert.equal(matched.body.isMatched, true);
      assert.equal(matched.body.matches[0].animeId, 930010);
      assert.equal(matched.body.matches[0].animeTitle, '剧名(1999)【TV】from tencent');

      const yearMismatch = await runMatch({
        body: { fileName: '剧名(1999) S01E01' },
        clientIp: 'c5-ip',
        scn: 'year2000'
      });
      assert.equal(yearMismatch.body.isMatched, false);
      assert.deepStrictEqual(yearMismatch.body.matches, []);
    });

    await t.test('D 普通命中写入最近搜索且不带映射标记', async () => {
      const { body } = await runMatch({
        body: { fileName: '无忧渡.S01E01.2160p.WEB-DL.H265.DDP.5.1' },
        clientIp: 'd1-ip'
      });

      const lastSearch = getLastSearch('d1-ip');
      assert.deepStrictEqual(Object.keys(lastSearch).sort(), ['episode', 'episodeId', 'season', 'timestamp', 'title']);
      assert.equal(lastSearch.title, '无忧渡');
      assert.equal(lastSearch.season, 1);
      assert.equal(lastSearch.episode, 1);
      assert.equal(lastSearch.episodeId, body.matches[0].episodeId);
      assert.equal(lastSearch.episodeId, 9300031);
      assert.equal('autoMatchMappingApplied' in lastSearch, false);
    });

    await t.test('D 映射命中写入原始标题季集与映射后集 id', async () => {
      const { body } = await runMatch({
        table: '永生 S05E02->永生 S01E58',
        body: { fileName: '永生 S05E03' },
        clientIp: 'd2-ip',
        epCount: 70
      });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300089);
      assert.equal(body.matches[0].episodeTitle, '【qq】 第59集');

      const lastSearch = getLastSearch('d2-ip');
      assert.equal(lastSearch.title, '永生');
      assert.equal(lastSearch.season, 5);
      assert.equal(lastSearch.episode, 3);
      assert.equal(lastSearch.episodeId, 9300089);
      assert.equal(lastSearch.autoMatchMappingApplied, true);
      assert.equal(lastSearch.mappingTargetTitle, '永生');
    });

    await t.test('D clientIp 为空时不写最近搜索', async () => {
      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: ''
      });

      assert.equal(body.isMatched, true);
      assert.equal(getLastSearch(''), undefined);
    });

    await t.test('D 超出本季集数：跨季顺延到下一季并写入最近搜索', async () => {
      const sentinel = { title: '旧', season: 1, episode: 1, episodeId: 1 };

      // 两个候选的季号都无法从标题解析，resolveCandidateSeason 均为第 1 季，
      // 与请求的 S2 不一致 → 常规季集匹配落空，走 findCrossSeasonEpisodeMap 顺延
      const { status, body } = await runMatch({
        body: { fileName: '测试剧 S02E15' },
        clientIp: 'd4-ip',
        scn: 'twoSeasons',
        epCount: 12,
        prepare: () => { setLastSearch('d4-ip', sentinel); }
      });

      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      // 第二季 12 集，S02E15 相对排位顺延到第三季第 3 集（animeId 930021 的第 3 条 link）
      assert.equal(body.matches[0].animeTitle, '测试剧 第三季');
      assert.equal(body.matches[0].animeId, 930021);
      assert.equal(body.matches[0].episodeId, 9300213);
      assert.equal(body.matches[0].episodeTitle, '【qq】 第3集');

      // 实测：该路由经 matchAniAndEp 内部的跨季顺延，spilloverMatched 保持 false，
      // 因此最近搜索仍按普通命中写入，覆盖调用方此前的值。
      const lastSearch = getLastSearch('d4-ip');
      assert.equal(lastSearch.title, '测试剧');
      assert.equal(lastSearch.season, 2);
      assert.equal(lastSearch.episode, 15);
      assert.equal(lastSearch.episodeId, 9300213);
      assert.equal('autoMatchMappingApplied' in lastSearch, false);
    });

    await t.test('D 跨季顺延不按新编集版容量扣减', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '测试剧 S01E15' },
        clientIp: 'd4-recap-ip',
        scn: 'recapVsRegular'
      });
      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      // 正片 S1 为 12 集，E15 顺延到第二季第 3 集；若按新编集版 30 集扣减则仍停在 S1 第 15 集并落空
      assert.equal(body.matches[0].animeId, 930032);
      assert.equal(body.matches[0].episodeId, 9300323);
    });

    await t.test('D 跨季顺延不按跨季合集容量扣减', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '测试剧 S01E15' },
        clientIp: 'd4-composite-ip',
        scn: 'compositeVsRegular'
      });
      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].animeId, 930042);
      assert.equal(body.matches[0].episodeId, 9300423);
    });

    await t.test('D 全集无集号的附加集条目保留可匹配', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '测试剧 S01E04' },
        clientIp: 'd4-ova-ip',
        scn: 'allOvaEpisodes'
      });
      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      // 整条目均为无集号的 O 系列时不被裁剪，按列表位置命中第 4 行（O3）
      assert.equal(body.matches[0].animeId, 930050);
      assert.equal(body.matches[0].episodeTitle, '【qq】 O3 独立后续');
    });

    await t.test('D 合并条目不因别名含多季被当作跨季合集', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '测试剧 S01E26' },
        clientIp: 'd4-merged-alias-ip',
        scn: 'mergedAliasSeasons'
      });
      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      // 第一季 12 集，顺延到第二季第 14 集；合并条目 24 集带 mergedChildren，不应降级给 12 集的单源条目
      assert.equal(body.matches[0].animeId, 930057);
      assert.match(body.matches[0].animeTitle, /from dandan&renren/);
      assert.match(body.matches[0].episodeTitle, /第14/);
    });

    await t.test('D 跨季顺延保留目标平台条目', async () => {
      const { status, body } = await runMatch({
        body: { fileName: '平台测试 S01E14 @qq' },
        clientIp: 'd4a-ip',
        scn: 'aggregatedSpillover'
      });

      assert.equal(status, 200);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].animeId, 930081);
      assert.equal(body.matches[0].episodeId, 9300812);
      assert.equal(body.matches[0].episodeTitle, '【qq】 第1集');
    });

    await t.test('E 缓存写入告警：未命中时经 errorMessage 暴露', async () => {
      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'e1-ip',
        scn: 'cacheWarning'
      });

      assert.equal(body.isMatched, false);
      assert.deepStrictEqual(body.matches, []);
      assert.equal(body.errorMessage, 'mock 缓存写入失败');
    });

    await t.test('E 缓存写入告警：命中时不暴露', async () => {
      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'e2-ip',
        scn: 'cacheWarningHit'
      });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
      assert.equal(body.errorMessage, '');
    });

    await t.test('F AI 分支：未开启时不调用模型', async () => {
      let aiCalls = 0;
      AIClient.prototype.ask = async () => { aiCalls++; return JSON.stringify({ animeIndex: 0 }); };

      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'f1-ip'
      });

      assert.equal(aiCalls, 0);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
    });

    await t.test('F AI 分支：开启后选中候选，结果与普通匹配一致', async () => {
      let aiCalls = 0;
      AIClient.prototype.ask = async () => { aiCalls++; return JSON.stringify({ animeIndex: 0 }); };

      const normal = await runMatch({ body: { fileName: '无忧渡 S01E01' }, clientIp: 'f2a-ip' });
      const withAi = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'f2b-ip',
        ai: '你是匹配专家'
      });

      assert.equal(aiCalls, 1);
      assert.deepStrictEqual(withAi.body.matches, normal.body.matches);
      assert.equal(withAi.body.matches[0].episodeId, 9300031);
    });

    for (const [provider, model, path, baseURL = 'https://ai.example/v1/'] of [
      [' SystemOne ', 'group/decision', 'systemone', 'https://ai.example/v1/systemone'],
      ['jev', 'jev-latest', 'systemone'],
      ['gemini-decision', 'gemini-decision-2', 'decisions'],
    ]) {
      await t.test(`F ${provider} 决策选择第二项，拒选或越界时回落普通匹配`, async () => {
        for (const choice of ['anime_1', 'none', 'anime_9', 'rate-limit']) {
          const requests = [];
          const { body } = await withMockFetch(async (url, options) => {
            requests.push({ url: String(url), headers: new Headers(options.headers), data: JSON.parse(options.body) });
            if (choice === 'rate-limit') return Response.json({ error: { message: 'Too many requests' } }, { status: 429 });
            return Response.json({ answers: { match: { type: 'choice', choice } } });
          }, () => runMatch({
            body: { fileName: '决策样本 S01E02' },
            scn: 'platform',
            ai: '选择最佳匹配',
            env: { AI_PROVIDER: provider, AI_BASE_URL: baseURL, AI_API_KEY: 'fixture', AI_MODEL: model },
          }));
          assert.equal(requests.length, 1);
          const [{ url, headers, data }] = requests;
          assert.equal(url, `https://ai.example/v1/${path}`);
          assert.equal(headers.get('authorization'), path === 'systemone' ? 'Bearer fixture' : null);
          assert.equal(headers.get('x-goog-api-key'), path === 'systemone' ? null : 'fixture');
          const field = path === 'systemone' ? 'state' : 'input';
          assert.deepStrictEqual(Object.keys(data).sort(), [field, 'model', 'questions'].sort());
          assert.equal(data.model, model);
          assert.equal(JSON.parse(data[field]).episode, 2);
          assert.equal(data.questions.match.type, 'choice');
          assert.equal(JSON.parse(data.questions.match.criteria.anime_1).animeId, 930005);
          assert.ok(data.questions.match.criteria.none);
          assert.equal(body.matches[0].episodeId, choice === 'anime_1' ? 9300052 : 9300042);
        }
      });
    }

    await t.test('F AI 分支保留聚合源的目标平台条目', async () => {
      let aiCalls = 0;
      AIClient.prototype.ask = async () => { aiCalls++; return JSON.stringify({ animeIndex: 0 }); };

      const { body } = await runMatch({
        body: { fileName: '平台测试 S01E01 @qq' },
        clientIp: 'f2c-ip',
        scn: 'aggregatedPlatform',
        ai: '你是匹配专家'
      });

      assert.equal(aiCalls, 1);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300702);
      assert.equal(body.matches[0].episodeTitle, '【qq】 第1集');
    });

    await t.test('F AI 分支：模型抛错时回落普通匹配', async () => {
      let aiCalls = 0;
      AIClient.prototype.ask = async () => { aiCalls++; throw new Error('mock AI 不可用'); };

      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'f3a-ip',
        ai: '你是匹配专家'
      });

      assert.equal(aiCalls, 1);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
    });

    await t.test('F AI 分支：返回非 JSON 时回落普通匹配', async () => {
      let aiCalls = 0;
      AIClient.prototype.ask = async () => { aiCalls++; return 'not a json'; };

      const { body } = await runMatch({
        body: { fileName: '无忧渡 S01E01' },
        clientIp: 'f3b-ip',
        ai: '你是匹配专家'
      });

      assert.equal(aiCalls, 1);
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].episodeId, 9300031);
    });

    await t.test('H 收藏联动：普通命中按 标题_S季 命中收藏', async () => {
      const { body } = await runMatch({
        body: { fileName: 'X S01E02' },
        clientIp: 'h1-ip',
        prepare: () => {
          const favoriteAnime = createFavoriteAnime('X', 3, 930050);
          const { links, ...favoriteResult } = favoriteAnime;
          addFavorite('X_S1', [favoriteResult], [favoriteAnime]);
        }
      });

      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].animeTitle, 'X');
      assert.equal(body.matches[0].episodeId, 9300502);
      assert.equal(body.matches[0].isFavorite, true);
    });

    await t.test('H 收藏联动：映射命中用原始标题季查收藏', async () => {
      const { body } = await runMatch({
        table: '原始剧 S05E01->目标剧 S01E01',
        body: { fileName: '原始剧 S05E01' },
        clientIp: 'h2-ip',
        epCount: 70,
        prepare: () => {
          const favoriteAnime = createFavoriteAnime('原始剧', 70, 930060);
          const { links, ...favoriteResult } = favoriteAnime;
          addFavorite('原始剧_S5', [favoriteResult], [favoriteAnime]);
        }
      });

      // 映射目标标题是"目标剧"，收藏键是"原始剧_S5"：命中说明查收藏用的是原始标题 + 原始季
      assert.equal(body.isMatched, true);
      assert.equal(body.matches[0].animeTitle, '目标剧');
      assert.equal(body.matches[0].episodeId, 9300031);
      assert.equal(body.matches[0].isFavorite, true);
      // 对照：收藏键换成一个既不等于原始标题季、也不等于映射目标的键时不应带 isFavorite
      const unmatchedFavorite = await runMatch({
        table: '原始剧 S05E01->目标剧 S01E01',
        body: { fileName: '原始剧 S05E01' },
        clientIp: 'h3-ip',
        epCount: 70,
        prepare: () => {
          const favoriteAnime = createFavoriteAnime('无关剧', 70, 930060);
          const { links, ...favoriteResult } = favoriteAnime;
          addFavorite('无关剧_S5', [favoriteResult], [favoriteAnime]);
        }
      });
      assert.equal(unmatchedFavorite.body.isMatched, true);
      assert.equal('isFavorite' in unmatchedFavorite.body.matches[0], false);
    });

    await t.test('I 源搜索抛错：降级为未匹配且不抛异常', async () => {
      resetFavoriteState({ AUTO_MATCH_MAPPING_TABLE: '', LOG_LEVEL: 'error' });
      Globals.envs.sourceOrderArr = ['tencent'];
      Globals.requestHistory = new Map();
      Globals.aiValid = false;

      const failingSearch = async () => { throw new Error('mock 源搜索失败'); };
      TencentSource.prototype.search = failingSearch;

      try {
        const request = new Request('http://localhost/api/v2/match', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fileName: '无忧渡 S01E01' })
        });
        const response = await matchAnime(new URL(request.url), request, 'i-ip');
        const body = await parseResponse(response);

        assert.equal(response.status, 200);
        assert.equal(body.errorCode, 0);
        assert.equal(body.success, true);
        assert.equal(body.isMatched, false);
        assert.deepStrictEqual(body.matches, []);
        assert.equal(getLastSearch('i-ip'), undefined);
      } finally {
        TencentSource.prototype.search = originalSearch;
      }
    });
  } finally {
    TencentSource.prototype.search = originalSearch;
    TencentSource.prototype.handleAnimes = originalHandleAnimes;
    TencentSource.prototype.getComments = originalGetComments;
    AIClient.prototype.ask = originalAiAsk;
    Globals.aiValid = originalAiValid;
    Globals.aiMatchPrompt = originalAiMatchPrompt;
  }
});
