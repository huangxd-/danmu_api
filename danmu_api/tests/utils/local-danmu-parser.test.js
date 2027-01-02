import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import { logviewJsContent } from '../../ui/js/logview.js';
import { configureDanAny, convertDanAny, setDanAnyBackendForTest } from '../../utils/dan-any.js';
import {
  buildLegacyLocalDanmuResourceKey,
  buildLocalDanmuResourceKey,
  groupLocalDanmuResources,
  parseLocalDanmu,
  normalizeLocalSeason,
} from '../../utils/local-danmu-parser.js';
import { localDanmuEncodings, localDanmuExpected, localDanmuJson } from '../helpers/local-danmu.js';

const assFixture = (events, styles = '', wrapStyle = 2) => `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: ${wrapStyle}
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styles || 'Style: Default,Microsoft YaHei,40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,7,0,0,0,0'}
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.map(text => `Dialogue: 0,0:00:01.18,0:00:06.18,Default,,0,0,0,,${text}`).join('\n')}`;

test('UTF-8 and UTF-16 JSON inputs preserve literal replacement characters and decode identically via dan-any', async () => {
  for (const [encoding, encode] of localDanmuEncodings) {
    const parsed = await parseLocalDanmu(encode(localDanmuJson), 'danmu.json');
    assert.deepEqual(parsed, localDanmuExpected, encoding);
  }
});

test('local XML parses Bilibili standard attributes via dan-any', async () => {
  const xml = '<i>'
    + '<d p="1.00,1,25,16777215,1700000000,0,abc,1001">白色弹幕</d>'
    + '<d p="2.00,4,25,16711680,1700000001,0,abc,1002">红色底部</d>'
    + '<d p="3.50,5,25,255,1700000002,0,abc,1003">蓝色顶部</d>'
    + '</i>';
  const result = await parseLocalDanmu(Buffer.from(xml, 'utf8'), 'bili.xml');
  assert.equal(result.format, 'bili.xml');
  assert.deepEqual(result.comments, [
    { p: '1.00,1,16777215', m: '白色弹幕' },
    { p: '2.00,4,16711680', m: '红色底部' },
    { p: '3.50,5,255', m: '蓝色顶部' },
  ]);
  assert.deepEqual(result.errors, []);
});

test('local ASS/SSA parses override tags, drawings, WrapStyle, style resets and escaped braces via dan-any', async context => {
  const ass = assFixture([
    String.raw`{\an7\move(1920,0,-200,0)\c&H0000FF&}滚动,弹幕`,
    String.raw`{\an7\pos(900,10)\c&H02F1FE&}顶部`,
    String.raw`{\an7\pos(900,1020)\c&H000000&}黑色底部`,
    String.raw`{\an7\move(1920,40,-200,40)}文字\{括号\}与<(ºOº)>`,
  ]).replace('Dialogue: 0,0:00:01.18,0:00:06.18', 'Dialogue: 0,0:00:01.09,0:00:10.09');
  const result = await parseLocalDanmu(Buffer.from(ass, 'utf8'), 'test.ass');
  assert.equal(result.format, 'generic.ass');
  assert.deepEqual(result.comments, [
    { p: '1.09,1,16711680', m: '滚动,弹幕' },
    { p: '1.18,5,16707842', m: '顶部' },
    { p: '1.18,4,0', m: '黑色底部' },
    { p: '1.18,1,16777215', m: '文字{括号}与<(ºOº)>' },
  ]);
  assert.deepEqual(result.errors, []);

  // Full 解析复杂绘图/换行以及旧式 SSA；Lite 默认不会预热 Full。
  configureDanAny({ mode: 'full' });
  context.after(() => configureDanAny({ mode: 'lite' }));
  const drawingAss = assFixture([
    String.raw`{\p1}m 0 0 l 100 100{\p0}甲\h乙\n丙\N丁`,
    String.raw`{\p1}m 0 0 l 10 10`,
  ]);
  const drawingRes = await parseLocalDanmu(Buffer.from(drawingAss, 'utf8'), 'drawing.ass');
  assert.deepEqual(drawingRes.comments.map(c => c.m), ['甲 乙\n丙\n丁']);

  const wrap0 = await parseLocalDanmu(Buffer.from(assFixture([String.raw`甲\n乙`, String.raw`{\q2}甲\n乙`], '', 0), 'utf8'), 'wrap.ass');
  assert.deepEqual(wrap0.comments.map(c => c.m), ['甲 乙', '甲\n乙']);

  const ssa = [
    '[Script Info]',
    'WrapStyle: 0',
    '[V4 Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding',
    'Style: Default,Arial,28,255,0,0,0,0,0,1,2,0,2,0,0,0,0,0',
    '[Events]',
    'Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    String.raw`Dialogue: Marked=0,0:00:01.00,0:00:05.00,Default,,0,0,0,,{\p1}m 0 0 l 10 10{\p0}`,
    String.raw`Dialogue: Marked=0,0:00:02.00,0:00:06.00,Default,,0,0,0,,{\a6\t(0,500,\c&H00FF00&)}line1\nline2`,
  ].join('\n');
  const ssaRes = await parseLocalDanmu(Buffer.from(ssa, 'utf8'), 'legacy.ssa');
  assert.equal(ssaRes.format, 'generic.ass');
  assert.deepEqual(ssaRes.comments, [{ p: '2.00,5,16711680', m: 'line1 line2' }]);
});

