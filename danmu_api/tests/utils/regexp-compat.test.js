import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createCompatRegExp, supportsLookbehind } from '../../utils/regexp-compat.js';

const NativeRegExp = RegExp;

function legacyEngineRegExp(pattern, flags) {
  const source = String(pattern);
  if (source.includes('(?<!') || source.includes('(?<=')) {
    throw new SyntaxError('invalid group specifier name');
  }
  return new NativeRegExp(pattern, flags);
}

function modernEngineRegExp(pattern, flags) {
  return new NativeRegExp(pattern, flags);
}

test('createCompatRegExp prefers the original expression on modern engines', () => {
  assert.equal(supportsLookbehind(modernEngineRegExp), true);
  const regex = createCompatRegExp('(?<!a)b', 'i', 'b', modernEngineRegExp);
  assert.equal(regex.test('ab'), false);
  assert.equal(regex.test('cb'), true);
  assert.equal(regex.test('BB'), true);
});

test('createCompatRegExp falls back to the legacy expression when lookbehind fails', () => {
  assert.equal(supportsLookbehind(legacyEngineRegExp), false);
  const regex = createCompatRegExp('(?<!a)b', 'i', 'b', legacyEngineRegExp);
  assert.equal(regex.test('ab'), true);
  assert.equal(regex.test('BB'), true);
});

test('createCompatRegExp keeps valid original expressions on legacy engines', () => {
  const regex = createCompatRegExp('a+', 'i', 'b', legacyEngineRegExp);
  assert.equal(regex.test('AAA'), true);
  assert.equal(regex.test('bbb'), false);
});

test('createCompatRegExp does not swallow invalid original expressions on modern engines', () => {
  assert.throws(
    () => createCompatRegExp('(', '', 'b', modernEngineRegExp),
    SyntaxError,
  );
});

test('bundled source modules initialize and match with legacy regular expressions', () => {
  const script = String.raw`
    import assert from 'node:assert/strict';
    const NativeRegExp = globalThis.RegExp;
    globalThis.RegExp = new Proxy(NativeRegExp, {
      construct(target, args) {
        const source = String(args[0]);
        if (source.includes('(?<!') || source.includes('(?<=')) {
          throw new SyntaxError('invalid group specifier name');
        }
        return Reflect.construct(target, args);
      },
    });

    const common = await import('./danmu_api/utils/common-util.js');
    assert.equal(common.stripEpisodePlatform('【qq】示例'), '示例');
    assert.equal(common.extractSeasonNumberFromAnimeTitle('Show OVA').season, 0);
    assert.equal(common.extractSeasonNumberFromAnimeTitle('Show OVA from dandan').baseTitle, 'Show');
    assert.equal(common.extractSeasonNumberFromAnimeTitle('Show 特别篇 2').season, 0);
    assert.equal(common.extractSeasonNumberFromAnimeTitle('Show(2020)【OVA】from dandan').baseTitle, 'Show');
    assert.equal(common.extractEpisodeNumberFromTitle('Show 20240101 12', true), 12);
    assert.equal(common.extractEpisodeNumberFromTitle('示例_12'), 12);
    assert.equal(common.extractEpisodeNumberFromTitle('示例 预告 12'), 12);

    const { extractTitleSeasonEpisode } = await import('./danmu_api/apis/dandan-api.js');
    assert.equal((await extractTitleSeasonEpisode('示例.S01E02.mkv')).title, '示例');

    const { default: AnimekoSource } = await import('./danmu_api/sources/animeko.js');
    assert.equal(new AnimekoSource().hasExplicitSeasonInfo('示例 第二季'), true);

    const { Envs } = await import('./danmu_api/configs/envs.js');
    Envs.accessedEnvVars = new Map();
    Envs.env = { EPISODE_TITLE_FILTER: '预告|花絮' };
    assert.equal(Envs.resolveEpisodeTitleFilter().test('示例 预告'), true);

    Envs.accessedEnvVars = new Map();
    Envs.env = { EPISODE_TITLE_FILTER: '(?<!x)预告' };
    assert.equal(Envs.resolveEpisodeTitleFilter().test('示例 预告'), true);

    Envs.accessedEnvVars = new Map();
    Envs.env = { EPISODE_TITLE_FILTER: '(' };
    assert.equal(Envs.resolveEpisodeTitleFilter().test('连锁reaction'), true);

    Envs.accessedEnvVars = new Map();
    Envs.env = {};
    assert.equal(Envs.resolveEpisodeTitleFilter().test('连锁reaction'), true);

    const tmdb = await import('./danmu_api/utils/tmdb-util.js');
    assert.equal(typeof tmdb.resolveTmdbEpisodeMapping, 'function');
    assert.equal(tmdb.cleanSearchQuery('示例 第二季'), '示例');
    assert.equal(tmdb.cleanSearchQuery('示例 ~ 副标题'), '示例');
  `;

  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 30_000,
    stdio: 'pipe',
  });
  assert.equal(result.status, 0, `${(result.stderr || '').slice(-2000)}`);
});

const bundles = [
  { name: 'Forward', filename: 'dist/logvar-danmu.js', format: 'esm' },
  { name: 'Loon', filename: 'dist/danmu-loon.js', format: 'iife' },
];

for (const bundle of bundles) {
  test(`legacy regular expressions initialize the ${bundle.name} bundle`, {
    skip: !fs.existsSync(bundle.filename) ? `${bundle.filename} has not been built` : false,
  }, () => {
    const filename = path.resolve(bundle.filename);
    const loader = bundle.format === 'esm'
      ? `globalThis.WidgetMetadata = { version: 'test' }; await import(${JSON.stringify(filename)} + '?legacy=' + Date.now());`
      : `globalThis['\\x24done'] = () => {}; vm.runInThisContext(fs.readFileSync(${JSON.stringify(filename)}, 'utf8'), { filename: ${JSON.stringify(filename)} });`;
    const script = `
      import fs from 'node:fs';
      import vm from 'node:vm';
      const NativeRegExp = globalThis.RegExp;
      globalThis.RegExp = new Proxy(NativeRegExp, {
        construct(target, args) {
          const source = String(args[0]);
          if (source.includes('(?<!') || source.includes('(?<=')) {
            throw new SyntaxError('invalid group specifier name');
          }
          return Reflect.construct(target, args);
        },
        apply(target, thisArg, args) {
          const source = String(args[0]);
          if (source.includes('(?<!') || source.includes('(?<=')) {
            throw new SyntaxError('invalid group specifier name');
          }
          return Reflect.apply(target, thisArg, args);
        },
      });
      ${loader}
    `;

    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 30_000,
      stdio: 'pipe',
    });
    assert.equal(result.status, 0, `${(result.stderr || '').slice(-2000)}`);
  });
}
