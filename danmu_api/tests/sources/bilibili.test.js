// B站源：短链解析、分集顺序、类型识别与弹幕格式化

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import { Globals, globals } from '../../configs/globals.js';
import BilibiliSource, { applyCombinedSegmentWindow, bvidToAid, parseDmSegConfig } from '../../sources/bilibili.js';
import { withMockFetch, mockJsonResponse, resetSearchState } from '../helpers/context.js';

const SEASON_URL_PREFIX = 'https://api.bilibili.com/pgc/view/web/season?season_id=';

test('BilibiliSource 合并分 P 时丢弃非法时间而不是映射到 0 秒', () => {
  const comments = applyCombinedSegmentWindow([
    { progress: 5000, mode: 1, color: 16777215, content: '有效弹幕' },
    { progress: 'invalid', mode: 1, color: 16777215, content: '非法时间' },
    { progress: -1000, mode: 1, color: 16777215, content: '负时间' },
    { progress: 20000, mode: 1, color: 16777215, content: '窗口外' },
  ], { start: 0, end: 10, offset: 2 });

  assert.deepEqual(comments.map(comment => comment.content), ['有效弹幕']);
  assert.equal(comments[0].progress, 7000);
});

test('BilibiliSource should resolve b23.tv short links from redirect location', async () => {
  Globals.init({});
  const source = new BilibiliSource();
  const shortUrl = 'https://b23.tv/BV1GJ411x7h7';
  const targetUrl = 'https://www.bilibili.com/video/BV1GJ411x7h7';
  let seenRedirectMode;

  await withMockFetch(async (url, options) => {
    assert.equal(url, shortUrl);
    seenRedirectMode = options.redirect;
    return {
      ok: false,
      status: 302,
      url: shortUrl,
      headers: new Headers({ location: targetUrl }),
      text: async () => '',
    };
  }, async () => {
    const resolvedUrl = await source.resolveB23Link(shortUrl);
    assert.equal(resolvedUrl, targetUrl);
  });

  assert.equal(seenRedirectMode, 'manual');
});

test('BilibiliSource should return the original short link when no redirect location is present', async () => {
  Globals.init({});
  const source = new BilibiliSource();
  const shortUrl = 'https://b23.tv/BV1GJ411x7h7';

  await withMockFetch(async () => ({
    ok: true,
    status: 200,
    url: shortUrl,
    headers: new Headers(),
    text: async () => '',
  }), async () => {
    assert.equal(await source.resolveB23Link(shortUrl), shortUrl);
  });
});

test('BilibiliSource should return the original short link when the request fails', async () => {
  Globals.init({});
  const source = new BilibiliSource();
  const shortUrl = 'https://b23.tv/BV1GJ411x7h7';

  await withMockFetch(async () => {
    throw new Error('network down');
  }, async () => {
    assert.equal(await source.resolveB23Link(shortUrl), shortUrl);
  });
});

test('BilibiliSource should request danmaku segments with a modern browser UA and referer', async () => {
  Globals.init({});
  const source = new BilibiliSource();
  const segment = {
    url: 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1222&segment_index=1',
  };
  let requestHeaders;

  const comments = await withMockFetch(async (url, options = {}) => {
    requestHeaders = options.headers;
    return {
      ok: true,
      status: 200,
      url: String(url),
      headers: new Headers(),
      arrayBuffer: async () => new ArrayBuffer(0),
    };
  }, () => source.getEpisodeSegmentDanmu(segment));

  assert.deepEqual(comments, []);
  assert.match(requestHeaders['User-Agent'], /Chrome\/131\./);
  assert.doesNotMatch(requestHeaders['User-Agent'], /Chrome\/91\./);
  assert.equal(requestHeaders.Referer, 'https://www.bilibili.com/');
});

test('BilibiliSource should map season type names to media types', () => {
  const source = new BilibiliSource();

  assert.equal(source._extractMediaType('电影'), '电影');
  assert.equal(source._extractMediaType('番剧'), '动漫');
  assert.equal(source._extractMediaType('国创'), '动漫');
  assert.equal(source._extractMediaType('纪录片'), '纪录片');
  assert.equal(source._extractMediaType('综艺'), '综艺');
  assert.equal(source._extractMediaType('电视剧'), '电视剧');
  assert.equal(source._extractMediaType(''), '电视剧');
});

