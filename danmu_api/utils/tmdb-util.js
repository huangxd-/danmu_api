import { globals } from '../configs/globals.js';
import { log } from './log-util.js'
import { httpGet } from "./http-util.js";
import { isNonChinese } from "./zh-util.js";
import { normalizeTitleForMatch, convertChineseNumber, extractEpisodeNumberFromTitle, extractYear } from "./common-util.js";
import { createCompatRegExp } from "./regexp-compat.js";
import { searchBangumiData } from './bangumi-data-util.js';

// ---------------------
// TMDB API 工具方法
// ---------------------

// 全局任务队列，用于管理并发请求的合并与中断
// Key: title, Value: { promise, controller, refCount }
const TMDB_PENDING = new Map();

// TMDB API 请求基础函数
async function tmdbApiGet(url, options = {}) {
  const tmdbApi = "https://api.tmdb.org/3/";
  const tartgetUrl = `${tmdbApi}${url}`;
  // 使用统一的代理 URL 构建方法
  const nextUrl = globals.makeProxyUrl(tartgetUrl);

  try {
    const response = await httpGet(nextUrl, {
      method: 'GET',
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
      },
      signal: options.signal // 透传中断信号
    });
    if (response.status != 200) return null;

    return response;
  } catch (error) {
    // 如果是中断信号，抛出以供上层处理
    if (error.name === 'AbortError') {
       throw error;
    }
    log("error", "[system] [tmdb] Api error:", {
      message: error.message,
      name: error.name,
      stack: error.stack,
    });
    return null;
  }
}

