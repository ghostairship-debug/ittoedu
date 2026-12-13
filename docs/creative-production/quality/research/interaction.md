# 交互与图形｜改一处之后，什么还应该跟着变？

[GLX 制作与验证](../05-glx.md) · [雾港母稿与数据](../../editions/2026-12-13/README.md) · [试验登记](../evidence/interaction/plan.md) · [复现步骤](#复现步骤)

**先做两件便宜的事。** 改动输入，读一次动作前后的数字和解释。改动图例，追一次编辑亲手选的颜色。在《雾港夜报》里，前者抓到了反转数据后仍报旧差额的提示，后者抓到了同时换序、改名时两条系列互换颜色的情况。两次都能用已有机制局部修正。只有新稿真的需要分支、跨页回看或手动试算，才值得让作者维护程序。

2026-12-13 查阅。以下按固定版本看源码，网页说明只用于理解接口。果铃为工作树 `e2e65ee5`。样本用公开虚构数据，图表颜色和新名称由本次试验指定。除明确标出的复现外均为源码推断或候选方案。没有把这组程序测试计为创作模型、真人盲测或整件 GLX 验收。

## 1　同一个调度动作有两种差额

打开[六幕互动稿](../../editions/2026-12-13/雾港夜报·闭版前二十分钟.glx)的共享层，沿 `global.overlay[0]` 找到“编辑台 · 签字、来电、调班、核算与送印”。它是一个 `guoling.html-program`。解包后看该实例的 `data.html`，第 125–138 行定义分线、计算和初值，第 184–209 行的 `refresh` 写入画面，第 258–283 行的 `setShare` 和点击处理器完成移签。

读者把一张近湾签交给外岛。提示要说这一次少了几班，旁边的读数则要说距四月实绩还有几班。两者同时一负一正完全合理。四月与五月数据对调后，`expected(k)` 跟着变了，`#delta` 仍按每张 −7 算。

![以同一编辑台输出整理的对照。交换两期后从 220 变为 212，旧提示仍报少 7 班，修正后报少 8 班。](../evidence/interaction/shift.png)

**证据类型**　Chrome 在本机运行母稿的共享程序。试验页仅提供定位第 4 幕的导航接口，以 DOM 的 `.click()` 触发一次“＋ 1 张”，从 `#sum`、`#change`、`#delta` 取值。上图是对三次真实读数的重新排版。未测手指命中、桌面播放器、进度持久化、离线导出。原件未改。[可编辑试验](../evidence/interaction/shift.py) · [三次逐项读数](../evidence/interaction/shift.json)

| 每次都从外岛 4 张改为 5 张 | 按分线独立计算 | 画面总数 | 较上次试排的提示 | 比四月实绩 |
| --- | --- | --- | --- | --- |
| 母稿 | 20 × (60% − 95%) = −7 | 238 → 231 | −7 ✓ | 231 − 220 = +11 |
| 只交换两期分线记录 | 20 × (50% − 90%) = −8 | 220 → 212 | −7 ✗ | 212 − 203 = +9 |
| 在交换稿仅重写提示计算 | 同上 | 220 → 212 | −8 ✓ | +9 |

**值得移入改编工作流。** 让作者回答“相对谁”。让作品里的同一计算函数给出前后两次结果。此处“较上次”用 `expected(k) - expected(k - delta)`，“比四月实绩”用 `expected(k) - actual('from')`，每签效应用两线准点率之差乘 20。只改提示不重排其他对象。若调换输入仍不改变解释，就检查定文和公式是否各存了一份数。

**反例与边界。** 原版算对了，改数据后的错误在作品程序。反转稿仍有固定标题、四五月预设签数和终审判据，不能作为改编成品。含小数的新数据还要决定“先按签取整”与“合计后取整”的口径。此次两组每签都恰好是整数。没有理由让通用播放器猜一段任意程序的领域公式。

## 2　同一对回电，可以有不同的开法

**讲者控制顺序时，用一组证据对应一个状态。** [reveal.js 5.2.1，MIT](https://github.com/hakimel/reveal.js/blob/5.2.1/LICENSE) 的[文档](https://revealjs.com/fragments/)说明同一序号可以同时出现多项。[Fragments.sort](https://github.com/hakimel/reveal.js/blob/5.2.1/js/controllers/fragments.js#L99-L142) 先把同号元素归组，未指定序号的排在后面，再压紧序号。[update](https://github.com/hakimel/reveal.js/blob/5.2.1/js/controllers/fragments.js#L177-L278) 区分当前组与累计可见组，向前向后都报告真正改变的元素。监听一组变化要读 `fragments`，只读 `fragment` 会漏掉同组的第二个数。

果铃从[呈现脚本](../../../../src/shared/html/presentationScriptPages.ts#L79-L118)读取同名 `data-guoling-reveal`，按第一次出现的顺序合并。也可直接给[分页装配](../../../../src/core/projectFiles/componentPlatform/coordinator.ts#L133-L140)两个步骤。对象先分别命名，让两个观察期同屏出现，读者才看得出变化。

```json
[
  {"title":"近湾回电","show":["近湾四月","近湾五月"]},
  {"title":"外岛回电","show":["外岛四月","外岛五月"]}
]
```

[装配计划](../../../../src/main/workbench/contentApply/application/plan.ts#L238-L242)把新建实例交给 [pageDraftRevealEdits](../../../../src/main/workbench/contentApply/application/pageDraftReveals.ts#L13-L52)。它用本页名称定位唯一对象，以 ID 写可见性覆盖。**本地实测**用了四个最小对象，仅检查该函数返回的状态和被改写的基态。[输入与脚本](../evidence/interaction/probe.ts) · [结果中的 reveals](../evidence/interaction/observations.json)

| 直接提供的两组 show | 初始可见对象 | 第一步后 | 第二步后 | 诊断 |
| --- | --- | --- | --- | --- |
| 近湾两项、外岛两项 | 无 | 近湾两项 | 四项 | 无 |
| 近湾两项、又写近湾两项 | 外岛两项 | 四项 | 四项 | 无 |

第二种输入会提前给出外岛证据，第二次推进也没有新增可见对象。标题不同不足以说明读者看见了变化。直接输入的反例不能外推成“同名 HTML 标记会自动重复”或“雾港原件漏题”。**可试的局部改动**是在该函数已算出首次出现步次后，给没有新增对象的步骤返回一步可定位的提示。若有意停顿让学生讨论，保留该步。若第三步同时包含旧对象和一个新对象，提示不应出现。软件也无法推知某个未列入 `show` 的对象本该保密，初屏仍需看稿。

**读者可任选先后时，保留两份独立状态。** 母稿编辑台的 `wire`、`telegrams` 与点击分支（第 160–171、274 行）用两位记录哪封已读。两位都开才显示汇总结论和调度入口。只有“无、近湾、两封”三步的固定序列无法表达“只读外岛”。验收时从新局先开外岛，第一封后应只有外岛明细，第二封后才见结论。若只给主持人顺序放映，保留线性做法即可。

## 3　提交、看答案和保留初判是三种动作

[H5P.MultiChoice 1.16.27](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/library.json#L1-L22)（[MIT](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/README.md#L9-L19)）把是否可重试、随机顺序、显示答案前是否要求输入写进[作者配置](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/semantics.json#L372-L466)。[checkAnswer、showSolutions、resetTask](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/js/multichoice.js#L530-L675)分别检查、显示解答和清掉选择。洗牌后 [getCurrentState](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/js/multichoice.js#L1094-L1108) 按原选项映射保存，恢复时[映射回当前位置](https://github.com/h5p/h5p-multi-choice/blob/d9c8cd3077a1728b65802ea037a085d1ec369b66/js/multichoice.js#L1019-L1039)。这只说明该组件如何表达答案，未验证宿主保存。

**公开反例。** [H5P 议题 56](https://github.com/h5p/h5p-multi-choice/issues/56) 的提问者报告，空选点检查后输入被锁，还可能因要求先答而看不到解答。维护者解释了设置的组合效应。该帖已关，不能由此断言现版仍有相同缺陷。它提供了一个可复用的测试动作，即在没有选择时查找可继续的路径。

果铃[选择组件工厂](../../../../src/core/course/interactionComponentFactory.ts#L11-L22)支持明确的 `graded:false`。新建非评分初判不用指定正确项。[当前组件源](../../../../src/core/course/courseRecipeRuntimeSource.ts#L85-L157)单选即提交，多选需另提交，非评分结果的 `correct` 为 `null`。改选、重置均可能改变当前状态。若委托要求留底首次签字，单靠非评分选项不能满足。雾港的共享程序第 152、228、273 行只接受第一次签字，在末幕再引用。要允许反悔的民意调查则不该锁死首选。

**最小接入**是让创作指令分清“留初判”与“当场判分”。前者验收一次回看后是否还原当初选择，后者看错选后能否理解原因并重试。需要知道读者实际上能不能点到时，不能拿[原生点击核验](../../../../src/renderer/authoring/generation/nativeInteractionVerification.ts#L65-L115)中跳过的运行期条件或连续动作当通过。

## 4　图上数值都对，手工设的颜色还在吗？

编辑把外岛改叫远线，近湾改叫短线，再把远线排到第一列。外岛一直用橙色，读者靠它在多张图之间追踪同一路线。中图的图例与柱子内部一致，跨图比较却会认错对象。

![果铃原生 SVG 真实渲染。中图的 50、60 从橙色变青色，右图带入原系列标识后恢复橙色。](../evidence/interaction/charts-framed.png)

[查看 SVG 对照页](../evidence/interaction/charts-framed.html) · [试验输入和绘图代码](../evidence/interaction/probe.ts) · [原始系列、点与判定](../evidence/interaction/observations.json)

**果铃组件实测。** 用 [editChartData](../../../../src/components/chart/edit.ts#L14-L31) 的 `table-data` 编辑同一原图的两个副本，再走 [chartSvg](../../../../src/components/chart/render.ts) 和 [buildNativeChartSvg](../../../../src/shared/nativeChartSvg.ts#L72-L94)。Chrome 展示的是组件实际生成的 SVG，三列外框和标题由试验页排版。两个副本数字都正确。只传新名和数值时，按航线追踪，0/2 系列沿用正确的颜色，0/4 数据点沿用原 ID。保留已读到的系列 ID 时，分别为 2/2 和 4/4。[初次截图](../evidence/interaction/charts.png)的图例落在白框外，原因是试验页让标题和高 100% 的 SVG 共用一层。只指定外层 SVG 高 294 px 后再截图，未改组件或数据。

**原因可定位。** [retainedIds 和 replaceChartTableData](../../../../src/components/chart/contentOperations.ts#L39-L55)优先识别显式 ID，然后按名称匹配，等长且未匹配时按位置继承。[后续构造](../../../../src/components/chart/contentOperations.ts#L182-L223)用匹配的系列保留颜色，用分类身份找回原数据点。单改文字或只调顺序通常足够。两项同时改名、换序时，原含义已无法由名称和位置唯一确定。不能指望按数值猜配，因为下一次用户也可能同时改数字。

**外部对照。** [Apache ECharts 5.6.0，Apache-2.0](https://github.com/apache/echarts/blob/5.6.0/LICENSE) 的[中文过渡指南](https://echarts.apache.org/handbook/zh/how-to/animation/transition/)用名称讲匹配，[数据集手册](https://echarts.apache.org/handbook/zh/concepts/dataset/)另有 `encode.itemId`。[SeriesData.diff](https://github.com/apache/echarts/blob/5.6.0/src/data/SeriesData.ts#L1155-L1168)取新旧 ID 交给差异算法。[getId 和 makeIdFromName](https://github.com/apache/echarts/blob/5.6.0/src/data/SeriesData.ts#L1432-L1508)允许显式身份、维度、名称派生或行号回退。[BarView](https://github.com/apache/echarts/blob/5.6.0/src/chart/bar/BarView.ts#L255-L438)的更新分支按旧索引取回图元。

本地用 [npm 5.6.0 固定包](https://www.npmjs.com/package/echarts/v/5.6.0) 在 Node 里以 SVG 服务端模式画单系列、两个柱子，关闭动画。一次 `setOption` 同时改名、换序。只给名称时，新图元在旧对象数组中的位置为 `[-1,-1]`，给 `series.data[].id` 时为 `[1,0]`，即两根柱子都复用了预期对象。用的是内部图元的引用相等性。这里检验的是**同一系列内的数据项**，果铃例子检验的是**多个系列的编辑身份**。两组实验不能合并计算通过率，也不能从 ECharts 图元复用推出它会保存作者颜色。

**实际接入。** 单改一个图例沿用[已有编辑器](../../../../src/components/chart/editor.tsx#L20-L33)的定向更新。批量改名并换序时，让调用方从已有对象携带系列身份，交给 [componentDataEdits](../../../../src/core/course/componentDataEdits.ts#L108-L122) 的短数据路径。模型说清“外岛改叫远线，橙色保持”，软件沿既有身份写回。全新建图不用手填 ID。若后续在真实宿主验证，改完点一次“远线”，查 [chart.series.select](../../../../src/components/chart/runtime.ts#L37-L52) 是否回传原外岛身份，再保存重开看配色。当前只测到组件返回值和 SVG，不据此声称宿主或 Office 往返已通过。

## 5　没有选择时，到底应该显示什么？

[Vega-Lite 5.23.0，BSD-3-Clause](https://github.com/vega/vega-lite/blob/v5.23.0/LICENSE) 有个值得借用的区别。[point.signals](https://github.com/vega/vega-lite/blob/v5.23.0/src/compile/selection/point.ts#L71-L145)把选择投影为身份或字段值，[assembleUnitSelectionSignals](https://github.com/vega/vega-lite/blob/v5.23.0/src/compile/selection/assemble.ts#L44-L66)生成修改选择数据的表达式。[parseSelectionPredicate](https://github.com/vega/vega-lite/blob/v5.23.0/src/compile/selection/parse.ts#L87-L121)对空选择默认匹配所有数据，某个条件可以单独指定 `empty:false`，让空选择不匹配任何项。

| 同一个“还没选” | 预期初屏及清空后 | 误用的结果 |
| --- | --- | --- |
| 查看全部航线，再筛一条 | 全部数据可见，没有单独加亮 | 整图空白，读者误以为无数据 |
| 先下注，再看证据 | 两张封签可见，答案仍隐藏 | 默认全匹配，第一眼就看到解答 |

**果铃候选。** 让图表旁的行为或共享程序决定哪个区块消费选中值。列表可以按“未选或匹配”显示，解释只在“已选且匹配”时出现。现有图表运行时会发送系列、分类选择事件，清空的含义要由作品指定。试一次初始、选择、清空，若同一视图始终没有两种消费方式，就不值得新增通用配置。此处仅查源码，未运行 Vega-Lite。

## 6　形状中的长中文和被复制的标签

[Excalidraw v0.18.0，MIT](https://github.com/excalidraw/excalidraw/blob/v0.18.0/LICENSE) 的[简化输入接口](https://plus.excalidraw.com/docs/sdk/excalidraw/api/excalidraw-element-skeleton)允许调用者描述形状和文字关系。真正处理文字的是 [redrawTextBoundingBox](https://github.com/excalidraw/excalidraw/blob/v0.18.0/packages/excalidraw/element/textElement.ts#L33-L110)，它从原文重新折行，按字体和行高测量，必要时调整容器并重算位置。[getBoundTextMaxWidth](https://github.com/excalidraw/excalidraw/blob/v0.18.0/packages/excalidraw/element/textElement.ts#L456-L479)在扣内边距前，对椭圆取约 0.707 倍宽，对菱形取 0.5 倍宽。标签不能直接占用外接矩形的全部宽度。

**迁移到定版课件时要换决策。** 例如将菱形中的“可发？”改成“现有样本足以支持结论吗？”。自由白板可以放大形状，固定画幅中挤开下一行按钮就会破坏使用。先保留原文，按实际字体、形状内可用宽度回看，更长的解释可挪到形状旁，菱形只留“证据够吗？”。若短字已装得下，不修改形状、字号或旁边的手工位置。

果铃已有 [captureHtmlDesignViewport](../../../../src/main/workbench/contentApply/measurement/browserCapture.ts#L5-L13) 和 [measuredSlideTextDiagnostics](../../../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics.ts#L46-L92)。后者检查页面裁切与页脚遮字，不能由此推断能判断任意形状内部溢出。真遇到实例时在已知绑定的宿主测量，拿同宽矩形和菱形作对照。若二者都完整且按钮仍可点，就不增加诊断。此为候选验证，未实测中文排版。

**复制时另有一条边界。** [bindTextToShapeAfterDuplication](https://github.com/excalidraw/excalidraw/blob/v0.18.0/packages/excalidraw/element/textElement.ts#L112-L152)通过新旧 ID 映射修正容器和文字的双向引用。[restore](https://github.com/excalidraw/excalidraw/blob/v0.18.0/packages/excalidraw/data/restore.ts#L388-L472)有针对残缺绑定的修复。果铃[组件库插入](../../../../src/core/components/library/insert.ts#L325-L351)已有子对象、状态覆盖和顺序的重映射。改同一张图要继承身份，复制一组对象则要把组内引用改向副本。可证伪的操作是复制一组“标签＋揭示按钮”，仅改副本标签并点击副本，原组的文字和可见性应保持原状。未发现串改前，沿用现有实现。

## 复现步骤

从已安装项目依赖的仓库根目录执行。实测 Windows、Node 24.14.0、tsx 4.23.1、Playwright 1.61.1、Chrome 159.0.8154.58、Python 3.13.18。脚本只读原件，重放结果写入 `output/q13/interaction/replay/`。首次下载固定版 ECharts 包仅用于外部对照，未装入产品。已有解包文件时跳过下载。调度复现可以单独执行，无需 ECharts。

```powershell
$ev = 'docs/creative-production/quality/evidence/interaction'
python -X utf8 "$ev/shift.py"

$out = 'output/q13/interaction'
New-Item -ItemType Directory -Force -Path $out | Out-Null
if (-not (Test-Path "$out/package/dist/echarts.min.js")) {
  Invoke-WebRequest 'https://registry.npmjs.org/echarts/-/echarts-5.6.0.tgz' -OutFile "$out/echarts-5.6.0.tgz"
  tar -xzf "$out/echarts-5.6.0.tgz" -C $out package/dist/echarts.min.js package/dist/package.json package/LICENSE package/NOTICE package/package.json
}
node --import tsx "$ev/probe.ts"
$uri = [System.Uri]::new((Resolve-Path "$out/replay/charts-framed.html").Path).AbsoluteUri
./node_modules/.bin/playwright.cmd screenshot --channel chrome --viewport-size 1320,511 --full-page $uri "$out/replay/charts-framed.png"
```

按 [observations.json](../evidence/interaction/observations.json) 查看 `reveals`、`matches` 和 `external`，按 [shift.json](../evidence/interaction/shift.json) 查看三次读数。系列 ID 由本次生成，比较同一次运行中的继承关系。每种输入一次，三列排版单独修正一次。交付时调整了脚本相对路径，两份脚本各重放一次核对入口和输出，结果一致，未重复计样。未追加模型调用、付费接口或人工评分。除 ECharts 外的外部项目均未安装。固定版本许可仅说明所查代码，未引入其示例素材、字体或发行依赖。

本子任务从 15:35:47 到 15:47:10（北京时间，至交付路径重放完成）用时约 11 分 23 秒，含检索、源码追查、样件、修正与重放。果铃和 ECharts 两项函数探针首轮合计约 71 毫秒，不含进程启动。浏览器试算首轮含启动和截屏约 6.6 秒。墙钟不能折算为创作模型交付时间。
