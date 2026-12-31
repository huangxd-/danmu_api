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

    function stopWorker(error, fallback = false) {
        worker.terminate();
        worker = fallback ? null : undefined;
        for (const settle of pending.values()) settle(error);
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
        target.onerror = () => {
            if (worker === target) stopWorker(new Error('弹幕统计组件加载失败'), true);
        };
        return target;
    }

    window.danAnyStatsRuntime = {
        warmUpDanAnyWeb() {
            const target = getWorker();
            if (!target) return warmUpDanAnyWeb();
            target.postMessage({ warmUp: true });
        },
        computeDanAnyStats(bytes, options, signal) {
            if (signal?.aborted) return Promise.reject(signal.reason);
            const target = getWorker();
            if (!target) return computeDanAnyStats(bytes, options);
            return new Promise((resolve, reject) => {
                const id = ++nextId;
                const abort = () => stopWorker(signal.reason ?? new DOMException('统计已取消', 'AbortError'));
                const settle = (error, result) => {
                    pending.delete(id);
                    signal?.removeEventListener('abort', abort);
                    if (error) reject(error);
                    else resolve(result);
                };
                pending.set(id, settle);
                signal?.addEventListener('abort', abort, { once: true });
                try {
                    target.postMessage({ id, bytes, options }, [bytes.buffer]);
                } catch (error) {
                    settle(error);
                }
            });
        },
    };
}
