# GLX v2 测试迁移与退役清单

Stage 4 切换时，`tests/` 下退役 **965 份文件**，其中有 917 份测试脚本和 48 份夹具、辅助脚本。**退役不计作通过。** 45 组职责中有 34 组保留了部分可核对的行为，另有 11 组缺少直接等价验证。运行结论见[集成验收表](GLX_V2_INTEGRATION.md)，架构取舍见[执行方案](GLX_V2_EXECUTABLE_PLAN.md)和[旧栈退场清单](GLX_V2_CUTOVER.md)。

## 查阅方法

按原文件名搜索，或按下表进入对应章节。每个旧路径只归到一项主要职责。每组说明退役原因、可打开核对的现役断言和未对应的行为。**仅相关**表示链接只验证相邻能力。跨组用例、同名测试、多个局部断言都不能单独证明旧联合场景已重现。

清单取自切换时的 `git ls-files -d tests`，按用例描述、依赖和夹具用途分类。原地改写及新增测试只在相关组中作为现役示例。已按 [Vitest](../../vitest.config.ts) 和 [Playwright](../../playwright.config.ts) 的发现范围静态核对 118 份不同的现役测试、用例与断言入口及其本地静态导入。这里没有重跑脚本或向模型发起请求。

| 职责 | 测试脚本 | 辅助文件 | 合计 | 无直接等价的组 |
| --- | ---: | ---: | ---: | --- |
| [A 工程、会话与编辑入口](#project) | 96 | 13 | 109 | — |
| [B 页面、画布与导航](#canvas) | 234 | 7 | 241 | B7、B8 |
| [C 文字、文档与数据](#content) | 168 | 6 | 174 | C3、C10 |
| [D 素材、原件与工具](#sources) | 179 | 7 | 186 | D4、D5 |
| [E 播放、交互与观测](#runtime) | 156 | 9 | 165 | E2、E5 |
| [F 交付、打印与绘制](#delivery) | 62 | 3 | 65 | — |
| [G 实发实验与历史样稿](#experiments) | 22 | 3 | 25 | G1、G2、G3 |
| **合计** | **917** | **48** | **965** | **11 组** |

按原目录复核，`unit` 有 685 份测试，`integration` 有 118 份测试及 1 份辅助文件，`e2e` 有 114 份测试及 8 份辅助文件，`fixtures` 和 `helpers` 分别有 18、21 份辅助文件。

## 查回原基线

原文件取自退役前的 `bc5cecf7883629276faad7a3b83cad39de7f22bc`。在仓库根目录用 PowerShell 查阅正文，或把原始文件解出到独立临时目录。以下命令不会改写当前工作树。

```powershell
$baseline = 'bc5cecf7883629276faad7a3b83cad39de7f22bc'
$relative = Read-Host '粘贴下方以 tests/ 开头的完整路径'
git show "${baseline}:$relative"

$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
$scratch = python -I $scratchTool new review
$archive = Join-Path $scratch 'original.zip'
git archive --format=zip --output="$archive" $baseline -- "$relative"
Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $scratch 'original')
```

旧用例引用当时的生产模块和夹具。需要查看完整调用链时，在上述临时目录使用 `git archive --format=zip --output="$scratch\baseline.zip" $baseline` 提取整版源码。基线只恢复已入库内容，不包含当时的外部服务、凭据或未入库的实发素材。恢复源码不触发实发。

<a id="project"></a>

## A 工程、会话与编辑入口

### A1 工程格式、归档与命令协议

旧工程用版本化对象树、内建定义和专用命令描述课件。GLX v2 将工程关系和原件分开保存。

- **现役断言**　[glxV2Contracts.test.ts](../../tests/unit/glxV2Contracts.test.ts) 检查关系和编辑协议，[1aEncryptedContainerAndPlaintext.test.ts](../../tests/integration/stage1/1aEncryptedContainerAndPlaintext.test.ts) 检查保存中的修订、改密和恢复，[0a4ZeroReplayColdReopen.test.ts](../../tests/integration/stage0a/0a4ZeroReplayColdReopen.test.ts) 检查原稿修改后重开不重放。
- **未对应**　V8、V9、V10 及历史 Project 11 对象图的兼容读写、旧校验错误编号和 V9 命令集。新容器重开不能证明能读回旧归档。

<details>
<summary>退役路径（21 份测试，4 份辅助文件）</summary>

```text
tests/e2e/editor.spec.ts
tests/fixtures/course-project-v9/build.ts
tests/fixtures/course-project-v9/index.ts
tests/fixtures/course-project-v9/rejection.ts
tests/fixtures/course-project-v9/sources.ts
tests/unit/asyncArchive.test.ts
tests/unit/buildPublishedCourseV2.test.ts
tests/unit/componentProtocolV4.test.ts
tests/unit/contractsBarrels.test.ts
tests/unit/courseProjectCoreContract.test.ts
tests/unit/courseProjectIo.test.ts
tests/unit/courseProjectNormalization.test.ts
tests/unit/courseProjectRoundTrip.test.ts
tests/unit/courseProjectTopLevelFields.test.ts
tests/unit/courseProjectValidationDiagnostics.test.ts
tests/unit/glxWorkProjectContract20261020.test.ts
tests/unit/nativeClosure.test.ts
tests/unit/nightGlxArchive20261213.test.ts
tests/unit/publishedCourseProtocol.test.ts
tests/unit/v9ChartCommands.test.ts
tests/unit/v9MediaAudioCommands.test.ts
tests/unit/v9SlideActionCommands.test.ts
tests/unit/v9SlideContentCommands.test.ts
tests/unit/v9SlideDomain.test.ts
tests/unit/v9TableCommands.test.ts
```

</details>

### A2 会话、打开与关闭

旧 Store、课件宿主及其预览窗口拥有单独的前后台切换和关闭逻辑。现役会话以文档标识和修订确认保存状态。

- **现役断言**　[glxSavedHistory.test.ts](../../tests/integration/glxSavedHistory.test.ts) 检查撤销回到已保存版本后的关闭与重开，[glxWorkDiskIdentity20261020.test.ts](../../tests/integration/glxWorkDiskIdentity20261020.test.ts) 检查新会话接续磁盘身份和历史，[g20DocumentCloseFlow.test.ts](../../tests/integration/g20DocumentCloseFlow.test.ts) 检查关闭确认期间的新输入。
- **未对应**　旧 Store 标签切换、V10 窗口投影和导出工作线程监听器的安装、转移与清理顺序。

<details>
<summary>退役路径（16 份测试，4 份辅助文件）</summary>

```text
tests/e2e/g20M03FirstOpenLight.spec.ts
tests/e2e/g20M13ThreeSurfacePreservation.spec.ts
tests/e2e/glxWorkFinalLoop20261020.spec.ts
tests/helpers/courseDocumentHost.ts
tests/helpers/courseV10StoreHost.ts
tests/helpers/glxWorkFixture.ts
tests/helpers/r08MixedSaveFixture.ts
tests/integration/a0AppStoreLifecycle.test.tsx
tests/integration/componentPlatformSession.test.ts
tests/integration/courseV10StoreLifecycle.test.ts
tests/unit/auditAllIpcListeners.test.ts
tests/unit/bridgeScopedPreparation20261024.test.ts
tests/unit/courseAuthoringSession.test.ts
tests/unit/courseDocumentForeground20261023.test.ts
tests/unit/courseOpenAdmission20261103.test.ts
tests/unit/coursePreserveIsolation20261023.test.ts
tests/unit/documentProjectionCloseV10.test.ts
tests/unit/glxWorkSession20261020.test.ts
tests/unit/useCourseProjectLifecycle.test.tsx
tests/unit/windowCloseV10.test.ts
```

</details>

### A3 对象身份与工程诊断

原健康检查按容器、父实例和作者地址定位坏引用。当前工程通过页、块、原件和状态标识定位。

- **现役断言**　[glxToolTargets.test.ts](../../tests/unit/glxToolTargets.test.ts) 检查同路径替换、选区间隔与页内授权，[GLXRecursiveIdentity.test.ts](../../tests/integration/GLXRecursiveIdentity.test.ts) 区分共享视图和独立原件，[htmlPreviewDiagnostics.test.ts](../../tests/integration/htmlPreviewDiagnostics.test.ts) 检查预览报错在修复后撤除。
- **未对应**　旧工程健康面板、逐实例诊断码、自动修复和从旧树定位到属性页的路径。

<details>
<summary>退役路径（10 份测试）</summary>

```text
tests/unit/authoringAddress.test.ts
tests/unit/authoringReadiness.test.ts
tests/unit/componentProjectHealth20261019.test.ts
tests/unit/courseProjectHealth.test.ts
tests/unit/courseStatus.test.tsx
tests/unit/documentInstanceProjectionBoundary.test.ts
tests/unit/glxHealthOwnership20261020.test.tsx
tests/unit/projectHealth.test.ts
tests/unit/projectHealthNavigation.test.ts
tests/unit/projectHealthPanel.test.tsx
```

</details>

### A4 输入确认、未提交内容和恢复

原测试把输入与 Slide、Flow、旧属性面板或生成状态绑定。当前由各编辑入口和文档恢复服务持有草稿。

- **现役断言**　[f0DocumentDraftAck.test.tsx](../../tests/unit/f0DocumentDraftAck.test.tsx) 检查提交回执前后的输入、拒绝与撤销，[htmlTextRecovery20261023.test.ts](../../tests/unit/htmlTextRecovery20261023.test.ts) 检查冲突原稿在新会话找回，[timedR1SourceCloseDraft.test.tsx](../../tests/unit/timedR1SourceCloseDraft.test.tsx) 检查原件源码输入法合成和并发改动，[documentInputRecovery20261019.test.ts](../../tests/unit/documentInputRecovery20261019.test.ts) 检查恢复记录归属。
- **未对应**　旧 Slide 字段、Flow 内联实例和专业面板之间的停放与接管顺序。不同文件共用恢复服务不能证明能接管旧表单状态。

<details>
<summary>退役路径（21 份测试）</summary>

```text
tests/integration/flowRecoveryOwner20261019.test.ts
tests/integration/productFollowup/T03/slideCompositionColdRecovery.test.tsx
tests/integration/productFollowup/T03/storeVisibleDraftSave.test.tsx
tests/unit/auditB1FlowQueue.test.ts
tests/unit/auditB1InputOwnership.test.tsx
tests/unit/componentTextEditSession.test.ts
tests/unit/courseAdjustment.test.ts
tests/unit/courseInputFlush20261020.test.ts
tests/unit/coursePropertyInputResolution20261022.test.ts
tests/unit/documentSlideOwnedInput20261022.test.ts
tests/unit/f1FlowAuthoringAck.test.tsx
tests/unit/flowDocumentRecovery.test.tsx
tests/unit/flowLateAckOwnership20261023.test.tsx
tests/unit/flowProjectionUnmount20261022.test.ts
tests/unit/generationDraftRaceReview20261111.test.tsx
tests/unit/generationRecovery.test.ts
tests/unit/nightFlowUndo20261213.test.ts
tests/unit/p0ProfessionalPanelAck.test.tsx
tests/unit/p0PropertiesRetention.test.tsx
tests/unit/timedR1FlowPreservation.test.ts
tests/unit/unifiedSelectionToolbarNativeRecovery20261024.test.tsx
```

</details>

### A5 编辑器、菜单和属性入口

旧专业编辑器、轻编辑器和组件插入面板随课件 Store 一同退场。页面、原件和文档块现在分别使用各自的编辑入口。

- **现役断言**　[g20M21CommandMenus.test.tsx](../../tests/unit/g20M21CommandMenus.test.tsx) 检查菜单禁用项和单次执行，[g20WorkbenchLayout.test.tsx](../../tests/unit/g20WorkbenchLayout.test.tsx) 检查工作台布局，[timedR1PropertiesAck.test.tsx](../../tests/unit/timedR1PropertiesAck.test.tsx) 检查切换选区后宽度仍写入原对象、拒绝后保留输入。
- **未对应**　旧双模式侧栏、内置组件菜单、旧快捷键全集、属性字段逐个回执及面板高度。 旧冷启动助手按“新建 H5 演示”进入独立编辑器，现役脚本已无调用。

<details>
<summary>退役路径（28 份测试，5 份辅助文件）</summary>

```text
tests/e2e/g20ProEditorRail.spec.ts
tests/e2e/g20WorkbenchPropertyOwner.spec.ts
tests/e2e/helpers/g20M21Harness.ts
tests/e2e/helpers/g20M22Harness.ts
tests/e2e/lessonWorkspaceEntry.ts
tests/e2e/programWorkspaceChrome20261031.spec.ts
tests/helpers/currentCourseBrowserHarness.tsx
tests/helpers/currentSlideSelectionBrowserHarness.tsx
tests/integration/k0SlideLightPort.test.ts
tests/unit/addCourseContentMenu.test.tsx
tests/unit/auditGuiSharedToolbar.test.tsx
tests/unit/componentPlatformProperties.test.tsx
tests/unit/continuousInsertionUi.test.tsx
tests/unit/coreExperienceLightControls.test.ts
tests/unit/coreExperienceLightPanel.test.tsx
tests/unit/courseEditorLayout.test.ts
tests/unit/courseLightToolbarStableHeight.test.ts
tests/unit/creationEditorLazySurfacesRuntime.test.ts
tests/unit/editingExperience20261111.test.tsx
tests/unit/editingNavigationActions20261023.test.tsx
tests/unit/editorActionRouting.test.ts
tests/unit/editorPanelLayout.test.tsx
tests/unit/g20CourseEditorChrome.test.tsx
tests/unit/g20CourseInsertMenu.test.tsx
tests/unit/g20LightEditContract.test.ts
tests/unit/g20M22CommandDefinitions.test.ts
tests/unit/glxCourseAuthoring20261020.test.ts
tests/unit/glxRendererConsumers20261020.test.ts
tests/unit/precisePropertiesAndFlowTree20261022.test.tsx
tests/unit/proEditorRail.test.tsx
tests/unit/propertiesEmptySnapshot20261022.test.ts
tests/unit/slideWorkspaceV10.test.tsx
tests/unit/useEditorKeyboardRouter.test.ts
```

</details>

<a id="canvas"></a>

## B 页面、画布与导航

### B1 目录、页序与图层

旧场景树同时承担容器组织、图层和翻页。当前页序由目录决定，对象由画布记录引用与叠放顺序。

- **现役断言**　[2aPagesCamerasStatesAndDelivery.test.ts](../../tests/integration/stage2/2aPagesCamerasStatesAndDelivery.test.ts) 检查章节移动、独立页复制、改序后的翻页和固定跳转，[3aGlxPageRail.test.tsx](../../tests/integration/stage3/3aGlxPageRail.test.tsx) 检查页面栏操作，[programLayers.test.tsx](../../tests/unit/programLayers.test.tsx) 检查图层顺序与对应原件。
- **未对应**　任意深度的旧容器继承、旧全局图层入口、逐帧动画缩略图和无限场景面板。

<details>
<summary>退役路径（35 份测试）</summary>

```text
tests/e2e/g20BottomSceneOwner.spec.ts
tests/e2e/glxStructureChapters.spec.ts
tests/e2e/glxStructureDeck.spec.ts
tests/e2e/glxStructureLayers.spec.ts
tests/e2e/glxStructureSlideLayers.spec.ts
tests/integration/courseLayerCompositionParity.test.ts
tests/integration/g20LayerTools.test.ts
tests/integration/g20NamedLayerTools.test.ts
tests/unit/a0SceneThumbnail.test.tsx
tests/unit/containerProperties20261023.test.tsx
tests/unit/courseLayerComposition.test.ts
tests/unit/courseTreeView.test.ts
tests/unit/designJumpSurfaceReferences.test.ts
tests/unit/effectiveLayerCommands.test.ts
tests/unit/effectiveLayerProjection.test.ts
tests/unit/flowChapterEntry20261022.test.ts
tests/unit/g20BottomSceneNavigator.test.tsx
tests/unit/glxContainerEditing20261020.test.tsx
tests/unit/glxContainerEditingContext20261020.test.ts
tests/unit/glxContainerNavigation20261020.test.ts
tests/unit/glxContainerProjection20261020.test.ts
tests/unit/glxCourseObjectGraph20261020.test.ts
tests/unit/layerEditLayout.test.ts
tests/unit/layerReparent.test.ts
tests/unit/lazyPageDirectory20261022.test.ts
tests/unit/lessonPages.test.ts
tests/unit/nightCoursePages20261213.test.ts
tests/unit/nightDuplicates20261213.test.ts
tests/unit/nightNavDeck20261213.test.tsx
tests/unit/nightSlideSize20261213.test.ts
tests/unit/scenePanelReorder.test.tsx
tests/unit/scenePickerOverlay.test.ts
tests/unit/sceneThumbnailAnimation.test.tsx
tests/unit/sceneThumbnailComposition.test.ts
tests/unit/unlimitedSceneAuthoring.test.ts
```

</details>

### B2 命名状态、共享与独立副本

旧状态以实例数据和样式覆盖表达差异。现役状态记录块可见性，共享关系由原件路径表达。

- **现役断言**　[courseOriginalsIdentity.test.tsx](../../tests/unit/courseOriginalsIdentity.test.tsx) 检查同名原件、两处共享引用和独立副本，[glxWorkStateElementCard20261020.test.ts](../../tests/unit/glxWorkStateElementCard20261020.test.ts) 检查选中状态中的原件撤销、重做与状态删除，[1cProjectEditAndLinkage.test.ts](../../tests/integration/stage1/1cProjectEditAndLinkage.test.ts) 检查共享模块提取和关系提交。
- **未对应**　旧状态逐字段数据、位置、外观覆盖和自动演示步骤。对共享原件的编辑适用于引用它的各处。

<details>
<summary>退役路径（12 份测试，1 份辅助文件）</summary>

```text
tests/e2e/editableSharedExperiment20261031.spec.ts
tests/e2e/glxStructureReveal.spec.ts
tests/fixtures/creation/editableSharedExperiment.ts
tests/integration/creationStateHandoff20261020.test.ts
tests/integration/pageDraftRevealPlayback20261123.test.ts
tests/unit/a0CourseLogicIdentity.test.ts
tests/unit/componentPresentation.test.ts
tests/unit/componentStateBindingsIdentity.test.ts
tests/unit/flowObjectVersions20261022.test.ts
tests/unit/glxSharedContentStates20261020.test.ts
tests/unit/nativePresentationV10.test.tsx
tests/unit/publishedCourseState.test.ts
tests/unit/slideStateScope20261021.test.ts
```

</details>

### B3 几何、变换和视口

旧场景坐标和局部布局计算由旧渲染宿主维护。现役画布调整块框，网页中的局部位移落在源码。

- **现役断言**　[glxSurface.test.tsx](../../tests/integration/stage3/glxSurface.test.tsx) 检查一组对象的变换只提交一次且移动后控件仍可操作，[0a2DragHitSync.test.ts](../../tests/integration/stage0a/0a2DragHitSync.test.ts) 检查拖动命中与无法可靠写回时保留原稿，[localStageLayout20261020.test.ts](../../tests/unit/localStageLayout20261020.test.ts) 检查宽窄屏可读性和裁切报告。
- **未对应**　旧设计尺寸继承、跨宿主仿射矩阵投影、自动避让与取景区域计算。

<details>
<summary>退役路径（31 份测试，1 份辅助文件）</summary>

```text
tests/e2e/g20M19CanvasRuntime.spec.ts
tests/e2e/g20M19ThreeViews.spec.ts
tests/e2e/globalViewport20261023.spec.ts
tests/e2e/w3FixedViewport.spec.ts
tests/fixtures/auditAllGeometryReact.ts
tests/integration/compositionViewportGestures.test.ts
tests/integration/g20SurfaceRuntimeContentSizeScheduler.test.ts
tests/integration/paintedParentReflow20261108.test.ts
tests/integration/shapePrefixedPlacementRegression.test.ts
tests/integration/slideNavigationBounds20261213.test.ts
tests/integration/slidePageFit20261213.test.ts
tests/integration/unifiedCompositionDrag.test.ts
tests/integration/unifiedCompositionLayoutEditing.test.ts
tests/unit/auditAllGeometry.test.ts
tests/unit/auditAllGeometryAuthorSize.test.ts
tests/unit/componentCaptureExtent20261023.test.ts
tests/unit/componentClientMatrixRealm20261027.test.ts
tests/unit/coreExperienceHudGeometry.test.ts
tests/unit/coreExperienceResizeControls.test.tsx
tests/unit/coursePlayerTryRunFit.test.ts
tests/unit/existingLayoutSlotSizing20261108.test.ts
tests/unit/g1FreeTransformGesture.test.ts
tests/unit/g20M22SlidePlanning.test.ts
tests/unit/g20PageFrame.test.ts
tests/unit/globalViewportGeometry20261022.test.ts
tests/unit/glxProgramLayout20261020.test.ts
tests/unit/m1ComponentLayoutIdentity.test.ts
tests/unit/ni03GeometryAndController.test.tsx
tests/unit/slideContentFirst20261022.test.tsx
tests/unit/stageViewportTransform.test.ts
tests/unit/visualDensity.test.ts
tests/unit/w3FixedAuthoringProjection.test.ts
```

</details>

### B4 选择、分组、手势与快捷编辑

旧选择器围绕实例、作者热点和私有节点分发事件。当前分开验证画布选择、文档范围和网页实际命中。

- **现役断言**　[glxSurface.test.tsx](../../tests/integration/stage3/glxSurface.test.tsx) 检查成组对象的几何与交互，[visiblePaintHit20261022.test.ts](../../tests/unit/visiblePaintHit20261022.test.ts) 检查透明区域和前景绘制，[g20SelectionContextUI.spec.ts](../../tests/e2e/g20SelectionContextUI.spec.ts) 检查 Markdown 选区跨焦点保留，[professionalContentInput20261022.test.tsx](../../tests/unit/professionalContentInput20261022.test.tsx) 检查输入法完成后只改命中字段。
- **未对应**　旧多宿主全局选择钩子、组件手柄、跨世界组和属性面板的全部组合操作。网页图片框的命中也不代表旧画布逐像素穿透。

<details>
<summary>退役路径（41 份测试）</summary>

```text
tests/e2e/g20M21InPlaceEditing.spec.ts
tests/e2e/g20M21LightEditing.spec.ts
tests/e2e/g20M21QuickBar.spec.ts
tests/e2e/groupEditingExecution20261028.spec.ts
tests/e2e/unifiedSelection20261024.spec.ts
tests/e2e/visibleHitSelection20261022.spec.ts
tests/integration/editingExperienceBrowser20261111.test.ts
tests/integration/g20M22LightEditingStore.test.ts
tests/integration/objectUpdateGroupGeometry.test.ts
tests/integration/slideCompositionAuthoringPersistence.test.ts
tests/integration/slideSelectionAckBrowser20261025.test.ts
tests/integration/unifiedCompositionProfessionalEditor.test.tsx
tests/unit/a0PageCardSelection.test.tsx
tests/unit/auditAllTextOwners.test.tsx
tests/unit/componentAuthorHitMount20261017.test.ts
tests/unit/componentAuthoringTargetRegistry.test.ts
tests/unit/controlLabelGesture.test.ts
tests/unit/coreExperienceRichShortcut.test.tsx
tests/unit/courseGroupExecution20261028.test.ts
tests/unit/freeGroupBoundsCompletion20261029.test.ts
tests/unit/freeSurfaceAuthoringV10.test.tsx
tests/unit/g20InlineSelectionProperties.test.tsx
tests/unit/g20LightEditEngine.test.ts
tests/unit/groupSelectionExecution20261028.test.ts
tests/unit/groupTextManipulation20261017.test.ts
tests/unit/interactionSelection20261022.test.ts
tests/unit/nightGroupEdit20261213.test.ts
tests/unit/nightSelectionKeys20261213.test.ts
tests/unit/preciseNativeSelection20261022.test.tsx
tests/unit/professionalAuthorSpots.test.ts
tests/unit/professionalContentGestures20261022.test.tsx
tests/unit/slidePointerIdentity20261022.test.ts
tests/unit/unifiedDeleteTransaction.test.ts
tests/unit/unifiedSelectionGroup20261024.test.ts
tests/unit/unifiedSelectionGroup20261024.test.tsx
tests/unit/unifiedSelectionHook20261024.test.tsx
tests/unit/unifiedSelectionProgram20261024.test.tsx
tests/unit/unifiedSelectionRealm20261024.test.ts
tests/unit/unifiedSelectionSlide20261024.test.tsx
tests/unit/unifiedSelectionSpatial20261024.test.tsx
tests/unit/uxSpatialSelection20261212.test.tsx
```

</details>

### B5 空间场景、镜头与停靠点

旧 Spatial 世界维护节点图、路径、停靠点和层级相机。现有镜头定位到工程页或画布块。

- **现役断言**　[2aPagesCamerasStatesAndDelivery.test.ts](../../tests/integration/stage2/2aPagesCamerasStatesAndDelivery.test.ts) 检查镜头随复制重定位及非法目标回滚，[projectNavigationPlayback.test.ts](../../tests/integration/projectNavigationPlayback.test.ts) 检查卡片内触发镜头切换和交互延续。
- **未对应**　旧空间图编辑、路径插值、停靠点手势、空间全局层、无限世界的缩放与导航属性。镜头检查只涉及现行页和块。

<details>
<summary>退役路径（34 份测试，3 份辅助文件）</summary>

```text
tests/e2e/glxStructureSpatial.spec.ts
tests/e2e/spatialGlobalRuntimeAuthoring.spec.ts
tests/e2e/spatialGroupExecution20261028.spec.ts
tests/helpers/spatialButtonNavigationPropertiesHarness.tsx
tests/helpers/spatialNavigationFeedbackHarness.tsx
tests/helpers/spatialStopsFixture.ts
tests/integration/g20SpatialStructureTools.test.ts
tests/integration/programCamera.test.ts
tests/integration/spatialButtonNavigationPropertiesBrowser.test.ts
tests/integration/spatialGlobalRuntimeAuthoringVerticalSlice.test.ts
tests/integration/spatialNavigationFeedbackBrowser.test.ts
tests/integration/spatialStopFragments.test.ts
tests/integration/unifiedCompositionFlowSpatial.test.ts
tests/unit/auditAllPlayerSpatialGraphDisplay.test.ts
tests/unit/componentPlatformW0SpatialAuthoring.test.tsx
tests/unit/componentPlatformW0SpatialPointer.test.tsx
tests/unit/glxContainerSpatialInput20261020.test.ts
tests/unit/glxContainerWorld20261020.test.ts
tests/unit/ni03SpatialIdentity.test.ts
tests/unit/nightSpatialEdit20261213.test.tsx
tests/unit/offscreenWorldActivity20261013.test.ts
tests/unit/p0SpatialPropertiesPorts.test.ts
tests/unit/r05SpatialDefaultRoute.test.tsx
tests/unit/spatialAuthoringObservation.test.ts
tests/unit/spatialButtonNavigationProperties.test.tsx
tests/unit/spatialCameraCommands.test.ts
tests/unit/spatialCameraStops.test.ts
tests/unit/spatialEditorCommands.test.ts
tests/unit/spatialLocationTryRun.test.ts
tests/unit/spatialNavigationStart.test.ts
tests/unit/spatialPathCommands.test.ts
tests/unit/spatialPlaybackGestures.test.ts
tests/unit/spatialStopSteps.test.ts
tests/unit/spatialSurfaceHost.test.ts
tests/unit/spatialSurfaceHostCtrl.test.ts
tests/unit/spatialWorkspaceAuthoring.test.ts
tests/unit/spatialWorldViewTransform.test.ts
```

</details>

### B6 导航、回退与转场

旧导航桥把组件按钮、容器、动画和多种阅读面串联。现役导航使用页序、目标标识和网页自身事件。

- **现役断言**　[projectNavigationPlayback.test.ts](../../tests/integration/projectNavigationPlayback.test.ts) 检查揭示、切换和相对链接，[2aPagesCamerasStatesAndDelivery.test.ts](../../tests/integration/stage2/2aPagesCamerasStatesAndDelivery.test.ts) 检查目录及调序后的相对与固定跳转，[glxStructureStory.spec.ts](../../tests/e2e/glxStructureStory.spec.ts) 检查独立进程重开后走通分支。
- **未对应**　旧跨载体历史栈、按键拦截优先级、动效预设、打断和续播策略。

<details>
<summary>退役路径（42 份测试，1 份辅助文件）</summary>

```text
tests/e2e/exactLocationNavigation.spec.ts
tests/e2e/flowNavigationMotion20261022.spec.ts
tests/e2e/navigationIntentExecution20261028.spec.ts
tests/e2e/navigationLevels.spec.ts
tests/e2e/r19CrossPageObservation.spec.ts
tests/e2e/r19NativeInteractionCompletion.spec.ts
tests/e2e/slideProgramNavigation.spec.ts
tests/helpers/buttonNavigationProject.ts
tests/integration/hostNavigationToolSettings20261109.test.ts
tests/integration/navigationAffordance20261019.test.ts
tests/integration/navigationComponentsCompletion20261029.test.ts
tests/integration/r06NativeNavigationMotion.test.ts
tests/integration/slidePositionedNavigation20261213.test.ts
tests/unit/componentEasing20261020.test.ts
tests/unit/componentMotionProperties20261019.test.tsx
tests/unit/containerInputNavigation20261023.test.tsx
tests/unit/courseLocationCommands.test.ts
tests/unit/courseNavigationControls.test.tsx
tests/unit/flowNavigationMotion20261022.test.ts
tests/unit/flowNavigationOwnerMotion20261022.test.ts
tests/unit/glxMotionScopes20261020.test.ts
tests/unit/hostNavigationIntent20261028.test.ts
tests/unit/lessonButtons.test.ts
tests/unit/mixedCourseNavigatorBeforeNavigate.test.ts
tests/unit/nativeInteractionCompletion.test.ts
tests/unit/navigationBridgeCoverage20261030.test.ts
tests/unit/navigationContentStylePreservation20261109.test.ts
tests/unit/navigationCoverageCompletion20261029.test.ts
tests/unit/navigationGuardDeletion20261019.test.ts
tests/unit/navigationSandboxBridge20261030.test.ts
tests/unit/navigationTransitionProperties20261019.test.tsx
tests/unit/nodeAdapterAnimation.test.ts
tests/unit/playbackNavigationContinuity20261109.test.ts
tests/unit/playbackNavigationPresentation.test.ts
tests/unit/publishedComponentNavigationContract.test.ts
tests/unit/publishedCourseNavigation.test.ts
tests/unit/r03NavigationInstanceViews.test.ts
tests/unit/r06MotionOwnership.test.ts
tests/unit/runtimeDocumentNavigation20261019.test.ts
tests/unit/runtimeNavigationLocality20261022.test.ts
tests/unit/runtimeStateNavigation20261024.test.ts
tests/unit/uxMotionPreview20261212.test.tsx
tests/unit/webCourseNavigation20261020.test.ts
```

</details>

### B7 背景、全局层和绘制归属

旧课件在全局、页面和组件间合成背景，另有背景上传和主题应用命令。现行文件保留各自的样式或素材。

- **仅相关**　[htmlAssemblyFidelity20261015.test.ts](../../tests/unit/htmlAssemblyFidelity20261015.test.ts) 检查封面和程序原有布局，[glxSelectedImageField.test.ts](../../tests/integration/glxSelectedImageField.test.ts) 检查替换选中图片不误改相邻内容，[a0MediaRecoveryLifecycle.test.tsx](../../tests/integration/a0MediaRecoveryLifecycle.test.tsx) 检查异步素材留在原文档。
- **无直接等价**　没有统一的旧全局前景与背景继承、包含或排除页面、主题级联和专用上传控件的等价验证。

<details>
<summary>退役路径（17 份测试）</summary>

```text
tests/e2e/backgroundOwnership20261022.spec.ts
tests/integration/globalAuthoring20261020.test.ts
tests/unit/auditAllSaveBackgroundUpload.test.tsx
tests/unit/auditGlobalSceneSelection.test.tsx
tests/unit/backgroundComplexPaint20261017.test.ts
tests/unit/backgroundFirstWrite20261017.test.ts
tests/unit/backgroundNativeAssembly20261017.test.ts
tests/unit/backgroundOwnership20261022.test.ts
tests/unit/backgroundPaintAssets20261017.test.ts
tests/unit/backgroundStageCEndToEnd.test.ts
tests/unit/courseBackgroundCommands.test.ts
tests/unit/cursorThemeBackground20261017.test.ts
tests/unit/effectiveBackground.test.ts
tests/unit/globalEditingScope20261021.test.tsx
tests/unit/glxBackgroundDelivery20261020.test.ts
tests/unit/p0GlobalVisibility.test.ts
tests/unit/professionalInitialBackground20261105.test.ts
```

</details>

### B8 教师控制器与演示面板

教师浮窗、跨页控制器会话和触控覆盖层依赖旧教师组件及播放器。

- **仅相关**　[projectNavigationPlayback.test.ts](../../tests/integration/projectNavigationPlayback.test.ts) 只检查读者页面与镜头导航，[publishedViewActions20261017.test.ts](../../tests/integration/publishedViewActions20261017.test.ts) 检查运行中页面的点击、填写和过期修订拒绝。
- **无直接等价**　没有旧教师控制器的等价验证。弹窗边界、教师批量配置、动线、悬浮偏移持久化和专属快捷键均未沿用。

<details>
<summary>退役路径（22 份测试，1 份辅助文件）</summary>

```text
tests/e2e/g20TeacherControllerSelection.spec.ts
tests/e2e/stabilizationOwnershipController.spec.ts
tests/e2e/teacherControllerPopupBounds.spec.ts
tests/fixtures/teacherController.ts
tests/integration/authoringTeacherPointerBrowser.test.ts
tests/integration/presenterFrameKeys.test.ts
tests/integration/teacherControllerMixedSession.test.ts
tests/integration/teacherControllerTouchOverlay.test.ts
tests/unit/TeacherControllerMatureUiV10.test.ts
tests/unit/auditAllExportsStaticTeacher.test.ts
tests/unit/k0TeacherSourcePlacement.test.ts
tests/unit/nightPresenterKeys20261213.test.tsx
tests/unit/playerPresenterInput.test.ts
tests/unit/presenterSettingsUi.test.tsx
tests/unit/r0SourceTeacherObservation.test.tsx
tests/unit/t0TeacherPopupViewport.test.ts
tests/unit/teacherControllerConsistency.test.ts
tests/unit/teacherControllerFlowWorkspace.test.tsx
tests/unit/teacherControllerRuntimeSession.test.ts
tests/unit/teacherControllerViewportGeometry.test.ts
tests/unit/teacherDirectoryTargets.test.ts
tests/unit/teacherInsertionNavigationDefault.test.tsx
tests/unit/timedR3TeacherNavigation.test.ts
```

</details>

<a id="content"></a>

## C 文字、文档与数据

### C1 正文选区、样式与公式

旧课件按实例字段和专用公式节点编辑。现行文本按文档范围或原件中的字段写回。

- **现役断言**　[g20MarkdownRepeatedSelection.test.ts](../../tests/integration/g20MarkdownRepeatedSelection.test.ts) 定位同文的第二处，[g20TextFormatting.test.ts](../../tests/integration/g20TextFormatting.test.ts) 限定链接或公式的格式范围并保留换行，[textFormatControls20261017.test.ts](../../tests/unit/textFormatControls20261017.test.ts) 重开后检查 HTML 和 SVG 局部样式，[glxStage3Authoring.spec.ts](../../tests/e2e/glxStage3Authoring.spec.ts) 操作行内与块级公式、撤销和交付。
- **未对应**　原生课件的字段枚举、跨实例查找替换、插入点确认和旧公式浮窗的完整交互。

<details>
<summary>退役路径（21 份测试）</summary>

```text
tests/e2e/auditAuthorFields20261014.spec.ts
tests/e2e/productFollowup/T01/richCardGolden.spec.ts
tests/integration/courseWebText20261212.test.ts
tests/integration/g20NativeTextStyleGateway.test.ts
tests/integration/slideInsertTextHere.test.ts
tests/unit/auditA01PageFields.test.tsx
tests/unit/auditA01SourceFields.test.ts
tests/unit/auditAllTextTargets.test.ts
tests/unit/componentRuntimeTextRange.test.ts
tests/unit/flowInlineTextEditor.test.tsx
tests/unit/formulaEditorBridge.test.ts
tests/unit/formulaNode.test.ts
tests/unit/formulaNodeUi.test.tsx
tests/unit/g20RuntimePageText.test.tsx
tests/unit/g20TextInsertConfirmation.test.ts
tests/unit/nativeInlineAuthoring20261027.test.ts
tests/unit/nativeTextEditPreservation.test.ts
tests/unit/nativeTextFieldPresentation20261022.test.tsx
tests/unit/positionedTextBlockGesture.test.ts
tests/unit/productivity.test.tsx
tests/unit/timedR1ParagraphSelector.test.tsx
```

</details>

### C2 字体选择、准备和嵌入

原测试从实例和命名状态推导字体子集与载入时机。现行网页和导出按文件实际使用的字体处理。

- **现役断言**　[bundledFontExportEmbedding.test.ts](../../tests/unit/bundledFontExportEmbedding.test.ts) 检查动态换字时的可变字体和原有内嵌地址，[auditAllExportsFonts.test.ts](../../tests/unit/auditAllExportsFonts.test.ts) 检查当前稿与子页字体加载、测量和释放。
- **未对应**　旧课件全局字形需求计算、字体选择器和逐实例就绪回调。

<details>
<summary>退役路径（5 份测试）</summary>

```text
tests/unit/bundledFontDemand20261022.test.ts
tests/unit/bundledFontSelection.test.ts
tests/unit/nightWebFontExport20261213.test.ts
tests/unit/textFontDemand20261022.test.ts
tests/unit/textRuntimeFontReadiness20261022.test.ts
```

</details>

### C3 原生文字测量、行框与自动高度

旧原生排版器从测量队列回填字形、行距和对象高度。当前网页使用浏览器排版。

- **仅相关**　[textFormatControls20261017.test.ts](../../tests/unit/textFormatControls20261017.test.ts) 检查所选文字的实际绘制，[localStageLayout20261020.test.ts](../../tests/unit/localStageLayout20261020.test.ts) 检查不同宽度下的阅读与裁切诊断。
- **无直接等价**　旧队列取消与重试、回填到命名状态、像素级换行和空行高度没有等价验证。

<details>
<summary>退役路径（15 份测试）</summary>

```text
tests/e2e/g20NativeTextMeasurementUI.spec.ts
tests/e2e/r18NativeTextAutoHeight.spec.ts
tests/e2e/r18NativeTextLineSpacing.spec.ts
tests/integration/g20NativeTextMeasurement.test.ts
tests/integration/productFollowup/T08/measurementRecovery.test.ts
tests/unit/auditAllExportsNativeReadiness.test.ts
tests/unit/b3NativeTextBoundary20261028.probe.test.ts
tests/unit/nativeTextFontPreparation20261022.test.tsx
tests/unit/nativeTextLayout.test.ts
tests/unit/nativeTextMeasurementQueue20261022.test.ts
tests/unit/publishedNativeTextGeometry.test.ts
tests/unit/slidePublishedNativeText.test.ts
tests/unit/textLayout.test.ts
tests/unit/textLayoutPrecision20261017.test.ts
tests/unit/textMeasurementPrecision20261017.test.ts
```

</details>

### C4 图表、表格与单元格

旧图表与表格作为课件实例投影到多个阅读面。保留可独立验证的图表视图、文档表格和草稿操作。

- **现役断言**　[nativeChartView.test.ts](../../tests/unit/nativeChartView.test.ts) 检查正负横条、网格和标签，[coreExperienceChartDraftAck.test.tsx](../../tests/unit/coreExperienceChartDraftAck.test.tsx) 检查表单被拒后保留草稿，[crossSurfaceTableDelivery.test.ts](../../tests/unit/crossSurfaceTableDelivery.test.ts) 检查 Markdown 和 Word 表格合并及交付，[tableRichEditing.test.tsx](../../tests/unit/tableRichEditing.test.tsx) 检查单元格内局部格式。
- **未对应**　旧网格画框、控点结束坐标、图表插入面板和同一私有表格跨阅读面投影。

<details>
<summary>退役路径（17 份测试）</summary>

```text
tests/integration/slideDetachedGridPaint20261213.test.ts
tests/unit/chartCanvasDraft.test.tsx
tests/unit/crossSurfaceChartDelivery.test.tsx
tests/unit/d0TableEditorAck.test.tsx
tests/unit/editableChartFinalPointer20261023.test.tsx
tests/unit/elementsTabChartEntry.test.tsx
tests/unit/flowChartValues.test.tsx
tests/unit/g20M16TableHeaderDelivery.test.ts
tests/unit/nativeChartDirectionContract.test.ts
tests/unit/nativeTableLayout.test.ts
tests/unit/ni03ProfessionalIntents.test.ts
tests/unit/nightChartText20261213.test.tsx
tests/unit/nightCourseTable20261213.test.ts
tests/unit/nightNativeProps20261213.test.tsx
tests/unit/tableSourceCellUndefined20261029.test.ts
tests/unit/uxChartData20261212.test.tsx
tests/unit/uxTableMergeControls20261212.test.tsx
```

</details>

### C5 工作簿、数据联动和试算

旧表格链接和框链接依赖实例复制、几何与属性面板。当前由工程内原件和显式数据引用维护关系。

- **现役断言**　[1eDeliveryCompilerAndBenchmark1.test.ts](../../tests/integration/stage1/1eDeliveryCompilerAndBenchmark1.test.ts) 改一个单元格后检查 Word、PPT 与 HTML 联动、撤销及离线读数，[glxStage3TicketOffice.spec.ts](../../tests/e2e/glxStage3TicketOffice.spec.ts) 在桌面检查口令稿冷开和断网试算，[glxBindingsDialog.test.ts](../../tests/integration/stage3/glxBindingsDialog.test.ts) 检查绑定界面，[officeGlxWorkbook.test.ts](../../tests/integration/officeGlxWorkbook.test.ts) 区分同名工作簿，[glxTrialProperties.test.tsx](../../tests/unit/glxTrialProperties.test.tsx) 检查试算图表和数据刷新。
- **未对应**　旧框链接的几何同步、旧表格链接复制策略、旧多源面板与旧试算样稿。

<details>
<summary>退役路径（16 份测试）</summary>

```text
tests/e2e/glxLiveTrialLinked.spec.ts
tests/e2e/glxStructureMixedTrial.spec.ts
tests/e2e/glxWorkbookTrialLive.spec.ts
tests/e2e/glxr-legacy-trial.spec.ts
tests/integration/nativeTableLinkDelivery.test.ts
tests/unit/embeddedSourceComparisonData.test.tsx
tests/unit/embeddedWorkbookMultiSource.test.tsx
tests/unit/embeddedWorkbookPanel.test.tsx
tests/unit/embeddedWorkbookWorkspaceLink.test.tsx
tests/unit/frameLinkCopy.test.ts
tests/unit/frameLinkGeometry.test.ts
tests/unit/frameLinkInspector.test.tsx
tests/unit/frameLinkLifecycle.test.ts
tests/unit/tableLinkCopy.test.ts
tests/unit/tableLinkEdits.test.ts
tests/unit/tableLinkInspector.test.tsx
```

</details>

### C6 Office 原件与文稿导入

旧课件通过 Flow 投影和专用面板承载文档。当前在工程内保存可继续编辑的原件。

- **现役断言**　[glxDocumentImport.test.ts](../../tests/integration/glxDocumentImport.test.ts) 检查导入后标题、表格、样式及图片，[glxOfficeOriginals.test.ts](../../tests/integration/glxOfficeOriginals.test.ts) 检查 Word、PPT 原件和共享视图，[wordDraftGlxRoundTrip.test.ts](../../tests/integration/wordDraftGlxRoundTrip.test.ts) 检查未保存 Word 稿的复制、编辑与提取，[glxOffice.test.ts](../../tests/integration/stage3/glxOffice.test.ts) 检查授权范围内的修改和刷新。
- **未对应**　旧 Flow 转换结果、内嵌 Office 专属面板和旧实例的链接映射。

<details>
<summary>退役路径（5 份测试）</summary>

```text
tests/integration/wordDraftFlowRoundTrip.test.ts
tests/unit/embeddedOfficeCanvas.test.tsx
tests/unit/embeddedOfficePanel.test.tsx
tests/unit/embeddedOriginalLinks.test.ts
tests/unit/flowDocumentImport.test.ts
```

</details>

### C7 Flow 正文、菜单和范围操作

旧课件 Flow 的正文投影、目录组件和菜单依赖实例树。文档编辑仍保留块操作与源码范围映射。

- **现役断言**　[g20M16DocumentBlockCommands.test.ts](../../tests/unit/g20M16DocumentBlockCommands.test.ts) 检查插入、转换、复制和移动的身份，[g20MarkdownFidelityGateway.test.ts](../../tests/integration/g20MarkdownFidelityGateway.test.ts) 检查 Markdown 局部改动，[flowTextInteraction.test.ts](../../tests/unit/flowTextInteraction.test.ts) 检查内联对象与 Unicode 范围，[g20M16DocumentEditing.spec.ts](../../tests/e2e/g20M16DocumentEditing.spec.ts) 操作输入法、菜单与 AI 选区。
- **未对应**　旧课件目录组件、嵌套实例属性交接、正文投影的命令集和专业模式的完整菜单。

<details>
<summary>退役路径（36 份测试，3 份辅助文件）</summary>

```text
tests/e2e/flowReviewProbe.ts
tests/e2e/g20M16FlowDynamicLightEdit.spec.ts
tests/e2e/g20M16FlowInsertMenu.spec.ts
tests/e2e/stabilizationFlowAuthoring.spec.ts
tests/helpers/flowD5Fixture.ts
tests/helpers/r05FlowTocHarness.ts
tests/integration/auditDiscoveryFlowBody20261023.test.ts
tests/integration/flowD5Central20261102.test.ts
tests/integration/repairFlowRange20261013.test.ts
tests/unit/componentFlowTocViewport20261028.test.ts
tests/unit/f1FlowOwnerUx.test.tsx
tests/unit/f1FlowProjection.test.ts
tests/unit/flowBlockContextToolbar.test.tsx
tests/unit/flowBodyInsertion20261023.test.tsx
tests/unit/flowColorProjection20261023.test.ts
tests/unit/flowEditorCommands.test.ts
tests/unit/flowEditorView.test.ts
tests/unit/flowInlineDefaultsPerformance20261022.test.ts
tests/unit/flowNativeAuthoringParity.test.tsx
tests/unit/flowNestedPropertiesRepair20261022.test.tsx
tests/unit/flowPropertySelectionHandoff20261022.test.tsx
tests/unit/flowPublicSourceRanges20261023.test.ts
tests/unit/flowRangeMutation20261023.test.ts
tests/unit/flowReadingGroupEditing20261022.test.ts
tests/unit/flowReadingNavigation20261021.test.ts
tests/unit/flowRuntimeToc.test.ts
tests/unit/flowTextRelationshipBatch20261023.test.ts
tests/unit/flowTocHeadingSemantics20261029.test.ts
tests/unit/flowTryRunCss.test.ts
tests/unit/flowUnchangedBlocks20261022.test.ts
tests/unit/g20M16CourseFlowInsertMenu.test.tsx
tests/unit/g20M16FlowInsertMenu.test.tsx
tests/unit/g20M16FlowMenuComponentInsertion.test.ts
tests/unit/g20M16FlowMenuDocumentInsertion.test.ts
tests/unit/g20M21FlowBlockMenu.test.tsx
tests/unit/k0FlowProjectionMutation.test.ts
tests/unit/nightEditorFlow20261213.test.tsx
tests/unit/readingProjection20261019.test.ts
tests/unit/u08FlowProfessionalFields.test.tsx
```

</details>

### C8 Flow 分栏、环绕、锚点与浮动

旧课件使用统一图层和段落锚点布置多栏与浮动对象。独立文档与 HTML 仍有各自的布局操作。

- **现役断言**　[flowBilateralBrowser20261102.test.ts](../../tests/integration/flowBilateralBrowser20261102.test.ts) 检查纸宽下双侧环绕与元素高度变化，[documentFlowEditing20261023.test.ts](../../tests/unit/documentFlowEditing20261023.test.ts) 检查跨栏删除，[flowReadingGroupSource20261022.test.ts](../../tests/unit/flowReadingGroupSource20261022.test.ts) 检查阅读组粘贴与保存，[g20M16DocumentBlockHandle.test.tsx](../../tests/unit/g20M16DocumentBlockHandle.test.tsx) 检查段落手柄和拖动标识。
- **未对应**　旧课件浮动层级、粘滞定位、纸张停靠、段落锚点事务、分节设置和多层嵌套手势。

<details>
<summary>退役路径（32 份测试，3 份辅助文件）</summary>

```text
tests/e2e/flowBilateral20261102.spec.ts
tests/e2e/flowColumnsEditing20261023.spec.ts
tests/e2e/g20M16FlowLayersCompletion.spec.ts
tests/e2e/g20M16PaperAnchor.spec.ts
tests/e2e/r18FlowEvidenceRefresh.spec.ts
tests/e2e/unifiedCompositionFlowUi.spec.ts
tests/helpers/currentFlowBrowserHarness.tsx
tests/helpers/flowManualFeedbackHarness.tsx
tests/helpers/nestedFlowSizingFixture.ts
tests/integration/flowFloatingBoundaryBrowser20261024.test.ts
tests/integration/flowManualFeedbackBrowser.test.ts
tests/integration/flowObjectEditingCompletion20261029.test.ts
tests/integration/glxFlowCanonicalOwnerInsert20261020.test.ts
tests/unit/auditAllHtmlFlowGeometry.test.tsx
tests/unit/coffeeFlowViewport20261021.test.ts
tests/unit/componentReadingLayout20261023.test.ts
tests/unit/courseFlowLayoutEdits20261023.test.ts
tests/unit/courseFlowObjectDrop.test.ts
tests/unit/flowObjectLayoutCompletion20261029.test.ts
tests/unit/flowOverlayFinalPointer20261023.test.tsx
tests/unit/flowOverlayPlacement20261022.test.ts
tests/unit/flowOverlayTransform.test.ts
tests/unit/flowParagraphObservation20261022.test.ts
tests/unit/flowSticky20261023.test.ts
tests/unit/flowStructuredLayout20261021.test.ts
tests/unit/flowUnifiedLayers.test.tsx
tests/unit/flowViewportGeometry.test.ts
tests/unit/g20M16FlowMenuPaperInsertion.test.ts
tests/unit/g20M16FlowMenuPaperPlacement.test.ts
tests/unit/g20M16ParagraphAnchors.test.ts
tests/unit/g20M16ParagraphTransactions.test.ts
tests/unit/g20M16PublishedAnchors.test.ts
tests/unit/nestedFlowSizing20261023.test.ts
tests/unit/nightFlowGestures20261213.test.tsx
tests/unit/u14FlowPlacement.test.ts
```

</details>

### C9 Flow 动态内容和阅读宿主

旧课件由 Flow 宿主计算实例高度并切换作者与播放状态。当前单独检查文档留空、原件与预览。

- **现役断言**　[architectureFlowAttachment20261024.test.ts](../../tests/unit/architectureFlowAttachment20261024.test.ts) 检查放置、编辑与历史操作中运行的原件，[3aGlxPreview.test.ts](../../tests/integration/stage3/3aGlxPreview.test.ts) 检查沙盒中本地资源和旧地址失效，[g20M16FlowRuntimeSpacer.test.ts](../../tests/unit/g20M16FlowRuntimeSpacer.test.ts) 检查嵌套块与末块后的文档预留空间。
- **未对应**　旧宿主自动量高、动态草稿预热、逐页播放器投影及跨宿主挂载顺序。

<details>
<summary>退役路径（16 份测试）</summary>

```text
tests/e2e/coffeeHostLayout20261021.spec.ts
tests/e2e/flowD5Dynamic20261102.spec.ts
tests/e2e/flowD5V10Dynamic20261102.spec.ts
tests/e2e/g20M16FlowRuntime.spec.ts
tests/integration/g20M16FlowRuntimeHeight.test.ts
tests/integration/g20ManagedHtmlIsolatedHeight.test.ts
tests/integration/publishedInteractionFlowHostIntegration.test.ts
tests/integration/publishedRuntimeFlowHostIntegration.test.ts
tests/unit/flowSurfaceHost.test.ts
tests/unit/g20M16FlowDynamicAuthoring.test.tsx
tests/unit/g20M16FlowDynamicDraftPreparation.test.ts
tests/unit/g20M16FlowLocalRuntimeTargets.test.tsx
tests/unit/g20M16FlowPageRuntime.test.tsx
tests/unit/g20M16FlowPlayerProjection.test.ts
tests/unit/glxWorkspaceConsumers20261020.test.tsx
tests/unit/nativeFlowMediaHeight20261021.test.ts
```

</details>

### C10 形状、连线与路径

旧 Slide 形状和连线具有独立节点、控柄和默认外观。现行相关操作保存在 SVG 或 Office 原件内。

- **仅相关**　[w3SvgAuthorFidelity.test.ts](../../tests/integration/w3SvgAuthorFidelity.test.ts) 检查 SVG 矩形和标签的导入保真，[svgPathSource.test.ts](../../tests/unit/svgPathSource.test.ts) 区分共享路径修改与仅改选中引用，[pptxObjectEditing20261102.test.ts](../../tests/integration/pptxObjectEditing20261102.test.ts) 检查 PPT 对象的几何和样式修改。
- **无直接等价**　旧画布连线端点、拖出形状的默认参数和专业元素插入控件没有对应实现。

<details>
<summary>退役路径（5 份测试）</summary>

```text
tests/integration/nativeInsertAppearance.test.ts
tests/unit/nativeLineGeometry.test.ts
tests/unit/nativeShapeGeometryContract.test.ts
tests/unit/professionalElementDefaults20261023.test.ts
tests/unit/slideLineAuthoring.test.ts
```

</details>

<a id="sources"></a>

## D 素材、原件与工具

### D1 音视频、采集权限与媒体导入

旧 Flow 菜单、音频管理器和私有播放器共享课件资产状态。GLX 通过原件插入、按需读取和复用素材。

- **现役断言**　[useMediaImport.test.tsx](../../tests/unit/useMediaImport.test.tsx) 检查 WAV、WebM 只插入一次、空文件拒绝及取消，[1bLargeMediaStreaming150MB.test.ts](../../tests/integration/stage1/1bLargeMediaStreaming150MB.test.ts) 检查 150 MiB 媒体加密导入和冷开，[glxMediaClip.spec.ts](../../tests/e2e/glxMediaClip.spec.ts) 检查字幕、时间裁剪与冷开交付，[g20ExistingMediaAssets.test.ts](../../tests/integration/g20ExistingMediaAssets.test.ts) 检查跨页复用，[g20MediaCapturePermission.test.ts](../../tests/unit/g20MediaCapturePermission.test.ts) 检查摄像头与麦克风授权。
- **未对应**　旧解码前置检查、播放器混音、视频压缩和 Flow 浮动布局。空文件用例未验证所有非空损坏媒体。

<details>
<summary>退役路径（19 份测试）</summary>

```text
tests/e2e/g20M13MediaPermission.spec.ts
tests/e2e/g20M16FlowMediaControls.spec.ts
tests/e2e/g20WorkbenchMediaOwner.spec.ts
tests/integration/courseV10MediaLifecycle.test.ts
tests/unit/audioManager.test.ts
tests/unit/auditAllExportsStaticVideo.test.ts
tests/unit/auditAllPlayerMedia.test.ts
tests/unit/deliveryVideoCompression20261120.test.ts
tests/unit/g20FlowAudioPicker.test.tsx
tests/unit/g20M16MediaConversion.test.ts
tests/unit/g20M16MediaFloatPlacement.test.ts
tests/unit/g20M16MediaTools.test.tsx
tests/unit/g20M16MenuAudioSelection.test.ts
tests/unit/g20M16MenuVideoSelection.test.ts
tests/unit/nightCourseMedia20261213.test.ts
tests/unit/nightPlayerAudio20261213.test.ts
tests/unit/nightSharedMedia20261213.test.ts
tests/unit/timedR1MediaSourceIdentity.test.ts
tests/unit/uxFlowMedia20261212.test.tsx
```

</details>

### D2 图片替换、资源归属与裁剪

旧资产库依赖组件引用图、历史资源表和替换计划。现行路径由选区、当前稿和素材标识确定。

- **现役断言**　[glxSelectedImageField.test.ts](../../tests/integration/glxSelectedImageField.test.ts) 检查所选网页图片与图片块的局部替换，[a0CapturedMediaScopes.test.ts](../../tests/integration/a0CapturedMediaScopes.test.ts) 检查 SVG 裁剪保留和过期提交，[a0MediaRecoveryLifecycle.test.tsx](../../tests/integration/a0MediaRecoveryLifecycle.test.tsx) 检查异步结果归属及保存，[g20M16MediaCropDelivery.test.ts](../../tests/unit/g20M16MediaCropDelivery.test.ts) 检查离线输出的裁剪范围。
- **未对应**　旧安全区、整库移除分析、跨阅读面历史引用、逐图按需编码和内部变换端口。

<details>
<summary>退役路径（20 份测试）</summary>

```text
tests/e2e/g20M17RemoteMedia.spec.ts
tests/e2e/imageReplacementVerticalSlice.spec.ts
tests/unit/assetReferences.test.ts
tests/unit/builtinWorkAssetLazy20261022.test.ts
tests/unit/courseImageReplacementPlan.test.ts
tests/unit/courseMediaLibraryImportPlan.test.ts
tests/unit/crossSurfaceResourceHistory.test.ts
tests/unit/encodeDeliveryImage20261020.test.ts
tests/unit/flowImageDrop.test.ts
tests/unit/g20M16MediaCrop.test.ts
tests/unit/glxSchemaAssetReferences20261020.test.ts
tests/unit/historyResourceChanges.test.ts
tests/unit/imageSafeAreas.test.tsx
tests/unit/k0AssetRemovalReferences.test.ts
tests/unit/k0AssetReplace.test.ts
tests/unit/nativeImageObservationReady.test.ts
tests/unit/observationImageResources.test.ts
tests/unit/p0ImageTransformPorts.test.tsx
tests/unit/publishedImageDemand20261024.test.ts
tests/unit/r0LiveAssetReplacement.test.ts
```

</details>

### D3 复制、粘贴和跨页复用

原剪贴板打包实例定义、布局片段和依赖，再从组件库插入。现行复用分为文档资源映射、共享引用与独立复制。

- **现役断言**　[documentClipboard.test.ts](../../tests/unit/documentClipboard.test.ts) 检查嵌套表格资源映射及失败清理，[programDirectory.test.tsx](../../tests/unit/programDirectory.test.tsx) 检查整份程序连子页、状态和镜头一起复制，[courseOriginalsIdentity.test.tsx](../../tests/unit/courseOriginalsIdentity.test.tsx) 检查共享引用与独立副本。
- **未对应**　旧组件片段提取、库中选取多项后拼合、嵌套库引用和跨 Slide、Flow、Spatial 粘贴。

<details>
<summary>退役路径（18 份测试，1 份辅助文件）</summary>

```text
tests/helpers/compositionFragmentFixture.ts
tests/integration/compositionFragmentUi.test.tsx
tests/integration/productFollowup/T02/librarySelectionJoin.test.ts
tests/integration/templateTableApply20261123.test.ts
tests/unit/compositionClipboard.test.ts
tests/unit/courseClipboardTarget.test.ts
tests/unit/courseObjectPastePlanningBatch.test.ts
tests/unit/f1FlowPreparedResources.test.ts
tests/unit/flowCanonicalClipboard.test.ts
tests/unit/flowRangeCopy20261023.test.ts
tests/unit/k0ProfessionalIdentity.test.ts
tests/unit/libraryInputReferences20261108.test.ts
tests/unit/libraryInsertionRecovery20261023.test.tsx
tests/unit/libraryPlacement20261108.test.tsx
tests/unit/librarySemantics20261108.test.ts
tests/unit/libraryStateConsumers20261108.test.ts
tests/unit/ni03ElementInsertion.test.tsx
tests/unit/ni03NestedAuthoringReferences.test.ts
tests/unit/timedR1CopyReferences.test.ts
```

</details>

### D4 组件目录、素材库和发现

内建组件及其元数据、检索分面、教师批量操作、库版本与编译索引依赖统一组件注册表。现役工程直接管理原件。

- **仅相关**　[placeExistingOriginal.test.ts](../../tests/integration/placeExistingOriginal.test.ts) 检查未放置原件的放置与提取，[g20ExistingMediaAssets.test.ts](../../tests/integration/g20ExistingMediaAssets.test.ts) 检查已有素材复用。
- **无直接等价**　没有旧组件库浏览、搜索、更新及目录覆盖率的等价验证。原件复用不涉及组件目录。

<details>
<summary>退役路径（26 份测试）</summary>

```text
tests/e2e/componentCatalogMatrix.spec.ts
tests/integration/g20AssetLibrarySearch.test.ts
tests/integration/softwareLibraryGateway20261012.test.ts
tests/unit/auditAllHtmlCatalog.test.ts
tests/unit/auditAllTextLibrary.test.tsx
tests/unit/builtInComponentCatalog.test.ts
tests/unit/builtinSourceDistribution20261022.test.ts
tests/unit/componentCatalog.test.ts
tests/unit/componentCatalogEvidence20261109.test.ts
tests/unit/componentLibraryBrowse20261023.test.tsx
tests/unit/componentLibraryFacets20261023.test.ts
tests/unit/componentLibraryMetadata20261022.test.tsx
tests/unit/componentLibraryModel.test.ts
tests/unit/componentLibrarySelection20261023.test.tsx
tests/unit/componentLibraryTeacherBatch20261023.test.tsx
tests/unit/glxLibraryReviewRegression20261020.test.ts
tests/unit/glxLibraryUpdate20261020.test.ts
tests/unit/glxWorkAssets20261020.test.ts
tests/unit/glxWorkAssetsCompilation20261020.test.ts
tests/unit/glxWorkLibrary20261020.test.ts
tests/unit/htmlComponentLibraryUi.test.tsx
tests/unit/l0CatalogOptionalMetadata.test.ts
tests/unit/l0LibraryClosure.test.tsx
tests/unit/l0LibraryIdentityReferences.test.ts
tests/unit/l0VisibleComponentCatalog.test.tsx
tests/unit/referenceReuse20261109.test.ts
```

</details>

### D5 组件包、源码编译和分发

旧编译器生产注册定义和运行时制品，按组件标识延迟装载。现行程序以文件、依赖和相对路径组织。

- **仅相关**　[g20ControlledBuild.test.ts](../../tests/integration/g20ControlledBuild.test.ts) 检查受控读取和取消，[glxProgramSourceAdmission20261020.test.ts](../../tests/integration/glxProgramSourceAdmission20261020.test.ts) 检查源码、模块及媒体依赖随工程重开，[contentBehaviorGateway20261017.test.ts](../../tests/unit/contentBehaviorGateway20261017.test.ts) 检查未完成模块保存、修复和重开。
- **无直接等价**　旧组件包的构建、替换竞争、内建源码分发、编译重试和可选事件注册均无等价验证。

<details>
<summary>退役路径（22 份测试）</summary>

```text
tests/e2e/g20AuditV2D3ComponentElectron.spec.ts
tests/e2e/g20ControlledBuildDelivery.spec.ts
tests/e2e/g20ControlledBuildUI.spec.ts
tests/e2e/g20MixedBuildPartial.spec.ts
tests/integration/componentPackageReplacementRace.test.tsx
tests/integration/componentSourceImports20261031.test.ts
tests/integration/nestedCompositionAdmission.test.ts
tests/integration/unifiedNestedDocumentComponent.test.ts
tests/unit/asyncWebPackage.test.ts
tests/unit/builtinSourceGatewayCold20261029.test.ts
tests/unit/builtinSourceLazy20261022.test.ts
tests/unit/compiledBuiltinOptionalEvents20261023.test.ts
tests/unit/compiledEffectiveSource20261023.test.ts
tests/unit/componentCompilationInputIdentity20261027.test.ts
tests/unit/componentEnhancement20261017.test.ts
tests/unit/componentPackage.test.ts
tests/unit/componentSourceLazy20261022.test.tsx
tests/unit/componentSourceQ0.test.tsx
tests/unit/recipeSourceBuildClosure20261105.test.ts
tests/unit/runtimeSourceCompilationRetry20261022.test.tsx
tests/unit/timedR1DefinitionCollision.test.ts
tests/unit/timedR2RuntimeArtifactIdentity.test.ts
```

</details>

### D6 程序源码、工作区和外部工作副本

旧作者入口围绕组件定义、源码覆盖及接管指针。现行入口直接更新有版本的文件，外部修改按基稿合并。

- **现役断言**　[glxProgramMemberTools.test.ts](../../tests/integration/glxProgramMemberTools.test.ts) 检查只更新命中的嵌套脚本，[glxProgramCoedit.test.ts](../../tests/integration/glxProgramCoedit.test.ts) 检查当前稿合编与 UTF-16 位置，[glxWorkspaceProgramTools.test.ts](../../tests/integration/glxWorkspaceProgramTools.test.ts) 检查独立导入和显式刷新，[1dExternalAgentWorkingCopyMerge.test.ts](../../tests/integration/stage1/1dExternalAgentWorkingCopyMerge.test.ts) 检查手改、冲突与一次撤销。
- **未对应**　旧源码定义面板、运行时代码接管指针、基于私有根节点的发现和发布桥。

<details>
<summary>退役路径（16 份测试，1 份辅助文件）</summary>

```text
tests/e2e/a05AuthorSource20261014.spec.ts
tests/fixtures/h0-m0/redoCssElectron.ts
tests/integration/a05AuthorSourceGateway20261014.test.ts
tests/integration/programDiscovery.test.ts
tests/integration/programTakeover.test.ts
tests/integration/r04FrozenSourcePointerBrowser.test.ts
tests/integration/workspaceProgram.test.ts
tests/unit/a05AuthorSource.test.ts
tests/unit/a05WebSourcePublish20261014.test.ts
tests/unit/embeddedProgramWorkspaceSources.test.tsx
tests/unit/glxProgramRootStructure.test.ts
tests/unit/glxSourceDocumentUpdate20261020.test.ts
tests/unit/glxWebDelivery20261020.test.ts
tests/unit/originalProgramDiff.test.tsx
tests/unit/publishedWebAsyncModules20261013.test.ts
tests/unit/runtimeSourceAuthoringCommands.test.ts
tests/unit/runtimeSourceAuthoringView.test.ts
```

</details>

### D7 网页导入、保留布局和局部修改

旧导入过程先测量网页，再拆成课件元素并套用主题。当前可直接保留网页和原布局。

- **现役断言**　[glxHtmlImportAnchor20261020.test.ts](../../tests/integration/glxHtmlImportAnchor20261020.test.ts) 检查插入页与过期目标，[htmlAssemblyFidelity20261015.test.ts](../../tests/unit/htmlAssemblyFidelity20261015.test.ts) 检查封面、程序、选择器与网格保真，[2dHtmlDirectEditAndZeroReplay.test.ts](../../tests/integration/stage2/2dHtmlDirectEditAndZeroReplay.test.ts) 检查模板字面量转义和重排后的目标，[localStageLayout20261020.test.ts](../../tests/unit/localStageLayout20261020.test.ts) 检查响应式布局。
- **未对应**　旧测量沙盒、自动拆分、主题迁移、重建课件层叠顺序和历史作品回放。

<details>
<summary>退役路径（19 份测试，4 份辅助文件）</summary>

```text
tests/e2e/g20AuditV2RepresentativeElectron.spec.ts
tests/e2e/g20M17FlowHtmlConfirmation.spec.ts
tests/e2e/g20M17FlowHtmlImport.spec.ts
tests/e2e/g20M17HtmlImport.spec.ts
tests/e2e/g20M17VisibleTargets.spec.ts
tests/e2e/g20M25HistoricalCarrier.spec.ts
tests/e2e/layoutAdoption20261108.spec.ts
tests/e2e/layoutAdoptionReplay20261108.spec.ts
tests/e2e/productFollowup/T08/paintAndFlow.spec.ts
tests/fixtures/measured-web-theme-canvas/main.cjs
tests/fixtures/measured-web-theme-canvas/renderer.ts
tests/fixtures/w3-html-semantics/main.ts
tests/fixtures/w3-html-semantics/renderer.ts
tests/integration/compositionThemeStepsPlaceholders.test.ts
tests/integration/existingLayoutCompletion20261029.test.ts
tests/integration/slideRepeat20261213.test.ts
tests/integration/w3HtmlSemanticScope.test.ts
tests/unit/auditAllHtmlProfessional.test.ts
tests/unit/htmlSupplyMeasuredAssembly20261013.test.ts
tests/unit/measuredInlineLayout20261212.test.ts
tests/unit/measuredInteractionAssembly20261108.test.ts
tests/unit/measuredStyleTransfer20261108.test.ts
tests/unit/measuredWebThemeCanvas.test.ts
```

</details>

### D8 批量组装、文件回执与放置

原内容组装器从测量结果生成对象、揭示步骤和相对布局。现行流程用已创建的文件和明确的页、块关系组装。

- **现役断言**　[surfaceDraftReceipt20261108.test.ts](../../tests/integration/surfaceDraftReceipt20261108.test.ts) 检查文件回执可直接放置、空页不串位和一次撤销，[1cProjectEditAndLinkage.test.ts](../../tests/integration/stage1/1cProjectEditAndLinkage.test.ts) 检查关系共同提交、越界和重叠提示，[0a5ProjectEditDual.test.ts](../../tests/integration/stage0a/0a5ProjectEditDual.test.ts) 检查多页重排、错误回滚及重试。
- **未对应**　旧组装器的自动测量、模板填充、主题套用、揭示步骤推导和对象级回执。

<details>
<summary>退役路径（19 份测试）</summary>

```text
tests/integration/auditContentApplyTruth.test.ts
tests/integration/contentInsertionBounds20261110.test.ts
tests/integration/glxInlineSlideAuthority.test.ts
tests/integration/h1CanonicalContentApply.test.ts
tests/unit/auditGatewayInsertionLayout20261023.test.ts
tests/unit/compiledFragmentPlacement.test.ts
tests/unit/composeArtwork.test.ts
tests/unit/composeGateway.test.ts
tests/unit/composeRelativeComponents.test.ts
tests/unit/composeReveal.test.ts
tests/unit/compositionContent.test.ts
tests/unit/compositionContentEditor.test.tsx
tests/unit/contentApplyCourseTheme.test.ts
tests/unit/contentApplyTextRelationshipBatch20261023.test.ts
tests/unit/contentCreationAssembly20261108.test.ts
tests/unit/creationBatchMemory20261020.test.ts
tests/unit/creationGateway20261108.test.ts
tests/unit/htmlMeasuredStacking.test.ts
tests/unit/nativeStageScope20261108.test.ts
```

</details>

### D9 工具、选区授权与写入

旧工具按课件实例、字段或运行面读写。当前工具使用已授权的文档、页、块、范围和原件。

- **现役断言**　[glxToolTargets.test.ts](../../tests/unit/glxToolTargets.test.ts) 检查页和状态边界，[glxProgramTargetTools20261020.test.ts](../../tests/integration/glxProgramTargetTools20261020.test.ts) 检查委派改写及跨文档拒绝，[g20SelectionWithinGrant.test.ts](../../tests/integration/g20SelectionWithinGrant.test.ts) 检查冻结范围下的当前选区和过期写入，[1hGlxSourceTools.test.ts](../../tests/integration/stage1/1hGlxSourceTools.test.ts) 检查未存原文续读及批量更新的原子性。
- **未对应**　旧实例帧读取、动态字段规划、引入组件定义的并发批次及私有语义操作命令。

<details>
<summary>退役路径（20 份测试，1 份辅助文件）</summary>

```text
tests/e2e/g20DynamicContentBridge.spec.ts
tests/e2e/g20M15LiveScene.spec.ts
tests/helpers/currentCompositionGatewayFixture.ts
tests/integration/concurrentBuiltinDefinitionIntroduction20261109.test.ts
tests/integration/concurrentInteractionDefinitionIntroduction20261109.test.ts
tests/integration/g20DynamicContentEditPlanner.test.ts
tests/integration/g20DynamicContentObservationStore.test.ts
tests/integration/readCourseInstanceFrame.test.ts
tests/integration/unifiedCompositionContentGateway.test.ts
tests/integration/unifiedCompositionSelectionGateway.test.ts
tests/unit/auditAuthoringProjectFiles20261014.test.ts
tests/unit/authoringToolReceipt.test.ts
tests/unit/coreExperienceSemanticOperations.test.ts
tests/unit/courseAuthoringTarget.test.ts
tests/unit/courseV10PlanningBatch.test.ts
tests/unit/g20M15ComponentLightEdit.test.ts
tests/unit/g20M15ElementFields.test.ts
tests/unit/g20M15SurfaceRuntimeLightEdit.test.ts
tests/unit/k0IntroducedBatch.test.ts
tests/unit/localEditRepair20261108.test.ts
tests/unit/semanticRead20261019.test.ts
```

</details>

<a id="runtime"></a>

## E 播放、交互与观测

### E1 运行时、挂载和播放状态

旧播放器通过注册表、事件总线和实例状态管理挂载、局部刷新及缩略图。现役预览直接运行原件和页面。

- **现役断言**　[3aGlxPreview.test.ts](../../tests/integration/stage3/3aGlxPreview.test.ts) 检查当前稿本地交互与过期预览失效，[projectNavigationPlayback.test.ts](../../tests/integration/projectNavigationPlayback.test.ts) 检查切换镜头后交互状态延续和重新打开后的重置，[2cBenchmark2BlueDescent.test.ts](../../tests/integration/stage2/2cBenchmark2BlueDescent.test.ts) 检查多页调整后的离线交互。
- **未对应**　旧运行时的注册、挂载顺序、实例事务、缩略图局部刷新及性能上限。

<details>
<summary>退役路径（40 份测试，1 份辅助文件）</summary>

```text
tests/e2e/publishedComponentRuntime.spec.ts
tests/helpers/runtimeDocumentCreationHarness.tsx
tests/integration/auditAllPlayerBrowser.test.ts
tests/integration/player-component-registry.test.ts
tests/integration/player-payload.test.ts
tests/integration/publishedAnimationSettle.test.ts
tests/integration/publishedRuntimeSlideHostIntegration.test.ts
tests/integration/runtimeDocumentCreation20261019.test.ts
tests/integration/runtimeRegistry.test.ts
tests/unit/auditAllPlayerContentDiagnostic.test.ts
tests/unit/auditAllPlayerLifecycle.test.ts
tests/unit/compiledContentEnvironment.test.ts
tests/unit/compiledNativeProjectionReuse20261120.test.ts
tests/unit/componentLifecycleGuard.test.ts
tests/unit/courseEventBus.test.ts
tests/unit/courseRuntimeTransactions.test.ts
tests/unit/courseStateStore.test.ts
tests/unit/courseTryRunReset.test.tsx
tests/unit/creationLazySurfacesRuntime.test.ts
tests/unit/creationRuntimeCleanup20261020.test.ts
tests/unit/modelPlayerHostLifecycle.test.tsx
tests/unit/playbackViewSession.test.ts
tests/unit/playerAuthoringProtocol.test.ts
tests/unit/playerHostActions.test.ts
tests/unit/projectionAttachment20261024.test.ts
tests/unit/projectionFeedbackLifetime20261023.test.ts
tests/unit/publishedAuthoringSession.test.ts
tests/unit/publishedCanvasRuntimePointer.test.ts
tests/unit/publishedComponentMount.test.ts
tests/unit/publishedProjection20261024.test.ts
tests/unit/publishedRuntimeAuthoringMounts.test.ts
tests/unit/publishedSlideAuthoringPatch.test.ts
tests/unit/r1PublishedPlayer.test.ts
tests/unit/runtimeLayoutLocality20261022.test.ts
tests/unit/runtimeLocality20261022.test.ts
tests/unit/runtimeOwnershipPerformance20261024.test.ts
tests/unit/runtimePageCopyDomOwnership.test.ts
tests/unit/runtimeSchema.test.ts
tests/unit/runtimeStateOwnership20261019.test.ts
tests/unit/runtimeThumbnailLocality20261022.test.tsx
tests/unit/surfaceRouter.test.ts
```

</details>

### E2 沙盒隔离、引擎适配和跨宿主传输

旧 Canvas、Phaser 和混合组件使用专有宿主、跨域资源租约和消息通道。现役检查针对文件预览与受控构建。

- **仅相关**　[3aGlxPreview.test.ts](../../tests/integration/stage3/3aGlxPreview.test.ts) 检查沙盒预览与媒体受控地址，[glxProgramSourceAdmission20261020.test.ts](../../tests/integration/glxProgramSourceAdmission20261020.test.ts) 检查本地依赖定位，[htmlFreshViteBuildExport.test.ts](../../tests/integration/htmlFreshViteBuildExport.test.ts) 检查 Vite 命令确认、取消及资源导出。
- **无直接等价**　旧引擎适配器、离屏宿主调度、资源租约交接、二进制消息传输及状态回声没有等价验证。

<details>
<summary>退役路径（26 份测试，2 份辅助文件）</summary>

```text
tests/e2e/publishedGlobalRuntimeCanvasV2.spec.ts
tests/e2e/publishedPhaserComponentV2.spec.ts
tests/e2e/sourceRuntimeLifecycle20261027.spec.ts
tests/e2e/v9PreviewNetwork.spec.ts
tests/fixtures/publishedCanvasRuntimeV2Fixture.ts
tests/fixtures/publishedPhaserComponentV2Fixture.ts
tests/integration/g20M13RuntimeLiveIsolation.test.ts
tests/integration/publishedCanvasRuntimeSlideHostIntegration.test.ts
tests/integration/publishedGlobalCanvasRuntimeMixedHostIntegration.test.ts
tests/integration/publishedInteractionSlideHostIntegration.test.ts
tests/integration/publishedInteractionSpatialHostIntegration.test.ts
tests/integration/publishedPhaserComponentSlideHostIntegration.test.ts
tests/unit/auditAllPlayerRealm.test.ts
tests/unit/hybridFineRouting20261013.test.ts
tests/unit/hybridFineRoutingActivity20261013.test.ts
tests/unit/hybridPublishedPrograms20261013.test.ts
tests/unit/offscreenHostActivity20261013.test.ts
tests/unit/offscreenSandbox20261013.test.ts
tests/unit/phaserDomComponentHost.test.ts
tests/unit/publishedGlobalCanvasRuntimeOwnerLifecycleIsolation.test.ts
tests/unit/r0ConnectedIframeMove.test.ts
tests/unit/runtimeHostV2.test.ts
tests/unit/runtimeRealmDiagnostics20261105.test.ts
tests/unit/sandboxBinaryResourceTransport20261120.test.ts
tests/unit/sandboxPaintSaturation20261120.test.ts
tests/unit/sandboxResourceLeaseAdoption20261031.test.ts
tests/unit/sandboxStateEcho20261017.test.ts
tests/unit/sandboxTargetTransport20261120.test.ts
```

</details>

### E3 交互规则与动作执行

旧课件有专门的条件、动作、事件和规则编辑器。现行交互保留在页面程序或明确的导航关系内。

- **现役断言**　[projectNavigationPlayback.test.ts](../../tests/integration/projectNavigationPlayback.test.ts) 检查揭示、切换、链接及镜头，[publishedViewActions20261017.test.ts](../../tests/integration/publishedViewActions20261017.test.ts) 检查点击、填写、嵌套滑块和过期动作，[2cBenchmark2BlueDescent.test.ts](../../tests/integration/stage2/2cBenchmark2BlueDescent.test.ts) 检查改序和离线编译后交互仍可使用。
- **未对应**　旧规则树、动作规划、事件类型判别、规则属性编辑器与一批旧交互命令的撤销行为。

<details>
<summary>退役路径（26 份测试，1 份辅助文件）</summary>

```text
tests/e2e/g20M03AdvancedAndRun.spec.ts
tests/e2e/g20M22Interactions.spec.ts
tests/e2e/g20M22Properties.spec.ts
tests/helpers/authoringPlaybackRepairHarness.tsx
tests/integration/authoringPlaybackRepairBrowser.test.ts
tests/integration/unifiedCompositionInput.test.ts
tests/unit/associatedInteractionRules20261019.test.ts
tests/unit/componentAuthorInteraction20261022.test.tsx
tests/unit/componentInteractionExperience.test.ts
tests/unit/courseLogicAuthoringCommands.test.ts
tests/unit/courseLogicAuthoringUi.test.tsx
tests/unit/courseProfessionalSemanticEdits.test.ts
tests/unit/glxInteractionScopes20261020.test.ts
tests/unit/interactionAuthoringCommands.test.ts
tests/unit/interactionAuthoringView.test.ts
tests/unit/interactionDiscriminatorContract.test.ts
tests/unit/interactionEditor.test.tsx
tests/unit/interactionEngine.test.ts
tests/unit/interactionLegacyConsumers20261108.test.ts
tests/unit/interactionRulePlanning20261024.test.tsx
tests/unit/interactionSchema.test.ts
tests/unit/l0InteractionBehaviorIdentity.test.ts
tests/unit/mechanicalAuthoringComposition20261016.test.ts
tests/unit/publishedDomInteractionSurfacePort.test.ts
tests/unit/publishedInteractionController.test.ts
tests/unit/r19EfgBoundedGoalCounterexamples.test.ts
tests/unit/timedR1CheckboxHistory.test.tsx
```

</details>

### E4 题型、读者输入与学习进度

选择题和练习表原先绑定内建题型、读者填空标志及学习记录。现有网页可自行处理作答和试算。

- **现役断言**　[readerTableAuthor.test.tsx](../../tests/unit/readerTableAuthor.test.tsx) 检查读者输入与原稿隔离，[tableTrialTakeaway.test.ts](../../tests/integration/tableTrialTakeaway.test.ts) 检查仅下载请求的当前试算结果，[glxTrialProperties.test.tsx](../../tests/unit/glxTrialProperties.test.tsx) 检查作者改动和工作表刷新。
- **未对应**　旧题型的判分、反馈布局、指定列填写规则、跨会话进度归并和清除记录。

<details>
<summary>退役路径（9 份测试）</summary>

```text
tests/integration/choiceFeedbackLayout20261212.test.ts
tests/integration/learningProgress20261031.test.ts
tests/integration/learningProgressPlayer20261031.test.ts
tests/integration/slideChoiceMeasurement20261213.test.ts
tests/unit/choiceTraits.test.ts
tests/unit/independentInteractionContracts20261108.test.ts
tests/unit/inputDelivery.test.ts
tests/unit/lessonConditions.test.ts
tests/unit/readerTableTrial.test.ts
```

</details>

### E5 模板、配方与设计变量

原配方运行器和样式重混依赖组件目录、槽位定义及旧页状态。

- **仅相关**　[programDirectory.test.tsx](../../tests/unit/programDirectory.test.tsx) 检查复制一份带子页的程序，[courseOriginalsIdentity.test.tsx](../../tests/unit/courseOriginalsIdentity.test.tsx) 检查共享与独立原件。
- **无直接等价**　没有模板字段填充、配方默认值、并发套用、整槽替换或设计变量重混的等价验证。

<details>
<summary>退役路径（13 份测试）</summary>

```text
tests/integration/courseTemplateFields20261123.test.ts
tests/unit/a0AutomationTemplates.test.tsx
tests/unit/a0RecipeRuntimeLifecycle.test.ts
tests/unit/currentPageRecipe20261105.test.ts
tests/unit/currentPageRecipeStateCAS20261105.test.ts
tests/unit/designProductionIntegration.test.ts
tests/unit/designTokens.test.tsx
tests/unit/ni03RecipeProductivityIntents.test.ts
tests/unit/recipeConfigurationDefaults20261108.test.ts
tests/unit/recipeCurrentPageUI20261105.test.tsx
tests/unit/runtimeTemplateAuthoringCommands.test.ts
tests/unit/styleRemixV10.test.tsx
tests/unit/templateRemixWholeSlot20261030.test.ts
```

</details>

### E6 运行中选取并编辑内容

原宿主发布作者热点、属性描述和几何快照供运行时编辑器查找。现行网页按命中元素和可定位的源码修改。

- **现役断言**　[glxSourceEditor.test.ts](../../tests/integration/stage3/glxSourceEditor.test.ts) 检查拖动运行中按钮、修改 CSS 和公式，[professionalContentInput20261022.test.tsx](../../tests/unit/professionalContentInput20261022.test.tsx) 检查输入法合成后仅提交选中字段，[htmlPreviewFirstDrag.test.ts](../../tests/integration/htmlPreviewFirstDrag.test.ts) 检查首次按下即可拖动正文。
- **未对应**　旧热点注册表、组件字段遍历、运行面目标截断规则及目标快照复用。

<details>
<summary>退役路径（25 份测试，1 份辅助文件）</summary>

```text
tests/e2e/g20AuditV2D3Electron.spec.ts
tests/e2e/helpers/g20M15Harness.ts
tests/integration/g20M15LiveScene.test.ts
tests/integration/unifiedCompositionCanvas.test.ts
tests/unit/authoringObservation.test.ts
tests/unit/authoringObservationHostSessions.test.ts
tests/unit/dynamicContentTargetPublication.test.ts
tests/unit/nightSlideCapture20261213.test.tsx
tests/unit/runtimeAuthoringContext.test.ts
tests/unit/runtimeAuthoringTargetRegistry.test.ts
tests/unit/runtimeContentEditor.test.tsx
tests/unit/runtimeContentTextAuthoringCommands.test.ts
tests/unit/runtimeGeometry20261024.test.ts
tests/unit/runtimeGeometryBrowser20261024.test.ts
tests/unit/runtimeGeometryEditor20261024.test.ts
tests/unit/runtimeInspectorAuthoringView.test.ts
tests/unit/runtimePropertyAuthoringCommands.test.ts
tests/unit/runtimeTargetEditSession.test.ts
tests/unit/runtimeTargetProfiles.test.ts
tests/unit/runtimeTargetProfilesNative.test.ts
tests/unit/runtimeTargetSnapshotReuse20261120.test.ts
tests/unit/slideAuthoringObservationReady.test.ts
tests/unit/slidePreviewRebuildKey.test.ts
tests/unit/slidePublishedComponentAuthoring.test.ts
tests/unit/slidePublishedRuntimeTargetTruncation.test.ts
tests/unit/surfaceRuntimeAuthoring.test.ts
```

</details>

### E7 可见内容、操作观测与诊断

旧验证依据播放器事件和私有实例诊断。现行验证从实际可见内容、动作、反馈与版本采集证据。

- **现役断言**　[htmlObservationVisibleContent20261019.test.ts](../../tests/unit/htmlObservationVisibleContent20261019.test.ts) 排除隐藏内容与重复归属，[htmlViewportClipping20261020.test.ts](../../tests/integration/htmlViewportClipping20261020.test.ts) 检查视口裁切，[localStageLayout20261020.test.ts](../../tests/unit/localStageLayout20261020.test.ts) 检查控件裁切，[g20HtmlActions.test.ts](../../tests/integration/g20HtmlActions.test.ts) 检查动作超时与取消，[creationNavigationEvidence20261111.test.ts](../../tests/integration/creationNavigationEvidence20261111.test.ts) 区分实际点击、自报成功和已知失败。
- **未对应**　旧实例的准入结论、专属动效探针、后台工作线程失败分类和历史样本的质量分。

<details>
<summary>退役路径（17 份测试，4 份辅助文件）</summary>

```text
tests/e2e/r18ButtonObservation.spec.ts
tests/e2e/r18CanvasMotionObservation.spec.ts
tests/e2e/r18NativeAuthoringFixture.ts
tests/e2e/r18NativeAuthoringRemainingFixture.ts
tests/e2e/r18RuntimeDomObservation.spec.ts
tests/fixtures/contentQa.ts
tests/fixtures/r18CommonTasks/fixtures.ts
tests/unit/coursePlayerTryRunDiagnostics.test.ts
tests/unit/creationWarningConsumer20261020.test.ts
tests/unit/currentHostMotionObservation.test.ts
tests/unit/dynamicAdmissionFailureEvidence.test.ts
tests/unit/dynamicAdmissionScope.test.ts
tests/unit/dynamicAdmissionWorkerFailure.test.ts
tests/unit/dynamicBehaviorObservation.test.ts
tests/unit/dynamicButtonDestinationCheck.test.ts
tests/unit/dynamicInstanceContent.test.ts
tests/unit/hostEvidenceRecorder.test.ts
tests/unit/runtimeDiagnosticsNonblocking20261030.test.tsx
tests/unit/runtimeDomControlObservation.test.ts
tests/unit/runtimeInputObservation20261105.test.ts
tests/unit/runtimePendingObservation20261105.test.ts
```

</details>

<a id="delivery"></a>

## F 交付、打印与绘制

### F1 正式交付、读者页与离线资源

旧发布器拼装组件包、背景、主题和署名清单。当前交付以选定的 GLX 版本及其原件为输入。

- **现役断言**　[1hGlxOfficialDelivery.test.ts](../../tests/integration/stage1/1hGlxOfficialDelivery.test.ts) 区分未存稿与指定的已存版本并核对提取结果，[componentDeliveryFormats.test.ts](../../tests/unit/componentDeliveryFormats.test.ts) 检查可运行 HTML 和 ZIP 携带本地模块、图片、字体，[3bGlxDeliveryDialog.test.tsx](../../tests/integration/stage3/3bGlxDeliveryDialog.test.tsx) 检查取消和失败，[glxStage3Delivery.spec.ts](../../tests/e2e/glxStage3Delivery.spec.ts) 操作三类交付、口令重试与跨进程恢复。
- **未对应**　旧课件包、组件主题署名、线上单页依赖清单及专业变体的发布约定。

<details>
<summary>退役路径（20 份测试，3 份辅助文件）</summary>

```text
tests/e2e/componentDeliveryFormats.spec.ts
tests/e2e/publishedOnlineSingleHtml.spec.ts
tests/e2e/r19FrontendSpecialPathC.spec.ts
tests/e2e/r19LessonDelivery.spec.ts
tests/fixtures/componentPlatformMixedDeliveryFixture.ts
tests/helpers/buildMixedDeliveryArtifacts.mjs
tests/helpers/generateMixedDeliveryArtifacts.ts
tests/unit/auditAllExports.test.ts
tests/unit/componentBackgroundExport20261017.test.ts
tests/unit/componentPlatformExportCredits.test.ts
tests/unit/courseCredits.test.ts
tests/unit/coursePackageExport.test.ts
tests/unit/glxCompiledMarkup20261020.test.ts
tests/unit/glxProfessionalVariantDelivery20261020.test.tsx
tests/unit/glxWorkDelivery20261020.test.ts
tests/unit/glxWorkPublishedProducer20261020.test.ts
tests/unit/productFollowup/T08/currentSourceDeliveryFacts.test.ts
tests/unit/productFollowup/T08/publishedAssetUse.test.ts
tests/unit/productFollowup/T08/sourceResourceConsumer.test.ts
tests/unit/publishedCourseThemeCredits.test.ts
tests/unit/publishedSourceDelivery20261101.test.ts
tests/unit/sourceResourceDataLeaves.test.ts
tests/unit/x1MixedDelivery.test.tsx
```

</details>

### F2 静态输出、打印和 Office 结构

旧导出器把多种课件阅读面投影到静态格式。现役检查覆盖独立 Office 数据、文档表格和文件写入。

- **现役断言**　[coursePptxExport.test.ts](../../tests/unit/coursePptxExport.test.ts) 检查可编辑的 PPT 路径、文字和形状，[crossSurfaceTableDelivery.test.ts](../../tests/unit/crossSurfaceTableDelivery.test.ts) 检查 Word 表格原生合并与拆分，[g20ExportFilePreservation.test.ts](../../tests/integration/g20ExportFilePreservation.test.ts) 检查取消和原子替换失败后保留已有文件。
- **未对应**　旧混合课件一键生成 Word、PDF 或 PPTX、旧 Flow 锚点转换、运行时快照栅格化与分页预检。上述原件检查不能证明整份 GLX 有同样的静态输出。

<details>
<summary>退役路径（30 份测试）</summary>

```text
tests/e2e/g20M16MixedExport.spec.ts
tests/e2e/glxStaticFinalLoop20261020.spec.ts
tests/integration/unifiedCompositionExports.test.ts
tests/unit/componentPlatformAnchoredDocx.test.ts
tests/unit/componentPlatformDocxSemantics.test.ts
tests/unit/componentPlatformL23a.test.ts
tests/unit/componentPlatformRichTableDocx.test.ts
tests/unit/componentPlatformX2Pptx.test.ts
tests/unit/coursePrintArtifacts.test.ts
tests/unit/courseSlidePreflightParity.test.ts
tests/unit/export.test.ts
tests/unit/exportPreflight.test.ts
tests/unit/exportPreflightUi.test.tsx
tests/unit/flowDocxProjection.test.ts
tests/unit/flowSharedDocumentDelivery.test.ts
tests/unit/frozenDocumentExport20261022.test.ts
tests/unit/g20DocumentExportRenderer.test.ts
tests/unit/g20M16AnchoredDocx.test.ts
tests/unit/glxStaticDelivery20261020.test.ts
tests/unit/nightExportPpt20261213.test.ts
tests/unit/nightPptTrailingLines20261213.test.ts
tests/unit/outputReadingRegressions20261023.test.ts
tests/unit/pdfDeliveryStage20261023.test.tsx
tests/unit/playbackNonblockingExport20261030.test.ts
tests/unit/renderPptxComponentSnapshots.test.ts
tests/unit/renderPptxRuntimeSnapshots.test.ts
tests/unit/textEmphasis.test.ts
tests/unit/uxPptxExport20261212.test.ts
tests/unit/wordLayoutRegressions20261023.test.ts
tests/unit/x4PdfPrint.test.ts
```

</details>

### F3 绘制完成、截图与取消

旧抓图链围绕播放器快照和专用渲染宿主调度。保留绘制完成、超时和迟到结果的通用检查。

- **现役断言**　[auditAllExportsPaintHandshake.test.ts](../../tests/unit/auditAllExportsPaintHandshake.test.ts) 检查子页先于父页完成绘制，[captureFramePaintDeadline20261027.test.ts](../../tests/unit/captureFramePaintDeadline20261027.test.ts) 检查超时与清理错误，[exportLiveness.test.ts](../../tests/integration/productFollowup/T08/exportLiveness.test.ts) 检查取消或手改后迟到的导出不能发布。
- **未对应**　旧截图缓存、图层叠放、原生与 Mermaid 像素基准，以及旧渲染宿主的耗时或吞吐量基准。

<details>
<summary>退役路径（12 份测试）</summary>

```text
tests/e2e/render-host-benchmark.spec.ts
tests/integration/renderHostBenchmark.test.ts
tests/unit/auditAllExportsCache.test.ts
tests/unit/auditAllExportsMermaid.test.ts
tests/unit/auditAllExportsPixels.test.ts
tests/unit/g20M16FlowPublishedCaptureAdapter.test.ts
tests/unit/playerCapture.test.ts
tests/unit/preparedCanvasSnapshots.test.ts
tests/unit/productFollowup/T08/nativeCaptureReadiness.test.ts
tests/unit/publishedCapture.test.ts
tests/unit/publishedSlideCaptureSession.test.ts
tests/unit/slidePublishedCaptureStacking.test.ts
```

</details>

<a id="experiments"></a>

## G 实发实验与历史样稿

### G1 实发实验、对照与计量

旧实发脚本依赖 V10 课件、历史任务输入和专属采样协议。这里仅列可由本地记录和工作流独立复核的执行与计量行为。

- **仅相关**　[limitedCreationObservation20261110.test.ts](../../tests/unit/limitedCreationObservation20261110.test.ts) 核对原始请求计数、并行重叠和缺失用量，[2bWorkflowMigrationToGlxV2.test.ts](../../tests/integration/stage2/2bWorkflowMigrationToGlxV2.test.ts) 检查工作流重开后续作且不重放，[creationRemediationPolicy20261111.test.ts](../../tests/unit/creationRemediationPolicy20261111.test.ts) 检查模型和执行策略的边界。
- **无直接等价**　本组没有复现同一提示、同一模型及预算的线上对照。旧首次达标、并行追问、成本、耗时和质量结论不能沿用。

<details>
<summary>退役路径（7 份测试，3 份辅助文件）</summary>

```text
tests/e2e/contentRevisionCreation.spec.ts
tests/e2e/creationArchitecture20261108.spec.ts
tests/e2e/creationFirstQualifiedFollowup20261108.spec.ts
tests/e2e/creationParallelFollowup20261108.spec.ts
tests/e2e/g20ControlledBuildRealApi.spec.ts
tests/e2e/g20RelMixedTaskFixture.spec.ts
tests/e2e/g20RelMixedTaskRealApi.spec.ts
tests/e2e/helpers/g20RelMixedM18Evidence.ts
tests/fixtures/creation-boundary-state20261020.ts
tests/integration/productFollowup/T10/creationChainHarness.ts
```

</details>

### G2 历史作品与完整交互样稿

旧港口、雨景等作品脚本依赖旧工程对象和特定素材。当前选用能够单独打开和验证的 GLX 作品。

- **仅相关**　[glxStructureCoedit.spec.ts](../../tests/e2e/glxStructureCoedit.spec.ts) 检查手改结局与工具续改分别撤销，[glxStructureStory.spec.ts](../../tests/e2e/glxStructureStory.spec.ts) 检查冷开后五条分支，[glxStage3Blue.spec.ts](../../tests/e2e/glxStage3Blue.spec.ts) 检查《深蓝之下》桌面改稿与交付，[2fBenchmark3External22Pages.test.ts](../../tests/integration/stage2/2fBenchmark3External22Pages.test.ts) 检查独立二十二页作品重组，[glxStage3External.spec.ts](../../tests/e2e/glxStage3External.spec.ts) 检查内置脚本稿的桌面改字、调序和重开。
- **无直接等价**　旧作品的逐镜头结果、特定交互、原验收录像或外部工具执行记录没有等价复现。

<details>
<summary>退役路径（6 份测试）</summary>

```text
tests/e2e/glxLiveDelivery.spec.ts
tests/e2e/glxLiveHarbor.spec.ts
tests/e2e/glxLivePortFinish.spec.ts
tests/e2e/glxLiveRain.spec.ts
tests/e2e/glxMixedFinalLoop20261020.spec.ts
tests/e2e/rainMcpAcceptance20261102.spec.ts
```

</details>

### G3 案例读取、生成投影和预设

旧案例、生成候选和只读投影依赖组件库、旧选区描述或专用预设。

- **仅相关**　[g20ControlledBuild.test.ts](../../tests/integration/g20ControlledBuild.test.ts) 检查候选文件的授权读取，[workflowCheckRepair20261110.test.ts](../../tests/integration/workflowCheckRepair20261110.test.ts) 检查工作流发现问题后的修正与回传，[limitedCreationObservation20261110.test.ts](../../tests/unit/limitedCreationObservation20261110.test.ts) 检查已有记录的计量。
- **无直接等价**　旧案例素材清单、作者预设、静态目标解析和组件候选枚举未复刻。

<details>
<summary>退役路径（9 份测试）</summary>

```text
tests/integration/coursewareCaseAssetReader.test.ts
tests/unit/exampleGenerationBoundary.test.ts
tests/unit/g20UnlimitedComponentCandidates.test.ts
tests/unit/generationBehaviorResources.test.ts
tests/unit/generationReadOnlyProjection20261110.test.tsx
tests/unit/generationSemanticChanges.test.ts
tests/unit/generationStaticTargetResolution.test.ts
tests/unit/r18CommonTaskDefinitions.test.ts
tests/unit/softwareAuthoringPresets20261013.test.ts
```

</details>
