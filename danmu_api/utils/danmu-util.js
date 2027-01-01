import { globals } from '../configs/globals.js';
import { recordConfigEffect } from './pipeline-trace.js';
import { log } from './log-util.js'
import { binResponse, jsonResponse, xmlResponse } from "./http-util.js";
import { simplized, traditionalized } from './zh-util.js';
import {
  canFitDanAnyFullTask,
  convertDanAny,
  danAnyFormats,
  resolveEffectiveDanAnyMode,
  scheduleDanAnyBackgroundTask,
  shouldAllowBackgroundFullUpgrade,
} from './dan-any.js';
import { processCommentsLite } from './dan-any-process.js';
import { readSourceTag } from './dan-any-lite-mapping.js';
import { applyDanmuWatermarks, resolveWatermarkConfig } from './watermark-util.js';
import {
  buildFormatCacheKey,
  getCommentCacheEntry,
  getCommentCacheEpoch,
  getFormattedCommentCache,
  getPrewarmedCommentFormats,
  getStaleCommentCacheEntry,
  setFormattedCommentCache,
  trackCommentFormatRequest,
} from './cache-util.js';
import {
  getFormattedCommentCacheWithL2,
  writePersistedFormattedCache,
} from './comment-cache-store.js';

// =====================
// danmu处理相关函数
// =====================

