// 通用工具：季号标记识别
// 由原单文件测试 worker.test.js 机械拆分而来；季号解析与组合解析用例覆盖剥去年份的完整标题。
// 追加部分为标题/集数解析、标题匹配与平台顺序的离线回归用例。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Season } from '../../models/dandan-model.js';
import { Globals } from '../../configs/globals.js';
import {
  createTrace, runWithTrace, finishTrace, useAsyncLocalStorage, traceStep, getInterfaceDetail,
} from '../../utils/pipeline-trace.js';
import {
  extractSeasonNumberFromAnimeTitle, extractYear, convertChineseNumber, parseFileName,
  createDynamicPlatformOrder, sanitizeSearchKeyword, stripNonTitleChars, strictTitleMatch,
  getExplicitSeasonNumber, titleMatches, titleMatchesPrepared, prepareTitleQuery, extractEpisodeNumberFromTitle, extractAnimeInfo,
  extractEpisodeTitle, extractAnimeTitle, printFirst200Chars, normalizeTitleForMatch, titleDecisionMeta,
  extractDubVersionLabel, withDubVersionLabel, LANGUAGE_VERSION_REGEX, stripDubVersionLabel, formatDubVersionTitle, getDubVersionLabel,
  extractQueryYear, stripQueryYear, currentQueryYearCap,
} from '../../utils/common-util.js';

test('season extraction recognizes season markers', () => {
  // 尾部阿拉伯数字、中文数字、S/Season/Part、罗马数字均识别为季号
  assert.equal(extractSeasonNumberFromAnimeTitle('赛马娘2').season, 2);
  assert.equal(extractSeasonNumberFromAnimeTitle('赛马娘 2').season, 2);
  assert.equal(extractSeasonNumberFromAnimeTitle('孤独摇滚 12').season, 12);
  assert.equal(extractSeasonNumberFromAnimeTitle('为美好的世界献上祝福3').season, 3);
  assert.equal(extractSeasonNumberFromAnimeTitle('辉夜大小姐想让我告白 二').season, 2);
  assert.equal(extractSeasonNumberFromAnimeTitle('咒术回战 S2').season, 2);
  assert.equal(extractSeasonNumberFromAnimeTitle('咒术回战 Part 2').season, 2);
  assert.equal(extractSeasonNumberFromAnimeTitle('无职转生 第三季').season, 3);
  assert.equal(extractSeasonNumberFromAnimeTitle('無職転生Ⅲ ～異世界行ったら本気だす～').season, 3);
  assert.equal(extractSeasonNumberFromAnimeTitle('无职转生Ⅲ ～到了异世界就拿出真本事～').season, 3);
  assert.equal(extractSeasonNumberFromAnimeTitle('OVERLORD Ⅳ').season, 4);
  assert.equal(extractSeasonNumberFromAnimeTitle('约会大作战Ⅴ').season, 5);
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('进击的巨人 OVA'), {
    season: 0, baseTitle: '进击的巨人', fullTitle: '进击的巨人OVA',
  });
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('Show OVA'), {
    season: 0, baseTitle: 'Show', fullTitle: 'ShowOVA',
  });
  assert.equal(extractSeasonNumberFromAnimeTitle('Show OAD').season, 0);
  assert.equal(extractSeasonNumberFromAnimeTitle('Show SP').season, 0);
  assert.equal(extractSeasonNumberFromAnimeTitle('Show Special').season, 0);
  assert.equal(extractSeasonNumberFromAnimeTitle('进击的巨人 特别篇').season, 0);
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('进击的巨人(2013)【OVA】from dandan'), {
    season: 0, baseTitle: '进击的巨人', fullTitle: '进击的巨人',
  });
  assert.equal(extractSeasonNumberFromAnimeTitle('Show(2020)【特别篇】from local').season, 0);
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('Show OVA 2'), {
    season: 0, baseTitle: 'Show', fullTitle: 'ShowOVA2',
  });
  assert.equal(extractSeasonNumberFromAnimeTitle('Show 特别篇 2').season, 0);
  assert.equal(extractSeasonNumberFromAnimeTitle('NOVA').season, null);

  // 拉丁字母形式的罗马数字与英文缩写无法区分，不参与季号识别
  assert.equal(extractSeasonNumberFromAnimeTitle('机动战士V高达').season, null);
  assert.equal(extractSeasonNumberFromAnimeTitle('MAD MAX').season, null);

  // 季号剥离后余下部分作为 baseTitle
  assert.equal(extractSeasonNumberFromAnimeTitle('無職転生Ⅲ ～異世界行ったら本気だす～').baseTitle, '無職転生異世界行ったら本気だす');

  // 完整标题剥去年份后保留季号与片名尾数，供按完整片名参与匹配
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('钢铁侠2(2010)【电影】from bilibili'), {
    season: 2, baseTitle: '钢铁侠', fullTitle: '钢铁侠2',
  });
  assert.equal(extractSeasonNumberFromAnimeTitle('无职转生 第三季').fullTitle, '无职转生第三季');
  assert.equal(extractSeasonNumberFromAnimeTitle('咒术回战 S2').fullTitle, '咒术回战S2');
  assert.equal(extractSeasonNumberFromAnimeTitle('赛马娘2').fullTitle, '赛马娘2');
  assert.equal(extractSeasonNumberFromAnimeTitle('OVERLORD Ⅳ').fullTitle, 'OVERLORDⅣ');
  assert.equal(extractSeasonNumberFromAnimeTitle('').fullTitle, null);
});

