import { log } from "../utils/log-util.js";
import { convertToDanmakuJson } from "../utils/danmu-util.js";
import {
  getDanAnyDualTrackSession,
  importSourceDanAny,
  registerDualTrackFullBuilder,
  replayDirectDanAnyCalls,
} from "../utils/dan-any.js";
import { extractAnimeTitle, extractYear } from "../utils/common-util.js";

// =====================
// 源基类
// =====================

export default class BaseSource {

  constructor() {
    // 构造函数，初始化通用配置
  }

  // 搜索关键字
  async search(keyword) {
    throw new Error("Method 'search' must be implemented");
  }

  // 获取剧集详情
  async getEpisodes(id) {
    throw new Error("Method 'Episodes' must be implemented");
  }

  // 处理animes结果，用数据模型Anime存储
  async handleAnimes(sourceAnimes, queryTitle, curAnimes, extra = null, detailStore = null) {
    throw new Error("Method 'handleAnimes' must be implemented");
  }

  // 获取某集的弹幕
  async getEpisodeDanmu(id) {
    throw new Error("Method 'getEpisodeDanmu' must be implemented");
  }

  // 获取某集的弹幕分片列表
  async getEpisodeDanmuSegments(id) {
    throw new Error("Method 'getEpisodeDanmuSegments' must be implemented");
  }

  // 获取某集的分片弹幕
  async getEpisodeSegmentDanmu(segment) {
    throw new Error("Method 'getEpisodeSegmentDanmu' must be implemented");
  }

  // 格式化弹幕
  formatComments(comments) {
    throw new Error("Method 'formatComments' must be implemented");
  }

  async _normalizeCommentsWithMeta(raw, sourceName = '') {
    if (
      typeof this.buildDanAnyPayload === 'function'
      && Array.isArray(raw)
      && raw.length > 0
      && !Object.prototype.hasOwnProperty.call(this, 'formatComments')
    ) {
      const session = getDanAnyDualTrackSession();
      const prevSuppress = session ? session.suppressDirectCapture : false;
      if (session) session.suppressDirectCapture = true;
      try {
        const built = this.buildDanAnyPayload(raw, sourceName);
        if (built) {
          const specs = Array.isArray(built) ? built : [built];
          const combined = [];
          let available = true;
          for (const spec of specs) {
            const parsed = await importSourceDanAny(spec.adapterId, spec.payload, spec.options);
            if (parsed === null) {
              available = false;
              break;
            }
            const processed = typeof spec.postProcess === 'function' ? spec.postProcess(parsed) : parsed;
            combined.push(...processed);
          }
          if (available) return { formatted: combined, usedDanAny: true };
        }
      } catch (error) {
        log('warn', `[system] [dan-any] ${sourceName || this.constructor.name} 适配器解析失败，回退内置解析: ${error?.message || error}`);
      } finally {
        if (session) session.suppressDirectCapture = prevSuppress;
      }
    }
    return { formatted: this.formatComments(raw), usedDanAny: false };
  }

  // 优先通过 dan-any 对应适配器规范化弹幕；Forward 等无 dan-any 环境或异常时回退 formatComments
  async normalizeComments(raw, sourceName = '') {
    const { formatted } = await this._normalizeCommentsWithMeta(raw, sourceName);
    return formatted;
  }

  _registerDualTrackFullBuilder(raw, sourceName, directCalls, usedDanAnyNormalize) {
    const session = getDanAnyDualTrackSession();
    if (!session || session.mode !== 'lite') return;
    if (usedDanAnyNormalize) {
      registerDualTrackFullBuilder(async () => {
        const fullFormatted = await this.normalizeComments(raw, sourceName);
        return convertToDanmakuJson(fullFormatted, sourceName);
      });
    } else if (directCalls.length > 0) {
      registerDualTrackFullBuilder(async () => {
        const fullRaw = await replayDirectDanAnyCalls(raw, directCalls);
        if (!fullRaw) return null;
        const fullFormatted = await this.normalizeComments(fullRaw, sourceName);
        return convertToDanmakuJson(fullFormatted, sourceName);
      });
    }
  }

