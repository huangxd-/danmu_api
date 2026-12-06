import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const account = 'fixture@example.test';
const password = ' fixture#password &+="quoted" ';
const token = 'fixture-login-token';
const title = '配置回归';
const animeId = 17617;
const episodeId = 176170001;
const comments = [{ cid: 1, p: '28,1,16777215,fixture', m: '配置与构建正常' }];
const detail = {
  animeId,
  animeTitle: title,
  type: 'tvseries',
  typeDescription: 'TV动画',
  titles: [{ language: '主标题', title }],
  metadata: ['放送开始: 2020年1月1日'],
  relateds: [],
  episodes: [
    { episodeId, episodeTitle: '第1话', episodeNumber: '1', airDate: '2020-01-01' },
    { episodeId: 176170002, episodeTitle: '第2话', episodeNumber: '2', airDate: '2020-01-08' },
  ],
};

function createRuntime(bundle, options = {}) {
  const storage = new Map();
  const traces = [];
  const calls = [];
  const consoleMessages = [];
  const response = data => ({ status: 200, data });
  const context = vm.createContext({
    console: Object.fromEntries(['info', 'log', 'warn', 'error', 'debug'].map(level => [level, (...values) => consoleMessages.push(values.join(' '))])),
    Widget: {
      storage: { get: key => storage.get(key) ?? null, set: (key, value) => storage.set(key, value), remove: key => storage.delete(key), clear: () => storage.clear() },
      http: {
        get: async (url, requestOptions = {}) => {
          const request = new URL(url);
          calls.push({ method: 'GET', host: request.host, path: request.pathname, headers: requestOptions.headers });
          if (request.host === 'api.danmaku.weeblify.app') {
            const path = request.searchParams.get('path');
            if (path.startsWith('/v2/search/anime')) {
              return response({ animes: [{ animeId, animeTitle: title, type: 'tvseries', typeDescription: 'TV动画', startDate: '2020-01-01' }] });
            }
            if (path === `/v2/bangumi/${animeId}`) return response({ bangumi: options.fallback ? { ...detail, episodes: [] } : detail });
            if (path.startsWith(`/v2/comment/${episodeId}`)) return response({ comments });
          }
          if (request.host === 'nipaplay.aimes-soft.com') {
            assert.equal(requestOptions.headers.Authorization, `Bearer ${token}`);
            if (request.pathname.endsWith(`/bangumi/${animeId}`)) return response({ bangumi: detail });
            if (request.pathname.endsWith(`/comment/${episodeId}`)) {
              assert.equal(requestOptions.allow_redirects, false);
              assert.deepEqual(Array.from(requestOptions.validStatusCodes), [200, 302, 401]);
              return { status: 302, data: '', headers: { location: `https://native.test/comments/${episodeId}?urls=${encodeURIComponent('https://www.bilibili.com/video/fixture')}&shift=0` } };
            }
          }
          if (request.host === 'native.test') return response({ comments });
          assert.fail(`Unexpected GET ${request.host}${request.pathname}`);
        },
        post: async (url, body, requestOptions = {}) => {
          const request = new URL(url);
          if (request.host === 'trace.test') {
            traces.push(JSON.parse(body));
            return response({});
          }
          calls.push({ method: 'POST', host: request.host, path: request.pathname });
          assert.equal(request.host, 'nipaplay.aimes-soft.com');
          assert.equal(request.pathname, '/dandanplay/api/v2/login');
          assert.deepEqual(JSON.parse(body), { userName: account, password });
          assert.equal(requestOptions.headers['Content-Type'], 'application/json');
          return response({ token, tokenExpireTime: '2099-01-01', code: 'LOGIN_CODE_MUST_NOT_BE_LOGGED'.repeat(5) });
        },
      },
    },
  });
  vm.runInContext(bundle, context, { timeout: 5000 });
  vm.runInContext('Date.now = () => Date.UTC(2026, 10, 29)', context);
  return { context, storage, traces, calls, consoleMessages };
}

function assertCredentials(context, credentials) {
  const actual = vm.runInContext('({ account: Globals.envs.dandanplayAccount, password: Globals.envs.dandanplayPassword })', context);
  const expectedAccount = credentials.dandanplayAccount?.trim() ? credentials.dandanplayAccount : '';
  const expectedPassword = credentials.dandanplayPassword?.trim() ? credentials.dandanplayPassword : '';
  assert.equal(actual.account, expectedAccount);
  assert.equal(actual.password, expectedPassword);
}

