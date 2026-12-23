import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertDanAny,
  danAnyFormatCatalog,
  danAnyFormats,
  getDanAnyBackend,
  importSourceDanAny,
  setDanAnyBackendForTest,
} from '../../utils/dan-any.js';

const ddplayData = {
  comments: [
    { cid: 101, p: '1.5,1,16777215,uid-a', m: '普通弹幕' },
    { cid: 102, p: '12.25,4,255,uid-b', m: '底部弹幕' },
    { cid: 103, p: '90.5,5,16711680,uid-c', m: '顶部弹幕' },
  ],
};

test('danAnyFormats 暴露全部 34 个非 ASS 的可导出格式且顺序稳定', () => {
  assert.deepEqual(danAnyFormats, [
    'aiyifan.json',
    'animeko.json',
    'artplayer.json',
    'baha.json',
    'bili.pb.bstar',
    'bili.pb',
    'bili.xml',
    'danuni.v2.json',
    'danuni.v2.binpb',
    'danuni.v3.bundle',
    'ddplay.json',
    'dplayer.json',
    'hanjutv.json',
    'hongguo.json',
    'iqiyi.pb',
    'iqiyi.xml',
    'leshi.json',
    'maiduidui.json',
    'mgtv.json',
    'migu.json',
    'renren.json',
    'sohu.json',
    'tencent.json',
    'tencent.pb',
    'tucao.xml',
    'vod.json',
    'xigua.json',
    'xigua.pb',
    'youku.json',
    'generic.delimited',
    'lanerc.json',
    '5dm.json',
    'jiongciyuan.json',
    'dongmanguo.json',
  ]);
  assert.equal(danAnyFormatCatalog.length, danAnyFormats.length);
  assert.ok(!danAnyFormats.includes('ass'));
});

test('convertDanAny 支持全部 v3.3 可导出格式及旧兼容别名并返回正确载体', async () => {
  for (const item of danAnyFormatCatalog) {
    const result = await convertDanAny(ddplayData, item.format);
    assert.notEqual(result, null, `${item.format} 不应返回 null`);
    assert.equal(result.type, item.type, item.format);
    if (item.type === 'json') {
      assert.equal(typeof result.data, 'object', item.format);
      assert.notEqual(result.data, null, item.format);
    } else if (item.type === 'xml') {
      assert.equal(typeof result.data, 'string', item.format);
      assert.ok(result.data.trimStart().startsWith('<?xml'), `${item.format} 应以 <?xml 开头`);
    } else if (item.type === 'text') {
      assert.equal(typeof result.data, 'string', item.format);
      assert.ok(result.data.length > 0, `${item.format} 文本结果不应为空`);
      assert.equal(result.contentType, item.contentType, item.format);
    } else {
      assert.ok(result.data instanceof Uint8Array, item.format);
      assert.ok(result.data.length > 0, `${item.format} 二进制结果不应为空`);
      assert.equal(result.filename, item.filename, item.format);
    }
  }

  const legacyJson = await convertDanAny(ddplayData, 'danuni.json');
  const v2Json = await convertDanAny(ddplayData, 'danuni.v2.json');
  assert.equal(legacyJson.type, 'json');
  assert.deepEqual(legacyJson.data, v2Json.data);

  const legacyPb = await convertDanAny(ddplayData, 'danuni.binpb');
  const v2Pb = await convertDanAny(ddplayData, 'danuni.v2.binpb');
  assert.equal(legacyPb.type, 'binary');
  assert.equal(legacyPb.filename, 'danuni.binpb');
  assert.deepEqual(Buffer.from(legacyPb.data), Buffer.from(v2Pb.data));
});

test('convertDanAny 支持空弹幕输入覆盖全部 34 个可导出格式', async () => {
  for (const item of danAnyFormatCatalog) {
    const result = await convertDanAny({ comments: [] }, item.format);
    assert.notEqual(result, null, `${item.format} 空输入不应返回 null`);
    assert.equal(result.type, item.type, item.format);
    if (item.type === 'binary') {
      assert.ok(result.data instanceof Uint8Array, item.format);
    }
  }
  const emptyV2Pb = await convertDanAny({ comments: [] }, 'danuni.v2.binpb');
  const emptyTencentPb = await convertDanAny({ comments: [] }, 'tencent.pb');
  assert.equal(emptyV2Pb.data.length, 0);
  assert.equal(emptyTencentPb.data.length, 0);
});

