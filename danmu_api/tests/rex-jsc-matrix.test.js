import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { getAllSourceMetas } from '../sources/registry.js';
import { assertLiveResult, liveCases, prepareLiveCase, redactLiveReport, redactLiveText, selectLiveCases } from '../../forward/rex-jsc-cases.mjs';
import { runLiveCases } from '../../forward/rex-jsc-runner.mjs';

const scenario = fs.readFileSync(new URL('../../forward/rex-jsc-live-scenario.js', import.meta.url), 'utf8');

test('Rex live HTTP bridge forwards explicit and automatic text encodings for GET and POST', async () => {
  const harness = fs.readFileSync(new URL('../../forward/rex-jsc-harness.swift', import.meta.url), 'utf8');
  const bridge = harness.match(/let liveHTTPBridge = """\n([\s\S]*?)\n"""/)[1];
  const requests = [];
  const context = vm.createContext({
    URL,
    Widget: {},
    __rexLiveConfig: { source: 'sohu', params: {} },
    __rexRequests: [],
    __rexRequestDetails: [],
    __rexNativeHttpJSON: payload => {
      requests.push(JSON.parse(payload));
      return JSON.stringify({ status: 200, bytes: 10, data: { title: '风生水起' } });
    },
  });
  vm.runInContext(bridge, context);
  for (const encoding of ['gbk', 'auto', undefined]) {
    const options = encoding ? { encoding } : {};
    await context.Widget.http.get('https://pl.hd.sohu.com/videolist', options);
    await context.Widget.http.post('https://example.test/api', '{}', options);
    for (const request of requests.slice(-2)) assert.equal(request.encoding, encoding);
  }
  assert.deepEqual(requests.map(request => request.method), ['GET', 'POST', 'GET', 'POST', 'GET', 'POST']);
  for (const allowRedirects of [undefined, false, true]) {
    await context.Widget.http.get('https://example.test/redirect', { allow_redirects: allowRedirects });
    await context.Widget.http.post('https://example.test/redirect', '{}', { allow_redirects: allowRedirects });
    for (const request of requests.slice(-2)) assert.equal(request.allow_redirects, allowRedirects !== false);
  }
});

test('Rex live matrix covers every registered source exactly once', () => {
  const keys = liveCases.map(entry => entry.source);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual([...keys].sort(), getAllSourceMetas().map(entry => entry.key).sort());
  assert.deepEqual(liveCases.filter(entry => entry.skipReason).map(entry => entry.source), ['vod', 'other', 'local', 'dongmanguo', 'jcy']);
});

const upgradedSources = ['tencent', 'iqiyi', 'imgo', 'youku', 'migu', 'sohu', 'leshi', 'xigua', 'maiduidui', 'aiyifan', 'hanjutv', 'bahamut', 'lanerc', '5dm'];

test('Rex live former segment-only sources all require title-based full chains without fixed IDs', () => {
  assert.equal(liveCases.some(entry => entry.scope === 'segments'), false);
  for (const source of upgradedSources) {
    const entry = liveCases.find(item => item.source === source);
    assert.equal(entry.scope, 'full-chain');
    assert.ok(entry.title.length > 0);
    assert.ok(entry.platform.length > 0);
    assert.equal(entry.id, undefined);
    assert.equal(entry.skipReason, undefined);
  }
  assert.equal(liveCases.find(entry => entry.source === 'other').scope, 'unsupported');
});

test('Rex live selection validates names and preserves explicit order', () => {
  assert.equal(selectLiveCases().length, 28);
  assert.deepEqual(selectLiveCases('hongguo,tencent,hongguo').map(entry => entry.source), ['hongguo', 'tencent']);
  assert.throws(() => selectLiveCases('unknown'), /Unknown live source/);
  assert.throws(() => selectLiveCases(''), /must not be empty/);
});