test('local ASS literal markup remains text in the API JSON response viewer', async () => {
  const result = await parseLocalDanmu(Buffer.from(assFixture(['<svg onload=alert(1)>', '<(ºOº)> & "正文"']), 'utf8'), 'test.ass');
  const context = vm.createContext({ window: {} });
  vm.runInContext(logviewJsContent, context);
  const html = context.highlightJSON(result);
  const encoded = html.replace(/<\/?span(?: class="[a-z]+")?>/g, '');
  assert.doesNotMatch(encoded, /[<>]/);
  const displayed = encoded.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  assert.deepEqual(JSON.parse(displayed), result);
});

test('local parser auto-detects multi-platform JSON, binary Protobuf, compressed streams and delimited text via dan-any', async () => {
  const sample = {
    comments: [
      { cid: 1, p: '1.50,1,16777215,u1', m: '普通弹幕' },
      { cid: 2, p: '12.25,4,255,u2', m: '底部弹幕' },
      { cid: 3, p: '90.50,5,16711680,u3', m: '顶部弹幕' },
    ],
  };

  for (const [format, filename] of [
    ['dplayer.json', 'dp.json'],
    ['artplayer.json', 'ap.json'],
    ['baha.json', 'baha.json'],
    ['vod.json', 'vod.json'],
    ['lanerc.json', 'lanerc.json'],
    ['5dm.json', '5dm.json'],
    ['bili.pb', 'seg.pb'],
    ['danuni.v3.bundle', 'bundle.binpb'],
  ]) {
    const exported = await convertDanAny(sample, format);
    const payload = exported.type === 'json'
      ? Buffer.from(JSON.stringify(exported.data), 'utf8')
      : Buffer.from(exported.data);
    const parsed = await parseLocalDanmu(payload, filename);
    if (format === 'bili.pb') {
      assert.ok(['bili.pb', 'bili.pb.bstar'].includes(parsed.format), `unexpected format: ${parsed.format}`);
    } else {
      assert.equal(parsed.format, format, format);
    }
    assert.equal(parsed.comments.length, 3, format);
    assert.deepEqual(parsed.comments.map(c => c.m), ['普通弹幕', '底部弹幕', '顶部弹幕'], format);
  }

  const xml = '<i><d p="5.00,1,25,16777215,1700000000,0,abc,1001">压缩弹幕</d></i>';
  const gzipped = await parseLocalDanmu(gzipSync(Buffer.from(xml, 'utf8')), 'danmu.xml.gz');
  assert.equal(gzipped.format, 'bili.xml');
  assert.deepEqual(gzipped.comments, [{ p: '5.00,1,16777215', m: '压缩弹幕' }]);

  const csv = await parseLocalDanmu(Buffer.from('# comment\n00:01.50,第一条\n10.25\t第二条\n', 'utf8'), 'notes.csv');
  assert.equal(csv.format, 'generic.delimited');
  assert.deepEqual(csv.comments, [
    { p: '1.50,1,16777215', m: '第一条' },
    { p: '10.25,1,16777215', m: '第二条' },
  ]);

  await assert.rejects(() => parseLocalDanmu(Buffer.from(''), 'empty.xml'), /没有有效弹幕/);
  await assert.rejects(() => parseLocalDanmu(Buffer.from('<i></i>'), 'empty.xml'), /没有有效弹幕/);
});

test('local parser works identically on pure-JS backend including gzip, UTF-16 and CSV', async () => {
  try {
    setDanAnyBackendForTest('js');
    const utf16 = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(localDanmuJson, 'utf16le')]);
    assert.deepEqual(await parseLocalDanmu(utf16, 'danmu.json'), localDanmuExpected);

    const xml = '<i><d p="5.00,1,25,16777215,1700000000,0,abc,1001">压缩弹幕</d></i>';
    const gz = await parseLocalDanmu(gzipSync(Buffer.from(xml, 'utf8')), 'danmu.xml.gz');
    assert.equal(gz.format, 'bili.xml');
    assert.deepEqual(gz.comments, [{ p: '5.00,1,16777215', m: '压缩弹幕' }]);

    const csv = await parseLocalDanmu(Buffer.from('00:01.50,第一条\n', 'utf8'), 'notes.csv');
    assert.equal(csv.format, 'generic.delimited');
    assert.deepEqual(csv.comments, [{ p: '1.50,1,16777215', m: '第一条' }]);
  } finally {
    setDanAnyBackendForTest('auto');
  }
});

