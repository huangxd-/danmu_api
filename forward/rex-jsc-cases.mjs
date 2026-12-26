import assert from 'node:assert/strict';

export const liveCases = [
  // 选 26 集全部「永久免费」（无会员/限免角标）的番剧：未配置 BILIBILI_COOKIE 时 seg.so
  // 仍返回真实弹幕，live 用例不会因样本变成付费番剧而失败。
  { source: 'bilibili', scope: 'full-chain', title: '圣斗士星矢 THE LOST CANVAS 冥王神话', platform: 'bilibili1' },
  { source: 'hongguo', scope: 'full-chain', title: '持械入宋', platform: 'hongguo' },
  { source: '360', scope: 'search', title: '火影忍者' },
  { source: 'vod', scope: 'search', title: '庆余年', requires: ['VOD_SERVERS'], skipReason: '按测试策略跳过 VOD 源，不发送网络请求' },
  { source: 'tmdb', scope: 'search', title: '卧虎藏龙', requires: ['TMDB_API_KEY'] },
  { source: 'douban', scope: 'search', title: '卧虎藏龙' },
  { source: 'renren', scope: 'full-chain', title: '瑞克和莫蒂', platform: 'renren' },
  { source: 'dandan', scope: 'full-chain', title: '葬送的芙莉莲', platform: 'dandan', requires: ['DANDANPLAY_ACCOUNT', 'DANDANPLAY_PASSWORD'] },
  { source: 'animeko', scope: 'full-chain', title: '葬送的芙莉莲', platform: 'animeko', maxEpisodes: 3 },
  { source: 'lanerc', scope: 'full-chain', title: '葬送的芙莉莲', platform: 'lanerc', maxEpisodes: 3 },
  { source: '5dm', scope: 'full-chain', title: '沉默魔女的秘密', platform: '5dm', maxEpisodes: 3 },
  { source: 'custom', scope: 'full-chain', title: '庆余年', platform: 'custom', requires: ['CUSTOM_SOURCE_API_URL'] },
  { source: 'tencent', scope: 'full-chain', title: '子夜归', platform: 'qq' },
  { source: 'iqiyi', scope: 'full-chain', title: '赴山海', platform: 'qiyi' },
  { source: 'imgo', scope: 'full-chain', title: '锦月如歌', platform: 'imgo' },
  { source: 'youku', scope: 'full-chain', title: '黑白局', platform: 'youku' },
  { source: 'migu', scope: 'full-chain', title: '低智商犯罪', platform: 'migu' },
  { source: 'sohu', scope: 'full-chain', title: '风生水起', platform: 'sohu' },
  { source: 'leshi', scope: 'full-chain', title: '甄嬛传', platform: 'leshi' },
  { source: 'xigua', scope: 'full-chain', title: '大宋提刑官', platform: 'xigua', maxSegments: 2 },
  { source: 'maiduidui', scope: 'full-chain', title: '寻秦记', platform: 'maiduidui' },
  { source: 'aiyifan', scope: 'full-chain', title: '子夜归', platform: 'aiyifan' },
  { source: 'hanjutv', scope: 'full-chain', title: '请回答1988', platform: 'hanjutv' },
  { source: 'bahamut', scope: 'full-chain', title: '胆大党', platform: 'bahamut' },
  { source: 'other', scope: 'unsupported', skipReason: '按测试策略跳过第三方弹幕服务器；该源无搜索/详情入口，不适用全链路测试' },
  { source: 'local', scope: 'unsupported', skipReason: 'Forward bundle 不包含服务端本地弹幕存储；由默认离线测试覆盖' },
  { source: 'dongmanguo', scope: 'unsupported', skipReason: 'Forward widget 不含 esdk-v3 加密传输与 node:crypto，动漫共和国源由服务端链路与离线测试覆盖' },
  { source: 'jcy', scope: 'unsupported', skipReason: 'Forward widget 不含 esdk-v3 加密传输与 node:crypto，囧次元源由服务端链路与离线测试覆盖' },
];

export function selectLiveCases(selection = 'all') {
  if (selection === 'all') return liveCases;
  const sources = [...new Set(selection.split(',').map(source => source.trim()).filter(Boolean))];
  assert.ok(sources.length, 'sources must not be empty');
  return sources.map(source => {
    const entry = liveCases.find(item => item.source === source);
    assert.ok(entry, `Unknown live source: ${source}`);
    return entry;
  });
}

