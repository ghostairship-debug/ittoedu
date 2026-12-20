# 当前开发入口

2026-12-20　[最高纲领](../../DEVELOPMENT.md#ai-native-最高原则) · [当前实证与未完项](CURRENT_STATUS.md) · [接续与恢复](AI_NATIVE_RECURSIVE_GOAL.md#restore) · [全部工作包](ai-native/README.md) · [独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)

## 现在先做什么

**当前 Goal 由主窗口亲自贯通。** 同一聊天入口，从空稿开始创作，在同稿中讨论、改动并解释，断开模型直接编辑，再换作者保留手改续作和独立交付。以 [A1 的写入边界](ai-native/02-authoring.md#a1) 和 [V2 的同稿验收](ai-native/08-acceptance.md#v2) 为准。普通聊天的语义判断归 AI。软件提供可用材料和操作，接收真实成果，负责原生化与人机共编。

1. **从[已交回的同稿](../../output/ai-native-ultra/ordinary-boundary/真实接入与同稿.md)续做。** 普通正文不写入，真实操作、明确绑定和实交文件自动接入。保留讨论、创作、续改与解释的同一入口，不加预览确认，不让用户自行抄件。空稿、选区、工程、工具后收尾和恢复已走过，按新失败定位。
2. **让手改跟随实际对象。** 保留未存移动和改字，核对原位续写、另作新件、同处冲突及无关改动。回到源文、状态切换和实际热区看画面，核对撤销、另开与独收结果。[照相亭第七版](../../output/ai-native-ultra/joint-photo-receive/pfix复验.md)已修复冷开改字错位。[开放日第 63 版](../../output/ai-native-ultra/ordinary-boundary/动线直接绘制.md)已可单改画布横线。继续从实稿点选图表、原表和动态反馈，核对数据来源、适用状态及重新交付。
3. **顺着真实交付减负。** 沿[同批材料与观察图](../../output/ai-native-ultra/ordinary-boundary/材料与概览.md)查首次创作、后续查找与文件交付的实际开销，分别计模型、等待和人工。有用的通用操作照常提供，工具次数仅作诊断。沿[电台首交件](../../output/ai-native-ultra/ordinary-boundary/电台工程接手.md)追查桌面操作结果与交班内容，区分软件执行、创作质量和离线补验。

- **局部问题并行解决。** 子智能体分别处理局部错写、专业编辑与独验，主窗口负责必要的接口和集成。程序调序、灯社、书店改表和普通段落图文回验沿用[已有回执](CURRENT_STATUS.md#接手现场)。不重复已验动作，不重发旧委托。
- **独立对照。** [纸编与工作簿](../../output/ai-native-ultra/v1-recheck/README.md)均有三轮独立回执，保留两次人工取件、不同计时边界和真实用量。由独验按[第五节](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)推进未证的独立比较。保护封存题，不重发已结或未知请求。

## 需要从产品中退出的设计

以下是开发任务，不是完成声明。保留既有可用入口和旧稿。每处替换时同步退出原决策分支，避免把规则挪到提示、技能、后台模型或新平台。按[模块递归](ai-native/09-execution.md#rounds)回到原稿验证。清单用于定位，并非逐条派工或新增验收门。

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

### 当前决策及重开条件

保留 HTML-first、GLX 复合工程、统一自由画布、原位专业编辑、完整原件、已有工具与显式工作流。复杂度留在可复用的软件实现里。只在真实动作受阻或证据改变结论时深入，修好就回到对应父任务。开放日换场、说明变体、长课、投篮、书店旧题和旧 Word 逐例扩写均停止。新故障、真实接手缺口或相关改动可回原稿核验。禁止用事先选定的工具回放冒充自主创作。

### 按需证据索引

[现行 Goal 及范围](AI_NATIVE_RECURSIVE_GOAL.md) · [旧目标去向](ai-native/10-decisions.md#goals) · [验收与成本](ai-native/08-acceptance.md) · [实物入口](../../output/ai-native-ultra/README.md) · [历史恢复](../archive/README.md)。旧项目计划和决策表通过 `git show 12e8af3f2:docs/development-plan/NEXT_EXECUTION.md` 查阅，原约束未被本次取代的继续有效。
