import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const assPatches = [
  [';var u=', ';import q from "brotli/decompress.js";var u='],
  ['),q=u(`brotli/decompress.js`),J=', '),J='],
  ['import c from"@bokuweb/zstd-wasm";', 'import*as c from"@bokuweb/zstd-wasm";'],
  ['e.mode===`Bottom`?n=b.BOTTOM:e.mode===`Top`&&(n=b.TOP)', 'n=e.mode===`Bottom`?b.BOTTOM:e.mode===`Top`?b.TOP:b.SCROLL'],
  ['fontSizeType:e.fontsize,', 'fontSizeType:e.fontsize<=18?0:e.fontsize<=25?1:2,'],
  ['return w(r.map(i).filter(e=>!!e))', 'return r.map(i).filter(e=>!!e)'],
  ['...e.map(e=>V(H(e,t),t))', '...e.map(e=>V(e,t))'],
  ['let a=C(e),o=[K(n,r),te(n),U(a,n)]', 'let o=[K(n,r),te(n),U(e,n)]'],
  ['return t.color=_(g(t.color)),t.outlineColor=t.outlineColor&&_(g(t.outlineColor)),t.backColor=t.backColor&&_(g(t.backColor)),t};async function ae', 'return t};async function ae'],
  ['F=e=>{let t=(e,t)=>Math.floor(e/t),n=e=>e<10?`0${e}`:String(e),r=Math.floor(e),i=t(r,3600),a=t(r,60)%60,o=r%60,s=Math.floor((e-r)*100);return`${i}:${n(a)}:${n(o)}.${s}`}',
    'F=seconds=>{const ticks=Math.round(seconds*100),pad=value=>String(value).padStart(2,"0");return`${Math.floor(ticks/360000)}:${pad(Math.floor(ticks/6000)%60)}:${pad(Math.floor(ticks/100)%60)}.${pad(ticks%100)}`}'],
  [',await e.export(n),i,', ',i.includeRaw?await e.export(n):null,i,'],
];

export function patchAss(source, version) {
  if (version !== '2.2.3') throw new Error(`Unsupported dan-any-ext-ass version: ${version}`);
  const checksum = content => createHash('sha256').update(content).digest('hex');
  const originalHash = '0e24c5794a94cdc10c274ad8538cf64cf72e68809f75cf41dd4a8dcb5c8aff2a';
  let original = source;
  if (checksum(source) !== originalHash) {
    for (const [before, after] of [...assPatches].reverse()) original = original.replace(after, before);
    if (checksum(original) !== originalHash) throw new Error('Unexpected dan-any-ext-ass contents; refusing to patch');
  }
  let patched = original;
  for (const [before, after] of assPatches) {
    if (patched.split(before).length !== 2) throw new Error(`ASS patch target must match once: ${before}`);
    patched = patched.replace(before, after);
  }
  return patched;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url);
  const packagePath = require.resolve('@dan-uni/dan-any-ext-ass/package.json');
  const { version } = JSON.parse(readFileSync(packagePath, 'utf8'));
  const entry = join(dirname(packagePath), 'dist/index.js');
  const source = readFileSync(entry, 'utf8');
  const patched = patchAss(source, version);
  if (patched !== source) writeFileSync(entry, patched);
  console.log(`dan-any-ext-ass ${version}: compatibility patch ready`);
}