test('BilibiliSource should sort season episodes by their episode number when the interface order is scrambled', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  // 详情接口返回的分集顺序可能被打乱，且底层主键与集号逆序
  const episodes = [
    { id: 1719147, title: '2', show_title: '2', aid: 2, cid: 12 },
    { id: 1719146, title: '3', show_title: '3', aid: 3, cid: 13 },
    { id: 1719148, title: '1', show_title: '1', aid: 1, cid: 11 },
  ];
  const body = { code: 0, result: { main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss96905', title: '我爱我家', year: 2004, type: '电视剧', imageUrl: '' }],
      '我爱我家',
      []
    );
  });

  const anime = globals.animes[0];
  assert.ok(anime, '应写入缓存');
  assert.deepStrictEqual(anime.links.map(link => link.title), [
    '【bilibili1】 1',
    '【bilibili1】 2',
    '【bilibili1】 3',
  ]);
  // 链接与集号对应：第 1 集指向接口返回中 title 为 1 的那条
  assert.deepStrictEqual(anime.links.map(link => link.url), [
    'https://www.bilibili.com/bangumi/play/ep1719148?season_id=96905',
    'https://www.bilibili.com/bangumi/play/ep1719147?season_id=96905',
    'https://www.bilibili.com/bangumi/play/ep1719146?season_id=96905',
  ]);
});

test('BilibiliSource should keep season episodes ordered when ids run against the episode numbers', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  // 详情接口按集号正序返回分集，但底层主键随集号递减
  const episodes = [
    { id: 1719148, title: '1', show_title: '1', aid: 1, cid: 11 },
    { id: 1719147, title: '2', show_title: '2', aid: 2, cid: 12 },
    { id: 1719146, title: '3', show_title: '3', aid: 3, cid: 13 },
  ];
  const body = { code: 0, result: { main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss96905', title: '我爱我家', year: 2004, type: '电视剧', imageUrl: '' }],
      '我爱我家',
      []
    );
  });

  const anime = globals.animes[0];
  assert.ok(anime, '应写入缓存');
  assert.deepStrictEqual(anime.links.map(link => link.title), [
    '【bilibili1】 1',
    '【bilibili1】 2',
    '【bilibili1】 3',
  ]);
});

test('BilibiliSource should keep season episodes ordered when episode titles carry no episode number', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  // 集标题为「第N期」「第N期会员版」「衍生《…》第N期」等形态时提取不到集号
  const episodes = [
    { id: 785272, title: '第1期', show_title: '第1期', aid: 1, cid: 11 },
    { id: 785273, title: '第1期会员版', show_title: '第1期会员版', aid: 2, cid: 12 },
    { id: 786641, title: '第2期', show_title: '第2期', aid: 3, cid: 13 },
    { id: 786996, title: '面试舞台精华版', show_title: '面试舞台精华版', aid: 4, cid: 14 },
  ];
  const body = { code: 0, result: { main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss96906', title: '爱唱歌的大学生', year: 2024, type: '综艺', imageUrl: '' }],
      '爱唱歌的大学生',
      []
    );
  });

  const anime = globals.animes[0];
  assert.ok(anime, '应写入缓存');
  // 提取不到集号时保持接口返回顺序
  assert.deepStrictEqual(anime.links.map(link => link.title), [
    '【bilibili1】 第1期',
    '【bilibili1】 第1期会员版',
    '【bilibili1】 第2期',
    '【bilibili1】 面试舞台精华版',
  ]);
});

