# 交互内容首版实测

2026-12-26 · [验收约定](../INTERACTIVE_CREATION_PLAN.md#accept) · [本机构建](file:///D:/果铃工作台/output/interactive-1226/启动果铃工作台.cmd) · [实物目录](file:///D:/Guoling-Acceptance/interactive-1226/release/) · [逐轮计量](file:///D:/Guoling-Acceptance/interactive-1226/comparison/times.md)

**两份作品覆盖了首发核心动作，可以本机试用。** 保留通用预编排为默认路径。仅增加一套可选的交互内容创作能力。两份原件均可继续编辑，两份独立网页均通过桌面和竖屏触控仿真的断网实操。未证明整件普遍提速。构建于 13:36 生成，标记为提交前基线 `15c9b2334f2a` 加本次源码，使用本仓库已有 Electron 与依赖，未制作安装包或发布。下列实物和回执在验收机本地，源码与聚焦测试随提交保存。

| 作品 | 可编辑原件 | 独立交付件与结果 |
|---|---|---|
| 叠光工房 | [四文件目录](file:///D:/Guoling-Acceptance/interactive-1226/release/叠光工房/原件/)，打开 index.html，保留同级样式、数据和脚本 | [巡展版.html](file:///D:/Guoling-Acceptance/interactive-1226/release/叠光工房/离线网页/巡展版.html) 单文件，[断网桌面与触控](file:///D:/Guoling-Acceptance/interactive-1226/quality/shipped-export/report.json)均能调灯、集齐三章、开灯展和重玩 |
| 潮线灯港 | [交接版 GLX](file:///D:/Guoling-Acceptance/interactive-1226/release/潮线灯港/潮线灯港-交接版.glx)，第 5 版，金色标题、首港 6 潮 | [潮线灯港.html](file:///D:/Guoling-Acceptance/interactive-1226/release/潮线灯港/离线网页/潮线灯港.html) 单文件，按住预演、右划余 5 潮、撤回恢复 6、两次右划靠泊，第二港仍为 4 潮 |

## 能做什么，谁在做

- [陌生委托与判据](file:///D:/Guoling-Acceptance/interactive-1226/studio/criteria.md)先写定。Sol High 在普通聊天里讨论策展记录和 CSV，两个材料各出现一次，未调用工具或改稿。原对话在更新构建后继续，按[自然语言委托](file:///D:/Guoling-Acceptance/interactive-1226/studio/create.txt)分批写出 HTML、CSS、灯片数据和控制逻辑。作者自行列文件、写入、局改和观察，无临时任务图。[独验](file:///D:/Guoling-Acceptance/interactive-1226/quality/review.md)保留了首个可运行版本和正式首稿。手机试灯按钮底部从首屏外 24 px 调整到首屏内。坐标 (960,600) [命中试灯按钮](file:///D:/Guoling-Acceptance/interactive-1226/frames/light-on/start.json)，对应首稿第 39 行。
- 在果铃预览双击改引导语，结构与样式面板把标志向右移 14 px。[撤销重做后](file:///D:/Guoling-Acceptance/interactive-1226/edit/cases/light/daily/manual-evidence.json)当前稿第 4 版仍未保存。模型以此稿为准，局改控制逻辑和第二张题记，保存并导出。误差 6 拒绝、5 通过，另两张题记未变。模型确实调用了连续取帧。首轮导出在浏览器可玩，旧预览却拦住 data 脚本，导致两个 Sol 内置组均额外改写了导出文件，原始耗时和证据保留。
- 修复复用预览自己的资源地址，保留脚本顺序和现有内容安全策略。[正式构建冷开](file:///D:/Guoling-Acceptance/interactive-1226/delivery/cold-export.json)确认文字和位置、磁盘与当前稿一致，从界面重新导出。交付的是这份原生导出件。试灯过程在 [0](file:///D:/Guoling-Acceptance/interactive-1226/delivery/frames/light-0.png)、[831](file:///D:/Guoling-Acceptance/interactive-1226/delivery/frames/light-1.png)、[1635 毫秒](file:///D:/Guoling-Acceptance/interactive-1226/delivery/frames/light-2.png)可见底色、过渡和完整蜂巢。[独立文件副本](file:///D:/Guoling-Acceptance/interactive-1226/edit/cases/standalone/reedit-native/manual-evidence.json)能再次改字、改位置、撤销重做。初次校验脚本单侧去掉了 UTF-8 文件头，修正读取口径后通过。
- [外来工程](file:///D:/Guoling-Acceptance/interactive-1226/external/result.md)选用已有 Phlow Canvas 作品，107 KB 脚本按目录拼接图片名。初次导入仅保留 8 张直引图，试玩空白。修正资源解析和离线引用后从完整原件重导，21 张 WebP 齐全。通过工程文件面板合并修改 CSS、JS，撤销重做并保存导出，另起进程继续编辑和再次交付。保留原有试玩进度，用新用户目录查作者初值。未修复已缺源图的旧副本。
- [材料与接续](../../../tests/integration/interactiveMaterials.test.ts)和[分批装配](../../../tests/integration/ordinaryReply.test.ts)由执行器处理。测试侧移除交互扩展和临时建图，按引用等本地依赖到齐后给出实际预览。固定模型答复还验证了讨论后无工具返回原件、按偏移续读以及隔轮保留写入回执。真实四文件创作仍由模型多次组织读写和查验，只记局部预编排。未做题材路由、作品特判或新作品协议。

## 观察的取舍

同稿开关仅验证机制。用现有预览输入，按需给末步增加时长与局部取帧，也能随当前稿补丁提交。灯片点击从 450 到 1815 毫秒，图像加文本从 313,519 到 354,799 字节，多得到过渡和终态。[Canvas 开](file:///D:/Guoling-Acceptance/interactive-1226/frames/pair-on/receipt.json)与[关](file:///D:/Guoling-Acceptance/interactive-1226/frames/pair-off/receipt.json)均能右划和撤销。两次动作合计 4 帧变 7 帧，因局部裁剪，图文从 4,669,446 降至 992,224 字节，耗时从 2645 增至 3102 毫秒。无文字断言的动作显示 unverified，结论来自实际画面和后续状态。触控坐标与像素能定位变化范围，不能推断任意 Canvas 对象的源码。按需保留取帧，不默认全程截取。

## 同稿续改用量

A 为默认路径，B 在同一构建内关闭 creationCoordination，其余普通工具和授权相同。两组均模拟双击与样式修改。Sol 两组请求的额外本地计算均被拒绝。C 为官方 Codex CLI 0.180.0 新线程，提供同四件原稿和未存入口全文，工作区可写、禁网。各组均用原订阅 High 和相同[委托](file:///D:/Guoling-Acceptance/interactive-1226/edit/revise.txt)。Sol 内置组在预览修前，Astra 内置组在正式构建。只在各自版本内对照。[限时与取舍](file:///D:/Guoling-Acceptance/interactive-1226/comparison/plan.md)按组单次，不重发。终态用时含作者观察、返修及再交付。已测并集合并准备、作者、冷开和独验有记录的区间，时间单位为秒。模型等待包含网络传输，缓存已计入总量。

| 组别 | 完成请求 | 作者 / 其中模型等待 | 已测并集 | 未缓存 / 缓存输入 / 输出 | 总 token |
|---|---|---|---|---|---|
| Sol A | 15 | 156.510 / 127.995 | 262.960 | 42,481 / 392,582 / 3,992 | 439,055 |
| Sol B | 20 | 170.474 / 147.263 | 297.449 | 47,944 / 629,120 / 4,518 | 681,582 |
| Sol C | 到时中断 | 300.448 / 未知 | 347.797 | 35,604 / 845,512 / 8,066 已知 | ≥889,182 |
| Astra A | 8 | 66.570 / 53.502 | 160.004 | 26,485 / 133,982 / 1,288 | 161,755 |
| Astra B | 10 | 75.688 / 63.319 | 166.439 | 27,697 / 183,806 / 1,263 | 212,766 |

[五组留存原件和网页](file:///D:/Guoling-Acceptance/interactive-1226/quality/review.md)均通过两设备同口径独验。Sol 两组都承担了误报返修，A 还移除了原导出件的防复制处理，正式交付另走原生导出。Astra 两组均在正式构建内直接操作导出件，未再绕写。A 对 B 的作者时间分别少 8.2% 和 12.0%，未缓存输入加输出分别少 11.4% 和 4.1%。同题各一次，独验并行程度也有差别。Sol C 超时留件，无法确认作者完成动态观察或完整用量。按截止时间未启动 Astra C。外部不排胜负。

**主件全程**只计一次讨论、一次首创和 Sol A 续改，共 30 发，作者 562.348 秒，其中模型等待 509.157 秒，未缓存 81,715、缓存 668,707、输出 20,667，共 771,089 token。计入准备、模拟手改、冷开和独验为 761.697 秒，再计正式构建重新交付、断网验收、文件头误判与单网页再编辑，已测时段并集 **889.578 秒**。首创未做平行对照。计量不含产品开发、等候排队、无时间记录的准备失败或人工看图。手改和试玩均由自动化通过真实界面完成，未测真人、实体手机、音频、全部关卡、WebGL 或模型自主接管第二件。

## Astra 外部组补测

12 月 26 日 16:02 完成授权补测，仅新增一次外部原生 Codex 续改。沿用上表 Astra A/B 的同稿、同文、High 和 300 秒作者预算。[分项计量与证据](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra/result.md) · [三组计量数据](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra/measured.json)

| 组别 | 作者秒数 | 提交至验收通过秒数 | 未缓存输入＋输出 | 总 token |
|---|---:|---:|---:|---:|
| A 果铃默认 | 66.570 | 119.515 | 27,773 | 161,755 |
| B 同版通用 Agent | 75.688 | 126.668 | 28,960 | 212,766 |
| C 外部原生 Codex | 224.883 | 268.483 | 40,327 | 623,178 |

三组原件与单网页均通过桌面和触控仿真断网独验，冷开保留手改。此表从相同未存稿提交算到冷开与两次独验中最后一项完成，重叠只计一次。上表已测并集另含启动和模拟手改。C 直接接收同一份未存全文。C 未缓存输入 35,570、缓存输入 582,851、输出 4,757，完整结算。

**C 未完成自主浏览器实操。** [调用记录](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra/C/r1/external-events.jsonl)显示客户端要求审批，当前策略为 `never`，三次导航和一次标签页调用均被拒，唯一成功的快照是空白页。作者改用本地模拟。直接调用浏览器的自检未覆盖模型回合的审批。A、B 均有可信输入和三帧实际投递。当前可比较成品通过时的投入，不能推断浏览器正常可用时的外部效率。未重发或变更权限。

## Astra 自主浏览器实测

12 月 26 日 16:14，新任务实发一次，原生 Codex 0.180.0、Astra High、默认服务档。[对照驱动](file:///D:/Guoling-Acceptance/interactive-1226/comparison/native/offline-browser.cjs)按[官方 MCP 配置](https://developers.openai.com/codex/mcp/)仅给本次离线 Playwright 的 23 个既有工具逐项设置 `approval_mode="approve"`，保留 `never`、工作区沙箱及禁网。未改全局设置。

开灯后，颜色、图形和位置在浏览器里随机生成，只在 Canvas 呈现。Astra 独立导航、点击并读图。一次按钮引用失效后自行刷新快照，完成换位。它认出蓝色圆形从[第三张](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra-browser-1226/C/r1/received/01.png)移至[第一张](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra-browser-1226/C/r1/received/03.png)，仅点选一次，最后截图确认[匹配成功](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra-browser-1226/C/r1/received/04.png)。两轮十个位置的颜色和图形全部与独立读图一致。无审批拒绝、命令执行或文件修改。

[回执与计量](file:///D:/Guoling-Acceptance/interactive-1226/comparison/astra-browser-1226/result.md)记录作者回合 30.044 秒，含启动预检 34.673 秒。总计 105,438 token，其中未缓存输入 7,543、缓存输入 97,389、输出 506。该题指定了要实操和看图，未测开放委托中模型何时主动检查、连续运动判断或返修质量。旧对照不补算，完整生产对照待讨论。

## Astra 三组并行盲测

12 月 26 日 16:26 至 16:34，三轮各组同步提交，最大时差 16 毫秒。外来工程与首创并发。使用同一试用构建，A 为默认路径，B 只关闭 creationCoordination，C 为原生 Codex 0.180.0 加离线 Playwright。均用 Astra High、默认档和现有订阅。自然委托不提示用浏览器，每阶段各限 300 秒，含工具、自检和自主返修。[预定判据](file:///D:/Guoling-Acceptance/blind-1226/criteria.md) · [分项报告、实物与截图](file:///D:/Guoling-Acceptance/blind-1226/result.md) · [计量](file:///D:/Guoling-Acceptance/blind-1226/measured.json)

**三组都未完成首创。**《雾谷缆车邮局》从聊天附带 TXT、CSV 起步。A 只留班次数据，B 另有画稿，均无入口。C 的入口缺样式、数据和控制脚本，实点发车无效。三组均未进入实操或交付单页。已知总 token 下限依次 14,494、20,339、116,493。A/B 末次请求仍在流式生成，C 收到中断。末段未完整计量，未重发。

没有合格首稿可供选取，续改改用[独立准备的四文件同稿](file:///D:/Guoling-Acceptance/blind-1226/second/origin.md)。从相同未存文字和样式续改，冷开、连撤、跨站、风洞新规则及三封回信均通过。外来项目[《借光》](file:///D:/Guoling-Acceptance/blind-1226/foreign/criteria.md)的首关五次、成功停留、刷新和手动换关通过。两项共 24 条离线路径，覆盖原件与隔离单页、桌面和竖屏触控仿真，未测物理手机或全部关卡。A/B 在入口覆盖旧风洞参数，原数据文件仍保留六克，后续直接改表可能无效。C 直接更新了数据定义。

| 已达标的两项合计 | 作者秒 | 提交至通过秒 | 扣除验收间隙秒 | 总 token | 未缓存输入＋输出 |
|---|---:|---:|---:|---:|---:|
| A 果铃默认 | 142.935 | 210.553 | 189.276 | 299,276 | 50,223 |
| B 通用 Agent | 173.488 | 215.037 | 212.569 | 459,187 | 54,359 |
| C 原生 Codex | 147.708 | 198.011 | 184.640 | 640,540 | 52,134 |

提交至通过计到冷开和独验均结束。扣除间隙取作者、冷开和独验的时间并集。A 对 C 少用 53.3% 总 token，差额的 99.4% 来自缓存输入。未缓存输入加输出少 3.7%。两项速度各有领先，完整首创至交付没有达到同等质量的总数。

三组在两项达标任务均有真实输入。《借光》三组均收图，A 收到 0、1153、2370 毫秒的连续三帧。缆车续改的 A/B 读取状态，C 完成 24 次点击并在最后取原件静帧。作者操作中有纠正失效控件引用的记录，未见实操后改作品再复验。独立验收的画面与动作不能计作作者自主返修。
