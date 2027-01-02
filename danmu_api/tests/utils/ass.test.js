import test from 'node:test';
import assert from 'node:assert/strict';
import { convertDanAny, setDanAnyBackendForTest } from '../../utils/dan-any.js';
import { formatDanmuResponse } from '../../utils/danmu-util.js';
import { Globals } from '../../configs/globals.js';

const comments = [
  { p: '1.05,5,16777215,test', m: '顶部' },
  { p: '1.05,1,16711680,test', m: '滚动{一}\\N' },
  { p: '1.05,1,16777215,test', m: '滚动二' },
  { p: '1.05,4,255,test', m: '底部' },
];
const render = async (data = comments, envs = {}) => (await convertDanAny({ comments: data }, 'ass', envs)).data;
const events = ass => ass.split('\n').filter(line => line.startsWith('Dialogue:')).map(line => line.slice(10).split(','));

test('ASS output has valid colors, styles, mixed modes, preserved lanes and centisecond timestamps', async () => {
  const original = structuredClone(comments);
  const ass = await render();
  assert.match(ass, /^\[Script Info\]/);
  assert.match(ass, /PlayResX: 1920\nPlayResY: 1080/);
  assert.doesNotMatch(ass, /NaN|NAN|undefined|;DanAnyV3|;Raw/);
  const styles = [...ass.matchAll(/^Style: ([^,]+),[^,]+,[^,]+,(&H[0-9A-F]{8}),/gm)];
  assert.equal(styles.length, 1);
  assert.equal(styles[0][1], 'Default');
  const rows = events(ass);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row[3], 'Default');
    assert.equal(row[1], '0:00:01.05');
  }
  const scrollRows = rows.filter(row => row.join(',').includes('\\move('));
  assert.equal(scrollRows.length, 2);
  assert.ok(scrollRows.every(row => row[2] === '0:00:11.05'));
  assert.ok(rows.filter(row => row.join(',').includes('\\pos(')).every(row => row[2] === '0:00:06.05'));
  const lanes = [...ass.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.equal(new Set(lanes).size, 2);
  assert.ok(lanes.every(y => y >= 2 && y + 44 <= 432));
  assert.match(ass, /\\an8\\pos\(960,2\)/);
  assert.match(ass, /\\an2\\pos\(960,1020\)/);
  assert.match(ass, /\\c&H0000FF&/);
  assert.match(ass, /滚动\\\{一\\\}\\\u200BN/);
  assert.deepEqual(comments, original);
  const rollover = await render([{ p: '59.999,1,16777215,test', m: '进位' }]);
  assert.equal(events(rollover)[0][1], '0:01:00.00');
});

test('ASS conversion accepts decimal-second timestamps and generic.ass alias', async () => {
  const ass = await render([{ p: '8.04,1,16777215,test', m: '小数秒' }]);
  const rows = events(ass);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], '0:00:08.04');
  assert.match(rows[0].join(','), /小数秒/);
  const alias = await convertDanAny({ comments: [{ p: '8.04,1,16777215,test', m: '小数秒' }] }, 'generic.ass');
  assert.equal(alias.type, 'ass');
  assert.equal(alias.data, ass);
});

