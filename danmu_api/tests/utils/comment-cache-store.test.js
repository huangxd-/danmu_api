import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { decodeCachedComments } from '../../utils/comment-cache-bundle.js';
import { createHash } from 'node:crypto';
import { Globals } from '../../configs/globals.js';
import { handleRequestWithTrace } from '../../worker.js';
import { handleClearCache } from '../../apis/system-api.js';
import {
  buildFormatCacheKey,
  getCommentCacheEntry,
  setCommentCache,
  clearCommentCache,
  getCommentCacheEpoch,
  getFormattedCommentCache,
} from '../../utils/cache-util.js';
import {
  clearPersistedCommentCache,
  getCommentCacheWithL2,
  getCommentCacheStateWithL2,
  getFormattedCommentCacheWithL2,
  readPersistedFormattedCache,
  writePersistedCommentCache,
  writePersistedFormattedCache,
} from '../../utils/comment-cache-store.js';
import {
  clearPendingDanAnyUpgrades,
  waitForPendingDanAnyUpgrades,
  setHostResourceProfileForTest,
  setMemoryUsageForTest,
} from '../../utils/dan-any.js';
import { formatDanmuResponse } from '../../utils/danmu-util.js';
import { setUpstashEphemeral } from '../../utils/redis-util.js';
import { resolveCommentCacheKey } from '../../apis/dandan-api.js';
import TencentSource from '../../sources/tencent.js';
import { MockRequest, resetSearchState, urlPrefix } from '../helpers/context.js';

test('显式 dual 通用文件缓存 L2：仅持久化 Full 级 gzip 弹幕与格式产物，重启清空内存后直接命中 Full 且支持清理', async context => {
  const originalCwd = process.cwd();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-comment-l2-file-'));
  await fs.mkdir(path.join(tempDir, '.cache'), { recursive: true });
  process.chdir(tempDir);

  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    await clearPersistedCommentCache();
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
    resetSearchState();
  });

  let fetchCount = 0;
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    fetchCount += 1;
    return Array.from({ length: 40 }, (_, i) => ({
      id: String(1000 + i),
      time_offset: String(1000 + i * 500),
      content: `磁盘L2弹幕内容测试_${i}`,
      up_count: '3',
      content_style: '{"color":"ffffff"}',
    }));
  });

  const videoUrl = 'https://v.qq.com/x/cover/filel2test/ep1.html';
  const env = {
    DAN_ANY_MODE: 'dual', // 测试 Full 后台升级及 L2 持久化，显式选择 dual。
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    COMMENT_CACHE_MINUTES: '5',
    LOCAL_CACHE_ENABLED: 'true',
    CONVERT_COLOR: 'default',
  };

  const res1 = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=xml`),
    env,
    'node',
    'file-l2-ip',
  );
  assert.equal(res1.status, 200);
  assert.equal(fetchCount, 1);

  // 前台 Lite 阶段尚未写入磁盘 L2
  const cacheSubDir = path.join(tempDir, '.cache', 'comment-cache');
  const existsBeforeUpgrade = await fs.readdir(cacheSubDir).catch(() => []);
  assert.equal(existsBeforeUpgrade.length, 0, 'Lite 临时阶段不应写入磁盘 L2');

  await waitForPendingDanAnyUpgrades();

  const filesAfterUpgrade = (await fs.readdir(cacheSubDir)).filter(f => f.endsWith('.gz'));
  assert.equal(filesAfterUpgrade.length, 4, '应落盘 Full 原始缓存及 V3、JSON、XML 预热结果');

  // 校验落盘文件确实经过 gzip 压缩（0x1f 0x8b）
  for (const name of filesAfterUpgrade) {
    const buf = await fs.readFile(path.join(cacheSubDir, name));
    assert.equal(buf[0], 0x1f, `${name} 应为 gzip 格式`);
    assert.equal(buf[1], 0x8b, `${name} 应为 gzip 格式`);
  }

  // 模拟进程重启：清空 L1 内存缓存
  Globals.commentCache = new Map();
  const res2 = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=xml`),
    env,
    'node',
    'file-l2-ip',
  );
  const xml2 = await res2.text();
  assert.equal(fetchCount, 1, 'L2 文件缓存命中后不应再次抓取上游');
  assert.match(xml2, /磁盘L2弹幕内容测试_0/);

  const cacheKey = resolveCommentCacheKey(videoUrl);
  assert.equal(getCommentCacheEntry(cacheKey)?.tier, 'full');
  assert.equal(getFormattedCommentCache(cacheKey, 'xml')?.tier, 'full');

  // 校验二进制格式产物（Uint8Array）在 L2 磁盘往返无损
  const binSample = { type: 'binary', filename: 'bili.pb', data: new Uint8Array([1, 2, 3, 4, 255]) };
  assert.equal(await writePersistedFormattedCache(cacheKey, 'bili.pb', binSample), true);
  const binRestored = await readPersistedFormattedCache(cacheKey, 'bili.pb');
  assert.equal(binRestored?.type, 'binary');
  assert.equal(binRestored?.filename, 'bili.pb');
  assert.deepEqual(Array.from(binRestored.data), [1, 2, 3, 4, 255]);

  // 清理 commentCache 时同步删除磁盘 .cache/comment-cache/*.gz
  const clearRes = await handleClearCache({ json: async () => ({ items: ['commentCache'] }) });
  assert.equal(clearRes.status, 200);
  const remaining = (await fs.readdir(cacheSubDir)).filter(f => f.endsWith('.gz'));
  assert.equal(remaining.length, 0, '清理 commentCache 后磁盘 L2 应被清空');
});

