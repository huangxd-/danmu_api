import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import { Globals, globals } from '../../configs/globals.js';
import TencentSource from '../../sources/tencent.js';
import { withMockFetch } from '../helpers/context.js';

const VID = 'c4102g9a01t';
const PLAYER_URL = `https://v.qq.com/x/cover/mzc00200803dr6b/${VID}.html`;
const BASE_URL = `https://dm.video.qq.com/barrage/base/${VID}`;
const SEGMENT_URL = `https://dm.video.qq.com/barrage/segment/${VID}/t/v1/0/30000`;

Globals.init({});

function mockResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

function buildTencentFetch({ getinfoResponse = null } = {}) {
  const calls = { page: 0, base: 0, getinfo: 0, segment: 0 };

  const fetchImpl = async (input) => {
    const url = String(input);
    if (url === PLAYER_URL) {
      calls.page++;
      return mockResponse('<html><title>测试剧集</title></html>');
    }
    if (url === BASE_URL) {
      calls.base++;
      return mockResponse({
        segment_index: {
          '0': { segment_start: '0', segment_name: 't/v1/0/30000' },
        },
      });
    }
    if (url.startsWith('https://vv.video.qq.com/getinfo')) {
      calls.getinfo++;
      return getinfoResponse || mockResponse('QZOutputJson={"vl":{"vi":[{"td":"2812.57"}]}};');
    }
    if (url === SEGMENT_URL) {
      calls.segment++;
      return mockResponse({ barrage_list: [] });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  return { fetchImpl, calls };
}

test('tencent 标题字段规范化与兜底', () => {
  const source = new TencentSource();

  assert.equal(source.normalizeUnionTitle('兰香如故_001'), '兰香如故 第1集');
  assert.equal(source.normalizeUnionTitle(' 兰香如故_01 '), '兰香如故 第1集');
  assert.equal(source.normalizeUnionTitle('01'), '第1集');
  assert.equal(source.normalizeUnionTitle('兰香如故'), '兰香如故');

  assert.equal(
    source.buildEpisodeTitle({ playTitle: '兰香如故 第01集', videoSubtitle: '不争宠只争命' }),
    '兰香如故 第1集 不争宠只争命'
  );
  assert.equal(
    source.buildEpisodeTitle({ playTitle: '兰香如故 第1集', videoSubtitle: '第1集' }),
    '兰香如故 第1集'
  );
  assert.equal(
    source.buildEpisodeTitle({ unionTitle: '兰香如故_002', videoSubtitle: '标题' }),
    '兰香如故 第2集 标题'
  );
  assert.equal(source.buildEpisodeTitle({ cTitleOutput: '003' }), '第3集');
  assert.equal(source.buildEpisodeTitle({ title: '004' }), '第4集');
  assert.equal(
    source.buildEpisodeTitle({ playTitle: '优先标题', unionTitle: '兜底标题_09', cTitleOutput: '09' }),
    '优先标题'
  );
});

test('tencent getVideoDuration 支持 JSONP 字符串和已解析对象', async () => {
  const source = new TencentSource();

  const jsonpDuration = await withMockFetch(
    async () => mockResponse('QZOutputJson={"vl":{"vi":[{"td":"2751.55"}]}};'),
    () => source.getVideoDuration(VID)
  );
  assert.equal(jsonpDuration, 2751.55);

  const objectDuration = await withMockFetch(
    async () => mockResponse({ vl: { vi: [{ td: '2562.54' }] } }),
    () => source.getVideoDuration(VID)
  );
  assert.equal(objectDuration, 2562.54);
});

test('tencent getVideoDuration 缺失或非法 td 时返回 0', async () => {
  const source = new TencentSource();

  const missingTd = await withMockFetch(
    async () => mockResponse('QZOutputJson={"vl":{"vi":[{}]}};'),
    () => source.getVideoDuration(VID)
  );
  assert.equal(missingTd, 0);

  const malformedJson = await withMockFetch(
    async () => mockResponse('QZOutputJson={not-json};'),
    () => source.getVideoDuration(VID)
  );
  assert.equal(malformedJson, 0);

  const invalidTd = await withMockFetch(
    async () => mockResponse('QZOutputJson={"vl":{"vi":[{"td":"not-a-number"}]}};'),
    () => source.getVideoDuration(VID)
  );
  assert.equal(invalidTd, 0);

  let fetchCount = 0;
  const emptyVid = await withMockFetch(
    async () => {
      fetchCount++;
      throw new Error('empty vid should not fetch');
    },
    () => source.getVideoDuration('')
  );
  assert.equal(emptyVid, 0);
  assert.equal(fetchCount, 0);
});

test('tencent 普通弹幕流程不请求 getinfo', async () => {
  const source = new TencentSource();
  const { fetchImpl, calls } = buildTencentFetch();

  const comments = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu(PLAYER_URL));

  assert.deepEqual(comments, []);
  assert.equal(calls.page, 1);
  assert.equal(calls.base, 1);
  assert.equal(calls.segment, 1);
  assert.equal(calls.getinfo, 0);
});

test('tencent 分片接口按需请求时长，includeDuration=false 时跳过', async () => {
  const source = new TencentSource();
  const withDuration = buildTencentFetch();

  const result = await withMockFetch(
    withDuration.fetchImpl,
    () => source.getEpisodeDanmuSegments(VID)
  );
  assert.equal(result.duration, 2812.57);
  assert.equal(result.segmentList.length, 1);
  assert.equal(result.segmentList[0].segment_end, 30);
  assert.equal(withDuration.calls.getinfo, 1);

  const withoutDuration = buildTencentFetch();
  const noDurationResult = await withMockFetch(
    withoutDuration.fetchImpl,
    () => source.getEpisodeDanmuSegments(VID, false)
  );
  assert.equal(noDurationResult.duration, 0);
  assert.equal(noDurationResult.segmentList.length, 1);
  assert.equal(withoutDuration.calls.getinfo, 0);
});

test('tencent getinfo 失败时保留分片列表并回退 duration=0', async () => {
  const source = new TencentSource();
  const { fetchImpl } = buildTencentFetch({ getinfoResponse: mockResponse('server error', 500) });

  const result = await withMockFetch(fetchImpl, () => source.getEpisodeDanmuSegments(VID));

  assert.equal(result.duration, 0);
  assert.equal(result.segmentList.length, 1);
});

// 并发与失败统计：用可控的 mock fetch 记录在飞请求数，验证分批逻辑
async function runConcurrencyTest({ batchSize, concurrency, failIndex = -1, badShapeIndex = -1 }) {
  Globals.init({ TENCENT_CONCURRENCY: String(concurrency), SOURCE_CHANNELS: 'tencent:json' });
  const source = new TencentSource();
  let maxInFlight = 0;
  let inFlight = 0;

  const fetchImpl = async (input) => {
    const url = String(input);
    if (url === PLAYER_URL) {
      return mockResponse('<html><title>测试剧集</title></html>');
    }
    if (url === BASE_URL) {
      const segmentIndex = {};
      for (let i = 0; i < batchSize; i++) {
        segmentIndex[String(i * 30000)] = { segment_start: String(i * 30000), segment_name: `t/v1/${i * 30000}/30000` };
      }
      return mockResponse({ segment_index: segmentIndex });
    }
    const segmentMatch = url.match(/barrage\/segment\/[^/]+\/t\/v1\/(\d+)\/30000$/);
    if (segmentMatch) {
      const index = Number(segmentMatch[1]) / 30000;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (index === failIndex) {
          throw new Error('HTTP error! status: 500');
        }
        if (index === badShapeIndex) {
          return mockResponse({});
        }
        return mockResponse({ barrage_list: [{ content: `第${index}段` }] });
      } finally {
        await new Promise((resolve) => {
          setTimeout(resolve, batchSize > 3 && index < 2 ? 5 : 1);
        });
        inFlight--;
      }
    }
    throw new Error(`unexpected fetch: ${url}`);
  };

  const comments = await withMockFetch(fetchImpl, () => source.getEpisodeDanmu(PLAYER_URL));
  Globals.init({});
  return { comments, maxInFlight };
}

