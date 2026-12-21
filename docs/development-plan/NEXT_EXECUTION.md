# 当前开发入口

2026-12-21　[最高纲领](../../DEVELOPMENT.md#ai-native-最高原则) · [当前实证与未完项](CURRENT_STATUS.md) · [接续与恢复](AI_NATIVE_RECURSIVE_GOAL.md#restore) · [全部工作包](ai-native/README.md) · [独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)

<a id="active-frontier"></a>
## 现在先做什么

**回到同稿创作、接手和再交。** 主窗口亲自负责这条路径。用户 12 月 21 日批准本轮纠偏。沿用[普通创作入口](ai-native/02-authoring.md#a1)、[来源与写入权限](../../DEVELOPMENT.md#source-identity)和[独立验收](AI_NATIVE_RECURSIVE_GOAL.md#course-review)。内置 Agent 与 ACP 的现行专项由原负责人在独立分支按原授权继续，主线不改其任务、写域和实发安排。

1. **G24.A2、P1、M3 和 J03 回到作者与接手者。** 从[现有作者证据](../../output/ai-native-ultra/author-current/复核.md)、[独核](../../output/ai-native-ultra/author-current/既有作者证据独核.md)及[交接](../../output/ai-native-ultra/author-current/取材与手改/本轮交接.md)判定还缺哪一段。分别核正常创作首轮实际获得的建议和能力、决定前可用且作者实际采用的相关材料及未存手改、同一作品遇阻后原作者自主找源或整理并由他人断模再改。可直接改就按实记直接编辑。不得造障碍、另起辅助轮、强迫工具或把脚本代演记成作者行为。第 166 版整件证据在原范围保留。局部修复、作者协助和 J03 联合结论各按实际范围签收。
2. **G24.M3 来源与写入的局部结果保留。** [三项行为回执](../../output/ai-native-ultra/source-identity-1221/source-identity.json)及[同稿接手记录](../../output/ai-native-ultra/source-identity-1221/同稿接手.md)区分有据自动接回和缺证保留。仅发生相关回归时从 `node scripts/check-html-source-identity.mjs` 与原稿受影响动作返回，核同源能改、异源不串、未证可恢复。不得按脚本写法扩充分支。局部证据不代签作者协助。
3. **其余未决项各有恢复条件。** G09、G14 共用 Windows 真实中文候选提交与 PPT 编辑、撤销、保存冷开的可用现场，合成事件不代签，不抢用户前台。G02、G16 待确有协作价值的重任务和同质独作对照，按首次合格、交齐、返工和接手总投入核算。G27.V3、V4、joint 及 J06 只补能改变质量、成本或迁移结论的独立证据，保留未报、首败、尾部、人工和裸 API 缺口。不得为补栏付费、强制协作或重复统计不改变结论的旧稿。

**执行与停止。** 开工明确哪条未决判据会因结果而改变，或给出受支持动作的真实回归及返回点。按[任务约束](AI_NATIVE_RECURSIVE_GOAL.md#rounds)登记。优先处理会丢稿、改错、不能运行或不能交付的实际错误。修好就回到父动作。缺必要材料、现场或授权时记明缺什么、谁能解除、恢复后首个动作，转其他可判定项。若均受阻就报告未完成并暂停扩展，不能拿相邻样稿、局部通过数或重复回放维持活动。

**实发边界。** [三方首创和两轮续改](../../output/ai-native-ultra/astra-three-edit-1221/README.md)已结。独立外部对照继续允许，按[授权与范围](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)由独验核对具体委托。开发和监督不发产品模型请求。接手不重开已结、未知、暂停或专项离线组，不碰封存题。外部 LangGraph 研发停派。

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

保留 HTML-first、GLX 复合工程、统一自由画布、原位专业编辑、完整原件、已有工具与显式工作流。通用能力做稳，确有难度的语义重组交给获准作者。只在真实动作受阻或证据改变结论时深入，修好就回到对应父任务。开放日换场、说明变体、长课、投篮、书店旧题和旧 Word 逐例扩写均停止。新故障、真实接手缺口或相关改动可回原稿核验。禁止用事先选定的工具回放冒充自主创作。

### 按需证据索引

[现行 Goal 及范围](AI_NATIVE_RECURSIVE_GOAL.md) · [旧目标去向](ai-native/10-decisions.md#goals) · [验收与成本](ai-native/08-acceptance.md) · [实物入口](../../output/ai-native-ultra/README.md) · [历史恢复](../archive/README.md)。旧项目计划和决策表通过 `git show 12e8af3f2:docs/development-plan/NEXT_EXECUTION.md` 查阅，原约束未被本次取代的继续有效。

[旧三方基线](../../output/ai-native-ultra/astra-three-1220/README.md) · [整改后首创](../../output/ai-native-ultra/astra-three-post-1220/README.md) · [独立三轮](../../output/ai-native-ultra/v1-recheck/README.md) · [R4 中断](../../output/ai-native-ultra/independent-compare-r4/00/独验记录.md) · [R5 接手](../../output/ai-native-ultra/independent-compare-r5/README.md)。12 月 20 日的局部实证索引可查 `git show 534154549:docs/development-plan/NEXT_EXECUTION.md`。
