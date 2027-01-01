// 请求级端点测试：欢迎页、请求体（分块/多字节/multipart）与弹幕偏移处理
// 由原单文件测试 worker.test.js 机械拆分而来；弹幕偏移用例覆盖规则/链接偏移的返回时长与匹配日志。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parseLocalDanmu } from '../utils/local-danmu-parser.js';
import worker, { handleRequest, handleRequestWithTrace, netlifyHandler, vercelHandler } from '../worker.js';
import AIClient from '../utils/ai-util.js';
import { getTraceRecords } from '../utils/pipeline-trace.js';
import { MockRequest, parseResponse, readRequestBody, urlPrefix, withMockFetch } from './helpers/context.js';
import { localDanmuEncodings, localDanmuExpected, localDanmuJson } from './helpers/local-danmu.js';
import { matchAnime, searchAnime } from '../apis/dandan-api.js';
import { Globals } from '../configs/globals.js';
import { SegmentListResponse } from '../models/dandan-model.js';
import BilibiliSource from '../sources/bilibili.js';
import IqiyiSource from '../sources/iqiyi.js';
import TencentSource from '../sources/tencent.js';
import YoukuSource from '../sources/youku.js';
import { addAnime, addEpisode, setSearchCache } from '../utils/cache-util.js';
import { createSearchResult, resetSearchState } from './helpers/context.js';
import { createFavoriteAnime, favoriteSearchResult } from './helpers/favorites.js';
import {
  ensureRemoteTitleMapping,
  millisecondsUntilNextShanghaiRefresh,
  normalizeMappingSourceUrl,
  parseRemoteTitleMappings,
  refreshRemoteTitleMappingNow,
} from '../utils/remote-title-mapping-util.js';
import { resetRemoteAutoMatchMappingForTests } from '../utils/auto-match-mapping-url-util.js';

test('GET / should return welcome message', async () => {
    const req = new MockRequest(urlPrefix, { method: 'GET' });
    const res = await handleRequest(req);
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
  });

