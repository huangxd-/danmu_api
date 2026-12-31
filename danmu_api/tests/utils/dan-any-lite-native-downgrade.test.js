import test from 'node:test';
import assert from 'node:assert/strict';
import { downgradeBiliNativeText, downgradeLiteNativeInput } from '../../utils/dan-any-lite-native-downgrade.js';
import { Globals } from '../../configs/globals.js';
import { importSourceDanAny, parseDanAny, getDanAnyBackend, setDanAnyBackendForTest } from '../../utils/dan-any.js';

test('轻量高级弹幕仅按原始 mode 降级，不猜测普通弹幕的 JSON', () => {
  const advanced = JSON.stringify([0.5, 0.4, '1-1', 3, '正文']);
  assert.equal(downgradeBiliNativeText(advanced, 1), advanced);
  assert.equal(downgradeBiliNativeText(advanced, 7), '正文');
  assert.equal(downgradeBiliNativeText('{"unexpected":42}', 7), null);
  assert.equal(downgradeBiliNativeText('[0,0,', 7), null);
  assert.equal(downgradeBiliNativeText('普通文本', 7), '普通文本');
  assert.equal(downgradeBiliNativeText('普通文本', 7, 'drop'), null);
  assert.equal(downgradeBiliNativeText('Player.seek(0);', 8), null);
  assert.equal(downgradeBiliNativeText(advanced, 7, 'off'), advanced);
});

test('BAS 只提取 def text 块字符串，跳过注释、嵌套属性与脚本', () => {
  const bas = [
    '// def text fake { content = "不要显示" }',
    'def text t { content = "A // \\"B\\"" ignored = { content = "不可见" } }',
    'def text t2 { content = "C\\nD" }',
    'set t { content = "动画表达式" }',
    'def text t3 { content = 42 }',
  ].join('\n');
  assert.equal(downgradeBiliNativeText(bas, 9), 'A // "B"\nC\nD');
  assert.equal(downgradeBiliNativeText('set t { content = "非文本" }', 9), null);
});

test('Bili XML Lite 导入和本地解析不展示原始高级 JSON，普通 JSON 保持原样', async () => {
  const xml = '<i><d p="1,7,25,16777215,0,0,a,1">[0,0,"1-1",3,"甲&amp;&lt;乙"]</d>'
    + '<d p="2,9,25,16777215,0,0,b,2">def text x { content = "BAS" }</d>'
    + '<d p="3,8,25,16777215,0,0,c,3">Player.seek(0);</d>'
    + '<d p="4,1,25,16777215,0,0,d,4">{"普通":1}</d>'
    + '<d p="5,7,25,16777215,0,0,e,5">{"未知":1}</d></i>';
  Globals.init({ DAN_ANY_MODE: 'lite' });
  setDanAnyBackendForTest('js');
  try {
    const expected = ['甲&<乙', 'BAS', '{"普通":1}'];
    const imported = await importSourceDanAny('dan_any.adapter.bili-xml', xml, { mode: 'lite' });
    assert.deepEqual(imported.map(row => row.m), expected);
    const parsed = await parseDanAny(new TextEncoder().encode(xml), { filename: 'bili.xml' });
    assert.deepEqual(parsed.comments.map(row => row.m), expected);
    assert.equal(getDanAnyBackend(), null, '不得启动 Full 后端');
  } finally {
    setDanAnyBackendForTest('auto');
    Globals.init({});
  }
});

test('PB 损坏字段不产生越界访问或无限循环', () => {
  assert.throws(() => downgradeLiteNativeInput('dan_any.adapter.bili-pb', Uint8Array.of(10, 255, 255)), /Malformed|Truncated/);
});
