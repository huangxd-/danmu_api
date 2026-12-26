import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import fetch from 'node-fetch';
import { globals } from '../configs/globals.js';
import { log } from './log-util.js';
import { prepareTitleQuery, titleMatchesPrepared, stripNonTitleChars, normalizeTitleForMatch, getExplicitSeasonNumber, extractSeasonNumberFromAnimeTitle, LANGUAGE_VERSION_REGEX } from './common-util.js';
import { simplized } from './zh-util.js';

// =====================
// Bangumi Data 管理工具（https://github.com/bangumi-data/bangumi-data）
// =====================

let memoryCache = null;
let memoryCacheGeneration = 0;
let memoryCacheTime = 0;
let isDownloading = false;
let downloadLockTime = 0;
let memoryFootprintMB = '0.00';
let hasLoggedCacheWarning = false;
let charInvertedIndex = new Map();
let bigramInvertedIndex = new Map();
let normTitlesCache = [];
let normTitleLookup = new Map();
let currentBackgroundDownload = null; // 在途后台下载 Promise：由 initBangumiData 在发起非阻塞刷新时写入，供边缘层 ctx.waitUntil 延长 Serverless 生命周期

let activeDataSource = 'custom'; // 当前生效的数据源标识 ('custom' | 'official')
let cachedCustomVersion = null; // 缓存已解析的版本号（进程内有效）
let cachedOfficialVersion = null;
let versionQueryPromise = null; // 版本查询并发锁：serverless环境下冻结时异步信号可能不生效，共享同一Promise避免重复探测

// 定义缓存目录/文件名
const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_FILENAME = 'bangumi-data-cache.json';
const DOWNLOAD_TIMEOUT_MS = 20000;
// 裁剪后条目保留的字段清单：随裁剪结果写入缓存，加载时与当前清单比对。
// 清单不一致说明缓存未按当前规则裁剪，缺少当前规则保留的字段，需重新下载原始数据后重新裁剪。
export const PRUNED_ITEM_FIELDS = ['title', 'type', 'sites', 'begin', 'end', 'titleTranslate', '_flatText'];
const queryCache = new Map();

export function getBangumiDataGeneration() {
    return memoryCacheGeneration;
}

// CDN 节点配置：自定义优先，官方备用
const CDN_SOURCES = {
  custom: [
    "https://cdn.jsdelivr.net/npm/@wan0ge/bangumi-data@0.3/dist/data.json",
    "https://unpkg.com/@wan0ge/bangumi-data@0.3/dist/data.json"
  ],
  official: [
    "https://cdn.jsdelivr.net/npm/bangumi-data@0.3/dist/data.json",
    "https://unpkg.com/bangumi-data@0.3/dist/data.json"
  ]
};

const CUSTOM_PACKAGE = '@wan0ge/bangumi-data';
const OFFICIAL_PACKAGE = 'bangumi-data';

// 预编译全局正则表达式
const SUFFIX_CLEAN_REGEX = /(?:\s+|^)(?:第?\s*(?:\d+|[一二三四五六七八九十]+)\s*[季期部]|season\s*\d+|s\d+|part\s*\d+|act\s*\d+|phase\s*\d+|the\s+final\s+season|(?:movie|film|ova|oad|sp|剧场版|劇場版|续[篇集]|外传)(?![a-z]))|[:：~～]|\s+.*?篇|(?<=\s|^)\d+$/gi;
const WHITESPACE_REGEX = /\s+/g;
const COMMA_SPLIT_REGEX = /[,，]/;
const COLON_SPLIT_REGEX = /[:：]/;

/**
 * 构建内存级倒排特征索引字典与预归一化标题缓存
 * 提取每个条目的指纹字符与二元组，映射至该条目关联的数组序号中
 * @param {Array<Object>} items - 已精简的条目数组
 */
function buildInvertedIndex(items) {
    const newCharIndex = new Map();
    const newBigramIndex = new Map();
    const newNormTitles = new Array(items.length);
    const newNormTitleLookup = new Map();
    const len = items.length;

    for (let i = 0; i < len; i++) {
        const item = items[i];
        const rawTitles = [item.title];
        if (item.titleTranslate) {
            for (const lang in item.titleTranslate) {
                const transArr = item.titleTranslate[lang];
                for (let j = 0; j < transArr.length; j++) rawTitles.push(transArr[j]);
            }
        }
        const normTitles = rawTitles.map((t, j) => {
            const norm = normalizeTitleForMatch(t).toLowerCase();
            newNormTitleLookup.set(rawTitles[j], norm);
            return norm;
        });
        newNormTitles[i] = normTitles;

        const flatText = item._flatText;
        if (!flatText) continue;

        const uniqueChars = new Set(flatText);
        for (const char of uniqueChars) {
            if (char.trim() === '') continue; 

            let idArray = newCharIndex.get(char);
            if (!idArray) {
                idArray = []; 
                newCharIndex.set(char, idArray);
            }
            idArray.push(i);
        }

        const chars = Array.from(flatText);
        const uniqueBigrams = new Set();
        for (let j = 0; j + 1 < chars.length; j++) {
            uniqueBigrams.add(chars[j] + chars[j + 1]);
        }
        for (const bigram of uniqueBigrams) {
            let idArray = newBigramIndex.get(bigram);
            if (!idArray) {
                idArray = [];
                newBigramIndex.set(bigram, idArray);
            }
            idArray.push(i);
        }
    }

    charInvertedIndex = newCharIndex;
    bigramInvertedIndex = newBigramIndex;
    normTitlesCache = newNormTitles;
    normTitleLookup = newNormTitleLookup;
}