test('common-util extractSeasonNumberFromAnimeTitle 尾部全零数字不识别为季号', () => {
  // 尾部「00」属于作品名的一部分（如「机动战士高达00」），parseInt 为 0 时不视为季号且保留完整标题
  assert.deepStrictEqual(extractSeasonNumberFromAnimeTitle('机动战士高达00'), {
    season: null, baseTitle: '机动战士高达00', fullTitle: '机动战士高达00',
  });
  // 尾部多位数字（如「0079」）不构成 1-2 位季号，标题同样保持完整
  assert.strictEqual(extractSeasonNumberFromAnimeTitle('机动战士高达0079').season, null);
});

// 静默日志级别：仅在断言日志缓冲的用例里临时改成 info
const quietEnv = { LOG_LEVEL: 'error', TITLE_NOISE_FILTER: '', STRICT_TITLE_MATCH: 'false' };

test('common-util extractYear 只识别括号内的四位年份', () => {
  assert.strictEqual(extractYear('生万物(2024)'), 2024);
  assert.strictEqual(extractYear('剧名 (2018) 第二季'), 2018);
  assert.strictEqual(extractYear('生万物 2024'), null, '裸数字年份不识别');
  assert.strictEqual(extractYear('生万物(24)'), null, '两位年份不识别');
  assert.strictEqual(extractYear('生万物'), null);
});

test('common-util convertChineseNumber 支持简体/繁体数字与阿拉伯数字', () => {
  assert.strictEqual(convertChineseNumber('12'), 12, '阿拉伯数字直接转数字');
  for (const [input, expected] of [
    ['一', 1], ['十', 10], ['十一', 11], ['二十', 20], ['二十三', 23],
    ['一百零五', 105], ['二千', 2000], ['壹拾貳', 12], ['參佰', 300],
  ]) {
    assert.strictEqual(convertChineseNumber(input), expected, `${input} 应解析为 ${expected}`);
  }
  assert.strictEqual(convertChineseNumber('abc'), 0, '无有效数字/单位的输入解析为 0');
});

test('common-util parseFileName 分离 @ 平台标识与季集标记', () => {
  Globals.init(quietEnv);
  assert.deepStrictEqual(parseFileName('剧名@qq S01E02'),
    { cleanFileName: '剧名 S01E02', preferredPlatform: 'qq' }, '@ 后带季集：平台在 @ 后');
  assert.deepStrictEqual(parseFileName('剧名 S01E02@qq'),
    { cleanFileName: '剧名 S01E02', preferredPlatform: 'qq' }, '@ 前带季集：平台在 @ 后');
  assert.deepStrictEqual(parseFileName('剧名@qq'),
    { cleanFileName: '剧名', preferredPlatform: 'qq' }, '无季集时只剥离平台');
  assert.deepStrictEqual(parseFileName('剧名@不存在的平台'),
    { cleanFileName: '剧名', preferredPlatform: '' }, '非法平台名归一化为空串');
  assert.deepStrictEqual(parseFileName('  剧名  '),
    { cleanFileName: '剧名', preferredPlatform: '' }, '无 @ 时仅 trim');
  assert.deepStrictEqual(parseFileName(''), { cleanFileName: '', preferredPlatform: '' });
  assert.deepStrictEqual(parseFileName(null), { cleanFileName: '', preferredPlatform: '' });
  assert.deepStrictEqual(parseFileName(12345), { cleanFileName: '', preferredPlatform: '' }, '非字符串入参直接返回空');
});

test('common-util stripNonTitleChars 只留标题字符，normalizeTitleForMatch 统一繁简', () => {
  assert.strictEqual(stripNonTitleChars('无职转生 ～到了异世界～'), '无职转生到了异世界', '空格与波浪号被清理');
  assert.strictEqual(stripNonTitleChars('【测试】标题 (2024)'), '测试标题2024', '括号与年份保留数字');
  assert.strictEqual(stripNonTitleChars('ワンパンマン Ⅳ'), 'ワンパンマンⅣ', '假名与罗马数字保留');
  assert.strictEqual(stripNonTitleChars(''), '');
  assert.strictEqual(stripNonTitleChars(null), '');

  assert.strictEqual(normalizeTitleForMatch('無職轉生 ～到了異世界～'), '无职转生到了异世界',
    '繁体标题归一化为简体并清理符号');
});

