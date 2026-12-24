import test from 'node:test';
import assert from 'node:assert/strict';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';
import { decompressDanAnyBytes, importSourceDanAny } from '../../utils/dan-any.js';

test('dan-any 解压弹幕流覆盖 gzip / zlib / brotli 与明文', async () => {
  const raw = Buffer.from('<?xml version="1.0"?><i><d p="0,1,25,16777215,,0,0,0,0">测试弹幕</d></i>', 'utf8');
  const cases = [
    ['plain', raw, 'x.xml'],
    ['gzip', gzipSync(raw), 'x.xml'],
    ['zlib', deflateSync(raw), 'x.z'],
    ['brotli', brotliCompressSync(raw), 'x.br'],
  ];
  for (const [label, input, filename] of cases) {
    const output = await decompressDanAnyBytes(input, { filename });
    assert.ok(output instanceof Uint8Array, `${label} 应返回字节`);
    assert.equal(Buffer.from(output).toString('utf8'), raw.toString('utf8'), `${label} 解压结果应与原文一致`);
  }
});

test('dan-any 解压空输入或损坏流返回 null', async () => {
  assert.equal(await decompressDanAnyBytes(new Uint8Array(0)), null);
  assert.equal(await decompressDanAnyBytes(new Uint8Array([0x1f, 0x8b, 0x00, 0xff]), { filename: 'x.gz' }), null);
});

test('dan-any 解压 codecHint 支持 brotli / raw deflate，并忽略非法 hint', async () => {
  const raw = Buffer.from('plain danmaku content', 'utf8');
  for (const [codecHint, input] of [['BROTLI', brotliCompressSync(raw)], ['DEFLATE', deflateRawSync(raw)], ['brotli', brotliCompressSync(raw)]]) {
    const output = await decompressDanAnyBytes(input, { codecHint });
    assert.equal(Buffer.from(output).toString('utf8'), raw.toString('utf8'), `${codecHint} 应解压`);
  }
  const plain = new Uint8Array(raw);
  assert.deepEqual(await decompressDanAnyBytes(plain, { codecHint: '2' }), plain);
  assert.deepEqual(await decompressDanAnyBytes(plain, { codecHint: 'UNKNOWN' }), plain);
});

test('dan-any Lite 模式可直接导入未压缩 JSON 字节且与 Full 结果一致', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify([{ d: '测试弹幕', p: '10,1,25,16777215,0,0,user,11' }]));
  const lite = await importSourceDanAny('dan_any.adapter.renren-json', bytes, { mode: 'lite', platformTag: 'renren' });
  const full = await importSourceDanAny('dan_any.adapter.renren-json', bytes, { mode: 'full', platformTag: 'renren' });
  assert.equal(lite.length, 1);
  assert.deepEqual(lite, full);
});
