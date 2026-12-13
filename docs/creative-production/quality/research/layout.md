# 能改一个字，能改整句吗？

[母稿与虚构数据](../../editions/2026-12-13/README.md) · [短标题原件](../evidence/layout/A.pptx) · [长标题原件](../evidence/layout/B.pptx) · [局部改框](../evidence/layout/C.pptx) · [PDF 转回版](../evidence/layout/recovery/B.pptx)

**让接手人试改整句，再看改过的那一页。** 果铃原生稿的标题可以整句替换。把同一页打印成 PDF 再转回 PPTX，字还能改，标题却按行拆散，讲者备注也没了。换长中文时，原生稿同样需要回看。自动缩字可以避免碰撞，却可能把最关键的数字断开。

2026-12-13 查阅和试验。果铃工作树基点 `e2e65ee5`。本页只评价文件变换、局部编辑与本机排版。源代码阅读、产品说明、用户报告和本地运行分别标明。子任务查阅、脚本、看图、一次改框、反例与交付核对合计约 9 分钟，含下面的试验耗时，与其他研究并行。没有调用额外生成服务或评测模型能力。

## 同一页三次保存

按[试前登记](../evidence/layout/plan.md)使用虚构的雾港数据，另造一页，无图，固定两条正文和一条备注。以果铃 Office 文件服务创建 A，落盘后重新读取，按标题对象 #3 改为 61 字的 B。看到断行后[记录下一步](../evidence/layout/observation.md)，只把标题框高度从 82.8 磅调到 126 磅，正文框 #4 下移 43.2 磅且底边不动，得到 C。均由本机 LibreOffice Impress 26.2.4.2 从 PPTX 读入后输出 PDF，核对实际画面和 PDF 文字位置。下面两张图可点开看原大。

| B · 只改标题 | C · 再调两个框 |
| --- | --- |
| [![首行末尾的二与下行的百零三班分开](../evidence/layout/B.png)](../evidence/layout/B.png) | [![二百零三班回到同一行，第三行只剩变慢了吗](../evidence/layout/C.png)](../evidence/layout/C.png) |
| 「变成二／百零三班」跨行。对听众最重要的量被拆开。 | 数字完整，仍有「变／成」跨行，尾行只剩「变慢了吗？」。 |

| 状态与记录 | 标题行数、PDF 字号 | 保存 / 重读 / Impress 出图耗时 |
| --- | --- | --- |
| [A 短题](../evidence/layout/A.png) · [测量](../evidence/layout/A.json) | 1 行，29.991 磅 | 581 / 18 / 28,852 毫秒 |
| [B 长题](../evidence/layout/B.pptx) · [测量](../evidence/layout/B.json) | 2 行，28.006 磅 | 47 / 13 / 27,289 毫秒 |
| [C 改框](../evidence/layout/C.pptx) · [测量](../evidence/layout/C.json) | 3 行，29.991 磅 | 68 / 11 / 26,810 毫秒 |

三次均通过预登记的结构与可读性条件。重读可定位原对象、正文和备注，标题完整，没有撞到正文，实际字号大于正文的 21.997 磅。三稿内部写入的标题都是 30 磅，正文都是 22 磅。**B 是反例**，框没溢出也能读得别扭。C 恢复字号且修好了数字，仍谈不上精排。若允许改文案，下一稿可把事实归到第一条正文，标题只问「两条航线都变慢了吗？」。这个编辑提议没有计作实测。

这是同一页的三个连续状态，每个一次，无独立重复。保存计入文件变换、必要的前版读取和写盘，重读包含对象与备注检查。每次 Impress 都用独立新配置启动，耗时含启动，无法代表常驻应用。实测走文件服务，用脚本写盘，未经过果铃界面、ACP、OAuth 或 Microsoft PowerPoint。PDF 字号取自 PDF.js 文本项高度，限本例未旋转的横排文字。

## 一个看起来很有用的捷径

**能通过逐行改字，仍丢掉了整句。** 依照[另行登记](../evidence/layout/recovery-plan.md)，把 [B 的普通打印 PDF](../evidence/layout/B.pdf) 交给 LibreOffice 的 `impress_pdf_import`，再用 `Impress Office Open XML` 导出。只复现下文 Marp 实验路线的后半段，输入来自 Impress，无 Marp 前端。1 次转换[用时 26,136 毫秒](../evidence/layout/recovery/time.json)。

| 什么可以接手 | [原件检查](../evidence/layout/B.json) | [转回后检查](../evidence/layout/recovery/inspection.json) |
| --- | --- | --- |
| 全页对象 | 3 个 | 9 个 |
| 标题 | #3，改整句时可以重排 | #7、#8 各一行，数字的两个片段分属不同对象 |
| 正文 | #4，两段文字 | #9、#11 是项目符号，#10、#12 是两段正文 |
| 讲者备注 | 保留等听众回答的提示 | 文件中无备注页 |

