import { globals } from '../configs/globals.js';
import { recordConfigEffect } from './pipeline-trace.js';
import { log } from './log-util.js'
import { binResponse, jsonResponse, xmlResponse } from "./http-util.js";
import { simplized, traditionalized } from './zh-util.js';
import {
  convertDanAny,
  resolveEffectiveDanAnyMode,
  scheduleDanAnyBackgroundTask,
  shouldAllowBackgroundFullUpgrade,
} from './dan-any.js';
import { applyDanmuWatermarks, resolveWatermarkConfig } from './watermark-util.js';
import {
  buildFormatCacheKey,
  getCommentCacheEntry,
  getCommentCacheEpoch,
  setFormattedCommentCache,
} from './cache-util.js';
import {
  getFormattedCommentCacheWithL2,
  writePersistedFormattedCache,
} from './comment-cache-store.js';

// =====================
// danmu处理相关函数
// =====================

/**
 * 计算时间点分组键：相邻相差不超过一个百分位的弹幕归为同一点（times 需按升序排列）
 * 弹弹按两位小数存储时间，同一条弹幕可能出现 251.25 与 251.26 这样的相邻写法
 * @param {Array<number>} times 升序排列的弹幕时间（秒）
 * @returns {Array<string>} 与输入等长的分组键
 */
function buildTimePointKeys(times) {
  const toleranceMs = 10;
  const keys = new Array(times.length);
  let pointIndex = 0;
  let previousMs = null;
  for (let i = 0; i < times.length; i++) {
    const ms = Math.round(times[i] * 1000);
    if (previousMs === null || ms - previousMs > toleranceMs) {
      pointIndex += 1;
    }
    previousMs = ms;
    keys[i] = `point-${pointIndex}`;
  }
  return keys;
}

/**
 * 对弹幕进行分组、去重和计数处理
 * @param {Array} filteredDanmus 已过滤屏蔽词的弹幕列表
 * @param {number} n 分组时间间隔（分钟），0表示不分组（除非多源合并强制去重）
 * @param {boolean} isMultiSource 是否为多源弹幕
 * @returns {Array} 处理后的弹幕列表
 */