test('local seasons default to one, allow zero, and reject invalid season numbers', () => {
  for (const value of [undefined, null, '', '  ']) assert.equal(normalizeLocalSeason(value), 1);
  for (const value of [2, '2', 'S02', '第2季', 'Season 2']) assert.equal(normalizeLocalSeason(value), 2);
  for (const value of [0, '0', 'S00', '第0季', 'Season 0']) assert.equal(normalizeLocalSeason(value), 0);
  for (const value of [-1, '2.5', 'abc', '9007199254740992']) assert.equal(normalizeLocalSeason(value), null);
});

test('season keys preserve legacy first-season links and isolate later seasons', () => {
  const fields = { title: '逐玉', year: 2026, type: 'TV', episode: 5 };
  assert.equal(buildLegacyLocalDanmuResourceKey(fields), '逐玉|2026|tv|5');
  assert.match(buildLocalDanmuResourceKey(fields), /^v2-[0-9a-f]{64}$/);
  assert.equal(buildLocalDanmuResourceKey({ ...fields, season: 1 }), buildLocalDanmuResourceKey(fields));
  assert.notEqual(buildLocalDanmuResourceKey({ ...fields, season: 2 }), buildLocalDanmuResourceKey(fields));
  assert.notEqual(buildLocalDanmuResourceKey({ ...fields, season: 0 }), buildLocalDanmuResourceKey(fields));
  assert.equal(buildLegacyLocalDanmuResourceKey({ ...fields, season: 0 }), '逐玉|2026|tv|s0|5');
  assert.throws(() => buildLocalDanmuResourceKey({ ...fields, season: -1 }), /季数/);
});

test('extension-like title endings are distinct and an ambiguous legacy group is separated', () => {
  const fields = { year: 2020, type: 'tv', season: 1 };
  const rows = [
    { ...fields, title: 'Manual.json', episode: 1 },
    { ...fields, title: 'Manual.xml', episode: 2 },
  ];
  assert.notEqual(buildLocalDanmuResourceKey(rows[0]), buildLocalDanmuResourceKey({ ...rows[1], episode: 1 }));
  const groups = groupLocalDanmuResources(rows.map(row => ({ ...row, resourceKey: buildLegacyLocalDanmuResourceKey(row) })));
  assert.equal(groups.length, 2);
  assert.ok(groups.every(group => group.groupKey.startsWith('v2-')));
});

test('grouping uses title, year, type and season while sorting actual episode numbers', () => {
  const fields = { title: '逐玉', year: 2026, type: 'TV', season: 1, episode: 10, count: 3, size: 100 };
  const rows = [
    fields,
    { ...fields, title: ' 逐玉 ', type: '电视剧', episode: 5, count: 2 },
    { ...fields, season: 2 },
    { ...fields, year: 2025 },
    { ...fields, type: 'movie' },
    { ...fields, title: '其他剧' },
  ].map(row => ({ ...row, resourceKey: buildLocalDanmuResourceKey(row), comments: [{ m: 'private payload' }] }));
  const groups = groupLocalDanmuResources(rows);
  assert.equal(groups.length, 5);
  const firstSeason = groups.find(group => group.title === '逐玉' && group.year === 2026 && group.type === 'tv' && group.season === 1);
  assert.deepEqual(firstSeason.episodes.map(resource => resource.episode), [5, 10]);
  assert.equal(firstSeason.episodeCount, 2);
  assert.equal(firstSeason.count, 5);
  assert.equal(firstSeason.size, 200);
  assert.ok(groups.every(group => group.episodes.every(resource => !('comments' in resource))));
});

test('season zero groups specials separately from the first season', () => {
  const fields = { title: '特别篇资源', year: 2026, type: 'ova', season: 0, count: 2, size: 50 };
  const rows = [
    { ...fields, episode: 2, count: 1 },
    { ...fields, episode: 1, count: 3 },
    { ...fields, season: 1, episode: 1 },
  ].map(row => ({ ...row, resourceKey: buildLocalDanmuResourceKey(row) }));
  const groups = groupLocalDanmuResources(rows);
  const zero = groups.find(group => group.season === 0);
  assert.ok(zero);
  assert.deepEqual(zero.episodes.map(resource => resource.episode), [1, 2]);
  assert.equal(zero.episodeCount, 2);
  assert.equal(zero.count, 4);
  assert.ok(groups.some(group => group.season === 1));
});
