[返回研究总览](README.md)

# E07　能把画面交给人继续改的默认技术栈

**路线 C 值得优先用于新建的通用 HTML。** 最有价值的约束是让软件从第一次生成就知道「这句话属于哪张卡、谁决定位置、改哪份数据能让连线一起变」。大部分页面直接用语义 HTML、CSS 和 SVG，有重复状态、复杂交互或现成应用框架时沿用 React 等工程。果铃为常用专业任务提供可计算的实现，给人保留直接操作。为所有内容强制使用一种组件树、所有代码只能经参数面板修改，都会损害这条路线。

这个判断不依赖老工程兼容成本。即使从零开发，**让运行中的每个像素都能恢复成作者意图**仍然不现实。反过来，要求模型先给每个像素定义编辑协议也会浪费模型最有价值的设计能力。最先解决的是一组可检验的具体操作。

| 今天的动作 | 明天必须保住的事实 | 单凭什么还做不到 |
|---|---|---|
| 点中第三张卡，只改它的标题 | 记录 B 换到第一位后，仍是 B 的这个标题被修改 | DOM 顺序、共享模板编号、同名文本 |
| 拖动一张卡离开原位 | 保留人工位移和原来的阅读次序，改列宽后从新的自然位置计算 | 拖放排序、直接替换 CSS 变换 |
| 拖动一幅图中的结点 | 图中流量不变，边能跟上新位置，读数一致 | 单改结点的像素位置 |
| 看运行中的空状态并修改提示 | 只改空状态，载入成功后正常展示，同一状态能再进入 | 一张提取的设计稿或一次运行快照 |

**证据范围**　检索与核对日期为 2026-12-14。下文「源码」指逐处核读的公开实现或本地实现，「官方」指操作说明、公开 API 和规范，「讨论」只提供个案线索。商业产品没有登录实测，开源项目没有重跑。凡写为「推论」「建议」「待验」的内容均为本章判断。源码链接固定到所读版本，不代表所有发行版一致。未做新的作品实验或模型调用。

## 1　商业产品把编辑责任分给了谁

### Figma Design 的 Code layers 可以先进入运行状态，再改画面

