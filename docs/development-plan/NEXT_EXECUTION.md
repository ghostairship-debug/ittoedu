# 下一轮开发与新窗口启动

[当前状态](CURRENT_STATUS.md#接手现场) · [实施方案](INTERACTIVE_CREATION_PLAN.md) · [启动提示词](#launch) · [资料归档](../archive/README.md)

<a id="active-frontier"></a>
## 现在先做什么

**桌面体验专项已交付本机候选版 13。** [试用与发布建议](benchmarks/ux-release-1227.md) · [十小时方案](UX_RELEASE_PLAN.md)。打包代码 `29acc65691a3`，工作树 `codex/ux-release-1227`。建议 Windows x64 目录版进入发布准备。未发布、未合并主线，不自动重启专项。下方交互创作与模型对照单独安排。

2026-12-26 [第六批](INTERACTIVE_CREATION_PLAN.md#batch6)完成[同题对照](benchmarks/interactive-comparison-batch6-1226.md)后暂停。试用入口为 `output/interactive-1226-batch6/启动果铃工作台.cmd`，前五批保留。第三批《南栀窑·釉色试片架》和第五批《拾味冰铺》的中断请求及依赖不重放，已停止的《萤火晚安》不续跑。不自动开发、实发或发布。

有新的用户委托时，先核对当前稿、[已结与未知请求](CURRENT_STATUS.md#已结请求不重发)和具体失败动作。交互内容的可选观察按需要使用。保留用户手改、先前回执和未变化的验收结果。普通聊天、多文件续改的往返成本仍可优化，有实际任务和明确取舍时再做[定向验证](INTERACTIVE_CREATION_PLAN.md#accept)。

### 当前决策及重开条件

- [通用预编排](../../DEVELOPMENT.md)负责接好当前稿、材料、运行、观察、修改和交付。交互内容包只补可选能力。若移除该包就无法完成通用过程，先修公共入口。
- 按作者选择传原件、并行和验证。避免以减少生成代码为由重新引入私有创作框架、预制玩法或强制分工。缓存看可复用前文的实际命中，费用看三类用量加权，等质再比时间。
- [GLX v2](GLX_V2_EXECUTABLE_PLAN.md)保留标准文件工作区、`.guoling/` 工程关系与 `.glx` 作者工程。独立网页可直接编辑。只有实际缺陷或新需求触及相应边界时才调整。旧工程迁移顺序、实验排期和人员分工均已结束。
- 连续两次局部修订仍未推进原委托，先查原始输入、当前版本和第一个错误结果。既有样稿仅供复现。禁止按样稿词句、动作时长或 DOM 结构加分支。

### 按需证据索引

| 要核对的判断 | 证据 |
|---|---|
| 普通聊天实际走了哪条路 | [旧版 579 次请求](benchmarks/creation-live01-1226.md) · [首次入口调整](benchmarks/creation-default-1226.md) |
| 返修后是否仍节省用量和时间 | [预编排与内外部对照](benchmarks/creation-prearranged-1226.md) · [同稿跟进](benchmarks/creation-handoff-1226.md) |
| 观察、定位和手改能否一起用 | [集成实测](benchmarks/creation-integration-1226.md) · [编辑回归](EDITING_REGRESSION.md) |
| 作者工程与跨端交付验到哪里 | [GLX v2 集成](GLX_V2_INTEGRATION.md) · [早期失败](GLX_V2_G27.md) · [旧目标去向](ai-native/10-decisions.md#goals) |

<a id="后续产品能力扩展"></a>
<a id="当前批次office-接完整"></a>
检查点引用的旧章节“后续产品能力扩展”和“当前批次：Office 接完整”可在 `git show d5ecef854:docs/development-plan/NEXT_EXECUTION.md` 中按标题查询。两项均为历史记录。

<a id="launch"></a>
## 新窗口启动提示词

第六批已结束。[长程优化与原生 Codex 对照方案](INTERACTIVE_CREATION_LONG_RUN.md)待用户启动。仅在用户明确发出[长程启动提示词](INTERACTIVE_CREATION_LONG_RUN.md#start)或等效委托后执行，当前保持暂停。

其他具体委托可复用下面的交接说明。

```text
请在 D:\果铃工作台 按 AGENTS.md 和 DEVELOPMENT.md 接手。先看 docs/development-plan/INTERACTIVE_CREATION_PLAN.md#batch6 和 CURRENT_STATUS.md 的已结请求。以本次具体委托和实际当前稿为准，保留手改。沿用账号、费用和发布边界，已结请求不重发，未知副作用不重放。
```
