import { readFile } from 'node:fs/promises';

const ASSET_PREFIX = '/ui/dan-any/';
const ASSET_TYPES = new Map([
  ['dan-any-full.js', 'text/javascript; charset=utf-8'],
  ['dan-any-lite.js', 'text/javascript; charset=utf-8'],
  ['dan-any-stats-bridge.js', 'text/javascript; charset=utf-8'],
  ['dan-any-full.gc.wasm', 'application/wasm'],
  ['dan-any-full.wasm', 'application/wasm'],
]);

export async function handleDanAnyWebAsset(method, url) {
  if (method !== 'GET' || !url.pathname.startsWith(ASSET_PREFIX)) return null;
  const name = url.pathname.slice(ASSET_PREFIX.length);
  const contentType = ASSET_TYPES.get(name);
  if (!contentType) return new Response('Not Found', { status: 404 });
  try {
    const data = await readFile(new URL(`./web/ui/dan-any/${name}`, import.meta.url));
    return new Response(data, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, no-cache',
      },
    });
  } catch {
    return new Response('Not Found', { status: 404 });
  }
}
