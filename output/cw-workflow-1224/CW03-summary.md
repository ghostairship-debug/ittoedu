# CW03 验收摘要（两图 + 公开字段短路径装配）

- **任务 ID**：`CW03-MATERIAL-SHORT-PATH`
- **提交与合入**：`codex/cw-cw03` `adabfd94e` → 无冲突 `--no-ff` 合入 `codex/cw-workflow-main` `d50895bd6`（23 文件，+2497/−190；`ExecutionEngine.drive()` 零 diff，已跟踪测试零 diff）。
- **独立复评**：R1–R12 全新干净只读 Codex 复评，**R12 终审 `PASS`（零阻断）**。
- **核心改动**：
  - 新增领域模块：`src/main/workbench/execution/materialHandoff.ts`、`src/main/workbench/execution/materialPageChecks.ts`、`src/shared/workbench/studioMaterials.ts`。
  - 接线与边界加固：两图 PNG（含完整 `IEND` 校验）与工作簿公开投影（`场次`/`日期`/`容量`/`已报`/`余位`）单次短路径装配，产出供 CW04 消费的 `cw04Handoff`；私有列隔离、父模型压缩/续接/`task.note`/历史缺失/`fileContext`/兄弟节点隐私投影与协议信封保护；旧作业截断冻结需求冷恢复 `unknown / false`；外链 CSS/JS（含 `image-set()`、转义、注释、复合背景、跨脚本 classic/module/eval/解构）占位符封存与打包拦截；CSS `@layer` 层序、`!important`、`:scope` 与 `:nth-child(... of ...)` 静态可见性校验；`strict=false` 严格对齐 CW02.5 基线。
- **宿主机验证**：
  - `npm run typecheck` → exit 0。
  - 合并前：`cw03MaterialShortPath` **129/129**、`cw025DualSlotAssets` **81/81**、`ordinaryExternalSources` **20/20**、`studioPlan` **10/10**、`nativeWorkflowWorker20261110` **9/9**、`g20ConversationHistoryIndex` **8/8**、`imageResultSources` **3/3**、`auditAllHtmlResources` **20/20**。
  - 合并后联合回归（`cw-workflow-main`）：既有 9 套 **439/439 passed** + 同稿联验 `cw03Cw04JointRevision.test.ts` **2/2 passed**（合计 **441/441**）。
- **遗留边界**：占位符检查定位为常规非混淆 HTML/CSS/JS 的静态 AST 检查，而非恶意 JS 运行时沙箱（`Reflect`/`Proxy`/动态字符串拼接等元编程绕过不在阻断范围）；CSS 可见性为静态装配校验，非完整真机渲染引擎。
