[返回研究总览](README.md) · [果铃画布实证](E02-canvas.md) · [模型与软件的交接](E04-authoring.md)

# E12　如果工程只写作品之间的组合关系

**最值得采用的是把“这一处怎么用”从“原件是什么”中分出来。** 同一个会动的杯子出现在网页、演示和短片里，网页上移杯子，演示里换标签，短片只取其中四秒。三处可以各自改动，原动画继续演进。最值得反对的是把所有编辑都放在最后一层做。网页上显示的价格、计算折扣用的价格和结账用的价格一旦来自不同地方，画面再准确也是错的。

本篇提出一条可以独立替换现有组件体系的 **E 路线**，先按其最有利的条件推演，再判断哪些部分值得采用。第 1、2 节是方案，3、4 节是本地与外部证据，5 至 7 节是取舍和验证建议。只读源码、既有记录、论文与官方资料，未运行新作品、第三方软件或测试。涉及 Blender 的中文手册只使用公开索引可见的原文，关键行为以对应源码为据。各项目按链接所列版本分析，Blender 的 OTIO 部分单列开发分支。

## 1　最强的 E 路线怎样改变创作

假设从零设计，**作者工程的基本单位是一次使用，以及这次使用和其他内容的关系**。原始 HTML、React 工程、工作簿、三维资产和剪辑各自保留原表示。组合工程可以直接引用它们的一部分。按这种设想，连一次视觉改字也记成“此处采用这个标题”，源文件由作者另行修改。一个只用一次的局部图形无需先变成带定义、接口与挂载代码的专用组件。工程导出时才把这些关系编译到目标环境。创作时的预览和发布消费同一个计算结果。

它与纯源码回写的差别，在于作者可以先改使用处，无需反推原程序。它与按粒度选择原生组件或代码块的差别，在于**所有视觉修改，包括原生标题和外来程序，都只写进组合工程**。执行时允许很早就把参数送进生成器，也可以在布局后合成。只要全部消费者都接收更新后的输入，这条路线甚至可以处理数据联动。真正的难题在于任意外来程序是否提供了这样的输入位置。

### 一次完整操作推演

AI 写了一个普通 React 商品列表和 SVG 标注。用户选中青瓷杯，要求“只把这只杯子的折扣标出来，线别挡住杯口”。模型只需决定文案、强调哪个部位、想要怎样的视觉关系。软件根据当前选中项、真实轮廓或作者点出的杯口位置、已有标注路径、可用空白计算标签和引线，直接采用可改的 SVG 路径与文字。局部避让可以先枚举轮廓四周的几个可放位置，排除遮住杯口与已选正文的候选，再按引线长度及与作者示意的距离选择。位置已由人指定时，软件只调整连线。没有可靠轮廓时使用作者指定的点，不假装理解了照片中的杯口。

这项专业能力由“已选对象加标注、引线、避让目标”的具体任务触发。用户直接拉出一条引线，或模型交来可识别的目标与标注关系，都是可信输入。任意两条邻近的 SVG 路径不足以推断这个关系。标注程序、字体测量、局部坐标和资源路径由软件补齐，模型无需写避让器、对象编号或调用专用工具。**增益来自求出了位置、轮廓连接和后续联动，审美判断仍属于作者。** 普通文字能否稳定触发这项能力、结果是否优于裸写，尚待验证。

| 用户继续做什么 | 严格 E 路线保存什么 | 必须在画面和行为上兑现什么 |
|---|---|---|
| 把 Flex 里的杯子卡片向右拖 40、向上拖 12 个父空间像素 | 此处卡片相对排版结果的平移。保留原占位及读序 | 兄弟不补位，线端跟着杯口，点击落在新位置。普通拖动不会改数组排序 |
| 窗口缩窄后 AI 又把 Flex 改成 Grid | 保留同一数据项和同一使用处的偏移，重新测量新布局 | 卡片从新格子的自然位置继续偏移。作者显式固定到纸面时才换参考系。窄屏会否遮住别项需看实际画面，不能擅改为排序或自动归位 |
| 只把此处标签改成“本周限定”，然后按销量重排列表 | 商品稳定键、列表的这次使用和标签角色共同限定此修改 | 重排、卸载、重挂后仍是原杯子。另一个列表里的同款杯子不变。文案重排后重新算引线 |
| 用户把这段卡片组合复制到讲演，讲演中单独隐藏标签 | 讲演有独立的使用身份，内部关系改指副本，隐藏只作用于该处 | 复制默认携带所需原件与资源。只有显式链接的外部来源才参与以后刷新，取消隐藏能恢复当前标签 |
| 取讲演中四秒做短片 | 片段引用、采用的来源版本、源区间与在成片里的位置 | 片内重新取帧可恢复同一画面。原件更新造成时长不足时，标清受影响的片段与缺帧，保留上次可用版本 |

