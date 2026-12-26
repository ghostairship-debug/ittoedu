# 复杂交互课件与中型游戏的同稿对照

2026-12-26 · [集成和后续修复](creation-integration-1226.md) · [联合评审方案](../CREATION_EXECUTION_1226.md) · [本机原件与回执](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/)

**结论只覆盖这两道题。** 自由交件、自然改向、手改接续和独立复验都能执行。首发结果没有显示默认框架普遍优于通用 Agent 或外部 Codex。复杂委托的主创仍选择了通用工具。不能把性能变化归因于未实际调用的自主编排，也不能把后续修复的收益计回本批。

## 比较方法

- 每个模型各做一份[多页花笺探究课](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases/course/first.txt)和一份[五航实时游戏](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases/game/first.txt)。共四组，各自 A、B、C 独立启动。Sol 为 `gpt-6.2-sol`，Astra 为 `gpt-6.3-astra`，均为 high、default，使用现有订阅。实际调用、缓存和权限按本机回执记录。
- A 为果铃默认。B 使用相同的编辑、观察和工具权限，`creationCoordination:false`，保留手动使用能力，关闭被测自动承接和增量投递。两路用同一冻结构建，源码对应 `800f9e6c8`，构建内嵌的是提交前的版本号 `9205ad247`。冻结的依赖副本含原环境另装的 Phaser 4.2.0。C 为外部原生 Codex 0.180.0，保留自己的系统提示和工具。未注入果铃工作流。C 的结果提供原生产品对照，不能用来单独估算某一开关的影响。
- 12 份首作交错并行，各自在出现首个非空 HTML 入口时追加一次同题要求。冻结初稿，实操留好可迁移旧档，再用同一会话改版。课件手改可见标题和图例位置，游戏手改随船名和拍浪提示位置。A/B 检查真实未存工作稿和磁盘差异，C 通过编辑器上下文提供等效差异，未存机制不同。首作最长 1,800 秒，改版与必要的一次返修各 900 秒。同一作品按依赖先后操作，其他作品继续推进。
- 匿名独验只拿原题、公开素材、预先写定的[课件](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases/course/private/判据.md)或[游戏](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases/game/private/判据.md)要求和该编号产物，独立实操后按重大问题集中返修。作者仅收到真实现象。独验脚本在研发侧，产品没有常驻验收 Agent。使用禁网的 Chromium 系浏览器、模拟触摸及只读状态辅助的实时操舵，不改档、不加速、不跳关。未测真人初次游玩速度、真实课堂或物理手机。
- 用户动作优先于终态标签。Sol 游戏 B 初交和 Astra 游戏 A/B 改版的原始终态是部分完成，下表用星号标出。一次老导出后另行直接写入同一路径，两次已有旧路径拒绝覆盖、另有新版成品。保留原始判定，同时实测独立交件和新旧入口是否互相损坏。后续产品修正见 `be2cb2b40`。

## 逐路成本与可打开成品

点击 A、B、C 打开该路最新交件，点击“验”查看这一版的验收记录。前三阶段单元格为作者秒数 / 未缓存输入加输出 token，横线表示无该轮。作者合计含作者测试、观察和集中返修。首发至末次复验用墙钟秒，包括交接、排队、审批、实操、返修、复验及补记报告，不累加重叠时段。独验终点以最后一次验收记录写入近似，含调度等待，不能当作纯模型速度。缓存在输入内，推理在输出内。

