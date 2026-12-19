import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { Globals } from './danmu_api/configs/globals.js';

const customPolyfillContent = fs.readFileSync('forward/custom-polyfill.js', 'utf8');
const codecUtilPath = path.resolve('danmu_api/utils/codec-util.js');

const MAX_WIDGET_BYTES = 1_000_000;
const WIDGET_AUTHOR = 'danmu_api';
const WIDGET_REQUIRED_VERSION = '0.0.2';

const PROXY_PARAM = { name: 'proxyUrl', title: '代理/反代地址（可选）', type: 'input', value: '' };

export const FWD_WIDGET_SPECS = [
  {
    name: 'tencent',
    id: 'forward.danmu.tencent',
    title: '弹幕 · 腾讯视频',
    description: '腾讯视频独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'tencent', file: 'tencent.js', displayName: '腾讯视频', logName: 'tencent' }],
    adapters: [['dan_any.adapter.tencent-json', '@dan-uni/dan-any/adapters/tencent/json']],
  },
  {
    name: 'iqiyi',
    id: 'forward.danmu.iqiyi',
    title: '弹幕 · 爱奇艺',
    description: '爱奇艺独立弹幕插件（内置 dan-any 纯 JS PB 解析，XML 自动回退）',
    sources: [{ key: 'iqiyi', file: 'iqiyi.js', displayName: '爱奇艺', logName: 'iqiyi' }],
    adapters: [['dan_any.adapter.iqiyi-pb', '@dan-uni/dan-any/adapters/iqiyi/pb']],
    needsBrotli: true,
  },
  {
    name: 'imgo',
    id: 'forward.danmu.imgo',
    title: '弹幕 · 芒果 TV',
    description: '芒果 TV 独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'imgo', file: 'mango.js', displayName: '芒果 TV', logName: 'mango' }],
    adapters: [['dan_any.adapter.mgtv-json', '@dan-uni/dan-any/adapters/mgtv/json']],
  },
  {
    name: 'bilibili',
    id: 'forward.danmu.bilibili',
    title: '弹幕 · 哔哩哔哩',
    description: '哔哩哔哩独立弹幕插件（内置 dan-any 纯 JS PB 解析）',
    sources: [{ key: 'bilibili', file: 'bilibili.js', displayName: '哔哩哔哩', logName: 'bilibili' }],
    adapters: [['dan_any.adapter.bili-pb', '@dan-uni/dan-any/adapters/bili/pb']],
    needsTmdb: true,
    extraParams: [
      { name: 'bilibiliCookie', title: 'B站 Cookie（可选，如 SESSDATA=xxxx）', type: 'input', value: '' },
      PROXY_PARAM,
    ],
  },
  {
    name: 'youku',
    id: 'forward.danmu.youku',
    title: '弹幕 · 优酷',
    description: '优酷独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'youku', file: 'youku.js', displayName: '优酷', logName: 'youku' }],
    adapters: [['dan_any.adapter.youku-json', '@dan-uni/dan-any/adapters/youku/json']],
  },
  {
    name: 'migu',
    id: 'forward.danmu.migu',
    title: '弹幕 · 咪咕视频',
    description: '咪咕视频独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'migu', file: 'migu.js', displayName: '咪咕视频', logName: 'migu' }],
    adapters: [['dan_any.adapter.migu-json', '@dan-uni/dan-any/adapters/migu/json']],
  },
  {
    name: 'sohu',
    id: 'forward.danmu.sohu',
    title: '弹幕 · 搜狐视频',
    description: '搜狐视频独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'sohu', file: 'sohu.js', displayName: '搜狐视频', logName: 'sohu' }],
    adapters: [['dan_any.adapter.sohu-json', '@dan-uni/dan-any/adapters/sohu/json']],
  },
  {
    name: 'leshi',
    id: 'forward.danmu.leshi',
    title: '弹幕 · 乐视视频',
    description: '乐视视频独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'leshi', file: 'leshi.js', displayName: '乐视视频', logName: 'leshi' }],
    adapters: [['dan_any.adapter.leshi-json', '@dan-uni/dan-any/adapters/leshi/json']],
  },
  {
    name: 'xigua',
    id: 'forward.danmu.xigua',
    title: '弹幕 · 西瓜视频',
    description: '西瓜视频独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'xigua', file: 'xigua.js', displayName: '西瓜视频', logName: 'xigua' }],
    adapters: [['dan_any.adapter.xigua-json', '@dan-uni/dan-any/adapters/xigua/json']],
  },
  {
    name: 'renren',
    id: 'forward.danmu.renren',
    title: '弹幕 · 人人视频',
    description: '人人视频独立弹幕插件（内置 dan-any 纯 JS 解析与广告偏移）',
    sources: [{ key: 'renren', file: 'renren.js', displayName: '人人视频', logName: 'renren' }],
    adapters: [['dan_any.adapter.renren-json', '@dan-uni/dan-any/adapters/renren/json']],
  },
  {
    name: 'hanjutv',
    id: 'forward.danmu.hanjutv',
    title: '弹幕 · 韩剧 TV',
    description: '韩剧 TV / 韩小圈独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'hanjutv', file: 'hanjutv.js', displayName: '韩剧 TV', logName: 'hanjutv' }],
    adapters: [['dan_any.adapter.hanjutv-json', '@dan-uni/dan-any/adapters/hanjutv/json']],
  },
  {
    name: 'bahamut',
    id: 'forward.danmu.bahamut',
    title: '弹幕 · 巴哈姆特动画疯',
    description: '巴哈姆特动画疯独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'bahamut', file: 'bahamut.js', displayName: '巴哈姆特动画疯', logName: 'bahamut' }],
    adapters: [['dan_any.adapter.baha-json', '@dan-uni/dan-any/adapters/baha/json']],
    needsTmdb: true,
    extraParams: [
      PROXY_PARAM,
      { name: 'tmdbApiKey', title: 'TMDB API Key（可选，辅助查询日语原名）', type: 'input', value: '' },
    ],
  },
  {
    name: 'maiduidui',
    id: 'forward.danmu.maiduidui',
    title: '弹幕 · 埋堆堆',
    description: '埋堆堆独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'maiduidui', file: 'maiduidui.js', displayName: '埋堆堆', logName: 'maiduidui' }],
    adapters: [['dan_any.adapter.maiduidui-json', '@dan-uni/dan-any/adapters/maiduidui/json']],
  },
  {
    name: 'aiyifan',
    id: 'forward.danmu.aiyifan',
    title: '弹幕 · 爱壹帆',
    description: '爱壹帆独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'aiyifan', file: 'aiyifan.js', displayName: '爱壹帆', logName: 'aiyifan' }],
    adapters: [['dan_any.adapter.aiyifan-json', '@dan-uni/dan-any/adapters/aiyifan/json']],
    extraParams: [PROXY_PARAM],
  },
  {
    name: 'hongguo',
    id: 'forward.danmu.hongguo',
    title: '弹幕 · 红果短剧',
    description: '红果短剧独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'hongguo', file: 'hongguo.js', displayName: '红果短剧', logName: 'hongguo' }],
    adapters: [['dan_any.adapter.hongguo-json', '@dan-uni/dan-any/adapters/hongguo/json']],
    needsBrotli: true,
    extraParams: [
      { name: 'hongguoMergeAllEpisodes', title: '合并全集弹幕（true/false）', type: 'input', value: 'false' },
    ],
  },
  {
    name: 'animeko',
    id: 'forward.danmu.animeko',
    title: '弹幕 · Animeko',
    description: 'Animeko 独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'animeko', file: 'animeko.js', displayName: 'Animeko', logName: 'animeko' }],
    adapters: [['dan_any.adapter.animeko-json', '@dan-uni/dan-any/adapters/animeko/json']],
    extraParams: [PROXY_PARAM],
  },
  {
    name: 'lanerc',
    id: 'forward.danmu.lanerc',
    title: '弹幕 · Lanerc',
    description: 'Lanerc 独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: 'lanerc', file: 'lanerc.js', displayName: 'Lanerc', logName: 'lanerc' }],
    adapters: [['dan_any.adapter.lanerc-json', '@dan-uni/dan-any/adapters/lanerc/json']],
  },
  {
    name: '5dm',
    id: 'forward.danmu.5dm',
    title: '弹幕 · 5dm',
    description: '5dm 独立弹幕插件（内置 dan-any 纯 JS 解析）',
    sources: [{ key: '5dm', file: '5dm.js', displayName: '5dm', logName: '5dm' }],
    adapters: [['dan_any.adapter.5dm-json', '@dan-uni/dan-any/adapters/5dm/json']],
  },
  {
    name: 'dandan',
    id: 'forward.danmu.dandan',
    title: '弹幕 · 弹弹play / 自定义源',
    description: '弹弹play、自定义服务器及第三方服务器弹幕插件（内置 dan-any 纯 JS ddplay 解析）',
    sources: [
      { key: 'dandan', file: 'dandan.js', displayName: '弹弹play', logName: 'dandan' },
      { key: 'custom', file: 'custom.js', displayName: '自定义源', logName: 'custom', customHandle: true },
      { key: 'other', file: 'other.js', displayName: '第三方弹幕服务器', logName: 'other' },
    ],
    adapters: [['dan_any.adapter.ddplay-json', '@dan-uni/dan-any/adapters/ddplay/json']],
    needsBrotli: true,
    needsTmdb: true,
    extraParams: [
      { name: 'dandanplayAccount', title: '弹弹play 账号（可选）', type: 'input', value: '' },
      { name: 'dandanplayPassword', title: '弹弹play 密码（可选）', type: 'input', value: '' },
      { name: 'customSourceApiUrl', title: '自定义弹幕源 API 地址（可选）', type: 'input', value: '' },
      { name: 'otherServer', title: '第三方弹幕服务器（可选）', type: 'input', value: 'https://api.danmu.icu' },
    ],
  },
];