/**
 * 解析语义化版本号
 * 支持标准 semver 格式 (major.minor.patch)
 * @param {string} versionStr 版本字符串（如 "0.3.208", "0.3.209"）
 * @returns {{major:number, minor:number, patch:number}|null} 解析结果
 */
function parseSemanticVersion(versionStr) {
    if (!versionStr || typeof versionStr !== 'string') return null;

    const match = versionStr.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!match) return null;

    return {
        major: parseInt(match[1], 10),
        minor: parseInt(match[2], 10),
        patch: parseInt(match[3], 10)
    };
}

/**
 * 比较两个语义化版本号
 * 自定义版本格式 upstreamPatch*100+internalRev（patch≥1000时识别），
 * 比较时还原为上游追踪版本以保证与官方版本号的正确对比
 * @param {string} verA 版本A
 * @param {string} verB 版本B
 * @returns {number} 正数表示 A>B, 负数表示 A<B, 0 表示相等
 */
function compareVersions(verA, verB) {
    const a = parseSemanticVersion(verA);
    const b = parseSemanticVersion(verB);
    if (!a || !b) return 0;

    if (a.major !== b.major) return a.major - b.major;
    if (a.minor !== b.minor) return a.minor - b.minor;

    const patchA = a.patch >= 1000 ? Math.floor(a.patch / 100) : a.patch;
    const patchB = b.patch >= 1000 ? Math.floor(b.patch / 100) : b.patch;
    if (patchA !== patchB) return patchA - patchB;

    return 0;
}

/**
 * 通过 CDN HEAD 请求获取包的精确版本号
 * 利用 jsDelivr CDN 的 x-jsd-version 响应头提取模糊版号 @0.3 解析后的精确版本，
 * HEAD 请求仅传输报头不传输数据体，比 NPM Registry API 轻量且不受限流影响
 * @param {string} packageName npm 包名
 * @returns {Promise<string|null>} 版本号或 null
 */