**官方。** [Code layers in Figma Design](https://help.figma.com/hc/en-us/articles/44193259600535-Code-layers-in-Figma-Design) 将功能标为开放测试。可从网页捕获、提示或仓库开始，在画布里点 Play 进入某个界面。打开代码编辑器，在 Browser 页切到 Edit，单选或多选元素，属性面板随元素类型和生成方式提供颜色、边距、文字样式等。修改会积在聊天输入框上方，按 Apply 后由智能体把更改应用到代码层。官方还提示有时要重新加载才能看到更改。

提取设计有三种入口，整页当前状态、局部元素、录制一段操作的多个帧。[官方工作示例第 4 步](https://help.figma.com/hc/en-us/articles/44929331150999-Workflow-lab-Code-layers-and-Specs) 用调整后的帧作为参考，要求智能体保留既有交互，再播放复核。**可见状态可以帮助作者指定修改目标，文档没有证明帧里的每个变化都有唯一的源码逆操作。** 例如空列表中的“新增”可能同时来自多个分支复用的按钮，改当前帧无法自动决定是否改其他分支。

[Git 接入和运行要求](https://help.figma.com/hc/en-us/articles/44220165255063-Use-Git-with-Figma-Make-and-code-layers) 区分仓库副本、分支、拉取请求和单次上传。仓库要求是可运行的 Web 应用、有入口和构建命令，受私网、私有 npm 包等限制。文档还区分实时开发服务和画布或历史版本可用的缓存预览。另一个产品 [Figma Sites 的 React 说明](https://help.figma.com/hc/en-us/articles/43639024392855-Working-with-React) 确认代码组件可由一个或多个 React 组件渲染。Sites 的[工具对照表](https://help.figma.com/hc/en-us/articles/31242787286935-Use-design-tools-in-Figma-Sites)仍把 Design 栏的 Code layers 标为不支持，与 Design 专页冲突。本章关于 Design 的判断采用具体操作专页，不把两种产品的操作互相套用。

**对果铃的推论。** 保留“先运行到目标状态，再暂停交互并点选”的入口。状态线索、真实画面、选区一起交给人或 AI。对能定位的文字与几何直接由软件提交。只有要改程序逻辑或缺少确定映射时，才值得让模型依据画面改源码。缓存图可以帮助等待和定位，不能证明当前版本已经启动或交互有效。

### Builder.io 的两条工作流需要分开判断

**官方与讨论。** [Projects 的 Design、Interact、Code](https://www.builder.io/c/docs/projects-editing-modes/) 支持在实时画布修改样式，显式按 Apply Visual Changes 同步到底层代码。开发设置另有[安装命令、开发命令、热更新、设计模式解析根元素或 iframe](https://www.builder.io/c/docs/builder-code-project-settings)。[2026-06-12 的论坛回复](https://forum.builder.io/t/edit-mode-without-ai/16286) 将当时 Fusion 的应用步骤描述为智能体转译。该说法仅作个案，不能据此断言每种改动都调用模型或如何收费。

**官方与源码。** Builder Content 的 Visual Editor 有另一条明确的内容写入与渲染路径。以下定位 Builder 开源 SDK 共享源 `1f52404`，不推测 Projects 的内部算法。

1. 开发者[登记组件和 `inputs`](https://www.builder.io/c/docs/custom-components-setup)，Gen 2 示例把它们传入 `<Content customComponents={...}>`。要在两列里分别插入孩子，[官方示例](https://www.builder.io/c/docs/custom-components-children)给每个 `Blocks` 传父块和不同的 `path`。[Blocks 渲染实现](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/components/blocks/blocks.lite.tsx#L21-L65)把路径传给容器，逐块传递上下文。知道组件名字不足以确定子内容应写到哪一列。
2. [Data 页](https://www.builder.io/c/docs/data-binding-overview)支持条件、数据绑定和重复。[编辑连接代码](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/components/content/components/enable-editor.lite.tsx#L180-L207)分别接收内容更新和根状态更新。[evaluateBindings](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/functions/get-processed-block.ts#L25-L47)在副本上计算表达式，专门把绑定的 HTML `id` 写到 `properties.id`，保留 Builder 的 `block.id`。由此可以区分作者块身份、元素属性和本次计算结果。
3. [getRepeatItemData](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/components/block/block.helpers.ts#L63-L128)求值集合，逐项注入 `$item`、`$index` 和别名，复用去掉 `repeat` 的同一个块。[两处重复渲染](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/components/block/block.lite.tsx#L334-L386)都把索引传给 `generateKey`。[生成的属性](https://github.com/BuilderIO/builder/blob/1f5240406110c69fa0ae6fb62364d7c8ab54c348/packages/sdks/src/functions/get-block-properties.ts#L42-L62)含 `builder-id: block.id`。所以这条渲染路径的块编号只能指回模板。它本身没有给出重排后仍可靠的业务记录地址。这也不能反推整个商业编辑器没有其他识别手段。

**对果铃的推论。** 两种工作流共同提示先分清修改的对象。改标题可能改一条数据、一个出现位置，或一份共享组件。点击应先识别当前出现位置，修改一处默认只影响这一处。若要改共用数据，界面须让人知道其他哪些地方会跟着改变。

[Builder 的设计系统索引文档](https://www.builder.io/c/docs/component-indexing)还描述了发现和分组组件、生成分组 MDX、供代码生成使用的做法。它解决“有什么现成的东西”，仍需要上下文和映射判断。文档中的准确率没有给出与本任务相同的样本和口径，不能当作自动选用率、质量或节省 Token 的证据。

### Framer 的强项在于组件作者能决定哪些东西值得直接改

**官方。** [Code Components](https://www.framer.com/developers/components-introduction)在画布、预览和网站渲染 React 组件。[Property Controls](https://www.framer.com/developers/property-controls)由作者用 `addPropertyControls` 指定可见属性，`ComponentInstance` 可以连到另一个画框，和数组组合可传入多个实例。文档提醒代码创建实例时仍要处理默认值。[实例节点 API](https://www.framer.com/developers/reference/plugins-component-instance-node)把组件标识、控件值、尺寸、位置和旋转分别列出，支持通过 `setAttributes` 修改控件值。这是很好的“共用定义、各自调参”例子，未证明任意 React 内部元素会自动变成可编排的层。

- **尺寸与运行。** [Auto-Sizing](https://www.framer.com/developers/auto-sizing)允许宽高分别选内容适配、固定、两者可切换及初始偏好。[RenderTarget 与 useIsStaticRenderer](https://www.framer.com/developers/components-reference)区分画布、导出画布、缩略图、预览或线上。对持续动画，官方建议用静态渲染钩子，避免绘制中分块错帧。这可以借给缩略图和打印，交互预览与动态交付仍须播放真正的效果。
- **数据。** [Fetch](https://www.framer.com/help/articles/how-to-use-fetch/)可将公共接口结果用于文字和组件属性，列表和大集合另走 CMS。[CMS 变更说明](https://www.framer.com/help/articles/issues-with-code-components-accessing-the-cms/)明确记载，原先从子组件私有属性读取集合的做法已失效，集合也不再是原来的数组。运行时能读到的内部结构仅宜作辅助线索。
- **交付证据冲突。** 同标 2026-09-15 更新的[自托管说明](https://www.framer.com/help/articles/can-i-export-my-website-to-html-and-self-host-it/)否认提供静态网站包，[数据迁移说明](https://www.framer.com/help/articles/porting-your-data-from-framer/)却称发布结果可下载迁移。未核实同一套餐、同一入口的实机结果，故不据此判定自托管能力。对果铃应分别说明可下载哪些文件、离开编辑器能否独立运行、还能否改作者工程。

## 2　从开源实现追到写入点

### GrapesJS 0.23.6 的价值与边界恰好都能在本项目对照

版本取自果铃的 [package.json](../../../package.json#L156)。以下均读 [v0.23.6](https://github.com/GrapesJS/grapesjs/tree/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21)，没有将开发分支的修订算入当前依赖。

| 具体机制 | 源码与产品意义 |
|---|---|
| 正式保存 | [Editor.storeData / loadData](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/editor/model/Editor.ts#L940-L965)聚合可存储模块，再分发项目数据。[官方存储指南](https://grapesjs.com/docs/modules/Storage.html#project-data)说明，只依赖导出 HTML/CSS 恢复其项目会遗失信息。这针对采用 GrapesJS 作为作者模型的应用，不妨碍果铃以 HTML 源码为正式输入。 |
| 导入和运行 | [ParserHtml](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/parser/model/ParserHtml.ts#L427-L450)在未允许脚本时移除脚本节点，并可拆出样式交给 CSS 解析器。[组件脚本指南](https://grapesjs.com/docs/modules/Components-js.html)说明脚本运行在画布 iframe 中，`script-props` 把指定值传给脚本，属性改变可重跑脚本。普通外来应用的依赖、初始化和运行状态不应靠重建这种脚本来恢复。 |
| 拖动 | [Editor.getDragMode](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/editor/model/Editor.ts#L1088-L1108)读取组件或编辑器模式。[ComponentDrag](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/commands/view/ComponentDrag.ts#L282-L360)区分写定位和写 `translateX/Y`，过程与结束使用不同的 `partial` 或 `avoidStore`。变换路径按空格拆串，找指定函数并用 `parseFloat` 取数，最后写整数像素。可借鉴过程预览与最终提交分离。 |
| 列表 | [ComponentDataCollection](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/data_sources/model/data_collection/ComponentDataCollection.ts#L171-L258)按集合建立首项和后续符号实例，后续项设 `locked: true, layerable: false`，赋逐项上下文。[toJSON](https://github.com/GrapesJS/grapesjs/blob/2bdeda85b82b8b9ceae42fd6558cbbcae5ec2d21/packages/core/src/data_sources/model/data_collection/ComponentDataCollection.ts#L297-L304)的 `components` 只保留首个子项。模板和数据可以重建整列，但单独挪动某个生成实例还需要额外保存其作者意图。 |

**直接可推导的反例。** 在 `transform: rotate(90deg)` 末尾追加 `translateX(30px)`，局部 X 已随旋转指向下方。另一个例子中，若把 `translateX(50%)` 读成数字 50，再按像素写回，宽 300 的盒子原本相对自身平移 150 像素，这时会跳动。两个问题都无法通过简单开启库的平移模式解决。这里是对代码与 [CSS 变换规范](https://www.w3.org/TR/css-transforms-1/#transform-rendering)的推演，未复现为果铃界面缺陷。

**果铃已经有两条值得保留的实现。**

- [createHtmlGrapesProjection](../../../src/renderer/documentFiles/html/htmlGrapesProjection.ts#L8-L96)关闭库的存储、历史和快捷键，将源地址附在临时模型上，收拢样式与结构移动命令。脚本、行为属性和部分嵌入内容不进入这个结构投影。[HtmlStructureEditor](../../../src/renderer/documentFiles/html/HtmlStructureEditor.tsx#L87-L123)通过 `html-preview.edit-source` 提交。[已有测试](../../../tests/unit/htmlGrapesProjection.test.ts#L32-L75)检查源脚本保留、局部写回、重放不二次写入。结构编辑的 `move` 特指父级与次序改变，不能拿它充当画布的自由移动。
- [HtmlSourceEditService](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L159-L237)对适合的目标添加或复用作者锚点，写入几何等记录，按文档版本提交。[authoringDom](../../../src/components/web/authoringDom.ts#L509-L560)读取基础变换，结合原点计算人工增量，[prepareHtmlSourceEdit](../../../src/shared/html/htmlSourceEdits.ts#L194-L252)处理精确源编辑和已有覆盖的关系。尤其要留意[同名变换属性的处理](../../../src/shared/html/htmlSourceEdits.ts#L159-L165)，对 `translate` 的直接修改会退出既有平移覆盖。下一代若要保证“AI 改基础样式，人的移动仍在”，须将改基础样式和明确重置人工位置区分开，不能仅凭属性同名推断意图。

[readReactScopes 与 scopeOf](../../../src/components/web/authoringDom.ts#L292-L340)能读取提交树上的 React key、部分 props 中的 ID 和 DOM 数据属性，作为定位线索。[重复文字与图片的用例](../../../tests/unit/webAuthoringDom.test.ts#L43-L83)覆盖换会话、倒序、清空和恢复记录、重新挂载。这个用例使用真实 React 渲染和内存中的作者记录，未走完整文件保存、桌面进程冷开和发布。私有 Fiber 字段也没有稳定公开契约。建议把它保留给外来工程辅助识别，受控新稿优先使用已有数据主键和软件能重建的来源关系。

### Puck 把原位文字精确写回一个属性，也暴露了代价

**源码与官方。** [InlineTextField](https://github.com/puckeditor/puck/blob/5fed009ce8e18b71dd402f41f8050139688db9f3/packages/core/components/InlineTextField/index.tsx#L17-L116)收到组件 ID 和属性路径，监听输入，读出文字，经 `setDeep` 写相应路径，再 `resolveAndReplaceData`。它只在悬停或聚焦时启用可编辑状态，处理点击以免直接触发外层动作。[编辑期组件容器](https://github.com/puckeditor/puck/blob/5fed009ce8e18b71dd402f41f8050139688db9f3/packages/core/components/DraggableComponent/index.tsx#L525-L568)还给元素附加定位标记和 `position: relative`。这些选择具体解决“拖的是对象，还是在选字”，也可能改变绝对定位后代的参照。

[文本字段文档](https://puckeditor.com/docs/editor/api-reference/fields/text)提醒，启用 `contentEditable` 后，编辑器中原来的字符串会变成对象，正式渲染中仍是字符串。例如一个标题组件先调用 `title.trim()` 算长度再显示，直接替换参数类型就会破坏该逻辑。果铃宜在最终显示文字的地方建立编辑映射，让正在运行的业务代码继续拿到原始类型。

[resolveComponentData](https://github.com/puckeditor/puck/blob/5fed009ce8e18b71dd402f41f8050139688db9f3/packages/core/lib/resolve-component-data.ts#L47-L126)会按改动、触发来源、父级和根节点求值，合并返回属性并处理插槽子项。[动态属性说明](https://puckeditor.com/docs/editor/data-and-rendering/dynamic-props)明确指出，插入后异步解析再改数据可能在撤销栈体现两次。对果铃，自动计算属于这次插入的结果时，应只保存输入，派生结果随当前版本重算。若计算改变了作者真正采用的内容，则纳入相同操作或明确的后续修改，防止用户撤销一次只撤掉半个结果。

### 阿里低代码引擎解释了为什么自动读取 props 还不够

**中文一手资料与源码。** [物料扩展文档](https://github.com/alibaba/lowcode-engine/blob/f6305c2284950d79b9729781f081f24f113de345/docs/docs/guide/expand/editor/material.md#L110-L119)明确指出，源代码可生成初始描述，但界面分组、顺序、专用设置器等通常要额外设计。[ComponentMeta](https://github.com/alibaba/lowcode-engine/blob/f6305c2284950d79b9729781f081f24f113de345/packages/designer/src/component-meta.ts#L237-L255)递归收集 `liveTextEditing` 并指向具体 `propTarget`。[SettingField.setHotValue](https://github.com/alibaba/lowcode-engine/blob/f6305c2284950d79b9729781f081f24f113de345/packages/designer/src/designer/setting/setting-field.ts#L263-L299)遇到已绑定的变量，会分别处理表达式和样例值。普通值可只改变 `mock` 并保留原表达式。[渲染器](https://github.com/alibaba/lowcode-engine/blob/f6305c2284950d79b9729781f081f24f113de345/packages/renderer-core/src/renderer/base.tsx#L552-L655)另行求值循环、条件和作用域，创建带 props 的实际组件。

这给出两个可转用的判断。第一，软件可从已知文字字段自动获得普通编辑，图中拖一个折点、图片保留哪张脸等操作要由专业实现提供几何和语义。第二，预览样例、实际数据、作者指定的显示例外要区分开。用户在折扣表里改了“八折”，若只改样例而实际结算仍取原数据，必须说清楚改的是展示还是计算。为此无需引入该项目针对多平台物料流通的[整套协议](https://github.com/alibaba/lowcode-engine/blob/f6305c2284950d79b9729781f081f24f113de345/docs/docs/guide/design/specs.md#L5-L36)。

## 3　为路线 C 作最强论证

以下均为**设计建议与待验推演**。判断 C 能否胜出，关键看新建时掌握的数据关系，能否持续减少模型和人要做的工作。

### 技术选择只约束软件可以负责的部分

| 创作内容 | 软件默认怎样做 | 何时改用别的实现 |
|---|---|---|
| 普通文章、页面、演示与标题 | 文本、段落、图片、按钮用 HTML，排版用真实 CSS。软件准备字体、资源、视口、预览、可编辑锚点与保存。模型可直接写 CSS、HTML 或给出普通内容 | 已有标题编辑器的原位文本、样式分段或编组更强时保留其作者数据与编辑器，呈现使用同一对象的投影，不再额外维护一份可写 HTML 标题 |
| 自由形状、连线、信息图 | SVG 路径、分组和文字适合独立选择。源自数据的图用专业库求布局，把图元指回数据或手调参数 | 大量高频粒子、着色器和 3D 用 Canvas、WebGL 等。可直接改图层位置和效果参数，粒子内部要有真实命中与语义才作为独立对象 |
| 局部开合、步骤与反馈 | 优先沿用浏览器已有行为或很少的普通 JS。现有原生题目若含判定、复位、联动等可直接复用 | 多视图状态、数据循环、既有组件库或需要服务的应用可使用 JSX/TSX 与原框架。新建 React 工程可由软件准备 Vite，已有工程沿原命令和依赖运行 |
| 既有外部项目 | 先按原方式运行。按能证实的关系逐步获得节点、字段、移动和局部改码能力 | 核心交互来自外部服务、语法变换或私有渲染器时，整项目保真优先。让人实际编辑可定位的边界，并保留源码和重新绑定入口 |

控制点在**创作发生时已经存在的信息**。模型写一个标题，无需另外生成 ID、控件清单或资源台账。软件处理普通文本节点、可确定的源位置和真实渲染尺寸。已有插槽保留父级与槽位，列表沿已有记录主键编址，专业计算在输出图形时顺便带回可重建的对象对应关系。模型若直接写了独特的 SVG 或效果程序，就按它的实现接入，不为“命中已有能力”而强行替换。

### 软件怎样在模型没听说过某项功能时用上它

先分清能确定的工作和需要作者选择的工作。拖动图中的结点，选区已能指出它所在的图、对应记录和布局实现，软件直接调用那幅图的连接更新逻辑。手工换图，已有裁剪框、焦点和替换素材尺寸就能算出新取景。此类工作无需检索工具目录，也无需让模型确认算法。

首次创作时还没有对象。可从当前委托中明确的动作、素材的实际结构、现有项目依赖出发，只取能处理这类输入的实现。例如用户已选定起讫和吨数三列，明确要求用带宽表现流量，软件就能调用后述布局。若同一组数既适合展示流向也适合按仓库比较，决定要表达哪种关系属于主创。只需把“按流向还是按仓库”这个内容问题留给主创，不应把图形库全表放入上下文。若意图仅隐藏在模型内部或已写完的任意程序里，没有可靠证据就不自动替换。

这条路线有一项实际维护成本。每接一种专业实现，都要决定它能接受哪些普通输入、哪部分参数可手改、改动后哪些输出必须一起更新。先将这些判断留在已有组件或库的调用处。若一项封装只能省去一行库调用，却要求新增一套特殊语法和编辑器，就沿用原库。若它能替人重算一整组互相关联的几何、数据和命中区，才值得加入默认实现。

### 推演一　同一张卡经过文字修改、自由拖动、改版和发布

1. **生成时。** 两列 React 卡片来自同一段 `items.map`，B 在“推荐”和“结果”中各出现一次。用列表出现位置、数据集及 B 的稳定记录键、组件内标题这几项已有关系定位字段。作用域在多次出现时才增加区分。[React 的 key 只需在兄弟中唯一](https://react.dev/learn/rendering-lists#rules-of-keys)，排序下标和随机键不能保证下一次仍是 B。可控的本地静态数据缺键时由软件生成持久身份并随源记录保存。外部只读流没有稳定键且两项不可区分时，仅当前出现可确定，换批后保留原修改供重绑，禁止静默套给下一条。
2. **改字时。** 双击推荐区 B 的标题。若来源是该处独占的字面量，直接改源。若同一值有多处消费者，默认记一项显示例外，并允许明确选择“改数据中的标题”或“改全部卡的样式”。若改的是数据，计算和其他引用同一数据的视图随之更新。编辑态只拦截目标交互，试运行时按钮仍执行原动作。
3. **移动时。** 普通拖动改变位置，保留占位和其他卡片的自然布局。排序走独立手柄。把屏幕上的起点与当前点通过同一父坐标映射的逆变换换算后相减，叠加按下时的作者偏移。例子中父级放大两倍，向右拖 60 屏幕 CSS 像素，记录的是父坐标右移 30。松手只提交一笔，取消恢复。重排后 B 仍相对新自然位置偏移 30。
4. **改版时。** AI 改列宽或 CSS 旋转，重新求自然位置，按原作者偏移合成。明确要求“回到自动位置”才删除偏移。若 AI 替换唯一目标，尽量在同次源码改动里保留关联。旧目标消失且无唯一对应时，保留人工修改、原目标线索和重新指定能力。未经确认不要改到最像它的另一张卡。
5. **交付时。** 保存作者源和必要的例外，不保存另一棵实时 DOM。编辑、冷开、播放和导出对同一目标采用相同合成顺序。若外部脚本会重建元素，则发布包仍需相应的最小运行支持。单页静态截图无法检验这一点。

**代价与边界。** 独立 CSS 变换按[平移、旋转、缩放、原 transform 的顺序](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/transform)合成。它能保留原占位，也可能产生新的层叠上下文、包含块和滚动范围。[规范列出不可直接变换的行内盒等例外](https://www.w3.org/TR/css-transforms-1/#terminology)。因此不能统一给所有元素外包一层或改写一个样式。受控内容可让基础布局、人工变换和内部动画各自在合适的盒上工作。真实裁剪祖先阻挡跨区移动时，需在有效的外层坐标中重建放置并保留占位、事件和阅读关联。把截图浮在上面无法保住点击与焦点。任意外部程序中若换父级会重置 React 状态、破坏选择器或事件，跨裁剪移动仍待验证，不能宣称已解决。

### 推演二　模型不知道 d3-sankey，用户仍能移动图中的每个结点

用户已有一张“来源、去向、吨数”的表，希望展示各仓库的物资流向和每条流的占比，还要能移动中转站。模型只需决定叙事、重点流向、颜色及标注层次，给出“以带宽表示吨数，突出经过 B 的路线”这样的普通表达。以下假设软件能从明确的任务、选表和列含义触发既有图形实现。

- **第一次成图。** 只有流向、权重和计量单位均明确，且图为有向无环时，才适用这个示例。软件把数据引用转换为临时结点和边，使用稳定 ID，调用 [d3-sankey 0.12.3 的布局](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankey.js#L65-L87)。该函数[把源和目标改为对象引用](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankey.js#L126-L154)，要在临时副本上计算，避免污染表格。以同一比例尺计算[结点高度和带宽](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankey.js#L211-L223)，渲染 SVG，文字标注、重点样式和配色仍可独立设计。
- **用户拖动 B。** 实时给 B 的 `x0/x1` 与 `y0/y1` 同加位移。[`update`](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankey.js#L39-L80)只按现有带宽重算连接端纵向位置。再按[连接路径生成器](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankeyLinkHorizontal.js#L3-L15)读取新横坐标并重绘相关边，同时移动命中区和标签。松手只保存 B 的位移。单独平移 SVG 形状会使边留在原地，只调用 `update` 也不会自己改画面。
- **用户改吨数。** 此时要重新运行完整布局，恢复每个仍存在的手调位移，然后更新连接和标注。读数与百分比来自同一表的同一版本，百分比须明确以出库量还是总量为分母。改图名或色彩不必重算流量。若表格是工作簿，工作簿维护原数和公式，图只引用范围或表、列及记录身份。
- **不适用时。** [循环会抛错](https://github.com/d3/d3-sankey/blob/bb7233ea0004669878d922e55fe83084ef3cb555/src/sankey.js#L157-L190)。退货回流要保留边，改用支持环的布局或直接画有向连线，不能删回流冒充成功。拖到上游可能出现反向穿越或重叠，`update` 不处理避障，软件仍需让人调路径或提供明确的重新布线动作。输入只有三列而用户没说要表达流向时，不能自动把任意表格改造成桑基图。

**由此可以区分两种增益。** 发现库名可以让模型少查资料。真正省去的是排布、带宽计算、连接跟随、命中、数据联动和下一次修改所需的代码。上例的库函数确有源码支持。自然语言意图能否可靠触发、相比模型手写是否更美、更快、消耗更低，尚无本阶段实测。无法判定的新颖表达仍由模型设计，自由代码保留。

### 推演三　原生标题加原创背景和程序效果

保留原生标题的文字、字形格式和原位编辑。独立 SVG 背景可排在下面，效果程序读取标题的实时轮廓或边界及作者给的色彩、方向、节奏。改字时自动重算遮罩，改背景时不重置文字，改特效时不要求改标题。若模型已写出独特着色器，可把其真实参数映射为直接操作。没有明确含义的常量不能仅按变量名推断为“强度”。纯装饰层不应抢走标题点击，图层列表仍可选中效果。打印按明确的时间点渲染，播放使用实际时钟。成本是字体就绪、坐标同步和效果重算。发生文字转路径后字体或字符信息丢失，单靠结果轮廓不能恢复原位文字，所以保留文字源至关重要。

## 4　C 能赢在哪里，又会输在哪里

| 在同一成功标准下比较 | C 的优势 | 足以改变选择的反例 |
|---|---|---|
| A　继续扩展现有原生体系 | 新表现可直接用 CSS、SVG 或 JS，免去为每种视觉新造专属配置 | 已有原生题目、文本和演示控制若操作成熟，改写为低层代码只会增加工作，继续用 A |
| B　任意源码优先，再反向理解 | 新建时已有记录、插槽和专业参数，能避免事后从相似画面猜来源 | 外来项目有复杂构建链、业务服务或精心调好的程序时，按原栈运行并逐步定位更好 |
| D　不同粒度采用不同作者表示 | 内容、组件与程序若可由同一份 Web 源及专业数据直接表达，统一选择与写回更容易 | 原生编辑器确有独特价值、局部专业引擎有自身可编辑格式时，允许按对象各有来源。强制转换会丢失编辑深度 |
| C 自身的失败条件 | 高频计算和联动能被稳定承担，模型能继续自由设计 | 需要模型为每个元素声明属性、槽位、ID 和更新规则，或仍要人手写专业实现才能联动时，封装没有兑现价值 |

**建议先验证一个有机会否定 C 的小切面。** 获批后在独立工作树复用现有重复项用例的结构，加一个绑定流量表的 SVG 图。让人对 B 改一个出现位置的标题、任意拖动、切换排序，让 AI 或等价的源码变更改列宽，再改吨数。观察位置、命中、连线、读数、撤销和正式重开是否一起成立，最后在实际交付载体检查同一次操作。先用固定输入检验软件行为，未通过就定位是身份、几何、数据还是运行问题，毋须批量创作。固定输入通过也仅能证明软件链路。模型是否能在未告知库名时触发它，必须另有真实模型证据。

如果只能移动外框、修改需要反复调用 AI、更新数据会覆盖人工位置，或者发布后失去联动，就不能将该专业封装列为默认深度编辑能力。若能做到，下一项投入应由真实任务中重复发生的专业计算和编辑困难决定，无需预建上千份协议。

