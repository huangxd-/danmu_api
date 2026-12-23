import { timelineLiteSync } from '@dan-uni/dan-any/lite/plugins/timeline';
import { normalizeTitleForMatch } from './common-util.js';
import { platformKey } from './platform-util.js';

// 弹幕时间偏移独立模块
// 职责：解析链接 @偏移 与偏移规则、匹配偏移量、应用偏移到弹幕、按偏移换算时间轴时长

// 规范化季/集编号（S1→S01, E3→E03）
function normalizeSegment(segment) {
  const seasonMatch = segment.match(/^S(\d+)$/i);
  if (seasonMatch) return `S${String(parseInt(seasonMatch[1])).padStart(2, '0')}`;
  const episodeMatch = segment.match(/^E(\d+)$/i);
  if (episodeMatch) return `E${String(parseInt(episodeMatch[1])).padStart(2, '0')}`;
  return segment;
}

/**
 * 解析 DANMU_OFFSET 环境变量为结构化规则数组（启动时调用一次，缓存到 globals）
 * @param {string} env 环境变量值
 * @returns {Array} 规则数组（raw 保留原始配置文本）
 */
export function parseOffsetRules(env) {
  if (!env || typeof env !== 'string') return [];

  return env.split(',').map(entry => {
    const trimmed = entry.trim();
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx === -1) return null;

    const rawPath = trimmed.substring(0, colonIdx);
    const offsetStr = trimmed.substring(colonIdx + 1);
    if (!rawPath || offsetStr === '') return null;

    const offset = parseFloat(offsetStr);
    if (!Number.isFinite(offset)) return null;

    // 百分比模式：在路径/来源段末尾追加 %，例如：东方/S03/E02@tencent%:11
    let usePercent = false;
    let normalizedPath = rawPath.trim();
    if (normalizedPath.endsWith('%')) {
      usePercent = true;
      normalizedPath = normalizedPath.slice(0, -1).trim();
    }

    // 分离 @来源
    const atIdx = normalizedPath.lastIndexOf('@');
    let pathPart, sources, all;

    if (atIdx !== -1) {
      pathPart = normalizedPath.substring(0, atIdx);
      const sourcePart = normalizedPath.substring(atIdx + 1).trim().toLowerCase();
      if (sourcePart === 'all' || sourcePart === '*') {
        sources = null;
        all = true;
      } else {
        sources = sourcePart.split('&').map(s => s.trim()).filter(Boolean);
        all = false;
        if (sources.length === 0) return null;
      }
    } else {
      pathPart = normalizedPath;
      sources = null;
      all = false;
    }

    // 解析路径：剧名/季/集（仅在 / 后跟季/集标记（S\d+ 或 E\d+）时分隔剧名与季集）
    const seMatch = pathPart.match(/^(.*?)\/([SE]\d+)(?:\/([SE]\d+))?$/i);
    const anime = seMatch ? seMatch[1].trim() : pathPart.trim();
    if (!anime) return null;

    const season = seMatch ? normalizeSegment(seMatch[2]) : null;
    const episode = seMatch && seMatch[3] ? normalizeSegment(seMatch[3]) : null;

    return { anime, season, episode, sources, all, offset, usePercent, raw: trimmed };
  }).filter(Boolean);
}

/**
 * 根据规则查找匹配的偏移规则
 * @param {Array} rules parseOffsetRules 返回的规则数组
 * @param {Object} ctx 匹配上下文
 * @param {string} ctx.anime 剧名（剥除季号的基础名）
 * @param {string} ctx.fullTitle 剥去年份的完整剧名（保留季号）；规则剧名与 anime 或 fullTitle 任一相等即视为同一剧名
 * @param {string} ctx.season 季（如 S01）
 * @param {string} ctx.episode 集（如 E03）
 * @param {string} ctx.source 来源（如 'bilibili' 或合并来源 'dandan&bilibili1'）
 * @returns {Object|null} 匹配到的规则对象，无匹配返回 null
 */