test('convertDanAny 遇到未知、大小写不匹配或非数组 comments 返回 null', async () => {
  assert.equal(await convertDanAny(ddplayData, 'not-a-format'), null);
  assert.equal(await convertDanAny(ddplayData, ''), null);
  assert.equal(await convertDanAny(ddplayData, undefined), null);
  assert.equal(await convertDanAny(ddplayData, null), null);
  assert.equal(await convertDanAny(ddplayData, 'JSON'), null);
  assert.equal(await convertDanAny(ddplayData, 'DDPLAY.JSON'), null);
  assert.equal(await convertDanAny({ comments: { segmentList: [] } }, 'ddplay.json'), null);
});

test('convertDanAny 可重复调用且不残留前一次弹幕状态', async () => {
  const first = (await convertDanAny(ddplayData, 'ddplay.json')).data;
  const second = (await convertDanAny(ddplayData, 'ddplay.json')).data;
  assert.deepEqual(second, first);
  assert.equal(second.count, 3);
});

test('ddplay.json 输出：count、comments 与 color_v2 渐变透传', async () => {
  const { data } = await convertDanAny(ddplayData, 'ddplay.json');
  assert.equal(data.count, 3);
  assert.deepEqual(data.comments, [
    { cid: 101, p: '1.5,1,16777215,uid-a', m: '普通弹幕' },
    { cid: 102, p: '12.25,4,255,uid-b', m: '底部弹幕' },
    { cid: 103, p: '90.5,5,16711680,uid-c', m: '顶部弹幕' },
  ]);
  const empty = (await convertDanAny({ comments: [] }, 'ddplay.json')).data;
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.comments, []);

  const grad = (await convertDanAny({
    comments: [{ cid: 201, p: '2.5,1,16777215,uid-g', m: '渐变弹幕', color_v2: '16478873,3389695' }],
  }, 'ddplay.json')).data;
  assert.equal(grad.comments[0].color_v2, '16478873,3389695');
});

test('artplayer.json 输出：普通/底部/顶部映射为 0/2/1，颜色为 6 位 #RRGGBB 大写', async () => {
  const { data } = await convertDanAny(ddplayData, 'artplayer.json');
  assert.equal(data.danmuku.length, 3);
  assert.deepEqual(
    data.danmuku.map(({ text, time, mode, color, border, style, id }) => ({
      text, time, mode, color, border, style, id,
    })),
    [
      { text: '普通弹幕', time: 1.5, mode: 0, color: '#FFFFFF', border: false, style: {}, id: '101' },
      { text: '底部弹幕', time: 12.25, mode: 2, color: '#0000FF', border: false, style: {}, id: '102' },
      { text: '顶部弹幕', time: 90.5, mode: 1, color: '#FF0000', border: false, style: {}, id: '103' },
    ],
  );
});

test('dplayer.json 输出：[秒, 模式, 颜色, 发送者, 内容] 前五段与 code=0', async () => {
  const { data } = await convertDanAny(ddplayData, 'dplayer.json');
  assert.equal(data.code, 0);
  assert.deepEqual(
    data.data.map(row => row.slice(0, 5)),
    [
      [1.5, 0, 16777215, 'uid-a', '普通弹幕'],
      [12.25, 2, 255, 'uid-b', '底部弹幕'],
      [90.5, 1, 16711680, 'uid-c', '顶部弹幕'],
    ],
  );
});

test('vod.json 输出：code=23、danum 与 9+ 段弹幕行结构', async () => {
  const { data } = await convertDanAny(ddplayData, 'vod.json');
  assert.equal(data.code, 23);
  assert.equal(data.danum, 3);
  assert.deepEqual(
    data.danmuku.map(row => row.slice(0, 9)),
    [
      ['1.5', 'right', '#FFFFFF', '101', '普通弹幕', '', '', '25px', ''],
      ['12.25', 'bottom', '#0000FF', '102', '底部弹幕', '', '', '25px', ''],
      ['90.5', 'top', '#FF0000', '103', '顶部弹幕', '', '', '25px', ''],
    ],
  );
});