const TEXT_CODEC_SHIM = `
import { stringToUtf8Bytes as __danAnyStrToUtf8, utf8BytesToString as __danAnyUtf8ToStr } from ${JSON.stringify(codecUtilPath)};
class TextEncoder {
  encode(str) { return __danAnyStrToUtf8(String(str ?? '')); }
}
class TextDecoder {
  decode(input) {
    if (!input) return '';
    if (input instanceof Uint8Array) return __danAnyUtf8ToStr(input);
    if (ArrayBuffer.isView(input)) return __danAnyUtf8ToStr(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    if (input instanceof ArrayBuffer) return __danAnyUtf8ToStr(new Uint8Array(input));
    return '';
  }
}
`;

const FORBIDDEN_SHARED_INPUTS = [
  'danmu_api/apis/dandan-api.js',
  'danmu_api/configs/envs.js',
  'danmu_api/configs/globals.js',
  'danmu_api/utils/cache-util.js',
  'danmu_api/utils/merge-util.js',
  'danmu_api/utils/pipeline-trace.js',
  'danmu_api/utils/redis-util.js',
  'danmu_api/utils/ai-util.js',
  'danmu_api/utils/favorite-util.js',
  'danmu_api/utils/http-util.js',
  'danmu_api/sources/registry.js',
  'forward/forward-widget.js',
];

