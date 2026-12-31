import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { handleRequestWithTrace } from '../../worker.js';
import {
  addAnime,
  buildFormatCacheKey,
  getCommentCacheEntry,
  getFormattedCommentCache,
  setCommentCache,
  upgradeCommentCache,
} from '../../utils/cache-util.js';
import {
  clearPendingDanAnyUpgrades,
  canFitDanAnyFullTask,
  captureDanAnyDirectCalls,
  convertDanAny,
  danAnyFormatCatalog,
  getDanAnyDualTrackSession,
  getHostResourceProfile,
  importSourceDanAny,
  resolveEffectiveDanAnyMode,
  runWithDanAnyDualTrack,
  runWithDanAnyMode,
  replayDirectDanAnyCalls,
  scheduleDanAnyBackgroundTask,
  selectDanAnyBackend,
  setDanAnyBackendForTest,
  setHostResourceProfileForTest,
  setMemoryUsageForTest,
  shouldAllowBackgroundFullUpgrade,
  waitForPendingDanAnyUpgrades,
} from '../../utils/dan-any.js';
import { resolveCommentCacheKey } from '../../apis/dandan-api.js';
import MaiduiduiSource from '../../sources/maiduidui.js';
import OtherSource from '../../sources/other.js';
import TencentSource from '../../sources/tencent.js';
import BilibiliSource from '../../sources/bilibili.js';
import { MockRequest, resetSearchState, urlPrefix } from '../helpers/context.js';

function encodeVarint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}

function encodeBiliSegItem({ id = 0, progress, mode, color = 16777215, content }) {
  const contentBytes = new TextEncoder().encode(content);
  const elem = [
    ...(id ? [...encodeVarint((1 << 3) | 0), ...encodeVarint(id)] : []),
    ...encodeVarint((2 << 3) | 0), ...encodeVarint(progress),
    ...encodeVarint((3 << 3) | 0), ...encodeVarint(mode),
    ...encodeVarint((5 << 3) | 0), ...encodeVarint(color),
    ...encodeVarint((7 << 3) | 2), ...encodeVarint(contentBytes.length), ...contentBytes,
  ];
  return [...encodeVarint((1 << 3) | 2), ...encodeVarint(elem.length), ...elem];
}

test('Lite 与 Full 双引擎覆盖全部 34 个可导出格式及 jcy/dongmanguo 格式', async () => {
  const sample = {
    comments: [
      { cid: 101, p: '1.5,1,16777215,uid-a', m: '普通弹幕', color_v2: '16777215,255' },
      { cid: 102, p: '12.25,4,255,uid-b', m: '底部弹幕' },
      { cid: 103, p: '90.5,5,16711680,uid-c', m: '顶部弹幕' },
    ],
  };

  for (const format of ['xml', 'ass', 'generic.ass', 'jcy.json', 'dongmanguo.json', ...danAnyFormatCatalog.map(i => i.format)]) {
    const lite = await convertDanAny(sample, format, {}, { mode: 'lite' });
    const full = await convertDanAny(sample, format, {}, { mode: 'full' });
    assert.notEqual(lite, null, `lite ${format} 不应为 null`);
    assert.notEqual(full, null, `full ${format} 不应为 null`);
    assert.equal(lite.type, full.type, format);
  }
});

test('ASS_TOP_AREA 与 ASS_BOTTOM_IGNORE_RESERVE 在 Lite 和 Full 一致生效', async () => {
  const comments = Array.from({ length: 22 }, (_, index) => ({
    cid: index + 1, p: '1,5,16777215,u', m: `顶部${index}`,
  }));
  comments.push({ cid: 99, p: '1,4,16777215,u', m: '底部' });
  for (const mode of ['lite', 'full']) {
    const baseline = await convertDanAny({ comments }, 'ass', {}, { mode });
    const custom = await convertDanAny({ comments }, 'ass', {
      assTopArea: '20',
      assBottomIgnoreReserve: true,
    }, { mode });
    const topLines = text => text.data.split('\n').filter(line => line.startsWith('Dialogue:') && line.includes('顶部'));
    const bottomPos = text => text.data.split('\n').find(line => line.startsWith('Dialogue:') && line.includes('底部'))
      .match(/\\an2\\pos\([^)]*\)/)[0];
    assert.ok(topLines(custom).length < topLines(baseline).length, `${mode} 顶部行数应受 top_area 限制`);
    assert.equal(bottomPos(baseline), '\\an2\\pos(960,1020)');
    assert.equal(bottomPos(custom), '\\an2\\pos(960,1080)');
    assert.equal((await convertDanAny({ comments }, 'ass', { assTopArea: '0' }, { mode })).data, baseline.data);
    assert.equal((await convertDanAny({ comments }, 'ass', { assTopArea: '101', assBottomIgnoreReserve: 'maybe' }, { mode })).data, baseline.data);
  }
  assert.notEqual(
    buildFormatCacheKey('ass', { assTopArea: '20' }),
    buildFormatCacheKey('ass', { assTopArea: '0' })
  );
  assert.notEqual(
    buildFormatCacheKey('ass', { assBottomIgnoreReserve: true }),
    buildFormatCacheKey('ass', { assBottomIgnoreReserve: false })
  );
});