test('Forward dandan uses public credential params and optional Bangumi Data in both bundles', async suite => {
  for (const debug of [false, true]) {
    execFileSync(process.execPath, ['build-forward-widget.js', ...(debug ? ['--debug'] : [])], { cwd: new URL('../../', import.meta.url), stdio: 'pipe', timeout: 30000 });
    const bundle = await fs.readFile(new URL(`../../dist/logvar-danmu${debug ? '.debug' : ''}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(bundle, /^import\s/m);
    assert.doesNotMatch(bundle, /bangumi-data-cache\.json/);
    for (const fixture of [
      { name: 'authenticated', credentials: { dandanplayAccount: account, dandanplayPassword: password } },
      { name: 'detail fallback', credentials: { dandanplayAccount: account, dandanplayPassword: password }, fallback: true },
      { name: 'anonymous', credentials: {} },
      { name: 'account only', credentials: { dandanplayAccount: account } },
      { name: 'password only', credentials: { dandanplayPassword: password } },
      { name: 'blank account', credentials: { dandanplayAccount: '  ', dandanplayPassword: password } },
      { name: 'blank password', credentials: { dandanplayAccount: account, dandanplayPassword: '\t ' } },
    ]) {
      await suite.test(`${debug ? 'debug' : 'release'} ${fixture.name}`, async () => {
        const runtime = createRuntime(bundle, fixture);
        const { context, calls } = runtime;
        for (const key of ['dandanplayAccount', 'dandanplayPassword']) {
          const definition = context.WidgetMetadata.globalParams.find(param => param.name === key);
          assert.equal(definition.type, 'input');
          assert.equal(definition.value, '');
        }
        const originalInit = vm.runInContext('Globals.init', context);
        const params = { title, type: 'tv', season: 1, episode: 1, sourceOrder: 'dandan', ...fixture.credentials, ...(debug ? { debugEndpoint: 'https://trace.test' } : {}) };
        const search = await context.searchDanmu(params);
        assertCredentials(context, fixture.credentials);
        assert.equal(search.animes.length, 1);
        const episodes = await context.getDetailById({ ...params, animeId: search.animes[0].animeId });
        assertCredentials(context, fixture.credentials);
        assert.equal(episodes.length, 2);
        const segments = await context.getCommentsById({ ...params, commentId: episodes[0].episodeId });
        assertCredentials(context, fixture.credentials);
        assert.equal(segments.length, 1);
        const result = await context.getDanmuWithSegmentTime({ ...params, segmentTime: 0 });
        assertCredentials(context, fixture.credentials);
        assert.equal(result.count, 1);
        assert.equal(result.comments[0].m, comments[0].m);
        assert.equal(vm.runInContext('Globals.init', context), originalInit);
        const authenticated = Boolean(fixture.credentials.dandanplayAccount?.trim() && fixture.credentials.dandanplayPassword?.trim());
        assert.equal(calls.filter(call => call.path === '/dandanplay/api/v2/login').length, authenticated ? 1 : 0);
        assert.equal(calls.some(call => call.host === 'native.test'), authenticated);
        assert.equal(calls.some(call => call.path === `/dandanplay/api/v2/bangumi/${animeId}`), !!fixture.fallback);
        for (const call of calls.filter(call => call.host === 'native.test' || call.host === 'api.danmaku.weeblify.app')) {
          assert.equal(call.headers?.Authorization, undefined);
        }
        if (debug) {
          const redacted = vm.runInContext(`redactForwardTraceValue({dandanplayAccount: "private-account", dandanplayPassword: "private-password", userName: "private-user", token: "private-token"})`, context);
          assert.ok(Object.values(redacted).every(value => value === '[REDACTED]'));
        }
        const exposed = JSON.stringify({ traces: runtime.traces, cache: [...runtime.storage], console: runtime.consoleMessages });
        for (const secret of [account, password, token, 'LOGIN_CODE_MUST_NOT_BE_LOGGED']) {
          assert.ok(!exposed.includes(secret));
          assert.ok(!exposed.includes(JSON.stringify(secret).slice(1, -1)));
        }
        if (debug) {
          const starts = runtime.traces.filter(trace => trace.eventType === 'handlerStart');
          assert.equal(starts.length, 4);
          if (fixture.credentials.dandanplayAccount) assert.equal(starts[0].params.dandanplayAccount, '[REDACTED]');
          if (fixture.credentials.dandanplayPassword) assert.equal(starts[0].params.dandanplayPassword, '[REDACTED]');
          if (authenticated) {
            context.failureText = `failure for ${account} ${password} ${encodeURIComponent(password)}`;
            const safeError = vm.runInContext('redactForwardTraceValue({ message: failureText })', context);
            assert.equal(safeError.message, 'failure for [REDACTED] [REDACTED] [REDACTED]');
            context.Widget.http.get = async () => { throw new Error(context.failureText); };
            await context.searchDanmu(params);
            const failedOutput = JSON.stringify({ traces: runtime.traces, cache: [...runtime.storage], console: runtime.consoleMessages });
            for (const secret of [account, password, encodeURIComponent(password)]) {
              assert.ok(!failedOutput.includes(secret));
              assert.ok(!failedOutput.includes(JSON.stringify(secret).slice(1, -1)));
            }
          }
        }
        await context.getCommentsById({ sourceOrder: 'sohu' });
        assertCredentials(context, {});
      });
    }
  }
});
