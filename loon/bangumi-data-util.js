// Loon 版 bangumi-data-util：构建时替换 danmu_api/utils/bangumi-data-util.js。
// Bangumi-Data 数据集（数 MB）不进 Loon 插件：查询恒为空结果，
// 上游源已返回的剧集与 metadata 补集逻辑不受影响（与 Forward 版同一裁剪）。

export const PRUNED_ITEM_FIELDS = ['title', 'type', 'sites', 'begin', 'end', 'titleTranslate', '_flatText'];

export function getBangumiDataGeneration() { return 0; }
export async function ensureBangumiDataReady() { return false; }
export function syncBangumiDataLifecycleOnConfigChange() {}
export function getBackgroundDownload() { return null; }
export function extendBangumiDownloadLifecycle() {}
export function isCacheFormatOutdated() { return false; }
export async function initBangumiData() { return false; }
export async function searchBangumiData() { return []; }
export function dedupeBangumiSearchResults(results) { return Array.isArray(results) ? results : []; }
export function clearBangumiDataCache() {}
