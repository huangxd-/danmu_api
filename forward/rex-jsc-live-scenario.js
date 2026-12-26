globalThis.__rexPostGlobals = __rexGlobals();

(async () => {
  const config = __rexLiveConfig;
  const output = {
    ok: false,
    mode: 'live',
    source: config.source,
    scope: config.scope,
    stage: 'init',
    searchCount: 0,
    matchedCount: 0,
    episodeCount: 0,
    segmentCount: 0,
    finalCount: 0,
    commentRequestCount: 0,
    segmentTypes: [],
    segmentAttempts: [],
    segmentFallbacks: 0,
    preGlobals: __rexPreGlobals,
    postGlobals: __rexPostGlobals,
  };
  const params = {
    ...config.params,
    title: config.title,
    type: 'tv',
    season: 1,
    episode: 1,
    sourceOrder: config.source,
    hongguoMergeAllEpisodes: 'false',
  };
  const normalizeTitle = value => simplized(String(value || '').replace(/<[^>]*>/g, '')).toLowerCase().replace(/[\s:：·・]/g, '');
  const baseTitle = value => normalizeTitle(String(value || '').split('【')[0].replace(/\(\d{4}\)\s*$/, ''));
  const matches = value => normalizeTitle(value).includes(normalizeTitle(config.title));
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const readSegments = async (segments, fetchSegment) => {
    check(Array.isArray(segments) && segments.length > 0, 'No segments returned');
    check(segments.every(segment => typeof segment.url === 'string' && Number(segment.segment_end) > Number(segment.segment_start)), 'Invalid segment list');
    check(segments.every(segment => segment.type === config.platform), 'Unexpected segment platform');
    output.segmentCount = segments.length;
    output.segmentTypes = [...new Set(segments.map(segment => segment.type))];
    output.stage = 'getDanmuWithSegmentTime';
    const probeLimit = Math.min(config.probeSegments, config.maxSegments, segments.length);
    for (const [index, segment] of segments.slice(0, config.maxSegments).entries()) {
      const samplingPhase = index < probeLimit ? 'probe' : 'fallback';
      if (index === probeLimit) output.segmentFallbacks++;
      const before = __rexRequestDetails.length;
      const result = await fetchSegment(segment);
      output.commentRequestCount += __rexRequestDetails.length - before;
      check(result && result.success !== false && Number(result.errorCode || 0) === 0, result?.errorMessage || 'Danmaku API error');
      check(Array.isArray(result.comments) && result.count === result.comments.length, 'Invalid danmaku response');
      const invalidComment = result.comments.find(comment => !(typeof comment.m === 'string' && comment.m.trim() && typeof comment.p === 'string' && Number.isFinite(Number.parseFloat(comment.p))));
      check(!invalidComment, `Invalid danmaku text or timestamp: ${JSON.stringify(invalidComment)?.slice(0, 300)}`);
      output.segmentAttempts.push({ index, episode: params.episode, segmentTime: segment.segment_start, count: result.count, samplingPhase });
      if (result.count > 0) {
        output.finalCount = result.count;
        output.validComments = true;
        return true;
      }
    }
    return false;
  };
  try {
    check(['full-chain', 'search'].includes(config.scope), 'Unsupported live test scope');
    if (config.source === 'dandan') {
      check(config.params.dandanplayAccount?.trim() && config.params.dandanplayPassword?.trim(), 'Missing dandanplay account or password');
    }
    if (config.scope === 'full-chain') {
      output.stage = 'searchDanmu';
      const search = await searchDanmu(params);
      const candidates = (search?.animes || []).filter(anime => matches(anime.animeTitle));
      output.searchCount = search?.animes?.length || 0;
      output.matchedCount = candidates.length;
      // 区分「一条候选都没有」和「有候选但标题都不匹配」：前者要查源是否可用/被限流/空结果降级，
      // 后者才需要检查用例标题或标题匹配规则，混在一起会把上游故障误读成用例配置问题。
      check(candidates.length > 0, output.searchCount === 0
        ? 'Search produced no candidates (source returned nothing or all results were filtered out)'
        : `None of ${output.searchCount} search candidates matches the configured title`);
      const selected = candidates.find(anime => baseTitle(anime.animeTitle) === normalizeTitle(config.title)) || candidates[0];
      output.selectedTitle = selected.animeTitle;
      output.stage = 'getDetailById';
      const episodes = await getDetailById({ ...params, animeId: selected.animeId });
      check(Array.isArray(episodes) && episodes.length > 0, 'No episodes returned');
      output.episodeCount = episodes.length;
      for (const [index, episode] of episodes.slice(0, config.maxEpisodes).entries()) {
        params.episode = index + 1;
        output.stage = 'getCommentsById';
        const segments = await getCommentsById({ ...params, commentId: episode.episodeId });
        if (await readSegments(segments, segment => getDanmuWithSegmentTime({ ...params, segmentTime: segment.segment_start }))) break;
      }
    } else {
      const envKeys = { tmdbApiKey: 'TMDB_API_KEY', doubanCookie: 'DOUBAN_COOKIE', vodServers: 'VOD_SERVERS', otherServer: 'OTHER_SERVER', proxyUrl: 'PROXY_URL' };
      const env = { SOURCE_ORDER: config.source, USE_BANGUMI_DATA: 'false' };
      for (const [key, value] of Object.entries(config.params)) if (envKeys[key]) env[envKeys[key]] = value;
      Globals.init(env);
      const source = getSourceByKey(config.source);
      check(source, 'Source is missing from the built bundle');
      output.stage = 'source.search';
      const search = await source.search(config.title);
      check(Array.isArray(search), 'Search did not return an array');
      const items = config.source === 'vod' ? search.flatMap(server => server.list || []) : search;
      output.searchCount = items.length;
      output.matchedCount = items.filter(item => matches(item.titleTxt || item.target?.title || item.vod_name)).length;
      check(output.matchedCount > 0, 'No search result matches the configured title');
    }
    if (config.scope !== 'search') {
      // 未配置 Cookie 时 B 站对会员/付费番剧返回 39 字节的空 seg.so，容易被误判成弹幕接口回归。
      const loginHint = config.source === 'bilibili' && !String(params.bilibiliCookie || '').trim()
        ? ' (BILIBILI_COOKIE not set; paid/limited episodes return empty segments)'
        : '';
      check(output.finalCount > 0, `All sampled segments returned zero danmaku${loginHint}`);
    }
    output.ok = true;
  } catch (error) {
    output.error = `${error?.name || 'Error'}: ${error?.message || error}\n${error?.stack || ''}`;
  } finally {
    output.requestDetails = __rexRequestDetails;
    output.logs = (Globals.logBuffer || []).slice(-10).map(entry => ({ level: entry.level, message: String(entry.message).slice(0, 500) }));
    globalThis.__rexJsc.output = JSON.stringify(output);
    globalThis.__rexJsc.done = true;
  }
})();
