# 历史资料与恢复

本页收录已退场资料的原路径和 Git 版本。当前开发从[接手现场](../development-plan/CURRENT_STATUS.md#接手现场)进入。需要新开会话时用[启动提示词](../development-plan/NEXT_EXECUTION.md#launch)。这里的旧指令、分工、实验排期与当时授权只供查证。

## 2026-12-29 Antigravity 探索与集成

[两项后续建议、原始实验和恢复方法](antigravity-1229.md)记录了如何避免验收驱动持续抓帧干扰计时，以及如何区分原稿已有的滚动和改后新增的遮挡或触控退化。[三条历史验收记录](antigravity-checkpoints-1229.jsonl)保留原始证据路径。缓存与交稿回执已随 `9a1662277` 合入主线，探索包只供查证。

## 2026-12-28 工作树整理

[12 月 25 日的 25 条验收记录](workflow-checkpoints-1225.jsonl)保留了原任务、测试结论和证据路径。前 4 条来自 `wf-presets-1225`，后 21 条来自 `wf-dispatch-1225`。其中的 `verified` 只适用于当时的版本。实算成文和多件交付已在主线提交 `71c951f56` 中整合。[单页画布实验](workflow-game-1225.md)在普通对话中未显示稳定收益，保留原始对照，未启用实验框架。其他研究线的取舍见[创作工作流收口](../development-plan/benchmarks/harness-closeout-1228.md)。

本机可用 `git for-each-ref refs/archive/20261228` 找回原分支和工作树。两棵工作树的未提交内容随 `worktrees/wf-dispatch-1225` 和 `worktrees/wf-presets-1225` 保存。10 月的编辑、导出和文档补丁见同目录下的 `authoring-tool-mechanics`、`authoring-tool-mechanics-before` 和 `creation-patches`。普通克隆不包含这些本机引用。

本机 `docs/archive/local/evidence/worktrees-20261228/` 保存验收脚本仍加载的两份构建、分镜源码和改路径前的脚本。原 `D:/guoling-wt/_runs` 下的四轮 GLX 验收资料移至其中的 `glx-v2-runs/`。旧回执中的路径保留原样。

<a id="docs-1226"></a>
## 2026-12-26 文档归档

**整理前的完整版本是 Git 提交 `0e690dcb6`。** 从工作目录移出 27 份旧文档，其余有历史入链或脚本依赖的资料按原路径归档。保留原提交中的原文和目录关系，不再保留另一套活动入口。下表缩写的开发目录指 `docs/development-plan/`。

| 资料 | 原路径与范围 | 份数 |
|---|---|---:|
| 早期 GLX 方案、提示词与复盘 | 开发目录下的 `GLX_COMPLEX_EDITING_HANDOFF.md`、`GLX_CREATION_PHASE_1.md`、`GLX_DEEP_FUSION_RESEARCH*.md`、`GLX_FUSION_PROMPT.md`、`GLX_NEXT_CREATION_ARCHITECTURE.md`、`GLX_PHASE_2_HANDOFF.md`、`GLX_PHASE_2_PROPOSAL.md`、`GLX_PRECISE_EDITING_HANDOFF.md`、`GLX_PROGRAM_TAKEOVER_RESULTS.md` | 10 |
| 旧工作流方案和交接 | 开发目录下 `CREATIVE_WORKFLOW_*.md`、`ULTRA_HANDOFF_20261219.md` | 5 |
| 内置 Agent 与 ACP 专项 | `docs/reference/` 下的 `builtin-agent-1220.md`、`builtin-agent-minimal-1221.md`、`builtin-agent-turns-1221.md` | 3 |
| 旧产品交付、基线与创作方法 | 开发目录下 `20261020-glx-work-containers/CAPABILITY_HANDOFF.md`、`20261026-product-execution/RESULT.md`、`20261028-productivity-acp/RESULT.md`、`baselines/ARCH_0_PERFORMANCE.md`，另有 `docs/creative-production/METHODOLOGY-2026-10-20.md` | 5 |
| 无现行引用的旧提案和启动语 | 开发目录 `roadmap/` 下的 `1.4/FONT_ASSET_CONTRACT_PROPOSAL.md`、`1.7/CHART_DIRECTION_CONTRACT.md`、`1.7/SHAPE_GEOMETRY_CONTRACT.md`、`1.8/FIRST_BATCH_PROMPT.md` | 4 |

在仓库根目录执行以下只读命令。第一条列出该次整理退场的原路径，后两条分别查看旧方案与整理前的现场。

```powershell
git -c core.quotepath=false log -1 --format= --diff-filter=D --name-only --grep="整理果铃开发与使用文档" 0e690dcb6..HEAD -- '*.md'
git show 0e690dcb6:docs/development-plan/GLX_PHASE_2_PROPOSAL.md
git show 0e690dcb6:docs/development-plan/CURRENT_STATUS.md
```

### 留在原处的资料

- 本机旧复核报告仍指向 11 份 GLX 和内置 Agent 文档。保留其原路径、历史结论和被引用的位置。[阶段划分](../development-plan/GLX_AGENT_AUTHORING_HANDOFF.md)与[五层目标](../development-plan/GLX_RECURSIVE_GOAL.md)只留下查证所需的背景。原有开工指令均可在 `0e690dcb6` 查阅。
- [1.1–2.0 路线图](../development-plan/roadmap/README.md)、保全基线与历史规格仍有脚本按原位置读取。[11 月 2 日审计](../../果铃工作台-目标偏移审计与开发纠偏方案-2026-11-02.md)与[执行结果](../development-plan/20261102-goal-correction/RESULT.md)是已签收的独立验收原件，原文不改。[五层规格](../development-plan/GLX_RECURSIVE_DEVELOPMENT_PROPOSAL.md#modules)、[验收口径](../development-plan/GLX_RECURSIVE_EXECUTION_HANDOFF.md#当前执行口径)和早期实测仍被检查点引用。各自的结论限于当时范围。
- [旧工作流实测](../development-plan/WORKFLOW_HARNESS.md#implemented)、[12 月 26 日前轮联审](../development-plan/CREATION_EXECUTION_1226.md#review)、[对照与同稿实测](../development-plan/NEXT_EXECUTION.md#按需证据索引)便于查证首次失败、用量和真实交付。正文中指向本机 `output/` 的附件常未入库，换机后需原始工作区。缺失的附件不能凭报告还原。
- [GLX v2 架构](../development-plan/GLX_V2_EXECUTABLE_PLAN.md)与现行合同仍适用。创作参考与作品、安装用技能及其生成副本、测试输入和第三方许可各随使用处维护。

## 历史原文

以下为 2026-12-15 及更早的本机归档。

| 需要的内容 | 本地 Git 位置 |
|---|---|
| 整合后的完整源码、创作案例、旧测试和研究文档 | 标签 `archive/integrated-20261215` |
| 合并开发树之前的主目录 | 标签 `archive/before-consolidation-20261215` |
| 附加工作树各自的最后状态，含单独保全的改动 | `refs/archive/20261215/worktrees/<名称>` |
| 原有开发分支及其提交 | `refs/archive/20261215/branches/<原分支名>` |
| 第六至八轮创作对照 | `refs/archive/20261215/worktrees/creative-leverage-r6` |
| 历史交付物、代表稿与独立实验样本 | `refs/archive/20261215/creative-deliveries`、`refs/archive/20261215/retired-worktree-samples` |
| 旧压缩包中独有的源码、课件、补丁和恢复索引 | `refs/archive/20261215/historical-sources` |
| 深蓝之下的历史样例包 | `refs/archive/20261215/reference-bundle` |
| 10 月 6 日保全的历史工作树 | `refs/archive/20261006-main-consolidation/` 下的引用 |

在项目根目录按需查看，以下命令不会切换分支或覆盖工作文件。

```powershell
git for-each-ref --format="%(refname) %(objectname:short)" refs/archive/20261215
git show archive/integrated-20261215:docs/development-plan/NEXT_EXECUTION.md
git -c core.quotepath=false ls-tree -r --name-only refs/archive/20261215/creative-deliveries
```

需要导出原件时，可对选中的引用和路径使用 `git archive`，输出到新位置。归档引用仅在本机，普通远端克隆不包含这些引用。已清理的临时构建、调试副本和旧运行日志没有全量归档。历史文档中的绝对路径、测试结果和授权只适用于记录当时。

## 本机恢复资料

存在未保存内容、未决写入或绑定不明的恢复记录及其关联文件沿用原位置，未提交用户配置。保留的 `docs/archive/local`、`output`、`scratch` 仍可能含此类记录。清理时区分运行日志与文档恢复数据，勿按目录年龄整批删除。