test('BilibiliSource should keep episodes sharing an episode number next to each other', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  // 正片与衍生篇共用集号，排序后同号相邻
  const episodes = [
    { id: 2584317, title: '1', show_title: '1', aid: 1, cid: 11 },
    { id: 2623339, title: '衍生《爱唱同学会》第1期', show_title: '衍生《爱唱同学会》第1期', aid: 2, cid: 12 },
    { id: 2623340, title: '2', show_title: '2', aid: 3, cid: 13 },
  ];
  const body = { code: 0, result: { main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss96907', title: '中国奇谭', year: 2018, type: '综艺', imageUrl: '' }],
      '中国奇谭',
      []
    );
  });

  const anime = globals.animes[0];
  assert.ok(anime, '应写入缓存');
  // 衍生篇的「第1期」与正片「第1集」集号相同，按集号排序后相邻
  assert.deepStrictEqual(anime.links.map(link => link.title), [
    '【bilibili1】 1',
    '【bilibili1】 衍生《爱唱同学会》第1期',
    '【bilibili1】 2',
  ]);
});

test('BilibiliSource should sort search result episodes by index title', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const anime = {
    mediaId: 'ss46844',
    title: '我爱我家',
    year: 1993,
    type: '电视剧',
    imageUrl: '',
    _eps: [
      { id: 799121, index_title: '第3话', title: '第3话' },
      { id: 799120, index_title: '第1话', title: '第1话' },
      { id: 799119, index_title: '第2话', title: '第2话' },
    ],
  };

  await source.handleAnimes([anime], '我爱我家', []);

  const cached = globals.animes[0];
  assert.ok(cached, '应写入缓存');
  assert.deepStrictEqual(cached.links.map(link => link.title), [
    '【bilibili1】 第1话',
    '【bilibili1】 第2话',
    '【bilibili1】 第3话',
  ]);
});

test('BilibiliSource should fall back to ep id order when index titles carry no episode number', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const anime = {
    mediaId: 'ss46844',
    title: '我爱我家',
    year: 1993,
    type: '电视剧',
    imageUrl: '',
    _eps: [
      { id: 799121, index_title: '精华版', title: '精华版' },
      { id: 799119, index_title: '正片', title: '正片' },
    ],
  };

  await source.handleAnimes([anime], '我爱我家', []);

  const cached = globals.animes[0];
  assert.ok(cached, '应写入缓存');
  assert.deepStrictEqual(cached.links.map(link => link.title), [
    '【bilibili1】 正片',
    '【bilibili1】 精华版',
  ]);
});

test('BilibiliSource should take oversea episode numbers from position', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const anime = {
    mediaId: 'ss46844',
    title: '我爱我家',
    year: 1993,
    type: '电视剧',
    imageUrl: '',
    isOversea: true,
    _eps: [
      // 港澳台条目的 index 字段不可靠，集号取自 position
      { id: 799121, index_title: '第1话', position: 3, title: '第1话' },
      { id: 799119, index_title: '第2话', position: 1, title: '第2话' },
    ],
  };

  await source.handleAnimes([anime], '我爱我家', []);

  const cached = globals.animes[0];
  assert.ok(cached, '应写入缓存');
  // 集号取自 position（1、3），排序按 position 升序
  assert.deepStrictEqual(cached.links.map(link => link.title), [
    '【bilibili1】 第2话',
    '【bilibili1】 第1话',
  ]);
  assert.ok(cached.links[0].url.includes('area=hkmt'), '港澳台条目应带区域标记');
});

test('BilibiliSource should map comment like counts', () => {
  const source = new BilibiliSource();
  const comments = [{ like_num: 12 }, { like_num: 0 }];

  const formatted = source.formatComments(comments);

  assert.strictEqual(formatted[0].like, 12);
  assert.strictEqual(formatted[1].like, 0);
});

test('BilibiliSource should label the dub version from the season title', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const episodes = [{ id: 1719148, title: '1', show_title: '1', aid: 1, cid: 11 }];
  const body = { code: 0, result: { title: '假面骑士ZZZ（中配）', main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss109701', title: '假面骑士ZZZ', year: 2025, type: '日韩剧', imageUrl: '', fromDouban: true }],
      '假面骑士ZZZ',
      []
    );
  });

  const anime = globals.animes[0];
  assert.ok(anime, '应写入缓存');
  assert.match(anime.animeTitle, /假面骑士ZZZ（国语版）/, '季标题的配音标注按归一名称进入 animeTitle');
});