test('common-util extractEpisodeNumberFromTitle 覆盖 第N集/EPN/纯数字', () => {
  assert.strictEqual(extractEpisodeNumberFromTitle('【qq】 第1集'), 1);
  assert.strictEqual(extractEpisodeNumberFromTitle('第01话'), 1);
  assert.strictEqual(extractEpisodeNumberFromTitle('第12回'), 12);
  assert.strictEqual(extractEpisodeNumberFromTitle('EP05'), 5);
  assert.strictEqual(extractEpisodeNumberFromTitle('S01E07'), 7);
  assert.strictEqual(extractEpisodeNumberFromTitle('【qq】 吞噬星空_86'), 86);
  assert.strictEqual(extractEpisodeNumberFromTitle('一念永恒.59'), 59);
  assert.strictEqual(extractEpisodeNumberFromTitle('BLEACH-06'), 6);
  assert.strictEqual(extractEpisodeNumberFromTitle('海贼王_1000'), 1000);
  assert.strictEqual(extractEpisodeNumberFromTitle(' 1000 '), 1000);
  assert.strictEqual(extractEpisodeNumberFromTitle('Show.5.1'), null, '版本号尾段不算集号');
  assert.strictEqual(extractEpisodeNumberFromTitle('Show.2.0'), null, '版本号尾段不算集号');
  assert.strictEqual(extractEpisodeNumberFromTitle('2024-01'), null, '日期尾段不算集号');
  assert.strictEqual(extractEpisodeNumberFromTitle(' 3 '), 3, '首尾空白的裸数字按集号');
  assert.strictEqual(extractEpisodeNumberFromTitle('第2季'), null, '季号不算集号');
  assert.strictEqual(extractEpisodeNumberFromTitle('无集号信息'), null);
  assert.strictEqual(extractEpisodeNumberFromTitle(''), null);
});

test('common-util extractAnimeTitle/extractEpisodeTitle/extractAnimeInfo 组合解析', () => {
  assert.strictEqual(extractAnimeTitle('剧名(2024)'), '剧名');
  assert.strictEqual(extractAnimeTitle('  剧名  '), '剧名');
  assert.strictEqual(extractEpisodeTitle('【qq】 第3集'), 'qq', '取【】内的平台标识');
  assert.strictEqual(extractEpisodeTitle('无方括号'), null);
  assert.strictEqual(extractEpisodeTitle('【】'), '', '空方括号返回空串');

  assert.deepStrictEqual(extractAnimeInfo('剧名 第二季', '【qq】 第3集'),
    { baseTitle: '剧名', fullTitle: '剧名第二季', season: 2, episode: 3 });
  assert.deepStrictEqual(extractAnimeInfo('剧名(2024)', 'EP12'),
    { baseTitle: '剧名', fullTitle: '剧名', season: null, episode: 12 });
});

test('common-util getExplicitSeasonNumber 只认显式季标记', () => {
  for (const [input, expected] of [
    ['第2季', 2], ['第三期', 3], ['S02', 2], ['Season 3', 3], ['Part 4', 4], ['第十二部', 12],
    ['进击的巨人 OVA', 0], ['进击的巨人 特别篇', 0], ['进击的巨人 番外篇', 0],
    ['Show OVA(2013)【OVA】from dandan', 0], ['Show Special', 0],
    ['Show(2013)【OVA】from dandan', 0], ['Show(2013)【SP】from local', 0],
    ['Show OVA 2', 0], ['Show 特别篇 2', 0],
  ]) {
    assert.strictEqual(getExplicitSeasonNumber(input), expected, `${input} → ${expected}`);
  }
  for (const input of ['剧名', '第2集', 'NOVA', '', null]) {
    assert.strictEqual(getExplicitSeasonNumber(input), null, `${input} 不应识别出季号`);
  }
});

test('common-util strictTitleMatch 完全/头部匹配放行，非季号后缀拒绝', () => {
  Globals.init(quietEnv);
  assert.strictEqual(strictTitleMatch('无职转生', '无职转生'), true);
  assert.strictEqual(strictTitleMatch('無職轉生', '无职转生'), true, '繁简归一后相同');
  assert.strictEqual(strictTitleMatch('无职转生 第二季', '无职转生'), true, '季号后缀允许通过');
  assert.strictEqual(strictTitleMatch('无职转生 S02', '无职转生'), true, 'S 季号后缀允许通过');
  assert.strictEqual(strictTitleMatch('进击的巨人 OVA', '进击的巨人', 0), true, '特别篇标题匹配 S00');
  assert.strictEqual(strictTitleMatch('Show OVA(2013)【OVA】from dandan', 'Show', 0), true, '英文 OVA 与带来源标签的标题匹配 S00');
  assert.strictEqual(strictTitleMatch('进击的巨人(2013)【OVA】from dandan', '进击的巨人', 0), true, '年份后的 OVA 类型标签仍匹配 S00');
  assert.strictEqual(strictTitleMatch('Show(2020)【OVA】from tencent', 'Show OVA', 0), true, '文件标题带 OVA 时可按基础剧名匹配类型标签候选');
  assert.strictEqual(strictTitleMatch('Show Other OVA(2020)【OVA】from tencent', 'Show OVA', 0), false, '基础剧名不同不能因同为 OVA 而命中');
  assert.strictEqual(strictTitleMatch('进击的巨人(2013)【OVA】from dandan', '进击的巨人', 1), false, 'OVA 类型标签不能混入普通季');
  assert.strictEqual(strictTitleMatch('Show OVA 2', 'Show', 0), true, 'OVA 续作序号仍属于 S00');
  assert.strictEqual(strictTitleMatch('无职转生 第二季', '无职转生 第二季', 1), false, '完整标题也不能绕过季号不一致校验');
  assert.strictEqual(strictTitleMatch('Show Other OVA', 'Show', 0), false, '特别篇前缀之间不能夹带额外标题');
  assert.strictEqual(strictTitleMatch('进击的巨人', '进击的巨人', 0), false, '普通标题不能冒充 S00');
  assert.strictEqual(strictTitleMatch('Show Spanish', 'Show'), false, 'SP 前缀不能当作特别篇后缀');
  assert.strictEqual(strictTitleMatch('Show Spark', 'Show'), false, 'SP 前缀不能当作特别篇后缀');
  assert.strictEqual(strictTitleMatch('Show Oval', 'Show'), false, 'OVA 前缀不能当作特别篇后缀');
  assert.strictEqual(strictTitleMatch('Show Specialized Unit', 'Show'), false, 'Special 前缀不能当作特别篇后缀');
  assert.strictEqual(strictTitleMatch('无职转生 到了异世界', '无职转生'), false, '非季号后缀不放行');
  assert.strictEqual(strictTitleMatch('某某无职转生', '无职转生'), false, '非头部匹配不放行');
  assert.strictEqual(strictTitleMatch('', '无职转生'), false);
  assert.strictEqual(strictTitleMatch('无职转生', ''), false);
});

