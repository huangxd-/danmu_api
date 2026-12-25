// Loon 请求预算与 HTTP 诊断环形日志。
//
// 背景：服务端 search 是逐源 pipeline 后 Promise.allSettled 等全部源，
// 慢源/重试在长驻进程里只是慢，在 Loon 60s 脚本上限内会整请求超时。
// 这里给 search/match 类请求设总预算：文末的单源软截止按预算给单源
// search/handleAnimes 设截止，http-util 把单次请求 timeout 压到剩余预算，
// 预算耗尽后新请求快速失败而不是继续排队。配置项见 envs.js 的 LOON_*。
import { globals } from '../danmu_api/configs/globals.js';
import { log } from '../danmu_api/utils/log-util.js';
import { readJson, writeJson } from './storage.js';

const HTTP_LOG_KEY = 'http-log-ring';
const HTTP_LOG_MAX = 120;

let activeBudget = null; // { label, startedAt, deadlineAt }
const httpLogRing = [];
const sourceEvents = [];

function configMs(accessor, envKey, fallback, min, max) {
  const raw = globals[accessor] ?? globals.env?.[envKey]
    ?? (typeof process !== 'undefined' ? process.env?.[envKey] : undefined);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function loonBudgetConfig() {
  return {
    searchBudgetMs: configMs('loonSearchBudgetMs', 'LOON_SEARCH_BUDGET_MS', 15000, 3000, 50000),
    matchBudgetMs: configMs('loonMatchBudgetMs', 'LOON_MATCH_BUDGET_MS', 20000, 3000, 50000),
    sourceSearchTimeoutMs: configMs('loonSourceSearchTimeoutMs', 'LOON_SOURCE_SEARCH_TIMEOUT_MS', 8000, 1000, 30000),
    sourceHandleTimeoutMs: configMs('loonSourceHandleTimeoutMs', 'LOON_SOURCE_HANDLE_TIMEOUT_MS', 7000, 1000, 30000),
  };
}

// kind: 'search' | 'match' | null。返回预算信息供日志。
export function beginRequestBudget(kind) {
  if (!kind) {
    activeBudget = null;
    return null;
  }
  const config = loonBudgetConfig();
  const budgetMs = kind === 'match' ? config.matchBudgetMs : config.searchBudgetMs;
  activeBudget = { label: kind, startedAt: Date.now(), deadlineAt: Date.now() + budgetMs, budgetMs };
  return activeBudget;
}

export function clearRequestBudget() {
  activeBudget = null;
}

export function budgetRemainingMs() {
  if (!activeBudget) return null;
  return activeBudget.deadlineAt - Date.now();
}

export function budgetLabel() {
  return activeBudget?.label || null;
}

// 把单次 HTTP timeout 压到剩余预算内；预算已耗尽返回 0（调用方快速失败）。
// reserveMs 给响应拼装/落盘留余量。
export function capTimeoutToBudget(requestedMs, reserveMs = 300) {
  const remaining = budgetRemainingMs();
  if (remaining === null) return requestedMs;
  // 预算内单次 HTTP 再压到 6s：慢镜像（如 dandan）一次请求不该吃掉大半预算，
  // 也给宿主 timeout 偶发延迟留余量
  const cap = Math.min(remaining - reserveMs, 6000);
  if (cap <= 0) return 0;
  return Math.max(1, Math.min(requestedMs, cap));
}

export function sanitizeUrlForLog(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '(invalid-url)';
  }
}

