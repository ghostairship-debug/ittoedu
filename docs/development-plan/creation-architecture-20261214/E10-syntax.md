[返回研究总览](README.md) · [画布操作的现有证据](E02-canvas.md) · [AI 与软件交接](E04-authoring.md)

# E10　从画布改一个字，怎样只写对那一处源码

**建议保留作者的原文件，用解析器找位置，用实际渲染确认实例和影响范围，最后只替换必要的原文。** 编辑器可丢弃并重建语法树。跨重开需要保留的是作者修改、它属于哪个对象的哪个属性，以及原文件本身无法表达的少量实例差异。常规改字、拖动、换图均不需要模型选择解析器或提供坐标。

最值得先做的是把当前 HTML 已有的局部替换延伸到 CSS 声明值和内嵌数据叶子，再解决动态列表中“一条数据”和“一次展示”的区别。现有代码已有三方合并，直接补充影响本次操作的语义判断。跨文件改名可按需接 TypeScript 语言服务。缺少性能或语言覆盖证据时暂缓引入第二套增量语法树。调试协议可以辅助定位，不参与普通创作。

以下以 2026-12-14 工作区源码、留存验收和上游源码为依据。第一节区分当前产品事实与已跑过的案例。第二至六节引用外部实现并给出设计判断。最后一节是尚待验证的推演。本次未运行程序、创作实验或安装依赖。

## 1　当前果铃已有一条适合继续发展的写入路径

