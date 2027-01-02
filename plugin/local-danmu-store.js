// 插件共用层（Loon/Shadowrocket/Quantumult X）local-danmu-store：构建时替换 danmu_api/utils/local-danmu-store.js。
// 本地弹幕资源落 $persistentStore：索引键存元数据、每资源一键存本体。
// 容量上限（persistentStore 官方未公布上限，按 danmu-lite 真机经验收紧）：
// 单资源 600K 字符、总量 2M 字符、最多 100 个资源，超限明确报错不静默截断。
import { PLATFORM, PLATFORM_NAME } from './platform.js';
import { normalizeLocalKey, normalizeLocalType, normalizeLocalSeason } from '../danmu_api/utils/local-danmu-parser.js';
import { sha256 } from '../danmu_api/utils/codec-util.js';
import { readJson, writeJson, removeRaw, STORAGE_KEYS } from './storage.js';

const MAX_SINGLE_CHARS = 600_000;
const MAX_TOTAL_CHARS = 2_000_000;
const MAX_RESOURCES = 100;

const hashHex = text => sha256(encodeURIComponent(String(text))).map(byte => byte.toString(16).padStart(2, '0')).join('');
const dataKey = resourceKey => `local-danmu:data:${hashHex(resourceKey)}`;
export const localDanmuFileName = key => `${hashHex(key)}.json`;

const metadataOnly = resource => {
  if (!resource || typeof resource !== 'object') return resource;
  const { comments, ...meta } = resource;
  return meta;
};
const sortByUpdatedAt = resources => resources
  .slice()
  .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));

function readIndex() {
  const index = readJson(STORAGE_KEYS.localDanmuIndex, []);
  return Array.isArray(index) ? index.filter(item => item && item.resourceKey).map(metadataOnly) : [];
}

function writeIndex(index) {
  return writeJson(STORAGE_KEYS.localDanmuIndex, sortByUpdatedAt(index.map(metadataOnly)), 200_000);
}

export async function saveLocalDanmu(resource) {
  const payload = JSON.stringify(resource);
  if (payload.length > MAX_SINGLE_CHARS) {
    throw new Error(`解析结果超过 ${PLATFORM_NAME} 本地存储单资源限制 (${MAX_SINGLE_CHARS} 字符)，请拆分或减少弹幕量`);
  }
  const index = readIndex();
  const others = index.filter(item => item.resourceKey !== resource.resourceKey);
  if (others.length + 1 > MAX_RESOURCES) {
    throw new Error(`本地弹幕资源数量超过 ${PLATFORM_NAME} 上限 (${MAX_RESOURCES})，请先删除旧资源`);
  }
  const totalOthers = others.reduce((sum, item) => sum + (Number(item.storedChars) || 0), 0);
  if (totalOthers + payload.length > MAX_TOTAL_CHARS) {
    throw new Error(`本地弹幕总量超过 ${PLATFORM_NAME} 上限 (${MAX_TOTAL_CHARS} 字符)，请先删除旧资源`);
  }
  if (!writeJson(dataKey(resource.resourceKey), resource, MAX_SINGLE_CHARS)) {
    throw new Error('弹幕数据保存失败，请重试');
  }
  const meta = { ...metadataOnly(resource), storedChars: payload.length };
  if (!writeIndex([...others, meta])) {
    throw new Error('弹幕索引保存失败，请重试');
  }
  return resource;
}

export async function getLocalDanmu(resourceKey, { forWrite = false } = {}) {
  const resource = readJson(dataKey(resourceKey), null);
  if (forWrite && resource !== null && !resource?.resourceKey) {
    throw new Error('无法读取已有弹幕资源，请重试');
  }
  return resource || null;
}

export async function listLocalDanmu() {
  return sortByUpdatedAt(readIndex());
}

export async function removeLocalDanmu(resourceKey) {
  const index = readIndex().filter(item => item.resourceKey !== resourceKey);
  writeIndex(index);
  removeRaw(dataKey(resourceKey));
}

export async function findLocalDanmu(criteria = {}) {
  const all = await listLocalDanmu();
  const title = normalizeLocalKey(criteria.title);
  const year = criteria.year == null ? null : Number(criteria.year);
  const type = normalizeLocalType(criteria.type);
  const season = normalizeLocalSeason(criteria.season);
  const episode = criteria.episode == null ? null : Number(criteria.episode);
  const videoId = String(criteria.videoId || '').trim();
  return all.map(resource => {
    if (videoId && resource.videoId && String(resource.videoId) === videoId) return { resource, score: 100 };
    if (!title || normalizeLocalKey(resource.title) !== title) return null;
    if (season === null || normalizeLocalSeason(resource.season) !== season) return null;
    if (resource.year != null && year !== null && Number(resource.year) !== year) return null;
    if (resource.type && type && normalizeLocalType(resource.type) !== type) return null;
    const storedEpisode = resource.episode == null ? null : Number(resource.episode);
    if (storedEpisode !== null && episode !== null && episode !== storedEpisode) return null;
    if (storedEpisode !== null && episode === null) return null;
    return { resource, score: 10 + (resource.year != null && year !== null ? 3 : 0) + (resource.type && type ? 2 : 0) + (storedEpisode !== null ? 5 : 0) };
  }).filter(Boolean).sort((a, b) => b.score - a.score)[0]?.resource || null;
}
