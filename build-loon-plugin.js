// Loon 插件生成脚本：esbuild 直接打包原 danmu_api 代码（与 Forward 同路线）。
//
// 用法：
//   node build-loon-plugin.js [--debug] [--no-ui] [--script-url <url>]
//
// 产物：
//   dist/danmu-loon.js       脚本本体（--debug 时为 danmu-loon.debug.js）
//   dist/danmu-loon.plugin   插件壳子，脚本引用默认本地文件名，
//                            --script-url 指定托管地址（Gist raw / 仓库 raw 等）
//   dist/danmu-loon.js.meta.json  esbuild metafile
//
// 裁剪清单（Loon 脚本环境无文件系统/长驻进程）：
//   Redis/Upstash/本地 Redis/多实例共享、部署运维、Bangumi-Data 数据集、
//   dan-any Full(WASM) 与二进制导出格式、实时日志推送、代理服务、
//   SSRF DNS 解析与 IP 固定、服务端限流/IP 黑名单。
// 其余功能尽量保留；小桩/薄替换合在 loon/stubs.js 与 loon/redis-util.js，
// 同一文件可被多条原路径映射（导出面为并集），改一处即全生效。
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { Globals } from './danmu_api/configs/globals.js';

const argv = process.argv.slice(2);
const debugBuild = argv.includes('--debug');
const noUi = argv.includes('--no-ui');
const scriptUrlIndex = argv.indexOf('--script-url');
const scriptUrl = scriptUrlIndex >= 0 ? argv[scriptUrlIndex + 1] : '';
if (scriptUrlIndex >= 0 && !scriptUrl) {
  console.error('--script-url 需要一个 URL 参数');
  process.exit(1);
}

const outputFile = debugBuild ? 'dist/danmu-loon.debug.js' : 'dist/danmu-loon.js';
const polyfillContent = fs.readFileSync('loon/polyfill.js', 'utf8');
const liteProcessContent = fs.readFileSync('forward/dan-any-process-fwd.js', 'utf8');

// 构建期模块替换：key 为仓库相对路径，value 为文件路径或内联源码
const replacements = {
  'danmu_api/utils/http-util.js': 'loon/http-util.js',
  'danmu_api/utils/redis-util.js': 'loon/redis-util.js',
  'danmu_api/utils/local-redis-util.js': 'loon/redis-util.js',
  'danmu_api/utils/comment-cache-store.js': 'loon/comment-cache-store.js',
  'danmu_api/utils/local-danmu-store.js': 'loon/local-danmu-store.js',
  'danmu_api/utils/bangumi-data-util.js': 'loon/stubs.js',
  'danmu_api/utils/dan-any.js': 'loon/dan-any.js',
  'danmu_api/utils/device-identity-util.js': 'loon/stubs.js',
  'danmu_api/configs/handlers/handler-factory.js': 'loon/stubs.js',
  // Forward 的 lite process 注入到原路径后，其 ./dan-any-lite-mapping.js 相对引用成立
  'danmu_api/utils/dan-any-process.js': { contents: liteProcessContent },
  // 动漫共和国/囧次元依赖 node:crypto 的 AES/HMAC/Ed25519 同步实现，Loon 宿主无对应能力，与 Forward 一致置空
  'danmu_api/sources/dongmanguo.js': { contents: `
    export default class DongmanguoSource {
      async search() { return []; }
      async handleAnimes() { return []; }
      async getEpisodes() { return []; }
      async getComments() { return []; }
      async getSegmentComments() { return []; }
    }
  ` },
  'danmu_api/sources/jcy.js': { contents: `export { default } from './dongmanguo.js';` },
};
if (noUi) {
  replacements['danmu_api/ui/template.js'] = {
    contents: `export const HTML_TEMPLATE = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>danmu_api (Loon)</title></head><body><h1>管理 UI 未包含在此构建中</h1><p>本插件以 --no-ui 构建，API 接口不受影响。如需管理界面，请使用带 UI 的构建重新生成插件。</p></body></html>';`,
  };
}

const nodeShims = {
  'node:async_hooks': 'loon/stubs.js',
  'node:crypto': 'loon/stubs.js',
};

