# CW08 总结报告：艺术节两件联合交付与局部换表改版

- **分支与提交**：`codex/cw-cw08` (`c2f93c2b5`) → `--no-ff` 合入 `codex/cw-workflow-main` (`09ed7560b`)，零冲突。
- **核心变动**（3 文件，+630/−9；零艺术节专属硬编码，`drive()` 零堆积）：
  - `src/main/workbench/execution/ExecutionEngine.ts`（+21/−7）：`executeWorkflow` 普通分支接通 `resolveLibraryWorkflow`，满足 CW06 全部 5 项接线清单（分离首次发现 vs 补选 `choices`、宿主持有原请求与真实 `Discovery` 对象且失败补选不覆盖有效回执、每次补选重读启用库与可选 `workflowMaterials`、直接启动 `ready.definition` 保留能力/权限/取消/归属检查、模型侧剥离内部 `sources`/`sourceDigest` 且启动后清空 `pendingWorkflowDiscovery`）。
  - `src/main/workbench/execution/studioExecution.ts`：导出 `libraryInputSchema` 与 `Discovery` 类型供 `ExecutionEngine` 复用。
  - `tests/integration/cw08JointDeliveryRevision.test.ts`（新建，606 行 / 8 项端到端测试）。
- **四类换表/故障场景与负例全覆盖**：
  1. 人工改报名页标题 + 移 SVG 徽章 + 重排表格 + 已报 17→16 → 仅刷新场次 A 余位 3→4，海报零写入零生图，手改与历史保留。
  2. 改日期 → 撤销 → 重做 → 授权保存 → 新 epoch 冷开 → 两件同步进退、冷开定位 B3/E3、旧导出件失效、离线 Chromium 实开独立报名页 HTML 与独立海报 HTML。
  3. 源表并发变化 + 同字段手改冲突 → 拒绝过期网页提交，不受影响海报沿用，保留基值 4 / 手改 9 / 期望 5 的差异与待交项。
  4. 未知图片作业回执 → 仅查原 `jobId` 不改名重发（供应商调用总计 1 次）；仅海报缺图时网页先交，共用图缺失时双件均不提交。
  5. 无法组合时记录版本冲突并回退原件工具分别交付；已暂停图拒绝接续修订且无可调度节点。
- **复验与评审**：
  - 宿主机复验全绿：`npm run typecheck` exit 0；7 套 **264/264 passed**（含真实离线 Chromium：`cw08JointDeliveryRevision` 8、`cw05InlineSvgPoster` 43、`cw06WorkflowDiscovery` 63、`cw07CandidateHandoff` 86、`cw04TableDrivenUpdate` 59、`cw03Cw04JointRevision` 2、`glxBindingsDialog` 3 单独运行）。
  - 独立只读 Codex 评审（`CW08\codex-review-r1.md`）：**首轮 `总体结论：PASS`**。
- **已知边界（非阻断）**：
  - 桌面构造方 `ExecutionDesktopService.ts:212–214` 尚未注入 `workflowMaterials`；当前验证范围到 `ExecutionEngineOptions.workflowMaterials` 注入接口及测试宿主联合交付。
  - 模型回复、授权素材和供应商丢回执由本地离线夹具控制，零在线/付费调用。
