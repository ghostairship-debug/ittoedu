# 历史归档 · 果铃创作架构第一期实测与交付
> 此文保留当时的证据和行号，原有任务和排期已结束。部分材料仅存原机。已退场的同目录文档见 Git 提交 `0e690dcb6`，现行任务见[当前入口](NEXT_EXECUTION.md)。
2026-12-16 · 本机 main 开发版　｜　[作品试用页](../../output/glx-phase1-20261216/index.html)　｜　[体验工程](../../output/glx-phase1-20261216/体验工程/)　｜　一期验收题（`GLX_CREATION_PHASE_1.md`）　｜　[总体设计](GLX_CREATION_SYSTEM_DESIGN.md)

**第一期的接手、共编、版本与交付已进入开发版。专业图可以随普通网页交稿，真实主创在本次首稿没有采用它。** 真实首稿分段用时和 tokens 都较少，两个作品各有长处。加入返修、人工接图和后续改编之后，无法证明质量、速度与用量三项同时改善。保留自由稿为正常路径，专业能力继续供选择。当前最值得投入的是减少从真实原件到作品第一次采用、下一次刷新所需的工作。

## 先亲自试三件事

1. 打开[春游共编成品](../../output/glx-phase1-20261216/comparison/runs/glx-change/offline.html)。乙班实报 23，开场假设 24，合计 42/60 正好 70%，仍低于现在的 75% 成行线。改为 27，观察刚好达标和另一句说明。恢复实报后，人数差额是 4。[打开同版 GLX](../../output/glx-phase1-20261216/comparison/runs/glx-change/workspace/周五能一起出发吗？｜春游报名与试算.glx)。
2. 试讲[光影互动](../../output/glx-phase1-20261216/shadow/main-skKQRy/delivery/offline.html)。猜变小，进实验，先往灯侧再往幕侧移动，进挑战试 A、C、B。回去改猜想，后两步重新锁住。在[作者工程](../../output/glx-phase1-20261216/shadow/main-skKQRy/光影实验.glx)中试运行到实验再切编辑，按住距离读数移动，双击改前缀。数值继续变化，挑战画面的纸偶说明保持原位。
3. 分别打开[投票当前稿](../../output/glx-phase1-20261216/vote/trial-llbHjo/current.html)和[已存版](../../output/glx-phase1-20261216/vote/trial-llbHjo/saved.html)。点击交换次序，再点第二项“一组赞成”。两边都给 a 组计票，一边加 5，另一边加 3。

**编辑入口。** 从[果铃创作开发版](../../output/next-creation-preview/启动果铃创作开发版.lnk)启动，选[体验工程](../../output/glx-phase1-20261216/体验工程/)为工作空间。01 为共编后，02 为接图前后对照用的 70% 专业版，03 是真实自由首稿，04–06 为光影、自绘、专业图竖向版本。这里是可改副本，实验原件分别留在证据目录。两张 XLSX 只在门槛上不同。打开相应工作簿，选中原表 H1:I4，再切回作品即可明确选择来源刷新。直接操作与断网播放不需要模型。AI 发送使用用户在相应配置中选择的服务，测试使用的授权没有转移给日常版。

## 真实首稿与改编