test('ASS endpoints render cached data with current env settings and preserve segment lists', async context => {
  resetSearchState();
  context.after(resetSearchState);
  let fetches = 0;
  context.mock.method(IqiyiSource.prototype, 'getComments', async (url, platform, segmentFlag) => {
    if (segmentFlag) return { type: 'qiyi', segmentList: [{ type: 'qiyi', segment_start: 0, segment_end: 60, url: 'https://example.test/ass-segment' }] };
    fetches += 1;
    return [{ p: '10,1,16711680,iqiyi', m: 'ASS 接口' }];
  });
  context.mock.method(IqiyiSource.prototype, 'getSegmentComments', async () => [{ p: '12,5,16777215,iqiyi', m: 'ASS 分片' }]);
  addAnime({
    animeId: 5031000, bangumiId: 'ass-test', animeTitle: 'ASS 测试', source: 'iqiyi',
    links: [{ title: '【qiyi】 第1集', url: 'https://www.iqiyi.com/v_ass_test.html' }],
  });
  const episodeId = Globals.animes.find(anime => anime.animeId === 5031000).links[0].id;
  const endpoint = '/api/v2/comment/' + episodeId;
  const env = { LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0' };
  const request = (path, extra = {}, options = {}) => handleRequest(new MockRequest(urlPrefix + path, options), { ...env, ...extra }, undefined, 'ass-test');
  const json = await request(endpoint + '?format=json');
  assert.equal((await json.json()).comments.length, 1);
  for (const [name, size] of [['First Font', '32'], ['Second Font', '48']]) {
    const response = await request(endpoint + '?format=ass', { ASS_FONT_NAME: name, ASS_FONT_SIZE: size });
    assert.equal(response.headers.get('content-type'), 'text/x-ssa; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), null);
    assert.ok((await response.text()).includes(`Style: Default,${name},${size},`));
  }
  const styled = await request(endpoint + '?format=ass', {
    ASS_FONT_NAME: 'Styled Font', ASS_FONT_SIZE: '40', ASS_BOLD: 'true',
    ASS_RESOLUTION: '720p', ASS_OUTLINE: '4', ASS_LINE_GAP: '6', ASS_SIDE_MARGIN: '8',
  });
  const styledText = await styled.text();
  assert.match(styledText, /PlayResX: 1280\nPlayResY: 720/);
  assert.match(styledText, /Style: Default,Styled Font,27,/);
  assert.match(styledText, /,1,0,0,0,100,100,0,0,1,2.667,0,7,0,0,0,0$/m);
  assert.equal(fetches, 1);
  const fromUrl = await request('/api/v2/comment?url=https://www.iqiyi.com/v_ass_test.html', { DANMU_OUTPUT_FORMAT: 'ass' });
  assert.match(fromUrl.headers.get('content-type'), /text\/x-ssa/);
  assert.match(await fromUrl.text(), /ASS 接口/);
  Globals.commentCache = new Map();
  const segments = await request(endpoint + '?format=ass&segmentflag=true');
  assert.equal(segments.headers.get('content-type'), 'application/json');
  const segment = (await segments.json()).comments.segmentList[0];
  const segmentResponse = await request('/api/v2/segmentcomment?format=ass', {}, { method: 'POST', body: segment });
  assert.match(segmentResponse.headers.get('content-type'), /text\/x-ssa/);
  assert.match(await segmentResponse.text(), /ASS 分片/);
});

for (const [encoding, encode] of localDanmuEncodings) {
  test(`multipart upload preserves and parses ${encoding} across byte boundaries`, async () => {
    const fileBytes = encode(localDanmuJson);
    const boundary = 'local-danmu-test-boundary';
    const header = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="danmu.json"\r\nContent-Type: application/json\r\n\r\n`);
    const multipart = Buffer.concat([header, fileBytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    // 每块一个字节，覆盖中文、emoji、BOM 和 UTF-16 码元被分块的情况。
    const chunks = Array.from(multipart, (_, index) => multipart.subarray(index, index + 1));
    const body = await readRequestBody(Readable.from(chunks));
    assert.deepEqual(body, multipart);

    const request = new Request('http://localhost/api/local-danmu/upload', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
    });
    const form = await request.formData();
    const file = form.get('file');
    const uploadedBytes = Buffer.from(await file.arrayBuffer());
    assert.deepEqual(uploadedBytes, fileBytes);
    assert.deepEqual(await parseLocalDanmu(uploadedBytes, file.name), localDanmuExpected);
  });
}
test('ordinary JSON request bodies retain multibyte characters across chunks', async () => {
  const payload = { title: '逐玉', text: '中文😀' };
  const bytes = Buffer.from(JSON.stringify(payload));
  const split = bytes.findIndex(byte => byte >= 0x80) + 1;
  const body = await readRequestBody(Readable.from([bytes.subarray(0, split), bytes.subarray(split)]));
  const request = new Request('http://localhost/api/example', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  assert.deepEqual(await request.json(), payload);
});
test('request body read errors are propagated', async () => {
  const failure = new Error('request interrupted');
  const request = Readable.from((async function* () {
    yield Buffer.from('partial');
    throw failure;
  })());
  await assert.rejects(readRequestBody(request), error => error === failure);
});

test('GET /api/v2/comment/:id?format=json&duration=true should use merged max duration', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();

  const originalTencentGetComments = TencentSource.prototype.getComments;
  const originalIqiyiGetComments = IqiyiSource.prototype.getComments;
  const originalYoukuGetComments = YoukuSource.prototype.getComments;

  TencentSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return {
        type: 'qq',
        segmentList: [
          { type: 'qq', segment_start: 0, segment_end: 2760, url: 'mock-qq' }
        ]
      };
    }
    return [
      { p: '12.3,1,16777215,qq', m: '腾讯弹幕' }
    ];
  };

  IqiyiSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return {
        type: 'qiyi',
        segmentList: [
          { type: 'qiyi', segment_start: 0, segment_end: 1200, url: 'mock-qiyi-1' },
          { type: 'qiyi', segment_start: 1200, segment_end: 2682, url: 'mock-qiyi-2' }
        ]
      };
    }
    return [
      { p: '15.0,1,16777215,qiyi', m: '爱奇艺弹幕' }
    ];
  };

  YoukuSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return {
        type: 'youku',
        segmentList: [
          { type: 'youku', segment_start: 0, segment_end: 1800, url: 'mock-youku-1' },
          { type: 'youku', segment_start: 1800, segment_end: 3000, url: 'mock-youku-2' }
        ]
      };
    }
    return [
      { p: '18.0,1,16777215,youku', m: '优酷弹幕' }
    ];
  };

  try {
    const episode = addEpisode(
      'tencent:https://v.qq.com/x/cover/a/b.html$$$iqiyi:https://www.iqiyi.com/v_test.html$$$youku:https://v.youku.com/v_show/id_test.html',
      '【qq＆qiyi＆youku】合并测试'
    );
    const req = new MockRequest(urlPrefix + '/api/v2/comment/' + episode.id + '?format=json&duration=true', { method: 'GET' });
    const res = await handleRequest(req);
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
    assert.equal(body.videoDuration, 3000);
    assert.ok(Array.isArray(body.comments));
  } finally {
    TencentSource.prototype.getComments = originalTencentGetComments;
    IqiyiSource.prototype.getComments = originalIqiyiGetComments;
    YoukuSource.prototype.getComments = originalYoukuGetComments;
    Globals.episodeIds = [];
    Globals.commentCache = new Map();
  }
});

test('GET /api/v2/comment/:id?format=json&duration=true should prefer explicit duration field', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();

  const originalBilibiliGetComments = BilibiliSource.prototype.getComments;
  BilibiliSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return new SegmentListResponse({
        type: 'bilibili1',
        duration: 1312.76,
        segmentList: [
          { type: 'bilibili1', segment_start: 0, segment_end: 360, url: 'mock-bili-1' },
          { type: 'bilibili1', segment_start: 360, segment_end: 720, url: 'mock-bili-2' },
          { type: 'bilibili1', segment_start: 720, segment_end: 1080, url: 'mock-bili-3' },
          { type: 'bilibili1', segment_start: 1080, segment_end: 1440, url: 'mock-bili-4' }
        ]
      });
    }
    return [
      { p: '20.0,1,16777215,bilibili1', m: 'B站弹幕1' },
      { p: '30.0,1,16777215,bilibili1', m: 'B站弹幕2' }
    ];
  };

  try {
    const episode = addEpisode('https://www.bilibili.com/bangumi/play/ep_test.html', '【bilibili】测试样例');
    const req = new MockRequest(urlPrefix + '/api/v2/comment/' + episode.id + '?format=json&duration=true', { method: 'GET' });
    const res = await handleRequest(req);
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
    assert.equal(body.videoDuration, 1312.76);
    assert.equal(body.count, 2);
  } finally {
    BilibiliSource.prototype.getComments = originalBilibiliGetComments;
    Globals.episodeIds = [];
    Globals.commentCache = new Map();
  }
});

test('GET /api/v2/comment/:id applies rule offset to videoDuration', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();
  Globals.logBuffer.length = 0;

  const env = { DANMU_OFFSET: '钢铁侠2@bilibili%:270' };
  const originalBilibiliGetComments = BilibiliSource.prototype.getComments;
  let commentFetches = 0;
  let segmentFetches = 0;
  BilibiliSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      segmentFetches += 1;
      return new SegmentListResponse({
        type: 'bilibili1',
        duration: 7173,
        segmentList: [{ type: 'bilibili1', segment_start: 0, segment_end: 7173, url: 'mock-bili-1' }]
      });
    }
    commentFetches += 1;
    return Array.from({ length: 120 }, () => ({ p: '0.36,1,16777215,bilibili1', m: '弹幕' }));
  };

  try {
    addAnime({
      animeId: 5030376, bangumiId: 'ss46058', animeTitle: '钢铁侠2(2010)【电影】from bilibili',
      type: 'movie', typeDescription: '电影', source: 'bilibili',
      links: [{ title: '【bilibili1】 原版', url: 'https://www.bilibili.com/bangumi/play/ep777132' }],
    });
    const episode = Globals.animes.find(anime => anime.animeId === 5030376).links[0];
    const request = () => new MockRequest(
      urlPrefix + '/api/v2/comment/' + episode.id + '?format=json&duration=true',
      { method: 'GET' }
    );

    const first = await parseResponse(await handleRequest(request(), env, undefined, 'offset-rule-test'));
    assert.equal(first.videoDuration, 7443, '规则百分比偏移换算进总时长');
    assert.equal(segmentFetches, 1, '首次请求只解析一次时长');
    assert.equal(first.comments[0].p.split(',')[0], '0.37');
    assert.ok(Globals.logBuffer.some(entry => entry.message === '[system] [offset] 钢铁侠2 命中偏移规则: 钢铁侠2@bilibili%:270'),
      '命中规则时记录日志');

    const cached = await parseResponse(await handleRequest(request(), env, undefined, 'offset-rule-test'));
    assert.equal(cached.videoDuration, 7443, '缓存命中时同样返回偏移后的时长');
    assert.equal(commentFetches, 1, '第二次请求命中缓存，未重新拉取弹幕');

    addAnime({
      animeId: 5030999, bangumiId: 'ss46059', animeTitle: '钢铁侠3(2013)【电影】from bilibili',
      type: 'movie', typeDescription: '电影', source: 'bilibili',
      links: [{ title: '【bilibili1】 原版', url: 'https://www.bilibili.com/bangumi/play/ep888' }],
    });
    const otherEpisode = Globals.animes.find(anime => anime.animeId === 5030999).links[0];
    Globals.logBuffer.length = 0;
    const miss = await parseResponse(await handleRequest(new MockRequest(
      urlPrefix + '/api/v2/comment/' + otherEpisode.id + '?format=json&duration=true',
      { method: 'GET' }
    ), env, undefined, 'offset-rule-test'));
    assert.equal(miss.videoDuration, 7173, '未命中规则时时长保持原值');
    assert.ok(Globals.logBuffer.some(entry => entry.message === '[system] [offset] 钢铁侠3 未命中偏移规则'),
      '未命中规则时记录日志');
  } finally {
    BilibiliSource.prototype.getComments = originalBilibiliGetComments;
    Globals.init({});
    Globals.episodeIds = [];
    Globals.commentCache = new Map();
    Globals.requestHistory = new Map();
    Globals.logBuffer.length = 0;
  }
});

test('GET /api/v2/comment/:id applies a newly configured offset after the old cache is warm', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();
  Globals.logBuffer.length = 0;

  const baseEnv = { LOG_LEVEL: 'info', RATE_LIMIT_MAX_REQUESTS: '0' };
  const originalIqiyiGetComments = IqiyiSource.prototype.getComments;
  let commentFetches = 0;
  IqiyiSource.prototype.getComments = async function() {
    commentFetches += 1;
    return Array.from({ length: 120 }, () => ({ p: '10.00,1,16777215,iqiyi', m: '重器弹幕' }));
  };

  try {
    addAnime({
      animeId: 5030998, bangumiId: 'iqiyi-heavy', animeTitle: '重器(2024)【电视剧】from iqiyi',
      type: 'tvseries', typeDescription: 'TV', source: 'iqiyi',
      links: [{ title: '【qiyi】 第1集', url: 'https://www.iqiyi.com/v_heavy.html' }],
    });
    const episode = Globals.animes.find(anime => anime.animeId === 5030998).links[0];
    const request = () => new MockRequest(
      urlPrefix + '/api/v2/comment/' + episode.id + '?format=json',
      { method: 'GET' }
    );

    const plain = await parseResponse(await handleRequest(request(), baseEnv, undefined, 'offset-cache-test'));
    assert.equal(plain.comments[0].p.split(',')[0], '10.00');
    assert.equal(commentFetches, 1);

    Globals.logBuffer.length = 0;
    const offsetEnv = { ...baseEnv, DANMU_OFFSET: '重器@iqiyi:33' };
    const offset = await parseResponse(await handleRequest(request(), offsetEnv, undefined, 'offset-cache-test'));
    assert.equal(offset.comments[0].p.split(',')[0], '43.00');
    assert.equal(commentFetches, 2, 'offset 变化后必须重新拉取，不能复用旧缓存');
    assert.ok(Globals.logBuffer.some(entry => entry.message === '[system] [offset] 重器 命中偏移规则: 重器@iqiyi:33'));

    const cached = await parseResponse(await handleRequest(request(), offsetEnv, undefined, 'offset-cache-test'));
    assert.equal(cached.comments[0].p.split(',')[0], '43.00');
    assert.equal(commentFetches, 2, '相同 offset 配置应继续命中缓存');

    const changed = await parseResponse(await handleRequest(request(), {
      ...baseEnv,
      DANMU_OFFSET: '重器@iqiyi:44',
    }, undefined, 'offset-cache-test'));
    assert.equal(changed.comments[0].p.split(',')[0], '54.00');
    assert.equal(commentFetches, 3, '修改 offset 后应使用新的缓存键重新拉取');
  } finally {
    IqiyiSource.prototype.getComments = originalIqiyiGetComments;
    Globals.init({});
    Globals.animes = [];
    Globals.episodeIds = [];
    Globals.episodeNum = 10001;
    Globals.commentCache = new Map();
    Globals.requestHistory = new Map();
    Globals.logBuffer.length = 0;
  }
});

test('GET /api/v2/comment/:id treats an offset-signature cache hit as a cache hit for rate limiting', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();

  const env = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '1',
    DANMU_OFFSET: '重器@iqiyi:33',
  };
  const originalIqiyiGetComments = IqiyiSource.prototype.getComments;
  let commentFetches = 0;
  IqiyiSource.prototype.getComments = async function() {
    commentFetches += 1;
    return Array.from({ length: 120 }, () => ({ p: '10.00,1,16777215,iqiyi', m: '重器弹幕' }));
  };

  try {
    addAnime({
      animeId: 5030999, bangumiId: 'iqiyi-heavy-rate', animeTitle: '重器(2024)【电视剧】from iqiyi',
      type: 'tvseries', typeDescription: 'TV', source: 'iqiyi',
      links: [{ title: '【qiyi】 第1集', url: 'https://www.iqiyi.com/v_heavy_rate.html' }],
    });
    const episode = Globals.animes.find(anime => anime.animeId === 5030999).links[0];
    const request = () => new MockRequest(
      urlPrefix + '/api/v2/comment/' + episode.id + '?format=json',
      { method: 'GET' }
    );

    const first = await handleRequest(request(), env, undefined, 'offset-rate-test');
    assert.equal(first.status, 200);
    assert.equal(commentFetches, 1);

    const second = await handleRequest(request(), env, undefined, 'offset-rate-test');
    assert.equal(second.status, 200, '同一偏移配置的缓存命中不应再触发限流');
    assert.equal(commentFetches, 1);
  } finally {
    IqiyiSource.prototype.getComments = originalIqiyiGetComments;
    Globals.init({});
    Globals.animes = [];
    Globals.episodeIds = [];
    Globals.episodeNum = 10001;
    Globals.commentCache = new Map();
    Globals.requestHistory = new Map();
  }
});

test('GET /api/v2/comment/:id applies link offset to videoDuration', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();

  const originalBilibiliGetComments = BilibiliSource.prototype.getComments;
  let commentFetches = 0;
  BilibiliSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return new SegmentListResponse({
        type: 'bilibili1',
        duration: 1000,
        segmentList: [{ type: 'bilibili1', segment_start: 0, segment_end: 1000, url: 'mock-bili-1' }]
      });
    }
    commentFetches += 1;
    return Array.from({ length: 120 }, () => ({ p: '500.0,1,16777215,bilibili1', m: '一半' }));
  };

  try {
    const episode = addEpisode('https://www.bilibili.com/bangumi/play/ep_link.html@%100', '【bilibili1】 链接偏移');
    const request = () => new MockRequest(
      urlPrefix + '/api/v2/comment/' + episode.id + '?format=json&duration=true',
      { method: 'GET' }
    );

    const first = await parseResponse(await handleRequest(request(), undefined, undefined, 'offset-link-test'));
    assert.equal(first.videoDuration, 1100, '链接百分比偏移换算进总时长');
    assert.equal(first.comments[0].p.split(',')[0], '600.00');

    const cached = await parseResponse(await handleRequest(request(), undefined, undefined, 'offset-link-test'));
    assert.equal(cached.videoDuration, 1100, '缓存命中时同样返回偏移后的时长');
    assert.equal(commentFetches, 1, '第二次请求命中缓存，未重新拉取弹幕');
  } finally {
    BilibiliSource.prototype.getComments = originalBilibiliGetComments;
    Globals.episodeIds = [];
    Globals.commentCache = new Map();
    Globals.requestHistory = new Map();
  }
});

test('GET /api/v2/comment/:id applies link and rule offsets to videoDuration', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();

  const env = { DANMU_OFFSET: '钢铁侠2@bilibili%:270' };
  const originalBilibiliGetComments = BilibiliSource.prototype.getComments;
  BilibiliSource.prototype.getComments = async function(url, plat, segmentFlag) {
    if (segmentFlag) {
      return new SegmentListResponse({
        type: 'bilibili1',
        duration: 7173,
        segmentList: [{ type: 'bilibili1', segment_start: 0, segment_end: 7173, url: 'mock-bili-1' }]
      });
    }
    return Array.from({ length: 120 }, () => ({ p: '500.0,1,16777215,bilibili1', m: '弹幕' }));
  };

  try {
    addAnime({
      animeId: 5030376, bangumiId: 'ss46058', animeTitle: '钢铁侠2(2010)【电影】from bilibili',
      type: 'movie', typeDescription: '电影', source: 'bilibili',
      links: [{ title: '【bilibili1】 原版', url: 'https://www.bilibili.com/bangumi/play/ep777132@%100' }],
    });
    const episode = Globals.animes.find(anime => anime.animeId === 5030376).links[0];
    const body = await parseResponse(await handleRequest(new MockRequest(
      urlPrefix + '/api/v2/comment/' + episode.id + '?format=json&duration=true',
      { method: 'GET' }
    ), env, undefined, 'offset-combined-test'));

    assert.equal(body.videoDuration, 7543, '链接偏移与规则偏移依次叠加进总时长');
    assert.equal(body.comments[0].p.split(',')[0], '622.58', '规则百分比以原始片长为基准');
  } finally {
    BilibiliSource.prototype.getComments = originalBilibiliGetComments;
    Globals.episodeIds = [];
    Globals.commentCache = new Map();
    Globals.requestHistory = new Map();
  }
});

test('GET /api/v2/bangumi/:id should resolve details from search cache after global eviction', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.searchCache = new Map();
  Globals.requestHistory = new Map();
  Globals.envs.rateLimitMaxRequests = 0;
  delete Globals.requestAnimeDetailsMap;

  const cachedAnime = {
    animeId: 500001,
    bangumiId: '500001',
    animeTitle: '缓存详情番剧',
    type: 'tvseries',
    typeDescription: 'TV',
    imageUrl: 'https://example.com/poster.jpg',
    startDate: '2024-01-01T00:00:00.000Z',
    episodeCount: 2,
    rating: 0,
    isFavorited: true,
    source: 'tencent',
    links: [
      { id: 30001, url: 'https://v.qq.com/x/cover/cache/ep1.html', title: '【qq】 第1集' },
      { id: 30002, url: 'https://v.qq.com/x/cover/cache/ep2.html', title: '【qq】 第2集' }
    ]
  };

  Globals.searchCache.set('缓存详情番剧', {
    results: [
      {
        animeId: cachedAnime.animeId,
        bangumiId: cachedAnime.bangumiId,
        animeTitle: cachedAnime.animeTitle,
        type: cachedAnime.type,
        typeDescription: cachedAnime.typeDescription,
        imageUrl: cachedAnime.imageUrl,
        startDate: cachedAnime.startDate,
        episodeCount: cachedAnime.episodeCount,
        rating: cachedAnime.rating,
        isFavorited: cachedAnime.isFavorited,
        source: cachedAnime.source
      }
    ],
    details: [cachedAnime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + '/api/v2/bangumi/' + cachedAnime.animeId, { method: 'GET' });
  const res = await handleRequest(req);
  const body = await parseResponse(res);

  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.bangumi.animeTitle, cachedAnime.animeTitle);
  assert.equal(body.bangumi.episodes.length, 2);
  assert.equal(body.bangumi.episodes[0].episodeId, 30001);
  assert.equal(Globals.animes.length, 0);
  assert.equal(Globals.episodeIds.length, 0);
});

test('GET /api/v2/comment/:id should resolve cached episode context after global eviction', async () => {
  Globals.init({});
  Globals.animes = [];
  Globals.episodeIds = [];
  Globals.episodeNum = 10001;
  Globals.searchCache = new Map();
  Globals.commentCache = new Map();
  Globals.requestHistory = new Map();
  Globals.envs.rateLimitMaxRequests = 0;
  delete Globals.requestAnimeDetailsMap;

  const cachedAnime = {
    animeId: 500002,
    bangumiId: '500002',
    animeTitle: '缓存弹幕番剧',
    type: 'tvseries',
    typeDescription: 'TV',
    imageUrl: 'https://example.com/poster2.jpg',
    startDate: '2024-01-01T00:00:00.000Z',
    episodeCount: 1,
    rating: 0,
    isFavorited: true,
    source: 'tencent',
    links: [
      { id: 31001, url: 'https://v.qq.com/x/cover/cache/comment-ep1.html', title: '【qq】 第1集' }
    ]
  };

  Globals.searchCache.set('缓存弹幕番剧', {
    results: [
      {
        animeId: cachedAnime.animeId,
        bangumiId: cachedAnime.bangumiId,
        animeTitle: cachedAnime.animeTitle,
        type: cachedAnime.type,
        typeDescription: cachedAnime.typeDescription,
        imageUrl: cachedAnime.imageUrl,
        startDate: cachedAnime.startDate,
        episodeCount: cachedAnime.episodeCount,
        rating: cachedAnime.rating,
        isFavorited: cachedAnime.isFavorited,
        source: cachedAnime.source
      }
    ],
    details: [cachedAnime],
    timestamp: Date.now()
  });

  const originalTencentGetComments = TencentSource.prototype.getComments;
  let requestCount = 0;

  TencentSource.prototype.getComments = async function(url, plat, segmentFlag) {
    requestCount++;
    assert.equal(url, cachedAnime.links[0].url);
    assert.equal(plat, 'qq');
    assert.equal(segmentFlag, false);
    return [
      { p: '12.3,1,16777215,qq', m: '缓存弹幕命中' }
    ];
  };

  try {
    const req = new MockRequest(urlPrefix + '/api/v2/comment/' + cachedAnime.links[0].id + '?format=json', { method: 'GET' });
    const res = await handleRequest(req);
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
    assert.equal(body.count, 1);
    assert.equal(body.comments[0].m, '缓存弹幕命中');
    assert.equal(requestCount, 1);
    assert.equal(Globals.animes.length, 0);
    assert.equal(Globals.episodeIds.length, 0);
  } finally {
    TencentSource.prototype.getComments = originalTencentGetComments;
    Globals.commentCache = new Map();
  }
});

test('GET /api/v2/bangumi/:id should prefer latest cached detail snapshot', async () => {
  resetSearchState();

  const oldAnime = {
    animeId: 500003,
    bangumiId: "500003",
    animeTitle: "旧缓存详情番剧",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "https://example.com/old-poster.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: true,
    source: "tencent",
    links: [
      { id: 32001, url: "https://v.qq.com/x/cover/cache-old/ep1.html", title: "【qq】 旧快照 第1集" }
    ]
  };

  const latestAnime = {
    ...oldAnime,
    animeTitle: "新缓存详情番剧",
    episodeCount: 2,
    links: [
      { id: 32002, url: "https://v.qq.com/x/cover/cache-new/ep1.html", title: "【qq】 新快照 第1集" },
      { id: 32003, url: "https://v.qq.com/x/cover/cache-new/ep2.html", title: "【qq】 新快照 第2集" }
    ]
  };

  Globals.searchCache.set("旧缓存详情番剧", {
    results: [createSearchResult(oldAnime)],
    details: [oldAnime],
    timestamp: Date.now() - 5_000
  });
  Globals.searchCache.set("新缓存详情番剧", {
    results: [createSearchResult(latestAnime)],
    details: [latestAnime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/bangumi/" + latestAnime.animeId, { method: "GET" });
  const res = await handleRequest(req);
  const body = await parseResponse(res);

  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.bangumi.animeTitle, latestAnime.animeTitle);
  assert.equal(body.bangumi.episodes.length, 2);
  assert.equal(body.bangumi.episodes[0].episodeId, 32002);
  assert.equal(body.bangumi.episodes[1].episodeId, 32003);
});

test('GET /api/v2/search/episodes should keep colliding cached details separated', async () => {
  resetSearchState();

  const renrenAnime = {
    animeId: 888,
    bangumiId: "123",
    animeTitle: "缓存冲突番剧A",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "https://example.com/renren.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: true,
    source: "renren",
    links: [
      { id: 33001, url: "renren://cache-a-ep1", title: "【renren】 第1集" }
    ]
  };

  const iqiyiAnime = {
    animeId: 123,
    bangumiId: "999",
    animeTitle: "缓存冲突番剧B",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "https://example.com/iqiyi.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: true,
    source: "iqiyi",
    links: [
      { id: 33002, url: "https://www.iqiyi.com/v_cache_b.html", title: "【qiyi】 第1集" }
    ]
  };

  const keyword = "缓存冲突测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(renrenAnime), createSearchResult(iqiyiAnime)],
    details: [renrenAnime, iqiyiAnime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword), { method: "GET" });
  const res = await handleRequest(req);
  const body = await parseResponse(res);

  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.animes.length, 2);

  const renrenResult = body.animes.find(item => item.animeId === renrenAnime.animeId);
  const iqiyiResult = body.animes.find(item => item.animeId === iqiyiAnime.animeId);

  assert.ok(renrenResult);
  assert.ok(iqiyiResult);
  assert.equal(renrenResult.episodes.length, 1);
  assert.equal(renrenResult.episodes[0].episodeId, renrenAnime.links[0].id);
  assert.equal(renrenResult.episodes[0].episodeTitle, renrenAnime.links[0].title);
  assert.equal(iqiyiResult.episodes.length, 1);
  assert.equal(iqiyiResult.episodes[0].episodeId, iqiyiAnime.links[0].id);
  assert.equal(iqiyiResult.episodes[0].episodeTitle, iqiyiAnime.links[0].title);
});

test('GET /api/v2/search/episodes should ignore polluted global detail cache state', async () => {
  resetSearchState();

  const cachedAnime = {
    animeId: 700001,
    bangumiId: "700001",
    animeTitle: "全局污染回归番剧",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "https://example.com/cache-correct.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: true,
    source: "tencent",
    links: [
      { id: 34001, url: "https://v.qq.com/x/cover/cache-correct/ep1.html", title: "【qq】 正确第1集" }
    ]
  };

  const pollutedAnime = {
    ...cachedAnime,
    animeTitle: "错误污染番剧",
    links: [
      { id: 34999, url: "https://v.qq.com/x/cover/cache-polluted/ep1.html", title: "【qq】 错误第1集" }
    ]
  };

  const keyword = "全局污染测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(cachedAnime)],
    details: [cachedAnime],
    timestamp: Date.now()
  });
  Globals.requestAnimeDetailsMap = new Map([
    [String(cachedAnime.bangumiId), pollutedAnime],
    [String(cachedAnime.animeId), pollutedAnime]
  ]);

  try {
    const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword), { method: "GET" });
    const res = await handleRequest(req);
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.animes.length, 1);
    assert.equal(body.animes[0].animeId, cachedAnime.animeId);
    assert.equal(body.animes[0].episodes[0].episodeId, cachedAnime.links[0].id);
    assert.equal(body.animes[0].episodes[0].episodeTitle, cachedAnime.links[0].title);
  } finally {
    delete Globals.requestAnimeDetailsMap;
  }
});

test('GET /api/v2/search/episodes should match by the episode number in the title after filtering removes episodes', async () => {
  resetSearchState();

  const anime = {
    animeId: 700101,
    bangumiId: "700101",
    animeTitle: "集号口径测试(2024)【动漫】from iqiyi",
    type: "动漫",
    typeDescription: "动漫",
    imageUrl: "https://example.com/numbered.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 3,
    rating: 0,
    isFavorited: true,
    source: "iqiyi",
    links: [
      { id: 730001, url: "https://www.iqiyi.com/v_case_1.html", title: "【qiyi】 第1集" },
      { id: 730002, url: "https://www.iqiyi.com/v_case_2.html", title: "【qiyi】 第2集 预告" },
      { id: 730003, url: "https://www.iqiyi.com/v_case_3.html", title: "【qiyi】 第3集" }
    ]
  };

  const keyword = "集号口径测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(anime)],
    details: [anime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword) + "&episode=3", { method: "GET" });
  const body = await parseResponse(await handleRequest(req, { ENABLE_ANIME_EPISODE_FILTER: 'true' }));

  assert.strictEqual(body.animes.length, 1);
  assert.strictEqual(body.animes[0].episodes.length, 1);
  assert.strictEqual(body.animes[0].episodes[0].episodeTitle, "【qiyi】 第3集", "过滤删除第2集后仍按集标题集号定位第3集");
});

test('GET /api/v2/search/episodes should fall back to list order when titles carry no episode number', async () => {
  resetSearchState();

  const anime = {
    animeId: 700102,
    bangumiId: "700102",
    animeTitle: "无集号标题测试(2024)【动漫】from renren",
    type: "动漫",
    typeDescription: "动漫",
    imageUrl: "https://example.com/unnumbered.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 3,
    rating: 0,
    isFavorited: true,
    source: "renren",
    links: [
      { id: 731001, url: "renren://case-a-1", title: "【renren】 初遇" },
      { id: 731002, url: "renren://case-a-2", title: "【renren】 重逢" },
      { id: 731003, url: "renren://case-a-3", title: "【renren】 告别" }
    ]
  };

  const keyword = "无集号标题测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(anime)],
    details: [anime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword) + "&episode=2", { method: "GET" });
  const body = await parseResponse(await handleRequest(req));

  assert.strictEqual(body.animes[0].episodes.length, 1);
  assert.strictEqual(body.animes[0].episodes[0].episodeTitle, "【renren】 重逢", "标题无集号时退回列表第2项");
});

test('GET /api/v2/search/episodes should fall back to list order when several titles share an episode number', async () => {
  resetSearchState();

  const anime = {
    animeId: 700103,
    bangumiId: "700103",
    animeTitle: "同号多条测试(2024)【综艺】from iqiyi",
    type: "综艺",
    typeDescription: "综艺",
    imageUrl: "https://example.com/duplicate.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 4,
    rating: 0,
    isFavorited: true,
    source: "iqiyi",
    links: [
      { id: 732001, url: "https://www.iqiyi.com/v_dup_1.html", title: "【qiyi】 第1集" },
      { id: 732002, url: "https://www.iqiyi.com/v_dup_2.html", title: "【qiyi】 第2集" },
      { id: 732003, url: "https://www.iqiyi.com/v_dup_3a.html", title: "【qiyi】 第3集 正片" },
      { id: 732004, url: "https://www.iqiyi.com/v_dup_3b.html", title: "【qiyi】 第3集 彩蛋版" }
    ]
  };

  const keyword = "同号多条测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(anime)],
    details: [anime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword) + "&episode=3", { method: "GET" });
  const body = await parseResponse(await handleRequest(req));

  assert.strictEqual(body.animes[0].episodes.length, 1, "同号多条时不返回整个同号集合");
  assert.strictEqual(body.animes[0].episodes[0].episodeTitle, "【qiyi】 第3集 正片", "回退为列表第3项");
});

test('GET /api/v2/search/episodes should fall back to list order when titles carry only episode labels', async () => {
  resetSearchState();

  const anime = {
    animeId: 700104,
    bangumiId: "700104",
    animeTitle: "综艺期号测试(2024)【综艺】from iqiyi",
    type: "综艺",
    typeDescription: "综艺",
    imageUrl: "https://example.com/variety.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 3,
    rating: 0,
    isFavorited: true,
    source: "iqiyi",
    links: [
      { id: 733001, url: "https://www.iqiyi.com/v_var_1.html", title: "【qiyi】 第1期上" },
      { id: 733002, url: "https://www.iqiyi.com/v_var_2.html", title: "【qiyi】 第1期下" },
      { id: 733003, url: "https://www.iqiyi.com/v_var_3.html", title: "【qiyi】 第2期" }
    ]
  };

  const keyword = "综艺期号测试";
  Globals.searchCache.set(keyword, {
    results: [createSearchResult(anime)],
    details: [anime],
    timestamp: Date.now()
  });

  const req = new MockRequest(urlPrefix + "/api/v2/search/episodes?anime=" + encodeURIComponent(keyword) + "&episode=2", { method: "GET" });
  const body = await parseResponse(await handleRequest(req));

  assert.strictEqual(body.animes[0].episodes.length, 1);
  assert.strictEqual(body.animes[0].episodes[0].episodeTitle, "【qiyi】 第1期下", "期号无法提取集号时回退为列表第2项");
});

test('POST /api/v2/match should ignore polluted global anime details and use current search snapshot', async () => {
  resetSearchState();

  const correctLinks = Array.from({ length: 50 }, (_, index) => ({
    id: 35001 + index,
    url: `https://www.iqiyi.com/v_match_correct_${index + 1}.html`,
    title: `【qiyi】 太平年第${index + 1}集`
  }));

  const cachedAnime = {
    animeId: 700002,
    bangumiId: "700002",
    animeTitle: "太平年(2024)【TV】from iqiyi",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "https://example.com/tp.jpg",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 50,
    rating: 0,
    isFavorited: true,
    source: "iqiyi",
    links: correctLinks
  };

  const pollutedAnime = {
    ...cachedAnime,
    links: correctLinks.map(link => ({ ...link }))
  };
  pollutedAnime.links[41] = {
    id: 35999,
    url: "https://www.iqiyi.com/v_match_polluted_45.html",
    title: "【qiyi】 太平年第45集 金陵落日"
  };

  Globals.searchCache.set("太平年", {
    results: [createSearchResult(cachedAnime)],
    details: [cachedAnime],
    timestamp: Date.now()
  });
  Globals.animes = [pollutedAnime];

  const req = {
    url: urlPrefix + "/api/v2/match",
    async json() {
      return {
        fileName: "太平年 S01E42"
      };
    }
  };

  const res = await matchAnime(new URL(req.url), req, "127.0.0.1");
  const body = await parseResponse(res);

  assert.equal(res.status, 200);
  assert.equal(body.success, true);
  assert.equal(body.isMatched, true);
  assert.equal(body.matches.length, 1);
  assert.equal(body.matches[0].episodeId, cachedAnime.links[41].id);
  assert.equal(body.matches[0].episodeTitle, cachedAnime.links[41].title);
});