test('tencent 整集弹幕按 TENCENT_CONCURRENCY 分批且保留分片顺序', async () => {
  const { comments, maxInFlight } = await runConcurrencyTest({ batchSize: 12, concurrency: 3 });
  assert.equal(maxInFlight <= 3, true, `峰值并发 ${maxInFlight} 应不超过 3`);
  assert.equal(comments.length, 12);
  for (let i = 0; i < 12; i++) {
    assert.equal(comments[i].content, `第${i}段`);
  }
});

test('tencent 单个分片失败不影响其余分片并输出统计', async () => {
  globals.logBuffer.length = 0;
  const { comments, maxInFlight } = await runConcurrencyTest({ batchSize: 6, concurrency: 3, failIndex: 2 });
  assert.equal(maxInFlight <= 3, true);
  assert.equal(comments.length, 5);
  const summary = globals.logBuffer.find((entry) => entry.message.includes('分段下载完成: 5/6'));
  const failure = globals.logBuffer.find((entry) => entry.message.includes('第 3 个分片请求失败'));
  assert.ok(summary, '应输出分段完成统计');
  assert.ok(failure, '应输出失败分片信息');
});

test('tencent 某段返回空对象不再导致整集返回空数组', async () => {
  const { comments, maxInFlight } = await runConcurrencyTest({ batchSize: 4, concurrency: 2, badShapeIndex: 1 });
  assert.equal(maxInFlight <= 2, true);
  assert.equal(comments.length, 3);
  assert.equal(comments.every((item) => item.content !== undefined), true);
});