async function fetchCdnLatestVersion(packageName) {
    try {
        const url = `https://cdn.jsdelivr.net/npm/${encodeURIComponent(packageName)}@0.3/dist/data.json`;
        log("info", `[system] [请求模拟] HTTP HEAD: ${url}`);
        const response = await fetch(url, {
            method: 'HEAD',
            headers: { 'Accept': '*/*' },
            signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) return null;
        return response.headers.get('x-jsd-version') || null;
    } catch (e) {
        log("warn", `[system] [Bangumi-Data] 查询 ${packageName} 版本号失败: ${e.message}`);
        return null;
    }
}

/**
 * 智能选择数据源：比较自定义构建与官方版本的版本号决定使用哪个
 *
 * 切换规则：
 * - 官方版本领先自定义版本不足两个版本 → 使用自定义源（正常维护状态）
 * - 官方版本领先自定义版本两个版本及以上 → 切换到官方源（自定义已停止维护）
 * - 版本查询失败 → 默认使用自定义源
 *
 * @returns {Promise<'custom'|'official'>} 应使用的数据源标识
 */
async function selectBestDataSource() {
    // 复用已在进行中的版本查询Promise，避免serverless冻结恢复后重复HEAD探测
    if (versionQueryPromise) return versionQueryPromise;
    versionQueryPromise = (async () => {
    try {
        const [customVer, officialVer] = await Promise.all([
            cachedCustomVersion || fetchCdnLatestVersion(CUSTOM_PACKAGE),
            cachedOfficialVersion || fetchCdnLatestVersion(OFFICIAL_PACKAGE)
        ]);

        if (customVer) cachedCustomVersion = customVer;
        if (officialVer) cachedOfficialVersion = officialVer;

        if (!customVer || !officialVer) {
            log("info", `[system] [Bangumi-Data] 版本检测不完整 (custom=${customVer}, official=${officialVer})，默认使用自定义源`);
            return 'custom';
        }

        // 官方版本领先两个版本及以上才切换到官方源
        const selected = compareVersions(officialVer, customVer) >= 2 ? 'official' : 'custom';

        log("info", `[system] [Bangumi-Data] 版本对比: @wan0ge/bangumi-data@${customVer} vs bangumi-data@${officialVer} => 使用${selected === 'custom' ? '自定义' : '官方'}源`);

        return selected;
    } catch (e) {
        log("warn", `[system] [Bangumi-Data] 数据源选择异常，回退到自定义源: ${e.message}`);
        return 'custom';
    }
    })();
    versionQueryPromise.finally(() => { versionQueryPromise = null; });
    return versionQueryPromise;
}

// 数据下载触发时机：仅在 searchBangumiData 消费路径进入时触发下载；开关关闭或无所消费源时不下载
// 开启时复用 initBangumiData 加载/下载，并发调用等待同一就绪缓存而不重复请求
export async function ensureBangumiDataReady(deployPlatform = globals.deployPlatform) {
    if (!globals.useBangumiData) return;
    await initBangumiData(deployPlatform, true);
}

// 配置变更后同步 Bangumi Data 生命周期：开关开启立即下载（已缓存则幂等），关闭释放缓存
// 调用前须保证 globals.useBangumiData 已反映最新配置（watcher 场景须先同步内存开关）
export function syncBangumiDataLifecycleOnConfigChange(deployPlatform = globals.deployPlatform) {
    if (globals.useBangumiData) {
        initBangumiData(deployPlatform, true).catch(console.error);
    } else {
        clearBangumiDataCache(true);
    }
}

// 读取在途后台下载 Promise，供边缘运行时在请求响应后延长生命周期（无在途时返回 null）
export function getBackgroundDownload() {
    return currentBackgroundDownload;
}

// 边缘运行时在响应返回后延长生命周期：仅在存在在途后台下载且运行时提供 waitUntil 时注册
export function extendBangumiDownloadLifecycle(ctx) {
    if (ctx && typeof ctx.waitUntil === 'function' && currentBackgroundDownload) {
        ctx.waitUntil(currentBackgroundDownload);
    }
}

// 判断磁盘缓存是否未按当前规则裁剪：登记字段清单与当前清单不一致即说明缓存缺少当前规则保留的字段。
// 该类缓存需重新下载原始数据后按当前规则裁剪（例如弹弹源集补全所需的放送结束时间）。
export function isCacheFormatOutdated(cache) {
    if (!Array.isArray(cache?.items) || cache.items.length === 0) return false;
    const fields = Array.isArray(cache.prunedFields) ? cache.prunedFields : [];
    return fields.join(',') !== PRUNED_ITEM_FIELDS.join(',');
}

// 发起后台静默下载并记录在途 Promise：下载完成时复位状态，供 getBackgroundDownload 暴露给边缘层
function startDownload(cachePath) {
    isDownloading = true;
    downloadLockTime = Date.now();
    currentBackgroundDownload = downloadAndCache(cachePath).finally(() => {
        isDownloading = false;
        currentBackgroundDownload = null;
    });
    return currentBackgroundDownload;
}

/**
 * 初始化 Bangumi Data 数据源
 * 包含内存与磁盘双端缓存的生命周期校验，并在环境允许时持久化缓存数据
 * 若目录未挂载，则自动退化为纯内存模式
 * @param {string} deployPlatform - 部署平台类型 (如 'node', 'vercel', 'netlify')
 * @param {boolean} isDataDependentRequest - 当前是否为强依赖数据的核心接口请求
 * @returns {Promise<void>}
 */
export async function initBangumiData(deployPlatform, isDataDependentRequest = false) {
    if (!globals.useBangumiData) return;

    let cachePath = null;
    const cacheDays = globals.bangumiDataCacheDays !== undefined ? globals.bangumiDataCacheDays : 7;
    const expireMs = cacheDays * 24 * 60 * 60 * 1000;

    if (deployPlatform === 'node') {
        if (fs.existsSync(CACHE_DIR)) {
            cachePath = path.join(CACHE_DIR, CACHE_FILENAME);
        } else if (!hasLoggedCacheWarning) {
            log("warn", "[system] [Bangumi-Data] 未检测到根目录的 .cache 文件夹！");
            log("warn", "[system] [Bangumi-Data] 按照项目规范，请手动挂载或创建 .cache 目录以启用持久化。");
            log("warn", "[system] [Bangumi-Data] 本次运行已退化为纯内存模式 (重启后需重新下载)。");
            hasLoggedCacheWarning = true;
        }
    } else if (!hasLoggedCacheWarning) {
        log("info", `[system] [Bangumi-Data] 检测到 ${deployPlatform} 云环境，当前运行于纯内存加速模式。`);
        hasLoggedCacheWarning = true;
    }

    // 幽灵死锁自愈机制 (针对 Serverless 强杀)
    if (isDownloading && (Date.now() - downloadLockTime > DOWNLOAD_TIMEOUT_MS)) {
        log("warn", "[system] [Bangumi-Data] 检测到下载状态锁死 (由于 Serverless 进程休眠/强杀导致)，强制释放锁...");
        isDownloading = false;
    }

    // 内存数据生命周期校验
    if (memoryCache) {
        if (cacheDays > 0 && (Date.now() - memoryCacheTime < expireMs)) {
            return;
        }

        // 当内存过期或配置强制更新时，仅在核心请求触发后台静默更新
        if (isDataDependentRequest && !isDownloading) {
            log("info", `[system] [Bangumi-Data] 内存数据${cacheDays === 0 ? '强制更新' : '已过期'}，保留老数据服务本次请求，启动后台静默更新...`);
            startDownload(cachePath);
        }
        return;
    }

    // 磁盘数据生命周期校验
    if (cachePath && fs.existsSync(cachePath)) {
        try {
            const stats = fs.statSync(cachePath);
            const memBefore = process.memoryUsage().heapUsed;
            const startTime = Date.now(); 

            memoryCache = JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
            memoryCacheGeneration++;

            // 兼容既有缓存：特征指纹缺失时就地重建，供本次检索使用。
            // 缓存登记的字段清单与当前不一致时说明其未按当前规则裁剪，保留现有数据服务本次请求并在后台串行下载重新裁剪，不阻塞当前操作。
            if (memoryCache?.items?.length > 0) {
                // 判定须先于就地重建：重建会登记当前字段清单，使重建后的缓存无法再体现原始裁剪规则
                const outdated = isCacheFormatOutdated(memoryCache);
                if (memoryCache.items[0]._flatText === undefined) memoryCache = pruneBangumiData(memoryCache);
                // 倒排索引结构非持久化存储，需依据内存数据触发重建
                buildInvertedIndex(memoryCache.items);
                if (outdated && !isDownloading) {
                    log("info", "[system] [Bangumi-Data] 本地缓存未按当前规则裁剪，缺少当前规则保留的字段，保留现有数据服务本次请求，启动后台静默更新...");
                    startDownload(cachePath);
                }
            }

            const memAfter = process.memoryUsage().heapUsed;
            const loadTimeMs = Date.now() - startTime; 
            memoryFootprintMB = Math.max(0, (memAfter - memBefore) / 1024 / 1024).toFixed(2);
            const totalMemMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
            memoryCacheTime = Date.now(); 

            log("info", `[system] [Bangumi-Data] 成功从本地磁盘加载基础数据，条目数: ${memoryCache.items.length}，解析耗时: ${loadTimeMs} ms，约占内存: ${memoryFootprintMB} MB`);

            if (cacheDays === 0 || (Date.now() - stats.mtimeMs >= expireMs)) {
                if (isDataDependentRequest && !isDownloading) {
                    log("info", `[system] [Bangumi-Data] 磁盘数据${cacheDays === 0 ? '强制更新' : '已过期'}，保留老数据服务本次请求，启动后台静默更新...`);
                    startDownload(cachePath);
                }
            }
            return;
        } catch (e) {
            log("error", "[system] [Bangumi-Data] 磁盘缓存解析失败，准备重新下载", e.message);
            memoryCache = null; 
            memoryCacheGeneration++;
        }
    }

    // 内存与磁盘均无有效数据时的获取逻辑
    if (!isDownloading) {
        log("info", `[system] [Bangumi-Data] 未命中任何有效缓存，正在获取基础数据...`);

        const downloadPromise = startDownload(cachePath);

        if (isDataDependentRequest) {
            await downloadPromise; 
        } else {
            log("info", `[system] [Bangumi-Data] 当前非核心请求，数据获取转入后台异步执行`);
        }
    } else if (isDataDependentRequest) {
        log("info", `[system] [Bangumi-Data] 正在等待基础数据下载完成...`);
        let waitCount = 0;
        while (isDownloading) {
            if (waitCount > 150) { // 最多等待 15 秒 (150 * 100ms)
                log("warn", "[system] [Bangumi-Data] 等待排队超时，放弃等待");
                isDownloading = false;
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 100));
            waitCount++;
        }
    }
}

