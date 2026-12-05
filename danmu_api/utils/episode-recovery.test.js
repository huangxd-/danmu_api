import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveRecoveryContext,
  inspectRecoveryCandidate,
  isProvenWrongEpisode,
  buildTmdbSeasonBoundaries,
  resolveTmdbEpisodeMapping,
  matchesSeasonBoundary
} from './episode-mapping-util.js';

const fixture = JSON.parse(readFileSync(new URL('../test-fixtures/rezero-bangumi.json', import.meta.url)));
const matches = fixture.items.flatMap(item => item.sites.map(site => ({ ...item, titles: [item.title, ...Object.values(item.titleTranslate || {}).flat()], matchedSiteKey: site.site, siteId: site.id })));
const request = { title: 'Re：从零开始的异世界生活', season: 1, episode: 84, year: 2016 };
const context = resolveRecoveryContext(matches, request);
const anime = { animeTitle: `${request.title} 第四季(2026)`, type: 'tvseries', source: 'tencent' };
const episodes = (start, count) => Array.from({ length: count }, (_, index) => ({ episodeTitle: `第${start + index}集`, episodeId: start + index }));

test('recovery retains absolute and relative numbers and checks request identity/year', () => {
  assert.deepEqual([context.season, context.relativeEpisode, context.absoluteEpisode], [4, 18, 84]);
  const explicit = resolveRecoveryContext(matches, { ...request, season: 4, episode: 18 });
  assert.deepEqual([explicit.season, explicit.relativeEpisode, explicit.absoluteEpisode], [4, 18, 84]);
  assert.equal(resolveRecoveryContext(matches, { ...request, year: 2019 }), null);
  assert.equal(resolveRecoveryContext(matches, { ...request, title: '其他作品' }), null);
  assert.equal(resolveRecoveryContext(matches, { ...request, season: 0 }), null);
  assert.equal(resolveRecoveryContext(matches, { ...request, season: 2, episode: 26 }), null);
  const other = matches.map(item => ({ ...item, siteId: item.siteId.replace('65942', '123') }));
  assert.equal(resolveRecoveryContext([...matches, ...other], request), null);
});

test('recovery supports three proven numbering systems and refuses ambiguity', () => {
  assert.equal(inspectRecoveryCandidate(anime, episodes(1, 24), context, request).targets[0].episodeId, 18);
  assert.equal(inspectRecoveryCandidate(anime, episodes(67, 24), context, request).targets[0].episodeId, 84);
  const complete = { ...anime, animeTitle: `${request.title}(2016)` };
  assert.equal(inspectRecoveryCandidate(complete, episodes(1, 90), context, request).targets[0].episodeId, 84);
  assert.equal(inspectRecoveryCandidate({ ...complete, aliases: [`${request.title} 第三季`] }, episodes(1, 90), context, request).targets.length, 0);
  assert.equal(inspectRecoveryCandidate(anime, episodes(1, 90), context, request).targets.length, 0);
  for (const title of [`${request.title} 第四季 Part 2`, `${request.title} 第四季 夺还篇`, `${request.title} 外传 第四季`]) {
    assert.equal(inspectRecoveryCandidate({ ...anime, animeTitle: title }, episodes(1, 24), context, request).targets.length, 0);
  }
  assert.equal(inspectRecoveryCandidate({ ...anime, animeTitle: `${request.title} 第四季(2019)` }, episodes(1, 24), context, request).targets.length, 0);
  assert.equal(inspectRecoveryCandidate(anime, [{ episodeTitle: '重逢', episodeNumber: 18 }], context, request).targets.length, 0);
});

test('missing target never uses a list position or last episode; unknown evidence is not a veto', () => {
  for (const rows of [episodes(1, 17), episodes(1, 24).filter(row => row.episodeId !== 18)]) {
    const inspection = inspectRecoveryCandidate(anime, rows, context, request);
    assert.equal(inspection.targets.length, 0);
    assert.equal(isProvenWrongEpisode(inspection, { episodeTitle: '第17集' }), true);
    assert.equal(isProvenWrongEpisode(inspection, { episodeTitle: '第19集' }), true);
    assert.equal(isProvenWrongEpisode(inspection, { episodeTitle: '重逢' }), false);
  }
});

test('reset numbering is rejected while explicit scoped cumulative numbering is accepted', () => {
  const reset = [
    ...episodes(1, 12),
    ...episodes(1, 24)
  ];
  const resetResult = inspectRecoveryCandidate(anime, reset, context, request);
  assert.equal(resetResult.targets.length, 0);
  assert.equal(resetResult.reason, '编号出现重置');

  const scopedCumulative = Array.from({ length: 24 }, (_, index) => ({
    episodeTitle: `第4季 第${67 + index}集`,
    episodeId: 100 + index
  }));
  const scopedResult = inspectRecoveryCandidate(anime, scopedCumulative, context, request);
  assert.equal(scopedResult.mode, 'absolute');
  assert.equal(scopedResult.target, 84);
  assert.equal(scopedResult.targets[0].episodeId, 117);
});