test('tencent 相关分区识别与条目筛选', () => {
  const source = new TencentSource();
  assert.equal(source.isRelatedBoxTitle('与 <em>一念永恒</em> 完结季 相关', '一念永恒'), true);
  assert.equal(source.isRelatedBoxTitle('相关影视', '兰香如故'), true);
  assert.equal(source.isRelatedBoxTitle('斗罗大陆', '斗罗大陆'), true);
  assert.equal(source.isRelatedBoxTitle('相关短视频', '毛雪汪'), false);
  assert.equal(source.isRelatedBoxTitle('IP话题搜索', '毛雪汪'), false);
  assert.equal(source.isRelatedBoxTitle('', '毛雪汪'), false);
  // 关键词为空时仅识别「相关影视」与「与 X 相关」，同名分支不生效
  assert.equal(source.isRelatedBoxTitle('斗罗大陆', ''), false);

  const box = {
    itemList: [
      { doc: { id: 'a' }, videoInfo: { title: '<em>一念永恒</em> 第1季' } },
      { doc: { id: 'b' }, videoInfo: { title: '无关内容' } },
      { doc: { id: 'c' } },
    ],
  };
  assert.deepEqual(source.filterRelatedItems(box, '一念永恒').map(item => item.doc.id), ['a']);
});

test('tencent 搜索从相关分区补充作品并去重', async () => {
  Globals.init({});
  globals.logBuffer.length = 0;
  const source = new TencentSource();
  const item = (id, title, year = '2024', typeName = '动漫') => ({
    doc: { id },
    videoInfo: { title, year, typeName, coverDoc: { richTags: [], tags: [] } },
  });
  const payload = {
    ret: 0,
    data: {
      normalList: { itemList: [item('cid-main', '一念永恒 完结季', '2026')] },
      areaBoxList: [
        {
          boxTitle: { boxTitles: ['与 <em>一念永恒</em> 完结季 相关'] },
          itemList: [
            item('cid-s1', '一念永恒 第1季', '2020'),
            item('cid-s2', '一念永恒 第2季', '2022'),
            item('cid-main', '一念永恒 完结季', '2026'),
            item('cid-other', '无关电影', '2020', '电影'),
          ],
        },
        { boxTitle: { boxTitles: ['相关短视频'] }, itemList: [item('cid-short', '一念永恒片段', '0')] },
        { boxTitle: { boxTitles: ['相关影视'] }, itemList: [item('cid-other2', '其它剧', '2023', '电视剧')] },
        { boxTitle: { boxTitles: ['与 一念永恒 相关'] }, itemList: [item('cid-main', '一念永恒 完结季', '2026')] },
      ],
    },
  };

  let titles = [];
  await withMockFetch(async () => mockResponse(payload), async () => {
    const list = await source.search('一念永恒');
    titles = list.map(entry => entry.title);
  });

  assert.deepEqual(titles, ['一念永恒 完结季', '一念永恒 第1季', '一念永恒 第2季']);
  const messages = globals.logBuffer.map(entry => entry.message);
  assert.ok(messages.some(message => message.includes('追加「与 一念永恒 完结季 相关」分区中匹配 "一念永恒" 的 2 个项目')));
  assert.ok(!messages.some(message => message.includes('相关短视频')), '相关短视频分区不参与补充');
  assert.ok(messages.some(message => message.includes('「相关影视」分区中无匹配 "一念永恒" 的项目')));
  assert.ok(messages.some(message => message.includes('「与 一念永恒 相关」分区中匹配 "一念永恒" 的项目均已存在于搜索结果')));
});
test('tencent 相关分区条目筛选的边缘情况', () => {
  const source = new TencentSource();

  // 空列表或缺失 itemList 时返回空
  assert.deepEqual(source.filterRelatedItems({ itemList: [] }, '一念永恒'), []);
  assert.deepEqual(source.filterRelatedItems({}, '一念永恒'), []);

  // 关键词为空时不匹配任何条目
  const emptyKeywordBox = { itemList: [{ doc: { id: 'a' }, videoInfo: { title: '<em>一念永恒</em> 第1季' } }] };
  assert.deepEqual(source.filterRelatedItems(emptyKeywordBox, ''), []);

  // 缺失 videoInfo 或 title 的条目被排除，仅保留标题包含关键词的条目
  const partialBox = {
    itemList: [
      { doc: { id: 'a' }, videoInfo: { title: '一念永恒 第1季' } },
      { doc: { id: 'b' } },
      { doc: { id: 'c' }, videoInfo: {} },
    ],
  };
  assert.deepEqual(source.filterRelatedItems(partialBox, '一念永恒').map(item => item.doc.id), ['a']);
});