// 支持检索的有效站点标识集合
const ALLOWED_SITES = new Set([
    'anidb', 'bangumi', 'gamer', 'gamer_hk', 
    'bilibili', 'bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw', 'tmdb'
]);

/**
 * 精简 Bangumi Data 数据结构
 * 提取检索与渲染必需的字段，过滤无关站点，并在此时提取倒排特征文本
 * 预处理后的数据会随主流程落盘，消除运行时的冷启动开销
 * @param {Object} rawData - 原始完整版 Bangumi Data JSON 对象
 * @returns {Object} 包含精简后 items 数组的对象
 */
function pruneBangumiData(rawData) {
    if (!rawData || !rawData.items) return { prunedFields: PRUNED_ITEM_FIELDS, items: [] };

    const prunedItems = [];

    for (const item of rawData.items) {
        // 筛选当前条目下属于允许列表的站点信息
        const validSites = [];
        if (item.sites) {
            for (const s of item.sites) {
                if (ALLOWED_SITES.has(s.site)) {
                    const prunedSite = { site: s.site, id: s.id };
                    // 提取 bilibili 系列站点的 season_id 字段
                    if (s.season_id) prunedSite.season_id = String(s.season_id);
                    // 提取 gamer/gamer_hk 站点的 video_sn 字段
                    if (s.video_sn) prunedSite.video_sn = String(s.video_sn);
                    if (s.comment) prunedSite.comment = s.comment;
                    if (s.related) prunedSite.related = s.related;
                    validSites.push(prunedSite);
                }
            }
        }

        // 丢弃不包含任何目标站点的条目，避免占用内存
        if (validSites.length === 0) continue;

        // 构建精简版条目，保留核心数据
        const prunedItem = {
            title: item.title,
            type: item.type,
            sites: validSites
        };
        if (item.begin) prunedItem.begin = item.begin;
        // 放送结束时间供弹弹源详情接口在集缺失时推理作品应有的集数（Bangumi Data 供多个源读取，该字段仅此用途读取）
        if (item.end) prunedItem.end = item.end;
        if (item.titleTranslate) prunedItem.titleTranslate = item.titleTranslate;

        // 构建聚合特征指纹：合并所有标题，强制转换为简体，并进行统一字符集规范化及小写转换
        let str = item.title;
        if (item.titleTranslate) {
            for (const lang in item.titleTranslate) {
                const transArr = item.titleTranslate[lang];
                for (let j = 0; j < transArr.length; j++) {
                    str += transArr[j];
                }
            }
        }

        prunedItem._flatText = normalizeTitleForMatch(str).toLowerCase().replace(SUFFIX_CLEAN_REGEX, '');
        prunedItems.push(prunedItem);
    }

    return { prunedFields: PRUNED_ITEM_FIELDS, items: prunedItems };
}