test('显式 dual Upstash Redis L2：仅持久化 Full 级 gzip+EX 缓存，跨实例命中自动回填 Full，超限跳过且支持前缀清理', async context => {
  const store = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, bodyLen: body.length });
      res.setHeader('content-type', 'application/json');

      if (req.url === '/ping') {
        res.end(JSON.stringify({ result: 'PONG' }));
        return;
      }
      if (req.url === '/pipeline') {
        const cmds = JSON.parse(body);
        const results = cmds.map(cmd => {
          const op = String(cmd[0]).toUpperCase();
          if (op === 'GET') {
            return { result: store.has(cmd[1]) ? store.get(cmd[1]).value : null };
          }
          if (op === 'SCAN') {
            const pattern = String(cmd[3] || '*').replace(/\*$/, '');
            const matched = [...store.keys()].filter(k => k.startsWith(pattern));
            return { result: ['0', matched] };
          }
          if (op === 'DEL') {
            let count = 0;
            for (const k of cmd.slice(1)) {
              if (store.delete(k)) count++;
            }
            return { result: count };
          }
          return { result: 'OK' };
        });
        res.end(JSON.stringify(results));
        return;
      }
      if (req.url.startsWith('/get/')) {
        const key = decodeURIComponent(req.url.slice(5));
        res.end(JSON.stringify({ result: store.has(key) ? store.get(key).value : null }));
        return;
      }
      if (req.url.startsWith('/set/')) {
        const [rawPath, query = ''] = req.url.slice(5).split('?');
        const key = decodeURIComponent(rawPath);
        const params = new URLSearchParams(query);
        const ex = Number(params.get('EX') || '0');
        store.set(key, { value: body, ex });
        res.end(JSON.stringify({ result: 'OK' }));
        return;
      }
      res.end(JSON.stringify({ result: null }));
    });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const redisUrl = `http://127.0.0.1:${server.address().port}`;

  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    resetSearchState();
    Globals.redisValid = false;
  });

  let fetchCount = 0;
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    fetchCount += 1;
    return Array.from({ length: 30 }, (_, i) => ({
      id: String(2000 + i),
      time_offset: String(2000 + i * 400),
      content: `Upstash全量弹幕_${i}`,
      up_count: '2',
      content_style: '{"color":"00ff00"}',
    }));
  });

  const videoUrl = 'https://v.qq.com/x/cover/upstashl2/ep1.html';
  const env = {
    DAN_ANY_MODE: 'dual', // 测试 Full 后台升级及 L2 持久化，显式选择 dual。
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    COMMENT_CACHE_MINUTES: '4',
    COMMENT_CACHE_PREWARM_FORMATS: 'ass',
    LOCAL_CACHE_ENABLED: 'false',
    UPSTASH_REDIS_REST_URL: redisUrl,
    UPSTASH_REDIS_REST_TOKEN: 'test-token',
    CONVERT_COLOR: 'default',
  };

  const waited = [];
  const res1 = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=ass`),
    env,
    'cloudflare',
    'upstash-ip',
    { waitUntil(p) { waited.push(p); } },
  );
  assert.equal(res1.status, 200);
  assert.equal(fetchCount, 1);

  // Lite 前台阶段尚未向 Upstash 写临时弹幕数据
  const danmuKeysBefore = [...store.keys()].filter(k => k.startsWith('danmu:v1:'));
  assert.equal(danmuKeysBefore.length, 0, 'Lite 阶段不应写入 Upstash Redis');

  await Promise.allSettled(waited);
  await waitForPendingDanAnyUpgrades();

  const danmuEntriesAfter = [...store.entries()].filter(([k]) => k.startsWith('danmu:v1:'));
  assert.equal(danmuEntriesAfter.length, 3, 'Full 完成后应写入弹幕、V3 与配置为预热的 ASS');
  for (const [key, entry] of danmuEntriesAfter) {
    assert.ok(key.startsWith('danmu:v1:'), key);
    if (key.startsWith('danmu:v1:c:')) {
      assert.ok(entry.ex >= 86400, '弹幕本体物理 TTL 应按兜底保留窗口延长（≥ 24h）');
    } else {
      assert.equal(entry.ex, 240, '格式缓存 TTL 应与 COMMENT_CACHE_MINUTES=4 一致');
    }
    assert.ok(entry.value.startsWith('gz:'), '写入 Upstash 的值应启用 gzip 压缩');
  }

  // 模拟冷启动 / 另一边缘实例：清空 L1 内存，从 Upstash L2 直接命中 Full
  Globals.commentCache = new Map();
  const res2 = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=ass`),
    env,
    'cloudflare',
    'upstash-ip',
  );
  const ass2 = await res2.text();
  assert.equal(fetchCount, 1, 'Upstash L2 命中后不应重复抓取上游');
  assert.match(ass2, /Upstash全量弹幕_0/);

  const cacheKey = resolveCommentCacheKey(videoUrl);
  assert.equal(getCommentCacheEntry(cacheKey)?.tier, 'full');
  const assKey = buildFormatCacheKey('ass', Globals.envs);
  assert.equal(getFormattedCommentCache(cacheKey, assKey)?.tier, 'full');

  // 体积保护：超出 768 KiB 上限时安全跳过写入
  const oversized = await setUpstashEphemeral('danmu:v1:oversized', 'a'.repeat(800 * 1024), 180);
  assert.equal(oversized, false);
  assert.equal(store.has('danmu:v1:oversized'), false);

  // 清理 commentCache 时同步 SCAN+DEL Upstash danmu:v1:* 键
  const clearRes = await handleClearCache({ json: async () => ({ items: ['commentCache'] }) });
  assert.equal(clearRes.status, 200);
  const danmuKeysCleared = [...store.keys()].filter(k => k.startsWith('danmu:v1:'));
  assert.equal(danmuKeysCleared.length, 0, '清理 commentCache 后 Upstash danmu:v1:* 键应全部清空');

  // 同一 Upstash 模拟跨实例 Lite → Full：低阶写入独立 namespace，
  // 即使迟于高阶写入，也不能将 Full 原始弹幕或格式覆盖。
  const tierRequest = async mode => {
    const response = await handleRequestWithTrace(
      new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=ass`),
      { ...env, DAN_ANY_MODE: mode }, 'cloudflare', 'upstash-ip',
    );
    assert.equal(response.status, 200);
    await waitForPendingDanAnyUpgrades();
  };
  await tierRequest('lite');
  assert.equal(fetchCount, 2);
  assert.equal(getCommentCacheEntry(cacheKey).tier, 'lite');
  assert.equal(getFormattedCommentCache(cacheKey, assKey).tier, 'lite');
  assert.equal([...store.keys()].filter(k => k.startsWith('danmu:v1:') && k.endsWith('-lite')).length, 3);
  Globals.commentCache = new Map();
  await tierRequest('lite');
  assert.equal(fetchCount, 2, 'Lite 冷启动无需重抓');
  await tierRequest('full');
  assert.equal(fetchCount, 3, '显式 Full 必须重抓 Lite 原始数据');
  const fullRevision = getCommentCacheEntry(cacheKey).revision;
  const latestLite = [{ p: '1.00,1,16777215', m: 'late-lite' }];
  await Promise.all([
    writePersistedCommentCache(cacheKey, latestLite, { tier: 'lite', revision: 'remote-lite' }),
    writePersistedFormattedCache(cacheKey, assKey, { type: 'text', data: 'late-lite' },
      { tier: 'lite', revision: 'remote-lite' }),
  ]);
  Globals.commentCache = new Map();
  await tierRequest('lite');
  assert.equal(fetchCount, 3, 'Full 冷启动优先于较晚写入的 Lite');
  assert.equal(getCommentCacheEntry(cacheKey).revision, fullRevision);
  assert.equal(getFormattedCommentCache(cacheKey, assKey).tier, 'full');

  // Redis 也保留此前 Full 的物理 TTL；逻辑过期后新 Lite 可正常晋级。
  const fullKey = [...store.keys()].find(k => k.startsWith('danmu:v1:c:') && !k.endsWith('-lite'));
  const old = store.get(fullKey);
  const payload = JSON.parse(gunzipSync(Buffer.from(old.value.slice(3), 'base64')));
  payload.ts = Date.now() - 5 * 60_000;
  old.value = 'gz:' + gzipSync(JSON.stringify(payload)).toString('base64');
  Globals.commentCache = new Map();
  assert.deepEqual(await getCommentCacheWithL2(cacheKey), latestLite);
  assert.equal(getCommentCacheEntry(cacheKey).tier, 'lite');
  assert.equal((await getFormattedCommentCacheWithL2(cacheKey, assKey)).result.data, 'late-lite');
  await clearPersistedCommentCache();
  assert.equal([...store.keys()].filter(k => k.startsWith('danmu:v1:')).length, 0);
});

test('L2 过期或低于 COMMENT_CACHE_MIN_COUNT 时自动忽略，不回填无效数据', async context => {
  const originalCwd = process.cwd();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-comment-l2-guard-'));
  await fs.mkdir(path.join(tempDir, '.cache'), { recursive: true });
  process.chdir(tempDir);

  resetSearchState();
  context.after(async () => {
    await clearPersistedCommentCache();
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
    resetSearchState();
  });

  Globals.init({
    LOG_LEVEL: 'error',
    COMMENT_CACHE_MINUTES: '5',
    COMMENT_CACHE_MIN_COUNT: '0',
    LOCAL_CACHE_ENABLED: 'true',
  });
  Globals.deployPlatform = 'node';
  Globals.localCacheValid = true;

  const key = 'https://example.test/small-ep';
  assert.equal(await writePersistedCommentCache(key, [{ p: '1.00,1,16777215', m: '仅一条' }]), true);

  // 提高最小条数阈值至 100 后，L2 应忽略仅 1 条的旧缓存
  Globals.commentCache = new Map();
  Globals.init({
    LOG_LEVEL: 'error',
    COMMENT_CACHE_MINUTES: '5',
    COMMENT_CACHE_MIN_COUNT: '100',
    LOCAL_CACHE_ENABLED: 'true',
  });
  Globals.deployPlatform = 'node';
  Globals.localCacheValid = true;

  assert.equal(await getCommentCacheWithL2(key), null);

  // 关闭 COMMENT_CACHE_PERSIST 时不读写磁盘 L2
  Globals.init({
    LOG_LEVEL: 'error',
    COMMENT_CACHE_MINUTES: '5',
    COMMENT_CACHE_MIN_COUNT: '0',
    LOCAL_CACHE_ENABLED: 'true',
    COMMENT_CACHE_PERSIST: 'false',
  });
  Globals.deployPlatform = 'node';
  Globals.localCacheValid = true;
  assert.equal(await getCommentCacheWithL2(key), null);
  assert.equal(await writePersistedCommentCache('https://example.test/disabled-persist', [{ p: '1.00,1,16777215', m: '禁用持久化' }]), false);
});

test('弹幕缓存过期后先保留，上游异常/空/低条数时回退旧弹幕，恢复后正常覆盖更新', async context => {
  const originalCwd = process.cwd();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-stale-fallback-'));
  await fs.mkdir(path.join(tempDir, '.cache'), { recursive: true });
  process.chdir(tempDir);

  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    await clearPersistedCommentCache();
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
    resetSearchState();
  });

  let mode = 'initial';
  let fetches = 0;
  let resumeRefresh;
  const refreshGate = new Promise(resolve => { resumeRefresh = resolve; });
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    fetches += 1;
    if (mode === 'initial') {
      return Array.from({ length: 120 }, (_, i) => ({
        id: String(3000 + i),
        time_offset: String(1000 + i * 200),
        content: `旧版可靠弹幕_${i}`,
        up_count: '2',
        content_style: '{"color":"ffffff"}',
      }));
    }
    if (mode === 'error') {
      await refreshGate;
      throw new Error('upstream timeout');
    }
    if (mode === 'low') {
      return [{
        id: '4001',
        time_offset: '1000',
        content: '残缺低条数弹幕',
        up_count: '1',
        content_style: '{"color":"ffffff"}',
      }];
    }
    return Array.from({ length: 130 }, (_, i) => ({
      id: String(5000 + i),
      time_offset: String(1000 + i * 200),
      content: `全新刷新弹幕_${i}`,
      up_count: '5',
      content_style: '{"color":"00ff00"}',
    }));
  });

  context.mock.method(TencentSource.prototype, 'getEpisodeDanmuSegments', async () => ({ duration: 90, segmentList: [] }));
  const videoUrl = 'https://v.qq.com/x/cover/stalefallback/ep1.html';
  const env = {
    DAN_ANY_MODE: 'dual', // 测试 Full 后台升级及 L2 持久化，显式选择 dual。
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '100',
    COMMENT_CACHE_MINUTES: '3',
    LOCAL_CACHE_ENABLED: 'true',
    CONVERT_COLOR: 'default',
  };

  // 1. 首次拉取 120 条并落盘 L2
  const res1 = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env,
    'node',
    'stale-ip',
  );
  const body1 = await res1.json();
  assert.equal(body1.comments.length, 120);
  assert.equal(fetches, 1);
  await waitForPendingDanAnyUpgrades();

  // 2. 模拟缓存超过逻辑 TTL（L1 与磁盘 L2 均设为 10 分钟前），上游抛错时回退旧弹幕（至少有弹幕返回）
  const cacheKey = resolveCommentCacheKey(videoUrl);
  const entry = Globals.commentCache.get(cacheKey);
  const expiredTs = Date.now() - 10 * 60_000;
  entry.timestamp = expiredTs;
  entry.videoDuration = 90;
  const cacheSubDir = path.join(tempDir, '.cache', 'comment-cache');
  const { gzipSync, gunzipSync } = await import('node:zlib');
  for (const name of (await fs.readdir(cacheSubDir)).filter(f => f.startsWith('c-') && f.endsWith('.gz'))) {
    const filePath = path.join(cacheSubDir, name);
    const decoded = JSON.parse(gunzipSync(await fs.readFile(filePath)).toString('utf8'));
    decoded.ts = expiredTs;
    decoded.videoDuration = 90;
    await fs.writeFile(filePath, gzipSync(Buffer.from(JSON.stringify(decoded))));
  }
  mode = 'error';

  try {
    const responses = await Promise.all([1, 2].map(() => handleRequestWithTrace(
      new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json&duration=true`), env, 'node', 'stale-ip',
    )));
    for (const response of responses) {
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.count, 120);
      assert.equal(body.videoDuration, 90);
      assert.match(body.comments[0].m, /旧版可靠弹幕/);
    }
  } finally {
    resumeRefresh();
  }
  await waitForPendingDanAnyUpgrades();
  assert.equal(fetches, 2, '先返回旧快照，并发命中只触发一次刷新');

  const realNow = Date.now;
  let clockOffset = 0;
  context.mock.method(Date, 'now', () => realNow() + clockOffset);
  const duringCooldown = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env, 'node', 'other-ip',
  );
  assert.equal((await duringCooldown.json()).count, 120);
  await waitForPendingDanAnyUpgrades();
  assert.equal(fetches, 2, '刷新失败后的冷却按资源共享，不随客户端 IP 变化');

  // 3. 上游仅返回 1 条（低于 COMMENT_CACHE_MIN_COUNT=100）时也回退旧弹幕，且不覆盖旧快照
  clockOffset += 61_000;
  mode = 'low';
  const resLow = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env,
    'node',
    'stale-ip',
  );
  const bodyLow = await resLow.json();
  await waitForPendingDanAnyUpgrades();
  assert.equal(fetches, 3);
  assert.equal(bodyLow.comments.length, 120);
  assert.match(bodyLow.comments[0].m, /旧版可靠弹幕/);

  // 4. 上游恢复返回 130 条新弹幕时，覆盖更新缓存
  clockOffset += 61_000;
  mode = 'fresh';
  const resFresh = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env,
    'node',
    'stale-ip',
  );
  const bodyFresh = await resFresh.json();
  assert.equal(bodyFresh.comments.length, 120, '刷新成功前仍返回旧数据');
  await waitForPendingDanAnyUpgrades();
  assert.equal(fetches, 4);

  // 后续请求命中新缓存，不再触发上游请求
  const resHit = await handleRequestWithTrace(
    new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
    env,
    'node',
    'stale-ip',
  );
  const bodyHit = await resHit.json();
  assert.equal(fetches, 4);
  assert.equal(bodyHit.comments.length, 130);
});

