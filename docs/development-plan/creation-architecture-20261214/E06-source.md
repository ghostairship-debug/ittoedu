[返回研究总览](README.md)

# E06　路线 B 让源码成为作品唯一正本，能否撑住专业编辑

**如果交付目标是离开果铃后仍能用原工程继续开发，我会优先选 B。** 让 HTML、CSS、SVG、应用代码、数据和资源直接构成作品。编辑器把人的动作编译成工程内可读、可独立运行的修改。能写原声明就写原声明，用户只改一个实例时，软件也可以自动生成一小段按记录标识区分实例的代码。源码中心并不要求每次都能反推作者最初的写法。

这条路线最强的检验是删掉可重建的编辑索引、关闭果铃，用项目原有方式启动。改过的卡片还在正确位置，重排和交互有效，再打开果铃还能连续改。如果某项修改只存在编辑器内存或额外的果铃播放器里，纯 B 在这一项上就没有成立。

对果铃的通用默认路线，**我会将 B 作为必须真正比较的强竞争者，暂不承诺任意工程都能只靠 B 实现同等编辑深度**。最难的是用户点中的一个运行实例怎样在下次运行仍是同一个，以及改动是否只影响它。三个项目已给出解这道题的不同部件。

## 1. 先判明一次点击究竟给了什么

以 `rows.map(row => <Card key={row.id} row={row} />)` 中第二张卡的标题为例。

| 要回答的问题 | 可以直接得到的证据 | 仍然欠缺的证据 |
|---|---|---|
| 此刻点到哪里 | 当前文档、帧、可见节点、实际绘制边界 | 换页或重新渲染后是否仍指同一对象 |
| 哪行创建它 | JSX 起始标记、调用栈、构建映射 | 那行可能同时创建几百张卡 |
| 值来自何处 | `row.title`、组件传参、局部数组、接口或派生计算 | 改数据会不会同时改另一个视图，是否有权写回数据源 |
| 下次怎样再找到这一张 | 此列表的稳定业务键、所属视图和所选部位 | 现在排第二、文本相同、CSS 路径相同都不够 |
| 这次应改多大范围 | 用户选择本处、本条数据或整个组件 | 仅知道命中位置，不能替用户扩大范围 |

以下均为**固定提交的源码与测试定义静态核读**。测试定义说明仓库明确期待什么，本次没有运行这些项目或复做作品。源码事实、针对反例的推断、对果铃的待验证提案分别给出。检索日为 2026-12-14，链接指向读取版本，不将主分支等同已发布安装包。

## 2. Glide，最接近“保留排版还能自由拖”的实现

