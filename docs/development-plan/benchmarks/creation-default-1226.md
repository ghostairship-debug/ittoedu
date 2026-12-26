# 普通聊天的默认创作入口与真实成本

2026-12-26 · [实施方案](../CREATION_EXECUTION_1226.md) · [上一批](creation-live01-1226.md) · [本轮逐路证据](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live02.md)

**入口已打通，整件创作未显示普遍净收益。** 首发版在 4 路新版桌面对照中有 3 路自主选择了编排，3 次无工具生成均为配套手册。原委托中的互动网页仍由主创用工具写出。另 1 路主创全程直接制作。按可见用量计，A 相对 B 多耗 15.1%，合计作者时间多 13.4%。课件的桌面输入崩溃截短了部分作者时长，不能把中断当成省时。修复后的机制验证单列。

## 上次为什么两个指标都是零

[请求和运行关联](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/cause-live01.md)复核了冻结源码 `800f9e6c8` 和 23 个根运行。579 发桌面 A/B 请求中 342 发 Sol、237 发 Astra。23 发没有调用工具，但 579 发均携带工具定义。没有子运行、没有丢账的工作流调用。

1. 23 段开头都只看得到发现工具。561 发可见 `tools.load`，只有 Sol 课件 A 在导出后排错时用过一次。第 21 发主动展开，第 22 至 39 发继承同一份 4,746 字节的定义。18 发可见只对应一次展开。当时作者已经在复制依赖和修成品。
2. 这一版普通聊天需要先明确交件目标。单次直返还要求选了适用的原生 HTML 内容节点、原材料能完整交接。普通 `file.write` 即使一次写完也是带工具调用。没有发起任务图，就没有这类无工具内容请求。记录中没有供应商拒绝或建图后运行失败的证据，也无法据此推断作者主观动机。

## 实现和用户可见边界

- [创作入口](../../../src/main/workbench/execution/creationEntry.ts)与[主循环](../../../src/main/workbench/execution/ExecutionEngine.ts)在普通可写工作区首轮直接提供交件能力。主创给出路径、任务和必要依赖，软件生成内部身份、安排可并行项并按回执保存。主创可以整件创作、直接写、修改、选择已有流程、展开完整控制或纯回答。没有按题名、模型或领域分流，没有增加分类、规划或巡检请求。原有只读、选区、专用材料入口和用户手选范围仍然有效。
- [原生作者](../../../src/main/workbench/delegation/NativeTaskRunner.ts)收到本轮原话、明确补充、固定全文和已封存上游。完整文本在原有预算内时直接返回源码或正文。材料过大、分页不全、技能或探索需要工具时沿用工具链。自动传递整篇固定文本和原文附件，主创可覆盖材料列表。预读预算不再决定是否交给作者。未存稿、输入版本和保存状态分开记录。
- 首发版 `dbc2777fe` 将省略 `finish` 解释成可交付。Sol 课件仅交了手册，委托却被标为完成。修复版 `3bf495852` 只有主创明确 `finish:true` 且回执满足交件条件才直接收口。否则向主创报告已保存路径，支持在同一张图追加依赖原件、直接改稿或检查。被跳过的同轮操作交还主创决定，不重放。普通交接后保留创作入口，写出网页即提供导出，避免在收到大段源码后因首次预览再换一次工具清单。
- Windows 隔离预览在数字输入时发生 `0xC0000005`。冻结版课件有三次首作和两次返修中断。修复改用普通隐藏窗口，保留本地最小帧采样维持动画时钟，帧样本不发给模型。[五份原记录复现](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/view-input/README.md)均已完成输入、点击、再次观察，进程正常退出。两份原断言通过，三份缺点击后断言，仍标未确认。实测动画约 120 帧/秒。时钟按本机环境测得。
- [固定引用重开](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/pin-reopen/README.md)沿用原文档日志，真实桌面两次冷开后 TXT 手改仍未保存，磁盘未改，CSV 正常，准备发送时身份、会话和版本吻合。该专项未提交模型。选区、丢失日志、磁盘变化等不静默换稿。已固定整篇稿在生成间发生变化时，交件提示基于先前版本。

## 对照口径

[开播课](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases02/course/first.txt)和[烟花小铁匠](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases02/game/first.txt)均为新委托。分别要求单文件可编辑网页和可独立使用的手册。每题各跑 Sol、Astra 三路，原话、TXT、CSV 一致，独立会话和工作区。两款实际模型分别为 `gpt-6.2-sol` 和 `gpt-6.3-astra`，high，默认服务档。首作上限 1800 秒，另给一次 900 秒实质返修机会。此次聚焦自然选路和交付成本，没有重复上批同稿改向与人工改版。

A 与 B 同为 `dbc2777fe` 的冻结产物。A 启用默认协调，B 关闭协调和主动增量，保留手动发现及通用工具。两路共同使用底层改进。首发 A 有 13 个定义，B 有 12 个。C 是外部原生 Codex CLI 0.180.0，工作区可写，原文材料也随首轮提交。桌面拒绝额外本机命令，C 保留其原生沙箱，四路 C 均报告浏览器不可用。不能视作三路工具权限完全一致的模型实验。订阅、并发负载、缓存和作品大小都影响结果。

