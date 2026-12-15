[返回研究总览](README.md) · [自由拖动和跨布局的实现推演](E19-geometry.md)

# E02　从一只会动的咖啡杯倒推画布底线

**最值得留下的是从第一次按下到下次打开仍能改同一对象的能力。** 以咖啡作品为例，背景动画上的杯子能被正文挡住一部分，露出的部分可以直接拖。放手后，杯子沿原轨道继续运动，人工偏移跟着走。即使换掉底层表示，也应能在同一件作品里接续这些操作。

**最值得改变的是可编辑对象的认定。** 当前网页字段的自动发现主要围绕文字和图片，部分路径还先检查内容能否写回，才允许移动。下一代应让卡片、图形、文字盒、图片、效果层有各自可操作的边界。能移动哪一项、能改哪一段文案、能裁哪一张图、能改哪个数据源，按属性分别决定。普通拖动始终改变用户看见的位置。读序、换格、分栏、脱离布局另有明确动作。

下文第 1、2 节对照 2026-12-14 本地源码、历史报告和留存原始记录。第 3、4 节提出待讨论的方案及可证伪条件。本次未启动应用、重跑用例、制作新作品或修改实现。文中源码行号按本地快照，`output/` 链接为本机留存证据。

## 1　哪些操作已经有实证

### 一个足以淘汰弱方案的实例

《一杯咖啡的远行》r264 的杯子在全局背景 Runtime 中，正文和透明区域覆盖其上。早期虚线已勾出杯子，但正文拿走点击，播放所需的穿透又让普通浏览器事件找不到杯子。原验收只改过标题。见 [11 月 18 日方案第 3 节](../果铃工作台-统一画布点选与自由拖拽实施方案-2026-11-18.md)。

复核 [Electron 副本记录](../../../output/unified-canvas-20261118/coffee-acceptance/acceptance-1795014026976/results.json) 中的 `steps`，可把成功条件拆到下列粒度。

| 发生了什么 | 实际留下的证据 | 设计含义 |
| --- | --- | --- |
| 点露出的杯子，再点与标题重叠处 | `one-click-selected-cup` 与 `foreground-text-over-cup` 分别对应图片和标题。[另一副本](../../../output/unified-canvas-20261118/coffee-acceptance/double-click-1795014314227/results.json)直接双击未选中的杯子打开图片编辑 | 能点到背景中的对象，也要尊重前景。播放穿透不能决定编辑选择 |
| 不预选就拖动 | `single-transaction-drag` 中预览仍是 r264，松手 r265。屏幕位移 (−420, +44)，父级缩放为 1.07。视觉改动只含图片的局部偏移 (−392.523364…, +41.121495…) | 每个轴乘回 1.07 正好还原拖动量。把屏幕差直接存进去，会在横向多移 29.4 像素 |
| 撤销、重做、滚动切章再回来 | `undo-redo` 的修订分别为 266、267，`05-editor-scroll` 有离开和返回状态 | 撤销恢复内容，修订继续递增。没有把动画当前帧变成作者位置 |
| 保存、独立进程重开，再离线运行正式导出 | `cold-reopen` 为 r267，`undoDepth=0`。离线视口 1440×900，图片和父角色左上角相差约 (−420, +44)，保留穿透、切章和滚动 | 已证明修改跨保存和播放保留。**没有证明跨重启保留撤销栈**，也没有证明所有屏宽绝对坐标相同 |

这次最强证据的边界很具体。运动由父级承担，图片有独立作者记录。它不能推出同一节点上每帧重写 `translate` 的程序也能稳定移动，更不能推出整张 Canvas 内的杯子已有独立身份。

### 先后两版交互有差别