| 现场 | 已核实的行为 | 能沿用什么，哪里到头 |
|---|---|---|
| 普通 HTML 点字、换图 | [parseHtmlSourceDocument](../../../src/shared/html/htmlSourceParser.ts) 开启 parse5 源位置。[locateTarget](../../../src/shared/html/htmlSourceLocator.ts#L118) 对照纠错后的树、词法区间、章节和解码后的文字。脚本创建或不唯一的目标不取得直接写回地址。[resolveTarget / edit](../../../src/main/workbench/htmlPreview/HtmlSourceEditService.ts#L121) 可另接已经绑定的作者记录。 | 保留“可直接改原文”和“有可用实例绑定”两种证据。预览把手只在当次加载内有效。当前这条直接定位路径主要针对文字与图片。 |
| 修改已选对象 | [applyHtmlSourceEdit](../../../src/shared/html/htmlSourceEdits.ts#L72) 按原文区间替换，属性尽量沿用原引号。显式移动结构时搬原文。 [prepareHtmlSourceEdit](../../../src/shared/html/htmlSourceEdits.ts#L195) 能重定位部分作者记录，退出被新值取代的覆盖。 [mapHtmlAuthorFieldTarget](../../../src/core/tools/ToolTargets.ts#L187) 对 AI 持有的地址另核对旧值范围、作用域、锚点及上下文。 | 有条件地接续同一字段。把原文剪切到另一父节点属于结构操作，不能拿来实现普通自由拖动。外部程序整段重写后仍要重新认定身份。 |
| CSS 与脚本数据 | [inspectHtmlSource](../../../src/shared/html/htmlSourceStructure.ts#L89) 识别内联样式规则和 JSON 数据块。[样式修改](../../../src/shared/composition/inlineStyle.ts#L41) 避开引号、括号和注释内分隔符，却会删除该属性全部旧声明再追加。 [数据修改](../../../src/shared/html/htmlSourceEdits.ts#L102) 经 JSON.parse 后更改路径，再 stringify 整个数据块。 | 对“重设此属性的全部定义”可用。针对单个声明或数据值的编辑可能破坏回退项、声明顺序、数字字面量和未改行排版。 |
| GLX 组件源码 | [stringCarrier](../../../src/core/components/authoring/sourceAuthorText.ts) 用 Babel 识别字符串及无插值模板。[authorSpotEdit / authorSpotEdits](../../../src/core/components/authoring/componentAuthorEdits.ts#L165) 核对旧值、区分数据与实现，工作区共享时可复制后写入，并更新绑定基线。[liveSourceOwners](../../../src/core/components/compilation/liveSourceReferences.ts#L68) 跟踪工程内活跃来源，入口未写完时保留可能依赖。 | 可复用局改、复制隔离和依赖追踪。一个组件内部通过循环产生的十张卡仍共用一个实现。仅复制组件无法分离这十次绘制。 |
| 输入、历史与磁盘变化 | [plainTextSourceMapping](../../../src/renderer/documentFiles/plainTextSourceMapping.ts) 处理编辑器换行与原文偏移。[documentStateEffects](../../../src/core/documents/documentStateEffects.ts#L40) 接受精确替换，缺失时可退回单段差异，撤销、重做按实际顺序提供区间。 [documentFileSession](../../../src/renderer/documentFiles/documentFileSession.ts#L696) 等输入法合成结束，再按保存基线、当前稿、磁盘稿合并。[DocumentHostService](../../../src/main/workbench/DocumentHostService.ts#L573) 重读磁盘，[DocumentSession](../../../src/core/documents/DocumentSession.ts#L568) 核版本、记录外改历史。 | 保留同一个正式写入者。 [planDocumentSourceMerge](../../../src/shared/document/sourceMerge.ts#L194) 比较 Unicode 标量，合入相同结果，保留重叠冲突。不同字符位置仍可能指向同一个语义属性。 |

**已有的验收边界。** [历史记录](../20261025-html-edit-repair/RESULT.md#L34) 与[留存结果](../../../output/html-edit-repair-20261025/save-cold-final.json) 显示，当时只跑了该文件 19 项中的 1 项。对照[实际断言](../../../tests/integration/g20M23HtmlLightEdit.test.ts#L61)，独立 HTML 字号改为 24px，撤销、重做、保存、新服务重开后在文档环境执行保存的消费代码，相邻段落仍为 12px，按钮可用。这支持作者记录经保存继续起效。它没有验证任意 React 应用、跨文件原子保存或外部重构后的绑定。

## 2　先判定用户修改的是哪一次展示

设首页的“推荐”和“全部”两处都渲染下列同一片段。两处都能看到编号 b 的卡片。

~~~tsx
items.map(item => <Card key={item.id} title={item.title} />)
~~~

| 用户动作 | 软件应采取的写法 | 误判的实际后果 |
|---|---|---|
| 把推荐区 b 标题改为“今晚开放” | 如果只在此处使用的静态字段是唯一来源，改那个字段。两处共用数据时，在推荐区这次调用上按稳定业务键限定标题覆盖。 | 改 item.title 的源数据会连“全部”一起改。把 JSX 表达式换成常量会改整列。 |
| 修改 b 这条记录的正式名称 | 用数据集身份和业务键找当前记录，改名称一次，两个展示自然更新。数据来自远端时，区分本地展示与有写权限的数据操作。 | 改屏幕上的一个 Text 节点会在重新渲染时消失。改本地下载副本不能代表远端已保存。 |
| 将推荐区 b 向右拖 32、向上拖 8 | 限定到该区域、该列表、该业务项和该卡片外框，保留原占位和读序。默认将偏移作用于正常布局完成后的框，坐标换算与组合见[画布分析](E02-canvas.md)。 | 改共享 class 会移走所有卡片。覆盖原 transform 可能切断动画。排序无法表达这次移动。 |
| 全部卡片换字体 | 改共同生效的组件样式或主题输入，保留单项已经明确设置的例外。 | 给所有当前 DOM 节点逐一写覆盖会漏掉以后新增的行。 |

[React 中文文档](https://zh-hans.react.dev/learn/rendering-lists) 说明 key 只需在兄弟节点间唯一，组件不会自动收到 key 属性。所以上例需要调用位置和列表所属对象来区分两个 b，还要确认 key 来自稳定业务身份。数组下标、生成时随机数、当前屏幕序号都不满足这个条件。列表虚拟化还可能让同一 DOM 节点先后展示不同记录。

**建议的默认实现。** 对可控制的创作链，在编译时识别这种有稳定键的重复调用，把源码位置、调用上下文和当前项绑定传给编辑宿主。仅在确有差异时让对应调用读取该项的展示修改。文字在组件可接收的输入位置应用，几何在稳定的外框或现有变换合成处应用。保存、播放和发布共享这段消费逻辑，点选与调试代码可剔除。若作者选择把差异固化进源代码，应在同一事务里移除相应覆盖，保留其他属性。不能让原值、覆盖和一份改过的 DOM 都独立决定标题。

**适用条件与边界。** 新建可编辑列表应由软件为自有数据补足可持久化的行身份。若外来程序只提供两个内容相同、可任意互换的对象，刷新后观察到的文本和结构可能完全相同，而实际身份已交换。任何仅观察这两份输出的算法都会在其中一种情况下选错。此时仍可编辑外层、整组、模板或已确认的数据项。需要保留这一次展示时，可由软件在可控制的列表源中建立可保存的分支或独立副本。若上游是不可写的无键流，只能承诺当前运行中的预览或用户明确选择的静态副本，不能把它当作仍与原程序联动的独立对象。绑定失效时保留修改供重新关联，不默默转给另一行。

## 3　源码工具如何分工

### HTML、SVG、CSS 与内嵌 JSON

**HTML 树定位，原始标记确定写入区间。** [parse5 的位置说明](https://parse5.js.org/interfaces/parse5.ParserOptions.html) 与 [8.0.1 的 _insertFakeElement](https://github.com/inikulin/parse5/blob/v8.0.1/packages/parse5/lib/parser/index.ts#L448-L452) 显示，纠错补出的元素没有原标签位置。例如 [table 解析可补 tbody](https://github.com/inikulin/parse5/blob/v8.0.1/packages/parse5/lib/parser/index.ts#L2802-L2808)，某些表内内容还会[被放到别处](https://github.com/inikulin/parse5/blob/v8.0.1/packages/parse5/lib/parser/index.ts#L808)。可以继续改有确切出处的 td 内容，不要根据 DOM 序号去原文找第几个子标签。

内联 SVG 按 [HTML 解析规则](https://html.spec.whatwg.org/multipage/parsing.html#adjust-svg-attributes)核对命名空间和属性名，例如 `viewBox` 的大小写。独立 SVG 按实际 XML 语法处理。复用[同一个 symbol](https://svgwg.org/svg2-draft/struct.html#UseElement) 时，改变一次 `use` 的位置只影响那次引用。改共用图形的路径则会影响其他引用。若只想改其中一朵花的花瓣，可以复制该定义、重定向这次引用并重绑内部引用，原件仍供其他实例使用。

例如把下文最后的“明天”换成“周五”，只需替换那两个字。整段写回 textContent 会删除强调节点，按解码后长度计算原始位置也会被实体错开。

~~~html
<p title='本周'>A&#38;B <em>🎨</em> 明天</p>
~~~

原位字符编辑需把实体、CRLF、转义和代理对的可见区间映回原始词法区间。映射不连续时按实际文字叶分开处理。跨多个格式段且排版意图不明确时，可以保留段界提供原位富文本编辑。不可仅凭选中的整段文字反推标签。脚本、样式、HTML 属性和普通文本各用对应语法编码。比如内嵌 JSON 的新字符串含 HTML 脚本结束标记时，沿用[现有处理](../../../src/shared/html/htmlSourceEdits.ts#L112-L116)，只对新片段里的小于号作 JSON 转义。

**CSS 要区分“修改指定声明”和“改变当前外观”。** 例如作者明确要调节支持新颜色空间时的亮度。

~~~css
@layer theme {
  .card { color: #135; /* fallback */ color: oklch(55% .14 245) !important; }
}
~~~

只把 55% 改为 62%，保留第一条、注释、优先级和规则顺序。若用户只给推荐区 b 换色，应在该实例上限定影响，不能改这条共享规则。还需知道当前生效条件，其他层、继承变量、响应式条件、动画或过渡都会改变结果。浏览器提供的[计算样式](https://developer.mozilla.org/zh-CN/docs/Web/API/CSSStyleDeclaration)可验结果，无法唯一反推规则。参见 [CSS 层叠顺序](https://drafts.csswg.org/css-cascade-5/#cascade-sort) 和[自定义属性继承](https://developer.mozilla.org/zh-CN/docs/Web/CSS/Guides/Cascading_variables/Using_custom_properties)。

| 选择 | 可直接借用 | 局限和建议 |
|---|---|---|
| 普通 CSS 首选试用 CSSTree | [解析选项](https://github.com/csstree/csstree/blob/v3.2.1/docs/parsing.md) 的 declarationList 适合 style 属性，positions、offset、onToken 可定位值。[Declaration.parse](https://github.com/csstree/csstree/blob/v3.2.1/lib/syntax/node/Declaration.js#L50-L108) 分离属性、值和 important。 | 树会略去部分空白、注释。自定义属性默认可能是 Raw，解析恢复也可能产生 Raw。能确定数值叶才换该叶，整值可定位时允许改整值。当前[锁文件](../../../package-lock.json#L5869) 仅将它列为开发依赖，尚未形成产品写回能力。 |
| 项目已用 PostCSS 或专门语法时 | [Parser.decl](https://github.com/postcss/postcss/blob/8.5.6/lib/parser.js#L195-L295) 保存声明边界、分隔和优先级，[raws](https://postcss.org/api/#declaration-raws) 存部分未规范化的拼写，可沿工程原有语法处理。 | 结构化 value 可能与原字符不同。[Input](https://github.com/postcss/postcss/blob/8.5.6/lib/input.js#L48-L53) 可去掉开头 BOM。回到原字符串核对范围，不对生成的 CSS 或一次插件处理结果直接写回。无需全项目并装两套解析器。 |
| 结构化数据使用带偏移的 JSON 语法树 | [jsonc-parser 的 setProperty](https://github.com/microsoft/node-jsonc-parser/blob/v3.3.1/src/impl/edit.ts#L42-L68) 能单独替换已有值。[withFormatting](https://github.com/microsoft/node-jsonc-parser/blob/v3.3.1/src/impl/edit.ts#L142-L153) 可跳过格式化。 | [findNodeAtLocation](https://github.com/microsoft/node-jsonc-parser/blob/v3.3.1/src/impl/parser.ts#L279-L301) 遇同名键取第一个，[JSON.parse](https://tc39.es/ecma262/2025/multipage/structured-data.html#sec-json.parse) 则以后值覆盖前值。用前者直接写回可能改了不生效的键。JSONC 工具的容错也不使带注释文本自动成为合法 JSON。 |

这里有一个会影响内容正确性的反例。若脚本数据同时含有数字 `9007199254740993` 和标题，即使只改标题，先经 JavaScript Number 再序列化整个对象就可能把数字改为 `9007199254740992`。这个数字超出 [RFC 8259 §6 提到的精确互通整数范围](https://www.rfc-editor.org/rfc/rfc8259.html#section-6)，源文本的其他消费者可能支持高精度。局部修改应从原始值区间出发，别把数据预览对象当成未改字段的写出依据。

### JavaScript、TypeScript 与 JSX

**单文件、已知字段优先 Babel。** [Babel 8.0.7 的 finishNodeAt](https://github.com/babel/babel/blob/v8.0.7/packages/babel-parser/src/parser/node.ts#L94-L120) 记录节点范围。可以用[解析参数](https://babeljs.io/docs/babel-parser)按文件语法取 tokens、注释和原位置。已有的 [parseSourceSyntax](../../../src/core/components/compilation/liveSourceReferences.ts#L12) 针对依赖分析使用 estree 并关闭注释附着，和 [stringCarrier](../../../src/core/components/authoring/sourceAuthorText.ts#L6) 识别的 Babel 字面量形态不同。复用缓存必须区分解析模式，否则一个解析器返回 Literal，消费者却在等 StringLiteral。

把静态 title 属性中的词换掉，可以只改字符串内部，保留引号和原转义。插值表达式、JSX 的换行空白、对象展开后覆盖同名属性、带标签模板的原始字符串都需要判断真实输入。例如果铃能定位 title 所在行，但后面的 props 展开覆盖它，改了该行也不会显示。若表达式来自函数调用，优先找输入参数或给这次展示一个变化。不要运行一遍任意作者函数来猜逆函数。编辑中不完整的代码可以保留并继续输入。Babel 的 errorRecovery 仍可能抛错，仅在受影响的读写范围暂缓结构改写。

**结构变化才考虑 Recast。** [recast.parse](https://github.com/benjamn/recast/blob/v0.23.11/lib/parser.ts#L121-L183) 用 TreeCopier 保留 original 链，[getReprinter](https://github.com/benjamn/recast/blob/v0.23.11/lib/patcher.ts#L162-L236) 比对并重用旧行。经深克隆丢掉 original 或直接把独立的 Babel AST 交给打印器，会失去这项优势。还有两项容易忽视的细节。

1. [解析前会构造展开制表符的输入](https://github.com/benjamn/recast/blob/v0.23.11/lib/parser.ts#L12-L27)。不要把内部节点的数字偏移直接拿去切含 Tab 的作者原文。
2. [括号和 return 后的自动分号插入](https://github.com/benjamn/recast/blob/v0.23.11/lib/patcher.ts#L446-L510) 可能迫使它扩大重印范围。无法复用时会[退回通用打印](https://github.com/benjamn/recast/blob/v0.23.11/lib/printer.ts#L107-L126)。Babel 的 [experimental_preserveFormat](https://babeljs.io/docs/babel-generator) 也只尝试保留位置，[实现](https://github.com/babel/babel/blob/v8.0.7/packages/babel-generator/src/index.ts#L24-L54) 要求原文、retainLines 和 tokens。

提取组件、插入分支等结构调整可在内存中生成候选，确认差异只覆盖必要的父语句、导入和引用。若打印器引入无关重排，优先缩小生成范围或改用原区间拼接，不能机械截掉必要的括号、注释、参数或 import。普通改字无需引入 Recast。该版 Recast 与项目实际 Babel 8 的各语法组合未验证。

## 4　增量重定位要分清三个问题

**字还在哪里，语法是否改变，用户指的是谁。** 这三个问题可以分别答对和答错。一个 id 从 b 改成 c，长度、语法类别和屏幕坐标都没变，原先那一行的人工修改却可能已经失去目标。

### 先用已有的编辑事实

建议在当前作者字符串内统一使用保留实际换行的 UTF-16 半开区间 [起点, 终点)。比如“甲🎨”之后是 UTF-16 位置 3、UTF-8 字节位置 7。后接 CRLF 时，下一个字符在原字符串的位置为 5，在将换行折成一个字符的编辑器里为 4。实际落盘还要沿文件绑定保留编码、BOM 和混合换行。原编码无法表达新字符时，能无损表示的 HTML 文本可用字符引用。其他载体须选择有效的转义或明确转码另存，不能笼统声称所有格式都能无损回存。当前[解码函数](../../../src/shared/html/sourceEncoding.ts)能识别部分声明并提示损失，不足以证明编码往返。

1. **有操作记录时**，用 [sourceEditsFromChanges](../../../src/shared/document/sourceMerge.ts#L8) 和撤销、重做产生的真实替换顺序推进位置。编辑器内可参考 [CodeMirror 的 mapPos 与删除跟踪](https://github.com/codemirror/state/blob/6.5.2/src/change.ts#L118-L139)。若只追踪原来的文字，在起点插入时让起点跟随旧文字向右，在终点插入时让终点停在旧文字之后。若用户正在该字段连续输入，则让本次已确认的插入扩展该字段。端点都还在不能证明内部未变，还要比较相交区间。
2. **只有旧稿和新稿时**，用字符差异找候选。小文件或丢失精确历史时直接重解析。按同一来源、父范围、实例键、属性种类、值来源核对。移动或改名时先沿本次结构命令提供的对应关系，其次用作用域内唯一锚点。相同文案、相似结构、最近位置可帮助用户重选，单凭它们不接续有写权限的旧目标。
3. **准备提交时**，重新取得当前叶及其原始片段。身份与有效输入仍相同，仅引号或写法改变，按新写法重新生成局改。目标已达到同一结果时无需重复写。确有冲突就只保留争议部分等待解决。多个基于同一快照的替换先合并同点插入，再按起点倒序应用。跨步骤更新的范围先转回同一基线，不能把两种坐标直接混排。最后交[原会话的版本检查](../../../src/core/documents/DocumentSession.ts#L359-L373)，不通过时不覆盖新稿。

### 何时加 Tree-sitter

果铃[已按需加载 CodeMirror 的 HTML、CSS、JS、TS 和 JSON 支持](../../../src/renderer/documentFiles/sourceLanguage.ts)。[Lezer](https://lezer.codemirror.net/docs/guide/) 已有增量复用、混合语言和容错解析。它适合快速显示候选。[CodeMirror 的后台树可能只覆盖可视区](https://codemirror.net/docs/ref/#language.syntaxTreeAvailable)，看不到某个引用不能说明不存在。先让当前语法工具在提交时确认所需片段，拖动中不重复解析。

若后续确有大文件编辑延迟，或未打开文件也需要多语言查询，可让 Tree-sitter 只承担相应的后台索引。它的确切使用顺序会影响正确性。

- 记录本次替换的旧起点、旧终点与新终点，含行列。先用 [ts_tree_edit](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/include/tree_sitter/api.h#L476-L510) 将旧树位置对齐，再将它传入下一次 parse。要么重新取节点，要么按 [ts_node_edit](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/include/tree_sitter/api.h#L736-L746) 同步仍持有的节点。内部节点地址不跨重开保存。
- C 接口的偏移单位是输入字节。[Web 绑定](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/binding_web/lib/tree-sitter.c#L81-L115) 会把列和下标从码元转成字节，[输入采用 UTF-16LE](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/binding_web/lib/tree-sitter.c#L214-L220)。同一个中文前缀，在不同绑定中不能照搬数字。
- [get_changed_ranges 的比较逻辑](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/src/get_changed_ranges.c#L314-L360) 关注语法层次。把字符串中的 b 换成 c 可能没有结构差异。刷新范围必须包括实际文字替换、变化的结构及依赖它们的绑定。空删除区间还要清除旧树中已删除的记录。[ERROR 和 MISSING](https://github.com/tree-sitter/tree-sitter/blob/v0.25.10/lib/include/tree_sitter/api.h#L592-L616) 影响目标或识别该目标必需的上下文时，保留草稿，暂停相关结构推断即可。

代价是增加语法包、内存、编码转换和多套语法结果不一致的情况。只在它确实替代某段昂贵扫描时引入。它不能决定浏览器的 HTML 纠错、CSS 层叠或业务键身份。

## 5　跨文件重构和运行调查分开做

### TypeScript AST 与语言服务器协议 LSP

一个实用的判断题是把局部变量 `title` 改成 `heading`，同时保持上传对象的 `title` 字段。原来的简写对象 `{ title }` 可能要变成 `{ title: heading }`。跨模块的导入别名和再导出也可能需要保留外部名称。纯文本全局替换和单文件语法搜索都没有这些语义。

果铃 [package.json](../../../package.json#L175) 指定 TypeScript 7.0.2。本机安装包的 gitHead 对应微软原生实现 2bd066d8。其[根入口与 unstable 导出](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/_packages/native-preview/package.json#L39-L85) 和 [7.0 发布说明](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/) 表明，直接照搬旧版 JavaScript createProgram 示例不适合这个依赖。内部 [AST 节点带 Pos 和 End](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/ast/ast.go#L193-L194)，[转换器](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/ls/lsconv/converters.go#L144-L224) 负责内部 UTF-8 偏移与 LSP 坐标换算。建议按需使用项目匹配的语言服务处理跨文件定义、引用和改名，单文件字面量仍走局部解析。

该版本 [ProvideRename](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/ls/rename.go#L33-L100) 经跨工程逻辑收集引用，[getTextForRename](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/ls/rename.go#L295-L350) 区分简写、解构和别名。值得注意的是，这条实现构造的 WorkspaceEdit.changes **没有文档版本**。文件重命名还有独立的 [GetEditsForFileRename](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/ls/file_rename.go#L27-L39)，会考虑配置和 import。框架生成文件、字符串拼接的资源路径、远端字段和 CSS 选择器并不因此自动得到覆盖。

按 [LSP 3.18](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/) 对接时有四个直接的实现决定。

| 对接点 | 果铃端的做法 |
|---|---|
| [位置编码](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/position.md)与[内容同步](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/textDocument/didChange.md) | 初始化协商编码，默认 UTF-16，行列从零起。将当前未保存稿同步给服务，按收到的顺序逐步应用 didChange 中的变更，记录完成后的文档版本。 |
| [准备和执行改名](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/language/rename.md) | 能力支持时先 prepareRename。仅改卡片标题显示内容时不触发符号重构。确实改共享符号时收集完整影响文件，不把只许改选区的任务悄悄扩到整个工程。 |
| [文本编辑数组](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/textEditArray.md)与[可空版本](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/versionedTextDocumentIdentifier.md) | 同一数组的各范围基于同一原稿，不可重叠。同点多个插入须保留数组顺序。版本缺省或为 null 时，回到请求时的文件快照。某个被改文件没有可核对的基线时，读取后重新求解。 |
| [WorkspaceEdit 的文件操作与失败语义](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/types/workspaceEdit.md) | 按声明顺序处理文件创建、移动和编辑。abort 可能已执行部分操作，undo 也不保证成功。按实际能力声明。先在工作稿内整体验证引用关系并记一次历史，另行区分外部文件写出的结果。 |

外部 IDE 已经执行的文件移动不能再按“准备移动”执行一遍。[willRenameFiles](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/workspace/willRenameFiles.md) 面向客户端发起且尚未执行的改名。外部移动应读取当前事实，重建路径关系，检查仍指向旧路径的引用。没有可靠对应关系时保留未绑定的局改。对外部多文件工程，除非保存实现提供对应保证，不能把内存中一次撤销等同于文件系统原子提交。已有部分写出时记录哪些成功、哪些仍脏，恢复前先核实磁盘，不能覆盖用户期间的再次修改。

### 调试适配器协议 DAP

适合调查“为什么这次按钮点下去，标题变成了另一句话”。已有调试会话且可暂停时，从 [stopped、stackTrace、scopes、variables](https://microsoft.github.io/debug-adapter-protocol/overview.html) 找到这次调用的参数和程序位置，再回到当前源码确认可保存的输入。普通拖动不能依赖暂停程序。

[协议定义](https://github.com/microsoft/debug-adapter-protocol/blob/main/debugAdapterProtocol.json#L3691-L3700)规定正值 sourceReference 必须通过 source 请求读取，只在会话内有效。栈帧和暂停期变量引用的寿命更短。以 [VS Code JS 调试器 onResumed](https://github.com/microsoft/vscode-js-debug/blob/v1.105.0/src/adapter/threads.ts#L1224-L1228) 为例，恢复运行就清除暂停变量。即使支持 [setVariable](https://github.com/microsoft/vscode-js-debug/blob/v1.105.0/src/adapter/variableStore.ts#L1618-L1632)，它也是调用运行容器的 setProperty，不能用作工程作者数据的保存回执。[invalidated](https://github.com/microsoft/debug-adapter-protocol/blob/main/debugAdapterProtocol.json#L699-L720) 是刷新提示，不保证覆盖每次状态变化。调试快照和运行引用均不应进入 GLX 或撤销链。

## 6　外改之后，哪些能自动保留

以下是建议在现有三方合并和[组件读取依赖校验](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1292-L1308)上补足的判断。软件只跟踪这次操作实际用到的条件。文本未重叠是低成本信号，不能单独决定合并。

| 发生的变化 | 应用旧意图前要重新确定什么 | 给用户的结果 |
|---|---|---|
| 标题之前新增一段注释，或单引号换成双引号 | 重算位置和转义方式，同一字段值与来源未变 | 直接把修改落在新稿，保留对方格式 |
| 本地把数量 120 改为 220，外部将 120 改为 125 | 字符差异首尾分离，直接拼接得到双方都没输入过的 225。两个操作却都在替换同一个标量 | 当已知操作意图是设值时，显示“原值 120，你填了 220，外部改成 125”，保留两稿。不要让普通长文整段也按一个标量处理 |
| 拖完卡片，AI 调整 gap、列数，父级仍为同一布局空间 | 重新布局后按同一相对偏移应用一次。普通拖动保留原占位。若换父级或相对坐标系，需通过可求的几何关系重新表达原意 | 字体、间距改变仍保留人工位移。重挂后不叠加第二次。若改的是同一人工位移且结果不一致，只提示这一项 |
| 数据重排、卡片提取成组件、同一调用被复制两份 | 优先用已知重构步骤产生的旧新对应。外部改写缺少对应时查行键、调用范围、字段来源。复制出的同名锚点会造成歧义 | 重排能跟随原项。无法区分的副本保留待关联的修改，允许在画面上选回目标。删除后不自动复活 |
| 目标文件完全没变，别名配置改向另一数据集，或依赖更新改变属性含义 | 重新解析该导入与实际调用。必要时刷新绑定和运行投影。相同路径、同名属性、相同初始显示值都不足以证明同一来源 | 若原绑定仍成立就继续，否则保留原改动，指出变的是数据来源。无关包升级不阻断独立 HTML 改字 |
| 外部样式、字体、媒体条件发生变化，原文字符未变 | 重新求当前生效声明、框和坐标，只有它们被用作修改依据时才重算此次写法 | 可保留文字改动和相对位移。若改的是“当前字号”，不能静默写到已经失效的旧规则 |
| 异步重构到达时用户已撤销、切换文档或停止任务 | 核对请求所属会话、原任务仍可写、目标绑定和相关读取。LSP [允许取消后返回结果](https://github.com/microsoft/language-server-protocol/blob/gh-pages/_specifications/lsp/3.18/specification.md#L344-L362) | 失效结果不写入。单纯改变当前选区也不能把旧请求转到新对象 |

**避免让语义合并变成另一套历史。** 针对正在编辑或已有人工差异的字段，把本次设值、位移或结构操作和受影响的原区间一起交给原会话。普通自由文本继续使用已有字符合并。需要保存的实例差异随作者工程保存，索引、语法节点、行列号和运行句柄可重建。显式改源码时区分“更改基础布局”和“接管已覆盖的属性”，前者保留人工差异，后者只有在同一意图明确时才退出相应覆盖。否则让用户看见两个来源及其当前效果。保存为单文件时只有把差异写进可执行的原文件或一起交付必要的消费代码才算完整，外来工程无法承载时先保留工程可编辑稿并说明原格式缺什么。参见[外来工程与交付](E05-import.md)。

## 7　能改变选型的最小验证

后续若获实施授权，建议依次复用现成材料。每项只验证当前实现引入的真实风险。

1. 用[两栏 HTML](../../../tests/fixtures/html-source-edit/two-column.html)和[现有保存重开路径](../../../tests/integration/unifiedHtmlSourceDeepEdit.test.ts)验证一次局改。针对性加上重复声明、混合换行、实体、精度敏感的无关数字。检查改到的原文片段、邻项、按钮和重开后的效果。若改一项仍重排整块，优先修写出范围。
2. 用同一记录在两个列表出现的场景，改其中一处标题并拖动，再重排和改父容器。保存重开后只跟随原实例，原业务联动仍可用。故意复制锚点或移除键时不误投。这一步决定动态列表何时可以承诺深度编辑。
3. 只有启动跨文件重构开发时，再验证一次改名途中未保存稿变化、依赖改向，以及一个目标文件写出失败。能识别过期结果、保留未写出的稿件并正确说明磁盘现状，才扩大对外部工程的写出承诺。

若前两项已经能在实际作品上流畅完成，不额外接入 Tree-sitter、Recast 或 DAP 来证明架构完整。若失效根因是身份丢失，继续提高解析速度也不会改变结果。
