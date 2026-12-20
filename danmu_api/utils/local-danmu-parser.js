import { createHash } from 'node:crypto';
import { parseDanAny } from './dan-any.js';

const MAX_LINES = 200000;

export async function parseLocalDanmu(buffer, filename = '') {
  const rawBytes = buffer instanceof Uint8Array ? buffer : Buffer.from(buffer);
  if (!rawBytes.length) throw new Error('文件中没有有效弹幕');

  const parsed = await parseDanAny(rawBytes, { filename, maxLines: MAX_LINES });
  if (!parsed || !parsed.comments.length) throw new Error('文件中没有有效弹幕');
  return { comments: parsed.comments, errors: [], format: parsed.format };
}

export function normalizeLocalKey(value) {
  return String(value || '').normalize('NFKC').trim().toLowerCase()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ');
}

export function normalizeLocalYear(value) {
  const year = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isInteger(year) && year >= 1800 && year <= 3000 ? year : null;
}

export function normalizeLocalType(value) {
  const raw = normalizeLocalKey(value);
  if (!raw) return '';
  if (/^(movie|film|电影|劇場版|剧场版)$/.test(raw)) return 'movie';
  if (/^(tv|电视剧|電視劇|番剧|番劇|anime|动画|動畫|动漫|動漫|series)$/.test(raw)) return 'tv';
  if (/^(ova|oad)$/.test(raw)) return 'ova';
  if (/^(special|sp|特别篇|特別篇)$/.test(raw)) return 'special';
  return raw;
}

export function normalizeLocalEpisode(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim().toUpperCase();
  const match = text.match(/^(?:E|EP|第)?\s*(\d+)\s*(?:集|话|話)?$/);
  return match ? Number.parseInt(match[1], 10) : null;
}

export function normalizeLocalSeason(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 1;
  const match = String(value).trim().match(/^(?:S(?:EASON)?|第)?\s*(\d+)\s*(?:季)?$/i);
  const season = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(season) && season >= 0 ? season : null;
}

function localDanmuIdentity({ year, type, season = 1, episode = null }, cleanTitle) {
  const cleanYear = normalizeLocalYear(year);
  const cleanType = normalizeLocalType(type);
  const cleanSeason = normalizeLocalSeason(season);
  const cleanEpisode = normalizeLocalEpisode(episode);
  if (!cleanTitle) throw new Error('标题为必填项');
  if (cleanSeason === null) throw new Error('季数必须是 0 或正整数');
  const parts = [cleanTitle, cleanYear ?? 'any', cleanType || 'any'];
  if (cleanSeason !== 1) parts.push(`s${cleanSeason}`);
  parts.push(cleanEpisode ?? 'all');
  return parts.join('|');
}

export function buildLocalDanmuResourceKey(resource) {
  const identity = localDanmuIdentity(resource, normalizeLocalKey(resource.title));
  // 新键与历史键分开，避免任何新标题占用另一个作品留下的旧键。
  return `v2-${createHash('sha256').update(identity).digest('hex')}`;
}

export function buildLegacyLocalDanmuResourceKey(resource) {
  const title = String(resource.title || '').normalize('NFKC').replace(/\.[^.]+$/, '');
  const cleanTitle = normalizeLocalKey(title).slice(0, 180);
  return cleanTitle ? localDanmuIdentity(resource, cleanTitle) : null;
}

export function groupLocalDanmuResources(resources) {
  const groups = new Map();
  const legacyGroups = new Map();
  for (const resource of resources) {
    if (!resource?.resourceKey || !normalizeLocalKey(resource.title)) continue;
    const season = normalizeLocalSeason(resource.season);
    if (season === null) continue;
    const year = normalizeLocalYear(resource.year);
    const type = normalizeLocalType(resource.type);
    const groupKey = buildLocalDanmuResourceKey({ ...resource, season, episode: null });
    if (resource.resourceKey === buildLegacyLocalDanmuResourceKey(resource)) {
      const legacyKey = buildLegacyLocalDanmuResourceKey({ ...resource, season, episode: null });
      if (!legacyGroups.has(legacyKey)) legacyGroups.set(legacyKey, new Set());
      legacyGroups.get(legacyKey).add(groupKey);
    }
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        groupKey, title: String(resource.title).trim(), year, type, season,
        episodeCount: 0, count: 0, size: 0, updatedAt: '', episodes: [],
      });
    }
    const group = groups.get(groupKey);
    const { comments, ...meta } = resource;
    group.episodes.push({ ...meta, year, type, season, episode: normalizeLocalEpisode(resource.episode) });
    group.count += Number(resource.count) || 0;
    group.size += Number(resource.size) || 0;
    if (String(resource.updatedAt || '') > group.updatedAt) group.updatedAt = resource.updatedAt;
  }
  // 旧详情 ID 只留给仍能唯一确定归属的剧集。
  for (const [legacyKey, owners] of legacyGroups) {
    if (owners.size === 1) groups.get(owners.values().next().value).groupKey = legacyKey;
  }
  for (const group of groups.values()) {
    group.episodes.sort((a, b) => (a.episode ?? Infinity) - (b.episode ?? Infinity));
    group.episodeCount = group.episodes.length;
  }
  return [...groups.values()].sort((a, b) =>
    normalizeLocalKey(a.title).localeCompare(normalizeLocalKey(b.title), 'zh-CN') ||
    (b.year ?? 0) - (a.year ?? 0) || a.type.localeCompare(b.type) || a.season - b.season);
}
