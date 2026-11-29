import { Globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import AIClient from '../../utils/ai-util.js';
import { setPreferForTitle } from '../../utils/cache-util.js';

export const MATCH_REGRESSION_SEED = 575;
export const MATCH_REGRESSION_COUNT = 3000;

export function createMatchRegressionScenarios() {
  let seed = MATCH_REGRESSION_SEED;
  const random = maximum => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % maximum;
  };
  const years = [null, 2010, 2017, 2024, 2025];
  const platforms = ['', 'qq', 'qiyi', 'imgo,qiyi,qq', 'dandan&bilibili1'];
  const scenarios = [];
  for (let index = 0; index < MATCH_REGRESSION_COUNT; index++) {
    const season = [0, 1, 2, 3, 10][random(5)];
    const episode = [0, 1, 2, 3, 4, 99][random(6)];
    const year = years[random(years.length)];
    const movie = index % 11 === 0;
    const fileName = '测试剧' + (year ? `.${year}` : '') + (movie ? '.1080p.mkv' : `.S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`);
    const animes = [];
    for (let ordinal = 0, count = 1 + random(7); ordinal < count; ordinal++) {
      const candidateYear = years[random(years.length)];
      const candidateSeason = [1, 2, 3, 10][random(4)];
      const prefix = ['测试剧', '测试剧外传', '其他剧', '測試劇'][random(4)];
      const title = prefix + (candidateSeason === 1 ? '' : ` 第${candidateSeason}季`) + (candidateYear ? `(${candidateYear})` : '') + '【TV】from tencent';
      const layout = random(5);
      const labels = [
        ['【qq】开篇', '【qq】后续'],
        ['【qq】第1集', '【qq】第3集'],
        ['【qiyi】第1集', '【qiyi】第2集', '【qiyi】第3集'],
        ['【qq】第1集', '【qiyi】第1集', '【qq】第2集'],
        ['【qq】第1集', '【qq】第2集', '【qq】第3集']
      ][layout];
      const type = random(8) === 0 ? 'movie' : 'tvseries';
      const aliases = random(4) === 0 ? ['测试剧'] : [];
      const animeId = 936000 + ordinal;
      animes.push({
        animeId,
        bangumiId: String(animeId),
        animeTitle: title,
        type,
        typeDescription: type === 'movie' ? '电影' : 'TV',
        imageUrl: 'https://example.com/favorite.jpg',
        startDate: '2026-01-01T00:00:00.000Z',
        episodeCount: labels.length,
        rating: 0,
        isFavorited: true,
        source: 'tencent',
        links: labels.map((label, linkIndex) => ({
          id: animeId * 10 + linkIndex + 1,
          url: `https://v.qq.com/x/cover/favorite/ep${linkIndex + 1}.html`,
          title: label
        })),
        aliases
      });
    }
    const scenario = {
      fileName,
      animes,
      env: {
        PLATFORM_ORDER: platforms[random(platforms.length)],
        TITLE_PLATFORM_MAP: index % 7 === 0 ? '测试剧->qiyi' : ''
      },
      ai: index % 13 === 0,
      aiIndex: index % 26 === 0 ? 0 : null
    };
    if (index % 9 === 0) scenario.preference = ['测试剧', 936000, 'tencent', season, index % 18 === 0 ? '1:第1集' : null];
    if (index % 17 === 0) scenario.env.AUTO_MATCH_MAPPING_TABLE = '测试剧 S03E01 -> 测试剧 S02E01';
    scenarios.push(scenario);
  }
  return scenarios;
}

export function createMatchRegressionRunner(context, matchAnime) {
  let activeScenario;
  let calls;
  context.mock.method(globalThis, 'fetch', async () => {
    calls.network++;
    throw new Error('匹配回归矩阵禁止真实网络请求');
  });
  context.mock.method(TencentSource.prototype, 'search', async keyword => {
    calls.search.push(keyword);
    return [{}];
  });
  context.mock.method(TencentSource.prototype, 'handleAnimes', async (_source, _title, results, details) => {
    calls.details++;
    for (const anime of activeScenario.animes) {
      results.push(anime);
      details.set(String(anime.animeId), anime);
    }
  });
  context.mock.method(AIClient.prototype, 'ask', async () => {
    calls.ai++;
    return JSON.stringify({ animeIndex: activeScenario.aiIndex });
  });

  return async scenario => {
    activeScenario = structuredClone(scenario);
    calls = { search: [], details: 0, ai: 0, network: 0 };
    Globals.init({
      LOG_LEVEL: 'error', TITLE_TO_CHINESE: 'false', USE_BANGUMI_DATA: 'false', TMDB_API_KEY: '',
      ANIME_TITLE_SIMPLIFIED: 'false', TITLE_MAPPING_TABLE: '', TITLE_MAPPING_TABLE_URL: '',
      AUTO_MATCH_MAPPING_TABLE: '', AUTO_MATCH_MAPPING_TABLE_URL: '', TITLE_PLATFORM_MAP: '',
      PLATFORM_ORDER: '', REMEMBER_LAST_SELECT: 'true', ...activeScenario.env
    });
    Globals.animes = [];
    Globals.episodeIds = [];
    Globals.episodeNum = 10001;
    Globals.searchCache = new Map();
    Globals.commentCache = new Map();
    Globals.favoriteCache = new Map();
    Globals.requestHistory = new Map();
    Globals.lastSelectMap = new Map();
    Globals.remoteTitleMappingTable = new Map();
    Globals.logBuffer = [];
    Globals.localCacheValid = false;
    Globals.localCacheInitialized = false;
    Globals.queryCacheInitialized = false;
    Globals.queryCacheWritable = {};
    Globals.favoriteCacheWritable = {};
    Globals.localRedisValid = false;
    Globals.redisValid = false;
    Globals.envs.sourceOrderArr = ['tencent'];
    Globals.aiValid = activeScenario.ai;
    Globals.aiMatchPrompt = 'offline';
    if (activeScenario.preference) setPreferForTitle(...activeScenario.preference);
    const request = new Request('http://localhost/api/v2/match', {
      method: 'POST', body: JSON.stringify({ fileName: activeScenario.fileName })
    });
    const response = await matchAnime(new URL(request.url), request, 'match-regression');
    return { response: { status: response.status, body: await response.json() }, calls };
  };
}
