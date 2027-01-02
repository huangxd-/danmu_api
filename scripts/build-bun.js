import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const artifacts = [
  'danmu-api-linux-x64-baseline',
  'danmu-api-linux-arm64',
  'danmu-api-linux-x64-musl-baseline',
  'danmu-api-linux-arm64-musl',
  'danmu-api-windows-x64-baseline.exe',
  'danmu-api-darwin-x64-baseline',
  'danmu-api-darwin-arm64',
];

await mkdir('dist', { recursive: true });

for (const name of artifacts) {
  const windows = name.endsWith('.exe');
  const content = [
    ...(windows ? [] : ['#!/bin/sh']),
    `# danmu-api Bun placeholder for ${name}.`,
    '# PR #634 will replace this file with the real compiled executable.',
    '',
  ].join('\n');
  const outfile = join('dist', name);

  await writeFile(outfile, content, 'utf8');
  if (!windows) await chmod(outfile, 0o755);
  console.log(`Generated placeholder ${outfile}`);
}