| 对照 | 直出 HTML | 果铃 |
|---|---|---|
| 第一份可操作作品 | [首稿](../../output/glx-phase1-20261216/comparison/runs/raw1/offline.html) · [大屏](../../output/glx-phase1-20261216/comparison/runs/raw1/play-O5Hheh/1366-open.png) · [窄屏](../../output/glx-phase1-20261216/comparison/runs/raw1/play-O5Hheh/390-open.png) | [首稿](../../output/glx-phase1-20261216/comparison/runs/glx1/offline.html) · [大屏](../../output/glx-phase1-20261216/comparison/runs/glx1/settled.png) · [窄屏](../../output/glx-phase1-20261216/comparison/runs/glx1/play-7VVzmv/390-open.png) |
| 第一份的实际输入、输出 | [518 + 25,595 = 26,113](../../output/glx-phase1-20261216/comparison/runs/raw1/summary.json) | [2,147 + 16,837 = 18,984](../../output/glx-phase1-20261216/comparison/runs/glx1/summary.json) |
| 从材料就绪后的计时分段 | 提交至保存单页 569.083 秒 | 选材及准备 22.665 秒，提交至首存 364.573 秒，另一次[正式菜单导出](../../output/glx-phase1-20261216/comparison/runs/glx1/offline.html.receipt.json) 7.321 秒。分段合计 394.559 秒 |
| 交互、事实与版式 | [实测](../../output/glx-phase1-20261216/comparison/runs/raw1/play-O5Hheh/facts.json)有明确的实报与假设标识、实报进度条、达标人数快捷操作。错误输入有提示 | [实测](../../output/glx-phase1-20261216/comparison/runs/glx1/play-7VVzmv/facts.json)两班与合计同表，手机首屏列明 60 人中至少 42 人。试算区集中给出合计、百分比和达标线。超范围输入会被限制到边界 |
| 后续改编 | [局改成品](../../output/glx-phase1-20261216/comparison/runs/raw-change/offline.html) · [逐项替换](../../output/glx-phase1-20261216/comparison/runs/raw-change/patch.json) | [专业图 70%](../../output/glx-phase1-20261216/comparison/runs/assisted/offline.html) → [共编 75%](../../output/glx-phase1-20261216/comparison/runs/glx-change/offline.html) · [独立进程重开后再导出](../../output/glx-phase1-20261216/comparison/runs/glx-change/reopened.html) |
| 改编真实模型用量 | [3,513 + 1,441 = 4,954](../../output/glx-phase1-20261216/comparison/runs/raw-change/summary.json) | [217 + 144 = 361](../../output/glx-phase1-20261216/comparison/runs/glx-change/summary.json)，模型只写一句，老师先完成改表和开场 |
| 改编耗时 | 已备源码选段，提交到替换写盘 32.165 秒 | 从打开可操作稿到改表、开场、定位、提交 61.828 秒，提交到结束 8.451 秒，其余核对、撤销重做、保存和导出 19.739 秒，合计 90.018 秒 |

**首稿判断。** 同题首稿少用 7,129 tokens，约 27.3%。可相加的耗时分段少 174.524 秒，约 30.7%。两次提交到模型首段返回分别为 234.883 秒与 156.493 秒，流式生成约 334.161 秒与 202.232 秒。模型输出量和服务等待都不同。首稿的果铃输入实际多了 1,629 tokens，不能把代码少直接算作模型负担下降。果铃模型自行实现了计算和滑块，[实际提交](../../output/glx-phase1-20261216/comparison/runs/glx1/authored/1.html)没有引用准备好的网页或数据，因此这份首稿不能从工作簿直接刷新。

**质量判断。** 1366×768 和 390×844 的断网浏览器中，两份首稿 23→24、0、40、两次恢复都正确，没有报错或联网。直出稿可以点标记直达阈值，果铃的合计和分班对照更紧凑。两边窄屏改变人数后都需要滚动看完整结论，容易先看到顶部实报的“暂缓”。首稿的教学说明和可读性各有优点。单题、各一稿，未做真实家长群体盲测。GLX 大屏在固定等待 700 毫秒的[首帧取图](../../output/glx-phase1-20261216/comparison/runs/glx1/play-7VVzmv/1366-open.png)曾是白屏，交互后和[等待稳定后](../../output/glx-phase1-20261216/comparison/runs/glx1/settled.png)有完整内容。未据此推断首屏速度。

### 专业能力究竟在哪一步生效