export function convertToDanmakuJson(contents, platform) {
  let danmus = [];
  let cidCounter = 1;
  let colorV2Count = 0; // 源渐变色弹幕（B站 color_v2）透传计数

  // 统一处理输入为数组
  let items = [];
  if (typeof contents === "string") {
    // 处理 XML 字符串
    items = [...contents.matchAll(/<d p="([^"]+)">([^<]+)<\/d>/g)].map(match => ({
      p: match[1],
      m: match[2]
    }));
  } else if (contents && Array.isArray(contents.danmuku)) {
    // 处理 danmuku 数组，映射为对象格式
    const typeMap = { right: 1, top: 4, bottom: 5 };
    const hexToDecimal = (hex) => (hex ? parseInt(hex.replace("#", ""), 16) : 16777215);
    items = contents.danmuku.map(item => ({
      timepoint: item[0],
      ct: typeMap[item[1]] !== undefined ? typeMap[item[1]] : 1,
      color: hexToDecimal(item[2]),
      content: item[4]
    }));
  } else if (Array.isArray(contents)) {
    // 处理标准对象数组
    items = contents;
  }

  if (!items.length) {
    // 如果是空数组，直接返回空数组，不抛出异常
    // 这样可以让兜底逻辑有机会执行
    return [];
  }

  for (const item of items) {
    let attributes, m;
    let time, mode, color;

    // 新增：处理新格式的弹幕数据
    if ("progress" in item && "mode" in item && "content" in item) {
      // 处理新格式的弹幕对象
      time = (item.progress / 1000).toFixed(2);
      mode = item.mode || 1;
      color = item.color === 0 ? 0 : item.color || 16777215;
      m = item.content;
    } else if ("timepoint" in item) {
      // 处理对象数组输入
      time = parseFloat(item.timepoint).toFixed(2);
      mode = item.ct || 0;
      color = item.color === 0 ? 0 : item.color || 16777215;
      m = item.content;
    } else {
      if (!("p" in item)) {
        continue;
      }
      // 处理 XML 解析后的格式
      const pValues = item.p.split(",");
      time = parseFloat(pValues[0]).toFixed(2);
      mode = pValues[1] || 0;

      // 支持多种格式的 p 属性
      // 旧格式（4字段）：时间,类型,颜色,来源
      // 标准格式（8字段）：时间,类型,字体,颜色,时间戳,弹幕池,用户Hash,弹幕ID
      // Bilibili格式（9字段）：时间,类型,字体,颜色,时间戳,弹幕池,用户Hash,弹幕ID,权重
      if (pValues.length === 4) {
        // 旧格式
        color = pValues[2] || 16777215;
      } else if (pValues.length >= 8) {
        // 新标准格式（8字段或9字段）
        color = pValues[3] || 16777215;
      } else {
        // 其他格式，尝试从第3或第4位获取颜色
        color = pValues[3] || pValues[2] || 16777215;
      }
      m = item.m;
    }

    // 优先使用弹幕自带的 _sourceLabel（应对合并工具），其次是外部传入的宏观 platform
    let currentPlatform = item._sourceLabel || platform;

    // 如果存在实时拉取的副源标签，安全追加
    if (item.realTimeSource && !currentPlatform.includes(item.realTimeSource)) {
      currentPlatform = `${currentPlatform}＆${item.realTimeSource}`;
    }

    attributes = [
      time,
      mode,
      color,
      `[${currentPlatform}]`
    ].join(",");

    // B站渐变色弹幕透传：源数据携带 color_v2（大会员渐变弹幕扩展色）时原样保留，
    // color 字段仍输出单色保持协议兼容，支持的播放器可读取 color_v2 渲染文字渐变
    const danmu = { p: attributes, m, cid: cidCounter++, like: item?.like };
    if (item.color_v2) {
      danmu.color_v2 = item.color_v2;
      colorV2Count++;
    }
    danmus.push(danmu);
  }

  if (colorV2Count > 0) {
    log("info", `[system] [danmu] [danmu convert] 透传了 ${colorV2Count} 条源渐变色弹幕（color_v2）`);
  }

  // 文本字段归一化为 m 后统一转换，确保所有来源及输入格式行为一致。
  const textConverter = globals.danmuSimplifiedTraditional === 'simplified'
    ? simplized
    : globals.danmuSimplifiedTraditional === 'traditional'
      ? traditionalized
      : null;

  if (textConverter) {
    danmus = danmus.map(danmu => ({
      ...danmu,
      m: typeof danmu.m === 'string' ? textConverter(danmu.m) : danmu.m
    }));
    const targetLabel = globals.danmuSimplifiedTraditional === 'simplified' ? '简体字' : '繁体字';
    log("info", `[system] [danmu] [danmu convert] 转换了 ${danmus.length} 条弹幕为${targetLabel}`);
    recordConfigEffect('DANMU_SIMPLIFIED_TRADITIONAL', {
      label: '弹幕字形转换',
      hit: danmus.length > 0,
      before: { 弹幕条数: danmus.length },
      after: { 目标字形: targetLabel, 弹幕条数: danmus.length, 转换条数: danmus.length },
      sum: true,
    });
  }

  // =====================
  // 弹幕处理：屏蔽词、去重聚合、点赞角标、数量上限、展示变换
  // 核心算子由 dan-any Lite processLiteWithReport 提供，此处仅做配置映射与诊断记录
  // =====================
  const beforeProcessing = danmus;
  const isMultiSource = new Set(beforeProcessing.map(item => readSourceTag(item))).size > 1;
  const { comments: processedDanmus, report } = processCommentsLite(beforeProcessing, globals.envs, { isMultiSource });
  danmus = processedDanmus;

  const removedCount = report?.filteredCount ?? (beforeProcessing.length - danmus.length);
  const blockedSamples = (report?.blacklistHits ?? [])
    .filter(hit => hit.hitCount > 0)
    .slice(0, 3)
    .map(hit => `「${hit.pattern}」 ×${hit.hitCount}`);
  if (removedCount > 0) {
    log("info", `[system] [danmu] [blocked-words] ✅ 屏蔽词已生效: 拦截 ${removedCount}/${beforeProcessing.length} 条弹幕`);
    if (blockedSamples.length) log("info", `[system] [danmu] [blocked-words] 拦截示例(最多3条): ${blockedSamples.join(' | ')}`);
  }
  recordConfigEffect('BLOCKED_WORDS', {
    label: '屏蔽词过滤',
    hit: removedCount > 0,
    before: { 弹幕条数: beforeProcessing.length, 生效规则数: report?.blacklistHits?.length ?? 0 },
    after: { 弹幕条数: danmus.length },
    removed: blockedSamples.map(sample => ({ value: sample })),
    removedCount,
    sum: true,
  });

  recordConfigEffect('GROUP_MINUTE', {
    label: '同时间点去重',
    hit: (report?.groupedCount ?? 0) > 0,
    before: { 去重窗口: `${globals.groupMinute} 分钟`, 弹幕条数: beforeProcessing.length },
    after: { 弹幕条数: danmus.length },
    sum: true,
  });
  recordConfigEffect('DANMU_LIMIT', {
    label: '弹幕数量上限',
    hit: (report?.sampledDropped ?? 0) > 0,
    before: { 上限: globals.danmuLimit === 0 ? '不限制' : `${globals.danmuLimit} 千条`, 弹幕条数: beforeProcessing.length },
    after: { 弹幕条数: danmus.length },
    sum: true,
  });
  if (globals.convertTopBottomToScroll) {
    recordConfigEffect('CONVERT_TOP_BOTTOM_TO_SCROLL', {
      label: '顶部/底部弹幕转滚动',
      hit: (report?.placementFolded ?? 0) > 0,
      before: { 弹幕条数: beforeProcessing.length },
      after: { 弹幕条数: danmus.length },
      sum: true,
    });
  }
  if (globals.convertColor === 'white' || globals.convertColor === 'color') {
    recordConfigEffect('CONVERT_COLOR', {
      label: '弹幕颜色转换',
      hit: (report?.colorChanged ?? 0) > 0,
      before: { 转换模式: globals.convertColor, 弹幕条数: beforeProcessing.length },
      after: { 弹幕条数: danmus.length, 渐变色条数: report?.gradientChanged ?? 0 },
      sum: true,
    });
  }

  log("info", `[system] [danmu] danmus_original: ${beforeProcessing.length}`);
  log("info", `[system] [danmu] danmus_processed: ${danmus.length}`);
  log("info", "[system] [danmu] Top 5 danmus:", JSON.stringify(danmus.slice(0, 5), null, 2));
  return danmus;
}