test('Lite 与 Full 导出对不支持 embed_mode 的格式忽略元数据模式', async () => {
  const sample = {
    comments: [
      { cid: 101, p: '1.5,1,16777215,uid-a', m: '普通弹幕', color_v2: '16777215,255' },
    ],
  };
  const formats = ['danuni.v2.json', 'danuni.binpb', 'danuni.v3.bundle', 'generic.delimited'];
  for (const mode of ['lite', 'full']) {
    for (const embed of ['embed', 'lossy', 'none']) {
      for (const format of formats) {
        const converted = await convertDanAny(sample, format, { danAnyExportEmbed: embed }, { mode });
        assert.notEqual(converted, null, `${mode} ${format} ${embed} 不应返回 null`);
      }
    }
  }
});

test('importSourceDanAny Lite 模式支持对象直通、adDurationMs 偏移、点赞、渐变与 bili-pb 高级弹幕', async () => {
  const renrenPayload = [
    { p: '3.0,1,25,16777215,0,0,u1,c1', d: '广告期间弹幕' },
    { p: '12.5,5,25,16711680,0,0,u2,c2', d: '正文弹幕' },
  ];
  const renrenLite = await importSourceDanAny('dan_any.adapter.renren-json', renrenPayload, {
    mode: 'lite',
    platformTag: 'renren',
    adDurationMs: 5000,
    extractLikes: true,
  });
  assert.equal(renrenLite.length, 1);
  assert.equal(renrenLite[0].p, '7.50,1,16711680,[renren]');
  assert.equal(renrenLite[0].m, '正文弹幕');

  const hanjutvPayload = [
    { did: 1001, t: 2500, con: '韩小圈', fs: 5, sc: 16711680, ec: 255, tp: 2, lc: 88 },
  ];
  const hanjutvLite = await importSourceDanAny('dan_any.adapter.hanjutv-json', hanjutvPayload, {
    mode: 'lite',
    sourceLabel: '韩小圈',
    extractLikes: true,
    preserveGradient: true,
  });
  assert.equal(hanjutvLite.length, 1);
  assert.equal(hanjutvLite[0].p, '2.50,5,16711680,[韩小圈]');
  assert.equal(hanjutvLite[0].like, 88);
  assert.equal(hanjutvLite[0].color_v2, '16711680,255');

  const pbBytes = new Uint8Array([
    ...encodeBiliSegItem({ progress: 2500, mode: 1, content: '普通滚动' }),
    ...encodeBiliSegItem({ progress: 8000, mode: 7, content: '{"role":"年轻韩立"}' }),
  ]);
  for (const backend of ['js', 'wasm']) {
    setDanAnyBackendForTest(backend);
    try {
      const parsed = await importSourceDanAny('dan_any.adapter.bili-pb', pbBytes, {
        mode: 'lite',
        rawRecordMapper: ({ positionMs, mode, text }) => ({ progress: positionMs, mode, content: text }),
      });
      assert.deepEqual(parsed, [
        { progress: 2500, mode: 1, content: '普通滚动' },
        { progress: 8000, mode: 1, content: '{"role":"年轻韩立"}' },
      ]);
    } finally {
      setDanAnyBackendForTest('auto');
    }
  }
});

test('并行来源分别捕获自己的 dan-any directCalls', async () => {
  const firstPayload = [{ d: '来源 A', p: '1,1,16777215,0,0,0,u1,c1' }];
  const secondPayload = [{ d: '来源 B', p: '2,1,16777215,0,0,0,u2,c2' }];
  const { result } = await runWithDanAnyDualTrack(() => Promise.all([
    captureDanAnyDirectCalls(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      await importSourceDanAny('dan_any.adapter.renren-json', firstPayload);
    }),
    captureDanAnyDirectCalls(async () => {
      await importSourceDanAny('dan_any.adapter.renren-json', secondPayload);
    }),
  ]));

  assert.equal(result[0].directCalls.length, 1);
  assert.equal(result[0].directCalls[0].input, firstPayload);
  assert.equal(result[1].directCalls.length, 1);
  assert.equal(result[1].directCalls[0].input, secondPayload);

  const duplicatedLiteItem = result[0].directCalls[0].liteResult[0];
  const replayed = await replayDirectDanAnyCalls(
    [duplicatedLiteItem, duplicatedLiteItem],
    result[0].directCalls,
  );
  assert.equal(replayed.length, 1, '同一解析 slot 重复出现在 raw 中时只替换一次');
  const expectedFull = await importSourceDanAny(
    result[0].directCalls[0].adapterId,
    result[0].directCalls[0].input,
    result[0].directCalls[0].options,
  );
  assert.deepEqual(replayed, expectedFull, '重复 slot 应输出 Full 结果，而非遗留 Lite 条目');
});

test('非升级 Lite 会话不捕获 directCalls 或保留 fullBuilder', async () => {
  let session;
  await runWithDanAnyMode('lite', async () => {
    session = getDanAnyDualTrackSession();
    await importSourceDanAny('dan_any.adapter.renren-json', [{ d: '仅 Lite', p: '1,1,16777215,0,0,0,u1,c1' }]);
  });
  assert.equal(session.upgradable, false);
  assert.equal(session.directCalls.length, 0);
  assert.equal(session.fullBuilder, null);
});

