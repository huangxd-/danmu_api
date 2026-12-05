import { convertChineseNumber, normalizeTitleForMatch, extractEpisodeNumberFromTitle, extractYear } from './common-util.js';

const excludedTitle = /剧场|劇場|电影|電影|特别|特別|外传|外傳|番外|休息时间|休憩時間|\b(?:movie|film|ova|oad|special|spin[- ]?off)\b/i;
const titleKey = value => normalizeTitleForMatch(value).replace(/\s+/g, '').toLowerCase();

// Part/cour/篇 are subdivisions, not seasons. Keep this stricter than source title parsing.
function parseSeasonTitle(value) {
  const title = String(value || '').replace(/\s*from\s+.+$/i, '').replace(/[（(](?:19|20)\d{2}[)）]|【[^】]*】/g, '').trim();
  const match = title.match(/第\s*([一二三四五六七八九十百\d]+)\s*[季期]|\b(?:season\s*|s)(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  return {
    season: match ? (match[1] ? convertChineseNumber(match[1]) : Number(match[2] || match[3])) : null,
    base: titleKey(match ? title.slice(0, match.index) : title),
    suffix: match ? title.slice(match.index + match[0].length).trim() : '',
    partOnly: !match && /\b(?:part|cour)\s*\d+|[前後后]半|[篇編]/i.test(title)
  };
}

function seasonIdentity(titles) {
  const parsed = titles.map(parseSeasonTitle);
  const seasons = new Set(parsed.map(t => t.season).filter(s => s !== null));
  return { parsed, season: seasons.size === 1 ? [...seasons][0] : null, conflict: seasons.size > 1 };
}

/** Build only unambiguous, contiguous seasons in a TMDB season-1 absolute numbering space. */
export function buildTmdbSeasonBoundaries(matches, { tvId = null } = {}) {
  const groups = new Map();
  for (const item of Array.isArray(matches) ? matches : []) {
    if (item?.matchedSiteKey !== 'tmdb' || (item.type && item.type !== 'tv') || excludedTitle.test(item.title || '')) continue;
    const site = String(item.siteId || '').match(/^tv\/(\d+)(?:\/season\/(\d+)\/episode\/(\d+))?$/);
    if (!site || (tvId !== null && String(tvId) !== site[1]) || (site[2] && Number(site[2]) !== 1)) continue;
    const key = `tv/${site[1]}`;
    if (!groups.has(key)) groups.set(key, []);
    const titles = [...new Set([item.title, ...(item.titles || [])].filter(Boolean))].sort();
    const identity = seasonIdentity(titles);
    // A bare series URL on a sequel duplicates the parent; it is not an episode-1 boundary.
    if (!site[3] && identity.season > 1 && !identity.conflict) continue;
    groups.get(key).push({ title: item.title, startEpisode: Number(site[3] || 1), titles, identity, year: Number(String(item.begin || '').slice(0, 4)) || null });
  }
  // Do not choose whichever unrelated TMDB ID happens to have the most entries.
  if (groups.size !== 1) return null;
  const [tmdbId, rows] = [...groups][0];
  const seasons = new Map();
  const titleStarts = new Map();
  for (const row of rows) {
    const { identity, startEpisode } = row;
    if (identity.conflict || !Number.isSafeInteger(startEpisode) || startEpisode < 1) return null;
    const identityKey = row.titles.map(titleKey).sort().join('|');
    if (titleStarts.has(identityKey) && titleStarts.get(identityKey) !== startEpisode) return null;
    titleStarts.set(identityKey, startEpisode);
    const order = identity.season ?? (startEpisode === 1 && !identity.parsed.some(t => t.partOnly) ? 1 : null);
    if (!Number.isSafeInteger(order) || order < 1) return null;
    if (!seasons.has(order)) seasons.set(order, []);
    seasons.get(order).push(row);
  }
  if (seasons.size < 2) return null;
  const result = [...seasons].sort(([a], [b]) => a - b).map(([order, parts]) => {
    const titles = [...new Set(parts.flatMap(p => p.titles))].sort();
    const startEpisode = Math.min(...parts.map(p => p.startEpisode));
    const firstPartTitles = [...new Set(parts.filter(p => p.startEpisode === startEpisode).flatMap(p => p.titles))].sort();
    const years = [...new Set(parts.filter(part => part.startEpisode === startEpisode).map(part => part.year).filter(Boolean))];
    return { order, startEpisode, title: titles[0], titles, firstPartTitles, tmdbId, years };
  });
  const baseTitles = new Set(seasons.get(1)?.flatMap(row => row.identity.parsed.map(t => t.base)));
  for (let i = 0; i < result.length; i++) {
    const current = result[i];
    const next = result[i + 1];
    if (current.order !== i + 1 || (i === 0 && current.startEpisode !== 1) || current.years.length > 1) return null;
    if (next && seasons.get(current.order).some(row => row.startEpisode >= next.startEpisode)) return null;
    if (seasons.get(current.order).some(row => row.startEpisode > current.startEpisode && !row.identity.parsed.some(t => t.suffix || t.partOnly))) return null;
    if (!seasons.get(current.order).some(row => row.identity.parsed.some(t => baseTitles.has(t.base)))) return null;
  }
  return result;
}

export function resolveTmdbEpisodeMapping(boundaries, season, episode) {
  if (season !== 1 || !Number.isSafeInteger(episode) || episode < 1 || !boundaries) return null;
  const boundary = boundaries.findLast(item => episode >= item.startEpisode);
  if (!boundary || boundary.order === 1) return null;
  return { season: boundary.order, episode: episode - boundary.startEpisode + 1, boundary };
}

/** Restrict automatic numbering to the same series and explicit real season, excluding spin-offs. */
export function matchesSeasonBoundary(anime, boundary) {
  if (!anime || /movie|ova|oad|special|电影|剧场|特[别別]/i.test(`${anime.type || ''} ${anime.typeDescription || ''}`)) return false;
  const identity = seasonIdentity([anime.animeTitle, ...(anime.aliases || [])].filter(Boolean));
  if (identity.conflict || identity.season !== boundary.order) return false;
  const bases = new Set(boundary.titles.map(parseSeasonTitle).filter(t => t.season === boundary.order).map(t => t.base));
  const primary = parseSeasonTitle(anime.animeTitle);
  if (primary.season !== boundary.order || !bases.has(primary.base)) return false;
  // Some sources retain the first cour's title while appending the rest of the season.
  // Its numbering starts at 1; later cours may restart at 1 and cannot be substituted.
  if (!primary.suffix) return true;
  return (boundary.firstPartTitles || []).some(title => {
    const first = parseSeasonTitle(title);
    return first.base === primary.base && first.season === primary.season && normalizeTitleForMatch(first.suffix) === normalizeTitleForMatch(primary.suffix);
  });
}

export function resolveRecoveryContext(matches, request) {
  if (!Number.isSafeInteger(request.season) || request.season < 1 || !Number.isSafeInteger(request.episode) || request.episode < 1) return null;
  const boundaries = buildTmdbSeasonBoundaries(matches);
  if (!boundaries) return null;
  const query = parseSeasonTitle(request.title);
  const bases = [...new Set(boundaries[0].titles.map(parseSeasonTitle).map(entry => entry.base))];
  if (!bases.includes(query.base) || query.partOnly || excludedTitle.test(request.title)) return null;
  let boundary = boundaries.find(entry => entry.order === request.season);
  if (!boundary) return null;
  const firstYear = boundaries[0].years[0] || null;
  if (request.year && request.year !== firstYear && request.year !== boundary.years[0]) return null;
  const absoluteEpisode = request.season === 1 ? request.episode : boundary.startEpisode + request.episode - 1;
  if (request.season === 1) {
    boundary = [...boundaries].reverse().find(entry => absoluteEpisode >= entry.startEpisode);
    if (boundary.order === 1) return null;
  }
  const next = boundaries.find(entry => entry.order === boundary.order + 1);
  if (next && absoluteEpisode >= next.startEpisode) return null;
  return { boundary, boundaries, bases, firstYear, absoluteEpisode, relativeEpisode: absoluteEpisode - boundary.startEpisode + 1, season: boundary.order, end: next ? next.startEpisode - 1 : null };
}

function readEpisodeNumber(episode) {
  const title = String(episode.episodeTitle || '').replace(/【[^】]*】/g, '').trim();
  if (excludedTitle.test(title) || /^(?:OP|ED|Opening|Ending)\b/i.test(title)) return { number: null, season: null };
  const scoped = title.match(/\bS(\d+)E(\d+)\b|第\s*(\d+)\s*季\s*第\s*(\d+)\s*[集话話回]/i);
  return scoped
    ? { number: Number(scoped[2] || scoped[4]), season: Number(scoped[1] || scoped[3]) }
    : { number: extractEpisodeNumberFromTitle(title) ?? (title.match(/[_\-.](\d+)$/) ? Number(title.match(/[_\-.](\d+)$/)[1]) : null), season: null };
}

export function inspectRecoveryCandidate(anime, episodes, context, request) {
  const primary = parseSeasonTitle(anime.animeTitle);
  const identity = seasonIdentity([anime.animeTitle, ...(anime.aliases || [])].filter(Boolean));
  const reject = reason => ({ reason, targets: [], provenWrong: false });
  if (anime.source === 'local' || identity.conflict || !context.bases.includes(primary.base) || primary.partOnly) return reject('作品身份不明确');
  if (primary.season === null && identity.season !== null) return reject('全集与别名季号存在歧义');
  const year = extractYear(anime.animeTitle) || Number(String(anime.startDate || '').slice(0, 4)) || null;
  const candidateBoundary = context.boundaries.find(entry => entry.order === primary.season) || context.boundary;
  const years = [context.firstYear, ...candidateBoundary.years].filter(Boolean);
  if (request.year && (!year || !years.length)) return reject('缺少版本年份证据');
  if (year && years.length && !years.includes(year)) return reject('版本年份不符');
  if (excludedTitle.test(`${anime.animeTitle} ${anime.type || ''} ${anime.typeDescription || ''}`)) return reject('非正片候选');
  if (primary.season !== null && primary.season !== context.season) return { ...reject('非目标季'), provenWrong: true };
  if (primary.suffix && !context.boundary.firstPartTitles.some(title => {
    const first = parseSeasonTitle(title);
    return first.base === primary.base && titleKey(first.suffix) === titleKey(primary.suffix);
  })) return reject('分段编号无证据');
  const rows = episodes.map(episode => ({ episode, ...readEpisodeNumber(episode) }));
  const numbered = rows.filter(row => Number.isSafeInteger(row.number) && row.number > 0);
  const numbers = [...new Set(numbered.map(row => row.number))].sort((left, right) => left - right);
  if (!numbers.length) return reject('无明确集号');
  const sequence = numbered.map(row => row.number);
  if (sequence.some((number, index) => index > 0 && number < sequence[index - 1])) return reject('编号出现重置');
  const first = numbers[0];
  const last = numbers[numbers.length - 1];
  const count = context.end === null ? null : context.end - context.boundary.startEpisode + 1;
  let mode = null;
  const relativeRange = first >= 1 && (count === null ? last < context.boundary.startEpisode : last <= count);
  const absoluteRange = first >= context.boundary.startEpisode && (context.end === null || last <= context.end);
  if (numbered.every(row => row.season === context.season)) {
    if (relativeRange !== absoluteRange) mode = relativeRange ? 'relative' : 'absolute';
    else if (relativeRange && absoluteRange) return reject('编号范围存在歧义');
  } else if (numbered.some(row => row.season !== null)) {
    return reject('分集季号冲突');
  } else if (primary.season === null) {
    if (first === 1 && last >= context.absoluteEpisode && numbers.length === last) mode = 'absolute';
  } else if (relativeRange !== absoluteRange) {
    mode = relativeRange ? 'relative' : 'absolute';
  }
  if (!mode) return reject('编号范围存在歧义');
  const target = mode === 'relative' ? context.relativeEpisode : context.absoluteEpisode;
  return { reason: `${mode}:${target}`, targets: numbered.filter(row => row.number === target).map(row => row.episode), mode, target, provenWrong: false };
}

export function isProvenWrongEpisode(inspection, episode) {
  const { number } = readEpisodeNumber(episode);
  return number !== null && (inspection.provenWrong || (inspection.mode && number !== inspection.target));
}
