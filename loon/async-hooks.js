// AsyncLocalStorage 垫片：Loon 单次脚本调用只处理一个请求，
// 单槽存储 + Promise settle 后恢复足够；并发多源搜索时 sourceLogContext
// 可能互相覆盖，影响仅限日志前缀/失败归因，httpCacheContext 在搜索外层
// 统一设置不受影响。构建时替换 node:async_hooks。
export class AsyncLocalStorage {
  constructor() {
    this._store = undefined;
  }

  run(store, callback, ...args) {
    const previous = this._store;
    this._store = store;
    try {
      const result = callback(...args);
      if (result && typeof result.then === 'function') {
        const restore = () => { if (this._store === store) this._store = previous; };
        return result.then(
          value => { restore(); return value; },
          error => { restore(); throw error; },
        );
      }
      this._store = previous;
      return result;
    } catch (error) {
      this._store = previous;
      throw error;
    }
  }

  getStore() {
    return this._store;
  }

  enterWith(store) {
    this._store = store;
  }

  disable() {
    this._store = undefined;
  }
}

export default { AsyncLocalStorage };