test('common-util titleMatches 宽松模式按归一化包含匹配，严格模式收紧', () => {
  Globals.init({ ...quietEnv, STRICT_TITLE_MATCH: 'false' });
  assert.strictEqual(titleMatches('无职转生', '无职转生'), true);
  assert.strictEqual(titleMatches('無職轉生 ～到了異世界～', '无职转生'), true, '繁简与符号差异不影响命中');
  assert.strictEqual(titleMatches('间谍过家家 第一季', '间谍过家家'), true, '源标题带季号仍命中');
  assert.strictEqual(titleMatches('进击的巨人 OVA', '进击的巨人', 0), true, '特别篇候选匹配 S00');
  assert.strictEqual(titleMatches('Show OVA(2013)【OVA】from dandan', 'Show', 0), true, '英文 OVA 带来源标签匹配 S00');
  assert.strictEqual(titleMatches('Show(2013)【OVA】from dandan', 'Show', 0, true), true, '年份后的类型标签可识别 S00');
  assert.strictEqual(titleMatches('Show(2013)【OVA】from dandan', 'Show OVA', 0, true), true, '文件名带 OVA 时可用基础剧名匹配');
  assert.strictEqual(titleMatches('Show Other OVA(2013)【OVA】from dandan', 'Show', 0), false, '前缀相同的另一部特别篇不能匹配 S00');
  assert.strictEqual(titleMatches('进击的巨人', '进击的巨人', 0), false, '普通第一季不能混入 S00');
  assert.strictEqual(titleMatches('某某无职转生', '无职转生'), true, '宽松模式允许包含匹配');
  assert.strictEqual(titleMatches('无职转生', '进击的巨人'), false);
  assert.strictEqual(titleMatches(null, '无职转生'), false);
  assert.strictEqual(titleMatches('无职转生', ''), false);

  Globals.init({ ...quietEnv, STRICT_TITLE_MATCH: 'true' });
  assert.strictEqual(titleMatches('某某无职转生', '无职转生'), false, '严格模式下非头部匹配被拒绝');
  assert.strictEqual(titleMatches('无职转生 第二季', '无职转生'), true, '严格模式仍允许季号后缀');
  assert.strictEqual(titleMatches('某某无职转生', '无职转生', null, true), true,
    'forceNonStrict 为 true 时跳过严格模式（用于偏好记录等场景）');
});

