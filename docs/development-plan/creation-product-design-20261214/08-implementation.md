# 08　工程方案，从一次提交到同一份可编辑作品

[总览](README.md) · [产品过程](00-experience.md) · [可拆分的研发任务](09-delivery.md)

**建议直接复用当前助手、执行引擎、文档会话、网页预览和现有保存机制。** 新增的关键连接有三处。第一，用户已确定的收件位置能直接接普通正文。第二，首轮前可用的原件、专业视图与作者交回的入口处于同一份可保存内容中。第三，编辑器操作最终作用于这份原件或它确实能读取的局部变更。

本章根据本地 main `cf2f68dce` 静态核对。文中建议新增的路径均未接通，不把测试定义当作本轮实测。所有新增信息都由软件内部维护，不需要模型读懂或填写。

## 1　先让一份完整网页从正确入口进来

### 发送时保留真实用途

当前[新建菜单](../../../src/renderer/lessonWorkspace/view/OfficeCreateMenu.tsx#L66)有果铃工程、普通文档、Office 和工具入口。建议在同一处补“交互网页”，直接复用助手。它是可选快捷入口，不要求用户先选流程。已有的[助手提交](../../../src/renderer/workbench/ExecutionAssistant.tsx#L1422)和[选区预览](../../../src/renderer/workbench/ExecutionAssistant.tsx#L2233)已经区分部分操作。普通聊天仍走对话入口，完整内容可以作为新草稿打开。

沿现有[提交结构](../../../src/shared/workbench/executionDesktop.ts#L121)、[请求判重](../../../src/main/workbench/execution/ExecutionDesktopService.ts#L626)与[启动快照](../../../src/main/workbench/execution/ExecutionDesktopService.ts#L822)，把用户发起的用途保留到完成时。只需区分新网页、已绑定的直接改写和现有普通回复。新网页没有旧对象，不伪造选区。已有稿采用原文档与提交时选中的范围。把用途也纳入同一次提交的恢复信息，防止重开后把改写解释成新建。

**三种真实返回的处理。**

| 返回 | 接收处 | 不能做的事 |
|---|---|---|
| 明确新建网页，返回普通 HTML | 当前请求对应的新草稿。已有目的文件时遵循原操作决定的保存范围 | 不能先在磁盘写空文件，也不能覆盖后来切换到的标签 |
| 点击选中标题的改写，返回新标题 | 已选的那个字段。原入口要求预览就仍预览 | 不能把可见的另一处同名标题也改掉 |
| 通用对话、讨论或已经执行过写入的工具任务 | 仍是回复，可打开其中确切的独立作品候选 | 不将结尾说明再次写入，不因正文包含演示代码就自动执行 |

明确写作时直接接指定载体的内容。允许未带围栏的正文。遇到多份候选、说明与完整稿混排，软件只在边界明确时提取内容，保留原回复。片段确能在当前容器使用就接收。空稿、只有解释、断流都不给旧文档制造一次空修改。别用“必须包含某几个标签”作为通用成功条件。

### 原本只需写一次的任务只发一次

[执行引擎](../../../src/main/workbench/execution/ExecutionEngine.ts#L2390)已能保留目标并取可编辑内容，但[当前提示](../../../src/main/workbench/execution/ExecutionEngine.ts#L2472)仍要求模型使用操作工具。[画布建议](../../../src/main/workbench/execution/ExecutionEngine.ts#L2522)能不发工具，仍有专门的输出约定。建议复用前者的目标读取、后者不暴露工具的方式，直接交给原本的作者，不继承画布输出格式。

- **首次准备。** 直接写作只拿当前创作需要的正文、材料、相邻状态、保留要求和目标形式。取消这一分支的工具目录与工作流编排说明。文本或视觉连接是否能用，按本次实际输入判断。同步查看[连接选择](../../../src/main/workbench/providers/ExecutionSettingsStore.ts#L531)与[执行前提](../../../src/main/workbench/execution/ExecutionEngine.ts#L2196)。用户选定的模型及其限制要保留。
- **请求。** 在[请求准备](../../../src/main/workbench/execution/ExecutionEngine.ts#L4940)中沿原运行发送。原本不需要计划时不启动主 Agent 后再创建一个子作者。没有要求模型给工具名、意图表、调用次数、动作号或结束指令。通用工具型任务按原有需要保留，不能把整个助手改成只能写一段话。
- **收取。** 进度用于展示，只有同一请求正常结束、原操作仍有效、无工具写入、确有对应正文时才形成候选。新路径须在[常规空答重试与下一轮判断](../../../src/main/workbench/execution/ExecutionEngine.ts#L5138)之前处理。取消、停止、调整和过期返回沿现有运行身份处理，不能把旧稿合入新目标。
- **结算。** 软件自己完成可确定的写入、装配与结果呈现。针对这条单次路径，跳过为了补摘要、询问完成、空答再生成、收到新回执而再发请求的逻辑。不要修改所有任务的通用重试策略。回复太短仍有可用内容就保留。达不到要求的地方明示，不能自动派另一位作者修。
- **计量与故障。** 保留原请求记录和使用量。进入适配器、实际送出、正常收完和写入成功是不同事实。没有传输证据就不能宣布仅发一次。外部托管连接看不到内部循环时，只能报告宿主发起的次数，不能保证服务内部没有额外推理。

普通聊天中的讨论和现有工具型入口没有因此被证明只会调用一次。若用户需要空白一句话直出且不增加请求，优先在原输入框提供直接写作的上下文，或从普通首次响应中取得可打开的作品。不能先让模型决定要不要进入单次路径。

## 2　让材料在第一次请求前成为可用内容

| 输入 | 取自哪里 | 作者实际需要看到什么 | 留在软件里的信息 |
|---|---|---|---|
| 正在修改的一句话 | [当前字段](../../../src/renderer/documentFiles/html/HtmlTargetAiButton.tsx#L25)与原文档 | 原句、必要上下文、可用空间和直接相关状态 | 文档、会话、目标与原值，用户刚进行了哪些独立修改 |
| 照片和已有图片成果 | [附件处理](../../../src/renderer/workbench/attachments/AttachmentComposer.tsx#L20)、[原图作业](../../../src/main/workbench/images/ImageResultsDesktopService.ts#L249) | 图本身、正常可引用路径、会影响构图的尺寸与透明信息 | 原件字节、确切来源、授权范围、替换目标 |
| 已选表和图表 | [当前工作稿](../../../src/main/workbench/office/OfficeFileService.ts#L141)、[图表检查](../../../src/main/workbench/office/xlsxChartInspection.ts#L121) | 真实行、公式、可用的图或网页视图，以及实际差异 | 工作簿版本、行与字段关系、完整数据、导出依赖 |
| 已有讲稿或作品 | [现有材料读取](../../../src/main/workbench/execution/MaterialReadTools.ts#L52)与正在编辑的文档 | 会影响创作的原片段、局部画面、共享影响和需要保留的内容 | 完整稿、其他章节、目标范围、手调和历史 |

[输入编译](../../../src/core/execution/PayloadCompiler.ts#L100)会区别图像与文件引用，[历史索引](../../../src/main/workbench/execution/ConversationHistoryIndex.ts#L49)可能截断。仅给文件名后再关工具会让作者什么也读不到。应在提交时按真实范围解析材料，已有稿优先使用当前已授权的工作版本。可复用[冻结输入](../../../src/main/workbench/delegation/freezeTaskInputs.ts#L12)里的处理，直接任务无须为了取得材料而创建一次委派。

小表能给全就不另写摘要。大表给已选部分、实际长值、缺件和会改变设计的样本，并说明未展示范围。已生成完整名册时可直接使用名册，其余数据留在文件里。模型需要读完整内容才能作出的结论不能由样本冒充。删减应先去掉可从原件取回的无关示例和工具说明。不能以另调模型摘要、向量检索或失败后再退回文件目录作为补救。

**路径有实际内容。** 为本次可用文件给出可搬走的普通相对名，保留原目录关系。不同原件重名由软件在发出前解决，已给作者的地址指向确定的原件。图片作业的结果应当与普通附件一样进入可读资料组。现有[上游文件](../../../src/main/workbench/execution/workflowArtifacts.ts#L98)与[结果地址解析](../../../src/main/workbench/projectFiles/componentPlatformFileInput.ts#L213)有适用范围，不能要求作者书写内部结果地址。晚图必须带着原来实际接收它的位置，具体取舍见[图像分支](07-professional.md)。

## 3　新网页走文档会话，先解决一个真实断点

**当前可以创建未命名文档，当前网页预览却要求真实文件。** [文档宿主](../../../src/main/workbench/DocumentHostService.ts#L764)可以创建文档，[格式识别](../../../src/main/workbench/documentSourceResources.ts#L108)能按建议文件名判断 HTML。但[编辑器](../../../src/renderer/documentFiles/html/HtmlDocumentEditor.tsx#L117)、[预览创建](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L288)、[请求时重读](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L210)和[源码回写](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L37)都依赖文件绑定。仅新增“接收正文”无法让未命名页直接可视编辑。

建议按以下边界接通。

1. **建立一份真实草稿。** 收到入口后用[资源收集](../../../src/main/workbench/htmlImport/readHtmlClosure.ts#L67)读正文、已供给的同组文件及明确关系。对完整素材组按实际引用取用，不把所有附件塞进作品。[新会话历史初始为空](../../../src/core/documents/DocumentSession.ts#L109)，直接带成稿初始化就无法撤销第一笔。收到可用内容后，先建建议文件名为 HTML 的未命名空文本会话，再由宿主沿本轮授权把正文和已用资源作为[一次源文替换](../../../src/shared/workbench/document.ts#L38)提交。[文本驱动](../../../src/core/drivers/TextDriver.ts#L42)可一起接收两者。提交后展示草稿，首次撤销退回空白，再重做时正文和图同时回来。若已有明确空白文档，写回它，不重复建标签。已有命名文件则沿文件路径处理。
2. **同一预览服务识别两种来源。** 在[现有预览消息](../../../src/shared/workbench/htmlPreview.ts#L87)和主进程中保留文档、会话、预览和当前版本的核对。文件来源继续校验真实绑定与目录。草稿由主进程从本次文档持有的相对资源中解析，不伪造文件版本、磁盘路径，也不从任意当前目录猜。入口和资源仍由同一个预览服务提供。重开、改绑和关闭释放旧预览。
3. **手势与机器写入复用变更语义。** [现有手工编辑](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L104)会以人工身份提交。把定位与局部改写提取成可复用的计算，由真正的操作者走已有提交。不能把 AI 改成的内容伪装成人工修改。草稿换图先进入文档持有的资源，真实目录中的换图继续沿[原有处理](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L284)。
4. **第一次保存。** [文档保存](../../../src/main/workbench/DocumentHostService.ts#L637)和[资源准备](../../../src/main/workbench/documentSourceResources.ts#L158)接收同一版入口和资源。命名后释放旧预览，按新绑定重建，保留同一文档和当前修改。首存失败，保留可继续操作的草稿。未命名时从草稿取得的路径不能在首存后指向同名旧文件。
5. **交付给定文件。** 若任务本来只需在已授权路径创建成果，可先形成完整内容后走既有文件创建或保存。直接的[文件写入](../../../src/main/workbench/execution/AgentFileText.ts#L87)只证明写盘，不代表正式打开，更不代表依赖齐全。需要接手时由文档宿主打开同一份成果。不要让文档和文件服务分别把不同版本写到同一路径。

[原生文本任务](../../../src/main/workbench/delegation/DelegationJobService.ts#L1300)只封存一份正文。已有 Studio 和工作流如果也走此交稿方式，沿[文件组封存](../../../src/main/workbench/delegation/delegationArtifactClosure.ts#L101)带上被采用的原件。直接写作与已有委派共享相同的资源收集和文档应用，不能为了复用委派代码新增一次模型请求。

## 4　编辑谁、写到哪里、谁负责重算

| 情形 | 唯一可以编辑的原件 | 软件负责保留的关系 | 不另存为第二份真相 |
|---|---|---|---|
| 单文件 HTML、CSS、SVG | 当前文档中的原文与引用文件 | 能改原文就直接改。仅有运行时对应的人工例外可沿用[网页作者记录](../../../src/shared/html/htmlAuthoringRecords.ts#L71) | 现场节点、屏幕矩形、预览截图 |
| 已有 GLX 中的网页 | 工程内该页面程序或真实原生对象 | 资源、使用位置、必要的例外、原生层级。导入时[移交作者记录](../../../src/shared/html/htmlAuthoringRecords.ts#L81) | 一套编辑器另写的 HTML 和一套原生树互相覆盖 |
| 名册与工作簿关联 | 绑定状态下以工作簿为来源，网页侧保存手改区别。选择独立副本后以副本为来源 | 来源位置、原有键、显示部位和上次采用的内容。生成的视图与数据可从当前版本重做 | 指纹相同、字面相等、外观相似均不能替代关联 |
| 单文件离线副本 | 导出时的运行数据。允许独立换物时，只更新该副本 | 嵌入的图、程序、必要的重新保存能力 | 不反写工作簿和工作台，不携带不参与运行的编辑历史 |

**位置、交互、文字各自回到真实对象。** 静态文字优先改原区间。表格中的一块粘贴可复用[跨行占位](../../../src/shared/document/html.ts#L310)确定物理列，再走[已有局部批改](../../../src/shared/html/htmlSourceEdits.ts#L73)。合并范围无法唯一定位时不要拆表重建。平常拖动给原位置加实际位移，不重排邻居，实际控件与命中范围一起移动。明确固定到画布边时才改为边距约束。静态来源、共享循环与自由程序的处理分别见[实例编辑](05-edit.md)。

**以源表、用户手调和更新后的值为例。** 原值“小禾”，用户未改，来源更新为“小何”，可以应用。用户改为“何同学”且源表未变，显示“何同学”。双方都改成同一个值不制造冲突。两边改成不同新值就保留用户当前版本和更新候选。源物品已更换时，即使某句话字面相同，也不能接回原物品的迟到修改。已有[演示文字刷新](../../../src/main/workbench/office/pptxChartLinks.ts#L185)可参考这种判断。

新加的跨文档关系只在目标侧保留一份。独立可编辑网页可由已有作者记录持有，配套视图需要的来源位置也可以随该视图保存，两者择一。例如[工作簿案例](03-workbook.md)由试算子页持有来源，外页只引用子页。GLX 接管时[项目结构](../../../src/shared/contracts/component-platform/project.ts#L206)和[归档](../../../src/core/drivers/codecs/courseProjectV10Archive.ts#L53)承接必要编辑关系。当前[发布实现](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L296)会展开项目剩余字段，新增作者专用信息要在出版转换处明确剔除。运行中需要的效果仍要实际保留。

## 5　同一次用户操作只有一次有效提交

以用户正在改标题为例。提交时拿到原目标和当前句，用户等待中将图片移到左边。回复到达后，当前标题若仍是同一字段和原值，保留新图位置并在当前版本应用标题。若用户先改了标题，保留现句和候选。对已有唯一文字可以复用[宿主生成操作](../../../src/core/tools/DocumentToolGateway.ts#L2517)与[宿主执行](../../../src/main/workbench/execution/ExecutionEngine.ts#L4569)，沿现有写入权限、变更代次和[文档历史](../../../src/core/documents/DocumentSession.ts#L423)提交。该入口目前生成文字替换，不能当成所有 HTML 属性操作的通用入口。预览后采用的交互保留原来的采用动作。

一份稿的文字和随稿原件应在同一文档变更中一起生效，一次撤销恢复本次改动。跨文件的工作簿和网页分别由各自文档保存。表已成功、页未成功时明示版本差异，重新取已保存的表更新页面，不重做工作簿写入。写入结果未知时查原操作回执，不能凭聊天文字或文件名再次执行。用户中途停止时保留已生效的独立结果。只有内容仍有真实缺项才标为部分完成。

## 6　把可编辑保存和便携交付分开

[可编辑保存](../../../src/main/workbench/documentSourceResources.ts#L166)保留源关系，[单文件打包](../../../src/main/workbench/htmlImport/preparePortableHtml.ts#L11)处理引用、媒体、脚本与模块。现有[Studio 发布](../../../src/shared/workbench/studioPlan.ts#L98)和[实际文件服务](../../../src/core/tools/HostToolServices.ts#L421)只在特定交付启用该分支。新入口应由明确的离线目标选择，不能把普通存盘算成离线成品。

- **数据。** [相对网络请求](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L717)不会自动带上本地数据。软件准备的名册要在生成时直接携带所需原件与数据。任意远程接口仍需说明具体影响。
- **脚本。** [内联改写](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L1504)和[延迟程序](../../../src/components/web/authoredDocumentBootstrap.ts#L60)会改变原脚本地址。不能靠 [currentScript](https://developer.mozilla.org/en-US/docs/Web/API/Document/currentScript) 的原始文件地址去找离线素材。使用真实普通脚本节点的位置与依赖读取是两件事。外来程序依赖原目录时，可保留工程目录或明确单文件还缺什么。
- **现场状态。** 页面当前已揭晓的答案、临时选图地址、课堂上填的姓名、浏览器缓存都不是默认的交付源。按未运行的原稿和需要长期保留的修改出件，不能把当前页面快照直接存回。
- **结果呈现。** [已有时间线](../../../src/renderer/workbench/ExecutionTimeline.tsx#L495)接入实际文档或交付文件，显示“打开草稿”“打开已保存的文件”及具体缺项。没有真实存盘回执就不要显示“已保存”。生成成功、能在编辑器试用、能离线交付分别按实际状态报告。
