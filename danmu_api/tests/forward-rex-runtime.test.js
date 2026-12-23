// Forward 小部件运行在 Rex 的 JavaScriptCore 中，该环境没有 URLSearchParams。
// B 站合并分段解析与 B 站/红果共用的流程追踪都会用到它，缺失时整条链路返回 0 条。

import test from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { SEARCH_EMPTY_RETRY_DELAYS_MS, SEARCH_REQUEST_TIMEOUT_MS } from '../sources/maiduidui.js';

const root = new URL('../../', import.meta.url);
const bundleFile = new URL('../../dist/logvar-danmu.js', import.meta.url);
const silentConsole = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

// 构造一个尽量接近 Rex 的沙箱：只有 Widget、console 等宿主对象，没有 URLSearchParams。
async function loadRexRuntime(debug = false) {
  execFileSync(process.execPath, ['build-forward-widget.js', ...(debug ? ['--debug'] : [])], {
    cwd: root,
    timeout: 30000,
    stdio: 'pipe',
  });
  const bundle = await fs.readFile(debug ? new URL('../../dist/logvar-danmu.debug.js', import.meta.url) : bundleFile, 'utf8');
  const storage = new Map();
  const context = vm.createContext({
    console: silentConsole,
    Widget: {
      storage: {
        get: key => storage.get(key) ?? null,
        set: (key, value) => storage.set(key, value),
        remove: key => storage.delete(key),
        clear: () => storage.clear(),
      },
      http: {
        get: async () => assert.fail('测试未预设 GET 响应'),
        post: async () => assert.fail('测试未预设 POST 响应'),
      },
    },
  });
  context.URLSearchParams = undefined;
  new vm.Script(bundle, { filename: 'logvar-danmu.js' }).runInContext(context, { timeout: 5000 });
  return context;
}

