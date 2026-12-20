import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import { formatDanmuResponse } from '../../utils/danmu-util.js';
import {
  applyDanmuWatermarks,
  decodeDanmuWatermark,
  resolveWatermarkConfig,
  stripWatermarkZeroWidth,
  watermarkInternals,
} from '../../utils/watermark-util.js';

const SECRET = '0123456789abcdef0123456789abcdef';
const WATERMARK = '测试水印';
const NOW = 1700000000000;
const ENVS = {
  danmuWatermarkText: WATERMARK,
  danmuWatermarkSecret: SECRET,
  danmuWatermarkInterval: 300,
};

function sampleData() {
  return {
    count: 3,
    comments: [
      { cid: 1, p: '10.00,1,16777215,[test]', m: '真实弹幕一', t: 10 },
      { cid: 2, p: '410.00,1,16777215,[test]', m: '真实弹幕二', t: 410 },
      { cid: 3, p: '810.00,1,16777215,[test]', m: '真实弹幕三', t: 810 },
    ],
  };
}

function changedComments(output, input) {
  return output.comments.filter((comment, index) => comment.m !== input.comments[index].m);
}

test('watermark config uses non-empty text as the switch and defaults to 300 seconds', () => {
  Globals.init({ LOG_LEVEL: 'error' });

  assert.equal(resolveWatermarkConfig({ danmuWatermarkText: '' }).enabled, false);
  assert.equal(resolveWatermarkConfig({ danmuWatermarkText: '   ' }).enabled, false);
  assert.equal(resolveWatermarkConfig({ danmuWatermarkText: '水' }).enabled, false);

  const defaults = resolveWatermarkConfig({
    danmuWatermarkText: WATERMARK,
    danmuWatermarkSecret: SECRET,
  });
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.intervalSeconds, 300);

  assert.equal(resolveWatermarkConfig({
    danmuWatermarkText: WATERMARK,
    danmuWatermarkInterval: 1,
  }).intervalSeconds, watermarkInternals.MIN_INTERVAL_SECONDS);
  assert.equal(resolveWatermarkConfig({
    danmuWatermarkText: WATERMARK,
    danmuWatermarkInterval: 9999,
  }).intervalSeconds, watermarkInternals.MAX_INTERVAL_SECONDS);

  const longText = resolveWatermarkConfig({
    danmuWatermarkText: '水'.repeat(80),
    danmuWatermarkSecret: SECRET,
  });
  assert.equal(Array.from(longText.text).length, 60);
});

test('watermark injection preserves real danmu and emits a verifiable trace payload', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const input = sampleData();
  const original = structuredClone(input);
  const output = applyDanmuWatermarks(
    input,
    { resourceKey: 'comment:42' },
    { envs: ENVS, now: NOW, nonce: [7, 9] }
  );

  assert.notEqual(output, input);
  assert.deepEqual(input, original, 'input comments must not be mutated');
  assert.equal(output.count, input.count);

  const changed = changedComments(output, input);
  assert.ok(changed.length >= 1);
  const message = changed[0].m;
  assert.ok(!message.includes(WATERMARK), 'visible watermark must be split by zero-width chars');
  assert.ok(stripWatermarkZeroWidth(message).includes(WATERMARK));
  assert.match(message, /[\u200B-\u200D\u2060]/);

  const decoded = decodeDanmuWatermark(message, SECRET, { resourceKey: 'comment:42' });
  assert.equal(decoded.valid, true);
  assert.equal(decoded.resourceMatched, true);
  assert.match(decoded.deploymentTag, /^[0-9a-f]{4}$/);
  assert.equal(decoded.timestamp, new Date(Math.floor(NOW / 60000) * 60000).toISOString());

  const wrongResource = decodeDanmuWatermark(message, SECRET, { resourceKey: 'comment:43' });
  assert.equal(wrongResource.valid, true);
  assert.equal(wrongResource.resourceMatched, false);
  assert.equal(decodeDanmuWatermark(message, 'wrong-secret').valid, false);

  const frame = [0, 3, 0, 1]
    .map(index => watermarkInternals.ZERO_WIDTH_CHARS[index])
    .join('');
  const payloadStart = message.indexOf(frame) + frame.length;
  const tamperIndex = payloadStart + 10;
  const replacement = watermarkInternals.ZERO_WIDTH_CHARS.find(char => char !== message[tamperIndex]);
  const tampered = message.slice(0, tamperIndex) + replacement + message.slice(tamperIndex + 1);
  assert.equal(decodeDanmuWatermark(tampered, SECRET, { resourceKey: 'comment:42' }).valid, false);
});