export function groupDanmusByMinute(filteredDanmus, n, isMultiSource = false) {
  // 获取时间：优先使用 t 字段，如果没有则使用 p 的第一个值
  const timedDanmus = filteredDanmus.map(danmu => ({
    danmu,
    time: danmu.t !== undefined ? danmu.t : parseFloat(danmu.p.split(',')[0])
  }));

  // 特殊逻辑：未开启分组(n=0)时先按时间升序；单源按此顺序返回，多源在此顺序上做精确时间点去重，以消除源之间的重复数据
  if (n === 0) {
    timedDanmus.sort((a, b) => a.time - b.time);
    if (!isMultiSource) {
      return timedDanmus.map(({ danmu, time }) => ({ ...danmu, t: time }));
    }
  }

  // n=0 时把相邻 10ms 内的时间聚成同一时间点
  const timePointKeys = n === 0 ? buildTimePointKeys(timedDanmus.map(entry => entry.time)) : null;
  // 按分组键归集
  const groupedByTime = timedDanmus.reduce((acc, { danmu, time }, index) => {
    const groupKey = n === 0 ? timePointKeys[index] : Math.floor(time / (n * 60));
    if (!acc[groupKey]) {
      acc[groupKey] = [];
    }
    acc[groupKey].push({ ...danmu, t: time });
    return acc;
  }, {});

  // 处理每组的弹幕
  const result = Object.keys(groupedByTime).map(key => {
    const danmus = groupedByTime[key];

    // 按消息内容分组
    const groupedByMessage = danmus.reduce((acc, danmu) => {
      const message = danmu.m.split(' X')[0].trim(); // 提取原始消息（去除 Xn 后缀）
      if (!acc[message]) {
        acc[message] = {
          count: 0,
          earliestT: danmu.t,
          cid: danmu.cid,
          p: danmu.p,
          like: 0,  // 初始化like字段
          // 保留源弹幕的渐变色扩展字段。合并后使用组内第一条可用的 color_v2。
          color_v2: danmu.color_v2,
          sources: new Set() // 收集当前具体弹幕内容的真实独立来源
        };
      }
      acc[message].count += 1;
      // 更新最早时间
      acc[message].earliestT = Math.min(acc[message].earliestT, danmu.t);
      // 如果组内第一条没有渐变信息，但后续弹幕有，则保留后续第一条可用的 color_v2。
      if (acc[message].color_v2 === undefined && danmu.color_v2 !== undefined) {
        acc[message].color_v2 = danmu.color_v2;
      }
      // 合并like字段，如果是undefined则视为0
      acc[message].like += (danmu.like !== undefined ? danmu.like : 0);

      // 提取当前弹幕的来源并加入集合中，建立弹幕内容与平台的精确映射
      if (danmu.p) {
        const match = danmu.p.match(/\[([^\]]*)\]$/);
        if (match && match[1]) {
          match[1].split(/[&＆]/).forEach(s => {
            if (s.trim()) acc[message].sources.add(s.trim());
          });
        }
      }
      return acc;
    }, {});

    // 转换为结果格式
    return Object.keys(groupedByMessage).map(message => {
      const data = groupedByMessage[message];

      // 以当前这句弹幕实际跨越的独立平台数作为除数，进行局部精准降噪，保留单平台内真实的重复计数
      let localSourceCount = Math.max(1, data.sources.size);
      let displayCount = Math.round(data.count / localSourceCount);

      if (displayCount < 1) displayCount = 1;

      // 将收集到的所有真实独立来源重新拼装回 p 属性标签中
      const combinedSources = Array.from(data.sources).join('＆');
      const newP = data.p.replace(/\[([^\]]*)\]$/, `[${combinedSources}]`);

      return {
        cid: data.cid,
        p: newP,
        // 仅当计算后的逻辑计数大于1时才显示 "x N"
        m: displayCount > 1 ? `${message}\u200Ax\u200A${displayCount}` : message,
        t: data.earliestT,
        like: data.like, // 包含合并后的like字段
        ...(data.color_v2 !== undefined ? { color_v2: data.color_v2 } : {})
      };
    });
  });

  // 展平结果并按时间排序
  return result.flat().sort((a, b) => a.t - b.t);
}

/**
 * 处理弹幕的点赞数显示
 * @param {Array} groupedDanmus 弹幕列表
 * @returns {Array} 处理后的弹幕列表
 */
export function handleDanmusLike(groupedDanmus) {
  if (!globals.likeSwitch) {
    return groupedDanmus;
  }
  const lowThresholdSources = new Set([
    '[hanjutv]',
    '[sohu]',
    '[bilibili1]',
    '[migu]',
  ]);
  return groupedDanmus.map(item => {
    // 如果item没有like字段或者like值小于5，则不处理
    if (!item.like || item.like < 5) {
      return item;
    }

    // 韩剧TV 双链路标签可能继续扩展，按来源标签内容判断更稳。
    const sourceTag = item.p.match(/,(\[[^\]]+\])$/)?.[1] || '';
    const isHanjutvVariantTag = sourceTag.includes('韩小圈') || sourceTag.includes('极速版');
    const isLowThresholdSource = isHanjutvVariantTag || lowThresholdSources.has(sourceTag);

    // 确定阈值：特定源中>=100用🔥，其他>=1000用🔥
    const threshold = isLowThresholdSource ? 100 : 1000;
    const icon = item.like >= threshold ? '🔥' : '️♡';

    // 格式化点赞数，缩写显示
    let formattedLike;
    if (item.like >= 10000) {
      // 万级别，如 1.2w
      formattedLike = (item.like / 10000).toFixed(1) + 'w';
    } else if (item.like >= 1000) {
      // 千级别，如 1.2k
      formattedLike = (item.like / 1000).toFixed(1) + 'k';
    } else {
      // 百级别及以下，直接显示数字
      formattedLike = item.like.toString();
    }

    // 在弹幕内容m字段后面添加点赞信息
    const likeText = `\u200A${icon}${formattedLike}`;
    const newM = item.m + likeText;

    // 创建新对象，复制原属性，更新m字段，并删除like字段
    const { like, ...rest } = item;
    return {
      ...rest,
      m: newM
    };
  });
}

