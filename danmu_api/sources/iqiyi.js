import BaseSource from './base.js';
import { log, recordProbeIncomplete } from "../utils/log-util.js";
import { buildQueryString, httpGet} from "../utils/http-util.js";
import { printFirst200Chars, titleMatches, normalizeTitleForMatch, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle, extractEpisodeNumberFromTitle, extractAnimeTitle, withDubVersionLabel, formatDubVersionTitle } from "../utils/common-util.js";
import { md5, convertToAsciiSum, decodeHtmlEntities, base64ToBytes, decompressBrotli, utf8BytesToString } from "../utils/codec-util.js";
import { importSourceDanAny, decompressDanAnyBytes } from "../utils/dan-any.js";
import { generateValidStartDate } from "../utils/time-util.js";
import { addAnime, removeEarliestAnime } from "../utils/cache-util.js";
import { globals } from '../configs/globals.js';
import { SegmentListResponse } from '../models/dandan-model.js';
import { resolveSourceChannels } from '../utils/source-channels.js';

const iqiyiSegmentContext = new WeakMap();
const IQIYI_CHANNEL_SECONDS = Object.freeze({ br: 60, z: 300 });

const IQIYI_XML_TAG_REGEX = Object.freeze({
  content: /<content>([\s\S]*?)<\/content>/,
  showTime: /<showTime>([\s\S]*?)<\/showTime>/,
  color: /<color>([\s\S]*?)<\/color>/,
  likeCount: /<likeCount>([\s\S]*?)<\/likeCount>/,
  contentType: /<contentType>([\s\S]*?)<\/contentType>/,
  position: /<position>([\s\S]*?)<\/position>/,
});

function iqiyiContentTypeToCt(value) {
  const n = Number(value);
  if (n === 100 || n === 108) return 5;
  if (n === 200 || n === 208) return 4;
  return 1;
}

function parseIqiyiColorV2(raw) {
  if (!raw) return undefined;
  try {
    const info = JSON.parse(raw);
    if (String(info?.type) !== '1') return undefined;
    const details = typeof info.details === 'string' ? JSON.parse(info.details) : info.details;
    if (!Array.isArray(details) || details.length < 2) return undefined;
    const colors = details
      .filter(item => typeof item === 'string' && /^[0-9a-f]{6}$/i.test(item.trim()))
      .map(item => parseInt(item.trim(), 16));
    return colors.length >= 2 ? colors.join(',') : undefined;
  } catch {
    return undefined;
  }
}

function buildIqiyiSegments(tvid, bulletPath, duration, channel) {
  const segmentDuration = IQIYI_CHANNEL_SECONDS[channel] || 60;
  const page = Math.ceil(duration / segmentDuration);
  log("info", `[iqiyi] ${channel} 弹幕分段数量: ${page}`);
  const segmentList = [];
  for (let i = 0; i < page; i++) {
    const pageNo = i + 1;
    const url = channel === "z"
      ? `https://cmts.iqiyi.com/bullet/${bulletPath}/${tvid}_300_${pageNo}.z`
      : `https://cmts.iqiyi.com/bullet/${bulletPath}/${tvid}_60_${pageNo}_${md5(`${tvid}_60_${pageNo}cbzuw1259a`).slice(-8)}.br`;
    const segment = {
      type: "qiyi",
      channel,
      segment_start: i * segmentDuration,
      segment_end: Math.min((i + 1) * segmentDuration, duration),
      url,
    };
    iqiyiSegmentContext.set(segment, { tvid, bulletPath, duration });
    segmentList.push(segment);
  }
  return new SegmentListResponse({ type: "qiyi", duration, segmentList });
}

// =====================
// 获取爱奇艺弹幕
// =====================
export default class IqiyiSource extends BaseSource {
  // 爱奇艺 API 签名相关常量
  static XOR_KEY = 0x75706971676c;
  static SECRET_KEY = "howcuteitis";
  static KEY_NAME = "secret_key";