test('Full 升级按堆上限与剩余堆预算估算，阻止大批量 OOM 风险', async context => {
  setHostResourceProfileForTest({ tier: 'balanced', memoryLimitMB: 256, heapLimitMB: 256, cpuCount: 2, runtime: 'node' });
  setMemoryUsageForTest(() => ({ heapUsed: 20 * 1024 * 1024, rss: 40 * 1024 * 1024 }));
  context.after(() => {
    setHostResourceProfileForTest(null);
    setMemoryUsageForTest(null);
  });

  assert.equal(canFitDanAnyFullTask(20000), true);
  assert.equal(canFitDanAnyFullTask(100000), false);
  setHostResourceProfileForTest({ tier: 'balanced', memoryLimitMB: 256, heapLimitMB: 4096, cpuCount: 2, runtime: 'node' });
  setMemoryUsageForTest(() => ({ heapUsed: 20 * 1024 * 1024, rss: 100 * 1024 * 1024 }));
  assert.equal(canFitDanAnyFullTask(20000), false, 'cgroup cap must constrain a larger V8 heap');
  setMemoryUsageForTest(() => ({ heapUsed: 20 * 1024 * 1024, rss: 40 * 1024 * 1024 }));
  setHostResourceProfileForTest({ tier: 'balanced', memoryLimitMB: 256, heapLimitMB: 256, cpuCount: 2, runtime: 'node' });
  await assert.rejects(
    runWithDanAnyMode('full', () => importSourceDanAny('dan_any.adapter.renren-json', Array(100000).fill({ d: 'x' }))),
    /available heap budget/,
  );
  await assert.rejects(
    convertDanAny({ count: 100000, comments: Array(100000).fill({ m: 'x' }) }, 'danuni.v2.json', {}, { mode: 'full' }),
    /available heap budget/,
  );

  let fullTaskRan = false;
  scheduleDanAnyBackgroundTask('heap-budget:reject', async () => { fullTaskRan = true; }, {
    estimatedCommentCount: 100000,
  });
  await waitForPendingDanAnyUpgrades();
  assert.equal(fullTaskRan, false);
});

test('Full 导入预算闸门覆盖常见源包装对象与嵌套序列化 payload', async context => {
  setHostResourceProfileForTest({ tier: 'low', heapLimitMB: 64, memoryLimitMB: 128, cpuCount: 1, runtime: 'node' });
  setMemoryUsageForTest(() => ({ heapUsed: 60 * 1024 * 1024, rss: 100 * 1024 * 1024 }));
  context.after(() => {
    setHostResourceProfileForTest(null);
    setMemoryUsageForTest(null);
  });

  assert.equal(canFitDanAnyFullTask(100), false);
  const comments = Array.from({ length: 100 }, (_, index) => ({ time_offset: index, content: 'x' }));
  const payloads = [
    ['comments', { comments }],
    ['barrage_list', { barrage_list: comments }],
    ['data.items', { status: 0, data: { items: comments } }],
    ['body.result', { code: 200, body: { result: comments } }],
    ['info.comments', { info: { comments } }],
    ['data.danmu', { data: { danmu: comments, totalCount: comments.length } }],
    ['danmakuList', { danmakuList: comments }],
    ['data.list', { data: { list: comments } }],
    ['old/new barrage arrays', { old_barrages: [], new_barrages: comments }],
    ['nested JSON result', { data: { result: JSON.stringify({ data: { result: comments } }) } }],
  ];
  for (const [name, payload] of payloads) {
    await assert.rejects(
      importSourceDanAny('dan_any.adapter.tencent-json', payload, { mode: 'full' }),
      /available heap budget/,
      name,
    );
  }
  await assert.rejects(
    importSourceDanAny('dan_any.adapter.tencent-json', { opaque_payload: comments }, {
      mode: 'full',
      estimatedCommentCount: comments.length,
    }),
    /available heap budget/,
    '显式 estimatedCommentCount 应优先参与预算判定',
  );
});

test('双线全链路（JSON 源）：先轻量解析输出并写 lite 缓存，后台全量计算完成后自动切换缓存数据且不重复抓取', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  let fetchCount = 0;
  context.mock.method(MaiduiduiSource.prototype, 'getEpisodeDanmu', async () => {
    fetchCount += 1;
    return [
      { uuid: 'm1', times: 6.5, color: '#00ff00', colorList: ['#00ff00', '#0000ff'], barrageUuid: 1, content: '埋堆堆双线测试', likeNum: 4 },
    ];
  });

  const episodeUrl = 'https://www.mddcloud.com.cn/detail/dual-track-1';
  addAnime({
    animeId: 6010001,
    bangumiId: 'dual-mdd',
    animeTitle: '双线测试剧',
    source: 'maiduidui',
    links: [{ title: '【maiduidui】 第1集', url: episodeUrl }],
  });
  const episodeId = Globals.animes.find(a => a.animeId === 6010001).links[0].id;
  const env = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    CONVERT_COLOR: 'default',
    LOCAL_CACHE_ENABLED: 'false',
    DAN_ANY_MODE: 'auto',
  };

  const waitedPromises = [];
  const lifecycleContext = {
    waitUntil(p) {
      waitedPromises.push(p);
    },
  };

  const firstRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment/${episodeId}?format=json`),
    env,
    'cloudflare',
    'dual-ip',
    lifecycleContext,
  );
  const firstBody = await firstRes.json();

  assert.equal(fetchCount, 1);
  assert.equal(firstBody.comments.length, 1);
  assert.equal(firstBody.comments[0].m, '埋堆堆双线测试');
  assert.equal(firstBody.comments[0].p, '6.50,1,65280,[maiduidui]');

  const cacheKey = resolveCommentCacheKey(episodeUrl, Globals.envs?.danmuOffset);
  const liteEntry = getCommentCacheEntry(cacheKey);
  assert.equal(liteEntry?.tier, 'lite');
  assert.ok(waitedPromises.length >= 1, 'Cloudflare waitUntil 应收到后台全量升级任务');

  await Promise.allSettled(waitedPromises);
  await waitForPendingDanAnyUpgrades();

  assert.equal(fetchCount, 1, '后台全量计算必须复用原始数据，不能重复抓取上游');
  const fullEntry = getCommentCacheEntry(cacheKey);
  assert.equal(fullEntry?.tier, 'full');
  assert.equal(fullEntry.comments[0].p, '6.00,1,65280,[maiduidui]');

  const secondRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment/${episodeId}?format=json`),
    env,
    'cloudflare',
    'dual-ip',
  );
  const secondBody = await secondRes.json();
  assert.equal(fetchCount, 1);
  assert.equal(secondBody.comments[0].p, '6.00,1,65280,[maiduidui]');
});

