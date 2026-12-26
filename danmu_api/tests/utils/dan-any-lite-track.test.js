import test from 'node:test';
import assert from 'node:assert/strict';
import { brotliCompressSync, deflateRawSync } from 'node:zlib';
import { Globals } from '../../configs/globals.js';
import {
  getDanAnyBackend,
  importSourceDanAny,
  runWithDanAnyDualTrack,
  setDanAnyBackendForTest,
  setHostResourceProfileForTest,
} from '../../utils/dan-any.js';

const PAYLOAD = JSON.stringify([{ d: '测试弹幕', p: '10,1,25,16777215,0,0,user,11' }]);

test('dual-track 前台 Lite 会话显式 codecHint 解压不预热 Full/WASM 后端', async () => {
  Globals.init({ DAN_ANY_MODE: 'auto' });
  setDanAnyBackendForTest('auto');
  setHostResourceProfileForTest({ tier: 'high', memoryLimitMB: 8192, cpuCount: 8, runtime: 'node' });
  assert.equal(getDanAnyBackend(), null);

  for (const [codecHint, bytes] of [
    ['BROTLI', brotliCompressSync(Buffer.from(PAYLOAD, 'utf8'))],
    ['DEFLATE', deflateRawSync(Buffer.from(PAYLOAD, 'utf8'))],
  ]) {
    const { result } = await runWithDanAnyDualTrack(() =>
      importSourceDanAny('dan_any.adapter.renren-json', bytes, { mode: 'lite', codecHint, platformTag: 'renren' })
    );
    assert.equal(result.length, 1, `${codecHint} 应解出 1 条弹幕`);
    assert.equal(result[0].m, '测试弹幕');
  }
  assert.equal(getDanAnyBackend(), null, 'dual-track 前台 Lite 解压不应拉起 Full/WASM 后端');
  setHostResourceProfileForTest(null);
});