test('GET /api/v2/search/anime should filter by request snapshot instead of collided runtime animeId state', async () => {
  resetSearchState();

  const originalTencentSearch = TencentSource.prototype.search;
  const originalTencentHandleAnimes = TencentSource.prototype.handleAnimes;
  const originalIqiyiSearch = IqiyiSource.prototype.search;
  const originalIqiyiHandleAnimes = IqiyiSource.prototype.handleAnimes;
  const originalSourceOrderArr = Array.isArray(Globals.envs.sourceOrderArr) ? [...Globals.envs.sourceOrderArr] : Globals.envs.sourceOrderArr;
  const originalEnableAnimeEpisodeFilter = Globals.envs.enableAnimeEpisodeFilter;
  const originalEpisodeTitleFilter = Globals.envs.episodeTitleFilter;
  const originalAnimeTitleFilter = Globals.envs.animeTitleFilter;

  const sharedAnimeId = 880001;
  const tencentAnime = {
    animeId: sharedAnimeId,
    bangumiId: "tx-880001",
    animeTitle: "同ID跨源番剧",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: false,
    source: "tencent",
    links: [
      { url: "https://v.qq.com/x/cover/collision/ep1.html", title: "【qq】 正片第1集" }
    ]
  };
  const iqiyiAnime = {
    animeId: sharedAnimeId,
    bangumiId: "iqiyi-880001",
    animeTitle: "同ID跨源番剧",
    type: "tvseries",
    typeDescription: "TV",
    imageUrl: "",
    startDate: "2024-01-01T00:00:00.000Z",
    episodeCount: 1,
    rating: 0,
    isFavorited: false,
    source: "iqiyi",
    links: [
      { url: "https://www.iqiyi.com/v_collision_extra.html", title: "【qiyi】 花絮" }
    ]
  };

  Globals.envs.sourceOrderArr = ["tencent", "iqiyi"];
  Globals.envs.enableAnimeEpisodeFilter = true;
  Globals.envs.episodeTitleFilter = /花絮/;
  Globals.envs.animeTitleFilter = null;

  TencentSource.prototype.search = async () => [createSearchResult(tencentAnime)];
  TencentSource.prototype.handleAnimes = async (_results, _queryTitle, curAnimes, detailStore) => {
    curAnimes.push(createSearchResult(tencentAnime));
    addAnime(tencentAnime, detailStore);
  };
  IqiyiSource.prototype.search = async () => [createSearchResult(iqiyiAnime)];
  IqiyiSource.prototype.handleAnimes = async (_results, _queryTitle, curAnimes, detailStore) => {
    curAnimes.push(createSearchResult(iqiyiAnime));
    addAnime(iqiyiAnime, detailStore);
  };

  try {
    const req = new MockRequest(urlPrefix + "/api/v2/search/anime?keyword=" + encodeURIComponent("同ID跨源番剧"), { method: "GET" });
    const res = await searchAnime(new URL(req.url), null, null, new Map());
    const body = await parseResponse(res);

    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.equal(body.animes.length, 1);
    assert.equal(body.animes[0].animeId, tencentAnime.animeId);
    assert.equal(body.animes[0].source, tencentAnime.source);
    assert.equal(body.animes[0].animeTitle, tencentAnime.animeTitle);
  } finally {
    TencentSource.prototype.search = originalTencentSearch;
    TencentSource.prototype.handleAnimes = originalTencentHandleAnimes;
    IqiyiSource.prototype.search = originalIqiyiSearch;
    IqiyiSource.prototype.handleAnimes = originalIqiyiHandleAnimes;
    Globals.envs.sourceOrderArr = Array.isArray(originalSourceOrderArr) ? [...originalSourceOrderArr] : originalSourceOrderArr;
    Globals.envs.enableAnimeEpisodeFilter = originalEnableAnimeEpisodeFilter;
    Globals.envs.episodeTitleFilter = originalEpisodeTitleFilter;
    Globals.envs.animeTitleFilter = originalAnimeTitleFilter;
  }
});