test('双线全链路（二进制 bili-pb 源 + 链接偏移）：前台轻量输出，后台复用原始字节全量升级并保留偏移', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  const pbBytes = new Uint8Array([
    ...encodeBiliSegItem({ progress: 5000, mode: 1, color: 16711680, content: 'B站二进制双线' }),
  ]);
  let segFetchCount = 0;
  context.mock.method(BilibiliSource.prototype, 'getEpisodeDanmu', async () => {
    segFetchCount += 1;
    return importSourceDanAny('dan_any.adapter.bili-pb', pbBytes, {
      extractLikes: true,
      preserveGradient: true,
      rawRecordMapper: ({ record, positionMs, mode, color, text, like, colorV2 }) => ({
        id: record.id,
        progress: positionMs,
        mode,
        color,
        content: text,
        like_num: like ?? 0,
        ...(colorV2 ? { color_v2: colorV2 } : {}),
      }),
    });
  });

  const videoUrl = 'https://www.bilibili.com/video/BV1dualtrack01@10';
  const env = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    CONVERT_COLOR: 'default',
    LOCAL_CACHE_ENABLED: 'false',
    DAN_ANY_MODE: 'auto',
  };

  const firstRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env,
    'node',
    'bili-dual-ip',
  );
  const firstBody = await firstRes.json();
  assert.equal(segFetchCount, 1);
  assert.equal(firstBody.comments.length, 1);
  assert.equal(firstBody.comments[0].m, 'B站二进制双线');
  assert.match(firstBody.comments[0].p, /^15\.00,1,16711680,/);

  const cacheKey = resolveCommentCacheKey(videoUrl);
  assert.equal(getCommentCacheEntry(cacheKey)?.tier, 'lite');

  await waitForPendingDanAnyUpgrades();

  assert.equal(segFetchCount, 1);
  const upgraded = getCommentCacheEntry(cacheKey);
  assert.equal(upgraded?.tier, 'full');
  assert.equal(upgraded.comments.length, 1);
  assert.match(upgraded.comments[0].p, /^15\.00,1,16711680,/);
});