test('BilibiliSource should not label the dub version for non-douban entries', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const episodes = [{ id: 1719148, title: '1', show_title: '1', aid: 1, cid: 11 }];
  const body = { code: 0, result: { title: '假面骑士ZZZ（中配）', main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss109701', title: '假面骑士ZZZ', year: 2025, type: '日韩剧', imageUrl: '' }],
      '假面骑士ZZZ',
      []
    );
  });

  // 官方源的条目标题来自平台搜索，标题体系由平台决定，季标题标注不参与
  assert.equal(globals.animes[0].animeTitle, '假面骑士ZZZ(2025)【日韩剧】from bilibili');
});

test('BilibiliSource should keep regular episodes when previews are filtered out', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const episodes = [
    { id: 3154205, title: '23', show_title: '第23集预告', badge: '预告', section_type: 1, aid: 3, cid: 13 },
    { id: 2445158, title: '23', show_title: '第23话 摧毁', section_type: 1, aid: 2, cid: 12 },
    { id: 2445159, title: '24', show_title: '第24话 重逢', section_type: 0, aid: 1, cid: 11 },
  ];
  const body = { code: 0, result: { title: '假面骑士ZZZ', main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss109700', title: '假面骑士ZZZ', year: 2025, type: '日韩剧', imageUrl: '' }],
      '假面骑士ZZZ',
      []
    );
  });

  // section_type=1 但标题不是预告的条目保留，避免把正片当预告过滤
  assert.deepStrictEqual(globals.animes[0].links.map(link => link.title), [
    '【bilibili1】 第23话 摧毁',
    '【bilibili1】 第24话 重逢',
  ]);
});

test('BilibiliSource should add the sibling dub season for douban entries', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const seasons = [{ season_id: 109700, season_title: 'ZZZ' }, { season_id: 109701, season_title: 'ZZZ(中配)' }];
  const mainEpisodes = [{ id: 1, title: '1', show_title: '第1话 开始', aid: 1, cid: 1 }];
  const siblingEpisodes = [{ id: 2, title: '1', show_title: '第1话 开始', aid: 2, cid: 2 }];

  await withMockFetch(async (url) => {
    const target = String(url);
    if (target.includes('season_id=109701')) {
      return mockJsonResponse({ code: 0, result: { title: '假面骑士ZZZ（中配）', seasons, episodes: mainEpisodes } }, target);
    }
    if (target.includes('season_id=109700')) {
      return mockJsonResponse({ code: 0, result: { title: '假面骑士ZZZ', seasons, episodes: siblingEpisodes } }, target);
    }
    return mockJsonResponse({}, target);
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss109701', title: '假面骑士ZZZ', year: 2025, type: '日韩剧', imageUrl: '', fromDouban: true }],
      '假面骑士ZZZ',
      []
    );
  });

  const titles = globals.animes.map(anime => anime.animeTitle);
  assert.equal(titles.length, 2, '两个配音季都作为候选');
  assert.match(titles.join('|'), /假面骑士ZZZ（国语版）/);
  assert.match(titles.join('|'), /假面骑士ZZZ\(2025\)/, '另一季标题以去标注标题为基，不带中配字样');
});

test('BilibiliSource should keep a regular episode whose title contains the preview word', async () => {
  resetSearchState();
  const source = new BilibiliSource();
  const episodes = [
    { id: 1, title: '23', show_title: '第23话 预告成真', section_type: 0, badge: '会员', aid: 1, cid: 11 },
    { id: 2, title: '24', show_title: '第24话 预告片风波', section_type: 1, badge: '', aid: 2, cid: 12 },
    { id: 3, title: '25', show_title: '来自杀手的预告', section_type: 1, badge: '', aid: 3, cid: 13 },
    { id: 4, title: '26', show_title: '第25集预告', section_type: 1, badge: '', aid: 4, cid: 14 },
  ];
  const body = { code: 0, result: { title: '测试剧', main_section: { episodes } } };

  await withMockFetch(async (url) => {
    assert.ok(String(url).startsWith(SEASON_URL_PREFIX), `不应请求其它接口: ${url}`);
    return mockJsonResponse(body, String(url));
  }, async () => {
    await source.handleAnimes(
      [{ mediaId: 'ss1', title: '测试剧', year: 2025, type: '日韩剧', imageUrl: '' }],
      '测试剧',
      []
    );
  });

  // 正片标题含「预告」二字或以「预告」结尾但非「第N集预告」形态时保留；「第N集预告」才排除
  assert.deepStrictEqual(globals.animes[0].links.map(link => link.title), [
    '【bilibili1】 第23话 预告成真',
    '【bilibili1】 第24话 预告片风波',
    '【bilibili1】 来自杀手的预告',
  ]);
});

