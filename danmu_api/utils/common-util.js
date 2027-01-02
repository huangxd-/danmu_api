import { globals } from '../configs/globals.js';
import { recordTitleDecision } from './pipeline-trace.js';
import { sourceLogContext } from './http-util.js';
import { log } from './log-util.js'
import { simplized } from './zh-util.js';
import { normalizePlatformGroup } from './platform-util.js';
import { createCompatRegExp } from './regexp-compat.js';

// =====================
// 通用工具方法
// =====================

const SOURCE_SUFFIX_PATTERN = createCompatRegExp(
  String.raw`(?<![A-Za-z])from\s+(?:360|vod|tmdb|douban|tencent|youku|iqiyi|imgo|bilibili1?|migu|renren|hanjutv|sohu|leshi|xigua|maiduidui|aiyifan|hongguo|dongmanguo|jcy|dandan|bahamut|animeko|lanerc|5dm|custom|local)\s*$`,
  'i',
  String.raw`from\s+(?:360|vod|tmdb|douban|tencent|youku|iqiyi|imgo|bilibili1?|migu|renren|hanjutv|sohu|leshi|xigua|maiduidui|aiyifan|hongguo|dongmanguo|jcy|dandan|bahamut|animeko|lanerc|5dm|custom|local)\s*$`,
);
const SPECIAL_SEASON_SUFFIX_PATTERN = createCompatRegExp(
  String.raw`(?:特别篇|特別篇|番外篇?|(?<![A-Za-z])(?:OVA|OAD|SP|Specials?))\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])?$`,
  'i',
  String.raw`(?:特别篇|特別篇|番外篇?|(?:OVA|OAD|SP|Specials?))\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])?$`,
);
const SPECIAL_SEASON_LABEL_PATTERN = /^(?:(?:OVA|OAD|SP|Specials?)(?:动画|篇)?|特别篇|特別篇|番外篇?)\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ])?$/i;

function hasSpecialSeasonLabel(text) {
  for (const match of String(text || '').matchAll(/【([^】]+)】/g)) {
    if (SPECIAL_SEASON_LABEL_PATTERN.test(match[1].trim())) return true;
  }
  return false;
}

function stripSeasonMarkerDecorations(text) {
  let value = String(text || '').trim();
  let changed = true;
  while (changed) {
    changed = false;
    const next = value
      .replace(/【[^】]*】\s*from\s+\S+\s*$/i, '')
      .replace(SOURCE_SUFFIX_PATTERN, '')
      .replace(/\s*【[^】]*】\s*$/g, '')
      .replace(/\s*[（(]\s*(?:(?:19|20)\d{2}|N\/A)\s*[)）]\s*$/i, '');
    if (next !== value) {
      value = next.trim();
      changed = true;
    }
  }
  return value;
}

// 打印数据前200个字符
export function printFirst200Chars(data) {
  let dataToPrint;

  if (typeof data === 'string') {
    dataToPrint = data;  // 如果是字符串，直接使用
  } else if (Array.isArray(data)) {
    dataToPrint = JSON.stringify(data);  // 如果是数组，转为字符串
  } else if (typeof data === 'object') {
    dataToPrint = JSON.stringify(data);  // 如果是对象，转为字符串
  } else {
    log("error", "[system] [common] Unsupported data type");
    return;
  }

  log("info", "[system] [common]", dataToPrint.slice(0, 200));  // 打印前200个字符
}

// 正则表达式：提取episode标题中的内容
export const extractEpisodeTitle = (title) => {
  const match = title.match(/【(.*?)】/);  // 匹配【】中的内容
  return match ? match[1] : null;  // 返回方括号中的内容，若没有匹配到，则返回null
};

export function stripEpisodePlatform(title) {
  return title.replace(/^【[^】]+】\s*/, '').trim();
}

// 正则表达式：提取anime标题中的内容
export const extractAnimeTitle = (str) => str.split('(')[0].trim();

// 提取年份的辅助函数
export function extractYear(animeTitle) {
  const match = animeTitle.match(/\((\d{4})\)/);
  return match ? parseInt(match[1]) : null;
}

// 搜索词尾部的年份标识：括号年份或分隔符后的 4 位年份
// 年份上限动态取当前年份 +2：既不因写死上限在远期失效，也不会把「赛博朋克 2077」「银翼杀手 2049」这类作品名数字当作年份
// 纯数字标题 2077、正文数字 测试剧2020 仍因缺少括号/分隔符而不被识别
const QUERY_YEAR_EXTRACT_SOURCE = String.raw`(?:[\(\（]\s*((?:19|20)\d{2})\s*[\)\）]|(?:^|[\s._-])((?:19|20)\d{2}))\s*$`;
// 模式无 lookbehind，可直接用原生正则构造；提取与剥离共用同一条带捕获组的模式
const QUERY_YEAR_PATTERN = new RegExp(QUERY_YEAR_EXTRACT_SOURCE);

// 搜索词年份允许的最大值（含），供远期作品年份识别，同时挡住 2049/2077 等数字标题
export function currentQueryYearCap() {
  return new Date().getFullYear() + 2;
}

function matchQueryYearToken(text) {
  const raw = String(text ?? '');
  const match = raw.match(QUERY_YEAR_PATTERN);
  if (!match) return null;
  const year = Number(match[1] || match[2]);
  if (year > currentQueryYearCap()) return null;
  return { year, index: match.index, raw };
}