test('双线格式导出：首次 XML 走轻量极速输出，后台同步升级评论缓存与全量 XML 缓存，跨格式 ASS 同样双线升级', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  let fetchCount = 0;
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    fetchCount += 1;
    return [
      { id: '1001', time_offset: '2500', content: '腾讯双线格式测试', up_count: '12', content_style: '{"color":"ff0000"}' },
    ];
  });

  const videoUrl = 'https://v.qq.com/x/cover/dualformat/ep1.html';
  const env = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    CONVERT_COLOR: 'default',
    LOCAL_CACHE_ENABLED: 'false',
    DAN_ANY_MODE: 'auto',
  };

  const firstXmlRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=xml`),
    env,
    'node',
    'fmt-dual-ip',
  );
  const firstXml = await firstXmlRes.text();
  assert.equal(fetchCount, 1);
  assert.match(firstXml, /<d p="2\.50000,1,25,16711680,.*">腾讯双线格式测试.*♡12<\/d>/);

  const cacheKey = resolveCommentCacheKey(videoUrl);
  assert.equal(getCommentCacheEntry(cacheKey)?.tier, 'lite');
  assert.equal(getFormattedCommentCache(cacheKey, 'xml')?.tier, 'lite');

  await waitForPendingDanAnyUpgrades();

  assert.equal(fetchCount, 1);
  assert.equal(getCommentCacheEntry(cacheKey)?.tier, 'full');
  assert.equal(getFormattedCommentCache(cacheKey, 'xml')?.tier, 'full');

  const secondXmlRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=xml`),
    env,
    'node',
    'fmt-dual-ip',
  );
  assert.match(await secondXmlRes.text(), /腾讯双线格式测试/);
  assert.equal(fetchCount, 1);

  const assRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=ass`),
    env,
    'node',
    'fmt-dual-ip',
  );
  const assText = await assRes.text();
  assert.match(assText, /\[Script Info\]/);
  assert.match(assText, /腾讯双线格式测试/);

  const assKey = buildFormatCacheKey('ass', Globals.envs);
  assert.equal(getFormattedCommentCache(cacheKey, assKey)?.tier, 'lite');

  await waitForPendingDanAnyUpgrades();
  assert.equal(getFormattedCommentCache(cacheKey, assKey)?.tier, 'full');
  assert.equal(fetchCount, 1);
});

test('缓存并发安全：generation 变更或缓存清空时后台旧结果不得回写，同 key 后台任务去重', async () => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  Globals.init({ LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: '5', COMMENT_CACHE_MIN_COUNT: '0' });

  const key = 'https://example.test/race-video';
  const gen1 = setCommentCache(key, [{ p: '1.00,1,16777215', m: 'lite-v1' }], { tier: 'lite' });
  const gen2 = setCommentCache(key, [{ p: '2.00,1,16777215', m: 'fresh-v2' }], { tier: 'full' });
  assert.notEqual(gen1, gen2);

  const staleResult = upgradeCommentCache(key, [{ p: '1.00,1,16777215', m: 'stale-full' }], { expectedGeneration: gen1 });
  assert.equal(staleResult, null);
  assert.equal(getCommentCacheEntry(key)?.comments[0].m, 'fresh-v2');

  Globals.commentCache.delete(key);
  const deletedResult = upgradeCommentCache(key, [{ p: '2.00,1,16777215', m: 'resurrected' }], { expectedGeneration: gen2 });
  assert.equal(deletedResult, null);
  assert.equal(getCommentCacheEntry(key), null);

  let runs = 0;
  const p1 = scheduleDanAnyBackgroundTask('dedupe:test-key', async () => { runs += 1; });
  const p2 = scheduleDanAnyBackgroundTask('dedupe:test-key', async () => { runs += 1; });
  assert.equal(p1, p2);
  await waitForPendingDanAnyUpgrades();
  assert.equal(runs, 1);
});

test('selectDanAnyBackend 依据 benchmark 按引擎、操作类型、载体与宿主能力选择最优后端', () => {
  setHostResourceProfileForTest({ tier: 'high', memoryLimitMB: 8192, heapLimitMB: 8192, cpuCount: 8, runtime: 'node' });
  setDanAnyBackendForTest('auto');
  try {
    // Full 引擎：仅 wasm-gc 选 wasm；线性 wasm / 无 wasm 选 js
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', adapterId: 'dan_any.adapter.tencent-json', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'export', adapterId: 'dan_any.adapter.bili-xml', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', adapterId: 'dan_any.adapter.tencent-json', capability: 'wasm-linear' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-linear' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'none' }), 'js');

    // Lite import：JSON 对象直通、JSON 字节、XML 始终选 js；二进制 PB/SQLite 在支持 wasm（GC/线性）时选 wasm
    for (const cap of ['wasm-gc', 'wasm-linear', 'none']) {
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.tencent-json', isObjectInput: true, capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.tencent-json', isObjectInput: false, capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.ddplay-json', isObjectInput: false, capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-xml', isObjectInput: false, capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.iqiyi-xml', isObjectInput: false, capability: cap }), 'js');
    }
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'wasm-linear' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.iqiyi-pb', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'none' }), 'js');

    // Lite export：XML/JSON/分隔文本始终选 js；generic-ass 与二进制 PB 在支持 wasm 时选 wasm
    for (const cap of ['wasm-gc', 'wasm-linear', 'none']) {
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.bili-xml', capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.ddplay-json', capability: cap }), 'js');
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-delimited', capability: cap }), 'js');
    }
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-linear' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'none' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.bili-pb', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.danuni-v3-bundle', capability: 'wasm-linear' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.bili-pb', capability: 'none' }), 'js');

    // Lite transcode：WASM-GC 明确更快；线性 WASM 含冷启动后不足 5% 收益，保留 JS
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'transcode', capability: 'wasm-gc' }), 'wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'transcode', capability: 'wasm-linear' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'transcode', capability: 'none' }), 'js');

    // Lite process：本机基准 JS 21.4ms 优于 WASM-GC 49.9ms，任何能力均走 JS
    for (const cap of ['wasm-gc', 'wasm-linear', 'none']) {
      assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'process', capability: cap }), 'js');
    }

    // 选中 WASM 时验证资源：内存水位或低配设备回退 JS
    setMemoryUsageForTest(() => ({ rss: 7 * 1024 * 1024 * 1024 }));
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-gc' }), 'js');
    setMemoryUsageForTest(null);
    setHostResourceProfileForTest({ tier: 'constrained', memoryLimitMB: 1024, heapLimitMB: 1024, cpuCount: 1, runtime: 'node' });
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'wasm-gc' }), 'js');
    setHostResourceProfileForTest({ tier: 'high', memoryLimitMB: 8192, heapLimitMB: 8192, cpuCount: 8, runtime: 'node' });

    // 显式强制后端覆盖自动选择
    setDanAnyBackendForTest('js');
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc' }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-gc' }), 'js');
    setDanAnyBackendForTest('wasm');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.bili-xml', capability: 'none' }), 'wasm');
  } finally {
    setDanAnyBackendForTest('auto');
    setHostResourceProfileForTest(null);
  }
});

test('DAN_ANY_MODE 未设置时默认 Lite，高配宿主也不自动升级，显式配置仍生效', () => {
  const high = { tier: 'high', memoryLimitMB: 8192, heapLimitMB: 8192, cpuCount: 8, runtime: 'node' };
  try {
    Globals.init({});
    assert.equal(Globals.envs.danAnyMode, 'lite');
    assert.equal(resolveEffectiveDanAnyMode(undefined, high), 'lite');
    for (const [mode, expected] of [['auto', 'dual'], ['full', 'full'], ['dual', 'dual'], ['lite', 'lite']]) {
      Globals.init({ DAN_ANY_MODE: mode });
      assert.equal(Globals.envs.danAnyMode, mode);
      assert.equal(resolveEffectiveDanAnyMode(undefined, high), expected);
    }
    Globals.init({ DAN_ANY_MODE: '' });
    assert.equal(Globals.envs.danAnyMode, 'lite');
  } finally {
    resetSearchState();
  }
});

test('前端开放配置项 DAN_ANY_MODE / DAN_ANY_BACKEND / DAN_ANY_NATIVE_DOWNGRADE / DAN_ANY_EXPORT_EMBED / COMMENT_CACHE_PERSIST 正确生效', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  // 1. DAN_ANY_BACKEND=js 生效并覆盖自动选择
  Globals.init({ LOG_LEVEL: 'error', DAN_ANY_BACKEND: 'js' });
  assert.equal(Globals.envs.danAnyBackend, 'js');
  assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc' }), 'js');

  // 2. 非法枚举回退默认值
  Globals.init({
    LOG_LEVEL: 'error',
    DAN_ANY_MODE: 'invalid',
    DAN_ANY_BACKEND: 'invalid',
    DAN_ANY_NATIVE_DOWNGRADE: 'invalid',
    DAN_ANY_EXPORT_EMBED: 'invalid',
  });
  assert.equal(Globals.envs.danAnyMode, 'lite');
  assert.equal(Globals.envs.danAnyBackend, 'auto');
  assert.equal(Globals.envs.danAnyNativeDowngrade, 'raw_text');
  assert.equal(Globals.envs.danAnyExportEmbed, 'default');
  assert.equal(Globals.envs.commentCachePersist, true);

  // 3. DAN_ANY_NATIVE_DOWNGRADE=drop 与 raw_text 区别生效
  const pbBytes = new Uint8Array([
    ...encodeBiliSegItem({ progress: 2500, mode: 1, content: '普通滚动' }),
    ...encodeBiliSegItem({ progress: 6500, mode: 7, content: JSON.stringify(['0.05', '0.1', '1-1', '4.07', '降级正文', 0, 0, '0.05', '0.1', 0, 0, 1, '宋体', 0]) }),
    ...encodeBiliSegItem({ progress: 8000, mode: 7, content: '{"role":"不可解析JSON"}' }),
  ]);
  Globals.init({ LOG_LEVEL: 'error', DAN_ANY_NATIVE_DOWNGRADE: 'drop' });
  const droppedParsed = await importSourceDanAny('dan_any.adapter.bili-pb', pbBytes, {
    mode: 'full',
    rawRecordMapper: ({ positionMs, text }) => [positionMs, text],
  });
  assert.deepEqual(droppedParsed, [[2500, '普通滚动'], [6500, '降级正文']]);

  Globals.init({ LOG_LEVEL: 'error', DAN_ANY_NATIVE_DOWNGRADE: 'raw_text' });
  const rawTextParsed = await importSourceDanAny('dan_any.adapter.bili-pb', pbBytes, {
    mode: 'full',
    rawRecordMapper: ({ positionMs, text }) => [positionMs, text],
  });
  assert.deepEqual(rawTextParsed, [[2500, '普通滚动'], [6500, '降级正文'], [8000, '{"role":"不可解析JSON"}']]);

  // 4. DAN_ANY_EXPORT_EMBED=none 导出纯净原生格式（不带 dan_any 元数据注释）
  const sample = { comments: [{ cid: 1, p: '1.5,1,16777215,u1', m: '纯净测试' }] };
  const noneXml = await convertDanAny(sample, 'bili.xml', { danAnyExportEmbed: 'none' }, { mode: 'full' });
  assert.equal(noneXml.type, 'xml');
  assert.ok(!noneXml.data.includes('dan_any'));

  // 5. DAN_ANY_MODE=lite 不触发后台升级；DAN_ANY_MODE=full 首次即返回全量缓存
  context.mock.method(MaiduiduiSource.prototype, 'getEpisodeDanmu', async () => [
    { uuid: 'm1', times: 6.5, color: '#00ff00', colorList: ['#00ff00', '#0000ff'], barrageUuid: 1, content: '模式测试', likeNum: 4 },
  ]);

  const liteUrl = 'https://www.mddcloud.com.cn/detail/mode-lite-1';
  const liteRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(liteUrl)}&format=json`),
    { LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0', LOCAL_CACHE_ENABLED: 'false', DAN_ANY_MODE: 'lite', CONVERT_COLOR: 'default' },
    'node',
    'mode-ip',
  );
  const liteBody = await liteRes.json();
  assert.equal(liteBody.comments[0].p, '6.50,1,65280,[maiduidui]');
  await waitForPendingDanAnyUpgrades();
  assert.equal(getCommentCacheEntry(resolveCommentCacheKey(liteUrl))?.tier, 'lite');

  // 高配环境未显式指定模式，也必须保持 Lite，不能排队后台 Full 升级。
  const defaultUrl = 'https://www.mddcloud.com.cn/detail/mode-default-1';
  setHostResourceProfileForTest({ tier: 'high', memoryLimitMB: 8192, heapLimitMB: 8192, cpuCount: 8, runtime: 'node' });
  try {
    const defaultRes = await handleRequestWithTrace(
      new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(defaultUrl)}&format=json`),
      { LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0', LOCAL_CACHE_ENABLED: 'false', CONVERT_COLOR: 'default' },
      'node',
      'mode-ip',
    );
    assert.equal((await defaultRes.json()).comments[0].p, '6.50,1,65280,[maiduidui]');
    await waitForPendingDanAnyUpgrades();
    assert.equal(getCommentCacheEntry(resolveCommentCacheKey(defaultUrl))?.tier, 'lite');
  } finally {
    setHostResourceProfileForTest(null);
  }

  const fullUrl = 'https://www.mddcloud.com.cn/detail/mode-full-1';
  const fullRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(fullUrl)}&format=json`),
    { LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0', LOCAL_CACHE_ENABLED: 'false', DAN_ANY_MODE: 'full', CONVERT_COLOR: 'default' },
    'node',
    'mode-ip',
  );
  const fullBody = await fullRes.json();
  assert.equal(fullBody.comments[0].p, '6.00,1,65280,[maiduidui]');
  assert.equal(getCommentCacheEntry(resolveCommentCacheKey(fullUrl))?.tier, 'full');
});