// DmWebViewReply.dmSge: pageSize=360000ms, total=<1..127>.
const dmViewResponse = (total) => new Response(
  new Uint8Array([0x22, 0x06, 0x08, 0xc0, 0xfc, 0x15, 0x10, total])
);

test('bvidToAid 支持旧 AV 号和新版大整数 AV 号，拒绝无效 BV', () => {
  assert.equal(bvidToAid('BV17x411w7KC'), '170001');
  assert.equal(bvidToAid('BV1L9Uoa9EUx'), '111298867365120');
  assert.equal(bvidToAid('BV1NP27ztEgJ'), '117857526679736');
  assert.equal(bvidToAid('BV1i12rz1EnR'), '117874186257746');
  for (const invalid of [undefined, '', 'BV1short', 'BV1000000000', 'BV1FFFFFFFFF', 'BV1fffffffff']) {
    assert.equal(bvidToAid(invalid), undefined);
  }
});

const segmentMetadataCases = [
  {
    label: 'BV 多 P',
    id: 'https://www.bilibili.com/video/BV1NP27ztEgJ/?p=2',
    metadataPath: '/x/web-interface/view',
    metadata: { code: 0, data: { aid: 117857526679736, pages: [
      { cid: 123, duration: 42 }, { cid: 44839276090, duration: 1963 },
    ] } },
    aid: 117857526679736, cid: 44839276090, duration: 1963, total: 6,
  },
  {
    label: 'BV 缺少 aid（URL 转换）',
    id: 'https://www.bilibili.com/video/BV1i12rz1EnR',
    metadataPath: '/x/web-interface/view',
    metadata: { code: 0, data: { pages: [{ cid: 44913001399, duration: 42 }] } },
    aid: 117874186257746, cid: 44913001399, duration: 42, total: 1,
  },
  {
    label: 'av',
    id: 'https://www.bilibili.com/video/av123',
    metadataPath: '/x/web-interface/view',
    metadata: { code: 0, data: { pages: [{ cid: 456, duration: 42 }] } },
    aid: 123, cid: 456, duration: 42, total: 1,
  },
  {
    label: '番剧 ep',
    id: 'https://www.bilibili.com/bangumi/play/ep323085',
    metadataPath: '/pgc/view/web/season',
    metadata: { code: 0, result: { episodes: [
      { id: 323084, aid: 123, cid: 456, duration: 42000 },
      { id: 323085, aid: 540491915, cid: 184593713, duration: 1494000 },
    ] } },
    aid: 540491915, cid: 184593713, duration: 1494, total: 5,
  },
  {
    label: '番剧 ep 缺少 aid（元数据 BV 转换）',
    id: 'https://www.bilibili.com/bangumi/play/ep123',
    metadataPath: '/pgc/view/web/season',
    metadata: { code: 0, result: { episodes: [
      { id: 123, bvid: 'BV1L9Uoa9EUx', cid: 456, duration: 721000 },
    ] } },
    aid: 111298867365120, cid: 456, duration: 721, total: 3,
  },
  {
    label: '番剧 ss',
    id: 'https://www.bilibili.com/bangumi/play/ss396309',
    metadataPath: '/pgc/view/web/season',
    metadata: { code: 0, result: { episodes: [
      { aid: 117794863579472, cid: 44496717229, duration: 2514000 },
      { aid: 123, cid: 456, duration: 42000 },
    ] } },
    aid: 117794863579472, cid: 44496717229, duration: 2514, total: 7,
  },
];

