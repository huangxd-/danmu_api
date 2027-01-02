// 把构建产物上传到插件分发 Gist（由 .github/workflows/build-plugins.yml 调用）。
//
// 环境变量：
//   GIST_TOKEN  必填，classic PAT，只需 gist 权限（仓库 Secret，勿写进代码）
//   GIST_ID     目标 Gist id（workflow env 写死）
//   GIST_OWNER  Gist 所有者，用于生成 README 里的 raw 链接
//
// 逐文件 PATCH 替换内容（大文件分开请求，避免单请求过大），顺序为
// 脚本先于壳子：半更新时旧壳子仍指向可用的新脚本。每文件失败重试
// 最多 3 次（间隔递增），仍失败才以非零码退出让 workflow job 失败。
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
const bunArtifacts = [
  'danmu-api-linux-x64-baseline',
  'danmu-api-linux-arm64',
  'danmu-api-linux-x64-musl-baseline',
  'danmu-api-linux-arm64-musl',
  'danmu-api-windows-x64-baseline.exe',
  'danmu-api-darwin-x64-baseline',
  'danmu-api-darwin-arm64',
];
const shadowrocketModuleUrl = `${rawBase}/danmu-shadowrocket.module`;
const shadowrocketInstallUrl = 'https://lowertop.github.io/Shadowrocket-First/redirect.html?url='
  + encodeURIComponent(`shadowrocket://install?module=${shadowrocketModuleUrl}`);
const quantumultxConfUrl = `${rawBase}/danmu-quantumultx.conf`;
const quantumultxInstallUrl = 'https://quantumult.app/x/open-app/add-resource?remote-resource='
  + encodeURIComponent(JSON.stringify({ rewrite_remote: [`${quantumultxConfUrl}, tag=danmu_api`] }));
const readme = `# danmu_api 插件与 Bun 产物

本 Gist 由 GitHub Actions 在 [danmu_api](https://github.com/huangxd-/danmu_api) 的 \`main\` 分支有新提交（含合入）后自动构建并更新，请勿手动编辑，手动改动会被下一次构建覆盖。

## Forward 插件

在 Forward 中通过下面的地址添加/安装插件（\`logvar-danmu.js\`）：

${rawBase}/logvar-danmu.js

[![一键安装到 Rex](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Rex-000000?style=for-the-badge)](https://rexnow.tv/widget/?url=${rawBase}/logvar-danmu.js)

## Loon 插件

在 Loon 中通过下面的地址添加插件（\`danmu-loon.plugin\`，壳子内引用同 Gist 的 \`danmu-loon.js\` 脚本，更新后自动拉取新版）：

${rawBase}/danmu-loon.plugin

[![一键安装到 Loon](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Loon-0A84FF?style=for-the-badge)](https://www.nsloon.com/openloon/import?plugin=${rawBase}/danmu-loon.plugin)

安装后请在插件参数里修改 \`token\` 默认值并设置 \`adminToken\`；启用源在管理 UI 配置（默认 Docker 4 源）；注意管理 UI 保存的设置优先于插件参数，改 token 前先确认 UI 里没存旧值；使用方式（MITM、网络共享、播放器地址等）见 danmu_api 仓库 README 的 Loon 节。

## Shadowrocket（小火箭）模块

在 Shadowrocket 中通过下面的地址添加模块（\`danmu-shadowrocket.module\`，壳子内引用同 Gist 的 \`danmu-shadowrocket.js\` 脚本，更新后自动拉取新版）：

${shadowrocketModuleUrl}

[![一键安装到 Shadowrocket](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Shadowrocket-7D8EEB?style=for-the-badge)](${shadowrocketInstallUrl})

安装后开启 HTTPS 解密（MITM）与脚本，在模块「编辑参数」里修改 \`token\` 默认值并设置 \`adminToken\`；播放器地址 \`http://danmu.shadowrocket/<token>\`，健康检查 \`http://danmu.shadowrocket/ping\`（含构建标记 \`build\`（版本号+构建提交短 SHA，与模块壳子 script-path 的 \`?v=\` 一致）)；Shadowrocket 版脚本引擎写死 \`webview\`（\`jsc\` 大弹幕集可能被内存杀）、并发不限（与 Loon 一致）、弹幕默认不限（上限可在管理 UI 用原有 \`DANMU_LIMIT\` 设置，设置后腾讯边下边采样）、不持久化二级弹幕缓存以降低内存峰值；启用源在管理 UI 配置（默认 Docker 4 源）；注意管理 UI 保存的设置优先于模块参数，改 token 前先确认 UI 里没存旧值；使用方式见 danmu_api 仓库 README 的 Shadowrocket 节。

## Quantumult X 重写

在 Quantumult X 中通过下面的地址添加重写资源（\`danmu-quantumultx.conf\`，配置内引用同 Gist 的 \`danmu-quantumultx.js\` 脚本，更新后自动拉取新版）：

${quantumultxConfUrl}

[![一键安装到 Quantumult X](https://img.shields.io/badge/%E4%B8%80%E9%94%AE%E5%AE%89%E8%A3%85-Quantumult%20X-00A99D?style=for-the-badge)](${quantumultxInstallUrl})

安装后开启重写与 MitM（证书已安装并信任）；参数在配置两行脚本地址的 hash 里改（\`#token=...&adminToken=...\`），\`token\` 强烈建议改掉默认值；播放器地址 \`http://danmu.qx/<token>\`，健康检查 \`http://danmu.qx/ping\`（含构建标记 \`build\`（版本号+构建提交短 SHA，与脚本地址的 \`?v=\` 一致）)；Quantumult X 无 WebView 引擎，大弹幕集受 iOS 网络扩展内存上限影响；弹幕默认不限（上限可在管理 UI 用原有 \`DANMU_LIMIT\` 设置，设置后腾讯边下边采样）、不持久化二级弹幕缓存以降低内存峰值；启用源在管理 UI 配置（默认 Docker 4 源）；注意管理 UI 保存的设置优先于 hash 参数，改 token 前先确认 UI 里没存旧值；使用方式见 danmu_api 仓库 README 的 Quantumult X 节。

## Bun 单文件（占位）

以下文件名与 PR #634 的七平台构建产物保持一致。当前仅发布占位文件，请勿直接运行；正式构建接入后将同步更新。

${bunArtifacts.map(name => `- \`${name}\`：${rawBase}/${name}`).join('\n')}