test('Rex release/debug 两源搜索保留 HTTP 状态、有限重试和埋堆堆签名协议', async () => {
  for (const debug of [false, true]) {
    const context = await loadRexRuntime(debug);
    const xigua = vm.runInContext('new XiguaSource()', context);
    const maiduidui = vm.runInContext('new MaiduiduiSource()', context);
    vm.runInContext('Globals.init({ LOG_LEVEL: "error" })', context);
    const searchHTML = '<section class="search-section"><h2 class="search-section-title">相关视频</h2><div class="s-long-video-card"><div class="s-long-video"><a href="/video/1"><h3 class="s-long-video-info-title"><span title="大宋提刑官"></span></h3></a></div></div></div></div>';
    let requests = 0;
    context.Widget.http.get = async (url, options) => {
      requests++;
      assert.equal(url, 'https://m.ixigua.com/s/大宋提刑官');
      assert.equal(options.bypassCache, requests > 1);
      return { statusCode: requests === 1 ? 500 : 200, data: requests === 1 ? 'Internal Server Error' : searchHTML };
    };
    assert.equal((await xigua.search('大宋提刑官'))[0].name, '大宋提刑官');
    assert.equal(requests, 2);
    requests = 0;
    context.Widget.http.get = async () => {
      requests++;
      return { status: 500, data: 'Internal Server Error' };
    };
    assert.equal((await xigua.search('大宋提刑官')).length, 0);
    assert.equal(requests, 2);
    requests = 0;
    let statusCode = 200;
    let timeouts = [];
    context.Widget.http.post = async (url, body, options = {}) => {
      if (url === 'https://mob.mddcloud.com.cn/searchApi/search/getAllSearchResult4820.action') {
        return { statusCode: 200, data: { msgType: 0, data: [] } };
      }
      requests++;
      assert.equal(url, 'https://www.mddcloud.com.cn/oweApi/search/searchAllResultNew');
      assert.match(options.headers['User-Agent'], /^Mozilla\/5\.0 /);
      assert.match(options.headers['User-Agent'], /Chrome\/158\./);
      assert.match(options.headers['sec-ch-ua'], /Chromium";v="158"/);
      assert.equal(options.headers['sec-ch-ua-mobile'], '?0');
      assert.equal(options.headers['sec-ch-ua-platform'], '"macOS"');
      assert.equal(options.headers['Origin'], 'https://www.mddcloud.com.cn');
      assert.equal(options.headers['Referer'], 'https://www.mddcloud.com.cn/search?q=%E5%AF%BB%E7%A7%A6%E8%AE%B0');
      timeouts.push(options.timeout);
      const payload = JSON.parse(body);
      const signature = createHash('md5').update(`time:${payload.time}|privateKey:8a4af424bd714be5b2baacbe3cf5bbbe0131effeb92e99356ef1662884558f28|data:keyWord=寻秦记&`).digest('hex');
      assert.equal(payload.sign, signature);
      return { statusCode, data: { msgType: 0, status: true, data: { searchResultList: [] } } };
    };
    assert.equal((await maiduidui.search('寻秦记')).length, 0);
    assert.equal(requests, SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(timeouts, Array(SEARCH_EMPTY_RETRY_DELAYS_MS.length + 1).fill(SEARCH_REQUEST_TIMEOUT_MS));
    requests = 0;
    timeouts = [];
    statusCode = 503;
    assert.equal((await maiduidui.search('寻秦记')).length, 0);
    assert.equal(requests, 2);
    assert.match(vm.runInContext('Globals.logBuffer.map(entry => entry.message).join("\\n")', context), /搜索 HTTP 503/);
  }
});

test('Rex 运行时缺少 URLSearchParams 时 Forward 仍能完成解析与序列化', async () => {
  const context = await loadRexRuntime();
  const result = vm.runInContext(`
    (() => {
      const params = new URLSearchParams('combine_start=0&combine_end=10&name=%E7%8E%8B%E5%9B%BD+%E6%8E%92%E5%90%8D');
      params.append('extra', '1');
      params.set('combine_end', '20');
      params.delete('extra');
      return {
        start: params.get('combine_start'),
        end: params.get('combine_end'),
        name: params.get('name'),
        missing: params.get('missing'),
        hasStart: params.has('combine_start'),
        keys: Array.from(params.keys()),
        entries: Array.from(params.entries()),
        text: params.toString(),
        size: params.size,
        fromUrl: new URL('https://api.bilibili.com/x/v2/dm/web/seg.so?oid=1&segment_index=2').searchParams.get('segment_index'),
      };
    })()
  `, context);

  assert.deepStrictEqual(JSON.parse(JSON.stringify(result)), {
    start: '0',
    end: '20',
    name: '王国 排名',
    missing: null,
    hasStart: true,
    keys: ['combine_start', 'combine_end', 'name'],
    entries: [['combine_start', '0'], ['combine_end', '20'], ['name', '王国 排名']],
    text: 'combine_start=0&combine_end=20&name=%E7%8E%8B%E5%9B%BD+%E6%8E%92%E5%90%8D',
    size: 3,
    fromUrl: '2',
  });
});

test('Rex 搜狐无 TextEncoder 时仍完成签名搜索、中文分集和弹幕全链路', async () => {
  const context = await loadRexRuntime();
  const fixedTime = 1795920308501;
  vm.runInContext(`Date.now = () => ${fixedTime}; Math.random = () => 0.25;`, context);
  for (const name of ['TextEncoder', 'TextDecoder', 'Buffer', 'fetch']) {
    assert.equal(vm.runInContext(`typeof ${name}`, context), 'undefined');
  }
  const requested = [];
  const hash = value => createHash('md5').update(value).digest('hex');
  context.Widget.http.get = async (url, options = {}) => {
    const request = new URL(url);
    requested.push(request.hostname);
    if (request.hostname === 'm.so.tv.sohu.com') {
      assert.equal(request.searchParams.get('key'), '风生水起');
      const fingerprint = hash(`sohu-0.25${fixedTime}`);
      assert.equal(request.searchParams.get('fpc'), fingerprint);
      assert.equal(request.searchParams.get('timeStamp'), String(fixedTime));
      assert.equal(request.searchParams.get('code'), hash(`${fixedTime}${fingerprint}vxWaXm3C5SA9&fpc`));
      return { data: { data: { items: [{ aid: '10019021', album_name: '风生水起', year: 2026, type_name: '电视剧' }] } } };
    }
    if (request.hostname === 'pl.hd.sohu.com') {
      assert.equal(options.encoding, 'gbk');
      assert.equal(request.searchParams.get('playlistid'), '10019021');
      return { data: JSON.stringify({ videos: [{ vid: '10832161', name: '风生水起第1集', playLength: 600, url_html5: 'https://tv.sohu.com/v/10832161.html' }] }) };
    }
    if (request.hostname === 'tv.sohu.com') {
      return { data: '<script>var vid="10832161";</script><input id="aid" value="10019021">' };
    }
    assert.equal(request.hostname, 'api.danmu.tv.sohu.com');
    assert.equal(request.searchParams.get('vid'), '10832161');
    assert.equal(request.searchParams.get('aid'), '10019021');
    assert.equal(request.searchParams.get('time_begin'), '0');
    assert.equal(request.searchParams.get('time_end'), '300');
    return { data: { info: { comments: [{ i: '1', v: 28, c: '这么晚了，要去哪', t: { p: 1, c: '16777215' } }] } } };
  };
  const params = { title: '风生水起', type: 'tv', season: 1, episode: 1, sourceOrder: 'sohu' };
  const search = await context.searchDanmu(params);
  assert.equal(search.animes.length, 1);
  const episodes = await context.getDetailById({ ...params, animeId: search.animes[0].animeId });
  assert.equal(episodes.length, 1);
  assert.match(episodes[0].episodeTitle, /风生水起第1集/);
  const segments = await context.getCommentsById({ ...params, commentId: episodes[0].episodeId });
  assert.equal(segments.length, 2);
  const result = await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 });
  assert.equal(result.count, 1);
  assert.equal(result.comments[0].m, '这么晚了，要去哪');
  assert.match(result.comments[0].p, /^28\.00,/);
  assert.deepEqual(requested, ['m.so.tv.sohu.com', 'pl.hd.sohu.com', 'tv.sohu.com', 'pl.hd.sohu.com', 'api.danmu.tv.sohu.com']);
  for (const name of ['TextEncoder', 'TextDecoder', 'Buffer', 'fetch']) {
    assert.equal(vm.runInContext(`typeof ${name}`, context), 'undefined');
  }
});