| 时点与载体 | 能引用的结果 | 不能从中推出的结论 |
| --- | --- | --- |
| 10 月 24 日 [方案](../20261024-unified-selection-editing/PLAN.md)、[实施结果](../20261024-unified-selection-editing/RESULT.md)、[实际浏览器记录](../../../output/unified-selection-editing-20261024/browser-result.md) | Slide、Spatial 原生文字单击只选，主体拖动一步历史，双击输入，完成保选，锁定有框无手柄。Flow 为一个连续 ProseMirror 编辑器，编辑时业务按钮保持 Count 0，离线点击变成 1。保存后另起 Node 服务冷开 GLX | 浏览器装配未覆盖完整桌面壳。独立 HTML 一例只测页面代理和消息接收。[交互独审](../20261024-unified-selection-editing/INDEPENDENT_REVIEW.md)和 [Flow／HTML 独审](../20261024-unified-selection-editing/HTML_FLOW_REVIEW.md)核对源码，未独立重做 GUI |
| 10 月 25 日 [交互边界修正](../20261024-regression-boundary-repair/RESULT.md) 和 [HTML 实际入口修复](../20261025-html-edit-repair/RESULT.md) | 独立 HTML 恢复“编辑／完成编辑”。双击图片先出现就近面板。真实文件留白后再双击的卡死有独立 Electron 修前修后对照。遮挡、格式、输入交接、冷开分别取证 | 原生图的裁剪、翻转和滤镜不能一概赋给网页内部图片。单独装配的格式写回与整机鼠标实测覆盖的路径不同 |
| 11 月 18 日 [三画布实测](../../../output/unified-canvas-20261118/RESULT.md) | [同一张图的三项结果](../../../output/unified-canvas-20261118/image-acceptance/real-a5G9Ck/result.json)均可首次按住直拖，屏幕 (+73, +49)，各增加一条历史。该文件的嵌套组菜单项曾在视口外超时。[Slide 后续记录](../../../output/unified-canvas-20261118/image-acceptance/real-zwhEIY/result.json)才证明右键选父组和图层选外组。[Flow 记录](../../../output/unified-canvas-20261118/image-acceptance/real-qbrGz8/result.json)证明组内直拖、整组移动、多选边框一笔移动、Esc 取消不写 | 不能把早期结果文件整体计作成功。同一张图的三项结果不足以证明三处的编组、旋转、字段吸附、无障碍输入完全等价 |
| 11 月 18 日 [同页 Flow](../../../output/unified-canvas-20261118/flow-acceptance/editor-2259/facts.json)和 [粘贴复查](../../../output/unified-canvas-20261118/flow-acceptance/final-cold-handle-clipboard/facts.json) | 120% 缩放时，滚动 440→580，纸面图的屏幕 y 从 445 变为 277。拖 (−73, +48) 写入 (−60.8333, +40)。正文图转自由对象前后左上角重合，撤销恢复读序索引 2。段落手柄重排，正文选字不写历史。相同 PNG 在活动光标与退出正文后进入不同位置 | 粘贴复查用注入的剪贴板事件。实测有滚动后拖动，无法据此保证拖动途中连续滚动、异步换字体或运动父级下每帧都准确 |
| 12 月 12 日 [共编记录](../CANVAS_COEDIT_20261212.md)和 [副本原始结果](../../../output/coedit-20261212/sample-edit/evidence.json) | 手工改第 2 页文字仍未保存，工具读到该值，一次改第 2 页另一原生字段和第 11 页网页正文。撤销只退工具改动，重做、保存、新服务重开，选择题单独挂载仍有两种反馈 | 这是文档服务、渲染器查替换、工具入口及单独挂载的验证。没有运行新模型，也没有验证任意 AI 重构 React 后的手调位置 |