  /**
   * 搜索爱奇艺内容
   * @param {string} keyword - 搜索关键词
   * @returns {Promise<Array>} 搜索结果数组
   */
  async search(keyword) {
    try {
      log("info", `[iqiyi] 开始搜索: ${keyword}`);

      // 使用桌面版 API 搜索
      const params = {
        key: keyword,
        current_page: '1',
        mode: '1',
        source: 'input',
        suggest: '',
        pcv: '13.074.22699',
        version: '13.074.22699',
        pageNum: '1',
        pageSize: '25',
        pu: '',
        u: 'f6440fc5d919dca1aea12b6aff56e1c7',
        scale: '200',
        token: '',
        userVip: '0',
        conduit: '',
        vipType: '-1',
        os: '',
        osShortName: 'win10',
        dataType: '',
        appMode: '',
        ad: JSON.stringify({"lm":3,"azd":1000000000951,"azt":733,"position":"feed"}),
        adExt: JSON.stringify({"r":"2.1.5-ares6-pure"})
      };

      // 手动构建 URL（httpGet 不支持 params 选项）
      const buildUrl = deviceId => `https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?${buildQueryString({ ...params, u: deviceId })}`;

      const doSearch = async (bypassCache = false, deviceId = params.u) => {
        const resp = await httpGet(buildUrl(deviceId), {
          headers: {
            'accept': '*/*',
            'origin': 'https://www.iqiyi.com',
            'referer': 'https://www.iqiyi.com/',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          },
          bypassCache
        });
        if (!resp || !resp.data) return null;
        return typeof resp.data === "string" ? JSON.parse(resp.data) : resp.data;
      };

      // 搜索接口风控时延迟重试，最多重试三次。
      // 软风控形态（真机实测）：code=-2「建议缩短搜索词」，或只回 t108
      // 短视频推荐流、无剧集卡片（101/102/103/112）；同参数在其他出口正常，
      // 疑与固定设备标识 u 被限流有关，降级时换随机 u 立即重试。
      const hasAlbumCard = payload => Array.isArray(payload?.data?.templates)
        && payload.data.templates.some(template => template
          && [101, 102, 103, 112].includes(template.template)
          && (template.albumInfo || template.intentAlbumInfos?.length));
      // 只认实测过的推荐流形态：templates 全部为 t108 短视频卡且数量较多；
      // 合法无结果/人物卡等其他无剧集卡形态不触发重试，避免无谓放大请求
      const isDegraded = payload => payload?.code === "-2"
        || (Array.isArray(payload?.data?.templates) && payload.data.templates.length >= 5
          && payload.data.templates.every(template => template?.template === 108)
          && !hasAlbumCard(payload));
      const randomDeviceId = () => Array.from({ length: 32 },
        () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
      const MAX_RETRIES = 3;
      let degradedRetries = 0;
      let data = await doSearch();
      for (let attempt = 0; attempt < MAX_RETRIES && (!data || data.code === "-1" || isDegraded(data)); attempt++) {
        if (data && isDegraded(data)) {
          // 软风控只换标识重试一次：仍降级说明与标识无关或确无结果，不再放大
          if (degradedRetries >= 1) break;
          degradedRetries++;
          log("info", `[iqiyi] 搜索软风控降级 (code=${data.code ?? 'feed-only'})，换设备标识重试 (${attempt + 1}/${MAX_RETRIES})`);
          data = await doSearch(true, randomDeviceId());
          continue;
        }
        const reason = !data ? "搜索响应为空" : `搜索接口风控 (code=${data.code})`;
        log("info", `[iqiyi] ${reason}，等待 3 秒后重试 (${attempt + 1}/${MAX_RETRIES})`);
        await new Promise(r => setTimeout(r, 3000));
        data = await doSearch(true, randomDeviceId());
      }

      if (!data) {
        log("info", "[iqiyi] 搜索响应为空");
        return [];
      }

      if (data.code === "-1") {
        log("info", "[iqiyi] 搜索接口风控 (code=-1)，重试后仍失败");
        log("info", `[iqiyi] 搜索原始数据: ${JSON.stringify(data)}`);
        return [];
      }

      if (!data.data || !data.data.templates) {
        log("info", "[iqiyi] 搜索无结果");
        log("info", `[iqiyi] 搜索原始数据: ${JSON.stringify(data)}`);
        return [];
      }

      // 处理搜索结果
      const results = [];
      const templates = data.data.templates;

      for (const template of templates) {
        if (!template) continue;
        let albumsToProcess = [];

        // 优先处理意图卡片 (template 112)
        if (template.template === 112 && template.intentAlbumInfos) {
          log("info", `[iqiyi] 找到意图卡片 (template 112)，处理 ${template.intentAlbumInfos.length} 个结果`);
          albumsToProcess = template.intentAlbumInfos;
        }
        // 然后处理普通结果卡片
        else if ([101, 102, 103].includes(template.template) && template.albumInfo) {
          log("info", `[iqiyi] 找到普通结果卡片 (template ${template.template})`);
          albumsToProcess = [template.albumInfo];
        }

        for (const album of albumsToProcess) {
          const filtered = this._filterIqiyiSearchItem(album, keyword);
          if (filtered) {
            results.push(filtered);
          }
        }
      }

      log("info", `[iqiyi] 搜索找到 ${results.length} 个有效结果`);
      if (results.length === 0) {
        // 0 结果诊断：区分上游未返回卡片、卡片类型未覆盖、过滤丢弃三种情况
        const summary = templates.slice(0, 10).map(template => {
          if (!template) return 'tnull';
          const albums = template.intentAlbumInfos || (template.albumInfo ? [template.albumInfo] : []);
          const albumText = albums.slice(0, 3)
            .map(album => `${album?.title || '?'}|${album?.channel || ''}|${album?.btnText || ''}`)
            .join(';');
          return `t${template.template}${albumText ? `(${albumText})` : ''}`;
        }).join(' ');
        log("info", `[iqiyi] 搜索0结果诊断 templates=${templates.length} ${summary}`);
      }
      return results;

    } catch (error) {
      log("error", "[iqiyi] 搜索出错:", error.message);
      return [];
    }
  }

  /**
   * 过滤爱奇艺搜索项
   * @param {Object} album - 搜索结果专辑信息
   * @param {string} keyword - 搜索关键词
   * @returns {Object|null} 过滤后的结果
   */
  _filterIqiyiSearchItem(album, keyword) {
    if (!album.title) {
      return null;
    }

    // 过滤外站付费播放与外站跳转
    if (album.btnText === '外站付费播放') {
      log("info", `[iqiyi] 过滤掉外站付费播放内容: ${album.title}`);
      return null;
    }
    if (album.pageUrl) {
      try {
        const pageUrl = new URL(album.pageUrl);
        const host = pageUrl.hostname.toLowerCase();
        if (!(host === 'iqiyi.com' || host.endsWith('.iqiyi.com')) || !pageUrl.pathname.startsWith('/v_')) {
          log("info", `[iqiyi] 过滤掉外站跳转内容: ${album.title}`);
          return null;
        }
      } catch {
        log("info", `[iqiyi] 过滤掉非法跳转链接: ${album.title}`);
        return null;
      }
    }

    // 提取媒体类型
    const channel = album.channel || "";
    let mediaType = "电视剧"; // 默认类型

    if (channel.includes("电影")) {
      mediaType = "电影";
    } else if (channel.includes("动漫")) {
      mediaType = "动漫";
    } else if (channel.includes("综艺")) {
      mediaType = "综艺";
    } else if (channel.includes("纪录片")) {
      mediaType = "纪录片";
    } else if (channel.includes("电视剧")) {
      mediaType = "电视剧";
    } else {
      // 只保留支持的类型：电影、电视剧、动漫、综艺、纪录片
      return null;
    }

    // 提取 3D 与 2D 属性标签并追加至媒体类型
    let is3D = false;
    let is2D = false;
    if (album.metaTags && Array.isArray(album.metaTags)) {
        album.metaTags.forEach(tag => {
            if (tag.name === '3D') is3D = true;
            if (tag.name === '2D') is2D = true;
        });
    }
    if (album.baseTags && Array.isArray(album.baseTags)) {
        album.baseTags.forEach(tag => {
            if (tag.value === '3D') is3D = true;
            if (tag.value === '2D') is2D = true;
        });
    }
    if (is3D) {
        mediaType = "3D" + mediaType;
    } else if (is2D) {
        mediaType = "2D" + mediaType;
    }

    // 电影类型：使用 qipuId 作为 mediaId
    if (mediaType.includes("电影")) {
      const qipuId = album.qipuId || album.playQipuId;
      if (!qipuId) {
        log("info", `[iqiyi] 电影缺少 qipuId: ${album.title}`);
        return null;
      }

      // 提取年份（普通结果卡片在 year 字段，意图聚合卡片 template 112 无 year 字段，年份在 superscript 角标）
      let year = null;
      const yearStr = (album.year && (album.year.value || album.year.name)) || album.superscript;
      if (yearStr && typeof yearStr === 'string' && /^\d{4}$/.test(yearStr)) {
        year = parseInt(yearStr);
      }

      // 清理标题
      const cleanedTitle = album.title.replace(/<[^>]+>/g, '').replace(/:/g, '：');

      return {
        provider: "iqiyi",
        mediaId: `movie_${qipuId}`, // 使用特殊前缀标识电影
        title: cleanedTitle,
        type: mediaType,
        year: year,
        imageUrl: album.img || album.imgH,
        episodeCount: 1, // 电影只有1集
        _qipuId: qipuId // 保存原始 qipuId 供后续使用
      };
    }

    // 非电影类型：从 pageUrl 提取 link_id
    const url = album.pageUrl;
    if (!url) {
      log("info", `[iqiyi] 非电影内容缺少 pageUrl: ${album.title}`);
      return null;
    }

    const linkIdMatch = url.match(/v_(\w+?)\.html/);
    if (!linkIdMatch) {
      log("info", `[iqiyi] 无法从 pageUrl 提取 link_id: ${url}`);
      return null;
    }
    const linkId = linkIdMatch[1];

    // 提取年份（普通结果卡片在 year 字段，意图聚合卡片 template 112 无 year 字段，年份在 superscript 角标）
    let year = null;
    const yearStr = (album.year && (album.year.value || album.year.name)) || album.superscript;
    if (yearStr && typeof yearStr === 'string' && /^\d{4}$/.test(yearStr)) {
      year = parseInt(yearStr);
    }

    // 提取分集数
    let episodeCount = null;
    if (album.videos && album.videos.length > 0) {
      episodeCount = album.videos.length;
    } else if (album.subscriptContent) {
      // 从 subscriptContent 中提取集数
      const countMatch = album.subscriptContent.match(/(?:更新至|全|共)\s*(\d+)\s*(?:集|话|期)/);
      if (countMatch) {
        episodeCount = parseInt(countMatch[1]);
      } else {
        const simpleMatch = album.subscriptContent.trim().match(/^(\d+)$/);
        if (simpleMatch) {
          episodeCount = parseInt(simpleMatch[1]);
        }
      }
    }

    // 清理标题
    const cleanedTitle = album.title.replace(/<[^>]+>/g, '').replace(/:/g, '：');

    return {
      provider: "iqiyi",
      mediaId: linkId,
      title: cleanedTitle,
      type: mediaType,
      year: year,
      imageUrl: album.img || album.imgH,
      episodeCount: episodeCount
    };
  }

  /**
   * 获取分集列表
   * @param {string} id - 视频 ID (link_id 或 movie_qipuId)
   * @param {number|null} querySeason - 目标季，指定时只获取该季分集
   * @param {Map|null} seasonAlbumCache - 跨多次调用共享的分季组数据缓存，避免同一分季组重复请求
   * @returns {Promise<Array>} 分集列表
   */
  async getEpisodes(id, querySeason = null, seasonAlbumCache = null) {
    try {
      log("info", `[iqiyi] 获取分集列表: media_id=${id}`);

      // 检查是否是电影类型（以 movie_ 开头）
      if (id.startsWith('movie_')) {
        const qipuId = id.substring(6); // 移除 "movie_" 前缀
        log("info", `[iqiyi] 电影类型，调用 base_info API 获取视频ID: qipuId=${qipuId}`);

        // 调用 base_info API 获取电影详情
        const videoId = await this._getMovieVideoId(qipuId);
        if (!videoId) {
          log("error", `[iqiyi] 无法获取电影的视频ID: qipuId=${qipuId}`);
          return [];
        }

        log("info", `[iqiyi] 电影视频ID: ${videoId}`);
        return [{
          id: videoId,
          title: "正片",
          order: 1,
          link: `https://www.iqiyi.com/v_${videoId}.html`
        }];
      }

      // 将 video_id 转换为 entity_id
      const entityId = /^\d+$/.test(id) ? id : this._videoIdToEntityId(id);
      if (!entityId) {
        log("error", `[iqiyi] 无法将 media_id '${id}' 转换为 entity_id`);
        return [];
      }

      const data = await this._fetchBaseInfoData(entityId);
      if (!data || data.status_code !== 0 || !data.data || !data.data.template) {
        return [];
      }

      // 第四步：解析分集数据
      const allEpisodes = [];
      const tabs = data.data.template.tabs || [];

      if (tabs.length === 0) {
        log("info", "[iqiyi] 未找到分集标签页");
        return [];
      }

      const blocks = tabs[0].blocks || [];
      let foundEpisodes = false;
      const fetchedSeasons = seasonAlbumCache || new Map();

      for (const block of blocks) {
        // 查找 video_list 类型的块（新版API）
        if (block.bk_type === "video_list" && block.data?.data) {
          log("info", `[iqiyi] 找到 video_list 类型的分集数据块, bk_id: ${block.bk_id}`);

          // 检查是否是分集选择器块
          if (!block.tag || !block.tag.includes("episodes")) {
            log("info", `[iqiyi] 跳过非分集块: ${block.bk_id}`);
            continue;
          }

          foundEpisodes = true;

          const dataGroups = block.data.data;
          if (!Array.isArray(dataGroups)) {
            log("warn", "[iqiyi] data.data 不是数组，跳过此块");
            continue;
          }

          for (const group of dataGroups) {
            if (!group.videos || !Array.isArray(group.videos)) continue;

            // 遍历每个年份/季度分组
            for (const videoGroup of group.videos) {
              if (!videoGroup.data || !Array.isArray(videoGroup.data)) continue;

              // 处理每个分集
              for (const epData of videoGroup.data) {
                // 只处理正片内容 (content_type === 1)
                if (epData.content_type !== 1) continue;

                const episode = this._buildEpisodeEntry(epData);
                if (episode) allEpisodes.push(episode);
              }
            }
          }
        }
        // 兼容旧版 API 的 album_episodes 类型
        else if (block.bk_type === "album_episodes" && block.data?.data) {
          log("info", "[iqiyi] 找到 album_episodes 类型的分集数据块");
          foundEpisodes = true;

          const episodeGroups = block.data.data;
          // 分季组里条目自身的分季组以对象形式内联返回，其余分季组只给出 URL；
          // 只取选中的分季组，避免同一批分集被合并进多个搜索结果
          const selectedGroup = this._selectSeasonGroup(episodeGroups, querySeason);
          if (!selectedGroup) continue;

          let videosData = selectedGroup.videos;

          // 分季组数据是 URL 时需额外请求；以 album_id 为键复用已获取或正在获取的请求，
          // 避免同一次搜索内同一分季组被重复请求
          if (typeof videosData === 'string') {
            const albumIdKey = selectedGroup.entity_id
              ? String(selectedGroup.entity_id)
              : (videosData.match(/album_id=(\d+)/)?.[1] || videosData);
            let seasonPromise = fetchedSeasons.get(albumIdKey);
            if (!seasonPromise) {
              seasonPromise = (async () => {
                log("info", `[iqiyi] 发现分季组URL，正在获取: ${videosData}`);
                const seasonResponse = await httpGet(videosData);
                return typeof seasonResponse.data === "string" ? JSON.parse(seasonResponse.data) : seasonResponse.data;
              })();
              fetchedSeasons.set(albumIdKey, seasonPromise);
            } else {
              log("info", `[iqiyi] 分季组URL已获取过，跳过重复请求: ${albumIdKey}`);
            }
            try {
              videosData = await seasonPromise;
            } catch (error) {
              fetchedSeasons.delete(albumIdKey);
              log("error", `[iqiyi] 获取分季组数据失败: ${error.message}`);
              continue;
            }
          }

          // 处理该分季组的分集数据
          for (const epData of this._collectSeasonEpisodes(videosData)) {
            if (epData.content_type !== 1) continue;

            const episode = this._buildEpisodeEntry(epData);
            if (episode) allEpisodes.push(episode);
          }
        }
      }

      if (!foundEpisodes) {
        log("info", "[iqiyi] 未找到分集数据块");
        return [];
      }

      // 去重
      const uniqueEpisodes = Array.from(
        new Map(allEpisodes.map(ep => [ep.id, ep])).values()
      );

      // album_order 只有在整张专辑都给出且取值互不重复时才构成集号序列；
      // 未声明集号顺序的专辑该字段恒为 0，把同一期拆成多段发布的专辑该字段恒为同一值
      const declaresEpisodeOrder = uniqueEpisodes.every(ep => ep.order !== null)
        && new Set(uniqueEpisodes.map(ep => ep.order)).size === uniqueEpisodes.length;
      if (declaresEpisodeOrder) {
        uniqueEpisodes.sort((a, b) => a.order - b.order);
      } else {
        // 该字段不构成集号序列，按未提供集号处理并保持接口返回顺序
        for (const episode of uniqueEpisodes) episode.order = null;
      }

      log("info", `[iqiyi] 成功获取 ${uniqueEpisodes.length} 个分集`);
      return uniqueEpisodes;

    } catch (error) {
      log("error", "[iqiyi] 获取分集出错:", error.message);
      return [];
    }
  }

  /**
   * 请求分集列表接口并解析响应，接口返回空响应或结构残缺时最多重试两次
   * @param {string} entityId - 实体 id
   * @returns {Promise<Object|null>} 解析后的响应数据，失败返回 null
   */
  async _fetchBaseInfoData(entityId) {
    const params = {
      entity_id: entityId,
      device_id: 'qd5fwuaj4hunxxdgzwkcqmefeb3ww5hx',
      auth_cookie: '',
      user_id: '0',
      vip_type: '-1',
      vip_status: '0',
      conduit_id: '',
      pcv: '13.082.22866',
      app_version: '13.082.22866',
      ext: '',
      app_mode: 'standard',
      scale: '100',
      timestamp: String(Date.now()),
      src: 'pca_tvg',
      os: '',
      ad_ext: '{"r":"2.2.0-ares6-pure"}'
    };
    params.sign = this._createSign(params);

    const queryString = buildQueryString(params);
    const url = `https://www.iqiyi.com/prelw/tvg/v2/lw/base_info?${queryString}`;

    // base_info 接口可能返回空响应或结构残缺的响应，此处最多重试两次再放弃
    const MAX_EPISODE_RETRIES = 2;
    const fetchEpisodeData = async (bypassCache = false) => {
      try {
        const resp = await httpGet(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer': 'https://www.iqiyi.com/'
          },
          bypassCache
        });
        if (!resp || !resp.data) return null;
        return typeof resp.data === "string" ? JSON.parse(resp.data) : resp.data;
      } catch (error) {
        log("error", `[iqiyi] 获取分集列表请求失败: ${error.message}`);
        return null;
      }
    };