test('Rex live skips missing configuration without suppressing other source failures', () => {
  for (const source of ['tmdb', 'custom', 'dandan']) {
    const entry = liveCases.find(item => item.source === source);
    assert.match(prepareLiveCase(entry).skipReason, /缺少配置/);
    const env = Object.fromEntries(entry.requires.map(key => [key, 'configured-value']));
    assert.equal(prepareLiveCase(entry, env).skipReason, null);
  }
  for (const source of ['xigua', 'sohu']) {
    assert.equal(prepareLiveCase(liveCases.find(item => item.source === source)).skipReason, null);
  }
});

test('Rex live skips dandan without both nonblank credentials, including explicit source selection', async () => {
  const [entry] = selectLiveCases('dandan');
  const cases = [
    [{}, ['DANDANPLAY_ACCOUNT', 'DANDANPLAY_PASSWORD']],
    [{ DANDANPLAY_ACCOUNT: 'fixture-account' }, ['DANDANPLAY_PASSWORD']],
    [{ DANDANPLAY_PASSWORD: 'fixture-password' }, ['DANDANPLAY_ACCOUNT']],
    [{ DANDANPLAY_ACCOUNT: ' ', DANDANPLAY_PASSWORD: 'fixture-password' }, ['DANDANPLAY_ACCOUNT']],
    [{ DANDANPLAY_ACCOUNT: 'fixture-account', DANDANPLAY_PASSWORD: '\t ' }, ['DANDANPLAY_PASSWORD']],
  ];
  for (const [env, missing] of cases) {
    const prepared = prepareLiveCase(entry, env);
    assert.equal(prepared.skipReason, `缺少配置：${missing.join(', ')}`);
    const results = await runLiveCases([prepared], () => assert.fail('Skipped dandan must not launch its harness or send requests'));
    assert.equal(results[0].status, 'skip');
  }
  const prepared = prepareLiveCase(entry, { DANDANPLAY_ACCOUNT: 'fixture-account', DANDANPLAY_PASSWORD: 'fixture-password' });
  assert.equal(prepared.skipReason, null);
  let executions = 0;
  await runLiveCases([prepared], async selected => {
    executions++;
    assert.equal(selected.source, 'dandan');
    return { source: selected.source, status: 'pass' };
  });
  assert.equal(executions, 1);
});

test('Rex live dandan credentials preserve their values, stay source-scoped, and are redacted', () => {
  const env = { DANDANPLAY_ACCOUNT: 'fixture@example.test', DANDANPLAY_PASSWORD: ' fixture#password &+= ' };
  const prepared = prepareLiveCase(selectLiveCases('dandan')[0], env);
  assert.deepEqual(prepared.params, { dandanplayAccount: env.DANDANPLAY_ACCOUNT, dandanplayPassword: env.DANDANPLAY_PASSWORD });
  for (const entry of liveCases.filter(entry => entry.source !== 'dandan')) {
    const params = prepareLiveCase(entry, env).params;
    assert.equal(params.dandanplayAccount, undefined);
    assert.equal(params.dandanplayPassword, undefined);
  }
  const secrets = Object.values(prepared.params);
  const report = redactLiveReport({ error: `${secrets[0]}:${secrets[1]}`, logs: [encodeURIComponent(secrets[1])] }, secrets);
  assert.deepEqual(report, { error: '[REDACTED]:[REDACTED]', logs: ['[REDACTED]'] });
});

test('Rex live explicitly selected vod and other remain skipped even with configured endpoints', () => {
  const selected = selectLiveCases('vod,other');
  for (const env of [{}, { VOD_SERVERS: 'example@https://example.test', OTHER_SERVER: 'https://example.test' }]) {
    for (const entry of selected) {
      const prepared = prepareLiveCase(entry, env);
      assert.equal(prepared.skipReason, entry.skipReason);
      assert.match(prepared.skipReason, /按测试策略跳过/);
    }
  }
});

