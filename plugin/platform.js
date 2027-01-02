// 插件平台配置：Loon / Shadowrocket / Quantumult X 共用同一套适配层（plugin/），
// 平台差异只收敛在这里，由构建期 esbuild define 注入 __PLUGIN_PLATFORM__
// 与 __PLUGIN_BUILD__（build-plugin.js --target loon|shadowrocket|quantumultx）。
// 未注入时默认 loon，保持旧构建/直接引用时的行为不变。
const PLATFORM_SHORT = { loon: 'loon', shadowrocket: 'shadowrocket', quantumultx: 'qx' };
export const PLATFORM = PLATFORM_SHORT[globalThis.__PLUGIN_PLATFORM__]
  ? globalThis.__PLUGIN_PLATFORM__ : 'loon';
export const IS_SHADOWROCKET = PLATFORM === 'shadowrocket';
export const IS_QUANTUMULTX = PLATFORM === 'quantumultx';
export const PLATFORM_NAME = IS_QUANTUMULTX ? 'Quantumult X'
  : IS_SHADOWROCKET ? 'Shadowrocket' : 'Loon';
// 假域名：脚本拦截生成响应，无证书、只能用 http（QX 用短名 danmu.qx）
export const FAKE_HOST = `danmu.${PLATFORM_SHORT[PLATFORM]}`;
// 存储键前缀：Loon 保持历史值 danmu-loon:，老用户数据不丢；QX 为 danmu-qx:
export const STORAGE_PREFIX = `danmu-${PLATFORM_SHORT[PLATFORM]}:`;
export const BUILD_MARKER = typeof globalThis.__PLUGIN_BUILD__ === 'string'
  ? globalThis.__PLUGIN_BUILD__ : 'dev';
export const LOG_PREFIX = `[danmu-${PLATFORM_SHORT[PLATFORM]}]`;
