import { globals } from '../danmu_api/configs/globals.js';
import { Anime } from '../danmu_api/models/dandan-model.js';

function allocateEpisode(url, title) {
  const existing = globals.episodeIds.find(ep => ep.url === url);
  if (existing) {
    if (title && !existing.title) existing.title = title;
    return existing;
  }
  const ep = { id: ++globals.episodeNum, url, title: title || '' };
  globals.episodeIds.push(ep);
  return ep;
}

export function addAnime(anime, detailStore = null) {
  const normalized = Anime.fromJson(anime);
  if (!Array.isArray(normalized.links)) return false;

  const newLinks = [];
  for (const link of normalized.links) {
    if (link && link.url) {
      newLinks.push(allocateEpisode(link.url, link.title));
    }
  }

  const animeCopy = Anime.fromJson({ ...normalized, links: newLinks });
  if (detailStore instanceof Map && animeCopy.animeId !== undefined) {
    detailStore.set(String(animeCopy.animeId), animeCopy);
  }
  const idx = globals.animes.findIndex(a => a.animeId === animeCopy.animeId);
  if (idx !== -1) globals.animes.splice(idx, 1);
  globals.animes.push(animeCopy);
  return true;
}

export function removeEarliestAnime() {
  if (globals.animes.length > globals.MAX_ANIMES) {
    globals.animes.shift();
  }
}

export function findAnimeById(animeId) {
  const idStr = String(animeId);
  return globals.animes.find(a => String(a.animeId) === idStr || String(a.bangumiId) === idStr) || null;
}

export function findEpisodeById(episodeId) {
  const idStr = String(episodeId);
  const direct = globals.episodeIds.find(ep => String(ep.id) === idStr);
  if (direct) return direct;
  for (const anime of globals.animes) {
    for (const link of anime.links || []) {
      if (String(link.id) === idStr) return link;
    }
  }
  return null;
}