// ============================================================================
// worker.js 路由 / 鉴权 / 限流 / 平台适配层
// 说明：请求级断言全部走 handleRequest，deployPlatform 用 'cloudflare' 以跳过
// 仅在 node 平台生效的本地缓存/本地 Redis 判定；env 里**不要**设置 AI_API_KEY /
// AI_BASE_URL（设置后 handleRequest 会先对 AI 服务发起真实连通性校验）。
// ============================================================================

const routingEnv = (extra = {}) => ({
  LOG_LEVEL: 'error',
  LOCAL_CACHE_ENABLED: 'false',
  RATE_LIMIT_MAX_REQUESTS: '0',
  ...extra,
});

const callWorker = async (url, { method = 'GET', body, headers, env = {}, platform = 'cloudflare', ip = '127.0.0.1' } = {}) => {
  Globals.requestHistory = new Map();
  const response = await handleRequest(
    new Request(url, { method, body, headers }),
    routingEnv(env),
    platform,
    ip,
  );
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
  return { response, status: response.status, text, json };
};

test('worker 边缘入口：favicon / robots.txt / OPTIONS 直接返回 204 与 CORS 头', async () => {
  for (const [label, url, method] of [
    ['favicon', 'http://localhost/favicon.ico', 'GET'],
    ['robots', 'http://localhost/robots.txt', 'GET'],
    ['OPTIONS 预检', 'http://localhost/api/v2/search/anime', 'OPTIONS'],
  ]) {
    const { response, status, text } = await callWorker(url, { method });
    assert.strictEqual(status, 204, `${label} 应返回 204`);
    assert.strictEqual(response.headers.get('access-control-allow-origin'), '*');
    assert.strictEqual(response.headers.get('access-control-allow-methods'), 'GET, POST, PUT, DELETE, OPTIONS');
    assert.strictEqual(response.headers.get('access-control-allow-headers'), 'Content-Type, Authorization, User-Agent');
    assert.strictEqual(text, '', `${label} 不应有响应体`);
  }
});

