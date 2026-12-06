import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals, globals } from '../../configs/globals.js';
import {
  extractTitleSeasonEpisode,
  fallbackMatchAniAndEp,
  matchAniAndEp,
  resolveTitlePreference
} from '../../apis/dandan-api.js';

function buildAnime(animeId, animeTitle, { aliases = [], episodeCount = 2 } = {}) {
  return {
    animeId,
    bangumiId: String(animeId),
    animeTitle,
    aliases,
    source: 'tencent',
    links: Array.from({ length: episodeCount }, (_, index) => ({
      id: animeId * 10 + index + 1,
      title: `【qq】第${index + 1}集`,
      url: `test-${animeId}-${index + 1}`
    }))
  };
}

function detailStoreFor(...animes) {
  return new Map(animes.map(anime => [anime.animeId, anime]));
}

async function matchDirect(anime, query, { year = null, title = query } = {}) {
  return matchAniAndEp(0, 1, year, { animes: [anime] }, title, null, null, null, null, detailStoreFor(anime));
}

async function matchFallback(anime, query, { year = null, title = query } = {}) {
  return fallbackMatchAniAndEp({ animes: [anime] }, null, 0, 1, year, title, null, null, null, detailStoreFor(anime));
}

test('S00 direct and fallback match every explicit special marker', async () => {
  Globals.init({ LOG_LEVEL: 'error', REMEMBER_LAST_SELECT: 'false' });
  const cases = [
    ['OVA 后缀', 'Show OVA(2013)【OVA】from tencent'],
    ['OAD 后缀', 'Show OAD(2013)【OVA】from tencent'],
    ['SP 后缀', 'Show SP(2013)【OVA】from tencent'],
    ['Special 后缀', 'Show Special(2013)【OVA】from tencent'],
    ['特别篇后缀', 'Show 特别篇(2013)【OVA】from tencent'],
    ['特別篇后缀', 'Show 特別篇(2013)【OVA】from tencent'],
    ['番外后缀', 'Show 番外(2013)【OVA】from tencent'],
    ['番外篇后缀', 'Show 番外篇(2013)【OVA】from tencent'],
    ['年份后的类型标签', 'Show(2013)【OVA】from dandan'],
    ['特别篇序号', 'Show OVA 2(2013)【OVA】from tencent']
  ];

  for (const [index, [label, animeTitle]] of cases.entries()) {
    const anime = buildAnime(5100 + index, animeTitle);
    const direct = await matchDirect(anime, 'Show');
    const fallback = await matchFallback(anime, 'Show');
    assert.equal(direct.resAnime?.animeId, anime.animeId, `${label} direct 应命中`);
    assert.equal(direct.resEpisode?.episodeId, anime.links[0].id, `${label} direct 应取首集`);
    assert.equal(fallback.resAnime?.animeId, anime.animeId, `${label} fallback 应命中`);
    assert.equal(fallback.resEpisode?.episodeId, anime.links[0].id, `${label} fallback 应取首集`);
  }
});

test('S00 parsed query uses the base title for an explicit special candidate', async () => {
  Globals.init({ LOG_LEVEL: 'error', REMEMBER_LAST_SELECT: 'false' });
  const parsed = await extractTitleSeasonEpisode('Show OVA S00E01.mkv');
  assert.equal(parsed.title, 'Show OVA');
  assert.equal(parsed.season, 0);
  assert.equal(parsed.episode, 1);

  const anime = buildAnime(5200, 'Show【OVA】from tencent');
  const direct = await matchDirect(anime, parsed.title, { title: parsed.title });
  const fallback = await matchFallback(anime, parsed.title, { title: parsed.title });
  assert.equal(direct.resAnime?.animeId, anime.animeId);
  assert.equal(fallback.resAnime?.animeId, anime.animeId);
});

test('S00 rejects ordinary seasons and near-title candidates', async () => {
  Globals.init({ LOG_LEVEL: 'error', REMEMBER_LAST_SELECT: 'false' });
  const cases = [
    ['普通 TV', buildAnime(5300, 'Show(2013)【TV】from tencent')],
    ['第二季', buildAnime(5301, 'Show 第二季(2013)【TV】from tencent')],
    ['尾部 00', buildAnime(5302, 'Show 00(2013)【TV】from tencent')],
    ['不同基础剧名', buildAnime(5303, 'Other OVA(2013)【OVA】from tencent')],
    ['前缀相同的另一部特别篇', buildAnime(5305, 'Show Other OVA(2013)【OVA】from tencent')]
  ];

  for (const [label, anime] of cases) {
    const direct = await matchDirect(anime, 'Show');
    const fallback = await matchFallback(anime, 'Show');
    assert.equal(direct.resAnime, null, `${label} direct 不得冒充 S00`);
    assert.equal(fallback.resAnime, null, `${label} fallback 不得冒充 S00`);
  }

  const wrongYear = buildAnime(5304, 'Show OVA(2013)【OVA】from tencent');
  const directWrongYear = await matchDirect(wrongYear, 'Show', { year: 2024 });
  const fallbackWrongYear = await matchFallback(wrongYear, 'Show', { year: 2024 });
  assert.equal(directWrongYear.resAnime, null, '年份不符的特别篇不得命中');
  assert.equal(fallbackWrongYear.resAnime, null, 'fallback 年份不符的特别篇不得命中');
});

test('S00 title preference remains special-only', () => {
  Globals.init({ LOG_LEVEL: 'error', TITLE_PLATFORM_MAP: '' });
  const previous = globals.titlePlatformMap;
  globals.titlePlatformMap = new Map([['show', 'qq']]);
  try {
    const preference = resolveTitlePreference('Show', 'Show', 0, { episodeList: true });
    assert.equal(preference?.matches(buildAnime(5400, 'Show(2013)【TV】from qq')), false);
    assert.equal(preference?.matches(buildAnime(5401, 'Show 第二季(2017)【TV】from qq')), false);
    assert.equal(preference?.matches(buildAnime(5402, 'Show(2013)【OVA】from qq')), true);
    assert.equal(preference?.matches(buildAnime(5403, 'Show OVA(2013)【OVA】from qq')), true);
  } finally {
    globals.titlePlatformMap = previous;
  }
});