test('tencent 搜索在相关分区缺失或非数组时仅返回主列表', async () => {
  Globals.init({});
  const source = new TencentSource();
  const item = (id, title) => ({
    doc: { id },
    videoInfo: { title, year: '2026', typeName: '动漫', coverDoc: { richTags: [], tags: [] } },
  });
  const makePayload = (areaBoxList) => ({
    ret: 0,
    data: { normalList: { itemList: [item('cid-1', '一念永恒 完结季')] }, areaBoxList },
  });

  for (const areaBoxList of [undefined, null, []]) {
    globals.logBuffer.length = 0;
    let titles = [];
    await withMockFetch(async () => mockResponse(makePayload(areaBoxList)), async () => {
      const list = await source.search('一念永恒');
      titles = list.map(entry => entry.title);
    });
    assert.deepEqual(titles, ['一念永恒 完结季']);
    assert.ok(!globals.logBuffer.some(entry => entry.message.includes('追加')), '相关分区缺失时不输出追加日志');
  }
});

test('tencent 搜索补充与关键词同名的分区', async () => {
  Globals.init({});
  globals.logBuffer.length = 0;
  const source = new TencentSource();
  const item = (id, title) => ({
    doc: { id },
    videoInfo: { title, year: '2024', typeName: '动漫', coverDoc: { richTags: [], tags: [] } },
  });
  const payload = {
    ret: 0,
    data: {
      normalList: { itemList: [item('cid-main', '一念永恒 完结季', '2026')] },
      areaBoxList: [
        {
          boxTitle: { boxTitles: ['一念永恒'] },
          itemList: [
            item('cid-s1', '一念永恒 第1季', '2020'),
            item('cid-s2', '一念永恒 第2季', '2022'),
          ],
        },
      ],
    },
  };

  let titles = [];
  await withMockFetch(async () => mockResponse(payload), async () => {
    const list = await source.search('一念永恒');
    titles = list.map(entry => entry.title);
  });

  assert.deepEqual(titles, ['一念永恒 完结季', '一念永恒 第1季', '一念永恒 第2季']);
  assert.ok(globals.logBuffer.some(entry => entry.message.includes('追加「一念永恒」分区中匹配 "一念永恒" 的 2 个项目')));
});
test('tencent 搜索跳过非相关分区（相关短视频/IP话题搜索/衍生节目）', async () => {
  Globals.init({});
  globals.logBuffer.length = 0;
  const source = new TencentSource();
  const item = (id, title) => ({
    doc: { id },
    videoInfo: { title, year: '2024', typeName: '动漫', coverDoc: { richTags: [], tags: [] } },
  });
  const payload = {
    ret: 0,
    data: {
      normalList: { itemList: [item('cid-main', '一念永恒 完结季', '2026')] },
      areaBoxList: [
        { boxTitle: { boxTitles: ['相关短视频'] }, itemList: [item('cid-short', '一念永恒片段')] },
        { boxTitle: { boxTitles: ['IP话题搜索'] }, itemList: [item('cid-ip', '一念永恒相关讨论')] },
        { boxTitle: { boxTitles: ['衍生节目'] }, itemList: [item('cid-deriv', '一念永恒衍生综艺')] },
        { boxTitle: { boxTitles: ['相关影视'] }, itemList: [item('cid-s1', '一念永恒 第1季', '2020')] },
      ],
    },
  };

  let titles = [];
  await withMockFetch(async () => mockResponse(payload), async () => {
    const list = await source.search('一念永恒');
    titles = list.map(entry => entry.title);
  });

  assert.deepEqual(titles, ['一念永恒 完结季', '一念永恒 第1季']);
  const messages = globals.logBuffer.map(entry => entry.message);
  assert.ok(!messages.some(message => message.includes('相关短视频') || message.includes('IP话题搜索') || message.includes('衍生节目')), '非相关分区不参与补充');
  assert.ok(messages.some(message => message.includes('追加「相关影视」分区中匹配 "一念永恒" 的 1 个项目')));
});

