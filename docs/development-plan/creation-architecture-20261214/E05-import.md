# 外来 HTML 和前端工程怎样进入共编

[返回研究总览](README.md) · [主线画布证据](E02-canvas.md) · [独立研究树取证](E03-leverage.md)

**先保住原工程的运行方式，再逐项接管能可靠保存的编辑。** 一份有脚本的网页可以保持一个浏览器文档，同时让人单独拖动其中的标题。反过来，把界面拆成一百个对象，也不能让登录、搜索或按需加载自动离线。建议分开判断三件事。它靠什么运行，点到的这个实例能改什么，这次交付在什么条件下仍可用。

第一笔投入给普通 HTML、CSS、SVG 和少量 JS。让独立预览、导入、人工编辑和交付读同一版作者文件与修改，打通一个真实交互。下一笔用一个已有 Vite 项目验证文件夹接入。Next.js 先保留原服务，到能证明某条路由和操作脱离服务仍然正确时，才给相应的静态交付选项。以下区分主线源码、历史验收和待验证建议。本次没有运行外来工程、创作样本或测试。

## 一、同一份 HTML 今天会去哪里

假设来稿有两个章节、标题、一张图和一个切换单位的按钮。用户会见到以下差别。下表为主线源码核对，类型名中的 `course-v10` 仍在使用。[现行合同](../ARCHITECTURE_CONTRACT.md#L8)列出的工程和发布格式分别为 Project 11、Published 4。

| 用户的动作 | 软件实际读取和写入 | 这条路径能证明什么 |
|---|---|---|
| 双击本地 HTML | [文件类型分流](../../../src/shared/workbench/sourceFileKind.ts#L20)落到文本，编辑器按扩展名切换成 [HtmlDocumentEditor](../../../src/renderer/documentFiles/LessonDocumentEditor.tsx#L347)。[HtmlPreviewService.open](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L282)绑定入口文件、目录和会话，按当前正文注入选择代理 | 有本地文件的源码和预览。保存仍走该文档。单开 CSS、TSX 或 package.json 也可编辑文本，没有因此启动前端工程 |
| 在已有作品里点导入 HTML | [桌面入口](../../../src/main/ipc.ts#L607)调用 [HtmlImportDesktopService.import](../../../src/main/workbench/htmlImport/HtmlImportDesktopService.ts#L16)。它捕获目标页面、锚点和展示状态，读本地文件、已打开正文及相邻依赖，向 Slide、Flow 或 Spatial 的目标容器发一次 `insert` | 在本页插入内容，可进入本页的撤销链。没有遍历章节创建多页，没有将项目入口切换成网页，也没有替用户保存整件作品 |
| 让助手从 HTML 新建作品 | [内置执行器](../../../src/main/workbench/execution/ExecutionEngine.ts#L4252)和 [外部 MCP](../../../src/main/workbench/external/ExternalMcpService.ts#L848)都调用 [createCourseFromHtml](../../../src/main/workbench/htmlImport/CreateCourseFromHtml.ts#L79)。它读取当前稿，先建新文件。完整文档命中脚本或事件判断，走 `entry.html` 的 `program.set`。同一按钮只交一个动态片段，仍放进 Slide。无程序理由时才尝试[按章节拆分](../../../src/main/workbench/htmlImport/splitHtmlSections.ts#L7)，跨章节锚点等情形保留整份文档 | [setProgramEntry](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1084)建立或复用一个程序根，保留原有实质内容。创建多页的分支逐步加页并应用，遇错可能已有文件和前面已提交的页。[最终保存](../../../src/main/workbench/htmlImport/CreateCourseFromHtml.ts#L155)区分已导入与已保存 |
| 在 GLX 里自由写一页或改局部 | [工程文件协调器](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1355)支持呈现稿 `pagesFrom`，也支持直接给正文或 `from`。多页呈现稿可[同批装配](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1029)。局改由 [localHtmlInputs](../../../src/main/workbench/contentApply/application/html.ts#L337)找回已有实例，插入和重做才进行新装配 | 同一句“加按钮”，改已有对象和重做整页有不同影响范围。`entry.html` 与对应根对象的文件是[同一正式实例的视图](../../../src/core/projectFiles/componentPlatform/projection.ts#L536) |
| 提供一个公网网址 | [web.open](../../../src/core/tools/WorkbenchServiceTools.ts#L85)经 [WebResearchService](../../../src/main/workbench/network/WebResearchService.ts#L186)解码并抽取正文、图片线索、来源和版本，任务目录写的是抽取文本 | 可作为资料。仅有线上 URL 或编译后的网页，没有获得原作者的路由源文件、数据服务或构建工程 |

区分调用方很重要。仓库仍有 [prepareHtmlCourseCandidate](../../../src/main/workbench/htmlImport/prepareHtmlCourseCandidate.ts#L70) 和 [HtmlImportService.commit](../../../src/main/workbench/htmlImport/HtmlImportService.ts#L229) 等 V9 代码。上表的现行桌面与新建入口都不能用这组旧函数推断。真正汇合点是 [Gateway](../../../src/core/tools/DocumentToolGateway.ts#L390) 和 [DocumentHostService](../../../src/main/workbench/DocumentHostService.ts#L138)。规划读取基线、准备资源和测量，正式写入由 [Session](../../../src/main/workbench/DocumentHostService.ts#L424) 完成。[ContentApplyService.apply](../../../src/main/workbench/contentApply/applyService.ts#L600)已分别返回提交结果、可用性与交付状态。收到提交回执，仍可能需要修复局部或实际试运行。

### 一行脚本为何影响整页

[prepareMeasurementDocument](../../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument.ts#L124)解析元素源位置，检查可执行脚本、内联处理器及相应 URL，测量页禁用脚本和嵌入框架。[Electron 实测入口](../../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement.ts#L52)在视口模式遇到程序理由会直接保留程序。即使按钮从不触碰标题，也可能触发上述分流。这样保护了共用时钟、全页 CSS 与脚本查询，但检查的是语法线索，无法证明哪些对象必须共用同一编辑粒度。

没有这种耦合时，[assemblyContentDraft](../../../src/main/workbench/contentApply/application/html.ts#L119)可组合专业对象、Web 区域和程序。[professionalHtmlDraft](../../../src/main/workbench/contentApply/application/professionalHtml.ts#L136)能采用满足条件的文字、图片和图形，遇到实际使用自定义字体的文字、响应式候选图片、某些复杂盒模型等保留 Web。测量失败也可以[保留程序并报告待观察](../../../src/main/workbench/contentApply/applyService.ts#L423)。值得保留的是按实际保真能力分工。应改变的是让一处脚本决定用户还剩多少编辑能力。**同文档运行的标题、按钮、SVG 仍应各有自己的选择、位移和可编辑属性。**

### 已经有可接续的视觉修改

1. [HtmlPreviewPane.beginTransformAt](../../../src/renderer/documentFiles/html/HtmlPreviewPane.tsx#L195)依据可编辑状态、几何和作者键启动局部拖动或缩放，逐帧预览。[HtmlSourceEditService](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L124)核对本次加载和修订。可定位的普通样式、文本或图片能按源范围修订。需要覆盖时可补锚点，写入几何、文字、图片或样式覆盖。没有适用绑定时，[普通源码分支](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L240)不会猜一个几何目标。
2. 独立 HTML 的 [patchHtmlAuthoringRecords](../../../src/shared/html/htmlAuthoringRecords.ts#L87)会把记录与消费逻辑嵌入源文。因此保存这个文件可能加上软件维护的内容。导入 GLX 时[提取记录](../../../src/main/workbench/contentApply/applyService.ts#L55)，有记录的范围[保持原程序载体](../../../src/main/workbench/contentApply/applyService.ts#L387)。重做时[重对来源](../../../src/main/workbench/contentApply/applyService.ts#L342)，出现歧义可保留原程序与人工修改，返回未替换的原因。
3. 可复用这条链。对于已有多人维护的外来仓库，默认把无法直接回写的人工修改放在果铃工程里。用户选择交出原格式工程时，才把生效所必需的规则以可读源码、样式或小型运行模块一并交付。避免编辑过程中持续改写对方的构建产物，也避免原文和覆盖同时拥有同一个属性。

## 二、三个容易漏掉的交付差异

### 预览、保存和采用可能取到不同的依赖版本

**源码推断，待实机复现。** 把 `theme.css` 里的蓝字改成红字，先不保存，再重载 `index.html` 并导入。[独立预览](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L500)的入口来自当前文档，但普通相邻 CSS、JS 的服务分支直接读取磁盘。[采用](../../../src/main/workbench/htmlImport/readHtmlClosure.ts#L149)会先问[已打开的当前源稿](../../../src/main/workbench/DocumentHostService.ts#L400)，[文档保存准备](../../../src/main/workbench/documentSourceResources.ts#L158)也会考虑当前稿及已确认的后续版本。由此存在预览旧蓝色、采用新红色的具体可能。应让这三处消费同一份依赖内容，保持相对路径，明示未确认的外部更改。无需让作者先批量保存，也无需为每次拖动复制整目录。

### 能在本地请求到文件，不代表它被打包

例子是按钮按下后才执行 `fetch('./data.json')`。独立预览能在许可目录内按 [GET/HEAD](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L459) 服务 [JSON 等已知类型](../../../src/main/workbench/htmlPreview/htmlPreviewResources.ts#L10)，实际能否读到仍取决于路径和[内容策略](../../../src/main/workbench/htmlPreview/htmlPreviewResponse.ts#L5)。导入走另一条链。

- [readComponentProjectFileInput](../../../src/main/workbench/projectFiles/componentPlatformFileInput.ts#L147)读取当前入口，按需[递归补齐已发现的相对依赖](../../../src/main/workbench/htmlImport/readHtmlClosure.ts#L67)。[资源分析](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L1459)处理样式、脚本、模块与媒体，部分本地经典脚本会内联，模块保留路径。有来源的输入还可能[另存本次输入字节为素材](../../../src/main/workbench/contentApply/applyService.ts#L216)。分章节时这可能是当前章的正文，不能当成完整原始仓库备份。
- [JS 分析](../../../src/main/workbench/htmlImport/javascriptClosureProof.ts#L460)把 fetch 等归为网络调用，[导入诊断](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L717)明确提示本地相对数据不会随此调用打包。对[部分图片目录表达式](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L966)有专门识别，对任意计算出来的地址没有同等保证。[网络事实收集器](../../../src/components/web/resources.ts#L50)对明确的相对字面量不记为外网地址。只看导出时的网络清单，可能漏掉本例。这里没有断言某次导出一定误报成功。
- 另一个容易混淆的例子是 `import data from './data.json'`。[组件 Source 文件入口](../../../src/main/workbench/projectFiles/componentSourceClosure.ts#L13)能分析 JS、TS、JSX、TSX 等，取到的文件进入[作者工作区](../../../src/main/workbench/projectFiles/componentPlatformFileInput.ts#L335)。[esbuild](../../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler.ts#L82)按提供的文件和依赖绑定解析。[已有用例](../../../tests/integration/coreExperienceHtmlImport.test.ts#L164)覆盖这一类组件的 JS、JSON、CSS 当前稿。它没有证明 HTML 的任意网络读取或外来项目的 npm 构建可用。入口中还存在对[特定 Vite 预加载代码](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L658)及[特定 React 库](../../../src/main/workbench/htmlImport/frameworks/react1927.ts#L93)的识别，逐版追踪压缩代码形状的代价很高。

**建议**先区分模块、静态文件、同源数据请求和真实服务。对已确认只读、固定路径且随作品交付的 JSON，保留文件及请求语义，默认走目录托管。要求双击单文件时，仅对能等价表示的特定读法内联，不能丢失有意义的响应状态、相对 URL 或更新行为。分页 API、提交表单和用户私有数据继续依赖服务。运行实际观察到的请求可补充线索，未触发过的分支不能自动判为齐全。

### 三种“有了 HTML”对应三份不同的成果

| 成果 | 实际消费者和边界 |
|---|---|
| 原格式 HTML 与相邻文件 | 源文仍由文本会话维护。相对引用、文档内的覆盖和外部文件共同决定结果。单独复制入口可能遗漏依赖 |
| 工作流交付的自包含 HTML | [preparePortableHtml](../../../src/main/workbench/htmlImport/preparePortableHtml.ts#L11)只消费封存文件组。没有本地重定位需求时可原字节返回，否则对媒体、模块等做包装，特定依赖缺失会拒绝生成该交付文件。没有本地重定位需求也可能仍访问互联网 |
| GLX 的单文件 HTML 或网页 ZIP | [导出分派](../../../src/renderer/export/componentPlatform/delivery.ts#L52)经 [Published 4](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L181)处理有效状态、引用资源与网络提示，[compileCoursePlayback](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L71)选择同文档程序或[独立原生文档](../../../src/core/publish/componentPlatform/nativeProgram.ts#L8)，[编译播放器](../../../src/player/componentPlatform/compiledPlayer.ts#L202)实际消费。[offlinePrepared](../../../src/renderer/export/componentPlatform/buildHtml.ts#L47)综合准备结果和诊断。联网轻量模式还可用[已登记的远程地址](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L265)。发布物用来运行，不能据此还原原始作者工程 |

**已有验收范围。** [10 月的采用记录](../20261026-product-execution/RESULT.md#L93)有 12 项集成通过，包含完整程序、动态片段、递归引用、嵌套文档、保存冷开。部分测量用替身，不能代替响应式实测。[统一点选记录](../20261024-unified-selection-editing/RESULT.md#L48)明确分开独立 HTML 代理与完整编辑面板。[12 月现有作品](../CANVAS_COEDIT_20261212.md#L89)有离线答题、人工与工具接续、撤销重做和重开证据，限具体作品。[接续记录](../../../output/coedit-20261212/sample-edit/evidence.json)为本机文件。

**独立研究树。** 在 `C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台` 中，`docs/development-plan/amp-r7/README.md` 第 82–91 行记录 18 份接手修改，12 份 GLX 冷开，个例需改 15 处，路径字需换近似字体。说明有源码仍需大量人工理解。`amp-r8/inline.md` 第 20–35 行与 `scripts/research/amp-r8/inline.cjs` 第 47–105 行显示六种同目录 SVG 引用的小样可断网显示，但脚本字符串可能同名误判。`amp-r8/README.md` 第 19 行说明试验作品没有实际引用这些物料。这些原型不计入主线能力，也不用于推断模型自然选栈。

## 三、把完全外来的工程逐步接进来

以下均为建议。先用一个没有果铃标记的商品卡片项目推演。用户只想把“杏子”那一张拖到右侧、改标题，然后将详情页交给同事。大部分判断可由软件完成。

### 先找到能解释这幅画面的入口

1. **只读识别。** 读取所选目录的入口、package.json 脚本和包管理器声明、锁文件、工作区、配置、源码与现成产物。区分站点根、工作区根、实际启动子包和用户要改的路由。配置文件可能是可执行程序，静态阶段只提取能确定的线索。单个 `dist/index.html` 不能证明有作者源码。多个应用并存，优先使用用户当前打开的页面线索，有实质歧义时让人按页面名称或缩略图选。
2. **确定运行方式。** 自包含普通文档沿独立预览，依赖站点根路径或数据请求的静态目录保留 URL 结构并使用本地 HTTP。已在运行的服务可按授权连接，关闭标签只断开连接。要由果铃启动项目时，沿已有执行权限在独立运行目录按原包管理器和锁文件准备环境，记录实际子包、命令、地址和缺少的环境变量名。预览与生产构建分进程。取消时回收本次创建的进程和监听，不终止用户自己的服务。
3. **先验证目标是否存在。** 从入口进入详情并切换回列表，观察实际路由、资源和交互。服务返回 200 可能只是 SPA 通用首页或错误壳。若后端缺失，仍可打开已有源码、改静态外观或使用作者已提供的示例数据，界面标出卡住的动作。不能凭一张截图声称恢复了动态内容。

下载安装依赖、执行配置和启动服务属于执行代码。[npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/)要求匹配的锁文件且会移除已有安装目录，[npm 生命周期](https://docs.npmjs.com/cli/v11/using-npm/scripts/)包含安装脚本。不能把它当作读取目录时的无害动作。对授权外的程序保持源码可读，等具备合适执行环境再运行。[Electron 隔离建议](https://www.electronjs.org/docs/latest/tutorial/security)适用于显示网页的渲染环境，不能用来证明另起的 Node 进程也受同样限制。外来页面不继承工作台文件桥、凭据或登录状态。服务端依赖由运行环境提供，不把密钥写进 GLX。

### 按能持续找到的对象逐步给编辑能力

| 画面和证据 | 人可以直接做的事 | 写回位置、代价和失败处理 |
|---|---|---|
| 只有成品网页或跨域嵌入，没有内部定位权限 | 作为活的整体选择、移动、缩放、裁剪、叠加注释或原生标题，能运行时保留运行。可接受授权的原项目来继续接入 | 外框和新增对象写果铃工程。若网页禁止嵌入，原页独立打开，只保留可编辑引用与说明。没有内部句柄时明确到此为止。[浏览器同源限制](https://developer.mozilla.org/zh-CN/docs/Web/Security/Defenses/Same-origin_policy)也解释了为什么双击文件和 HTTP 站点表现可能不同 |
| 本地可测 DOM、SVG，能可靠重认标题或容器 | 直接拖动、缩放并改明确的文字或图片。编辑态拦截此次操作，运行态点击仍进入详情 | 唯一对应的静态文本、图片先局改原文件。移动保留布局占位，按父空间记录相对自然位置的偏移，保留原变换，命中框和遮挡跟随。复杂裁剪需要跨层时整体保留行为和事件归属，无法满足时明确指出该目标尚未接通自由拖动，不能用排序代替 |
| 同一 JSX 调用点渲染多张卡片，可取得稳定商品标识 | 点击杏子，只修改这项，页面重新排序后仍跟随。改全部卡片需单独表达 | 使用渲染来源、列表上下文及稳定业务标识共同定位。能追到本地独占数据则改该项，只想改此处显示则在渲染处对该项应用覆盖。几何写入独立于标题。只看 JSX 行号会改全组，只看数组序号会改错项 |
| 只有临时 DOM、虚拟列表复用节点或 Canvas 画面 | 可以标出目标区域、改可寻址上层对象、在原位置加独立绘制或文字层。能取得引擎对象时再直接操作该实例 | 区域标注可交接给 AI，不能冒充原对象。两个相同实例在重排后没有可区分的稳定事实时，软件无法恢复“刚才那一个”。保留修改和原场景，提出可识别的上层目标或请求重新绑定，不静默套在别处 |

杏子被拖出原位置后，AI 将四列改为三列。建议默认在新自然位置继续应用同一局部位移，兄弟按新布局排布。容器变化造成越界时显示真实结果并提供吸附、对齐或单独设置窄屏位置，不自动抹掉手调。若 AI 同时删了杏子，先保留原项和用户位移对应的修改，明示删除冲突。未冲突的列数和颜色仍可保存。拖动不改数组顺序，阅读顺序的改变另有显式操作。实现要验证滚动、裁剪、层叠和事件，如需改变父级或重新挂载导致组件状态丢失，不能把实现算作通过。

### 每个属性只保留一个有效写入位置

外来源码在原项目中继续维护，GLX 可以引用它，也可以在要求独立交接时携带作者文件及所需依赖。若采用内含副本，后续编辑写这份副本，外部原件保留为来源。若直接编辑外部仓库，文件修改与果铃覆盖共同进入本次操作的撤销和恢复记录。保存先核对本次涉及的源版本，写入部分失败时依现有恢复记录补完或撤回这次修改，不能让源码新值和覆盖旧值静默并存。此处的跨文件一致性是待实现能力。

运行时节点、编译结果、截图、依赖索引和热更新连接可重建。重开需从保存的作者版本还原有效修改，不能依赖昨天仍在运行的服务。节点重建后只重新定位受影响的目标。能在源文件表达的改动落到源文件，覆盖只留尚需独立表达的差异。把覆盖正式吸收为源码修改时，同一次操作移除相应覆盖，撤销也一起恢复。导出应用相同差异，编辑器探针不随包。若只有编辑器探针能让修改生效，交付仍未完成。

## 四、Vite 和 Next.js 需要分别解决什么

### Vite 客户端项目

**实现依据。** [Vite 8.0.0 服务源码](https://github.com/vitejs/vite/blob/v8.0.0/packages/vite/src/node/server/index.ts#L945-L983)先服务 public 文件，再处理模块转换、静态资源与 HTML 回退，允许中间件在入口转换前响应。[插件文档](https://vite.dev/guide/api-plugin#transformindexhtml)说明自管入口的框架甚至不会触发该 HTML 钩子。[构建清单源码](https://github.com/vitejs/vite/blob/v8.0.0/packages/vite/src/node/plugins/manifest.ts#L19-L75)显示清单需启用，可提供静态和动态导入、CSS 与资源关系。未经过构建图的 [public 目录](https://cn.vite.dev/guide/assets)也要随站点保留。

**借用方式。** 对常规客户端项目复用原 Vite 配置、别名、插件与热更新。用[服务 API](https://vite.dev/guide/api-javascript#createserver)获取实际监听地址，避免写死端口。[开发服务选项](https://cn.vite.dev/config/server-options)允许端口顺延及接口代理，代理背后的后端需要单列。优先在开发期模块转换中为作者源码建立可回溯位置，独立的页面探针报告实际几何与实例。原工程有自定义启动器则按它运行。如果只能看到浏览器结果，先给已有定位能力，不要求作者重搭项目。

生产交付用原构建流程，保留[多入口、部署基础路径](https://cn.vite.dev/guide/build)及真实输出目录，检查详情路由刷新和延迟分块。用 [vite preview](https://cn.vite.dev/guide/static-deploy) 可预览构建结果，生产部署另选实际载体。静态站点包即使可以托管，也可能依赖 API、根路径与 HTTP。尤其不能只改成相对路径就承诺双击离线。项目若使用 SSR 或中间件生成页面，按需保留服务。

### Next.js 应用

**实现依据。** [Next 16.0.0 的导出器](https://github.com/vercel/next.js/blob/v16.0.0/packages/next/src/export/index.ts#L297-L330)读取服务端引用清单并拒绝带 Server Actions 的静态导出。[静态导出说明](https://nextjs.org/docs/app/guides/static-exports)中，构建期可计算的 Server Component 能生成 HTML 和客户端导航数据。请求时读 Cookie、未枚举的动态路由、默认图像优化服务等不能靠一个静态目录维持。反例很具体，商品介绍能预生成，提交订单仍需要服务。

**借用方式。** 保留原路由、数据请求及[实际开发与构建工具](https://nextjs.org/docs/app/api-reference/cli/next)。按项目确定打包器，避免假定 Vite 或 webpack 插件能接管所有环境。先做源码位置与可见实例的对应，服务端和客户端渲染共用的内容从共同来源修改。[React hydration 合同](https://react.dev/reference/react-dom/client/hydrateRoot)要求初始内容匹配。仅篡改首屏 DOM 可能被重渲染覆盖或造成事件异常。无法共同回写时，考虑在已接入的客户端组件中应用持久表现差异，另查首次绘制是否出现跳动。

交付按[实际部署形态](https://nextjs.org/docs/app/getting-started/deploying)选择。已经配置并可完整静态导出的应用交出全部路由、导航数据和资源，仍检验客户端联网动作。需动态能力的交付运行工程或生产服务包，说明所需数据服务和启动条件。[standalone 输出](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)仍需服务器，默认不复制 public 与 `.next/static`，多包工程还要核对追踪根。只有用户明确要静态留档时才另给带说明的快照。

## 五、决定是否继续投入的最小证据

下表是后续独立工作树的验证建议，本轮没有执行。每一步只验证新增的不确定性。

| 先后 | 复用的情境和动作 | 改变决策的结果 |
|---|---|---|
| 1 | 已有 HTML 加相邻 CSS、SVG、一个按键读取的 JSON。保留未保存的样式变更，拖标题、改字、撤销重做、保存冷开，在交付物中按同一按钮 | 画面、依赖版本、位置和反馈都一致才证明普通路径成立。若相对数据仅在预览可用，优先修复依赖读取与交付，不扩充下一批解析规则 |
| 2 | 已有 Vite 卡片页，只改一个实例，排序后重载，再从生产构建打开详情 | 若覆盖只在开发期有效，优先解决实例标识与交付投影。若运行正确而无法识别单项，保留项目接入，明确该层级编辑仍未达标 |
| 3 | 选一件同时有可预生成内容和服务端动作的既有 Next 应用。用可控数据检查前后端共同改动、冷启动与核心操作 | 能按真实依赖交出可运行版本，并清楚解释无法静态交付的动作即满足服务路径。静态版本仅覆盖能独立成立的范围，不为增加离线率重写业务 |

决定优先级时，最有价值的信号是人能否在原有作品上直接完成指定改动，换一台没有编辑器缓存的环境后，接手者看到的内容和能做的操作是否仍正确。