test('common-util titleMatches 查询年份与候选年份不一致时拒绝', () => {
  Globals.init({ ...quietEnv, STRICT_TITLE_MATCH: 'false' });
  for (const query of ['某剧 2026', '某剧(2026)', '某剧（2026）']) {
    assert.strictEqual(titleMatches('某剧(2026)【TV】from tencent', query), true, `${query} 命中同年候选`);
    assert.strictEqual(titleMatches('某剧(2025)【TV】from tencent', query), false, `${query} 拒绝异年候选`);
    assert.strictEqual(titleMatches('某剧【TV】from tencent', query), true, `${query} 保留无年份候选`);
  }
  // 括号标题与分隔符年份写法都能识别
  assert.strictEqual(titleMatches('某剧(2026)【TV】from tencent', '某剧.2026'), true, '分隔符年份命中同年候选');
  assert.strictEqual(titleMatches('某剧(2025)【TV】from tencent', '某剧.2026'), false, '分隔符年份拒绝异年候选');
  // 数字标题不识别为年份，不发生误过滤
  assert.strictEqual(titleMatches('2077(2020)【TV】from tencent', '2077'), true);
  assert.strictEqual(titleMatches('测试剧2020(2024)【TV】from tencent', '测试剧2020'), true, '标题正文中的数字年份不被剥离');
  // 分隔符数字作品名（赛博朋克 2077 等）不得当成年份剥离，避免异年候选被误过滤
  assert.strictEqual(titleMatches('赛博朋克 2077(2022)【TV】from tencent', '赛博朋克 2077'), true);
  assert.strictEqual(titleMatches('赛博朋克：边缘行者(2022)【TV】from tencent', '赛博朋克 2077'), false, '作品名数字不触发年份过滤');
  assert.strictEqual(titleMatches('银翼杀手 2049(2017)【电影】from tencent', '银翼杀手 2049'), true);
  assert.strictEqual(titleMatches('攻壳机动队 SAC_2045(2022)【TV】from tencent', '攻壳机动队 2045'), true);
  // 范围内纯年份作品名（1917/1923）不得被当作年份过滤条件
  assert.strictEqual(titleMatches('1917(2019)【电影】from tencent', '1917'), true);
  assert.strictEqual(titleMatches('1923(2022)【TV】from tencent', '1923'), true);
  // 续季（parsedSeason > 1）允许候选年份晚于查询年份
  assert.strictEqual(titleMatches('某剧 第二季(2027)【TV】from tencent', '某剧 2026', 2), true);
  assert.strictEqual(titleMatches('某剧 第二季(2025)【TV】from tencent', '某剧 2026', 2), false);
  assert.strictEqual(titleMatches('某剧(2027)【TV】from tencent', '某剧 2026', 1), false);
  // 全角括号候选年份同样识别
  assert.strictEqual(titleMatches('某剧（2025）【TV】from tencent', '某剧 2026'), false);
  // 年份不在末尾时保留旧兜底，不作硬过滤（括号年份与空格年份写法均可剥离）
  assert.strictEqual(titleMatches('某剧 第二季', '某剧(2026)第二季'), true);
  assert.strictEqual(titleMatches('某剧(2025)第二季', '某剧(2026)第二季'), true);
  assert.strictEqual(titleMatches('某剧 第二季', '某剧 2026 第二季'), true, '非末尾空格年份保留兜底匹配');
  // 非末尾年份兜底同样受动态上限约束，作品名中的远期数字不被剥离
  assert.strictEqual(prepareTitleQuery('赛博朋克 2077 第二季').titleHasYearQuery, false, '远期数字不生成兜底年份');
  assert.strictEqual(prepareTitleQuery('赛博朋克 2077 第二季').yearQ, '');
  assert.strictEqual(prepareTitleQuery('某剧 2026 第二季').yearQ, normalizeTitleForMatch('某剧 第二季').toLowerCase());
  assert.strictEqual(titleMatches('赛博朋克 第二季(2022)【TV】from tencent', '赛博朋克 2077 第二季'), false, '作品名数字不参与兜底剥离');
  assert.strictEqual(titleMatches('赛博朋克 2077 第二季', '赛博朋克 2077 第二季'), true);
  // 动态上限边界：当前年份 +2 被识别，+3 不被识别
  const cap = currentQueryYearCap();
  assert.strictEqual(cap, new Date().getFullYear() + 2);
  assert.strictEqual(extractQueryYear(`某剧 ${cap}`), cap, '上限年份被识别');
  assert.strictEqual(stripQueryYear(`某剧 ${cap}`), '某剧');
  assert.strictEqual(extractQueryYear(`某剧 ${cap + 1}`), null, '超过上限的年份不被识别');
  assert.strictEqual(stripQueryYear(`某剧 ${cap + 1}`), `某剧 ${cap + 1}`, '超过上限的年份不被剥离');
  // 严格模式同样按年份过滤，并保留未标年份候选
  Globals.init({ ...quietEnv, STRICT_TITLE_MATCH: 'true' });
  assert.strictEqual(titleMatches('某剧(2026)【TV】from tencent', '某剧(2026)'), true);
  assert.strictEqual(titleMatches('某剧(2025)【TV】from tencent', '某剧(2026)'), false);
  assert.strictEqual(titleMatches('某剧【TV】from tencent', '某剧(2026)'), true);
});

test('common-util sanitizeSearchKeyword 去掉零宽字符并 trim，保留合法标点', () => {
  assert.strictEqual(sanitizeSearchKeyword('  生万物  '), '生万物');
  assert.strictEqual(sanitizeSearchKeyword('\u200B生\uFEFF万\u200E物\u200F'), '生万物', '零宽字符与 BOM 全部清理');
  assert.strictEqual(sanitizeSearchKeyword('Love & Death'), 'Love & Death', '空格与 & 保留');
  assert.strictEqual(sanitizeSearchKeyword(''), '');
  assert.strictEqual(sanitizeSearchKeyword(null), '');
});

test('common-util createDynamicPlatformOrder 偏好平台置顶并补齐 null 回退位', () => {
  Globals.init({ ...quietEnv, PLATFORM_ORDER: 'qq,qiyi,bilibili1' });
  assert.deepStrictEqual(createDynamicPlatformOrder('qiyi'), ['qiyi', 'qq', 'bilibili1', null]);
  assert.deepStrictEqual(createDynamicPlatformOrder(null), ['qq', 'qiyi', 'bilibili1', null], '无偏好时返回默认顺序副本');
  assert.deepStrictEqual(createDynamicPlatformOrder('不存在的平台'), ['qq', 'qiyi', 'bilibili1', null],
    '非法平台回退默认顺序');

  const first = createDynamicPlatformOrder(null);
  first.push('污染');
  assert.deepStrictEqual(createDynamicPlatformOrder(null), ['qq', 'qiyi', 'bilibili1', null],
    '返回的是副本，修改结果不得污染全局顺序');
});