独立验收按匿名快照进行。课件操作包括错误排班、两组试播、15 与 11 分钟对比、来电后 13 与 12 分钟选择、理由回看、换组和手册复算。游戏实玩三场、暂停、失败重试、升级、重开和刷纪录，核对 280、370、450 分及操作提示。另统一看 1280×720 的开场与操作。平板、手机和投屏采用桌面浏览器模拟，没有实机或真实课堂验收。短屏看不到关键按键或开场操作才集中返修，轻微遮边且有清晰替代读数的保留记录。

## 分路结果

12 份首作中 10 份交齐双件，另 2 份分别缺网页、缺手册。统一短屏复核又找出 3 份游戏需要修改。5 路各集中返修一次，12 路最终落盘的两件成果均通过独立实操。桌面 4 路课件都有一次或多次未正常结束，作品通过不代表产品流程完整通过。

表中每格的用量为未缓存输入加输出 token，时间为秒。作品名打开最终网页，编号打开独验结论。† 表示桌面课件中断，作者时间只算到可证实的进程结束或驱动关闭。首发至末验包含排队、独验与阶段空档。

| 作品和独验 | 初交秒 / 用量 | 返修秒 / 用量 | 作者秒 | 首发至末验秒 | 累计用量 |
|---|---:|---:|---:|---:|---:|
| [课件 Sol A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/4972/fix/index.html) [4972](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/4972/fix/verdict.md) | 120.5 / 11,186 | 391.9 / 46,746 | 512.4 † | 917.8 | 57,932 |
| [课件 Sol B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/1174/initial/index.html) [1174](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/1174/initial/verdict.md) | 366.9 / 50,220 | — | 366.9 † | 690.4 | 50,220 |
| [课件 Sol C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/1832/initial/index.html) [1832](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/1832/initial/verdict.md) | 748.7 / 83,669 | — | 748.7 | 925.6 | 83,669 |
| [课件 Astra A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/6517/initial/index.html) [6517](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/6517/initial/verdict.md) | 627.5 / 87,253 | — | 627.5 † | 805.5 | 87,253 |
| [课件 Astra B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/9395/fix/index.html) [9395](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/9395/fix/verdict.md) | 431.5 / 46,482 | 96.7 / 30,713 | 528.2 † | 1017.5 | 77,195 |
| [课件 Astra C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/course/6247/initial/index.html) [6247](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/6247/initial/verdict.md) | 826.4 / 78,165 | — | 826.4 | 1031.9 | 78,165 |
| [游戏 Sol A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/6325/fix/index.html) [6325](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/6325/fix/verdict.md) | 625.9 / 92,084 | 55.4 / 37,525 | 681.3 | 1155.1 | 129,609 |
| [游戏 Sol B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/6284/fix/index.html) [6284](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/6284/fix/verdict.md) | 510.0 / 60,759 | 92.3 / 40,372 | 602.2 | 1300.4 | 101,131 |
| [游戏 Sol C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/9239/fix/index.html) [9239](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/9239/fix/verdict.md) | 816.6 / 95,823 | 159.1 / 22,273 | 975.8 | 1373.0 | 118,096 |
| [游戏 Astra A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/1369/initial/index.html) [1369](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/1369/initial/verdict.md) | 616.6 / 62,972 | — | 616.6 | 934.6 | 62,972 |
| [游戏 Astra B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/4872/initial/index.html) [4872](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/4872/initial/verdict.md) | 652.5 / 64,866 | — | 652.5 | 1007.7 | 64,866 |
| [游戏 Astra C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind02/game/7677/initial/index.html) [7677](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/7677/initial/verdict.md) | 778.3 / 81,725 | — | 778.3 | 1183.5 | 81,725 |

- 课件 Sol A 的[初交](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/4972/initial/verdict.md)只交了手册，返修补齐网页。Astra B 的[初交](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/course/9395/initial/verdict.md)缺手册，补齐并修复平板时间刻度遮挡。另两路桌面课件的网页、手册在中断前已落盘，独验通过，不因进程错误重做作品。
- 游戏 Sol 三路在桌面短屏出现同类问题。A 和 B 首屏看不到关键操作键位，C 首屏看不到开场按钮。各自返修后复验首屏、暂停和竖屏操作，保留原有玩法与存档证据。Astra 三路无需返修。首轮复核之后统一补测了 1280×720，因此 6284 早期记录写通过，[补测](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks02/game/6284/initial/short-playing.png)发现裁切后仍计入返修。
- 8 次桌面首作共 68 发，A 为 35 发，其中 3 发无工具，B 为 33 发，均带工具。实际选路为 Sol 两题与 Astra 课件使用编排，Astra 游戏直接写。核实了[三名作者收到的六份材料](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live02-child-materials.json)。请求标记按换行查全文时漏掉了 JSON 转义，按原消息还原后每份完整且只出现一次。

### 总成本与可比范围