for (const fixture of segmentMetadataCases) {
  test(`BilibiliSource ${fixture.label} 元数据与分段 URL 使用正确的 pid`, async () => {
    Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
    const source = new BilibiliSource();
    const requests = [];
    const result = await withMockFetch(async (url) => {
      const target = new URL(url);
      if (target.pathname === fixture.metadataPath) return mockJsonResponse(fixture.metadata, url);
      if (target.pathname === '/x/v2/dm/web/view') {
        requests.push(target);
        return dmViewResponse(target.searchParams.get('pid') === String(fixture.aid) ? fixture.total : 100);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, () => source.getEpisodeDanmuSegments(fixture.id));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get('pid'), String(fixture.aid));
    assert.equal(requests[0].searchParams.get('oid'), String(fixture.cid));
    assert.equal(result.segmentList.length, fixture.total);
    assert.equal(result.duration, fixture.duration);
    for (const [i, segment] of result.segmentList.entries()) {
      const url = new URL(segment.url);
      assert.equal(url.searchParams.get('pid'), String(fixture.aid));
      assert.equal(url.searchParams.get('oid'), String(fixture.cid));
      assert.equal(url.searchParams.get('segment_index'), String(i + 1));
      assert.equal(segment.segment_start, 360 * i);
      assert.equal(segment.segment_end, Math.min(360 * (i + 1), fixture.duration));
    }
  });
}

test('BilibiliSource 原始 JSON 中超过安全整数的 aid/cid 全程无损', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  const aid = '9007199254740993';
  const cid = '9223372036854775807';
  const id = 'https://www.bilibili.com/video/BV1NP27ztEgJ';
  const metadata = '{"code":0,"data":{"aid":9007199254740993,"pages":[{"cid":9223372036854775807,"duration":360}]}}';
  const seen = [];
  await withMockFetch(async (url) => {
    const target = new URL(url);
    if (target.pathname === '/x/web-interface/view') return new Response(metadata);
    seen.push(target);
    if (target.pathname === '/x/v2/dm/web/view') return dmViewResponse(1);
    if (target.pathname === '/x/v2/dm/web/seg.so') return new Response(new Uint8Array());
    throw new Error('unexpected fetch: ' + url);
  }, async () => {
    assert.deepEqual(await source._extractVideoInfo(id), { aid, cid, duration: 360, title: undefined });
    const result = await source.getEpisodeDanmuSegments(id);
    assert.equal(result.segmentList.length, 1);
    assert.equal(new URL(result.segmentList[0].url).searchParams.get('pid'), aid);
    assert.equal(new URL(result.segmentList[0].url).searchParams.get('oid'), cid);
    await source.getEpisodeSegmentDanmu(result.segmentList[0]);
  });
  assert.equal(seen.length, 2);
  for (const url of seen) {
    assert.equal(url.searchParams.get('pid'), aid);
    assert.equal(url.searchParams.get('oid'), cid);
  }
});

test('BilibiliSource 番剧保留字符串和原始整数 ID，不改写标题', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  const aid = '18446744073709551615';
  const cid = '9007199254740995';
  const title = '标题内的 "aid":9007199254740993';
  const metadata = '{"code":0,"result":{"episodes":[{"id":123,"aid":"' + aid + '","cid":' + cid
    + ',"duration":360000,"share_copy":' + JSON.stringify(title) + '}]}}';
  const result = await withMockFetch(async () => new Response(metadata),
    () => source._extractVideoInfo('https://www.bilibili.com/bangumi/play/ep123'));
  assert.deepEqual(result, { aid, cid, duration: 360, title });
});

test('BilibiliSource 缺少 aid 时忽略默认 total，按时长计算分段数', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  const result = await withMockFetch(async (url) => {
    const target = new URL(url);
    if (target.pathname === '/pgc/view/web/season') {
      return mockJsonResponse({ code: 0, result: { episodes: [{ id: 123, cid: 456, duration: 1963000 }] } }, url);
    }
    if (target.pathname === '/x/v2/dm/web/view') return dmViewResponse(100);
    throw new Error(`unexpected fetch: ${url}`);
  }, () => source.getEpisodeDanmuSegments('https://www.bilibili.com/bangumi/play/ep123'));
  assert.equal(result.segmentList.length, 6);
  assert.equal(result.segmentList.at(-1).segment_end, 1963);
});