function buildSplitSourcesCode(spec) {
  const imports = spec.sources
    .map((s, i) => `import Source${i} from ${JSON.stringify(path.resolve(`danmu_api/sources/${s.file}`))};`)
    .join('\n');
  const entries = spec.sources
    .map((s, i) => `{ key: ${JSON.stringify(s.key)}, logName: ${JSON.stringify(s.logName || s.key)}, displayName: ${JSON.stringify(s.displayName)}, customHandle: ${Boolean(s.customHandle)}, create: () => new Source${i}() }`)
    .join(',\n  ');
  return `${imports}\nexport const SPLIT_SOURCES = [\n  ${entries}\n];\n`;
}

function buildStaticAdaptersCode(spec) {
  const imports = spec.adapters
    .map(([, pkgPath], i) => `import { component as adapter${i} } from ${JSON.stringify(pkgPath)};`)
    .join('\n');
  const entries = spec.adapters
    .map(([id], i) => `  ${JSON.stringify(id)}: adapter${i},`)
    .join('\n');
  return `${imports}\nexport const STATIC_ADAPTERS = {\n${entries}\n};\n`;
}

function createSplitPlugin(spec) {
  const httpPath = path.resolve('danmu_api/utils/http-util.js');
  const danAnyPath = path.resolve('danmu_api/utils/dan-any.js');
  const globalsPath = path.resolve('danmu_api/configs/globals.js');
  const cacheUtilPath = path.resolve('danmu_api/utils/cache-util.js');
  const pipelineTracePath = path.resolve('danmu_api/utils/pipeline-trace.js');
  const bangumiPath = path.resolve('danmu_api/utils/bangumi-data-util.js');
  const tmdbUtilPath = path.resolve('danmu_api/utils/tmdb-util.js');

  return {
    name: `forward-fwd-split-${spec.name}`,
    setup(build) {
      build.onResolve({ filter: /^virtual:(?:split-sources|forward-static-adapters)$/ }, args => ({
        path: args.path,
        namespace: 'forward-split-virtual',
      }));
      build.onResolve({ filter: /^@bufbuild\/protobuf(\/.*)?$/ }, () => ({
        path: 'protobuf-noop',
        namespace: 'forward-split-stubs',
      }));
      build.onResolve({ filter: /^node:async_hooks$/ }, () => ({
        path: 'async-hooks',
        namespace: 'forward-split-stubs',
      }));
      build.onResolve({ filter: /^brotli\/decompress\.js$/ }, () => (
        spec.needsBrotli ? null : { path: 'brotli-noop', namespace: 'forward-split-stubs' }
      ));
      build.onResolve({ filter: /^\.\/dictionary-data$/ }, args => {
        if (/[\\/]node_modules[\\/]brotli[\\/]dec[\\/]dictionary\.js$/.test(args.importer)) {
          return { path: path.resolve('node_modules/brotli/dec/dictionary-browser.js') };
        }
      });
      build.onResolve({ filter: /\.js$/ }, args => {
        const resolved = path.resolve(args.resolveDir, args.path);
        if (resolved === httpPath) return { path: path.resolve('forward/http-util.js') };
        if (resolved === danAnyPath) return { path: path.resolve('forward/dan-any-static.js') };
        if (resolved === globalsPath) return { path: path.resolve('forward/split-globals.js') };
        if (resolved === cacheUtilPath) return { path: path.resolve('forward/split-cache.js') };
        if (resolved === pipelineTracePath) return { path: 'pipeline-trace-stub', namespace: 'forward-split-stubs' };
        if (resolved === bangumiPath) return { path: 'bangumi-stub', namespace: 'forward-split-stubs' };
        if (!spec.needsTmdb && resolved === tmdbUtilPath) return { path: 'tmdb-stub', namespace: 'forward-split-stubs' };
      });

      build.onLoad({ filter: /[\\/]node_modules[\\/]@dan-uni[\\/]dan-any[\\/]dist[\\/]exports[\\/]adapters[\\/].+\.js$/ }, args => ({
        loader: 'js',
        resolveDir: path.dirname(args.path),
        contents: `${TEXT_CODEC_SHIM}\n${fs.readFileSync(args.path, 'utf8')}`,
      }));

      build.onLoad({ filter: /.*/, namespace: 'forward-split-virtual' }, args => {
        if (args.path === 'virtual:split-sources') {
          return { loader: 'js', resolveDir: process.cwd(), contents: buildSplitSourcesCode(spec) };
        }
        return { loader: 'js', resolveDir: process.cwd(), contents: buildStaticAdaptersCode(spec) };
      });

      build.onLoad({ filter: /.*/, namespace: 'forward-split-stubs' }, args => {
        switch (args.path) {
          case 'async-hooks':
            return {
              loader: 'js',
              contents: `export class AsyncLocalStorage { getStore() { return this.store; } run(store, callback, ...args) { const prev = this.store; this.store = store; try { return callback(...args); } finally { this.store = prev; } } }`,
            };
          case 'pipeline-trace-stub':
            return {
              loader: 'js',
              contents: `export function recordConfigEffect() {} export function recordTitleDecision() {} export function recordConfigAccess() {} export function describeConfigValue(_k, v) { return v; }`,
            };
          case 'bangumi-stub':
            return { loader: 'js', contents: `export async function searchBangumiData() { return []; } export function getBangumiDataGeneration() { return 0; }` };
          case 'tmdb-stub':
            return { loader: 'js', contents: `export async function getTmdbJaOriginalTitle() { return null; } export function smartTitleReplace(t) { return t; }` };
          case 'brotli-noop':
            return { loader: 'js', contents: `export default function() { return new Uint8Array(0); }` };
          default:
            return { loader: 'js', contents: `export function create() {} export function toBinary() { return new Uint8Array(0); } export function fromBinary() { return {}; } export function createRegistry() {} export function fileDesc() {} export function messageDesc() {} export function enumDesc() {}` };
        }
      });
    },
  };
}