**为什么值得认真考虑整套替换。** 同一个资产可以有多处互不干扰的使用。AI 重写底稿时无需把每处人工微调拼回代码。取消某个应用点的改动，立刻露出新的来源结果。手工处理的细节也可跨渲染器移交，例如将杯口这个锚点从三维投影交给 HTML 标签。对大量复用、外部只读原件、编辑与渲染分工明确的场景，这比在每份源文件内复制一组条件分支更有吸引力。

## 2　这套方案怎样落到实际计算

### 位置跟随什么

在可逆的二维仿射场景，采用列向量。令 `P` 为父空间到屏幕的矩阵，包含滚动、嵌套变换和编辑缩放。令 `B(w,t)` 为原件在宽度 `w`、时刻 `t` 的自然布局及自身动画，令 `T(d)` 为用户增加的父空间平移。显示点由 `P · T(d) · B(w,t) · p` 得到。若父变换在手势中固定，拖动增量为 `P⁻¹(松手点) − P⁻¹(按下点)`。父空间缩放为 2 倍时，屏幕右移 80 对应局部右移 40。已经移动过的对象在原偏移上累加。

拖动期间可固定编辑时刻，松手恢复动画。若容器正在自动滚动，用每一帧实际的父变换将指针换回父空间，扣除起初抓住的局部点在当前布局中的位置，防止卡片漂移。旋转、非等比缩放和改变变换中心要按顺序相乘，不能把所有角度、缩放量逐项相加。多选时先在共同画布空间确定同一操作，再分别换回各自父空间，只处理选区中的最外层目标。组、吸附与读序沿用既有操作含义。

