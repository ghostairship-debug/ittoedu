[返回研究总览](README.md) · [果铃原有画布证据](E02-canvas.md) · [自由拖动与坐标](E19-geometry.md) · [三维对象](E11-3d.md)

# E13　运行中的游戏与 Canvas，怎样从点中走到下次仍能改

**建议把工程修改落在决定下一次画面的地方。** 拖动运行中的一只萤火虫，最有用的结果是它马上跟手，放开后仍沿原来的曲线飞，命中区域一起移动。下次进这一关，只有这只的路线挪了位置。要做到这一步，软件得知道这一帧画的是谁、它由哪条记录产生、下一帧谁会重写位置。三件事可能分别由渲染器、关卡数据、运动程序回答。

默认 HTML 路线先做两件事。保留标题、正文、控件和可单独摆放的图形作为可编辑对象，让 Canvas 承担确有价值的绘制。需要进入画面内部时，优先读取现成场景、数据和程序参数。**不建议从全量录帧、统一游戏场景格式或给每个图元加登记要求起步。** 纯录帧无法提供下次生成实例时的修改入口。

以下事实来自 2026-12-14 查阅的源码、官方文档和仓库留存用例。没有运行被调研的编辑器与游戏，未重跑果铃或创作新作品。第 1 至 3 节区分已实现的机制与由此作出的判断。第 4 至 6 节是供讨论的推演，未在果铃验证。

## 1　果铃已经具备哪一段

