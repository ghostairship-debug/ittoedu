# 接续入口

更新：2026-11-05，Asia/Shanghai。本轮 AI 创作体系的高价值开发和实际验收已收口。先看 [CURRENT_STATUS](CURRENT_STATUS.md)、[真实比较汇总](../../output/ai-creation-efficiency-20261105/comparison-summary.json)与 [最终构建身份](../../output/ai-creation-20261105/build-facts-final.json)。不要把检查点旧任务的自动 nextAction 当作当前待执行命令。

## 恢复时先核对事实

1. 使用工作区 `ws_96838155f7`、设备 magicbook0923、目录 `D:\果铃工作台`。先读现有规范和检查点，执行 reconcile / goal-audit，领取已存在的进程回执，不盲重放模型、安装或 UI。
2. 产品源提交 `c8f68b0d90d1567462f16a8bed0b55267a6e162b`；最终 buildId `2026-11-04T20-56-10-326Z-c8f68b0d90d1`。后续只更新验收及状态的提交不改变该应用身份。源码与实际构建逐文件摘要有独立清单。
3. 实际效率对照对应较早冻结构建 `3305f933`，并非最后失败诊断窄修的再测结果。原始请求、子树、成果、截图和失败分别保存在 `output/ai-creation-efficiency-20261105/`；不要修改原证据来适配新结论。

## 后续产品能力扩展

后续任务 `AI-CREATION-FOLLOWUP-20261105` 保持 pending，G15 保持 partial。下一批应围绕以下实际问题选择有信息增益的小任务，而不是重复整轮测试以积累 PASS：

- **相当质量后的稳定效率。** 目前 GLX 成品保有独立原生对象和完整 Source，但视觉组织、表格细节和交互主题整合仍逊于本次 HTML。先选定可比较的质量验收，再增加少量不同结构的真实任务；不把一次 272.557 秒当成稳定性能或费用承诺。
- **有效原生并行。** 本次显式多 Agent 慢 36.8%，父任务没有在子任务运行时完成实质内容写入。选择确实独立、足够重且可被直接采用的交付再检验；保留真实模型、并发重叠、文件/文本采用和全树耗时。简单任务无需强行委派。outputs 必须声明实际文件；无工具纯分析已有 readonly 报告路线，但不把它冒充完整原生子运行。
- **组件装配的真实采用。** 当前页配方和 typed 测量能力已通过正式路径验证，但本次模型没有采用整页测量装配，多 Agent 最终还删除配方交互后写 HTML。继续研究模型为什么选择该路径，优先减少接口与发现成本，不按样本增加提示规则。
- **一次热导航失败。** 原现场 p1 未切 p3，无 pageerror；同文件重开/activation 交错只是候选。保存产物热冷通过，后续 5 次有限探针未复现。若再遇到，先保留点击路径、文档/编辑器状态与实际时序；不要取消版本/activation 守卫或用 sleep 掩盖。

## 历史证据的当前版本复验

`AI-SOURCE-EVIDENCE-REVALIDATION-20261105` 保持 pending，链接 G02/G04/G05。仅四项旧验收因 `ExecutionContextProjection.ts` 改变而失配：first-qualified、local-edit、center-wrap-capability、narrow-context。原 text/requires/assertions/reviewRequired、目标与证据不变；历史通过保留，当前版本未复验。不把源码身份失配当成已证功能回归，也不把本轮不同场景拼成原条件的因果对照。其余证据按原范围保留。

后续按原条件进行有针对性的验证：G02/G05 要有可归因的同条件成本与保全证据；G04 要完整检查双侧字形几何、动态尺寸、History 和保存冷开。先利用已有材料界定缺口，不自动重放历史命令或重复付费模型。

## 保持的产品边界

继续使用单 DocumentSession writer、COW/CAS 和实际权限/读版本约束；对象独立性、自由布局、完整 Source、局部参数编辑以及错误作者草稿均保留。运行态不写回作者数据，停止或迟到任务不得越权采用。

新实际验收仍用 GPT OAuth GPT-6 Luna。主开发与独审继续使用 ChatGPT 原生子 Agent，不以本机 Codex、Claude Code 或 TeamRouter DeepSeek 替代；保持用户日常模型及并发配置。无新增产品方向决策需要用户处理。

本轮无待执行模型或 UI 任务，不为最后的字段合同/错误诊断修正重新付费跑全套。未 push；不自动发布、重打或重装旧 Office 包。旧 IME、第二设备与复杂排版条件按历史目标 continuation 保留，不能从旧任务标签自动开工。

未知 `$null`、`'src`、`sim.locator('#orders').innerText()`、用户提供的根实施方案以及既有 G14 文档保留原状。当前状态替换前的文本快照存于 `output/ai-creation-20261105/*before-closeout`，原件及所有失败记录不清理。
