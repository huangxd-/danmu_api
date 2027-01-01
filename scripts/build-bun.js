import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: { target } } = parseArgs({ options: { target: { type: 'string' } } });
const targets = new Set([
  'bun-linux-x64-baseline', 'bun-linux-arm64',
  'bun-linux-x64-musl-baseline', 'bun-linux-arm64-musl',
  'bun-windows-x64-baseline', 'bun-darwin-x64-baseline', 'bun-darwin-arm64',
]);
if (target && !targets.has(target)) throw new Error('Unsupported Bun target: ' + target);
const root = fileURLToPath(new URL('../', import.meta.url));
const bun = process.env.BUN_BINARY || 'bun';
const version = execFileSync(bun, ['--version'], { encoding: 'utf8' }).trim();
if (!/^1\.5\.\d+$/.test(version)) throw new Error(`Bun 1.5.x is required, got ${version}`);
execFileSync(process.execPath, ['build-dan-any-web.js'], { cwd: root, stdio: 'inherit' });

const web = join(root, 'danmu_api/ui/web/ui/dan-any');
const files = {
  configExample: join(root, 'config/.env.example'),
  bridge: join(web, 'dan-any-stats-bridge.js'),
  lite: join(web, 'dan-any-lite.js'),
  full: join(web, 'dan-any-full.js'),
  fullGc: join(web, 'dan-any-full.gc.wasm'),
  fullLinear: join(web, 'dan-any-full.wasm'),
};
const jsPath = value => JSON.stringify(value);
const temp = await mkdtemp(join(tmpdir(), 'danmu-bun-build-'));
try {
  const entry = join(temp, 'entry.js');
  await writeFile(entry, `
${Object.entries(files).map(([name, path]) => `import ${name} from ${jsPath(path)} with { type: 'file' };`).join('\n')}
import dns from 'node:dns/promises';
import undici from ${jsPath(fileURLToPath(import.meta.resolve('undici')))};
import { NodeHandler } from ${jsPath(join(root, 'danmu_api/configs/handlers/node-handler.js'))};
import { configureStandaloneServer } from ${jsPath(join(root, 'danmu_api/utils/standalone-server.js'))};

configureStandaloneServer({
  root: process.cwd(), configExample, dns, undici, NodeHandler,
  webAssets: {
    'dan-any-stats-bridge.js': bridge,
    'dan-any-lite.js': lite,
    'dan-any-full.js': full,
    'dan-any-full.gc.wasm': fullGc,
    'dan-any-full.wasm': fullLinear,
  },
});
await import(${jsPath(join(root, 'danmu_api/server.js'))});
`);
  await mkdir(join(root, 'dist'), { recursive: true });
  const windows = target ? target.startsWith('bun-windows-') : process.platform === 'win32';
  const name = target ? 'danmu-api-' + target.slice(4) : 'danmu-api';
  const outfile = join(root, 'dist', name + (windows ? '.exe' : ''));
  execFileSync(bun, ['build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig',
    ...(target ? ['--target', target] : []), entry, '--outfile', outfile], {
    cwd: root, stdio: 'inherit',
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