test('tencent 搜索在 boxTitles 含非相关标题时仍按匹配标题识别', async () => {
  Globals.init({});
  globals.logBuffer.length = 0;
  const source = new TencentSource();
  const item = (id, title) => ({
    doc: { id },
    videoInfo: { title, year: '2024', typeName: '动漫', coverDoc: { richTags: [], tags: [] } },
  });
  // 同一 box 的 boxTitles 同时含非相关标题与相关影视，find 应逐条判定并命中相关影视
  const payload = {
    ret: 0,
    data: {
      normalList: { itemList: [item('cid-main', '一念永恒 完结季', '2026')] },
      areaBoxList: [
        {
          boxTitle: { boxTitles: ['IP话题搜索', '相关影视'] },
          itemList: [item('cid-s1', '一念永恒 第1季', '2020')],
        },
      ],
    },
  };

  let titles = [];
  await withMockFetch(async () => mockResponse(payload), async () => {
    const list = await source.search('一念永恒');
    titles = list.map(entry => entry.title);
  });

  assert.deepEqual(titles, ['一念永恒 完结季', '一念永恒 第1季']);
  assert.ok(globals.logBuffer.some(entry => entry.message.includes('追加「相关影视」分区中匹配 "一念永恒" 的 1 个项目')));
});

test('tencent buildEpisodeTitle 条目名称带版本标注时仍剥离剧名', () => {
  const source = new TencentSource();
  // 入口归一后的条目名称带（国语版），平台集标题的剧名不带，剧名与版本都不应留在集标题里
  assert.equal(
    source.buildEpisodeTitle({ playTitle: '假面骑士加布[日语版] 第01话' }, '假面骑士加布（国语版）'),
    '第1话',
  );
});

test('tencent buildEpisodeTitle 剥离剧名与版本标注', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const source = new TencentSource();
  // 平台回传的集标题自带剧名与版本标注，剧名与版本由 animeTitle 承载，集标题只保留集号与集名
  assert.equal(source.buildEpisodeTitle({ playTitle: '假面骑士加布[日语版] 第01话' }, '假面骑士加布'), '第1话');
  assert.equal(
    source.buildEpisodeTitle({ playTitle: '假面骑士加布[日语版] 第01话', videoSubtitle: '吃小零食变假面骑士！？' }, '假面骑士加布'),
    '第1话 吃小零食变假面骑士！？'
  );
  // 集标题与传入剧名无关时保持原样
  assert.equal(source.buildEpisodeTitle({ playTitle: '孤独的美食家 第01话' }, '假面骑士加布'), '孤独的美食家 第1话');
  // 未传剧名时只按集标题组装
  assert.equal(source.buildEpisodeTitle({ playTitle: '假面骑士加布[日语版] 第01话' }), '假面骑士加布[日语版] 第1话');
});

