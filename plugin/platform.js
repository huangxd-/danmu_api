// 插件平台配置：Loon 与 Shadowrocket 共用同一套适配层（plugin/），
// 平台差异只收敛在这里，由构建期 esbuild define 注入 __PLUGIN_PLATFORM__
// 与 __PLUGIN_BUILD__（build-plugin.js --target loon|shadowrocket）。
// 未注入时默认 loon，保持旧构建/直接引用时的行为不变。
export const PLATFORM = globalThis.__PLUGIN_PLATFORM__ === 'shadowrocket' ? 'shadowrocket' : 'loon';
export const IS_SHADOWROCKET = PLATFORM === 'shadowrocket';
export const PLATFORM_NAME = IS_SHADOWROCKET ? 'Shadowrocket' : 'Loon';
// 假域名：脚本拦截生成响应，无证书、只能用 http
export const FAKE_HOST = `danmu.${PLATFORM}`;
// $persistentStore 键前缀：Loon 保持历史值 danmu-loon:，老用户数据不丢
export const STORAGE_PREFIX = `danmu-${PLATFORM}:`;
export const BUILD_MARKER = typeof globalThis.__PLUGIN_BUILD__ === 'string'
  ? globalThis.__PLUGIN_BUILD__ : 'dev';
export const LOG_PREFIX = `[danmu-${PLATFORM}]`;
