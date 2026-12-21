# 制作与交付

在内容策划和呈现脚本已可采用，或已有作品需要续写时读取。直接使用当前任务相关的正文、呈现决定、素材与已有工程，承接设计理由和必要共用决定，未规定的局部表现可自主发展。既有确认和自动推进授权持续有效。发现内容因果或呈现决定确需改变时，反馈并回改受影响部分，其他已成立内容继续使用。

## 连续互动作品

同一幅画面内的探索、试算或连续分支可以保留共同程序。用户明确授权新建并保存 GLX，且使用工作流时，在该任务声明 `output:{path:"index.html",program:{create:"作品.glx",save:true}}`。工作者写正常入口文件，按真实相对路径引用随任务提供的材料。软件从同一批封存文件装配入口、脚本和素材，只将 GLX 保存到父工作区。已有工程沿当前选区或原有工程文件修改，不重复新建。

检查最常改的对象能否直接接手。移动标记要连同点击范围，用改字确认独立标签仍在原控件中，用实际互动验证脚本。保存回执只证明文件写入。用户需要独立网页时再按要求导出。

## 表达与编辑

按内容和接手需要选择载体。普通标题、说明、图片、视频及局部布局需要直接接手时，保留相应独立对象；自然长文保持自然滚动。共享计算、控制和排版关系的实验保留合理整体，复杂表达不为可抽取而降级，不设置容器数量或原生化比例门槛。

设计 Slides 时，独立章节或场景用正式页面；同一场景内可独立进入、回看和编辑的揭示、证据对照或选择后果，优先用原生命名状态。拖动、实时计算和连续运动由 Runtime 承担，并按需要联动正式状态。沿本作已确定的空间、锚点和状态约定制作，保持人物、观察记录与操作结果的连续性。

