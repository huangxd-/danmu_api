import { computeDanAnyStats, warmUpDanAnyWeb } from './stats-client.js';

if (typeof document === 'undefined') {
    self.onmessage = async ({ data }) => {
        if (data.warmUp) {
            void warmUpDanAnyWeb();
            return;
        }
        try {
            const result = await computeDanAnyStats(data.bytes, data.options);
            self.postMessage({ id: data.id, result });
        } catch (error) {
            self.postMessage({ id: data.id, error: error.message });
        }
    };
} else {
    const scriptUrl = document.currentScript.src;
    const pending = new Map();
    let worker;
    let nextId = 0;

    function abortReason(signal) {
        return signal?.reason ?? new DOMException('统计已取消', 'AbortError');
    }

    async function computeOnMain(bytes, options, signal) {
        if (signal?.aborted) throw abortReason(signal);
        const result = await computeDanAnyStats(bytes, options);
        if (signal?.aborted) throw abortReason(signal);
        return result;
    }

    function stopWorker(error, fallback = false) {
        worker?.terminate();
        worker = fallback ? null : undefined;
        for (const settle of pending.values()) settle(error, undefined, fallback);
    }

    function getWorker() {
        if (worker !== undefined) return worker;
        try {
            worker = new Worker(scriptUrl);
        } catch {
            worker = null;
            return worker;
        }
        const target = worker;
        target.onmessage = ({ data }) => {
            if (worker === target) pending.get(data.id)?.(data.error ? new Error(data.error) : null, data.result);
        };
        target.onerror = event => {
            event?.preventDefault?.();
            if (worker === target) stopWorker(new Error('弹幕统计组件加载失败'), true);
        };
        return target;
    }

    window.danAnyStatsRuntime = {
        warmUpDanAnyWeb() {
            const target = getWorker();
            if (!target) return warmUpDanAnyWeb();
            try {
                target.postMessage({ warmUp: true });
            } catch (error) {
                stopWorker(error, true);
                return warmUpDanAnyWeb();
            }
        },
        computeDanAnyStats(bytes, options, signal) {
            if (signal?.aborted) return Promise.reject(abortReason(signal));
            const target = getWorker();
            if (!target) return computeOnMain(bytes, options, signal);
            return new Promise((resolve, reject) => {
                const id = ++nextId;
                const abort = () => stopWorker(abortReason(signal));
                const settle = (error, result, fallback = false) => {
                    pending.delete(id);
                    signal?.removeEventListener('abort', abort);
                    if (fallback) {
                        computeOnMain(bytes, options, signal).then(resolve, reject);
                    } else if (error) reject(error);
                    else resolve(result);
                };
                pending.set(id, settle);
                signal?.addEventListener('abort', abort, { once: true });
                // Transfer a copy: the original is needed for an immediate main-thread fallback.
                const transferred = bytes.slice();
                try {
                    target.postMessage({ id, bytes: transferred, options }, [transferred.buffer]);
                } catch (error) {
                    stopWorker(error, true);
                }
            });
        },
    };
}
