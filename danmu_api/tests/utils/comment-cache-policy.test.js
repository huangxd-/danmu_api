import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Globals } from '../../configs/globals.js';
import { clearCommentCache, getCommentCache, getCommentCacheEntry, setCommentCache, getPrewarmedCommentFormats } from '../../utils/cache-util.js';
import { readPersistedCommentCacheState, writePersistedCommentCache } from '../../utils/comment-cache-store.js';
import { decodeCachedComments, encodeCachedComments } from '../../utils/comment-cache-bundle.js';
import { resolveCommentCacheKey } from '../../apis/dandan-api.js';
import { waitForPendingDanAnyUpgrades } from '../../utils/dan-any.js';
import { getSourceByKey } from '../../sources/registry.js';
import { handleRequest } from '../../worker.js';

const comments = m => [{ p: '1.1234,4,0,[local]', m, t: 1.1234, color_v2: '0,140', like: 0 }];

test('V3 基础缓存精确保留 JSON 协议字段和扩展属性', () => {
  const input = [...comments(' 前方 😀\0 '), { p: '无有效时间', m: '保留' }, { p: '2,1,3', m: '\uD800' }];
  const stored = encodeCachedComments(input);
  assert.ok(stored.bundle.byteLength > 0);
  assert.equal(Object.hasOwn(stored.legacy[0][0], 'm'), false);
  assert.deepEqual(decodeCachedComments(stored.bundle, stored.legacy), input);
  assert.equal(decodeCachedComments(new Uint8Array(), stored.legacy), null);
  assert.equal(decodeCachedComments('not valid base64!', stored.legacy), null);
});

test('内存缓存按访问顺序淘汰，命中不延长 TTL', () => {
  Globals.init({ COMMENT_CACHE_MIN_COUNT: '0', COMMENT_CACHE_MAX_MB: '1', COMMENT_CACHE_MINUTES: '2', LOG_LEVEL: 'error' });
  clearCommentCache();
  const data = comments('弹'.repeat(220000));
  const ts = Date.now() - 1000;
  assert.ok(setCommentCache('cache-a', data, { timestamp: ts }));
  assert.ok(setCommentCache('cache-b', data));
  assert.deepEqual(getCommentCache('cache-a'), data);
  assert.ok(setCommentCache('cache-c', data));
  assert.equal(getCommentCache('cache-b'), null);
  assert.equal(getCommentCacheEntry('cache-a').timestamp, ts);
  assert.deepEqual(getCommentCache('cache-c'), data);
  assert.deepEqual(getPrewarmedCommentFormats(), ['danuni.v3.bundle', 'json', 'xml']);
  Globals.init({ COMMENT_CACHE_PREWARM_FORMATS: 'none' });
  assert.deepEqual(getPrewarmedCommentFormats(), ['danuni.v3.bundle']);
  clearCommentCache();
});

test('磁盘缓存按压缩字节与最近读取顺序淘汰，读取保留原时间戳', async (t) => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'danmu-disk-lru-'));
  t.after(async () => {
    clearCommentCache();
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(dir, '.cache'));
  process.chdir(dir);
  clearCommentCache();
  Globals.init({ LOCAL_CACHE_ENABLED: 'true', COMMENT_CACHE_MIN_COUNT: '0', COMMENT_CACHE_MAX_MB: '1', LOG_LEVEL: 'error' });
  Globals.localCacheValid = true;
  Globals.deployPlatform = 'node';
  const ts = Date.now() - 1000;
  for (const key of ['disk-a','disk-b']) {
    assert.equal(await writePersistedCommentCache(key, comments(randomBytes(360000).toString('base64')), { timestamp: ts }), true);
  }
  assert.equal((await readPersistedCommentCacheState('disk-a')).timestamp, ts);
  assert.equal(await writePersistedCommentCache('disk-c', comments(randomBytes(360000).toString('base64'))), true);
  assert.equal(await readPersistedCommentCacheState('disk-b'), null);
  assert.equal((await readPersistedCommentCacheState('disk-a')).timestamp, ts);
  assert.ok(await readPersistedCommentCacheState('disk-c'));
  const root = join(dir, '.cache', 'comment-cache');
  const sizes = await Promise.all((await readdir(root)).map(async key => (await stat(join(root, key))).size));
  assert.ok(sizes.reduce((sum, size) => sum + size, 0) <= 1024 * 1024);

  const expiredFormat = join(root, 'f-expired.gz');
  await writeFile(expiredFormat, 'expired');
  const oldTime = new Date(Date.now() - 10 * 60_000);
  await utimes(expiredFormat, oldTime, oldTime);
  assert.equal(await writePersistedCommentCache('disk-d', comments('新弹幕')), true);
  assert.ok((await readdir(root)).includes('f-expired.gz'), '低于容量时跳过重复扫描');

  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + 31_000);
  assert.equal(await writePersistedCommentCache('disk-e', comments('新弹幕')), true);
  assert.ok(!(await readdir(root)).includes('f-expired.gz'), '间隔结束后清理过期文件');
});

test('强制刷新的 Lite 版本跨冷启动取代旧 Full，但不会覆盖更新的 Full', async (t) => {
  const cwd = process.cwd();
  const dir = await mkdtemp(join(tmpdir(), 'danmu-refresh-l2-'));
  t.after(async () => {
    await waitForPendingDanAnyUpgrades();
    clearCommentCache();
    process.chdir(cwd);
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(join(dir, '.cache'));
  process.chdir(dir);
  clearCommentCache();
  const env = { LOCAL_CACHE_ENABLED: 'true', DAN_ANY_MODE: 'lite', COMMENT_CACHE_MIN_COUNT: '0',
    LOG_LEVEL: 'error', RATE_LIMIT_MAX_REQUESTS: '0', DANMU_LIMIT: '0', GROUP_MINUTE: '0' };
  Globals.init(env);
  Globals.localCacheValid = true;
  Globals.deployPlatform = 'node';
  const sourceUrl = 'https://v.qq.com/x/cover/refresh-l2/ep1.html';
  const key = resolveCommentCacheKey(sourceUrl);
  const requestUrl = `http://localhost/api/v2/comment?url=${encodeURIComponent(sourceUrl)}&format=json`;
  const get = suffix => handleRequest(new Request(requestUrl + suffix), env, 'node', '127.0.0.1');
  const oldTimestamp = Date.now() - 1000;
  assert.equal(await writePersistedCommentCache(key, comments('旧 Full'), { tier: 'full', revision: 'old-full', timestamp: oldTimestamp }), true);
  assert.equal(await writePersistedCommentCache(key, comments('普通 Lite'), { tier: 'lite', timestamp: oldTimestamp + 10 }), true);
  const fetch = t.mock.method(getSourceByKey('tencent'), 'getComments', async () => comments('新 Lite'));
  assert.equal((await (await get('')).json()).comments[0].m, '旧 Full');
  assert.equal((await (await get('&refresh_cache=1')).json()).comments[0].m, '新 Lite');
  await waitForPendingDanAnyUpgrades();

  Globals.commentCache = new Map();
  assert.equal((await (await get('')).json()).comments[0].m, '新 Lite');
  assert.equal(fetch.mock.callCount(), 1);
  const latest = await readPersistedCommentCacheState(key);
  assert.equal(await writePersistedCommentCache(key, comments('更新的 Full'), {
    tier: 'full', revision: 'new-full', timestamp: latest.timestamp + 1,
  }), true);
  Globals.commentCache = new Map();
  assert.equal((await (await get('')).json()).comments[0].m, '更新的 Full');
  assert.equal(fetch.mock.callCount(), 1);
});
