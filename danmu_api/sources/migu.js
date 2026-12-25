import BaseSource from './base.js';
import { globals } from '../configs/globals.js';
import { log } from "../utils/log-util.js";
import { httpGet, httpPost } from "../utils/http-util.js";
import { convertToAsciiSum } from "../utils/codec-util.js";
import { hexToInt } from "../utils/danmu-util.js";
import { generateValidStartDate, time_to_second } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { decrypt } from "../utils/migu-util.js";
import { resolveSourceChannels } from "../utils/source-channels.js";

const MIGU_APP_CODES = Object.freeze({
  web: "migu_pc_tv",
  app: "miguvideo_default_h5",
});
import { printFirst200Chars, titleMatches, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle, withDubVersionLabel, formatDubVersionTitle } from "../utils/common-util.js";
import { SegmentListResponse } from '../models/dandan-model.js';

// =====================
// 获取咪咕视频弹幕
// =====================
class MiguSource extends BaseSource {
  async search(keyword) {
    try {
      const searchUrl = `https://jadeite.migu.cn/search/v3/open-search`;

      const payload = {
        appVersion: "6.1.1.00",
        ct: 101,
        isCorrectWord: 1,
        k: keyword,
        mediaSource: 9000000,
        packId: "1002581,1002601,1003861,1003862,1003863,1003864,1003865,1003866,1004041,1004121,1004261,1004262,1004281,1004321,1004262,1004281,1004322,1004261,1004421,1004422,1002781,1004301,1004641,1004761,1005061,1005261,1005301,1005321,1005361,1005362,1005341,1005342,1005521,1005722,1005721,1015749,1015761,1015760,1015762,1015763,1015768,1015786,1015790,1015812,1015813,1015814,1015815,1015816,1015817,1015820,1015819,1015821",
        pageIdx: 1,
        pageSize: 20,
        sid: "1X4A395AL3XS3UV5MT8PQ1L5JUYK6KFM8VKDSDD48S5Y7YX5WY1MOUHRT6512988",
        copyrightTerminal: 3,
        searchScene: 2,
        uiVersion: "A3.26.0"
      };

      const headers = {
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Connection": "keep-alive",
        "Content-Type": "application/json",
        "Origin": "https://www.miguvideo.com",
        "Referer": "https://www.miguvideo.com/",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "cross-site",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
        "appId": "miguvideo",
        "sec-ch-ua": 'Not(A:Brand";v="8", "Chromium";v="144", "Google Chrome";v="144"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": "Windows",
        "terminalId": "www"
      };

      const response = await httpPost(searchUrl, JSON.stringify(payload), {
        headers: headers
      });

      if (!response || !response.data) {
        log("info", "[migu] 搜索响应为空");
        return [];
      }

      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      const contentInfoList = Array.isArray(data?.body?.contentInfoList) ? data.body.contentInfoList : [];

      const animes = [];
      const collectAsset = (asset) => {
        if (!asset || !asset.isLong) return;
        let epId;
        if (asset?.extraData) {
          epId = asset?.extraData?.episodes?.[0];
        } else {
          epId = asset?.pID;
        }

        animes.push({
          name: asset.name,
          type: asset.contDisplayName,
          year: String(asset.year ?? '').trim() || null,
          img: asset.h5pics?.highResolutionV,
          url: `https://v3-sc.miguvideo.com/program/v4/cont/content-info/${epId}/1`,
          epsId: epId
        });
      };
      for (const contentInfo of contentInfoList) {
        collectAsset(contentInfo?.shortMediaAsset);
        const clusterAssets = contentInfo?.mediaClusterInfo?.mediaAssetList;
        if (Array.isArray(clusterAssets)) clusterAssets.forEach(collectAsset);
      }

      // 正常情况下输出 JSON 字符串
      log("info", `[migu] 搜索找到 ${animes.length} 个有效结果`);
      return animes;
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[migu] getMiguAnimes error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return [];
    }
  }

