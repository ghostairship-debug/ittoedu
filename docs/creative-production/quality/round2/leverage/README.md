# 同一份稿件，工作台能替作者做多少事

[第二轮结论](../README.md) · [原始交付记录](../results.md) · [原始工具请求](../metrics/ledger.md)

**最有用的改动把重复劳动从创作中拿掉。** 选择题按回答后的真实尺寸排，表格公式只写首行，讲稿引用图表的统计量。以下全部复用已经归档的 Luna 请求，没有另起生成会话。与直接交付率分开读。

| 作者投入 | 软件接手的部分 | 能证明什么 |
|---|---|---|
| 完全相同的输入 | 原生题框、演示稿排版、委派清单、同版印样复用 | 在已有输入上可以自动改善的结果 |
| 补一个意图或少写参数 | 流式页、单面印件、成组公式、保存即看稿 | 模型选择这种写法时能节省的工作 |
| 作者指出数据关系、选图或提炼周期 | 引用系列、展开题图和重复格 | 强作者经验可以复用，仍要有人选对关系 |

## 1　课件能不能答完

**先只改通用题框。** 原始的 AG 和 HG 共六题，初始、答对、答错合计 18 种状态。在相同 CSS 尺寸下，AG 第一题答对时最下方内容从 378 移到 203 像素，题框为 205 像素。HG 第三题答错从 460 移到 270 像素，题框为 275 像素。控件和反馈都能看全。较小框最低反馈字号 18 像素，原本足够大的两题维持原排版。若仍放不下，保留滚动和具体缺口。

| 旧题框 | 自适应题框 |
|---|---|
| ![答对后上半部滚走](choicefit/AG1-before-right.png) | ![选项与解释同屏](choicefit/AG1-after-right.png) |
| ![答错后看不到全部选项](choicefit/HG1-before-wrong.png) | ![紧凑排布后可继续改答](choicefit/HG1-after-wrong.png) |

[逐状态尺寸](choicefit/metrics.json) · [宽松框对照](choicefit/roomy.json) · [AG 冷开](choicefit/AG.json) · [HG 冷开](choicefit/HG.json) · [同步布局用时](choicefit/bench.json)。两份回放实点 17 个选项，反馈匹配。每个版本各测 96 次答题，同步布局中位 0.2 → 0.7 毫秒。此处还没有挪动题框，AG 第三页的题仍在画布外，HG 外层卡片仍能滚动。

**再让软件对整页试排。** [原稿](flow/original.md)与[输入](flow/02-呈现脚本.md)逐字比过，只有三处最外层 section 多了 `data-guoling-fit="page"`。浏览器先收空白、重排等宽格，再根据实测行数调整必要的字级。题框原高保留。只处理显式声明的单根静态流式页，绝对定位和变换不参与。无解时恢复原布局和诊断。

| 只修题框，第三页仍不能答 | 加入整页试排，实际选中第一个选项 |
|---|---|
| [![原页底部被裁](flow/before.png)](flow/before.png) | [![原选项、改答和反馈同屏](flow/answer-3-1.png)](flow/answer-3-1.png) |

[直接玩离线版](flow/standalone.html) · [可编辑 GLX](flow/织到星星那一格.glx) · [改前](flow/before.json) · [改后](flow/summary.json) · [导出](flow/export.json) · [逐次点选](flow/offline.json)。三页导航底端从 966、893、1403 变到 657、583、698 像素，原生题高 205，第三页格号与纹样各 24 格，约 22 像素。118 个实例，保存冷开约 4.11 秒，含隔离编译和浏览器启动。导出 2.65 秒。离线 Chrome 在 1280 × 720 实点 11 个选项、往返 4 次，未见页面异常或对外请求。文字格还缺少委托期待的织物质感。

**另一稿把规律交给软件。** [BG 原稿](../metrics/runs/BG.glx)末页有 8 格图案错误、14 格未完整显示。强作者把第一页正确的五格提为一轮，并调整了最小宽度和字重。[新输入](repeat/BG-strong-author.html)用 `data-guoling-repeat="24"`，只给 5 个直接子元素。织带从 2977 减到 831 字符，装配后 24 格都可见、方向正确。改第 24 格不连带改第 4 格。这一步的设计选择属于作者。