test('tencent json 分片缺少 barrage_list 时抛出错误并回退 pb 通道', async () => {
  Globals.init({ SOURCE_CHANNELS: 'tencent:json,pb' });
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('dm.video.qq.com/barrage/segment/')) {
      return mockResponse({ error: 'malformed response' });
    }
    if (target.includes('dm.video.qq.com/barrage/app/segment/')) {
      // 最小 DMSegment：comment_list(1) 内 DMComment：ddw_comment_id(1)、s_content(3)、dw_time_point(8)、data_key(39)
      const segment = Buffer.from('0a1b08b9601a085042e5bcb9e5b99540dc0bba020869643d3132333435', 'hex');
      return {
        ok: true,
        status: 200,
        url: '',
        headers: new Headers({ 'content-type': 'application/octet-stream' }),
        arrayBuffer: async () => segment.buffer.slice(segment.byteOffset, segment.byteOffset + segment.byteLength),
        text: async () => '',
      };
    }
    throw new Error(`unexpected fetch: ${target}`);
  };
  const items = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodeSegmentDanmu({
    segment_start: 0,
    segment_end: 30,
    url: 'https://dm.video.qq.com/barrage/segment/c4102g9a01t/t/v1/0/30000',
  }));
  assert.equal(items.length, 1);
  assert.equal(items[0].content, 'PB弹幕');
  assert.ok(calls.some(target => target.includes('/barrage/app/segment/')), 'JSON 畸形时应尝试 PB 备用通道');
  Globals.init({});
});

test('tencent 分集接口按 chapterInfo 拉取全部子分类章节并合并', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const chapterItems = {
    '正片': [
      { vid: 'zp1', play_title: '第1期上：正片一' },
      { vid: 'zp2', play_title: '第2期上：正片二' },
      { vid: 'trailer', play_title: '抢先看：预告', is_trailer: '1' },
    ],
    '纯享': [
      { vid: 'cx1', play_title: '第1期上纯享版：纯享一' },
    ],
    '陪看': [
      { vid: 'pk1', play_title: '第1期陪看：陪看一' },
    ],
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    calls.push(pageContext);
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    // 初始请求（无 chapter_name）返回空分集，确保结果只来自章节路径，正片优先由 orderChapters 生效
    const chapter = match ? decodeURIComponent(match[1]) : '';
    const items = chapterItems[chapter] || [];
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: items.map(p => ({ item_params: p })) },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '纯享' }, { title: '正片' }, { title: '陪看' },
  ]));

  // 正片在前，其余子分类按接口原顺序追加，预告片排除
  assert.deepEqual(eps.map(ep => ep.vid), ['zp1', 'zp2', 'cx1', 'pk1']);
  // 请求按正片打头，其余子分类保持原顺序
  assert.deepEqual(
    calls.map(pc => pc.match(/(?:^|&)chapter_name=([^&]*)/)).filter(Boolean).map(m => decodeURIComponent(m[1])),
    ['正片', '纯享', '陪看']
  );
});

test('tencent tabs 路径补拉 chapterInfo 中 tabs 未覆盖的子分类', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const requestedChapters = [];
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    if (!match) {
      // 初始响应下发 tabs：仅含正片分页
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: {
                tabs: JSON.stringify([
                  { page_context: 'lid=&cid=cid&page_num=0&page_size=30&id_type=1&req_type=6&req_from=web_vsite&req_from_second_type=&detail_page_type=1&year=&tab_type=4&chapter_name=%E6%AD%A3%E7%89%87&is_nocopyright=false' },
                ]),
              },
            }],
          }],
        },
      });
    }
    requestedChapters.push(chapter);
    const items = chapter === '正片'
      ? [{ vid: 'zp1', play_title: '第1集' }]
      : [{ vid: 'cx1', play_title: '第1期纯享版' }];
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: items.map(p => ({ item_params: p })) },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' }, { title: '纯享' },
  ]));

  assert.deepEqual(eps.map(ep => ep.vid), ['zp1', 'cx1']);
  assert.deepEqual(requestedChapters, ['正片', '纯享'], '只请求 tabs 覆盖的正片与未覆盖的纯享，各一次');
});

