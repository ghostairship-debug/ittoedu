# 下一轮开发与新窗口启动

[当前状态](CURRENT_STATUS.md#接手现场) · [实施方案](INTERACTIVE_CREATION_PLAN.md) · [启动提示词](#launch) · [资料归档](../archive/README.md)

<a id="active-frontier"></a>
## 现在先做什么

2026-12-26 已完成方案。本轮实施从用户明确要求开工时开始。阅读、整理或转发文档本身不启动开发或实验。

**第一个交付物是可运行的整件作品和本机构建。** 按[首版可用标准](INTERACTIVE_CREATION_PLAN.md#usable)选择一份有真实材料、多状态和连续交互的陌生委托，从普通聊天进入。先确认整件卡在哪个动作，再按[并行分工](INTERACTIVE_CREATION_PLAN.md#work)同时接通相关能力。保留第一份可打开的版本。第二份从结构不同的外来工程开始，核实能否接手和再交付。

[交付节奏](INTERACTIVE_CREATION_PLAN.md#schedule)从实际开工计。核心动作可用即回到整件。只为会改变产品决定的问题做[定向验证](INTERACTIVE_CREATION_PLAN.md#accept)。先查[已结与未知请求](CURRENT_STATUS.md#已结请求不重发)，原实验不补跑。

### 当前决策及重开条件

- [通用预编排](../../DEVELOPMENT.md)负责接好当前稿、材料、运行、观察、修改和交付。交互内容包只补可选能力。若移除该包就无法完成通用过程，先修公共入口。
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

准备实施时，复制下框全文到本项目的新会话。

```text
请在 D:\果铃工作台 启动实施 docs/development-plan/INTERACTIVE_CREATION_PLAN.md。按 AGENTS.md 和 DEVELOPMENT.md 核对当前稿、任务板与已结回执，直接开发，保留已有成果和用户手改。

先交能用的完整版本。用一份陌生的综合委托从普通聊天开始，贯通材料、多文件创作、运行、真实操作与原生动态观察、定位、人工未存修改、AI 续改与局部返修、保存冷开和独立交付。再换一份技术结构不同的外来工程验证接手。优先修阻断整件的共因，单点可用就回到整件。

通用预编排是默认路径。首发只做一个可选的「交互内容创作」能力包，不按游戏、课件、创意艺术或科普分流。模型自由创作和判断，软件提供事实与确定性执行。可直接返回原件或用少量必要工具，自编排和通用 Agent 按需补位。禁止模板、样例特判和强制私有协议。

按机器承载能力并行开发与独立验证，共享文件由一人集成。先交可运行构建，再按需用 Sol、Astra 与同版通用 Agent、外部原生 Codex 公平对照，计入观察和返修至同等质量的总时间与 token。实验限时，不阻塞开发。沿用现有账号、费用和发布边界，已结请求不重发，未知副作用不重放。持续推进到方案收口，交付构建、可编辑原件、独立成品和实测结论，明确仍未验证的部分。
```
