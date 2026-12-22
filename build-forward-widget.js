import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { Globals } from './danmu_api/configs/globals.js';

const debugBuild = process.argv.includes('--debug');
const outputFile = debugBuild ? 'dist/logvar-danmu.debug.js' : 'dist/logvar-danmu.js';
const customPolyfillContent = fs.readFileSync('forward/custom-polyfill.js', 'utf8');

const optionalModules = {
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
  'danmu_api/utils/dan-any-process.js': `
    import { simplized, traditionalized } from './zh-util.js';
    export function convertDanmuScriptText(text, direction) {
      return direction === 'simplified' ? simplized(text) : traditionalized(text);
    }
    export function alignSourcesLite(results, referenceIndex) {
      const ref = results[referenceIndex];
      if (!Array.isArray(ref) || !ref.length) return { results, estimates: [] };
      const textOf = (c) => String(c?.m ?? '').replace(/[\s,.!?，。！？]/g, '').toLowerCase();
      const refMap = new Map();
      for (const c of ref) {
        const t = textOf(c);
        const time = Number(c?.t) || parseFloat(String(c?.p ?? '').split(',')[0]) || 0;
        if (t && (!refMap.has(t) || time < refMap.get(t))) refMap.set(t, time);
      }
      const estimates = [];
      const out = results.map((list, idx) => {
        if (idx === referenceIndex || !Array.isArray(list) || !list.length) { estimates.push({ batchIndex: idx, applied: false }); return list; }
        const votes = new Map();
        let matches = 0;
        for (const c of list) {
          const t = textOf(c);
          if (!t || !refMap.has(t)) continue;
          matches++;
          const time = Number(c?.t) || parseFloat(String(c?.p ?? '').split(',')[0]) || 0;
          const off = Math.round(time - refMap.get(t));
          votes.set(off, (votes.get(off) || 0) + 1);
        }
        let best = 0, max = 0;
        for (const [off, count] of votes) if (count > max) { best = off; max = count; }
        const applied = matches > 0 && Math.abs(best) >= 1000 && max / Math.min(ref.length, list.length) >= 0.05 && max / matches >= 0.15;
        estimates.push({ batchIndex: idx, estimatedOffsetMs: best * 1000, applied });
        if (!applied) return list;
        return list.map(c => {
          const time = Math.max(0, (Number(c?.t) || parseFloat(String(c?.p ?? '').split(',')[0]) || 0) - best);
          const next = { ...c, t: time };
          if (typeof next.p === 'string') next.p = next.p.replace(/^[^,]+(?=,)/, time.toFixed(2));
          if (typeof next.progress === 'number') next.progress = Math.round(time * 1000);
          return next;
        });
      });
      return { results: out, estimates };
    }
    export function readSourceTag(comment) {
      return String(comment?.p ?? '').split(',')[3]?.replace(/^\\[|\\]$/g, '') ?? '';
    }
    function timeOf(comment) {
      if (Number.isFinite(Number(comment?.t))) return Number(comment.t);
      const parsed = parseFloat(String(comment?.p ?? '').split(',')[0]);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    function parseRules(raw) {
      const parts = String(raw ?? '').replace(/，/g, ',').split(',');
      const rules = [];
      for (let part of parts) {
        part = part.trim();
        if (!part) continue;
        const match = /^\\/(.*)\\/([a-z]*)$/.exec(part);
        if (match) {
          try {
            rules.push(new RegExp(match[1], match[2].replace(/[gy]/g, '')));
            continue;
          } catch {}
        }
        rules.push({ test: value => String(value).toLowerCase().includes(part.toLowerCase()), toString: () => part });
      }
      return rules;
    }
    function group(comments, groupMinute, isMultiSource) {
      const sorted = comments.map(c => ({ ...c, t: timeOf(c) })).sort((a, b) => a.t - b.t);
      if (groupMinute <= 0 && !isMultiSource) return sorted;
      const buckets = new Map();
      for (const c of sorted) {
        const key = groupMinute > 0 ? Math.floor(c.t / (groupMinute * 60)) : Math.round(c.t * 100 / 10);
        const text = String(c.m ?? '').split(' X')[0].trim();
        const id = key + '|' + text;
        const prev = buckets.get(id);
        if (!prev) { buckets.set(id, { ...c, sources: new Set([readSourceTag(c)]), count: 1, likeSum: Number(c.like) || 0 }); continue; }
        prev.count += 1;
        prev.likeSum += Number(c.like) || 0;
        prev.sources.add(readSourceTag(c));
        prev.t = Math.min(prev.t, c.t);
      }
      return Array.from(buckets.values()).map(g => {
        const parts = String(g.p ?? '').split(',');
        const sources = Array.from(g.sources).filter(Boolean);
        const tags = sources.length ? '[' + sources.join('＆') + ']' : parts[3];
        const display = Math.max(1, Math.round(g.count / Math.max(1, sources.length)));
        const suffix = display > 1 ? '\\u200Ax\\u200A' + display : '';
        return { ...g, p: [parts[0], parts[1], parts[2], tags].join(','), m: String(g.m ?? '').split(' X')[0].trim() + suffix, like: g.likeSum };
      }).sort((a, b) => a.t - b.t);
    }
    function badge(comments, envs) {
      if (envs.likeSwitch === false) return comments;
      return comments.map(c => {
        const like = Number(c.like);
        if (!Number.isFinite(like) || like < 5) return c;
        const tag = readSourceTag(c);
        const hot = ['hanjutv', 'sohu', 'bilibili1', 'migu'].includes(tag) || tag.includes('韩小圈') || tag.includes('极速版') ? 100 : 1000;
        const num = like >= 10000 ? (like / 10000).toFixed(1) + 'w' : like >= 1000 ? (like / 1000).toFixed(1) + 'k' : String(like);
        const { like: _ignored, ...rest } = c;
        return { ...rest, m: c.m + '\\u200A' + (like >= hot ? '🔥' : '️♡') + num };
      });
    }
    function limit(comments, k) {
      if (!Number.isFinite(k) || k <= 0 || comments.length <= k * 1000) return comments;
      const step = comments.length / (k * 1000);
      const out = [];
      for (let i = 0; i < k * 1000; i++) out.push(comments[Math.floor(i * step)]);
      return out;
    }
    export function processCommentsLite(comments, envs, context = {}) {
      if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
      const rules = parseRules(envs.blockedWords);
      let kept = comments.filter(c => !rules.some(r => r.test(String(c.m ?? ''))));
      const removed = comments.length - kept.length;
      const isMultiSource = new Set(comments.map(readSourceTag)).size > 1;
      const grouped = group(kept, Number(envs.groupMinute ?? 0), isMultiSource);
      let out = badge(grouped, envs);
      out = limit(out, Number(envs.danmuLimit ?? 0));
      if (envs.convertTopBottomToScroll || envs.convertColor === 'white' || envs.convertColor === 'color') {
        out = out.map(c => {
          const p = String(c.p ?? '').split(',');
          let mode = Number(p[1]); let color = Number(p[2]);
          if (envs.convertTopBottomToScroll && (mode === 4 || mode === 5)) mode = 1;
          if (envs.convertColor === 'white') color = 16777215;
          if (envs.convertColor === 'color' && color === 16777215 && c.color_v2 === undefined) {
            const pool = String(envs.colorPool ?? '').split(',').map(Number).filter(n => Number.isFinite(n));
            color = pool.length ? pool[Math.floor(Math.random() * pool.length)] : 16777215;
          }
          return { ...c, p: [p[0], mode, color, ...p.slice(3)].join(',') };
        });
      }
      return { comments: out, report: { filteredCount: removed, groupedCount: Math.max(0, kept.length - grouped.length), sampledDropped: Math.max(0, grouped.length - out.length), blacklistHits: rules.map(r => ({ pattern: r.toString(), hitCount: 0 })) } };
    }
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
    minifySyntax: true,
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
    banner: { js: customPolyfillContent },
    logLevel: 'silent',
  });
  const forbiddenInputs = Object.keys(result.metafile.inputs).filter(filename =>
    filename === 'danmu_api/utils/http-util.js'
    || /node_modules\/(?:pako|node-fetch|@ani-uni\/dan-any|@bufbuild\/protobuf)\//.test(filename)
    || (/node_modules\/@dan-uni\/dan-any\//.test(filename) && !filename.endsWith('/dist/lite.js')));
  const externalImports = Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(entry => entry.external));
  if (forbiddenInputs.length || externalImports.length) {
    throw new Error(`Unexpected Forward dependencies: ${JSON.stringify({ forbiddenInputs, externalImports })}`);
  }
  const transformed = await esbuild.transform(result.outputFiles[0].text, {
    minify: !debugBuild,
    keepNames: true,
    charset: 'utf8',
    target: 'es2020',
    legalComments: 'eof',
  });
  const bytes = Buffer.byteLength(transformed.code);
  if (!debugBuild && bytes > 1_000_000) throw new Error(`Forward release bundle exceeds 1,000,000 bytes: ${bytes}`);
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, transformed.code);
  fs.writeFileSync(`${outputFile}.meta.json`, JSON.stringify({ ...result.metafile, finalBytes: bytes }, null, 2));
  console.log(`Forward widget ${debugBuild ? 'debug' : 'release'} bundle: ${outputFile} (${bytes} bytes, ${(bytes / 1024).toFixed(1)} KiB)`);
} catch (error) {
  console.error('Build failed:', error);
  process.exitCode = 1;
} finally {
  await esbuild.stop();
}