test('segmentflag 入口按 DAN_ANY_MODE 选择 Lite 或 Full 引擎', async context => {
  resetSearchState();
  context.after(resetSearchState);
  context.mock.method(TencentSource.prototype, 'getComments', async (_url, _plat, segmentFlag) => {
    assert.equal(segmentFlag, true);
    return [{ p: '1.00,1,16777215,uid-segment', m: '分段模式探测' }];
  });
  addAnime({
    animeId: 6010605,
    bangumiId: 'segment-mode',
    animeTitle: '分段模式测试剧',
    source: 'tencent',
    links: [{ title: '【qq】 第1集', url: 'https://v.qq.com/x/cover/segment-mode/ep1.html' }],
  });
  const episode = Globals.animes.find(anime => anime.animeId === 6010605).links[0];
  const baseEnv = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    LOCAL_CACHE_ENABLED: 'false',
    CONVERT_COLOR: 'default',
  };
  const requestMode = async (mode, path) => {
    const response = await handleRequestWithTrace(
      new MockRequest(`${urlPrefix}${path}`),
      { ...baseEnv, DAN_ANY_MODE: mode },
      'node',
      `segment-mode-${mode}`,
    );
    assert.equal(response.status, 200);
    return response.json();
  };

  for (const mode of ['lite', 'full']) {
    const byId = await requestMode(mode, `/api/v2/comment/${episode.id}?format=ddplay.json&segmentflag=1`);
    assert.equal(Boolean(byId.dan_any), mode === 'full', `getComment segmentflag 应使用 ${mode}`);
    const byUrl = await requestMode(
      mode,
      `/api/v2/comment?url=${encodeURIComponent('https://v.qq.com/x/cover/segment-mode/ep1.html')}&format=ddplay.json&segmentflag=1`,
    );
    assert.equal(Boolean(byUrl.dan_any), mode === 'full', `getCommentByUrl segmentflag 应使用 ${mode}`);
  }
});