**一个影响研发判断的旧断言。** 10 月的 Flow 曾允许拖段落主体重排。[旧 E2E 第 190、215–219 行](../../../tests/e2e/unifiedSelection20261024.spec.ts#L190)仍直接从段内按下，断言读序交换。11 月方案明确把重排交给手柄。当前 [SharedDocumentEditor.tsx 的 `selectReadingBlock`、`acceptObjectPointer`、`enterBodyInput`](../../../src/renderer/document/SharedDocumentEditor.tsx#L1592)分别处理选择、输入交接与双击，[第 1767 行](../../../src/renderer/document/SharedDocumentEditor.tsx#L1767)把拖动源交给 `DocumentBlockHandle`。后续触及这段时，旧断言应拆成手柄排序与内容区选择两项。这里指出语义冲突，未声称今天重跑会得到哪种错误。

## 2　从指针走到持久化，逐段核对当前实现

### 2.1 眼前是谁

1. [`componentPaintStack`](../../../src/components/web/paintHit.ts#L5) 临时让 `pointer-events:none` 装饰参与浏览器的 `elementsFromPoint`，同步恢复样式。再按显隐、背景、边框、文字行片段、伪元素、SVG 和特殊 Canvas 筛选。[外层 `visibleComponentAuthorHit`](../../../src/renderer/components/componentAuthorHit.ts#L48) 排除编辑控件，先看外层顺序，再把点逆变换到组件，询问这一层实际画了什么。未绘制可向下找，已绘制但没有内部字段时保留整个实例。两种回执不能合并。
2. [Slide 的 `resolveVisibleAt` 和 `spotFromHit`](../../../src/renderer/ui/workspaces/SlideLocationWorkspace.tsx#L536) 优先采用可见命中，组边界补缺，按挂载代次核字段。[Flow 的 `beginCanvasPress`](../../../src/renderer/ui/FlowWorkspace.tsx#L799) 单独给正常正文让路，跨 iframe 延迟回复仍保留按下身份和最新释放点。[Spatial 第 261–273 行](../../../src/renderer/ui/workspaces/SpatialLocationWorkspace.tsx#L261)接同一询问。三处仍有各自的延时和指针状态。
3. [`installAuthoringInputArbitration`](../../../src/components/web/ownedDocumentAuthoring.ts#L110) 在编辑态接管指针、双击、选字、取消和业务输入，运行态退出。[沙箱第 269–303、1774–1817 行](../../../src/player/components/runtime/SandboxComponentRuntime.ts#L269)保留原按下字段及手势阶段，观测回报转为源区段或作者记录地址，预览经原实例返回。**沿这一链路能定位某个已登记字段，和理解页面内所有业务对象是两件事。**

现有命中近似有明确边界。[绘制判断第 58–121 行](../../../src/components/web/paintHit.ts#L58)对普通图片、视频、带背景图或特效的盒子可按整盒接受，对文字看行片段。只有特定装饰 Canvas 在可读、无歧义变换等条件下才采一个像素。透明 PNG 缺口里能看到后方虚线的 [像素验收](../../../output/unified-canvas-20261118/slide-spatial-outlines/verified-KZmwTN/facts.json)，证明线段合成正确，**没有证明每次点击该缺口都能点到后方对象**。这也是不宜用截图替代真实指针验证的原因。

### 2.2 命中的部分能改什么

| 现有职责 | 源码依据 | 可迁移价值和局限 |
| --- | --- | --- |
| 普通组、嵌套和多选 | [`resolveGroupSelectionIntent`](../../../src/renderer/documents/containerEditingContext.ts#L33)沿正式父链保留具体成员。[`freeSurfaceTargets`、`selectedFreeTargets`、`hitFreeGroupEdge`](../../../src/renderer/componentPlatform/surfaces/slide/targets.ts#L25) | 透明普通组可以按可见子项重算框，含背景、裁切等组保留绘制边界。组边约 4 屏幕像素热区。选中祖先时去掉其后代，防止同一位移算两遍。框选有范围与完全包含语义，不能拿框选规则替代直接点选 |
| 自动发现网页字段 | [`eligible`、`readReactScopes`、`scopeOf`](../../../src/components/web/authoringDom.ts#L276)，[`resolve`](../../../src/components/web/authoringDom.ts#L394)，[显式字段注册](../../../src/player/components/runtime/SandboxComponentRuntime.ts#L663) | 自动入口筛选 `img` 和有效文本。读取已提交 React 树的 key、部分 id 属性及 DOM 作用域，结合结构、原值和上下文唯一绑定。列表下标不足以当永久身份。显式程序字段是另一个入口。自动发现文字并不自然产生其卡片、图形、伪元素或着色器的可写地址 |
| 内容与位置能力 | [`authorSpotEditCapabilities`](../../../src/core/components/authoring/componentAuthorEdits.ts#L33)，[Slide 第 501–516 行](../../../src/renderer/ui/workspaces/SlideLocationWorkspace.tsx#L501) | 先以原值试构造内容写入，失败时内容、几何一并为假。Slide 还会跳过无内容能力的字段。[共享字段入口](../../../src/renderer/ui/workspaces/useComponentAuthorInteraction.tsx#L191)也以内容可写筛选已选字段。对“由数据计算且禁止改值、但允许移动的读数”过强。这是当前入口耦合，可以拆开，不需要重做播放器 |
| 原位输入 | [`useSlideNativeTextEditor`](../../../src/renderer/ui/workspaces/useSlideNativeTextEditor.tsx#L82)，[正文完成输入](../../../src/renderer/document/SharedDocumentEditor.tsx#L1552)，[网页文字抑制与选区](../../../src/components/web/authoringDom.ts#L799) | 原生富文本、表格单元格、图表标签、网页字段保留不同输入实现。光标、范围、组合输入、失焦与提交都依赖原编辑器。网页纯文本输入不能推作任意混排富文本。输入中的拖动扩选，退出后再拖对象 |
| 图片 | [`ImageEditControls`](../../../src/renderer/editing/image/ImageEditPanel.tsx#L27)，[`cropImage`](../../../src/components/image/edit.ts#L17)，[网页图片替换](../../../src/components/web/authoringDom.ts#L497) | 原生图局部裁切同时修正 frame，保留父级旋转或剪切，支持显示方式、翻转和滤镜。网页 `picture/srcset` 替换有专门恢复逻辑。支持替换与有完整裁切、效果控制应分开申明 |

**还有一种很有价值的混合实现。** 网页可以给原生子件安排位置。[沙箱的 `inline.mount`](../../../src/player/components/runtime/SandboxComponentRuntime.ts#L1544) 在宿主实际挂载子件，[`placeInlineSlot`](../../../src/player/components/runtime/SandboxComponentRuntime.ts#L1302)按网页上报的布局矩阵、iframe 与宿主矩阵合成位置，并裁到实际视口。[Slide 双击入口](../../../src/renderer/ui/workspaces/SlideLocationWorkspace.tsx#L1334)可由此进入原生编辑器。[原生编辑投影](../../../src/renderer/authoring/nativeInlineAuthoring.ts#L27)只接受可唯一找到的已挂载文字、公式、表格或图表，并抵消旧自由框变换以对齐实际槽位。由此可见，保留网页排版与原生输入已经有具体实现路径。只改子件旧 frame，不能据此保证槽位内也会移动。若沿用，需在实际布局结果上合成实例偏移，同时让编辑、命中、播放都采用它。

### 2.3 跟手为何成立

当前实现有一组可直接复用的二维运算。[基础矩阵](../../../src/core/components/geometry/index.ts#L38)按外到内组合，[`reparentFrame`](../../../src/core/components/geometry/index.ts#L165)在更换父级时保留世界几何。[`FreeTransformGesture`](../../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture.ts#L55)冻结初始框和指针，每次从起点计算，允许传入新的视口矩阵。以下 P 为父到画布的矩阵，F 为局部框的矩阵，D 为画布上的目标变换。

~~~text
新局部框 = P⁻¹ × D × P × F
换父级时 = 新父⁻¹ × 旧父 × F
~~~

多选时同一个 D 分别换算进每个父级。缩放文字盒默认改宽高引发重排，单图默认保比例，旋转可按 Shift 取 15° 步长。拖动吸附用边界、中心和可选设计尺寸，默认容差按 6 屏幕像素折算，Alt 跳过。多选缩放与单个文字改盒宽的语义不同。相关 [手势断言](../../../tests/unit/g1FreeTransformGesture.test.ts#L15) 和 [组选择断言](../../../tests/unit/groupSelectionExecution20261028.test.ts#L26)可定位，本文没有运行它们。

| 入口 | 读什么、写什么 | 尚未统一处 |
| --- | --- | --- |
| Slide | [`workspaceSlideAuthoring.ts` 86–164](../../../src/renderer/ui/workspaceSlideAuthoring.ts#L86) 选成员、多选或组，过阈值显示预览与吸附线，松手复核身份、原框、父级及锁，再单批交付。内部字段另走 [`finishInternalGesture`](../../../src/renderer/ui/workspaces/SlideLocationWorkspace.tsx#L611) | 普通对象有吸附候选，内部字段的局部手势构造没有同等候选输入。选到字段不能回退为挪动整页 |
| Spatial | [第 193–239 行](../../../src/renderer/ui/workspaces/SpatialLocationWorkspace.tsx#L193) 分别计算世界相机、视口控件、语义可见性。[第 491–569 行](../../../src/renderer/ui/workspaces/SpatialLocationWorkspace.tsx#L491) 分开平移镜头与对象变换，逐帧合并预览，释放时补最终点并滤去无变化项 | 此处是带镜头的空间画布。这个证据不涉及任意三维网格、深度歧义或骨骼动画 |
| Flow | [`flowPaperPoint`、`flowFrameFromClientElement`](../../../src/renderer/ui/flow/flowOverlayPlacement.ts#L13) 把边框、滚动与缩放消进纸面坐标，原生图表用 SVG 设计视口。[`flowFloatingFrameEdits`](../../../src/renderer/ui/FlowWorkspace.tsx#L149) 处理纸面、视口与段落锚，[`moveDrag`](../../../src/renderer/ui/FlowWorkspace.tsx#L1388)重读当前原点。[`flowPlacementEdits`](../../../src/core/course/courseFlowEdits.ts#L44)将归属与位置一起改，活动正文粘贴单独[按焦点路由](../../../src/renderer/app/useCourseCanvasPaste.ts#L111) | [多选框](../../../src/renderer/ui/FlowWorkspace.tsx#L990)可整体移动，明确关闭多选缩放与旋转。正文图当前可用[“自由摆放”转换](../../../src/renderer/ui/FlowWorkspace.tsx#L748)，不能把独立网页卡片都套进这一步 |
| 网页字段 | [`geometry`](../../../src/components/web/authoringDom.ts#L651) 从实际盒子和祖先变换还原局部几何，计入边距、缩放、百分比原点及源变换。[`authorSpotGeometryFromFrame`](../../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture.ts#L139)仅提取作者增量。[`apply`](../../../src/components/web/authoringDom.ts#L509) 合成独立 CSS 变换，保留原样式供恢复 | 自动几何要求可测量的 HTML 元素和父级，排除根、共享同一父元素的多段文字、SVG 元素及非二维矩阵。外层 [`componentClientMatrix`](../../../src/player/components/runtime/componentClientMatrix.ts#L6) 读取祖先 `transform`，内部 [`linearTransform`](../../../src/components/web/authoringDom.ts#L629) 另读 `rotate/scale/zoom`。跨层时要明确各段含哪些因素 |
| 独立 HTML 文件 | [`HtmlPreviewPane` 第 195–264 行](../../../src/renderer/documentFiles/html/HtmlPreviewPane.tsx#L195) 复用局部手势、按帧预览、以释放点为准。[第 694 行](../../../src/renderer/documentFiles/html/HtmlPreviewPane.tsx#L694) 接八向缩放。[`HtmlSourceEditService`](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L160) 把作者记录及必要锚写入源文件事务 | 当前这条指针入口只有拖和缩放。共享算法支持旋转，不能据此声称这个入口已提供旋转手柄。独立 HTML 与 GLX 的落盘形态也不同 |

### 2.4 组合、复用和历史由谁维护

- [人操作的组合入口](../../../src/renderer/composition/selection/selectionObjectCommands.ts#L17)调用 [`prepareCourseGroup`](../../../src/core/course/courseGroupEdits.ts#L64)。它换算成员和状态覆盖，保护相互遮挡的夹层、共同绘制效果和引用。当前要求同父自由对象，同一放置平面，明确排除部分 Flex／Grid 父布局。这个限制针对**结构编组**，不能据此断言所有 CSS 子项都无法拖动。
- [`crossSurfaceCommands`](../../../src/renderer/composition/crossSurfaceCommands.ts#L215) 捕获粘贴落点、原父矩阵和纸面框。[复制规划](../../../src/core/course/courseObjectEdits.ts#L216)处理新身份、依赖、资源和已知关系。[删除和层次顺序](../../../src/core/course/courseObjectEdits.ts#L22)是独立操作。对齐、分布由 [`courseGeometryEdits`](../../../src/core/course/courseGeometryEdits.ts#L14)按世界四角与间距求解，UI 和 [工具入口](../../../src/core/tools/DocumentToolGateway.ts#L3687)都调用它。混合视口有[临时投影后反算](../../../src/renderer/ui/workspaces/mixedGlobalGeometry.ts#L20)，缺段落计量时会明确拒绝相应对齐。
- [字段几何提交](../../../src/core/components/authoring/componentAuthorEdits.ts#L42)只比对改动的几何属性。首次静态精确命中但绑定有歧义时，可在同一事务补入 `data-cw-author-key`。[`prepareWebAuthoringRecordEdits`](../../../src/components/web/authoringRecords.ts#L15)核对绑定，合并局部样式、几何与内容。[共享字段手势](../../../src/renderer/ui/workspaces/useComponentAuthorInteraction.tsx#L302)处理迟到命中、失焦交接、取消和一次提交。
- [`CourseV10DocumentBridge` 第 417–460 行](../../../src/renderer/documents/CourseV10DocumentBridge.ts#L417)捕获当前草稿、会话、表面、状态与选择，把展示状态修改映射回正式路径。[DocumentSession 第 357–455 行](../../../src/core/documents/DocumentSession.ts#L357)按操作、版本或读取依赖处理冲突，接纳变更、合并相邻同作者同组历史、处理撤销与重做。已有生成期间阻止人工正式写入的分支。这里能复用的是同一份文档与可撤销交接，不能把它描述成任意并发协作已经解决。类名里的 V10 也不能替代[当前工程版本合同](../ARCHITECTURE_CONTRACT.md#L8)。

## 3　下一代要保住的动作和真正需要的新能力

### 3.1 把选择、内容和几何分开决定

以一张 React 卡片为例。背景由 SVG 渐变和光晕组成，缩略图能替换，标题来自数据，右上角读数由价格和数量算出，点击按钮能翻至详情。软件只需要回答三组直接影响这次操作的问题。

| 用户动作 | 软件当场需要的事实 | 执行结果 |
| --- | --- | --- |
| 点读数，按住拖 | 当前画的是哪张卡、哪块读数，父层怎么变换，是否有这个实例的独立位置 | 直接移动该读数，保留公式和单位。双击可以进入数据来源或数字格式。不能改公式不影响拖动 |
| 点卡片底板，拖照片或组边 | 点击处的最前绘制对象、可选父级、当前显式组边界 | 底板选卡，照片选图，组边移动组。层级列表直达深层对象或重叠对象。已经在多选中的成员短按可收成单选，拖选区边框整体移。无几何的文字范围不能突然把父卡拖走 |
| 改标题中的重点词 | 同一标题盒上的字符范围、字体与混排、原值来源、当前组合输入状态 | 文字盒可移动，双击原位落光标，输入态拖选文字。若标题是 `<h2>看见 <em>证据</em></h2>`，保留强调、链接和事件。显式把某一词变成独立标注时才拆出一个新对象 |
| 换图、裁切、调整光晕 | 是实例资源、共享源、响应式候选还是程序绘制，裁切发生在图像哪个局部空间 | 对当前实例换图并保留显示框。原图不消失，裁切和滤镜可回调。光晕独立改参数，标题不栅格化。若图是 `background-image` 多重背景之一，绑定该层或提为可编辑的背景图，不能改最近的 `img` |
| 点翻面按钮，观察反面后再改 | 当前编辑或运行意图、状态、当前挂载和控件地址 | 编辑时可点选、移动、改字，无业务触发。试运行才真实翻面。暂停在反面后操作反面目标，默认保留其状态作用域。运行时分数、播放头和镜头不会随一次拖动写回初始状态 |

实施上可先在现有命中结果旁保留一个**可独立呈现的边界**。它可能是原生 frame、HTML 卡片容器、SVG 图形、组件内部的已绑定实例。它和文字来源可共享身份，也可以是祖先和子字段的关系。由当前操作分别尝试构造位置、文本或图片写入。选区、虚线、实线、工具条、键盘和 AI 都使用相同的当前目标，按同一变换显示。无需让模型为每个标签手写声明，也无需给每个 DOM 节点都加变换层。

[早期 GrapesJS 原型](../component-platform-refactor/ARCHITECTURE_AND_REFACTOR_PLAN.md#L279)首次拖拽时曾把 `em` 从标题里拉出。仅允许最深 DOM 节点拖动会重现这类问题。反过来，只有一张整页可拖的 Web 外框又会失去杯子的体验。默认路径要能从可独立呈现的边界进入内容，必要时用层级列表直达内层，不能强迫用户预先挑 HTML、React 或原生模式。

**新增、复制、删除也要认同一个对象。** 现有 [作者记录与字段输入合同](../../../src/shared/contracts/component-platform/runtime.ts#L127)限于文字和图片，[跨画布动作路由](../../../src/renderer/composition/crossSurfaceCommands.ts#L401)在当前精确选区上不会执行整对象复制、剪切、粘贴、重复或删除。这避免了按 Delete 误删整个父组件。增加位置能力时应保留这份保护，同时给真正独立的子对象接入对应的结构操作。例如画布新增标注默认落在落点，粘到正文光标才进入读序。复制一张卡时需要生成新实例和局部绑定。删除标题里的几个字只改文字范围，删除订单卡的显示实例不应暗删外部订单记录。若要删除的是数据，应通过明确的数据操作完成。

### 3.2 一次改动怎样走完

**以下是待验证的操作推演。** 三列里只把订单 B 的卡片右移 48、上移 12，再改 B 的标题，随后让 AI 改成两列。为了清楚起见，例中拖动量已从屏幕换算到父级 CSS 像素。

1. **按下即锁定 B。** 运行视图将指针处的绘制边界和当前数据项关联到订单 B。源位置只表明这是哪一段列表模板。按下后若排序、虚拟滚动复用节点或回复迟到，始终按原身份和实例代次复核，不能写到现在占据第二格的 C。
2. **过阈值即移动真实内容。** 保留现有约 3 屏幕像素判别。先按原父和视口变换保存抓取点，手势进行中重算实际滚动与镜头，合并每帧最新位置。对可控动画暂时冻结本次编辑的相位，保持父级运动关系，释放后按原规则继续。吸附先在共同可见空间求同一个位移，Alt 可自由越过。虚线和手柄只作反馈，卡本身、文字和点击区必须一起移。
3. **松手只交一次。** 让 Flex/Grid 继续算 B 的正常位置，保留原占位与读序，其他卡不补位。仅存 B 实例在该锚点上的 (+48, −12)，不改数组、模板或共享 CSS。键盘微移也写这个偏移。若卡片原本有可独写的自由 frame，直接写 frame，不再叠一个等价偏移。显式“脱离排版”才解除占位，并在同一步补偿画面位置。显式调整顺序才改变读序。
4. **原位改字，AI 改布局。** 标题可独写时改 B 的原数据或本实例的文字覆盖。原布局锚若从 (320, 80) 变到 (24, 296)，B 自然显示在 (72, 284)。这保留了相对手调。若用户明确要求始终放在画布右上角，就保存对画布边缘的关系，并退出等价的旧偏移。AI 修改 CSS 时从新基线合成人工改动，不能把已含手调的测量值当新基线再加一次。改动撞上同一位置或删除 B 时，保留手调和原稿，局部展示冲突及重新关联途径。
5. **收窄和跨界。** 窄屏若产生真实重叠或裁切，允许直接在该宽度调到目标位置，保存该宽度范围的局部差异，其他宽度沿用已有值。不能把拖动暗换成自动挤回一列。默认创作需支持脱离原绘制裁切而保留实例、占位与交互，具体方法和代价详见 [E19](E19-geometry.md)。用户有意设的蒙版保留为内容效果。
6. **保存、再用、交付。** 一个手势、一次改字和一次 AI 改版是可区分的三步。先撤销 AI 改版，B 回到旧列仍保留手调与新标题。保存后重开从原内容和这些唯一有效修改重建。复制 B 产生新实例身份，带走局部调整、资源和需要的逻辑。外部数据依赖按原关系可用性另行说明。播放器和离线交付消费同一合成结果，去掉作者提示和命中代码。打印按确定的版心与展示状态重算基线，保留偏移，检查分页裁切。交互结果无法在纸面继续运行，要明确静态状态。

这一路径允许底层在唯一源字段直接写回和实例覆盖之间选择。**一个属性只有一个人工结果。** 后续若把覆盖吸收到源代码，必须在同一次操作移除该覆盖，撤销也同时恢复两者。重建索引、收取预览回执与重新挂载均不增加历史。

### 3.3 最难的反例与应对

**反例一，拖动一张卡，浮动工具条跟着跑了。** 一个 Flex 子项含 `position:fixed` 的浮动控件，上方有跨卡的弹出层，祖先 `overflow:hidden`。直接给这张卡加 `translate` 可能改变固定子项的参照与层叠关系，即使设置的值恰好是零。[CSS Transforms 2 第 5 节](https://www.w3.org/TR/css-transforms-2/#individual-transforms) 与 [CSS Transforms 1 第 3 节](https://www.w3.org/TR/css-transforms-1/#transform-rendering)明确了包含块和层叠上下文的变化。给所有节点预先加零位移也会改画面。

默认创作可由软件在布局对象和独立绘制部分间保留分工，页面固定控件放在视口层，原按钮仍能聚焦、响应键盘和指针。跨裁切时移动的是同一活实例的呈现，原占位负责响应式度量。外来页面若依赖祖先选择器、事件委托、容器查询或框架挂载，移到顶层会改变行为。先用已有可独写的位置、样式或局部程序入口。若必须改结构，给出含行为影响的局部结果供选择，保留原程序，提供独立实例提取或整块移动。**只画一张拖拽预览图，放手后真按钮仍在旧处，不能算实现。**

**反例二，框在走，字留在原处。** [CSS Transforms 的适用元素](https://www.w3.org/TR/css-transforms-1/#terminology)排除普通非替换行内盒。当前 [几何读取](../../../src/components/web/authoringDom.ts#L667)可以测量部分 inline 盒，而 [样式应用](../../../src/components/web/authoringDom.ts#L525)在有宽高改动时才显式改为 inline-block。另有 [混排标题单测](../../../tests/unit/htmlPreviewRecoveryUi20261023.test.tsx#L131)直接注入已算好的几何并断言发送 (30, 12)，没有验证浏览器中混排文字真的移动。这是**有规范与代码依据的待验证风险**。应按整标题的独立文字边界移动，行内范围保留选字。对明确独立的行内标注，保持原排版度量并单独合成显示，不能无条件把跨行文字改成一个不可断行的盒子。

**反例三，两个外观和文本完全相同的动态实例。** 如果数据无稳定键，两个相同 DOM 还会在重排时交换内部意义，光看屏幕和索引无法判断哪一个是原 B。默认创作从数据、列表展开处或实例创建处保留稳定关联。外来工程可在可控源码边界补身份、在数据项建立局部副本，或把当次状态提成有独立身份的可编辑对象。只能确定当前帧时保留可恢复的待关联修改，不对所有同名项套用。若一张 Canvas 只留下合成像素，也需要绘制方提供对象或数据地址才能编辑内部语义。

**反例四，组的两个成员之间穿过一根线。** 画面从后到前为 A、连线、B。把 A 和 B 重挂到一个独立合成组会吞掉原来的夹层顺序。保留现有结构组用于确实共享坐标、背景、遮罩或效果的对象。仅为一起移动、缩放、旋转、对齐而组合时，可记录成员关系，按成员各自坐标求解同一画布变换，绘制顺序不动，取消组合仅去掉关系并保留已提交位置。成员状态、锁和跨父层吸附都按实际对象处理。若要求给整个组套一次滤镜，先显示新的合成顺序及影响，不能暗中把连线抬到最前。

**反例五，透明区域与绘制成本相互牵制。** 可读图片按真实裁切、缩放、翻转和圆角把指针变回图像局部，再查透明区。SVG 用 [`getScreenCTM`](https://developer.mozilla.org/en-US/docs/Web/API/SVGGraphicsElement/getScreenCTM) 逆变换到图形局部，结合实际填充、描边、裁切与 [`isPointInFill`](https://developer.mozilla.org/en-US/docs/Web/API/SVGGeometryElement/isPointInFill)、[`isPointInStroke`](https://developer.mozilla.org/en-US/docs/Web/API/SVGGeometryElement/isPointInStroke) 判断。滤镜、混合、不可读像素造成歧义时，提供当前位置重叠列表和精确图层选择。命中与提示共享同一批可见性事实。不要在每次鼠标移动时为全页读每个像素。[10 月一份 51 目标样本](../20261025-html-edit-repair/PERFORMANCE.md)复用同步样式读取后，绘制判断累计 597.7→40.4 ms，仍观察到长任务。这个历史数字解释优化方向，不能作为今日拖动延迟。

## 4　保留、改造和下一次最小验证

| 决定 | 理由与退出条件 |
| --- | --- |
| 保留二维矩阵、专业文字与图片编辑、连续正文、播放事件分流、单一文档事务 | 这些职责已有真实的跨输入、跨父层、跨保存价值。可以替换实现，继续满足同一个用户动作 |
| 把按下身份、迟到回复、预览、最终点与撤销边界集中到一次手势里 | Slide、Flow、Spatial、独立 HTML 现在重复处理部分状态。先迁移新 HTML 路径与一个已有消费者，证明能替掉旧分支。纸面、镜头、正文输入和程序运行仍由各自实现解释 |
| 扩大独立呈现对象，分开判断内容、位置和效果 | 补上容器、SVG 与动态实例，优先复用原数据和布局。淘汰以“能改字”推导“能移动”、以 DOM 序号推导持久身份、以测量矩形替代正式框的做法 |
| 不建立一份镜像网页的可保存场景树 | 页面、数据和已有作者属性各有来源。当前边界、矩阵和候选栈可重新算。只有新增的人工事实需要持久化，另存镜像会使源码重排后出现两个可编辑答案 |

**若路线获准，优先用一个能同时暴露关键冲突的例子。** 在独立工作树里给可重排的三张卡加上同名价格、带强调的标题、可点击按钮、透明前景和裁切祖先。未选中直接拖 B 越界，拖动中滚动，取消一次再落下。重排数据后改 B 的标题，让软件改列数。对照实际位置、真实按钮点击、兄弟卡不动、撤销只退预期一步、保存重开及离线同状态。只改了框、改错同名项、真按钮还在原位置或重开偏移翻倍，任一现象都足以否定当前实现。这项原型目前未做。

若改动触及原来的跨层命中或播放器，再复用咖啡副本。若触及正文输入，再复用同页图文、活动光标粘贴与段落手柄。若触及换父层和组，再用夹层线与旋转组核四角、兄弟和一次历史。未受影响的已有证据无需整套重跑。