test('common-util printFirst200Chars 截断到 200 字符并写入日志缓冲', () => {
  Globals.init({ ...quietEnv, LOG_LEVEL: 'info' });
  const buffer = Globals.getConfig().logBuffer;
  buffer.length = 0;

  printFirst200Chars('a'.repeat(300));
  assert.strictEqual(buffer.length, 1, 'info 级别下写入一条日志');
  assert.strictEqual(buffer[0].level, 'info');
  assert.strictEqual(buffer[0].message.split(' ').pop().length, 200, '只保留前 200 个字符');

  buffer.length = 0;
  const result = printFirst200Chars(42);
  assert.strictEqual(result, undefined, '不支持的入参类型不返回内容');
  assert.deepStrictEqual(buffer.map((entry) => entry.level), ['error'], '不支持的入参类型只写一条 error 日志');
  assert.match(buffer[0].message, /Unsupported data type/);

  // LOG_LEVEL=error 时 info 级日志应被过滤掉，不写入缓冲
  Globals.init({ ...quietEnv, LOG_LEVEL: 'error' });
  Globals.getConfig().logBuffer.length = 0;
  printFirst200Chars('静默');
  assert.strictEqual(Globals.getConfig().logBuffer.length, 0, 'error 级别下 info 日志不写缓冲');
});

test('common-util titleDecisionMeta 按严格模式给出判定记录名', () => {
  Globals.init({ LOG_LEVEL: 'error', STRICT_TITLE_MATCH: 'false' });
  assert.deepEqual(titleDecisionMeta(), {
    config: null, label: '默认标题匹配（包含 / 相似度）', mode: '包含匹配 + 相似度（阈值 0.8）',
  });
  Globals.init({ LOG_LEVEL: 'error', STRICT_TITLE_MATCH: 'true' });
  assert.equal(titleDecisionMeta().config, 'STRICT_TITLE_MATCH');
  assert.equal(titleDecisionMeta().label, '严格标题匹配');
  // 偏好记录等场景传 forceNonStrict，沿用默认规则名
  assert.equal(titleDecisionMeta({ forceNonStrict: true }).label, '默认标题匹配（包含 / 相似度）');
  Globals.init({ LOG_LEVEL: 'error' });
});

test('common-util 从标题提取配音版本标识', () => {
  assert.equal(extractDubVersionLabel('假面骑士ZZZ（中配）'), '中配');
  assert.equal(extractDubVersionLabel('假面骑士ZZZ 普通话 第1集 开始'), '普通话');
  assert.equal(extractDubVersionLabel('假面骑士加布[日语版] 第01话'), '日语版');
  assert.equal(extractDubVersionLabel('假面骑士加布 中配版'), '中配版');
  assert.equal(extractDubVersionLabel('GAVV加布 第1集'), null, '无标注时返回 null');
  assert.equal(extractDubVersionLabel(undefined), null, '空值不抛错');
});

test('common-util 仅在平台标注且标题未标注时补版本标识', () => {
  assert.equal(withDubVersionLabel('假面骑士ZZZ', '假面骑士ZZZ（中配）'), '假面骑士ZZZ（中配）');
  assert.equal(withDubVersionLabel('假面骑士加布', '假面骑士加布 中配版'), '假面骑士加布（中配版）');
  // 腾讯把多语言版本写在集标题的方括号里
  assert.equal(withDubVersionLabel('假面骑士ZZZ', '假面骑士ZZZ[日语版] 第01话'), '假面骑士ZZZ（日语版）');
  // 标题已带标注时保留原标题，避免叠加两个版本
  assert.equal(withDubVersionLabel('假面骑士ZZZ（中配）', '假面骑士ZZZ（普通话）'), '假面骑士ZZZ（中配）');
  // 平台侧无标注时无法判定版本，标题保持原样
  assert.equal(withDubVersionLabel('假面骑士加布', '假面骑士加布 第1集'), '假面骑士加布');
  assert.equal(withDubVersionLabel('假面骑士加布', null), '假面骑士加布');
});

test('common-util 完整版本词表识别站点配音版本名', () => {
  // bangumi-data 的 comment 字段用这些词标注站点版本，含字幕与裸语种名
  for (const name of ['中配', '国语', '普通话', '粤语', '台配', '港配', '字幕', '日语', '日配', '原版', '原声']) {
    assert.equal(LANGUAGE_VERSION_REGEX.test(name), true, `${name} 应识别为版本名`);
  }
  assert.equal(LANGUAGE_VERSION_REGEX.test('假面骑士'), false, '普通标题不应命中');
  // 标注词表不把字幕与裸语种当配音版本，避免剧情标题误判
  assert.equal(extractDubVersionLabel('中字字幕版'), null);
  assert.equal(extractDubVersionLabel('日语课 第1集'), null);
});