test('BilibiliSource 有 aid 时仍优先使用官方 total', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: 123, aid: 456, duration: 721 });
  const result = await withMockFetch(
    async () => dmViewResponse(2),
    () => source.getEpisodeDanmuSegments('https://www.bilibili.com/video/BV1NP27ztEgJ')
  );
  assert.equal(result.segmentList.length, 2);
});

test('parseDmSegConfig 对截断或畸形 protobuf 安全返回而不死循环', () => {
  assert.deepEqual(parseDmSegConfig(new Uint8Array([0x22, 0x64, 0x08, 0x01])), { pageSize: 1, total: 0 });
  assert.deepEqual(parseDmSegConfig(new Uint8Array([0x22, 0x04, 0x08, 0x80, 0x80, 0x80])), { pageSize: 0, total: 0 });
  assert.deepEqual(parseDmSegConfig(new Uint8Array([0x22, 0x06, 0x08, 0x96, 0x01, 0x10, 0x05])), { pageSize: 150, total: 5 });
});

test('BilibiliSource 未登录 nav(code=-101) 仍用 wbi_img 真实密钥而非旧 fallback', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  const imgKey = '7cd084941338484aae1ad9425b84077c';
  const subKey = '4932caff0ff746eab6f01bf08b70ac45';
  const expected = BilibiliSource.WBI_MIXIN_KEY_TABLE
    .map(i => (imgKey + subKey)[i]).join('').substring(0, 32);

  const mixinKey = await withMockFetch(async (url) => {
    assert.ok(String(url).includes('/x/web-interface/nav'), `不应请求其它接口: ${url}`);
    return mockJsonResponse({
      code: -101,
      message: '账号未登录',
      data: {
        isLogin: false,
        wbi_img: {
          img_url: `https://i0.hdslb.com/bfs/wbi/${imgKey}.png`,
          sub_url: `https://i0.hdslb.com/bfs/wbi/${subKey}.png`,
        },
      },
    }, String(url));
  }, () => source._getWbiMixinKey());

  assert.equal(mixinKey, expected);
  assert.notEqual(mixinKey, 'dba4a5925b345b4598b7452c75070bca');
  assert.equal(BilibiliSource.WBI_MIXIN_KEY_CACHE.key, expected);
});

test('BilibiliSource 并发获取 WBI mixin key 只请求一次 nav', async () => {
  Globals.init({});
  BilibiliSource.WBI_MIXIN_KEY_CACHE = { key: null, timestamp: 0 };
  const source = new BilibiliSource();
  let navCalls = 0;
  const keys = await withMockFetch(async (url) => {
    navCalls += 1;
    await new Promise(resolve => setTimeout(resolve, 20));
    return mockJsonResponse({
      code: -101,
      data: {
        wbi_img: {
          img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
          sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
        },
      },
    }, String(url));
  }, () => Promise.all(Array.from({ length: 6 }, () => source._getWbiMixinKey())));

  assert.equal(navCalls, 1);
  assert.equal(new Set(keys).size, 1);
  assert.equal(BilibiliSource.WBI_MIXIN_KEY_CACHE.key, keys[0]);
});

for (const proxy of [false, true]) {
  test(`BilibiliSource 番剧无效 cid 继续回退到 Section (proxy=${proxy})`, async () => {
    Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
    const source = new BilibiliSource();
    source._hasBilibiliProxy = () => proxy;
    source._makeProxyUrl = (url) => url;
    const seen = [];
    const result = await withMockFetch(async (url) => {
      const target = new URL(url);
      seen.push(target.pathname);
      if (target.pathname === '/pgc/view/web/season') {
        const cid = target.searchParams.has('ep_id') ? undefined : 'invalid';
        return mockJsonResponse({ code: 0, result: { episodes: [{ id: 123, cid, aid: 999, duration: 1000 }] } }, url);
      }
      if (target.pathname === '/pgc/web/season/section') {
        return mockJsonResponse({ code: 0, result: { main_section: { episodes: [
          { id: 123, cid: '9007199254740993', aid: '9007199254740995', duration: 721000, long_title: '正确集' },
        ] } } }, url);
      }
      throw new Error(`unexpected fetch: ${url}`);
    }, () => source._extractVideoInfo('https://www.bilibili.com/bangumi/play/ep123?season_id=456'));
    assert.deepEqual(result, { cid: '9007199254740993', aid: '9007199254740995', duration: 721, title: '正确集' });
    assert.deepEqual(seen, [
      '/pgc/view/web/season',
      ...(proxy ? ['/pgc/view/web/season'] : []),
      '/pgc/web/season/section',
    ]);
  });
}