export function resolveOffsetRule(rules, { anime, fullTitle, season, episode, source }) {
  if (!Array.isArray(rules) || rules.length === 0 || !anime) return null;

  const animeKey = normalizeTitleForMatch(anime);
  const fullTitleKey = fullTitle ? normalizeTitleForMatch(fullTitle) : '';

  // 拆分合并来源，并展开别名
  const sourceKeys = new Set();
  if (source) {
    for (const s of source.split('&')) {
      const trimmed = s.trim().toLowerCase();
      if (trimmed) {
        sourceKeys.add(trimmed);
        sourceKeys.add(platformKey(trimmed));
      }
    }
  }

  // 路径级别：集级 > 季级 > 剧级
  const levels = [
    { matchSeason: true, matchEpisode: true },   // 集级
    { matchSeason: true, matchEpisode: false },   // 季级
    { matchSeason: false, matchEpisode: false }    // 剧级
  ];

  for (const level of levels) {
    // 同一路径级别内，按优先级：来源特定 > all 通配 > 无限定
    let specificMatch = null;
    let allMatch = null;
    let genericMatch = null;

    for (const rule of rules) {
      // 匹配剧名（归一化后比较，消除繁简与 / 等非白名单字符带来的格式差异）
      // 完整剧名与基础名任一相等即命中：剧名以数字结尾（如 钢铁侠2）时季号解析会剥离尾数，
      // 规则按完整片名书写仍需可匹配
      const ruleTitle = normalizeTitleForMatch(rule.anime);
      if (ruleTitle !== animeKey && !(fullTitleKey && ruleTitle === fullTitleKey)) continue;

      // 匹配路径级别
      if (level.matchEpisode) {
        if (!rule.season || !rule.episode) continue;
        if (rule.season !== season || rule.episode !== episode) continue;
      } else if (level.matchSeason) {
        if (!rule.season || rule.episode) continue;
        if (rule.season !== season) continue;
      } else {
        if (rule.season || rule.episode) continue;
      }

      // 匹配来源
      if (rule.sources) {
        // 来源特定规则
        if (sourceKeys.size > 0 && rule.sources.some(s => sourceKeys.has(s))) {
          specificMatch = rule;
        }
      } else if (rule.all) {
        allMatch = rule;
      } else {
        genericMatch = rule;
      }
    }

    // 按优先级返回
    if (specificMatch !== null) return specificMatch;
    if (allMatch !== null) return allMatch;
    if (genericMatch !== null) return genericMatch;
  }

  return null;
}

/**
 * 应用时间偏移到弹幕数组（兼容多种时间字段格式）
 * @param {Array} danmus 弹幕数组
 * @param {number} offsetSeconds 偏移秒数
 * @param {Object} options 额外选项
 * @param {boolean} options.usePercent 是否启用百分比模式
 * @param {number} options.videoDuration 视频时长（秒）
 * @returns {Array} 偏移后的弹幕数组
 */
