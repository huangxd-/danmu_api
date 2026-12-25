// Loon 请求预算与 HTTP 诊断环形日志。
//
// 背景：服务端 search 是逐源 pipeline 后 Promise.allSettled 等全部源，
// 慢源/重试在长驻进程里只是慢，在 Loon 60s 脚本上限内会整请求超时。
// 这里给 search/match 类请求设总预算：source-deadline 按预算给单源
// search/handleAnimes 设截止，http-util 把单次请求 timeout 压到剩余预算，
// 预算耗尽后新请求快速失败而不是继续排队。配置项见 envs.js 的 LOON_*。
import { globals } from '../danmu_api/configs/globals.js';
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