新建或明确重做的自由范围，可以用普通 HTML/CSS/SVG 整体表达构图，由软件测量并装配可保真的独立内容。原生文字、表格、图表和选择题可用 `object.insert` 的业务输入，或有 CSS 尺寸的 `<guoling-native>` 声明；实际组合见[工程文件](../../workbench-usage/references/project-files.md#共同排版的原生组合)。模型决定内容、构图、视觉与操作反馈；软件接续身份、正式目标、资源、测量装配和事务。

已设计好的互动连同题面、证据和反馈一起进入本页首稿。比如照片分类题，在照片旁给控件留出含反馈的实际区域，直接在该处写 `<guoling-native style="display:block;width:100%;height:260px"><script type="application/json">{"nativeType":"choice","inputs":{"choice":{"prompt":"这项判断来自哪里？","options":[{"text":"画面","correct":true},{"text":"记录"}],"feedback":{"success":"说明画面里能看到的依据。","failure":"说明为何仍需要查记录。"}}}}</script></guoling-native>`。只收集立场时给 `inputs.choice` 写 `graded:false`，不标正确答案。提交只确认选择，需要解释时让下一步证据回应。实际题目、选项、理由与尺寸按本作确定。沿已选题意修改同一控件；呈现脚本中的讲者口述、素材限制和排版注记供制作取用，屏幕文字用观众能直接理解的口吻。

## 直接进入当前工程

用户授权制作并保存新讲演时，给呈现任务声明 `output:{path:"作品/02-呈现脚本.md",format:"text",slides:{create:"作品/展览.glx",assetBase:"实际素材目录",save:true}}`。软件保存人读稿、创建工程、绑定空白页、装配画面并保存，再按可用路径实点导航和选择题。已有空白稿时，`slides` 里的 `create` 换成 `project` 和 `firstPage`。

已有带逐幕 HTML 的脚本时，直接用 `project.apply {project:文档句柄,path:"pages",intent:"surface.add",firstPage:首个空白页路径,pagesFrom:"作品/02-呈现脚本.md",assetBase:"实际素材目录"}` 采用各页及共用样式。新建用 `file.write {mode:"create",content:"",name:"作品名.glx",kind:"course-v10"}`。文档句柄取创建回执的 `data.target`，`firstPage` 取 `data.course.surfaces[0].path` 的页面结构路径（`.json`）。页面正文 `.html` 不能充当结构路径。向已有作品追加页面时省略 `firstPage`。

直接制作一组页面时，把 `pagesFrom` 换成 `sharedCss:"共用样式",pages:[{kind:"slide",title:"场景名",content:"本页 HTML"},…]`。已有 HTML 文件用本页的 `from` 直接采用。内联图文有工作区素材时，让 `assetBase` 指向已授权目录，页内按相对路径引用原图。宿主测量并装配正式对象，返回页面路径供接线和续改。Flow、Spatial 和不可拆分的程序沿实际用途选择。

固定画幅里同时有多行实图、图注和来源时，先给标题与页脚留出实际高度，照片按余下空间分配。CSS grid 可用 `auto minmax(0,1fr) auto` 分配三个区，正文里的图片按实际行高缩放。需要出血的画面仍可延伸，图名、按钮反馈与署名留在可读区域。批量回执指出具体遮挡或裁切时，沿该页路径修正。

把推进写进首稿正文，例如 `<button data-guoling-nav="step.next">接下委托</button>`。按讲者节奏才出现的图注可写成 `<p aria-label="馆方图注">…</p>`，在该页的 `pages[]` 项加 `reveals:[{title:"查阅来源",show:["馆方图注"]}]`。软件按独立对象的名称建立可编辑的命名状态。同一个继续按钮先逐步显示证据，再进入下一幕。可任选先后的入口要各自控制对应内容，不能共用顺序推进。回退一步用 `step.previous`，清空进度重来用 `course.restart`。需要贯穿整作的控件时看[正式导航动作与全局控件](teacher-controller.md)。

## 按提交结果续作

核对本次装配的 `commit`、采用页数和诊断。工作流摘要的 `pageCount` 只计本次采用的页面，完整回执可沿 `sourceId` 取回。

- `not_committed` 表示这次输入没写入。沿原稿和已建空白工程修正失败处。若报 `html-native-declaration-unfulfilled`，把 `guoling-native` 放回能独立测量的外层静态布局，局部脚本可隔离在相邻的 `iframe srcdoc` 中。保留原生题和已成立的内容，用修正后的完整输入重新装配这一批，别用网页单选替掉原生对象。回执为 `unknown` 时先查原操作结果，避免重放。
- 已提交且 `usability:"partial"` 时，沿 `pageDiagnostics` 定位问题页。遇到 `html-navigation-outside-viewport`，按提示的按钮名和初始或展开状态看实图，实点判断能否继续。固定画幅优先收紧该处留白或重排，保留其他页。别重放 `surface.add`，它会新增页面。

向已观察页面或容器加入新内容，用 `project.apply {path,intent:"insert",content}`，也可用 `from` 采用授权文件或子任务成果来源，软件收齐同组相对依赖。图片和视频用 `media.insert`。已有对象先读当前内容，再以 `project.apply {path,content}` 或 `{path,edits:[{old:"已读且唯一的原文",new:"新文"}]}` 续改；普通正文、样式和脚本优先沿实际 `.content.html`／`.data.json` 修改，保留未要求改变的外框、邻居和人工修改。

页面路径已知就用 `file.read`（`source:"project"`）找到当前对象，确需内容地图才 `file.list`（`source:"project"`）。只改外框用 `object.update`，保留当前正文。具体入口见[工程文件](../../workbench-usage/references/project-files.md)。

## 检查与交回

看同版首屏及关键动作后的实图。焦点是否落在本题的证据上？题目、反馈和下一步能否同时读清、点到？沿用工作流实图，缺图时用 `view.observe` 看正式页，沿最新 `handle` 用 `view.check` 的点击或输入步骤实试。无图时只报告已有证据。结构里有文字和尺寸，仍可能折叠、被挡或在屏外。

自动检查的 `mode:"entry"` 表示从首页进入，`mode:"reveal"` 表示先做页内揭示。`passed` 只覆盖已匹配的步骤，`failed` 沿停下处找原因，`unverified` 只补所需证据。直接装配时可用 `playbackChecks` 中 `available:true` 的 `input` 调 `view.check`，看 `data.check.status` 和未匹配步骤。

补查会改变判断的动作。把初态和变化后同一位置的图案、数量与方向对照起来，再点最后出现的出口。例如任选两份记录时先开右侧，看左侧是否仍合着，再开左侧，读完两条能否继续到结语、按约定回看。试算要选一个能区分参照的输入，核对读数、图形和结论一起变化。改后沿同一动作复看受影响处，其他有效证据沿用。

按已有授权和分工保存。需要落盘时，用整文档目标调 `file.save`，确认 `savedRevision` 与 `currentRevision` 一致且 `dirty:false`。用户要求重开或离线交付时，从实际文件走相应路径。工作流仍显示部分完成时，分别说明已保存的可用内容、已补实测的动作和仍缺的结果。`workflow.complete` 不能补足未兑现的原生对象或未执行的检查。具体操作见[文件与保存](../../workbench-usage/references/files-and-delivery.md)。

## 按当前问题取用方法

- 场景、命名状态、分支和正式动作：读[场景与互动](native-scene-interaction.md)；作者控件与导航按需读[导航与控制](teacher-controller.md)。
- 素材装配、共享 Runtime、空间锚点和原生覆盖：读[装配方法](material-assembly.md)。局部布局或完整体验示例按需读[表达范例](web-composition-examples.md)，不作为必套模板。
- 需要宿主端口、`enhance` 或完整 Source 深改时，读[工程文件](../../workbench-usage/references/project-files.md)中对应操作；普通内容修改不先展开默认运行器。
- 需要真实画面或动作证据时，读[运行与观察](../../workbench-usage/references/observation.md)。承诺刷新或关闭后续玩时，按[本设备学习进度](learning-progress.md)显式接入并验证；普通运行状态不会自动成为存档。

原生题和连续格子越界时，沿回执给出的 sourcePath 回到该范围，用实测反馈高度、可用宽度改局部排法。遇到 html-navigation-text-overlap 看按钮后是否还压着句尾。整组外框只改宽高不会重排内部对象。改完实际点开最占空间的反馈并试回程。