- 普通助手会保留原件、从用户选区取公式结果，并给出可直接使用的相对路径和自绘数据。首稿模型看到的[真实输入](../../output/glx-phase1-20261216/comparison/runs/glx1/first-context.json)只有交稿的 html 字段必填，另有常规文件工具可用。模型不用生成工作流结构、GLX 文件名、组件 ID、计算序列或作者映射。旧高级工具仍可展开。
- 发现首稿缺少可刷新关系后，用[明确要求原表联动的修订题](../../output/glx-phase1-20261216/comparison/repair.txt)在新工作区尝试交一份替代稿。两次模型都先尝试展开工具，第一轮要读材料，第二轮还想查找媒体和 Skill。其间把原先重复的附件提示合成一条本地引用。两次都没有在一次请求内提交作品。按本轮设定在下一次真正传输前拦截。分别花了 [2,294](../../output/glx-phase1-20261216/comparison/runs/glx-repair/summary.json) 和 [2,226](../../output/glx-phase1-20261216/comparison/runs/glx-pro/summary.json) tokens。结论限于这两次受限尝试，无法推断允许连续查阅后的成功率。
- 为交付能切实接手的版本，我用第一份果铃首稿的春游插画和布局，手工调整独立说明，把它自写的试算区换成普通相对引用。通过[本地固定回复](../../output/glx-phase1-20261216/comparison/assemble.cjs)把[这份网页](../../output/glx-phase1-20261216/comparison/runs/assisted/manuscript.html)送入普通助手。真实选表、装配、建档、保存、编辑和菜单导出均由开发版完成。[装配记录](../../output/glx-phase1-20261216/comparison/runs/assisted/assembly.json)里准备 16.435 秒，提交到保存 8.059 秒，发送到可操作 10.560 秒。固定回复没有真实模型创作等待，这些数不能当作自然首稿速度。
- 在这份专业稿上，老师把开场设到 24。原表副本 F1 从 70% 改为 75%，用 H1:I4 显式刷新，两边均未先保存。[实发消息](../../output/glx-phase1-20261216/comparison/runs/glx-change/first-context.json)包含实报 23、开场 24、新条件 0–26 暂缓和 27–40 成行、原句及需保留的达标说明。真实模型给出[一句邀请](../../output/glx-phase1-20261216/comparison/runs/glx-change/accepted.json)，[撤销](../../output/glx-phase1-20261216/comparison/runs/glx-change/undo.json)只退这一句。重做后保存，另一进程[重开修订 6](../../output/glx-phase1-20261216/comparison/runs/glx-change/reopened.html.receipt.json)，[断网操作](../../output/glx-phase1-20261216/comparison/runs/glx-change/play-5AirFO/facts.json)仍可达标与恢复。
- 直出稿使用[同一改编要求](../../output/glx-phase1-20261216/comparison/change.txt)。为避免迫使它重写大幅插图，[保留全部正文、程序和相关样式的选段](../../output/glx-phase1-20261216/comparison/runs/raw-change/sent.txt)由脚本提供，允许精确局部补丁。它也[完成了 75% 门槛、24 开场、27 成行和只改暂缓邀请](../../output/glx-phase1-20261216/comparison/runs/raw-change/play-rW4ujV/facts.json)。果铃对用户的改表和选取多有要求，节省的模型工作没有全部变成时间收益。

**总账。** 授权的 6 次真实模型请求已经用完，均为 GPT-6.3 Astra High，沿用原工程渠道。按[逐请求账本](../../output/glx-phase1-20261216/comparison/totals.json)合计 54,932 tokens。直出首创加改编 31,067，果铃首创加两次返修及局改 23,865。均含已上报的推理用量，缓存输入为 0。无可核现金金额。果铃的四次请求外还有我手工接图、固定回放和核对。没有独立计量开发会话的模型用量和人工接图耗时，不能用两列相减宣称端到端已省 23%。直接稿先将工作簿转成表格文本的共同准备成本未计。首稿计时不是连续墙钟，果铃另有重新打开文件、启动程序和复验的开销。多路验证存在并发和等待，不宜用本轮单样本推算长期平均。可运行 `node output/glx-phase1-20261216/comparison/totals.cjs` 本地复算，不会发请求。

## 产品验收与使用范围

