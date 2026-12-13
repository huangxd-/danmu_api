import { simplized } from './zh-util.js';

export function platformTitleKey(title) {
  return simplized(String(title || '').normalize('NFKC')).trim().replace(/\s+/g, ' ').toLowerCase();
}

const sourceAliases = new Map([
  ['tencent', 'qq'],
  ['iqiyi', 'qiyi'],
  ['bilibili', 'bilibili1']
]);

const platformAliases = new Map([...sourceAliases].map(([source, platform]) => [platform, source]));

export function platformKey(source) {
  const key = source.trim().toLowerCase();
  return sourceAliases.get(key) || key;
}

// 集标题携带平台标识，落单补全等场景需要还原为源名做归属判定时使用
export function sourceKey(platform) {
  const key = platform.trim().toLowerCase();
  return platformAliases.get(key) || key;
}

export function normalizePlatformGroup(value, allowedPlatforms) {
  if (typeof value !== 'string' || !value) return '';
  const parts = value.split(/[&＆]/).map(platformKey);
  return parts.every(part => allowedPlatforms.includes(part)) ? [...new Set(parts)].join('&') : '';
}