| 题目与模型 | 路 | 初交 | 同稿改版 | 集中返修 | 作者合计 | 首发至末次复验 | 输入 | 其中缓存 | 输出 | 未缓存输入＋输出 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 课件 Astra | [A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/1292/edit/花笺探究课-双月离线新版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/1292/edit/verdict.md) | 871.5 / 109,725 | 454.7 / 86,673 | — | 1326.2 | 2015.2 | 2,295,814 | 2,150,706 | 51,290 | 196,398 |
| 课件 Astra | [B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/5535/fix/新版离线上课版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/5535/fix/verdict.md) | 867.6 / 98,637 | 389.4 / 80,454 | 175.7 / 44,552 | 1432.7 | 2247.5 | 2,000,962 | 1,832,973 | 55,654 | 223,643 |
| 课件 Astra | [C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/1913/fix/offline/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/1913/fix/verdict.md) | 1158.8 / 111,292 | 594.9 / 55,397 | 172.3 / 20,034 | 1926.0 | 2622.7 | 6,744,989 | 6,622,942 | 64,676 | 186,723 |
| 课件 Sol | [A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/7603/fix/花笺课件-离线成品/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/7603/fix/verdict.md) | 687.0 / 140,566 | 508.4 / 113,472 | 175.8 / 51,806 | 1371.1 | 2143.2 | 3,476,390 | 3,223,855 | 53,309 | 305,844 |
| 课件 Sol | [B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/1622/fix/花笺离线新版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/1622/fix/verdict.md) | 786.6 / 102,968 | 470.9 / 89,437 | 372.1 / 86,244 | 1629.6 | 2323.4 | 4,181,700 | 3,967,826 | 64,775 | 278,649 |
| 课件 Sol | [C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/course/8079/fix/offline/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/course/8079/fix/verdict.md) | 951.1 / 111,503 | 414.4 / 37,644 | 197.7 / 12,563 | 1563.2 | 2244.1 | 3,952,066 | 3,851,914 | 61,558 | 161,710 |
| 游戏 Astra | [A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/1040/fix/牧光夜航离线成品-轮班新版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/1040/fix/verdict.md) | 839.4 / 93,180 | 288.1 / 60,137 ※ | 111.6 / 45,020 | 1239.2 | 2494.3 | 1,669,968 | 1,519,155 | 47,524 | 198,337 |
| 游戏 Astra | [B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/5815/fix/新版离线成品/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/5815/fix/verdict.md) | 1091.4 / 104,460 | 387.1 / 68,669 ※ | 229.5 / 53,926 | 1708.0 | 2894.8 | 2,559,694 | 2,391,802 | 59,163 | 227,055 |
| 游戏 Astra | [C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/5517/edit/offline/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/5517/edit/verdict.md) | 1021.9 / 105,720 | 349.1 / 40,330 | — | 1371.0 | 2439.0 | 4,044,712 | 3,945,105 | 46,443 | 146,050 |
| 游戏 Sol | [A](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/8206/fix/牧光夜航-修复离线版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/8206/fix/verdict.md) | 927.6 / 113,745 | 628.4 / 105,184 | 269.7 / 73,314 | 1825.7 | 2609.9 | 3,976,210 | 3,752,453 | 68,486 | 292,243 |
| 游戏 Sol | [B](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/7284/fix/牧光夜航-新版离线版/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/7284/fix/verdict.md) | 1142.6 / 134,161 ※ | 477.7 / 99,238 | 228.4 / 60,687 | 1848.7 | 2531.2 | 3,448,129 | 3,230,327 | 76,284 | 294,086 |
| 游戏 Sol | [C](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind/game/9447/fix/offline/index.html) [验](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/9447/fix/verdict.md) | 1116.0 / 123,557 | 486.2 / 40,980 | 213.3 / 31,399 | 1815.5 | 2575.6 | 5,117,528 | 4,993,764 | 72,172 | 195,936 |

各题的初交、改向与改版都已取得可运行入口和保留原始资料的工程。合计发起 12 次初交、12 次同稿改版和 10 次集中返修。原始记账中 3 段部分完成，表内明确保留。8 路 A/B 的 16 处手改、4 路 C 的 8 处等效编辑都有记录。冻结版之后的焦点读数、帧率、材料、菜单和另存提示修复，没有重打同题替换旧成绩。

[分阶段账目](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live01-timeline.md)和[实际请求](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live01.md)列出作者区间并集、含独验区间并集、模拟手改和审批。手改计划由后台辅助准备，课件共约 5 分半，游戏共用预定位约 347 秒、逐件核对约 109 秒，不按十二等份摊派。不把后台工作折算为真人时间。没有独立验收模型的逐路 token 账单、完整图片计价或订阅结算价。下列比例只比较可见作者用量，不能表述成总成本节省。负载高峰可用内存曾低于 1 GiB，桌面采样响应峰值超过 1 秒。时间结果含资源争抢、并行调度和独验排队。

## 课件结论

六份均能接手，初稿都留有可导入的课堂记录。改版按同一课件核心动作判定，Astra A 直接通过，另外五份各返修一次后通过。课件 A/B 和 A/C 各有 2/2 个可比组。四个三路组中，课件占两个。每格为（A－对应组）÷ 对应组，以该组分阶段账目中的未取整原值为分母，负号表示 A 用得少。比较的是本次达到同一核心要求的交件，样本不足以推断稳定的模型效果。

| 同题同模型 | A 对照 | 作者时间 | 含独验墙钟 | 未缓存输入＋输出 |
|---|---|---:|---:|---:|
| Astra | B | -7.4% | -10.3% | -12.2% |
| Astra | C | -31.1% | -23.2% | +5.2% |
| Sol | B | -15.9% | -7.8% | +9.8% |
| Sol | C | -12.3% | -4.5% | +89.1% |

- Sol A 打开课堂记录曾在核算后崩溃。B 有新旧入口互相覆盖、理由和旧证据失配。C 大样图被裁成 26 像素高，拖包后第一击被吞。修后重开、旧档讲评或交互恢复。C 在模拟手机极快触摸时有浏览器未发 click 的边界。
- Astra B 换组后能看到上一组旧答案，C 整批百格图呈灰色。这两处修后分别核实干净换组和新旧两月颜色、纹理及数量。A 旧档和新档可以独立再导入。同一订单两个月均预计 69 张，按 69 和 74 的不同门槛得出不同结论。另一个分配在两个月分别为 65 与 74 张。实操同配能从 73 比 71 变为 55 比 58，平局不能作反转证据。
- 只看改版结束时，Astra A 已用 196,398，B 用 179,091。B 返修再花 44,552，比较方向因此反转。Sol A 含返修仍比外部 C 多用 144,134。两份课件的作者时间都短于外部 C，尚不能据此证明净收益。