// error 文本可能内嵌完整 URL（含查询串凭据），记录前统一剥掉查询串
export function sanitizeErrorForLog(error) {
  if (!error) return null;
  return String(error)
    .replace(/https?:\/\/[^\s'")]+/g, match => sanitizeUrlForLog(match))
    .slice(0, 200);
}

export function recordHttpLog(entry) {
  httpLogRing.push({
    at: new Date().toISOString(),
    source: entry.source || 'system',
    method: entry.method || 'GET',
    url: sanitizeUrlForLog(entry.url),
    status: entry.status ?? null,
    ms: entry.ms ?? null,
    error: sanitizeErrorForLog(entry.error),
  });
  while (httpLogRing.length > HTTP_LOG_MAX) httpLogRing.shift();
}

export function recordSourceEvent(entry) {
  sourceEvents.push({ at: new Date().toISOString(), ...entry });
  while (sourceEvents.length > HTTP_LOG_MAX) sourceEvents.shift();
}

export function getHttpLogRing() {
  return [...httpLogRing];
}

export function getSourceEvents() {
  return [...sourceEvents];
}

// 每请求结束落盘，debug 接口在下一次调用里读上一请求的诊断数据
// （Loon 每次调用是新 JS 上下文，内存环形日志活不过请求）。
export function persistHttpDiagnostics() {
  if (!httpLogRing.length && !sourceEvents.length) return false;
  return writeJson(HTTP_LOG_KEY, {
    savedAt: new Date().toISOString(),
    budget: activeBudget
      ? { label: activeBudget.label, budgetMs: activeBudget.budgetMs, elapsedMs: Date.now() - activeBudget.startedAt }
      : null,
    http: httpLogRing.slice(-HTTP_LOG_MAX),
    sources: sourceEvents.slice(-HTTP_LOG_MAX),
  }, 120_000);
}

export function readPersistedHttpDiagnostics() {
  return readJson(HTTP_LOG_KEY, null);
}

// Loon 单源软截止：给注册表里每个源实例的 search/handleAnimes 包一层
// Promise.race 截止。服务端 search 是逐源 pipeline + Promise.allSettled
// 等全部源，慢源重试链（单请求 10s × 多段串行）在 Loon 60s 脚本上限内
// 会拖死整请求；这里超时即放弃等待（底层 $httpClient 请求无法真取消，
// 仍会在后台跑完，但结果丢弃），快源结果照常交卷，与 danmu-lite 的
// 搜索软截止同一取舍：可能漏慢源同名结果，冷搜条数略少。
//
// 只在 Loon 构建里由 runtime-entry 调用，服务端/Forward 不受影响。

let installed = false;

function emptySearchResult(key) {
  // vod 的 search 返回多服务器数组，其余源返回 { animes: [...] } 形状
  return key === 'vod' ? [] : { animes: [] };
}

function raceDeadline(promise, timeoutMs, onTimeout) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.resolve(onTimeout());
  let timer = null;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
  });
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
    deadline,
  ]);
}

// metas 由 runtime-entry 传入：budget 被 http-util 早期引用，直接 import registry
// 会形成 budget→registry→源→globals 的循环初始化（globals.version 未就绪）
export function installSourceDeadlines(sourceMetas) {
  if (installed) return;
  installed = true;

  for (const meta of sourceMetas) {
    const instance = meta.instance;
    if (!instance || instance.__loonDeadlineWrapped) continue;
    instance.__loonDeadlineWrapped = true;

    if (typeof instance.search === 'function') {
      const originalSearch = instance.search.bind(instance);
      instance.search = async (...args) => {
        const config = loonBudgetConfig();
        const remaining = budgetRemainingMs();
        // 给 handleAnimes 与响应拼装留一半预算：search 最多占单源上限，
        // 且不超过剩余预算的 60%（无预算上下文时只用单源上限）
        const cap = remaining === null
          ? config.sourceSearchTimeoutMs
          : Math.min(config.sourceSearchTimeoutMs, Math.max(0, Math.floor(remaining * 0.6)));
        const startedAt = Date.now();
        let timedOut = false;
        let result;
        try {
          result = await raceDeadline(originalSearch(...args), cap, () => {
            timedOut = true;
            return emptySearchResult(meta.key);
          });
        } catch (error) {
          // 单源抛错只舍该源，不让整请求失败
          log('warn', `[${meta.logName}] [loon] search 出错，舍弃该源: ${error?.message || error}`);
          result = emptySearchResult(meta.key);
        }
        const count = Array.isArray(result)
          ? result.reduce((sum, item) => sum + (item?.list?.length || 0), 0)
          : (result?.animes?.length ?? null);
        recordSourceEvent({
          source: meta.key, stage: 'search', ms: Date.now() - startedAt,
          count, timedOut, capMs: cap,
        });
        if (timedOut) {
          log('warn', `[${meta.logName}] [loon] search 超过软截止 ${cap}ms，放弃等待该源`);
        }
        return result;
      };
    }

    if (typeof instance.handleAnimes === 'function') {
      const originalHandle = instance.handleAnimes.bind(instance);
      instance.handleAnimes = async (...args) => {
        const config = loonBudgetConfig();
        const remaining = budgetRemainingMs();
        const cap = remaining === null
          ? config.sourceHandleTimeoutMs
          : Math.min(config.sourceHandleTimeoutMs, Math.max(0, remaining - 500));
        const startedAt = Date.now();
        let timedOut = false;
        // 超时/出错都 resolve 而非 reject：executeSourceHandlers 在 handle
        // reject 时不合并 isolatedAnimes，搜狐等源分集详情一段失败会把
        // 已搜到的结果整源丢掉；这里保留已处理部分照常合并。
        let result;
        try {
          result = await raceDeadline(originalHandle(...args), cap, () => {
            timedOut = true;
            return undefined;
          });
        } catch (error) {
          log('warn', `[${meta.logName}] [loon] handleAnimes 出错，保留已处理部分: ${error?.message || error}`);
          result = undefined;
        }
        recordSourceEvent({
          source: meta.key, stage: 'handleAnimes', ms: Date.now() - startedAt,
          timedOut, capMs: cap,
        });
        if (timedOut) {
          log('warn', `[${meta.logName}] [loon] handleAnimes 超过软截止 ${cap}ms，保留已处理部分`);
        }
        return result;
      };
    }
  }
}
