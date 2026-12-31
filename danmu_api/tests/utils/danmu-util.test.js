// 弹幕工具：文本转换与屏蔽词
// 由原单文件测试 worker.test.js 机械拆分而来，用例名与断言未做改动。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import { Globals } from '../../configs/globals.js';
import { convertToDanmakuJson, formatDanmuResponse } from '../../utils/danmu-util.js';
import { resetSearchState } from '../helpers/context.js';

test('danmu text conversion should run after normalization and before filtering and grouping', () => {
    const baseEnv = {
      BLOCKED_WORDS: '',
      GROUP_MINUTE: '0',
      DANMU_LIMIT: '0',
      CONVERT_COLOR: 'default'
    };

    Globals.init({ ...baseEnv, DANMU_SIMPLIFIED_TRADITIONAL: 'simplified' });
    const simplified = convertToDanmakuJson([
      { progress: 1000, mode: 1, color: 16777215, content: '來看能不能發彈幕' },
      { p: '2,1,16777215,[test]', m: '繁體彈幕' }
    ], 'bilibili1');
    assert.deepEqual(simplified.map(item => item.m), ['来看能不能发弹幕', '繁体弹幕']);

    Globals.init({
      ...baseEnv,
      DANMU_SIMPLIFIED_TRADITIONAL: 'simplified',
      BLOCKED_WORDS: '/来看/'
    });
    const filtered = convertToDanmakuJson([
      { progress: 1000, mode: 1, color: 16777215, content: '來看' }
    ], 'bilibili1');
    assert.equal(filtered.length, 0);

    Globals.init({
      ...baseEnv,
      DANMU_SIMPLIFIED_TRADITIONAL: 'simplified',
      GROUP_MINUTE: '1'
    });
    const grouped = convertToDanmakuJson([
      { progress: 1000, mode: 1, color: 16777215, content: '來看' },
      { p: '2,1,16777215,[test]', m: '来看' }
    ], 'bilibili1');
    assert.equal(grouped.length, 1);
    assert.match(grouped[0].m, /^来看.*2$/);

    Globals.init({ ...baseEnv, DANMU_SIMPLIFIED_TRADITIONAL: 'traditional' });
    const traditional = convertToDanmakuJson([
      { p: '1,1,16777215,[test]', m: '来看能不能发弹幕' }
    ], 'test');
    assert.equal(traditional[0].m, '來看能不能發彈幕');

    resetSearchState();
  });
test('BLOCKED_WORDS 屏蔽词解析与过滤', async () => {
    const baseEnv = {
      GROUP_MINUTE: '0',
      DANMU_LIMIT: '0',
      CONVERT_COLOR: 'default'
    };
    const sample = [
      { timepoint: '1.00', ct: 1, color: 16777215, content: '前方剧透警告' },
      { timepoint: '2.00', ct: 1, color: 16777215, content: '测试弹幕一' },
      { timepoint: '3.00', ct: 1, color: 16777215, content: 'AD广告内容' },
      { timepoint: '4.00', ct: 1, color: 16777215, content: '正常弹幕' },
    ];

    const filterWith = async (blockedWords, expectGone, expectKeep = ['正常弹幕']) => {
      Globals.init({ ...baseEnv, BLOCKED_WORDS: blockedWords });
      const out = await convertToDanmakuJson(structuredClone(sample), 'test');
      const texts = out.map(d => d.m);
      for (const word of expectGone) {
        assert.ok(!texts.some(t => t.includes(word)), `「${word}」应被屏蔽，实际剩余: ${JSON.stringify(texts)}`);
      }
      for (const word of expectKeep) {
        assert.ok(texts.some(t => t.includes(word)), `「${word}」不应被误屏蔽，实际剩余: ${JSON.stringify(texts)}`);
      }
    };

    // 标准正则 / 纯文本词 / 全角逗号 / 正则带 i 标志 / 逗号带空格 / 混合写法
    await filterWith('/剧透/,/广告/', ['剧透', '广告']);
    await filterWith('剧透,广告', ['剧透', '广告']);
    await filterWith('/剧透/，/广告/', ['剧透', '广告']);
    await filterWith('/ad/i,/^测试/', ['AD广告', '测试']);
    await filterWith('/剧透/, /广告/', ['剧透', '广告']);
    await filterWith('/^测试/, 剧透 ，/广告/', ['剧透', '广告', '测试']);

    resetSearchState();
  });