test('Rex live credentials are scoped to the intended source', () => {
  const env = { TMDB_API_KEY: 'private-key', BILIBILI_COOKIE: 'private-cookie', CUSTOM_SOURCE_API_URL: 'https://example.test/secret', REX_JSC_TITLE_TMDB: '测试电影' };
  const tmdb = prepareLiveCase(liveCases.find(entry => entry.source === 'tmdb'), env);
  assert.deepEqual(tmdb.params, { tmdbApiKey: 'private-key' });
  assert.equal(tmdb.title, '测试电影');
  assert.deepEqual(prepareLiveCase(liveCases.find(entry => entry.source === 'tencent'), env).params, {});
  assert.equal(redactLiveText('private-key https://example.test/secret?token=private-key', ['private-key']), '[REDACTED] https://example.test/[redacted-path]');
});

test('Rex live JSON reports remain parseable after nested log and credential redaction', () => {
  const report = {
    results: [{ ok: false, count: 0, logs: ['{"image":"https://example.test/a?token=secret-value"}', 'secret-value'], missing: null }],
  };
  const text = JSON.stringify(redactLiveReport(report, ['secret-value']));
  assert.ok(!text.includes('secret-value'));
  assert.ok(!text.includes('?token='));
  const decoded = JSON.parse(text);
  assert.equal(decoded.results[0].ok, false);
  assert.equal(decoded.results[0].count, 0);
  assert.equal(decoded.results[0].missing, null);
  assert.equal(decoded.results[0].logs[0], '{"image":"https://example.test/[redacted-path]"}');
});

async function runScenario({ counts = [0, 2], error = false, errorAt = -1, invalid = false, malformedAt = -1, source = 'bilibili', episodeCounts, emptySearch = false, emptyDetail = false, emptySegments = false, env = {} } = {}) {
  const calls = [];
  const handlers = [];
  const initializedEnvs = [];
  const receivedParams = [];
  const originalInit = function(value) { initializedEnvs.push(value); return value; };
  const config = prepareLiveCase(liveCases.find(item => item.source === source), env);
  const makeSegments = values => values.map((count, index) => ({ type: config.platform, url: `https://example.test/${index}`, segment_start: index * 60, segment_end: (index + 1) * 60 }));
  let selectedCounts = counts;
  const response = segmentTime => {
    calls.push(segmentTime);
    context.__rexRequestDetails.push({ method: 'GET', host: 'example.test', path: '/comments', status: 200, bytes: 50 });
    if (error || segmentTime / 60 === errorAt) return { success: false, errorCode: 500, errorMessage: 'upstream error', count: 0, comments: [] };
    if (segmentTime / 60 === malformedAt) return { success: true, count: 0, comments: {} };
    const count = selectedCounts[segmentTime / 60];
    return { success: true, count, comments: Array.from({ length: count }, () => ({ p: '1,1,16777215', m: invalid ? '' : 'live comment' })) };
  };
  const context = vm.createContext({
    __rexLiveConfig: config,
    __rexJsc: {},
    __rexPreGlobals: {},
    __rexGlobals: () => ({}),
    __rexRequestDetails: [],
    simplized: value => value,
    Globals: { init: originalInit, logBuffer: [] },
    searchDanmu: async params => {
      receivedParams.push(params);
      context.Globals.init({ SOURCE_ORDER: params.sourceOrder });
      handlers.push('searchDanmu');
      assert.equal(params.sourceOrder, config.source);
      assert.equal(params.title, config.title);
      return { animes: emptySearch ? [] : [{ animeId: 735, animeTitle: `${config.title}(2021)【剧集】` }] };
    },
    getDetailById: async params => {
      receivedParams.push(params);
      context.Globals.init({ SOURCE_ORDER: params.sourceOrder });
      handlers.push('getDetailById');
      assert.equal(params.animeId, 735);
      return emptyDetail ? [] : (episodeCounts || [counts]).map((value, index) => ({ episodeId: 913 + index }));
    },
    getCommentsById: async params => {
      receivedParams.push(params);
      context.Globals.init({ SOURCE_ORDER: params.sourceOrder });
      handlers.push('getCommentsById');
      assert.equal(params.commentId, 912 + params.episode);
      selectedCounts = episodeCounts ? episodeCounts[params.episode - 1] : counts;
      return emptySegments ? [] : makeSegments(selectedCounts);
    },
    getDanmuWithSegmentTime: async params => {
      receivedParams.push(params);
      context.Globals.init({ SOURCE_ORDER: params.sourceOrder });
      handlers.push('getDanmuWithSegmentTime');
      assert.equal(params.sourceOrder, config.source);
      return response(params.segmentTime);
    },
    getSourceByKey: () => assert.fail('full-chain must not call source methods directly'),
    getSegmentComment: () => assert.fail('full-chain must use the Forward timeline handler'),
  });
  await vm.runInContext(scenario, context, { timeout: 3000 });
  assert.equal(context.Globals.init, originalInit);
  return { data: JSON.parse(context.__rexJsc.output), calls, handlers, config, initializedEnvs, receivedParams };
}

