# 让作者的时间花在构思上

[四份独立成稿与成本](README.md) · [强稿的简化请求](components/compact.json) · [可编辑结果](components/compact.pptx) · [部件印样](components/components/contact.png) · [创作参考入口](../../../../creative-reference/README.md)

**优先保留能够迁移的创作决策。** 哪个形象能承载转折，比较哪两组证据，何时让读者尝试，交给作者。重复绘图、分配空间、从图中取数、生成表格、处理文件格式、改动后保留人工编辑，交给软件。下面把对照时可用的能力和看到作品后才做的改造分开。所有回放均使用旧输入或冻结稿，未再请求作者出新作品。

## 一、让同一幅画讲出前后两件事

对照时已经支持 `svg`、`labels`、`artPosition`、逐页配色、手定图表区、`sketchFrom` 和[六幅可换色插画](components/drawings.png)。两位果铃作者都自己设计了图，未直接复制现成母稿。强作者用了 83 个原生图形画出第一幕，最后一幕还有 75 个。逐个重写这些图形会消耗本可用于打磨叙事的时间。

**交稿后增加了按图层复用。** 在[手势画稿](../../../../creative-reference/samples/drawings/hands/README.md)里，地面、高窗、手臂、磨痕和前后两种姿势共用坐标。作者用 `svgFrom` 取得画稿，再用 `<use href="#open-hand"/>` 只取手。握物时把物件插在拇指与四指之间。这种遮挡关系能迁移到车把、拉杆或交接动作。直接换一行标题，保留不相干的场馆和栏杆，会把前一个故事也带进来。

| [线垂下，纸鸢还在手边](components/components/1.png) | [线绷紧，重心移到前脚](components/components/2.png) |
| --- | --- |
| ![起飞前](components/components/1.png) | ![起飞后](components/components/2.png) |

这是同一份[纸鸢分层画稿](../../../../creative-reference/samples/drawings/scenes/README.md)的两个状态。用 `#meadow` 保留远景，替换 `#before` 与 `#after`。左侧留给作者安排问题。这里是软件能力演示，没有交给模型另做一份课件。[只取手势的实图](components/components/6.png)展示了同一路径如何省去背景。

[读取与组装](../../../../src/main/workbench/execution/AgentFileService.ts)复用工作区及随附参考库的已有读取权限。同批请求同一路径只读一次。[矢量转换](../../../../src/main/workbench/office/pptxVector.ts)把常见 SVG 几何、曲线、组变换、本地引用、圆头和虚线转成 DrawingML。色彩角色可跟随页面。文字另用原生标注。滤镜、蒙版、外部引用和复杂 CSS 等效果超出此转换范围，未应用的内容看工具诊断。库文件变动不改已交付文稿。

## 二、把专业的信息编排变成普通请求

66 的第 2–4 页用 37 个手排标注和 14 条线画三张表。交稿后加入 `table.rows`、`emphasis` 和可选列宽，33 个单元格交给 PowerPoint 原生表格。局部改值通过 `tableCell`，表格仍能整体移动。图用来比较方向，表展示原始计数和分母。只有一组数字时，优先用大字或图本身。

| [B · 强作者原始排法](decks/66/final/3.png) | [A · 同一页复用原生表格](components/compact/3.png) |
| --- | --- |
| ![原来逐项手排](decks/66/final/3.png) | ![改用原生表格](components/compact/3.png) |

两位新的独立模型评审只看题面与两套全页印样，一位先看 A，一位先看 B。[第一位](components/look1.md)和[第二位](components/look2.md)都判断两版接近，略偏好 A 的百分比层级。B 的柱子更高，反转更醒目。页脚仍偏细。两份意见没有加入四个正式分数。

- [无需坐标的三页](components/automatic.pptx)使用自动图表与表格排法。[原生字框测量](components/automatic-bounds.json)下，33 格均在格内，仅 4 个按作者要求分成两行。[自动布局第 2 页](components/auto-2.png) · [第 3 页](components/auto-3.png) · [可直接套用的最小输入](../../../../creative-reference/samples/drawings/evidence.md)。
- 要保留原作者的精确位置，可用 `table.box` 和 `chart.box`。[构图算法](../../../../src/main/workbench/office/pptxComposition.ts)按图形比例、图表宽度、表格列数和文字量分配空间，作者圈定的外框由作者留空。[表格算法](../../../../src/main/workbench/office/pptxTable.ts)按行内信息层级和同列文字宽度统一字号。过密的长表需要编辑取舍，更适合工作簿或分页阅读。

### 复用到底省了多少

| 在同一份 66 号源稿上改变表达方式 | 原请求估算 Token | 使用部件后 |
| --- | ---: | ---: |
| 封面和结尾，改为按名调用原生画稿 | 8,377 | 1,284 |
| 第 2–4 页，把表收成单元格，保留图表和其他文字 | 4,759 | 2,876 |
| 第 5 页，未改 | 1,746 | 1,746 |
| 整份紧凑 JSON，含其他字段 | **14,917** | **5,941** |

