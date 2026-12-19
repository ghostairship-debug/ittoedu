# 当前开发入口

2026-12-20　[最高纲领](../../DEVELOPMENT.md#ai-native-最高原则) · [当前实证与未完项](CURRENT_STATUS.md) · [接续与恢复](AI_NATIVE_RECURSIVE_GOAL.md#restore) · [全部工作包](ai-native/README.md) · [独立监督](AI_NATIVE_RECURSIVE_GOAL.md#course-review)

## 现在先做什么

**主窗口亲自贯通自然创作、软件自动解析与原生映射。** 从普通委托和已有材料出发，材料足的直连首包不带果铃工具定义或工作方法指引。软件接收自然原答、局部代码与实际文件，自动生成能直接编辑的结构。主窗口承担关键架构、实现、调试与同稿验收，断开模型实点、双击、拖动和深改，再验证换会话续作、保留手改、撤销、冷开和交付。接续先恢复这条主线，不让模型或用户另做装配与登记。

- **打通无专用工具的普通创作与续改。** 沿用[已测的选入文字、变量和跨文件回件](CURRENT_STATUS.md#接手现场)。主窗口接着验证普通原答引用的真实脚本、样式与资料是否完整进入工作稿，脱离原目录后能否直接手改、再续作和独立交付。回到 J01 同一首创，分别从普通原答和实际文件接收，断开模型后从画面点选、改字、首拖、调图层、绕排、缩宽回宽、撤销和重开，核对运行结果。保留手改和真实冲突。不能把原生化的动作清单交还 AI。
- **局部问题并行解决。** 子智能体分别处理局部错写、专业编辑与独验，主窗口负责必要的接口和集成。程序调序、灯社、书店改表和普通段落图文回验沿用[已有回执](CURRENT_STATUS.md#接手现场)。不重复已验动作，不重发旧委托。
- **尽早独立对照。** G27／J06 并行核对实际独立、同档同权、预算与已授权通路。条件齐备即用陌生委托做首创、两次改编、交付与异类迁移，双方统一 High。未齐只暂停对应请求，记录具体缺项，不猜余额、不换登录、不重复探测。封存题仅按原授权由独验处理。[费用和选档](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)继续有效。

## 需要从产品中退出的设计

以下是开发任务，不是完成声明。保留既有可用入口和旧稿。每处替换时同步退出原决策分支，避免把规则挪到提示、技能、后台模型或新平台。按[模块递归](ai-native/09-execution.md#rounds)回到原稿验证。清单用于定位，并非逐条派工或新增验收门。

| 当前责任处 | 清理与替代 | 最小可见结果 |
|---|---|---|
| [普通回复](../../src/main/workbench/execution/ordinaryReply.ts)与[执行入口](../../src/main/workbench/execution/ExecutionEngine.ts) | 退出中文句式猜模式、权限、写域和路径。用户原话交给 AI，软件解析交回的作品。应用只依据明确操作、有效稿、授权与可确定落点。保留自动接稿和版本冲突保护 | 同一稿改引号不会从讨论扩大为整页替换。“别存到”不补保存目标。普通回答能直接交付 |
| [工具目录](../../src/core/tools/ToolCatalog.ts)、[资料披露](../../src/core/tools/DocumentToolGateway.ts)与[附件](../../src/main/workbench/execution/directHtml.ts) | 退出默认交稿工具、强制策划、优先委派、指定模板与双份交付引导。已知材料直接提供，不凭文件名宣称离线可用。保留按需能力、主动选用的流程和原生 Agent 环境 | 首包无果铃工具也能接稿，查询未命中不丢原件，不要求先发现工具 |
| [上下文](../../src/main/workbench/execution/ExecutionContextProjection.ts)、[回读](../../src/main/workbench/execution/ContextReadTool.ts)与[原稿](../../src/main/workbench/execution/AgentFileText.ts) | 退出按调用顺序猜资料失效。区分作者源码、手改和软件外壳。按来源、表示、版本及区间给稿，正文续读沿同一坐标。保留传输上限、历史和旧游标保护 | 给足已知工作内容，跨观察与查表仍能接回同版。原图不以缩略图冒充。勿仅为节省字节重发 I15 |
| [讲演](../../src/shared/html/slideStepReveals.ts)、[页面](../../src/shared/html/independentHtmlSlides.ts)、[试算](../../src/shared/workbench/xlsxTrialDecision.ts) | 自动映射已有结构、运行行为和公式。退出根据措辞新增显隐、凭类名强拆页面、把 IF 真解释成达标 | 双栏保真，原有分步仍生效，ALARM 保留原义，无需模型标注 |
| [调序](../../src/shared/html/programRoutes.ts)、[选区](../../src/shared/html/htmlSourceLocator.ts)、[重写](../../src/shared/html/htmlRewrite.ts) | 修可靠绑定、级联作用域和三方合并，退出凭同字、下标、当下唯一 class 或尾空格判定身份及覆盖意愿。保留自动映射、源码反写与手改 | a/b/c 题序改成 a/c/b 后 3+3 仍答 6、固定跳转 2+2 仍答 4。脚本将同文 b 提到 a 前，点 b 只改 b。仅格式差异保住手改 |
| [数据定位](../../src/shared/html/programDataContext.ts)、[原表刷新](../../src/renderer/documentFiles/html/useXlsxChartSources.ts)、[外部回接](../../src/renderer/documents/ProgramCopyMerge.tsx) | 退出排名抹掉其他来源、用复用的表地址自动重绑。软件沿有效基稿合并，已知基稿无需人找双份。保留 Office 原件深编与冲突保护 | 改名仍可刷新，删表后重建不误接。撤销、重开及取出仍可用 |
| [工程收集](../../src/main/workbench/htmlImport/workspaceProgramFiles.ts)与[程序数据](../../src/shared/html/programDataRows.ts) | 不按样稿的目录或固定语法写法追补。用实际入口、依赖、结构、运行命中定位。保留现有可编辑范围和必要兼容路径 | 非标准入口、动态资源可重建，画布操作仍可回源。只保住程序外框不能签深编 |
| [结果](../../src/main/workbench/execution/executionOutcome.ts)、[委派](../../src/main/workbench/delegation/NativeTaskRunner.ts)与[可选返修](../../src/main/workbench/execution/creationWorkflow.ts) | 拆开结束、存在、写入、保存、实测和合格。退出自动催交、反馈同名即无进展、矩形相交就拦截、缺资料仍自动签收。按真实声明与实际修订更新结果 | 收到正文不等于作品通过。没有明确需要就不增加模型轮次，明确验收不能遗漏 |

### 当前决策及重开条件

保留 HTML-first、GLX 复合工程、统一自由画布、原位专业编辑、完整原件、已有工具与显式工作流。复杂度留在可复用的软件实现里。只在真实动作受阻或证据改变结论时深入，修好就回到对应父任务。开放日换场、说明变体、长课、投篮、书店旧题和旧 Word 逐例扩写均停止。新故障、真实接手缺口或相关改动可回原稿核验。禁止用事先选定的工具回放冒充自主创作。

### 按需证据索引

[现行 Goal 及范围](AI_NATIVE_RECURSIVE_GOAL.md) · [旧目标去向](ai-native/10-decisions.md#goals) · [验收与成本](ai-native/08-acceptance.md) · [实物入口](../../output/ai-native-ultra/README.md) · [历史恢复](../archive/README.md)。旧项目计划和决策表通过 `git show 12e8af3f2:docs/development-plan/NEXT_EXECUTION.md` 查阅，原约束未被本次取代的继续有效。