export function limitDanmusByCount(filteredDanmus, danmuLimit) {
  // 如果 danmuLimit 为 0，直接返回原始数据
  if (danmuLimit === 0) {
    return filteredDanmus;
  }

  // 计算目标弹幕数量
  const targetCount = danmuLimit * 1000;
  const totalCount = filteredDanmus.length;

  // 如果当前弹幕数不超过目标数量，直接返回
  if (totalCount <= targetCount) {
    return filteredDanmus;
  }

  // 计算采样间隔
  const interval = totalCount / targetCount;

  // 按间隔抽取弹幕
  const result = [];
  for (let i = 0; i < targetCount; i++) {
    // 计算当前应该取的索引位置
    const index = Math.floor(i * interval);
    result.push(filteredDanmus[index]);
  }

  return result;
}

/**
 * 转义正则特殊字符，用于将纯文本屏蔽词转为字面量匹配
 */
function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 将 BLOCKED_WORDS 字符串切分为词条数组：
 * - /pattern/flags 正则词条整体识别，其内部的逗号不作为分隔符
 * - 兼容中文全角逗号（，）与英文逗号（,），以及逗号前后的空格
 * - 识别失败时（如字符类中的裸 / ）将 / 作为普通字符处理
 */
export function splitBlockedWords(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = raw.replace(/，/g, ',');

  // 尝试从 start（指向 '/'）消费一个完整的 /pattern/flags 词条，
  // 成功返回词条结束位置（分隔符处或末尾），失败返回 -1
  const tryConsumeRegexToken = (start) => {
    let j = start + 1;
    while (j < normalized.length) {
      if (normalized[j] === '\\') { j += 2; continue; }
      if (normalized[j] === '/') {
        // 候选闭合点：其后须为可选 flags（后跟分隔符或结尾）才构成完整词条
        const rest = normalized.slice(j + 1);
        const flagMatch = rest.match(/^([a-z]*)(\s*)(?:,|$)/);
        if (flagMatch) {
          // 仅消费 flags 与空白，分隔符留给主循环处理
          return j + 1 + flagMatch[1].length + flagMatch[2].length;
        }
      }
      j++;
    }
    return -1;
  };

  const segments = [];
  let buf = '';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '/') {
      const end = tryConsumeRegexToken(i);
      if (end !== -1) {
        buf += normalized.slice(i, end);
        i = end;
        continue;
      }
      buf += ch;
      i++;
      continue;
    }
    if (ch === ',') {
      segments.push(buf);
      buf = '';
      i++;
      continue;
    }
    buf += ch;
    i++;
  }
  if (buf.trim() !== '') segments.push(buf);
  return segments.map(s => s.trim()).filter(s => s !== '');
}

/**
 * 将单个屏蔽词条转换为正则对象：
 * - /pattern/ 或 /pattern/flags 按正则解析（忽略 g/y 标志，避免 lastIndex 状态影响 test 结果）
 * - 纯文本词条按字面量匹配
 * - 非法正则降级为字面量匹配并输出警告日志
 */
export function parseBlockedWord(segment) {
  const match = segment.match(/^\/([\s\S]+)\/([a-z]*)$/);
  if (match) {
    try {
      return new RegExp(match[1], match[2].replace(/[gy]/g, ''));
    } catch (e) {
      log("warn", `[system] [danmu] 无效的屏蔽词正则(已按字面量处理): ${segment}`, e?.message || e);
      return new RegExp(escapeRegExp(segment));
    }
  }
  return new RegExp(escapeRegExp(segment));
}

/**
 * 两个 0xRRGGBB 颜色按比例线性插值
 */