test('ASS maps all six settings, including zero opacity, and falls back for invalid settings', async () => {
  const ass = await render(comments, {
    assFontName: ' Test,Font\n ', assFontSize: '32', assOpacity: '80',
    assDisplayArea: '50', assScrollDuration: '9', assStaticDuration: '3',
  });
  assert.match(ass, /Style: Default,Test Font,32,&H33FFFFFF/);
  for (const row of events(ass)) assert.equal(row[2], row.join(',').includes('\\move(') ? '0:00:10.05' : '0:00:04.05');
  const scrollYs = [...ass.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.ok(scrollYs.every(y => y >= 2 && y + 36 <= 540));
  assert.match(ass, /\\an8\\pos\(960,2\)/);
  assert.match(ass, /\\an2\\pos\(960,1020\)/);
  assert.match(await render(comments, { assOpacity: '0' }), /Style: Default,Microsoft YaHei,40,&HFFFFFFFF/);
  const defaults = await render();
  assert.equal(await render(comments, {
    assFontName: ',\n', assFontSize: 'abc', assOpacity: '101', assDisplayArea: 'Infinity',
    assScrollDuration: '-1', assStaticDuration: '31', assTopArea: '101', assBottomIgnoreReserve: 'maybe',
  }), defaults);
  assert.equal(await render(comments, { assTopArea: '0', assBottomIgnoreReserve: false }), defaults);
  assert.match(await render(comments, { assBottomIgnoreReserve: true }), /\\an2\\pos\(960,1080\)/);
});

test('ASS static duration 0 hides top and bottom danmaku while keeping scroll', async () => {
  for (const mode of ['lite', 'full']) {
    const ass = (await convertDanAny({ comments }, 'ass', { assStaticDuration: '0' }, { mode })).data;
    const rows = events(ass);
    assert.equal(rows.length, 2, `${mode} 仅保留滚动弹幕`);
    assert.ok(rows.every(row => row.join(',').includes('\\move(')), `${mode} 输出仅含滚动弹幕`);
    assert.doesNotMatch(ass, /顶部|底部/);
    const onlyStatic = [{ p: '1.05,5,16777215,test', m: '顶部' }, { p: '1.05,4,255,test', m: '底部' }];
    const empty = (await convertDanAny({ comments: onlyStatic }, 'ass', { assStaticDuration: '0' }, { mode })).data;
    assert.match(empty, /^\[Script Info\]/, `${mode} 无弹幕时仍输出合法 ASS`);
    assert.equal(events(empty).length, 0);
  }
});

test('ASS defaults keep the 1080p style and scale with resolution', async () => {
  const style = ass => ass.split('\n').find(line => line.startsWith('Style: Default'));
  const playRes = ass => ass.match(/PlayResX: (\d+)\nPlayResY: (\d+)/).slice(1).map(Number);
  const defaults = await render();
  assert.deepEqual(playRes(defaults), [1920, 1080]);
  assert.match(style(defaults), /^Style: Default,Microsoft YaHei,40,&H/);
  assert.match(style(defaults), /,0,0,0,100,100,0,0,1,2,0,7,0,0,0,0$/);

  const hd = await render(comments, { assResolution: '720p', assFontName: 'HD Font', assFontSize: '40', assOutline: '2', assLineGap: '2', assSideMargin: '2' });
  assert.deepEqual(playRes(hd), [1280, 720]);
  assert.match(style(hd), /^Style: Default,HD Font,27,&H/);
  assert.match(style(hd), /,0,0,0,100,100,0,0,1,1.333,0,7,0,0,0,0$/);

  const uhd = await render(comments, { assResolution: '4k', assFontName: 'UHD Font', assFontSize: '40', assOutline: '2' });
  assert.deepEqual(playRes(uhd), [3840, 2160]);
  assert.match(style(uhd), /^Style: Default,UHD Font,80,&H/);
  assert.match(style(uhd), /,0,0,0,100,100,0,0,1,4,0,7,0,0,0,0$/);
});

test('ASS bold, outline, line gap and side margin change styles and layout', async () => {
  const style = ass => ass.split('\n').find(line => line.startsWith('Style: Default'));
  const topY = ass => Number(ass.match(/\\pos\([^,]+,([^,)]+)\)/)[1]);
  const plain = await render();
  const decorated = await render(comments, {
    assBold: 'true', assOutline: '5', assLineGap: '8', assSideMargin: '12',
  });
  assert.match(style(plain), /,0,0,0,100,100,0,0,1,2,0,7,0,0,0,0$/);
  assert.match(style(decorated), /,1,0,0,0,100,100,0,0,1,5,0,7,0,0,0,0$/);
  assert.match(style(await render(comments, { assOutline: '0' })), /,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,0$/);
  assert.equal(topY(plain), 2);
  assert.equal(topY(decorated), 8);

  const twoScroll = [
    { p: '0,1,16777215,test', m: '测试弹幕内容长度' },
    { p: '1.46,1,16777215,test', m: '后续测试弹幕' },
  ];
  const scrollLanes = ass => [...ass.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  const tight = scrollLanes(await render(twoScroll, { assSideMargin: '0' }));
  const spaced = scrollLanes(await render(twoScroll, { assSideMargin: '20' }));
  assert.equal(new Set(tight).size, 1);
  assert.equal(new Set(spaced).size, 2);
});

test('ASS invalid new settings fall back to defaults and mix case-insensitive resolutions', async () => {
  const defaults = await render();
  assert.equal(await render(comments, {
    assBold: 'maybe', assOutline: '-1', assLineGap: '21', assSideMargin: 'NaN', assResolution: '8k',
  }), defaults);
  const playRes = ass => ass.match(/PlayResX: (\d+)\nPlayResY: (\d+)/).slice(1).map(Number);
  assert.deepEqual(playRes(await render(comments, { assResolution: '720P' })), [1280, 720]);
  assert.deepEqual(playRes(await render(comments, { assResolution: '4K' })), [3840, 2160]);
  assert.deepEqual(playRes(await render(comments, { assResolution: '1080P' })), [1920, 1080]);
});

test('ASS skips invalid records, handles empty data and leaves segment lists as JSON', async () => {
  const ass = await render([
    { p: '1,1,16777215,test', m: '有效' },
    ...['-1,1', 'NaN,1', ',1', '2,6', '3,7'].map(parts => ({ p: `${parts},16777215,test`, m: '无效' })),
    { p: '2,1,16777215,test', m: ' \n ' }, null,
  ]);
  assert.equal(events(ass).length, 1);
  assert.doesNotMatch(ass, /无效/);
  assert.equal(events(await render([])).length, 0);
  const segmentData = { comments: { segmentList: [{ url: 'segment' }] } };
  const response = await formatDanmuResponse(segmentData, 'ass');
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.deepEqual(await response.json(), segmentData);
});

test('ASS conversion errors fall back to JSON without changing other response formats', async () => {
  const badComment = { p: {}, m: 'error' };
  badComment.p.toString = () => { throw new Error('fixture conversion failure'); };
  const response = await formatDanmuResponse({ comments: [badComment] }, 'ass');
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.equal((await response.json()).comments[0].m, 'error');
  Globals.init({ ASS_FONT_SIZE: 'bad', ASS_OPACITY: 'bad' });
  try {
    for (const format of ['json', 'xml']) {
      const result = await formatDanmuResponse({ comments }, format);
      assert.equal(result.status, 200);
      assert.match(result.headers.get('content-type'), new RegExp(format));
    }
  } finally { Globals.init({}); }
});

test('ASS display area only constrains scroll lanes while bottom danmaku stays anchored above scaled subtitle reserve', async () => {
  const crowded = [
    ...Array.from({ length: 14 }, (_, i) => ({ p: '1.00,1,16777215,test', m: `滚动-${i}` })),
    { p: '1.00,5,16711680,test', m: '顶部固定' },
    { p: '1.00,4,65280,test', m: '底部固定一' },
    { p: '1.00,4,255,test', m: '底部固定二' },
  ];

  const ass1080 = await render(crowded, { assDisplayArea: '40' });
  const scroll1080 = [...ass1080.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.ok(scroll1080.length > 0 && scroll1080.length < 14);
  assert.ok(scroll1080.every(y => y >= 2 && y + 44 <= 432));
  assert.match(ass1080, /\\an8\\pos\(960,2\)/);
  assert.match(ass1080, /\\an2\\pos\(960,1020\)/);
  assert.match(ass1080, /\\an2\\pos\(960,974\)/);

  const assHalf = await render(crowded, { assDisplayArea: '50' });
  const scrollHalf = [...assHalf.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.ok(scrollHalf.length > scroll1080.length);
  assert.ok(scrollHalf.every(y => y >= 2 && y + 44 <= 540));
  assert.match(assHalf, /\\an2\\pos\(960,1020\)/);

  const ass720 = await render(crowded, { assResolution: '720p', assDisplayArea: '40' });
  const scroll720 = [...ass720.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.ok(scroll720.length > 0 && scroll720.every(y => y >= 1 && y + 30 <= 288));
  assert.match(ass720, /\\an8\\pos\(640,1\)/);
  assert.match(ass720, /\\an2\\pos\(640,680\)/);

  const ass4k = await render(crowded, { assResolution: '4k', assDisplayArea: '40' });
  const scroll4k = [...ass4k.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.ok(scroll4k.length > 0 && scroll4k.every(y => y >= 4 && y + 88 <= 864));
  assert.match(ass4k, /\\an8\\pos\(1920,4\)/);
  assert.match(ass4k, /\\an2\\pos\(1920,2040\)/);
});

test('ASS output is identical between WASM and pure-JS backends', async () => {
  const envs = {
    assFontName: 'Test Font', assFontSize: '36', assBold: 'true',
    assResolution: '720p', assOutline: '3', assLineGap: '4', assSideMargin: '6',
    assOpacity: '75', assDisplayArea: '60', assScrollDuration: '8', assStaticDuration: '4',
  };
  try {
    setDanAnyBackendForTest('wasm');
    const wasmAss = await render(comments, envs);
    setDanAnyBackendForTest('js');
    const jsAss = await render(comments, envs);
    assert.equal(jsAss, wasmAss);
  } finally {
    setDanAnyBackendForTest('auto');
  }
});
