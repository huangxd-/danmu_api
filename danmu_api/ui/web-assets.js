import { readFile, stat } from 'node:fs/promises';
import { standaloneServer } from '../utils/standalone-server.js';

const ASSET_PREFIX = '/ui/dan-any/';
const ASSET_TYPES = new Map([
  ['dan-any-full.js', 'text/javascript; charset=utf-8'],
  ['dan-any-lite.js', 'text/javascript; charset=utf-8'],
  ['dan-any-stats-bridge.js', 'text/javascript; charset=utf-8'],
  ['dan-any-full.gc.wasm', 'application/wasm'],
  ['dan-any-full.wasm', 'application/wasm'],
]);

export async function handleDanAnyWebAsset(method, url, requestHeaders = new Headers()) {
  if (method !== 'GET' || !url.pathname.startsWith(ASSET_PREFIX)) return null;
  const name = url.pathname.slice(ASSET_PREFIX.length);
  const contentType = ASSET_TYPES.get(name);
  if (!contentType) return new Response('Not Found', { status: 404 });
  try {
    const bundledFile = standaloneServer?.webAssets[name];
    const file = bundledFile ?? new URL(`./web/ui/dan-any/${name}`, import.meta.url);
    const info = await stat(file);
    if (!info.isFile()) return new Response('Not Found', { status: 404 });
    // Weak validator remains valid across response compression (server.js may gzip JS).
    const version = bundledFile ? bundledFile.split(/[\\/]/).at(-1) : info.mtimeMs.toString(16);
    const etag = `W/"${info.size.toString(16)}-${version}"`;
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': 'public, no-cache',
      ETag: etag,
      'Last-Modified': info.mtime.toUTCString(),
      Vary: 'Accept-Encoding',
    };
    const validators = requestHeaders.get('if-none-match');
    if (validators && validators.split(',').some(tag =>
      tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''))) {
      return new Response(null, { status: 304, headers });
    }
    const data = await readFile(file);
    return new Response(data, { headers });
  } catch {
    return new Response('Not Found', { status: 404 });
  }
}