| 可直接操作的成果 | 已验证的行为 | 适用范围 |
|---|---|---|
| [原表专业图](../../output/glx-phase1-20261216/chart-ui/README.md) | 点读数和系列、方向、图例、双击改名、拖动、开场、反馈、撤销重做、显式刷新、冷开和离线。原表门槛变化会[列出网页中待复核的位置](../../output/glx-phase1-20261216/chart-ui/desktop-eGZjmB/review.png)。正文 70% 与实际合计 70% 由人分别决定。另核对隐藏分支中的旧说明 | 有确定判定和有限整数约束的单系列试算。只能提示能识别的旧数字，不代替人判断任意脚本和语义。旧 GLX 的开场与两色继续可编辑，未强迁移 |
| [同源自绘《春游专列》](../../output/glx-phase1-20261216/excel/README.md) | 普通 script 引入同一结果，手工自绘不需内置图。刷新只换数据，70% 和 75% 两组共 82 档核对。两宽度离线试算及恢复 | 自绘图的内部图元仍由作者程序决定。没有将任意图形冒充原生系列。示例达标后仍有红色边框 |
| [光影课接手](../../output/glx-phase1-20261216/shadow/README.md) | 运行现场直接拖、双击，读数变化不丢位置。用户另改目录时写回 A，四笔历史可分别撤销重做。保留现句、采用建议、停止撤权均有桌面记录。两个“待观察”只改左侧，复位和重开后仍正确 | 历史自由稿加本地固定回复。数值前缀识别覆盖可确定的模板。不能由一次观察恢复任意状态机。网页试运行获焦时 Ctrl+S 曾未保存，切回编辑可保存 |
| [当前稿与整件读取](../../output/glx-phase1-20261216/read/README.md) | 《雨天》人改未保存后，选区、模板、项目投影与工作流读取同一句，新会话和重开正确。曾因脚本重画只显示两项的四处修改已在离线版全部可见 | 能区分有效覆盖、条件显示和未匹配。支持的直接脚本写入和简单别名有界，无法证明的动态关系不自动改全局 |
| [多文件前端项目](../../output/glx-phase1-20261216/vote/README.md) | 实测未存 +5 同时到达助手、当前预览、指定交付。构建中再改 +7，已经发起的构建保持 +5。已存版 +3，同名 React 项交换次序、点击、撤销、重开后仍跟随原项 | 已支持的本地开发项目，需要显式刷新。依赖目录复用现有包。外部绝对路径、复杂链接和外部进程修改未覆盖。没有宣称保态 HMR，也没有实现完整多框架 GLX、APK 或 EXE |

## 后续取舍

1. **采用**普通网页直交、工作簿重算、专业编辑和自绘数据、当前稿一致读取、条件内局改、冲突选择和按版本交付。保留现有自由程序、原生对象、独立工程入口和用户主动选择的工作流。
2. **保持可选**专业图。下一步先解决作者发现附件、理解它能覆盖多少需求，以及教师改表后不用反复切换标签的问题。可在已选内容旁给出真实小预览，让主创直接看到图能否适配。再用新题验证真实采用前后的总收益。不能强制作者套图或在交稿后静默换掉自写逻辑。
3. **暂缓扩张**组件品类、自动分工、打包终端。当前没有依据用更多调用弥补一次采用失败。先把专业稿的自然采用及后续修改计入同一成本口径，再决定是否放大。

[开发版构建与冲突复核](../../output/glx-phase1-20261216/integrated.log)、[35 项编辑及来源测试](../../output/glx-phase1-20261216/core5.log)、[39 项手势及类型检查](../../output/glx-phase1-20261216/confirmed.log)通过。空间手势测试补齐旧环境缺少的 World、浏览器命中和异步回调；真实浏览器使用本机 Chrome。最新开发版实测会把当前 A、原题、其余选项和反馈交给助手，去除了不可见的 SVG 提示，[采用建议后可单笔撤回](../../output/glx-phase1-20261216/shadow/adopt-Q6LawN/adopt.json)。另修复了嵌入子页来源变化后旧回复可能写错的问题，按实际子文档和试算条件区分数据变化与单纯换色。

没有重跑全产品矩阵。旧全局审计仍首先报告 G04 验证对象已变，未关闭旧目标。原件、已有用户修改、日常版和发布渠道保持原状，未提交或发布。

