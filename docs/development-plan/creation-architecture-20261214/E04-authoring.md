# E04 · AI 在哪里交稿，软件从哪里接手

[返回研究总览](README.md) · [原研究委托](../quality-research-20261213/PROMPT.md) · [雾港基线](../quality-research-20261213/BASELINE.md) · [历轮质量记录](../../creative-production/quality/README.md)

**建议先把“向已经明确的目标交付内容”从“聊天、找工具、操作工程”中分出来。** 用户要一张网页，主创可以交普通 HTML、CSS、SVG 和必要的程序。用户选好标题要求换文案，主创可以只交新句子。由工作台拿当前稿、绑定资源和目标、生成可修改的结果、显示关键画面、提交与保存。是否打分、是否揭晓、哪种构图成立这类决策仍由作者负责。需要手写程序或细调专业参数时可以深入。

这条路线在**交付目标明确、可由现有载体表达**的任务上有依据。泛聊天里一句“你觉得改成……怎么样”，或没有指定来源的动态列表项，不能直接变成写操作。现有软件还有一处重要耦合，删掉操作 Skill 可能同时删掉素材交接和工具披露。需要先迁走这些职责。

本篇按 2026-12-14 的本地 `main` 工作区核对，读取时 HEAD 为 `cf2f68dce`。下文区分当前源码、归档实测、集成测试所表达的约定和待验证方案。没有重新调用模型或运行试制，代码位置指工作区源码，不代表安装包或独立工作树。

## 1. 同一份委托，分开看作者、宿主与读者

最能改变设计判断的是[纸桥的逐次回执](../../creative-production/quality/evidence/chain/trace.json)。两次 GPT-6 Luna High 直连使用不同开发构建，题面均为 218 字符。只看主模型最终回复，会漏掉以下事实。

| 归档观测 | GA2 | GB |
|---|---|---|
| 父任务首轮 | general，64 项工具，清单记录 88,591 字节 | general，64 项工具，88,648 字节 |
| 实际找入口 | 先列目录，随后读通用编排 4,086 字符 | 首轮已有按名直读提示，先读创作入口 3,069 字符 |
| 策划与呈现子任务 | 各 48 项工具，各 1 次请求。方法正文分别 1,235、3,939 字符，呈现另带策划稿 1,090 字符 | 同样各 48 项工具，各 1 次请求，方法长度相同，策划稿 824 字符 |
| 主请求、新图块 | 25 次，14 张，第一张在第 7 次 | 21 次，7 张，第一张在第 10 次 |
| 有内容首存 → 最后保存 → 可编辑 | 127.6 → 316.0 → 375.7 秒 | 232.9 → 340.3 → 425.8 秒 |
| 独立重开与使用 | [三页，完成所测路线](../../creative-production/quality/experiment/bridge-tests/GA2/README.md) | [三页，可操作，原工作图仍部分完成](../../creative-production/quality/experiment/bridge-tests/GB/README.md) |