test('Rex 运行时 B站/红果共用的凭据遮罩不再依赖宿主 URLSearchParams', async () => {
  const context = await loadRexRuntime();

  // 红果请求走 getCommentByUrl/getComment 的步骤登记，B 站合并地址同样经过这里。
  const bilibili = vm.runInContext(
    'maskCredentialParams("https://api.bilibili.com/x/v2/dm/web/seg.so?oid=1&token=secret&segment_index=1#combine_start=0")',
    context
  );
  assert.strictEqual(
    bilibili,
    'https://api.bilibili.com/x/v2/dm/web/seg.so?oid=1&token=***&segment_index=1#combine_start=0'
  );

  const hongguo = vm.runInContext(
    'maskCredentialParams("https://hongguoduanju.com/player/9582053/11890?sign=secret&from=rex")',
    context
  );
  assert.strictEqual(hongguo, 'https://hongguoduanju.com/player/9582053/11890?sign=***&from=rex');
});

test('Rex 运行时 B站合并分P仍能按 hash 元数据截取并平移时间轴', async () => {
  const context = await loadRexRuntime();
  const requested = [];
  context.Widget.http.get = async url => {
    requested.push(url);
    // protobuf: progress=1000ms, content="hi"
    return { data: 'CgcQ6Ac6Amhp' };
  };

  const source = vm.runInContext('new BilibiliSource()', context);
  const comments = await source.getEpisodeSegmentDanmu({
    type: 'bilibili1',
    segment_start: 0,
    segment_end: 10,
    url: 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1166847117&segment_index=1#combine_start=0&combine_end=10&combine_offset=100',
  });

  assert.strictEqual(requested.length, 1);
  assert.strictEqual(
    requested[0],
    'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=1166847117&segment_index=1'
  );
  assert.strictEqual(comments.length, 1);
  assert.strictEqual(comments[0].content, 'hi');
  assert.strictEqual(comments[0].progress, 101000);
});

