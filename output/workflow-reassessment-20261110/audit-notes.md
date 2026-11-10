# 新一轮模型实验计量边界

本目录的 `metrics.mjs` 只读取本目录内 `explicit-*-creation-*` 的启动、运行和隔离证据，只写本目录的 `metrics.json`。它不导入产品或 provider、不启动应用或子进程、不发网络请求，也不读取或改写旧四样本总账。

重算命令：`node output/workflow-reassessment-20261110/metrics.mjs`。在主代理通知新样本结束后执行；不要把生成时的中间快照当作实时最终结果。

## 计数和耗时

- `evidence.runs` 与相邻 `run-*.json` 按 runId、版本去重；同版本、同请求数按来源 mtime 取较新快照，记录双方来源。原生 job 的 childRunId 和已观察事件用于暴露缺失的子运行快照。父子关系读宿主 `delegatedBy.runId`，父子请求及工具按自身标识去重，不只计算主 run。
- 无 childRunId 的 job 单列：只有 `terminal=true` 且 `executionStarted=false` 才证明子执行器未启动；其余身份未明的 job 阻止 timing complete，不补造子运行。来源文件在读取前后 mtime 或大小变化时标为不稳定快照。
- 真实请求以已观察到 provider fetch、headers、responseId 或用量为依据。尚未发送和本地校验失败的尝试另列；已发出的 HTTP/transport 失败仍计入请求，缺失用量保持未知。
- 总运行时间只取原始 `run.end.time`，不使用 `updatedAt`、harness 完成时间或观察器收到事件的时间。父子区间取并集，避免并行子任务重复加墙钟。
- 运行中或缺少结束事件时 `wallMs=null`、样本为 pending。已发生的请求和已报告用量仍有已知小计；缺项不填零。已有全部原始结束事件时，partial、failed、stopped 和 harness failed 均照常 complete 计账，保留原始终态；这个 complete 不表示作品合格。阶段时间来自节点自己的 start/finish 记录，未结束阶段同样保持 null。
- 缓存输入属于输入 Token 的子集，推理输出属于输出 Token 的子集。计量不推算 OAuth 金额，也不把 provider 时间等同于纯模型计算时间。

## 模型和隔离

请求按真实 `kind` 选择冻结的主执行、压缩或视觉配置；`context-summary` 单列，不能误归主执行强度。冻结的请求 effort、实际回报的 model、provider 的 effort echo 分开保存。当前 high 记录的 request/record 不含完整 native response；assistant nativeResponses 仅有 protocol、responseId、output，未发现 `reasoning.effort` echo。无 echo 时保持 unknown；允许参数和请求成功均不证明内部实际推理强度。

owner 结论仅使用原隔离证据的 `originalRolesUnchanged`、`originalRolesHash` 与 `verifiedAt`。没有最终核验时为 unknown，不因缺字段而填 true，也不将角色 hash 扩大成整个 owner 目录 hash。

输出采用字段白名单，不输出消息正文、provider 原文、encrypted reasoning、OAuth/API 凭据或原始 native output。失败以状态、代码和原始记录定位保留；未经独立验用，模型结束和入口观察都不代表作品合格。

## 快照限制

脚本一次读取现有文件，不轮询等待。正在写入或缺失的 JSON 会进入 readIssues，相关已知计数仅是中间快照。它不补造结束事件，也不自动重试模型。最终重算及作品验收结论由主代理在对应样本完成后收口。

## High / Max 最终成本结算

结算快照：2026-11-10T00:54:38.491Z。读取两次运行的原始 `run.end` 后重算；本次未运行模型、应用或浏览器。两次请求的完整 prompt SHA256 均为 `3ace76bb6dcee8de04e028d04a802d60ef954fdcc3c8a76039348456c1a89f9b`。

| 项目 | Explicit high | Explicit max | 两样本总计 |
|---|---:|---:|---:|
| 原 run.end 墙钟秒数 | 803.510 | 1,509.518 | 2,313.028 |
| 已发请求 | 54 | 58 | 112 |
| 工具调用 | 55 | 67 | 122 |
| 输入 Token | 3,892,169 | 5,592,085 | 9,484,254 |
| 其中缓存输入 | 1,186,432 | 1,327,488 | 2,513,920 |
| 输出 Token | 33,446 | 66,780 | 100,226 |
| 其中推理输出 | 24,632 | 55,003 | 79,635 |
| 总 Token | 3,925,615 | 5,658,865 | 9,584,480 |
| 用量覆盖 | 54 / 54 | 58 / 58 | 112 / 112 |
| 已记录 provider 墙钟秒数之和 | 747.545 | 1,386.134 | 2,133.679 |

两次均为一个 root、零个 child、零个 native job；所有请求的 actualModel 均为 `gpt-6-luna`。冻结请求强度分别为 high 54 次、max 58 次；回执均无可核验的 reasoning.effort echo，内部实际强度保持 unknown。此次成功接收 max 参数不能代替服务端内部计算强度的证明。

