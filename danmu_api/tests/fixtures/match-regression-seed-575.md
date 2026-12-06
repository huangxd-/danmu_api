# 固定种子匹配回归基准

## 来源与范围

- 输入生成器：`../helpers/match-regression.js`，版本 1，固定种子 `575`，共 3000 组。
- 修复前基准提交：`89a1d178f5f990feef04c2bd042e6b86e7fd4dce`。
- 基准 `danmu_api/apis/dandan-api.js` 的 SHA-256：`329622cde8f7a801eeafdfb6ebdbdead916f33e6205312488f8d990e53a67f95`。
- 输入矩阵 SHA-256：`499fd1851ba8947a6b9126077f53112448d8bd32915c9166403c791862f53c19`，按 `JSON.stringify(createMatchRegressionScenarios())` 计算。
- 1703 组旧命中必须保持完整响应不变；其余 1297 组仅允许白名单内的 13 组由未匹配变为已匹配，剩余 1284 组仍未匹配。
- 所有场景都严格检查 HTTP 状态、完整 JSON 响应、搜索关键词序列、详情处理次数、AI 调用次数及零真实网络请求。
- PR #465 引入 S00 特别篇语义后，524 个 `S00E*` 场景不再沿用旧版宽松命中（其中 301 个旧命中会改变），改由 `../apis/dandan-api.test.js` 的 S00 专项用例覆盖；其余 2476 个场景继续执行兼容性基准。

这是一份**兼容性基准**，不是正确性证明：旧 fallback 和 AI 分支原有的宽松行为也被保留。年份兼容的正确性、安全边界由 `../apis/match-year-compatibility.test.js` 单独覆盖。3000 组是生成场景，不代表 3000 部真实剧集。

## 运行

在仓库根目录执行：

```sh
node --test --test-concurrency=1 danmu_api/tests/apis/match-regression.test.js
npm test
```

正常运行只加载当前代码和固定 JSON，不启动子进程、不执行 Git、不加载旧代码，也不生成或覆写基准文件；浅克隆、源代码归档和无 `.git` 的环境均可使用。测试隔离进程环境、缓存和偏好，源与 AI 使用本地桩，真实 `fetch` 调用会使断言失败。

每组场景有独立的 `case-0000` 等子测试名，失败消息包含种子、零基场景下标和完整输入，方便复现。生成器修改导致输入哈希变化会直接失败，防止随机序列或共享夹具变化悄悄减少覆盖。

## JSON 结构

`match-regression-seed-575.json` 无损去重重复字段，解码不读取当前业务模型或当前输出：

- `responseTemplate` 保存共同 HTTP 状态及响应字段，`matchTemplate` 保存共同匹配字段。
- `titles`、`episodeTitles`、`types`、`urls` 为固定字典。
- `responses` 每行是 `[animeId, episodeId, titleIndex, episodeTitleIndex, typeIndex, urlIndex]`；`null` 表示 `isMatched: false, matches: []`。非空行还原为单个匹配结果。全部字段均参与深度相等断言，多余字段也会失败。
- `calls` 保存固定的搜索关键词序列、详情/AI/网络调用计数。
- `baselineCases` 的数组下标就是 `caseIndex`，每行 `[responseIndex, callsIndex]` 指向旧版实际输出。
- `acceptedChanges` 每行 `[caseIndex, responseIndex]` 仅覆盖该场景的响应；调用计数仍必须等于旧版。白名单不能覆盖旧命中。

13 个允许变化的场景为：`584, 1092, 1108, 1190, 1212, 1252, 1416, 1480, 2292, 2570, 2774, 2894, 2924`。这些输入均由原矩阵生成，旧版返回未匹配，补偿后得到已验证的固定结果。

## 维护约定

本次基准一次性读取上述**固定提交**，在同一进程中用隔离桩分别运行修复前和当前匹配入口；确认 1703 个旧命中响应完全一致、13 个新增命中及所有调用次数符合预期后保存。重复字段压缩前后已做深度相等校验。

不要用当前 `HEAD` 或待测实现自动刷新旧预期。若未来明确需要改变旧行为，应在代码评审中逐项说明受影响的场景及新预期，保留原基准来源；补充正向正确性测试后再调整允许变化的列表及其计数。需要新增随机维度时应新增版本化矩阵，不要覆盖本组 3000 个输入。
