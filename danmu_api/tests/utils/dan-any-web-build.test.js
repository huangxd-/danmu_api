import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('可选启动构建失败只告警，显式构建仍失败', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'dan-any-optional-build-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const script = join(dir, 'build.mjs');
    await copyFile(new URL('../../../build-dan-any-web.js', import.meta.url), script);
    // Isolated directory deliberately has neither esbuild nor the source assets.
    const optional = spawnSync(process.execPath, [script, '--optional'], { encoding: 'utf8' });
    assert.equal(optional.status, 0, optional.stderr);
    assert.match(optional.stderr, /continuing without detailed statistics/);
    const strict = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.notEqual(strict.status, 0);
});
