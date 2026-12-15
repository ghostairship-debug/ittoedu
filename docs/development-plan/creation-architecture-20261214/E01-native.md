# A　让原生组件继续承担创作主线

[返回研究总览](README.md) · 2026-12-14 · 主工作树源码与已有验收复核，未改产品，未启动新实验

**如果主要任务是演示、可操作图解、反复改稿的交互课件，我会优先选 A。** 一张图的系列、一张照片的裁切、一段反馈的触发条件，作者首次做出决定时软件就知道它们的含义。以后换数、换图、复制、改交互、出可编辑的演示文稿，都能按原含义操作。只保存最后生成的网页，会丢掉其中一些决定，还得在有人修改时重新推断。

**如果首要目标覆盖通用网页、持续变化的应用和需服务启动的工程，A 不宜独占作品结构。** 它最有价值的资产是软件已经知道怎样完成的一次专业修改，以及将这次修改可靠地送到所有消费端的能力。要求每个网页先转换成一棵果铃实例树，得不到同等确定性。下文分别标出当前实现、历史实测、外部借鉴和待验证设计。

## 1　把 A 推到最强，再考虑放弃什么

这里讨论的 A 有一个可检验的选择。**新建作品中可独立创作、放置、复用的内容，默认由果铃保存其创作含义和组合关系。** 模型可以直接写普通 HTML、CSS、SVG、JS，也可以只交内容与关系。软件用浏览器排版，能无损交给专业对象的部分交给专业对象。独特效果可以是一个带源码的程序，它有自己的内部结构，能引用其他原生对象。作品入口、组合、共享定义、事务与发布由果铃统一管理。即使从零开始，这条路线也成立，不依赖兼容旧工程的理由。

与“让任意源码工程保有自身入口和对象结构，果铃只负责编辑它”相比，A 的重要优势出现在**第二次改稿**。作者让两幅图用同一个纵轴，调换系列顺序后再改其中一个点，导出时还要能在 PowerPoint 里编辑。原生图有系列与点的身份、数值、坐标轴设置、绘制器和输出器。直接手绘 SVG 也能达到相同视觉，但单看路径无法区分纵轴上的数是数据、刻度、注释还是恰巧相等的文字。若现有图表库已经保留这些信息，就应直接使用库的模型，无须把它再翻译成第二份果铃图表。

对 A 最公平的检验是允许它自由调用浏览器、成熟库和局部程序，同时要求它解释为什么**连作品最外层**也要交给原生结构。只证明可以在原生页面里塞进一个运行中的 React 应用，尚未回答这个问题。

## 2　主线已经实现到哪里

