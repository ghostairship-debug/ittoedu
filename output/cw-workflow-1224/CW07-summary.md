# CW07 总结报告：V2 `reviewFor`/`continuesFrom` 候选交接（瘦身定版）

- **分支与提交**：`codex/cw-cw07` (`b1544be9d`) → `--no-ff` 合入 `codex/cw-workflow-main` (`a2c906ec3`)，零冲突。
- **核心变动**（10 文件，+1,820/−40；`AgentFileText.ts` 零改动，`drive()` 未堆砌业务逻辑）：
  - `src/main/workbench/execution/workflowPendingTargets.ts`（新建，**593 行**）：按创作平台真实威胁模型，从 V2 图与原回执推导待交目标（`workflowPendingTargets`），提供 `checkCandidateLinks`、`bindCandidatePlan`、`candidateDocumentBinding`、`checkCandidateRevision`、`checkCandidateDispatch` 与 `published`/`passedCheck`/`superseded`/`workspacePreview`。
  - `src/shared/workbench/workflow.ts` & `workflowGraph.ts`：`reviewFor` / `continuesFrom` 可选引用严格校验、规范化、持久化与无引用旧定义兼容。
  - `src/main/workbench/execution/ExecutionEngine.ts`（+21/−11，零 `lineageDocumentPaths`、`drive()` 零堆积）：接通候选修订证据、`checkCandidateDispatch` 与 2667/3251/6419 冷开零重发/显式续作及历史 `task.finish(partial)` 早退保留。
  - `src/main/workbench/execution/executionOutcome.ts`、`workflowExecution.ts`、`workflowRepair.ts`、`LangGraphWorkflowHost.ts`、`AgentFileService.ts`（复用 `resolveFileCreation`）。
  - `tests/integration/cw07CandidateHandoff.test.ts`（新建，**1,110 行 / 86 例**）。
- **瘦身与复验记录**：
  - 方案 B 瘦身：`workflowPendingTargets.ts` 由 **1,518 行 → 593 行**（−61%），测试由 **2,998 行 / 233 例 → 1,110 行 / 86 例**（−63%），移除反恶意旧宿主篡改历史图与反恶意模型多跳污点追踪。
  - 瘦身评审抓出并修复 3 项真实协作链路缺陷：B1 无 `path` 句柄读取手改/升版漏拦、B2 `detail:'object'` 干净 HTML 缺独立 `epoch/revision` 误判过期、B3 `repairWorkflowChecks` 替换失败候选后 `retainBranch` 未追踪重定向必检（仅 +13 行修复）。
  - 宿主机复验全绿：`npm run typecheck` exit 0；`cw07CandidateHandoff` 86/86、`g20AgentFileTools` 79/79、`langGraphWorkflowHost20261110` 7/7、`workflowCheckRepair20261110` 6/6（含 3 项真实 Electron 场景）；瘦身首轮已通过 `cw01EffectivePageDraft` 27/27、`cw03MaterialShortPath` 129/129。
  - 独立只读 Codex 复审（`CW07\codex-review-slim-r2.md`）：**`总体结论：PASS`**。
- **已知边界（非阻断）**：
  - 创作平台假设宿主信任自身持久化记录与回执、模型为协作方；不覆盖恶意旧宿主篡改历史图/伪造回执、跨工具 `grep.query` 回显偷渡、或多跳 `save → backup → copy → rename` 静态污点追踪。
  - B1 跨文档 ID 场景在单测中由映射注入覆盖。