test('高并发同视频弹幕请求通过 Single-Flight 合并，仅发起 1 次上游抓取', async context => {
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    resetSearchState();
  });

  let fetches = 0;
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    fetches += 1;
    await new Promise(resolve => setTimeout(resolve, 40));
    return Array.from({ length: 15 }, (_, i) => ({
      id: String(6000 + i),
      time_offset: String(1000 + i * 300),
      content: `高并发共享弹幕_${i}`,
      up_count: '1',
      content_style: '{"color":"ffffff"}',
    }));
  });

  const videoUrl = 'https://v.qq.com/x/cover/singleflight/ep1.html';
  const env = {
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    COMMENT_CACHE_MINUTES: '3',
    LOCAL_CACHE_ENABLED: 'false',
    CONVERT_COLOR: 'default',
  };

  const responses = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      handleRequestWithTrace(
        new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(videoUrl)}&format=json`),
        env,
        'node',
        `sf-ip-${idx}`,
      ),
    ),
  );

  assert.equal(fetches, 1, '10 个并发请求同视频只应触发 1 次上游抓取');
  for (const res of responses) {
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.comments.length, 15);
    assert.equal(body.comments[0].m, '高并发共享弹幕_0');
  }
});

test('Lite/auto 文件 L2 重启复用，显式 Full 重抓且 Full 在 Lite 模式下优先复用', async context => {
  const originalCwd = process.cwd();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-tier-switch-'));
  await fs.mkdir(path.join(tempDir, '.cache'), { recursive: true });
  process.chdir(tempDir);
  resetSearchState();
  clearPendingDanAnyUpgrades();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    await clearPersistedCommentCache();
    setHostResourceProfileForTest(null);
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
    resetSearchState();
  });
  setHostResourceProfileForTest({ tier: 'constrained', memoryLimitMB: 512, heapLimitMB: 4096, cpuCount: 1, runtime: 'node' });
  let fetches = 0;
  context.mock.method(TencentSource.prototype, 'getEpisodeDanmu', async () => {
    const generation = ++fetches;
    return Array.from({ length: 20 }, (_, i) => ({
      id: String(i), time_offset: String(1000 + i * 500), content: `fetch-${generation}-${i}`,
      up_count: '1', content_style: '{"color":"ffffff"}',
    }));
  });
  const url = 'https://v.qq.com/x/cover/l2tiers/ep1.html';
  const key = resolveCommentCacheKey(url);
  const env = {
    LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', COMMENT_CACHE_MIN_COUNT: '0',
    COMMENT_CACHE_MINUTES: '5', LOCAL_CACHE_ENABLED: 'true', CONVERT_COLOR: 'default',
  };
  const request = async mode => {
    const response = await handleRequestWithTrace(
      new MockRequest(`${urlPrefix}/api/v2/comment?url=${encodeURIComponent(url)}&format=xml`),
      { ...env, DAN_ANY_MODE: mode }, 'node', 'l2-tier-ip',
    );
    assert.equal(response.status, 200);
    const body = await response.text();
    await waitForPendingDanAnyUpgrades();
    return body;
  };
  assert.match(await request('lite'), /fetch-1-0/);
  const liteRevision = getCommentCacheEntry(key).revision;
  assert.equal(getCommentCacheEntry(key).tier, 'lite');
  assert.equal(getFormattedCommentCache(key, 'xml').tier, 'lite');
  const cacheDir = path.join(tempDir, '.cache', 'comment-cache');
  const liteFiles = (await fs.readdir(cacheDir)).filter(f => f.endsWith('.gz'));
  assert.equal(liteFiles.length, 4);
  for (const file of liteFiles) {
    const payload = JSON.parse(gunzipSync(await fs.readFile(path.join(cacheDir, file))));
    assert.equal(payload.tier, 'lite');
    assert.equal(payload.revision, liteRevision);
  }

  Globals.commentCache = new Map();
  assert.match(await request('auto'), /fetch-1-0/);
  assert.equal(fetches, 1);
  assert.equal(getCommentCacheEntry(key).revision, liteRevision);
  assert.equal(getFormattedCommentCache(key, 'xml').tier, 'lite');

  // 从 L2 读取时显式 Full 也只允许 Lite 作为失败兜底。
  Globals.init({ ...env, DAN_ANY_MODE: 'full' });
  Globals.commentCache = new Map();
  const fullMiss = await getCommentCacheStateWithL2(key);
  assert.equal(fullMiss.comments, null);
  assert.match(fullMiss.staleComments[0].m, /fetch-1-/);
  // 重建 Lite L1，再测试有现成 L1 的模式切换。
  assert.match(await request('lite'), /fetch-1-0/);
  assert.equal(fetches, 1);

  // Full 不得将已有 L1 Lite 当成完整原始数据。
  assert.match(await request('full'), /fetch-2-0/);
  assert.equal(fetches, 2);
  const fullRevision = getCommentCacheEntry(key).revision;
  assert.notEqual(fullRevision, liteRevision);
  assert.equal(getCommentCacheEntry(key).tier, 'full');
  assert.equal(getFormattedCommentCache(key, 'xml').tier, 'full');

  // 模拟旧实例低阶写入晚于 Full；不同 tier 的物理键隔离。
  const late = [{ p: '1.00,1,16777215', m: 'late-lite' }];
  await Promise.all([
    writePersistedCommentCache(key, late, { tier: 'lite', revision: 'late-lite-rev' }),
    writePersistedFormattedCache(key, 'xml', { type: 'text', data: 'late-lite' },
      { tier: 'lite', revision: 'late-lite-rev' }),
  ]);
  Globals.commentCache = new Map();
  assert.match(await request('lite'), /fetch-2-0/);
  assert.equal(fetches, 2);
  assert.equal(getCommentCacheEntry(key).revision, fullRevision);
  assert.equal(getFormattedCommentCache(key, 'xml').tier, 'full');

  // Full 逻辑过期，新的 Lite 仍可复用；旧格式必须不能串代。
  const fullRawName = (await fs.readdir(cacheDir)).find(f => /^c-[0-9a-f]{64}\.gz$/.test(f));
  const fullRawPath = path.join(cacheDir, fullRawName);
  const fullPayload = JSON.parse(gunzipSync(await fs.readFile(fullRawPath)));
  fullPayload.ts = Date.now() - 6 * 60_000;
  await fs.writeFile(fullRawPath, gzipSync(JSON.stringify(fullPayload)));
  Globals.commentCache = new Map();
  assert.equal((await getCommentCacheWithL2(key))[0].m, 'late-lite');
  assert.equal(getCommentCacheEntry(key).tier, 'lite');
  assert.equal((await getFormattedCommentCacheWithL2(key, 'xml')).result.data, 'late-lite');
  assert.equal(getCommentCacheEntry(key).timestamp > fullPayload.ts, true);

  // 更新当前 Lite 原始弹幕版本，旧格式缓存不能回填。
  const latest = [{ p: '1.00,1,16777215', m: 'latest-lite' }];
  await writePersistedCommentCache(key, latest, { tier: 'lite', revision: 'latest-lite-rev' });
  Globals.commentCache = new Map();
  assert.equal((await getCommentCacheWithL2(key))[0].m, 'latest-lite');
  assert.equal(await getFormattedCommentCacheWithL2(key, 'xml'), null);
});

test('L2 兼容旧 v1 Full、拒绝跨代格式、保留 epoch 清理防护与实际 Lite 格式降级', async context => {
  const originalCwd = process.cwd();
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'danmu-l2-legacy-'));
  const cacheDir = path.join(tempDir, '.cache', 'comment-cache');
  await fs.mkdir(cacheDir, { recursive: true });
  process.chdir(tempDir);
  resetSearchState();
  context.after(async () => {
    await waitForPendingDanAnyUpgrades();
    await clearPersistedCommentCache();
    setHostResourceProfileForTest(null);
    setMemoryUsageForTest(null);
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
    resetSearchState();
  });
  const env = { LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: '5', COMMENT_CACHE_MIN_COUNT: '0', LOCAL_CACHE_ENABLED: 'true', DAN_ANY_MODE: 'full' };
  Globals.init(env);
  Globals.deployPlatform = 'node';
  Globals.localCacheValid = true;
  const key = 'https://example.test/legacy-full';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const comments = [{ p: '1.00,1,16777215', m: 'legacy' }];
  const timestamp = Date.now() - 1000;
  await fs.writeFile(path.join(cacheDir, `c-${hash(key)}.gz`), gzipSync(JSON.stringify({ v: 1, ts: timestamp, comments })));
  await fs.writeFile(path.join(cacheDir, `f-${hash(key + '\0xml')}.gz`), gzipSync(JSON.stringify({
    v: 1, ts: timestamp + 100, converted: { type: 'text', data: 'legacy-xml' },
  })));
  assert.deepEqual(await getCommentCacheWithL2(key), comments);
  assert.equal(getCommentCacheEntry(key).tier, 'full');
  assert.equal(getCommentCacheEntry(key).timestamp, timestamp);
  assert.equal((await getFormattedCommentCacheWithL2(key, 'xml')).result.data, 'legacy-xml');

  // Full 模式的格式转换由于堆预算降级时，实际产物必须标 Lite。
  const newComments = Array.from({ length: 100 }, (_, i) => ({ p: '1.00,1,16777215', m: `fresh-${i}` }));
  setCommentCache(key, newComments, { tier: 'full' });
  const entry = getCommentCacheEntry(key);
  assert.equal(await getFormattedCommentCacheWithL2(key, 'xml'), null);
  assert.equal(await writePersistedCommentCache(key, newComments, {
    tier: 'full', revision: entry.revision, timestamp: entry.timestamp,
  }), true);
  setHostResourceProfileForTest({ tier: 'constrained', heapLimitMB: 64, memoryLimitMB: 128, cpuCount: 1, runtime: 'node' });
  setMemoryUsageForTest(() => ({ heapUsed: 60 * 1024 * 1024, rss: 100 * 1024 * 1024 }));
  const response = await formatDanmuResponse({ count: newComments.length, comments: newComments }, 'xml', { cacheKey: key });
  assert.match(await response.text(), /fresh-0/);
  await waitForPendingDanAnyUpgrades();
  assert.equal(getFormattedCommentCache(key, 'xml').tier, 'lite');
  Globals.commentCache = new Map();
  assert.equal((await getCommentCacheWithL2(key)).length, 100);
  assert.equal(await getFormattedCommentCacheWithL2(key, 'xml', { requireFull: true }), null);
  assert.equal((await getFormattedCommentCacheWithL2(key, 'xml')).tier, 'lite');

  const epoch = getCommentCacheEpoch();
  clearCommentCache();
  await clearPersistedCommentCache();
  assert.equal(await writePersistedCommentCache(key, comments, { tier: 'lite', expectedEpoch: epoch }), false);
  assert.equal(await writePersistedFormattedCache(key, 'xml', { type: 'text', data: 'old' },
    { tier: 'lite', expectedEpoch: epoch }), false);
  assert.equal(await getCommentCacheWithL2(key), null);
});

test('同 tier L2 写入按物理 key 排队，较旧 generation 不会迟到覆盖新缓存', { timeout: 5000 }, async context => {
  resetSearchState();
  Globals.init({ LOG_LEVEL: 'error', COMMENT_CACHE_MINUTES: '5', COMMENT_CACHE_MIN_COUNT: '0',
    UPSTASH_REDIS_REST_URL: 'https://redis.example.test', UPSTASH_REDIS_REST_TOKEN: 'mock-token' });
  Globals.deployPlatform = 'cloudflare';
  Globals.redisValid = true;
  context.after(() => {
    resetSearchState();
    Globals.redisValid = false;
  });

  const key = 'https://example.test/same-tier-order';
  const oldComments = [{ p: '1.00,1,0', m: 'old' }];
  const newComments = [{ p: '2.00,1,0', m: 'new' }];
  const timestamp = Date.now();
  let releaseOld;
  const oldGate = new Promise(resolve => { releaseOld = resolve; });
  let oldStarted;
  const oldAtSet = new Promise(resolve => { oldStarted = resolve; });
  let sameKeyWrites = 0;
  const hash = createHash('sha256').update(key).digest('hex');
  const liteKey = `danmu:v1:c:${hash}-lite`;
  const store = new Map();
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    const target = new URL(url);
    assert.equal(target.pathname.slice(0, 5), '/set/');
    const redisKey = decodeURIComponent(target.pathname.slice(5));
    if (redisKey === liteKey && ++sameKeyWrites === 1) {
      oldStarted();
      await oldGate;
    }
    store.set(redisKey, options.body);
    return new Response(JSON.stringify({ result: 'OK' }));
  });

  const firstGeneration = setCommentCache(key, oldComments, { tier: 'lite', timestamp });
  const oldWrite = writePersistedCommentCache(key, oldComments, {
    tier: 'lite', timestamp, revision: 'old', expectedGeneration: firstGeneration,
  });
  await Promise.race([oldAtSet, oldWrite.then(() => { throw new Error('old write did not reach Redis'); })]);
  const secondGeneration = setCommentCache(key, newComments, { tier: 'lite', timestamp: timestamp + 1 });
  const newWrite = writePersistedCommentCache(key, newComments, {
    tier: 'lite', timestamp: timestamp + 1, revision: 'new', expectedGeneration: secondGeneration,
  });
  try {
    // Independent physical keys and other tiers must remain concurrent.
    assert.equal(await writePersistedCommentCache(key + '/other', newComments, { tier: 'lite' }), true);
    assert.equal(await writePersistedCommentCache(key, newComments, { tier: 'full' }), true);
    assert.equal(sameKeyWrites, 1, 'new Lite must wait for old Lite write');
  } finally {
    releaseOld();
  }
  assert.deepEqual(await Promise.all([oldWrite, newWrite]), [true, true]);
  assert.equal(sameKeyWrites, 2);
  const stored = store.get(liteKey);
  const result = JSON.parse(stored.startsWith('gz:') ? gunzipSync(Buffer.from(stored.slice(3), 'base64')) : stored.slice(4));
  assert.equal(result.revision, 'new');
  assert.equal(result.v, 2);
  assert.deepEqual(decodeCachedComments(Buffer.from(result.bundle, 'base64'), result.legacy), newComments);
});
