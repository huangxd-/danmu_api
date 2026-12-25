// Loon 版 handler-factory：构建时替换 danmu_api/configs/handlers/handler-factory.js。
// env 与 Bilibili Cookie 保存落 $persistentStore 的 overrides 对象，
// 经 globals.env + globals.reInit() 即时生效（与云 handler 同一契约）。
// deploy：Loon 无部署概念，配置即时生效——明确报错说明，不假装触发了部署；
// system-api 会把错误信息透传给 UI。
import BaseHandler from '../danmu_api/configs/handlers/base-handler.js';
import { readJson, writeJson, hasPersistentStore, STORAGE_KEYS } from './storage.js';

export class LoonHandler extends BaseHandler {
  async setEnv(key, value) {
    const overrides = readJson(STORAGE_KEYS.envOverrides, {});
    overrides[key] = String(value);
    if (!writeJson(STORAGE_KEYS.envOverrides, overrides)) return undefined;
    return this.updateLocalEnv(key, String(value));
  }

  async addEnv(key, value) {
    return this.setEnv(key, value);
  }

  async delEnv(key) {
    const overrides = readJson(STORAGE_KEYS.envOverrides, {});
    delete overrides[key];
    if (!writeJson(STORAGE_KEYS.envOverrides, overrides)) return undefined;
    // 删除只删 UI 覆盖层，回落到插件参数/默认值（runtime-entry 合并顺序保证）
    return this.delLocalEnv(key);
  }

  async checkParams() {
    return hasPersistentStore();
  }

  async deploy() {
    throw new Error('Loon 插件无需部署：配置修改已即时生效并持久化到本机');
  }
}

export class HandlerFactory {
  static async getHandler() {
    return new LoonHandler();
  }

  static getSupportedPlatforms() {
    return ['loon'];
  }
}