test('worker Fongmi 弹幕接口：根路径、/danmaku 及尾斜杠写法均可使用', async () => {
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const body = 'name=&episode=1';

  for (const path of [
    '/',
    '/danmaku',
    '/danmaku/',
    '/danmaku/api/v2/fongmi/danmaku',
    '/danmaku/api/v2/fongmi/danmaku/',
  ]) {
    const result = await callWorker(`http://localhost${path}`, { method: 'POST', headers, body });
    assert.strictEqual(result.status, 200, `${path} 应命中 Fongmi 接口`);
    assert.deepStrictEqual(result.json, [], `${path} 无标题时应返回空候选列表`);
  }

  const rootUi = await callWorker('http://localhost/');
  assert.strictEqual(rootUi.status, 200);
  assert.match(rootUi.response.headers.get('content-type') || '', /text\/html/, '普通根路径仍需返回管理页面');

  const rootGet = await callWorker('http://localhost/?name=&episode=1');
  assert.strictEqual(rootGet.status, 200);
  assert.deepStrictEqual(rootGet.json, [], '带 name 的根路径 GET 应命中 Fongmi 接口');

  const rootWithoutName = await callWorker('http://localhost/?episode=1');
  assert.match(rootWithoutName.response.headers.get('content-type') || '', /text\/html/, '只有 episode 时仍返回管理页面');

  const tokenEnv = { TOKEN: 'user-token-1' };
  const tokenRoot = await callWorker('http://localhost/user-token-1', { method: 'POST', headers, body, env: tokenEnv });
  assert.strictEqual(tokenRoot.status, 200, '自定义 TOKEN 下根地址也应可用');
  assert.deepStrictEqual(tokenRoot.json, []);

  const missingToken = await callWorker('http://localhost/', { method: 'POST', headers, body, env: tokenEnv });
  assert.strictEqual(missingToken.status, 401, '自定义 TOKEN 下不能绕过鉴权');
});

test('worker Fongmi 非空候选：返回的弹幕 URL 可访问 XML，并保留鉴权前缀', async (t) => {
  resetSearchState();
  const anime = {
    animeId: 500010,
    bangumiId: '500010',
    animeTitle: 'Fongmi兼容测试番剧',
    type: 'tvseries',
    typeDescription: 'TV',
    imageUrl: '',
    startDate: '2024-01-01T00:00:00.000Z',
    episodeCount: 1,
    rating: 0,
    isFavorited: false,
    source: 'tencent',
    links: [{ id: 31010, url: 'https://v.qq.com/x/cover/fongmi/ep1.html', title: '【qq】 第1集' }],
  };
  Globals.searchCache.set(anime.animeTitle, {
    results: [createSearchResult(anime)],
    details: [anime],
    timestamp: Date.now(),
  });
  t.mock.method(TencentSource.prototype, 'getComments', async () => [
    { p: '12.3,1,16777215,qq', m: 'Fongmi回归测试弹幕' },
  ]);

  const params = { name: anime.animeTitle, episode: '1' };
  const query = new URLSearchParams(params).toString();
  const tokenEnv = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok' };
  const requests = [
    ['GET', `?${query}`, { method: 'GET' }],
    ['表单 POST', '', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: query }],
    ['JSON POST', '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) }],
  ];

  try {
    for (const [path, env, prefix] of [
      ['/', {}, ''],
      ['/danmaku/', {}, ''],
      ['/api/v2/fongmi/danmaku', {}, ''],
      ['/danmaku/api/v2/fongmi/danmaku/', {}, ''],
      ['/danmaku//api/v2/fongmi/danmaku/', {}, ''],
      ['/api//v2/fongmi/danmaku', {}, ''],
      ['/user-token-1', tokenEnv, '/user-token-1'],
      ['/user-token-1//danmaku//api/v2/fongmi/danmaku/', tokenEnv, '/user-token-1'],
      ['/admin-tok/', tokenEnv, '/admin-tok'],
      ['/admin-tok//danmaku//api/v2/fongmi/danmaku/', tokenEnv, '/admin-tok'],
      ['/danmaku', { TOKEN: 'danmaku' }, '/danmaku'],
    ]) {
      for (const [methodLabel, suffix, options] of requests) {
        const label = `${methodLabel} ${path}`;
        const result = await callWorker(`http://localhost${path}${suffix}`, { ...options, env });
        assert.strictEqual(result.status, 200, `${label} 应返回候选`);
        assert.deepStrictEqual(result.json, [{
          name: `${anime.animeTitle} - ${anime.links[0].title}`,
          url: `http://localhost${prefix}/api/v2/comment/31010?format=xml`,
        }], `${label} 应返回有效的弹幕地址`);

        const comment = await callWorker(result.json[0].url, { env });
        assert.strictEqual(comment.status, 200, `${label} 的弹幕地址应可访问`);
        assert.match(comment.response.headers.get('content-type') || '', /xml/, `${label} 应返回 XML`);
        assert.match(comment.text, /<d\b[^>]*>Fongmi回归测试弹幕<\/d>/, `${label} 应包含弹幕内容`);
      }
    }
  } finally {
    resetSearchState();
  }
});

test('worker Fongmi 请求统计：带 token 的根地址记录一次请求，普通首页不计数', async () => {
  const previousRecords = Globals.reqRecords;
  const previousTodayReqNum = Globals.todayReqNum;
  const tokenEnv = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok' };

  try {
    for (const [path, env] of [
      ['/', {}],
      ['/87654321', {}],
      ['/user-token-1', tokenEnv],
      ['/user-token-1/', tokenEnv],
      ['/admin-tok', tokenEnv],
      ['/admin-tok/', tokenEnv],
    ]) {
      Globals.reqRecords = [];
      Globals.todayReqNum = 0;
      const ui = await callWorker(`http://localhost${path}`, { env });
      assert.match(ui.response.headers.get('content-type') || '', /text\/html/);
      assert.strictEqual(Globals.reqRecords.length, 0, `${path} 普通首页不应记录为弹幕请求`);
      assert.strictEqual(Globals.todayReqNum, 0);

      for (const method of ['GET', 'POST']) {
        const url = `http://localhost${path}${method === 'GET' ? '?name=&episode=1' : ''}`;
        const result = await callWorker(url, {
          method,
          env,
          ...(method === 'POST' ? {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'name=&episode=1',
          } : {}),
        });
        assert.strictEqual(result.status, 200);
        assert.deepStrictEqual(result.json, []);
        const expectedCount = method === 'GET' ? 1 : 2;
        assert.strictEqual(Globals.reqRecords.length, expectedCount, `${method} ${path} 应恰好记录一次请求`);
        assert.strictEqual(Globals.todayReqNum, expectedCount, `${method} ${path} 应增加今日请求数`);
        assert.strictEqual(Globals.reqRecords.at(-1).method, method);
        assert.strictEqual(Globals.reqRecords.at(-1).interface, url);
      }
    }
  } finally {
    Globals.reqRecords = previousRecords;
    Globals.todayReqNum = previousTodayReqNum;
  }
});

test('worker 默认 TOKEN：未知首段视为错误 token 返回 401，已知 API 首段放行', async () => {
  const unknown = await callWorker('http://localhost/not-a-known-path/x');
  assert.strictEqual(unknown.status, 401, '未知首段应按错误 token 处理');
  assert.strictEqual(unknown.json.errorCode, 401);
  assert.strictEqual(unknown.json.errorMessage, 'Unauthorized');

  // 已知 API 首段（api）允许无 token 访问，/api/config 降级为无权限视图
  const limited = await callWorker('http://localhost/api/config');
  assert.strictEqual(limited.status, 200);
  assert.strictEqual(limited.json.message, 'Welcome to the LogVar Danmu API server');
  assert.match(limited.json.envs.TOKEN, /^\*+$/, '无权限时 token 以掩码返回');

  const withToken = await callWorker('http://localhost/87654321/api/does-not-exist');
  assert.strictEqual(withToken.status, 404, '带正确 token 的未知路径应走到 404');
  assert.strictEqual(withToken.json.message, 'Not found');
});