早期[组件重构方案 §6–8](../component-platform-refactor/ARCHITECTURE_AND_REFACTOR_PLAN.md#L312)区分定义、实例、程序与派生画面，主张在自由画布上测量 HTML 后交出外层位置控制。后续[组件演进方案](../component-evolution-20261213/README.md)提出同一表格同时驱动图和读数、设计选层与离线试算。这几项仍是提案。[互通评估 §2](../GLX_INTEROP_ASSESSMENT_20261213.md#L30)列出的“能读原件”“可抽取一部分”“来源变更后仍可刷新”也是三种不同能力。以下按实际调用链判断。

### 从普通 HTML 到正式对象

1. **人工和助手有共同入口。** 人工导入由 [HtmlImportDesktopService.import](../../../src/main/workbench/htmlImport/HtmlImportDesktopService.ts#L16) 固定文档、位置和展示状态后调用 `applyComponentContent`。助手文件操作和这一调用在 [DocumentToolGateway](../../../src/core/tools/DocumentToolGateway.ts#L322) 汇合。主进程 [DocumentHostService](../../../src/main/workbench/DocumentHostService.ts#L138) 注入真实测量、编译和提交，规划阶段不能直接改稿。旧的 `prepareHtmlCourseCandidate.ts` 仍有 V9 路径，不能据此描述当前人工导入。
2. **浏览器确实在做排版。** [measureHtmlAtDesignViewport](../../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement.ts#L56) 对部分完整程序直接保留源码，适合测量的内容进入 [assembleMeasuredHtml](../../../src/core/contentApply/assembly/htmlAssembly.ts#L219)。后者处理局部坐标、绘制次序、装饰与保留区域，可去掉只负责排版的包裹元素。由 [assemblyContentDraft](../../../src/main/workbench/contentApply/application/html.ts#L86) 分配定义引用、原生子项或 Web 内容。保留区域中有合适的原生插槽时，还能留出由子实例拥有的内容。这不等于任意 React 子树都能拆出原生对象。
3. **“原生”新增的是可操作的含义。** [professionalHtmlDraft](../../../src/main/workbench/contentApply/application/professionalHtml.ts#L150) 可把合适的文字转成富文本、外观与固定尺寸，实际使用自备字体的文字、依赖 `srcset` 的图片等会保留 Web。前者指出具体字体消费缺口，补齐即可扩大支持。后者有随环境换图的规则，取某一时刻选中的图片会改变语义。固定演示页可采用初次测量后的自由外框，持续响应窗口的页面应保留活的 CSS 布局。
4. **应用成功与可用分开。** [ContentApplyService.apply](../../../src/main/workbench/contentApply/applyService.ts#L599) 将规划后的命令交给文档服务，分开报告是否提交、可用性和交付。保存一段尚待修正的程序有意义，不能因此认定程序已运行。

果铃确实大量构建在 HTML、CSS、JavaScript 和浏览器之上。额外创造的价值包括专业字段、跨画面身份、行为关系、局部修改以及可编辑输出。用浏览器已有能力替换手写排版推断值得做，单纯把上述字段换成 DOM 节点则会失去下一次操作的依据。

### 从“只改这一个”到共享实现

当前 [Project 11 合同](../../../src/shared/contracts/component-platform/project.ts#L16) 中，定义拥有角色、默认实现、可选专业身份和库来源。实例拥有业务数据、样式、外框、子项、行为、作者修改及可选的实现覆盖。根可为容器或程序，`componentSurface` 从容器实例读取工作面。展示状态由 [resolveComponentPresentation](../../../src/shared/contracts/component-platform/project.ts#L362) 投影，同一状态的 `data`、`authoring` 等按顶层字段替换，不能假设深层字段总会继承基础稿的新值。

这里有三种容易混淆的源码。普通 Web 实例可把 HTML 和本地模块作为内容数据。组件 Source 是 JS 或 TS 实现，可用内联源码或由文档持有的多文件工作区，以 [API 5](../../../src/core/components/source/componentAuthorSource.ts#L17) 接入[运行上下文](../../../src/shared/contracts/component-platform/runtime.ts#L217)。库基线则只供比较。用户提出“改标题”时，软件应根据当前选择和属性来源决定写哪一处。把查找文件、模块重绑、生命周期和资源登记一并教给模型，会让最普通的需求承担最复杂的代价。

| 作者操作 | 主线实际写入和影响范围 | 下一代保留的判断 |
|---|---|---|
| 只改图例、颜色或布局 | [componentDataEdits](../../../src/core/course/componentDataEdits.ts#L82) 处理专业数据与目标状态，位置有独立的 `frame`。图表 [runtime.ts](../../../src/components/chart/runtime.ts#L14) 从 SVG 标签找分类和系列身份，注册可编辑字段与局部几何，并在点击时发出选择事件 | 数据编辑保持数据操作，不能因改色就复制绘制代码。图表标签可编辑也不自动意味着它可单独移动 |
| 只让这一个标题多一段程序效果 | [prepareComponentAuthorSource](../../../src/core/components/source/componentAuthorSource.ts#L40) 可为有内置源码的实现准备简短入口。读取不改变工程。增强操作可包裹原实现，另接业务代码和[受管监听、订阅与清理](../../../src/core/components/source/componentEnhancement.ts#L76) | 给原生文字加行为时保留文字和外框。与正文无关的背景或特效最好另放同级对象，避免整个标题变为自定义程序 |
| 修改共享程序里一个实例用到的算法 | [人工源码编辑器](../../../src/renderer/components/ComponentSourceEditor.tsx#L110) 和[助手文件入口](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L282) 都调用 [componentAuthorSourceEdits](../../../src/core/components/source/componentAuthorSource.ts#L155)。它沿实际依赖找受影响祖先，为仍被其他根使用的模块分配新身份，重绑导入，已独享的依赖可原地改 | 写时复制（COW）适用于有明确引用图的源码。多个实例指向同一份实现时，先分清局改和改共同定义 |
| 两份实现共用同一个源码目录，期间又有人加了引用 | [CourseV10Driver.applyCandidate](../../../src/core/drivers/CourseV10Driver.ts#L48) 先核对读过的文件字节，再按[当前引用范围](../../../src/core/components/source/sourceAuthoringEdits.ts#L31)决定是否另分文件归属。资源与实现同时进入命令 | 模块依赖和文件归属是两处不同的共享。只改一条 import 或只复制目录都可能漏掉另一处 |
| 把一个局部带到另一件作品，再更新来源 | [extractComponentLibraryEntry](../../../src/core/components/library/extract.ts#L40) 取引用， [prepareComponentLibraryInsertion](../../../src/core/components/library/insert.ts#L44) 重绑身份、素材、状态和实现。[inspectComponentLibraryUpdate](../../../src/core/components/library/updateSource.ts#L60) 比较来源、当前和新版源码，统计独立覆盖 | 可解释范围和显式刷新值得保留。现有源码差异展示并未实现任意设计层或程序的自动三方合并 |

一个具体例子。甲乙两张卡共同调用“绘制 → 光晕”和“绘制 → 字形”。只改甲的光晕时，共享的绘制入口和光晕沿这条路径分出新引用，字形继续共享。若明确改公共字形，仍引用它的甲乙都应变化。代码中的[分叉与循环依赖用例](../../../tests/unit/a05AuthorSource.test.ts#L167)和[共享定义更新用例](../../../tests/integration/componentSourceImports20261031.test.ts#L89)覆盖两种意图，本次仅查源码。**一个 React 组件内部循环创建的两张卡可能只对应一个果铃实例。** 此时 COW 无法识别循环中的甲，复制外层程序也解决不了只改一张卡。

### 从屏幕上的内部对象到下一次重开

[作者字段合同](../../../src/shared/contracts/component-platform/runtime.ts#L113) 已有源区间、数据路径、作用域、局部身份、DOM 绑定和几何增量。当前通用内部记录的种类限于文字和图片。[componentAuthorEdits.ts](../../../src/core/components/authoring/componentAuthorEdits.ts#L42) 能在首次移动有唯一静态地址的元素时由软件补标识，将几何增量写入作者记录。精确的源码文字另可改原区间。[authoringRecords.ts](../../../src/components/web/authoringRecords.ts#L15) 核对绑定，按修改过的属性提交。[authoringDom.ts](../../../src/components/web/authoringDom.ts#L509) 把人工几何与程序样式合成。这是“源码拥有原始布局，作者拥有局部偏移”的现成基础。

**当前有一处可分离的限制。** [authorSpotEditCapabilities](../../../src/core/components/authoring/componentAuthorEdits.ts#L33) 先试内容写入，失败便同时关闭几何能力。[工作区拖动入口](../../../src/renderer/ui/workspaces/useComponentAuthorInteraction.tsx#L341) 实际依赖这个结果。未来若一个动态标签的文案来自不可写接口，只要对象身份和摆放层可靠，仍应直接拖动。改动应同时覆盖命中、几何写入和播放消费，不能只启用按钮。身份不唯一时也不能撤掉绑定检查，把偏移错写给下次碰巧排在同一位置的记录。

| 环节 | 当前消费者和边界 |
|---|---|
| 正式修改与恢复 | [DocumentHostService.dispatch](../../../src/main/workbench/DocumentHostService.ts#L427) 将组件命令交给 [DocumentSession.execute](../../../src/core/documents/DocumentSession.ts#L337)。按会话、版本和已读字段检查，允许符合条件的无关变化合入。撤销、重做在同一序列执行，恢复记录写入成功后接纳修改。恢复入口另有 [restore](../../../src/core/documents/DocumentSession.ts#L128) 和[落盘后尚未确认的保存恢复](../../../src/main/workbench/documentJournal.ts#L642) |
| 正式保存与重开 | [保存队列](../../../src/core/documents/DocumentSession.ts#L659) 捕获版本，把该版交给驱动序列化。期间的新修改仍为未保存。[实际 GLX 编解码](../../../src/core/drivers/codecs/courseProjectV10Archive.ts#L53) 写 `project.json`，资源和组件文件按逻辑路径建立 `resource-index.json`，相同内容可共用物理字节。重开还原各自的逻辑身份。文件名中的 V10 是内部沿用名，当前写出 Project 11 |
| 编辑与运行 | [CourseV10RuntimeView](../../../src/renderer/components/CourseV10RuntimeView.tsx#L181) 经 [ModelPlayer](../../../src/player/componentPlatform/ModelPlayer.ts#L109) 使用共享 [ComponentRuntimeWorld](../../../src/player/components/ComponentRuntimeWorld.ts#L303)。实际实现优先取实例覆盖，资源别名由运行端解析。[ComponentRuntimeHost](../../../src/player/components/runtime/ComponentRuntimeHost.ts#L366) 可沿用相同根和同代实现，区分内容更新与仅位置变化，支持协作式暂停和恢复。真实换程序可能重挂，不能保证任意局部变量不丢 |
| 网页交付 | [buildHtml.ts](../../../src/renderer/export/componentPlatform/buildHtml.ts#L29) 使用捕获稿，调用 [buildPublishedCourseV4](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L57) 编译有效实现、准备各展示状态、收集资源和网络诊断，再由 [compileCoursePlayback](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L25) 生成部分静态视图、动态组件工厂及 Web 程序。[compiledPlayer](../../../src/player/componentPlatform/compiledPlayer.ts#L138) 读取整作结构并构造工厂，共用运行世界。部分不可见程序可[推迟首次挂载](../../../src/player/components/ComponentRuntimeWorld.ts#L903)，与整包按页下载是两回事 |
| 可编辑格式 | [PPTX 输出](../../../src/renderer/export/componentPlatform/pptx/index.ts#L125) 可对合适的内置图表、表格保留原生内容及变换。无法映射的程序要求实际图面捕获并告知静态结果。即使 [validateComponentData](../../../src/core/components/validateComponentData.ts#L13) 仍按原专业身份校验字段，自定义程序也可能完全不读该字段，保留字段不足以证明视觉或专业输出等价 |

**发布边界存在两个具体问题，来自源码推断。** 一是[动态资源名](../../../src/core/components/library/references.ts#L95) 可能把整个素材目录纳入闭包。二是[插入库组件](../../../src/core/components/library/insert.ts#L184) 可保存 `library.baseline.sourceFiles`，而[发布定义](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L108) 仅单列剔除 `dataSchema` 并处理实现。[Published 4 类型与解析](../../../src/shared/contracts/component-platform/published.ts#L11) 允许该基线，编译层复制载荷后[网页模板](../../../src/core/publish/componentPlatform/buildSingleHtml.ts#L30) 继续序列化。含基线的工程可能把只用于比对的原源码带入读者包。本次没有逐包取证。应在构建发布定义时排除更新基线，原工作簿和作者专用材料与运行素材目录分开。不能一并删除 `authoring`，播放仍需应用人工修改和资源绑定。

## 3　历史证据怎样改变取舍

| 已有观察 | 可以支持的结论 | 不能推出的结论 |
|---|---|---|
| [咖啡工程实测](../../../output/unified-canvas-20261118/RESULT.md)及[原始记录](../../../output/unified-canvas-20261118/coffee-acceptance/acceptance-1795014026976/results.json#L269)中，屏幕拖动杯子 −420、+44，父层比例 1.07，局部偏移约 −392.523、+41.1215。版本 264 到 265，撤销、重做后保存 267，冷开和离线网页保留偏移 | 既有动画可以与人工摆位共存。新底层至少保住[首次按下直接拖、双击编辑、成员和组区分](../果铃工作台-统一画布点选与自由拖拽实施方案-2026-11-18.md#L7) | 任意动态列表在重新排序、改源码之后仍能找回同一项 |
| [《深蓝之下》实测](../../../output/runtime-first-blue-descent-20261120/RESULT.md)及[编辑回执](../../../output/runtime-first-blue-descent-20261120/editability/run-Q3lRje/result.json)中，标题、照片、视频和展示状态可独立改，保存与冷开同为 r84，切换前两幕复用了水体 Canvas | 程序能承担连续表现，原生层可保留专业操作。没有必要把水体每个粒子登记为组件 | 能任意点选算法内部粒子，并将其永久改成某个指定粒子 |
| 同作[三幕同绘制代码对照](../../../output/runtime-first-blue-descent-20261120/benchmark-final/comparison.json#L2380)中，果铃与直接 HTML 冷开中位数 490.3 / 178.7 ms，拖动观察光至首次反馈 16.9 / 22.3 ms，进海洋雪至可操作 169.7 / 58.1 ms | 首次反馈和真正可操作要分开看，通用播放器的启动成本值得消减 | 三组同机无头样本不能判断总体性能，也无法把全部差额归给某一个模块 |
| [三柜属性题](../../creative-production/quality/round3/glx/README.md)由[规则与可见属性](../../../src/core/course/interactionComponentFactory.ts#L17)算出选项、正误和理由，[断网操作](../../creative-production/quality/round3/glx/offline.json)验证九次改选。当前保存展开后的 choice v3 数据 | 结构化关系可消除人工重复判断的错误。软件确实能替模型完成一部分推理和实现 | 后续改单项文字并不重算原规则。若规则要持续编辑，应保存规则并派生结果 |
| [雾港夜报](../quality-research-20261213/BASELINE.md)三组母稿改编保持 67 个实例和外框样式，独立构图稿曾有判断区遮挡。[轮滑夜 PPTX 对照](../../creative-production/quality/round3/README.md) Luna 全程从 233.1 秒降到 146.2 秒，审美分项从 6.0 到 5.6 | 减少机械劳动和保留构图具有单独价值 | 不能把母稿复用算作原创，更不能用 PPTX 单题宣称 HTML 创作上限已提高 |

## 4　怎样继续投入 A 才有竞争力

以下是**待验证设计**。选择依据是软件能否承担一种可复用的专业工作。继续扩大私有标签或工具目录本身没有这种收益。

### 先做标题背后的原创效果

作者想让一束光沿着手画的曲线穿过标题背后，靠近字形时变密，最后只留下几个亮点。作者给出标题、曲线、光色和首尾两态。当前选区已给出目标，软件可直接安排下列工作。

1. 标题由文字对象持有，曲线保留原 SVG 或[可编辑的路径段](../../../src/components/shape/data.ts#L6)，效果独立放在标题下方。沿用 [frameLink](../../../src/shared/contracts/component-platform/frameLink.ts#L12) 建立同级自由布局跟随，实际前后次序另由父级决定。现有[几何操作](../../../src/core/drivers/courseV10Operations.ts#L348)会在从属物被单独移离跟随位置时解除关系。若设计要求“偏移后继续跟随”，应保存相对增量，明确提供解除跟随。不能把现有行为写成已支持该增量。
2. 借浏览器排版取得实际字形遮罩，按弧长采样曲线，在遮罩邻域计算粒子密度。分布由固定随机种子、密度、颜色和两态插值生成。仅移动整组时复用局部结果，修改文字、字体或路径才重新计算相关部分。新增可直接拖的亮点由作者点选后独立记录，原分布排除对应样本。曲线改到不能确定对应关系时，保住亮点最后确认的位置，标明已脱离路径。
3. 用户双击改字、拖动路径控制点、单调效果密度。AI 要把光改成沿笔画扩散的墨迹时，只换效果的算法，沿用文字、路径、人工偏移和层次。终端用同一组输入重建动态效果。打印只画选定时刻，若输出器支持叠层则保留上面的可编辑文字。字体无可用字形时，在当前效果上说明原因，标题仍能编辑。

可借鉴 Excalidraw 的[元素创建](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/packages/element/src/newElement.ts#L164)、[依种子生成笔触](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/packages/element/src/shape.ts#L283)和[平移时继承局部绘制缓存](https://github.com/excalidraw/excalidraw/blob/3eeb6026bc7f25884491fbadc1941aaffe0ed104/packages/element/src/shape.ts#L180)。可迁移的是少量输入控制大量细节，离散笔触无需逐条手写。种子只能在既定算法及输入下稳定结果。若效果依赖世界光源或其他对象遮挡，移动本身就是绘制输入，不能照搬位置无关的缓存。

软件怎样在模型没学过这个效果时启动它？当需求已明确“沿线、靠近文字变密”，且选区中确有文字与曲线，软件直接把这两个对象和效果参数交给已有绘制函数，回传实际局部画面及可改项。模型只决定表现与取舍。若输入仅为“更精致”，软件不应擅自加光。若预设算法做不到设计，保留用 CSS、SVG、Canvas 或程序局部替换的权利。**自动识别意图以及成品是否更好仍待验证。** 允许模型反复手写粒子循环，或把整套函数说明塞进上下文，都绕过了这项验证。

### 再看一次改数是否足以驱动整页

当前 [courseInstanceConversionEdits](../../../src/core/tools/courseInstanceEdits.ts#L152) 读取表格文字转成有限数，给**原实例**换图表定义与数据，并会移除原有实现覆盖。[图点合同](../../../src/components/chart/data.ts#L6) 存实值，`stateBindings` 只是别名。导入 Excel、粘贴表格、点击图表发事件加在一起，仍不能让标题和图表持续共享同一数据。

建议沿用[同页引用提案](../component-evolution-20261213/linkage.md#L14)，为“保留表格并据此作图”增加独立操作。作者选两列要求同时作图和大号读数，软件分配行、列、点的身份，读数单独摆放。**一个点只存引用或固定值之一。** 展示状态先确定，再将有效引用解析为原绘制器所需实值。改数后让关联视图重算，手写的同值句子保持不变。手调图的位置、系列颜色和读数格式不能因重新计算而丢失。撤销只需恢复原格和同次修改的引用。

延伸到 Excel 时，若作品要求离线独立，应明确采用带来源的选区快照，刷新时核对源和本地改动。若必须以活工作簿为准，就让工作簿和其计算引擎持续拥有公式，GLX 只记引用及断线时允许使用的最后结果与时点。有限选项可预先重算，未带引擎或缺外部公式依赖的连续输入不能假装可试算。代价在于图表编辑、状态投影、复制、网页与 Office 输出都要读懂引用。若需求只有一张静态图，直接沿用实值路径。

### 把来源更新与局部保留做细

可借鉴 Penpot 的[副本覆盖操作](https://help.penpot.dev/user-guide/design-systems/components/)、[属性同步分组](https://github.com/penpot/penpot/blob/9f2a1736a89ab2386790401f32254515a342dd06/common/src/app/common/types/component.cljc#L48)和[处理局部文字、字体与自适应尺寸的代码](https://github.com/penpot/penpot/blob/9f2a1736a89ab2386790401f32254515a342dd06/common/src/app/common/logic/libraries.cljc#L2126)。它还为 [Flex 子项与 Grid 单元格](https://github.com/penpot/penpot/blob/9f2a1736a89ab2386790401f32254515a342dd06/common/src/app/common/logic/libraries.cljc#L2707) 单独重绑。即使完整拥有对象树，也要区分文字内容、样式、自动尺寸、位置和父布局的关系。

果铃可先用现有正式修改表达“只动这张卡”。改文字后由内容决定的新高度是派生值，人工移动的偏移是局部决定。AI 调整共同字体时两者都要保留，实际高度重新测量。若用户还明确拉高了卡片，则该高度独立生效。不要一编辑就冻结整套几何，也不必为每个 CSS 属性预造同步组。只有发生共享更新、出现具体冲突的字段才需要额外记录意图。

## 5　哪些反例足以否决 A 独占整件作品

| 情境 | A 能给出的最佳回答 | 仍然要付的代价与决定 |
|---|---|---|
| AI 写 Flex 卡片，作者拖走一张，AI 后改列宽 | 保留 CSS 流内位置和兄弟排布，拖动增量叠加在目标的局部布局坐标上，屏幕位移通过父级映射换算。容器变化先重排，再应用偏移。重排另用明确手柄。若裁切祖先使目标不可见，需由软件调整可绘制层并维持输入与阅读关系 | 单次测框无法保住断点、继承和原选择器。把布局持续交给浏览器更合理。复杂遮罩、变换和跨层命中仍需实证，不能以“已写偏移”代替可见结果 |
| React 列表来自服务，排序或虚拟滚动后只改某条 | 已有稳定业务键时按“列表出现位置、记录身份、字段”保存局部表现，编辑器从当前运行项追溯到数据。更改共享模板不应抹掉例外 | 若两项完全相同且刷新后没有可再识别身份，交换它们不会改变任何可观测事实。软件无法确定原来是哪一项。可保留当前选中内容为独立可编辑副本，或让作者指定区分字段。副本不再自动跟踪原记录，不能暗中替换。若经常需此能力，应让原工程拥有列表逻辑 |
| 外来工程依赖路由、服务端数据、模块热更新或专用渲染循环 | 在果铃中保留工程入口与局部对象引用，运行时按实际对象交接可写字段。无法确定内部身份时仍可移动有稳定边界的对象、调整参数、编辑同级叠层 | 若为保行为须把原工程当作独立运行主体，原生结构已只负责外围组合。此时继续要求重写为果铃定义增加双份维护。对这些工程放弃 A 的外层强制要求 |

**采取或退出的依据。** 对固定构图、专业图表、公式、问答、独立媒体及可复用效果，继续由原生模型拥有它能兑现的语义。对活的响应式布局和已有应用，直接尊重其源和执行环境，复用同一套操作、历史、资源与交付能力。A 最大的长期收益来自让专业计算值得调用，最大长期成本来自替每种外来程序再造一个编辑器。

## 6　若获授权，下一步怎样以最少工作判断

先在独立工作树沿用已有标题和动画背景。只做一次连续任务，加入原创效果，人工改字、移动效果，AI 仅换效果算法，撤销该次替换，保存冷开并离线查看。看标题能否继续原位编辑，偏移和层次是否保留，无关实例是否未变。若新增效果还得手写全部细节，说明只做到了放置程序，创作能力的假设尚未成立。

决定是否把 A 扩至整页时，再以一个有断点且可重排的列表作反例。拖动单项，调整共同 CSS，切换宽度并排序。若依赖重新装配整页、冻结全部卡片或丢失该项的人工位置，停止扩大原生转换范围。发布改动则用一件带库来源的已有工程检查读者包不含比对基线且运行所需素材和偏移仍在。以上为后续判断方法，本阶段没有运行这些验证。
