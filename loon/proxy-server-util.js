// Loon 版 proxy-server-util：构建时替换 danmu_api/utils/proxy-server-util.js。
// Loon 本身即代理，无 5321 正向代理服务；仅 server.js 引用，worker 路由不达。
export function createProxyServer() {
  throw new Error('Loon 插件不支持正向代理服务（出口由 Loon 规则/节点决定）');
}
