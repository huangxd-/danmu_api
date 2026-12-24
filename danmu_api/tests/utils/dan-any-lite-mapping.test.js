import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { convertDanAny } from '../../utils/dan-any.js';
import { fromLiteRecords, toLiteRecords } from '../../utils/dan-any-lite-mapping.js';
import { processCommentsLite } from '../../utils/dan-any-process.js';

const gradientComment = {
  cid: 201,
  p: '10.00,1,16777215,[dandan]',
  m: '渐变弹幕',
  t: 10,
  color_v2: '16711680,16753920,255',
};

test('Lite record 往返保留与 p 颜色不同的完整渐变 stops', () => {
  const comments = [gradientComment];
  const records = toLiteRecords(comments);

  assert.equal(records[0].colorRgb, 16711680, '记录首色使用渐变起始色');
  assert.equal(records[0].gradEndRgb, 255, '记录末色使用渐变结束色');

  const restored = fromLiteRecords(records, comments);
  assert.equal(restored[0].color_v2, '16711680,16753920,255', '中间 stop 不丢失');
  assert.equal(restored[0].p, '10.00,1,16711680,[dandan]');
});

test('默认颜色模式保留原渐变 stops', () => {
  Globals.init({ LOG_LEVEL: 'error', GROUP_MINUTE: '0', CONVERT_COLOR: 'default' });
  const { comments } = processCommentsLite([gradientComment], Globals.envs);

  assert.equal(comments[0].color_v2, '16711680,16753920,255');
});

test('CONVERT_COLOR=white 时渐变所有 stop 置白且不回写原色', () => {
  Globals.init({ LOG_LEVEL: 'error', GROUP_MINUTE: '0', CONVERT_COLOR: 'white' });
  const { comments } = processCommentsLite([gradientComment], Globals.envs);

  assert.equal(comments[0].color_v2, '16777215,16777215,16777215');
  assert.equal(comments[0].p, '10.00,1,16777215,[dandan]');
});

test('ddplay.json Lite 与 Full 导出都保留渐变起始色', async () => {
  const data = {
    comments: [{ cid: 201, p: '2.5,1,16777215,uid-g', m: '渐变弹幕', color_v2: '16711680,255' }],
  };

  for (const mode of ['lite', 'full']) {
    const result = await convertDanAny(data, 'ddplay.json', {}, { mode });
    assert.equal(result.data.comments[0].color_v2, '16711680,255', mode);
    assert.match(result.data.comments[0].p, /,16711680(?:,|$)/, `${mode} p 首色同步为渐变起始色`);
  }
});