test('tencent orderChapters 正片优先、分季章节按时间排序', () => {
  const source = new TencentSource();
  const subCategories = source.orderChapters([
    { title: '纯享' }, { title: '正片' }, { title: '陪看' },
  ]);
  assert.deepEqual(subCategories.map(c => c.title), ['正片', '纯享', '陪看']);

  const seasons = source.orderChapters([
    { title: '2022夏' }, { title: '2021冬' }, { title: '2023春' },
  ]);
  assert.deepEqual(seasons.map(c => c.title), ['2021冬', '2022夏', '2023春']);

  // 纯子分类标题含季节词但不是分季标题，保持接口原顺序
  const namedCategories = source.orderChapters([
    { title: '冬日陪看' }, { title: '春季纯享' },
  ]);
  assert.deepEqual(namedCategories.map(c => c.title), ['冬日陪看', '春季纯享']);
});

test('tencent extractChapterContexts 按 title 去重并保留首次出现顺序', () => {
  const source = new TencentSource();
  const chapters = source.extractChapterContexts({
    episodeSites: [{ chapterInfo: { chapters: [{ title: '正片' }, { title: '纯享' }] } }],
    playSites: [{ chapterInfo: { chapters: [{ title: '正片' }, { title: '纯享' }, { title: '陪看' }] } }],
  });
  assert.deepEqual(chapters.map(c => c.title), ['正片', '纯享', '陪看']);
});

test('tencent 重复章节只请求一次且跨分类同 vid 去重', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const requestedChapters = [];
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    if (!match) {
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: { tabs: JSON.stringify([
                { page_context: 'lid=&cid=cid&page_num=0&chapter_name=%E6%AD%A3%E7%89%87' },
              ]) },
            }],
          }],
        },
      });
    }
    requestedChapters.push(chapter);
    const items = chapter === '正片'
      ? [{ vid: 'shared', play_title: '第1集' }]
      : [{ vid: 'shared', play_title: '第1期纯享版' }, { vid: 'cx2', play_title: '第2期纯享版' }];
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: items.map(p => ({ item_params: p })) },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' }, { title: '纯享' },
  ]));

  assert.deepEqual(requestedChapters, ['正片', '纯享']);
  assert.deepEqual(eps.map(ep => ep.vid), ['shared', 'cx2']);
});

test('tencent 章节多页翻页合并，单页失败保留已拉取分集', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    if (!match) {
      return mockResponse({ ret: 0, data: { module_list_datas: [{ module_datas: [{ module_params: {} }] }] } });
    }
    const pageNum = Number(pageContext.match(/page_num=(\d+)/)[1]);
    if (chapter === '正片') {
      const pages = {
        0: { has_next: true, items: [{ vid: 'zp1', play_title: '第1集' }] },
        1: { has_next: true, items: [{ vid: 'zp2', play_title: '第2集' }] },
      };
      const page = pages[pageNum];
      if (!page) throw new Error('network down');
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: { has_next: page.has_next ? 'true' : 'false' },
              item_data_lists: { item_datas: page.items.map(p => ({ item_params: p })) },
            }],
          }],
        },
      });
    }
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: [{ item_params: { vid: 'cx1', play_title: '第1期纯享版' } }] },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' }, { title: '纯享' },
  ]));

  assert.deepEqual(eps.map(ep => ep.vid), ['zp1', 'zp2', 'cx1'], '正片前两页保留，其余分类不受影响');
});

test('tencent tabs 全部失败时回退章节补拉', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const requestedChapters = [];
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    if (!match) {
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: { tabs: JSON.stringify([
                { page_context: 'lid=&cid=cid&page_num=0&chapter_name=%E6%AD%A3%E7%89%87' },
              ]) },
            }],
          }],
        },
      });
    }
    if (chapter === '正片' && requestedChapters.length === 0) {
      requestedChapters.push('tab-failed');
      return mockResponse({ ret: -1, msg: 'err' });
    }
    requestedChapters.push(chapter);
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: [{ item_params: { vid: 'zp1', play_title: '第1集' } }] },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' },
  ]));

  assert.deepEqual(eps.map(ep => ep.vid), ['zp1'], 'tabs 失败后章节补拉兜底');
  assert.deepEqual(requestedChapters, ['tab-failed', '正片']);
});