function lerpColor(a, b, frac) {
  const channel = (shift) => Math.round(((a >> shift) & 255) + ((((b >> shift) & 255) - ((a >> shift) & 255)) * frac));
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

/**
 * 构建渐变色带采样器：按 0~1 的位置在色带上取渐变色，相邻弹幕位置相近时颜色平滑过渡
 * @param {string} rawStops 逗号分隔的十进制颜色值（至少 2 个）
 * @returns {Function|null} 采样函数；色带无效时返回 null
 */
// 渐变皮肤预设：GRADIENT_COLORS 可填皮肤名直接使用，也可填十进制颜色值串自定义
export const GRADIENT_SKINS = {
  'bilibili': '16478873,3389695',   // 粉→蓝（B站标准 #FB7299→#33B8FF）
  'sweet': '16739211,10639871',     // 粉紫·甜美（#FF6B8B→#A259FF）
  'cyber': '65415,6352895',         // 荧光绿→天青·电竞（#00FF87→#60EFFF）
  'sunset': '16754470,16732754',    // 金橙→珊瑚·日落（#FFA726→#FF5252）
  'ocean': '3027346,1835007',       // 深海蓝→浅蓝·海洋（#2E3192→#1BFFFF）
  'mint': '4450683,3733975',        // 薄荷绿·清新（#43E97B→#38F9D7）
  'rainbow': '16711680,16753920,16776960,65280,65535,255,8388863', // 彩虹七色
};

// 皮肤名解析：值是预设名则换成对应色带，否则原样返回（自定义十进制串）
export function resolveGradientSkin(value) {
  const key = String(value || '').trim().toLowerCase();
  if (key && Object.prototype.hasOwnProperty.call(GRADIENT_SKINS, key)) return GRADIENT_SKINS[key];
  return value;
}

export function buildGradientSampler(rawStops) {
  const stops = String(rawStops || '').split(',').map(c => parseInt(c.trim(), 10)).filter(c => !isNaN(c) && c >= 0 && c <= 16777215);
  if (stops.length === 0) return null;
  if (stops.length === 1) return () => stops[0];
  const span = stops.length - 1;
  return (pos) => {
    const t = Math.min(Math.max(pos, 0), 1) * span;
    const i = Math.min(Math.floor(t), span - 1);
    return lerpColor(stops[i], stops[i + 1], t - i);
  };
}

export function convertToDanmakuJson(contents, platform) {
  let danmus = [];
  let cidCounter = 1;
  const sourceLabels = new Set(); // 收集本次弹幕出现过的来源标签，用于判定是否为多源组合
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
      color = item.color || 16777215;
      m = item.content;
    } else if ("timepoint" in item) {
      // 处理对象数组输入
      time = parseFloat(item.timepoint).toFixed(2);
      mode = item.ct || 0;
      color = item.color || 16777215;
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

    // 记录本条弹幕的来源标签，循环结束后按标签种类判定是否为多源组合
    sourceLabels.add(currentPlatform);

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
  // 屏蔽词过滤（含生效诊断日志）
  // =====================
  // 解析屏蔽词：支持 /regex/、/regex/flags 及纯文本词，兼容中英文逗号及空格分隔
  const blockedSegments = splitBlockedWords(globals.blockedWords);
  const regexArray = blockedSegments.map(parseBlockedWord);

  // [诊断1] 解析阶段：确认规则是否正确加载
  if (regexArray.length === 0) {
    if (globals.blockedWords && globals.blockedWords.trim() !== '') {
      log("warn", `[system] [danmu] [blocked-words] ❌ 已配置屏蔽词但未解析出有效规则，本次不会过滤任何弹幕！原始配置: ${JSON.stringify(globals.blockedWords)}`);
    } else {
      log("info", `[system] [danmu] [blocked-words] 未配置屏蔽词(BLOCKED_WORDS 为空)，跳过过滤`);
    }
  } else {
    log("info", `[system] [danmu] [blocked-words] 规则解析成功: 共 ${regexArray.length} 条 [ ${regexArray.map(r => r.toString()).join(' , ')} ]`);
  }

  // 过滤列表（统计每条规则命中次数与拦截样本）
  const ruleHitCounts = new Array(regexArray.length).fill(0);
  const blockedSamples = [];
  const filteredDanmus = danmus.filter(item => {
    for (let i = 0; i < regexArray.length; i++) {
      if (regexArray[i].test(item.m)) { // 针对 `m` 字段进行匹配
        ruleHitCounts[i]++;
        if (blockedSamples.length < 3) {
          blockedSamples.push(`「${String(item.m).slice(0, 30)}」← ${regexArray[i].toString()}`);
        }
        return false;
      }
    }
    return true;
  });

  // [诊断2] 过滤阶段：明确判定屏蔽词是否生效
  const removedCount = danmus.length - filteredDanmus.length;
  if (regexArray.length > 0) {
    if (removedCount > 0) {
      const hitSummary = regexArray
        .map((r, i) => ({ rule: r.toString(), count: ruleHitCounts[i] }))
        .filter(x => x.count > 0)
        .map(x => `${x.rule} ×${x.count}`)
        .join(', ');
      log("info", `[system] [danmu] [blocked-words] ✅ 屏蔽词已生效: 拦截 ${removedCount}/${danmus.length} 条弹幕${hitSummary ? `，命中明细: ${hitSummary}` : ''}`);
      if (blockedSamples.length) {
        log("info", `[system] [danmu] [blocked-words] 拦截示例(最多3条): ${blockedSamples.join(' | ')}`);
      }
    } else {
      log("info", `[system] [danmu] [blocked-words] ⚠️ 规则已加载(${regexArray.length} 条)但本集弹幕无命中`);
    }
  }

  recordConfigEffect('BLOCKED_WORDS', {
    label: '屏蔽词过滤',
    hit: removedCount > 0,
    before: { 弹幕条数: danmus.length, 生效规则数: regexArray.length },
    after: { 弹幕条数: filteredDanmus.length },
    removed: blockedSamples.map(sample => ({ value: sample })),
    removedCount,
    sum: true,
  });

  // 按n分钟内去重；来源标签多于一种即为多源组合
  const isMultiSource = sourceLabels.size > 1;
  log("info", `[system] [danmu] 去重分钟数: ${globals.groupMinute}，来源标签 ${sourceLabels.size} 种`);
  const groupedDanmus = groupDanmusByMinute(filteredDanmus, globals.groupMinute, isMultiSource);

  recordConfigEffect('GROUP_MINUTE', {
    label: '同时间点去重',
    hit: groupedDanmus.length < filteredDanmus.length,
    before: { 去重窗口: `${globals.groupMinute} 分钟`, 弹幕条数: filteredDanmus.length, 来源数: sourceLabels.size },
    after: { 弹幕条数: groupedDanmus.length },
    sum: true,
  });

  // 处理点赞数
  const likeDanmus = handleDanmusLike(groupedDanmus);

  // 应用弹幕转换规则（在去重和限制弹幕数之后）
  let convertedDanmus = limitDanmusByCount(likeDanmus, globals.danmuLimit);
  recordConfigEffect('DANMU_LIMIT', {
    label: '弹幕数量上限',
    hit: convertedDanmus.length < likeDanmus.length,
    before: { 上限: globals.danmuLimit === 0 ? '不限制' : `${globals.danmuLimit} 千条`, 弹幕条数: likeDanmus.length },
    after: { 弹幕条数: convertedDanmus.length },
    sum: true,
  });
  if (globals.convertTopBottomToScroll || globals.convertColor === 'white' || globals.convertColor === 'color') {
    let topBottomCount = 0;
    let colorCount = 0;
    let gradientCount = 0;
    // 渐变色带采样器与命中概率：color 模式下按概率将白色弹幕转为渐变色（以出现时间在色带上定位，颜色随时间流转）
    const gradientSampler = globals.convertColor === 'color' ? buildGradientSampler(resolveGradientSkin(globals.gradientColors)) : null;
    const gradientChance = Math.min(Math.max(globals.gradientChance || 0, 0), 100) / 100;

    convertedDanmus = convertedDanmus.map(danmu => {
      const pValues = danmu.p.split(',');
      if (pValues.length < 3) return danmu;

      let mode = parseInt(pValues[1], 10);
      let color = parseInt(pValues[2], 10);
      let modified = false;

      // 1. 将顶部/底部弹幕转换为浮动弹幕
      if (globals.convertTopBottomToScroll && (mode === 4 || mode === 5)) {
        topBottomCount++;
        mode = 1;
        modified = true;
      }

      // 2. 弹幕转换颜色
      // 2.1 将彩色弹幕转换为白色
      if (globals.convertColor === 'white' && color !== 16777215) {
        colorCount++;
        color = 16777215;
        modified = true;
      }
      // 2.2 将白色弹幕转换为随机颜色，白、红、橙、黄、绿、青、蓝、紫、粉（模拟真实情况，增加白色出现概率）
      // 颜色池配置可能为空或尚未初始化，先安全解析；无有效颜色时回退为白色。
      // 这样即使运行时配置不完整，也不会因为调用 split() 抛错或把颜色写成 undefined。
      const colorPoolText = typeof globals.colorPool === 'string' ? globals.colorPool : '';
      const colors = colorPoolText.split(',')
        .map(c => parseInt(c.trim(), 10))
        .filter(c => !isNaN(c) && c >= 0 && c <= 16777215);
      const safeColors = colors.length > 0 ? colors : [16777215];
      let randomColor = safeColors[Math.floor(Math.random() * safeColors.length)];
      // 源渐变弹幕（color_v2）透传优先：即使基色为白也不参与转换，保持原始渐变数据
      if (globals.convertColor === 'color' && color === 16777215 && danmu.color_v2 === undefined) {
        let target = randomColor;
        if (gradientSampler && Math.random() < gradientChance) {
          // 渐变色弹幕：以弹幕出现时间在色带上取色（60 秒循环一个来回），相邻弹幕颜色平滑过渡
          const appearTime = parseFloat(pValues[0]) || 0;
          target = gradientSampler((appearTime % 60) / 60);
          gradientCount++;
        }
        if (color !== target) {
          colorCount++;
          color = target;
          modified = true;
        }
      }

      if (modified) {
        const newP = [pValues[0], mode, color, ...pValues.slice(3)].join(',');
        return { ...danmu, p: newP };
      }
      return danmu;
    });

    // 统计输出转换结果
    if (topBottomCount > 0) {
      log("info", `[system] [danmu] [danmu convert] 转换了 ${topBottomCount} 条顶部/底部弹幕为浮动弹幕`);
    }
    if (colorCount > 0) {
      log("info", `[system] [danmu] [danmu convert] 转换了 ${colorCount} 条弹幕颜色（其中渐变色弹幕 ${gradientCount} 条）`);
    }
    recordConfigEffect('CONVERT_TOP_BOTTOM_TO_SCROLL', {
      label: '顶部/底部弹幕转滚动',
      hit: topBottomCount > 0,
      before: { 弹幕条数: convertedDanmus.length },
      after: { 弹幕条数: convertedDanmus.length, 转换条数: topBottomCount },
      sum: true,
    });
    recordConfigEffect('CONVERT_COLOR', {
      label: '弹幕颜色转换',
      hit: colorCount > 0,
      before: { 转换模式: globals.convertColor || '不转换', 弹幕条数: convertedDanmus.length },
      after: { 弹幕条数: convertedDanmus.length, 转换条数: colorCount, 渐变色条数: gradientCount },
      sum: true,
    });
  }

  log("info", `[system] [danmu] danmus_original: ${danmus.length}`);
  log("info", `[system] [danmu] danmus_filter: ${filteredDanmus.length}`);
  log("info", `[system] [danmu] danmus_group: ${groupedDanmus.length}`);
  log("info", `[system] [danmu] danmus_limit: ${convertedDanmus.length}`);
  // 输出前五条弹幕
  log("info", "[system] [danmu] Top 5 danmus:", JSON.stringify(convertedDanmus.slice(0, 5), null, 2));
  return convertedDanmus;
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

// 将弹幕 JSON 数据转换为 XML 格式（Bilibili 标准格式）
export function convertDanmuToXml(danmuData) {
  let xml = '<?xml version="1.0" ?>\n';
  xml += '<i>\n';

  // 添加弹幕数据
  const comments = danmuData.comments || [];
  if (Array.isArray(comments)) {
    for (const comment of comments) {
      // 解析原有的 p 属性，转换为 Bilibili 格式
      const pValue = buildBilibiliDanmuP(comment);
      xml += '    <d p="' + escapeXmlAttr(pValue) + '">' + escapeXmlText(comment.m) + '</d>\n';
    }
  }

  xml += '</i>';
  return xml;
}

// 生成弹幕ID（11位数字）
function generateDanmuId() {
  // 生成11位数字ID
  // 格式: 时间戳后8位 + 随机3位
  const timestamp = Date.now();
  const lastEightDigits = (timestamp % 100000000).toString().padStart(8, '0');
  const randomThreeDigits = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
  return lastEightDigits + randomThreeDigits;
}

// 构建 Bilibili 格式的 p 属性值（8个字段）
function buildBilibiliDanmuP(comment) {
  // Bilibili 格式: 时间,类型,字体,颜色,时间戳,弹幕池,用户Hash,弹幕ID
  // 示例: 5.0,5,25,16488046,1751533608,0,0,13190629936

  const pValues = comment.p.split(',');
  const timeNum = parseFloat(pValues[0]) || 0;
  const time = timeNum.toFixed(1); // 时间（秒，保留1位小数）
  const mode = pValues[1] || '1'; // 类型（1=滚动, 4=底部, 5=顶部）
  const fontSize = '25'; // 字体大小（25=中, 18=小）

  // 颜色字段（输入总是4字段格式：时间,类型,颜色,平台）
  const color = pValues[2] || '16777215'; // 默认白色

  // 使用固定值以符合标准格式
  const timestamp = '1751533608'; // 固定时间戳
  const pool = '0'; // 弹幕池（固定为0）
  const userHash = '0'; // 用户Hash（固定为0）
  const danmuId = generateDanmuId(); // 弹幕ID（11位数字）

  return `${time},${mode},${fontSize},${color},${timestamp},${pool},${userHash},${danmuId}`;
}

// 转义 XML 属性值
function escapeXmlAttr(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// 转义 XML 文本内容
function escapeXmlText(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildConvertedResponse(converted, fallbackData) {
  if (converted?.type === 'ass') return new Response(converted.data, {
    headers: { 'Content-Type': 'text/x-ssa; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
  });
  if (converted?.type === 'json') return jsonResponse(converted.data);
  if (converted?.type === 'xml') return xmlResponse(converted.data);
  if (converted?.type === 'text') return new Response(converted.data, {
    headers: { 'Content-Type': converted.contentType || 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' }
  });
  if (converted?.type === 'binary') return binResponse(converted.data, converted.filename);
  return jsonResponse(fallbackData);
}

async function convertFormatPayload(danmuData, format, envs, mode) {
  if (format === 'xml') {
    const convertedXml = await convertDanAny(danmuData, 'xml', envs, { mode });
    if (convertedXml?.type === 'xml') return convertedXml;
    return { type: 'xml', data: convertDanmuToXml(danmuData) };
  }
  return convertDanAny(danmuData, format, envs, { mode });
}

function scheduleFormattedCacheUpgrade(cacheKey, formatKey, format, comments, envsSnapshot, expectedGeneration, expectedEpoch) {
  if (!cacheKey || !formatKey || !Array.isArray(comments)) return;
  scheduleDanAnyBackgroundTask(`format:${cacheKey}:${formatKey}`, async () => {
    const fullConverted = await convertFormatPayload(
      { count: comments.length, comments },
      format,
      envsSnapshot,
      'full',
    );
    if (fullConverted) {
      const stored = setFormattedCommentCache(cacheKey, formatKey, fullConverted, {
        tier: 'full',
        expectedGeneration,
        expectedEpoch,
      });
      if (stored) {
        await writePersistedFormattedCache(cacheKey, formatKey, fullConverted, { expectedEpoch });
      }
    }
  }, { estimatedCommentCount: comments.length });
}

// 根据格式参数返回弹幕数据
export async function formatDanmuResponse(danmuData, queryFormat, context = {}) {
  const cacheEpoch = context.cacheEpoch ?? getCommentCacheEpoch();
  // 确定最终使用的格式：查询参数 > 环境变量 > 默认值
  let format = queryFormat || globals.danmuOutputFormat;
  format = format.toLowerCase();
  const watermarkEnabled = resolveWatermarkConfig(globals.envs).enabled;
  const watermarkedData = applyDanmuWatermarks(danmuData, context);

  log("info", `[system] [danmu] [format] Using format: ${format}`);

  if (format === 'json') return jsonResponse(watermarkedData);

  const cacheKey = context.cacheKey;
  const canUseFormatCache = Boolean(cacheKey)
    && !watermarkEnabled
    && Array.isArray(watermarkedData?.comments);

  if (canUseFormatCache) {
    const engineSetting = resolveEffectiveDanAnyMode(globals.danAnyMode);
    const allowBgFormatUpgrade = engineSetting === 'dual'
      && (globals.danAnyMode === 'dual' || shouldAllowBackgroundFullUpgrade(watermarkedData.comments.length));
    const formatCacheKey = buildFormatCacheKey(format, globals.envs);
    const cached = await getFormattedCommentCacheWithL2(cacheKey, formatCacheKey);
    if (cached) {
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
    try {
      converted = await convertFormatPayload(watermarkedData, format, globals.envs, activeFormatMode);
    } catch (error) {
      if (format === 'xml') {
        log("error", `[system] [danmu] Failed to convert to XML: ${error.message}`);
        return jsonResponse(watermarkedData);
      }
      if (format !== 'ass' && format !== 'generic.ass') throw error;
      log('error', `[system] [danmu] Failed to convert to ASS: ${error.message}`);
      return jsonResponse(watermarkedData);
    }

    if (converted) {
      const entry = getCommentCacheEntry(cacheKey);
      if (entry) {
        const formatTier = activeFormatMode === 'full' ? 'full' : 'lite';
        const stored = setFormattedCommentCache(cacheKey, formatCacheKey, converted, {
          tier: formatTier,
          expectedGeneration: entry.generation,
          expectedEpoch: cacheEpoch,
        });
        if (stored && formatTier === 'full') {
          scheduleDanAnyBackgroundTask(`persist-fmt:${cacheKey}:${formatCacheKey}`, async () => {
            await writePersistedFormattedCache(cacheKey, formatCacheKey, converted, { expectedEpoch: cacheEpoch });
          }, { checkMemoryPressure: false, estimatedCommentCount: watermarkedData.comments.length });
        } else if (allowBgFormatUpgrade && !context.skipFormatUpgrade && entry.tier === 'full') {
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

  const engineSetting = resolveEffectiveDanAnyMode(globals.danAnyMode);
  const mode = context.danAnyMode || (engineSetting === 'lite' ? 'lite' : engineSetting === 'full' ? 'full' : (cacheKey ? 'lite' : 'full'));
  let converted;
  try {
    converted = await convertFormatPayload(watermarkedData, format, globals.envs, mode);
  } catch (error) {
    if (format === 'xml') {
      log("error", `[system] [danmu] Failed to convert to XML: ${error.message}`);
      return jsonResponse(watermarkedData);
    }
    if (format !== 'ass' && format !== 'generic.ass') throw error;
    log('error', `[system] [danmu] Failed to convert to ASS: ${error.message}`);
    return jsonResponse(watermarkedData);
  }
  return buildConvertedResponse(converted, watermarkedData);
}