**实现难点在合成的位置。** 能独立变换的常规卡片可以让布局继续占位，外层承载作者偏移，内层保留原动画。若原 CSS 已有变换、父级裁切、固定定位后代或依赖直接子选择器，机械包一层会改变结果。[CSS Transforms 1](https://www.w3.org/TR/css-transforms/) 规定了变换对层叠上下文、包含块与行内盒的影响，[第二级草案](https://www.w3.org/TR/css-transforms-2/)还规定独立平移、旋转、缩放与原变换的次序。单写一个新的 `transform` 可能覆盖动画。

默认可编辑路径应由软件在真实布局实现中分开占位、运动与裁切。普通卡片越过容器边界时，如被祖先截断，受控实现可保留测量占位，将同一个交互主体置于允许跨界的共同容器，并换算坐标。此时必须连同继承样式、焦点、事件、滚动、响应式尺寸和读序解决。不得用截图或两个同时响应输入的副本冒充成功。对依赖原 DOM 祖先的外来应用，如果无法保真移动该子树，可先整体移动运行单元，针对这一段改造其布局入口后再开放内部独立拖动。这个边界不能用来缩小默认创作的可拖对象集合。

### 一次修改如何经过引擎

| 时刻 | 软件应掌握的事实 | 此时不能当作作者数据的东西 |
|---|---|---|
| 拾取 | 当前场景、使用处、域内对象或实体、属性、空间和时刻。重复列表还需真实稳定的项身份 | DOM 节点指针、React 本次渲染次序、GPU 绘制序号、屏幕矩形 |
| 改动 | 修改使用处、共享来源、底层数据或某个时间点中的哪一项。视觉手势默认只改此处 | 当前帧算出的最终值、模型猜测的对应关系、每次鼠标移动 |
| 确认 | 保留来源基准、目标与修改意图。一次手势在现有事务中形成一步历史，取消丢掉预览 | 第二份可独立写回的合成场景、整个运行堆、求解过程 |
| 更新原件 | 若对象仍唯一，按属性重新计算。上游换父级时先换算参照空间，身份或语义消失时保留旧结果和新候选供重新指认 | 已失效的旧路径、遇到重名时自动匹配的第一项 |
| 保存、冷开与发布 | 保存能重建结果的原件、必要依赖、资源、使用关系、确有需要的版本和局部差异。发布生成本件要用的运行代码 | 编辑器索引、所有引擎 SDK、截图作为唯一工程、依赖偶然在线的临时 URL |

同一个位置只保留当前有效的偏移。撤销走 History，重开不重放拖动事件。删除局部偏移表示恢复跟随来源，隐藏表示这次不显示，删除源对象可能影响每处引用，三者不可混为同一个空值。AI 收到的是当前可见值、相关来源片段和已保留的人改范围，软件把这些事实同样用于提交。若 AI 只调整布局，保留标签文案和偏移。若两人基于旧稿同时改这句文案，在该句上比较或保留候选。用户明确要求替换这句话时，应更新生效位置，避免新文案被旧覆盖永久遮住。

## 3　果铃已有哪些实证

**作者偏移已经跑通过一个有代表性的完整案例。** [历史 Electron 记录](../../../output/unified-canvas-20261118/RESULT.md)中，咖啡 r264 副本首次拖杯子，松手写入 r265，撤销、重做、滚动、保存后独立进程重开和断网网页均验证过。这个证据适用于该运行结构。它不能证明任意 React 列表、裁切祖先或三维投影已有同等能力。

| 实际消费者 | 已实现 | 对 E 路线的影响 |
|---|---|---|
| [手势与提交](../../../src/renderer/ui/workspaces/useComponentAuthorInteraction.tsx#L314-L345)、[局部增量](../../../src/renderer/componentPlatform/surfaces/slide/freeTransformGesture.ts#L139-L173)、[正式作者记录](../../../src/components/web/authoringRecords.ts#L14-L57) | 预览和最终提交分离，按已有绑定、作用域和字段写入 `authoring.set`。位置和内容可分开演进 | 沿用现有事务和作者记录，避免再引入与它同权的覆盖文件 |
| [作者几何](../../../src/core/components/authoring/componentAuthorEdits.ts#L33-L89)、[DOM 合成](../../../src/components/web/authoringDom.ts#L509-L555)、[测量限制](../../../src/components/web/authoringDom.ts#L620-L682) | 精确静态来源首次拖动可补身份。DOM 合成考虑变换中心，几何依赖有效二维测量。此处能力探测先试内容编辑，失败时几何也返回不可用 | 应拆开对位置和内容的判断。当前条件不能推广为所有对象的普遍限制，也不应宣称原有代码已能处理任意变换 |
| [源码协调](../../../src/main/workbench/contentApply/applyService.ts#L74-L113)、[重做路径](../../../src/main/workbench/contentApply/applyService.ts#L326-L373)、[编译播放器](../../../src/player/componentPlatform/compiledPlayer.ts#L178-L197) | 静态唯一绑定可协调源变化。旧源符合基准且新源改字或换图时，相应内容覆盖可能被清除。运行作用域无法凭 HTML 顺序反推，重做遇歧义保留原程序。播放侧重用记录并报告失配 | 覆盖存活、改动意图和原件更新是三个问题。仅有稳定身份仍不足以区分主动改写与无意覆盖 |
| [分镜工程与打包](../../../src/renderer/workbench/studio/storyboard.ts#L11-L91)、[播放与录制](../../../src/renderer/workbench/studio/storyboardMedia.ts#L138-L253)、[界面调用](../../../src/renderer/workbench/studio/StudioStoryboard.tsx#L231-L237) | 镜头独立于素材，源入出点用秒，`storyTimeline` 顺序累加，ZIP 保存故事与素材。预览及导出共用绘制，实时播放后由 MediaRecorder 录 WebM | 已有“原件和使用处”的时间版本。录制设为 30 fps 不能证明逐帧随机访问、多轨转场或精确剪辑交换 |

现有[架构合同](../ARCHITECTURE_CONTRACT.md)中的 DocumentSession、版本、历史及播放分工值得保留。[互通评估](../GLX_INTEROP_ASSESSMENT_20261213.md)也指出可编辑分镜片段和多处共享工作表仍有接入缺口。以下跨引擎例子属于推演。

## 4　外部证据能证明到哪里

### OpenUSD 与 Hydra 分别解决写入去向和场景读取

1. **看见一个对象后，还要确定往哪里写。** OpenUSD 25.11 的 [`UsdEditTarget::MapToSpecPath`](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/usd/usd/editTarget.cpp#L134-L154) 将组合场景路径转为指定层的路径，内部目标路径无法映射时可返回空路径。[编辑目标说明](https://openusd.org/25.11/api/class_usd_edit_target.html)解释了跨引用和变体的用途。[Stage 对实例代理的检查](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/usd/usd/stage.cpp#L1435-L1485)和[场景实例化文档](https://openusd.org/25.11/api/_usd__page__scenegraph_instancing.html)明确限制通过实例代理写内部对象。因此一次选中可用于定位、提示和移动实例根，改单个副本内部材质还要找可写参数、不同变体或解除局部共享。
2. **强层覆盖可能抹去动画。** [Stage 求值](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/usd/usd/stage.cpp#L9092-L9146)按强弱遍历并区分默认值与时间取值。[UsdAttribute 文档](https://openusd.org/25.11/api/class_usd_attribute.html)说明较强默认值会遮住较弱层的时间采样。[变换实现](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/usd/usdGeom/xformable.cpp#L925-L972)按操作顺序、逆操作及重置标记计算矩阵。给运动中的对象增加一个平移，需要把偏移置于正确的变换次序中。直接把当前帧的位置写成最高优先级常量会冻住运动。
3. **渲染索引可以按需合并。** Hydra 的 [`GetPrim` 与 `GetChildPrimPaths`](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/imaging/hd/sceneIndex.h#L87-L123)提供场景读取。[合并实现](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/imaging/hd/mergingSceneIndex.cpp#L350-L404)把同一路径的多份数据叠加，某个输入删除节点后，若别处仍贡献该路径，[删除通知后还要重新宣布可见内容](https://github.com/PixarAnimationStudios/OpenUSD/blob/v25.11/pxr/imaging/hd/mergingSceneIndex.cpp#L518-L574)。这正对应取消作者覆盖后应重新显示源内容。[Hydra 指南](https://openusd.org/25.11/api/_page__hydra__getting__started__guide.html)说明失效通知的粒度随被替换的数据源改变。可以借用局部刷新原则，无法从该接口获得反向写源、撤销或稳定业务身份。

[NVIDIA 中文集成指南](https://developer.nvidia.cn/blog/how-to-use-openusd/)区分离线转换和按需读取原格式的插件。即使在同属三维的领域，仍需做语义映射。要求 HTML、Excel 与视频先转为 USD，会额外承担排版、公式和事件语义的迁移，缺少相应收益。

### Blender 把同步代价写在了具体代码里

[库重写机制](https://developer.blender.org/docs/features/core/overrides/library/)以数据块为本地可编辑单位，记录修改过的 RNA 属性与操作。Blender 4.5 的 [`BKE_lib_override_library_update`](https://github.com/blender/blender/blob/v4.5.0/source/blender/blenkernel/intern/lib_override.cc#L5144-L5215)会先处理上游，复制新的参考数据，把旧本地修改应用到副本，再交换结果。[重同步](https://github.com/blender/blender/blob/v4.5.0/source/blender/blenkernel/intern/lib_override.cc#L2639-L2677)还要处理失效的父子指针和依赖。[RNA 应用过程](https://github.com/blender/blender/blob/v4.5.0/source/blender/makesrna/intern/rna_access_compare_override.cc#L1499-L1546)在源和目标两侧解析属性路径，插入操作另作一遍。这解释了[中文手册](https://docs.blender.org/manual/zh-hans/latest/files/linked_libraries/library_overrides.html)为何提醒多层外部重同步代价较高。

启示是让本地修改带着足够精确的作用域，源码结构改变时按实际受影响的子树重新对应。对每个网页节点保存一份完整的可编辑副本会把复制和依赖重同步带到每次开稿。常用 HTML 属性可保留稀疏差异，直到确需改变共享生成逻辑时才局部独立。

还有一层区别。[依赖图查询](https://github.com/blender/blender/blob/v4.5.0/source/blender/depsgraph/intern/depsgraph_query.cc#L209-L281)能在原始 ID 和求值结果间查找，[Python API](https://docs.blender.org/api/4.5/bpy.types.Depsgraph.html)提醒图更新会使旧求值引用失效。即使能返回树木生成器的原始 ID，也未必能在源模型中找到屏幕上那一片叶子的独立顶点。[实现实例的中文说明](https://docs.blender.org/manual/zh-hans/4.4/modeling/geometry_nodes/instances/realize_instances.html)指出把实例展开为真实几何可能增加开销。应优先改可定位的实例变换或生成参数，确有独立拓扑编辑要求时才展开需要的部分，并保留可返回生成来源的路径。

### 剪辑、帧求值与编码是三种不同能力

| 证据 | 真实实现和边界 | 可借之处 |
|---|---|---|
| OpenTimelineIO 0.17.0 的[时间范围](https://opentimelineio.readthedocs.io/en/v0.17.0/tutorials/time-ranges.html)与[架构](https://opentimelineio.readthedocs.io/en/v0.17.0/tutorials/architecture.html) | [Track](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.17.0/src/opentimelineio/track.cpp#L45-L85)累加非重叠项，转场起点还要减入侧偏移。[Stack](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.17.0/src/opentimelineio/stack.cpp#L99-L114)可用时长取子项最大值。[visible_range](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.17.0/src/opentimelineio/item.cpp#L59-L83)计入转场额外需要的素材 | 区分素材可用段、作者选段、实际需读段、父时间线位置。允许记录尚无足够素材的剪辑计划，交付时说明缺失 |
| OTIO 变速与实际消费者 | [LinearTimeWarp](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.17.0/src/opentimelineio/linearTimeWarp.h#L11-L43)能记录速度，[Item::transformed_time](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.17.0/src/opentimelineio/item.cpp#L110-L155)沿父子层级加减起点，这段函数没有执行速度效果。Blender 开发分支的 [add_strip_effects](https://github.com/blender/blender/blob/main/source/blender/io/otio/importer/otio_import.cc#L293-L332)另把负速转成反放，必要时再加速度片段 | 能存速度字段不代表能按速度准确取帧。由专业消费端执行变速、定格或非线性映射 |
| Blender 开发分支与 Resolve 的交换 | [number_parameter](https://github.com/blender/blender/blob/main/source/blender/io/otio/exporter/otio_export_resolve.cc#L79-L106)写相对片段起点取整的关键帧和数值，没有带入曲线手柄。[测试源码](https://github.com/blender/blender/blob/main/source/blender/io/otio/tests/otio_round_trip_test.cc#L534-L580)既检查特定外来颜色元数据往返，也明确预期场景片段使用 MissingReference 并给出报告。参见[中文手册列出的交换限制](https://docs.blender.org/manual/zh-hans/latest/video_editing/interchange/opentimelineio.html) | 保留外来信息、能在另一软件继续编辑、在另一软件看起来相同要分开承诺。此处读的是上游测试预期，未声称测试运行通过 |
| Remotion 4.0.300 的 [Sequence](https://github.com/remotion-dev/remotion/blob/v4.0.300/packages/core/src/Sequence.tsx#L95-L161)、[useCurrentFrame](https://github.com/remotion-dev/remotion/blob/v4.0.300/packages/core/src/use-current-frame.ts#L21-L33) 和 [renderFrames](https://github.com/remotion-dev/remotion/blob/v4.0.300/packages/renderer/src/render-frames.ts#L263-L367) | 嵌套片段累计起始帧，局部帧扣去上级及本级起点。渲染可分配给多个页面。[官方故障说明](https://www.remotion.dev/docs/flickering)指出页面不共享状态，依赖按序执行、随机数或独立动画时钟会出现闪烁 | 可随机求值的动态图文可复用 React。依赖点击、网络和上帧物理状态的网页，不能直接并发跳帧渲染 |
| FFmpeg 7.1 的 [trim](https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavfilter/trim.c#L86-L134)、[setpts](https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavfilter/setpts.c#L202-L241)、[framesync](https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavfilter/framesync.c#L137-L163) 与 [overlay](https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavfilter/vf_overlay.c#L878-L942) | 选择帧、重写时间戳、对齐输入、混合画面分别执行。副输入结束时默认可能延续最后一帧，[滤镜文档](https://ffmpeg.org/ffmpeg-filters.html)另有让主输入继续或同时结束的选择 | 由剪辑意图规定时间基准和结束行为，生成执行计划。把临时滤镜串存为作品主数据会丢掉标注与来源关系 |

### 一个能暴露错误的时间例子

成片为 24 fps，源片是从零开始的恒定 30 fps。取源片第 12 秒至第 16 秒，放入成片第 40 秒。半开区间下，来源帧为 `[360,480)`，成片帧为 `[960,1056)`。成片第 996 帧对应局部第 36 帧，时间过了 1.5 秒，应读来源第 405 帧。若原入出点不变，改为二倍速，成片段结束于第 1008 帧，同一第 996 帧应读来源第 450 帧。局部标题仍可按自己的第 36 帧运动，跟踪杯口的引线必须按第 450 帧的杯口投影定位。

在片尾增加伸出 6 个成片帧的转场，以正常速度需额外 0.25 秒素材，对应 7.5 个源帧间隔。不能把每个子片段提前取整再累加。保留时间值和采样率，在最终选帧时按已定规则取样。变帧率素材按实际呈现时间戳找帧。如果片尾标签本应消失，需在片段区间之外停止绘制，明确副输入结束行为，不能让滤镜默认延续最后一帧。以上数字是算例，未导出视频。

## 5　反方最强的五个反例

| 反例 | 最强 E 路线能做的补救 | 补救后留下的架构判断 |
|---|---|---|
| React 中商品折扣改了，支付仍读取旧价 | 把修改放到业务数据读取之前，所有消费者读同一个更新结果 | 必须找到真实数据拥有者。没有一个通用的显示层可以替代它 |
| 两个无键列表项同图同文，AI 删掉一项后又新增同款 | 有权管理数据时为每条记录建立并保留身份。外来来源无法区分时保留原结果，请用户在新列表指认对应项或独立取用一份 | 两种来源历史可产生完全一样的画面，却要求保留不同位置。纯观察缺乏解题信息，位置与文本相似度无法消除歧义 |
| 父卡片换行改变子项尺寸，子项避让又要求父卡片变宽 | 把避让限制在不反过来决定父宽的局部，必要时由该领域的求解器处理相互约束 | 不能让通用求解器接管字体换行、Grid 和任意程序。显式布局目标与自由拖动冲突时，普通拖动的位置优先，改写或解除相应位置关系 |
| 游戏中拖动杯子，影子、碰撞和触发器仍在原处 | 能定位真实实体时，从射线和选定拖动平面求世界位置，调用引擎的实体或生成参数编辑，再由引擎更新碰撞等依赖 | 仅在最终帧移动像素会分裂场景。运行中临时挪动和修改下次出生点需要不同写入目标，单帧截图无法恢复二者 |
| 外来网页只在用户触发后访问服务生成动画，要求任意时刻重现成片 | 对可控程序固定输入，支持从已知状态按序运行或使用引擎已有的检查点。只能实时执行时保留外部工程和明确选择的录制结果 | 没有可复现输入，就不能承诺任意跳帧。录制视频可以剪辑，视频内的交互对象仍要回原程序编辑 |

局部约束有研究依据。[Cassowary 技术报告](https://constraints.cs.washington.edu/cassowary/cassowary-tr.pdf)区分必须满足的线性条件、拖动建议值以及尽量保持原位的弱约束。若把父容器边界设成不可违反的条件，就会重现用户不接受的“拖不出去”。[Bluefish，UIST 2024，图 4、5 与第 5 节](https://vis.csail.mit.edu/pubs/bluefish.pdf)把标注、排列和关联保留在图中，作者也说明了早期全局求解对局部调试和外部布局算法的代价。局部传播同样有上限，同时循环约束需要专门处理。这些研究支持**局部关系显式化**，没有证明全局约束引擎可以无损接管网页。

## 6　先把哪一部分带回果铃

**建议保留 E 的使用关系，放弃“所有编辑一律只改组合层”的总规则。** 只问两个问题就能决定大部分写入去向。哪份数据决定其他行为，用户希望哪些使用处一起变化。

| 用户动作 | 应保存在哪儿 | 不应再存一份什么 |
|---|---|---|
| 改写独有的 HTML 标题、换一张本页图片 | 能准确定位就写原件或其真实字段。仅改单次使用且源共享时，写该处参数或局部差异 | 一份独立可写的最终 DOM |
| 动画上挪位置、给标题叠原创 SVG 背景与程序化效果 | 原文字、背景路径、效果代码各自可编辑。使用处保留偏移、锚点、必要参数和次序 | 每帧的绝对位置、一张压平的合成图 |
| 工作簿同一列驱动表、图、标题和交互 | 选择同一个工作簿版本和稳定选区，工作簿或明确建立的本地试算副本负责值与公式。更新后四处共同消费该次计算。离线只带已算结果时注明可做的操作 | 四套可单独修改的数值。无法离线重算时不得宣称公式可用 |
| 仅改单个共享实例的内部逻辑 | 先用原生成器已支持的参数。参数不够时按需要让这一处拥有独立实现及依赖 | 仅靠视觉差异猜出的业务规则、为每个实例复制的完整工程 |
| 三维内容与网页标签同步，另取一段做视频 | 引擎输出同一时刻的实体锚点、相机投影与可见性，网页按真实视口叠字。分镜保存来源和时间关系 | 每个网页节点对应一份三维对象，或一个强制所有引擎实现的统一世界模型 |

**适配成本随实际编辑深度增长。** 只需放置时，接入真实运行单元、可用边界、坐标和资源生命周期。要联动才读取域内身份、局部锚点、数据或时间。要修改碰撞、公式或剪辑曲线才接入专业写入端，并让原引擎承担重算。网页发布只带使用过的关系、资源和运行实现。需要服务才能工作的工程按其真实服务入口交付。PDF 等静态输出按指定状态和纸面布局重算，不能由纸面截图推定交互可用。

若未来主任务变成外部只读资产的大规模组合、分镜或动效编排，严格 E 路线仍可作为该领域的主工程。当前 HTML 路径先使用普通 HTML、CSS、SVG，确有列表状态与程序化绘制需求再接 React 或具体引擎。保留现有作者字段和正式事务，优先补齐**动态项身份、独立位置修改、重写后局部差异保留，以及真实运行对同一修改的消费**。无需为了这一点引入 USD、Hydra、全局约束求解器或统一时间线服务。

## 7　下一次怎样用最低成本推翻这个判断

以下是讨论后才可能开展的研发建议，使用独立工作树。本轮没有执行。

1. **先试一个动态列表。** 两个外观相同、具有不同数据键的卡片。拖其中一个，原位改显示标签，换列和重排，再由 AI 只改外层布局。检查点击、文字、引线、动画、一步撤销、冷开和交付网页是否仍对应同一项。已验证的咖啡案例作为现有能力参照，无关部分不重复跑。若出现错绑，先修真实身份链。若越边界后丢事件，先修受控布局的承载位置。
2. **在同一案例里改一次会参与计算的数值。** 看显示值和实际交互计算是否同源。如果只需改领域输入即可保持一致，永久显示覆盖就没有独立价值。若原件只读且每项消费者均能读取同一个局部输入，才保留这类输入差异。
3. **有具体视频需求时再做时间测试。** 直接用上面的 996 帧算例，检查正常速度、二倍速和片尾标签消失。若这一段只能靠顺序播放恢复，就按顺序执行并说明限制。无需为通用网页提前建设渲染集群或另造一套媒体编辑器。

这三项各自只检验一个决策。第一项决定默认创作能否承诺局部共编，第二项决定覆盖可深入哪一层，第三项决定某种运行结果能否进入逐帧视频流程。任一项成功，都不能推出模型审美、成本或跨引擎通用性已经提高。