[Glide 25548b0 的使用条件](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/README.md#L196-L205)区分 Vite 开发插桩与 Next.js 开发服务器附着。前者覆盖多种源文件，后者依赖 React 开发信息。两者不能互推。

### 从手势到源文件

1. **在编译前找到创建位置。** [Vite 插件](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/vite-plugin/src/index.ts#L378-L457)在开发态遍历 JSX 开标签，插入文件、行、列，保留源码映射。[`resolveOwnerSource`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/server/src/source-map-resolve.ts#L229-L264)则遍历栈帧并反查开发模块的映射。Next.js 附着模式对组件调用点以及生产构建有明确限制。位置供本版命中使用，插入几行代码就会变。
2. **拖动期间借用画面，结束时记录作者修改。** [页面桥接脚本](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/core/src/bridge-script.ts#L1284-L1305)先用临时平移做跟手预览，[`finishDrag`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/core/src/bridge-script.ts#L1520-L1584)计算吸附后恢复原样式，再预览最终位置。[编辑页接收处](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L7804-L7823)明确将页内拖动解释为改位置，换父级交给图层操作。拖出视口另有暂存分支，果铃不应据此把越界拖动等同移除对象。
3. **松手和写盘分离。** [`sendPositionChange`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L10506-L10523)对页面手势走 [`stageEdit`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L4599-L4645)，即使即时模式也提示应用后才保存。[`applyStagedEdits`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L4692-L4726)携带文件版本、源位置和修改批次。这解释了为什么只看松手截图不能认定保存成功。果铃沿用自身草稿与保存语义即可，无须引入额外的应用按钮。
4. **共用动作含义，各语言分别写回。** [`layoutStyles`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/ast-writer/src/layout.ts#L1-L20)只接受像素位置与尺寸。移动静态定位元素时写 `position: relative` 和 `left/top`，保留 Flex、Grid 正常流占位。已有定位沿用其模式，移动 sticky 被拒绝。JSX 的 [`transformJSXBatch`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/ast-writer/src/writer.ts#L1066-L1116)按条件改 Tailwind 类或内联样式、打印并重算位置。Vue、Svelte、Astro、HTML 的 [`transformTemplateBatch`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/server/src/template-mutations.ts#L257-L280)也调用同一布局函数，再交给相应模板写入器。
5. **按版本提交和撤销。** [事务实现](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/server/src/mutation-service.ts#L350-L414)先准备临时文件，复查后依次改名，异常时尝试恢复，若文件被外部改过会报告恢复冲突。这里能看到逐文件替换和失败补偿，不能推出多文件遭进程中断也必然原子。[布局用例](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/src/__tests__/layout-source.test.ts#L7-L40)验证 Flex、Grid、普通块的源文、单步撤销以及 sticky 拒绝。用例直接发送布局修改，没有验证真实指针、祖先缩放、重开画面与打印。

### 为什么选中一张还会改到整组

[`resolveElementById`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/core/src/bridge-script.ts#L1841-L1858)优先保留仍连接着的被点节点。[共享来源提示](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L8904-L8911)又明确说明多次渲染会共改。两者可以同时正确。两个手写的 `<Card />` 有两个调用点，符合 `className` 转发条件时，[`scopedEdit` 及范围选择](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/overlay/src/editor-html.ts#L4768-L4825)能把部分样式导向某个调用点或变体。`layout` 和 `text` 不在这里重定向，循环内的一个调用点仍被所有行共用。

[`mutateText / mutateStyle`](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/ast-writer/src/writer.ts#L1132-L1179)要求可唯一确定的字面文本或能静态处理的样式对象，`{row.title}`、某些展开属性会受限。[结构修改](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/packages/ast-writer/src/structure.ts#L192-L204)还要求直接 JSX 子项。这些限制具体说明了维护成本来自哪里。一个手势的意图可以共用，条件类、变体、模板绑定和结构增删都得分别处理。[官方能力表](https://github.com/SrivarsanK/Glide/blob/25548b05055afead12da43a05daa7a2c6d5a7ed8/README.md#L277-L286)也把多项结构能力限定在 JSX。

**对果铃的取舍。** 借用页内自由移动与显式换父分离、预览与最终声明分离、源码写入器分工。仅靠 `relative` 会改变部分绝对定位后代的参照，还可能把既有的百分比约束变成固定像素。已有子项依赖外层定位或有动画时应选别的写法，见第 6 节。

## 3. Utopia，从渲染实例追到数据来源

[Utopia 9b605c1](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/readme.md#L6-L10)把 React 源码放在中心，但为获得深编辑能力，实际维护了自己的解析打印、画布求值、组件路径、DOM 测量和手势命令。它给 B 的最大启示是**编辑索引可以非常丰富，又不必另存一份完整作品**。

### 运行实例和静态定义走了两条查找路径

- [画布渲染器](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/ui-jsx-canvas-renderer/ui-jsx-canvas-element-renderer-utils.tsx#L108-L160)在每次调用时递增编号，用 [`createIndexedUid`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/core/shared/element-path.ts#L1188-L1210)把静态 UID 扩展为形如 `mapped~~~2` 的路径片段。它区分本次渲染的兄弟实例。[`collectDomElementMetadataForElement`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/dom-walker.ts#L478-L565)收集真实框与测量结果，不能单看 JSX 推断屏幕位置。
- 找定义时，[`normalisePathToUnderlyingTargetUncached`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/custom-code/code-file.ts#L476-L508)把动态路径投回静态路径并找所属文件。[`modifyUnderlyingTarget`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/editor/store/editor-state.ts#L3585-L3635)据此取源元素。共享模板上修改一个样式声明，自然可能作用于所有渲染项。
- 找数据时，[`walkUpInnerScopesUntilReachingComponent` 的 map 分支](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/core/data-tracing/data-tracing.ts#L582-L640)检查回调首参和可识别的变量访问，把实例编号减一拼进数据路径。[原仓用例](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/core/data-tracing/data-tracing.spec.ts#L932-L974)把第二个 `review.title` 追到 `useLoaderData` 的 `reviews → 1 → title`。该用例验证目标是找到取数点，未证明能修改远端记录。`reviews.filter(...).sort(...).map(...)` 的输入是调用表达式，超出这一分支的直接匹配条件。
- [`getPrintAndReparseCodeResult`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/core/workers/parser-printer/parser-printer-worker.ts#L113-L132)重新打印并解析，传递文件版本。[保存调用处](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/editor/store/dispatch.tsx#L675-L685)把工程持久模型和编辑器状态分开处理。解析树、当前画面和工程保存是独立步骤。

**推断。** 插入一条记录后，`~~~2` 仍可合法地指向另一个对象。即使 JSX 写了 `key={review.id}`，上面这段路径生成也按调用次数计数。可以复用这种索引做当次命中和变量追踪，跨版本的“只改此处”需要另找稳定依据。

### 竞争策略的优点和产品冲突

[`dragToMoveMetaStrategy`](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/drag-to-move-metastrategy.tsx#L40-L83)产生绝对移动、Flex 重排、普通流重排、相对移动等候选，另有[脱离布局转绝对定位](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/convert-to-absolute-and-move-strategy.tsx#L294-L350)。[相对移动](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/relative-move-strategy.tsx#L32-L61)在已有偏移时权重为 4，尚无偏移时为 1.3。[一维 Flex 重排](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/flex-reorder-strategy.tsx#L30-L59)权重为 1.4。[浏览器测试定义](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/relative-move-strategy.spec.browser2.tsx#L117-L160)明确期待指定手势进入 `FLEX_REORDER`。[重排实现](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/reorder-utils.ts#L28-L69)在兄弟含生成根项时返回失败，避免把生成列表误当静态兄弟。

果铃可以复用的是**先锁定普通拖动的结果，再在满足同一结果的实现之间选择**。例如平移、改已有坐标、给特定数据项增加局部变换都可参选。重排、换父、删除占位由用户另行表达。Utopia 对[转绝对定位时受影响后代](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/canvas-strategies/strategies/convert-to-absolute-and-move-strategy.tsx#L597-L646)的处理和[中途内联预览、结束时按样式插件应用](https://github.com/concrete-utopia/utopia/blob/9b605c1bfb5e9c74c9bb8c2102ca5bd9b515ba77/editor/src/components/canvas/plugins/style-plugins.ts#L286-L301)值得直接借鉴。代价是每次结构改写都要考虑包含块、祖先尺寸和布局求解，每个框架还要维护自己的求值或运行信号。用原项目开发服务器运行可省去重造部分求值器，但会减少可见的变量来源。

## 4. Onlook，必须把两代产品分开

[产品页](https://www.onlook.com/for/react)展示多框架与样式系统的定位。[中文架构解读](https://blog.gitcode.com/1aef29223c13856534fa78ca760f44a4.html)提到 DOM、源码和实例标记。[当前仓库自己区分 v1 网页版和另一个旧桌面仓](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/README.md#L135-L140)。下面以两条实际源码链划界，避免把不同版本拼成一个功能承诺。

### 当前本地桌面版 c747f1f

- [操作说明](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/README.md#L80-L89)给出的主路径是打开自己的工程，启动原开发服务器，在画布中结合代理编辑文件。[`submitInlineChat`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/renderer/src/canvas/useInlineElementChat.ts#L354-L386)从选中元素取得所属帧提交请求。代理改代码能扩展覆盖范围，不能直接替代毫秒级手势或确定性实例修改。
- [`reader.ts`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/code/mapper/reader.ts#L44-L99)读取 React 调试栈并按创建信息统计重复项，最多检查 512 个节点，返回扫描是否完整。[`mapSelection`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/code/mapper/pipeline.ts#L42-L143)沿栈与源码映射查找，必要时按组件名或元素证据检索，[`gradeOf`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/code/mapper/grade.ts#L8-L12)给出位置可信程度。[原仓用例](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/code/mapper/pipeline.test.ts#L236-L247)允许 `exact` 同时对应 4 个渲染结果，甚至允许在范围统计不完整时仍认为位置精确。这条证据足以否定“位置精确所以只能改到一个”的推论。
- [`showMapping`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/renderer/src/code/selectionMapping.ts#L36-L57)只在实验性代码面板可见时让栈定位跟随选择。代码缓冲区的[保存](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/renderer/src/code/store.ts#L357-L386)与[文件写入](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/code/write.ts#L30-L64)有独立流程，可返回源文件已变化。[画布手势](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/renderer/src/canvas/gestures.ts#L115-L155)处理 React Flow 节点位置，不能由此推出任意页面内卡片已实现直接 CSS 写回。
- 另有窄而具体的 [`mapArtifactText / replaceArtifactText`](https://github.com/onlook-dev/onlook/blob/c747f1fd328316871fbf673b58f7ff3989c87869/apps/studio/src/main/artifacts/text-source.ts#L26-L69)。在静态 HTML 制品中，用 parse5 源位置和路径核对唯一文本子节点、当前文本、原片段，再转义替换。文档内含脚本等情形会退出这条路径。此处的限制针对这一写入器，不能外推到整个产品。

**成本。** 省去了对每个框架完整重写渲染器的要求，代价转移到真实工程启动、开发态调试信息变化、定位不确定性和代理编辑成本。果铃应保留“来源精度、影响范围、是否扫全”三个独立事实，对可直接计算的手势走本地执行。

### 旧网页版 v1 423e2e9

[原版架构说明](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/docs/content/docs/developers/architecture.mdx#L48-L60)区分页面临时修改与代码持久化。核对源码可见更细的限制。

1. [`addOidsToAst`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/packages/parser/src/ids.ts#L127-L180)维护 JSX 元素的 OID。[`findNodeInstance`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/ast/index.ts#L143-L187)在同源兄弟中求出当前 DOM 的序号，再由 [`getTemplateNodeChild`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/packages/parser/src/template-node/map.ts#L218-L255)遍历父代码，找匹配组件名的 JSX 调用点，返回其 OID。[样式实例模式](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/style/index.ts#L128-L143)使用这个调用点。两次静态调用有机会区分。若只有一处循环调用，运行时有五张卡，遍历这段父代码仍只有一个对应 OID，序号也不会生成第五个持久写入点。
2. [`prepareDrag`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/move/index.ts#L81-L115)在这一入口拒绝绝对定位元素，即使后面还有绝对拖动分支。[预加载脚本](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/preload/script/api/elements/move/drag.ts#L69-L146)让元素跟随指针并移动占位，[`MoveManager.end` 调用 endDrag](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/move/index.ts#L183-L220)在普通分支比较新旧序号。最终 [`moveElementInNode`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/packages/parser/src/code-edit/move.ts#L6-L39)按 OID 在直接 JSX 子项里查找并插入，找不到时记录错误返回。普通拖动在这里实际提交的是结构重排。果铃只应将此机制用于明确的重排操作。
3. [动作入口](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/action/index.ts#L24-L46)经过[历史栈](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/history/index.ts#L69-L84)调用写码，[请求按源文件组织](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/apps/web/client/src/components/store/editor/code/index.ts#L48-L68)，[`transformAst`](https://github.com/onlook-dev/onlook/blob/423e2e924366419e418ee049093872d535eea41a/packages/parser/src/code-edit/transform.ts#L17-L61)按 OID 修改 AST。分文件依次写入与错误上报可查，未由此证明整批事务失败时历史与画面一定共同回滚。保留这套分层思想，需要果铃自己的统一事务承担成功与失败的一致性。

## 5. 把 B 做到最强，软件在工程内生成可编辑的解

以下为果铃设计提案，尚未做原型。**允许软件创造新的写入点，是 B 能否成为严肃竞争者的分界。** 若某个例外需要工程在运行时查表，这张表可以是普通的局部 JS 数据，逻辑由页面自身消费。若所有技术必须先被拆成果铃对象，或每一项都依赖果铃通用解释器重放，已经超出了这里讨论的纯 B。

### AI 写普通 React，人只改第二张卡

设源文件里有 `reviews.map(r => <Card key={r.id} review={r} />)`。同一批评论另有详情视图。用户把列表中 B 的标题改为“待回访”，把整张卡向右 24、向上 12 个局部 CSS 像素。详情、其他卡和源数据不应随之改变。

1. **识别真实范围。** 编辑时把调用点、当前渲染项和 `r.id` 的对应关系带到命中结果。键必须在这组数据里稳定。若这个列表又被多个视图复用，例外放在被选视图的调用方，必要时作为可选参数传入。React 的 `key` 只用于同层区分，组件拿不到它作为一般属性，不能把它当全局 ID。[React 中文文档](https://zh-hans.react.dev/learn/rendering-lists)
2. **生成最短的原生表达。** 单一调用点、现有组件已经支持 `title` 和 `style` 时，软件可在原文件中生成下列等价写法。示意假定 `Card` 原有默认值在参数未提供时生效，标题只影响显示，根节点为可变换普通块，且未占用 `translate`。两次动作仍各有一步历史。

```tsx
const reviewDisplay = new Map([
  ['B', { title: '待回访', style: { translate: '24px -12px' } }],
])

reviews.map(r => {
  const display = reviewDisplay.get(r.id)
  return <Card key={r.id} review={r} {...display} />
})
```

3. **看清消费者再选写法。** 如果 `Card` 没有相关参数，软件可在已有根元素和标题实际消费处各加一个可选参数，未提供时沿用原逻辑，并同步本地类型。已有属性、展开顺序、事件、无障碍名称与样式合成必须跟原调用一致。不能把原 `review` 整体替换成伪造对象，让价格计算、点击回调或详情链接收到改写后的业务值。若用户明确改的是评论数据本身，且它来自可写本地记录，就只改那一条，多个消费者自然联动。
4. **处理重排和 AI 改稿。** 排序、过滤再显示时按键读取，不能依赖下标。若源内容无键但属于本地可编辑数组，可由软件一次性补稳定键，避免改变传给外部接口的数据形状。远端数据无稳定区分依据时，两条相同记录互换顺序对编辑器可能完全不可观察。此时任何推断都可能改错。可保留原程序，让用户直接编辑列表整体、模板或明确选定的一份本地副本。副本应显示已与实时更新脱开。不能把“当前第二个位置”悄悄解释为“这条记录”，也不能以此豁免默认创作项目。
5. **后续编辑只维护一处。** 再移动 B 时更新原例外，恢复默认时删掉对应字段。连续改动不能生成互相覆盖的一串外层。多次出现同款布局时应考虑在源组件提供普通的共用参数。共用是否生效仍由作者的操作范围决定。

这个例子表明，纯 B 可以在公共组件上保留局部例外，不需要每张卡复制一份程序。其代价也很具体。软件要能追踪传参、找到真正的标题节点、识别哪些行为共享同一个值。第三方组件只给一个不透明宿主、内部无参数时，仍可移动宿主、替换资源、调公开参数。深入其内部需取得可改实现或选择可编辑的本地实现，不能将接管宿主称为内部编辑成功。

## 6. 用同一次自由拖动检验写回方案

**建议默认含义。** 普通拖动保持原有排序、父级和正常流占位，改变所选对象相对原布局解出的落点。原本绝对定位的对象保持其锚定方式。让空位收拢、重新排序或固定到纸面另有明确动作。这样 Flex 变窄时原槽位会换行，手调偏移跟新槽位走，其他对象按原布局计算。偏移可能带来叠放或溢出，用户能直接调层级、还原偏移或重新摆放。不可偷偷挤开邻居或吸回格子。

| 现场条件 | 软件优先生成的源码 | 必须排除的实际失败 |
|---|---|---|
| 普通流、Flex、Grid 项，原本静态定位 | 简单节点可用相对定位加偏移，或独立 `translate`。已有定位或运动时选不抢占原属性的路径 | 新的定位祖先改变后代参照。变换也可能改变层叠上下文及固定定位参照。单行内非替换盒不直接套变换 |
| 绝对定位、已有左右约束或百分比 | 保留锚点，右锚向右移动时减少 `right`。双边约束需同步反向改两边，或使用独立偏移 | 单加 `left` 可能改变宽度，覆盖计算像素会丢失响应性 |
| 滚动动画、sticky 标题、SVG 内图元 | 保留吸附或动画的控制属性，把偏移加在独立可移动部位。SVG 用父坐标的变换组合 | 直接改 sticky 的 `top` 会改吸附时机。覆盖动画同名轨道会使拖动在下一帧消失 |
| 祖先裁剪、遮挡或严格依赖 DOM 结构 | 默认创作避免把需要跨界的独立物件放进硬裁剪。确需越界时，软件可保留占位，并把显示节点移到同一作品内可见的自由层，重接坐标、数据、事件和必要样式 | 包一层可能改变 Flex 直接子项、选择器或组件生命周期。换父还可能破坏焦点、键盘顺序和交互。外来程序无法保真重接时，明确告知并提供局部副本或编辑裁剪组的选择，不能宣称自由移动已完成 |

上述选择依据 [CSS 定位规范](https://www.w3.org/TR/css-position-3/)、[变换适用范围](https://www.w3.org/TR/css-transforms-1/)、[独立变换和包含块规则](https://www.w3.org/TR/css-transforms-2/)与 [MDN 中文 translate](https://developer.mozilla.org/zh-CN/docs/Web/CSS/Reference/Properties/translate)。这些规则说明为何有多种写法，不能证明每种写法在任意工程中等价。

**手势过程。** 以按下时的局部抓取点为准，把当前指针经视图、滚动、嵌套帧及父级变换的逆映射换回同一平面，扣除当前未加手调的基准位置。父级移动时更新基准，避免把父动画算进偏移。二维仿射下可直接逆算，透视需屏幕射线与编辑平面求交。父级缩放两倍时，屏幕向右 48 对应局部 24。吸附在屏幕空间计算，预览只变动临时表现，取消还原。松手将结果写入同一工程草稿的一项历史。只有经过结构转换、计算属性竞争等会让预览与正式结果不同的路径，才需针对该处核对应用后的真实几何和交互。

**AI 后改 CSS。** 让 AI 改列数时，只提供相关布局和被保留的局部效果。软件将 AI 的候选改动与原始及当前工程比较，未触及同一部位的照常合入。若 AI 重写了组件，按稳定业务键、视图和部位把已有局部例外接到新消费者。没有唯一对应时保留上一次有效实现并显示局部冲突，其他独立改动可继续。人工位置与文字保存在作品本身，索引仅提供定位。任意外部编辑器直接删掉身份和修改本体后不能承诺自动还原，须依靠历史或作者重新指认。

**保存、重开和复用。** 草稿、手势与 AI 在同一写入者下提交，代码和资源同时生效。GLX 在这一方案中保存工程入口、原文件、所需资源依赖、启动和交付信息。临时节点、当前帧序号、测量与 AST 可以重建。复制本条到另一工程时携带实际组件、数据及样式依赖，必要时换新键并迁移这一项的例外，引用实时服务的部分应标明依赖。播放与导出用同一工程构建。打印遵守纸幅重新排版，保留相对偏移并检查分页裁切。依赖服务的工程不能只靠一个静态 HTML 保留全部能力。

## 7. 果铃已经有的积累、重做的净收益与止损条件

现有实现直接降低了验证 B 的成本，值得保留的是下面几项行为和计算。

- [`authorSpotGeometryEdits / authorSpotPresentationEdits`](../../../src/core/components/authoring/componentAuthorEdits.ts#L42-L86)比较当前实例作者几何，能在精确静态 HTML 目标第一次改位置时同时补身份，并建立实例作者记录。[`createDomAuthoring`](../../../src/components/web/authoringDom.ts#L509-L553)合成原有平移、缩放、旋转和手调值。[已有测试定义](../../../tests/unit/authoringFrameFacts20261023.test.ts#L82-L105)对父级两倍缩放、原有纵向偏移、横向预览和父级再次移动给出明确坐标。这里已解决比“写一个 left”更多的用户问题。
- [独立 HTML 编辑服务](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L160-L248)区分精确源改和作者记录。[`patchHtmlAuthoringRecords`](../../../src/shared/html/htmlAuthoringRecords.ts#L87-L112)把记录和消费脚本写入 HTML。[`applyHtmlSourceEdit`](../../../src/shared/html/htmlSourceEdits.ts#L72-L132)已有按范围更新的能力。让文件独立播放和让外部开发者读懂每处声明，是两项不同的价值。若 B 只把另一份作者模型塞进脚本，和现状相比收益很有限。
- [`DocumentSession`](../../../src/core/documents/DocumentSession.ts#L386-L444)已有正式草稿、历史和撤销的单一写入路径。B 要变的是适合直接写入的**作品表达**，无需为开发服务器再建一套历史。运行与观测仍是可丢弃投影。

**B 能胜出的具体条件。** 用户交付物长期留在源工程，需要复用现有组件库、构建链和外部开发者的改动。常用对象既能提供稳定的可操作边界，也允许软件在本地引入少量原生参数或局部计算。人的改动能在原构建、打印和再编辑时保持，模型拿到的仍是熟悉的文件，维护者可独立理解。此时另存整份可视化对象树反而多了同步负担。对于常用标题、图表和视觉算法，软件仍可以生成普通 SVG、函数或可调参数的组件，直接让成熟布局和绘制库承担实现。仅仅打通反向编辑，没有证据表明弱模型会自动获得更好的构图和审美。

**最小反证建议，待决策后再实施。** 先用保留的工程片段和现有操作做一次连续对照，优先验证能改变路线选择的差异。

| 情境 | 能支持纯 B 的结果 | 足以暂停扩大 B 的结果 |
|---|---|---|
| 带稳定键的 React 卡片，另一个视图复用同条数据。只改 B，过滤后插入新条目，AI 只改列数 | B 的位置和文案跟键保留，其他条目及详情未变。冷开后直接继续改，撤销只退最近一次操作 | 改了模板全体、例外跟着序号走、每次变动都要代理重写、AI 重排后悄悄丢改动 |
| 留有作者偏移的动画图片，旁边有普通流对象 | 指针落点、松手、下一帧与重开后的**相对位置**一致，父动画、邻居、点击和适用导出仍正确 | 只有编辑器预览正确，重放抖动、截断或事件失效。先修单个写法，若保真必须普遍依赖另一份作者模型，纯 B 的收益消失 |
| 退出果铃，原项目启动后再进入 | 不需要编辑索引也能得到作品，重新索引后还能继续改同一对象 | 工程多数常用对象必须由专属解释器重建、源码中大量重复程序难以继续维护，或不得不持续维护双份真值 |

若只在单个模板写入器碰到局部问题，应修该写入器。若默认路径反复需要把可编辑身份、布局、交互全部重建成果铃自己的语义层，**应收窄 B 到可原生表达的部分，让无法省掉的高价值编辑语义由一个明确的作者载体负责**。这时保留原程序与局部作者修改仍有必要，同一属性只让一个地方生效。无键外部流数据是边界案例，不能拿来否定有稳定键的默认路径，也不能用有键的成功承诺任意外部程序。

对照阅读可看[原生路线](E01-native.md)、[画布现有能力](E02-canvas.md)、[外来工程](E05-import.md)、[反向编辑的歧义](E08-inverse.md)、[映射](E09-mapping.md)、[源码局部改写](E10-syntax.md)和[融合路线](E20-hybrid.md)。