test('worker 自定义 TOKEN：缺 token 401，错 token 401，只有 ADMIN_TOKEN 能看到明文敏感值', async () => {
  const env = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok', UPSTASH_REDIS_REST_TOKEN: 'up-secret' };

  const noToken = await callWorker('http://localhost/api/config', { env });
  assert.strictEqual(noToken.status, 200, '/api/config 允许无 token 但只能拿到受限视图');
  assert.match(noToken.json.originalEnvVars.UPSTASH_REDIS_REST_TOKEN, /^\*+$/, '用户视图脱敏');

  const wrongToken = await callWorker('http://localhost/wrong-token/api/config', { env });
  assert.strictEqual(wrongToken.status, 401);
  assert.strictEqual(wrongToken.json.errorMessage, 'Unauthorized');

  const userToken = await callWorker('http://localhost/user-token-1/api/config', { env });
  assert.strictEqual(userToken.status, 200);
  assert.match(userToken.json.originalEnvVars.UPSTASH_REDIS_REST_TOKEN, /^\*+$/, '普通 token 仍脱敏');

  const adminToken = await callWorker('http://localhost/admin-tok/api/config', { env });
  assert.strictEqual(adminToken.status, 200);
  assert.strictEqual(adminToken.json.originalEnvVars.UPSTASH_REDIS_REST_TOKEN, 'up-secret',
    'ADMIN_TOKEN 才返回明文敏感值');
  assert.match(adminToken.json.envs.UPSTASH_REDIS_REST_TOKEN, /^\*+$/, '预览视图始终脱敏');

  const searchWithoutToken = await callWorker('http://localhost/api/v2/search/anime?keyword=test', { env });
  assert.strictEqual(searchWithoutToken.status, 401, '自定义 TOKEN 下业务接口必须带 token');
});

test('worker 收藏写接口：自定义 TOKEN 下必须显式携带 token', async () => {
  const env = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok' };
  const { status, json } = await callWorker('http://localhost/api/v2/favorite/add', { method: 'POST', env });
  assert.strictEqual(status, 401);
  assert.strictEqual(json.errorMessage, 'Favorite API requires an explicit token');
});

test('worker FAVORITE_REQUIRE_ADMIN：普通 token 403，ADMIN_TOKEN 才进入处理器', async () => {
  const env = { ADMIN_TOKEN: 'admin-tok', FAVORITE_REQUIRE_ADMIN: 'true' };

  const userPath = await callWorker('http://localhost/87654321/api/v2/favorite/add', { method: 'POST', env });
  assert.strictEqual(userPath.status, 403);
  assert.strictEqual(userPath.json.message, '权限不足');
  assert.strictEqual(userPath.json.errorMessage, 'Favorite API requires ADMIN_TOKEN');

  // 用 ADMIN_TOKEN 通过闸门后会落到处理器，因缺少 keyword 返回 400（证明已进入收藏逻辑而非被拦）
  const adminPath = await callWorker('http://localhost/admin-tok/api/v2/favorite/add', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(adminPath.status, 400);
  assert.strictEqual(adminPath.json.message, '缺少 keyword 或 fileName 参数');
});

test('worker 收藏列表是公开只读接口，不要求 token', async () => {
  const env = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok' };
  const { status, json } = await callWorker('http://localhost/api/v2/favorite/list', { env });
  assert.strictEqual(status, 200, '自定义 TOKEN 下收藏列表仍可匿名读取');
  assert.strictEqual(json.success, true);
  assert.strictEqual(json.favoriteSupported, false, '云平台未配置 Redis 时明确标记收藏不可用');
});

test('worker IP 黑名单：精确、正则与 IPv4/IPv6 CIDR 规则命中即 403，未命中放行', async () => {
  const exact = await callWorker('http://localhost/api/config', { env: { IP_BLACKLIST: '203.0.113.9' }, ip: '203.0.113.9' });
  assert.strictEqual(exact.status, 403);
  assert.strictEqual(exact.json.errorMessage, 'Forbidden');

  const otherIp = await callWorker('http://localhost/api/config', { env: { IP_BLACKLIST: '203.0.113.9' }, ip: '198.51.100.7' });
  assert.strictEqual(otherIp.status, 200, '未命中黑名单的 IP 不应被拦');

  const regexHit = await callWorker('http://localhost/api/config', { env: { IP_BLACKLIST: '/^10\\./' }, ip: '10.1.2.3' });
  assert.strictEqual(regexHit.status, 403, '支持 /pattern/ 形式的正则规则');

  const cidrHit = await callWorker('http://localhost/api/config', { env: { IP_BLACKLIST: '192.168.0.0/16' }, ip: '192.168.5.5' });
  assert.strictEqual(cidrHit.status, 403, '支持 CIDR 规则');

  const cidrV6Hit = await callWorker('http://localhost/api/config', { env: { IP_BLACKLIST: 'fe80::/10' }, ip: 'fe80::1%eth0' });
  assert.strictEqual(cidrV6Hit.status, 403, 'IPv6 CIDR 应兼容带 zone-id 的地址');
});

test('worker 限流：窗口内已达上限返回 429 且不再记录新请求', async () => {
  Globals.requestHistory = new Map([['9.9.9.9', [Date.now()]]]);
  const response = await handleRequest(
    new Request('http://localhost/api/v2/comment?url=https://v.qq.com/x/cover/a/b.html&format=json'),
    routingEnv({ RATE_LIMIT_MAX_REQUESTS: '1' }),
    'cloudflare',
    '9.9.9.9',
  );
  const body = JSON.parse(await response.text());
  assert.strictEqual(response.status, 429);
  assert.strictEqual(body.errorCode, 429);
  assert.strictEqual(body.errorMessage, 'Too many requests, please try again later');
  assert.deepStrictEqual(Globals.requestHistory.get('9.9.9.9').length, 1, '被限流的请求不应写入历史');
});

test('worker /api/v2/segmentcomment 请求体无法构成 Segment 时返回 400', async () => {
  const { status, json } = await callWorker('http://localhost/api/v2/segmentcomment', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(status, 400);
  assert.strictEqual(json.errorCode, 400);
  assert.strictEqual(json.errorMessage, 'Invalid JSON in request body');
});

test('worker /api/debug/forward-trace 需要显式 token，通过后写入日志缓冲', async () => {
  const env = { TOKEN: 'user-token-1' };
  const anonymous = await callWorker('http://localhost/api/debug/forward-trace', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{"handler":"x"}',
  });
  assert.strictEqual(anonymous.status, 401);
  assert.strictEqual(anonymous.json.errorMessage, 'Unauthorized');

  const authorized = await callWorker('http://localhost/user-token-1/api/debug/forward-trace', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{"handler":"worker-routing-test"}',
  });
  assert.strictEqual(authorized.status, 202);
  assert.strictEqual(authorized.json.success, true);
});

test('worker 平台适配层：netlifyHandler / vercelHandler 映射为标准响应', async () => {
  const netlifyOut = await netlifyHandler(
    { rawUrl: 'http://localhost/favicon.ico', httpMethod: 'GET', headers: {} },
    { ip: '127.0.0.1' },
  );
  assert.strictEqual(netlifyOut.statusCode, 204);
  assert.strictEqual(netlifyOut.headers['access-control-allow-origin'], '*');
  assert.strictEqual(netlifyOut.body, '');

  const captured = { status: null, headers: {}, body: null };
  await vercelHandler(
    { url: 'http://localhost/favicon.ico', method: 'GET', headers: { 'x-forwarded-for': '203.0.113.7' } },
    {
      status(value) { captured.status = value; },
      setHeader(key, value) { captured.headers[key] = value; },
      send(value) { captured.body = value; },
    },
  );
  assert.strictEqual(captured.status, 204);
  assert.strictEqual(captured.headers['access-control-allow-origin'], '*');
  assert.strictEqual(captured.body, '');
});

// ============================================================================
// 系统管理接口鉴权（#531）：默认 TOKEN 的免 token 兼容不适用于管理接口
// ============================================================================

const ADMIN_ONLY_PROBES = [
  ['/api/env/set', 'POST'],
  ['/api/env/add', 'POST'],
  ['/api/env/del', 'POST'],
  ['/api/deploy', 'POST'],
  ['/api/cache/clear', 'POST'],
  ['/api/cache/animes', 'GET'],
  ['/api/logs/clear', 'POST'],
  ['/api/cookie/status', 'GET'],
  ['/api/cookie/save', 'POST'],
  ['/api/cookie/verify', 'POST'],
  ['/api/cookie/qr/generate', 'POST'],
  ['/api/cookie/qr/check', 'POST'],
  ['/api/ai/verify', 'POST'],
  ['/api/nipaplay/verify', 'POST'],
  ['/api/title-mapping/refresh', 'POST'],
  ['/api/auto-match-mapping/refresh', 'POST'],
];

test('worker 默认 TOKEN 下管理接口无 token 一律 401（默认 token 不是凭据）', async () => {
  for (const [path, method] of ADMIN_ONLY_PROBES) {
    const tokenless = await callWorker(`http://localhost${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}',
    });
    assert.strictEqual(tokenless.status, 401, `${path} 无 token 应被拦截`);
    assert.strictEqual(tokenless.json.errorCode, 401);
    assert.match(tokenless.json.errorMessage, /ADMIN_TOKEN/, `${path} 应提示需要 ADMIN_TOKEN`);
    assert.strictEqual(tokenless.json.message, undefined, `${path} 不应进入处理器（处理器会返回业务 message）`);

    // 显式携带公开的默认 token 同样不构成管理凭据
    const withDefaultToken = await callWorker(`http://localhost/87654321${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}',
    });
    assert.strictEqual(withDefaultToken.status, 401, `${path} 携带默认 token 仍应被拦截`);
  }
});

