# E09 · 点到画面之后，怎样找到能保存的修改位置

[返回研究总览](README.md) · [画布与直接操作](E02-canvas.md) · [AI 交稿与软件接手](E04-authoring.md)

**建议把选中对象和决定写到哪里分开。** 点中推荐栏里的“海盐”可以立即出现选框和拖动反馈。只为这张卡片改名、修改商品名让所有用处同步、修改卡片共用样式，是三次影响范围完全不同的操作。即便浏览器给出了精确的源码行、组件和商品字段，软件仍须依据本次动作决定改哪一项。

本篇按 2026-12-14 工作区（HEAD `cf2f68dce9`）和外部开源仓库的固定提交读代码。外部源码链接固定到所读实现，开发分支可能先于正式发行。第 1、2 节列直接证据，注明代码推断。第 3 至 5 节是设计推演和待验证建议。没有重跑用例、制作作品或验证安装包。

## 1. 果铃已能做到哪一步

**先区分静态源码不匹配和用户能否编辑。** 当前已有两条相连的处理路径，容易只读到其中一条就下错结论。

- [静态 HTML 定位](../../../src/shared/html/htmlSourceLocator.ts#L118-L166)会排除脚本生成的节点。对静态的两个同文段落，可以用文档结构和原文区间精确改第二段，`😀&amp;甲` 与显示文字的长度也可不同。[现有定位用例](../../../tests/unit/g20M23HtmlSourceLocator.test.ts#L14-L65)覆盖这些情形。
- [预览主进程 resolveTarget、edit](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L124-L181)在静态定位失败时仍可接受相符、能绑定的作者记录。几何修改和已由记录接管的属性可[更新该记录并提交文档操作](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L183-L240)，其他可精确定位的操作能[回到源码区间](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L240-L323)。文件形式的 HTML 可以[嵌入记录及读取它的脚本](../../../src/shared/html/htmlAuthoringRecords.ts#L87-L115)。局部修改因此有机会脱离当前浏览器窗口继续生效。

**React 已有一个可复用的起点。** [readReactScopes](../../../src/components/web/authoringDom.ts#L292-L339)寻找 DOM 上的 `__reactFiber$…`，上溯到已提交的树，再按层级收集 React 键、部分组件参数中的 ID，与 DOM 的 `data-…` 和外层范围一起识别对象。[elementsAt 和 resolve](../../../src/components/web/authoringDom.ts#L379-L445)按标签和属性找候选，比较范围、原值、已有修改及可用上下文，拒绝让数字序号单独决定归属。[refresh](../../../src/components/web/authoringDom.ts#L564-L598)把拖动预览与已确定的修改合成后显示，取消预览可回到最新正式值。

[现有测试](../../../tests/unit/webAuthoringDom.test.ts#L13-L81)用同文同图的 A、B 两项，指定对话和项目 ID，改 B 后切换对话、反转顺序，序列化记录并重新挂载 React 根。旁边还有不可区分的两个同文节点，预期不猜。这些断言说明现有实现的设计范围。重新挂载根不等于保存后独立进程冷开，也没有覆盖相同记录在两个同构列表中重复出现、项目数据源反写或任意 JSX 重构。另有[文件保存、撤销及新消费者测试](../../../tests/integration/g20M23HtmlLightEdit.test.ts#L44-L94)，对象为 HTML 文字格式。

**可以沿用的原则**也存在于 GLX。[源文件编辑](../../../src/core/components/source/sourceAuthoringEdits.ts#L8-L52)区分改实例和改定义，共享源在确有外部引用时可以分出本地副本，[驱动在应用编辑时核对](../../../src/core/drivers/CourseV10Driver.ts#L49-L64)。这适合改一份实现，单张卡片改两个字无需复制整套组件。保留[统一文档写入、历史和范围约束](../ARCHITECTURE_CONTRACT.md#component-platform-contract)，让网页点选、源码编辑和 AI 继续使用同一份作者数据。

## 2. 四类外部证据各能回答什么

| 问题 | 实际能取得的证据 | 还缺什么 |
| --- | --- | --- |
| 现在点中谁，为什么这个颜色生效 | DOM 节点、几何、匹配规则、继承和计算结果 | 只改此处还是改主题，原文件在哪里 |
| 生成程序中的位置来自哪 | 构建时源码映射、模板插桩所记的文件与位置 | 同一行运行多次，哪次对应当前对象 |
| 当前是哪次渲染 | React 或 Vue 组件实例、上下级、参数和状态 | 下次挂载怎样认出它，是否可以改上游 |
| 这个值由哪个字段提供 | 有查询来源信息时可得文档及字段路径 | 同一字段反复出现时要改哪些展示，所请求的修改是否有可用写入方 |

### 2.1 Chrome DevTools 与 ECMA-426

**运行现场。** Chrome 的 [nodeForLocation](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/DOMModel.ts#L2280-L2286)把坐标交给浏览器，拿到当下的节点。文档更新时，[documentUpdated 和 #setDocument](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/DOMModel.ts#L1917-L1945)重建节点表并清理相关撤销记录。[getMatchedStyles](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/CSSModel.ts#L387-L437)取得行内样式、匹配规则、伪元素、继承、关键帧等信息，[CSSMatchedStyles](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/CSSMatchedStyles.ts#L1030-L1055)还会追踪变量。[计算值](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/CSSModel.ts#L1181-L1205)与[按样式表区间写声明](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/CSSModel.ts#L242-L264)是不同操作。[官方示例](https://developer.chrome.com/docs/devtools/css/issues)也展示了简写、继承与被覆盖的声明。

**保存边界。** [PersistenceImpl](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/models/persistence/PersistenceImpl.ts#L85-L117)为网络资源和本地文件建立联系并监听工作副本，[syncContent](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/models/persistence/PersistenceImpl.ts#L200-L239)才负责同步内容。[Chrome 中文工作区文档](https://developer.chrome.com/docs/devtools/workspaces?hl=zh-cn)要求保存 HTML 时使用 Sources，Elements 中编辑的 DOM 不能这样保存。[Local Overrides](https://developer.chrome.com/docs/devtools/overrides)可以在重新加载时替换网络响应，受文件种类和源码映射等限制，不能把 DOM 中的改动送回生成这些节点的业务代码。

**从代码找到代码。** [ECMA-426 第一版，术语与第 5.1 节](https://ecma-international.org/wp-content/uploads/ECMA-426_1st_edition_december_2024.pdf#page=10)的映射段允许只有生成列，或再带源文件索引、原始行列，可再有名字索引。JS/CSS 生成列按 UTF-16 码元计数。即使包含原文，也没有当前列表记录或写回方法。[TC39 后续草案第 12.1 节](https://tc39.es/ecma426/)的 `GetOriginalPositions` 返回列表，允许没有可用结果。与第一版分开看。

- Chrome 的 [findEntry](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/core/sdk/SourceMap.ts#L321-L351)会找不晚于目标位置的映射点，针对范围映射另有插值，`findEntryExact` 会另判断精确性。[反查脚本位置](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/models/bindings/CompilerScriptMapping.ts#L239-L262)可从同一来源得到多个位置。[CSS 位置映射](https://github.com/ChromeDevTools/devtools-frontend/blob/f6be347b3375b8ef6bc7815bd85accf438b19c33/front_end/models/bindings/SASSSourceMapping.ts#L87-L129)也必须先有当前样式表和映射。
- **推断。** 从 `.card { color: var(--accent) }` 找到原始 SCSS，甚至准确到对应字符，也不能判定用户要修改 `--accent`、卡片组件还是这个标题。一次循环执行一百遍，即使所有字符都能精确映射，那行模板仍只有一份。可以用映射缩小候选范围，真正写文件时再让该格式的解析器确认具体节点、属性和当前内容。不要把整个计算样式复制成行内值，否则当前宽度、继承和主题可能被固化。

### 2.2 React DevTools

1. [injectInternals](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-reconciler/src/ReactFiberDevToolsHook.js#L50-L77)在全局钩子可用时注册渲染器。[onCommitFiberRoot](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/hook.js#L292-L313)跟踪已经提交的根，交给对应渲染器处理。[挂载与释放时的映射](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L297-L322)连接宿主对象和最近的开发工具实例。[从宿主找实例](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L5324-L5336)可能返回父级虚拟实例或空值，[反向找宿主](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L5231-L5251)可得到多个节点，也可能已卸载。框架组件边界和视觉对象边界未必一致。
2. [getSourceForFiberInstance](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L7993-L8017)优先找创建方来源，找不到时尝试从栈提取位置，仍可能失败。[getPathForElement](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L7869-L7935)用名称、键、索引等尽量恢复选择。[React 中文文档](https://zh-hans.react.dev/learn/rendering-lists)明确说明键只需在兄弟间唯一，组件也不会把 `key` 作为普通参数收到。
3. [overrideValueAtPath](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-devtools-shared/src/backend/fiber/renderer.js#L7162-L7229)按组件和属性类型分派，非 Fiber 实例会提前返回。协调器的 [overrideProps](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-reconciler/src/ReactFiberReconciler.js#L784-L793)写待处理参数并安排更新，[overrideHookState](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-reconciler/src/ReactFiberReconciler.js#L708-L731)直接修改 Hook 的运行状态。[注入分支](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-reconciler/src/ReactFiberReconciler.js#L864-L895)只在开发构建提供这两个覆盖函数。不能由此推断生产环境完全看不到组件，也不能把开发时能改值推广为发布时能持续修改。
4. **与果铃直接相关的反例。** React DOM 的 [precacheFiberNode](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/react-dom-bindings/src/client/ReactDOMComponentTree.js#L94-L110)已有可选的内部映射分支，该分支只在开发模式把私有键同时写到节点上。所查[公共开关默认关闭](https://github.com/facebook/react/blob/bd1b10d8245dafb4aa78bd459ea546464fd0faa0/packages/shared/ReactFeatureFlags.js#L171-L180)，不能据此断言当前用户构建已经失效。它说明果铃扫描私有字段可以增加命中机会，持久修改不宜依赖该字段始终存在。

**推断。** 改完 `pendingProps` 没有同步改父组件取数、数据库或 JSX。下一次父组件重新传入商品名时可能恢复原值。更可靠的接入点是软件在可控制的渲染代码中，读到该商品和目标部位时就应用本处修改。

### 2.3 Vue DevTools 与独立的构建插桩实例

- Vue [渲染器](https://github.com/vuejs/core/blob/c38f697f17840716c2ce6cdaba26ed7853b1c1e3/packages/runtime-core/src/renderer.ts#L734-L746)在开发或启用生产开发工具时给节点附加组件关联，[组件事件](https://github.com/vuejs/core/blob/c38f697f17840716c2ce6cdaba26ed7853b1c1e3/packages/runtime-core/src/devtools.ts#L103-L142)带应用、组件编号、父编号和实例。[DevTools 记录表](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/registry.ts#L249-L297)根据应用及当前实例建索引。[组件拾取](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/component-inspector.ts#L332-L375)尝试节点上的父组件信息并向上寻找。Vapor 路径还有[单独的节点索引](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/component-inspector.ts#L250-L269)，原因之一是条件和循环可以换节点而没有对应开发工具事件。
- [components:editState](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/handlers/components.ts#L312-L379)按组件、分区和路径编辑，也通知插件。[getEditableSectionTarget](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/state/edit.ts#L7-L26)区分 props、data、setup、computed，Vapor 的只读 props 没有这个写入目标。[writeEditableValue](https://github.com/vuejs/devtools/blob/97b1e757ba4344faf67ea2c02b1344fe756790a5/packages/kit/src/runtime/state/edit.ts#L140-L177)可改 ref 或响应式对象。这些语句会改变当前应用，业务自己的监听器也可能因而执行。不能拿它们当成无副作用的草稿预览或工程撤销。
- **独立开源实例** [vite-plugin-vue-inspector](https://github.com/webfansplz/vite-plugin-vue-inspector/blob/65ce7c79703465839ad532a26d32022b296e97b3/packages/core/src/index.ts#L164-L197)只在符合条件的开发服务器启用。它的[模板处理](https://github.com/webfansplz/vite-plugin-vue-inspector/blob/65ce7c79703465839ad532a26d32022b296e97b3/packages/core/src/compiler/template.ts#L30-L74)能按语法树插入 `data-v-inspector` 并生成新映射。其[编译后处理](https://github.com/webfansplz/vite-plugin-vue-inspector/blob/65ce7c79703465839ad532a26d32022b296e97b3/packages/core/src/index.ts#L236-L293)在适用的客户端代码中查找特定虚拟节点工厂调用，借合成映射找原始位置，再包一层记录函数。无位置、未识别的工厂及部分渲染路径不会进入这条分支。[recordPosition](https://github.com/webfansplz/vite-plugin-vue-inspector/blob/65ce7c79703465839ad532a26d32022b296e97b3/packages/core/src/client/record.ts#L65-L85)用弱引用把参数对象关联到文件行列，[getElementsSamePosition](https://github.com/webfansplz/vite-plugin-vue-inspector/blob/65ce7c79703465839ad532a26d32022b296e97b3/packages/core/src/client/record.ts#L147-L168)甚至专门查同一位置生成的其他元素。

**推断。** 选中一个循环项时，软件可以知道它和哪些兄弟来自同一模板，反而应据此警惕改模板的影响范围。构建插件可以替人补位置，需跟随具体编译器变化。不应要求 AI 给每个元素手填身份。这里的独立插件不能代表 Vue DevTools 必然装有该能力。

### 2.4 Sanity Content Source Maps

这里追踪的是**查询结果中的值**。服务器在查询时就知道如何从文档得到结果，这比从屏幕文字猜测来源多了一项关键条件。服务端实现未从公开客户端代码证实，下列结论限于[产品文档列明的查询范围](https://www.sanity.io/docs/visual-editing/content-source-maps)及开源消费者。

1. [请求与响应](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/data/dataMethods.ts#L108-L178)在启用隐写标记时请求 `withKeyArraySelector`，按需加载编码器。[walkMap](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/csm/walkMap.ts#L9-L44)能同时携带数组项的 `_key` 和当前位置。[resolveMapping](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/csm/resolveMapping.ts#L7-L41)先找精确路径，再找最近有映射的父路径并保留后缀。[resolveEditInfo](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/csm/resolveEditInfo.ts#L12-L50)从文档表和路径表解析来源，遇到 `literal`、`unknown` 等则不产生该编辑入口。
2. [encodeIntoResult](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/stega/encodeIntoResult.ts#L11-L49)只处理能指向文档值的字符串。[默认过滤](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/stega/filterDefault.ts#L3-L39)跳过网址、日期和一些系统字段。[编码器](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/stega/stegaEncodeSourceMap.ts#L60-L115)将编辑链接编码进字符串。也可以[把定位信息放入显式属性](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/core-loader/src/encodeDataAttribute.ts#L12-L43)，适合图块等没有直接文字的对象。[官方排障说明](https://www.sanity.io/docs/visual-editing/troubleshooting-visual-editing)提醒字符串比较、构造 URL 仍可能要移除隐写字符。对任意外来工程，不宜默认修改业务字符串。
3. [findSanityNodes](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/visual-editing/src/util/findSanityNodes.ts#L129-L180)识别属性和文字中的信息，[控制器](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/visual-editing/src/controller.ts#L486-L543)随 DOM 变更更新登记。[点击的实际动作](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/visual-editing/src/ui/Overlays.tsx#L140-L157)是向编辑端发送聚焦消息。另有[数组拖动分组](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/visual-editing/src/util/findSanityNodes.ts#L307-L340)和[按键找到数组项、删除再插入的操作](https://github.com/sanity-io/visual-editing/blob/afaa5118d9d87e50b287ab16ea00136b4bed800f/packages/visual-editing/src/util/mutations.ts#L89-L127)。这些是有明确数据结构的移动能力，不能证明普通拖拽可以自由改变坐标。
4. [applySourceDocuments](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/csm/applySourceDocuments.ts#L14-L77)以缓存中的源文档更新查询结果里的已知值，属于正向预览。真正写源还要走[独立的修改请求](https://github.com/sanity-io/client/blob/155f4dc1ea0fc7fce6fb2f49334f96a90cc1e8fc/src/data/dataMethods.ts#L770-L793)。能追到一个字段也不保证能反解拼接、汇总、筛选或由多个条件共同决定的文字，详见[官方来源与编码限制](https://www.sanity.io/docs/visual-editing/visual-editing-client-stega)。

**推断。** 果铃最值得借的是在读数据时留下来源、用稳定键跨越排序、把来源带到展示部位。无法靠引入 Sanity 客户端给没有来源信息的普通请求自动补齐字段。一个字段渲染三次可以共用同一条来源，但三次展示需要分别修改。

## 3. 设计推演，同一商品同时出现在三个地方

假设 `products` 中记录 `p17` 的标题为“海盐”，同一记录用于推荐栏、商品列表和详情页标题。两个列表复用同一个 `Card` 模板，各自以 `p17` 为键，均属合法。即使 DOM、React、源码映射和数据来源都可用，下列判断仍需由软件完成。

| 用户动作 | 需要辨认的对象 | 建议写入与复原 |
| --- | --- | --- |
| 在推荐栏原位改成“海盐·限定” | 推荐栏这一处调用、该列表中的 p17、标题部位 | 仅此处的显示文字。保留原商品关联，移除本处改名时恢复当时最新的商品标题 |
| 把商品正式改名为“海盐晶” | 当前数据集内 p17 的标题字段 | 有确切写入入口且获准时改源。未单独改名的展示同步更新，推荐栏仍保留人工名称，可见“本处已单独命名” |
| 将推荐栏的 p17 整张卡向右拖 36、向上拖 12 个画布单位 | 同一展示的卡片整体 | 仅记相对正常布局落点的位移。默认保留原占位，不改数组、同级间距或详情框。重排和脱离布局另有明确操作 |
| 调整所有商品卡的标题颜色 | 对应的共享样式或组件定义 | 只在明确要求共享修改时改共同声明，避免把其他使用相同主题变量的页面一起染色 |
| 将“海盐 3 袋，共 48 元”中的 48 改为 42 | 计算结果，可能来自单价、数量、折扣等 | 在展示文案中可只改本处说明并标清脱离计算。编辑真实金额时列出已知输入供选择，不能悄悄改成 14 元单价，更不能让展示替代结算值 |

### 3.1 怎样把这一次修改再找回来

**在能控制构建的项目里，软件为第一次需要独立修改的地方保留必要身份。** 推荐栏与商品列表若来自同一 `List` 函数，身份要落到两次调用所在的父级用途。若同一商品在推荐栏内又可重复，则使用推荐条目本身的稳定键，再关联商品字段。商品 ID 在这里可以标识来源，却不足以标识条目。

1. **点击时**从当前宿主拿节点、部位和框。已有原生实例、静态文本区间、作者记录优先用于各自能解释的属性。必要时由编辑构建在模板的使用处和最终元素处记录来源，渲染后把真实宿主、当前键值和部位关联起来。异步渲染尚未提交的候选不占用选区，节点卸载后丢弃旧引用。
2. **第一次落笔时**若为独立静态文字，直接改那段原文。若共用模板却只改一处，优先使用已有实例属性。缺少局部入口时，在可控源码里为目标展示自动补一个可独立取值的位置。例如原表达式是 `item.title`，软件让推荐条目先读本条的可选标题，没有才取 `item.title`。区分“改成空字符串”和“取消单独命名”。遇到不能改写的模板，也可在渲染时读取工程中的本处修改，前提是播放时还能认出该处。两者对同一修改只选一个保存位置。
3. **拖动时**只更新预览，不逐帧解析源文件。松手时将屏幕位移换算到布局父级的坐标中，把这次修改和所需的局部结构调整合为一条历史。原动画已经控制变换时，需要独立的几何入口或由软件调整局部结构，避免覆盖动画。多根组件、传送到其他容器的内容不能只移动碰巧排第一的 DOM 根。[画布研究](E02-canvas.md)详述可操作边界。
4. **重排、重写与恢复时**按稳定条目和用途重新绑定。排序不改变条目，视图变窄则从重新排版后的落点计算人工位移。换主题不抹掉局部命名。AI 将 `article` 换成嵌套容器时，软件按保留的调用与部位继续应用修改。若 AI 确实删除该用途，或合并成无法区分的两个候选，保留未能归位的修改及原对象说明，给用户指出位置重新指定，不按名字或最近坐标套到别的记录。
5. **保存和交付时**保留原工程、已经采用的源改动和仍需生效的本处修改。存在稳定的源内表达时，不再额外维护第二份有效值。运行节点、调试器 ID、源码行列索引和当前高亮均可重建。撤销一条本地操作只动该操作涉及的属性。跨越外部数据服务时，远端写入与本地历史不天然原子，不能把撤销本地显示称为撤回已经提交的外部数据。

**迁移到工作簿时也适用。** 例如一列销售额同时驱动原表、图表、标题和交互卡片。图表柱的颜色属于该系列或数据点的样式，卡片拖动属于该处几何，标题的显示单位属于格式。只有“把华南本月实绩改成 42 万”才需要追到工作簿中的相应记录和可编辑输入。若来源是求和公式，不能把结果覆盖成常量。若筛选后顺序会变，也不能把当前第三根柱永久绑定到第三行。软件要沿现有表、系列及公式引用找到当前关系，缺少稳定业务键时说明能维持的范围。此例为设计类比，没有验证工作簿连接。

以上仅要求软件在需要保存分歧的部位能连续认出对象。无须给每个 DOM 节点永久编号，更不要求作者或模型交一张映射表。AI 在用户选中时只需知道“推荐栏的海盐卡标题，改这里，保留商品原名和人工位置”。编号、当前工程版本及源码上下文由工作台掌握。

### 3.2 何时仅靠观察根本分不出来

把两个同名同图、没有可观察标识的条目互换。交换前后 DOM、文字、像素、模板位置都能完全相同。“总改屏幕第二格”和“跟着刚才那条记录”在下一次更新后要求不同结果。只读这些观察量的程序收到相同输入，不可能始终给出两种正确答案。更精细的截图或更高的模型置信度也不产生缺失的身份。

**可执行的替代方案**取决于能改哪一层。能控制数据就给原条目补稳定键，能控制调用就把该处实例参数独立出来。只能控制宿主时仍可自由移动或裁切稳定的外层对象。若用户要固定某个展示槽位，可明确选“始终改这一格”，说明换条目后修改会留在该格。以上都不能成立时，可以保留运行原件并提供用户主动选择的独立可编辑副本，事先说明哪些联动不能保留。不能把一次 DOM 临时修改报告成可冷开的实例修改。这一极限属于无可识别信息、不能调整来源的外来程序。默认创作应在构建阶段主动保住可独立操作的部位。

## 4. 编辑版可见，发布后还有什么

| 环境 | 已知条件 | 果铃的建议处理 |
| --- | --- | --- |
| 静态 HTML、CSS、SVG | 原文和浏览器解析结果可对应，脚本也可能在之后改写页面 | 能直接改源码就保留正常源格式。运行后另有真实控制者时转到相应属性或局部展示，不用保存整棵 DOM |
| 本地 React 或 Vue 工程 | 可在原构建链中做编辑期转换。第三方插件可能不给映射，或编译的工厂形式不匹配 | 按实际可识别的文件和部位增强。调试索引用于拾取，影响成品的实例值或渲染处理由正常构建消费。按需扩到其他框架 |
| 只有生产包或运行地址 | React 的部分调试写入依赖开发构建。Vue `esm-bundler` 的[生产开发工具开关](https://cn.vuejs.org/api/compile-time-flags)默认关闭。即使有 map，资源也未必是本地可写原件 | 默认以现有可访问的页面和宿主为准。项目副本上的编辑、服务端正式数据变更和线上部署三者分别说明。缺少调试信息不阻碍可识别部分的编辑 |
| 服务端渲染并由客户端接管 | [React hydrateRoot](https://zh-hans.react.dev/reference/react-dom/client/hydrateRoot)要求初始输出匹配。[Vue 接管代码](https://github.com/vuejs/core/blob/c38f697f17840716c2ce6cdaba26ed7853b1c1e3/packages/runtime-core/src/hydration.ts#L147-L165)在适用构建中建立节点关联，[不匹配处理](https://github.com/vuejs/core/blob/c38f697f17840716c2ce6cdaba26ed7853b1c1e3/packages/runtime-core/src/hydration.ts#L954-L969)明确有只检查、不修正 DOM 的情形 | 能控制两端时让两端消费相同的有效值与标记。只控制客户端时，先在外层绘制选框，待相应区域接管后再绑定和预览。流式区块尚未就绪时不抢先改其 HTML。只有客户端修改的路径仍可能存在首屏闪变 |
| React Server Components 或依赖后台的页面 | [React 官方实例](https://react.dev/reference/rsc/server-components)表明客户端可只收到服务端组件的输出，SSR 还可作为另一步生成初始 HTML | 要改服务端字段，需有源工程或受支持的数据写入入口。可以单独交付前端局部展示修改，但不能承诺把缺失的服务端程序从浏览器还原，也不能把需服务运行的工程默认算成离线单文件 |

**对运行成本的推断。** [果铃现有刷新](../../../src/components/web/authoringDom.ts#L564-L573)会重读 React 范围，[DOM 观察](../../../src/components/web/authoringDom.ts#L779-L793)也能触发后续处理。建议先复用已有路径。可控构建优先在有关部位更新时同步引用，只在选中或失效后补查昂贵的来源。遇到持续动画或虚拟滚动再测具体开销。源码显示遍历存在，没有证据据此认定已发生明显卡顿。

**发布时只带上让修改生效的部分。** 预览中用于定位的源码路径、开发工具桥接及调试属性应可移除。已保存的实例名称、人工几何和它们必要的运行逻辑必须继续存在。能折叠进普通源码的就随正常构建交付。对动态页面，打印和静态导出应以目标状态下已经生效的结果为准。动态交互能否保留另按载体说明。

## 5. 最有价值的下一步验证

建议未来获准后，优先扩展[已有 React 同文用例](../../../tests/unit/webAuthoringDom.test.ts#L43-L81)，只增加能区分两条技术路线的变量。把完全相同的 `p17` 同时放进两个同构列表，再增加一处共享标题。只改推荐卡的文字和位置，先撤销、重做位移。调换顺序、换容器结构并更新源标题，再保存重开，用不加载开发工具的交付构建查看。随后在作者工程清除单独命名。

- **成功标准**是只有推荐卡保留本处名称和相对位移，其他展示出现新源标题，单独撤销位移不影响改名，清除本处命名可看到最新源标题。
- **能改变决策的失败**包括同一键误伤另一视图、结构变化使绑定消失、关掉调试工具后丢改动。分别追查用途身份、部位传递和发布消费者。若现有记录足以通过，就无需额外引入一套框架集成。若仅特定路径失败，先给那条路径补来源或局部写入能力。
- **上限对照**只须去掉最后一个可辨识的条目键并使两条记录完全对称，确认不会把“第二格”冒充“原条目”。只有进入服务端渲染支持时，再补一次首屏到接管后的目标连续性检查。

这项验证尚未执行。它可以检验共享源码、独立展示与发布一致性能否共存，不能单独证明全部外来工程可逆，也不能证明模型的创作质量已经提高。
