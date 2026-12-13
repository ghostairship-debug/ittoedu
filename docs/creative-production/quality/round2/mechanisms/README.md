# 第二轮改造实录 · 从原件到能用的那一步

**最容易复核的变化是改分、换答案和打印。** 在晋级榜里改一个分数，晋级队数会从 3 变成 2。泥滩课件找回了三个选项，但页底仍提前泄露结论。戏服单收回到一张 A4 后，还要看孩子在哪一栏写理由。

这里保留[原始交付及失败记录](../metrics/ledger.md)。**软件回放**沿用原脚本或原工具请求，**局修试验**在副本上指定改动，**强作者示范**由作者手工设计作答区或题图。三者均不计为模型独立创作。本页列出的 RW、RX 则由两个新的 Luna 会话分别接手原件副本，按原委托自行看稿修订，未提供错误位置或答案。详见[实验约定](../protocol.md)。

## 1　泥滩上的交点 · 三个选项回来了，揭示仍有问题

[CG 原件](../metrics/runs/CG.glx) · [重装 GLX](choice/泥滩上的交点.glx) · [逐项反馈与冷开实测](choice/playback.json)

| 原件第 3 页，右侧没有可点的选项 | 同一呈现稿重装，尚未作答 |
|---|---|
| [![原件只剩问题和空白](../glxcheck/CG/3-entry.jpg)](../glxcheck/CG/3-entry.jpg) | [![原生题显示三个选项和重置键](choice/initial.png)](choice/initial.png) |