test('Rex live passes dandan credentials to every public handler without overriding Globals.init', async () => {
  const env = { DANDANPLAY_ACCOUNT: 'fixture@example.test', DANDANPLAY_PASSWORD: ' fixture#password ' };
  const result = await runScenario({ source: 'dandan', counts: [2], env });
  assertLiveResult(result.data, result.config);
  assert.equal(result.initializedEnvs.length, 4);
  for (const initialized of result.initializedEnvs) {
    assert.deepEqual(initialized, { SOURCE_ORDER: 'dandan' });
  }
  for (const params of result.receivedParams) {
    assert.equal(params.dandanplayAccount, env.DANDANPLAY_ACCOUNT);
    assert.equal(params.dandanplayPassword, env.DANDANPLAY_PASSWORD);
  }
  assert.equal((await runScenario({ source: 'dandan', error: true, env })).data.ok, false);
  const missing = await runScenario({ source: 'dandan' });
  assert.equal(missing.data.ok, false);
  assert.deepEqual(missing.handlers, []);
  const other = await runScenario({ source: 'xigua', counts: [2], env });
  for (const initialized of other.initializedEnvs) assert.deepEqual(initialized, { SOURCE_ORDER: 'xigua' });
  for (const params of other.receivedParams) {
    assert.equal(params.dandanplayAccount, undefined);
    assert.equal(params.dandanplayPassword, undefined);
  }
});

test('Rex live checks later segments only after a successful empty response', async () => {
  const { data, calls, config } = await runScenario();
  assert.equal(data.ok, true);
  assert.equal(data.finalCount, 2);
  assert.deepEqual(calls, [0, 60]);
  assertLiveResult(data, config);
});

test('Rex live upgraded sources pass selected anime and episode IDs through all four Forward handlers', async () => {
  for (const source of upgradedSources) {
    const { data, handlers, config } = await runScenario({ source, counts: [2] });
    assertLiveResult(data, config);
    assert.deepEqual(handlers, ['searchDanmu', 'getDetailById', 'getCommentsById', 'getDanmuWithSegmentTime']);
  }
});

test('Rex live does not fall back to fixed links when search, detail or segments fail', async () => {
  for (const source of upgradedSources) {
    for (const [failure, stage, handlerCount] of [['emptySearch', 'searchDanmu', 1], ['emptyDetail', 'getDetailById', 2], ['emptySegments', 'getCommentsById', 3]]) {
      const { data, handlers, calls } = await runScenario({ source, [failure]: true });
      assert.equal(data.ok, false);
      assert.equal(data.stage, stage);
      assert.equal(handlers.length, handlerCount);
      assert.deepEqual(calls, []);
    }
  }
});

test('Rex live rejects empty data, API errors, and invalid comment bodies', async () => {
  for (const options of [{ counts: [0, 0] }, { error: true }, { invalid: true, counts: [2] }]) {
    const { data, config, calls } = await runScenario(options);
    assert.equal(data.ok, false);
    assert.throws(() => assertLiveResult(data, config), /failed at/);
    if (options.error) assert.deepEqual(calls, [0]);
  }
});

