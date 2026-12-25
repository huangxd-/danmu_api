import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  getDeviceIdentity,
  deviceIdentityReady,
  rotateDeviceIdentity,
  resetDeviceIdentity,
} from '../../utils/device-identity-util.js';

let sequence = 0;
const factory = () => ({ deviceNum: `ID${++sequence}`.padEnd(32, '0') });
const validate = saved => /^ID\d+0+$/.test(String(saved.deviceNum || ''));

test('device identity persists to env-specified file and reloads it', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'device-identity-'));
  const file = path.join(dir, 'nested', 'identity.json');
  process.env.TEST_DEVICE_FILE = file;
  t.after(() => {
    delete process.env.TEST_DEVICE_FILE;
    resetDeviceIdentity('test-persist');
  });

  resetDeviceIdentity('test-persist');
  const identity = getDeviceIdentity('test-persist', factory, { envVar: 'TEST_DEVICE_FILE', validate });
  await deviceIdentityReady('test-persist');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), identity);

  // 模拟重启：清掉进程内身份后应读回落盘的那份，而不是重新生成
  resetDeviceIdentity('test-persist');
  const reloaded = getDeviceIdentity('test-persist', factory, { envVar: 'TEST_DEVICE_FILE', validate });
  await deviceIdentityReady('test-persist');
  assert.equal(reloaded.deviceNum, identity.deviceNum);

  // 换号后落盘更新
  const beforeRotate = reloaded.deviceNum;
  rotateDeviceIdentity('test-persist');
  await deviceIdentityReady('test-persist');
  assert.notEqual(reloaded.deviceNum, beforeRotate);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), reloaded);
});

test('device identity falls back to in-memory when file is invalid or unwritable', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'device-identity-'));
  const file = path.join(dir, 'identity.json');
  writeFileSync(file, 'not-json', 'utf8');
  process.env.TEST_DEVICE_FILE = file;
  t.after(() => {
    delete process.env.TEST_DEVICE_FILE;
    resetDeviceIdentity('test-fallback');
  });

  resetDeviceIdentity('test-fallback');
  const identity = getDeviceIdentity('test-fallback', factory, { envVar: 'TEST_DEVICE_FILE', validate });
  await deviceIdentityReady('test-fallback');
  assert.match(identity.deviceNum, /^ID\d+0+$/);
  // 同进程内复用同一份
  assert.equal(getDeviceIdentity('test-fallback', factory, { envVar: 'TEST_DEVICE_FILE', validate }), identity);
});

test('device identity valueEnvVar overrides generated identity with valid JSON only', t => {
  process.env.TEST_DEVICE_VALUE = JSON.stringify({ deviceNum: 'ID777'.padEnd(32, '0') });
  t.after(() => {
    delete process.env.TEST_DEVICE_VALUE;
    resetDeviceIdentity('test-env-override');
  });

  resetDeviceIdentity('test-env-override');
  const overridden = getDeviceIdentity('test-env-override', factory, {
    valueEnvVar: 'TEST_DEVICE_VALUE',
    validate,
  });
  assert.equal(overridden.deviceNum, 'ID777'.padEnd(32, '0'));

  process.env.TEST_DEVICE_VALUE = '{"deviceNum":"invalid"}';
  const regenerated = getDeviceIdentity('test-env-override-2', factory, {
    valueEnvVar: 'TEST_DEVICE_VALUE',
    validate,
  });
  assert.match(regenerated.deviceNum, /^ID\d+0+$/);
  resetDeviceIdentity('test-env-override-2');
});

test('env-provided device identity is not overwritten by rotation', t => {
  const value = 'ID999'.padEnd(32, '0');
  process.env.TEST_DEVICE_VALUE = JSON.stringify({ deviceNum: value });
  t.after(() => {
    delete process.env.TEST_DEVICE_VALUE;
    resetDeviceIdentity('test-env-rotation');
  });

  resetDeviceIdentity('test-env-rotation');
  const identity = getDeviceIdentity('test-env-rotation', factory, {
    valueEnvVar: 'TEST_DEVICE_VALUE',
    validate,
  });
  assert.equal(rotateDeviceIdentity('test-env-rotation'), identity);
  assert.equal(identity.deviceNum, value);
});