## 文件说明

- \`logvar-danmu.js\`：Forward 插件产物
- \`danmu-loon.js\`：Loon 插件脚本本体
- \`danmu-loon.plugin\`：Loon 插件壳子（引用上面的脚本地址）
- \`danmu-shadowrocket.js\`：Shadowrocket 模块脚本本体
- \`danmu-shadowrocket.module\`：Shadowrocket 模块壳子（引用上面的脚本地址）
- \`danmu-quantumultx.js\`：Quantumult X 脚本本体
- \`danmu-quantumultx.conf\`：Quantumult X 重写配置（引用上面的脚本地址）
- \`danmu-api-*\`：Bun 七平台构建占位文件
- \`README.md\`：本说明
`;

const files = [
  ['logvar-danmu.js', () => fs.readFileSync('dist/logvar-danmu.js', 'utf8')],
  ['danmu-loon.js', () => fs.readFileSync('dist/danmu-loon.js', 'utf8')],
  ['danmu-loon.plugin', () => fs.readFileSync('dist/danmu-loon.plugin', 'utf8')],
  ['danmu-shadowrocket.js', () => fs.readFileSync('dist/danmu-shadowrocket.js', 'utf8')],
  ['danmu-shadowrocket.module', () => fs.readFileSync('dist/danmu-shadowrocket.module', 'utf8')],
  ['danmu-quantumultx.js', () => fs.readFileSync('dist/danmu-quantumultx.js', 'utf8')],
  ['danmu-quantumultx.conf', () => fs.readFileSync('dist/danmu-quantumultx.conf', 'utf8')],
  ...bunArtifacts.map(name => [name, () => fs.readFileSync(`dist/${name}`, 'utf8')]),
  ['README.md', () => readme],
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function patchFile(name, content) {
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
    throw new Error(`HTTP ${res.status} ${body}`);
  }
}

for (const [name, read] of files) {
  const content = read();
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await patchFile(name, content);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        console.error(`上传 ${name} 第 ${attempt} 次失败：${error.message}，${attempt * 2} 秒后重试`);
        await sleep(attempt * 2000);
      }
    }
  }
  if (lastError) {
    console.error(`上传 ${name} 失败（已重试 3 次）：${lastError.message}`);
    process.exit(1);
  }
  console.log(`已上传 ${name}（${Buffer.byteLength(content)} bytes）`);
}
console.log(`全部上传完成：https://gist.github.com/${owner}/${gistId}`);
