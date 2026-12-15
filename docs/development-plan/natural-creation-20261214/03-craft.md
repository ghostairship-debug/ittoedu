# 03　专业能力怎样自己生效

[总览](README.md) · [判断依据](01-decisions.md) · [动笔前](02-first-draft.md) · [工程取舍](04-product.md)

**每一项专业能力都要有一个确实知道如何使用它的地方。** 图表知道哪些字是刻度，字体引擎知道字形的留白，工作簿知道公式的来源，浏览器知道哪些节点正在共享一条路径。这些信息一旦被压成一张图或材料摘要，就很难从外面再猜回来。

下文标出已有能力、前例和推演。算例只用来解释方法。没有运行实验、修改软件或重新验收历史工程。

## 1　同一项专业改进怎样惠及所有同类稿件

### 一个真实对照

果铃已有的《回收观察看板》缩到 570 × 145 后，绘图区只剩 45 像素高。五个刻度的相邻文字纵向重叠 9.75 像素。共享渲染器根据可用空间改用原刻度中的 0、3、6，重叠消失。作者项目和素材未变，原报告记录了保存及离线冷开复验。见[原始读数](../../../output/layout-names-20261108/native-chart-tick-summary.json#L24)、[保全记录](../../../output/layout-names-20261108/postfix-author-preservation.json#L2)和[原报告](../../../output/layout-names-20261108/FINAL_REPORT.md#L35)。

同轮工作中，作者即使有重排工具，仍然做了 27 次外框输入、写了 91 个数，未采用该工具。两条记录的问题不同，不能相减估算节省。但足以说明“存在可供作者调用的能力”和“作品在用这项能力”需要分开核实。[历史记录](../../../output/layout-names-20261108/FINAL_REPORT.md#L57)

### 一个目前还接不好的数值范围

[果铃坐标轴](../../../src/shared/nativeChartView.ts#L183)估算宽度时保留两位小数，[生成刻度](../../../src/shared/nativeChartView.ts#L344)也按两位小数舍入。假设作者明确把范围设成 0 到 0.004，空间够放五个刻度。五个原值是 0、0.001、0.002、0.003、0.004。按该分支计算，刻度值全会变成 0。**这是静态推导，未在产品中复现。**

完整解决办法取决于已知事实，作者无需知道算法。

1. 先保留轴域、单位、精确原值与作者指定的数字格式。未指定精度时，按最终刻度间距求可区分的有效位数。参考 [D3 的步长](https://github.com/d3/d3-array/blob/main/src/ticks.js)与[格式精度](https://github.com/d3/d3-scale/blob/main/src/tickFormat.js)。不能把 0.004 自作主张改成 0.4%。
2. 用实际最终字串、字体和框测量，优先保留原刻度。挤不下时对少量疏密选择重新求精度和宽度，避免“先按短标签算够宽，再显示长标签”。若作者手定格式会导致同名刻度，保留决定并指出具体冲突。
3. 标签与点相撞，可以借 [Vega 的占用检测](https://github.com/vega/vega/blob/main/packages/vega-label/src/LabelLayout.js)和 [ECharts 的拖动与引线更新](https://github.com/apache/echarts/blob/master/src/label/LabelManager.ts)。只调整允许自动移动的标注，已拖的位置优先。Vega 部分放不下的标签会透明，必读的解释不能复制这一取舍。
4. 若图表已有标题、图例和摘要，利用它们本来的文字。不能为解决视觉拥挤自动删掉一条结论。[现有图例](../../../src/shared/nativeChartSvg.ts#L81)中的估宽与截短适合优先复核。

新的知识来自专业算法和真实失败稿。把它写到画图的地方，每份同类图都能用上。**若作者交的是一张任意手绘 SVG，软件没有理由认定其中五条线是坐标轴。** 让作者拿到与其工作簿真实关联、可直接使用的现成图表，才有机会使这套能力进入首稿。

## 2　专业排字怎样从一行普通中文开始

作者只写 `<h1>《二号站台》（修订版）</h1>`。其中 `》（` 的字面留白可能相加。相邻标点、开行标点、标题断行、字形光学尺寸和整体字号是不同问题。

- [中文排版需求](https://www.w3.org/TR/clreq/#h-adjustment_of_adjacent_punctuation_marks) 描述了相邻标点的挤压。[CSS Text 4 草案](https://www.w3.org/TR/css-text-4/#text-spacing-trim-property) 与 [W3C 实际对照](https://www.w3.org/International/articles/styling/inline-space.en#punctuation_sequences) 表明不同引擎的默认行为需要区分。
- [Blink 的字体检测](https://chromium.googlesource.com/chromium/src/+/884a87eca099f473d635911b9c7c89441c46feb2/third_party/blink/renderer/platform/fonts/shaping/han_kerning.cc#404)会看语言、方向和字形。[相邻处理](https://chromium.googlesource.com/chromium/src/+/884a87eca099f473d635911b9c7c89441c46feb2/third_party/blink/renderer/platform/fonts/shaping/han_kerning.cc#233)还要区分已有字体能力，避免重复修正。果铃不宜在浏览器已经做完的地方再手工减一次字距。
- 在新作自有主题里，短标题允许自动排版时，可先用真实字体和原字号测量，再针对溢出的开标点试行首处理，或在多行短标题上尝试[均衡换行](https://developer.chrome.com/docs/css-ui/css-text-wrap-balance)。后者不会收窄容器，带边框的标题反而可能显空。手动换行、字距、错落排版和画面里具有特殊效果的字应保留。
- 果铃有[文字测量分支](../../../src/components/text/render.ts#L103)和[布局应用](../../../src/components/text/render.ts#L124)。[实测 HTML 转原生文字](../../../src/main/workbench/contentApply/application/professionalHtml.ts#L167)默认固定，不能据此声称所有普通网页标题都已适配。外部已完成网页也不应因导入被全局改样。

这种工艺可以提升首稿细节，不能替作者决定哪三个字最该强调。[旧稿观察](../creation-architecture-20261214/E03-leverage.md#L117)里，均衡换行曾把“二号”拆开。能确定词组时就保护既有不换行关系。没有依据时，不能把“行长更齐”当成全部质量。

另一个零专属写法的收益是目录。果铃的 [Markdown 解析](../../../src/shared/document/markdown.ts#L348)产生标题层级，[导航消费](../../../src/renderer/components/ComponentNavigationOwner.ts#L424)与[阅读目录](../../../src/player/componentPlatform/flowToc.ts#L29)已有按可见标题组织入口的逻辑。普通网页阅读模式可以沿既有标题和锚点提供可关闭的目录，图片到达后重新定位，手动滚动即释放。不要把自动目录写入每份成品或与作者已有目录重复。这里是源码线索，未做整链复验。

## 3　用一条曲线承担三种专业关系

作者画一条航线，在同一条路径上放地名，再让船沿线移动。标准 SVG 已能表达全部关键关系。

| 普通创作内容 | 原有执行者 | 果铃还能接手的工作 |
|---|---|---|
| 一条有曲率的路径 | 浏览器解释几何 | 路径节点与控制柄、变换坐标、复制和拖动 |
| [沿线文字](https://www.w3.org/TR/SVG2/text.html#TextPathElement)引用该路径 | 浏览器计算文字位置 | 显示文字起点手柄，改字保留路径，改路径时一起预览 |
| [沿线运动](https://www.w3.org/TR/SVG11/animate.html#AnimateMotionElement)引用同一路径 | 浏览器计算运动 | 在同一画面编辑时长、方向、起点，改路线时同步运动 |
| [多个实例](https://www.w3.org/TR/SVG2/struct.html#UseElement)使用同一艘船 | 浏览器复用图形 | 挪一艘只改使用处，改船形可动共享定义，只改某艘内部时派生局部定义并改指向 |

这既保留了作者的标准写法，又能让用户像在矢量编辑器中一样直接动手。当前果铃[网页属性面板](../../../src/renderer/documentFiles/html/HtmlElementInspector.tsx#L33)与[属性定义](../../../src/shared/html/htmlElementProperties.ts#L8)覆盖有限，表中的专业手柄属于提案。浏览器已经做掉的运动插值不能记成果铃节省的工作。

有一个更强也更容易偷换的例子。已处于沿路径重复对象的编辑中，路径、物件、数量和朝向都已确定，软件可按弧长等距计算位置和切线，用普通实例出图，参考 [Paper.js](https://github.com/paperjs/paper.js/blob/78e453f00956f7c6619ab37215e689ad14686f91/src/path/Path.ts#L2310-L2380)。若只有空白网页上的“让船队像候鸟一样归港”，关系并未确定。若模型为享受该能力必须学会构造路径排布指令，仍有协议。可复用真正已有的排布、由用户的图形编辑动作提供关系，或让作者自由写程序。仅有三条相似船形时，[PatternSketch](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/iui14.pdf#page=4)一类方法可以试排，不能独自确定剩余数量与范围。

## 4　一份工作簿如何真正驱动四处内容

两行记录分别为 1 次成交、2 次访问与 9 次成交、10 次访问。

- 取两行比例的平均值为 70%。
- 先合计再相除为 10 ÷ 12，约 83.33%。
- 若作者写的是 `=SUM(T[成交])/SUM(T[访问])`，总体口径已经存在。若只有“转化率”列名，两种解释都成立。[Excel 结构引用](https://support.microsoft.com/en-us/excel/using-structured-references-with-excel-tables)说明引用如何随表格变化。

软件可以在原有表格、引用图表、已绑定的标题读数和网页展示之间复用同一结果。表格保留原始精度，显示层分别格式化。网页只在明确关联下获得数据。用户更正一笔成交后，从原表重算，沿已知关联更新图、数字和交互。**可更新的数值和需要重新判断的句子必须分开。** “本月 83.3%”中已绑定的数字可更新。“连续三个月增长”是一段结论，若未建立计算条件，改数后只能指出需要复核的具体位置。

果铃[工作簿图表读取](../../../src/main/workbench/office/xlsxChartInspection.ts)已区分单元格引用与图内常量，不能从数值碰巧相同推出绑定。既有查询已按月求和，图表不能再按另一粒度求一次和。没有图表时，可用 [Observable Plot 的自动选型](https://github.com/observablehq/plot/blob/main/src/marks/auto.js#L13-L72)产生可选视图。月份和顺序编号都可能递增，编号未必值得连线。[Voyager 2](https://idl.cs.washington.edu/files/2017-Voyager2-CHI.pdf) 支持扩大数据探索范围的价值，不能据此宣称自动找到了叙事重点。

这一条也是提高创意上限的实质路径。**先让作者看到这份表真实存在的两种结果和各自口径，作者可能据此写出“同一份账，为什么有两个答案”。** 不能要求每张表都寻找反转。这里之所以能在动笔前算，是因为原表里存在同口径的可加计数和对应比例，或已有两种公式。任意两列数字不能随意相除，不能把没有依据的计算塞进创作上下文。

## 5　开放程序的边界在哪里

专业编辑可以一次只接一项实际操作。用户想改单元格里的字，没必要先把网页改造成整套原生表格。

- [GrapesJS](https://github.com/GrapesJS/grapesjs/blob/dev/packages/core/src/dom_components/model/ComponentImage.ts#L156-L158) 能从普通图像节点识别图片，[视图](https://github.com/GrapesJS/grapesjs/blob/dev/packages/core/src/dom_components/view/ComponentImageView.ts#L77-L92)提供换图。[ProseMirror](https://github.com/ProseMirror/prosemirror-model/blob/master/src/from_dom.ts#L217-L230)把祖先上下文纳入匹配。[Lexical](https://github.com/facebook/lexical/blob/main/packages/lexical-code-core/src/CodeNode.ts#L143-L179) 对代码呈现用的表格可优先采用代码语义。看到标签可以打开编辑能力，不能保证能无损重建整份原稿。
- [Tiptap 表格](https://github.com/ueberdosis/tiptap/blob/main/packages/extension-table/src/table/table.ts#L272-L297)默认输出会组织列和表体。多分区、合并、复杂表头有自己的[关联语义](https://www.w3.org/WAI/tutorials/tables/)，简单改字要保留这些关系。能改字、能增列、能重排一行和能重写整表是四种不同能力。
- [General Translation 的 JSX 处理](https://github.com/generaltranslation/gt/blob/85e92bae67703eb2c2ee198caee5f95b9b15d8be/packages/compiler/src/processing/jsx-insertion/processCallExpression.ts#L158-L239) 给出了区分固定文字与动态内容的思路。`还剩 <b>{n}</b> 件` 可以整句编辑而保护变量。`format(n)` 返回的字面显示没有同等的可写性。即使像 [Babel](https://github.com/babel/babel/blob/017fbdf955113a449136c7be8cc99011675f45e4/packages/babel-traverse/src/path/evaluation.ts#L185-L199) 那样能算出 `(record(), '揭晓')` 的值，也不能用新的常量替掉整个表达式，否则记录动作消失。
- [Vite](https://vite.dev/guide/assets.html#new-url-url-import-meta-url) 可以处理部分可分析的资源路径，任意运行时地址仍有限制。果铃[资源分析](../../../src/main/workbench/htmlImport/javascriptClosureProof.ts#L398)和[资源消费处改写](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L1048)已有相关思路，尚不能外推为任意程序都可逐件回写。
- 已用 [Konva](https://github.com/konvajs/konva/blob/b836e3c6a0cdda3995e67a6f8a3acf62213e270b/src/Stage.ts#L404-L418) 的画布可利用场景对象和命中关系。纯 Canvas 的一组像素或绘图状态不足以证明哪几笔是一艘船。三维和游戏也需实际对象、相机坐标及可持久修改的来源。工程只保留运行结果时，不应宣称关闭重开仍能逐件改。

**用户操作应该一致，能力依据要诚实。** 选中、拖动、改字、替换、撤销可以共用交互。每项修改仍应回到负责该关系的原件。无法确定动态程序的真实写入处时，保留可用程序与能够独立操作的外层，明确尚未实现内部持久编辑。不能把整页拖动算成里面每一件都能拖，更不能用静态截图凑成覆盖率。