[![完整织带，最右为星](repeat/BG-player.png)](repeat/BG-player.png)

[旧画面](repeat/BG-before.png) · [改答](repeat/BG-feedback.png) · [可编辑副本](repeat/BG-strong-author.glx) · [测量记录](repeat/report.json)。Published V4 从第三页入口加载可操作。另一内部直挂脚本跳页后未出现题与导航，未据此认定该脚本或桌面界面可用。

## 2　同一套演示稿，先改善构图，再补画面与事实

三套稿共九页，保持标题、段落、强调项、题图笔画、图表数据和讲稿不变。工作台按文字量、图表点数与画稿比例选择布局。PowerPoint 16.0 实测 46 个独立文本框，超框超过 1 磅的从 2 变到 0。正文最小字号 14 → 18 磅，中位 18 → 24 磅。九页排版函数交替热测九次，中位 0.739 → 1.147 毫秒，不包括写包和打印。[汇总](deckfit/summary.json) · [原尺寸](deckfit/before/stats.json) · [新尺寸](deckfit/after/stats.json)。

| 旧版 | 输入不变的新版 |
|---|---|
| ![原星空页](deckfit/before/SP-2.png) | [![星空页](deckfit/after/SP-2.png)](deckfit/after/SP.pptx) |
| ![原打字页](deckfit/before/IP-1.png) | [![打字页](deckfit/after/IP-1.png)](deckfit/after/IP.pptx) |
| ![原取号机页](deckfit/before/FP-1.png) | [![取号机页](deckfit/after/FP-1.png)](deckfit/after/FP.pptx) |

**排版不会把折线变成星图。** 从上一阶段的[强作者手绘稿](../mechanisms/README.md)抽出[四份可编辑笔画](../../../../../creative-reference/samples/pptx.md)。任意普通工作区笔画也可按同一方式使用。EP 沿用原稿，指定三条 `sketchFrom` 路径，软件分别绘制 32、22、21 个形状，文字、讲稿、图表及内嵌表都保留。三页画稿的紧凑 JSON 片段从 5022 个字符变成 229 个字符，按本次真实绝对路径计。作者选图，工作台读入和排版。星点是装饰。

| EP 原件 | 软件排版加上强作者画稿 |
|---|---|
| ![原首页](reference/before.png) | [![新版首页](reference/EP-1.png)](reference/EP.pptx) |

[输入](reference/EP.json) · [第二页](reference/EP-2.png) · [第三页](reference/EP-3.png) · [可编辑稿](reference/EP.pptx)。此例同时改变题图和排法，不能单独归因于其中一项。

**同一数据只算一次。** FP 的 7 个新版时间按原序为 3、3、4、22、3、4、3 秒。原稿把中位数错写成 4 秒，重排后这个错误照旧。作者将涉及统计量的文字改为引用，如 `{{新版.median}}`，开启 `chartText:true`。软件从图表一次算得均值 6、中位数 3，跨页填入大字、正文与讲稿。这里没有给出应填数值。作者仍负责判断平均口径、样本和建议。写入结果是普通文字，同批 `chartValue` 改动先算，未指定改动的文字保留。改图后没有持续绑定。

[原稿](../metrics/runs/FP.pptx) · [只重排，数仍错](deckfit/after/FP-2.png) · [引用输入](reference/FP.json) · [修正印样](reference/FP-2.png) · [可编辑稿](reference/FP.pptx) · [两例读回](reference/results.json) · [真实工具回放脚本](replay.ts)。在仓库根运行 `node --import tsx docs/creative-production/quality/round2/leverage/replay.ts` 可从归档请求制作独立副本。图表引用和画稿选择由本次开发者指定，均未算作自主生成。

## 3　手写区与计算表

| Word 原请求 | 只加 fitOnePage | 省掉记录行的猜测尺寸 |
|---|---|---|
| [BW 戏服单两页](word/BW-original.pdf) | [仍为两页](word/BW-locked.pdf) | [一页](word/BW-auto.pdf)，四行各约 17.69 毫米。[可编辑](word/BW-auto.docx) |
| [JW 展签两页](word/JW-original.pdf) | [仍为两页](word/JW-locked.pdf) | [一页](word/JW-auto.pdf)，六行展签与三条书写线各约 16.14 毫米。[可编辑](word/JW-auto.docx) |
| [FW 暗号一页](word/FW-original.png) | [仍为一页](word/FW-auto.png)，前两题间距从约 5.4 增至 27.6 毫米 | 无需省略参数。[可编辑](word/FW-auto.docx) |

