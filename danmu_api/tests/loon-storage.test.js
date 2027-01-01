import test from 'node:test';
import assert from 'node:assert/strict';
import { getEphemeral, readJson, setEphemeral, STORAGE_KEYS } from '../../loon/storage.js';

test('Loon 缓存命中按间隔更新访问时间，不延长有效期', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const previousStore = globalThis.$persistentStore;
  const values = new Map();
  let indexWrites = 0;
  globalThis.$persistentStore = {
    read: key => values.get(key),
    write(value, key) {
      if (key.endsWith(STORAGE_KEYS.ephemeralIndex)) indexWrites++;
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      return true;
    },
  };
  t.after(() => { globalThis.$persistentStore = previousStore; });

  assert.ok(setEphemeral('fixture', 'comments', 120));
  const { exp } = readJson(STORAGE_KEYS.ephemeralIndex).fixture;
  now += 30_000;
  assert.equal(getEphemeral('fixture'), 'comments');
  assert.equal(indexWrites, 1);
  now += 30_000;
  assert.equal(getEphemeral('fixture'), 'comments');
  assert.equal(indexWrites, 2);
  assert.equal(getEphemeral('fixture'), 'comments');
  assert.equal(indexWrites, 2);
  assert.deepEqual(readJson(STORAGE_KEYS.ephemeralIndex).fixture, { exp, size: 8, at: now });
  now = exp;
  assert.equal(getEphemeral('fixture'), null);
  assert.equal(readJson(STORAGE_KEYS.ephemeralIndex).fixture, undefined);
});
