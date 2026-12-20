// 通用测试夹具：请求/响应 mock 与全局状态重置
// 共享测试夹具：文件名不匹配 node --test 的发现规则，不会被当作测试执行。

import dotenv from 'dotenv';
import dnsPromises from 'node:dns/promises';
dotenv.config();

import { Globals } from '../../configs/globals.js';
import { PRUNED_ITEM_FIELDS } from '../../utils/bangumi-data-util.js';

export async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Mock Request class for testing
export class MockRequest {
  constructor(url, options = {}) {
    this.url = url;
    this.method = options.method || 'GET';
    this.headers = new Map(Object.entries(options.headers || {}));
    this.json = options.body ? async () => options.body : undefined;  // 模拟 POST 请求的 body
  }
}

// Helper to parse JSON response
export async function parseResponse(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function mockJsonResponse(data, url) {
  return {
    ok: true,
    status: 200,
    url,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(data),
  };
}

const MOCK_PUBLIC_DNS_RECORD = [{ address: '93.184.216.34', family: 4 }];

// 同时接管 DNS：默认返回公网地址，避免请求层公网校验触发真实 DNS 查询
export async function withMockFetch(mockFetch, run, { dnsLookup = async () => MOCK_PUBLIC_DNS_RECORD } = {}) {
  const originalFetch = globalThis.fetch;
  const originalLookup = dnsPromises.lookup;
  globalThis.fetch = mockFetch;
  dnsPromises.lookup = dnsLookup;
  try {
    return await run();
  } finally {
    if (originalFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = originalFetch;
    dnsPromises.lookup = originalLookup;
  }
}

export async function withMockDns(dnsLookup, run) {
  const originalLookup = dnsPromises.lookup;
  dnsPromises.lookup = dnsLookup;
  try {
    return await run();
  } finally {
    dnsPromises.lookup = originalLookup;
  }
}

// 直接替换 globalThis.fetch 的测试需同时固定公网 DNS 结果，避免请求层公网校验触发真实查询
export function mockPublicDns(t, records = MOCK_PUBLIC_DNS_RECORD) {
  const originalLookup = dnsPromises.lookup;
  dnsPromises.lookup = async () => records;
  t.after(() => { dnsPromises.lookup = originalLookup; });
}

export function createSearchResult(anime) {
  return {
    animeId: anime.animeId,
    bangumiId: anime.bangumiId,
    animeTitle: anime.animeTitle,
    type: anime.type,
    typeDescription: anime.typeDescription,
    imageUrl: anime.imageUrl,
    startDate: anime.startDate,
    episodeCount: anime.episodeCount,
    rating: anime.rating,
    isFavorited: anime.isFavorited,
    source: anime.source
  };
}

export function resetSearchState() {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.searchCache = new Map();
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();
  Globals.envs.rateLimitMaxRequests = 0;
  delete Globals.requestAnimeDetailsMap;
}

export const urlPrefix = "http://localhost:9321";
export const token = "87654321";

export function rezeroBangumiData() {
  const entry = (title, siteId, begin, translations = {}) => ({
    title, type: 'tv', begin, titleTranslate: translations, sites: [{ site: 'tmdb', id: siteId }]
  });
  return {
    prunedFields: PRUNED_ITEM_FIELDS,
    items: [
      entry('Re:ゼロから始める異世界生活', 'tv/65942', '2016-04-03T16:35:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活'],
        'zh-Hant': ['Re：從零開始的異世界生活'],
        en: ['Re: ZERO -Starting Life in Another World-', 'Re: Life in a different world from zero']
      }),
      entry('Re:ゼロから始める休憩時間', 'tv/65942/season/0', '2016-04-08T16:00:00.000Z', { 'zh-Hans': ['Re：从零开始的休息时间'] }),
      entry('Re:プチから始める異世界生活', 'tv/65942/season/0/episode/12', '2016-06-24T16:00:00.000Z', { 'zh-Hans': ['Re：从迷你开始的异世界生活'] }),
      entry('Re:ゼロから始める異世界生活 2nd season', 'tv/65942/season/1/episode/26', '2020-07-08T13:30:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第二季'],
        'zh-Hant': ['Re：從零開始的異世界生活 第二季', 'Re：從零開始的異世界生活 第二季 Part1'],
        en: ['Re: ZERO -Starting Life in Another World- Season 2']
      }),
      entry('Re:ゼロから始める異世界生活 2nd season 後半クール', 'tv/65942/season/1/episode/39', '2021-01-06T13:30:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第二季 后半部分'],
        'zh-Hant': ['Re：從零開始的異世界生活 第二季 Part2']
      }),
      entry('Re:ゼロから始める異世界生活 3rd season 襲撃編', 'tv/65942/season/1/episode/51', '2024-10-02T12:25:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第三季 袭击篇', 'Re0 第三季'],
        'zh-Hant': ['Re：從零開始的異世界生活 第三季 襲擊編']
      }),
      entry('Re:ゼロから始める異世界生活 3rd season', 'tv/65942', '2025-02-05T14:30:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第三季 反击篇', 'Re0 第三季'],
        'zh-Hant': ['Re：從零開始的異世界生活 第三季 反擊篇']
      }),
      entry('Re:ゼロから始める異世界生活 3rd season', 'tv/65942/season/1/episode/59', '2025-02-05T14:30:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第三季 反击篇', 'Re0 第三季'],
        'zh-Hant': ['Re：從零開始的異世界生活 第三季 反擊篇']
      }),
      entry('Re:ゼロから始める異世界生活 4th season 喪失編', 'tv/65942/season/1/episode/67', '2026-04-08T14:00:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第四季 丧失篇'],
        'zh-Hant': ['Re：從零開始的異世界生活 第四季 喪失篇']
      }),
      entry('Re:ゼロから始める異世界生活 4th season 奪還編', 'tv/65942/season/1/episode/78', '2026-08-12T14:00:00.000Z', {
        'zh-Hans': ['Re：从零开始的异世界生活 第四季 夺还篇'],
        'zh-Hant': ['Re：從零開始的異世界生活 第四季 奪還篇']
      })
    ]
  };
}

export function rezeroBangumiMatches() {
  return rezeroBangumiData().items.flatMap(item => item.sites.map(site => ({
    ...item,
    titles: [item.title, ...Object.values(item.titleTranslate || {}).flat()],
    matchedSiteKey: site.site,
    siteId: site.id
  })));
}