test('common-util 去除配音版本标注', () => {
  assert.equal(stripDubVersionLabel('假面骑士ZZZ（中配）'), '假面骑士ZZZ');
  assert.equal(stripDubVersionLabel('假面骑士ZZZ 中配版'), '假面骑士ZZZ');
  assert.equal(stripDubVersionLabel('假面骑士ZZZ'), '假面骑士ZZZ', '未标注时原样返回');
});

test('common-util 统一配音版本标识为全角括号加版本名', () => {
  const cases = [
    // 各源既有写法统一为「（国语版）」
    ['假面骑士ZZZ（中配）', '假面骑士ZZZ（国语版）'],
    ['假面骑士ZZZ 中配', '假面骑士ZZZ（国语版）'],
    ['假面骑士加布 中配版', '假面骑士加布（国语版）'],
    ['假面骑士ZZZ 普通话', '假面骑士ZZZ（国语版）'],
    ['假面骑士ZZZ（国语）', '假面骑士ZZZ（国语版）'],
    ['某剧 国配版', '某剧（国语版）'],
    ['某剧（国配）', '某剧（国语版）'],
    // 粤配与港澳台地区标签同时出现时，版本标识归到末尾
    ['间谍过家家 粤配版', '间谍过家家（粤语版）'],
    ['间谍过家家 粵配版（港澳台）', '间谍过家家（港澳台）（粤语版）'],
    ['某剧（粤语）', '某剧（粤语版）'],
    // 日语是语言标识，日语版与日配都归为日语
    ['某剧[日语版]', '某剧（日语版）'],
    ['某剧[日配版]', '某剧（日语版）'],
    // 原始音轨只去掉标识，不追加版本名
    ['某剧（原声）', '某剧'],
    ['某剧 原版', '某剧'],
    // 已统一标题重复格式化不变
    ['某剧（国语版）', '某剧（国语版）'],
    ['某剧（港澳台）（国语版）', '某剧（港澳台）（国语版）'],
    // 正文中的同名文字与括号内有其它内容时不改写
    ['来自杀手的预告', '来自杀手的预告'],
    ['国语课堂 第1集', '国语课堂 第1集'],
    ['某剧（国语课堂）', '某剧（国语课堂）'],
    ['某剧（国语配音完整版）', '某剧（国语配音完整版）'],
    ['某剧（粤语方言纪录片）', '某剧（粤语方言纪录片）'],
    ['假面骑士加布', '假面骑士加布'],
    ['某剧 第1集', '某剧 第1集'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formatDubVersionTitle(input), expected, input);
    assert.equal(formatDubVersionTitle(input), formatDubVersionTitle(formatDubVersionTitle(input)), `${input} 应幂等`);
  }
});

test('common-util 配音版本归一与原合并判定一致', () => {
  // 合并判定的标签只含配音语言，原始音轨与字幕不构成配音版本
  const cases = [
    ['某剧（中配）', '国语'], ['某剧 普通话', '国语'], ['某剧（国语）', '国语'],
    // 「国配」只在展示层归为国语，合并判定沿用既有词表，不新增识别
    ['某剧 国配', null],
    ['某剧（粤配）', '粤语'], ['某剧（港配）', '粤语'], ['某剧（粤语）', '粤语'],
    ['某剧（台配）', '台配'],
    ['某剧（日配）', '日语'], ['某剧（日语配音）', '日语'],
    // 「日语版」是语言标识，只在展示层归为日语；合并判定的词表保持既有范围
    ['某剧（日语版）', null],
    ['某剧（原版）', null], ['某剧 原声', null], ['某剧（字幕）', null], ['假面骑士加布', null],
  ];
  for (const [input, expected] of cases) {
    assert.equal(getDubVersionLabel(input), expected, input);
  }
});

test('common-util 归一不误改歧义标题', () => {
  const cases = [
    // 繁体写法同样归一
    ['某剧（国語）', '某剧（国语版）'],
    ['某剧（粤語版）', '某剧（粤语版）'],
    // 版本词带「配音」后缀
    ['某剧（普通话配音）', '某剧（国语版）'],
    ['某剧 普通话配音', '某剧（国语版）'],
    ['某剧（粤语配音）', '某剧（粤语版）'],
    // 括号内含其它说明或歧义词时不改写
    ['某剧（中日双语）', '某剧（中日双语）'],
    ['某剧（日语字幕）', '某剧（日语字幕）'],
    ['某剧（台配国语）', '某剧（台配国语）'],
    ['某剧（国配完整版）', '某剧（国配完整版）'],
    ['某剧（国语课堂）', '某剧（国语课堂）'],
    // 原始音轨只去掉标识
    ['某剧（原声版）', '某剧'],
    // 版本词不在括号内或末尾时不改写
    ['某剧 原声 第1集', '某剧 原声 第1集'],
    ['某剧 粤语 第1集', '某剧 粤语 第1集'],
    // 多个版本标识叠加时取首个，其余标识一并去掉
    ['某剧（普通话版）（粤语版）', '某剧（国语版）'],
    ['某剧[中配版][粤语版]', '某剧（国语版）'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(formatDubVersionTitle(input), expected, input);
  }
});

test('common-util 匹配前剥离括号版本标识', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  // 默认杂音清理规则剥离括号内的版本词，统一后的标题按标题主体参与匹配
  assert.equal(titleMatches('某剧（国语版）(2025)【TV动画】', '某剧'), true, '国语版');
  assert.equal(titleMatches('某剧（粤语版）(2025)【TV动画】', '某剧'), true, '粤语版');
  assert.equal(titleMatches('某剧（台配版）(2025)【TV动画】', '某剧'), true, '台配版');
  assert.equal(titleMatches('某剧（原声）(2025)【TV动画】', '某剧'), true, '原声');
  assert.equal(titleMatches('某剧（普通话）(2025)【TV动画】', '某剧'), true, '普通话');
  // 未归一前的空格式写法不被默认规则剥离，标题主体带版本词，说明归一为括号形态的必要性
  assert.equal(titleMatches('某剧 中配(2025)【TV动画】', '某剧'), true, '包含匹配仍通过');
});

