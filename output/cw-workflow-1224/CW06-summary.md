# CW06 总结报告：工作流发现、补选锁定与材料校验

- **分支与提交**：`codex/cw-cw06` (`16636160e`) → `--no-ff` 合入 `codex/cw-workflow-main` (`357ca483f`)，零冲突。
- **核心变动**（5 文件，+1275/−81）：
  - `src/shared/workbench/workflowDiscovery.ts`（新建）：公开字段与图片授权快照绑定、有序消费端映射、`contents` 跨目标同版内容漂移校验，拒绝 `$ref` / `$artifact` 图引用保留键。
  - `src/main/workbench/execution/studioExecution.ts`：`WeakMap` 发现快照锁（`resolveLibraryWorkflow`）、不可变原始请求与候选范围核对、补选仅接受显式版本化 `id@version`；`libraryTool.description` 仅暴露 `goals/shared/choices`。
  - `src/shared/workbench/workflowComposition.ts`：未确认共享操作不入图/不占槽；整包先做可用性预览（含模板展开 `studioBoardPlanSchema` 16000 字符上限校验），可行整包保留展示位并在所有被覆盖目标同步展示，单件完整联合预览复用共享检索延迟装配（`takeCompleteSingles`）；正式发布文件优先、其次非文件主成果（兼容 `deliver:false` 辅助 HTML）。
  - `src/shared/workbench/studioPlan.ts`：配合发现与材料绑定字段约束。
  - `tests/unit/cw06WorkflowDiscovery.test.ts`（新建，63 项测试）。
- **复验与评审**：
  - 宿主机 R7 全绿：`npm run typecheck` exit 0，4 套 **212/212 passed**（`cw06WorkflowDiscovery` 63、`workflowComposition` 10、`studioPlan` 10、`cw03MaterialShortPath` 129）。
  - 独立干净只读 Codex 评审 R7：`PASS`（18/18 项全绿、零阻断）。
- **CW08 必接项（已按规划边界登记）**：
  - `ExecutionEngine.ts:1576` 普通工作流入口接入 `resolveLibraryWorkflow`（宿主持有原始请求与真实发现对象、真实 `WorkflowMaterialLookup`、仅使用 `ready.definition`、启动后清理补选状态）。