test('danmu convertToDanmakuJson 未开启分组时仍按时间点合并多源重复', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  const out = convertToDanmakuJson([
    { p: '776.32,5,16755202,[bilibili]', m: '你就不能干掉本体吗', cid: 1, t: 776.32, _sourceLabel: 'bilibili' },
    { p: '776.32,5,16755202,[dandan]', m: '你就不能干掉本体吗', cid: 2, t: 776.32, _sourceLabel: 'dandan' },
    { p: '800.00,1,16777215,[bilibili]', m: '只有 B 站有', cid: 3, t: 800, _sourceLabel: 'bilibili' },
  ], 'dandan＆bilibili');

  assert.strictEqual(out.length, 2, '同一时间点的相同内容应合并，不同内容保留');
  const merged = out.find(d => d.t === 776.32);
  assert.strictEqual(merged.p, '776.32,5,16755202,[bilibili＆dandan]', '合并后应带上两个来源标签');
});

test('danmu convertToDanmakuJson 单源且未开启分组时不合并', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  const out = convertToDanmakuJson([
    { p: '10.00,1,16777215,[dandan]', m: '同一条', cid: 1, t: 10, _sourceLabel: 'dandan' },
    { p: '10.00,1,16777215,[dandan]', m: '同一条', cid: 2, t: 10, _sourceLabel: 'dandan' },
  ], 'dandan');

  assert.strictEqual(out.length, 2, '单源不去重时保留全部弹幕');
});

test('danmu convertToDanmakuJson 多源且未开启分组时按时点去重而非按分钟', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  // 10.00 与 10.50 落在同一分钟但不同时间点：按分钟分组会被合并，按时点分组不会
  const out = convertToDanmakuJson([
    { p: '10.00,1,16777215,[bilibili]', m: '同一句话', cid: 1, t: 10, _sourceLabel: 'bilibili' },
    { p: '10.50,1,16777215,[dandan]', m: '同一句话', cid: 2, t: 10.5, _sourceLabel: 'dandan' },
  ], 'dandan＆bilibili');

  assert.strictEqual(out.length, 2, '同一分钟内不同时间点的弹幕不应合并');
  assert.deepStrictEqual(out.map(d => d.t), [10, 10.5], '输出顺序按时间升序');
});

test('danmu convertToDanmakuJson 多源未开启分组时合并相差一个百分位的同一条弹幕', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  // 弹弹按两位小数存储，同一条弹幕可能落在相邻的两个百分位（251.25 / 251.26）
  const out = convertToDanmakuJson([
    { p: '251.25,1,16777215,[dandan]', m: '嗅觉不是对习惯的味道更加不敏感吗', cid: 1, _sourceLabel: 'dandan' },
    { p: '251.26,1,16777215,[dandan]', m: '嗅觉不是对习惯的味道更加不敏感吗', cid: 2, _sourceLabel: 'dandan' },
    { p: '251.255,1,16777215,[bilibili]', m: '嗅觉不是对习惯的味道更加不敏感吗', cid: 3, _sourceLabel: 'bilibili' },
  ], 'dandan＆bilibili');

  assert.strictEqual(out.length, 1, '相差不超过 10ms 的同一内容应合并为一条');
  assert.strictEqual(out[0].t, 251.25, '合并后保留最早的时间');
});

test('danmu convertToDanmakuJson 多源未开启分组时先按时间排序再聚簇', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  // 输入降序：不先排序时后一条与前一条之差为负，会被当成相邻时间点
  const out = convertToDanmakuJson([
    { p: '40.00,1,16777215,[dandan]', m: '同一句话', cid: 1, _sourceLabel: 'dandan' },
    { p: '30.00,1,16777215,[dandan]', m: '同一句话', cid: 2, _sourceLabel: 'dandan' },
  ], 'dandan＆bilibili');

  assert.deepStrictEqual(out.map(d => d.t), [30, 40], '相隔 10s 的同内容不应按相邻时间点合并');
});

