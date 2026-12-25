import test from 'node:test';
import assert from 'node:assert/strict';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { Globals } from '../../configs/globals.js';
import {
  decompressDanAnyBytes,
  getDanAnyBackend,
  importSourceDanAny,
  parseDanAny,
  setDanAnyBackendForTest,
} from '../../utils/dan-any.js';

const XML = Buffer.from('<?xml version="1.0"?><i><d p="0,1,25,16777215,,0,0,0,0">测试弹幕</d></i>', 'utf8');

test('Lite 模式压缩流由 node:zlib 解压，不预热 Full/WASM 后端', async () => {
  Globals.init({ DAN_ANY_MODE: 'lite' });
  setDanAnyBackendForTest('auto');
  assert.equal(getDanAnyBackend(), null);

  const cases = [
    ['gzip', gzipSync(XML), 'x.xml'],
    ['zlib', deflateSync(XML), 'x.z'],
    ['brotli', brotliCompressSync(XML), 'x.br'],
  ];
  for (const [label, bytes, filename] of cases) {
    const result = await importSourceDanAny('dan_any.adapter.bili-xml', bytes, { mode: 'lite', filename });
    assert.equal(result.length, 1, `${label} 应解出 1 条弹幕`);
    assert.equal(result[0].m, '测试弹幕');
  }
  assert.equal(getDanAnyBackend(), null, 'Lite 解压不应拉起 Full/WASM 后端');
});

test('Lite 模式显式 codecHint 解压 brotli（无文件名）', async () => {
  Globals.init({ DAN_ANY_MODE: 'lite' });
  const bytes = brotliCompressSync(XML);
  const result = await importSourceDanAny('dan_any.adapter.bili-xml', bytes, {
    mode: 'lite',
    codecHint: 'BROTLI',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].m, '测试弹幕');
});

test('Full 路径透传 filename/codecHint 给 client.importBytes，无需预解压', async () => {
  Globals.init({ DAN_ANY_MODE: 'full' });
  const compressed = brotliCompressSync(XML);
  const result = await importSourceDanAny('dan_any.adapter.bili-xml', compressed, {
    mode: 'full',
    codecHint: 'BROTLI',
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].m, '测试弹幕');
});

test('Lite 模式二进制适配器跳过 UTF-16 文本扫描', async () => {
  Globals.init({ DAN_ANY_MODE: 'lite' });
  const utf16Looking = new Uint8Array(64);
  for (let i = 0; i < utf16Looking.length; i += 2) {
    utf16Looking[i] = 0x41;
    utf16Looking[i + 1] = 0x00;
  }
  const result = await importSourceDanAny('dan_any.adapter.bili-pb', utf16Looking, {
    mode: 'lite',
    filename: 'seg.binpb',
  });
  assert.deepEqual(result, []);

  const compressed = await decompressDanAnyBytes(gzipSync(XML), { filename: 'x.xml' });
  assert.equal(Buffer.from(compressed).toString('utf8'), XML.toString('utf8'));
});

test('Lite 模式带 .ass 文件名仍可解析 ASS/SSA 弹幕', async () => {
  Globals.init({ DAN_ANY_MODE: 'lite' });
  const ass = '[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,hello\n';
  const parsed = await parseDanAny(Buffer.from(ass, 'utf8'), { filename: 'test.ass' });
  assert.ok(parsed);
  assert.deepEqual(parsed.comments, [{ p: '1.00,1,16777215', m: 'hello' }]);
});

test('Lite 解压失败时明文 .br 回退原文，解压超出上限返回 null', async () => {
  Globals.init({ DAN_ANY_MODE: 'lite' });
  const plain = Buffer.from('<?xml version="1.0"?><i><d p="0,1,25,16777215,,0,0,0,0">明文</d></i>', 'utf8');
  assert.equal(Buffer.from(await decompressDanAnyBytes(plain, { filename: 'x.br' })).toString('utf8'), plain.toString('utf8'));

  const bomb = gzipSync(Buffer.alloc(70 * 1024 * 1024));
  assert.equal(await decompressDanAnyBytes(bomb, { filename: 'x.gz' }), null);
});
