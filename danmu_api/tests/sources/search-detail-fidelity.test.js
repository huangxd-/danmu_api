import test from 'node:test';
import assert from 'node:assert/strict';
import { Globals } from '../../configs/globals.js';
import MiguSource from '../../sources/migu.js';
import MangoSource from '../../sources/mango.js';
import BilibiliSource from '../../sources/bilibili.js';
import IqiyiSource from '../../sources/iqiyi.js';
import { withMockFetch, mockJsonResponse, mockPublicDns } from '../helpers/context.js';
import { md5 } from '../../utils/codec-util.js';

test('migu 搜索容忍缺失 year 并读取 mediaClusterInfo.mediaAssetList', async t => {
  mockPublicDns(t);
  Globals.init({});
  const body = {
    body: {
      contentInfoList: [
        { shortMediaAsset: { isLong: 1, name: '无年份剧', pID: 'ep1' } },
        { mediaClusterInfo: { mediaAssetList: [
          { isLong: 1, name: '聚合剧', year: '2024', extraData: { episodes: ['ep2'] } },
        ] } },
      ],
    },
  };
  const source = new MiguSource();
  const items = await withMockFetch(async () => mockJsonResponse(body, ''), () => source.search('测试'));
  assert.equal(items.length, 2);
  assert.equal(items[0].year, null);
  assert.equal(items[1].year, '2024');
  assert.equal(items[1].epsId, 'ep2');
});

test('mango 搜索读取 mediaRebirthV3 与 clipMerge 并按 clipId 去重', async () => {
  Globals.init({});
  const payload = {
    data: {
      contents: [
        { type: 'mediaRebirthV3', data: [
          { clipId: '1', title: '正片', desc: ['类型:电视剧/2024'], videoCount: 12 },
        ] },
        { type: 'clipMerge', data: { dataList: [
          { clipId: '1', title: '重复' },
          { clipId: '2', title: '合集' },
        ] } },
      ],
    },
  };
  const source = new MangoSource();
  const items = await withMockFetch(async () => mockJsonResponse(payload, ''), () => source.search('测试'));
  assert.deepEqual(items.map(item => item.mediaId), ['1', '2']);
  assert.equal(items[0].year, 2024);
  assert.equal(items[1].type, '');
});

test('bilibili WBI 签名按官方规则剔除特殊字符', () => {
  const source = new BilibiliSource();
  const signed = source._getWbiSignedParams({ keyword: "A'B!(C)*D" }, 'mixin');
  assert.equal(signed.keyword, 'ABCD');
  const query = Object.keys(signed).filter(key => key !== 'w_rid').sort()
    .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(signed[key])}`).join('&');
  assert.equal(signed.w_rid, md5(`${query}mixin`).toString().toLowerCase());
});

test('iqiyi 搜索过滤外站跳转链接', () => {
  const source = new IqiyiSource();
  assert.equal(source._filterIqiyiSearchItem({
    title: '外站剧', channel: '电视剧', pageUrl: 'https://other.test/?url=https://www.iqiyi.com/v_abc.html',
  }, '外站剧'), null);
  assert.ok(source._filterIqiyiSearchItem({
    title: '站内剧', channel: '电视剧', pageUrl: 'https://www.iqiyi.com/v_abc.html',
  }, '站内剧'));
});