/**
 * 下载并缓存最新版本的 Bangumi Data
 * 支持多节点并发竞速流式下载写入磁盘或直接解析到内存，并记录细粒度性能指标
 * @param {string|null} cachePath - 缓存文件写入路径，为 null 时仅加载到内存
 * @returns {Promise<void>}
 */
async function downloadAndCache(cachePath) {
    log("info", "[system] [Bangumi-Data] 开始优选节点下载最新数据并执行精简...");
    try {
        const memBefore = process.memoryUsage().heapUsed;
        const startTime = Date.now();

        let parseTimeMs = 0;

        // 每次重新下载时检测版本号以选择数据源
        activeDataSource = await selectBestDataSource();
        const CDNS = CDN_SOURCES[activeDataSource] || CDN_SOURCES.custom;

        const fetchOptions = {
            headers: {
                'Accept-Encoding': 'br, gzip, deflate'
            }
        };

        const controllers = CDNS.map(() => new AbortController());

        CDNS.forEach(url => {
            log("info", `[system] [请求模拟] HTTP GET: ${url}`);
        });

        // 构建完整下载任务的 Promise 数组
        const racePromises = CDNS.map(async (url, index) => {
            const controller = controllers[index];

            const response = await fetch(url, { ...fetchOptions, signal: controller.signal });
            if (!response.ok) throw new Error(`HTTP error ${response.status} from ${url}`);

            // 获取并解析完整的 JSON 数据
            const resultData = await response.json();
            const originalCount = resultData.items ? resultData.items.length : 0;

            if (controller.signal.aborted) throw new Error('Aborted before parsing');

            // 立即执行数据裁剪以释放内存
            const localParseStartTime = Date.now();
            const prunedData = pruneBangumiData(resultData);
            const pruneCost = Date.now() - localParseStartTime;

            let tempFilePath = null;

            if (cachePath && !controller.signal.aborted) {
                // 物理磁盘模式：为每个并发流生成独立的临时文件，写入精简后的数据
                tempFilePath = `${cachePath}.tmp${index}`;
                fs.writeFileSync(tempFilePath, JSON.stringify(prunedData), 'utf-8');
            }

            // 返回胜出者所需的所有上下文信息
            return { index, url, tempFilePath, resultData: prunedData, pruneCost, originalCount };
        });

        // Promise.any 会等待第一个完全执行完毕的 Promise
        const winner = await Promise.any(racePromises);

        // 首个下载完成后，立刻中断所有落后者的网络请求
        controllers.forEach((ctrl, i) => {
            if (i !== winner.index) {
                ctrl.abort(); 
            }
        });

        // 清理落后者的临时文件，避免占用磁盘空间
        if (cachePath) {
            CDNS.forEach((_, i) => {
                if (i !== winner.index) {
                    const loserTempPath = `${cachePath}.tmp${i}`;
                    if (fs.existsSync(loserTempPath)) {
                        try { fs.unlinkSync(loserTempPath); } catch (e) {}
                    }
                }
            });

            // 将胜出者的临时文件正式重命名为缓存文件
            fs.renameSync(winner.tempFilePath, cachePath); 
        }

        const downloadTime = ((Date.now() - startTime) / 1000).toFixed(2);
        log("info", `[system] [Bangumi-Data] 精简数据已成功写入磁盘 (节点: ${new URL(winner.url).hostname} ,阶段耗时: ${downloadTime} 秒)`);

        // 数据处理流
        memoryCache = winner.resultData;
        memoryCacheGeneration++;
        parseTimeMs = winner.pruneCost;
		buildInvertedIndex(memoryCache.items);
        queryCache.clear();

        const memAfter = process.memoryUsage().heapUsed;
        const totalTime = ((Date.now() - startTime) / 1000).toFixed(2); 

        memoryFootprintMB = Math.max(0, (memAfter - memBefore) / 1024 / 1024).toFixed(2);
        const totalMemMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
        memoryCacheTime = Date.now();

        log("info", `[system] [Bangumi-Data] 加载到内存成功，保留/原始条目数: ${memoryCache.items.length} / ${winner.originalCount}，处理耗时: ${parseTimeMs} ms，全链路总耗时: ${totalTime} 秒，净增内存: ${memoryFootprintMB} MB (当前项目总占用: ${totalMemMB} MB)`);
    } catch (e) {
        // 提取所有请求均失败时的具体错误信息
        const errorMessage = e instanceof AggregateError ? e.errors.map(err => err.message).join(' | ') : e.message;
        log("error", "[system] [Bangumi-Data] 下载失败 (所有 CDN 均未响应或报错):", errorMessage);
    }
}