export function applyOffset(danmus, offsetSeconds, options = {}) {
  const offset = Number(offsetSeconds);
  if (!offset || !Array.isArray(danmus) || danmus.length === 0) return danmus;

  const usePercent = options?.usePercent === true;
  const videoDuration = Number(options?.videoDuration || 0);
  const getDanmuTimeSeconds = (danmu) => {
    if (!danmu || typeof danmu !== 'object') return null;

    if (typeof danmu.p === 'string') {
      const parts = danmu.p.split(',');
      const time = parseFloat(parts[0]);
      if (Number.isFinite(time)) return time;
    }

    if (danmu.t !== undefined && danmu.t !== null) {
      const time = Number(danmu.t);
      if (Number.isFinite(time)) return time;
    }

    if (danmu.progress !== undefined && danmu.progress !== null) {
      const time = Number(danmu.progress);
      if (Number.isFinite(time)) return time / 1000;
    }

    if (danmu.timepoint !== undefined && danmu.timepoint !== null) {
      const time = Number(danmu.timepoint);
      if (Number.isFinite(time)) return time;
    }

    return null;
  };
  const fallbackDuration = videoDuration > 0
    ? videoDuration
    : getDanmuTimeSeconds(danmus[danmus.length - 1]) || 0;
  const scaleRatio = usePercent && Number.isFinite(fallbackDuration) && fallbackDuration > 0
    ? (fallbackDuration + offset) / fallbackDuration
    : null;

  if (usePercent && scaleRatio === null) return danmus;

  // 时间轴变换由 dan-any Lite timeline 算子完成，禁用去重与排序以保持原序列与字段
  const records = danmus.map((danmu, index) => {
    const time = getDanmuTimeSeconds(danmu);
    return {
      id: String(index),
      positionMs: Number.isFinite(time) ? Math.max(0, Math.round(time * 1000)) : 0,
      placement: 1,
      colorRgb: 16777215,
      gradEndRgb: -1,
      likeCount: -1,
      fontSize: 25,
      opacity: -1,
      sendTime: 0,
      author: '',
      text: '',
    };
  });
  const { records: processed } = timelineLiteSync(records, {
    ...(scaleRatio !== null ? { scaleRatio } : { offsetMs: offset * 1000 }),
    negativePolicy: 'clamp_zero',
    dedupe: false,
    sortByPosition: false,
  });

  const roundTo = (value, digits = 2) => Number(value.toFixed(digits));
  return danmus.map((danmu, index) => {
    if (!danmu || typeof danmu !== 'object') return danmu;
    const ms = processed[index]?.positionMs;
    if (!Number.isFinite(ms)) return danmu;
    const originalSeconds = getDanmuTimeSeconds(danmu);
    if (!Number.isFinite(originalSeconds)) return danmu;
    const seconds = scaleRatio !== null
      ? roundTo(Math.max(0, originalSeconds * scaleRatio), 2)
      : Math.max(0, originalSeconds + offset);
    const updated = { ...danmu };

    if (typeof updated.p === 'string' && Number.isFinite(parseFloat(updated.p.split(',')[0]))) {
      const parts = updated.p.split(',');
      parts[0] = seconds.toFixed(2);
      updated.p = parts.join(',');
    }
    if (updated.t !== undefined && updated.t !== null && Number.isFinite(Number(updated.t))) {
      updated.t = seconds;
    }
    if (updated.progress !== undefined && updated.progress !== null && Number.isFinite(Number(updated.progress))) {
      updated.progress = scaleRatio !== null ? Math.round(ms) : ms;
    }
    if (updated.timepoint !== undefined && updated.timepoint !== null && Number.isFinite(Number(updated.timepoint))) {
      updated.timepoint = seconds;
    }
    return updated;
  });
}

/**
 * 按 applyOffset 的端点语义换算时间轴时长，时长端点在百分比与绝对偏移下均落到 duration + offset（下限 0）
 * @param {number} duration 偏移前的时长（秒）
 * @param {number} offset 偏移量（秒）
 * @param {boolean} usePercent 是否百分比模式
 * @returns {number} 偏移后的时长
 */
export function offsetDuration(duration, offset, usePercent) {
  if (!(duration > 0) || !offset) return duration;
  return applyOffset([{ t: duration }], offset, { usePercent, videoDuration: duration })[0].t;
}

/**
 * 从播放链接尾部解析 @偏移 后缀（@秒数 / @%百分比），返回剥离后的洁净链接与偏移参数
 * @param {string} rawUrl 原始链接
 * @returns {{cleanUrl: string, offset: number, percent: boolean}} 洁净链接、偏移秒数、是否百分比
 */
export function stripLinkOffset(rawUrl) {
  const url = String(rawUrl ?? '');
  const percentMatch = url.match(/@%(-?\d+(?:\.\d+)?)$/);
  if (percentMatch) {
    return { cleanUrl: url.substring(0, url.length - percentMatch[0].length), offset: parseFloat(percentMatch[1]), percent: true };
  }
  const offsetMatch = url.match(/@(-?\d+(?:\.\d+)?)$/);
  if (offsetMatch) {
    return { cleanUrl: url.substring(0, url.length - offsetMatch[0].length), offset: parseFloat(offsetMatch[1]), percent: false };
  }
  return { cleanUrl: url, offset: 0, percent: false };
}
