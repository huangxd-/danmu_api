import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const outputDir = fileURLToPath(new URL('./danmu_api/ui/web/ui/dan-any/', import.meta.url));
const entryDir = fileURLToPath(new URL('./danmu_api/ui/js/dan-any-web/', import.meta.url));
const wasmDir = new URL('../moonbit-dist/full/', import.meta.resolve('@ani-uni/dan-any'));

fs.mkdirSync(outputDir, { recursive: true });

const wasmFiles = ['dan-any-full.gc.wasm', 'dan-any-full.wasm'];
const entries = [
  ['full-entry.js', 'dan-any-full.js', 'esm'],
  ['lite-entry.js', 'dan-any-lite.js', 'esm'],
  ['bridge-entry.js', 'dan-any-stats-bridge.js', 'iife'],
];

await Promise.all(entries.map(async ([entry, filename, format]) => {
  const result = await esbuild.build({
    entryPoints: [path.join(entryDir, entry)],
    bundle: true,
    format,
    platform: 'browser',
    target: ['es2022'],
    define: { 'globalThis.process': 'undefined' },
    minify: true,
    write: false,
    legalComments: 'none',
  });
  fs.writeFileSync(path.join(outputDir, filename), result.outputFiles[0].contents);
}));

for (const name of wasmFiles) {
  fs.copyFileSync(new URL(name, wasmDir), path.join(outputDir, name));
}
console.log('built dan-any web assets:', Object.fromEntries(
  [...entries.map(([, filename]) => filename), ...wasmFiles].map(
    name => [name, fs.statSync(path.join(outputDir, name)).size],
  ),
));
