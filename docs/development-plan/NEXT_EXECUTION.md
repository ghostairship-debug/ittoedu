# 当前开发入口

2026-12-21　[最高纲领](../../DEVELOPMENT.md#ai-native-最高原则) · [当前实证与未完项](CURRENT_STATUS.md) · [接续与恢复](AI_NATIVE_RECURSIVE_GOAL.md#restore) · [全部工作包](ai-native/README.md) · [独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)

<a id="active-frontier"></a>
## 现在先做什么

**2026-12-26　[预编排交付与含返修对照](benchmarks/creation-prearranged-1226.md)。** 默认沿用主创直接生成，单件已知目标尽量零工具，普通对话只需一个路径动作即可绑定新文件。按需展开自编排，不追求调用率。已实测的剩余成本集中在长原文生成和返修时反复读稿、试操作。后续按实际回执核查，保留完整材料、主动观察和自由退出，不加题材模板或常驻评审。历史批次不自动重发。

前版[首轮编排对照](benchmarks/creation-default-1226.md)只作历史参照。其中的首发推荐已撤下。

**2026-12-26　[联合评审方案](CREATION_EXECUTION_1226.md)本轮开发与对照已结。** 先看[已合入的产品能力](benchmarks/creation-integration-1226.md)及[同稿改版与返修结果](benchmarks/creation-live01-1226.md)。普通聊天继续由作者选择直接交件或编排。下一个有价值的开发问题是让已有明确目标、材料和当前版本的交付动作少一次不必要的取证或重复传输，按实际请求定位。不要按题材强制编排，不扩常驻评审。原批与历史实验均不自动重发。

### GLX v2 已结历史

以下保留 12 月 22 日的工程范围及历史分工，按已取得的实际结果查证。旧阶段和指挥安排不再启动新任务。

**2026-12-22 起，主线正式切换并冻结为 [GLX_V2_EXECUTABLE_PLAN.md](GLX_V2_EXECUTABLE_PLAN.md)（RFC v4），一路执行 Stage 0A → Stage 4 至终版。** 此前 12 月 21 日架构减法前五步已作为基底合入 `2541a96b6`，旧“停在第六步等待用户决策 / 暂停 HTML 解析与局部细化”的临时停点已由本次新授权取代。

1. **执行组织**：Antigravity 新会话担任总指挥与唯一主线集成者，高并发调度本机 `codex` CLI（独立 Git worktree、硬写域互斥）并行执行，经独立审查后串行合入 `main`。
2. **推进顺序（严守先立后破）**：
   - **Stage 0A**：先用零产品模型费用跑通 5 项核心产品假设原型（重复列表单项改重排、交互拖动实点热区同步、人机三方合并、零回放保存冷开含 22 页第 84 行模板源码映射、`project.edit` 最小原子事务双测）；
   - **Stage 0B**：并行摘核解耦（HTML 预览与模块编译、跨原件联动核心）、修复 `ResponsesTurn` 跨轮图片 Prompt Cache 前缀、Office 按需固定挂载 + 空白新建跃迁、回收遗留工作树 `c4a5`；
   - **Stage 1 → Stage 3**：依次落地受保护 `.glx v2` 信封加密容器与大媒体分块流式、`project.edit` 与跨原件联动、外接原生 Agent 实时未存稿协同、复合工程按需交付编译器与 `esbuild` 安全防扒导出、页面级能力与 HTML 直编收口、KaTeX/媒体迁移、工作流消费者迁移与统一 3 入口 / 3 出口 UI 壳；
   - **Stage 4**：确认全部现役消费者迁移验证通过后硬切口删除旧 `course-v10/v11` 遗产栈，完成终局三方对照与 G27 收口。
3. **现行模型费用授权（Owner 2026-12-22）**：Stage 0（0A + 0B）零产品模型费用；**用户已明确授权小额模型验证，无需在 Stage 1 停下等待请示，可在既有订阅额度边界内（禁止另购付费 API/积分/加购）连续推进至终版。** 既定已结请求与旧封存题仍不重发。

### 尚待验收的既有承诺

[主开发](AI_NATIVE_RECURSIVE_GOAL.md#rounds)与[独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)按实际差额接续。2026-12-22，原六项中 G02、G09、G14、G16、G24 已核定，G27 已完成[四组联合对照](GLX_V2_G27.md#echo)。本轮未证实稳定的跨题省工收益。

- **G24 已验。** [A2、P1](../../output/ai-native-ultra/author-current/A2与P1独立核定-1221.md)保留原范围。[面包节盲测](GLX_V2_INTEGRATION.md)中原作者遇到余量页字段定位失败，改为读取公开工作表。接手人可断模改订单，让余量与通知同步，撤销、重做、保存冷开后继续改并再交。[M3 独立复核](../../output/ai-native-ultra/bread-1222/review.md)保留原定位失败和并开限制。
- **手改来源与检索已局部修复。** 保留[三项行为回执](../../output/ai-native-ultra/source-identity-1221/source-identity.json)和[同稿接手](../../output/ai-native-ultra/source-identity-1221/同稿接手.md)。旧稿搜地点或 18 日整句曾[漏掉未接回手改](../../output/execution-checkpoints/1797848163123-d24ab02a/command.log)，[复验](../../output/execution-checkpoints/1797848220747-642fc5ac/command.log)两次都能取回并辨认恢复状态，无可写源码范围。合入专项分页变更时保留此行为。仅在相关实现变化或实际回归时核对受影响动作。
- **G09、G14 已验。** Windows 用户在桌面 PPT 中用系统拼音选中「你好」，形成一条人工编辑记录。保存、撤销、保存、重做、再保存，换进程重开原文件，文字、历史和另一文本框均正确，未留未存稿。前一次测试因过早隐藏窗口，未完成保存，仅计本次完整操作。此次输入验证范围为 PPT。
- **G02、G16 已核定本次对照，交齐时间和用量为负收益。** [白榆里修补日](../../output/ai-native-ultra/repairfair-1222/review.md)三桌首版都能交班。独作 307.787 秒交齐，工作流自主并行三路并采纳全部三件，407.859 秒交齐，多用 110,769 个非缓存输入。工作流最终答复早 71.581 秒。两组实际费用与真人主动用时未知，不强制协作。
- **G27**　[蝙蝠的回声尺](GLX_V2_G27.md#echo)四组十二轮已结，不重发。独立 Codex 和果铃 ACP 交齐，裸 API 第三轮只给片段，内置 AI 两次续改未保存。四份可用稿的网页输入框改值都未写入作者文件，源码改字可保存。另见[白榆里三组九轮](GLX_V2_G27.md#repairfair)和[长稿与全程](../../output/ai-native-ultra/repairfair-1222/长稿与全程复核.md)。后续优先处理内置续改的交件状态、网页输入框初值编辑及 ACP 授权打断，保留真实失败和计量缺项。

**实发与分工。** [三次对照与已结请求](CURRENT_STATUS.md#已结请求不重发)均不重发。既往[实发范围](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)不启动新委托。专项交付、主线集成与监督离线核数已完成。

## 需要从产品中退出的设计

以下仅供遇到相关失败时查找责任位置。保留既有可用入口和旧稿。每处替换时同步退出原决策分支，避免把规则挪到提示、技能、后台模型或新平台。按[模块递归](ai-native/09-execution.md#rounds)回到原稿验证。清单用于定位，并非逐条派工或新增验收门。

| 当前责任处 | 清理与替代 | 最小可见结果 |
|---|---|---|
| [执行循环](../../src/main/workbench/execution/ExecutionEngine.ts)、[回复处理](../../src/main/workbench/execution/ordinaryReply.ts)与[文件回执](../../src/main/workbench/execution/AgentFileService.ts) | 已移除从正文、箭头、句子、文件名或代码块生成建稿、替换和配套文档的判断。实际编辑、绑定返回和工作副本增量复用现有事务。核查 [附件处理](../../src/main/workbench/execution/directHtml.ts) 与恢复消费者 | 同样内容只贴在聊天里不动稿，真实编辑一次生效，回贴不重复。失败不误报成功 |
| [工具目录](../../src/core/tools/ToolCatalog.ts)、[资料披露](../../src/core/tools/DocumentToolGateway.ts)与[文件操作](../../src/main/workbench/execution/AgentFileText.ts) | 不凭提到了哪个文件或像不像问题清空工具、引导工作流。直接提供已有操作和材料，复用 Agent 环境，不强制专用交稿、策划或双份输出 | 在同一权限和目标下，讨论与修改都有可用操作。可直接创建和改动，不必先发现工具，未存稿不丢 |
| [上下文](../../src/main/workbench/execution/ExecutionContextProjection.ts)、[回读](../../src/main/workbench/execution/ContextReadTool.ts)与[原稿](../../src/main/workbench/execution/AgentFileText.ts) | 退出按调用顺序猜资料失效。区分作者源码、手改和软件外壳。按来源、表示、版本及区间给稿，正文续读沿同一坐标。保留传输上限、历史和旧游标保护 | 给足已知工作内容，跨观察与查表仍能接回同版。原图不以缩略图冒充。勿仅为节省字节重发 I15 |
| [讲演](../../tests/integration/inlineSlideReveals.test.ts)、[页面](../../src/shared/html/independentHtmlSlides.ts)、[试算](../../src/shared/workbench/xlsxTrialDecision.ts) | 自动映射已有结构、运行行为和公式。退出根据措辞新增显隐、凭类名强拆页面、把 IF 真解释成达标 | 双栏保真，原有分步仍生效，ALARM 保留原义，无需模型标注 |
| [调序](../../src/shared/html/programRoutes.ts)、[选区](../../src/shared/html/htmlSourceLocator.ts)、[重写](../../src/shared/html/htmlRewrite.ts) | 修可靠绑定、级联作用域和三方合并，退出凭同字、下标、当下唯一 class 或尾空格判定身份及覆盖意愿。保留自动映射、源码反写与手改 | a/b/c 题序改成 a/c/b 后 3+3 仍答 6、固定跳转 2+2 仍答 4。脚本将同文 b 提到 a 前，点 b 只改 b。仅格式差异保住手改 |
| [数据定位](../../src/shared/html/programDataContext.ts)、[原表刷新](../../src/renderer/documentFiles/html/useXlsxChartSources.ts)、[外部回接](../../src/renderer/documents/ProgramCopyMerge.tsx) | 退出排名抹掉其他来源、用复用的表地址自动重绑。软件沿有效基稿合并，已知基稿无需人找双份。保留 Office 原件深编与冲突保护 | 改名仍可刷新，删表后重建不误接。撤销、重开及取出仍可用 |
| [工程收集](../../src/main/workbench/htmlImport/workspaceProgramFiles.ts)与[程序数据](../../src/shared/html/programDataRows.ts) | 不按样稿的目录或固定语法写法追补。用实际入口、依赖、结构、运行命中定位。保留现有可编辑范围和必要兼容路径 | 非标准入口、动态资源可重建，画布操作仍可回源。只保住程序外框不能签深编 |
| [结果](../../src/main/workbench/execution/executionOutcome.ts)、[委派](../../src/main/workbench/delegation/NativeTaskRunner.ts)与[可选返修](../../src/main/workbench/execution/creationWorkflow.ts) | 拆开结束、存在、写入、保存、实测和合格。退出自动催交、反馈同名即无进展、矩形相交就拦截、缺资料仍自动签收。按真实声明与实际修订更新结果 | 收到正文不等于作品通过。没有明确需要就不增加模型轮次，明确验收不能遗漏 |
| [原生网页](../../src/renderer/composition/programOriginal.ts)、[整课输出](../../src/renderer/export/componentPlatform/buildHtml.ts)与[编辑记录](../../src/shared/html/htmlAuthoringRecords.ts) | 分离编辑环境、读者运行和作者原件。能准确回源就直接保存，确需状态重放只带必要代码，保留旧稿的有效差异 | 常规出口只携带必要代码，不丢跨页导航、镜头、原表显示与重绘行为。交付后可继续改 |
| [自动映射](ai-native/04-mapping.md#assistance)与创作回执 | 停止逐种命令式写法拼规则。能验证的公共能力保留，软件不能凭单个程序对象或覆盖率自行派单 | 同一接手动作可以复现，辅助过的源稿能断模继续用，未处理处保真 |

### 当前决策及重开条件

按 2026-12-22 冻结的 [GLX_V2_EXECUTABLE_PLAN.md](GLX_V2_EXECUTABLE_PLAN.md) 执行：内部采用受控标准文件工作区 + `.guoling/` 工程关系层，外部采用信封加密 `.glx v2`（默认免密应用封装槽 + 可选口令槽）与防扒读者 HTML；彻底放弃旧 `course-v10/v11` 私有容器、旧私有组件积木与持久 DOM 回放脚本；完整保留自由画布、页面管理、目录、镜头、页面级状态、跨原件联动、高精度 Office 定点编辑（按需固定挂载）、Univer 预计算与 LangGraph 工作流编排。仅在 Stage 0A 核心假设证伪或真实实测证明某项映射收益失衡时重开局部决策；已批准的路线不再回退讨论。

### 按需证据索引

[现行 Goal 及范围](AI_NATIVE_RECURSIVE_GOAL.md) · [旧目标去向](ai-native/10-decisions.md#goals) · [验收与成本](ai-native/08-acceptance.md) · [实物入口](../../output/ai-native-ultra/README.md) · [历史恢复](../archive/README.md)。旧项目计划和决策表通过 `git show 12e8af3f2:docs/development-plan/NEXT_EXECUTION.md` 查阅，原约束未被本次取代的继续有效。

[旧三方基线](../../output/ai-native-ultra/astra-three-1220/README.md) · [整改后首创](../../output/ai-native-ultra/astra-three-post-1220/README.md) · [独立三轮](../../output/ai-native-ultra/v1-recheck/README.md) · [R4 中断](../../output/ai-native-ultra/independent-compare-r4/00/独验记录.md) · [R5 接手](../../output/ai-native-ultra/independent-compare-r5/README.md)。12 月 20 日的局部实证索引可查 `git show 534154549:docs/development-plan/NEXT_EXECUTION.md`。
