// 把构建产物上传到插件分发 Gist（由 .github/workflows/build-plugins.yml 调用）。
//
// 环境变量：
//   GIST_TOKEN  必填，classic PAT，只需 gist 权限（仓库 Secret，勿写进代码）
//   GIST_ID     目标 Gist id（workflow env 写死）
//   GIST_OWNER  Gist 所有者，用于生成 README 里的 raw 链接
//
// 逐文件 PATCH 替换内容（大文件分开请求，避免单请求过大）；
// 任一文件失败立即以非零码退出，让 workflow job 失败而不是静默半更新。
import fs from 'node:fs';

const token = process.env.GIST_TOKEN || '';
const gistId = process.env.GIST_ID || '';
const owner = process.env.GIST_OWNER || 'huangxd-';

if (!token) {
  console.error('缺少 GIST_TOKEN：请在仓库 Settings → Secrets and variables → Actions 中添加名为 GIST_TOKEN 的 Secret（classic PAT，只勾 gist 权限）。');
  process.exit(1);
}
if (!gistId) {
  console.error('缺少 GIST_ID 环境变量。');
  process.exit(1);
}

const rawBase = `https://gist.githubusercontent.com/${owner}/${gistId}/raw`;
const readme = `# danmu_api 插件（Forward / Loon）

本 Gist 由 GitHub Actions 在 [danmu_api](https://github.com/huangxd-/danmu_api) 的 \`main\` 分支有新提交（含合入）后自动构建并更新，请勿手动编辑，手动改动会被下一次构建覆盖。

## Forward 插件

在 Forward 中通过下面的地址添加/安装插件（\`logvar-danmu.js\`）：

${rawBase}/logvar-danmu.js

[![一键安装到 Rex](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Rex-000000?style=for-the-badge)](https://rexnow.tv/widget/?url=${rawBase}/logvar-danmu.js)

## Loon 插件

在 Loon 中通过下面的地址添加插件（\`danmu-loon.plugin\`，壳子内引用同 Gist 的 \`danmu-loon.js\` 脚本，更新后自动拉取新版）：

${rawBase}/danmu-loon.plugin

[![一键安装到 Loon](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Loon-0A84FF?style=for-the-badge)](https://www.nsloon.com/openloon/import?plugin=${rawBase}/danmu-loon.plugin)

安装后请在插件参数里修改 \`token\` 默认值并设置 \`adminToken\`；使用方式（MITM、网络共享、播放器地址等）见 danmu_api 仓库 README 的 Loon 节。

## 文件说明

- \`logvar-danmu.js\`：Forward 插件产物
- \`danmu-loon.js\`：Loon 插件脚本本体
- \`danmu-loon.plugin\`：Loon 插件壳子（引用上面的脚本地址）
- \`README.md\`：本说明
`;

const files = [
  ['logvar-danmu.js', () => fs.readFileSync('dist/logvar-danmu.js', 'utf8')],
  ['danmu-loon.js', () => fs.readFileSync('dist/danmu-loon.js', 'utf8')],
  ['danmu-loon.plugin', () => fs.readFileSync('dist/danmu-loon.plugin', 'utf8')],
  ['README.md', () => readme],
];

for (const [name, read] of files) {
  const content = read();
  const res = await fetch(`https://api.github.com/gists/${gistId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'danmu-api-build-plugins',
    },
    body: JSON.stringify({ files: { [name]: { content } } }),
  });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 500);
    console.error(`上传 ${name} 失败：HTTP ${res.status} ${body}`);
    process.exit(1);
  }
  console.log(`已上传 ${name}（${Buffer.byteLength(content)} bytes）`);
}
console.log(`全部上传完成：https://gist.github.com/${owner}/${gistId}`);