test('worker 配置 ADMIN_TOKEN 后管理接口放行，普通业务接口的免 token 兼容不受影响', async () => {
  const env = { ADMIN_TOKEN: 'admin-tok' };

  const clearCache = await callWorker('http://localhost/admin-tok/api/cache/clear', { method: 'POST', env });
  assert.strictEqual(clearCache.status, 200);
  assert.strictEqual(clearCache.json.success, true);

  const clearLogs = await callWorker('http://localhost/admin-tok/api/logs/clear', { method: 'POST', env });
  assert.strictEqual(clearLogs.status, 200);

  // 通过闸门后落到处理器自身的参数校验（400），证明已放行而不是被鉴权拦下
  const delEnv = await callWorker('http://localhost/admin-tok/api/env/del', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(delEnv.status, 400);
  assert.strictEqual(delEnv.json.message, '缺少环境变量名称');

  // 默认 TOKEN 下普通业务接口仍可无 token 访问
  const reqRecords = await callWorker('http://localhost/api/reqrecords');
  assert.strictEqual(reqRecords.status, 200);
  const logs = await callWorker('http://localhost/api/logs');
  assert.strictEqual(logs.status, 200, 'GET /api/logs 仍可非 admin 读取（内容脱敏）');
});

test('worker 自定义 TOKEN 下管理接口只接受 ADMIN_TOKEN', async () => {
  const env = { TOKEN: 'user-token-1', ADMIN_TOKEN: 'admin-tok' };

  const userToken = await callWorker('http://localhost/user-token-1/api/env/set', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(userToken.status, 401, '普通 token 不能访问管理接口');
  assert.match(userToken.json.errorMessage, /ADMIN_TOKEN/);

  const noToken = await callWorker('http://localhost/api/env/set', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(noToken.status, 401);

  const adminToken = await callWorker('http://localhost/admin-tok/api/env/set', {
    method: 'POST', env, headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.strictEqual(adminToken.status, 400, 'ADMIN_TOKEN 应通过闸门并落到处理器参数校验');
  assert.strictEqual(adminToken.json.message, '缺少环境变量名称');
});

test('worker env 接口拒绝含换行或等号等非法字符的环境变量名', async () => {
  const env = { TOKEN: '87654321', ADMIN_TOKEN: 'admin-tok' };
  const cases = [
    ['INJECTED\nHACKED=1', '换行注入'],
    ['A=B', '等号'],
    ['A B', '空格'],
    ['1ABC', '数字开头'],
    ['A-B', '连字符'],
  ];
  for (const [key, label] of cases) {
    const res = await callWorker('http://localhost/admin-tok/api/env/set', {
      method: 'POST', env, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, value: 'x' }),
    });
    assert.strictEqual(res.status, 400, `${label} 应被拒绝`);
    assert.match(res.json.message, /环境变量名称/, `${label} 应返回名称格式提示`);
  }

  const legal = await callWorker('http://localhost/admin-tok/api/env/set', {
    method: 'POST', env, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'MY_CUSTOM_KEY', value: 'x' }),
  });
  assert.notStrictEqual(legal.status, 400, '合法名称不应被名称校验拦截');
});

test('worker local-danmu 路径含非法 percent 编码时按资源不存在返回', async () => {
  // 路径解码失败不应抛 500，按未匹配的资源键返回未找到
  const env = { TOKEN: 'local-user-token', ADMIN_TOKEN: 'local-admin-token' };
  const res = await callWorker('http://localhost/local-user-token/api/local-danmu/%E0%A4%A', { env });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.json.success, false);
  assert.strictEqual(res.json.errorMessage, '资源不存在');
});

// ============================================================================
// 远程剧名映射表
// ============================================================================

async function resetRemoteTitleMappingState() {
  Globals.deployPlatform = 'node';
  Globals.init({});
  await ensureRemoteTitleMapping();
}

test.after(async () => {
  await resetRemoteTitleMappingState();
  Globals.deployPlatform = '';
});

test('远程映射表：URL、TXT 解析与北京时间刷新周期', () => {
  assert.strictEqual(
    normalizeMappingSourceUrl('https://github.com/alice/danmu-maps/blob/main/mappings.txt'),
    'https://raw.githubusercontent.com/alice/danmu-maps/main/mappings.txt',
  );
  assert.strictEqual(
    normalizeMappingSourceUrl('https://gist.github.com/alice/abc123def'),
    'https://gist.githubusercontent.com/alice/abc123def/raw',
  );
  assert.strictEqual(
    normalizeMappingSourceUrl('https://cdn.jsdelivr.net/gh/a/b@main/m.txt'),
    'https://cdn.jsdelivr.net/gh/a/b@main/m.txt',
  );
  assert.throws(() => normalizeMappingSourceUrl('file:///tmp/mappings.txt'), /HTTP\/HTTPS/);
  assert.throws(() => normalizeMappingSourceUrl('not-a-url'), /有效的 HTTP\/HTTPS/);

  const parsed = parseRemoteTitleMappings([
    '# 共享剧名映射表',
    '// 由用户维护',
    '唐朝诡事录->唐朝诡事录之西行',
    '"国色芳华" -> 锦绣芳华，',
    '永生－>永生动画',
    '庆余年 -> 庆余年(剧集版) # 备注',
    '无效行没有箭头',
  ].join('\n'));
  assert.strictEqual(parsed.size, 4);
  assert.strictEqual(parsed.get('唐朝诡事录'), '唐朝诡事录之西行');
  assert.strictEqual(parsed.get('国色芳华'), '锦绣芳华');
  assert.strictEqual(parsed.get('永生'), '永生动画');
  assert.strictEqual(parsed.get('庆余年'), '庆余年(剧集版)');
  assert.strictEqual(parseRemoteTitleMappings('A->B;C->D').size, 2);

  const cases = [
    ['2026-09-19T21:29:00.000Z', 60 * 1000],
    ['2026-09-19T21:30:00.000Z', 24 * 60 * 60 * 1000],
    ['2026-09-19T22:00:00.000Z', 23.5 * 60 * 60 * 1000],
    ['2026-09-20T00:00:00.000Z', 21.5 * 60 * 60 * 1000],
  ];
  for (const [now, expected] of cases) {
    assert.strictEqual(millisecondsUntilNextShanghaiRefresh(new Date(now)), expected);
  }
});

test('远程映射表：本机规则优先，禁用或切换地址后清理旧规则', async () => {
  const configuredUrl = 'https://maps.example.test/priority.txt';
  Globals.init({
    TITLE_MAPPING_TABLE: '本地剧A->本地映射A;本地剧B->本地映射B',
    TITLE_MAPPING_TABLE_URL: configuredUrl,
  });
  await withMockFetch(
    async () => new Response('本地剧A->远程覆盖A;远程剧X->远程映射X;远程剧Y->远程映射Y', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }),
    () => ensureRemoteTitleMapping(),
  );

  assert.strictEqual(Globals.resolveTitleMapping('本地剧A'), '本地映射A');
  assert.strictEqual(Globals.resolveTitleMapping('本地剧B'), '本地映射B');
  assert.strictEqual(Globals.resolveTitleMapping('远程剧X'), '远程映射X');
  assert.strictEqual(Globals.resolveTitleMapping('远程剧Y'), '远程映射Y');
  assert.strictEqual(Globals.envs.titleMappingTable.has('远程剧X'), false, '不应复制远端规则到本机表');

  Globals.envs.titleMappingTableUrl = '';
  await ensureRemoteTitleMapping();
  assert.strictEqual(Globals.resolveTitleMapping('远程剧X'), null);
  assert.strictEqual(Globals.resolveTitleMapping('本地剧A'), '本地映射A');
});

test('剧名映射：精确键优先，尾部年份作为兜底', () => {
  try {
    Globals.init({
      TITLE_MAPPING_TABLE: [
        '某剧(2020)->精确年份结果',
        '某剧->无年份结果',
        '变形金刚3：月黑之时->变形金刚3',
        '方括号剧->方括号结果'
      ].join(';')
    });

    assert.strictEqual(Globals.resolveTitleMapping('某剧(2020)'), '精确年份结果');
    assert.strictEqual(Globals.resolveTitleMapping('某剧(2019)'), '无年份结果');
    assert.strictEqual(Globals.resolveTitleMapping('某剧（2019）'), '无年份结果');
    assert.strictEqual(Globals.resolveTitleMapping('变形金刚3：月黑之时(2011)'), '变形金刚3');
    assert.strictEqual(Globals.resolveTitleMapping('方括号剧【2019】'), '方括号结果');
    assert.strictEqual(Globals.resolveTitleMapping('某剧 2020'), null);
  } finally {
    Globals.init({});
  }
});