export async function buildFwdSplitWidgets(options = {}) {
  const outDir = path.resolve(options.outDir || 'dist/fwd');
  const widgetsDir = path.join(outDir, 'widgets');
  const baseUrl = String(options.baseUrl ?? process.env.FWD_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : null;
  const specs = only ? FWD_WIDGET_SPECS.filter(s => only.has(s.name)) : FWD_WIDGET_SPECS;

  fs.mkdirSync(widgetsDir, { recursive: true });
  const manifestWidgets = [];
  const results = [];

  for (const spec of specs) {
    const outFile = path.join(widgetsDir, `${spec.name}.js`);
    const result = await esbuild.build({
      entryPoints: ['forward/split-widget-entry.js'],
      bundle: true,
      write: false,
      metafile: true,
      minifySyntax: true,
      charset: 'utf8',
      sourcemap: false,
      platform: 'neutral',
      target: 'es2020',
      outfile: outFile,
      format: 'iife',
      plugins: [createSplitPlugin(spec)],
      define: {
        widgetVersion: JSON.stringify(Globals.VERSION),
        __FORWARD_SPLIT_ID__: JSON.stringify(spec.id),
        __FORWARD_SPLIT_TITLE__: JSON.stringify(spec.title),
        __FORWARD_SPLIT_DESCRIPTION__: JSON.stringify(spec.description),
        __FORWARD_SPLIT_EXTRA_PARAMS__: JSON.stringify(spec.extraParams || []),
        'globalThis.__FORWARD_WIDGET__': 'true',
        'globalThis.__FORWARD_WIDGET_DEBUG__': 'false',
      },
      banner: { js: customPolyfillContent },
      logLevel: 'silent',
    });

    const inputFiles = Object.keys(result.metafile.inputs);
    const leakedShared = FORBIDDEN_SHARED_INPUTS.filter(f => inputFiles.includes(f));
    if (leakedShared.length) {
      throw new Error(`[${spec.name}] Leaked untrimmed project modules: ${leakedShared.join(', ')}`);
    }
    if (spec.name !== 'dandan') {
      const allowedSources = new Set(['danmu_api/sources/base.js', ...spec.sources.map(s => `danmu_api/sources/${s.file}`)]);
      const leakedSources = inputFiles.filter(f => f.startsWith('danmu_api/sources/') && !allowedSources.has(f));
      if (leakedSources.length) {
        throw new Error(`[${spec.name}] Leaked unrelated source files: ${leakedSources.join(', ')}`);
      }
    }

    const externalImports = Object.values(result.metafile.outputs).flatMap(o => o.imports.filter(e => e.external));
    if (externalImports.length) {
      throw new Error(`[${spec.name}] Unexpected external imports: ${JSON.stringify(externalImports)}`);
    }

    const transformed = await esbuild.transform(result.outputFiles[0].text, {
      minify: true,
      keepNames: true,
      charset: 'utf8',
      target: 'es2020',
      legalComments: 'eof',
    });
    const code = transformed.code;
    const bytes = Buffer.byteLength(code);
    if (bytes > MAX_WIDGET_BYTES) {
      throw new Error(`[${spec.name}] Split widget exceeds ${MAX_WIDGET_BYTES} bytes: ${bytes}`);
    }
    if (/\b(?:eval\s*\(|new\s+Function\s*\(|import\s*\()|^import\s|^export\s/m.test(code)) {
      throw new Error(`[${spec.name}] Split widget contains forbidden dynamic eval/import syntax`);
    }

    fs.writeFileSync(outFile, code);
    const widgetUrl = baseUrl ? `${baseUrl}/widgets/${spec.name}.js` : `./widgets/${spec.name}.js`;
    manifestWidgets.push({
      id: spec.id,
      title: spec.title,
      description: spec.description,
      requiredVersion: WIDGET_REQUIRED_VERSION,
      version: Globals.VERSION,
      author: WIDGET_AUTHOR,
      url: widgetUrl,
    });
    results.push({ name: spec.name, id: spec.id, file: outFile, bytes, inputs: inputFiles });
  }

  const manifest = {
    title: 'Danmu API 弹幕分包 (dan-any 纯 JS)',
    description: '按平台裁切拆分的纯 JS 独立弹幕插件集，仅含对应源与 dan-any 适配器，零 eval / 零 WASM / 离线自包含',
    icon: baseUrl ? `${baseUrl}/icon.png` : './icon.png',
    widgets: manifestWidgets,
  };
  const manifestPath = path.join(outDir, 'danmu-api.fwd');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifestPath, manifest, results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  let baseUrl;
  let outDir;
  let only;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--base-url' && args[i + 1]) baseUrl = args[++i];
    else if (args[i] === '--out-dir' && args[i + 1]) outDir = args[++i];
    else if (args[i] === '--only' && args[i + 1]) only = args[++i].split(',').map(s => s.trim()).filter(Boolean);
  }
  try {
    const { manifestPath, results } = await buildFwdSplitWidgets({ baseUrl, outDir, only });
    for (const item of results) {
      console.log(`  ${item.name.padEnd(10)} -> ${(item.bytes / 1024).toFixed(1).padStart(6)} KiB (${item.bytes} bytes) [${item.id}]`);
    }
    console.log(`Generated ${results.length} trimmed pure-JS widgets and manifest: ${manifestPath}`);
  } catch (error) {
    console.error('FWD split build failed:', error);
    process.exitCode = 1;
  } finally {
    await esbuild.stop();
  }
}
