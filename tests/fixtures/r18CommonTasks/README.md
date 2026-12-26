# 常规任务历史输入（r18-common-tasks-v1）

[definitions.ts](definitions.ts) 保存 2026 年 9 月 12 日冻结的 60 项任务定义，其中 20 项为核心任务。文件记录的是输入、预期结果和计分规则，未记录 AI 执行成绩。

## 查阅任务

- `COMMON_TASK_SET` 保存当时的环境、计分规则、共同保持条件和 I01 原失败会话的来源。I01 的本机路径和选区只用于追溯原样本，简化输入无法证明原失败已修复。
- `CORE_TASK_IDS` 列出核心任务。`R18_COMMON_TASKS` 保存各项的入口、变体、前提和预期行为。`taskInstruction` 组合变体前缀、原指令和导出选项。
- 原计分规则要求全部必选变体首次正确才计 1 分，缺包和其他阻断仍留在 60 项分母中。C01–C05 的组件前提、Q01 的实际溢出、Q02 的故意缺失素材都需结合当时的输入判断。Q04 的多种导出格式合计一项。

## 保留材料

| 文件 | 用途 |
| --- | --- |
| [三页呈现脚本](materials/confirmed-script.md) | L04 的固定输入，脚本中的确认仅为用例前提 |
| [红色抛物线](materials/parabola-red.svg)、[蓝色抛物线](materials/parabola-blue.svg) | 换图和图形编辑样本，仍由[混合历史测试](../../e2e/g20MixedHistory.spec.ts)和[画布生命周期测试](../../integration/g20M19CanvasLifecycle.test.ts)使用 |
| [红色视频](materials/motion.webm)、[蓝色视频](materials/motion-blue.webm) | 两份 320 × 180 的运动视频，仍由[任务恢复测试](../../integration/ni02RecoveredJobArtifacts.test.ts)使用 |

[视频生成脚本](generate-media.mjs) 记录了用 Edge 和 MediaRecorder 制作视频的方法。运行会覆盖上述两个视频，使用现有素材无需执行。

原 V9 输入生成器 `fixtures.ts` 和定义测试 `r18CommonTaskDefinitions.test.ts` 已退役，见 [GLX v2 测试迁移与退役清单](../../../docs/development-plan/GLX_V2_TEST_MIGRATION.md)。现有测试复用的是素材，无法据此推断 60 项任务的执行、保存重开、导出或教师验收结果。
