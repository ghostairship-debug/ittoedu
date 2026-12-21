# 当前开发入口

2026-12-21　[最高纲领](../../DEVELOPMENT.md#ai-native-最高原则) · [当前实证与未完项](CURRENT_STATUS.md) · [接续与恢复](AI_NATIVE_RECURSIVE_GOAL.md#restore) · [全部工作包](ai-native/README.md) · [独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)

<a id="active-frontier"></a>
## 现在先做什么

**当前没有需要主线继续开发的已知任务。** 保留未完承诺，按[停止条件](AI_NATIVE_RECURSIVE_GOAL.md#stop)结束主动续轮。有新证据时，先由相应负责人核定。出现值得修复的实际失败或已获准的产品变更时，[主开发](AI_NATIVE_RECURSIVE_GOAL.md#rounds)从受影响动作接回，修后立即回原稿。

- **G24 仅余 M3。** [A2、P1 已独立核定](../../output/ai-native-ultra/author-current/A2与P1独立核定-1221.md)。R5 的 49 包各随原说明带一次建议，首包有八项能力。《雾海救援》首写用到两条勘误。《纸鹭》从未存第 5 版续改到第 7 版另交，保住取相文字和位移，原稿单步撤销错价的首败保留。三案不拼作一次作者协助。能直接改就按直编记录。只有原作者自然遇阻后自主找源或整理，才由独验在同稿断模复改、撤销、保存冷开与再交。见[分项标准](ai-native/08-acceptance.md#author-evidence)。J03 第 166 版保留原范围。
- **手改来源与检索已局部修复。** 保留[三项行为回执](../../output/ai-native-ultra/source-identity-1221/source-identity.json)和[同稿接手](../../output/ai-native-ultra/source-identity-1221/同稿接手.md)。旧稿搜地点或 18 日整句曾[漏掉未接回手改](../../output/execution-checkpoints/1797848163123-d24ab02a/command.log)，[复验](../../output/execution-checkpoints/1797848220747-642fc5ac/command.log)两次都能取回并辨认恢复状态，无可写源码范围。合入专项分页变更时保留此行为。仅在相关实现变化或实际回归时核对受影响动作。
- **G09、G14**　有真实 Windows 中文候选输入现场时，同稿核 PPT 编辑、撤销和保存冷开。合成事件不代签，不抢用户前台。
- **G02、G16**　重任务确有协作价值且有同质独作对照时，核首次合格、交齐、返工和接手总投入。不强制协作。
- **G27.V3、V4、joint 与 J06**　仅补会改变质量、成本或迁移判断的独立证据。保留未报、首败、尾部、人工及裸 API 缺口。不为补栏付费或重复统计旧稿。

**实发与分工。** [上一组三路对照](../../output/ai-native-ultra/astra-three-edit-1221/README.md)与 [Luna Fast 首创及两轮续改](../../output/ai-native-ultra/luna-fast-three-1221/README.md)均已结。独立外部对照继续允许，由独验按[授权范围](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)核具体委托。开发与监督不实发、不碰封存题，不重开已结、未知、暂停或专项离线组。内置与 ACP 由原负责人按原授权在独立分支继续，主线不动其任务、写域和实发安排。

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
