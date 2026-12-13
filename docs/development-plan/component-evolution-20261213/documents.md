# 文档选段怎样进入作品

[返回总方案](README.md) · [互通现状](../GLX_INTEROP_ASSESSMENT_20261213.md) · 评审稿，以下为拟议能力。

**首版让作者选定一段材料，决定读者能看到什么，再把这一版放进 GLX。** 例如在“达到拨款条件”旁放一处“查看依据”。读者断网点开，先看到合同第 7 页标出的条款，可翻到同组选入的第 8 页，关闭后回到刚才的结论。要改写条款时，作者另取文字做可编辑副本，仍能对照摘引。

## 入口与三个动作

在 GLX [导入菜单](../../../src/renderer/ui/CourseImportMenu.tsx#L14)增加“引用文档选段”，可选本地文件或已打开的当前稿。从[原件编辑器](../../../src/renderer/lessonWorkspace/view/WorkspaceContentHost.tsx#L156)发起时带入当前选区，明确目标作品和页面。沿用整稿转换与新建入口，避免把内容投到后台工程。人和助手共用同一次选段、预览和采用。

| 作者选择 | 作品里得到什么 | 后续在哪里改 |
| --- | --- | --- |
| 放入阅读或演示 | 一处能展开的出处，或页面内的阅读区。页组只在自身范围翻页、放大、返回，可直接定位指定页或段 | 作者可改显示标题、初始位置、强调区域和版面。阅读内容保持所选版本 |
| 摘引 | 一段可改的引文或一张实际裁出的区域图片，附可公开的出处。已插入阅读区时可直接指向它 | 改引文只改 GLX。若只选摘引，交付物不含整页 |
| 转成可编辑内容 | Word 章节成为原生 Flow，PPTX 页组成为演示页。PDF 可取有文字层的段落或区域图 | 在 GLX 改段落、表格或幻灯片对象。打开原件编辑仍走现有 Word、PDF、PPTX 文件会话 |

采用前显示选中范围、可见页数、来源版本及具体损失。非空内容能用就允许取用，失败点标到页或对象。整页和只截一块分开预览，框出重点不会隐去其余正文。

## 按什么顺序做

### 1. 先用 PDF 打通一次离线查证

复用 [PDF 当前稿](../../../src/renderer/documentFiles/media/mediaFileDraft.ts#L31)、[页图与文字提取](../../../src/renderer/project/materialExtraction.ts#L158)和[裁切与旋转坐标](../../../src/main/workbench/mediaFiles/pdfFileEditing.ts#L15)。取作者看见的版本，包含已应用的排序、旋转和可见批注。按选定页生成可缩放页图，保留原页序号与显示次序。重点矩形按旋转和裁剪后的可见页归一化，缩放后仍指向同一处。只截一块时实际裁图，不能把完整页藏在视口外。

当前提取器会把每页文字拼成一串。首版提供逐页文字预览，作者核对后选句摘引。扫描页可读图、截取和标重点，说明无文字层。按字高亮、框选提字需要保留字块坐标，OCR、复杂表格还原另排。页图清晰度以选段中最小文字放大后能读为准，别直接沿用材料缩略图尺寸。

### 2. 让 Word 章节和原页各有用途

现有[当前稿转换](../../../src/main/workbench/office/importWordDraft.ts#L6)可读未保存修改。[当前稿新建与文件追加](../../../src/renderer/App.tsx#L582)已有分流。给[正文解析](../../../src/main/workbench/office/flowDocumentImport.ts#L24)增加标题到下一同级或更高标题、连续段落两种取法，保留选内列表、表格、图片和可解析公式。阅读时随宽度排版，转编辑复用 [Flow 导入事务](../../../src/renderer/project/flowImportTransaction.ts#L9)。保留列表原编号和相应表格布局，限定引用的图片范围。

需要页码和版式时，复用[当前稿分页预览](../../../src/main/workbench/officePreviewDesktopService.ts#L78)，作者在排版结果上另选页，走 PDF 阅读。章节不推测对应页码。排版环境不可用时仍可取正文，或由作者换用已确认版式的 PDF。转 Flow 按接受修订后的正文呈现，页眉页脚、批注、脚尾注、修订史及未转图表按[现有诊断](../../../src/main/workbench/office/flowDocumentImport.ts#L184)留在原件。

### 3. PPTX 先支持选页讲解和选页转换

沿用[当前稿取样](../../../src/renderer/lessonWorkspace/controller/useDocumentTabsController.ts#L823)和[原稿预览](../../../src/renderer/documentFiles/office/PptxFilePreview.tsx#L235)。首版页内演示明确标为“静态逐页”。按选定源页从静态预览生成页图，作者看到的就是交付画面。若复用[打印印样](../../../src/main/workbench/office/officeProofPdf.ts#L20)，遇到隐藏页须核对实际页序。遇到分步叠放遮挡，可改选原生转换、另备分步页或继续在原件播放。原稿放映器支持的效果不自动计入离线能力。

转可编辑页时，在[现有解析器](../../../src/renderer/project/pptxImport.ts#L96)按源页筛选，再把选中页的共享母版装饰、媒体和动作交给[导入事务](../../../src/renderer/project/pptxImportTransaction.ts#L195)。保留支持的对象、组内跳页和独立对象点击显隐。组外跳转提示补选或省略，切换、复杂时序和媒体自动播放按页列明。不能只截取结果中的页面数组，遗留未选页的声音或共享对象。

整稿转页当前会[显示隐藏页并省略备注](../../../src/renderer/project/pptxImport.ts#L122)，[材料提取](../../../src/renderer/project/materialExtraction.ts#L147)还会读取备注。新入口默认不勾隐藏页，不把备注混入正文或搜索。可见页注由作者另写，绑定到所选页。后续如需沿用讲稿，再从[备注部件](../../../src/main/workbench/office/pptxSpeakerNotes.ts)显式取入作者稿，单独选择公开。动态原稿嵌播也后置，按实际可携带的时间线和媒体逐项开放。

### 其他常见来源沿用现有路径

Markdown 按标题、TXT 按行取段，沿用[转 Flow 和相对图片处理](../../../src/main/workbench/office/flowDocumentImport.ts#L38)。HTML 保留[现有可运行导入](../../../src/renderer/App.tsx#L618)，只取文字时走摘引。页面依赖网络时列出影响，不承诺从发布成品还原作者工程。DOC、PPT 仍由[专用入口转临时副本](../../../src/main/workbench/office/legacyImport.ts#L12)，转换不可用时可另存 DOCX、PPTX 或 PDF。[默认打开方式](../../../src/shared/workbench/sourceFileKind.ts#L19)保持不变。宏、模板、WPS 专有格式等先走可用的标准副本，不扩展原格式回写。

## 工程、发布和更新

- **只补一个阅读能力。** 多种格式共用页图、正文、出处与定位。短文字沿用[文字浮层和范围挂接](../../../src/components/popover/index.ts#L12)，多页再补翻页和缩放。Flow 随正文放置，演示与空间画布使用原有位置和尺寸。插入复用[正式事务](../../../src/renderer/media/commitCourseMediaAuthoring.ts#L72)，内容、出处与资源一起撤销。运行时翻页、放大和收起只作用于当前阅读区。
- **原件与选段分开。** 新选段默认只将所需内容带进 GLX，原文件留在原处。当前稿若含未保存修改要标明，取样不触发原件保存，也不悄悄改读磁盘。已有整稿 PPTX 导入[可存整份源稿](../../../src/renderer/ui/productivity/PptxImportForm.tsx#L40)，继续保留此行为。以后若作者选择随工程附原件，交接 GLX 时需提示含完整文件。
- **发布只带读者所需内容。** 首版保留所选快照、公开题名、页码或章节、版本说明与跳转目标。后续为刷新补充的定位依据与比对底稿仅供作者使用。[发布实例](../../../src/shared/contracts/component-platform/published.ts#L12)可包含作者字段，[发布器](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L215)还遍历状态、图片与全局声音。新增私有字段在投影时明确排除，资源按实际使用范围收集。只用新入口取选段时，本机路径、完整原稿、未选页及私人备注均不随阅读区发布。若同工程还用过[整稿导入](../../../src/renderer/project/pptxImportTransaction.ts#L196)，原件可能已在普通素材中，旧程序[动态访问资源](../../../src/core/components/library/references.ts#L105)可能将其一同带出。按实际清单提示哪份原稿仍在包里，保留旧作品所需的资源。
- **按目标格式交付。** [离线网页](../../../src/renderer/export/componentPlatform/delivery.ts#L52)用同一阅读组件，运行无须 Office 或工作台。纸面和 Office 输出保留已转的原生对象，阅读区按所示页与出处输出并列出未展开页。需要完整页组时提供逐页附录选项。[Flow 仍走文档输出](../../../src/renderer/export/componentPlatform/pptx/index.ts#L188)。静态结果明确标出不能翻页或播放的部分。
- **后续才加“从来源更新”。** Word 记标题层级、起止段及短引文，PDF 记页次、区域与可用引文，PPTX 记源页标识、部件与标题。锚点属于原版本。换稿后先比对候选，重排、重名或扫描页无法确认时供作者重选。只替换确认的阅读内容，保留框位、手写说明和仍匹配的页注。无法对应的标注保留待重新定位，已改写的副本只提示差异。取消或找不到来源沿用原快照，历史发布物不变。

## 如何判断可交付

1. 用旋转过的合同页标一个金额，另取一处局部图。移走原件，重开 GLX 和断网 HTML，点结论落在正确金额，翻页不带动外层讲演，关闭回到原位置。局部图中看不到框外内容。
2. 在未保存的 Word 章节改一个数，取该章并转 Flow。核对新数、表格和相邻章节边界。改副本、撤销、重开，原文件和当前稿各自保持原状。
3. 用带隐藏页、备注、跨页跳转和复杂动画的演示稿选两页。核对静态模式提示和原生页可编辑对象。断网点页内跳转，检查最终网页数据及资源，确认未选页独有的文字、声音、备注及完整源稿未带出。
4. 只在实现刷新后验证换稿。插入同名章节、调换页序，检查歧义能重选，取消仍展示旧版，采用后不覆盖手改内容。