test('tencent 章节多页翻页时畸形响应不抛错且保留已拉取分集', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    if (!match) {
      return mockResponse({ ret: 0, data: { module_list_datas: [{ module_datas: [{ module_params: {} }] }] } });
    }
    const pageNum = Number(pageContext.match(/page_num=(\d+)/)[1]);
    if (chapter === '正片' && pageNum === 0) {
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: { has_next: 'true' },
              item_data_lists: { item_datas: [{ item_params: { vid: 'zp1', play_title: '第1集' } }] },
            }],
          }],
        },
      });
    }
    // 第 2 页返回畸形结构（module_datas 非数组，旧实现遍历时会抛错丢页）
    return mockResponse({ ret: 0, data: { module_list_datas: [{ module_datas: { not: 'array' } }] } });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' },
  ]));

  assert.deepEqual(eps.map(ep => ep.vid), ['zp1'], '第一页分集保留，畸形第二页不抛出');
});

test('tencent tabs 同一章节部分 tab 失败时回退章节补拉且不重复', async () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const calls = [];
  const fetchImpl = async (url, init) => {
    const pageContext = JSON.parse(init.body).page_params.page_context;
    const match = pageContext.match(/(?:^|&)chapter_name=([^&]*)/);
    const chapter = match ? decodeURIComponent(match[1]) : '';
    const pageNum = match ? Number(pageContext.match(/page_num=(\d+)/)[1]) : -1;
    if (!match) {
      calls.push('init');
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: {
                tabs: JSON.stringify([
                  { page_context: 'lid=&cid=cid&page_num=0&chapter_name=%E6%AD%A3%E7%89%87' },
                  { page_context: 'lid=&cid=cid&page_num=1&chapter_name=%E6%AD%A3%E7%89%87' },
                ]),
              },
            }],
          }],
        },
      });
    }
    calls.push(`req:${chapter}:${pageNum}`);
    // tabs 第 1 页成功、第 2 页失败
    if (calls.length === 2) {
      return mockResponse({
        ret: 0,
        data: {
          module_list_datas: [{
            module_datas: [{
              module_params: { has_next: 'false' },
              item_data_lists: { item_datas: [{ item_params: { vid: 'zp1', play_title: '第1集' } }] },
            }],
          }],
        },
      });
    }
    if (calls.length === 3) {
      return mockResponse({ ret: -1, msg: 'err' });
    }
    const items = chapter === '正片'
      ? [{ vid: 'zp1', play_title: '第1集' }, { vid: 'zp2', play_title: '第2集' }]
      : [{ vid: 'cx1', play_title: '第1期纯享版' }];
    return mockResponse({
      ret: 0,
      data: {
        module_list_datas: [{
          module_datas: [{
            module_params: { has_next: 'false' },
            item_data_lists: { item_datas: items.map(p => ({ item_params: p })) },
          }],
        }],
      },
    });
  };

  const eps = await withMockFetch(fetchImpl, () => new TencentSource().getEpisodes('cid', [
    { title: '正片' }, { title: '纯享' },
  ]));

  assert.deepEqual(eps.map(ep => ep.vid), ['zp1', 'zp2', 'cx1'], '失败的 tab 章节被补拉，已获取分集不重复');
  assert.deepEqual(calls, ['init', 'req:正片:0', 'req:正片:1', 'req:正片:0', 'req:纯享:0']);
});

test('tencent chapterNameFromPageContext 锚定参数边界并还原加号空格', () => {
  const source = new TencentSource();
  assert.equal(source.chapterNameFromPageContext('lid=&chapter_name=%E6%AD%A3%E7%89%87&tab_type=4'), '正片');
  assert.equal(source.chapterNameFromPageContext('x_chapter_name=a&chapter_name=b'), 'b');
  assert.equal(source.chapterNameFromPageContext('chapter_name=a+b'), 'a b');
  assert.equal(source.chapterNameFromPageContext('lid=&cid=cid'), '');
  assert.equal(source.chapterNameFromPageContext(''), '');
});

test('tencent buildChapterPageContext 保留原始中文并转义保留字符', () => {
  const source = new TencentSource();
  const normal = source.buildChapterPageContext('cid', '纯享', 0);
  assert.ok(normal.includes('chapter_name=纯享&'), '中文 chapter_name 保持原始形态');
  const special = source.buildChapterPageContext('cid', 'A&B=C#D%E+F', 1);
  assert.ok(special.includes('chapter_name=A%26B%3DC%23D%25E%2BF&is_nocopyright=false'));
});
