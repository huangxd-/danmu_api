import { searchDanmu, getDetailById, getCommentsById, getDanmuWithSegmentTime, initGlobals, getSegmentCacheKey } from './forward-widget.js';
import { Globals } from '../danmu_api/configs/globals.js';
import { SOURCE_REGISTRY, getSourceByKey } from '../danmu_api/sources/registry.js';
import { addAnime } from '../danmu_api/utils/cache-util.js';
import { formatDanmuResponse } from '../danmu_api/utils/danmu-util.js';
import { httpGet, httpPost } from './http-util.js';
import { hongguoNodeHttp } from '../danmu_api/sources/hongguo.js';
import { sourceLogContext } from '../danmu_api/utils/http-util.js';
import { runWithHttpCache, httpCacheContext } from '../danmu_api/utils/http-util.js';
import { httpGetWithStreamCheck } from '../danmu_api/utils/http-util.js';
import { getPageTitle } from '../danmu_api/utils/http-util.js';
import BilibiliSource from '../danmu_api/sources/bilibili.js';
import IqiyiSource from '../danmu_api/sources/iqiyi.js';
import LeshiSource from '../danmu_api/sources/leshi.js';
import XiguaSource from '../danmu_api/sources/xigua.js';
import MaiduiduiSource from '../danmu_api/sources/maiduidui.js';
import HongguoSource from '../danmu_api/sources/hongguo.js';
import { maskCredentialParams } from '../danmu_api/utils/pipeline-trace.js';
import { simplized, traditionalized } from '../danmu_api/utils/zh-util.js';

const exposed = {
  searchDanmu, getDetailById, getCommentsById, getDanmuWithSegmentTime, initGlobals, getSegmentCacheKey,
  Globals, SOURCE_REGISTRY, getSourceByKey, addAnime, formatDanmuResponse,
  httpGet, httpPost, hongguoNodeHttp, sourceLogContext,
  runWithHttpCache, httpCacheContext, httpGetWithStreamCheck, getPageTitle,
  BilibiliSource, IqiyiSource, LeshiSource, XiguaSource, MaiduiduiSource, HongguoSource, maskCredentialParams,
  simplized, traditionalized,
};

for (const [name, value] of Object.entries(exposed)) {
  if (typeof value === 'function' && value.name !== name) {
    Object.defineProperty(value, 'name', { value: name, configurable: true });
  }
}
Object.assign(globalThis, exposed);
