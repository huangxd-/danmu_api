import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from "../utils/log-util.js";
import { httpGet, buildQueryString } from "../utils/http-util.js";
import { convertToAsciiSum } from "../utils/codec-util.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { printFirst200Chars, titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle } from "../utils/common-util.js";
import { SegmentListResponse } from '../models/dandan-model.js';
import { resolveSourceChannels } from '../utils/source-channels.js';

const XIGUA_HOSTS = Object.freeze({
  main: 'https://api.ixigua.com',
  backup: 'https://api3-normal-c-hl.ixigua.com',
});
const XIGUA_HEADERS = Object.freeze({
  "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Version/17.5 Mobile/15A5370a Safari/602.1",
  "referer": "https://m.ixigua.com/",
});

// =====================
// 获取西瓜视频弹幕
// =====================
class XiguaSource extends BaseSource {
  async search(keyword) {
    try {
      const searchUrl = `https://m.ixigua.com/s/${keyword}`;

      const retryStatusCodes = [500, 502, 503, 504];
      let searchResp;
      for (let attempt = 0; attempt < 2; attempt++) {
        searchResp = await httpGet(searchUrl, {
          headers: {
            "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Version/17.5 Mobile/15A5370a Safari/602.1"
          },
          validStatusCodes: retryStatusCodes,
          bypassCache: attempt > 0,
        });
        const status = Number(searchResp?.statusCode ?? searchResp?.status ?? 200);
        if (attempt === 0 && retryStatusCodes.includes(status)) {
          log("warn", `[xigua] 搜索 HTTP ${status}，重试一次`);
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        if (status >= 400) throw new Error(`搜索 HTTP ${status}`);
        break;
      }

      const html = searchResp?.data;
      if (typeof html !== "string") throw new Error("搜索响应不是有效的 HTML 文本");
      const animes = [];

      // 首先提取包含"相关视频"的section (注意:s-long-video-card后面可能还有其他内容)
      const sectionRegex = /<section class="search-section">[\s\S]*?<h2 class="search-section-title">[\s\S]*?相关视频[\s\S]*?<\/h2>[\s\S]*?<div class="s-long-video-card">([\s\S]*?)<\/div><\/div><\/div>/;
      const sectionMatch = html.match(sectionRegex);

      if (sectionMatch) {
        const sectionContent = sectionMatch[1]; // 获取s-long-video-card内的内容
        
        // 使用正则表达式匹配每个视频条目
        const videoRegex = /<div class="s-long-video">[\s\S]*?(?=<div class="s-long-video">|$)/g;
        const videoCards = sectionContent.match(videoRegex) || [];

        videoCards.forEach(card => {
          // 提取URL
          const urlMatch = card.match(/href="(\/video\/\d+)"/);
          const url = urlMatch ? `https://m.ixigua.com${urlMatch[1]}` : '';
          
          // 提取标题
          const titleMatch = card.match(/<h3 class="s-long-video-info-title">[\s\S]*?title="([^"]+)"/);
          const title = titleMatch ? titleMatch[1] : '';

          // 提取图片URL
          const imgMatch = card.match(/<img src="([^"]+)"/);
          let img = imgMatch ? imgMatch[1] : '';
          // 如果图片URL是相对路径,补全为完整URL
          if (img && img.startsWith('//')) {
            img = 'https:' + img;
          }
          // 替换HTML实体 &amp; 为 &
          img = img.replace(/&amp;/g, '&');
          
          // 提取类型和年份 (格式: 电视剧/中国大陆/2006)
          const typeYearMatch = card.match(/<p>([^<]+\/[^<]+\/\d{4})<\/p>/);
          let type = '';
          let year = '';
          
          if (typeYearMatch) {
            const parts = typeYearMatch[1].split('/');
            type = parts[0] || ''; // 电视剧
            year = parts[2] || ''; // 2006
          }
          
          if (url && title) {
            animes.push({
              name: title,
              type: type,
              year: year,
              img: img,
              url: url
            });
          }
        });
      } else {
        log("info", "[xigua] xiguaSearchresp: 相关视频的section 不存在");
        return [];
      }

      // 正常情况下输出 JSON 字符串
      log("info", `[xigua] 搜索找到 ${animes.length} 个有效结果`);
      return animes;
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[xigua] getXiguaAnimes error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return [];
    }
  }

  async getDetail(id) {
    try {
      // https://www.douyin.com/lvdetail/6551333775337325060
      // https://m.ixigua.com/video/6551333775337325060
      const itemId = id.split('/').pop();
      const detailUrl = `https://m.ixigua.com/video/${itemId}`;
      
      const resp = await httpGet(detailUrl, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Version/17.5 Mobile/15A5370a Safari/602.1"
        },
      });

      // 判断 resp 和 resp.data 是否存在
      if (!resp || !resp.data) {
        log("info", "[xigua] getXiguaDetail: 请求失败或无数据返回");
        return 0;
      }

      const match = resp.data.match(/"duration"\s*:\s*([\d.]+)/);
      return match ? parseFloat(match[1]) : 0;
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[xigua] getXiguaDetail error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return 0;
    }
  }

  async getEpisodes(id) {
    try {
      const detailUrl = `https://m.ixigua.com/video/${id}`;

      const detailResp = await httpGet(detailUrl, {
        headers: {
          "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Version/17.5 Mobile/15A5370a Safari/602.1"
        }
      });

      // 判断 resp 和 resp.data 是否存在
      if (!detailResp || !detailResp.data) {
        log("info", "[xigua] getXiguaEposides: 请求失败或无数据返回");
        return [];
      }

      const episodesMatch = detailResp.data.match(/"episodes_list"\s*:\s*(\[[\s\S]*?\})\s*\]/);

      if (episodesMatch) {
        try {
          // 提取并解析JSON数据
          const episodesJsonStr = episodesMatch[0].replace(/"episodes_list"\s*:\s*/, '');
          const episodes = JSON.parse(episodesJsonStr);
          
          // 生成播放链接列表
          const playlistUrls = episodes.map(ep => ({
            seq_num: ep.seq_num,
            title: ep.title || `第${ep.seq_num}集`,
            url: `https://m.ixigua.com/video/${ep.gid}`,
            gid: ep.gid,
            cover_image_url: ep.cover_image_url
          }));
          
          // 如果需要，可以返回或进一步处理这个列表
          return playlistUrls;
          
        } catch (e) {
          log("error", "[xigua] 解析episodes_list失败:", e);
        }
      } else {
        log("info", "[xigua] getXiguaEposides: episodes_list 不存在");
        return [];
      }
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[xigua] getXiguaEposides error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return [];
    }
  }

  /**
   * 处理搜索结果
   * @param {Array} sourceAnimes 原始数据
   * @param {string} queryTitle 关键词
   * @param {Array} curAnimes 结果池
   * @param {Map|null} detailStore 详情缓存
   * @param {number|null} querySeason 目标季度
   */
  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    const tmpAnimes = [];

    // 添加错误处理，确保sourceAnimes是数组
    if (!sourceAnimes || !Array.isArray(sourceAnimes)) {
      log("error", "[xigua] sourceAnimes is not a valid array");
      return [];
    }

    // 基础标题与季度匹配过滤
    let filteredAnimes = sourceAnimes.filter(s => titleMatches(s.name, queryTitle, querySeason));

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const s = extractSeasonNumberFromAnimeTitle(anime.name).season;
        return s === resolvedQuerySeason || (resolvedQuerySeason === 1 && s === null);
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[xigua] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    // 使用 map 和 async 时需要返回 Promise 数组，并等待所有 Promise 完成
    const processXiguaAnimes = await Promise.all(filteredAnimes.map(async (anime) => {
        try {
          const albumId = anime.url.split('/').pop();
          const eps = await this.getEpisodes(albumId);
          let links = [];
          for (const ep of eps) {
            const epTitle = ep.title;
            links.push({
              "name": epTitle,
              "url": ep.url,
              "title": `【xigua】 ${epTitle}`
            });
          }

          if (links.length > 0) {
            let transformedAnime = {
              animeId: convertToAsciiSum(albumId),
              bangumiId: String(albumId),
              animeTitle: `${anime.name}(${anime.year})【${anime.type}】from xigua`,
              type: anime.type,
              typeDescription: anime.type,
              imageUrl: anime.img,
              startDate: generateValidStartDate(anime.year),
              episodeCount: links.length,
              rating: 0,
              isFavorited: true,
              source: "xigua",
            };

            tmpAnimes.push(transformedAnime);

            addAnime({...transformedAnime, links: links}, detailStore);

            if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
          }
        } catch (error) {
          log("error", `[xigua] Error processing anime: ${error.message}`);
        }
      })
    );

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);

    return processXiguaAnimes;
  }

  async getEpisodeDanmu(id) {
    log("info", "[xigua] 开始从本地请求西瓜视频弹幕...", id);
    
    // 获取弹幕分段数据
    const segmentResult = await this.getEpisodeDanmuSegments(id);
    if (!segmentResult || !segmentResult.segmentList || segmentResult.segmentList.length === 0) {
      return [];
    }

    const segmentList = segmentResult.segmentList;
    log("info", `[xigua] 弹幕分段数量: ${segmentList.length}`);

    // 并发请求所有弹幕段，限制并发数量为50
    const MAX_CONCURRENT = 100;
    const allComments = [];
    
    // 将segmentList分批处理，每批最多MAX_CONCURRENT个请求
    for (let i = 0; i < segmentList.length; i += MAX_CONCURRENT) {
      const batch = segmentList.slice(i, i + MAX_CONCURRENT);
      
      // 并发处理当前批次的请求
      const batchPromises = batch.map(segment => this.getEpisodeSegmentDanmu(segment));
      const batchResults = await Promise.allSettled(batchPromises);
      
      // 处理结果
      for (let j = 0; j < batchResults.length; j++) {
        const result = batchResults[j];
        const segment = batch[j];
        const start = segment.segment_start;
        const end = segment.segment_end;
        
        if (result.status === 'fulfilled') {
          const comments = result.value;
          
          if (comments && comments.length > 0) {
            allComments.push(...comments);
          }
        } else {
          log("error", `[xigua] 获取弹幕段失败 (${start}-${end}s):`, result.reason.message);
        }
      }
      
      // 批次之间稍作延迟，避免过于频繁的请求
      if (i + MAX_CONCURRENT < segmentList.length) {
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }

    if (allComments.length === 0) {
      log("info", `[xigua] 西瓜视频: 该视频暂无弹幕数据 (vid=${id})`);
      return [];
    }

    printFirst200Chars(allComments);

    return allComments;
  }

  async getEpisodeDanmuSegments(id) {
    log("info", "[xigua] 获取西瓜视频弹幕分段列表...", id);

    const itemId = id.split('/').pop();
    const duration = await this.getDetail(id) * 1000;
    log("info", "[xigua] itemId:", itemId);
    log("info", "[xigua] duration:", duration);

    const segmentDuration = 300000; // 每个分片5分钟
    const segmentList = [];

    for (let i = 0; i < duration; i += segmentDuration) {
      const segmentStart = i; // 转换为毫秒
      const segmentEnd = Math.min(i + segmentDuration, duration); // 不超过总时长

      const danmuQueryString = buildQueryString({
        item_id: itemId,
        start_time: segmentStart,
        end_time: segmentEnd,
        format: "json"
      });

      const danmuUrl = `https://api.ixigua.com/vapp/danmaku/list/v1/?${danmuQueryString}`;
      
      segmentList.push({
        "type": "xigua",
        "segment_start": segmentStart,
        "segment_end": segmentEnd,
        "url": danmuUrl
      });
    }

    return new SegmentListResponse({
      "type": "xigua",
      "segmentList": segmentList
    });
  }

  async getEpisodeSegmentDanmu(segment) {
    const canonicalUrl = segment.url.replace(
      /^(https?:\/\/)ib\.snssdk\.com(?=\/vapp\/danmaku\/list\/v1\/(?:[?#]|$))/i,
      '$1api.ixigua.com'
    );
    const danmakuPathIndex = canonicalUrl.indexOf('/vapp/danmaku/list/v1/');
    const urls = [];
    if (danmakuPathIndex >= 0) {
      const pathWithQuery = canonicalUrl.slice(danmakuPathIndex);
      const channels = resolveSourceChannels('xigua').filter(channel => XIGUA_HOSTS[channel]);
      const preferredHosts = channels.length ? channels.map(channel => XIGUA_HOSTS[channel]) : [XIGUA_HOSTS.main];
      const primaryChannel = channels[0] || 'main';
      if (primaryChannel !== 'main') {
        const preferred = `${preferredHosts[0]}${pathWithQuery}`;
        if (!urls.includes(preferred)) urls.push(preferred);
      }
      if (!urls.includes(canonicalUrl)) urls.push(canonicalUrl);
      for (const host of [...new Set(preferredHosts)]) {
        const candidate = `${host}${pathWithQuery}`;
        if (!urls.includes(candidate) && !canonicalUrl.startsWith(candidate)) urls.push(candidate);
      }
    } else {
      urls.push(canonicalUrl);
    }

    for (const url of urls) {
      try {
        const response = await httpGet(url, {
          headers: XIGUA_HEADERS,
          retries: 1,
        });
        const parsedData = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
        const danmakuList = parsedData?.data ?? [];
        if (Array.isArray(danmakuList) && danmakuList.length > 0) return danmakuList;
      } catch (error) {
        log("error", "[xigua] 请求分片弹幕失败:", {
          message: error.message,
          name: error.name,
          code: error.cause?.code || error.code,
        });
      }
    }
    return [];
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.xigua-json',
      payload: comments,
      options: { platformTag: 'xigua', extractLikes: true, preserveGradient: true },
    };
  }

  formatComments(comments) {
    return comments.map(c => ({
      cid: Number(c.danmaku_id),
      p: `${(c.offset_time / 1000).toFixed(2)},1,16777215,[xigua]`,
      m: c.text,
      t: Math.round(c.offset_time / 1000)
    }));
  }

}

export default XiguaSource;