// 替换按解析后的绝对路径匹配：无扩展名 import、./ 与 ../ 等不同写法、
// 以仓库根为基准的 alias 写法都归一到同一绝对路径，不会静默漏替换。
// 构建前校验替换表两端文件都存在，构建后校验每条替换都确实命中过，
// 未命中直接构建失败（多半是上游改了 import 路径、替换表过期）。
const replacementByAbsPath = new Map(
  Object.entries(replacements).map(([key, value]) => [path.resolve(key), { key, value }]));
const replacementHits = new Set();
for (const [key, value] of Object.entries(replacements)) {
  if (!fs.existsSync(path.resolve(key))) {
    console.error(`Loon 构建替换表过期：被替换文件不存在 ${key}`);
    process.exit(1);
  }
  if (typeof value === 'string' && !fs.existsSync(path.resolve(value))) {
    console.error(`Loon 构建替换表错误：替换目标不存在 ${value}（key: ${key}）`);
    process.exit(1);
  }
}
for (const [specifier, shim] of Object.entries(nodeShims)) {
  if (!fs.existsSync(path.resolve(shim))) {
    console.error(`Loon 构建替换表错误：Node shim 不存在 ${shim}（${specifier}）`);
    process.exit(1);
  }
}

function replacementPlugin() {
  return {
    name: 'loon-replacements',
    setup(build) {
      build.onResolve({ filter: /^node:/ }, args => {
        const shim = nodeShims[args.path];
        if (shim) return { path: path.resolve(shim) };
        return { errors: [{ text: `Loon 构建不支持 Node 内置模块: ${args.path}（importer: ${args.importer}）` }] };
      });
      build.onResolve({ filter: /.*/ }, args => {
        if (!args.importer || args.kind === 'entry-point') return null;
        const specifier = args.path.split('?')[0];
        const base = specifier.startsWith('.') || path.isAbsolute(specifier)
          ? path.resolve(path.dirname(args.importer), specifier)
          : path.resolve(specifier);
        const candidates = [base, `${base}.js`, `${base}.mjs`, path.join(base, 'index.js')];
        for (const candidate of candidates) {
          const hit = replacementByAbsPath.get(candidate);
          if (!hit) continue;
          replacementHits.add(hit.key);
          if (typeof hit.value === 'string') return { path: path.resolve(hit.value) };
          return { path: candidate, namespace: 'loon-inline' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'loon-inline' }, args => ({
        contents: replacementByAbsPath.get(args.path).value.contents,
        loader: 'js',
        resolveDir: path.dirname(args.path),
      }));
    },
  };
}

const bannerPolyfill = debugBuild
  ? polyfillContent
  : (await esbuild.transform(polyfillContent, { minify: true, loader: 'js' })).code;

const result = await esbuild.build({
  entryPoints: ['loon/runtime-entry.js'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  charset: 'utf8',
  minify: !debugBuild,
  sourcemap: false,
  metafile: true,
  outfile: outputFile,
  banner: { js: bannerPolyfill },
  // __FORWARD_WIDGET__ 是原代码里既有的「脚本运行时、无文件系统」标记
  // （cache-util/remote-table-util/http-shared-ssrf 等据此跳过 fs 动态 import），
  // Loon 同属此类运行时，故一并置 true；__LOON_PLUGIN__ 供将来区分。
  define: {
    'globalThis.__LOON_PLUGIN__': 'true',
    'globalThis.__FORWARD_WIDGET__': 'true',
  },
  plugins: [replacementPlugin()],
  logLevel: 'info',
});

const missedReplacements = Object.keys(replacements).filter(key => !replacementHits.has(key));
if (missedReplacements.length) {
  console.error(`Loon 构建替换未命中（上游 import 路径可能已变，替换表需更新）:\n${missedReplacements.join('\n')}`);
  process.exit(1);
}

const inputs = Object.keys(result.metafile.inputs);
// dan-any 只允许 lite/catalog 入口及其内部 chunk（与 Forward 同一白名单，
// 另加 catalog 与 ready chunk）；Full/WASM 入口混入即失败
const allowedLiteEntry = /\/dist\/(?:lite\.js|exports\/lite\/|exports\/adapters\/catalog\/|api-[^/]+\.js|lite-[^/]+\.js|script-convert-[^/]+\.js|watermark-[^/]+\.js|runtime-[^/]+\.js|ready-[^/]+\.js)/;
const forbidden = inputs.filter(input =>
  input === 'danmu_api/utils/http-util.js'
  || input === 'danmu_api/utils/local-redis-util.js'
  || input === 'danmu_api/utils/bangumi-data-util.js'
  || input === 'danmu_api/utils/proxy-server-util.js'
  || (input.startsWith('danmu_api/configs/handlers/') && input !== 'danmu_api/configs/handlers/base-handler.js')
  || /node_modules\/(?:pako|redis|@redis|@upstash|undici|node-fetch|@ani-uni\/dan-any|@bufbuild\/protobuf)\//.test(input)
  || (/@dan-uni\/dan-any\//.test(input) && !allowedLiteEntry.test(input)));
const externalImports = Object.values(result.metafile.outputs)
  .flatMap(output => output.imports.filter(entry => entry.external));
if (externalImports.length) {
  console.error(`Loon 构建存在外部 import:\n${JSON.stringify(externalImports, null, 2)}`);
  process.exit(1);
}
if (forbidden.length) {
  console.error(`Loon 构建混入了禁用输入:\n${forbidden.join('\n')}`);
  process.exit(1);
}

const bundleText = fs.readFileSync(outputFile, 'utf8');
const residualNodeImports = bundleText.match(/(?:from\s*|import\s*\(|require\s*\()\s*["']node:[^"']*["']/g);
if (residualNodeImports) {
  console.error(`Loon 构建残留 node: import:\n${[...new Set(residualNodeImports)].join('\n')}`);
  process.exit(1);
}

fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync(`${outputFile}.meta.json`, JSON.stringify(result.metafile, null, 2));

const scriptRef = scriptUrl || 'danmu-loon.js';
const plugin = `#!name=danmu_api
#!desc=danmu_api v${Globals.VERSION} 原代码打包的 Loon 版弹幕 API（弹弹play+fongmi）：假域名 danmu.loon 由脚本拦截生成响应，无需自建服务器。①参数：token 强烈建议改掉默认值；adminToken 填了才能进管理 UI 改配置；sources 留空=Docker 默认 4 源 douban,360,renren,hanjutv，多开逗号分隔如 bilibili,tencent,iqiyi,youku。②Loon 前置：开启 MITM（hostname 含 danmu.loon）与脚本开关；其他设备使用还需开网络共享及共享里的 MITM 选项。③本机播放器 API 地址 http://danmu.loon/<token>（http 非 https）；管理 UI http://danmu.loon/<adminToken>。④其他设备：HTTP 代理指向 iPhone 局域网或 Tailscale IP:7222 后访问同一地址，建议 PAC 只把 danmu.loon 导向手机、其余直连。⑤收藏每 6 小时 cron 自动刷新。限制：手机需在线且 Loon 运行；maiduidui/dandan 部分网络下上游无结果；dan-any 二进制弹幕格式不支持；Redis/多实例/部署运维已裁剪。
#!author=huangxd-
#!homepage=https://github.com/huangxd-/danmu_api
#!loon_version=3.5.1(983)
#!tag=弹幕,工具
#!version=${Globals.VERSION}

[Argument]
token = input,"87654321",tag=Token,desc=API 路径 token，强烈建议改掉默认值
adminToken = input,"",tag=管理员 Token,desc=管理 UI/配置写入所需，留空则管理功能不可用
sources = input,"",tag=启用源,desc=留空=Docker默认4源(douban,360,renren,hanjutv);想多开逗号分隔如 bilibili,tencent,iqiyi

[Script]
request if \${url} ~= /^http:\\/\\/danmu\\.loon\\// then script("${scriptRef}", {\${token}, \${adminToken}, \${sources}}) with tag="danmu_api", timeout=60, requires_body=true
cron "0 */6 * * *" then script("${scriptRef}", {\${token}, \${adminToken}, \${sources}}) with tag="danmu_api收藏刷新", timeout=120

[Mitm]
hostname = danmu.loon
`;
fs.writeFileSync('dist/danmu-loon.plugin', plugin);

const size = fs.statSync(outputFile).size;
console.log(`Loon 构建完成: ${outputFile} (${size} bytes, ${(size / 1024 / 1024).toFixed(2)} MB)${noUi ? ' [no-ui]' : ''}${debugBuild ? ' [debug]' : ''}`);
console.log('插件壳子: dist/danmu-loon.plugin');
if (size > 2 * 1024 * 1024) {
  console.warn('警告: 脚本超过 2MB，真机解析耗时与内存需实测；可考虑 --no-ui 构建');
}