在转回版对 #7 做了一次真实替换，把「四月」改成「上月」，[保存后重读](../evidence/layout/recovery/edited.json)能看到改字，#8 没动。[改字探针](../evidence/layout/recovery/edited.pptx)仅验证定位，改期后的句子不作教学稿。原 PDF 未带讲者备注，不能归因于最后一步导入删除了备注。若用户只有 PDF，提取出可改局部仍有价值。有母稿时，应直接编辑母稿并保留它的对象边界。

## 四条源码路径解释了哪些差异

以下按固定版本阅读，许可链接指向各自版本的项目文件。实验调用了果铃锁定的 PptxGenJS 和已安装的 LibreOffice。Typst、Slidev 和 Marp 仅作机制研究，不包含它们的发行物、字体或模板。

### 1. 先决定哪个词能断开，再考虑一行能容下几个字

Typst v0.13.1（[Apache-2.0](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/LICENSE)）的 [layout_inline_impl](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/crates/typst-layout/src/inline/mod.rs#L151-L197) 先收集文字、准备字形和方向，再按可用宽度断行，最后生成版面。默认两端对齐时选整段优化，普通左排走简单策略。[breakpoints](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/crates/typst-layout/src/inline/linebreak.rs#L649-L689) 为中日文选择专门的分段器。[linebreak_simple 与 linebreak_optimized](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/crates/typst-layout/src/inline/linebreak.rs#L119-L209) 分别取当前最长可容行，或先估计代价上界再用动态规划筛选整段方案。[段落文档](https://typst.app/docs/reference/model/par/#parameters-linebreaks)可查设置。

[calculate_adjustability](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/crates/typst-layout/src/inline/shaping.rs#L982-L1012) 考虑相邻标点能否收紧，[地区分支](https://github.com/typst/typst/blob/8ace67d942a4b8c6b9d95b73b3a39f5d0259c7b2/crates/typst-layout/src/inline/shaping.rs#L1090-L1097)还区分了简中常用排法与台港排法。对照 [W3C《中文排版需求》§6.1.1、§6.3.2](https://www.w3.org/TR/clreq/)，行首行尾禁则和标点间距是不同问题。B 的「二／百」涉及读者如何理解数字，不能说它违反了标点禁则，也没有证据表明改用 Typst 就能解决。可借鉴的是先用现有测量找候选，再对关键短句做一次整体判断。

### 2. 写进文件的字号，和读者看到的字号

PptxGenJS v4.0.1（[MIT](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/LICENSE)，[仓库依赖](../../../../package.json#L122)）的 [Slide.addText](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/src/slide.ts#L241-L245) 把文字交给 [addTextDefinition](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/src/gen-objects.ts#L1000-L1044)。[genXmlTextBody 与 genXmlBodyProperties](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/src/gen-xml.ts#L1073-L1169) 对 `shrink` 写入空的 `a:normAutofit`，对 `resize` 写入 `a:spAutoFit`，`none` 这一分支不追加标签。前两种分属缩文字和调形状。[微软中文说明](https://learn.microsoft.com/zh-cn/dotnet/api/documentformat.openxml.drawing.normalautofit?view=openxml-3.0.1)区分了字号缩放比例和行距压缩。B 的 XML 没有给出实渲的 28.006 磅，靠读标记推不出最终断行。

另一处反例是 [parseTextToLines](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/src/gen-tables.ts#L16-L23) 用字号和系数估每行字数，随后[按空格分词、累加字符串长度](https://github.com/gitbrent/PptxGenJS/blob/3c9ec1b687c174952166f6a34b5e87ebf69fa469/src/gen-tables.ts#L116-L161)。没有空格的整段中文在这一步可以成为单个长词。该逻辑用于表格自动分页，不能拿来解释 B 的文本框。果铃[已有表格布局并明确关闭自动分页](../../../../src/renderer/export/pptxTableAndChart.ts#L80-L117)，保留这条路径。

### 3. 能按步放映，为何未必能改对象

Slidev v52.1.0（[MIT](https://github.com/slidevjs/slidev/blob/806580e15a9640aa720b62de8a07e462532b1201/LICENSE)）的 [PPTX 分支](https://github.com/slidevjs/slidev/blob/806580e15a9640aa720b62de8a07e462532b1201/packages/slidev/node/commands/export.ts#L214-L217) 先取 PNG。[逐页路径](https://github.com/slidevjs/slidev/blob/806580e15a9640aa720b62de8a07e462532b1201/packages/slidev/node/commands/export.ts#L438-L456)可调用 [genPageWithClicks](https://github.com/slidevjs/slidev/blob/806580e15a9640aa720b62de8a07e462532b1201/packages/slidev/node/commands/export.ts#L331-L343) 用方向键推进并比较 URL 中的步骤。[genPagePptx](https://github.com/slidevjs/slidev/blob/806580e15a9640aa720b62de8a07e462532b1201/packages/slidev/node/commands/export.ts#L488-L520) 将截图写为背景，另传备注。[中文说明](https://cn.sli.dev/guide/exporting#pptx)也明确文字不可选。可借它的逐步看稿法检查提前泄题。连续截图不能代替一次真实选择或可改的原生图表。

Marp CLI v4.2.3（[MIT](https://github.com/marp-team/marp-cli/blob/081a48c3413a560d426d995c0a446fc08413ddbf/LICENSE)）同样在 [convertFileToPPTX](https://github.com/marp-team/marp-cli/blob/081a48c3413a560d426d995c0a446fc08413ddbf/src/converter.ts#L557-L595) 写 PNG 背景和备注。Slidev 的源码还注明移植自 Marp，不宜将两者算作独立验证。[convertFileToEditablePPTX](https://github.com/marp-team/marp-cli/blob/081a48c3413a560d426d995c0a446fc08413ddbf/src/converter.ts#L600-L641) 改走 PDF → Impress → PPTX。[该版说明](https://github.com/marp-team/marp-cli/blob/081a48c3413a560d426d995c0a446fc08413ddbf/README.md#L188-L204)明确实验功能不支持讲者备注且可能失真。[用户问题 #673](https://github.com/marp-team/marp-cli/issues/673)有 macOS 转换失败的报告，维护者建议隔离 PDF 导入步骤。它只提示排查方向，本机反例则是转换成功后对象被拆散。

## 在果铃哪里用

| 遇到的问题 | 已有消费者和最小行动 | 用什么证伪 |
| --- | --- | --- |
| 新建 PPTX 后把短标题换成长句 | [worker](../../../../src/main/workbench/office/officeContentWorkerEntry.ts#L20-L31) 调用 [applyOfficeContent](../../../../src/main/workbench/office/OfficeContentService.ts#L14-L47)，[createPptx](../../../../src/main/workbench/office/pptxContent.ts#L13-L33) 给标题、正文设 `shrink`。[inspectPptx 与 editPptx](../../../../src/main/workbench/office/pptxContent.ts#L418-L496) 已有页部件、版本、对象 ID、正文和框。当前优先把「看改过的标题及下一段，关键数和单位一起读」放入改稿示例。只修改所需对象。 | 打开 B，定位 #3，连读 203。对照 C 检查上一处是否修好、下一处有没有挤坏。无需对所有页面增加一次转换。 |
| 预览里找不到应该改的对象 | [PptxFilePreview](../../../../src/renderer/documentFiles/office/PptxFilePreview.tsx#L269-L287) 已用 `data-el` 匹配 `shapeId`。若后续出现定位困难，先试让当前预览返回选中对象附近的局部图和身份。界面框选与实际 Office 排版仍需分开描述。 | 对照 B 与转回版分别选中首行，观察是否连带第二行。若当前交互已能定位，就不新增步骤。 |
| GLX 转 PPTX 想保留编辑能力 | [交付入口](../../../../src/renderer/export/componentPlatform/delivery.ts#L88-L110) 调用 [buildComponentPptx](../../../../src/renderer/export/componentPlatform/pptx/index.ts#L128-L180)。[drawProfessional](../../../../src/renderer/export/componentPlatform/pptx/drawings.ts#L44-L136) 分别交付文字、表格和图表。[普通文本导出](../../../../src/renderer/export/pptxTextAndShape.ts#L143-L214) 遇缩字先测字号，再传 `fit: none`。着重号、从左到右竖排会转为局部图，运行捕获也有独立提示。保留原生路径和现有逐对象说明。 | 对同页的普通标题做整句替换，另看图表数据和局部图的说明。若整页只能选背景，就不能声称保留了这些编辑能力。此项为待做的 GLX 专项验收。 |
| 想把所有断行改成交给新引擎 | [现有横排](../../../../src/shared/textLayout.ts#L161-L211)逐字测宽并在中文标点处回退，[缩字和溢出分析](../../../../src/shared/textLayout.ts#L398-L472)已有尺寸结果。若在这里复现同类问题，先比较现有断点与邻近自然停顿，再由作者决定文字取舍。 | 本次 B 走的是 Office 新建路径。改 GLX 的 Canvas 算法无法直接修复 B。没有跨题材证据支持替换引擎或增加硬门槛。 |

## 本地复现

在已装仓库依赖的 Windows 上，另建空目录 `output/q13/layout-replay`，复制 [probe.mts](../evidence/layout/probe.mts) 和 [recovery.mts](../evidence/layout/recovery.mts) 到其中。两份脚本从这个目录层级引用果铃源码。用 Node 24.14.0、tsx 4.23.1、PDF.js 6.3.289，保证上述版本的 `soffice.com` 和 Poppler 26.11.0 的 `pdftoppm` 可用。从仓库根目录运行。

```powershell
node --import tsx output/q13/layout-replay/probe.mts A B C
node --import tsx output/q13/layout-replay/recovery.mts --convert
```

复现脚本直接使用观察后确定的 C 尺寸。证据目录只留必要文件，A、C 的中间 PDF 和临时应用配置没有随附。三个测量 JSON 去掉了含本机路径的转换日志字段。四次转换均出现 Python 环境前缀提示，实际输出可读取，PPTX、图像、数值和失败状态均保留。不同字体与排版软件可能给出不同断点，重看目标页即可。