test('远程映射表：Node 启动复用磁盘缓存且不发起网络请求', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-api-title-mapping-node-'));
  const originalCwd = process.cwd();
  const sourceUrl = 'https://maps.example.test/disk-cache.txt';
  try {
    process.chdir(cacheRoot);
    await fs.mkdir(path.join(cacheRoot, '.cache'), { recursive: true });
    await fs.writeFile(
      path.join(cacheRoot, '.cache', 'title-mapping-remote.json'),
      JSON.stringify({ url: sourceUrl, text: '缓存剧->缓存映射' }),
      'utf8',
    );

    Globals.deployPlatform = 'node';
    Globals.init({
      TITLE_MAPPING_TABLE: '本地剧->本地值',
      TITLE_MAPPING_TABLE_URL: sourceUrl,
    });
    let requests = 0;
    await withMockFetch(async () => {
      requests++;
      throw new Error('不应在有效磁盘缓存存在时联网');
    }, () => ensureRemoteTitleMapping());

    assert.strictEqual(requests, 0);
    assert.strictEqual(Globals.resolveTitleMapping('缓存剧'), '缓存映射');
    assert.strictEqual(Globals.resolveTitleMapping('本地剧'), '本地值');
  } finally {
    process.chdir(originalCwd);
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('远程映射表：Node 手动刷新下载、生效并写入磁盘缓存', async () => {
  const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-api-title-mapping-refresh-'));
  const originalCwd = process.cwd();
  const sourceUrl = 'https://maps.example.test/manual-refresh.txt';
  try {
    process.chdir(cacheRoot);
    Globals.deployPlatform = 'node';
    Globals.init({
      TITLE_MAPPING_TABLE: '本地剧->本地优先',
      TITLE_MAPPING_TABLE_URL: sourceUrl,
    });
    let requestedUrl = '';
    const result = await withMockFetch(async url => {
      requestedUrl = String(url);
      return new Response('本地剧->远程值\n下载剧->下载映射', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }, () => refreshRemoteTitleMappingNow());

    assert.deepStrictEqual(result, { success: true, count: 2, status: 200 });
    assert.strictEqual(requestedUrl, sourceUrl);
    assert.strictEqual(Globals.resolveTitleMapping('本地剧'), '本地优先');
    assert.strictEqual(Globals.resolveTitleMapping('下载剧'), '下载映射');
    const cache = JSON.parse(
      await fs.readFile(path.join(cacheRoot, '.cache', 'title-mapping-remote.json'), 'utf8'),
    );
    assert.strictEqual(cache.url, sourceUrl);
    assert.match(cache.text, /下载剧->下载映射/);
  } finally {
    process.chdir(originalCwd);
    await fs.rm(cacheRoot, { recursive: true, force: true });
  }
});

test('远程映射表：Serverless 冷启动同步下载一次并复用实例内存', async () => {
  const sourceUrl = 'https://maps.example.test/serverless.txt';
  Globals.deployPlatform = 'vercel';
  Globals.init({ TITLE_MAPPING_TABLE_URL: sourceUrl });
  let requests = 0;

  await withMockFetch(async () => {
    requests++;
    return new Response('冷启动剧->远程映射剧', { status: 200 });
  }, async () => {
    await Promise.all([ensureRemoteTitleMapping(), ensureRemoteTitleMapping()]);
    assert.strictEqual(requests, 1);
    assert.strictEqual(Globals.resolveTitleMapping('冷启动剧'), '远程映射剧');

    await ensureRemoteTitleMapping();
    assert.strictEqual(requests, 1, '已加载到实例内存后不应重复下载');
  });
});

test('远程映射表：手动搜索保持原始关键词，不应用标题映射', async () => {
  resetSearchState();
  const env = {
    TITLE_MAPPING_TABLE: '原始标题->映射标题',
    SOURCE_ORDER: 'douban',
  };
  Globals.init(env);
  const anime = createFavoriteAnime('原始标题', 1, 919001);
  Globals.searchCache = new Map();
  setSearchCache('原始标题', [favoriteSearchResult(anime)], new Map([[anime.animeId, anime]]));

  const response = await callWorker(
    `http://localhost/api/v2/search/anime?keyword=${encodeURIComponent('原始标题')}`,
    { env },
  );

  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.json.animes[0].animeId, anime.animeId);
  assert.strictEqual(Globals.searchCache.has('映射标题'), false);
});

test('远程映射表：刷新接口只接受 ADMIN_TOKEN，并返回更新结果', async () => {
  const env = {
    TOKEN: 'user-token-1',
    ADMIN_TOKEN: 'admin-tok',
    TITLE_MAPPING_TABLE_URL: 'https://maps.example.test/admin-refresh.txt',
  };

  const anonymous = await callWorker('http://localhost/api/title-mapping/refresh', { method: 'POST', env });
  assert.strictEqual(anonymous.status, 401);

  const userToken = await callWorker('http://localhost/user-token-1/api/title-mapping/refresh', {
    method: 'POST',
    env,
  });
  assert.strictEqual(userToken.status, 401);

  const admin = await withMockFetch(
    async () => new Response('原始剧->映射剧', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }),
    () => callWorker('http://localhost/admin-tok/api/title-mapping/refresh', { method: 'POST', env }),
  );
  assert.strictEqual(admin.status, 200);
  assert.strictEqual(admin.json.success, true);
  assert.strictEqual(admin.json.count, 1);
});

test('远程季集映射表：刷新接口保留路径、只接受 ADMIN_TOKEN，并返回更新结果', async () => {
  Globals.deployPlatform = 'vercel';
  const env = {
    TOKEN: 'user-token-1',
    ADMIN_TOKEN: 'admin-tok',
    AUTO_MATCH_MAPPING_TABLE_URL: 'https://maps.example.test/admin-season-refresh.txt',
  };

  try {
    const anonymous = await callWorker('http://localhost/api/auto-match-mapping/refresh', { method: 'POST', env });
    assert.strictEqual(anonymous.status, 401);

    const userToken = await callWorker('http://localhost/user-token-1/api/auto-match-mapping/refresh', {
      method: 'POST',
      env,
    });
    assert.strictEqual(userToken.status, 401);

    const admin = await withMockFetch(
      async () => new Response([
        '永生 S05E02->永生 S01E58',
        '一念永恒 S01E53->一念永恒 S02E01',
      ].join('\n'), {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
      () => callWorker('http://localhost/admin-tok/api/auto-match-mapping/refresh', { method: 'POST', env }),
    );
    assert.strictEqual(admin.status, 200);
    assert.strictEqual(admin.json.success, true);
    assert.strictEqual(admin.json.count, 2);

    const unconfigured = await callWorker('http://localhost/admin-tok/api/auto-match-mapping/refresh', {
      method: 'POST',
      env: { ADMIN_TOKEN: 'admin-tok' },
    });
    assert.strictEqual(unconfigured.status, 400);
    assert.match(unconfigured.json.errorMessage, /未配置 AUTO_MATCH_MAPPING_TABLE_URL/);
  } finally {
    resetRemoteAutoMatchMappingForTests();
  }
});

test('限流拦截在详情中留下 skip 步骤与原因', async () => {
  Globals.init({ TOKEN: '87654321', RATE_LIMIT_MAX_REQUESTS: '1', COMMENT_CACHE_MINUTES: '0' });
  const env = { TOKEN: '87654321', RATE_LIMIT_MAX_REQUESTS: '1', COMMENT_CACHE_MINUTES: '0' };
  const ip = '1.2.3.4';
  const request = () => new Request('http://localhost/87654321/api/v2/comment/10001', {
    headers: { authorization: '87654321' },
  });

  await handleRequestWithTrace(request(), env, 'node', ip);
  const limited = await handleRequestWithTrace(request(), env, 'node', ip);
  assert.equal(limited.status, 429);

  const step = getTraceRecords().at(-1).steps.find(item => item.name === '弹幕·限流拦截');
  assert.ok(step, '缺少限流拦截步骤');
  assert.equal(step.status, 'skip');
  assert.match(step.reason, /超过限流阈值（1 分钟内 1\/1 次）/);
  assert.equal(step.inputs.限制次数, 1);
});

test('请求记录回填响应状态码', async () => {
  Globals.init({ TOKEN: '87654321', ADMIN_TOKEN: 'admin-tok', SOURCE_ORDER: 'local' });
  const env = { TOKEN: '87654321', ADMIN_TOKEN: 'admin-tok', SOURCE_ORDER: 'local' };
  Globals.reqRecords = [];
  await handleRequestWithTrace(
    new Request('http://localhost/87654321/api/v2/favorite/remove', {
      method: 'POST',
      headers: { authorization: 'admin-tok', 'content-type': 'application/json' },
      body: '{}',
    }),
    env, 'node', '1.1.1.1',
  );
  assert.equal(Globals.reqRecords.at(-1).statusCode, 400);
});

test('Cloudflare returns the response while waitUntil owns AI verification', async t => {
  const task = Promise.withResolvers();
  const background = [];
  t.mock.method(AIClient.prototype, 'verify', () => task.promise);
  t.after(() => task.resolve({ ok: false }));

  const response = await worker.fetch(new Request('http://localhost/'), {
    AI_BASE_URL: 'https://ai-waituntil.example/v1',
    AI_API_KEY: 'waituntil-fixture',
    AI_MODEL: 'waituntil-fixture',
    LOG_LEVEL: 'error',
    USE_BANGUMI_DATA: 'false',
  }, { waitUntil: promise => background.push(promise) });

  assert.equal(response.status, 200);
  assert.ok(background.length >= 1);
  task.resolve({ ok: true });
  await Promise.all(background);
});

function verifyAiProvider(aiProvider, savedProvider = 'jev') {
  return callWorker('http://localhost/admin-tok/api/ai/verify', {
    method: 'POST',
    env: { ADMIN_TOKEN: 'admin-tok', AI_PROVIDER: savedProvider, USE_BANGUMI_DATA: 'false' },
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      aiProvider, aiBaseUrl: 'https://proxy.example/v1', aiModel: 'group/decision', aiApiKey: 'fixture/credential',
    }),
  });
}

test('POST /api/ai/verify 未读到协议时沿用已保存配置，显式选择 OpenAI 时覆盖', async () => {
  const calls = [];
  await withMockFetch(async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url: String(url), body });
    return Response.json(body.messages
      ? { choices: [{ message: { content: 'OK' } }] }
      : { answers: { match: { type: 'choice', choice: 'ok' } } });
  }, async () => {
    for (const saved of ['jev', 'systemone', 'gemini-decision']) {
      const gemini = saved === 'gemini-decision';
      for (const value of [undefined, null, '', '  ']) {
        assert.equal((await verifyAiProvider(value, saved)).json.ok, true);
        const { url, body } = calls.at(-1);
        assert.equal(url, gemini ? 'https://proxy.example/v1/decisions' : 'https://proxy.example/v1/systemone');
        assert.equal(body[gemini ? 'input' : 'state'], 'OK');
        assert.equal(body.model, 'group/decision');
      }
      assert.equal((await verifyAiProvider(' OpenAI ', saved)).json.ok, true);
      assert.equal(calls.at(-1).url, 'https://proxy.example/v1/chat/completions');
      assert.ok(calls.at(-1).body.messages);
    }
    assert.equal(calls.length, 15);
  });
});

test('POST /api/ai/verify 归一化协议并返回脱敏的决策接口错误', async () => {
  const calls = [];
  let reply;
  await withMockFetch(async (url, options) => {
    calls.push({ url: String(url), model: JSON.parse(options.body).model });
    return reply;
  }, async () => {
    const unknown = await verifyAiProvider('unsupported');
    assert.equal(unknown.json.ok, false);
    assert.match(unknown.json.message, /AI_PROVIDER.*openai.*systemone.*gemini-decision/);
    assert.equal(calls.length, 0);

    for (const [status, data, expected] of [
      [400, { error: { message: 'Unknown model' } }, 'Unknown model'],
      [401, { error: 'Invalid key fixture/credential Bearer hidden-value' }, 'Invalid key'],
      [403, { message: 'Denied\nX-Goog-Api-Key: hidden-value' }, 'Denied'],
      [404, 'Path missing https://user:hidden-value@proxy.example/', 'Path missing'],
      [422, { detail: [{ msg: 'Invalid input', input: 'hidden-value' }] }, 'Invalid input'],
      [429, { detail: 'Quota exceeded fixture%2Fcredential ' + 'x'.repeat(500) }, 'Quota exceeded'],
      [200, { error: { message: 'Invalid option' } }, 'Invalid option'],
      [503, 'hidden-value', 'HTTP 503'],
    ]) {
      reply = typeof data === 'string' ? new Response(data, { status }) : Response.json(data, { status });
      const { json } = await verifyAiProvider(' GeMiNi-DeCiSiOn ');
      assert.equal(json.ok, false);
      assert.ok(json.message.includes(`HTTP ${status}`));
      assert.ok(json.message.includes(expected));
      assert.ok(json.message.length < 320);
      assert.doesNotMatch(json.message, /credential|hidden-value|[\r\n]/);
      assert.deepEqual(calls.at(-1), { url: 'https://proxy.example/v1/decisions', model: 'group/decision' });
    }
    assert.equal(calls.length, 8);
  });
});