// 使用 TMDB API 查询片名
export async function searchTmdbTitles(title, mediaType = "multi", options = {}) {
  const {
    page = 1,          // 起始页码
    maxPages = 3,      // 最多获取几页结果
    signal = null      // 中断信号
  } = options;

  // 如果指定了具体页码，只获取单页
  if (options.page !== undefined) {
    const url = `search/${mediaType}?api_key=${globals.tmdbApiKey}&query=${encodeURIComponent(title)}&language=zh-CN&page=${page}`;
    return await tmdbApiGet(url, { signal });
  }

  // 默认获取多页合并结果
  const allResults = [];

  for (let currentPage = 1; currentPage <= maxPages; currentPage++) {
    // 检查是否中断
    if (signal && signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const url = `search/${mediaType}?api_key=${globals.tmdbApiKey}&query=${encodeURIComponent(title)}&language=zh-CN&page=${currentPage}`;
    const response = await tmdbApiGet(url, { signal });

    if (!response || !response.data) {
      break;
    }

    const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

    if (!data.results || data.results.length === 0) {
      break;
    }

    allResults.push(...data.results);

    // 如果当前页结果少于20条，说明没有更多结果了
    if (data.results.length < 20) {
      break;
    }
  }

  log("info", `[system] [tmdb] 共获取到 ${allResults.length} 条搜索结果（最多${maxPages}页）`);

  // 返回与原格式兼容的结构
  return {
    data: {
      results: allResults
    },
    status: 200
  };
}

// 使用 TMDB API 获取日语详情
export async function getTmdbJpDetail(mediaType, tmdbId, options = {}) {
  const url = `${mediaType}/${tmdbId}?api_key=${globals.tmdbApiKey}&language=ja-JP`;
  return await tmdbApiGet(url, options);
}

// 使用 TMDB API 获取external_ids
export async function getTmdbExternalIds(mediaType, tmdbId, options = {}) {
  const url = `${mediaType}/${tmdbId}/external_ids?api_key=${globals.tmdbApiKey}`;
  return await tmdbApiGet(url, options);
}

// 使用 TMDB API 获取别名
async function getTmdbAlternativeTitles(mediaType, tmdbId, options = {}) {
  const url = `${mediaType}/${tmdbId}/alternative_titles?api_key=${globals.tmdbApiKey}`;
  return await tmdbApiGet(url, options);
}

// 兼容不同 mediaType 的别名层级结构（电影为 titles，剧集为 results）
const getAlternativeEntries = altData => altData?.data?.results || altData?.data?.titles || [];

// 别名条目的显示文本（alt 接口统一为 title，兼容 name）
const getAlternativeText = entry => entry.title || entry.name || "";

const hasChineseTitle = title => Boolean(title) && !isNonChinese(title);

async function findAliasConfirmedChineseTitle({ mediaType, results, queryKey, excludedIds, getLocalized, getOriginal }) {
  const candidates = results.filter(result => result?.id != null && !excludedIds.has(result.id)
    && (hasChineseTitle(getLocalized(result)) || hasChineseTitle(getOriginal(result))));
  const matched = [];

  for (const result of candidates.slice(0, 5)) {
    const alternatives = await getTmdbAlternativeTitles(mediaType, result.id);
    const aliasMatched = getAlternativeEntries(alternatives).some(entry =>
      normalizeTitleForMatch(getAlternativeText(entry)).toLowerCase() === queryKey);
    if (!aliasMatched) continue;

    const chineseTitle = pickChineseTitleFromAlternatives(alternatives)
      || (hasChineseTitle(getLocalized(result)) ? getLocalized(result) : null)
      || (hasChineseTitle(getOriginal(result)) ? getOriginal(result) : null);
    if (chineseTitle) matched.push(chineseTitle);
  }

  const unique = new Map();
  for (const title of matched) unique.set(normalizeTitleForMatch(title).toLowerCase(), title);
  return {
    title: unique.size === 1 ? [...unique.values()][0] : null,
    ambiguous: unique.size > 1,
  };
}

// 从别名池中按地区优先级提取中文标题（CN > TW > HK > SG > 任意中文）
function pickChineseTitleFromAlternatives(altData) {
  const titles = getAlternativeEntries(altData);
  if (!titles.length) return null;

  // 地区优先级：按 CN > TW > HK > SG 依次查找中文别名
  for (const region of ['CN', 'TW', 'HK', 'SG']) {
    const match = titles.find(t => (t.iso_3166_1 || t.iso_639_1) === region && !isNonChinese(getAlternativeText(t)));
    if (match) return getAlternativeText(match);
  }

  // 兜底：任意包含中文的别名
  const anyChinese = titles.find(t => !isNonChinese(getAlternativeText(t)));
  return anyChinese ? getAlternativeText(anyChinese) : null;
}

// 从别名中提取中文别名：精确命中检索词优先，其次按地区优先级
function extractChineseTitleFromAlternatives(altData, queryTitle = "") {
  const titles = getAlternativeEntries(altData);
  if (!titles.length) return null;

  const cleanQuery = (queryTitle || "").toLowerCase().trim();
  const exactMatch = cleanQuery && titles.find(t => getAlternativeText(t).toLowerCase().trim() === cleanQuery);
  const chineseTitle = exactMatch ? getAlternativeText(exactMatch) : pickChineseTitleFromAlternatives(altData);
  if (chineseTitle) {
    log("info", `[system] [tmdb] 按优先级策略成功提取最佳别名: ${chineseTitle}`);
    return chineseTitle;
  }
  return null;
}

// 别名获取判断相关函数
async function getChineseTitleForResult(result, signal, queryTitle = "") {
  const resultTitle = result.name || result.title || "";

  // 如果主标题正好完全匹配搜索词，直接返回
  if (queryTitle && resultTitle.toLowerCase().trim() === queryTitle.toLowerCase().trim()) {
    return resultTitle;
  }

  // 当主标题不是中文或者有搜索词但主标题没有完全命中时，才去拿别名池
  const needsAlternative = isNonChinese(resultTitle) || (queryTitle && resultTitle.toLowerCase().trim() !== queryTitle.toLowerCase().trim());

  if (!needsAlternative) {
    return resultTitle;
  }

  log("info", `[system] [tmdb] 尝试获取中文别名以寻找更优匹配 (当前标题: "${resultTitle}")`);

  const mediaType = result.media_type || (result.name ? "tv" : "movie");

  try {
    // 在发起别名请求前检查是否已中断
    if (signal && signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const altResp = await getTmdbAlternativeTitles(mediaType, result.id, { signal });

    // 别名请求返回后再次检查（请求期间可能被中断）
    if (signal && signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const chineseTitle = extractChineseTitleFromAlternatives(altResp, queryTitle);

    if (chineseTitle) {
      log("info", `[system] [tmdb] 将使用别名进行相似匹配: ${chineseTitle}`);
      return chineseTitle;
    } else {
      log("info", `[system] [tmdb] 未找到中文别名，使用原标题: ${resultTitle}`);
      return resultTitle;
    }
  } catch (error) {
    // 遇到中断信号直接抛出
    if (error.name === 'AbortError') {
      throw error;
    }
    log("error", `[system] [tmdb] 获取别名失败: ${error.message}`);
    return resultTitle; // 失败则返回原标题
  }
}

// 使用TMDB API 查询日语原名，支持请求合并与引用计数控制
export async function getTmdbJaOriginalTitle(title, signal = null, sourceLabel = 'Unknown') {
  // 优化搜索关键词: 剥离 "Season 2", "第二季" 等后缀
  const cleanTitle = cleanSearchQuery(title);
  if (cleanTitle !== title) {
    log("info", `[system] [tmdb] 优化搜索关键词: "${title}" -> "${cleanTitle}"`);
  }

  // 优先尝试使用本地 Bangumi Data 获取原名与翻译，零延迟且无需 API Key
  if (globals.useBangumiData) {
    const localMatches = await searchBangumiData(cleanTitle, ['tmdb', 'bangumi', 'anidb']);
    if (localMatches && localMatches.length > 0) {
      // searchBangumiData 已按归一化标题排序；此处再按字面相等优先，把与检索词完全一致的条目前置，避免子串混淆（如 "机动战士高达00" 匹配到 "机动战士高达0079"）
      if (localMatches.length > 1) {
        localMatches.sort((a, b) => {
          const aExact = a.titles.some(t => t === cleanTitle);
          const bExact = b.titles.some(t => t === cleanTitle);
          if (aExact && !bExact) return -1;
          if (!aExact && bExact) return 1;
          return 0;
        });
      }
      const m = localMatches[0]; // 取第一个最佳匹配
      const displayTitle = m.titles.find(t => t && t.includes(cleanTitle)) || m.titles[1] || m.title;
      const jaOriginalTitle = m.title; // Bangumi Data 的主标题就是原名

      log("info", `[system] [tmdb] Bangumi-Data 本地命中，提取原名成功: 原名=${jaOriginalTitle}, 别名=${displayTitle}（检索词：${cleanTitle}）`);
      return { title: stripSeasonMarker(jaOriginalTitle), cnAlias: displayTitle };
    }
  }

  if (!globals.tmdbApiKey) {
    log("info", "[system] [tmdb] 未配置API密钥，跳过TMDB网络搜索");
    return null;
  }

  // 检查是否已有相同关键词的搜索任务正在进行
  let task = TMDB_PENDING.get(cleanTitle);

  if (!task) {
    // 创建一个新的控制器，用于控制真正的后台网络请求
    const masterController = new AbortController();

    // 定义搜索核心逻辑
    const executeSearch = async () => {
      try {
        const backgroundSignal = masterController.signal;

        // 内部函数：判断单个媒体是否为动画或日语内容
        const isValidContent = (mediaInfo) => {
          const genreIds = mediaInfo.genre_ids || [];
          const genres = mediaInfo.genres || [];
          const allGenreIds = genreIds.length > 0 ? genreIds : genres.map(g => g.id);
          const originalLanguage = mediaInfo.original_language || '';
          const ANIMATION_GENRE_ID = 16;

          // 动画类型直接通过
          if (allGenreIds.includes(ANIMATION_GENRE_ID)) {
            return { isValid: true, reason: "明确动画类型(genre_id: 16)" };
          }

          // 日语内容通过（涵盖日剧、日影、日综艺）
          if (originalLanguage === 'ja') {
            return { isValid: true, reason: `原始语言为日语(ja),可能是日剧/日影/日综艺` };
          }

          return { 
            isValid: false, 
            reason: `非动画且非日语内容(language: ${originalLanguage}, genres: ${allGenreIds.join(',')})` 
          };
        };

        // 相似度计算函数
        const similarity = (s1, s2) => {
          // 标准化处理
          const normalize = (str) => {
            return str.toLowerCase()
              .replace(/\s+/g, '')
              .replace(/[：:、，。！？；""''（）【】《》]/g, '')
              .trim();
          };

          const n1 = normalize(s1);
          const n2 = normalize(s2);

          // 完全匹配
          if (n1 === n2) return 1.0;

          // 包含关系检查
          const shorter = n1.length < n2.length ? n1 : n2;
          const longer = n1.length >= n2.length ? n1 : n2;

          if (longer.includes(shorter) && shorter.length > 0) {
            // 如果有连词则得到一定加分
            const lengthRatio = shorter.length / longer.length;
            return 0.6 + (lengthRatio * 0.30);
          }

          // 编辑距离计算
          const longer2 = s1.length > s2.length ? s1 : s2;
          const shorter2 = s1.length > s2.length ? s2 : s1;
          if (longer2.length === 0) return 1.0;

          const editDistance = (str1, str2) => {
            str1 = str1.toLowerCase();
            str2 = str2.toLowerCase();
            const costs = [];
            for (let i = 0; i <= str1.length; i++) {
              let lastValue = i;
              for (let j = 0; j <= str2.length; j++) {
                if (i === 0) {
                  costs[j] = j;
                } else if (j > 0) {
                  let newValue = costs[j - 1];
                  if (str1.charAt(i - 1) !== str2.charAt(j - 1)) {
                    newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
                  }
                  costs[j - 1] = lastValue;
                  lastValue = newValue;
                }
              }
              if (i > 0) costs[str2.length] = lastValue;
            }
            return costs[str2.length];
          };

          return (longer2.length - editDistance(longer2, shorter2)) / longer2.length;
        };

        // 第一步：TMDB搜索
        log("info", `[system] [tmdb] 正在搜索 (Shared Task): ${cleanTitle}`);

        // 检查 masterController 是否已被中断
        if (backgroundSignal.aborted) throw new DOMException('Aborted', 'AbortError');

        const respZh = await searchTmdbTitles(cleanTitle, "multi", { signal: backgroundSignal });

        if (!respZh || !respZh.data) {
          log("info", "[system] [tmdb] TMDB搜索结果为空");
          return null;
        }

        const dataZh = typeof respZh.data === "string" ? JSON.parse(respZh.data) : respZh.data;

        if (!dataZh.results || dataZh.results.length === 0) {
          log("info", "[system] [tmdb] TMDB未找到任何结果");
          return null;
        }

        // 第二步：数据清洗与类型严格过滤
        // 拦截所有非目标类型条目，确保只有动画或日文条目能进入核心匹配池
        const validResults = [];
        const invalidItems = [];

        for (const item of dataZh.results) {
          const validation = isValidContent(item);
          if (validation.isValid) {
            validResults.push(item);
          } else {
            const itemTitle = item.name || item.title || "未知";
            invalidItems.push(`${itemTitle}(${validation.reason})`);
          }
        }

        if (validResults.length === 0) {
          log("info", `[system] [tmdb] 数据清洗拦截: 搜索结果中没有任何目标类型(动画/日文)的内容`);
          return null;
        }

        log("info", `[system] [tmdb] 数据清洗完成: 保留 ${validResults.length} 个有效条目参与匹配，过滤 ${invalidItems.length} 个无关条目${invalidItems.length > 0 ? '，过滤详情: ' + invalidItems.join(', ') : ''}`);

        // 第三步：在干净的结果池中找到最相似的结果
        let bestMatch = null;
        let bestScore = -1;
        let bestMatchChineseTitle = null;
        let alternativeTitleFetchCount = 0; // 别名获取计数器
        const MAX_ALTERNATIVE_FETCHES = 5; // 最多获取5个别名
        let skipAlternativeFetch = false; // 是否跳过后续别名获取

        // 遍历经过严格过滤清洗后的干净结果池
        for (const result of validResults) {
          const resultTitle = result.name || result.title || "";
          if (!resultTitle) continue;

          // 先计算原标题的相似度
          const directScore = similarity(cleanTitle, resultTitle);
          const originalTitle = result.original_name || result.original_title || "";
          const originalScore = originalTitle ? similarity(cleanTitle, originalTitle) : 0;
          const initialScore = Math.max(directScore, originalScore);

          // 如果原标题已经100%匹配，标记跳过后续所有别名搜索
          if (initialScore === 1.0 && !skipAlternativeFetch) {
            skipAlternativeFetch = true;
            log("info", `[system] [tmdb] 匹配检查 "${resultTitle}" - 相似度: 100.00% (完全匹配，跳过后续所有别名搜索)`);
            if (initialScore > bestScore) {
              bestScore = initialScore;
              bestMatch = result;
              bestMatchChineseTitle = resultTitle;
            }
            continue;
          }

          // 获取可用的中文标题
          let chineseTitle;
          let finalScore;

          // 检查原标题是否与查询词绝对一致
          const isExactMatch = resultTitle.toLowerCase().trim() === cleanTitle.toLowerCase().trim();

          // 如果强制跳过了，或者它本身就是我们要找的精确匹配词，不再调接口拿别名
          if (skipAlternativeFetch || isExactMatch) {
            chineseTitle = resultTitle;
            finalScore = initialScore;

            if (skipAlternativeFetch && isExactMatch) {
              log("info", `[system] [tmdb] 匹配检查 "${resultTitle}" - 相似度: ${(finalScore * 100).toFixed(2)}% (已找到完全匹配，跳过别名搜索)`);
            } else {
              log("info", `[system] [tmdb] 匹配检查 "${resultTitle}" - 相似度: ${(finalScore * 100).toFixed(2)}%`);
            }
          } else {
            // 非完全匹配且未达到别名获取上限，尝试获取别名
            if (alternativeTitleFetchCount < MAX_ALTERNATIVE_FETCHES) {
              try {
                chineseTitle = await getChineseTitleForResult(result, backgroundSignal, cleanTitle);
                if (chineseTitle !== resultTitle) {
                  alternativeTitleFetchCount++;
                }
              } catch (error) {
                // 如果是中断错误，抛出
                if (error.name === 'AbortError') throw error;
                log("error", `[system] [tmdb] 处理结果失败: ${error.message}`);
                chineseTitle = resultTitle;
              }
            } else {
              chineseTitle = resultTitle;
              log("info", `[system] [tmdb] 已达到别名获取上限(${MAX_ALTERNATIVE_FETCHES})，使用原标题: ${resultTitle}`);
            }

            const finalDirectScore = similarity(cleanTitle, chineseTitle);
            finalScore = Math.max(finalDirectScore, originalScore);

            const displayInfo = chineseTitle !== resultTitle 
              ? `"${resultTitle}" (别名: ${chineseTitle})` 
              : `"${resultTitle}"`;
            log("info", `[system] [tmdb] 匹配检查 ${displayInfo} - 相似度: ${(finalScore * 100).toFixed(2)}%`);

            if (finalScore === 1.0 && !skipAlternativeFetch) {
              skipAlternativeFetch = true;
              log("info", `[system] [tmdb] 通过别名找到完全匹配，跳过后续所有别名搜索`);
            }
          }

          if (finalScore > bestScore) {
            bestScore = finalScore;
            bestMatch = result;
            bestMatchChineseTitle = chineseTitle;
          }
        }

        const MIN_SIMILARITY = 0.4;
        if (!bestMatch || bestScore < MIN_SIMILARITY) {
          log("info", `[system] [tmdb] 最佳匹配相似度过低或未找到匹配 (${bestMatch ? (bestScore * 100).toFixed(2) + '%' : 'N/A'}),跳过`);
          return null;
        }

        log("info", `[system] [tmdb] TMDB最佳匹配: ${bestMatchChineseTitle}, 相似度: ${(bestScore * 100).toFixed(2)}%`);

        // 第四步：获取日语详情
        const mediaType = bestMatch.media_type || (bestMatch.name ? "tv" : "movie");

        const detailResp = await getTmdbJpDetail(mediaType, bestMatch.id, { signal: backgroundSignal });

        let jaOriginalTitle;
        if (!detailResp || !detailResp.data) {
          jaOriginalTitle = bestMatch.name || bestMatch.title;
          log("info", `[system] [tmdb] 使用中文搜索结果标题: ${jaOriginalTitle}`);
        } else {
          const detail = typeof detailResp.data === "string" ? JSON.parse(detailResp.data) : detailResp.data;
          jaOriginalTitle = detail.original_name || detail.original_title || detail.name || detail.title;
          log("info", `[system] [tmdb] 找到日语原名: ${jaOriginalTitle}`);
        }

        // 返回对象，包含原名和别名
        return { title: stripSeasonMarker(jaOriginalTitle), cnAlias: bestMatchChineseTitle };

      } catch (error) {
         if (error.name === 'AbortError') {
             log("info", `[system] [tmdb] 后台搜索任务已完全终止 (${cleanTitle})`);
             return null;
         }
         log("error", "[system] [tmdb] Background Search error:", {
            message: error.message,
            name: error.name,
            stack: error.stack,
         });
         return null;
      }
    };

    // 初始化任务结构
    task = {
      controller: masterController,
      refCount: 0,
      promise: executeSearch().finally(() => {
        // 无论成功失败，移除 Map 记录
        TMDB_PENDING.delete(cleanTitle);
      })
    };

    TMDB_PENDING.set(cleanTitle, task);
    log("info", `[system] [tmdb] 启动新搜索任务: ${cleanTitle}`);
  } else {
    log("info", `[system] [tmdb] 加入正在进行的搜索: ${cleanTitle} (${sourceLabel})`);
  }

  // 增加引用计数
  task.refCount++;

  // 定义退出任务及释放计数的处理函数
  const leaveTask = () => {
    // 再次获取任务确认其仍存在
    const currentTask = TMDB_PENDING.get(cleanTitle);
    if (currentTask === task) {
        task.refCount--;
        if (task.refCount <= 0) {
            log("info", `[system] [tmdb] 所有调用者已取消，终止后台请求: ${cleanTitle}`);
            task.controller.abort();
        }
    }
  };

  // 声明局部变量以供全局释放
  let abortHandler;

  // 处理调用者主动中断的监听
  if (signal) {
    if (signal.aborted) {
        leaveTask();
        log("info", `[system] [tmdb] 搜索已被中断 (Source: ${sourceLabel})`);
        return null;
    }
    signal.addEventListener('abort', leaveTask);
  }

  // 使用 Race 机制等待结果或用户中断
  try {
    const userAbortPromise = new Promise((_, reject) => {
        if (signal) {
            abortHandler = () => reject(new DOMException('Aborted', 'AbortError'));
            signal.addEventListener('abort', abortHandler);
        }
    });

    return await Promise.race([task.promise, userAbortPromise]);

  } catch (error) {
    if (error.name === 'AbortError') {
      log("info", `[system] [tmdb] 搜索已被中断 (Source: ${sourceLabel})`);
      return null;
    }
    log("error", `[system] [tmdb] 搜索异常: ${error.message}`);
    return null;
  } finally {
    // 释放并移除终止信号监听器，防止发生内存泄漏
    if (signal) {
      signal.removeEventListener('abort', leaveTask);
      if (abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    }
  }
}

/**
 * 查询 TMDB 获取中文标题
 * @param {string} title - 标题
 * @param {number|string} season - 季数（可选）
 * @param {number|string} episode - 集数（可选）
 * @returns {Promise<string>} 返回中文标题，如果查询失败则返回原标题
 */
export async function getTMDBChineseTitle(title, season = null, episode = null) {
  // 如果包含中文，直接返回原标题
  if (!isNonChinese(title)) {
    return title;
  }

// 优先尝试本地 Bangumi Data 转换
  if (globals.useBangumiData) {
    const cleanTitle = cleanSearchQuery(title);
    const localMatches = await searchBangumiData(cleanTitle, ['tmdb', 'bangumi', 'anidb']);
    if (localMatches && localMatches.length > 0) {
      const m = localMatches[0];
      // 找一个不全是外文的翻译作为中文名
      const displayTitle = m.titles.find(t => t && !isNonChinese(t)) || m.titles[1];
      if (displayTitle && !isNonChinese(displayTitle)) {
        log("info", `[system] [tmdb] 命中本地 Bangumi Data: ${title} -> ${displayTitle}（检索词：${cleanTitle}）`);
        return displayTitle;
      }
    }
  }

  // 判断是电影还是电视剧
  const isTV = season !== null && season !== undefined;
  const mediaType = isTV ? 'tv' : 'movie';

  try {
    // 搜索媒体内容
    const searchResponse = await searchTmdbTitles(title, mediaType);

    // 检查是否有结果
    if (!searchResponse.data.results || searchResponse.data.results.length === 0) {
      log("info", '[system] [tmdb] TMDB未找到任何结果');
      return title;
    }

    const results = searchResponse.data.results;
    const getLocalized = result => isTV ? result.name : result.title;
    const getOriginal = result => isTV ? result.original_name : result.original_title;
    const titleKey = value => normalizeTitleForMatch(value).toLowerCase();
    const queryKey = titleKey(title);

    // 原标题或本地化标题与查询词一致的作品才是同一部，避免同名无关条目抢先命中
    const exactMatches = results.filter(result =>
      titleKey(getOriginal(result)) === queryKey || titleKey(getLocalized(result)) === queryKey
    );

    // 精确命中时从命中池选择，否则沿用首个含中文名的结果、再回退首个结果
    const candidatePool = exactMatches.length > 0 ? exactMatches : results;
    const selectedResult = candidatePool.find(result => {
      const localized = getLocalized(result);
      return localized && !isNonChinese(localized);
    }) || candidatePool[0];

    // 本地化标题为中文时直接使用，否则从别名中提取中文名
    let chineseTitle = getLocalized(selectedResult);
    if (exactMatches.length > 0 && !hasChineseTitle(chineseTitle)) {
      const alternatives = await getTmdbAlternativeTitles(mediaType, selectedResult.id);
      chineseTitle = pickChineseTitleFromAlternatives(alternatives) || chineseTitle;
    }

    if (exactMatches.length > 0 && !hasChineseTitle(chineseTitle)) {
      const aliasMatch = await findAliasConfirmedChineseTitle({
        mediaType,
        results,
        queryKey,
        excludedIds: new Set(exactMatches.map(result => result.id)),
        getLocalized,
        getOriginal,
      });
      if (aliasMatch.title) {
        chineseTitle = aliasMatch.title;
        log("info", `[system] [tmdb] 精确同名条目无中文，按别名确认中文标题: ${chineseTitle}`);
      } else if (aliasMatch.ambiguous) {
        log("warn", `[system] [tmdb] 多个中文候选均匹配别名 "${title}"，无法确认版本，保留原标题`);
      }
    }

    // 如果有中文标题则返回，否则返回原标题
    if (chineseTitle) {
      log("info", `[system] [tmdb] 原标题: ${title} -> 中文标题: ${chineseTitle}`);
      return chineseTitle;
    } else {
      return title;
    }

  } catch (error) {
    log("error", '[system] [tmdb] 查询 TMDB 时出错:', error);
    return title;
  }
}

// =====================
// 智能标题替换相关函数
// =====================

// 季与分部标记：第X季/期/部、第X赛段、2nd Season、1st STAGE、season N、sN、part/act/phase N、the final season
const SEASON_MARKER_SOURCE = '第?\\s*(?:\\d+|[一二三四五六七八九十]+)\\s*(?:[季期部]|赛段)|\\d+(?:st|nd|rd|th)\\s+(?:season|stage)|season\\s*\\d+|s\\d+|part\\s*\\d+|act\\s*\\d+|phase\\s*\\d+|the\\s+final\\s+season';

// 假名范围：波浪号两侧同为假名时属词内长音符（如「も～っと」「地獄先生ぬ～べ～」），不构成副标题分隔
const KANA_SOURCE = '\\u3041-\\u3096\\u30A1-\\u30FA\\u30FC';

// 副标题分隔：冒号后须有空白；波浪号至少一侧非假名；半角、全角与 U+301C 波浪号一并识别
const SUBTITLE_SEPARATOR_SOURCE = `[:：]\\s|[~～\\u301C](?![${KANA_SOURCE}]|$)|(?<![${KANA_SOURCE}])[~～\\u301C]`;
const SUBTITLE_SEPARATOR_FALLBACK_SOURCE = `[:：]\\s|[~～\\u301C](?![${KANA_SOURCE}]|$)`;

// 识别季度、赛段、剧场版、外传、副标题等后缀信息的正则白名单
const SUFFIX_PATTERN = createCompatRegExp(
  `(?:\\s+|^)(?:${SEASON_MARKER_SOURCE}|(?:movie|film|ova|oad|sp|剧场版|劇場版|续[篇集]|外传)(?![a-z]))|${SUBTITLE_SEPARATOR_SOURCE}|\\s+.*?篇|(?<=\\s|^)\\d+$`,
  'i',
  `(?:\\s+|^)(?:${SEASON_MARKER_SOURCE}|(?:movie|film|ova|oad|sp|剧场版|劇場版|续[篇集]|外传)(?![a-z]))|${SUBTITLE_SEPARATOR_FALLBACK_SOURCE}|\\s+.*?篇|\\d+$`,
);

// 出站检索词只剥离季与分部标记，分隔符与影片类型词属于标题本身
const SEASON_MARKER_PATTERN = new RegExp(`(?:\\s+|^)(?:${SEASON_MARKER_SOURCE})`, 'i');

const SEPARATOR_REGEX = createCompatRegExp(` |${SUBTITLE_SEPARATOR_SOURCE}`, '', ` |${SUBTITLE_SEPARATOR_FALLBACK_SOURCE}`);

/**
 * 寻找标题中属于后缀或季度信息的起始位置
 * @param {string} title 原标题
 * @returns {number} 后缀起始索引
 */
function detectSuffixStart(title) {
  const match = title.match(SUFFIX_PATTERN);
  return match ? match.index : title.length;
}

/**
 * 利用后缀正则清洗搜索关键词，移除季度等信息以提高 TMDB 搜索命中率
 * @param {string} title 原始标题
 * @returns {string} 清洗后的标题主体
 */
export function cleanSearchQuery(title) {
  const limit = detectSuffixStart(title);
  if (limit < title.length) {
    return title.substring(0, limit).trim();
  }
  return title;
}

/**
 * 剥离标题中的季与分部标记，得到适合作为检索关键词的标题主体
 * 标记出现在标题开头或剥离后为空时保留原标题，避免检索关键词被清空
 * @param {string} title 原始标题
 * @returns {string} 去除季与分部标记的标题
 */
export function stripSeasonMarker(title) {
  const match = title.match(SEASON_MARKER_PATTERN);
  return match ? title.substring(0, match.index).trim() || title : title;
}

/**
 * 根据 TMDB 中文别名对番剧列表进行智能标题替换
 * @param {Array} animes 待处理的 anime 对象列表
 * @param {string} cnAlias TMDB 中文别名
 */
export function smartTitleReplace(animes, cnAlias) {
  if (!animes || animes.length === 0 || !cnAlias) return;

  let validCount = 0;
  // 遍历列表执行属性兜底赋值，并统计实际需要执行标题替换的有效条目数
  for (const anime of animes) {
    anime._displayTitle = anime._displayTitle || anime.title || "";
    if (!(anime.isLocalPriority || anime._displayTitle.includes(cnAlias))) {
      validCount++;
    }
  }

  // 若有效替换条目数为0，说明均已处理或无需处理，直接静默退出
  if (validCount === 0) return;

  log("info", `[system] [tmdb] 启动智能替换，目标别名: "${cnAlias}"，待处理条目: ${validCount}`);

  // 计算所有标题主体部分的 LCP (最长公共前缀)
  const baseTitles = animes.map(a => {
    const t = a.org_title || a.title || "";
    return t.substring(0, detectSuffixStart(t));
  });

  let lcp = "";
  if (baseTitles.length > 0) {
    const sorted = baseTitles.concat().sort();
    const a1 = sorted[0], a2 = sorted[sorted.length - 1];
    let i = 0;
    while (i < a1.length && a1.charAt(i) === a2.charAt(i)) i++;
    lcp = a1.substring(0, i);
  }

  if (lcp && lcp.length > 1) {
    log("info", `[system] [tmdb] 计算出最长公共前缀 (LCP): "${lcp}"`);
  }

  // 执行具体的智能替换策略
  for (const anime of animes) {
    const originalTitle = anime.title || "";

    // 过滤已被本地数据处理或已含目标别名的条目
    if (anime.isLocalPriority || originalTitle.includes(cnAlias)) continue;

    // 策略 A: LCP 模式
    if (lcp && lcp.length > 1 && originalTitle.startsWith(lcp)) {
      const suffix = originalTitle.substring(lcp.length).trim();
      anime._displayTitle = suffix ? `${cnAlias}${suffix.match(/^[~～:：]/) ? '' : ' '}${suffix}` : cnAlias;
      log("info", `[system] [tmdb] [LCP模式] "${originalTitle}" -> "${anime._displayTitle}"`);
    } else {
      const match = originalTitle.match(SEPARATOR_REGEX);
      if (match) {
        const prefix = originalTitle.substring(0, match.index).trim();
        const suffix = originalTitle.substring(match.index);
        // 策略 B1: 前缀保护模式（防止截断季数等特征前缀）
        if (prefix && SUFFIX_PATTERN.test(prefix)) {
          const subMatch = suffix.trim().match(SEPARATOR_REGEX);
          const subSuffix = subMatch ? suffix.trim().substring(subMatch.index) : '';
          anime._displayTitle = `${prefix} ${cnAlias}${subSuffix}`;
          log("info", `[system] [tmdb] [前缀保护模式] "${originalTitle}" -> "${anime._displayTitle}"`);
        } else {
          // 策略 B2: 常规分隔符模式
          anime._displayTitle = cnAlias + suffix;
          log("info", `[system] [tmdb] [分隔符模式] "${originalTitle}" -> "${anime._displayTitle}"`);
        }
      } else {
        // 策略 C: 安全兜底模式
        if (isNonChinese(originalTitle)) {
          anime._displayTitle = cnAlias;
          log("info", `[system] [tmdb] [纯外文全替模式] "${originalTitle}" -> "${anime._displayTitle}"`);
        } else {
          log("info", `[system] [tmdb] [跳过替换] "${originalTitle}" 含有中文且特征不符，拒绝强制全替以防误杀`);
        }
      }
    }
  }
}

// =====================
// TMDB 季边界映射
// =====================

/**
 * 将 bangumi-data 的 TMDB 扁平检索结果转换为跨季边界序列.
 * 每个 matchedSiteKey 为 'tmdb' 的结果, 其 siteId 形如 "tv/{id}" 或
 * "tv/{id}/season/N/episode/{M}", M 为该条目在 TMDB 绝对编号中的起始集数;
 * 收集同一 tv/{id} 下各条目起始集数即可推算跨季映射边界
 * @param {Array<Object>} matches searchBangumiData 返回的扁平结果数组
 * @returns {Array<{order:number, startEpisode:number, title:string, tmdbId:string}>|null}
 */
export function buildTmdbSeasonBoundaries(matches) {
  const baseMaps = new Map();

  for (const m of matches) {
    if (!m || m.matchedSiteKey !== 'tmdb' || !m.siteId) continue;

    const epMatch = m.siteId.match(/^(tv\/\d+)(?:\/season\/\d+\/episode\/(\d+))?$/);
    if (!epMatch) continue;

    const baseId = epMatch[1];
    const startEp = epMatch[2] ? parseInt(epMatch[2], 10) : 1;

    const entry = { order: 0, startEpisode: startEp, title: m.title || '', tmdbId: baseId };
    if (!baseMaps.has(baseId)) {
      baseMaps.set(baseId, [entry]);
    } else {
      baseMaps.get(baseId).push(entry);
    }
  }

  if (baseMaps.size === 0) return null;

  const best = [...baseMaps.entries()]
    .sort((a, b) => b[1].length - a[1].length)[0];

  // 同一 tv id 下起点 1 的条目（裸 tv/{id} 与 episode/1）只保留一条：续作重复收录裸基键时会产生多条起点 1，排序后使后续所有季位次整体错位
  const seenStart = new Set();
  const unique = [];
  for (const entry of best[1]) {
    if (seenStart.has(entry.startEpisode)) continue;
    seenStart.add(entry.startEpisode);
    unique.push(entry);
  }
  if (unique.length < 2) return null;

  unique.sort((a, b) => a.startEpisode - b.startEpisode);
  for (let i = 0; i < unique.length; i++) {
    unique[i].order = i + 1;
  }
  return unique;
}

/**
 * 依据番剧标题从 bangumi-data 推导 TMDB 跨季边界, 用于在目标集不在首季时跳过无关季号
 * @param {string} title 检索标题 (直接传给 searchBangumiData, 内部已做季剥离处理)
 * @param {(title: string, siteKeys: string[]) => Promise<Array<Object>>} [searchFn]
 * @returns {Promise<Array<{order:number, startEpisode:number, title:string, tmdbId:string}>|null>}
 */
export async function getTmdbSeasonBoundaries(title, searchFn = searchBangumiData) {
  if (!globals.useBangumiData) return null;

  try {
    const matches = await searchFn(title, ['tmdb']);
    return buildTmdbSeasonBoundaries(matches);
  } catch (e) {
    log('warn', `[system] [tmdb] Bangumi-Data 本地获取TMDB季边界失败: ${e.message}（检索词：${title}）`);
    return null;
  }
}

const recoveryExcludedTitle = /剧场|劇場|电影|電影|特别|特別|外传|外傳|番外|休息时间|休憩時間|\b(?:movie|film|ova|oad|special|spin[- ]?off)\b/i;
const recoveryTitleKey = value => normalizeTitleForMatch(value).replace(/\s+/g, '').toLowerCase();

function parseRecoverySeasonTitle(value) {
  // 剥离来源后缀、"(年份/未知)…【类型】"后缀块与孤立年份括号；【】内不含季标记的标题本体（如「【我推的孩子】」）保留
  const title = String(value || '').replace(/\s*from\s+.+$/i, '')
    .replace(/\(((?:19|20)\d{2}|未知)\)[^（）()]*【[^】]*】/g, '')
    .replace(/[（(](?:19|20)\d{2}[)）]/g, '').trim();
  const match = title.match(/第\s*([一二三四五六七八九十百\d]+)\s*[季期]|\b(?:season\s*|s)(\d+)\b|\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  return {
    season: match ? (match[1] ? convertChineseNumber(match[1]) : Number(match[2] || match[3])) : null,
    base: recoveryTitleKey(match ? title.slice(0, match.index) : title),
    suffix: match ? title.slice(match.index + match[0].length).trim() : '',
    partOnly: !match && /\b(?:part|cour)\s*\d+|[前後后]半|[篇編]/i.test(title)
  };
}

function recoverySeasonIdentity(titles) {
  const parsed = titles.map(parseRecoverySeasonTitle);
  const seasons = new Set(parsed.map(t => t.season).filter(s => s !== null));
  return { parsed, season: seasons.size === 1 ? [...seasons][0] : null, conflict: seasons.size > 1 };
}

export function buildRecoverySeasonBoundaries(matches, { tvId = null } = {}) {
  const groups = new Map();
  for (const item of Array.isArray(matches) ? matches : []) {
    if (item?.matchedSiteKey !== 'tmdb' || (item.type && item.type !== 'tv') || recoveryExcludedTitle.test(item.title || '')) continue;
    const site = String(item.siteId || '').match(/^tv\/(\d+)(?:\/season\/(\d+)\/episode\/(\d+))?$/);
    if (!site || (tvId !== null && String(tvId) !== site[1]) || (site[2] && Number(site[2]) !== 1)) continue;
    const key = `tv/${site[1]}`;
    if (!groups.has(key)) groups.set(key, []);
    const titles = [...new Set([item.title, ...(item.titles || [])].filter(Boolean))].sort();
    const identity = recoverySeasonIdentity(titles);
    // A bare series URL on a sequel duplicates the parent; it is not an episode-1 boundary.
    if (!site[3] && identity.season > 1 && !identity.conflict) continue;
    groups.get(key).push({ title: item.title, startEpisode: Number(site[3] || 1), titles, identity, year: Number(String(item.begin || '').slice(0, 4)) || null });
  }
  // Do not choose whichever unrelated TMDB ID happens to have the most entries.
  if (groups.size !== 1) return null;
  const [tmdbId, rows] = [...groups][0];
  const seasons = new Map();
  const titleStarts = new Map();
  for (const row of rows) {
    const { identity, startEpisode } = row;
    if (identity.conflict || !Number.isSafeInteger(startEpisode) || startEpisode < 1) return null;
    const identityKey = row.titles.map(recoveryTitleKey).sort().join('|');
    if (titleStarts.has(identityKey) && titleStarts.get(identityKey) !== startEpisode) return null;
    titleStarts.set(identityKey, startEpisode);
    const order = identity.season ?? (startEpisode === 1 && !identity.parsed.some(t => t.partOnly) ? 1 : null);
    if (!Number.isSafeInteger(order) || order < 1) return null;
    if (!seasons.has(order)) seasons.set(order, []);
    seasons.get(order).push(row);
  }
  if (seasons.size < 2) return null;
  const result = [...seasons].sort(([a], [b]) => a - b).map(([order, parts]) => {
    const titles = [...new Set(parts.flatMap(p => p.titles))].sort();
    const startEpisode = Math.min(...parts.map(p => p.startEpisode));
    const firstPartTitles = [...new Set(parts.filter(p => p.startEpisode === startEpisode).flatMap(p => p.titles))].sort();
    const years = [...new Set(parts.filter(part => part.startEpisode === startEpisode).map(part => part.year).filter(Boolean))];
    return { order, startEpisode, title: titles[0], titles, firstPartTitles, tmdbId, years };
  });
  const baseTitles = new Set(seasons.get(1)?.flatMap(row => row.identity.parsed.map(t => t.base)));
  for (let i = 0; i < result.length; i++) {
    const current = result[i];
    const next = result[i + 1];
    if (current.order !== i + 1 || (i === 0 && current.startEpisode !== 1) || current.years.length > 1) return null;
    if (next && seasons.get(current.order).some(row => row.startEpisode >= next.startEpisode)) return null;
    if (seasons.get(current.order).some(row => row.startEpisode > current.startEpisode && !row.identity.parsed.some(t => t.suffix || t.partOnly))) return null;
    if (!seasons.get(current.order).some(row => row.identity.parsed.some(t => baseTitles.has(t.base)))) return null;
  }
  return result;
}

export function resolveTmdbEpisodeMapping(boundaries, season, episode) {
  if (season !== 1 || !Number.isSafeInteger(episode) || episode < 1 || !boundaries) return null;
  const boundary = boundaries.findLast(item => episode >= item.startEpisode);
  if (!boundary || boundary.order === 1) return null;
  return { season: boundary.order, episode: episode - boundary.startEpisode + 1, boundary };
}

export function matchesSeasonBoundary(anime, boundary) {
  if (!anime || /movie|ova|oad|special|电影|剧场|特[别別]/i.test(`${anime.type || ''} ${anime.typeDescription || ''}`)) return false;
  const identity = recoverySeasonIdentity([anime.animeTitle, ...(anime.aliases || [])].filter(Boolean));
  if (identity.conflict || identity.season !== boundary.order) return false;
  const bases = new Set(boundary.titles.map(parseRecoverySeasonTitle).filter(t => t.season === boundary.order).map(t => t.base));
  const primary = parseRecoverySeasonTitle(anime.animeTitle);
  if (primary.season !== boundary.order || !bases.has(primary.base)) return false;
  if (!primary.suffix) return true;
  return (boundary.firstPartTitles || []).some(title => {
    const first = parseRecoverySeasonTitle(title);
    return first.base === primary.base && first.season === primary.season && normalizeTitleForMatch(first.suffix) === normalizeTitleForMatch(primary.suffix);
  });
}

export function resolveRecoveryContext(matches, request) {
  if (!Number.isSafeInteger(request.season) || request.season < 1 || !Number.isSafeInteger(request.episode) || request.episode < 1) return null;
  const boundaries = buildRecoverySeasonBoundaries(matches);
  if (!boundaries) return null;
  const query = parseRecoverySeasonTitle(request.title);
  const bases = [...new Set(boundaries[0].titles.map(parseRecoverySeasonTitle).map(entry => entry.base))];
  if (!bases.includes(query.base) || query.partOnly || recoveryExcludedTitle.test(request.title)) return null;
  let boundary = boundaries.find(entry => entry.order === request.season);
  if (!boundary) return null;
  const firstYear = boundaries[0].years[0] || null;
  if (request.year && request.year !== firstYear && request.year !== boundary.years[0]) return null;
  const absoluteEpisode = request.season === 1 ? request.episode : boundary.startEpisode + request.episode - 1;
  if (request.season === 1) {
    boundary = [...boundaries].reverse().find(entry => absoluteEpisode >= entry.startEpisode);
    if (boundary.order === 1) return null;
  }
  const next = boundaries.find(entry => entry.order === boundary.order + 1);
  if (next && absoluteEpisode >= next.startEpisode) return null;
  return { boundary, boundaries, bases, firstYear, absoluteEpisode, relativeEpisode: absoluteEpisode - boundary.startEpisode + 1, season: boundary.order, end: next ? next.startEpisode - 1 : null };
}

function readRecoveryEpisodeNumber(episode) {
  const title = String(episode.episodeTitle || '').replace(/【[^】]*】/g, '').trim();
  if (recoveryExcludedTitle.test(title) || /^(?:OP|ED|Opening|Ending)\b/i.test(title)) return { number: null, season: null };
  const scoped = title.match(/\bS(\d+)E(\d+)\b|第\s*(\d+)\s*季\s*第\s*(\d+)\s*[集话話回]/i);
  return scoped
    ? { number: Number(scoped[2] || scoped[4]), season: Number(scoped[1] || scoped[3]) }
    : { number: extractEpisodeNumberFromTitle(title) ?? (title.match(/[_\-.](\d+)$/) ? Number(title.match(/[_\-.](\d+)$/)[1]) : null), season: null };
}

export function inspectRecoveryCandidate(anime, episodes, context, request) {
  const primary = parseRecoverySeasonTitle(anime.animeTitle);
  const identity = recoverySeasonIdentity([anime.animeTitle, ...(anime.aliases || [])].filter(Boolean));
  const reject = reason => ({ reason, targets: [], provenWrong: false });
  if (anime.source === 'local' || identity.conflict || !context.bases.includes(primary.base) || primary.partOnly) return reject('作品身份不明确');
  if (primary.season === null && identity.season !== null) return reject('全集与别名季号存在歧义');
  const year = extractYear(anime.animeTitle) || Number(String(anime.startDate || '').slice(0, 4)) || null;
  const candidateBoundary = context.boundaries.find(entry => entry.order === primary.season) || context.boundary;
  const years = [context.firstYear, ...candidateBoundary.years].filter(Boolean);
  if (request.year && (!year || !years.length)) return reject('缺少版本年份证据');
  if (year && years.length && !years.includes(year)) return reject('版本年份不符');
  if (recoveryExcludedTitle.test(`${anime.animeTitle} ${anime.type || ''} ${anime.typeDescription || ''}`)) return reject('非正片候选');
  if (primary.season !== null && primary.season !== context.season) return { ...reject('非目标季'), provenWrong: true };
  if (primary.suffix && !context.boundary.firstPartTitles.some(title => {
    const first = parseRecoverySeasonTitle(title);
    return first.base === primary.base && recoveryTitleKey(first.suffix) === recoveryTitleKey(primary.suffix);
  })) return reject('分段编号无证据');
  const rows = episodes.map(episode => ({ episode, ...readRecoveryEpisodeNumber(episode) }));
  const numbered = rows.filter(row => Number.isSafeInteger(row.number) && row.number > 0);
  const numbers = [...new Set(numbered.map(row => row.number))].sort((left, right) => left - right);
  if (!numbers.length) return reject('无明确集号');
  const sequence = numbered.map(row => row.number);
  if (sequence.some((number, index) => index > 0 && number < sequence[index - 1])) return reject('编号出现重置');
  const first = numbers[0];
  const last = numbers[numbers.length - 1];
  const count = context.end === null ? null : context.end - context.boundary.startEpisode + 1;
  let mode = null;
  const relativeRange = first >= 1 && (count === null ? last < context.boundary.startEpisode : last <= count);
  const absoluteRange = first >= context.boundary.startEpisode && (context.end === null || last <= context.end);
  if (numbered.every(row => row.season === context.season)) {
    if (relativeRange !== absoluteRange) mode = relativeRange ? 'relative' : 'absolute';
    else if (relativeRange && absoluteRange) return reject('编号范围存在歧义');
  } else if (numbered.some(row => row.season !== null)) {
    return reject('分集季号冲突');
  } else if (primary.season === null) {
    if (first === 1 && last >= context.absoluteEpisode && numbers.length === last) mode = 'absolute';
  } else if (relativeRange !== absoluteRange) {
    mode = relativeRange ? 'relative' : 'absolute';
  }
  if (!mode) return reject('编号范围存在歧义');
  const target = mode === 'relative' ? context.relativeEpisode : context.absoluteEpisode;
  return { reason: `${mode}:${target}`, targets: numbered.filter(row => row.number === target).map(row => row.episode), mode, target, provenWrong: false };
}

export function isProvenWrongEpisode(inspection, episode) {
  const { number } = readRecoveryEpisodeNumber(episode);
  return number !== null && (inspection.provenWrong || (inspection.mode && number !== inspection.target));
}