  // 获取弹幕流水线方法(获取某集弹幕 -> 格式化弹幕 -> 弹幕处理，如去重/屏蔽字等)
  async getComments(id, sourceName, segmentFlag=false, progressCallback=null) {
    if (segmentFlag) {
      if(progressCallback) await progressCallback(5, `开始获取弹幕${sourceName}弹幕分片列表`);
      log("info", `[system] [base] 开始获取弹幕${sourceName}弹幕分片列表`);
      return await this.getEpisodeDanmuSegments(id);
    }
    if(progressCallback) await progressCallback(5, `开始获取弹幕${sourceName}弹幕`);
    log("info", `[system] [base] 开始获取弹幕${sourceName}弹幕`);
    const session = getDanAnyDualTrackSession();
    const callStartIndex = session ? session.directCalls.length : 0;
    const raw = await this.getEpisodeDanmu(id);
    const directCalls = session ? session.directCalls.slice(callStartIndex) : [];
    if(progressCallback) await progressCallback(85,`原始弹幕 ${raw.length} 条，正在规范化`);
    log("info", `[system] [base] 原始弹幕 ${raw.length} 条，正在规范化`);
    const { formatted, usedDanAny } = await this._normalizeCommentsWithMeta(raw, sourceName);
    if(progressCallback) await progressCallback(100,`弹幕处理完成，共 ${formatted.length} 条`);
    log("info", `[system] [base] 弹幕处理完成，共 ${formatted.length} 条`);
    const result = convertToDanmakuJson(formatted, sourceName);
    this._registerDualTrackFullBuilder(raw, sourceName, directCalls, usedDanAny);
    return result;
  }

  // 获取分片弹幕流水线方法(获取某集分片弹幕 -> 格式化弹幕 -> 弹幕处理，如去重/屏蔽字等)
  async getSegmentComments(segment, progressCallback=null) {
    if(progressCallback) await progressCallback(5, `开始获取分片弹幕${segment.type}弹幕`);
    log("info", `[system] [base] 开始获取分片弹幕${segment.type}弹幕`);
    const session = getDanAnyDualTrackSession();
    const callStartIndex = session ? session.directCalls.length : 0;
    const raw = await this.getEpisodeSegmentDanmu(segment);
    const directCalls = session ? session.directCalls.slice(callStartIndex) : [];
    if(progressCallback) await progressCallback(85,`原始分片弹幕 ${raw.length} 条，正在规范化`);
    log("info", `[system] [base] 原始分片弹幕 ${raw.length} 条，正在规范化`);
    const { formatted, usedDanAny } = await this._normalizeCommentsWithMeta(raw, segment.type);
    if(progressCallback) await progressCallback(100,`分片弹幕处理完成，共 ${formatted.length} 条`);
    log("info", `[system] [base] 分片弹幕处理完成，共 ${formatted.length} 条`);
    const result = convertToDanmakuJson(formatted, segment.type);
    this._registerDualTrackFullBuilder(raw, segment.type, directCalls, usedDanAny);
    return result;
  }

  // 按年份降序排序并添加到curAnimes
  sortAndPushAnimesByYear(processedAnimes, curAnimes) {
    processedAnimes
      .filter(anime => anime !== null)
      .sort((a, b) => {
        const yearA = extractYear(a.animeTitle);
        const yearB = extractYear(b.animeTitle);

        // 如果都有年份，按年份降序排列
        if (yearA !== null && yearA !== undefined && yearB !== null && yearB !== undefined) {
          if (yearB !== yearA) {
            return yearB - yearA;
          }
          // 年份相同时，按 title 字数升序排列（字数少的在前）
          const titleA = extractAnimeTitle(a.animeTitle);
          const titleB = extractAnimeTitle(b.animeTitle);
          return titleA.length - titleB.length;
        }
        // 如果只有a有年份，a排在前面
        if ((yearA !== null && yearA !== undefined) && (yearB === null || yearB === undefined)) {
          return -1;
        }
        // 如果只有b有年份，b排在前面
        if ((yearA === null || yearA === undefined) && (yearB !== null && yearB !== undefined)) {
          return 1;
        }
        // 如果都没有年份，保持原顺序
        return 0;
      })
      .forEach(anime => {
        // 检查 curAnimes 中是否已存在相同 animeId 的动漫
        const existingIndex = curAnimes.findIndex(a => a.animeId === anime.animeId);
        if (existingIndex === -1) {
          // 不存在则添加
          curAnimes.push(anime);
        }
        // 如果已存在则跳过，避免重复
      });
  }
}