import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { Globals } from './danmu_api/configs/globals.js';

const debugBuild = process.argv.includes('--debug');
const singleStdlib = process.argv.includes('--single-stdlib');
const outputFile = debugBuild ? 'dist/logvar-danmu.debug.js' : 'dist/logvar-danmu.js';
const customPolyfillContent = fs.readFileSync('forward/custom-polyfill.js', 'utf8');
const liteProcessForwardContent = fs.readFileSync('forward/dan-any-process-fwd.js', 'utf8');

const optionalModules = {
  'danmu_api/utils/dan-any-process.js': liteProcessForwardContent,
  'danmu_api/utils/dan-any.js': `
    export const danAnyFormats = [];
    export const danAnyFormatCatalog = [];
    export function getDanAnyBackend() { return null; }
    export function selectDanAnyBackend() { return 'js'; }
    export function configureDanAny() {}
    export function getHostResourceProfile() { return { tier: 'constrained', memoryLimitMB: 128, cpuCount: 1, runtime: 'forward' }; }
    export function resolveEffectiveDanAnyMode() { return 'lite'; }
    export function shouldAllowBackgroundFullUpgrade() { return false; }
    export function canFitDanAnyFullTask() { return false; }
    export function isMemoryUnderPressure() { return false; }
    export function getActiveDanAnyMode() { return null; }
    export function getDanAnyDualTrackSession() { return null; }
    export async function captureDanAnyDirectCalls(fn) { return { result: await fn(), directCalls: [] }; }
    export function withDanAnyDirectCaptureSuppressed(fn) { return fn(); }
    export function runWithLifecycleContext(ctx, fn) { return fn(); }
    export function getActiveLifecycleContext() { return null; }
    export function runWithDanAnyMode(mode, fn) { return fn(); }
    export async function runWithDanAnyDualTrack(fn) { return { result: await fn(), session: null }; }
    export function registerDualTrackFullBuilder() {}
    export function scheduleDanAnyBackgroundTask() { return null; }
    export async function waitForPendingDanAnyUpgrades() {}
    export function clearPendingDanAnyUpgrades() {}
    export function getPendingDanAnyUpgradeCount() { return 0; }
    export async function replayDirectDanAnyCalls() { return null; }
    export async function parseDanAny() { return null; }
    export async function importSourceDanAny() { return null; }
    export async function convertDanAny() { return null; }
  `,
  'danmu_api/utils/bangumi-data-util.js': `
    export async function searchBangumiData() { return []; }
    export function getBangumiDataGeneration() { return 0; }
  `,
  'danmu_api/sources/local.js': `
    export default class LocalSource {
      async search() { return []; }
      async handleAnimes() { return []; }
      async getComments(id, sourceName = 'local', segmentFlag = false) {
        return segmentFlag ? { type: 'local', segmentList: [], duration: 0 } : [];
      }
      async getSegmentComments() { return []; }
    }
  `,
  'danmu_api/utils/local-danmu-store.js': `
    export async function findLocalDanmu() { return null; }
  `,
  'danmu_api/utils/local-redis-util.js': `
    export async function setLocalRedisKey() {}
    export async function updateLocalRedisCaches() {}
    export async function getLocalRedisCaches() {}
    export async function getLocalRedisEphemeral() { return null; }
    export async function setLocalRedisEphemeral() { return false; }
    export async function deleteLocalRedisByPrefix() { return 0; }
  `,
  'danmu_api/utils/comment-cache-store.js': `
    import { getCommentCache, getFormattedCommentCache, getStaleCommentCache } from './cache-util.js';
    export async function getCommentCacheStateWithL2(key) {
      const comments = getCommentCache(key);
      return { comments, staleComments: comments ? null : getStaleCommentCache(key) };
    }
    export async function getCommentCacheWithL2(key) { return getCommentCache(key); }
    export async function getFormattedCommentCacheWithL2(key, fmt) { return getFormattedCommentCache(key, fmt); }
    export async function readPersistedCommentCacheState() { return null; }
    export async function readPersistedCommentCache() { return null; }
    export async function writePersistedCommentCache() { return false; }
    export async function readPersistedFormattedCache() { return null; }
    export async function writePersistedFormattedCache() { return false; }
    export async function clearPersistedCommentCache() {}
  `,
};

