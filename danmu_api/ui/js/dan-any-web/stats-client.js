const ANALYTICS_PLUGIN_ID = 'dan_any.plugin.analytics';
const BUNDLE_ADAPTER = 'dan_any.adapter.danuni-v3-bundle';

const state = {
    fullModule: null,
    fullClient: null,
    liteModule: null,
    liteClient: null,
    fullPromise: null,
    fullUnavailable: null,
    litePromise: null,
    warmPromise: null,
};

const BRIDGE_URL = typeof document !== 'undefined' && document.currentScript
    ? document.currentScript.src
    : (typeof location !== 'undefined' ? location.href : '');

function assetUrl(name) {
    const base = BRIDGE_URL.slice(0, BRIDGE_URL.lastIndexOf('/') + 1);
    return new URL(name, base || location.origin).href;
}

function loadModule(name) {
    return import(/* @vite-ignore */ assetUrl(name));
}

export function warmUpDanAnyWeb() {
    if (state.warmPromise) return state.warmPromise;
    state.warmPromise = getFullClient()
        .catch(() => getLiteClient())
        .catch(() => { state.warmPromise = null; });
    return state.warmPromise;
}

async function getFullClient() {
    if (state.fullClient) return { mod: state.fullModule, client: state.fullClient };
    if (state.fullUnavailable) throw state.fullUnavailable;
    if (!state.fullPromise) {
        state.fullPromise = loadModule('dan-any-full.js')
            .then(async mod => {
                const client = await mod.createClient();
                state.fullModule = mod;
                state.fullClient = client;
                return { mod, client };
            })
            .catch(error => {
                state.fullPromise = null;
                // Initialization failures (WASM/MIME/CSP) are usually persistent for this page.
                state.fullUnavailable = error;
                throw error;
            });
    }
    return state.fullPromise;
}

async function getLiteClient() {
    if (state.liteClient) return { mod: state.liteModule, client: state.liteClient };
    if (!state.litePromise) {
        state.litePromise = (state.liteModule ? Promise.resolve(state.liteModule) : loadModule('dan-any-lite.js'))
            .then(mod => {
                const client = mod.createLiteClient().use(mod.danuniV3BundleComponent);
                state.liteModule = mod;
                state.liteClient = client;
                return { mod, client };
            })
            .catch(error => {
                state.litePromise = null;
                throw error;
            });
    }
    return state.litePromise;
}

function fullPluginCall(mod, client, bundleBytes, method, config) {
    const configBytes = config
        ? mod.toBinary(config.schema, mod.create(config.schema, config.value))
        : new Uint8Array();
    const res = client.plugin(ANALYTICS_PLUGIN_ID, method, configBytes, bundleBytes);
    if (res.status !== 0) throw new Error('dan-any full plugin ' + method + ' failed: ' + res.status);
    return mod.fromBinary(config.report, res.report);
}

function normalizeFullReport(method, report) {
    if (method === 'heatmap') {
        return {
            granularityMs: report.granularityMs,
            totalRecords: report.inputCount,
            filteredRecords: report.countedCount,
            points: (report.points || []).map(point => ({ timeMs: point.timeMs, count: point.count })),
        };
    }
    if (method === 'content_stats') {
        return {
            totalRecords: report.inputCount,
            filteredRecords: report.countedCount,
            uniqueContents: report.distinctContentCount,
            entries: (report.items || []).map(item => ({ text: item.text, count: item.count })),
        };
    }
    if (method === 'field_stats') {
        return {
            totalRecords: report.inputCount,
            filteredRecords: report.inputCount,
            placements: (report.placements || []).map(item => ({ key: item.placement, count: item.count })),
            colors: (report.colors || []).map(item => ({ key: '#' + (item.colorArgb & 0xffffff).toString(16).padStart(6, '0'), count: item.count })),
            fontSizes: (report.fontSizes || []).map(item => ({ key: item.sizePx, count: item.count })),
            authors: (report.authors || []).map(item => ({ key: item.id || item.domain, count: item.count })),
            tags: (report.tags || []).map(item => ({ key: item.tag, count: item.count })),
            platforms: (report.platforms || []).map(item => ({ key: item.platform, count: item.count })),
        };
    }
    if (method === 'daily_heatmap') {
        return {
            totalRecords: report.inputCount,
            filteredRecords: report.countedCount,
            recordsWithoutSendTime: report.skippedNoSendTimeCount,
            days: (report.days || []).map(day => ({ date: day.date, count: day.count })),
        };
    }
    return report;
}

function fullConfigs(mod, options) {
    return {
        heatmap: {
            schema: mod.HeatmapConfigSchema,
            report: mod.HeatmapReportSchema,
            value: {
                granularityMs: 0,
                videoDurationMs: options.videoDurationMs || undefined,
                targetBuckets: options.targetBuckets,
                maxBuckets: options.targetBuckets + 1,
            },
        },
        content_stats: {
            schema: mod.ContentStatsConfigSchema,
            report: mod.ContentStatsReportSchema,
            value: { topN: options.topN || 10 },
        },
        field_stats: {
            schema: mod.FieldStatsConfigSchema,
            report: mod.FieldStatsReportSchema,
            value: { topN: options.topN || 10 },
        },
        daily_heatmap: {
            schema: mod.DailyHeatmapConfigSchema,
            report: mod.DailyHeatmapReportSchema,
            value: {},
        },
    };
}

function liteOptions(options) {
    return {
        granularityMs: 0,
        videoDurationMs: options.videoDurationMs || undefined,
        targetBuckets: options.targetBuckets,
        maxBuckets: options.targetBuckets + 1,
        topN: options.topN || 10,
    };
}

function liteAnalyticsCall(mod, client, records, method, options) {
    switch (method) {
        case 'heatmap': return mod.heatmapLiteSync(records, liteOptions(options));
        case 'content_stats': return mod.contentStatsLiteSync(records, liteOptions(options));
        case 'field_stats': return mod.fieldStatsLiteSync(records, liteOptions(options));
        case 'daily_heatmap': return mod.dailyHeatmapLiteSync(records, liteOptions(options));
        default: throw new Error('unknown dan-any analytics method: ' + method);
    }
}

export async function computeDanAnyStats(bundleBytes, options = {}) {
    await state.warmPromise;
    const targetBuckets = Math.min(120, Math.max(1, Math.trunc(Number(options.targetBuckets) || 60)));
    options = { ...options, targetBuckets };
    const methods = ['heatmap', 'content_stats', 'field_stats', 'daily_heatmap'];
    let lastError = null;
    try {
        const { mod, client } = await getFullClient();
        const configs = fullConfigs(mod, options);
        const reports = {};
        for (const method of methods) {
            reports[method] = normalizeFullReport(method, fullPluginCall(mod, client, bundleBytes, method, configs[method]));
        }
        return { engine: 'full', reports };
    } catch (error) {
        lastError = error;
        // A per-bundle plugin error does not invalidate an initialized client.
    }
    try {
        const { mod, client } = await getLiteClient();
        const records = client.import(bundleBytes, BUNDLE_ADAPTER);
        const reports = {};
        for (const method of methods) {
            reports[method] = liteAnalyticsCall(mod, client, records, method, options);
        }
        return { engine: 'lite', reports };
    } catch (error) {
        throw new Error('dan-any 统计失败: ' + (error?.message || lastError?.message || error));
    }
}
