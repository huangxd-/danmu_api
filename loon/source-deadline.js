// Loon 单源软截止：给注册表里每个源实例的 search/handleAnimes 包一层
// Promise.race 截止。服务端 search 是逐源 pipeline + Promise.allSettled
// 等全部源，慢源重试链（单请求 10s × 多段串行）在 Loon 60s 脚本上限内
// 会拖死整请求；这里超时即放弃等待（底层 $httpClient 请求无法真取消，
// 仍会在后台跑完，但结果丢弃），快源结果照常交卷，与 danmu-lite 的
// 搜索软截止同一取舍：可能漏慢源同名结果，冷搜条数略少。
//
// 只在 Loon 构建里由 runtime-entry 调用，服务端/Forward 不受影响。
import { getAllSourceMetas } from '../danmu_api/sources/registry.js';
import { log } from '../danmu_api/utils/log-util.js';
import { loonBudgetConfig, budgetRemainingMs, recordSourceEvent } from './budget.js';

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

export function installSourceDeadlines() {
  if (installed) return;
  installed = true;

  for (const meta of getAllSourceMetas()) {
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