[采集代码](../../creative-production/quality/evidence/chain/trace.ts#L33-L97)取发送清单的 `totals.serializedBytes`，并按本地请求投影还原图片首次交付。它不提供逐工具 Token、服务端注意力或用户首次见稿时间。两组子作者均无图片，本题没有图片素材。调用摘录有筛选，不能以空数组推断从未调用任何工具。上述数字也不能当作今天每个任务的固定开销。

**GB 暴露了最具体的接管点。** [回执第 373–478 行](../../creative-production/quality/evidence/chain/trace.json#L373-L478)中，第 11 项由宿主拿到正确的空白页结构路径，遇到需整体保留的网页内嵌有效原生题，结果为 `not_committed`。模型随后补读 4,661 字符制作说明，自行重写，给 `firstPage` 传了正文 HTML 路径，再次失败，改回 JSON 结构路径才成功。最终保存的是网页单选，用户可以猜、揭开两条记录、返回，原生题仍未兑现。交付物可用程度与任务中未兑现的要求需要同时报告。

**建议**让宿主保有原项目与空白页绑定，只把“这个题需要独立编辑，现有网页和它共用程序”交给主创判断。当题的独立性质确实重要时，允许只改题和它的宿主边界。如果用户只要求可交互的预测，直接保留原生浏览器单选行为，不额外制造一项“必须转换为果铃题”的义务。已有承诺与交互不能静默丢失。此处省下的是路径、重建和重试工作，不能代替作者选择独立揭示或按顺序揭示。

## 2. 当前主线的四道交接

### 2.1 谁决定模型看到什么

| 当前源码入口 | 实际消费与边界 |
|---|---|
| [选区准备](../../../src/renderer/document/documentSelectionCommands.ts#L25-L33)与 [ExecutionDesktopService.prepareSubmission](../../../src/main/workbench/execution/ExecutionDesktopService.ts#L676-L835) | 读取正式会话最新稿，按会话代次、修订与选区映射准备引用，绑定输入、材料、权限与模型。只读会话不会因选中目标获得写权。不要用磁盘旧稿或当前前台标签替代任务引用。 |
| [executionContextCapabilityProfile / executionContextToolProfile](../../../src/main/workbench/execution/ExecutionContextProjection.ts#L18-L79) | 依显式阶段、任务设置、被引用文件与目标选择 general、glx、office。文字、局部对象和明确授权页面还能缩小首轮定义。自然语言中出现“做个课件”不会让这里自动选择 glx。 |
| [ToolCatalog](../../../src/core/tools/ToolCatalog.ts#L264-L311)、[Gateway 目录](../../../src/core/tools/DocumentToolGateway.ts#L819-L847)、[ExecutionEngine.runTools](../../../src/main/workbench/execution/ExecutionEngine.ts#L1722-L1791) | 先区分可执行与首轮披露，再加宿主文件、程序、工作流等工具。空 `tools.load` 发现目录，指定名称或族后才扩展。局改可先带 [project.apply 的短参数](../../../src/core/tools/ToolCatalog.ts#L457-L474)。这些只减少首轮签名，模型遇到陌生能力仍需找到它、理解适用性和正确用法。 |
| [直连系统说明](../../../src/main/workbench/execution/ExecutionEngine.ts#L104-L113)与[实际注入条件](../../../src/main/workbench/execution/ExecutionEngine.ts#L2488-L2529) | 可写工作区的普通主任务在满足分支时就会收到完整新作的阶段、Skill、素材、分页和保存写法。选区、策划、委派、Office 卡等分支不同。显式 Skill 正文经格式化作为用户消息进入。首轮没有注入 Skill 正文也可能已有较长的产品操作说明。 |
| [上下文投影](../../../src/main/workbench/execution/ExecutionEngine.ts#L3628-L3635)、[实际请求](../../../src/main/workbench/execution/ExecutionEngine.ts#L4994-L5007)、[Responses.prepare](../../../src/main/workbench/providers/ChatGPTResponsesProvider.ts#L47-L120) | 发送投影后的消息与工具定义。系统说明、工具签名、工具结果、图像是不同输入。图像要真的成为 `input_image` 才算本适配器提供了画面。代码里存在某个工具、文档或 PNG 文件，均不能证明模型收到了它。 |
| [托管 ACP 提交](../../../src/main/workbench/external/acp/AcpExecutionController.ts#L146-L159)、[AcpAgentHost.prompt](../../../src/main/workbench/external/acp/AcpAgentHost.ts#L224-L236)、[ExternalMcpService](../../../src/main/workbench/external/ExternalMcpService.ts#L309-L318) | 托管会话先激活本轮能力，按交接、能力说明、显式 Skill、用户文本与引用的顺序发给客户端。固定工具表可经 [tools.call](../../../src/main/workbench/external/ExternalMcpService.ts#L537-L581) 调用新定义，图片以 [MCP 内容块](../../../src/main/workbench/external/ExternalMcpService.ts#L724-L741)返回。果铃看不到外部客户端最后怎样重排上下文。 |

[首轮 Office 的八条 ACP 记录](../../creative-production/quality/evidence/chain/trace.json#L662)均显式指定 `office-content`。WR 多一张由试验驱动加入的印样。不能以这组结果推断普通用户自然提问时工具会被发现，也不能用它否定后来新增的看稿能力。当前 [AgentFileService](../../../src/main/workbench/execution/AgentFileService.ts#L516-L532)已有写入后按选项获取印样、区分草稿与保存的分支。

### 2.2 Skill 已经承担了部分调度职责

这里是移除机械 Skill 最容易破坏的部分。

| 当前触发 | 删除它会失去什么 | 建议由什么事实接手 |
|---|---|---|
| [coursewarePlanningStage](../../../src/shared/workbench/taskCapabilities.ts#L19-L27)比对三个具体 Markdown 路径 | 阶段对首轮工具的收窄。普通文本产物是否走正文交稿也受它影响，[已有 slides 声明的任务仍能走正文路径](../../../src/core/tools/WorkflowIntent.ts#L107-L129) | 已确定的交付物是讨论、文字成稿、页面、已有对象改动或多文件工程。延用已有任务和产物信息，只在确有差异时区分。 |
| [creationManuscripts](../../../src/main/workbench/delegation/freezeTaskInputs.ts#L10-L27)、[NativeTaskRunner.input](../../../src/main/workbench/delegation/NativeTaskRunner.ts#L315-L358) | 对短稿按预算内联的路径。来源仍可读，但作者可能只收到引用 | 由这次要用的上游正文与材料关系决定。优先当前编辑段、必要依赖与同版预览，长稿保留原文读取。 |
| [presentationPreviews](../../../src/main/workbench/delegation/NativeTaskRunner.ts#L98-L119)与[调用条件](../../../src/main/workbench/delegation/NativeTaskRunner.ts#L545-L548) | 首次原生文字呈现任务、选定模型能读图时，按来源顺序最多尝试六张缩略图。只删呈现方法选择会让该条件不成立 | 看目标是否需要视觉判断、材料是否可读、当前模型能否接收，优先选中图与实际使用图。不能默认增加另一位模型。 |
| [prepareTaskSkills / readSkill](../../../src/core/tools/DocumentToolGateway.ts#L695-L750) | 根入口和制作说明的效果不同。读制作说明在非单页路径额外披露三个工程工具，Office 方法也会展开 Office 族。移除方法不应使底层执行能力失联 | 由已绑定载体、可写对象和宿主服务直接选择内部执行器。作者主动要求深入时再展开对应能力。权限继续独立校验。 |

[ScopedSkillService](../../../src/main/workbench/skills/ScopedSkillService.ts#L80-L98)区分目录过滤与按名读取。[桌面服务](../../../src/main/workbench/workbenchToolServices.ts#L324-L337)和 [BundledSkillService](../../../src/main/workbench/skills/BundledSkillService.ts#L34-L45)能把资料库路径填进方法文件。这样解决了资料在哪里，仍未替作者挑选、试排、送达可编辑的视觉关系。把教程换成一个总工具或更大的检索索引，仍然要求模型提出正确的问题。

### 2.3 文字怎样进入正式工程

1. [compileWorkflowPlan](../../../src/core/tools/WorkflowIntent.ts#L107-L162)已有一条有效的自动路径。明确给出 `output.slides` 后，软件可以接收正文、保存稿件、创建工程、引用首个空白页、装配、保存，再按宿主可用性与回执做揭示或选择检查。现行分页入口要求 Markdown 交稿，还将专用导航、揭示、题型等写进作者任务。它适合明确的分页讲演，普通网页没有必要被迫先变成这份稿件。
2. [textDeliveryBody / executionFinalReply](../../../src/main/workbench/execution/executionOutcome.ts#L43-L72)区分过程消息与自然结束的最终正文。[NativeTaskRunner.settled](../../../src/main/workbench/delegation/NativeTaskRunner.ts#L426-L463)处理交付完整性，[sealExecutionResult](../../../src/main/workbench/delegation/DelegationJobService.ts#L1295-L1307)把正文保存为候选字节。这里已有“模型交内容，软件持有成品”的可复用分工。
3. [工程协调器](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1355-L1376)把 `pagesFrom` 归一成页内容、共用 CSS 和资源目录。[addSurfaceDrafts](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1023-L1080)在候选项目内处理新增页面、结构身份和每页内容。[DocumentHostService](../../../src/main/workbench/DocumentHostService.ts#L138-L165)提供当前源码、资源与测量。[applyComponentContentBatch](../../../src/core/tools/DocumentToolGateway.ts#L446-L544)合并修改及读依赖，经 [DocumentSession.execute](../../../src/core/documents/DocumentSession.ts#L337-L374)串行提交。保留这条写入链，避免让模型再描述页面路径或维护一棵额外的 AI 对象树。
4. [有效原生声明被整体网页包住](../../../src/main/workbench/contentApply/application/typedProfessionalHtml.ts#L115-L132)会抛出明确错误，批次中该错误与必要项失败会使整批未提交。普通局部失败已有保留可用兄弟项的分支。另一路[测量不可用](../../../src/main/workbench/contentApply/applyService.ts#L414-L434)可保留程序源码并标未验。两者是不同故障，前者关系到作者明确要求的独立对象，后者只代表未取得测量结果。
5. 已有文件可走 [createCourseFromHtml](../../../src/main/workbench/htmlImport/CreateCourseFromHtml.ts#L89-L184)。完整动态文档可保留程序入口，其他内容可分节采用。该路径会新建工程、分步提交与尝试保存，不能直接当作现有稿的原子局改。若用户交付要求就是网页，保留网页工程自身入口和依赖，避免为了接入编辑器多造一份可漂移的正式源。

### 2.4 看稿、保存与人工接手

自动观察已经有两种。第一种，[pagePlaybackChecks](../../../src/core/projectFiles/componentPlatform/pagePlaybackChecks.ts#L25-L108)根据明确导航按钮、命名状态和可辨识的单题产生检查建议。[completedSlideReviewEvidence](../../../src/main/workbench/execution/workflowSlideReviewFrames.ts#L49-L126)找已声明的讲演、对应保存版、代表性实点和失败帧。它依赖 `pagesFrom`、任务名及工作流回执。换成自由 HTML 后不能假定原有观察仍会触发。

第二种，[observeUnseenInitialCourse](../../../src/main/workbench/execution/ExecutionEngine.ts#L4476-L4519)在普通新作自然结束时，可为已修改的新 GLX 补一次入口画面。有工作流、委派、冻结评审、续作或缺乏视觉能力等限制。[drive](../../../src/main/workbench/execution/ExecutionEngine.ts#L5164-L5183)在结算前调用它与 [saveInitialCreatedCourses](../../../src/main/workbench/execution/ExecutionEngine.ts#L4521-L4566)。新建、绑定文件、确有修改等条件成立才会进入首次交付保存。后续编辑保留原来的脏稿语义，参见[首次交付集成用例](../../../tests/integration/g20AiCreatedCoursePersistence.test.ts#L72-L104)。

**首存也不等于人能接手。** [ExecutionEngine 启动授权](../../../src/main/workbench/execution/ExecutionEngine.ts#L2328-L2350)设置 `holdHumanEditing`。[projectHumanEditingAuthority](../../../src/core/tools/DocumentToolGateway.ts#L1674-L1687)仅对 course-v10 安装整文档人工编辑限制，只要对应生成任务持有可写目标，人工提交就可能被 [Session 拒绝](../../../src/core/documents/DocumentSession.ts#L359-L364)。与此并存的 [HTML 选区夹具](../../../tests/integration/coreExperienceHtmlAuthorAI.test.ts#L273-L345)覆盖保留并发几何、同字段冲突。后者不能证明生成中的 GLX 也可同时拖拽。纸桥两组末存到可编辑还相差约 60 秒与 85 秒，记录不足以将全部时间归因于锁。

## 3. 哪些收益值得投资

| 证据条件 | 真实结果 | 能改变哪项决定 |
|---|---|---|
| [雾港基线](../quality-research-20261213/BASELINE.md)，母稿改编与独立交稿分列 | 三份改编继承了 67 个实例。独立 Excel 第三稿五组试算通过，文字却把 50% 到 60% 写成下降 35 个百分点 | 复用已有构图可以保证继承。要防止数字与叙事脱节，让可计算的读数、方向和单位引用同一来源。因果和解释仍要判断。 |
| [首轮](../../creative-production/quality/11-experiments.md)与[第二轮](../../creative-production/quality/round2/README.md)，多题多版本 | 首轮 3/20 可直接交付。第二轮 10/40，其中 GLX 直接交付数为 0。后者已有 95 张 Office 印样、182 张 GLX 观察图返回，仍见内容矛盾 | 两轮分母不同，不用比例差计算增益。回传画面能发现问题，无法保证作者采纳。 |
| [第二轮同稿回放](../../creative-production/quality/round2/leverage/README.md)，区分相同请求与补声明 | 不改请求，六题 18 种状态里 AG 第一题答对内容底部从 378 缩到 203，框高 205。第三页整题仍在屏外。给三页各加一处试排声明后，该页导航底端从 1,403 到 698，离线[实点记录](../../creative-production/quality/round2/leverage/flow/offline.json)可查 | 题内适配已经不需要作者主动请求。整页试排依然依赖标记，应改为从固定画幅、实际溢出、布局可调整性触发候选。 |
| [第三轮 PPTX](../../creative-production/quality/round3/README.md)，一题四稿 | Luna 由 57.40 到 63.78，全程约少 87 秒，未缓存输入加输出反增 40.3%。Astra 综合中位数 95.65 与 95.20，评委首选平分 | 速度、账单、创意与成品质量分开算。不能外推为普通 HTML 的技术偏好或稳定提升。 |
| [第四轮 GLX](../../creative-production/quality/round4/README.md)与[原始汇总](../../creative-production/quality/round4/evidence/summary.json)，独立 Codex 会话经本地适配器调用正式文档服务 | Astra 两作 96 与 87，改宽高后题注间距分别为 −16 与 16 像素。Luna 新稿也守住 16 像素，点击后仍叠字。强作者迁移高分稿，成功稿写入从 14 次到 6 次，两张[指定截图差异为零](../../creative-production/quality/round4/evidence/visual.json) | 保留跟随、层序、显现与独立编辑。迁移表明机械实现可替换，未证明软件自动发现了那个创意。单次分差还混入示例故障和首稿可见性。 |
| [第五轮归档](../../creative-production/quality/round5/README.md)与[计量](../../creative-production/quality/round5/meter/usage.csv)，软件和 Skill 改动已撤回 | Astra 终稿写入 9 到 3，总 Token 582,361 到 1,063,582。Luna 终稿写入 6 到 2，仍留旧标题。两位局改作者均未主动取用现成纹样 | 少调用不能证明负担变小。归档中的整页画层、材质与新版看稿回执不计入主线。 |

[纸桥两张图](../../creative-production/quality/evidence/chain/README.md)还给出一个反例。第一次只展开平纸，截图只有 2，结构却同时报告了 2 和 9。闭合折叠区的子项仍有尺寸。[HtmlActionPageScript.hiddenDetailsContent](../../../src/main/workbench/observation/HtmlActionPageScript.ts#L267-L304)改为核对折叠状态与实际可见性。这里应该修观察器，不能让作者重做一个本来正确的交互。

## 4. 移除专用操作的最小可行设计

**以下为提案。** 先选两处已经知道交付物是什么的场景，一处新建网页，一处对已有目标改字。复用现有的任务输入、模型回合、临时候选和正式文档提交。不为每种能力再做一套工具、Skill 与注册目录。

### 4.1 让普通内容有明确去处

| 时刻 | 模型和人得到什么 | 宿主职责与边界 |
|---|---|---|
| 发起 | 用户说“用这两张纸桥照片做一个能分别揭晓的页面，保存到课堂资料”。模型获得原话、两张缩略图及可引用文件名、目标画面条件。已有工程还给入口、相关代码和当前画面 | 延用 `prepareSubmission` 冻结权限、输入和目标。明确的创建或改写请求可按普通文件或已选字段接收内容。任务意图仍有歧义时，仅保留草稿或讨论。需要模型判断的“做什么”不强行交给关键词分类。 |
| 交稿 | 新页可直接写普通 HTML，独立揭晓可用两个 `details`。改字直接给替换句子。已有 React 工程沿项目现有入口交相关文件改动 | 单个已绑定内容目标消费完整正文。多文件用常规文件编辑或补丁，限于候选工程，并保留现有构建方式。自然语言总结、过程片段、截断、停止后的返回均不得混作正文。使用通用文件能力与完全零工具须分别计量。 |
| 预览 | 在当前作品中看到可编辑草稿。模型若还有创作动作，下一次请求只附影响判断的实图与定位，例如“两个区都展开时，继续按钮底部超出画面 7 像素” | 从已知页面入口或局部候选渲染。优先只观察变化处及相关状态。已有安全、明确可复走的路径才主动实点。外部程序可能产生真实副作用，不因按钮可见就自动遍历。无后续创作回合时直接把预览交给人，不专开评审模型。 |
| 采用 | 一次可撤销的改动，能继续拖动、改正文。人已改过同一句时保留两份文字，让人看到差异 | 通过现有宿主动作、网关和正式会话提交。检查目标与实际依赖，其他人的独立几何或兄弟对象不回写。新作按交付约定保存，原稿保留当前保存设置。报告已应用、已落盘、已验证的具体动作。 |

**空白聊天如何开始。** 已经在网页工程中、从标题编辑卡发起，或工作流已指定网页成品时，目标由现有上下文提供。没有这些信息时，模型仍要理解“交一件作品还是讨论想法”。可先把纯网页正文作为一次新建候选打开，沿宿主的普通文档交付逻辑处理。用户明确要求保存且位置可确定才写入指定位置。混合了方案解释、多个互斥版本或代码示例的回复不能靠抽取第一个围栏自动采用。此时保留原回复与可预览候选，必要时只确认影响作品的取舍。任意自然语言中可靠地区分建议、引用和最终交稿仍待验证，不能把已绑定场景的结果推广到全部聊天。

**主线需要改的四处。**

1. **任务装配。** 将第 2.2 节三个阶段文件名的业务用途移交给任务已有的目标、交付物和材料。将 [系统中的新作教程](../../../src/main/workbench/execution/ExecutionEngine.ts#L104-L113)与 [Workflow 附加写法](../../../src/core/tools/WorkflowIntent.ts#L114-L127)从普通 HTML 默认路径移出。保留明确要求先审策划、分阶段生产或指定工作流的操作。没有理由为每个短任务派两位作者。
2. **回合结束。** [目前常规任务仍要求连接支持工具](../../../src/main/workbench/execution/ExecutionEngine.ts#L2186-L2197)。已有的空工具分支是[工作流画布只读建议](../../../src/main/workbench/execution/ExecutionEngine.ts#L2464-L2468)，[contentOutput](../../../src/main/workbench/execution/ExecutionEngine.ts#L2390-L2402)也仅绑定语义目标，[仍明确要求工具写入](../../../src/main/workbench/execution/ExecutionEngine.ts#L2472-L2479)。建议仅在绑定了具体内容交付的回合允许空专用工具表，复用正文提取与完整性判断。由 [drive 的自然结束分支](../../../src/main/workbench/execution/ExecutionEngine.ts#L5140-L5170)在处理新指令、未完工作之后，将候选交回目标。不能把尚在运行的记录直接传给只接受终态的 `executionFinalReply`。如要支持连工具协议也没有的连接，再单独核对模型选择条件，包括[委派模型过滤](../../../src/main/workbench/providers/ExecutionSettingsStore.ts#L531-L557)。
3. **写回。** 单字段可复用 [boundContentCall](../../../src/core/tools/DocumentToolGateway.ts#L2513-L2522)选定替换格式，再走 [executeHost](../../../src/main/workbench/execution/ExecutionEngine.ts#L4568-L4588)。该函数的存在不表示生产主回路已经自动写入最终回复。页面和工程分支复用正式源文件或工程内容规划。软件持有身份、目标、版本和资源。写入结果未知就查询原操作，滚动回执中缺一行文字不能触发重复提交。
4. **编辑与反馈。** 普通局改的生成时间尽量只持有选区事实和候选，缩短正式写入占用，保留既有命令合并与冲突判断。若要取消 GLX 生成时整篇只读，需证明生成任务与人的变更可合并、同字段会报告冲突、撤销不会带走别人的改动，再切换相应路径。把 [同版画面筛选](../../../src/main/workbench/execution/workflowSlideReviewFrames.ts#L24-L32)从工作图命名条件中提取复用，绑定真实目标、版本、视口、状态与操作。ACP 能共享同一候选采用与保存服务，但受客户端能力限制，无法承诺每个客户端都能无工具接收中间图或撤回既有工具表。

### 4.2 模型没听过这项能力，怎样仍能用上

分清**已经确定的关系**与**尚待选择的创意**，二者需要的信息不同。

**无需告诉模型的动作。** 已有题目在点击后出现长反馈，[fitChoice](../../../src/core/course/courseRecipeRuntimeSource.ts#L128-L156)与[调用处](../../../src/core/course/courseRecipeRuntimeSource.ts#L203-L216)根据真实溢出换排、保留可读字号与必要滚动。这是软件自然执行的正例。当前 [fitPage](../../../src/main/workbench/contentApply/measurement/browserCapture.ts#L59-L134)还要求单一顶层 `data-guoling-fit="page"`，并排除非静态定位与变换。下一步可给新建固定讲演的静态单根流尝试同样的排版，先调间距、检查按钮与反馈是否能同时使用，失败还原。滚动长文、作者手工定位与故意出血的海报应保持原样。普通网页不能因为高度大于首屏就被压缩。

**只需决定效果的动作。** 用户点选原生标题，说“字后加一层随标题变化的夜蛾纹理，点击把提示换成答案”。工作台已知锚点，背景、提示与答案各有独立编辑意图。现成 [composeAdditions](../../../src/core/tools/ComponentComposeTool.ts#L49-L75)可分派到[相对插入](../../../src/core/course/composeRelativeComponents.ts#L39-L62)、[自绘装饰](../../../src/core/course/composeArtwork.ts#L11-L30)和[交替显现](../../../src/core/course/composeReveal.ts#L7)。[planLinkedFrames](../../../src/core/drivers/courseV10Operations.ts#L311-L361)维护跟随与人工调整。现有链仍需显式调用和参数。建议在已有选区和效果关系明确时，让主创只交纹样 SVG、提示和答案，位置、层序、跟随与同次显隐由宿主完成。若只说“丰富一点”，软件不应臆造答题逻辑。任意自绘 SVG 与 Canvas 也不会因此自动拥有逐笔原生编辑。

**需要作者选择的动作。** 没有现成关系时，先用当前标题、画幅、图片的真实裁切与文字长度做一个针对性试样。例如从已授权母稿取“用字形遮罩让同一纹样穿过字与背景”的处理，直接套到本题标题，展示默认和揭晓状态的局部对比。可以沿用、改写或舍弃。只在现有材料、对象和读者动作提供依据时提出，保持原方案可用。代价是试排与图像输入，也可能锚定风格。第五轮反例只支持“工具供给不足以带来采用”，尚不能证明主动试样改善审美。拿不出贴题的处理时，直接交由作者自由创作。

这里没有必要让每个新算法都占据模型上下文。浏览器接管换行与布局，题目组件接管反馈适配，已有数据绑定接管重算，源工程沿用自己的依赖与构建。新增能力尽量接在已经发生的排版、选区、数据变化、播放和保存处。只有多种实现会实质改变作品、且缺少决定信息时，才把选择以创作语言或实样给作者。专业工具保留给有意深入的任务。模型无法从完全没有给出的信息得知作者偏好，软件也无法从两个重叠矩形可靠推出谁要退场。

### 4.3 Skill 留什么

保留有条件的设计判断、可编辑范例和领域知识，例如先猜再分开揭晓、总量与分组趋势矛盾时核对权重、哪些主图不可裁切。移出默认上下文的包括目录检索顺序、工具名、文件编号、阶段引用路径、空白页定位、资源登记、保存与检查脚本。参考库要能贡献可重排、可换内容的局部处理，具体是否使用仍由作者选择。用户明确要学习接口、手写特殊实现或组织多角色工作时，详细方法仍有独立价值。

## 5. 后续原型怎样最省成本地否证

本次仅提出后续独立工作树的验证顺序，不新增试制或模型调用。

1. **先证实现有入口能少做事。** 复用已归档两图材料或同等本地输入与一份普通网页，脚本化返回完整成稿。确认首轮确实没有专用操作 Skill、专用工具或另藏的装配指令，必要材料仍在，成稿能使用、修改、撤销、重开。对照“只讨论”和中途停止，均不能写入。若需要模型补工程路径才能交付，先修接手边界。
2. **再证明不会丢人改的内容。** 复用 HTML 选区夹具及已知标题跟随稿。人在两次交稿之间移动标题并修改非目标对象，AI 只改文字，撤销后人的位置仍在。同字段冲突保留人的新值和可恢复候选。再验证重开、同一操作后态与实际导出。把“人工移位被覆盖”和“承诺的独立对象消失”视为不能替换原路径的结果。
3. **最后才判断是否放大创作。** 经授权后，若要检验自然采用与审美，给未见任务固定同一模型、素材、预算、交付深度与可用工具，只改变一项，例如有无对象上的可编辑试样。保留自由手写选项。分别记录作者采用或舍弃、失真、局改、首个可编辑稿、最终合格时间、全程与未缓存输入加输出、全部返工与盲评。若只减少调用或通过继承样式得分，结论限定为机械收益或复用收益。若增加了模型上下文且成品没有改善，撤回默认试样，保留按需能力。