function getQueryCacheKey(keyword) {
    return `${memoryCacheGeneration}:${globals.strictTitleMatch ? 1 : 0}:${globals.titleNoiseFilter || ''}:${keyword}`;
}

/**
 * 在 Bangumi Data 中搜索匹配的动漫条目
 * 采用倒排索引结合特征词清洗逻辑进行初筛，随后执行精准匹配
 * 支持多语言标题检索、特定站点过滤以及配音/区域版本解析
 * @param {string} keyword - 搜索关键词
 * @param {Array<string>} siteKeys - 需要匹配的源站点标识数组
 * @returns {Array<Object>} 匹配的动漫条目数组
 */
export async function searchBangumiData(keyword, siteKeys) {
    await ensureBangumiDataReady();
    if (!memoryCache || !memoryCache.items) return [];

    let searchPromise = queryCache.get(getQueryCacheKey(keyword));

    if (!searchPromise) {
        searchPromise = (async () => {
            const matched = [];

            // 提取核心检索词：基于底层指纹的简体单向收束特性，仅提取简体核心词用于极速初筛
            const unifiedKeyword = simplized(keyword);
            const cleanedKeyword = globals.titleNoiseFilter ? unifiedKeyword.replace(globals.titleNoiseFilter, '').trim() : unifiedKeyword;
            const coreKws = [cleanedKeyword, unifiedKeyword].map(kw => {
                let core = kw.replace(SUFFIX_CLEAN_REGEX, '');
                core = stripNonTitleChars(core).toLowerCase();
                // 当规范化后字符过短时，降级使用仅规范化的原始词作为初筛条件
                return core.length >= 2 ? core : stripNonTitleChars(kw).toLowerCase();
            }).filter(k => k.length > 0);

            let candidateIndices = null; 

            // 倒排索引初筛逻辑：优先用二元组收窄候选，缺失或交集为空时回退单字路径
            if (typeof charInvertedIndex !== 'undefined' && charInvertedIndex.size > 0 && coreKws.length > 0) {
                const globalCandidates = new Set(); 

                for (const kw of coreKws) {
                    const gramChars = Array.from(kw.replace(WHITESPACE_REGEX, ''));
                    let localCandidates = null;

                    // 纯英数核心词禁用相似度匹配，二元组交集即为安全收窄；
                    // 含中文/混合词仍需保留单字交集，避免相似度匹配漏召回
                    if (gramChars.length >= 2 && /^[a-zA-Z0-9]+$/.test(kw) && bigramInvertedIndex.size > 0) {
                        const bigrams = Array.from(new Set(
                            gramChars.slice(0, -1).map((c, i) => c + gramChars[i + 1])
                        ));
                        bigrams.sort((a, b) => {
                            const lenA = bigramInvertedIndex.get(a)?.length || 0;
                            const lenB = bigramInvertedIndex.get(b)?.length || 0;
                            return lenA - lenB;
                        });

                        const rarestGramArr = bigramInvertedIndex.get(bigrams[0]);
                        if (rarestGramArr && rarestGramArr.length > 0) {
                            localCandidates = new Set(rarestGramArr);
                            for (let i = 1; i < bigrams.length; i++) {
                                const nextGramArr = bigramInvertedIndex.get(bigrams[i]);
                                if (!nextGramArr) {
                                    localCandidates.clear(); break;
                                }
                                const nextGramSet = new Set(nextGramArr);
                                for (const idx of localCandidates) {
                                    if (!nextGramSet.has(idx)) localCandidates.delete(idx);
                                }
                                if (localCandidates.size === 0) break;
                            }
                            if (localCandidates.size === 0) localCandidates = null;
                        }
                    }

                    if (localCandidates) {
                        for (const idx of localCandidates) globalCandidates.add(idx);
                        continue;
                    }

                    // 剔除空格后，获取当前搜索词的所有去重单字
                    const chars = Array.from(new Set(gramChars));
                    if (chars.length === 0) continue;

                    // 按字在库中出现的频率从小到大排序，优先处理包含条目最少的字以减少运算量
                    chars.sort((a, b) => {
                        const lenA = charInvertedIndex.get(a)?.length || 0;
                        const lenB = charInvertedIndex.get(b)?.length || 0;
                        return lenA - lenB;
                    });

                    // 如果出现频率最低的字不存在，表明该词无对应条目
                    const rarestCharArr = charInvertedIndex.get(chars[0]);
                    if (!rarestCharArr || rarestCharArr.length === 0) {
                        continue; 
                    }

                    // 初始化当前词的候选池
                    localCandidates = new Set(rarestCharArr);

                    // 依次与后续字的集合求交集
                    for (let i = 1; i < chars.length; i++) {
                        const nextCharArr = charInvertedIndex.get(chars[i]);
                        if (!nextCharArr) {
                            localCandidates.clear(); break;
                        }

                        const nextCharSet = new Set(nextCharArr);
                        for (const idx of localCandidates) {
                            if (!nextCharSet.has(idx)) {
                                localCandidates.delete(idx);
                            }
                        }
                        if (localCandidates.size === 0) break;
                    }

                    // 合并到全局候选池
                    for (const idx of localCandidates) {
                        globalCandidates.add(idx);
                    }
                }
                
                candidateIndices = Array.from(globalCandidates);
            } 
            else {
                // 索引未就绪时，降级使用全量扫描
                candidateIndices = memoryCache.items.map((_, i) => i);
            }

            const items = memoryCache.items;
            const prepared = prepareTitleQuery(keyword);
            const usePreNorm = !globals.titleNoiseFilter;
            const normTitles = normTitlesCache;

            // 核心匹配逻辑：校验候选项的主标题及所有多语言翻译版本
            for (let i = 0; i < candidateIndices.length; i++) {
                const itemIdx = candidateIndices[i];
                const item = items[itemIdx];
                const itemNormTitles = usePreNorm ? normTitles[itemIdx] : null;
                const isMatch = titleMatchesPrepared(item.title, prepared, null, itemNormTitles?.[0])
                    || (() => {
                        if (!item.titleTranslate) return false;
                        let pos = 1;
                        for (const lang in item.titleTranslate) {
                            const transArr = item.titleTranslate[lang];
                            for (let j = 0; j < transArr.length; j++, pos++) {
                                if (transArr[j] && titleMatchesPrepared(transArr[j], prepared, null, itemNormTitles?.[pos])) {
                                    return true;
                                }
                            }
                        }
                        return false;
                    })();

                // 装载匹配结果及其全量标题上下文
                if (isMatch) {
                    const titles = [item.title];
                    if (item.titleTranslate) {
                        for (const lang in item.titleTranslate) {
                            const transArr = item.titleTranslate[lang];
                            for (let j = 0; j < transArr.length; j++) {
                                titles.push(transArr[j]);
                            }
                        }
                    }
                    matched.push({ item, titles });
                }
            }
            return matched;
        })();

        // 维护缓存容量池，基于 LRU 策略淘汰旧任务
        if (queryCache.size > 100) {
            const firstKey = queryCache.keys().next().value;
            queryCache.delete(firstKey);
        }
        queryCache.set(getQueryCacheKey(keyword), searchPromise);
    }

    const matchedItems = await searchPromise;
    let finalItems = matchedItems;

    // 基于搜索词提取明确的季度信息并执行结果精准过滤
    const querySeason = getExplicitSeasonNumber(keyword);
    if (querySeason !== null) {
        const tempFiltered = matchedItems.filter(({ item }) => {
            let itemSeason = extractSeasonNumberFromAnimeTitle(item.title).season;
            if (itemSeason === null && item.titleTranslate) {
                for (const lang in item.titleTranslate) {
                    const transArr = item.titleTranslate[lang];
                    for (let j = 0; j < transArr.length; j++) {
                        const s = extractSeasonNumberFromAnimeTitle(transArr[j]).season;
                        if (s !== null) { itemSeason = s; break; }
                    }
                    if (itemSeason !== null) break;
                }
            }

            // 搜索指定续作(>1)时，标题必须明确包含该季度标识
            if (querySeason > 1) {
                return (itemSeason || 1) === querySeason;
            } 
            // 搜索第1季时，拦截明确标明为其他季度(如第2季、第3季)的结果
            else if (querySeason === 1) {
                return itemSeason === null || itemSeason === 1;
            }
            // Season 00 仅接受明确标记为特别篇/OVA 的条目。
            else if (querySeason === 0) {
                return itemSeason === 0;
            }
            return true;
        });

        // S00 必须保持严格过滤；其他季度仍在过滤为空时回退，防止解析缺失导致结果被误杀清空。
        if ((querySeason === 0 && tempFiltered.length === 0) || tempFiltered.length > 0) {
            finalItems = tempFiltered;
        }
    }

    const validDubRegex = LANGUAGE_VERSION_REGEX;
    const results = [];

    // 特定站点分发与区域版本/配音版本构建
    for (const { item, titles } of finalItems) {
        if (!item.sites) continue;

        const matchedSites = item.sites.filter(s => siteKeys.includes(s.site));
        for (const matchedSite of matchedSites) {
            let typeStr = "TV动画"; let typeId = "tvseries";
            if (item.type === 'movie') { typeStr = "剧场版"; typeId = "movie"; }
            else if (item.type === 'tv') { typeStr = "TV动画"; typeId = "tvseries"; }
            else if (item.type === 'ova') { typeStr = "OVA"; typeId = "ova"; }
            else if (item.type === 'web') { typeStr = "WEB动画"; typeId = "web"; }

            let baseSuffix = "";
            if (['bilibili_hk_mo_tw', 'bilibili_hk_mo', 'bilibili_tw'].includes(matchedSite.site)) {
                baseSuffix = "（港澳台）";
            }

            let additionalDubs = []; 
            let mainItemDubs = [];   

            if (matchedSite.comment) {
                const dubs = matchedSite.comment.split(COMMA_SPLIT_REGEX);
                // 从 related 数组建立 id → season_id 查找表，供衍生配音条目使用
                const relatedMap = new Map();
                if (matchedSite.related && Array.isArray(matchedSite.related)) {
                    for (const r of matchedSite.related) {
                        if (r.id) relatedMap.set(String(r.id), r.season_id || null);
                    }
                }
                for (const dub of dubs) {
                    const parts = dub.split(COLON_SPLIT_REGEX);
                    if (parts.length >= 2) {
                        const dubName = parts[0].trim(); const dubId = parts[1].trim();
                        if (dubId && validDubRegex.test(dubName)) {
                            additionalDubs.push({
                                title: item.title, titles: [...titles], begin: item.begin, end: item.end,
                                siteId: dubId, matchedSiteKey: matchedSite.site,
                                type: item.type, typeStr: typeStr, typeId: typeId, titleSuffix: ` ${dubName}${baseSuffix}`,
                                season_id: relatedMap.get(dubId) || null
                            });
                        }
                    } else if (parts.length === 1 && parts[0].trim()) {
                        const dubName = parts[0].trim();
                        if (validDubRegex.test(dubName)) {
                            mainItemDubs.push(dubName);
                        }
                    }
                }
            }

            // 组装当前主条目的最终后缀标签
            let currentItemSuffix = "";
            if (mainItemDubs.length > 0) { currentItemSuffix += ` ${mainItemDubs.join(' ')}`; }
            currentItemSuffix += baseSuffix;

            results.push({
                title: item.title, titles: [...titles], begin: item.begin, end: item.end,
                siteId: matchedSite.id, matchedSiteKey: matchedSite.site,
                type: item.type, typeStr: typeStr, typeId: typeId, titleSuffix: currentItemSuffix,
                // 传递 bilibili 系列站点的 season_id 供直接构建分集请求
                season_id: matchedSite.season_id || null,
                // 传递 gamer/gamer_hk 站点的 video_sn 供直接获取详情
                video_sn: matchedSite.video_sn || null
            });

            // 推送提取出的衍生条目
            results.push(...additionalDubs);
        }
    }

    return dedupeBangumiSearchResults(results, keyword);
}

