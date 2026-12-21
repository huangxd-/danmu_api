import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Globals } from '../../configs/globals.js';
import { handleRequestWithTrace } from '../../worker.js';
import { handleClearCache } from '../../apis/system-api.js';
import {
  buildFormatCacheKey,
  getCommentCacheEntry,
  getFormattedCommentCache,
} from '../../utils/cache-util.js';
import {
  clearPersistedCommentCache,
  getCommentCacheWithL2,
  readPersistedFormattedCache,
  writePersistedCommentCache,
  writePersistedFormattedCache,
} from '../../utils/comment-cache-store.js';
import {
  clearPendingDanAnyUpgrades,
  waitForPendingDanAnyUpgrades,
} from '../../utils/dan-any.js';
import { setUpstashEphemeral } from '../../utils/redis-util.js';
import { resolveCommentCacheKey } from '../../apis/dandan-api.js';
import TencentSource from '../../sources/tencent.js';
import { MockRequest, resetSearchState, urlPrefix } from '../helpers/context.js';

test('通用文件缓存 L2：仅持久化 Full 级 gzip 弹幕与格式产物，重启清空内存后直接命中 Full 且支持清理', async context => {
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
  assert.equal(filesAfterUpgrade.length, 2, '应落盘 1 份全量弹幕 + 1 份全量 XML 格式缓存');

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

test('Upstash Redis L2：仅持久化 Full 级 gzip+EX 缓存，跨实例命中自动回填 Full，超限跳过且支持前缀清理', async context => {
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
    LOG_LEVEL: 'error',
    RATE_LIMIT_MAX_REQUESTS: '0',
    COMMENT_CACHE_MIN_COUNT: '0',
    COMMENT_CACHE_MINUTES: '4',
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
  assert.equal(danmuEntriesAfter.length, 2, 'Full 完成后应写入 1 条弹幕键 + 1 条 ASS 格式键');
  for (const [key, entry] of danmuEntriesAfter) {
    assert.ok(key.startsWith('danmu:v1:'), key);
    assert.equal(entry.ex, 240, 'TTL 应与 COMMENT_CACHE_MINUTES=4 一致');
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