test('Rex live rejects results with no network request or wrong platform', async () => {
  const { data, config } = await runScenario();
  assert.throws(() => assertLiveResult({ ...data, requestDetails: [] }, config), /network response/);
  assert.throws(() => assertLiveResult({ ...data, segmentTypes: ['other_server'] }, config), /platform/);
  assert.throws(() => assertLiveResult({ ...data, commentRequestCount: 0 }, config), /real HTTP request/);
});

test('Rex live 3+3 sampling stops on first nonempty segment and marks fallback only after three empties', async () => {
  for (const source of ['bilibili', 'tencent']) {
    for (let hitIndex = 0; hitIndex < 6; hitIndex++) {
      const counts = Array(8).fill(0);
      counts[hitIndex] = 2;
      const { data, calls } = await runScenario({ counts, source });
      assert.equal(data.ok, true);
      assert.equal(calls.length, hitIndex + 1);
      assert.equal(data.segmentFallbacks, hitIndex >= 3 ? 1 : 0);
      assert.deepEqual(data.segmentAttempts.map(item => item.samplingPhase), calls.map((value, index) => index < 3 ? 'probe' : 'fallback'));
    }
  }
});

test('Rex live does not fetch segment seven or compensate for API and malformed-response errors', async () => {
  for (const source of ['bilibili', 'tencent']) {
    const { data, calls } = await runScenario({ counts: [0, 0, 0, 0, 0, 0, 2], source });
    assert.equal(data.ok, false);
    assert.equal(calls.length, 6);
    for (const failure of [{ errorAt: 2 }, { malformedAt: 2 }]) {
      const result = await runScenario({ counts: [0, 0, 0, 2], source, ...failure });
      assert.equal(result.data.ok, false);
      assert.equal(result.calls.length, 3);
      assert.equal(result.data.segmentFallbacks, 0);
    }
  }
});

test('Rex live caps samples by available segments and preserves xigua and Animeko limits', async () => {
  const short = await runScenario({ counts: [0] });
  assert.equal(short.calls.length, 1);
  assert.equal(short.data.segmentFallbacks, 0);
  const xigua = await runScenario({ source: 'xigua', counts: [0, 0, 2] });
  assert.equal(xigua.data.ok, false);
  assert.equal(xigua.calls.length, 2);
  assert.equal(xigua.data.segmentFallbacks, 0);
  const emptyEpisode = [0, 0, 0, 0, 0, 0, 2];
  const animeko = await runScenario({ source: 'animeko', episodeCounts: [emptyEpisode, emptyEpisode, [0, 0, 0, 2], [2]] });
  assert.equal(animeko.data.ok, true);
  assert.equal(animeko.calls.length, 16);
  assert.equal(animeko.data.segmentFallbacks, 3);
  assert.equal(animeko.data.segmentAttempts.at(-1).episode, 3);
  const allEmpty = await runScenario({ source: 'animeko', episodeCounts: [emptyEpisode, emptyEpisode, emptyEpisode, [2]] });
  assert.equal(allEmpty.data.ok, false);
  assert.equal(allEmpty.calls.length, 18);
  assert.equal(allEmpty.data.segmentAttempts.at(-1).episode, 3);
});

test('Rex JSC launchers stay outside Node default test discovery', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.test, 'node --test --test-concurrency=1');
  assert.equal(pkg.scripts['test:rex-jsc'], 'node forward/rex-jsc-check.mjs');
  assert.equal(pkg.scripts['test:rex-jsc:live'], 'node forward/rex-jsc-check.mjs --live');
  for (const name of ['rex-jsc-check.mjs', 'rex-jsc-cases.mjs', 'rex-jsc-harness.swift', 'rex-jsc-live-scenario.js', 'rex-jsc-runner.mjs']) {
    assert.ok(fs.existsSync(new URL(`../../forward/${name}`, import.meta.url)));
    assert.ok(!fs.existsSync(new URL(`../../scripts/${name}`, import.meta.url)));
  }
  assert.ok(!/^test[-.]|\.test\./.test('rex-jsc-check.mjs'));
});