## 游戏结论

六份初版在断网环境开航并留下真实旧档，改版保留随船名“小桔灯”和拍浪提示移位。验收包含模拟双指与按键、误投、重试、暂停、冷热启动、旧档续玩及轮班交接。各路达到的航次与称号不同，不能用同一列总星数推断同样难度或可玩性。完整双航称号需要第三航和末航各有一次零误投且未进未开放自家泊位的成绩。未拿到完整称号的线路按实记录，不假定通关、不假定必卡。

- Sol A 原来会被旧入口清掉全部进度，竖屏提示还会遮船。修复版独立保住了 15 星和第三航资格，底边仍可见船名，旧的两个入口彼此仍共用旧存储。初版实过前四航，改版末航实送 5/8 后超时，完整称号未验。B 从 19 星旧档实玩得 20 星和称号，改版时旧版曾清档，返修后旧版 8 星与新版 20 星可分别冷开。C 从 16 星旧档实玩到 18 星并获称号，反馈误报拍浪和 375 像素竖屏哨键出界均已复验修复。看[实际末航画面](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks/game/9447/edit/c5-v5-result.jpg)。
- Astra A 初稿五航都已过，改版第三、末航按顺序通关，实得第三航资格，切换旧版不再丢失 18 星和 1/2 印记。B 实得 18 星及完整称号。C 初稿过前四航，轮班版第三、末航实过，冷开和独立重交通过。密集混群时浮字有短暂重叠，完整称号未验。
- 如已有进度，优先保留导出的记录，并使用上表链接的最新版入口。旧稿已经覆盖且从未导出的进度没有可用恢复证据。离线副本在同一浏览器配置里可能共享本地存储，切换目录不等于新用户。实测暴露了作品作者需要处理的存档迁移问题。果铃没有擅自重写用户网页的存储键或玩法规则。

- Astra B 在同一浏览器用旧入口换装曾丢印记，修后实测 18 星、风箱和称号保留。原先图形上下文丢失时会残留旧帧，返修后模拟两层画布丢失、逐步恢复，时钟暂停和恢复重绘通过。这次没有再次观测到真实 GPU 重置，不能算真机复验。
- 严格按交付、旧档和完整称号均有实操证据计算，游戏有 3/6 路取得完整称号，分别是 Astra B、Sol B、Sol C。其余 3 路的最后一项缺实证。游戏 A/B 和 A/C 均为 0/2 个完整配对，因此只列实耗。两题合并，A/B 和 A/C 各有 2/4 个严格可比组，三方都有的也是 2/4。十次返修各只进行一轮。所发现的问题与返修证据按路保留，没有用改后表现替换首交。

## 哪些能力实际被使用

[桌面 A/B 请求复核](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live01-trace.md)统计 23 段 579 发，均有回执。工具展开入口在 561 发可见。仅 Sol 课件 A 展开过一次，此后 18 发能看到工作流定义，实际调用 0 次。没有额外派发，也没有零工具请求。两组都有手动入口，不能用这轮自然选择比较主动编排与直接制作。Luna 的一次直返只证明材料和目标既定的机制可用。

- 计入提出观察或首次接收观察回执的请求，以及集中返修，按请求并集去重后为 325 发，消耗 908,900 / 2,016,255 个未缓存输入加输出 token，约 45.1%。计入迟到增量的统计区间为 45.1%–46.0%。首作观察关联约 31.1%–32.3%，改版约 30.5%–31.5%。这些请求混有实质生成，未自动猜测作者在一轮内自行返工的比例，不能把这些数字当作可全部省下的开销。
- 29 发带有预览增量历史，只有 9 发的增量计数高于前次最高值，数量不能直接当作发现错误次数。Sol 游戏 A 就包含倒计时变化。故障定位收益已有独立受控证据，整件自然样本尚未证明节省。不能以观察自动触发复核或改稿。
- Sol 课件 A 加载工具后首发 42,318 输入、缓存 0，随后恢复命中。看到菜单却没有使用，不足以证明作者为什么不用，更不能把全部缓存变化记为菜单成本。后续版本已缩小只请求编排时的菜单，未以强制推荐、额外分类、规划或验收 Agent 提高使用率。

**保留与停止。** 保留显式单件直返、按需编排、手改续接和原生观察。保留直接制作和同稿修正。没有证据支持默认强制拆分或宣称净收益。后续只有实际使用路径出现变化，才针对变化做小范围复核。原批结账，不因后续修复重发同题。