test('baha.json 输出：100ms 单位时间四舍五入、size=1、position 0/2/1 与 totalCount', async () => {
  const { data } = await convertDanAny(ddplayData, 'baha.json');
  assert.equal(data.data.totalCount, 3);
  assert.deepEqual(
    data.data.danmu.map(({ sn, text, time, color, size, position, userid }) => ({
      sn, text, time, color, size, position, userid,
    })),
    [
      { sn: 101, text: '普通弹幕', time: 15, color: '#FFFFFF', size: 1, position: 0, userid: 'uid-a' },
      { sn: 102, text: '底部弹幕', time: 123, color: '#0000FF', size: 1, position: 2, userid: 'uid-b' },
      { sn: 103, text: '顶部弹幕', time: 905, color: '#FF0000', size: 1, position: 1, userid: 'uid-c' },
    ],
  );
});

test('danuni.v2.json 输出：秒转毫秒、模式 0/1/2 与发送者/来源字段', async () => {
  const { data } = await convertDanAny(ddplayData, 'danuni.v2.json');
  assert.deepEqual(data, [
    {
      SOID: '101@ddplay', progress: 1500, mode: 0, fontsize: 25, color: 16777215,
      senderID: 'uid-a@ddplay', content: '普通弹幕', ctime: null, weight: 0, pool: 0,
      attr: [], platform: null, extra: {}, DMID: '101',
    },
    {
      SOID: '102@ddplay', progress: 12250, mode: 1, fontsize: 25, color: 255,
      senderID: 'uid-b@ddplay', content: '底部弹幕', ctime: null, weight: 0, pool: 0,
      attr: [], platform: null, extra: {}, DMID: '102',
    },
    {
      SOID: '103@ddplay', progress: 90500, mode: 2, fontsize: 25, color: 16711680,
      senderID: 'uid-c@ddplay', content: '顶部弹幕', ctime: null, weight: 0, pool: 0,
      attr: [], platform: null, extra: {}, DMID: '103',
    },
  ]);
});