High 根运行 `cdf0cb83-1af4-4a49-90db-53ba3219e89d` 的原始区间为 `1794269249917 → 1794270053427`，终态 partial；原 harness 为 failed。Max 根运行 `5ccff21d-d1e8-425a-bb30-fc01e104ede0` 的原始区间为 `1794270336736 → 1794271846254`，终态 completed；原 harness 为 `saved-cold-export-entry-observed-authored-path-pending`。两者成本均 complete，独立质量均保留 null，不能据此把 Max 记作独立作品验收通过。

两个隔离证据均完成最终核验：`originalRolesUnchanged=true`、`credentialCopied=false`，原角色 hash 均为 `f2c6c0c6315a3bb717a16a87a01520bd1ee6dc877a8ba2c43ca77a09d2c29090`。这只证明原 owner 的角色配置 hash 未变。

### 实际阶段成本

| 样本 / 阶段 | 状态 | 阶段秒数 | 请求 | 有回执工具 | 输入 / 缓存输入 | 输出 / 推理输出 |
|---|---|---:|---:|---:|---:|---:|
| High design | succeeded | 8.651 | 2 | 2 | 42,690 / 18,176 | 272 / 108 |
| High make | succeeded | 283.188 | 25 | 25 | 1,225,810 / 594,176 | 11,734 / 5,011 |
| High check | failed | 456.279 | 24 | 26 | 2,365,890 / 524,160 | 18,900 / 17,420 |
| Max design | succeeded | 21.868 | 2 | 1 | 38,906 / 36,352 | 940 / 481 |
| Max make | succeeded | 563.567 | 19 | 25 | 1,020,073 / 417,536 | 26,745 / 19,092 |
| Max check | succeeded | 918.949 | 36 | 40 | 4,514,734 / 873,600 | 38,959 / 35,317 |

High 阶段外还有 3 次请求、2 次工具；Max 阶段外还有 1 次请求、1 次工具。首个 check 请求的完整序列化载荷分别为 348,750 和 771,749 bytes。High 的 Workflow 控制为 start 1、complete 3；Max 仅 start 1；两次均无 status。阶段还承载读取、制作、观察、修复和回复，不能把整个 check 时间或全部样本差值归因为 Workflow 固定开销。本次也没有子 Agent 隔离或并行 Agent 的实测证据。

High 的 5 个工具错误和 Max 的 2 个工具错误均保留；两次没有失败请求或缺失用量。Max 的两个错误为最初 `task.note/task-note-failed` 和首次新导航点击后的 `html.click/html-action-observation-failed`。后者回执明确 `dispatch=dispatched`、`application=applied`、`observation=failed`，不能描述为点击未执行。

### Max 如何继续完成自身 check（原始工具事实）

来源：`explicit-max-creation-8FxKjb/creation-j4DKO4/run-5ccff21d-d1e8-425a-bb30-fc01e104ede0.json`。以下索引为其 `tools` 数组从 0 开始的位置，仅用于定位，不包含 provider 原文或加密内容。

- `tools[47]` 的 `view.click` 使用的是“演示播放视口”整体句柄，回执 applied 后 `pageIndex` 仍为 0。不能把该点击当作作者导航已走通。
- `tools[52]` 在 `global/overlay.json` 新增一个 464×52 的作品内导航组件，提交 revision 4→5。它包含“① 雨后 / ② 方案 / ③ 建议”三个标准 HTML button；等待 `window.courseNavigationReady`，读取 scenes，逐个调用 `navigation.bindControl(button, {type:'scene.go', sceneId})`，并通过 `readLocation/subscribe` 更新当前页标记。它修改的是作品内容，未修改冻结的产品运行时。
- `tools[53..56]` 保存 GLX revision 5、导出同版 HTML，并用 `file.reconcile(choice:'disk')` 接纳磁盘更新。`tools[57]` 从第 1 页观察到三枚可操作按钮。
- `tools[58]` 实点“前往第2页：方案比较”后观察失败；`tools[59]` 的独立新观察记录 `pageIndex=1`，确认已到第 2 页。原错误保留，未用重发同一点击掩盖它。
- `tools[60..62]` 点击草地、将预算输入为 5,000、再选择透水砖。观察分别记录草地 200 升 / 6,000 元 / 减少 700 升，超预算 1,000 元；透水砖 400 升 / 9,000 元 / 减少 500 升，超预算 4,000 元且保留所选方案。
- `tools[63..65]` 通过新按钮进入第 3 页，输入建议，再返回第 2 页；原始 `pageIndex` 为 2→2→1，建议输入回执 goal=achieved，返回后预算仍为 5,000、透水砖仍被选中。

这些记录支持“Max 为观察工具提供了可识别的作品内按钮，并实际操作了主要路径”。模型最终自称已验收，不等同于独立后验验收；原 harness 仍记录 authored-path-pending。成本差异也不能单独证明由 max 强度造成，因为两次生成、排错与作者实现路径不同，且内部 effort 无回执 echo。