// 对搜索结果精确匹配优先排序并按源去重，同源多条目保留标题精确命中检索词的一条、其余标题并入别名；tmdb 不分季且按标题消费，不参与去重
export function dedupeBangumiSearchResults(results, keyword) {
    const exactKeyword = normalizeTitleForMatch(keyword).toLowerCase();
    const exactFlags = new Map();
    for (const r of results) {
        exactFlags.set(r, r.titles.some(t => t && (normTitleLookup.get(t) ?? normalizeTitleForMatch(t).toLowerCase()) === exactKeyword));
    }
    results.sort((a, b) => {
        const aExact = exactFlags.get(a);
        const bExact = exactFlags.get(b);
        if (aExact && !bExact) return -1;
        if (!aExact && bExact) return 1;
        return 0;
    });

    const dedupedResults = [];
    const seenSourceIds = new Map();
    for (const r of results) {
        if (r.matchedSiteKey === 'tmdb') {
            dedupedResults.push(r);
            continue;
        }
        const dedupeKey = `${r.matchedSiteKey}:${r.siteId}`;
        const keepIdx = seenSourceIds.get(dedupeKey);
        if (keepIdx === undefined) {
            seenSourceIds.set(dedupeKey, dedupedResults.length);
            dedupedResults.push(r);
        } else {
            const kept = dedupedResults[keepIdx];
            for (const t of r.titles) {
                if (t && !kept.titles.includes(t)) kept.titles.push(t);
            }
        }
    }
    return dedupedResults;
}