| 仓库中的实际路径 | 可以继承的能力 | 不能从中推出的能力 |
|---|---|---|
| [组件作者地址](../../../src/shared/contracts/component-platform/runtime.ts#L145-L196)、[沙箱命中](../../../src/player/components/runtime/SandboxComponentRuntime.ts#L619-L669)、[松手提交](../../../src/renderer/ui/workspaces/useComponentAuthorInteraction.tsx#L330-L344) | 挂载代次、局部几何与稳定作者字段可以分开。按下时确认对象，预览回调不用入档，松手检查当前对象并只提交一次。 | 这条字段接口的种类限于文字和图片。Canvas 分支要求顶层元素的 `data-cw-author-key` 与已登记区域的键相符。同一画布上的几十只萤火虫不会因此有几十个身份。 |
| 仓库保留的 M15 路径从 [播放宿主](../../../src/player/surfaces/publishedDynamicHosts.ts#L501-L514) 到 [Slide 暂停与收集](../../../src/player/surfaces/slide/SlidePublishedAdapter.ts#L1378-L1427)、[Phaser 场景暂停和恢复](../../../src/player/surfaces/runtime/publishedCanvasRuntimeMount.ts#L578-L594)、[RuntimeHost](../../../src/player/RuntimeHost.ts#L408-L449) | 保留正在看的现场。宿主已有条件发现自己托管的引擎对象，无须为每段文字让模型写登记代码。 | 该路径只证明仓库有相应实现。不能当成当前 [组件播放器](../../../src/player/componentPlatform/ModelPlayer.ts) 对所有导入网页均已接通的验收。 |
| [文字包装](../../../src/player/lightEdit/phaserTextOverrides.ts#L52-L116)、[自动目标](../../../src/player/RuntimeAuthoringTargetRegistry.ts#L487-L531)、[覆盖键](../../../src/shared/contracts/runtime/lightEdit.ts#L41-L44) | 读取 Text 的原文和显示值，筛去疑似实时计算的文字，静态图按可解析的资源键提供替换入口。 | 同一 Runtime 内 `region` 均为 `phaser`。两块同写“开始”的牌子可有不同临时目标，却命中同一条原文加区域替换规则。同一纹理也可能被许多精灵共用。 |

[现有识别用例](../../../tests/integration/g20M15AutoRecognition.test.ts#L15-L58)用 FakeText、图片替身和 DOM 构造了正反例。[实时文字判断](../../../src/player/lightEdit/domTextOverrides.ts#L14-L29)采用字符和改写频次启发式，纯数字的静态年份也可能被排除。它适合发现候选，不能裁定某个对象永远不可编辑。[DOM 观察器](../../../src/renderer/authoring/generation/runtimeDomControlObservation.ts#L206)也明确把画布交互和私有运行状态列为没有观察到的内容。

**对下一代的判断。** 保留手势、正式历史和作者地址的分工。文本替换按原有真实范围表述为“改这些相同文案”。要支持“只改这一个”，先找关卡记录或创建这个实例的局部入口，别把临时目标编号写进原文规则。也别把游戏角色伪装成图片来获取拖动能力。

## 2　真实编辑器如何区分现场和工程

### Godot 与 Unreal Engine 有三种可以借用的动作

[Godot 中文调试说明](https://docs.godotengine.org/zh-cn/4.5/tutorials/scripting/debug/overview_of_debugging_tools.html)和[嵌入游戏指南](https://docs.godotengine.org/en/stable/tutorials/editor/game_embedding.html)分别说明远程场景树及交互模式。暂停后仍可渲染和处理输入。切换到 2D 或 3D 选择模式才隔开游戏输入，重叠处能列出候选。直接在远程检查器改值，停局后不会自动保留。若编辑本地场景并同步，可以让同一项工程修改出现在运行中。

Godot 4.5 稳定版的代码揭示了差别。

1. **改这次运行。** [二维拾取](https://github.com/godotengine/godot/blob/4.5-stable/scene/debugger/scene_debugger.cpp#L2348-L2390)考虑父变换、CanvasLayer 和相机，在局部坐标询问节点是否命中。[三维拾取](https://github.com/godotengine/godot/blob/4.5-stable/scene/debugger/scene_debugger.cpp#L2518-L2595)用相机射线检查物理对象和几何网格。编辑器[发出远程属性消息](https://github.com/godotengine/godot/blob/4.5-stable/editor/debugger/script_editor_debugger.cpp#L258-L273)，[`_set_object_property`](https://github.com/godotengine/godot/blob/4.5-stable/scene/debugger/scene_debugger.cpp#L644-L666)按 ObjectID 找当前对象并写属性，字段也可单独写。这里没有场景文件写入。
2. **改工程，同步现场。** [`LiveEditor::_node_set_func`](https://github.com/godotengine/godot/blob/4.5-stable/scene/debugger/scene_debugger.cpp#L1009-L1070)按场景、节点路径和范围选择运行副本，甚至专门处理嵌套场景根变换。改共用定义可能影响多个实例，写一个远程对象与改共享场景并非互逆。
3. **把现场另存为新的内容。** [`save_node` 消息](https://github.com/godotengine/godot/blob/4.5-stable/editor/debugger/script_editor_debugger.cpp#L167-L170)另走 [`_save_node`](https://github.com/godotengine/godot/blob/4.5-stable/scene/debugger/scene_debugger.cpp#L561-L594)，复制节点，整理子节点所有者，打包 PackedScene 并保存。适合取出一个可序列化的布景继续创作。不能据此声称恢复了生成它的循环、外界依赖或整场游戏的历史。

另一种成熟取舍来自 [Unreal Engine 的编辑器内测试](https://dev.epicgames.com/documentation/unreal-engine/ineditor-testing-play-and-simulate-in-unreal-engine)。运行使用关卡副本，可以显式把模拟结果带回编辑器。[4.27 的 Keep Simulation Changes 操作说明](https://dev.epicgames.com/documentation/unreal-engine/keep-simulation-changes?application_version=4.27)举例可保留物理模拟结束后物体的摆放，也明示这条操作针对运行前已放置的 Actor。该版本运行时临时生成的 Actor 无对应项。此限制仅按 4.27 文档引用。

**借鉴。** 用户正常编辑已定位的对象，直接落到本实例的工程属性，无须先改远程值再手抄一次。单局调试单独标明。想保留一堆积木落地后的造型时，提供“把现在的位置设为初始摆放”，只带回所选变换。运行刚产生的对象若能完整抽取，可另存独立副本，原生成器是否仍生成原对象必须说清。

### Phaser Editor 证明了可视化作者数据与普通代码可以分工

[第 5 版官方介绍](https://phaser.io/oss/docs/phaser-editor/scene-editor/intro)说明编辑器用 Phaser 和浏览器绘制场景，将场景文件编译成可读的 Phaser 代码。[第 4 版编译说明](https://docs.phaser.io/phaser-editor/v4/scene-editor/scene-compiler)解释了如何在生成文件中保留手写区。下面区分可见的样例产物和早期公开实现。

- 对读官方第 4 版同一示例的 [Level.scene](https://github.com/phaserjs/editor-starter-template-basic-typescript/blob/388534daa9f580b5a9a8fe7896ee0db4329e0562/src/scenes/Level.scene#L12-L56) 和 [Level.ts](https://github.com/phaserjs/editor-starter-template-basic-typescript/blob/388534daa9f580b5a9a8fe7896ee0db4329e0562/src/scenes/Level.ts#L16-L50)。名为 dino 的图片在场景里有 UUID、坐标、纹理和行为节点。生成的 `editorCreate()` 直接调用 `this.add.image(640, 302, "dino")`，随后挂接行为。这次创建没有把该 UUID 传给图片。即使能访问运行对象，单凭纹理和坐标也不能唯一反推场景记录。
- 可审阅的第 3 版 [`SceneEditor.doSave`](https://github.com/PhaserEditor2D/PhaserEditor2D-v3/blob/88ed4d11ae15a10fea60be67d245d3a6059cf60e/source/editor/plugins/phasereditor2d.scene/src/ui/editor/SceneEditor.ts#L138-L165)先请求编译，再用 [`SceneWriter.toJSON`](https://github.com/PhaserEditor2D/PhaserEditor2D-v3/blob/88ed4d11ae15a10fea60be67d245d3a6059cf60e/source/editor/plugins/phasereditor2d.scene/src/core/json/SceneWriter.ts#L10-L93)写出场景。[`SceneCompiler.compile`](https://github.com/PhaserEditor2D/PhaserEditor2D-v3/blob/88ed4d11ae15a10fea60be67d245d3a6059cf60e/source/editor/plugins/phasereditor2d.scene/src/core/code/SceneCompiler.ts#L31-L88)从场景构建代码单元，选 JS 或 TS 生成器，读取已有输出，交给生成器合成。[基础生成器](https://github.com/PhaserEditor2D/PhaserEditor2D-v3/blob/88ed4d11ae15a10fea60be67d245d3a6059cf60e/source/editor/plugins/phasereditor2d.ide/src/core/code/BaseCodeGenerator.ts#L60-L90)按界标截取原文。[输出正被用户编辑时](https://github.com/PhaserEditor2D/PhaserEditor2D-v3/blob/88ed4d11ae15a10fea60be67d245d3a6059cf60e/source/editor/plugins/phasereditor2d.scene/src/ui/editor/SceneEditor.ts#L208-L229)会跳过编译。第 4 版[排错指南](https://docs.phaser.io/phaser-editor/v4/scene-editor/troubleshooting)亦说明更新预制体可能令已生成的引用场景过期。这些材料能解释单向生成、依赖更新和手写区域的代价，不把第 3 版源码指认为第 5 版内部实现。
- [第 5 版实例属性](https://docs.phaser.io/phaser-editor/scene-editor/prefabs/prefab-set-properties)支持对单个属性解除继承，例如只给一只角色另换纹理。恢复继承则取回共享值。可借用“仅当前对象、恢复跟随、修改全部”的语义。第一次局部调整可由软件自动建立该项差异，用户无须逐项解锁。

**借鉴。** 有 `.scene` 就优先改相应记录，再用项目自己的生成方式更新产物。若软件参与生成，在编辑构建中建立“记录 → 这一次创建”的临时关联，预制体还要带所在实例。对外来编译产物只在有可靠对应时采用这条路径。仅有手写 TS 的项目仍可改它自己的对象字面量、配置与工厂。无需先造一份平行场景工程。

### PixiJS Devtools 真能选中并改属性，有明确前提

[官方接入说明](https://pixijs.io/devtools/docs/guide/installation/)面向 PixiJS v7/v8。首选提供 app 或 stage 与 renderer，也可从已有全局引用接入。[后端](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/pixi.ts#L99-L139)找不到 stage 时会尝试上一次渲染的对象。[树读取](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/scene/tree/tree.ts#L46-L72)在缺 stage 或上次渲染对象不相符时可返回空。页面有 Canvas 不足以保证得到场景根。

- [`_hitTest`](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/scene/overlay/overlay.ts#L215-L252)先遍历场景，保存交互设置，临时让未锁对象参与检测，再把客户端坐标映射进引擎，调用 `rootBoundary.hitTest`，恢复设置并选中对象。这体现了编辑拾取可以覆盖平时不响应游戏输入的布景。它会访问整树并暂时改交互状态，照搬到大场景每次指针移动会有代价。[引擎的递归检测](https://github.com/pixijs/pixijs/blob/v8.9.2/src/events/EventBoundary.ts#L472-L631)还受子项可交互性、命中形状和遮罩等影响。
- [`_getId`](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/scene/tree/tree.ts#L243-L254)用 WeakMap、序号和随机部分关联当前对象。[属性分派](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/scene/tree/properties.ts#L14-L25)调用扩展的 [`setProperty`](https://github.com/pixijs/devtools/blob/8c8b69a97fdee587352af396ce0b546a1954f3b0/packages/backend/src/scene/tree/extensions/container/containerPropertyExtension.ts#L88-L98)，直接改选中的 Container。对象重建会得到新引用。反过来，若对象池把同一引用分给另一只角色，引用没变也会选错。

**借鉴。** 编辑时接管输入，借用引擎坐标和选中信息，按需拓展对非交互装饰的检测。先确认当前实例与创建记录，再决定如何保存。不要把调试器的对象 ID 充当作者身份，也不要在正式播放中持续改写所有精灵的交互状态。

## 3　画布里没有场景树时，哪些信息还能拿到

### 能控制绘制时，拾取有更便宜的起点

[Canvas 规范](https://html.spec.whatwg.org/multipage/canvas.html)定义位图和绘图上下文。[中文 `isPointInPath` 说明](https://developer.mozilla.org/zh-CN/docs/Web/API/CanvasRenderingContext2D/isPointInPath)要求已有当前路径或提供路径。它回答“这点在该路径内吗”，不会从混合完成的像素中枚举对象。

有保留对象的 Canvas 工具提供了正例。Konva 9.3.18 的 [`Shape.drawHit`](https://github.com/konvajs/konva/blob/9.3.18/src/Shape.ts#L669-L710)可调用独立命中画法。[层内检测](https://github.com/konvajs/konva/blob/9.3.18/src/Layer.ts#L322-L386)读取命中画布并把颜色映射回 Shape，抗锯齿边缘会试邻点。[`drawHitFromCache`](https://github.com/konvajs/konva/blob/9.3.18/src/Shape.ts#L724-L754)可按缓存透明度生成命中图。[自定义命中区域](https://konvajs.org/docs/events/Custom_Hit_Region.html)也允许把细线的交互范围画宽。这里能用颜色找对象，是因为绘制时已经知道对象。

**取舍。** 优先调用现成引擎的可见性、局部路径和命中方法。在果铃参与绘制、前景形状复杂且已有对象键时，才考虑按需绘一张标识图，复用同一相机、裁切与遮挡。它增加绘制、内存和可能的 GPU 读回成本，只能直接返回被编码的最上层候选。半透明光晕、软阴影、模糊与交叠对象仍需提供后层选择。游戏把一个按钮的可点击范围放大，不应让它的透明角永久挡住后面的布景。

### 只能观察绘制时，三种工具各自保住了什么

| 一手证据 | 真正留下的东西 | 对局部编辑的价值和代价 |
|---|---|---|
| [WebKit Canvas Debugging](https://webkit.org/blog/8452/canvas-debugging/)，[`recordAction`](https://github.com/WebKit/WebKit/blob/c80760698891692b860b23d9a7bf4a5188e52735/Source/WebCore/inspector/InspectorCanvas.cpp#L442-L494)、[调用栈](https://github.com/WebKit/WebKit/blob/c80760698891692b860b23d9a7bf4a5188e52735/Source/WebCore/inspector/InspectorCanvas.cpp#L1144-L1158)、[动作快照](https://github.com/WebKit/WebKit/blob/c80760698891692b860b23d9a7bf4a5188e52735/Source/WebCore/inspector/InspectorCanvas.cpp#L854-L872) | 可按动作看绘图调用、参数、栈及阶段画面。[前端 `RecordingAction.process`](https://github.com/WebKit/WebKit/blob/c80760698891692b860b23d9a7bf4a5188e52735/Source/WebInspectorUI/UserInterface/Models/RecordingAction.js#L339-L392)处理 2D 时重施动作并比较绘制结果。对应版本对 WebGL、WebGL2、WebGPU 的这段逻辑比较快照后返回。 | 单帧可帮助查出是哪段绘制盖住了字，候选可指向源调用。拿到的栈可能只到公共渲染函数。快照与绘图命令均没有自动提供关卡数据。WebKit 实现只作机制参考，不能直接当作 Electron 可用接口。 |
| [rrweb 中文配置](https://rrweb.com/docs/zh/recipes/canvas)，[`CanvasManager`](https://github.com/rrweb-io/rrweb/blob/ec5822dada059cef9826c0665e2d0bb46d30de59/packages/rrweb/src/record/observers/canvas/canvas-manager.ts#L74-L156)、[2D 方法和赋值捕获](https://github.com/rrweb-io/rrweb/blob/ec5822dada059cef9826c0665e2d0bb46d30de59/packages/rrweb/src/record/observers/canvas/2d.ts#L12-L78)、[回放分流](https://github.com/rrweb-io/rrweb/blob/ec5822dada059cef9826c0665e2d0bb46d30de59/packages/rrweb/src/replay/canvas/index.ts#L11-L59) | 默认不开启 Canvas 录制。启用后可记录调用及赋值，数值采样则走位图路径，回放可表现为清空后贴图。 | 可定位“点完后哪一帧错了”。采样可能漏掉短态，命令序列也未包含程序闭包和完整物理状态。[WebGL 采样分支](https://github.com/rrweb-io/rrweb/blob/ec5822dada059cef9826c0665e2d0bb46d30de59/packages/rrweb/src/record/observers/canvas/canvas-manager.ts#L187-L218)还记载了为抓取缓冲而清屏可能影响背景的具体条件。不要把全程采集当作透明的常驻能力。 |
| Spector.js 的 [`captureNextFrame`](https://github.com/BabylonJS/Spector.js/blob/0e8d1fc6d127ed03c1dcc457858682e7de5115d7/src/spector.ts#L408-L436)、[按程序 ID 重建](https://github.com/BabylonJS/Spector.js/blob/0e8d1fc6d127ed03c1dcc457858682e7de5115d7/src/spector.ts#L201-L232)、[`ProgramRecompilerHelper`](https://github.com/BabylonJS/Spector.js/blob/0e8d1fc6d127ed03c1dcc457858682e7de5115d7/src/backend/utils/programRecompilerHelper.ts#L6-L36) | 可查看 WebGL 帧并对支持的程序试改着色器。帮助类检查 `__SPECTOR_rebuildProgram`，没有钩子就返回。[项目说明](https://github.com/BabylonJS/Spector.js/blob/0e8d1fc6d127ed03c1dcc457858682e7de5115d7/documentation/extension.md#shader-editor)解释了重编后恢复绑定的困难。 | [Babylon.js 8.20 的 Effect](https://github.com/BabylonJS/Babylon.js/blob/8.20.0/packages/dev/core/src/Materials/effect.ts#L397-L403)实际挂接回调，[`_rebuildProgram`](https://github.com/BabylonJS/Babylon.js/blob/8.20.0/packages/dev/core/src/Materials/effect.ts#L737-L759)保存运行期源码覆盖，重新准备效果并通知材质更新。这是引擎合作的现场预览。写回源文件、保留预处理关系、只改一只角色的材质仍需其他步骤。 |

**一个足以排除“从帧通用反解”的反例。** 同样两个光点，可以由两条独立记录、一个点镜像生成，或直接来自同一张透明图。如果前两种实现最后都把两个坐标交给同一个绘制循环，就连绘图调用和末端栈也可能相同。只改右边一点，在前者是改记录，在后者会打破对称关系。[WebGL 实例化绘制](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/drawElementsInstanced)甚至能一次画出许多实例。倒过来，一个角色可能分成身体、阴影、光晕多次绘制。只靠一帧或命令编号无法唯一确定该改哪一处。增加实际作者源、生成关系或明确的局部选择后，许多具体情形仍能解决。

## 4　推演一次完整的现场编辑

假设一关有三只共用纹理的萤火虫。每只来自一条有关卡内唯一键的记录，绕各自的中心飞行。点中会显示文字。用户想把 B 的路线往右下移，其他两只和飞行节奏不动。

1. **只接管编辑手势。** 在运行视图用明确的编辑动作点 B，不触发游戏中的点击行为。若引擎能暂停模拟，就保留当前相机、动画相位、对象和画面，继续绘制预览。若只能取得某帧的图像，就明确显示为参考帧。浏览器计时器、Worker、网络更新可能未停，不能把截屏冒充可继续的游戏现场。
2. **按这一帧命中。** 先看真实前景控件、宿主变换与画布可见区，再进入画布内部。按引擎的逻辑视口处理 CSS 缩放、像素比、留边、相机和父变换，已由引擎换算的比例不再重复乘。优先选可见主体，提供重叠候选。Phaser 3.90 的 [`inputCandidate`](https://github.com/phaserjs/phaser/blob/v3.90.0/src/input/InputManager.js#L838-L863)会排除没启用游戏输入的对象，[`hitTest`](https://github.com/phaserjs/phaser/blob/v3.90.0/src/input/InputManager.js#L888-L944)还考虑相机、滚动因子与父容器。编辑拾取须补上可见但不接收游戏输入的布景。
3. **把“这只”带到工程里。** 本次抓到的是某场景某次挂载的对象引用。持久目标是该关记录 B 的轨道中心。引擎或软件在创建处有记录键时，保留短期关联即可。若是普通数据循环，软件可在可编辑的开发构建中把创建调用结果与当次迭代记录关联，维护在内存里。一个模板调用位置只能证明同源。数组下标、创建次序和当前画面相似度无法单独保证重排后仍是 B。对象池复用时，还需检查它当前承载的记录是否仍相同。
4. **按原抓点拖动。** 令 `M` 为轨道中心所在父空间到屏幕的可逆二维变换，拖动时场景固定。父空间位移为 `Δ = M⁻¹(当前指针) − M⁻¹(按下指针)`。例如总放大两倍时，屏幕右移 60、下移 24，对应本地右移 30、下移 12。原位置 `p(t) = 中心 + 飞行偏移(t)`，预览和提交都以 `中心 + Δ` 计算，直接保留抓点。把当前画面位置写成新中心会重复累加飞行偏移。若允许拖动时平移视口，则分别用各时刻的逆变换计算两端。三维中同一屏幕点对应一条射线，默认以穿过抓点的视平面承接，自由改变深度另用轴柄或明确的吸附表面。
5. **只落一次。** 唯一可写且只属于 B 的中心坐标直接改记录。若中心来自共用路径而该关有独立实例层，就只存 B 相对基准的位移，让运行计算、指针命中和需要随动的碰撞形状共同使用。预览移除与正式变化衔接，不能两次叠加。若释放前 B 已销毁并被重用，撤去临时效果，仍可对已确认且未变的 B 记录完成工程编辑并说明下次生成生效，绝不套到新对象。
6. **让人与 AI 接着改。** 放开后恢复局部运动。AI 再把三只的轨道改成椭圆，软件保留 B 的中心或实例位移。若重写把 B 拆成两只，保留原改动与冲突预览，只处理这处去向。撤销 AI 改动应先恢复圆形，B 仍在新位置，再撤销拖动才归位。工程历史不会回滚已经发生的游戏得分。
7. **交付相同的计算。** GLX 持有工程实际使用的源码、场景、数据、资源依赖及必要的实例差异。运行引用、相机快照、命中图、录帧、临时关联可重建，不进作者历史。重开或导出从同一输入生成，运行只带执行差异所需的逻辑。脱离果铃单独交付源码时，若某项依赖宿主补丁，须把应用逻辑一并生成进可运行的交付副本，或明确该格式只保留原工程。保存不能依赖调试扩展。

**若只有这次运行能认出 B。** 仍允许对当前对象拖动和预览。能由软件在其创建处补上随数据移动的局部身份，就把补身份和修改合在一次操作中。若数据完全不可区分，又会随机重排，把本次人工修改保留为[待重新关联的意图](02-project.md)，包含原抓取时的参照、位移、作用范围和未生效原因。提供“改固定展示位”“调整整组”“取为独立副本”等实际可行的方向。未重新关联前，明确它在新一局或导出中未生效。

**当运动由物理系统决定。** 自由移动一个独立角色，应移动真正的实体及其交互范围。选中角色下面的装饰光晕，才只移动表现。Phaser Arcade 的 [`postUpdate`](https://github.com/phaserjs/phaser/blob/v3.90.0/src/physics/arcade/Body.js#L1236-L1278)会把物理位移同步到对象，[`reset`](https://github.com/phaserjs/phaser/blob/v3.90.0/src/physics/arcade/Body.js#L1576-L1595)首先调用 `stop()`。两者都说明直接改精灵位置或通用重置会产生错误语义。已知玩法的适配需区分移动出生位置、保速移动本局实体和把落定姿态设为初始状态。若碰撞约束会使物体下一帧被顶开，编辑中仍可移到指定位置，恢复模拟时明确显示实际结果。不能通过冻结物理伪造一致。

## 5　找不到唯一来源时，实际还可以改什么

以下是按真实信息选择的操作，不要求外部工程通过统一准入检查。各项能力按属性独立成立。

| 在现场能拿到什么 | 用户可以直接做什么 | 软件怎样保存，哪些效果不能许诺 |
|---|---|---|
| 确知 B 的生成记录，定位不到旧源码中的坐标常量 | 拖 B、换 B 的局部纹理、继续改飞行幅度 | 在可接入的创建或更新处消费 B 的局部参数。只存有差异的属性。不能让每帧的运动方程覆盖拖动结果，也不复制整套预制体。 |
| 能识别一组萤火虫的发射器，单粒子随机产生、持续回收 | 拖发射器，改范围、密度、颜色。若引擎支持，单颗可以做本局试调 | 保存生成规则。想留下某颗时，可把可提取的外观和参数生成为独立对象。若原发射器仍会继续生成同类，标明新增副本，不能假称替换。 |
| 纯 Canvas 里一块装饰由独立函数绘制，有唯一调用及局部坐标，原程序可修改 | 用指针指定图形，软件沿调用定位，在真实预览中拖动 | 优先改调用位置或传入的变换。仅当绘制自包含时，可由软件在调用边界局部组合变换。若函数先重设变换、跨调用共享路径或还在别处判断点击，简单包一层会失效。需同步改对应坐标计算或拆出这段绘制后再承诺独立编辑。 |
| 只定位到共享 Shader 或图集 | 改共同颜色或换共同资源，先展示受影响的范围。已有每实例参数时可只改选中项 | 优先写项目已有参数。需要独立材质时，只分离这项绑定，保留其他共享资源。只有一段已编译着色器且无法接入原材料构建时，仅可试调支持的运行程序。 |
| 仅可见一整块外部画面，无法获得局部对象与控制程序 | 保真运行原件，整体拖动、裁切、缩放。在上面加真正可编辑的标题、指示线或按钮。可把某帧某区作为定位材料交给 AI | 保存容器和新增内容。若能合法获得画面且用户要静态素材，可显式截取独立图层。它不会移走原角色或接管碰撞。只有画面时，无法承诺只移动内部某个活对象。 |

例如“原生标题下的流动星空”默认将标题、可点星座和大面积粒子分开。可点星座来自已有点位数据或 SVG，星空用程序绘制，密度、色带和风向沿用现有参数。用户原位改标题、直接拖某个星座、改变整片星云的风向，各自有真实的修改位置。若某效果必须跨层遮挡或合成，可由同一渲染器使用这些独立输入，避免为便于编辑牺牲视觉。软件按当前选择提供相应参数与真实画面，模型只需表达“右边星云绕开标题”，无需猜测工具名、手填坐标映射表或把每个粒子改成 DOM 节点。

## 6　什么值得先做，什么结果足以否定方案

1. **当前 HTML 优先。** 先沿用果铃的画布操作和作者事务，支持 Canvas 整体与相邻 HTML、SVG 对象分别编辑。遇到程序特效，先找实际驱动颜色、位置、运动的少量输入。常见作品收益主要来自保留这些独立输入和现成绘制能力。
2. **需要进入引擎内部时，选一个能暴露困难的对象。** 若路线获准，优先选有源码、从关卡数据创建的 Phaser 或 PixiJS 对象。利用已有创建处与引擎拾取，打通单个实例的真实位置、行为和重生。尚无证据支持对所有压缩包、任意闭包自动找出唯一生成关系。Godot 可留待真实专业工程需求，复用其场景与调试机制。
3. **只在定位仍不足时调用帧工具。** 按需看一帧、一个调用栈或几步交互。能定位到项目的驱动参数便停止。没有证据支持长期录制所有命令、分发通用反编译器或复制整棵运行对象树。

**最低成本的反证**可以复用上面的三只萤火虫，不需一批新作品。选中有运动的 B，在有缩放的父级内拖动。放手后点新旧两处，确认只有新位置响应。重排数据并让 AI 修改飞行曲线后，重生时仍只有 B 保留位移。再看一次撤销和脱离编辑器的重开或导出。只动选框、下一帧跳回、点旧位置仍命中、同类一起移动、冷开叠加两次，任一出现都说明这一条写入方式不成立。若只有录帧可用，就只验证能否指到正确绘制段，不能把回放相似度算作通过编辑验证。