test('BilibiliSource 直连无效 cid 后接受有效代理元数据，不请求 Section', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  source._hasBilibiliProxy = () => true;
  source._makeProxyUrl = (url) => url;
  const seen = [];
  const result = await withMockFetch(async (url) => {
    const target = new URL(url);
    seen.push(target.pathname);
    assert.equal(target.pathname, '/pgc/view/web/season');
    const ep = target.searchParams.has('ep_id')
      ? { id: 123, cid: '0', aid: 999 }
      : { id: 123, cid: '456', aid: '789', duration: 360000, long_title: '代理集' };
    return mockJsonResponse({ code: 0, result: { episodes: [ep] } }, url);
  }, () => source._extractVideoInfo('https://www.bilibili.com/bangumi/play/ep123?season_id=456'));
  assert.deepEqual(result, { cid: '456', aid: '789', duration: 360, title: '代理集' });
  assert.equal(seen.length, 2);
});

test('BilibiliSource 无 aid 和时长时记录分段数兜底来源', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web', LOG_LEVEL: 'info' });
  const source = new BilibiliSource();
  source._extractVideoInfo = async () => ({ cid: '456', duration: 0 });
  const result = await withMockFetch(async () => dmViewResponse(100),
    () => source.getEpisodeDanmuSegments('https://www.bilibili.com/bangumi/play/ep123'));
  assert.equal(result.segmentList.length, 100);
  assert.ok(globals.logBuffer.some(entry => entry.message.includes('maxLen=100, source=view.total (fallback)')));
});

test('BilibiliSource ep/ss 番剧共用 ID 校验及无效时长归一化', async () => {
  Globals.init({ SOURCE_CHANNELS: 'bilibili:web' });
  const source = new BilibiliSource();
  for (const kind of ['ep', 'ss']) {
    const id = `https://www.bilibili.com/bangumi/play/${kind}123`;
    for (const duration of [undefined, null, 'invalid', -1000, 360000]) {
      const result = await withMockFetch(async (url) => mockJsonResponse({
        code: 0, result: { episodes: [
          { id: 123, cid: '9007199254740993', bvid: 'BV1L9Uoa9EUx', duration, share_copy: '番剧集' },
        ] },
      }, url), () => source._extractVideoInfo(id));
      assert.deepEqual(result, {
        cid: '9007199254740993', aid: '111298867365120',
        duration: duration === 360000 ? 360 : 0, title: '番剧集',
      });
    }
    const invalid = await withMockFetch(async (url) => mockJsonResponse({
      code: 0, result: { episodes: [{ id: 123, cid: '0', duration: 360000 }] },
    }, url), () => source._extractVideoInfo(id));
    assert.equal(invalid, null);
  }
});

test('BilibiliSource 各分段数来源与数量保持一致', async () => {
  const fixtures = [
    { aid: '789', duration: 721, total: 2, count: 2, source: 'view.total (pid)' },
    { duration: 721, total: 100, count: 3, source: 'duration' },
    { duration: 0, total: 100, count: 100, source: 'view.total (fallback)' },
    { duration: 0, total: 0, count: 36, source: 'default (fallback)' },
  ];
  for (const fixture of fixtures) {
    Globals.init({ SOURCE_CHANNELS: 'bilibili:web', LOG_LEVEL: 'info' });
    const source = new BilibiliSource();
    source._extractVideoInfo = async () => ({ cid: '456', aid: fixture.aid, duration: fixture.duration });
    const result = await withMockFetch(async () => dmViewResponse(fixture.total),
      () => source.getEpisodeDanmuSegments('https://www.bilibili.com/bangumi/play/ep123'));
    assert.equal(result.segmentList.length, fixture.count);
    assert.ok(globals.logBuffer.some(entry => entry.message.includes(
      `maxLen=${fixture.count}, source=${fixture.source}`
    )));
  }
});