[原稿参数](decks/66/source/deck.json) · [复用参数](components/compact.json) · [软件实测](components/report.json) · [原稿](decks/66/final.pptx) · [复用版](components/compact.pptx) · [复用版六页印样](components/compact/contact.png) · [逐页文字、图表与讲稿对照](components/comparison.json)

只把原画转换为共享素材，删去逐格位置和分隔线，加入原生表格，对既有数值引用启用后续关联。页面主题、文案、讲稿和图表数据均来自冻结稿。按同页文字逐行比对包含重复次数的集合，88 行无增删，六页备注及三个原生图的分类、系列和数据一致。表格间距、字号和绘图区有变化，见上图。

按 `js-tiktoken` 的 `o200k_base` 对两份 `JSON.stringify` 紧凑请求估计，路径按仓库相对写法。字符量 36,230 → 13,549。单次本地工具调用 846 毫秒，未含进程启动和印样。**60.2% 是已有资源可用时的请求缩减。** 原创第一幅图、制作素材库、阅读和选取资源仍有成本。作者可以用程序生成长 JSON，单次请求的估算不等于模型实际输出，也不能叠加到正式对照节省的百分比中。

## 三、让原数、画面和讲稿各自只改一次

对照时已有 `chartText:true`，可一次性取分类值、序号、统计量、极值对应名称和首末差。66 用到了分类与序号，26 开了开关却仍自己写数。材料里若既有总数又有组别百分率，直接加百分率会误导观众。需要作者明确用哪个分母和口径。[参见同一张分组图加上按系列计算的合计](components/components/4.png)。这张演示由研发者指定需要合计，未改动 26 的评分稿。

交稿后增加可选 `chartText:"linked"`。[原生回存实证](links/README.md)中，改第三页数据，第一页标题 18 → 21，备注 2 → −1。此前在 PowerPoint 里手改的 99 和斜体、位置保留，回执指出受影响位置。关联信息保存在原生文字片段，跨页、表格、备注可用。选区操作不能扩散到其他页。手工覆盖、去掉扩展信息、在其他程序改图和只写常数都可能使文字不再跟着变。关联只覆盖明确的引用，是否仍应建议原来的方案由作者决定。

需要保留手工排版时，可用 `replacePhrase` 在指定形状内替换唯一短语。[旧稿回读](components/phrase.json)中两处形状三段改写只涉及第一页。跨行替换要保留换行数。[混合公式工作簿](edit/README.md)的局改先在内嵌表保留并重算公式，再同步受影响的图表数值。可以改输入，不能用常数直接覆盖原公式。图外未建立关联的独立标注仍要复核。

### 同一个原则在其他格式中的结果

| 媒介 | 作者决定 | 软件实现与验证 |
| --- | --- | --- |
| [GLX](glx/README.md) | 从哪些可见属性归类，题目问柜内还是柜外 | 属性生成按钮、判定与理由。断网实点 9 项，回看和重试有效。仅装配时求值，任意自绘图形还未与规则共享状态 |
| [Word](word/README.md) | 主线、分支、距离、单向或往返 | 原生表格绘制环线和支线。Word 实际印样一页，改地名再用果铃改距离，两处都保留。没有自动相加路程 |
| [Excel](excel/README.md) | 比较哪几列、相同单位和参照范围 | 同尺度数据条与共享公式。改目标 10 → 15 → 10，实机 Excel 重开后 24 条逐日公式、4 项汇总和两个数据条仍有效 |

## 四、让看稿直接服务于局改

共用真实 PowerPoint 印样揭示了两种通用缺陷，单看 XML 或文字框检测都会漏掉。

- [第 3 页高柱标签被吞](decks/66/first/3.png)。作者精修时改为比较百分点差。软件端也修了原始情形，按标签、标题和图例给绘图区留空间，[90 和 95 可以直接读](components/chart-room.png)。[改到 195 后仍自适应](components/chart-edited.png)，这里的 195 仅测试缩放，旁边的旧文字未联动。
- [标题底色挡住了关键反光](decks/26/final/6.png)。自动满版排法现在考虑插画轮廓、标注区域和文字边距，实际复用同页请求后[银把手与白线重新分开](components/components/3.png)。水平和竖直细线的局部遮片可编辑，之后移动标注需一起选中遮片。全手动构图保留作者放置的对象。

两条修复都发生于四份原作完成后。定向回放只回答软件能否实现作者已经决定的设计。第一轮看稿时模型是否会主动选对表达方式，仍须以其独立交付来衡量。

## 如何复用

在仓库根运行 `node --import tsx docs/creative-production/quality/round3/replay.cjs`，会在 output 下创建独立的 q15-replay 目录，写入两份 PPTX、请求和数字记录。依赖项目现有 Node 环境，无需请求模型。要在装有 Microsoft PowerPoint 的 Windows 上查看原生导出，可用[实测说明](engine/README.md)。[操作入口](../../../../.agents/skills/office-content/SKILL.md)与[进阶用法](../../../../.agents/skills/office-content/references/pptx.md)继续按需分开。