test('danmu convertToDanmakuJson 多源未开启分组时超出容差的时间点不合并', () => {
  Globals.init({ GROUP_MINUTE: '0', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  const out = convertToDanmakuJson([
    { p: '10.00,1,16777215,[dandan]', m: '同一句话', cid: 1, _sourceLabel: 'dandan' },
    { p: '10.01,1,16777215,[bilibili]', m: '同一句话', cid: 2, _sourceLabel: 'bilibili' },
    { p: '10.03,1,16777215,[dandan]', m: '同一句话', cid: 3, _sourceLabel: 'dandan' },
  ], 'dandan＆bilibili');

  assert.deepStrictEqual(out.map(d => d.t), [10, 10.03], '相隔 10ms 合并为一点，30ms 另起一点');
});

test('danmu convertToDanmakuJson 多源且按分钟去重时同分钟内容合并', () => {
  Globals.init({ GROUP_MINUTE: '1', DANMU_LIMIT: '0', CONVERT_COLOR: 'default', BLOCKED_WORDS: '' });
  // 同样两条数据，开启分组后应落在同一分钟区间内被合并，用于对照上一条用例的分组粒度
  const out = convertToDanmakuJson([
    { p: '10.00,1,16777215,[bilibili]', m: '同一句话', cid: 1, t: 10, _sourceLabel: 'bilibili' },
    { p: '10.50,1,16777215,[dandan]', m: '同一句话', cid: 2, t: 10.5, _sourceLabel: 'dandan' },
  ], 'dandan＆bilibili');

  assert.strictEqual(out.length, 1, '开启分钟分组后同一分钟内的相同内容应合并');
  assert.strictEqual(out[0].p, '10.00,1,16777215,[bilibili＆dandan]', '合并后带上两个来源标签');
});

test('formatDanmuResponse 导出含 U+0008 的弹幕为 XML 返回 HTTP 200 application/xml', async () => {
  const sample = { count: 1, comments: [{ p: '1.00,1,16777215,[qq]', m: '甲\b乙' }] };
  for (const mode of ['full', 'lite']) {
    Globals.init({ LOG_LEVEL: 'error', DAN_ANY_MODE: mode });
    try {
      for (const context of [{}, { cacheKey: `test:xml-ctrl:${mode}` }]) {
        const res = await formatDanmuResponse(sample, 'xml', context);
        assert.strictEqual(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/xml/);
        const body = await res.text();
        assert.ok(body.includes('甲乙'));
        assert.ok(!body.includes('\b'));
      }
    } finally {
      resetSearchState();
    }
  }
});

test('formatDanmuResponse 在 XML 转换失败时返回 HTTP 500 而非静默回退 200 JSON', async () => {
  const badComment = { p: {}, m: 'error' };
  badComment.p.toString = () => { throw new Error('fixture xml failure'); };
  Globals.init({ LOG_LEVEL: 'error', DAN_ANY_MODE: 'full' });
  try {
    for (const context of [{}, { cacheKey: 'test:xml-error:cached' }]) {
      const res = await formatDanmuResponse({ count: 1, comments: [badComment] }, 'xml', context);
      assert.strictEqual(res.status, 500);
      const body = await res.json();
      assert.strictEqual(body.success, false);
      assert.strictEqual(body.errorCode, 500);
      assert.strictEqual(body.comments, undefined);
    }
  } finally {
    resetSearchState();
  }
});

test('convertToDanmakuJson 保留全黑 0，缺失颜色仍默认白色', () => {
  Globals.init({ CONVERT_COLOR: 'default', GROUP_MINUTE: '0' });
  const rows = convertToDanmakuJson([
    { progress: 1000, mode: 1, color: 0, content: 'black' },
    { timepoint: '2.00', ct: 1, color: 0, content: 'black2' },
    { progress: 3000, mode: 1, content: 'default' },
  ], 'bilibili');
  assert.deepEqual(rows.map(row => Number(row.p.split(',')[2])), [0, 0, 16777215]);
});