    let data = await fetchEpisodeData();
    for (let attempt = 0; attempt < MAX_EPISODE_RETRIES && (!data || data.status_code !== 0 || !data.data || !data.data.template); attempt++) {
      log("info", `[iqiyi] 分集接口返回异常${data ? ` (status_code: ${data.status_code})` : " (响应为空或解析失败)"}，等待 3 秒后重试 (${attempt + 1}/${MAX_EPISODE_RETRIES})`);
      await new Promise(r => setTimeout(r, 3000));
      data = await fetchEpisodeData(true);
    }

    if (!data || data.status_code !== 0 || !data.data || !data.data.template) {
      log("error", `[iqiyi] 获取分集列表失败: ${data ? `status_code: ${data.status_code}` : "响应为空或解析失败"}`);
      return null;
    }
    return data;
  }

  /**
   * 组装分集标题：取接口的分集名，并在标题末尾补上副标题
   * @param {object} epData - 分集原始数据
   * @returns {string} 分集标题
   */
  _buildEpisodeTitle(epData) {
    let title = epData.short_display_name || epData.title || "未知分集";
    const subtitle = epData.subtitle;
    if (subtitle && !title.includes(subtitle)) {
      title = `${title} ${subtitle}`;
    }
    return title;
  }

  /**
   * 解析接口给出的集号；专辑未声明集号顺序时接口把 album_order 置为 0，
   * 这类分集没有可用的集数信息，按未提供处理
   * @param {*} albumOrder - 接口的 album_order
   * @returns {number|null} 正整数序号，未提供时为 null
   */
  _resolveEpisodeOrder(albumOrder) {
    const order = Number(albumOrder);
    return Number.isInteger(order) && order > 0 ? order : null;
  }

  /**
   * 将接口的分集数据转换为内部分集结构，缺少 tvid 或播放页地址时返回 null
   * @param {object} epData - 分集原始数据
   * @returns {{id: string, title: string, order: number|null, link: string}|null} 分集结构
   */
  _buildEpisodeEntry(epData) {
    const tvidMatch = (epData.play_url || "").match(/tvid=(\d+)/);
    const link = epData.page_url;
    if (!tvidMatch || !link) return null;
    return {
      id: tvidMatch[1],
      title: this._buildEpisodeTitle(epData),
      order: this._resolveEpisodeOrder(epData.album_order),
      link: link
    };
  }

  /**
   * 选择分集分季组：条目自身的分季组以对象形式内联返回，其余分季组只给出 URL，
   * 同一个专辑的多个分季组属于不同季或不同版本，各自对应一个搜索结果
   * @param {Array} groups - 分季组数组
   * @param {number|null} querySeason - 目标季，未指定时为 null
   * @returns {object|null} 选中的分季组
   */
  _selectSeasonGroup(groups, querySeason) {
    const inlineGroups = groups.filter(group => group.videos && typeof group.videos === 'object');
    if (querySeason === null) return inlineGroups[0] || null;
    const seasonOf = (group) => (group.tab_name ? getExplicitSeasonNumber(group.tab_name) : null);
    return inlineGroups.find(group => seasonOf(group) === querySeason)
      || groups.find(group => seasonOf(group) === querySeason)
      || inlineGroups[0]
      || null;
  }

  /**
   * 展开一季的分集数据：分季组数据按集数区间分段返回，分段可以是分集数组，
   * 也可以是带 data 的对象，分页形式则直接给出分集数组
   * @param {object} videosData - 分季组数据
   * @returns {Array} 分集原始数据数组
   */
  _collectSeasonEpisodes(videosData) {
    if (!videosData || typeof videosData !== 'object') return [];
    if (videosData.feature_paged) return Object.values(videosData.feature_paged).flat();
    const segments = Array.isArray(videosData.data?.videos)
      ? videosData.data.videos
      : Object.values(videosData).filter(value => value && typeof value === 'object' && Array.isArray(value.data));
    return segments.flatMap(segment => (Array.isArray(segment) ? segment : segment.data));
  }

  /**
   * 使分集标题中的集号与专辑声明的集号一致：标题缺集数时补齐、集数与声明不符时改写，
   * 集数置于作品名后面，与接口自带集数的分集保持同一格式；
   * 接口未提供集号时标题保持原样（接口偶发把个别分集的标题集号写错，如声明第 182 集而标题写第 183 集）
   * @param {string} title - 分集标题
   * @param {string} animeTitle - 所属作品名
   * @param {number|null} order - 专辑声明的集号
   * @returns {string} 含正确集数的分集标题
   */
  _ensureEpisodeNumber(title, animeTitle, order) {
    const episodeNumber = this._resolveEpisodeOrder(order);
    if (episodeNumber === null) return title;
    const titleNumber = extractEpisodeNumberFromTitle(title);
    if (titleNumber === null) {
      // 作品名去掉年份与类型后缀后再与分集标题比对，避免拼接出来的名字对不上
      const animeName = extractAnimeTitle(animeTitle || "");
      const prefix = animeName && title.startsWith(animeName) ? animeName : "";
      const rest = prefix ? title.slice(prefix.length).trim() : title;
      return prefix
        ? `${prefix} 第${episodeNumber}集 ${rest}`.trim()
        : `第${episodeNumber}集 ${rest}`.trim();
    }
    // 标题集号与声明集号不符时改写为声明集号，保留标题原有的集/话/回写法
    if (titleNumber === episodeNumber) return title;
    // 提取成功的集号与标题写法一致（第N集/话/回），按同一写法替换
    return title.replace(new RegExp(`第${titleNumber}([集话回])`), (_m, unit) => `第${episodeNumber}${unit}`);
  }

  /**
   * 获取电影的视频ID（从 qipuId 获取正确的 video_id）
   * @param {string} qipuId - 电影的 qipuId
   * @returns {Promise<string|null>} 视频ID
   */
  async _getMovieVideoId(qipuId) {
    try {
      // 构建 base_info API 请求参数
      const params = {
        entity_id: qipuId,
        device_id: 'qd5fwuaj4hunxxdgzwkcqmefeb3ww5hx',
        auth_cookie: '',
        user_id: '0',
        vip_type: '-1',
        vip_status: '0',
        conduit_id: '',
        pcv: '13.103.23529',
        app_version: '13.103.23529',
        ext: '',
        app_mode: 'standard',
        scale: '125',
        timestamp: String(Date.now()),
        src: 'pca_tvg',
        os: '',
        ad_ext: '{"r":"2.5.0-ares6-pure"}'
      };

      // 生成签名（使用与 getEpisodes 相同的方法）
      params.sign = this._createSign(params);

      // 构建 URL
      const queryString = buildQueryString(params);
      const url = `https://mesh.if.iqiyi.com/tvg/v2/lw/base_info?${queryString}`;

      log("info", `[iqiyi] 请求电影详情: ${url}`);

      const response = await httpGet(url, {
        headers: {
          'accept': '*/*',
          'origin': 'https://www.iqiyi.com',
          'referer': 'https://www.iqiyi.com/',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });

      if (!response || !response.data) {
        log("error", "[iqiyi] base_info API 响应为空");
        return null;
      }

      const data = typeof response.data === "string" ? JSON.parse(response.data) : response.data;

      // 从响应中提取视频ID
      // 尝试多个可能的路径
      if (data.data && data.data.base_data) {
        const baseData = data.data.base_data;

        // 尝试 1: 从 share_url 中提取（旧格式 v_xxx.html）
        if (baseData.share_url) {
          const match = baseData.share_url.match(/v_(\w+)\.html/);
          if (match) {
            log("info", `[iqiyi] 从 share_url 提取视频ID: ${match[1]}`);
            return match[1];
          }
        }

        // 尝试 2: 从 page_url 中提取
        if (baseData.page_url) {
          const match = baseData.page_url.match(/v_(\w+)\.html/);
          if (match) {
            log("info", `[iqiyi] 从 page_url 提取视频ID: ${match[1]}`);
            return match[1];
          }
        }
      }

      // 所有尝试均失败，使用 qipuId（entity_id）作为视频ID
      log("info", `[iqiyi] 响应中未找到 v_xxx 格式视频ID，使用 entity_id: ${qipuId}`);
      log("info", `[iqiyi] 响应数据结构: ${JSON.stringify(data).substring(0, 1000)}...`);
      return qipuId;

    } catch (error) {
      log("error", `[iqiyi] 获取电影视频ID时出错: ${error.message}`);
      return null;
    }
  }

  /**
   * 将 video_id 转换为 entity_id
   * @param {string} videoId - 视频 ID
   * @returns {string|null} entity_id
   */
  _videoIdToEntityId(videoId) {
    try {
      const base36Decoded = parseInt(videoId, 36);
      const xorResult = this._xorOperation(base36Decoded);
      const finalResult = xorResult < 900000 ? 100 * (xorResult + 900000) : xorResult;
      return String(finalResult);
    } catch (error) {
      log("error", `[iqiyi] 将 video_id '${videoId}' 转换为 entity_id 时出错: ${error.message}`);
      return null;
    }
  }

  /**
   * 异或运算
   * @param {number} num - 输入数字
   * @returns {number} 异或结果
   */
  _xorOperation(num) {
    const numBinary = num.toString(2);
    const keyBinary = IqiyiSource.XOR_KEY.toString(2);
    const numBits = numBinary.split('').reverse();
    const keyBits = keyBinary.split('').reverse();
    const resultBits = [];
    const maxLen = Math.max(numBits.length, keyBits.length);

    for (let i = 0; i < maxLen; i++) {
      const numBit = i < numBits.length ? numBits[i] : '0';
      const keyBit = i < keyBits.length ? keyBits[i] : '0';
      if (numBit === '1' && keyBit === '1') {
        resultBits.push('0');
      } else if (numBit === '1' || keyBit === '1') {
        resultBits.push('1');
      } else {
        resultBits.push('0');
      }
    }

    const resultBinary = resultBits.reverse().join('');
    return resultBinary ? parseInt(resultBinary, 2) : 0;
  }

  /**
   * 为 API 生成签名
   * @param {Object} params - 请求参数
   * @returns {string} MD5 签名
   */
  _createSign(params) {
    const cleanParams = {};
    for (const key in params) {
      if (key !== 'sign') {
        cleanParams[key] = params[key];
      }
    }

    const sortedKeys = Object.keys(cleanParams).sort();
    const paramParts = [];
    for (const key of sortedKeys) {
      const value = cleanParams[key] === null || cleanParams[key] === undefined ? "" : cleanParams[key];
      paramParts.push(`${key}=${value}`);
    }

    const paramString = paramParts.join("&");
    const signString = `${paramString}&${IqiyiSource.KEY_NAME}=${IqiyiSource.SECRET_KEY}`;
    return md5(signString).toUpperCase();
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
      log("error", "[iqiyi] sourceAnimes is not a valid array");
      return [];
    }

    let filteredAnimes = sourceAnimes.filter(s => titleMatches(s.title, queryTitle, querySeason));

    // 提取搜索词中的明确季度信息或使用传入的季度参数
    const resolvedQuerySeason = querySeason !== null ? querySeason : getExplicitSeasonNumber(queryTitle);

    // 初始列表预过滤机制：若用户指定了季度，优先检查初始结果中是否已包含匹配项
    if (resolvedQuerySeason !== null) {
      const firstSeasonTitle = resolvedQuerySeason === 1 ? normalizeTitleForMatch(queryTitle).toLowerCase() : null;
      const seasonFiltered = filteredAnimes.filter(anime => {
        const { season } = extractSeasonNumberFromAnimeTitle(anime.title);
        if (season === resolvedQuerySeason || (resolvedQuerySeason === 1 && season === null)) return true;
        return firstSeasonTitle && normalizeTitleForMatch(anime.title).toLowerCase() === firstSeasonTitle
          && getExplicitSeasonNumber(anime.title) === null;
      });

      // 如果已命中目标，减少详情请求量
      if (seasonFiltered.length > 0) {
        filteredAnimes = seasonFiltered;
        log("info", `[iqiyi] 结果已命中目标季(第${resolvedQuerySeason}季)，跳过非目标季相关请求`);
      }
    }

    // 跨多个搜索结果共享分季组数据缓存，避免同一分季组被重复请求
    const seasonAlbumCache = new Map();

    const processIqiyiAnimes = await Promise.all(filteredAnimes.map(async (anime) => {
        try {
          const eps = await this.getEpisodes(anime.mediaId, resolvedQuerySeason, seasonAlbumCache);

          // 格式化分集列表
          const links = [];
          for (const [index, ep] of eps.entries()) {
            const fullUrl = ep.link || `https://www.iqiyi.com/v_${anime.mediaId}.html`;
            links.push({
              // 接口未声明集数顺序时按列表位置编号
              "name": (ep.order ?? index + 1).toString(),
              "url": fullUrl,
              "title": `【qiyi】 ${this._ensureEpisodeNumber(ep.title, anime.title, ep.order)}`
            });
          }

          if (links.length > 0) {
            // 豆瓣链路的条目用首集标题补配音版本标注，使条目可辨识版本
            const displayTitle = anime.fromDouban ? withDubVersionLabel(anime.title, eps[0]?.title) : anime.title;
            const numericAnimeId = convertToAsciiSum(anime.mediaId);
            const transformedAnime = {
              animeId: numericAnimeId,
              bangumiId: anime.mediaId,
              animeTitle: `${formatDubVersionTitle(displayTitle)}(${anime.year || 'N/A'})【${anime.type}】from iqiyi`,
              type: anime.type,
              typeDescription: anime.type,
              imageUrl: anime.imageUrl,
              startDate: generateValidStartDate(anime.year),
              episodeCount: links.length,
              rating: 0,
              isFavorited: true,
              source: "iqiyi",
            };

            tmpAnimes.push(transformedAnime);
            addAnime({...transformedAnime, links: links}, detailStore);

            if (globals.animes.length > globals.MAX_ANIMES) {
              removeEarliestAnime();
            }
          }
        } catch (error) {
          log("error", `[iqiyi] Error processing anime: ${error.message}`);
        }
      })
    );

    this.sortAndPushAnimesByYear(tmpAnimes, curAnimes);
    return processIqiyiAnimes;
  }

  async getEpisodeDanmu(id) {
    log("info", "[iqiyi] 开始从本地请求爱奇艺弹幕...", id);

    // 获取页面标题
    let res;
    try {
      res = await httpGet(id, {
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        },
      });
    } catch (error) {
      log("error", "[iqiyi] 请求页面失败:", error);
      return [];
    }

    // 使用正则表达式提取 <title> 标签内容
    const titleMatch = res.data.match(/<title[^>]*>(.*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].split("_")[0] : "未知标题";
    log("info", `[iqiyi] 标题: ${title}`);

    // 获取弹幕分段数据
    const segmentResult = await this.getEpisodeDanmuSegments(id);
    if (!segmentResult || !segmentResult.segmentList || segmentResult.segmentList.length === 0) {
      return [];
    }

    const concurrency = Math.max(1, Number(globals.iqiyiConcurrency) || 100);
    const primaryChannel = segmentResult.segmentList[0]?.channel || "br";
    const channels = [primaryChannel, ...resolveSourceChannels("iqiyi").filter(
      channel => IQIYI_CHANNEL_SECONDS[channel] && channel !== primaryChannel
    )];
    for (const channel of [...new Set(channels)]) {
      const segments = channel === primaryChannel
        ? segmentResult.segmentList
        : buildIqiyiSegments(segmentResult.tvid, segmentResult.bulletPath, segmentResult.duration, channel).segmentList;
      const { contents, fulfilledCount } = await this.fetchIqiyiSegments(segments, concurrency);
      if (fulfilledCount > 0) {
        printFirst200Chars(contents);
        return contents;
      }
      log("info", `[iqiyi] 通道 ${channel} 无有效响应，尝试下一通道`);
    }
    return [];
  }

  async fetchIqiyiSegments(segmentList, concurrency) {
    log("info", `[iqiyi] 弹幕分段数量: ${segmentList.length}`);
    let contents = [];
    let fulfilledCount = 0;
    for (let batchStart = 0; batchStart < segmentList.length; batchStart += concurrency) {
      const batch = segmentList.slice(batchStart, batchStart + concurrency);
      const batchResults = await Promise.allSettled(
        batch.map(segment => this.getEpisodeSegmentDanmu(segment, { throwOnError: true }))
      );

      for (let batchIndex = 0; batchIndex < batch.length; batchIndex++) {
        const result = batchResults[batchIndex];
        const segment = batch[batchIndex];
        const segmentIndex = batchStart + batchIndex + 1;
        if (result.status === "fulfilled") {
          fulfilledCount++;
          contents.push(...result.value);
        } else {
          log("warn", `[iqiyi] 第 ${segmentIndex} 个分片请求失败: ${result.reason?.message || result.reason}（${segment.segment_start}-${segment.segment_end}s）`);
        }
      }
    }
    log("info", `[iqiyi] 分段下载完成: ${fulfilledCount}/${segmentList.length}` + (fulfilledCount < segmentList.length ? `，失败 ${segmentList.length - fulfilledCount} 段` : ""));
    return { contents, fulfilledCount };
  }

  async getEpisodeDanmuSegments(id) {
    log("info", "[iqiyi] 获取爱奇艺视频弹幕分段列表...", id);

    // 弹幕 API 基础地址
    const api_decode_base = "https://pcw-api.iq.com/api/decode/";
    const api_video_info = "https://pcw-api.iqiyi.com/video/video/baseinfo/";

    // 解析 URL 获取 tvid
    let tvid, originalTvid;
    try {
      const idMatch = id.match(/v_(\w+)/);
      if (!idMatch) {
        log("error", "[iqiyi] 无法从 URL 中提取 tvid");
        return new SegmentListResponse({
          "type": "qiyi",
          "segmentList": []
        });
      }
      tvid = idMatch[1];
      log("info", `[iqiyi] tvid: ${tvid}`);
      originalTvid = tvid; // 保存原始 tvid，用于解码失败回退

      // 获取 tvid 的解码信息
      const decodeUrl = `${api_decode_base}${tvid}?platformId=3&modeCode=intl&langCode=sg`;
      let res = await httpGet(decodeUrl, {
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        },
      });
      const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      tvid = data.data.toString();
      log("info", `[iqiyi] 解码后 tvid: ${tvid}`);
    } catch (error) {
      log("error", "[iqiyi] 请求解码信息失败:", error);
      return new SegmentListResponse({
        "type": "qiyi",
        "segmentList": []
      });
    }

    // 获取视频基础信息
    let duration;
    try {
      const videoInfoUrl = `${api_video_info}${tvid}`;
      const res = await httpGet(videoInfoUrl, {
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        },
      });
      const data = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
      const videoInfo = data.data;
      duration = Number(videoInfo.durationSec) || 0;
      if (videoInfo.displayBarrage === false) {
        log("info", "[iqiyi] 爱奇艺视频未开启弹幕");
        return new SegmentListResponse({
          "type": "qiyi",
          "duration": duration,
          "segmentList": []
        });
      }
      log("info", `[iqiyi] 时长: ${duration}`);
    } catch (error) {
      log("error", "[iqiyi] 请求视频基础信息失败:", error);
    }

    // decode API 输出的 tvid 无效时（duration=0 或请求失败），用原始 tvid 重试
    if (!duration && originalTvid && originalTvid !== tvid) {
      log("info", `[iqiyi] decode 后 tvid 无效，用原始 tvid 重试: ${originalTvid}`);
      try {
        const retryUrl = `${api_video_info}${originalTvid}`;
        const retryRes = await httpGet(retryUrl, {
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
          },
          bypassCache: true
        });
        const retryData = typeof retryRes.data === "string" ? JSON.parse(retryRes.data) : retryRes.data;
        const retryDuration = Number(retryData.data.durationSec) || 0;
        if (retryDuration > 0) {
          tvid = originalTvid;
          duration = retryDuration;
          log("info", `[iqiyi] 原始 tvid 有效，时长: ${duration}`);
        }
      } catch (retryError) {
        log("error", "[iqiyi] 原始 tvid 重试也失败:", retryError);
      }
    }
    if (!duration) {
      recordProbeIncomplete();
      return new SegmentListResponse({
        "type": "qiyi",
        "segmentList": []
      });
    }

    const paddedTvid = `0000${tvid}`;
    const bulletPath = `${paddedTvid.slice(-4, -2)}/${paddedTvid.slice(-2)}`;
    const primaryChannel = resolveSourceChannels("iqiyi").find(channel => IQIYI_CHANNEL_SECONDS[channel]) || "br";
    const result = buildIqiyiSegments(tvid, bulletPath, duration, primaryChannel);
    result.tvid = String(tvid);
    result.bulletPath = bulletPath;
    return result;
  }

  async getEpisodeSegmentDanmu(segment, options = {}) {
   try {
    const fetchAndParse = async (channel, url) => {
      const isZlib = channel === "z" || String(url || "").endsWith(".z");
      const response = await httpGet(url, {
        headers: {
          "Accept-Encoding": isZlib ? "identity" : "br",
          "Content-Type": "application/octet-stream",
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        },
        base64Data: true,
        validStatusCodes: [404],
        retries: 1,
      });

      if (response?.status === 404) {
        if (options.throwOnError) throw new Error(`iqiyi 分片 404: ${url}`);
        return [];
      }
      if (!response || !response.data) {
        if (options.throwOnError) throw new Error(`iqiyi 分片无响应: ${url}`);
        return [];
      }

      const compressed = base64ToBytes(response.data);
      let payload = await decompressDanAnyBytes(compressed, { filename: url, preferNodeZlib: true });
      if (!payload) {
        if (globalThis.__FORWARD_WIDGET__ !== true || isZlib) {
          log("warn", `[iqiyi] 弹幕流解压失败 (${isZlib ? 'zlib' : 'brotli'}): ${url}`);
          if (options.throwOnError) throw new Error(`iqiyi 分片解压失败: ${url}`);
          return [];
        }
        payload = await this._decompressBrotli(compressed);
      }
      return await this.parseIqiyiPayload(payload, options);
    };

    const inferred = segment.channel || (String(segment.url || "").endsWith(".z") ? "z" : "br");
    return await fetchAndParse(inferred, segment.url);
   } catch (error) {
    log("error", "[iqiyi] 请求分片弹幕失败:", error);
    if (options.throwOnError) throw error;
    return [];
   }
  }

  async parseIqiyiPayload(payload, options = {}) {
    const isXml = payload[0] === 60;
    const xmlText = isXml ? utf8BytesToString(payload) : null;

    try {
      const parsed = await importSourceDanAny(
        isXml ? 'dan_any.adapter.iqiyi-xml' : 'dan_any.adapter.iqiyi-pb',
        payload,
        {
          extractLikes: true,
          preserveGradient: true,
          rawRecordMapper: ({ time, mode, color, text, like, colorV2 }) => ({
            content: text,
            showTime: String(time),
            color: color.toString(16).padStart(6, '0'),
            ct: mode,
            like: like ?? 0,
            ...(colorV2 ? { color_v2: colorV2 } : {}),
          }),
        },
      );
      if (parsed !== null && (parsed.length > 0 || !isXml || !xmlText.includes('<content>'))) {
        return parsed;
      }
    } catch (error) {
      log("warn", `[iqiyi] dan-any ${isXml ? 'iqiyi-xml' : 'iqiyi-pb'} 解析失败，回退内置解析: ${error?.message || error}`);
    }

    const items = isXml ? this._parseIqiyiXmlDanmu(xmlText) : this._parseIqiyiProtoDanmu(payload);
    if (options.throwOnError && payload.length > 0 && items.length === 0 && (!isXml || xmlText.includes('<content>'))) {
      throw new Error(`[iqiyi] 分片 dan-any 未发现符合项 (${isXml ? 'iqiyi-xml' : 'iqiyi-pb'})`);
    }
    return items;
  }

  async _decompressBrotli(bytes) {
    return decompressBrotli(bytes);
  }

  _parseIqiyiXmlDanmu(xml) {
    const blocks = xml.includes("<bulletInfo>")
      ? [...xml.matchAll(/<bulletInfo>([\s\S]*?)<\/bulletInfo>/g)].map(match => match[1])
      : [...xml.matchAll(/<d(?:\s[^>]*)?>([\s\S]*?)<\/d>/g)].map(match => match[1]);
    const pick = (block, tag) => block.match(IQIYI_XML_TAG_REGEX[tag])?.[1];

    return blocks.map(block => {
      const content = pick(block, "content");
      if (content === undefined) return null;
      const showTime = pick(block, "showTime");
      const color = pick(block, "color");
      const like = pick(block, "likeCount");
      const rawPosition = pick(block, "contentType") ?? pick(block, "position");
      const ct = iqiyiContentTypeToCt(rawPosition);
      return {
        content,
        showTime: showTime ?? "0",
        color: color ?? "ffffff",
        like: parseInt(like, 10) || 0,
        ct,
      };
    }).filter(Boolean);
  }

  _parseIqiyiProtoDanmu(bytes) {
    const contents = [];
    const fields = this._parseIqiyiProtoFields(bytes);

    for (const field of fields) {
      if (field.number !== 6 || !field.bytes) continue;

      const danmuBlock = this._parseIqiyiProtoFields(field.bytes);
      const blockShowTime = this._getIqiyiProtoString(danmuBlock, 1);

      for (const itemField of danmuBlock) {
        if (itemField.number !== 2 || !itemField.bytes) continue;

        const item = this._parseIqiyiProtoFields(itemField.bytes);
        const content = this._getIqiyiProtoString(item, 2);
        if (!content) continue;
        const ct = iqiyiContentTypeToCt(this._getIqiyiProtoString(item, 12));

        const colorV2 = parseIqiyiColorV2(this._getIqiyiProtoString(item, 63));
        contents.push({
          content,
          showTime: this._getIqiyiProtoString(item, 6) || blockShowTime || "0",
          color: this._getIqiyiProtoString(item, 8) || "ffffff",
          like: parseInt(this._getIqiyiProtoString(item, 14), 10) || 0,
          ct,
          ...(colorV2 ? { color_v2: colorV2 } : {}),
        });
      }
    }

    return contents;
  }

  _parseIqiyiProtoFields(bytes) {
    const fields = [];
    let offset = 0;

    while (offset < bytes.length) {
      const keyResult = this._readIqiyiVarint(bytes, offset);
      const key = keyResult.value;
      offset = keyResult.offset;

      const number = Number(key >> 3n);
      const wireType = Number(key & 7n);
      if (number === 0) break;

      if (wireType === 0) {
        const valueResult = this._readIqiyiVarint(bytes, offset);
        fields.push({ number, wireType, value: valueResult.value.toString() });
        offset = valueResult.offset;
      } else if (wireType === 1) {
        if (offset + 8 > bytes.length) break;
        fields.push({ number, wireType });
        offset += 8;
      } else if (wireType === 2) {
        const lengthResult = this._readIqiyiVarint(bytes, offset);
        const length = Number(lengthResult.value);
        offset = lengthResult.offset;
        const end = offset + length;
        if (end > bytes.length) break;

        const raw = bytes.subarray(offset, end);
        fields.push({ number, wireType, bytes: raw, value: utf8BytesToString(raw) });
        offset = end;
      } else if (wireType === 5) {
        if (offset + 4 > bytes.length) break;
        fields.push({ number, wireType });
        offset += 4;
      } else {
        break;
      }
    }

    return fields;
  }

  _readIqiyiVarint(bytes, offset) {
    let value = 0n;
    let shift = 0n;
    let pos = offset;

    while (pos < bytes.length) {
      const byte = bytes[pos++];
      value |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return { value, offset: pos };
      }
      shift += 7n;
    }

    return { value: 0n, offset: pos };
  }

  _getIqiyiProtoString(fields, number) {
    const field = fields.find(item => item.number === number
      && (item.wireType === 0 || item.wireType === 2 || item.wireType === undefined));
    return field?.value || "";
  }

  formatComments(comments) {
    return comments.map(item => {
      const content = {
          timepoint: 0,	// 弹幕发送时间（秒）
          ct: 1,	// 弹幕类型，1-3 为滚动弹幕、4 为底部、5 为顶端、6 为逆向、7 为精确、8 为高级
          size: 25,	//字体大小，25 为中，18 为小
          color: 16777215,	//弹幕颜色，RGB 颜色转为十进制后的值，16777215 为白色
          unixtime: Math.floor(Date.now() / 1000),	//Unix 时间戳格式
          uid: 0,		//发送人的 id
          content: "",
      };
      content.timepoint = parseFloat(item["showTime"]);
      content.ct = item["ct"] || 1;
      content.color = parseInt(item["color"], 16);
      content.content = decodeHtmlEntities(item["content"]);
      content.size = 25;
      content.like = item["like"];
      if (item["color_v2"]) content.color_v2 = item["color_v2"];
      return content;
    });
  }
}
