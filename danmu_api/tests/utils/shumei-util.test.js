import test from 'node:test';
import assert from 'node:assert/strict';
import { withMockFetch } from '../helpers/context.js';
import { getShumeiBoxId, resetShumeiBoxIdCache } from '../../utils/shumei-util.js';

function mockJsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: '',
    headers: new Headers(),
    text: async () => JSON.stringify(data),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

test('数美 boxId 生成与进程级缓存', async () => {
  resetShumeiBoxIdCache();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body || '') });
    const char = String(calls.length);
    return mockJsonResponse({ code: 1100, detail: { deviceId: char.repeat(88) } });
  };
  const first = await withMockFetch(fetchImpl, () => getShumeiBoxId());
  assert.match(first, /^B1{88}$/);
  const second = await withMockFetch(fetchImpl, () => getShumeiBoxId());
  assert.equal(second, first);
  assert.equal(calls.length, 1, '缓存命中后不应再次请求');
  const refreshed = await withMockFetch(fetchImpl, () => getShumeiBoxId({ forceRefresh: true }));
  assert.equal(calls.length, 2);
  assert.equal(refreshed, `B${'2'.repeat(88)}`);
  for (const call of calls) {
    assert.match(call.url, /deviceprofile\/v4$/);
    assert.match(call.body, /"msgId"/);
  }
  resetShumeiBoxIdCache();
});

test('数美 deviceprofile 异常码抛错', async () => {
  resetShumeiBoxIdCache();
  const fetchImpl = async () => mockJsonResponse({ code: 1902, detail: {} });
  await assert.rejects(() => withMockFetch(fetchImpl, () => getShumeiBoxId()), /deviceprofile 返回异常/);
  resetShumeiBoxIdCache();
});