test('低内存/低配设备自动收敛为 Lite + JS 不预热 WASM，高内存水位熔断跳过后台全量任务且串行队列有界防 OOM', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    setHostResourceProfileForTest(null);
    setMemoryUsageForTest(null);
    setDanAnyBackendForTest('auto');
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  const constrained512 = { tier: 'constrained', memoryLimitMB: 512, cpuCount: 1, runtime: 'node' };
  const constrained1024 = { tier: 'constrained', memoryLimitMB: 1024, cpuCount: 2, runtime: 'node' };
  const balanced2048 = { tier: 'balanced', memoryLimitMB: 2048, cpuCount: 2, runtime: 'node' };
  const high8192 = { tier: 'high', memoryLimitMB: 8192, cpuCount: 8, runtime: 'node' };

  // 1. 低配设备（≤1024MB / 单核）：auto 模式降级为 lite，auto 后端一律选 js（不预热任何 WASM）
  assert.equal(resolveEffectiveDanAnyMode('auto', constrained512), 'lite');
  assert.equal(resolveEffectiveDanAnyMode('auto', constrained1024), 'lite');
  assert.equal(resolveEffectiveDanAnyMode('auto', balanced2048), 'dual');
  assert.equal(resolveEffectiveDanAnyMode('auto', high8192), 'dual');
  assert.equal(resolveEffectiveDanAnyMode('dual', constrained512), 'dual', '显式指定模式保留覆盖权');

  for (const profile of [constrained512, constrained1024]) {
    assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc', hostProfile: profile }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'import', adapterId: 'dan_any.adapter.bili-pb', capability: 'wasm-gc', hostProfile: profile }), 'js');
    assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-gc', hostProfile: profile }), 'js');
    assert.equal(shouldAllowBackgroundFullUpgrade(100, profile), false);
  }

  // 2. 中配设备（2GB）：不支持 WasmGC 时 Lite 不额外预热线性 WASM；超 15000 条或 RSS ≥ 60% 跳过后台 Full
  assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-linear', hostProfile: balanced2048 }), 'js');
  assert.equal(selectDanAnyBackend({ engine: 'lite', op: 'export', adapterId: 'dan_any.adapter.generic-ass', capability: 'wasm-gc', hostProfile: balanced2048 }), 'wasm');
  setMemoryUsageForTest(() => ({ rss: 400 * 1024 * 1024 }));
  assert.equal(shouldAllowBackgroundFullUpgrade(1000, balanced2048), true);
  assert.equal(shouldAllowBackgroundFullUpgrade(20000, balanced2048), false);

  // 3. RSS 水位熔断：高配机器当前 RSS ≥ 70% 时禁止新 Full WASM 与后台 Full 升级
  setHostResourceProfileForTest(high8192);
  setMemoryUsageForTest(() => ({ rss: 6000 * 1024 * 1024 }));
  assert.equal(selectDanAnyBackend({ engine: 'full', op: 'import', capability: 'wasm-gc', hostProfile: high8192 }), 'js');
  assert.equal(shouldAllowBackgroundFullUpgrade(100, high8192), false);

  let skippedRan = false;
  scheduleDanAnyBackgroundTask('pressure:skip', async () => { skippedRan = true; });
  await waitForPendingDanAnyUpgrades();
  assert.equal(skippedRan, false, '内存水位超限时后台全量任务应自动熔断跳过');

  // 4. 恢复正常水位：验证后台任务严格串行执行（峰值并发 = 1）
  setMemoryUsageForTest(() => ({ rss: 150 * 1024 * 1024 }));
  let active = 0;
  let maxActive = 0;
  const order = [];
  for (let i = 1; i <= 3; i++) {
    scheduleDanAnyBackgroundTask(`serial:${i}`, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      order.push(i);
      active -= 1;
    });
  }
  await waitForPendingDanAnyUpgrades();
  assert.equal(maxActive, 1, '后台全量任务必须严格串行执行，避免多任务叠加触发峰值 OOM');
  assert.deepEqual(order, [1, 2, 3]);

  // 5. 低配容器端到端：DAN_ANY_MODE=auto 时不启动后台全量升级，保持 lite-js 低内存路径
  setHostResourceProfileForTest(constrained1024);
  context.mock.method(MaiduiduiSource.prototype, 'getEpisodeDanmu', async () => [
    { uuid: 'm1', times: 6.5, color: '#00ff00', colorList: ['#00ff00', '#0000ff'], barrageUuid: 1, content: '低配设备弹幕', likeNum: 4 },
  ]);
  const lowMemUrl = 'https://www.mddcloud.com.cn/detail/constrained-1';
  const lowMemRes = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(lowMemUrl)}&format=json`),
    { LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0', LOCAL_CACHE_ENABLED: 'false', DAN_ANY_MODE: 'auto', CONVERT_COLOR: 'default' },
    'node',
    'lowmem-ip',
  );
  const lowMemBody = await lowMemRes.json();
  assert.equal(lowMemBody.comments[0].p, '6.50,1,65280,[maiduidui]');
  await waitForPendingDanAnyUpgrades();
  assert.equal(getCommentCacheEntry(resolveCommentCacheKey(lowMemUrl))?.tier, 'lite', '低内存容器默认不触发后台 Full 升级');
});

test('Node 缺少 process.getBuiltinModule 时使用兼容内置模块加载器', () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'getBuiltinModule');
  try {
    Object.defineProperty(process, 'getBuiltinModule', { configurable: true, value: undefined });
    setHostResourceProfileForTest(null);
    const profile = getHostResourceProfile();
    assert.equal(profile.runtime, 'node');
    assert.ok(profile.memoryLimitMB > 0);
    assert.ok(profile.cpuCount > 0);
    assert.ok(profile.heapLimitMB > 0);
    assert.ok(profile.memoryLimitMB <= profile.heapLimitMB);
  } finally {
    if (descriptor) Object.defineProperty(process, 'getBuiltinModule', descriptor);
    else delete process.getBuiltinModule;
    setHostResourceProfileForTest(null);
  }
});

test('dual 模式没有 Full 重建器时仍按 Lite 缓存', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  setHostResourceProfileForTest({ tier: 'high', memoryLimitMB: 8192, cpuCount: 8, runtime: 'node' });
  context.after(async () => {
    setHostResourceProfileForTest(null);
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  context.mock.method(OtherSource.prototype, 'getEpisodeDanmu', async () => [
    { p: '1,1,16777215', m: 'dual-tier-lite' },
  ]);
  const url = 'https://example.test/dual-lite-tier';
  const response = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(url)}&format=json`),
    {
      LOG_LEVEL: 'error',
      RATE_LIMIT_MAX_REQUESTS: '0',
      COMMENT_CACHE_MIN_COUNT: '0',
      COMMENT_CACHE_PERSIST: 'false',
      LOCAL_CACHE_ENABLED: 'false',
      DAN_ANY_MODE: 'auto',
    },
    'node',
    'dual-lite-tier-ip',
  );
  assert.equal(response.status, 200);
  assert.equal(getCommentCacheEntry(resolveCommentCacheKey(url))?.tier, 'lite');
  await waitForPendingDanAnyUpgrades();
  assert.equal(getCommentCacheEntry(resolveCommentCacheKey(url))?.tier, 'lite');
});