// 候选标题中的年份（兼容半角/全角括号），源站格式通常为「剧名(年份)【类型】from 源」
const CANDIDATE_YEAR_PATTERN = /[（(]\s*((?:19|20)\d{2})\s*[)）]/;

export function candidateYearOf(title) {
  const match = String(title ?? '').match(CANDIDATE_YEAR_PATTERN);
  return match ? Number(match[1]) : null;
}

export function extractQueryYear(text) {
  const match = matchQueryYearToken(text);
  if (!match) return null;
  // 剥离后为空说明搜索词本身就是纯年份标题（如 1917），不能当作年份过滤条件
  if (!match.raw.slice(0, match.index).replace(/[\s._-]+$/, '').trim()) return null;
  return match.year;
}

export function stripQueryYear(text) {
  const match = matchQueryYearToken(text);
  const stripped = match ? match.raw.slice(0, match.index) : String(text ?? '');
  return stripped.replace(/[\s._-]+$/, '').trim();
}

// 任意位置的年份（非末尾兜底用）：只剥离不超过动态上限的年份，避免「赛博朋克 2077 第二季」中的作品名数字被误删
const ANYWHERE_QUERY_YEAR_PATTERN = new RegExp(String.raw`[\(\（]\s*((?:19|20)\d{2})\s*[\)\）]|(?:^|[\s._-])((?:19|20)\d{2})(?!\d)`, 'g');

export function stripAnywhereQueryYear(text) {
  const raw = String(text ?? '');
  const cap = currentQueryYearCap();
  const stripped = raw.replace(ANYWHERE_QUERY_YEAR_PATTERN, (token, bracketYear, separatorYear) => {
    const year = Number(bracketYear || separatorYear);
    if (year > cap) return token;
    // 保留年份前的分隔符会被后续 trim 统一清理，这里直接移除整个年份标记
    return '';
  }).replace(/\s+/g, ' ').trim();
  return stripped;
}

// 查询年份与候选年份一致性：候选无年份无法排除时保留；续季（season > 1）候选年份通常晚于首播/查询年份，允许 >= 查询年份
export function matchesQueryYear(title, queryYear, season = null) {
  if (queryYear == null) return true;
  const candidateYear = candidateYearOf(title);
  if (candidateYear === null) return true;
  if (candidateYear === queryYear) return true;
  return Number(season) > 1 && candidateYear >= queryYear;
}

// 剥离候选标题尾部的「(年份)」与「【类型】from 源」，供严格匹配对比
const CANDIDATE_RELEASE_SUFFIX_PATTERN = /(?:[（(]\s*(?:19|20)\d{2}\s*[)）]|【[^】]*】\s*from\s+\S+)\s*$/i;