  extractEpId(url) {
    // 先去除 ? 及其后的所有字符
    const baseUrl = url.split('?')[0];
    
    // 分割路径，获取最后一个 / 后的部分（非空）
    const segments = baseUrl.split('/').filter(segment => segment !== '');
    return segments[segments.length - 1] || '';
  }

  async getDetail(id) {
    try {
      const resp = await httpGet(`https://v3-sc.miguvideo.com/program/v4/cont/content-info/${id}/1`, {
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36"
        }
      });

      // 判断 resp 和 resp.data 是否存在
      if (!resp || !resp.data) {
        log("info", "[migu] getMiguDetail: 请求失败或无数据返回");
        return { duration: 0, epsID: null };
      }

      const duration = resp.data?.body?.data?.playing?.duration || 0;
      const epsID = resp.data?.body?.data?.epsID || null;

      return { duration, epsID };
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[migu] getMiguDetail error:", {
        message: error.message,
        name: error.name,
        stack: error.stack,
      });
      return { duration: 0, epsID: null };
    }
  }

  async getEpisodes(id) {
    try {
      const detailResp = await httpGet(id, {
        headers: {
          "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36"
        }
      });

      // 判断 resp 和 resp.data 是否存在
      if (!detailResp || !detailResp.data) {
        log("info", "[migu] getMiguEposides: 请求失败或无数据返回");
        return [];
      }

      const eps = detailResp.data?.body?.data?.datas;

      if (eps) {
        return eps;
      } else {
        // datas不存在，找playing/pID
        const name = detailResp.data?.body?.data?.name;
        const pID = detailResp.data?.body?.data?.playing?.pID;
        if (pID) {
          return [{
            name,
            pID 
          }];
        }
        log("info", "[migu] getMiguEposides: eps 不存在");
        return [];
      }
    } catch (error) {
      // 捕获请求中的错误
      log("error", "[migu] getMiguEposides error:", {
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
   * @param {Map} detailStore 详情缓存
   * @param {number|null} querySeason 目标季度
   */
  async handleAnimes(sourceAnimes, queryTitle, curAnimes, detailStore = null, querySeason = null) {
    const tmpAnimes = [];

    // 添加错误处理，确保sourceAnimes是数组
    if (!sourceAnimes || !Array.isArray(sourceAnimes)) {
      log("error", "[migu] sourceAnimes is not a valid array");
      return [];
    }

    // 基础标题与季度匹配过滤
    let filteredAnimes = sourceAnimes.filter(s => titleMatches(s.name || s.title, queryTitle, querySeason));

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const seasonFiltered = filteredAnimes.filter(anime => {
        const titleToCheck = anime.name || anime.title;
        const s = extractSeasonNumberFromAnimeTitle(titleToCheck).season;
        return s === resolvedQuerySeason || (resolvedQuerySeason === 1 && s === null);
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[migu] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    // 使用 map 和 async 时需要返回 Promise 数组，并等待所有 Promise 完成
    const processMiguAnimes = await Promise.all(filteredAnimes.map(async (anime) => {
        try {
          const eps = await this.getEpisodes(anime.url || anime.mediaId);
          let links = [];
          for (const ep of eps) {
            links.push({
              "name": ep.name,
              "url": `https://webapi.miguvideo.com/gateway/live_barrage/videox/barrage/v2/list/${anime.epsId ?? ep.pID}/${ep.pID}`,
              "title": `【migu】 ${ep.name}`
            });
          }

          if (links.length > 0) {
            // 豆瓣链路的条目用首集标题补配音版本标注，使条目可辨识版本
            const displayTitle = anime.fromDouban
              ? withDubVersionLabel(anime.name || anime.title, eps[0]?.name)
              : anime.name || anime.title;
            let transformedAnime = {
              animeId: convertToAsciiSum(anime.epsId ?? eps[0]?.pID),
              bangumiId: String(anime.epsId ?? eps[0]?.pID),
              animeTitle: `${formatDubVersionTitle(displayTitle)}(${anime.year})【${anime.type}】from migu`,
              type: anime.type,
              typeDescription: anime.type,
              imageUrl: anime.img ?? anime.imageUrl,
              startDate: generateValidStartDate(anime.year),
              episodeCount: links.length,
              rating: 0,
              isFavorited: true,
              source: "migu",
            };

            tmpAnimes.push(transformedAnime);

            addAnime({...transformedAnime, links: links}, detailStore);

            if (globals.animes.length > globals.MAX_ANIMES) removeEarliestAnime();
          }
        } catch (error) {
          log("error", `[migu] Error processing anime: ${error.message}`);
        }
      })
    );

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);

    return processMiguAnimes;
  }

  async getEpisodeDanmu(id) {
    log("info", "[migu] 开始从本地请求咪咕视频弹幕...", id);
    
    // 获取弹幕分段数据
    const segmentResult = await this.getEpisodeDanmuSegments(id);
    if (!segmentResult || !segmentResult.segmentList || segmentResult.segmentList.length === 0) {
      return [];
    }

    const segmentList = segmentResult.segmentList;
    log("info", `[migu] 弹幕分段数量: ${segmentList.length}`);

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
          log("error", `[migu] 获取弹幕段失败 (${start}-${end}s):`, result.reason.message);
        }
      }
      
      // 批次之间稍作延迟，避免过于频繁的请求
      if (i + MAX_CONCURRENT < segmentList.length) {
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }

    if (allComments.length === 0) {
      log("info", `[migu] 咪咕视频: 该视频暂无弹幕数据 (vid=${id})`);
      return [];
    }

    printFirst200Chars(allComments);

    return allComments;
  }

  async getEpisodeDanmuSegments(id) {
    log("info", "[migu] 获取咪咕视频弹幕分段列表...", id);

    const itemId = this.extractEpId(id);
    const detail = await this.getDetail(itemId);
    const durationSec = time_to_second(detail.duration);
    log("info", "[migu] itemId:", itemId);
    log("info", "[migu] durationSec:", durationSec);
    log("info", "[migu] epsID:", detail.epsID);

    const segmentDuration = 30; // 每个分片30秒钟
    const segmentList = [];

    for (let i = 0; i < durationSec; i += segmentDuration) {
      const segmentStart = i; // 转换为毫秒
      const segmentEnd = Math.min(i + segmentDuration, durationSec); // 不超过总时长

      const danmuUrl = `https://webapi.miguvideo.com/gateway/live_barrage/videox/barrage/v2/list/${detail.epsID ?? itemId}/${itemId}/${segmentStart}/${segmentEnd}/020`;
      
      segmentList.push({
        "type": "migu",
        "segment_start": segmentStart,
        "segment_end": segmentEnd,
        "url": danmuUrl
      });
    }

    return new SegmentListResponse({
      "type": "migu",
      "segmentList": segmentList
    });
  }

  async getEpisodeSegmentDanmu(segment) {
    const codes = [...new Set(
      resolveSourceChannels("migu")
        .map(channel => MIGU_APP_CODES[channel])
        .filter(Boolean)
    )];
    if (!codes.length) codes.push(MIGU_APP_CODES.web);

    for (const appCode of codes) {
      try {
        const response = await httpGet(segment.url, {
          headers: {
            "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",
            "appCode": appCode
          },
          retries: 1,
        });

        if (!response?.data) continue;
        const decodeData = await decrypt(response.data);
        const parsedData = typeof response.data === "string" ? JSON.parse(decodeData) : decodeData;
        const danmakuList = parsedData?.body?.result;
        if (Array.isArray(danmakuList)) return danmakuList;
      } catch (error) {
        log("error", "[migu] 请求分片弹幕失败:", error);
      }
    }

    return [];
  }

  buildDanAnyPayload(comments) {
    return {
      adapterId: 'dan_any.adapter.migu-json',
      payload: { code: 200, body: { result: comments } },
      options: { platformTag: 'migu', extractLikes: true, preserveGradient: true },
    };
  }

  formatComments(comments) {
    return comments.map(c => ({
      cid: Number(c.cid),
      p: `${c.playtime},1,${hexToInt(c.textcolor)},[migu]`,
      m: c.msg,
      t: c.playtime,
      like: c.praiseCount
    }));
  }

}

export default MiguSource;
