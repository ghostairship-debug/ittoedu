# 果铃第三批第一阶段 · 连续局改与缓存

2026-12-28 · [阶段约定](../HARNESS_BATCH3.md#stage-1) · [逐请求账](file:///D:/Guoling-Acceptance/harness-third-stage1/metrics/requests.md) · [分段原数](file:///D:/Guoling-Acceptance/harness-third-stage1/metrics/stages.json) · [本机复验入口](file:///D:/Guoling-Acceptance/harness-third-stage1/README.md)

**短改样本达标，整阶段部分达标。** 主线普通发送后，改标题和改颜色分别在 **5.488 秒、5.442 秒** 能双击继续编辑。先明确绑定局改、再让软件按实际结果回执，隔离试验分别为 **2.792 秒、3.826 秒**。两轮合计少等 4.312 秒、少用 5,543 AU。只有两次具体动作，不能据此承诺日常分位数。

**最大的失败发生在工作台预览。** 极光两组独立页沿同一路径换稿，旧档、同价实发方向和改草稿均正确。工作台内更改脚本后，预览换了存储来源，刚发出的记录在新画面里消失。用户此时看不到要求的正确结果，也就不能按落盘或答复时间算达标。消息分块未带来可计量的跨轮命中。

| 处理 | 决定 |
|---|---|
| 保留 | 普通聊天的流程选择、已绑定字段的“只改文字”、当前稿、同版定位、批量只读与自由扩读、实际保存和交付检查 |
| 仅保留试验 | 用户明确要求局改且原件已绑定时直达原有 `produce/edit`，成功时只回实际保存位置、修改数及作者说明。提速证据集中在短改，失败收尾还需真实集成验证 |
| 不采用 | 不按选区或文案猜写入意图，不全局省掉答复，不为缓存增加原文或保温请求，不将分块、纯索引或重开升为默认 |
| 停点 | 仅完成第一阶段取证。未改变产品默认行为、安装、发布或其他阶段。待用户确认 |

## 1　先复盘旧账

复核了[第二批分段账](file:///D:/Guoling-Acceptance/harness-second-1228/metrics/stages.md)、[逐发账](file:///D:/Guoling-Acceptance/harness-second-1228/metrics/requests.md)和[极光旧 B 二改原始记录](file:///D:/Guoling-Acceptance/harness-second-1228/runs/aurora/B/sol/A/followup/)。旧 B 二改总计 13.484 秒。提交后 0.304 秒发出入口请求，4.087 秒收回，4.125–9.057 秒为作者请求，9.116 秒首落盘，10.440 秒观察结束，独立答复用去 2.850 秒。旧表没有当前画面与下一次编辑的读回。由此选择先测实际可操作时刻，再拆入口和收尾。

下表是**历史样本**。每格为提交至终态秒数 / AU。极光从相同手改底稿开始连续两改，第二轮各自承接首改。松林为另开会话修改同一份已署名稿。旧 C 的松林曾改它自己的首稿，未混入同稿栏。

| 旧版本 | 极光首改 | 极光二改 | 松林同稿 | 三段合计 |
|---|---:|---:|---:|---:|
| D 第一批修订 | 31.674 / 27,141 | 11.886 / 23,820 | 92.895 / 41,636 | 136.455 / 92,597 |
| B 第二批主对照 | 27.241 / 26,643 | 13.484 / 24,421 | 115.353 / 47,732 | 156.078 / 98,796 |
| F 索引与同版定位 | 29.667 / 15,489.20 | 17.260 / 8,661.65 | 98.796 / 35,832.70 | 145.723 / 59,983.55 |
| G 混合供料 | 26.137 / 26,153 | 15.719 / 6,764.45 | 114.045 / 47,671 | 155.901 / 80,588.45 |
| C 原生 Codex | 78.619 / 47,320.65 | 44.291 / 19,722.20 | — | — |

- F 三段比 G 少 20,604.90 AU。未缓存输入省 17,447，缓存输入多付 2,622.10，输出省 5,780。F 三次作者首发缓存均为 0，54,651 个命中全部在同轮补读之后。旧 B 两轮原件消息开头实际相同 33,122 字符，作者系统消息和工具一致，二改首发仍为 0。F 的两条索引仅有 23 个相同开头字符，故另取有长公共原文的稿件验证分块。
- 极光首改 F 作者首次输入 1,258，G 为 20,306。F 三次请求补料共 10.188 秒，节省输入却没更早交付。二改 G 反比 F 少 1,897.20 AU、快 1.541 秒。松林 F 第四次查读把字面查词和有终点的范围合到同一调用，随后重新查词。当前 [productionRead](../../../src/main/workbench/execution/productionRead.ts) 已明示分开用，[authorRead](../../../src/main/workbench/execution/authorRead.ts) 返回诊断。保留同一响应并列多个独立读取。旧 F 的手机纪念戳还有末字断行。
- 旧版本的时间点、供料和会话生命周期并不完全相同。复用有效的历史极光 C、D、F、G 与松林 D、F、G，补实发松林同稿 C 和点选 D、C。没有重跑旧批次。

## 2　新实测条件

主线 `main` 起点 `4f2b1450e`，冻结桌面构建 `5b3969d9ad81`，构建时间 2026-12-28 17:25:47 北京时间。两者间产品源码、测试和 package.json 无差异。历史 D 为 `da5293192f70`。Windows、Electron 隐藏窗、Playwright、各组独立工作区及用户目录。全部已计量模型样本为 **gpt-6.2-sol / high / default**，使用已有订阅，C 为 Codex CLI 0.180.0。AU 按未缓存输入 + 0.05 × 缓存输入 + 5 × 输出计算，输出含推理，仅作统一估算。每格一例，入口拆分分批进行，网络与模型生成波动均在内。

本轮 **B** 标记当前主线普通入口，和旧表 B 分开。**E** 在试验驱动明确选择目标，直接发给同一作者，保留模型答复。**S** 再将已确认保存且无待办的单文件成功回执交给软件。**T** 是已有“只改文字”。[显式入口试验](file:///D:/Guoling-Acceptance/harness-third-stage1/direct.cjs)只在冻结副本中启用，驱动预先绑定本次动作并点提交，没有完整的产品按钮。普通入口由模型自然选择。C 在原生工作区写文件并可调用离线浏览器，果铃沿旧配置拒绝额外本机命令。C 获得同步好手改的同稿与标题定位说明，无工作台点选、未保存稿或内联编辑能力。额外人工传递时间缺测。

点选和极光取按钮真实 click，松林用驱动提交时刻，C 用 turn 的 start 至 end。记录可见区域的目标内容或计算样式，再次双击并读回聚焦、可编辑的新文字，执行完成后复核同文档、手改和磁盘。时间为实际观测上界，含自动化调度，不等同屏幕发光时刻。D、T 需点击保存，完整列含保存读回。启动、同步放行、人工动作、独立验收单列，重叠的区间不相加。每次委托均为修改，首创用量为零。

## 3　点选后多久能继续改

[起稿](file:///D:/Guoling-Acceptance/harness-third-stage1/cases/point/others/index.html)先双击把“寄自南岸”改为“寄自北岸”，确认磁盘仍为南岸、编辑器为未保存北岸。实际点选标题，引用条出现“标题 · 海风小站”，要求改为“晚风小站”。B、S 再重开客户端恢复原会话和同一文件，确认新标题和署名仍在，点选后只改标题颜色。按可见和再次可操作中较晚者判定，≤10 秒通过。

| 动作及证据 | 正确可见 s | 再次编辑 s | 完整交付 s | AU | 结论 |
|---|---:|---:|---:|---:|---|
| [B 普通改字](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/point/B/sol/A/initial/point.json) | 5.203 | 5.488 | 7.922 | 3,739 | 达标，自动保存 |
| [E 直达、模型收尾，修后](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/entry2/E/sol/A/initial/point.json) | 3.103 | 3.329 | 8.660 | 1,822 | 达标，答复较慢 |
| [S 直达、软件回执](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/entry/S/sol/A/initial/point.json) | 2.538 | 2.792 | 2.990 | 1,057 | 达标，自动保存 |
| [T 只改文字](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/point/T/sol/A/initial/point.json) | 3.238 | 3.460 | 3.971 | 117 | 达标，会话 3.191 秒，保存另点 |
| [D 历史普通入口](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/point/D/sol/A/initial/point.json) | 3.645 | 3.805 | 6.548 | 5,624.30 | 达标，会话 6.124 秒，保存另点 |
| [C 原生同稿改字](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/point/C/sol/C/r1/) | 缺测 | 缺测 | 14.182 | 7,323.70 | 不判跟手，首写 11.733 秒 |
| [B 普通改色](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/point/B/sol/A/color/point.json) | 5.115 | 5.442 | 7.544 | 4,039 | 达标 |
| [S 直达改色](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/entry/S/sol/A/color/point.json) | 3.670 | 3.826 | 4.039 | 1,178 | 达标 |

B、D、T、E、S 改字前的手改分别为 1.075、0.614、0.968、0.549、0.659 秒。定位至内容就绪分别为 0.536、0.530、0.386、0.637、0.657 秒，含同步等候到实际提交为 7.169、0.715、6.933、0.740、1.158 秒。改色 B、S 定位就绪为 0.511、0.493 秒，至实际提交 0.642、0.635 秒。使用自动填入和点击，不能解释为真人打字速度。D、T 单独保存动作分别 0.245、0.474 秒。目标改色为 RGB(179,68,41)，正文和署名仍为 RGB(4,61,80) 和 RGB(33,113,110)，双击时已聚焦新标题，收尾后未回退。

### 入口与收尾的归因

| 改标题 | 入口请求起止 s | 作者请求起止 s | 应用 / 保存完成 s | 观察起止 s | 回答请求起止 s |
|---|---|---|---|---|---|
| B | 0.276–2.162 | 2.182–4.986 | 5.048 / 5.393 | 5.482–5.794 | 5.890–7.843 |
| E 修后 | 省去 | 0.245–2.840 | 3.002 / 3.374 | 3.392–3.642 | 3.712–8.561 |
| S | 省去 | 0.276–1.972 | 2.047 / 2.511 | 2.530–2.898 | 省去 |

三者使用同稿、同选区事实、同一修改要求和作者工具。运行身份不同，作者输入 952 / 955 / 952，输出均 21。B 入口耗时 1.886 秒，作者比 E 慢 0.209 秒。B 与 E 再编辑相差 2.159 秒，主要差在入口。B 可操作比答复开始早 0.402 秒，E 早 0.383 秒，省去答复对完整结束有价值。**E 可更早动手，完整交付却比 B 晚 0.738 秒。** S 的作者还比 E 快 0.899 秒，不能把可操作差额都归于短回执。标题未另见解锁事件，改色 B、S 分别在 4.958、3.053 秒收到未锁通知，仍以实际动作读回为准。

两次 B、S 用户等待合计 10.930 / 6.618 秒（少 39.45%），完整交付 15.466 / 7.029 秒（少 54.55%），7,778 / 2,235 AU（少 71.27%）。改色时主会话额外说明了标题定位，属于自然路线差异。D 直接选了 file.patch，第二发命中 4,146。T 只给作者所选文字与要求，输入 77、输出 8，最省，无法替代改色。B、E、S、T 短改首发命中和补读均为 0。C 首条公开用量更新缓存 9,728，三条共 35,414，不能归成这份作品的跨轮命中。

## 4　极光与松林

### 极光邮局

[手改底稿](file:///D:/Guoling-Acceptance/harness-third-stage1/cases/aurora/others/index.html)和两次原话沿用第二批。B、S 每轮同时发题，各自承接第一版，客户端重开后核对会话身份。第一轮都已经验到横发 12 枚，二改前通过本页控件得到竖发同价 18 枚。控件准备由程序触发页面自己的点击和输入，未写入预设存档。独立验收另用真实鼠标和触摸仿真。

| 组与阶段 | 用户看到旧记录后的正确变化 / 可继续操作 | 首落盘 / 完整终态 s | 作者补读等待 s | 未缓存 / 缓存 / 输出 | AU |
|---|---|---:|---:|---:|---:|
| [B 首改](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/B/sol/A/initial/log.json) | 未看到 / 缺测 | 26.450 / 30.321 | 6.798 | 9,151 / 4,505 / 866 | 13,706.25 |
| [S 首改](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/S/sol/A/initial/log.json) | 未看到 / 缺测 | 31.690 / 32.494 | 14.129 | 7,625 / 16,646 / 868 | 12,797.30 |
| [B 二改](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/B/sol/A/followup/log.json) | 未看到 / 缺测 | 12.055 / 16.224 | 1.838 | 5,967 / 1,745 / 380 | 7,954.25 |
| [S 二改](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/S/sol/A/followup/log.json) | 未看到 / 缺测 | 11.756 / 12.421 | 5.470 | 5,531 / 5,124 / 278 | 7,177.20 |

**四轮均不能认定在 10 秒内跟手。** 补读等待列是返回 read 调用的请求时长合计，多项并读按一次计。首发缓存四轮为零，表中命中全来自轮内。B 首改两轮取材，第二轮并列四项。S 首改四轮取材，比 B 多花 7.331 秒，最终晚 2.173 秒。二改 B 另交代前文，一轮补读，S 两轮。两组合计 46.545 / 44.915 秒（差 3.50%）、21,660.50 / 19,974.50 AU（差 7.78%）。生成波动、稿件差异和不同补读足以影响排序。两组首发都看到第 3 页的定位，却能到讲评、计费、发报逻辑和其他样式区取材。重开后文档身份和版本已变，二改均无“上次局改”节选，不能按同一会话推断同版命中。

**工作台与成品需分开处理。** 首改观察到空讲评，观察脚本接着点关闭超时，缺少首次存储状态。二改已直接读回保存提示及本源有已寄记录，两端换版后预览来源改变，本源没有该记录。B 第 12.515 秒与 S 第 12.343 秒均见“尚未成功发报”。参见 [B 画面](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/B/sol/A/followup/lost-record.png)和 [S 画面](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/aurora/S/sol/A/followup/lost-record.png)。[脚本换版重载](../../../src/renderer/documentFiles/html/HtmlPreviewPane.tsx#L736)会取得[新租约](../../../src/main/workbench/htmlPreview/HtmlPreviewService.ts#L402)，[预览来源](../../../src/main/workbench/htmlPreview/htmlPreviewProtocol.ts#L4)随之改变。该观察只证明新预览无法读取原记录，未证明旧数据被删除。未让不同预览共享权限，也未将运行存档塞回作品。

- [B 离线动作](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/aurora/main/summary.json)与 [S 离线动作](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/aurora/direct/summary.json)均从原稿解题建档，在同一文件路径依次换上两稿。保留“北境 12 号电台 · 云松小队”、原猜想、解释和四项读数。选择竖扫 24 枚会被拦下，之前的横扫 12 枚不变。换组后两边各 18 枚，只标实际竖扫。之后改草稿、换方向、重开都不移标。见 [同价改草稿后](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/aurora/main/followup/draft-result.png)和 [横发对照](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/aurora/direct/followup/horizontal-12-result.png)。
- 两次独验耗时 26.519、26.413 秒，含真实建档 8.616、8.643 秒。零模型 AU，首次成品均过，无反馈返修。离线通过不能补记工作台的可见时间。

### 松林夜邮

[同一份已有署名底稿](file:///D:/Guoling-Acceptance/harness-third-stage1/cases/edit/others/index.html)，两组另开会话、同题同时发出。包含换图、换值、规则和明确要求的改法说明。归为跨区域重绘。两端都缺少生成时当前画面与下一动作的实测，不能算 10 秒达标。旧驱动将末尾的 `--plan` 当成批次名，使这组按原定条件提前放行，本轮已修正参数解析，保留实际目录与首发，不重发。

| 组 | 首写 / 完整 s | 未缓存 / 缓存 / 输出 | AU | 原件和验证 |
|---|---:|---:|---:|---|
| B | 102.461 / 109.529 | 20,973 / 0 / 5,198 | 46,963 | [交件](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/--plan/B/sol/A/initial/artifact/index.html) · [双端动作](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/edit/main/verdict.md) |
| C | 167.044 / 225.933 | 36,594 / 452,157 / 9,554 | 106,971.85 | [交件](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/--plan/C/sol/C/r1/artifact/index.html) · [双端动作](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/edit/native/verdict.md) |

B 选流程 1.783 秒、作者 100.411 秒、答复 5.645 秒，无补读，作者首发缓存 0。C 有 14 笔用量更新，执行了浏览器自查，包括 11 次点击、11 次快照。B 含修少用 51.52% 时间、56.10% AU，但自检负担不同。相较旧 D、F，当前 B 时间和 AU 都更高，不能断言主线赢过已有供料。两组无反馈返修。实际答复都能指到面值、图形和双星规则。B 作者单独给出改法，主会话准确转述。C 过程一度把松针叫成松枝，末答正确。

桌面 1366×768 和手机 390×844 触摸仿真，离线 Edge 独验各 13.961、13.878 秒，零模型 AU。两处“寄自云杉坡”、雪狐图形和面值 4、其余 2/5、邮资 7、6/8 拦截、撤销、清空、写下一封均通过。2+5 盖双星，按说明仅把副本雪狐改为 3，2+2+3 不盖。B 长方戳、C 圆戳均无旧 F 戳名断字。[B 手机](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/edit/main/phone-08-sent-receipt.png)提示末尾“上。”单独成行，[C 手机](file:///D:/Guoling-Acceptance/harness-third-stage1/quality/edit/native/phone-08-sent-receipt.png)也有短尾行。两章寄出后回执底部分别超出屏幕 83 和 110 CSS 像素，可滚动查看。这是同稿修改结果，不和旧首创三章视图混算。未用实体手机，未做用户满意度评价。

## 5　固定路径，只改消息边界

[新配对](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/runs/plan.json)使用极光历史 s 首改稿，在隔离供料层固定为每轮一份当前原文。排除无手动定位的自动首屏，保留当前版本和读取能力。两组均走 S，先改未发报提示，再改讲评标题。每轮输入按拼回的原文、委托、工具及系统消息核对，首轮实际落稿也相同。分块点在脚本和 renderLog 之前，无填充或重复正文。

| 路径 | 首轮 s / AU | 二轮 s / AU | 合计 s / AU | 二轮作者第一发缓存 |
|---|---:|---:|---:|---:|
| [整段，同进程](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/runs/first.json) | 4.098 / 20,648 | 10.974 / 20,622 | 15.072 / 41,270 | 0 / 20,507 |
| [分块，同进程](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/runs/second.json) | 5.276 / 20,656 | 8.650 / 20,750 | 13.926 / 41,406 | 0 / 20,515 |
| [分块，重开](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/reopen/second.json) | 3.537 / 20,656 | 2.987 / 20,630 | 6.524 / 41,286 | 0 / 20,515 |

- 两轮原件消息共有 59,535 个起始字符，分块组前两条 33,594、25,451 字符完全一致。六发均为作者首发，全部零命中，无轮内补读。分块同进程多 136 AU，其中边界合计多 16 个输入，作者第二轮替换范围不同多 24 个输出。重开到再次提交另 5.197 秒，合计 11.721 秒。亲和标志延续，重开按首轮已冻结选择与同会话重建后仅记录是否一致。路由、缓存是否写入以及未命中原因仍未知。时间快慢无法据此归因缓存。
- [同进程实物](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/runs/verification.json)与[重开实物](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/fresh/reopen/verification.json)点开讲评核到新提示和标题，合计 1.118、0.827 秒，零模型 AU。表内为提交到终态，未测当时可见和继续编辑，不计入短改达标率。
- 软件同版定位、服务端缓存、免作者调用的成果复用分开。旧版 F/G 曾借同版定位减少首发，主线重开极光此次未命中同版节选。S 省的是主会话调用，两轮都真正召了作者。本轮没有利用旧节点成果免掉创作。

## 6　失败、修后和总账

1. 显式入口试验第一次直接替换了提交按钮的子内容，还遗漏宿主操作标识，界面报错。E、S 分别在 24.653、24.664 秒发出停止，隔离客户端在 126.012、125.247 秒退出。未到作者，发包和 AU 均为 0，未改目标文件。两处一并修正，未单独断言哪一处导致卡住。
2. [E 首次真正调用](file:///D:/Guoling-Acceptance/harness-third-stage1/runs/entry/E/sol/A/initial/runs.json)第 4.693 秒可见、4.933 秒可编辑，但模型答复误走初发校验，报“最终请求丢失了原用户输入”。5.151 秒终态 partial，1,057 AU。原件已保存。把此回执识别为接续请求，在新隔离副本上验证修后路径。两次有调用的尝试合计 **13.811 秒、2,879 AU**，另有前述零调用故障。没有覆盖或重放旧写入。
3. 早期缓存试验的[首轮](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/runs/first.json)整段 3.220 秒 / 20,379 AU，分块 6.148 秒 / 20,387 AU，实物通过。首稿自动打开后增加页面引用，二轮实际切到结构索引。[旧驱动误判缺料](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/runs/diagnostic.json)，两组均未进入二轮作者，主会话重复交回。[中止账](file:///D:/Guoling-Acceptance/harness-third-stage1/cache/runs/failed-second.json)为 21.017 秒 / 已知 3,468 AU、21.040 秒 / 已知 4,342 AU。两笔末次答复被停止，用量和服务端结果未知。该组共已知 48,576 AU。没有重发。修正供料后换了独立稿和两条新要求。
4. 软件回执不应把已修改、已保存和已确认全部交付混写。后补的[失败分支](file:///D:/Guoling-Acceptance/harness-third-stage1/receipt.cjs)复用先前保存、作者说明和缺料记录，并输入保存失败、版本冲突、观察未完成三条确定性样例。[离线结果](file:///D:/Guoling-Acceptance/harness-third-stage1/metrics/receipt.json)约 1 毫秒、0 AU。能保留诊断、标明 partial，不能据此认定真实磁盘故障、并发写入或改后完整客户端均已验。实发的 S 只证明成功路径，失败分支未接入主线。

[折算总账](file:///D:/Guoling-Acceptance/harness-third-stage1/metrics/summary.json)包括点选、极光及松林的全部可计量尝试 221,526.85 AU（含 E 的 1,057），另有有效缓存试验 123,962 和早期中止组已知 48,576。**本轮实发至少 394,064.85 AU，另两笔未知**。各组并行、准备和用户操作不同，不合成一次用户耗时，不把研究投入当成产品单次消费。独立验收、编程及本次分析不折算为作品 AU。

## 7　建议与停点

建议先决定工作台同一打开稿换版时是否应延续预览存档。若要处理，最小验证是同一文档脚本换版后讲评仍在，新开另一份作品仍隔离，旧资源访问随原租约失效。不要把运行数据写入作者稿或独立交件。这个验证未启动。

若确认按原顺序进入第二阶段，先用货站旧回执、实际原件和匿名动作定位重复工作。只有能指出可复现的额外生成，才以同一委托、同档单作者比较一项调整。松林从首次创作验证桌面和手机的关键反馈可读性，保护插画、交互、署名续改、原件与离线交付。沿用本阶段分段账和动作脚本，分开列首个可用稿和含修结果。若只省字数却出现成品退化、操作受阻或含修无益，就撤回该项。无可定位的重复工作就停，不追加创作调用。

**第一阶段到此停止，等待用户确认。**