export function prepareLiveCase(entry, env = {}) {
  const configKeys = {
    bilibili: { BILIBILI_COOKIE: 'bilibiliCookie' },
    douban: { DOUBAN_COOKIE: 'doubanCookie' },
    dandan: { DANDANPLAY_ACCOUNT: 'dandanplayAccount', DANDANPLAY_PASSWORD: 'dandanplayPassword' },
    tmdb: { TMDB_API_KEY: 'tmdbApiKey', DOUBAN_COOKIE: 'doubanCookie' },
    vod: { VOD_SERVERS: 'vodServers' },
    custom: { CUSTOM_SOURCE_API_URL: 'customSourceApiUrl' },
    other: { OTHER_SERVER: 'otherServer' },
  };
  const params = {};
  for (const [key, param] of Object.entries(configKeys[entry.source] || {})) {
    if (env[key]?.trim()) params[param] = entry.source === 'dandan' ? env[key] : env[key].trim();
  }
  if (['bilibili', 'bahamut', 'animeko', 'aiyifan', 'tmdb'].includes(entry.source) && env.PROXY_URL?.trim()) {
    params.proxyUrl = env.PROXY_URL.trim();
  }
  const missing = (entry.requires || []).filter(key => !env[key]?.trim());
  const liveLink = env[`REX_JSC_LINK_${entry.source.toUpperCase()}`]?.trim();
  if (liveLink) params.link = liveLink;
  return {
    probeSegments: 3,
    maxSegments: 6,
    maxEpisodes: 1,
    ...entry,
    title: env[`REX_JSC_TITLE_${entry.source.toUpperCase()}`]?.trim() || entry.title,
    skipReason: entry.skipReason || (missing.length ? `缺少配置：${missing.join(', ')}` : null),
    params,
  };
}

export function assertLiveResult(data, entry) {
  const label = `Rex JSC live ${entry.source} [${entry.scope}]`;
  assert.ok(['full-chain', 'search'].includes(entry.scope), `${label}: unsupported test scope`);
  assert.equal(data.source, entry.source, `${label}: incorrect source`);
  assert.equal(data.scope, entry.scope, `${label}: incorrect scope`);
  assert.equal(data.ok, true, `${label} failed at ${data.stage}: ${data.error || 'unknown failure'}`);
  assert.equal(data.mode, 'live');
  assert.ok(data.requestDetails?.some(request => request.status >= 200 && request.status < 300 && request.bytes > 0), `${label}: no successful network response`);
  assert.ok(data.searchCount > 0 && data.matchedCount > 0, `${label}: search returned no matching title`);
  if (entry.scope === 'search') return;
  if (entry.scope === 'full-chain') assert.ok(data.episodeCount > 0, `${label}: no episodes`);
  assert.ok(data.segmentCount > 0, `${label}: no segments`);
  assert.ok(data.finalCount > 0, `${label}: segment fetch returned no danmaku`);
  assert.equal(data.validComments, true, `${label}: invalid comment text or timestamp`);
  assert.ok(data.segmentTypes?.includes(entry.platform), `${label}: wrong segment platform`);
  assert.ok(data.commentRequestCount > 0, `${label}: no real HTTP request during danmaku retrieval`);
}

export function redactLiveText(value, secrets = []) {
  let text = String(value);
  for (const secret of [...secrets].filter(Boolean).sort((left, right) => right.length - left.length)) {
    text = text.split(secret).join('[REDACTED]').split(encodeURIComponent(secret)).join('[REDACTED]');
  }
  return text.replace(/https?:\/\/[^\s"<>]+/g, raw => {
    try {
      const url = new URL(raw);
      return `${url.protocol}//${url.hostname}/[redacted-path]`;
    } catch {
      return '[redacted-url]';
    }
  });
}

export function redactLiveReport(value, secrets = []) {
  if (typeof value === 'string') return redactLiveText(value, secrets);
  if (Array.isArray(value)) return value.map(item => redactLiveReport(item, secrets));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactLiveReport(item, secrets)]));
  }
  return value;
}