/**
 * 释放本地数据内存缓存与磁盘缓存
 * 当动态关闭本地数据开关或主动清理缓存时调用，协助 V8 引擎进行垃圾回收并释放物理磁盘空间
 * @param {boolean} clearDisk - 是否同步清理物理磁盘文件
 */
export function clearBangumiDataCache(clearDisk = false) {
    if (memoryCache !== null) {
        const itemCount = memoryCache.items ? memoryCache.items.length : 0;
        memoryCache = null; // 切断引用，等待 GC 回收
        memoryCacheGeneration++;
        memoryCacheTime = 0; // 重置寿命时钟
        queryCache.clear(); // 释放查询缓存
        charInvertedIndex.clear(); // 释放倒排索引内存
        bigramInvertedIndex.clear();
        normTitlesCache = [];
        normTitleLookup = new Map();
        const totalMemMB = (process.memoryUsage().rss / 1024 / 1024).toFixed(2);
        log("info", `[system] [Bangumi-Data] 内存缓存已主动释放 (原条目数: ${itemCount}，释放: ${memoryFootprintMB} MB，当前项目总占用: ${totalMemMB} MB)`);
        memoryFootprintMB = '0.00'; // 重置探针
        hasLoggedCacheWarning = false; // 重置警告标记
    }

    // 同步清理物理磁盘缓存文件及其并发临时文件
    if (clearDisk && fs.existsSync(CACHE_DIR)) {
        try {
            const cachePath = path.join(CACHE_DIR, CACHE_FILENAME);
            if (fs.existsSync(cachePath)) fs.unlinkSync(cachePath);
            
            // 清理可能存在的并发流临时文件
            for (let i = 0; i < 5; i++) {
                const tmpPath = `${cachePath}.tmp${i}`;
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            }
            log("info", `[system] [Bangumi-Data] 磁盘缓存已同步清理`);
        } catch (e) {
            log("error", `[system] [Bangumi-Data] 磁盘缓存清理失败: ${e.message}`);
        }
    }
}
