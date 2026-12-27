# 果铃通用创作框架与交互内容首发方案

2026-12-27 · 联审基线 `f2667ddc7` · [联审后实施、真实用户动作和同档对照](benchmarks/prearranged-1227.md)

[职责](#prearranged) · [任务包与并行顺序](#work) · [独立验收](#independent) · [交付判断](#accept) · [联审取舍](#joint-review) · [现有证据](#baseline) · [接手现场](NEXT_EXECUTION.md#active-frontier)

**联审确定了两个目标。** 同一组交付回执不能因聊天里出现文件名就得出不同结果。同一份多文件作品不应因先写哪一件、分几次写、是否固定了参考材料而失去预览或交付能力。开发、实发、打包与发行均以当次授权为准。

<a id="prearranged"></a>
## 1　让作者专心做作品

**作者决定创作，果铃自动完成已确定的操作。** 从普通会话开始，同一入口可以讨论、直接交标准原件、分批制作、局改、试玩、暂停或继续。技术栈、文件结构、表达、验证方法、返修和分工由作者决定。无需先建图、报文件清单、登记依赖、填写专用协议或编写验收脚本。自编排按需组合，通用 Agent 只处理具体未知，产物回到原有文档与执行服务。

| 已经发生的事 | 果铃在原授权内自动办完 | 到哪里停 |
|---|---|---|
| 开工或接手 | 提供可用材料、当前有效稿、未存手改和已有绑定，大件按需续读 | 只讨论不写稿。参考材料、选区、聊天正文和文件名都不能代替写入或交付操作 |
| 接到原件或实际修改 | 对照基稿合入，保留无关手改。受支持且已获准预览的明确入口首次出现就能运行。按真实变更更新受影响的部分 | 入口不明不擅选，发现脚本不自动执行未知构建。可用部分先呈现，缺项如实可见，后续变更再更新 |
| 作者选择观察或实际操作 | 复用当前运行现场，处理定位、输入和必要等待。按需提供该版画面、错误、命中和前后变化 | 操作已发、实际命中、效果已证分开。只核已有明确判据，不猜玩法、遍历控件、逐次重载传图或自动追加审稿 |
| 已选保存、导出或事先约定的一次性交件 | 在相应操作的范围内对齐来源、有效修订和目标，办完保存、装配、导出及已选检查，分列原件与成品回执 | 有地址不能证明稿件已定。原件保存不自动导出，导出不自动发布。沿用自动保存设置。遵守只读、停止、撤权、改向和冲突边界，已落地成果保留，未知副作用不重放 |

**一次操作办完，与作者决定结束创作分开。** 普通写稿不再凭首个 HTML 可运行、批次形状、静默时长或省略 `finish` 结束会话。沿用作者自然终答和已约定的结束语义。普通写入可显式使用现有 `finish:true` 表示本次收尾，`false` 保留续作，均非必填。[单件交稿](../../src/main/workbench/execution/htmlCreation.ts)已有明确的默认结束约定，仍可一次收尾。普通保存、`deliver:true` 或指定路径本身都不代表整件完成。终答不能把已知失败变成成功。

**已确认的取舍。** 普通写入可能是单页终稿，也可能只是多页作品的首页。用户已同意[省略结束信号时允许继续](../../src/core/tools/ordinaryTools.ts)。普通单页可能多一次作者回复，计入时间与成本。保留自动接稿、运行、回执和明确结束时的一次交件。不得用隐藏调用、强制确认或新增必填项弥补。

<a id="work"></a>
## 2　执行方案与任务包

产品源码基线 `f2667ddc7`。先通用框架，再领域包，最后细分专有能力。以下分工仅用于研发。沿用现有执行器、文档和回执，不建第二套调度、交付状态、依赖分析或意图规则。改动指向真实消费者，文件列为主要写域，无缺陷处不改。

<a id="schedule"></a>
**第一层开工顺序。** 获准开发后 A、B、C 的独立部分立即并行，D 同时准备同稿副本和现有反例。C 是共享执行器和普通会话集成测试的唯一写入方，接入 A、B 的实际结果。D 有可运行版本即接手。两次局改未推动原动作就回查首个错误和上游责任。发现公共缺陷退回对应包，修好只重验受影响动作。非核心问题记录后放下。

<a id="package-a"></a>
### A　让导出与另存结果可信

- **断点与写域。** [executionOutcome.ts](../../src/main/workbench/execution/executionOutcome.ts) 的 `userNamedDelivery` 扫描原话和追补，用相对路径子串决定换名是否结清。删除两处判定及函数，修正[原结算用例](../../tests/integration/g20ExecutionOutcomeR7.test.ts)。保留原目标拒写、已有文件保护、同版写入和未知结果的事实。
- **交件规则。** 普通试交拒绝后，同一来源、同一有效版本换名成功，分别显示“原目标未更新”和“新文件已写入”，保留原警告。不能声称用户接受替代。仅有拒绝或更早成功，仍须显示本次失败。原地保存不能冒充另存成功。明确绑定的目标（原任务交件回执、宿主指定目标或局改附带导出的目标）仍按对应修订与地址核实，其他地址、其他输出或旧版本不能冲抵。不从聊天或前后顺序发明替代关系。
- **签收。** 复用同一组导出和另存回执，只换措辞、提及或不提旧名，结果一致。改为明确绑定旧址时，同版换名不能结清。旧址后来按指定版本真实交付才满足该要求。验收看用户最终看到的路径、失败和状态，不能仅删断言。

<a id="package-b"></a>
### B　让同一组原件按同一版运行

- **断点与写域。** [effectivePageDraft.ts](../../src/main/workbench/execution/effectivePageDraft.ts) 的 `assembledPage` 只认纯写入批，部分缺件检查只看磁盘。改用既有文档与文件服务的实际变更、当前有效稿和已证引用。复用[网页预览](../../src/main/workbench/htmlPreview/HtmlPreviewService.ts)、[脚本资源解析](../../src/core/htmlImport/staticDataFetch.ts)和[成品装配](../../src/core/delivery/html.ts)已掌握的来源关系。
- **边界。** 先给出能运行的部分和实际错误。缺失的静态引用可能有作者自备回退，不等全工程齐备才预览，不计时猜齐、不轮询。依赖后来到达或修改时更新相关现场，旧结果不充当新版本证据。不以磁盘旧版覆盖未存手改，不因预览擅自保存。
- **签收。** 同一多文件稿换顺序分批交，或改用局改补齐依赖。无需手动重开就能观察到与当前稿一致的新行为。保住用户手改，未选交付时不生成独立成品。复用专项已有共用脚本和子页取数证据，不扩大解析范围。

<a id="package-c"></a>
### C　接通普通创作和明确交件

- **断点与写域。** [ExecutionEngine.ts](../../src/main/workbench/execution/ExecutionEngine.ts) 负责接入 A、B，连同[上下文](../../src/main/workbench/execution/ordinaryContext.ts)、[入口](../../src/main/workbench/execution/ordinaryEntry.ts)、[工具说明](../../src/core/tools/ordinaryTools.ts)和[普通会话测试](../../tests/integration/ordinaryReply.test.ts)一起核对。当前多件装配只把状态追加为消息，单页可能自动结束。按第 1 节分开操作回执与会话结束。随默认行为一起改掉“还有后续工作才填 `finish=false`”的旧说明，保留已有明确续作和收尾用法。
- **新稿接续。** 已有独立导出工具。修复的是 `offerCreatedPageDelivery` 对空工作区、打开标签与前台状态的依赖。材料和交付对象分开。只有来源、权限与当前修订相符才接回可操作的目标。保留未存稿保护与原有目标核对。不能直接删条件后拿第一份网页。多个入口没有目标时保留各自成果，不擅选、不抢焦点。
- **交件。** 沿[同稿交付](../../src/main/workbench/execution/revisionDelivery.ts)和[交付服务](../../src/main/workbench/delivery/DocumentDeliveryService.ts)复用必要关联文件与入口的实际保存结果，明确交件才按约定导出和检查。途中版本变化就停止受影响的交付并保留已完成部分，不为取得完成口令另调模型。
- **签收。** 固定参考材料，首个可运行页面出现后作者仍能补第二件。显式单件仍可一次办完。多件明确交付时无需模型逐项指挥。后台不抢页，未提交操作与停止前已保存成果能区分。

<a id="independent"></a>
### D　独立实操与过层判断

- **写域与依据。** 独立验收者使用已有隔离桌面和同稿副本，只写必要的验收证据。C 负责产品改动。测试侧移除领域包、临时建图和通用 Agent 兜底，保留普通作者和必要工具。记录实际配置、作者选择、软件动作和对应版本。不能用“作者没调用”代替“能力已移除”。
- **最小反例。** 复用 A 的措辞与真实绑定对照。用 B、C 的同一份稿，分别核实首个可运行中间稿能预览、可继续且未擅自交件，以及明确交件时软件能在不依赖下一次作者回复的情况下办完所选操作。仅隔离被测操作，不拦截正常模型续作或在途生成。固定回复只证明执行机制。
- **整件。** 在普通入口以真实委托和材料实操，不提示工具、流程和答案。沿同稿完成一次真实交互、未存手改后 AI 续改、保存、冷开及独立页断网实操。以改动实际生效为准，不能用加载成功或点击回执代替。条件未变的既有证据继续有效，只补缺口。若机制已通但真实作者仍须逐步指挥，仍记局部预编排。
- **出层。** A 至 C 的核心动作及整件都通过，关键失败没有误报，才进下一层。缺证或失败列出最先失败的动作、保留的稿件、责任包与恢复条件。不得用成品可用、发数减少或局部通过替代独立性。

### 第一层通过后按真实缺口递进

| 任务包 | 何时开工、改哪里 | 何时停止 |
|---|---|---|
| E　领域包 | 仅在第一层通过后，核实交互内容包提供的连续输入、动态观察和局部返修。复用[动作服务](../../src/main/workbench/observation/HtmlActionService.ts)和[观察回执](../../src/main/workbench/execution/observationModelInput.ts)。只改已复现的专业能力断点 | 用受影响的真实操作证明变化和交付后行为，保留通用路径与自由选择。没有领域缺口就沿用证据 |
| F　细分专有能力 | 前两层通过，某个已承诺动作仍无法完成时，仅改其所属模块。先写明失败对象、原动作和实际后果。通用问题退回上层 | 原动作在作品与适用交付件上恢复即停。无缺口就跳过，不新增题材包、私有玩法或模板 |

<a id="accept"></a>
<a id="usable"></a>
## 3　整件结果与交付判断

**按用户动作验整件。** 一件从材料首创，另一件从结构不同的外来工程接手。按已有承诺覆盖 DOM 与非 DOM、离散与连续输入、桌面和触控。先明确关键动作、效果、可编辑范围和交付物，独立看实物。交接实际构建、可编辑原件、独立成品与一页结果，分列自动化和真人操作。用已验部分补齐覆盖，不能把题材、样例文字、坐标、时间或 DOM 结构写进产品分支。

保留[现有产品承诺](ai-native/README.md#product-outcomes)。从讨论、附件和空白开工到多文件创作和外来工程接手，用户能操作、改动、撤销和重做。续改保留手改与既有行为。标准原件和 GLX 作者工程可重开、继续编辑、重交。独立成品保住主要画面、数据、资源和交互。仿真与实机分列。受托交付候选版时，按[长程计划的成品要求](INTERACTIVE_CREATION_LONG_RUN.md)从实际候选包验证，历史构建不可替新包签收。若任务只涉及方案或局部问题，不启动打包、实验或发行。

**三个判断分开报告。** 用户能否用成品完成目标、通用过程是否独立、相对原生 Codex 有无净收益分别举证。验收不降质量、不删动作、不用静态化换速度。仅在获准且能改变决定时按[整件对照](ai-native/08-acceptance.md#v1)比较，同模型同档同质，分列准备、创作、检查、返修、等待与人工，含缓存输入、未缓存输入和输出，估算标明。实验让位于核心交付，不作为过层前提。若要扩大交互包的默认采用，沿用两种表达的同稿对照要求。批次结束停止新增任务，在途生成不设总时限，已结及未知请求不重发。

<a id="joint-review"></a>
## 4　Antigravity 与 Codex 的联合评审

[首稿](file:///D:/Guoling-Acceptance/通用预编排-联合评审-1227/01-送审稿.md) · [首评原文](file:///D:/Guoling-Acceptance/通用预编排-联合评审-1227/02-Antigravity.md) · [修订任务包](file:///D:/Guoling-Acceptance/通用预编排-联合评审-1227/03-修订任务包.md) · [复审原文](file:///D:/Guoling-Acceptance/通用预编排-联合评审-1227/04-Antigravity.md)

Codex 核对本机源码、用例和既有实操。Antigravity CLI 1.6.4 使用 Gemini Neon High，在同一会话评阅所给事实与方案。首轮附条件通过，复审通过，无阻塞级设计问题。首轮 CLI 提示关闭斜杠命令使 plan 模式未生效，复审去掉冲突参数，使用 plan 模式。两次均只请求文字评审。

| 首评争议 | 定稿决定及依据 |
|---|---|
| 是否移除普通写入的 `finish` | 保留已有显式选择，去掉省略时抢先结束的行为及配套诱导文案。普通写稿可继续，单件明示收尾可一次完成 |
| 拒绝后换名是否算交付 | 保留本次失败，另列新址成功。明确绑定不能靠换名冲抵。去掉聊天扫描，也不另推断替代关系 |
| 是否等依赖齐备 | 不用静态缺项拦下可运行部分。已知错误立即可见，真实变更到达再更新。缺少必需资源且无法运行的部分不能报成功 |

<a id="baseline"></a>
### 证据复用和缺口

- **合并后已复现的结算偏差。** 在内存中调用 `executionExitDecision`，固定“家长版.html 拒写、同版家长版（新）.html 写入”两条模拟回执。指令“请保留原文件，换名交付。”得到 `completed`，加上旧文件名却得到 `continue`。要求原名更新但不写出文件名时又得到 `completed`。这是结算函数反例，未写真实文件。另存为也使用同一判断，见 A 包。
- **[桌面体验专项](benchmarks/ux-release-1227.md)。** 第 13 版源码与合并版的 `src` 一致。复用[共用脚本在两份子页读到不同数据](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/accept/origin/README.md)、跨脚本保存、[同名重导出保护收件人修改](file:///D:/Guoling-Acceptance/ux-release-1227/run-0008/polish/same-export/README.md)和中断记录。按各自受测版本使用。固定模型响应加真实工具不能证明线上复杂首创或效率，不重跑整套界面对照。
- **[上轮便携候选 2](benchmarks/interactive-longrun-1227.md)。** [通用实测配置](file:///D:/果铃工作台/output/longrun-1227/generic/desktop/bench.cjs)只关闭交互包。[《露珠剧场》首创](file:///D:/Guoling-Acceptance/longrun-1227/compare/runs/first/astra/A/initial/runs.json)有 29 次请求、28 次作者主动工具调用。标记为宿主主动发起的工具动作仅一次状态观察，未计服务内部工作。[同题计时](file:///D:/Guoling-Acceptance/longrun-1227/compare/metrics/measured.json)中最后写入独立页至作者结束耗时 88.11 秒，原生 Codex 为 41.58 秒。差距含作者实测，不能全算作可节省时间。

## 12 月 26 日后续实施

以下六批记录仅供追溯，保留当时的入口、测试和局限。上方任务包取代旧分工和日程，无需按旧批次启动或重跑。

以下为历次记录。首版基线 `181a500c7`，见[两件实物、路径与成本](benchmarks/interactive-creation-1226.md)。

<a id="batch6"></a>
### 第六批传输、可选并行与预览后的交付

从 `d74be1c74` 接续。[本机试用入口](file:///D:/果铃工作台/output/interactive-1226-batch6/启动果铃工作台.cmd)使用仓库 Electron。[断流诊断、同题实测与局限](benchmarks/interactive-comparison-batch6-1226.md)按真实交付质量分列，无人为生成总时限。

- [系统代理](../../src/main/workbench/network/systemProxyDispatcher.ts)仅为 ChatGPT 响应流的代理隧道增加 HTTP/2 协商及协议保活。保留原代理选择、HTTP/1.1 兼容、停止与未知结果处理。避免重发模型请求。
- [普通创作](../../src/main/workbench/execution/creationEntry.ts)的文件依赖可直接指向本轮已写入的源码，软件传送当前原文和已有材料。主创自主选用同一轮直接写入与可选分工。
- [已打开的新网页](../../src/main/workbench/execution/ExecutionEngine.ts)也能用原有的交付选项。明确要求保存时，[版本核对](../../src/main/workbench/execution/revisionDelivery.ts)防止把中途手改一同保存。普通编辑和用户停止保留未存稿。
- 图相关模块首次使用时载入。隐藏验收窗口的点击等待已单独校正，与产品响应分开记账。

<a id="batch5"></a>
### 第五批按需传稿与同题对照

从 `a4e68cca3` 接续。[本机试用入口](file:///D:/果铃工作台/output/interactive-1226-batch5/启动果铃工作台.cmd)使用仓库 Electron。[方法论](../../DEVELOPMENT.md#ai-native-最高原则)明确保留作者的实现选择权，软件承担传稿、执行和交付。实际采用情况、等质判断和成本分项见[与原生 Codex 同题对照](benchmarks/interactive-comparison-batch5-1226.md)。

- [普通入口](../../src/main/workbench/execution/ordinaryEntry.ts)在有权列目录且核实根目录仅有固定材料时随全文说明。材料齐全时提前提供已授权的网页导出，实际导出仍需绑定当前稿。[导出回执](../../src/main/workbench/delivery/htmlDocumentDelivery.ts)列出静态依赖处理结果和具体动态风险。
- [并行创作](../../src/main/workbench/execution/creationEntry.ts)允许逐文件选用已有源码与附件，沿用同一调度器。共同材料排在个别任务之前，只把真正依赖的文件列为前序。交付依据取实际派发的固定稿，防止漏掉单独选用的未存稿再次变动。
- [大型关联脚本](../../src/main/workbench/execution/ordinaryReply.ts)在可按位置续读时优先保留声明与结构，按需取回函数体。选区相关脚本、未存稿和收到变更的依赖直接交原文。节选不能作为整份覆盖的依据。[回归](../../tests/integration/ordinaryDependencyContext.test.ts)同时覆盖原文续读、同稿复用和用户改稿。

<a id="batch4"></a>
### 第四批连续交付与手改保护

从 `39e1a9047` 接续。[本机试用入口](file:///D:/果铃工作台/output/interactive-1226-batch4-trial/启动果铃工作台.cmd)使用仓库 Electron。[验收记录与试件](file:///D:/Guoling-Acceptance/batch4-1226/report.md)使用离线模拟回复、真实编辑器与原生预览。等待用户试用反馈。未实发，未发布。

- 同一委托中，确认保存入口和已开依赖后推进交付依据，保留原始编辑依据。中途手改仍会阻止越版交付。
- 局改附带的保存、指定导出和实测意图参与结算。缺少匹配回执时列出未交项，后续匹配的回执可以结清。
- 直接新建前核对完整固定材料，交付网页前再核实。手改后按已送达的新正文继续，不覆盖原稿。
- 同一表单控件在末帧回退时保留输入回执，撤销隐式命中，不继续提交或重放。

<a id="batch3"></a>
### 第三批通用入口与并发创作

从第二批签收的 `7aa6a26f6` 接续。[第三批试用入口](file:///D:/果铃工作台/output/interactive-1226-final/启动果铃工作台.cmd)使用仓库 Electron。保留前两批，未发布。

- [普通入口](../../src/main/workbench/execution/ordinaryEntry.ts)在完整预读材料时按授权同供 `view.observe` 和 `view.check`。移除 `file.deliver` 及专用直返请求。[创作说明](../../src/main/workbench/execution/creationEntry.ts)建议 3 个以上相对独立文件按需编排，直接写入与同版修订仍可用。聊天正文不写盘，停止、截断与同名不覆盖见[回归](../../tests/integration/prearrangedDelivery.test.ts)。
- [原有分支调度](../../src/main/workbench/execution/LangGraphWorkflowHost.ts)和[根任务并发额度](../../src/main/workbench/delegation/NativeTaskCapacity.ts)沿用不变。[受控 3+1](../../tests/integration/creationEntry.test.ts)主请求 1，作者 4，工具展开 0，作者峰值 3。墙钟 4.014 秒，作者合计 7.616 秒。入口等三位上游完成，收到各自原文及共享约定。
- [并发检查](file:///D:/Guoling-Acceptance/batch3-final-1226/engineering.json)中三套 TypeScript 和能力清单通过。13 套测试首轮 673 通过，3 项触发 5 秒超时，原门槛聚焦复核均通过，共 676 项。另 1 项需要外部材料的 GLX 回放未启用。保留旧基线未动。

[唯一实发《南栀窑·釉色试片架》](file:///D:/Guoling-Acceptance/batch3-final-1226/report.md)未交齐。Astra High 首轮已有观察和检查，仍先展开工具并列目录。第 3 发自选 `workflow` 和 `shared`，无 `after`，主模型留写逻辑。入口、样式、数据 3 位作者各收到一次完整材料与约定，派发跨度 149 ms，三者在途重叠 11.713 秒。入口 142.538 秒落盘。第 5 发样式响应流中断，385.438 秒止损。6 发有 5 发完整，已知非缓存输入 7,539、缓存输入 8,740、输出 4,155。第 5 发结果与用量未知，禁止重放。

仅数据和入口已存。样式与逻辑缺失，断网桌面及 390×844 触屏仿真均无法选择和开窑。未到导出阶段，未调用原生导出或脚本打包，没有独立页。并发派发有实证，端到端速度收益、接口联调和交付体验未获验证。该次停止由验收脚本触发，普通产品的纯生成重试策略未变。

<a id="batch1"></a>
### 第一批实施

**第一批已交本机试用版。** 从 `873ec0a49` 接续，以 `eab186857` 收口。该批只用离线聚焦回归、类型检查和隔离的真实桌面验收。保留上一版、原始材料、历史回执与人工修改。

| 顺序 | 执行动作 | 完成依据 |
|---|---|---|
| 1 | 把权限、当前稿与工具供给从运行循环分开。统一首轮和后续工具目录，退出按题材提供的创作入口和专用编号返修。显式 GLX 生产与恢复兼容保持不变 | 同一授权只有一套可用工具。选区、只读、停止和用户改向不被绕开。网页报错能按原版局部修改并复验 |
| 2 | 给入口和关联源码各自的路径、当前版本和可写范围。同一回复按文件提交补丁，分别沿用所见版本 | 规则改在源文件。模型修改保留未存手改，冲突不覆盖。用户再改源文件后，冷开、原件和重导出的行为一致 |
| 3 | 可用时直接提供多文件创作，展开通用工具后仍能使用。作者选用共享约定和实际依赖，也可直接写文件 | 核对首轮、展开后的目录和真实本地工作流执行。并行作者收到同一委托、材料和共享约定，下游拿到已完成的上游内容 |
| 4 | 仅根据明确的交付调用连续保存、导出与检查。短名只匹配唯一可见控件 | 核实各次写入、保存、导出与动作回执。重名不猜，旧句柄不复用，未确认的动作不重放 |

<a id="batch2"></a>
### 第二批定向修复

[前置三题](file:///D:/Guoling-Acceptance/batch2-eval-1226/report.md)均在限时内交齐并通过独立断网实操。芦湾听蛙用 23 发、577.798 秒，未选并行编排。云影暗房用 5 发、42.797 秒，9 步均执行且 3 条预期全命中，整体却报未验证。丝网套色台用 16 发、128.225 秒，暴露仅改依赖时入口刷新导致交付跳过。联合评审后只改以下三处。

- [同版交付](../../src/main/workbench/execution/revisionDelivery.ts)先核全部成员、入口绑定、待提交输入和脏态。先保存本批修改且已打开的依赖，以保存前绑定和保存回执证明磁盘版本变化，再刷新干净入口。入口每次刷新都要能沿文档历史追到本次已回执的依赖写入。脏入口保留手改，按原修订保存。打包期间改稿或改动磁盘依赖，写出前拒绝。
- [实操汇总](../../src/core/tools/ViewActionTools.ts)要求全步执行且观察完整，至少一条预期或已确认目标，全部命中，且末步本身已验证。仅前置步骤命中、末步没有结果证据时仍未验证。回执给出总步数和从 0 起的执行、预期、命中步骤。已有文字仍不能证明操作生效，同时给本步观察到的前后变化。
- 第二批曾保留展开后单件直返的入口，第三批已移除。`html.create` 维持原边界，编排可选。离线导出说明明确本地 CSS、JS 和图片自动内嵌。

<a id="batch2-review1"></a>
### 联审第 1 轮修订

基线 `76db4dfcc`，本轮零新增实发。双击[本机试用入口](file:///D:/果铃工作台/output/interactive-1226-batch2/启动果铃工作台.cmd)，构建 `2026-12-26T11-46-14-520Z-76db4dfcc5cb` 沿用仓库 Electron。`7aa6a26f6` 已通过[第 2 轮签收](file:///D:/Guoling-Acceptance/batch2-eval-1226/review/03-Antigravity-结论.md)，未发布。

- [同进程离线回放](file:///D:/Guoling-Acceptance/batch2-eval-1226/review/desktop/trial-Qcslri/report.json)同时打开 `index.html` 与 `data.js`，仅补丁修改后者，先存依赖再存入口，按修订 1 导出。4 步完成，末步命中，空目录断网单页在 6 秒时提示不足，7 秒时合格。另一个工作区的双刷新 0→1→2 仍按修订 2 保存、导出，3 步完成且末步命中。
- [聚焦回归](file:///D:/Guoling-Acceptance/batch2-eval-1226/review/02-Codex-修订说明.md)覆盖脏入口、保存前入口和依赖手改、磁盘外改及已存依赖后的入口手改。9 步的预期下标为 `[2,5,8]` 时通过，`[1,4,7]` 时末步无依据，仍为未验证。单步已确认的输入目标可通过，后接无断言提交则整批未验证。

### 联审前的第二批证据

以下是[联审前实发与回放报告](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/report.md)中的两次构建，保留首次失败与分步交付的完整成本。

| 证据 | 实际结果 |
|---|---|
| 唯一实发 [转角风筝铺](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/live-case/metrics.json)，构建 `2026-12-26T11-21-08-053Z-eab186857af7` | Astra High 默认档，7/7 请求完成，32.945 秒，非缓存输入 9,832、缓存输入 35,819、输出 561。两轮分别改 CSS 和数据，末项明确合并交付。宿主锁定修订 1，保存时版本冲突，合并交付跳过。随后读到修订 2，分步保存、导出和实测。两步均执行，末步预期命中，汇总通过。入口原文不变，原件与[单页](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/live-case/standalone/春风单.html)的断网桌面和竖屏触控仿真均通过 |
| 修补后[隔离 Electron 回放](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/desktop/trial-THf4Lb/report.json)，首评构建 `2026-12-26T11-26-49-686Z-eab186857af7` | 离线复现末次写入后刷新晚于交付核版的冲突。改用现有读取路径先同步干净入口，再验证每次刷新。回放中两次外部依赖刷新均保持入口正文，修订 0→1→2。合并保存和导出同为修订 2，3 步观察完整且均执行，唯一预期在末步命中。空目录单页只请求自身。未再实发，真模型合并路径仍待实证 |

[回归](../../tests/integration/ordinaryReply.test.ts)覆盖并发手改、意外保存、外部依赖改动、打包期间变化和双刷新。[原版隔离对照](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/baseline-checks/README.md)同样报告 G20 边界仍要求 `GlxPageRail` 直接引用 `projectEdit`，另有 7 个合同 schema 和 manifest 过期。按本批范围保留，未放宽检查。TypeScript 三项和 AI 能力清单通过。

### 第一批收口

本机双击 [启动果铃工作台](file:///D:/果铃工作台/output/interactive-1226-batch1/启动果铃工作台.cmd)，保留仓库的 Electron 运行时。上一版仍在 `output/interactive-1226`。本批未发布。

| 普通聊天情形 | 第三批收口时的工具与边界 |
|---|---|
| 空白工作区，具备并行作者和预览 | 首轮 `file.write`、`workflow`、`tools.load`。直接写网页后的 `finish` 控制是否继续。支持媒体或接续素材时提供 `html.create`，无并行作者的原入口保留 |
| 普通文本材料齐备 | `file.list/read/grep/write/patch/save`、`view.observe`、`view.check`、`workflow`、`tools.load` 按实际授权供给。展开后仍可并行，可选 `shared` 传共同约定、`after` 指定必需上游。固定表格等仍可用原材料流程 |
| 续改当前网页 | 文件工具、`document.export`、`view.observe/check`。同轮多次 `file.patch` 按文件核版，末项可明确请求 `deliver:true` 保存，按需给独立页目标和检查步骤。逐文件回执，非跨文件整体回滚。冲突不覆盖，已完成的写入保留，后续交付停下 |
| 更多操作 | `tools.load({})` 展开当次授权的通用能力，按需提供计算、本机命令、问询及材料服务。完整计划可显式加载。退出 `game.create` 和编号 JSON 返修，网页错误沿用普通补丁及原动作复验 |

`ExecutionEngine.ts` 按物理行从 8,089 减至 7,745。权限与稿件、目录供给、同版交付分别见 [ordinaryContext](../../src/main/workbench/execution/ordinaryContext.ts)、[ordinaryEntry](../../src/main/workbench/execution/ordinaryEntry.ts)、[revisionDelivery](../../src/main/workbench/execution/revisionDelivery.ts)。运行、记录、权限执行与文档写入沿用各自原有负责人。未改造 GLX 生产编译器。

离线依据包括[首轮与共享约定](../../tests/integration/creationEntry.test.ts)、[跨文件、手改与重导出](../../tests/integration/ordinaryReply.test.ts)、[控件定位](../../tests/integration/cw09ScopedActions.test.ts)和[权限与前缀](../../tests/integration/ordinaryToolSupply.test.ts)。类型检查通过。实发采纳率、实际缓存计费、速度净收益、未知缺陷自主返修和实体手机体验尚无本批证据。

[最终桌面回执](file:///D:/Guoling-Acceptance/batch1-1226/desktop/trial-FtyP6k/report.json)及[操作明细](file:///D:/Guoling-Acceptance/batch1-1226/desktop/trial-FtyP6k/controlled.json)来自构建 `2026-12-26T09-55-33-022Z-873ec0a49356`。隔离内存回复在一轮提交三份补丁，实际修改数据、逻辑和入口。宿主保留展签手改、按版保存、导出，按短名“松果”点击成功。用编辑器把数据从 7 克改成 9 克后，新进程冷开并再次导出。原件和独立页共四条断网触控仿真路径均拒绝旧解、接受新解。两份独立页均只请求自身。[可编辑副本](file:///D:/Guoling-Acceptance/batch1-1226/试用原件/index.html)和[重导出网页](file:///D:/Guoling-Acceptance/batch1-1226/desktop/trial-FtyP6k/重导出/再版.html)供试用。