// RGB 转整数的函数
export function rgbToInt(color) {
  // 检查 RGB 值是否有效
  if (
    typeof color.r !== 'number' || color.r < 0 || color.r > 255 ||
    typeof color.g !== 'number' || color.g < 0 || color.g > 255 ||
    typeof color.b !== 'number' || color.b < 0 || color.b > 255
  ) {
    return -1;
  }
  return color.r * 256 * 256 + color.g * 256 + color.b;
}

// 解析 hex 到 int（假设不带 #）
export function hexToInt(hex) {
  // 简单校验：确保是 6 位 hex 字符串（不带 #）
  if (typeof hex !== 'string' || hex.length !== 6 || !/^[0-9A-Fa-f]{6}$/.test(hex)) {
    return 16777215;  // 无效输入，返回 16777215 白色
  }
  return parseInt(hex, 16);  // 直接转换为整数
}

function buildConvertedResponse(converted, fallbackData) {
  if (converted?.type === 'ass') return new Response(converted.data, {
    headers: { 'Content-Type': 'text/x-ssa; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
  });
  if (converted?.type === 'json-comments') {
    const { comments, ...meta } = fallbackData;
    const prefix = JSON.stringify(meta).slice(0, -1);
    return new Response(`${prefix}${prefix.length > 1 ? ',' : ''}"comments":${converted.data}}`, {
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
    });
  }
  if (converted?.type === 'json') return jsonResponse(converted.data);
  if (converted?.type === 'xml') return xmlResponse(converted.data);
  if (converted?.type === 'text') return new Response(converted.data, {
    headers: { 'Content-Type': converted.contentType || 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
  });
  if (converted?.type === 'binary') return binResponse(converted.data, converted.filename);
  return jsonResponse(fallbackData);
}


async function convertFormatPayload(danmuData, format, envs, mode) {
  if (format === 'json' && Array.isArray(danmuData?.comments)) {
    return { converted: { type: 'json-comments', data: JSON.stringify(danmuData.comments) }, tier: mode };
  }
  try {
    const converted = await convertDanAny(danmuData, format, envs, { mode });
    if (converted) return { converted, tier: mode === 'full' ? 'full' : 'lite' };
  } catch (error) {
    if (mode === 'lite' || !/available heap budget/.test(error?.message || '')) throw error;
  }
  // Lite JS 作为统一兜底：必须按实际引擎记录 tier，不能将降级结果标为 Full。
  return { converted: mode === 'lite' ? null : await convertDanAny(danmuData, format, envs, { mode: 'lite' }), tier: 'lite' };
}

function scheduleFormattedCacheUpgrade(cacheKey, formatKey, format, comments, envsSnapshot, expectedGeneration, expectedEpoch) {
  if (!cacheKey || !formatKey || !Array.isArray(comments) || !canFitDanAnyFullTask(comments.length)) return;
  const entry = getCommentCacheEntry(cacheKey);
  if (!entry || entry.generation !== expectedGeneration) return;
  const { revision } = entry;
  scheduleDanAnyBackgroundTask(`format:${cacheKey}:${formatKey}:${expectedGeneration}`, async () => {
    const { converted, tier } = await convertFormatPayload(
      { count: comments.length, comments },
      format,
      envsSnapshot,
      'full',
    );
    if (converted && tier === 'full') {
      const stored = setFormattedCommentCache(cacheKey, formatKey, converted, {
        tier,
        expectedGeneration,
        expectedEpoch,
      });
      if (stored) {
        await writePersistedFormattedCache(cacheKey, formatKey, converted, { expectedEpoch, tier, revision });
      }
    }
  }, { estimatedCommentCount: comments.length });
}

const cacheableFormats = new Set(['json', 'xml', 'ass', ...danAnyFormats]);

export function prewarmCommentFormats(cacheKey, entry, expectedEpoch, mode = entry.tier) {
  if (resolveWatermarkConfig(globals.envs).enabled) return;
  const envs = { ...globals.envs };
  const persistLite = globals.danAnyMode !== 'dual';
  const formats = [...new Set([...getPrewarmedCommentFormats(), ...[...(entry.formatHits ?? [])]
    .filter(([, count]) => count >= 2).map(([format]) => format)])].filter(format => cacheableFormats.has(format)).slice(0, 8);
  scheduleDanAnyBackgroundTask(`prewarm:${cacheKey}:${entry.generation}`, async () => {
    for (const format of formats) {
      if (getCommentCacheEpoch() !== expectedEpoch || getCommentCacheEntry(cacheKey)?.generation !== entry.generation) return;
      const key = buildFormatCacheKey(format, envs);
      if (getFormattedCommentCache(cacheKey, key)) continue;
      try {
        const { converted, tier } = await convertFormatPayload({ comments: entry.comments }, format, envs, mode);
        if (!converted || !setFormattedCommentCache(cacheKey, key, converted, {
          tier, expectedGeneration: entry.generation, expectedEpoch,
        })) continue;
        if (tier === 'full' || persistLite) {
          await writePersistedFormattedCache(cacheKey, key, converted, { tier, revision: entry.revision, expectedEpoch });
        }
      } catch (error) {
        log('warn', `[cache] 格式预热失败 (${format}): ${error?.message || error}`);
      }
    }
  }, mode === 'full' ? { estimatedCommentCount: entry.comments.length } : {});
}

function handleFormatConversionError(format, error, watermarkedData) {
  if (format === 'xml') {
    log("error", `[system] [danmu] Failed to convert to XML: ${error?.message || error}`);
    return jsonResponse(
      { errorCode: 500, success: false, errorMessage: 'Failed to convert to XML' },
      500
    );
  }
  if (format !== 'ass' && format !== 'generic.ass') throw error;
  log('error', `[system] [danmu] Failed to convert to ASS: ${error?.message || error}`);
  return jsonResponse(watermarkedData);
}

export async function formatDanmuResponse(danmuData, queryFormat, context = {}) {
  const response = await formatDanmuPayload(danmuData, queryFormat, context);
  if (context.cacheKey && response.ok && (queryFormat || globals.danmuOutputFormat).toLowerCase() === 'json') {
    const entry = globals.commentCache.get(context.cacheKey) ?? getStaleCommentCacheEntry(context.cacheKey);
    const revision = context.cacheRevision ?? (entry?.comments === danmuData.comments ? entry.revision : null);
    if (typeof revision === 'string' && /^[\w.-]{1,128}$/.test(revision)) response.headers.set('X-Danmu-Cache-Revision', revision);
  }
  return response;
}

async function formatDanmuPayload(danmuData, queryFormat, context) {
  const cacheEpoch = context.cacheEpoch ?? getCommentCacheEpoch();
  // 确定最终使用的格式：查询参数 > 环境变量 > 默认值
  let format = queryFormat || globals.danmuOutputFormat;
  format = format.toLowerCase();
  const watermarkEnabled = resolveWatermarkConfig(globals.envs).enabled;
  const watermarkedData = applyDanmuWatermarks(danmuData, context);

  log("info", `[system] [danmu] [format] Using format: ${format}`);

  if (format === 'json+statsbundle') {
    // The optional dashboard bundle is derived from this exact response, without another
    // upstream request or changing the user's cache policy. Conversion failure must not
    // prevent ordinary JSON/preview from being returned.
    if (!['node', 'huggingface'].includes(globals.deployPlatform)) return jsonResponse(watermarkedData);
    try {
      const engine = resolveEffectiveDanAnyMode(globals.danAnyMode);
      const mode = context.danAnyMode || (engine === 'full' ? 'full' : 'lite');
      const { converted: bundle } = await convertFormatPayload(watermarkedData, 'danuni.v3.bundle', globals.envs, mode);
      if (bundle?.type === 'binary') {
        return jsonResponse({ ...watermarkedData, statsBundle: Buffer.from(bundle.data).toString('base64') });
      }
    } catch (error) {
      log('warn', '[system] [danmu] Optional statistics bundle unavailable:', error?.message || error);
    }
    return jsonResponse(watermarkedData);
  }

  const cacheKey = context.cacheKey;
  const canUseFormatCache = Boolean(cacheKey)
    && !watermarkEnabled
    && Array.isArray(watermarkedData?.comments);

  if (canUseFormatCache) {
    const engineSetting = resolveEffectiveDanAnyMode(globals.danAnyMode);
    const allowBgFormatUpgrade = engineSetting === 'dual'
      && (globals.danAnyMode === 'dual' || shouldAllowBackgroundFullUpgrade(watermarkedData.comments.length));
    const formatCacheKey = buildFormatCacheKey(format, globals.envs);
    const entry = getCommentCacheEntry(cacheKey);
    const matchingEntry = entry?.comments === watermarkedData.comments ? entry : null;
    const stale = context.stale ? getStaleCommentCacheEntry(cacheKey) : null;
    if (stale?.comments === watermarkedData.comments) {
      const saved = stale.formatted?.get(formatCacheKey);
      if (saved) return buildConvertedResponse(saved.result, watermarkedData);
    }
    if (format === 'json' && !matchingEntry) return jsonResponse(watermarkedData);
    const popular = matchingEntry && cacheableFormats.has(format) && trackCommentFormatRequest(matchingEntry, format);
    const cached = matchingEntry && cacheableFormats.has(format)
      ? await getFormattedCommentCacheWithL2(cacheKey, formatCacheKey, { requireFull: engineSetting === 'full' })
      : null;
    if (cached && getCommentCacheEntry(cacheKey)?.generation === matchingEntry.generation) {
      if (allowBgFormatUpgrade && cached.tier === 'lite' && cached.commentTier === 'full' && !context.skipFormatUpgrade) {
        const entry = getCommentCacheEntry(cacheKey);
        if (entry) {
          scheduleFormattedCacheUpgrade(
            cacheKey,
            formatCacheKey,
            format,
            entry.comments,
            { ...(globals.envs || {}) },
            entry.generation,
            cacheEpoch,
          );
        }
      }
      return buildConvertedResponse(cached.result, watermarkedData);
    }

    const activeFormatMode = engineSetting === 'full' ? 'full' : 'lite';
    let converted;
    let formatTier;
    try {
      ({ converted, tier: formatTier } = await convertFormatPayload(watermarkedData, format, globals.envs, activeFormatMode));
    } catch (error) {
      return handleFormatConversionError(format, error, watermarkedData);
    }

    if (converted) {
      const entry = matchingEntry;
      if (entry && popular) {
        const stored = setFormattedCommentCache(cacheKey, formatCacheKey, converted, {
          tier: formatTier,
          expectedGeneration: entry.generation,
          expectedEpoch: cacheEpoch,
        });
        if (stored && (formatTier === 'full' || globals.danAnyMode !== 'dual')) {
          scheduleDanAnyBackgroundTask(`persist-fmt:${cacheKey}:${formatCacheKey}:${entry.generation}:${formatTier}`, async () => {
            await writePersistedFormattedCache(cacheKey, formatCacheKey, converted, {
              expectedEpoch: cacheEpoch, tier: formatTier, revision: entry.revision,
            });
          }, { checkMemoryPressure: false });
        }
        if (formatTier === 'lite' && allowBgFormatUpgrade && !context.skipFormatUpgrade && entry.tier === 'full') {
          scheduleFormattedCacheUpgrade(
            cacheKey,
            formatCacheKey,
            format,
            entry.comments,
            { ...(globals.envs || {}) },
            entry.generation,
            cacheEpoch,
          );
        }
      }
    }
    return buildConvertedResponse(converted, watermarkedData);
  }

  if (format === 'json') return jsonResponse(watermarkedData);
  const engineSetting = resolveEffectiveDanAnyMode(globals.danAnyMode);
  const mode = context.danAnyMode || (engineSetting === 'lite' ? 'lite' : engineSetting === 'full' ? 'full' : (cacheKey ? 'lite' : 'full'));
  let converted;
  try {
    ({ converted } = await convertFormatPayload(watermarkedData, format, globals.envs, mode));
  } catch (error) {
    return handleFormatConversionError(format, error, watermarkedData);
  }
  return buildConvertedResponse(converted, watermarkedData);
}