const forwardRuntimeCompatPlugin = {
  name: 'forward-runtime-compat',
  setup(build) {
    const replacements = new Map(Object.entries(optionalModules).map(([filename, contents]) => [path.resolve(filename), contents]));
    const httpModulePath = path.resolve('danmu_api/utils/http-util.js');
    if (singleStdlib) build.onResolve({ filter: /^@dan-uni\/dan-any\/lite\/plugins\/(?:timeline|watermark|script-convert)$/ }, () => ({ path: path.resolve('forward/lite-plugins-fwd.js') }));
    if (singleStdlib) build.onLoad({ filter: /exports\/lite\/plugins\/all\/index\.js$/ }, args => {
      let code = fs.readFileSync(args.path, 'utf8');
      const droppedLocals = new Set();
      code = code.replace(/import\{([^}]+)\}from"([^"]+)"/g, (statement, bindings, from) => {
        if (!/script-convert-|watermark-ecb/.test(from)) return statement;
        for (const m of bindings.matchAll(/\w+ as (\w+)/g)) droppedLocals.add(m[1]);
        return '';
      });
      code = code.replace(/export\{([^}]+)\}/, (_, body) => {
        const kept = body.split(',').filter(part => {
          const local = part.trim().split(/\s+as\s+/)[0];
          return !droppedLocals.has(local);
        });
        return `export{${kept.join(',')}}`;
      });
      return { loader: 'js', contents: code };
    });
    build.onResolve({ filter: /\.js$/ }, args => {
      const modulePath = path.resolve(args.resolveDir, args.path);
      if (modulePath === httpModulePath) return { path: path.resolve('forward/http-util.js') };
      if (replacements.has(modulePath)) return { path: modulePath, namespace: 'forward-optional-modules' };
    });
    build.onLoad({ filter: /.*/, namespace: 'forward-optional-modules' }, args => ({
      loader: 'js',
      contents: replacements.get(args.path),
      resolveDir: path.dirname(args.path),
    }));
    build.onResolve({ filter: /^node:async_hooks$/ }, () => ({ path: 'async-hooks', namespace: 'forward-node-builtins' }));
    build.onLoad({ filter: /^async-hooks$/, namespace: 'forward-node-builtins' }, () => ({
      loader: 'js',
      contents: `
        export class AsyncLocalStorage {
          getStore() { return this.store; }
          run(store, callback, ...args) {
            const previousStore = this.store;
            this.store = store;
            try { return callback(...args); }
            finally { this.store = previousStore; }
          }
        }
      `,
    }));
    build.onResolve({ filter: /^\.\/dictionary-data$/ }, args => {
      if (/[\\/]node_modules[\\/]brotli[\\/]dec[\\/]dictionary\.js$/.test(args.importer)) {
        return { path: path.resolve('node_modules/brotli/dec/dictionary-browser.js') };
      }
    });
  },
};

try {
  const result = await esbuild.build({
    entryPoints: ['forward/runtime-entry.js'],
    bundle: true,
    write: false,
    metafile: true,
    minify: !debugBuild,
    keepNames: !debugBuild,
    ...(debugBuild ? {} : { drop: ['console', 'debugger'] }),
    charset: 'utf8',
    sourcemap: false,
    platform: 'neutral',
    target: 'es2020',
    outfile: outputFile,
    format: 'esm',
    plugins: [forwardRuntimeCompatPlugin],
    define: {
      widgetVersion: JSON.stringify(Globals.VERSION),
      'globalThis.__FORWARD_WIDGET__': 'true',
      'globalThis.__FORWARD_WIDGET_DEBUG__': String(debugBuild),
    },
    banner: { js: debugBuild ? customPolyfillContent : (await esbuild.transform(customPolyfillContent, { minify: true, target: 'es2020', charset: 'utf8', drop: ['console'] })).code },
    logLevel: 'silent',
  });
  const allowedLiteEntry = /\/dist\/(?:lite\.js|exports\/lite\/|api-[^/]+\.js|lite-[^/]+\.js|script-convert-[^/]+\.js|watermark-[^/]+\.js|runtime-[^/]+\.js)/;
  const forbiddenInputs = Object.keys(result.metafile.inputs).filter(filename =>
    filename === 'danmu_api/utils/http-util.js'
    || /node_modules\/(?:pako|node-fetch|@ani-uni\/dan-any|@bufbuild\/protobuf)\//.test(filename)
    || (/@dan-uni\/dan-any\//.test(filename) && !allowedLiteEntry.test(filename)));
  const externalImports = Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(entry => entry.external));
  if (forbiddenInputs.length || externalImports.length) {
    throw new Error(`Unexpected Forward dependencies: ${JSON.stringify({ forbiddenInputs, externalImports })}`);
  }
  const code = result.outputFiles[0].text;
  const bytes = Buffer.byteLength(code);
  if (!debugBuild && bytes > 1_000_000) throw new Error(`Forward release bundle exceeds 1,000,000 bytes: ${bytes}`);
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, code);
  fs.writeFileSync(`${outputFile}.meta.json`, JSON.stringify({ ...result.metafile, finalBytes: bytes }, null, 2));
  console.log(`Forward widget ${debugBuild ? 'debug' : 'release'} bundle: ${outputFile} (${bytes} bytes, ${(bytes / 1024).toFixed(1)} KiB)`);
} catch (error) {
  console.error('Build failed:', error);
  process.exitCode = 1;
} finally {
  await esbuild.stop();
}