test('Rex 运行时红果分段仍能解析弹幕正文', async () => {
  const context = await loadRexRuntime();
  let requestedUrl = null;
  context.Widget.http.post = async url => {
    requestedUrl = url;
    return {
      status: 200,
      data: {
        code: 0,
        data: {
          data_list: [{
            comment: {
              comment_id: 'c1',
              common: { content: { text: '粤语好评' } },
              expand: { offset_time: '1000' },
              stat: { digg_count: 3 },
            },
          }],
          common_list_info: { cursor: '', has_more: false },
          extra: { next_query_danmaku_list_time: 30000 },
        },
      },
    };
  };

  const source = vm.runInContext('new HongguoSource()', context);
  const comments = await source.getEpisodeSegmentDanmu({
    type: 'hongguo',
    segment_start: 0,
    segment_end: 30,
    url: 'hongguo:v1:9582053:11890:168#segment=0',
  });

  assert.match(requestedUrl, /\/novel\/commentapi\/comment\/list\/11890\/v1\//);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(comments.map(item => ({
    commentId: item.commentId,
    offsetMs: item.offsetMs,
    text: item.text,
    diggCount: item.diggCount,
  })))), [{
    commentId: 'c1',
    offsetMs: 1000,
    text: '粤语好评',
    diggCount: 3,
  }]);
});

test('Rex 运行时红果签名详情走 Widget.http 并保留完整 100 集', async () => {
  const context = await loadRexRuntime();
  const seriesId = '7671966197985856542';
  const html = `<script>{"seriesDetail":{"episode_cnt":100,"accessible_episode_cnt":5,"series_cover":"https://example.test/cover.jpg","series_episode_info":{"episode_cnt":100,"episode_total_cnt":100},"vid_list":["v1_web-token"]}}</script>`;
  const videoList = Array.from({ length: 100 }, (_, index) => ({
    vid: `70000000000000${String(index + 1).padStart(5, '0')}`,
    vid_index: index + 1,
    duration: index === 69 ? 60 : 90,
    comment_count: index === 69 ? 1037 : 2,
  }));
  const signedCalls = [];
  const webCalls = [];
  context.Widget.http.get = async (url) => {
    if (String(url).includes(`/detail?series_id=${seriesId}`)) {
      return { status: 200, data: html };
    }
    if (String(url).includes('/api/pc/danmaku')) {
      webCalls.push(String(url));
      return {
        status: 200,
        data: {
          isSuccess: true,
          data: {
            items: [{ id: 'c1', offset_time_ms: '500', content: '网页令牌弹幕' }],
            has_more: true,
            next_offset: 0,
            next_query_time_ms: '30000',
          },
        },
      };
    }
    assert.fail(`Unexpected GET request: ${url}`);
  };
  context.Widget.http.post = async (url, body, options) => {
    assert.doesNotMatch(url, /rom_version=|%2b/i);
    signedCalls.push({ url, body, headers: options.headers });
    return {
      statusCode: 200,
      data: {
        code: 0,
        data: {
          [seriesId]: {
            video_data: {
              episode_cnt: 100,
              video_list: videoList,
            },
          },
        },
      },
    };
  };

  const source = vm.runInContext('new HongguoSource()', context);
  const details = await source.getEpisodes(seriesId);
  assert.strictEqual(signedCalls.length, 1);
  assert.strictEqual(typeof signedCalls[0].body, 'string');
  assert.strictEqual(JSON.parse(signedCalls[0].body).series_id, seriesId);
  for (const header of ['x-ss-stub', 'X-Argus', 'X-Gorgon', 'X-Khronos', 'X-Ladon']) {
    assert.ok(signedCalls[0].headers[header], `${header} must reach Widget.http.post`);
  }
  assert.strictEqual(details.episodes.length, 100);
  assert.strictEqual(details.episodes[69].vid, '7000000000000000070');
  assert.strictEqual(details.episodes[69].duration, 60);
  assert.strictEqual(details.resolvedCount, 100);

  const webComments = await source.getDanmuForEpisode({
    seriesId,
    vid: 'v1_web-token',
    duration: 60,
  });
  assert.strictEqual(webComments.length, 1);
  assert.strictEqual(webComments[0].text, '网页令牌弹幕');
  assert.ok(webCalls.length > 0);
  assert.match(webCalls[0], /item_id=v1_web-token/);
});