test('distinct cour aliases may share an original title; conflicting identical records are rejected', () => {
  const row = (title, start, titles) => ({ title, titles, matchedSiteKey: 'tmdb', siteId: `tv/123/season/1/episode/${start}` });
  const base = row('Example', 1, ['Example']);
  const first = row('Example Season 2', 13, ['Example 第二季 前半部分']);
  const second = row('Example Season 2', 25, ['Example 第二季 后半部分']);
  assert.deepEqual(buildTmdbSeasonBoundaries([base, first, second]).map(entry => entry.startEpisode), [1, 13]);
  assert.equal(buildTmdbSeasonBoundaries([base, first, { ...first, siteId: 'tv/123/season/1/episode/14' }]), null);
});

test('TMDB boundaries merge Re:Zero cours and duplicate series links into real seasons', () => {
  const boundaries = buildTmdbSeasonBoundaries(matches);
  assert.deepEqual(boundaries.map(b => [b.order, b.startEpisode]), [[1, 1], [2, 26], [3, 51], [4, 67]]);
  for (const [absolute, season, episode] of [[25, 1, 25], [26, 2, 1], [27, 2, 2], [39, 2, 14], [40, 2, 15], [50, 2, 25], [51, 3, 1], [55, 3, 5], [66, 3, 16], [67, 4, 1], [68, 4, 2], [78, 4, 12], [84, 4, 18]]) {
    const mapped = resolveTmdbEpisodeMapping(boundaries, 1, absolute);
    if (season === 1) assert.equal(mapped, null);
    else assert.deepEqual([mapped.season, mapped.episode], [season, episode], `E${absolute}`);
  }
  assert.equal(resolveTmdbEpisodeMapping(boundaries, 4, 18), null);
  assert.equal(resolveTmdbEpisodeMapping(null, 1, 84), null);
  const fourth = boundaries[3];
  assert.equal(matchesSeasonBoundary({ animeTitle: 'Re：从零开始的异世界生活 第四季' }, fourth), true);
  assert.equal(matchesSeasonBoundary({ animeTitle: 'Re：从零开始的异世界生活 第四季 丧失篇' }, fourth), true);
  for (const suffix of [' Part 2', ' 休息时间', ' 夺还篇']) {
    assert.equal(matchesSeasonBoundary({ animeTitle: `Re：从零开始的异世界生活 第四季${suffix}`, aliases: ['Re：从零开始的异世界生活 第四季'] }, fourth), false);
  }
  for (const extra of ['休息时间 ', 'Part 2 ']) {
    assert.equal(matchesSeasonBoundary({ animeTitle: `Re：从零开始的异世界生活 ${extra}第四季`, aliases: ['Re：从零开始的异世界生活 第四季'] }, fourth), false);
  }
  assert.deepEqual(buildTmdbSeasonBoundaries([...matches].reverse()), boundaries);
});

test('TMDB boundaries reject ambiguous or incomplete evidence', () => {
  const row = (title, start, titles = [title], id = '65942') => ({
    title, titles, type: 'tv', matchedSiteKey: 'tmdb', siteId: start === 1 ? `tv/${id}` : `tv/${id}/season/1/episode/${start}`
  });
  const base = row('Example', 1);
  const second = row('Example 2nd Season', 26);
  assert.equal(buildTmdbSeasonBoundaries([base, row('Example Part 2', 26)]), null);
  assert.equal(buildTmdbSeasonBoundaries([base, row('Example Season 3', 51)]), null);
  assert.equal(buildTmdbSeasonBoundaries([base, second, row('Example Season 3', 26)]), null);
  assert.equal(buildTmdbSeasonBoundaries([base, row('Example Season 2', 26, ['Example Season 2', 'Example 第三季'])]), null);
  assert.equal(buildTmdbSeasonBoundaries([base, second, row('Example Season 2 Part 2', 60), row('Example Season 3', 51)]), null);
  assert.equal(buildTmdbSeasonBoundaries([base, second, { ...second, siteId: 'tv/65942/season/1/episode/29' }]), null);
  const other = [row('Other', 1, ['Other'], '123'), row('Other Season 2', 13, ['Other Season 2'], '123')];
  assert.equal(buildTmdbSeasonBoundaries([base, second, ...other]), null);
  assert.deepEqual(buildTmdbSeasonBoundaries([base, second, ...other], { tvId: 65942 }).map(b => b.startEpisode), [1, 26]);
  assert.equal(buildTmdbSeasonBoundaries([base, second], { tvId: 999 }), null);
  assert.equal(buildTmdbSeasonBoundaries([base, { ...second, siteId: 'tv/65942/season/2/episode/1' }]), null);
});