export function stripCandidateReleaseSuffix(title) {
  let text = String(title ?? '').trim();
  for (let i = 0; i < 2; i++) {
    const next = text.replace(CANDIDATE_RELEASE_SUFFIX_PATTERN, '').trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

// 语言版本词表：中文配音分组、字幕标识与日文音轨标识，bangumi-data 站点分发与标题标注共用同一份定义
export const LANG_CN_MANDARIN = '普通[话話]|[国國][语語]|中文配音|中配|中文';
export const LANG_CN_CANTONESE = '[粤粵][语語]配音|[粤粵]配|[粤粵][语語]';
export const LANG_CN_TAIWANESE = '[台臺]配|[台臺][语語]';
export const LANG_CN_HONGKONG = '港配|港[语語]';
export const LANG_CN_SUBTITLE = '字幕|助[听聽]';
export const LANG_JP_SOURCE = '日[语語]|日配|原版|原[声聲]';

// 日文配音版本标识：不含原始音轨
const LANG_JP_DUB = '日[语語]配音|日配';

// 完整版本标识正则：含字幕、助听与裸「日语/中文」等词，用于识别站点配音版本名
export const LANGUAGE_VERSION_REGEX = new RegExp(
  `(?:${LANG_CN_MANDARIN}|${LANG_CN_CANTONESE}|${LANG_CN_TAIWANESE}|${LANG_CN_HONGKONG}|${LANG_CN_SUBTITLE}|${LANG_JP_SOURCE})(?:版)?`
);

// 标题标注专用词表：只收明确版本词，避免剧情标题里的「日语」「国语」等普通词被误判为版本
const DUB_VERSION_LABEL_PATTERN = /(普通[话話]|[国國][语語](?:版|配音)|中文配音|中配(?:版)?|[粤粵][语語](?:版|配音)|[粤粵]配|[台臺][语語](?:版|配音)|[台臺]配|港配|港[语語](?:版|配音)|日[语語](?:配音|版)|日配|原版|原[声聲])/;

// 提取标题中的配音版本标识（如「中配」「普通话」「日语版」），未标注时返回 null
export function extractDubVersionLabel(title) {
  const match = String(title || '').match(DUB_VERSION_LABEL_PATTERN);
  return match ? match[0] : null;
}

// 平台报文标注了配音版本而标题未标注时，把标注补进标题；两处均已标注或平台未标注时保持原样
export function withDubVersionLabel(title, platformText) {
  const current = extractDubVersionLabel(title);
  const platform = extractDubVersionLabel(platformText);
  if (current || !platform) return title;
  return `${String(title || '').trim()}（${platform}）`;
}

// 去掉标题中的配音版本标注，保留其余文字；未标注时原样返回
export function stripDubVersionLabel(title) {
  const text = String(title || '');
  const label = extractDubVersionLabel(text);
  if (!label) return text.trim();
  return text.replace(label, '').replace(/[（(]\s*[)）]/g, '').replace(/\s{2,}/g, ' ').trim();
}

// 配音版本标识及其正则：合并判定按语言归一，普通话与国语同为国语，港配与粤语同为粤语
const LANG_DUB_LABELS = [
  { label: '国语', source: LANG_CN_MANDARIN },
  { label: '粤语', source: `${LANG_CN_CANTONESE}|${LANG_CN_HONGKONG}` },
  { label: '台配', source: LANG_CN_TAIWANESE },
  { label: '日语', source: LANG_JP_DUB },
].map(({ label, source }) => ({ label, regex: new RegExp(source) }));

/**
 * 配音版本标识的归一名称，供源合并的版本隔离使用（合并未配置时不参与流程）
 * @param {string} title - 条目标题
 * @returns {string|null} 国语 / 粤语 / 台配 / 日语，无配音标识时为 null
 */
export function getDubVersionLabel(title) {
  const text = String(title || '');
  for (const { label, regex } of LANG_DUB_LABELS) {
    if (regex.test(text)) return label;
  }
  return null;
}

// 展示名称：版本标识统一加「版」后缀
const DUB_DISPLAY_LABELS = { 国语: '国语版', 粤语: '粤语版', 台配: '台配版', 日语: '日语版' };

// 原始音轨标识：只去掉标识，不追加版本名
const DUB_SOURCE_PATTERN = /原版|原[声聲]/;

// 版本标识的书写形态词表：由语言词表组合，覆盖中配、国配、粤配、台配、日配与原始音轨
const DUB_LABEL_TERMS = `(?:${LANG_CN_MANDARIN}|[国國]配|${LANG_CN_CANTONESE}|${LANG_CN_HONGKONG}|${LANG_CN_TAIWANESE}|${LANG_JP_DUB}|日[语語]|原版|原[声聲])`;

// 括号内整体为版本标识（（中配）、（粤语版）、[日语版]），括号内有其它文字时不处理
const DUB_LABEL_ENCLOSED = new RegExp(`[（(\\[]\\s*(${DUB_LABEL_TERMS})(?:版|配音)?\\s*[）)\\]]`, 'g');

// 标题末尾空格后的版本标识，版本后允许跟地区括号（「 粤配版（港澳台）」）
const DUB_LABEL_TRAILING = new RegExp(`\\s+(${DUB_LABEL_TERMS})(?:版|配音)?((?:（[^）]*）|\\([^)]*\\))?)$`);

/**
 * 把标题中的配音版本标识统一为全角括号加「版」后缀（如「（国语版）」）
 * 只处理括号内整体为版本标识或标题末尾空格后的标识，原始音轨只去掉标识不追加；
 * 正文中的同名文字不改写，重复调用结果不变
 * @param {string} title - 条目标题
 * @returns {string} 统一格式的标题
 */
export function formatDubVersionTitle(title) {
  const text = String(title || '');
  let label = null;

  const identify = candidate => {
    const dub = getDubVersionLabel(candidate);
    if (dub) return dub;
    // 「国配」是国语配音的简称，与中配同为国语
    if (/[国國]配/.test(candidate)) return '国语';
    // 「日语版」「日语」是语言标识：日番是原始音轨，美国电影的「日语」是日语配音，展示上都归为日语
    if (/日[语語]/.test(candidate)) return '日语';
    return DUB_SOURCE_PATTERN.test(candidate) ? '原声' : null;
  };

  let cleaned = text.replace(DUB_LABEL_ENCLOSED, match => {
    const inner = match.replace(/^[（(\\[]/, '').replace(/[）)\\]]$/, '');
    const found = identify(inner);
    if (!found) return match;
    label = label || found;
    return '';
  });
  cleaned = cleaned.replace(/[（(]\s*[)）]/g, '').replace(/\s{2,}/g, ' ').trim();

  const trailing = cleaned.match(DUB_LABEL_TRAILING);
  if (trailing) {
    const found = identify(trailing[1]);
    if (found) {
      label = label || found;
      cleaned = cleaned.replace(DUB_LABEL_TRAILING, trailing[2] || '').trim();
    }
  }

  if (!label) return text;
  if (label === '原声') return cleaned;
  return `${cleaned}（${DUB_DISPLAY_LABELS[label] || label}）`;
}

export function convertChineseNumber(chineseNumber) {
  // 如果是阿拉伯数字，直接转换
  if (/^\d+$/.test(chineseNumber)) {
    return Number(chineseNumber);
  }

  // 中文数字映射（简体+繁体）
  const digits = {
    // 简体
    '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5,
    '六': 6, '七': 7, '八': 8, '九': 9,
    // 繁体
    '壹': 1, '貳': 2, '參': 3, '肆': 4, '伍': 5,
    '陸': 6, '柒': 7, '捌': 8, '玖': 9
  };

  // 单位映射（简体+繁体）
  const units = {
    // 简体
    '十': 10, '百': 100, '千': 1000,
    // 繁体
    '拾': 10, '佰': 100, '仟': 1000
  };

  let result = 0;
  let current = 0;
  let lastUnit = 1;

  for (let i = 0; i < chineseNumber.length; i++) {
    const char = chineseNumber[i];

    if (digits[char] !== undefined) {
      // 数字
      current = digits[char];
    } else if (units[char] !== undefined) {
      // 单位
      const unit = units[char];

      if (current === 0) current = 1;

      if (unit >= lastUnit) {
        // 更大的单位，重置结果
        result = current * unit;
      } else {
        // 更小的单位，累加到结果
        result += current * unit;
      }

      lastUnit = unit;
      current = 0;
    }
  }

  // 处理最后的个位数
  if (current > 0) {
    result += current;
  }

  return result;
}

// 解析fileName，提取动漫名称和平台偏好
export function parseFileName(fileName) {
  if (!fileName || typeof fileName !== 'string') {
    return { cleanFileName: '', preferredPlatform: '' };
  }

  const atIndex = fileName.indexOf('@');
  if (atIndex === -1) {
    // 没有@符号，直接返回原文件名
    return { cleanFileName: fileName.trim(), preferredPlatform: '' };
  }

  // 找到@符号，需要分离平台标识
  const beforeAt = fileName.substring(0, atIndex).trim();
  const afterAt = fileName.substring(atIndex + 1).trim();

  // 检查@符号后面是否有季集信息（如 S01E01）
  const seasonEpisodeMatch = afterAt.match(/^([\w&＆]+)\s+(S\d+E\d+)$/);
  if (seasonEpisodeMatch) {
    // 格式：动漫名称@平台 S01E01
    const platform = seasonEpisodeMatch[1];
    const seasonEpisode = seasonEpisodeMatch[2];
    return {
      cleanFileName: `${beforeAt} ${seasonEpisode}`,
      preferredPlatform: normalizePlatformName(platform)
    };
  } else {
    // 检查@符号前面是否有季集信息
    const beforeAtMatch = beforeAt.match(/^(.+?)\s+(S\d+E\d+)$/);
    if (beforeAtMatch) {
      // 格式：动漫名称 S01E01@平台
      const title = beforeAtMatch[1];
      const seasonEpisode = beforeAtMatch[2];
      return {
        cleanFileName: `${title} ${seasonEpisode}`,
        preferredPlatform: normalizePlatformName(afterAt)
      };
    } else {
      // 格式：动漫名称@平台（没有季集信息）
      return {
        cleanFileName: beforeAt,
        preferredPlatform: normalizePlatformName(afterAt)
      };
    }
  }
}

// 将用户输入的平台名称映射为标准平台名称
function normalizePlatformName(inputPlatform) {
  return normalizePlatformGroup(inputPlatform, globals.allowedPlatforms);
}

// 根据指定平台创建动态平台顺序
export function createDynamicPlatformOrder(...preferredPlatforms) {
  const preferred = preferredPlatforms.map(normalizePlatformName).filter(Boolean);
  return [...new Set([...preferred, ...globals.platformOrderArr])];
}

/**
 * 净化搜索关键词（专门针对请求源阶段的温和版）
 * @param {string} str - 原始搜索词
 * @returns {string} 净化后的搜索词
 */
export function sanitizeSearchKeyword(str) {
  if (!str) return '';
  // 仅移除零宽字符、BOM等肉眼不可见的“幽灵字符”，保留空格和合法标点，确保源站搜索的命中率。
  return String(str).replace(/[\u200B-\u200F\uFEFF]/g, '').trim();
}

/**
 * 剔除标题中的非文字字符（空格、标点、符号），仅保留文字与数字
 * @param {string} str - 输入字符串
 * @returns {string} 剔除后的字符串
 */
export function stripNonTitleChars(str) {
  if (!str) return '';
  // 白名单模式：非白名单中的字符全部清理
  return String(str).replace(/[^\u4e00-\u9fa5\u3400-\u4DBF\u{20000}-\u{2EE5F}\u{30000}-\u{323AF}\u3040-\u30ff\uFF65-\uFF9F\uAC00-\uD7AFa-zA-Z0-9\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\u2160-\u217F\u0400-\u04FF\u00C0-\u024F\u0370-\u03FF]/gu, '');
}

// 归一化结果缓存：标题在搜索、匹配、合并链路中反复归一化，繁转简转换开销大，同输入直接复用
const titleNormalizeCache = new Map();
const TITLE_NORMALIZE_CACHE_MAX = 2000;

/**
 * 标题比对归一化：繁转简后再剔除非文字字符，使同一标题的繁简与格式差异不参与比对
 * @param {string} str - 输入字符串
 * @returns {string} 归一化后的字符串
 */
export function normalizeTitleForMatch(str) {
  if (!str) return '';
  const key = String(str);
  const cached = titleNormalizeCache.get(key);
  if (cached !== undefined) return cached;
  const normalized = stripNonTitleChars(simplized(key));
  if (titleNormalizeCache.size >= TITLE_NORMALIZE_CACHE_MAX) {
    // 超限时清空重来，避免维护完整的 LRU 结构
    titleNormalizeCache.clear();
  }
  titleNormalizeCache.set(key, normalized);
  return normalized;
}

/**
 * 严格标题匹配函数
 * @param {string} title - 动漫标题
 * @param {string} query - 搜索关键词
 * @param {number|null} parsedSeason - 请求中解析出的季度
 * @returns {boolean} 是否匹配
 */
export function strictTitleMatch(title, query, parsedSeason = null) {
  if (!title || !query) return false;

  // 剧名杂音清理：移除画质/配音/版本等杂音词，避免阻塞匹配
  const tagFilter = globals.titleNoiseFilter || null;
  const cleanTitle = tagFilter ? title.replace(tagFilter, '').trim() : title;
  const cleanQuery = tagFilter ? query.replace(tagFilter, '').trim() : query;

  const t = normalizeTitleForMatch(cleanTitle);
  const q = normalizeTitleForMatch(cleanQuery);
  const candidateSeason = getExplicitSeasonNumber(cleanTitle);
  // Season 00 只能匹配明确的特别篇标识；普通同名标题按第一季处理。
  if (parsedSeason !== null && Number(parsedSeason) === 0 && candidateSeason !== 0) return false;

  // 请求季号与标题明确写出的季号必须一致，即使是完整标题也不能绕过
  if (parsedSeason !== null && candidateSeason !== null && Number(candidateSeason) !== Number(parsedSeason)) return false;

  // 完全匹配
  if (t === q) return true;

  if (candidateSeason === 0) {
    const specialBase = stripSeasonMarkerDecorations(cleanTitle)
      .replace(SPECIAL_SEASON_SUFFIX_PATTERN, '')
      .trim();
    const queryBase = extractSeasonNumberFromAnimeTitle(cleanQuery).baseTitle || cleanQuery;
    if (normalizeTitleForMatch(specialBase) === normalizeTitleForMatch(queryBase)) return true;
  }

  // 标题以搜索词开头，且后面为季号或有效关键词时，允许严格匹配通过
  if (t.startsWith(q) && t.length > q.length) {
    const suffix = t.substring(q.length);
    const seasonPattern = /^(?:[\dⅡⅢⅣⅤⅥⅦⅧⅨⅩⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹ]|s\d+|Season\s*\d+|Part\s*\d+|第\d+|[第]?\s*[零一二三四五六七八九十]+\s*[季期部]|年番|合集|部(?!分)|部分|篇|剧场|完结|最终)/i;
    if (seasonPattern.test(suffix)) return true;
    if (/^(?:特别篇|特別篇|番外篇?|OVA|OAD|SP|Specials?)$/i.test(suffix)) return true;
  }

  return false;
}

/**
 * 从文本中提取明确的季度数字
 * 支持提取包含阿拉伯数字或中文数字的季度标识
 * @param {string} text 需要解析的文本
 * @returns {number|null} 提取出的季度数字，未匹配到时返回 null
 */
export function getExplicitSeasonNumber(text) {
  if (!text) return null;
  const match = text.match(/(?:第\s*([0-9一二三四五六七八九十百千万]+)\s*[季期部])|(?:S(?:eason)?\s*(\d+))|(?:Part\s*(\d+))/i);
  if (match) {
    const numStr = match[1] || match[2] || match[3];
    if (numStr) {
      return convertChineseNumber(numStr); 
    }
  }

  // Emby/Jellyfin 将特别篇保存为 Season 00；源站标题未必写 S00，
  // 因此把常见特别篇后缀统一归入第 0 季。
  if (hasSpecialSeasonLabel(text) || SPECIAL_SEASON_SUFFIX_PATTERN.test(stripSeasonMarkerDecorations(text))) {
    return 0;
  }
  return null;
}

export function extractSeasonZeroBaseTitle(text) {
  const baseTitle = extractSeasonNumberFromAnimeTitle(text).baseTitle || text;
  return normalizeTitleForMatch(
    stripSeasonMarkerDecorations(baseTitle).replace(SPECIAL_SEASON_SUFFIX_PATTERN, '').trim()
  );
}

/**
 * 标题匹配路由函数：支持严格模式，或 宽松模式下的"包含+相似度"混合策略
 * @param {string} title - 动漫标题
 * @param {string} query - 搜索关键词
 * @param {number|null} parsedSeason - 解析出的目标季度
 * @returns {boolean} 是否匹配
 */
// 标题判定的记录名：严格模式由 STRICT_TITLE_MATCH 决定，默认规则是代码内固定的包含匹配与相似度阈值；
// 跳过标题判定的放行分支复用同一组名称，使同一配置项的判定聚合在一处；
// 使用自有匹配规则的来源通过 label/mode 覆盖默认描述，严格模式下仍返回统一文案
export function titleDecisionMeta({ forceNonStrict = false, threshold = 0.8, label = '默认标题匹配（包含 / 相似度）', mode = null } = {}) {
  if (!forceNonStrict && globals.strictTitleMatch) {
    return { config: 'STRICT_TITLE_MATCH', label: '严格标题匹配', mode: '严格匹配（标题相等或搜索词开头加季号）' };
  }
  return { config: null, label, mode: mode || `包含匹配 + 相似度（阈值 ${threshold}）` };
}

/**
 * 预计算标题匹配中只依赖查询词与当前全局配置的判定数据
 * @param {string} query - 搜索关键词
 * @param {number|null} parsedSeason - 请求中解析出的季度
 * @param {boolean} forceNonStrict - 是否跳过严格模式与判定记录
 * @param {number} threshold - 相似度阈值
 * @returns {object} 供 titleMatchesPrepared 复用的预计算结果
 */
export function prepareTitleQuery(query, parsedSeason = null, forceNonStrict = false, threshold = 0.8) {
  const strictMode = !forceNonStrict && globals.strictTitleMatch;
  const decision = titleDecisionMeta({ forceNonStrict, threshold });
  const tagFilter = globals.titleNoiseFilter || null;
  const queryText = query == null ? '' : String(query);
  let q = '';
  let qList = [];
  let querySeason = null;
  let seasonZeroQueryBase = '';
  let yearQ = '';
  let titleHasYearQuery = false;
  let queryYear = null;

  if (queryText) {
    q = normalizeTitleForMatch(queryText).toLowerCase();
    qList = [q];

    querySeason = parsedSeason !== null ? parsedSeason : getExplicitSeasonNumber(queryText);
    seasonZeroQueryBase = querySeason === 0
      ? normalizeTitleForMatch(extractSeasonZeroBaseTitle(queryText)).toLowerCase()
      : '';

    // 查询词含季号时，将去季后的干净查询词加入候选池
    // 避免如"间谍过家家 第一季"因"第一季"三字不存在于源标题而导致包含匹配失败
    if (querySeason !== null && parsedSeason === null) {
      const seasonStripped = queryText.replace(/(?:season|s|第)\s*[0-9一二三四五六七八九十]+\s*(?:季|期|部(?!分))?/gi, '').trim();
      if (seasonStripped && seasonStripped !== queryText) {
        qList = [...new Set([...qList, normalizeTitleForMatch(seasonStripped).toLowerCase()])];
      }
    }

    // 查询词含杂音词时，将清理后的干净查询词加入候选池
    // 如"百花杀（真彩）"→ 追加"百花杀"，避免"真彩"二字导致包含匹配失败
    if (tagFilter) {
      const tagStripped = queryText.replace(tagFilter, '').trim();
      if (tagStripped && tagStripped !== queryText) {
        qList = [...new Set([...qList, normalizeTitleForMatch(tagStripped).toLowerCase()])];
      }
    }

    queryYear = extractQueryYear(queryText);
    const yearStripped = stripQueryYear(queryText);
    titleHasYearQuery = Boolean(yearStripped && yearStripped !== queryText);
    if (titleHasYearQuery) {
      const cleanYear = tagFilter ? yearStripped.replace(tagFilter, '').trim() : yearStripped;
      yearQ = normalizeTitleForMatch(cleanYear).toLowerCase();
      // 年份是过滤条件而非标题内容：去年份后的干净剧名也加入候选池，候选年份一致性由年份校验把关
      if (yearQ) qList = [...new Set([...qList, yearQ])];
    } else {
      // 年份不在末尾（如「某剧(2026)第二季」「某剧 2026 第二季」）时不做年份过滤，但保留旧兜底：剥离任意位置年份用于匹配
      // 兜底剥离与末尾年份共用动态上限，作品名中的远期数字（如「赛博朋克 2077 第二季」）不被剥离
      const anywhereStripped = stripAnywhereQueryYear(queryText);
      if (anywhereStripped && anywhereStripped !== queryText) {
        titleHasYearQuery = true;
        const cleanYear = tagFilter ? anywhereStripped.replace(tagFilter, '').trim() : anywhereStripped;
        yearQ = normalizeTitleForMatch(cleanYear).toLowerCase();
      }
    }
  }

  return {
    strictMode, decision, tagFilter, query, parsedSeason, queryText, q, qList,
    querySeason, seasonZeroQueryBase, yearQ, titleHasYearQuery, queryYear, forceNonStrict, threshold,
  };
}

/**
 * 使用预计算结果执行单个候选标题的匹配
 * @param {string} title - 动漫标题
 * @param {object} prepared - prepareTitleQuery 的返回值
 * @param {string|null} group - 候选分组名
 * @param {string} [normalizedTitle] - 调用方已算好的归一化小写标题
 * @returns {boolean} 是否匹配
 */
export function titleMatchesPrepared(title, prepared, group = null, normalizedTitle = undefined) {
  const {
    strictMode, decision, tagFilter, query, parsedSeason, queryText, qList,
    querySeason, seasonZeroQueryBase, yearQ, titleHasYearQuery, queryYear, forceNonStrict, threshold,
  } = prepared;
  // 偏好记录、跨季预筛等场景传入 forceNonStrict，不作为过滤判定登记
  const finish = (matched, reason) => {
    if (!forceNonStrict) {
      recordTitleDecision({
        ...decision, group, source: sourceLogContext.getStore() || '', query, value: title, matched, reason,
      });
    }
    return matched;
  };
  if (title == null || query == null) return finish(false, '标题或搜索词为空');

  const titleText = String(title);
  if (!titleText || !queryText) return finish(false, '标题或搜索词为空');

  // 年份校验：查询词带年份且候选标题有明确年份时，年份不一致直接拒绝（续季允许候选年份 >= 查询年份）
  const candidateYear = queryYear != null ? candidateYearOf(titleText) : null;
  if (queryYear != null && !matchesQueryYear(titleText, queryYear, querySeason)) {
    return finish(false, `年份校验：标题 ${candidateYear} 与查询 ${queryYear} 不一致`);
  }

  // 策略1：严格模式仅允许头部或完全匹配（forceNonStrict 为 true 时跳过，用于偏好记录等场景）
  if (strictMode) {
    const strictTitle = queryYear != null ? stripCandidateReleaseSuffix(titleText) : titleText;
    const strictQuery = queryYear != null ? stripQueryYear(queryText) : queryText;
    const matched = strictTitleMatch(strictTitle, strictQuery, parsedSeason);
    return finish(matched, matched ? '严格匹配：完全相等或搜索词开头加季号' : '严格匹配：标题不以搜索词开头');
  }

  // 剧名杂音清理：移除画质/配音/版本等杂音词，避免阻塞匹配
  const cleanTitle = tagFilter ? titleText.replace(tagFilter, '').trim() : titleText;

  // 预处理：统一繁简、移除干扰字符并转小写，消除书写变体与格式差异
  const t = normalizedTitle !== undefined ? normalizedTitle : normalizeTitleForMatch(cleanTitle).toLowerCase();

  // 季度特征校验：先于包含匹配执行，确保错误季度的标题不会因干净查询词误通过
  if (querySeason !== null) {
    const titleSeason = getExplicitSeasonNumber(titleText);

    if (querySeason > 1) {
      // 搜索指定续作(>1)时，仅当源标题明确包含季号时才校验季号一致性
      // 源标题无季号的不分季长剧不应被此规则拦截，交由上游源处理器决定
      if (titleSeason !== null && titleSeason !== querySeason) return finish(false, `季度校验：标题 S${titleSeason} 与查询 S${querySeason} 不一致`);
    } else if (querySeason === 1) {
      // 搜索第1季时，拦截明确标明为其他季度(如第2季、第3季)的结果
      if (titleSeason !== null && titleSeason !== 1) return finish(false, `季度校验：标题 S${titleSeason} 与查询 S1 不一致`);
    } else if (querySeason === 0) {
      // 第 0 季只接受明确标记为特别篇的结果，不能让无季号的第一季混入。
      if (titleSeason !== 0) return finish(false, '季度校验：仅接受明确标记为特别篇的候选');
      const titleBase = normalizeTitleForMatch(extractSeasonZeroBaseTitle(titleText)).toLowerCase();
      if (seasonZeroQueryBase && titleBase === seasonZeroQueryBase) {
        return finish(true, '季度校验：S00 基础剧名匹配');
      }
      return finish(false, '季度校验：S00 基础剧名不一致');
    }
  }

  // 策略2：包含匹配优先 (性能最优且准确，只要完整包含任意变种即匹配)
  if (qList.some(kw => t.includes(kw))) return finish(true, '包含匹配命中');

  // 策略3：相似度匹配 (阈值0.8)
  const simMatch = qList.some(kw => {
    // 长度差异过大，或纯英文/数字时，禁止使用相似度计算策略
    if (Math.abs(t.length - kw.length) > Math.max(t.length, kw.length) * 0.7 || /^[a-zA-Z0-9]+$/.test(kw)) {
      return false;
    }

    // 核心相似度计算：解决"和/与"等翻译差异
    let matchCount = 0;
    let tIndex = 0;

    for (const char of kw) {
      const foundIdx = t.indexOf(char, tIndex);
      if (foundIdx !== -1) {
        matchCount++;
        tIndex = foundIdx + 1;
      }
    }

    return (matchCount / kw.length) > threshold;
  });

  // 年份噪音兜底：前序策略均未命中时，尝试去年份后再次包含匹配
  // 如查询词含杂音年份"(2026)"但源标题不含，去年后可正常命中
  if (!simMatch && titleHasYearQuery) {
    // 仅当标题不含年份时才接受兜底，保留用户刻意用年份过滤的语义
    const titleHasYear = /[\(\（]\s*(?:19|20)\d{2}\s*[\)\）]|\b(?:19|20)\d{2}\b/.test(titleText);
    if (yearQ && t.includes(yearQ) && !titleHasYear) return finish(true, '去年份兜底命中');
  }

  return finish(simMatch, simMatch ? '相似度匹配命中' : '包含匹配与相似度匹配均未命中');
}

export function titleMatches(title, query, parsedSeason = null, forceNonStrict = false, threshold = 0.8, group = null) {
  return titleMatchesPrepared(title, prepareTitleQuery(query, parsedSeason, forceNonStrict, threshold), group);
}

/**
 * 数据类型校验
 * @param {*} value - 待校验的值
 * @param {string} expectedType - 期望类型（array / boolean / number / string）
 * @param {string} [fieldName] - 字段名，用于拼装错误信息，缺省时以值本身代替
 */
export function validateType(value, expectedType, fieldName) {
  const label = fieldName || `${value}`;
  const received = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (expectedType === "array") {
    if (!Array.isArray(value)) {
      throw new TypeError(`${label} 必须是一个数组，但传入的是 ${received}`);
    }
  } else if (expectedType === "boolean") {
    // 对于 boolean 类型，允许任何可转换为布尔值的类型（number, boolean）
    if (typeof value !== "boolean" && typeof value !== "number") {
      throw new TypeError(`${label} 必须是 boolean 或 number，但传入的是 ${received}`);
    }
  } else if (typeof value !== expectedType) {
    throw new TypeError(`${label} 必须是 ${expectedType}，但传入的是 ${received}`);
  }
}

// 从 animeTitle 中提取季数、纯剧名与剥去年份的完整标题
// fullTitle 保留季号等内容，供需要按完整片名匹配的场景使用（如偏移规则）
export function extractSeasonNumberFromAnimeTitle(animeTitle) {
  if (!animeTitle) return { season: null, baseTitle: null, fullTitle: null };
  // 先在原始标题上做拆分切除年份后缀，再去除非法字符
  const match = animeTitle.match(/^(.*?)\(\d{4}\)/);
  const rawTitleWithoutYear = match ? match[1].trim() : animeTitle.split("(")[0].trim();
  const titleWithoutYear = stripNonTitleChars(rawTitleWithoutYear);

  // 1) 明确季数标识：第X季/期/部
  const explicitSeasonMatch = titleWithoutYear.match(/第\s*([0-9一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+)\s*[季期部]/);
  if (explicitSeasonMatch) {
    return {
      season: convertChineseNumber(explicitSeasonMatch[1]),
      baseTitle: titleWithoutYear.replace(explicitSeasonMatch[0], "").trim(),
      fullTitle: titleWithoutYear,
    };
  }

  // 2) S2/Season 2
  const seasonMatch = titleWithoutYear.match(/(?:S(?:eason)?|Season)\s*(\d+)/i);
  if (seasonMatch) {
    return {
      season: parseInt(seasonMatch[1], 10),
      baseTitle: titleWithoutYear.replace(seasonMatch[0], "").trim(),
      fullTitle: titleWithoutYear,
    };
  }

  // 3) Part 2
  const partMatch = titleWithoutYear.match(/Part\s*(\d+)/i);
  if (partMatch) {
    return {
      season: parseInt(partMatch[1], 10),
      baseTitle: titleWithoutYear.replace(partMatch[0], "").trim(),
      fullTitle: titleWithoutYear,
    };
  }

  // 4) 特别篇/番外/OVA/OAD/SP/Special：统一映射为 Emby 的第 0 季。
  const seasonMarkerText = stripSeasonMarkerDecorations(rawTitleWithoutYear);
  const specialMatch = seasonMarkerText.match(SPECIAL_SEASON_SUFFIX_PATTERN);
  if (specialMatch || hasSpecialSeasonLabel(animeTitle)) {
    return {
      season: 0,
      baseTitle: stripNonTitleChars(seasonMarkerText.replace(SPECIAL_SEASON_SUFFIX_PATTERN, '').trim()),
      fullTitle: titleWithoutYear,
    };
  }

  // 5) 尾部阿拉伯数字（如"某某 2" 或 "某某2"，但不超过2位）
  const trailingNumber = titleWithoutYear.match(/(?:^|\s|[^\d])(\d{1,2})$/);
  if (trailingNumber) {
    const season = parseInt(trailingNumber[1], 10);
    // 尾部"00"等不合法的季号不视为季数标识（如"机动战士高达00"）
    if (season === 0) {
      return { season: null, baseTitle: titleWithoutYear, fullTitle: titleWithoutYear };
    }
    return {
      season,
      baseTitle: titleWithoutYear.slice(0, titleWithoutYear.lastIndexOf(trailingNumber[1])).trim(),
      fullTitle: titleWithoutYear,
    };
  }

  // 5) 尾部中文数字（如"某某二"）
  const trailingChinese = titleWithoutYear.match(/([一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+)$/);
  if (trailingChinese) {
    return {
      season: convertChineseNumber(trailingChinese[1]),
      baseTitle: titleWithoutYear.replace(trailingChinese[0], "").trim(),
      fullTitle: titleWithoutYear,
    };
  }

  // 6) 罗马数字季号（如"某某Ⅲ"、"某某 Ⅳ"），仅识别 Unicode 罗马数字字符（Ⅰ-Ⅻ）
  const romanMatch = titleWithoutYear.match(/[\u2160-\u216B]/);
  if (romanMatch) {
    return {
      season: romanMatch[0].codePointAt(0) - 0x2160 + 1,
      baseTitle: titleWithoutYear.replace(romanMatch[0], "").trim(),
      fullTitle: titleWithoutYear,
    };
  }

  return { season: null, baseTitle: titleWithoutYear, fullTitle: titleWithoutYear };
}

// 从集标题中提取集数（支持多种格式：第1集、第01集、EP01、E01等）
export function extractEpisodeNumberFromTitle(episodeTitle, ordinalOnly = false) {
  if (!episodeTitle) return null;
  if (ordinalOnly) episodeTitle = episodeTitle.replace(
    createCompatRegExp(
      String.raw`(?<!\d)(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)`,
      'g',
      String.raw`(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d)`,
    ),
    ' ',
  );

  // 匹配格式：第1集、第01集、第1话、第1回等
  const chineseMatch = episodeTitle.match(ordinalOnly ? /第\s*(\d+)\s*[集话回期]/ : /第(\d+)[集话回]/);
  if (chineseMatch) {
    return parseInt(chineseMatch[1], 10);
  }

  // 匹配格式：EP01、EP1、E01、E1等
  const epMatch = episodeTitle.match(/[Ee][Pp]?(\d+)/);
  if (epMatch) {
    return parseInt(epMatch[1], 10);
  }

  // 匹配格式：01、1（纯数字，通常在标题开头或结尾）
  // 同时兼容“剧名_32”“剧名.32”“剧名-32”等站点常见命名。
  // 负向后行断言避免把 “Show.5.1”“2024-01” 这类版本号/日期的尾段当成集号。
  const numberMatch = episodeTitle.match(createCompatRegExp(
    String.raw`(?:^|[\s._-])(?<!\d[._-])(\d+)(?:\s|$)`,
    '',
    String.raw`(?:^|[\s._-])(\d+)(?:\s|$)`,
  ));
  if (numberMatch) {
    return parseInt(numberMatch[1], 10);
  }

  return null;
}

// 从标题中提取动漫名称、完整标题、季数和集数
export function extractAnimeInfo(animeTitle, episodeTitle) {
  let {season, baseTitle, fullTitle} = extractSeasonNumberFromAnimeTitle(animeTitle);
  let episode = extractEpisodeNumberFromTitle(episodeTitle);

  return { baseTitle, fullTitle, season, episode };
}