保留原文、字号、明确给定的下限和分页。仅对空单元格所在的记录行、独占段落的下划线及 `writingLines` 分配余高，最终以 Word 印样为准。八次 Word 16.0 后台导出和编辑副本读回见[记录](word/results.json)。JW 日期对应错误不会因重排消失。FW 第三题行内书写线仍密。BW 给理由的列还偏窄。

[Excel FX 原请求](../metrics/runs/FX.json)删除 D7:F10 的逐格公式，加 `fillDown:["D6:F10"]`，按首行公式平移相对引用，费率和上下限用绝对引用。明细公式 15 条降到 3 条，全表作者给 8 条，文件仍含 20 条可编辑公式。整条工具请求 1626 → 1201 字符，少 26.1%，[工具定义](fill/tool.json)增加 136 个字符。预热后各一次创建、重算和序列化 81.02 与 69.68 毫秒。布局、公式和读数一致，在 Excel 16.0 中把 B8 从 45 改为 69.05，应付合计由 524.40 增至 548.44，保存重开保持。[工作簿](fill/fillDown.xlsx) · [改数副本](fill/excel-edited.xlsx) · [果铃回放](fill/software.json) · [Excel 回读](fill/native.json)。

## 4　减少往返和重复上下文

- **同版再看。** 复用 [RCP](../metrics/runs/RCP.json) 的前三次请求，读的是 CP 文件。首次取三页 25.814 秒，再看三页 0.388 秒，单看 2、3 页 0.323 秒。只保留本任务最近一份同路径、同版本的已排 PDF，按请求重新出图和定位。改版后重新排，结束任务即释放。[实测](print.json) · [脚本](print.ts)。首看仍慢，这三个数字没有计入生成时间。
- **写入带图。** 将 [JP 原请求](../metrics/runs/JP.json)通过工作台执行引擎回放。新建、读取两步合成一次 `office.create` 加顶层 `preview:true`。工具文本回执 38,191 → 19,809 字节。均有 3 张实图，合计 467,692 字节。含图片消息总量只少约 2.8%。软件时间 25.931 → 24.567 秒，旧路径先跑，不能推定端到端提速。两条路径都能从历史回看第二页。[回执](inline.json) · [局部实图](JP.png)。
- **正式页委派。** AG 的三页委派原来把 608 项工程文件目录重复塞进说明。新版保留正式入口和清单地址，完整清单与材料继续可读。旧版输入函数复现历史说明，新版函数将该段从 349,908 缩至 6,663 字符。实读三份清单、三个入口。另四个文字子任务保持原样。按 o200k_base 估计该段约 157,967 → 3,025 token。若仍为 41 次请求且其他内容相同，可少约 635 万含缓存输入，这是推算值。[函数对照](context.json)。
- **工具说明。** `project.apply` 的描述在导出后单行 2589 字符，按客户端 2000 字符读取会截成非法 JSON。缩短重复说明并保留原工具结构，完整能力目录截行读取测试通过。

## 5　匿名偏好与代价

两位独立模型上下文只看到各对印样和简短任务说明。顺序一正一反，A/B 位置混排。五对的新版依次是 A、B、A、B、B，对应 SP 第二页、IP 首页、FP 首页、EP 首页、FW 首张。原始意见见[甲](reviews/甲.md)和[乙](reviews/乙.md)。前 3 对完全同参，第 4 对增加作者画稿，第 5 对加单页分配选项。这组是按已知问题选的页面，无法外推整稿成功率。

两位都更愿意用新版。甲单论美观更偏爱 SP 旧版的图文平衡。乙指出图表省去刻度后需要依赖标签。前后两版的 IP 首页都看不出四类人数，FP 只看首页也发现不了第二页中位数的错误。判断准确性仍需要听完整讲稿、改动输入或走完交互。