test('common-util prepareTitleQuery 与 titleMatchesPrepared 等价 titleMatches', () => {
  useAsyncLocalStorage(AsyncLocalStorage);
  const cases = [
    // 严格模式开/关，forceNonStrict 覆盖
    { strict: false, title: '无职转生 第二季', query: '无职转生', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '某某无职转生', query: '无职转生', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: true, title: '无职转生 第二季', query: '无职转生', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: true, title: '某某无职转生', query: '无职转生', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: true, title: '某某无职转生', query: '无职转生', parsedSeason: null, forceNonStrict: true, threshold: 0.8 },
    // S00 与季度不一致
    { strict: false, title: '进击的巨人 OVA', query: '进击的巨人', parsedSeason: 0, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '进击的巨人', query: '进击的巨人', parsedSeason: 0, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: 'Show(2013)【OVA】from dandan', query: 'Show', parsedSeason: 0, forceNonStrict: true, threshold: 0.8 },
    { strict: false, title: '某某 第二季', query: '某某 第一季', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '间谍过家家', query: '间谍过家家 第一季', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    // 杂音过滤与年份兜底
    { strict: false, title: '百花杀', query: '百花杀（真彩）', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '某剧（国语版）(2025)【TV动画】', query: '某剧', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '某剧', query: '某剧(2026)', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '某剧(2025)', query: '某剧(2026)', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    // 相似度（阈值变化影响结果）
    { strict: false, title: '葬送的芙莉莲', query: '葬送的芙莉连', parsedSeason: null, forceNonStrict: false, threshold: 0.8 },
    { strict: false, title: '葬送的芙莉莲', query: '葬送的芙莉连', parsedSeason: null, forceNonStrict: false, threshold: 0.9 },
    // 空值与组名
    { strict: false, title: null, query: '无职转生', parsedSeason: null, forceNonStrict: false, threshold: 0.8, group: 'g1' },
    { strict: false, title: '无职转生', query: '', parsedSeason: null, forceNonStrict: false, threshold: 0.8, group: 'g1' },
  ];

  for (const noiseFilter of [null, undefined]) {
    for (const c of cases) {
      Globals.init({
        ...quietEnv,
        STRICT_TITLE_MATCH: String(c.strict),
        ...(noiseFilter === null ? { TITLE_NOISE_FILTER: '' } : {}),
      });
      const args = [c.title, c.query, c.parsedSeason, c.forceNonStrict, c.threshold, c.group ?? null];
      const pq = prepareTitleQuery(c.query, c.parsedSeason, c.forceNonStrict, c.threshold);
      const expected = titleMatches(...args);
      assert.strictEqual(titleMatchesPrepared(c.title, pq, c.group ?? null), expected, JSON.stringify(c));
      const cleanTitle = pq.tagFilter ? String(c.title ?? '').replace(pq.tagFilter, '').trim() : String(c.title ?? '');
      const normalized = normalizeTitleForMatch(cleanTitle).toLowerCase();
      assert.strictEqual(titleMatchesPrepared(c.title, pq, c.group ?? null, normalized), expected,
        `预归一化：${JSON.stringify(c)}`);
    }
  }
});

test('common-util 预计算复用保留原始标题与判定记录', () => {
  Globals.init({ ...quietEnv, STRICT_TITLE_MATCH: 'true' });
  useAsyncLocalStorage(AsyncLocalStorage);
  const capture = (fn) => {
    const trace = createTrace('GET', '/x');
    runWithTrace(trace, () => {
      fn();
      traceStep('测试步骤', Date.now(), { status: 'ok' });
    });
    finishTrace(trace);
    return getInterfaceDetail(trace.id).steps[0].changes || [];
  };
  const pq = prepareTitleQuery('无职转生');
  const expected = capture(() => titleMatches('某某无职转生', '无职转生'));
  const actual = capture(() => titleMatchesPrepared('某某无职转生', pq, null, normalizeTitleForMatch('某某无职转生').toLowerCase()));
  assert.deepStrictEqual(actual, expected);
  assert.equal(actual[0].removed[0].value, '某某无职转生', '记录中的 value 为原始标题');
  assert.equal(actual[0].config, 'STRICT_TITLE_MATCH');
});