test('bili.xml 与纯净 8 字段 xml 输出：头信息、字段数与 dan_any 元数据控制', async () => {
  const { type, data } = await convertDanAny(ddplayData, 'bili.xml');
  assert.equal(type, 'xml');
  assert.ok(data.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(data.includes('<chatserver>chat.bilibili.com</chatserver>'));
  assert.ok(data.includes('<maxlimit>3</maxlimit>'));
  assert.match(data, /<d p="1\.50000,1,25,16777215,0,0,uid-a,0,0"[^>]*>普通弹幕<\/d>/);
  assert.match(data, /<d p="12\.25000,4,25,255,0,0,uid-b,0,0"[^>]*>底部弹幕<\/d>/);
  assert.match(data, /<d p="90\.50000,5,25,16711680,0,0,uid-c,0,0"[^>]*>顶部弹幕<\/d>/);

  const pureXml = await convertDanAny(ddplayData, 'xml');
  assert.equal(pureXml.type, 'xml');
  assert.ok(!pureXml.data.includes('dan_any'));
  assert.match(pureXml.data, /<d p="1\.50000,1,25,16777215,0,0,uid-a,0">普通弹幕<\/d>/);
  assert.match(pureXml.data, /<d p="12\.25000,4,25,255,0,0,uid-b,0">底部弹幕<\/d>/);
  assert.match(pureXml.data, /<d p="90\.50000,5,25,16711680,0,0,uid-c,0">顶部弹幕<\/d>/);
});

test('generic.delimited、lanerc.json、5dm.json 新增格式输出结构正确', async () => {
  const delimited = await convertDanAny(ddplayData, 'generic.delimited');
  assert.equal(delimited.type, 'text');
  assert.equal(delimited.contentType, 'text/csv; charset=utf-8');
  assert.equal(delimited.data, '1.5,普通弹幕\n12.25,底部弹幕\n90.5,顶部弹幕\n');

  const lanerc = await convertDanAny(ddplayData, 'lanerc.json');
  assert.equal(lanerc.type, 'json');
  assert.equal(lanerc.data.new_barrages.length, 3);
  assert.equal(lanerc.data.new_barrages[0].content, '普通弹幕');

  const fiveDm = await convertDanAny(ddplayData, '5dm.json');
  assert.equal(fiveDm.type, 'json');
  assert.equal(fiveDm.data.code, 0);
  assert.equal(fiveDm.data.data.length, 3);
  assert.equal(fiveDm.data.data[0][4], '普通弹幕');
});

test('danuni.v2.binpb 与 danuni.v3.bundle 输出：binary 类型、文件名正确且字节流含弹幕内容', async () => {
  for (const [format, expectedFilename] of [
    ['danuni.v2.binpb', 'danuni.v2.binpb'],
    ['danuni.v3.bundle', 'danuni.v3.bundle.binpb'],
  ]) {
    const result = await convertDanAny(ddplayData, format);
    assert.equal(result.type, 'binary', format);
    assert.equal(result.filename, expectedFilename, format);
    assert.ok(result.data instanceof Uint8Array, format);
    const bytes = Buffer.from(result.data);
    assert.ok(bytes.length > 0, format);
    for (const text of ['普通弹幕', '底部弹幕', '顶部弹幕']) {
      assert.ok(bytes.includes(Buffer.from(text, 'utf8')), `${format} 载荷应包含 ${text}`);
    }
  }
});

test('WASM 与 pure-JS 双后端自动选择及全格式产物逐字节一致', async () => {
  const supportsWasmGc = (() => {
    try {
      return typeof WebAssembly !== 'undefined' && WebAssembly.validate(Uint8Array.from([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x5f, 0x01, 0x7f, 0x00,
      ]));
    } catch {
      return false;
    }
  })();
  try {
    setDanAnyBackendForTest('auto');
    await convertDanAny(ddplayData, 'ddplay.json');
    assert.equal(getDanAnyBackend(), supportsWasmGc ? 'wasm' : 'js');

    const sampleFormats = [
      'xml',
      'ddplay.json',
      'artplayer.json',
      'bili.xml',
      'danuni.v2.json',
      'danuni.v2.binpb',
      'danuni.v3.bundle',
      'iqiyi.xml',
      'tencent.pb',
      'generic.delimited',
      'lanerc.json',
      '5dm.json',
      'ass',
    ];
    const wasmResults = new Map();
    setDanAnyBackendForTest('wasm');
    for (const format of sampleFormats) {
      wasmResults.set(format, await convertDanAny(ddplayData, format));
    }
    assert.equal(getDanAnyBackend(), 'wasm');

    setDanAnyBackendForTest('js');
    for (const format of sampleFormats) {
      const jsResult = await convertDanAny(ddplayData, format);
      const wasmResult = wasmResults.get(format);
      assert.equal(jsResult.type, wasmResult.type, format);
      if (jsResult.data instanceof Uint8Array) {
        assert.deepEqual(Buffer.from(jsResult.data), Buffer.from(wasmResult.data), format);
      } else {
        assert.deepEqual(jsResult.data, wasmResult.data, format);
      }
    }
    assert.equal(getDanAnyBackend(), 'js');
  } finally {
    setDanAnyBackendForTest('auto');
  }
});

test('bili-pb 高级弹幕(native)通过 native-downgrade 插件降级提取文本，不再输出字节值数字弹幕', async () => {
  const subtitles = [
    { progress: 2500, mode: 1, content: '普通滚动弹幕' },
    { progress: 5000, mode: 1, content: JSON.stringify(['0.05', '0.1', '1-1', '4.07', '普通模式JSON原文', 0, 0, '0.05', '0.1', 0, 0, 1, '宋体', 0]) },
    { progress: 6500, mode: 7, content: JSON.stringify(['0.05', '0.1', '1-1', '4.07', '我们从陌生到相爱', 0, 0, '0.05', '0.1', 0, 0, 1, '宋体', 0]) },
    { progress: 8000, mode: 7, content: '{"role":"年轻韩立","voice":"配音"}' },
    { progress: 8500, mode: 7, content: new Uint8Array([0x00, 0x01, 0x02]) },
    { progress: 9000, mode: 4, content: '' },
  ];
  const pbBytes = new Uint8Array([
    ...encodeBiliSegItem(subtitles[0]),
    ...encodeBiliSegItem(subtitles[1]),
    ...encodeBiliSegItem(subtitles[2]),
    ...encodeBiliSegItem(subtitles[3]),
    ...encodeBiliSegItem(subtitles[4]),
    ...encodeBiliSegItem(subtitles[5]),
  ]);

  for (const backend of ['wasm', 'js']) {
    setDanAnyBackendForTest(backend);
    try {
      const parsed = await importSourceDanAny('dan_any.adapter.bili-pb', pbBytes, {
        extractLikes: true,
        preserveGradient: true,
        rawRecordMapper: ({ record, positionMs, mode, text }) => ({ id: record.id, progress: positionMs, mode, content: text }),
      });
      assert.deepEqual(parsed.map(item => [item.progress, item.mode, item.content]), [
        [2500, 1, '普通滚动弹幕'],
        [5000, 1, JSON.stringify(['0.05', '0.1', '1-1', '4.07', '普通模式JSON原文', 0, 0, '0.05', '0.1', 0, 0, 1, '宋体', 0])],
        [6500, 1, '我们从陌生到相爱'],
        [8000, 1, '{"role":"年轻韩立","voice":"配音"}'],
      ]);
      for (const item of parsed) {
        assert.doesNotMatch(item.content, /^\d+(,\d+)+$/, `numeric danmaku leaked from ${backend}`);
      }
    } finally {
      setDanAnyBackendForTest('auto');
    }
  }
});

test('Lite 与 Full 导出不注入 v3.6 有损标记记录，none 模式保持纯净输出', async () => {
  const data = { comments: [{ p: '1,1,16777215,u', m: 'hello' }] };
  for (const format of ['xml', 'ass', 'ddplay.json', 'bili.xml']) {
    for (const mode of ['lite', 'full']) {
      const result = await convertDanAny(data, format, {}, { mode });
      assert.doesNotMatch(JSON.stringify(result?.data ?? ''), /DANANY\|1\|/, `${mode} ${format}`);
    }
  }

  for (const embed of ['default', 'embed', 'lossy', 'none']) {
    const result = await convertDanAny(data, 'ddplay.json', { danAnyExportEmbed: embed }, { mode: 'full' });
    assert.doesNotMatch(JSON.stringify(result?.data ?? ''), /DANANY\|1\|/, `embed=${embed}`);
  }
  const clean = await convertDanAny(data, 'ddplay.json', { danAnyExportEmbed: 'none' }, { mode: 'full' });
  assert.equal(clean.data.dan_any, undefined);
});

test('XML 导出在 Full/Lite 下过滤 U+0008 等 XML 1.0 非法字符且 JSON 导出保留原字符', async () => {
  const dirtyData = {
    comments: [
      { p: '1.00,1,16777215,[qq]', m: '甲\b乙\u0000\uD800\uFFFE😀\tOK' },
    ],
  };
  for (const mode of ['full', 'lite']) {
    for (const format of ['xml', 'bili.xml', 'iqiyi.xml', 'tucao.xml']) {
      const result = await convertDanAny(dirtyData, format, {}, { mode });
      assert.equal(result.type, 'xml', `${mode} ${format} should export xml`);
      assert.ok(result.data.trimStart().startsWith('<?xml'), `${mode} ${format} should start with <?xml`);
      assert.doesNotMatch(result.data, /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/, `${mode} ${format} must strip XML 1.0 illegal chars`);
      assert.ok(result.data.isWellFormed(), `${mode} ${format} must not contain lone UTF-16 surrogates`);
      assert.ok(result.data.includes('甲乙'), `${mode} ${format} should strip U+0008 between valid chars`);
      assert.ok(result.data.includes('😀'), `${mode} ${format} should preserve valid emoji`);
      assert.ok(result.data.includes('\tOK'), `${mode} ${format} should preserve XML-legal tab`);
    }
    const jsonResult = await convertDanAny(dirtyData, 'ddplay.json', {}, { mode });
    assert.equal(jsonResult.type, 'json');
    assert.ok(jsonResult.data.comments[0].m.includes('\b'), `${mode} ddplay.json should preserve U+0008`);
  }
});

function encodeVarint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return bytes;
}

function encodeLengthDelimited(fieldNumber, payload) {
  const bytes = payload instanceof Uint8Array ? [...payload] : [...new TextEncoder().encode(payload)];
  return [...encodeVarint((fieldNumber << 3) | 2), ...encodeVarint(bytes.length), ...bytes];
}

// DmSegMobileReply.elems[1] -> DanmakuElem{progress:2, mode:3, content:7}
function encodeBiliSegItem({ progress, mode, content }) {
  const contentBytes = content instanceof Uint8Array ? content : new TextEncoder().encode(content);
  const elem = [
    ...encodeVarint((2 << 3) | 0), ...encodeVarint(progress),
    ...encodeVarint((3 << 3) | 0), ...encodeVarint(mode),
    ...encodeVarint((7 << 3) | 2), ...encodeVarint(contentBytes.length), ...contentBytes,
  ];
  return [...encodeVarint((1 << 3) | 2), ...encodeVarint(elem.length), ...elem];
}