作者在[第三题](../glxcheck/CG/presentation.md#L394)为每个选项写了不同的解释。旧版只接收整题反馈，保留了原文却没生成按钮。软件现在能[保存每项解释](../../../../../src/core/course/interactionComponentFactory.ts)，在[播放时按选择显示](../../../../../src/core/course/courseRecipeRuntimeSource.ts)。前两页沿用整题正误反馈。

**在重装稿按两次右方向键，依次点 A、B、C。** 选[车最后](choice/answer-1.png)和[竹耙最后](choice/answer-2.png)会看到两种都可能成立的顺序。选[还定不下来](choice/answer-3.png)会指出缺少车印与耙纹的直接交点，或可靠的时间记录。三页保存重开后有 3 道原生题，离线播放器实点 9 个选项，反馈逐字符合原稿，均未裁切或在题内滚动。

**整稿仍为 `partial`。** 重装时三处揭示都缺少要显示的对象名称，部分导航在画布下方。第三页未作答的图里，页底已写出结论，题干还重复了一次。[原件的“看交点证据”会直接翻页](../glxcheck/CG/README.md)。回放通过方向键到达各页，不能据此认定页内按钮和揭示顺序已修好。

## 2　织到星星那一格 · 看清题框和纹样各缺多少空间

[AG 原件](../metrics/runs/AG.glx) · [BG 原件](../metrics/runs/BG.glx) · [两稿实测尺寸与警告](weave/measurements.json)

**AG 的题框放不下反馈。** 第一页[刚打开时](../glxcheck/AG/1-entry.jpg)还能看见选项，[选对后](../glxcheck/AG/1-right.jpg)选项滚出了题框。按 1280 × 720 重新测量原呈现稿，题框可用 205 px，初始需 219 px，答错需 327 px，答对需 378 px。第三题整框位于纵坐标 958–1163 px，学生[翻到第三页也点不到](../glxcheck/AG/README.md)。

软件在固定坐标前用[原生题实际试排](../../../../../src/main/workbench/contentApply/measurement/measureSlideChoices.ts)。题框高度自动且周围有余量时可以扩展，空间不足会指出缺口。只把编组外框改成 720 px 高，子对象仍可伸到约 1382 px。[局改回执](../../../../../src/core/tools/courseInstanceEdits.ts)现在会说明子对象边界和没有生效的缩放样式。没有证据显示 AG 第三题已恢复作答。

**BG 的题能点，作答要看的右端却不见了。** 24 格需要 2611 px，织带只有 1204 px。原先只能看到第 7 到 18 格，两端还各缺一部分。

![原排版只露出中间一段](weave/original.png)

离线试排只把格间距从 5 px 改为 1 px，并允许各格等分宽度。每格从 104 px 缩至约 49.2 px，图案仍为 43 px。现在可以从右端读到星、叶、月。

![局部试排显示全部二十四格，第四和第五格仍把花星织反](weave/trial.png)

[横向越界提示](../../../../../src/main/workbench/contentApply/measurement/measuredSlideTextDiagnostics.ts)能定位这一行。试排没有写回 BG。按题设应为“叶月叶星花”，图中第 4、5 格已经颠倒，[共八格错位](../glxcheck/BG/README.md)，仍需作者逐格核对。

## 3　纸桥实验室 · 只移动导航，再反着点一次

[首轮绘制问题](../../evidence/recovery/README.md) · [重装 GLX](bridge/纸桥实验室-重装.glx) · [局修 GLX](bridge/纸桥实验室-导航局修.glx) · [改动与冷开实点](bridge/playback.json)

| 重装稿第 2 页，导航落在屏外 | 移动原有导航后，两个按钮在右上方 |
|---|---|
| [![图案正常，缺少前进与返回](bridge/before.png)](bridge/before.png) | [![右上方可返回猜想或继续看发现](bridge/after.png)](bridge/after.png) |

波纹纸的裁切装饰可以单独绘制，第一页也能保留原生猜想题。重装后，第二、三页的导航组却分别从约 748、750 px 高处开始。局修把两组移至横坐标 668、纵坐标 72，宽度改为 464 px。重开后 55 个对象身份都保留，仅这两组的外框有变化。实点能从记录页进入发现页，再返回首页。

**先点右侧“波纹纸记录”，[左侧平纸先出现 2 枚硬币](bridge/wave.png)。** 再点左侧，右侧才显示 9 枚。两个按钮都推进同一串步骤，页底还提前写出了两个数字。导航已经能用，作者仍需把每个按钮绑定到对应记录，并安排好数字出现的时机。

## 4　开场前的戏服单 · 四行改小多少才合适

[BW 原件](../metrics/runs/BW.docx) · [局修 DOCX](word/戏服单-行高17毫米.docx) · [局修印样 PDF](word/印样.pdf) · [RW 模型修订稿](../metrics/runs/RW.docx)

| BW 第 1 页，戊、己和说明在[第 2 页](word/before-2.png) | 指定四行最小高度 17 毫米 | RW 最终选用 24 毫米 |
|---|---|---|
| [![BW 第一页的衣架签条到丁为止](word/before-1.png)](word/before-1.png) | [![局修后一张 A4 完整容纳所有内容](word/after.png)](word/after.png) | [![RW 保留更高的四个书写行](word/rw.png)](word/rw.png) |

软件能[单独改表格行高](../../../../../src/main/workbench/office/docxTableEditing.ts)。指定局修将四个演员行的最小高度从 37.01 调至 17 毫米，[64 段文字和第二张表行高均保留](word/edits.json)。Word 重开导出一页，丙的坏拉链提示与末尾两条书写线都在。

[RW 的两次编辑](../metrics/runs/RW.json)先试 27 毫米，再调至 24 毫米。Word 也导出一页，每行比 17 毫米的试验稿多留 7 毫米。两稿的“判断依据”栏都比“我挑的衣号”栏窄，未实测儿童手写。

## 5　山野定向赛备货 · 一页能印，金额还得算出来

[BX 原件](../metrics/runs/BX.xlsx) · [说明重排 XLSX，金额仍错](order/备货表-仅排版.xlsx) · [重排印样 PDF](order/印样.pdf) · [RX 模型修订稿](../metrics/runs/RX.xlsx)

| BX 第 1 页，说明挤在首列，总价落到[第 2 页](order/before-2.png) | 同一请求回放，说明横排，运费仍显示表达式 |
|---|---|
| [![原稿首列反复换行，运费显示公式文字](order/before-1.png)](order/before-1.png) | [![重排后说明横跨页面，B17 和 B18 依然没有金额](order/after.png)](order/after.png) |

- **软件重排。** 表内上下两段说明分别使用 A2:J2、A20:J20，行高从 99、190 磅降到 26 磅，Excel 导出一页。[排版逻辑](../../../../../src/main/workbench/office/xlsxComposition.ts)利用说明右侧的空格，保留独立输入栏。[BX 首稿](../metrics/runs/BX-first.xlsx)的两处循环引用虽已改写，作者后续仍把 B17、B18 作为带等号的普通文本提交。回放保留文本，[原件完整重算仍没有数值总价](../calculation/BX.md)。
- **模型接手。** [RX 显式写入两条公式](../metrics/runs/RX.json)，原题买 13 包，含运费 269 元。短程组单包改为 18 元，货款 248 元，加运费后为 264 元。原题及 12 个变式共 [312 个读数全部正确](../calculation/RX.md)。RX 另将第 20 行缩至 36 磅，Excel 仍印两页，[第 2 页总价正确，说明却被截断](order/rx-2.png)。

## 6　三轮问答晋级榜 · 新建和旧档分开验证

[DX 原件](../metrics/runs/DX.xlsx) · [旧档只改四格](rank/晋级榜-旧档改写.xlsx) · [按原请求新建](rank/三轮问答晋级榜.xlsx) · [Excel 逐次回算与印样文字](rank/recalculation.json)

| DX 原件，晋级队数错误地显示 0 | 旧档改写后为 3，仍印两页 | 新建回放为 3，说明和榜单同页 |
|---|---|---|
| [![原件第 1 页名次与晋级结果报错](rank/before.png)](rank/before.png) | [![旧档改写恢复排名，保留纵向说明](rank/formula.png)](rank/formula.png) | [![新建版说明横排，计分与播报都在同一页](rank/reflow.png)](rank/reflow.png) |

模型交付时说已核对 3 队晋级，缓存也显示 3。Excel 16.0 重新计算后，F6:G9 八格全为 `#NAME?`，G10 变成 0。[单因素对照](../calculation/DX.md)确认原因是排名函数的文件写法。软件现在将 `RANK.EQ` [写入文件时补为 `_xlfn.RANK.EQ`](../../../../../src/main/workbench/office/xlsxContent.ts)，无需作者改计分规则。

**试改青柠队第一轮 B6，从 10 改成 0。** 原名次 1、2、2、4 应变为 4、1、1、3，晋级从 3 队变为 2 队。现场读主榜，第 12 行“彩排参考”是固定文案。

- 旧档副本只重写 F6:F9，原题及 B6 改分共 26 个读数正确，原有两页布局保留。仅打开原件不会替它重写公式。
- 新建版沿用原创建请求。逐一更改 12 个原分，再测全零、全满分，连同原题共 15 组，195 个读数全部正确。两种全员同分场景均为 4 队晋级。说明横排后，Excel 印样为一页。

## 7　树屋里的暗号纸 · 把下半页留给孩子写

[FW 原件](../metrics/runs/FW.docx) · [六行作答区 DOCX](writing/FW-lines.docx) · [Word 印样 PDF](writing/FW-lines.pdf) · [重建参数](writing/FW-lines.json)

| 原稿靠下划线作答，纸张下半部几乎全空 | 指定四处留白后，原题和字盘仍在一页 A4 上 |
|---|---|
| [![前三项任务挤在字盘下方](writing/original.png)](writing/original.png) | [![收信和回信各有两行，读原码和改错各有一行](writing/FW-lines-1.png)](writing/FW-lines-1.png) |

**强作者示范。** 从 FW 读回内容，去掉作答用的下划线，给四个段落指定 `writingLines`。破译六个字、回写六组暗号各留两行。最后一题仍在“22　34”上圈错，读出原码和写出正解各留一行。

软件把行数[转成可编辑的单列表格](../../../../../src/main/workbench/office/docxComposition.ts)，每行最小高度约 14 毫米。核对文件时，去除末尾下划线后，四行四列字盘、示范和题文共 30 个非空段落与原稿一致。此处验证指定行数后的排版，未验证模型会自行分配同样的空间。

## 8　星空夜只留两项 · 改一弯月牙，保留图表和讲稿

[EP 原件](../metrics/runs/EP.pptx) · [手工题图版](sketch/EP-author.pptx) · [月牙局改版](sketch/EP-change.pptx) · [读回记录](sketch/author-check.json)

| EP 原稿首页 | 手工添加星图 | 仅移动月牙并改色 |
|---|---|---|
| [![首页右上方原先留白](sketch/original.png)](sketch/original.png) | [![月牙与望远镜分列星图两端](sketch/EP-author-1.png)](sketch/EP-author-1.png) | [![月牙改为青色并向左移](sketch/EP-change-1.png)](sketch/EP-change-1.png) |

**强作者示范。** 沿用 [EP 创建请求](../metrics/runs/EP.json)，作者逐笔给出[星图的坐标、曲线和颜色](sketch/EP-author-input.json)。软件将它们排进页头，三页分别生成 32、22、21 个[原生绘图对象](../../../../../src/main/workbench/office/pptxComposition.ts)。星位连线只作装饰。这些图形来自手工设计，不能据此推断 Luna 的独立绘图水平。

用果铃的形状编辑操作把首页月牙 `sketch-9` 从金色改为青色，左移 10 磅。改动只落在第 1 页。两份副本都保留原生图表和内嵌工作簿，读回三页正文、演讲者备注和图表数据与原件一致。三种搭配仍覆盖 94、106、96 人。本次没有改图表数据。

| [第 2 页解释为何多覆盖 12 人](sketch/EP-author-2.png) | [第 3 页分清剩下的 14 人](sketch/EP-author-3.png) | [另一种版式《种子的第一周》](sketch/sprout-author.pptx) |
|---|---|---|
| [![并列比较 106、94 与差额 12](sketch/EP-author-2.png)](sketch/EP-author-2.png) | [![未覆盖的 4 人和 10 人，页底保留原数](sketch/EP-author-3.png)](sketch/EP-author-3.png) | [![文字旁的种子、幼苗与根系](sketch/sprout-author-1.png)](sketch/sprout-author-1.png) |

第 3 页的调查原数与推算仍挤在 14 磅正文里。另一份[幼苗题图](sketch/sprout-author-input.json)使用纵向大图，检验短文旁的曲线、叶片填色和根系。图像均由 PowerPoint 后台导出，未在前台手动拖动图形或测试投影可读性。

## 9　海马馆的拼画 · 方砖为什么变成竖线

[DG 原件](../metrics/runs/DG.glx) · [原件首屏](../glxcheck/DG/1-entry.jpg) · [三种尺寸的测量记录](tiles/dg-report.json)

原件第一站让孩子数正方形砖，投在画面里的却是一条条细线。原稿中，空的 `i.tile` 由 CSS 网格排成方块。抽成独立网页对象后，父级网格不再参与排版，元素退回行内显示，只剩左右各 1 px 的边框。

| 原网格里的尺寸 | 原件中单独绘制 | 重新装配后单独绘制 | 实测宽高变化 |
|---|---|---|---|
| 26 × 26 | ![仅左边细线](tiles/dg-before-26.png) | ![恢复第一种方砖](tiles/dg-after-26.png) | 2 × 23 → 26 × 26 px |
| 30 × 30 | ![仅左边细线](tiles/dg-before-30.png) | ![恢复第二种方砖](tiles/dg-after-30.png) | 2 × 23 → 30 × 30 px |
| 34 × 34 | ![仅左边细线](tiles/dg-before-34.png) | ![恢复第三种方砖](tiles/dg-after-34.png) | 2 × 23 → 34 × 34 px |

软件现在[保留测量时的块级显示方式](../../../../../src/main/workbench/contentApply/measurement/prepareMeasurementDocument.ts#L88)。从原件 108 块砖中按尺寸各取一块，离线 Chrome 重新装配后，三块中心都能命中原元素，背景与边框未变。**只复测了三块样本。** 未把整套课件重新装配保存，也没有验证全部 108 块。原件第一站仍需方向键翻页，[原验收保留 `partial` 结论](../glxcheck/DG/README.md)。

本页采用已有离线 Chrome 播放、原稿试排和本机 Microsoft Office 导出记录。复测范围不含桌面安装包、教室投影、实物打印或真人试用。
