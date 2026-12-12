import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { assPatches, patchAss } from '../../../scripts/patch-ass.js';
import { convertDanAny } from '../../utils/dan-any.js';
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

test('ASS dependency patch validates original bytes, is idempotent and rejects unknown contents', () => {
  const require = createRequire(import.meta.url);
  const installed = readFileSync(require.resolve('@dan-uni/dan-any-ext-ass'), 'utf8');
  let original = installed;
  for (const [before, after] of [...assPatches].reverse()) original = original.replace(after, before);
  assert.equal(createHash('sha256').update(original).digest('hex'), '0e24c5794a94cdc10c274ad8538cf64cf72e68809f75cf41dd4a8dcb5c8aff2a');
  assert.equal(patchAss(original, '2.2.3'), installed);
  assert.equal(patchAss(installed, '2.2.3'), installed);
  assert.throws(() => patchAss(original, '2.2.4'), /Unsupported/);
  assert.throws(() => patchAss(original + ' ', '2.2.3'), /Unexpected/);
  let partial = original;
  for (const [before, after] of assPatches.slice(0, -1)) partial = partial.replace(before, after);
  assert.equal(patchAss(partial, '2.2.3'), installed);
  assert.throws(() => patchAss(original.replace(';var u=', ';var U='), '2.2.3'), /Unexpected/);
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    assert.equal(typeof globalThis.require, 'undefined');
    await import('@dan-uni/dan-any-ext-ass');
    assert.equal(typeof globalThis.require, 'undefined');
  `], { cwd: new URL('../../../', import.meta.url), stdio: 'pipe' });
});

test('ASS output has valid colors, styles, mixed modes, preserved lanes and centisecond timestamps', async () => {
  const original = structuredClone(comments);
  const ass = await render();
  assert.match(ass, /^\[Script Info\]/);
  assert.match(ass, /PlayResX: 1920\nPlayResY: 1080/);
  assert.doesNotMatch(ass, /NaN|NAN|undefined|;Raw/);
  const styles = [...ass.matchAll(/^Style: ([^,]+),[^,]+,[^,]+,(&H[0-9A-F]{8}),/gm)];
  assert.equal(styles.length, 3);
  const names = styles.map(match => match[1]);
  const rows = events(ass);
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.ok(names.includes(row[3]));
    assert.equal(row[1], '0:00:01.05');
  }
  const scrollRows = rows.filter(row => row.join(',').includes('\\move('));
  assert.equal(scrollRows.length, 2);
  assert.ok(scrollRows.every(row => row[2] === '0:00:11.05'));
  assert.ok(rows.filter(row => row.join(',').includes('\\pos(')).every(row => row[2] === '0:00:06.05'));
  const lanes = [...ass.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  assert.equal(new Set(lanes).size, 2);
  const positions = [...ass.matchAll(/\\(?:move|pos)\([^,]+,([^,)]+)/g)].map(match => Number(match[1]));
  assert.ok(positions.every(position => position >= 0 && position + 40 <= 432));
  assert.match(ass, /\\c&H0000FF/);
  assert.match(ass, /滚动｛一｝＼N/);
  assert.deepEqual(comments, original);
  const rollover = await render([{ p: '59.999,1,16777215,test', m: '进位' }]);
  assert.equal(events(rollover)[0][1], '0:01:00.00');
});

test('ASS conversion accepts decimal-second timestamps without Protobuf export', async () => {
  const ass = await render([{ p: '8.04,1,16777215,test', m: '小数秒' }]);
  const rows = events(ass);
  assert.equal(rows.length, 1);
  assert.equal(rows[0][1], '0:00:08.04');
  assert.match(rows[0].join(','), /小数秒/);
});

test('ASS maps all six settings, including zero opacity, and falls back for invalid settings', async () => {
  const ass = await render(comments, {
    assFontName: ' Test,Font\n ', assFontSize: '32', assOpacity: '80',
    assDisplayArea: '50', assScrollDuration: '9', assStaticDuration: '3',
  });
  assert.match(ass, /Style: F1,Test Font,32,&H33FFFFFF/);
  for (const row of events(ass)) assert.equal(row[2], row.join(',').includes('\\move(') ? '0:00:10.05' : '0:00:04.05');
  const positions = [...ass.matchAll(/\\(?:move|pos)\([^,]+,([^,)]+)/g)].map(match => Number(match[1]));
  assert.ok(positions.every(position => position >= 0 && position + 32 <= 540));
  assert.match(await render(comments, { assOpacity: '0' }), /Style: F1,Microsoft YaHei,40,&HFFFFFFFF/);
  const defaults = await render();
  assert.equal(await render(comments, {
    assFontName: ',\n', assFontSize: 'abc', assOpacity: '101', assDisplayArea: 'Infinity',
    assScrollDuration: '-1', assStaticDuration: '31',
  }), defaults);
});

test('ASS defaults keep the previous 1080p style and scale with resolution', async () => {
  const style = ass => ass.split('\n').find(line => line.startsWith('Style: F1'));
  const playRes = ass => ass.match(/PlayResX: (\d+)\nPlayResY: (\d+)/).slice(1).map(Number);
  const defaults = await render();
  assert.deepEqual(playRes(defaults), [1920, 1080]);
  assert.match(style(defaults), /^Style: F1,Microsoft YaHei,40,&H/);
  assert.match(style(defaults), /,0,0,0,100,100,0,0,1,2,0,7,0,0,0,0$/);

  const hd = await render(comments, { assResolution: '720p', assFontName: 'HD Font', assFontSize: '40', assOutline: '2', assLineGap: '2', assSideMargin: '2' });
  assert.deepEqual(playRes(hd), [1280, 720]);
  assert.match(style(hd), /^Style: F1,HD Font,27,&H/);
  assert.match(style(hd), /,0,0,0,100,100,0,0,1,1.333,0,7,0,0,0,0$/);

  const uhd = await render(comments, { assResolution: '4k', assFontName: 'UHD Font', assFontSize: '40', assOutline: '2' });
  assert.deepEqual(playRes(uhd), [3840, 2160]);
  assert.match(style(uhd), /^Style: F1,UHD Font,80,&H/);
  assert.match(style(uhd), /,0,0,0,100,100,0,0,1,4,0,7,0,0,0,0$/);
});

test('ASS bold, outline and padding settings change styles and lane positions', async () => {
  const style = ass => ass.split('\n').find(line => line.startsWith('Style: F1'));
  const lanes = ass => [...ass.matchAll(/\\move\([^,]+,([^,]+),/g)].map(match => Number(match[1]));
  const plain = await render();
  const decorated = await render(comments, {
    assBold: 'true', assOutline: '5', assLineGap: '8', assSideMargin: '12',
  });
  assert.match(style(plain), /,0,0,0,100,100,0,0,1,2,0,7,0,0,0,0$/);
  assert.match(style(decorated), /,1,0,0,0,100,100,0,0,1,5,0,7,0,0,0,0$/);
  assert.match(style(await render(comments, { assOutline: '0' })), /,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,0$/);
  assert.equal(lanes(plain)[0], 2);
  assert.equal(lanes(decorated)[0], 8);
  assert.match(decorated, /\\move\(1932,8,/);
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
