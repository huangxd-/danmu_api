import test from 'node:test';
import assert from 'node:assert/strict';
import IqiyiSource from '../../sources/iqiyi.js';
import BilibiliSource from '../../sources/bilibili.js';
import { parseDanmakuBase64 } from '../../utils/codec-util.js';
import { importSourceDanAny } from '../../utils/dan-any.js';

const iqiyi = new IqiyiSource();
const bili = new BilibiliSource();

function varint(value) {
  const out = [];
  let v = BigInt(value);
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

function fieldVarint(field, value) {
  return [...varint((field << 3) | 0), ...varint(value)];
}

function fieldBytes(field, bytes) {
  const payload = typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes;
  return [...varint((field << 3) | 2), ...varint(payload.length), ...payload];
}

function wrapField1(body) {
  return new Uint8Array([0x0a, ...varint(body.length), ...body]);
}

function semantic(comment) {
  return {
    timepoint: comment.timepoint,
    ct: comment.ct,
    color: comment.color,
    content: comment.content,
    like: comment.like ?? 0,
    ...(comment.color_v2 ? { color_v2: comment.color_v2 } : {}),
  };
}

const iqiyiMapper = ({ time, mode, color, text, like, colorV2 }) => ({
  content: text,
  showTime: String(time),
  color: color.toString(16).padStart(6, '0'),
  ct: mode,
  like: like ?? 0,
  ...(colorV2 ? { color_v2: colorV2 } : {}),
});

test('爱奇艺 XML 手写兜底与 dan-any 适配器逐字段一致', async () => {
  const xml = `<?xml version="1.0"?><danmu><data><entry><int>1</int><list>
    <bulletInfo><content>滚动弹幕</content><showTime>1</showTime><color>ffffff</color><contentType>0</contentType><likeCount>2</likeCount></bulletInfo>
    <bulletInfo><content>顶部弹幕</content><showTime>2</showTime><color>ff0000</color><contentType>100</contentType><likeCount>5</likeCount></bulletInfo>
    <bulletInfo><content>角色顶部</content><showTime>3</showTime><color>00ff00</color><contentType>108</contentType></bulletInfo>
    <bulletInfo><content>底部弹幕</content><showTime>4</showTime><color>0000ff</color><contentType>200</contentType><likeCount>1</likeCount></bulletInfo>
    <bulletInfo><content>角色底部</content><showTime>5</showTime><color>ffff00</color><contentType>208</contentType></bulletInfo>
    <bulletInfo><content>省略可选字段</content><showTime>6</showTime><contentType>0</contentType></bulletInfo>
  </list></entry></data></danmu>`;
  const raw = Buffer.from(xml, 'utf8');
  const fallback = iqiyi.formatComments(iqiyi._parseIqiyiXmlDanmu(xml)).map(semantic);
  const danAny = iqiyi.formatComments(await importSourceDanAny('dan_any.adapter.iqiyi-xml', raw, {
    extractLikes: true,
    preserveGradient: true,
    rawRecordMapper: iqiyiMapper,
  })).map(semantic);
  assert.deepEqual(fallback, danAny);
});

test('爱奇艺 PB 手写兜底与 dan-any 适配器逐字段一致（含 contentType 与 color_v2 渐变）', async () => {
  const gradient = JSON.stringify({ type: 1, details: JSON.stringify(['ffdbab', 'ffcc84']), orientation: '90deg' });
  const item = (content, showTime, color, contentType, like, colorInfo) => [
    ...fieldBytes(2, content),
    ...fieldBytes(6, showTime),
    ...fieldBytes(8, color),
    ...fieldVarint(12, contentType),
    ...(like === undefined ? [] : fieldVarint(14, like)),
    ...(colorInfo === undefined ? [] : fieldBytes(63, colorInfo)),
  ];
  const block = [
    ...fieldBytes(1, '1'),
    ...fieldBytes(2, item('滚动弹幕', '1', 'ffffff', 0, 2)),
    ...fieldBytes(2, item('顶部弹幕', '2', 'ff0000', 100, 5)),
    ...fieldBytes(2, item('底部弹幕', '3', '0000ff', 200)),
    ...fieldBytes(2, item('渐变弹幕', '4', 'ffffff', 0, 1, gradient)),
  ];
  const raw = new Uint8Array([...fieldBytes(1, 'A00000'), ...fieldBytes(6, block)]);
  const fallback = iqiyi.formatComments(iqiyi._parseIqiyiProtoDanmu(raw)).map(semantic);
  const danAny = iqiyi.formatComments(await importSourceDanAny('dan_any.adapter.iqiyi-pb', raw, {
    extractLikes: true,
    preserveGradient: true,
    rawRecordMapper: iqiyiMapper,
  })).map(semantic);
  assert.equal(fallback.length, 4);
  assert.deepEqual(fallback, danAny);
  assert.equal(fallback[3].color_v2, '16767915,16764036');
});

test('B 站 PB 手写兜底与 dan-any 适配器逐字段一致（含 proto3 默认值与 field 22 animation）', async () => {
  const withDefaults = [
    ...fieldBytes(7, '默认字段弹幕'),
    ...fieldBytes(22, '{"from":1}'),
  ];
  const withTop = [
    ...fieldVarint(2, 12340),
    ...fieldVarint(3, 5),
    ...fieldVarint(5, 16711680),
    ...fieldBytes(7, '顶部弹幕'),
    ...fieldBytes(12, '123456'),
    ...fieldVarint(15, 7),
  ];
  const withEmptyText = [
    ...fieldVarint(2, 20000),
    ...fieldVarint(3, 1),
    ...fieldBytes(7, '   '),
  ];
  const raw = new Uint8Array([...wrapField1(withDefaults), ...wrapField1(withTop), ...wrapField1(withEmptyText)]);
  const biliMapper = ({ record, positionMs, mode, color, text, like }) => ({
    id: String(record.id ?? ''),
    progress: positionMs,
    mode,
    color,
    content: text,
    like_num: like ?? 0,
  });
  const fallback = parseDanmakuBase64(Buffer.from(raw).toString('base64'))
    .map(item => semantic(bili.formatComments([item])[0]));
  const danAny = (await importSourceDanAny('dan_any.adapter.bili-pb', raw, {
    extractLikes: true,
    preserveGradient: true,
    rawRecordMapper: biliMapper,
  })).map(item => semantic(bili.formatComments([item])[0]));
  assert.deepEqual(fallback, danAny);
});