test('watermark injection respects the configured interval', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const input = {
    count: 5,
    comments: [
      { cid: 1, p: '3,1,16777215,[test]', m: '开头', t: 3 },
      { cid: 2, p: '100,1,16777215,[test]', m: '第一段', t: 100 },
      { cid: 3, p: '320,1,16777215,[test]', m: '第二段', t: 320 },
      { cid: 4, p: '650,1,16777215,[test]', m: '第三段', t: 650 },
      { cid: 5, p: '1000,1,16777215,[test]', m: '结尾', t: 1000 },
    ],
  };
  const output = applyDanmuWatermarks(
    input,
    { resourceKey: 'comment:99' },
    { envs: { ...ENVS, danmuWatermarkInterval: 300 }, now: NOW, nonce: [11, 13] }
  );
  const changed = changedComments(output, input);
  assert.ok(changed.length >= 2 && changed.length <= 4);
  assert.equal(output.comments[0].m, input.comments[0].m, 'comments before 5 seconds stay unchanged');
});

test('watermark disabled returns the original response object', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  const input = sampleData();
  assert.equal(applyDanmuWatermarks(input, {}, { envs: { danmuWatermarkText: '' } }), input);
  assert.equal(applyDanmuWatermarks(input, {}, { envs: { danmuWatermarkText: '   ' } }), input);
});

test('response formatter watermarks JSON, XML, ASS and dan-any output without changing count', async () => {
  Globals.init({
    LOG_LEVEL: 'error',
    DANMU_OUTPUT_FORMAT: 'json',
    DANMU_WATERMARK_TEXT: WATERMARK,
    DANMU_WATERMARK_SECRET: SECRET,
    DANMU_WATERMARK_INTERVAL: '300',
  });
  const input = sampleData();
  const original = structuredClone(input);

  for (const format of ['json', 'xml', 'ass', 'ddplay.json']) {
    const response = await formatDanmuResponse(input, format, { resourceKey: 'comment:10001' });
    const body = await response.text();
    assert.match(body, /[\u200B-\u200D\u2060]/, `${format} should contain a zero-width watermark`);
    assert.ok(stripWatermarkZeroWidth(body).includes(WATERMARK), `${format} should retain the visible text`);
    assert.ok(!body.includes(WATERMARK), `${format} should not expose a contiguous keyword`);
  }

  const jsonResponse = await formatDanmuResponse(input, 'json', { resourceKey: 'comment:10001' });
  const jsonBody = await jsonResponse.json();
  assert.equal(jsonBody.count, input.count);
  const watermarkedMessage = changedComments(jsonBody, input)[0].m;
  assert.equal(decodeDanmuWatermark(watermarkedMessage, SECRET, { resourceKey: 'comment:10001' }).resourceMatched, true);
  assert.deepEqual(input, original, 'formatting must not mutate the caller data');
});

test('watermark leaves segment lists unchanged and disabled formatting stays byte-for-byte equivalent', async () => {
  Globals.init({
    LOG_LEVEL: 'error',
    DANMU_OUTPUT_FORMAT: 'json',
    DANMU_WATERMARK_TEXT: WATERMARK,
    DANMU_WATERMARK_SECRET: SECRET,
  });
  const segmentData = { comments: { segmentList: [{ url: 'segment' }] } };
  const segmentResponse = await formatDanmuResponse(segmentData, 'ass', { resourceKey: 'platform:url' });
  assert.deepEqual(await segmentResponse.json(), segmentData);

  Globals.init({ LOG_LEVEL: 'error', DANMU_OUTPUT_FORMAT: 'json' });
  const input = sampleData();
  const response = await formatDanmuResponse(input, 'json', { resourceKey: 'comment:1' });
  assert.deepEqual(await response.json(), input);
});