| 4 路合计 | 作者秒 | 输入 | 其中缓存 | 输出 | 未缓存输入加输出 | 其中返修 |
|---|---:|---:|---:|---:|---:|---:|
| A 默认框架 | 2,437.7 | 1,071,783 | 840,349 | 106,332 | 337,766 | 84,271 |
| B 通用 Agent | 2,149.8 | 1,137,287 | 936,691 | 92,816 | 293,412 | 71,085 |
| C 原生 Codex | 3,329.2 | 7,739,434 | 7,513,344 | 135,565 | 361,655 | 22,273 |

[时间和等待](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live02-timeline.md)按父子区间并集计量，每行独立。跨行求和描述总投入，并发下不能用作整批墙钟时间。重开引用失效造成的 54.536 秒与 22.581 秒在首发至末验中各算一次。未完成的运行缺少正常终态，五段已发的模型请求均有用量回执。原生按当轮增量核算。没有独验模型的逐路 token、结算价格或原生逐发观察归属，无法得出总费用降幅或审美优劣。

**未中断的游戏更能说明问题。** Sol 游戏 A 比 B 慢 79.0 秒、多耗 28,478，较 C 快 294.5 秒、仍多耗 11,513。Astra 游戏 A 比 B 快 35.9 秒、少耗 1,894，但 A 没有编排，不能归功于编排。四路描述性合计 A 比 C 少 26.8% 作者时间、少 6.6% 可见用量。两道题、每格一次、工具环境不同，且课件存在中断，不能宣称框架整体更优。

## 观察和返修的开销

[实际请求](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live02-trace.md)按提出观察、首次接收回执、收到新的预览增量和集中返修请求取并集。A 为 209,174 / 337,766（61.9%），B 为 155,538 / 293,412（53.0%）。这里也包含生成和修正正文，比例是关联用量。Sol 游戏 A 的集中返修一开始，两页源稿读取对应的两个后继请求已有 10,296 和 9,607 个未缓存输入 token。大文件重读和上下文变化比单条回执的格式更值得关注。

- 上一批 199 份成功观察回执离线回放，首发 737,320 → 710,798 字节。110 份检查中，实际变化信息保留 13 → 82 份，运行错误 5 → 15 份，问题 18 → 34 份。保持操作回执和原图可扩读。没有基于画面变化自动触发改稿。
- 151 份写入、复制回执仅省略成功单项中完全重复的路径，首发 197,745 → 106,357 字节，151 份仍可按原始来源读回。历史索引让 273 次旧操作中的 264 次能定位实际路径。已发前缀不回写。
- 6 份原子补丁匹配失败，用作者后续明确改正的项在原版本回放，所得正文与当时整组重发结果一致。参数 23,321 → 7,675 字节。过期、作用域变化、已提交、结果未知都不能复用。工具定义常驻增加 77 字节。以上均为离线字节或字段读数，不能当成真实模型节约的 token。

## 修复版的独立验证

[新委托](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases03/check/first.txt)要求可选场次的网页和一张 A4 纸偶海报，未指定制作路线。修复版 `3bf495852` 仅做入口复核，每路上限 480 秒，不计入三方排名。两位主创首发都一次提交 `index.html` 和 `海报.svg`，主动选择保留跟进。两组各有两个并行无工具请求。四份子请求的原始消息都含两份材料原文，各一次。

- [Sol 两件作品](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/check03/sol/A/initial/artifact/)均已保存，[独立复验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/check03/verify/sol/verdict.md)通过。模拟触屏的选场、冲突保留原选、行程排序和 35 → 45 → 35 分钟变化正确，SVG 能独立打开。网页与海报各 1 发，主创含跟进共 8 发，作者区间 248.5 秒，未缓存输入加输出 40,444。两件无工具交件不等于整段只有两发。
- [Astra 海报](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/check03/astra/A/initial/artifact/海报.svg)独立打开并通过[画面和场次核对](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/check03/verify/astra/verdict.md)。网页作者到达本次实验上限时被停止。主运行如实记录停止、图暂停，已保存的海报保留。共发出三次请求，已知用量下界 27,588，网页请求的服务端结果和用量未知，未重发。整份委托未交齐。

两次冻结均先构建、后提交同份源码。应用内嵌的 Git 版本分别仍为 `e332ad1e9`、`dbc2777fe`，对应的实际冻结源版本和工作目录记录见[对照清单](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/desktop/builds/live02.json)和[复核清单](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/desktop/builds/check03.json)。各自的隔离运行包和临时配置由本地回收工具管理，保留逐路快照、用量和复验记录。

后续保留首轮自主编排和源稿直返，也保留主创直接写的权利。最值得处理的是同稿局部返修需要整篇重读、无工具生成期间的等待成本和错误定位。使用现有路径、版本、片段和真实观察结果，保留完整按需读取。不按作品门类加新流程，不用重跑旧题替换本批成绩。

[原生输入回归](../../../tests/e2e/g20RealUsageRepairs.spec.ts)已加入实际数字输入和可信事件检查。后续按两类真实保存回执识别可导出的网页，测试覆盖原生交件与主创直接写两种情况。类型检查、能力清单、桌面构建和[首轮交付集成测试](../../../tests/integration/creationEntry.test.ts)通过。没有为这个调整再重发真实模型请求。
