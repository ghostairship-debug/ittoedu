# 联审后首创、同稿续改与独立交付

2026-12-27 · [联审任务包](../INTERACTIVE_CREATION_PLAN.md#work) · [第一层实操](#first) · [同题对照](#pair) · [本地候选](#rc)

**Windows x64 本地候选通过已验的核心流程。** [启动便携版](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/guoling-workbench-portable-0.0.1.exe) · [打开可编辑网页](file:///D:/Guoling-Acceptance/prearranged-1227/rc-live/cold/snapshot/巡灯站.html) · [试用断网交付页](file:///D:/Guoling-Acceptance/prearranged-1227/rc-live/delivery/巡灯交班.html) · [打开 GLX 作者工程](file:///D:/Guoling-Acceptance/prearranged-1227/rc3-other/author/潮线灯港-r1-reopen.glx)

本轮未发现阻止上述原件保存、重开、运行或交付的硬性缺陷。保留为本地候选。实测覆盖 Windows x64、桌面浏览器和竖屏触控仿真。未在实体手机或日常安装上测试。便携包未签名，未核准对外发行。内置会话的真实订阅与成品实操分开取证，详见[验证范围](#rc)。

**等质对照没有证明复杂首创更快。** 第一题作者用时和含缓存估算积分都基本持平。最终版第二题作者多用 47.723 秒，估算少 5.84022 积分。含准备、失败补验和分件阅图的时间多 1.689 秒。两次比较的果铃构建不同，分题报告。没有把工具次数当作作者时间，也没有按假想缓存命中给旧成绩补算优惠。

**预编排的边界。** 作者无需先建图、填写计划、声明所有依赖、指定分工或提交验收程序。普通写稿无结束信号时允许继续，单页有时会多一次回复，已纳入实际计时。软件自动衔接有真实依据的运行、观察和同版交件。作者仍对作品内容、实操选择、返修和是否交付负责。两次对照的作者都自主选择单人完成，不能承诺自动并行或固定的速度优势。

<a id="first"></a>
## 第一层　同一批原件由谁接着做

普通写稿省略结束信号，作者可以继续写下一件。明确的 `finish:true` 或专用单件交稿沿用一次收尾。作者可以自由选工具、分工、表达和试玩方法。软件只延续已选操作，不从聊天推断必交目标、玩法或结束时点。修复涉及下表中的真实断点。

| 用户动作 | 结果与证据 |
|---|---|
| A　导出或另存被拒后换名 | 旧址拒写和同版新址成功分别保留，明确绑定仍核原目标。换五种说法不改变同一组回执结算。[实现和回归](../../../output/prearranged-1227/a/README.md) · [独立判定](../../../output/prearranged-1227/a-independent/results-1.json) |
| B　入口、数据、脚本先后到达 | [有效稿](../../../src/main/workbench/execution/effectivePageDraft.ts)按真实写入、已应用补丁、保存和当前引用观察受影响入口。多个候选不抢选。先缺图后补 SVG 的桌面实操从修订 0 到 1，读到 120 × 82，解除旧的自动观察故障。显式检查及其他视口独立保留。[补件现场](file:///D:/Guoling-Acceptance/prearranged-1227/mechanism/r3/views.json) |
| C　先看中间稿，再决定交件 | [普通执行器](../../../src/main/workbench/execution/ExecutionEngine.ts)把同版观察送回当前会话，不追加审稿模型。文件名、顺序、前台状态均不授权保存。旧材料生成的结果不能因后来读过新材料自动算新。实际写过且被引用的关联件沿[同稿交付](../../../src/main/workbench/execution/revisionDelivery.ts)办理，显式交件前后核修订，保护未存手改。[普通入口 289 项](../../../output/execution-checkpoints/1798343503759-845394db/command.log) · [后续聚焦 20 项](../../../output/execution-checkpoints/1798343662870-0bae4e52/command.log) |
| D　不依赖领域增强、临时建图和通用 Agent 兜底 | [桌面固定响应](../../../output/prearranged-1227/mechanism/README.md)只安排作者原本的写入、修改和交件选择。首件已有预览。补脚本后磁盘仍是每轮 +2，未存稿实际 +7。终答前完成第 2 版保存、同版导出和回看，独立页断网触控 11 → 18。 |

**真实作者与固定回执分开看。** 隔离桌面 [Sol High《河堤夜读会》](../../../output/prearranged-1227/d/result.md)首创 234.039 秒，10 次模型响应。先写库存脚本再写网页，宿主自动观察。作者同轮选择导出和观察，继续自行试玩。首次提交的 152,169 输入中缓存 128,524，另有 10,338 输出。仅生成网页正文的响应就用了 160.369 秒。生成耗时不能靠缩短文件落盘消除。

同会话把标题和集合点手动改成“榆岸灯下读书夜”和“青溪渡口”，未保存便要求 AI 改为 3.5 千克限重。续改 49.590 秒，8 次响应。原件保存、冷开保留两处手改，旧独立页不变。[接收方](../../../output/prearranged-1227/d/recipient/result.md)在原件和独立页上用鼠标及竖屏触控仿真实际操作，3.5 千克可出发，4 千克从可出发变成超重 500 克。库存副本改数后行为随之改变。

**实发发现的遗漏。** 续改时[两份固定材料和一个当前稿](file:///D:/Guoling-Acceptance/prearranged-1227/d/sol/A/follow/bindings.json)都是可写的整篇文档。原来仅单文档提供组合交件，作者被迫分开读、改、存、导。修复后沿用提交时已授权的唯一活动网页，保留固定材料和未存修改。大脚本支持节选和补读。整稿句柄与路径共用同一交付服务。其他材料的句柄、缺目标或修订链断裂均不能代存。[句柄回归](../../../output/execution-checkpoints/1798344087833-ae86466f/command.log) · [材料和版本](../../../output/execution-checkpoints/1798344127178-0d20dc7c/command.log) · [节选与交付](../../../output/execution-checkpoints/1798344210922-d930e2a0/command.log)

旧测试把无结束标记的断流当成可自动重试。沿用已有未知请求不重放的保护，按单次请求、保留片段、零写入和新指令改向验证。片段拼接单独检查。

**修复后的桌面复核。** 产品源 `285e62585134` 在同稿副本用本机固定回复复核，未重发已结束的 Sol 委托。首轮交给作者的材料已含关联脚本、未存修改、两份固定原文和普通补丁的交件选项。一次整稿句柄补丁附明确交件后，[下一次作者回复前](file:///D:/Guoling-Acceptance/prearranged-1227/d/fixed1/before-3.json)已经按修订 2 保存、导出和观察。原检查误要求成品保留源码常量的拼写。[复核原回执](file:///D:/Guoling-Acceptance/prearranged-1227/d/fixed1-recheck.json)并[在单独目录实点](file:///D:/Guoling-Acceptance/prearranged-1227/d/recipient/fixed1/report.json)，证实两处手改和 3.5 千克边界均有效。第一层所列动作通过。作者会否主动选组合交件、因此省下多少请求，还须分别看真实记录。

## 第二层与细分能力

在同版源码的 Electron 上直接操作 Canvas。通过文档网关完成鼠标按下、30 次连续移动和释放，实际输入可信。[初始](../../../output/prearranged-1227/actions/frame-0.png)、[按住](../../../output/prearranged-1227/actions/frame-1.png)、[过渡](../../../output/prearranged-1227/actions/frame-2.png)、[末帧](../../../output/prearranged-1227/actions/frame-3.png)与交给模型的四帧一致。动作应用和观察完成，没有给定业务判据时仍标未验证。竖屏仿真触控完成一次按下、9 次移动和释放。受控丢失回执后报告结果未知，取回记录与重新观察均未再次派发。[原生事件和观察](../../../output/prearranged-1227/actions/receipt.json) · [执行记录](../../../output/execution-checkpoints/1798344452222-11cd39d4/result.json)

结合已验的[真实外来作品](interactive-creation-1226.md)与本轮局改，交互包已有动作满足本次要求。未复现需专有模块修复的动作，按 F 的进入条件跳过，没有新增题材、模板或运行时。

<a id="pair"></a>
## Astra High 同档对照

《留一格给灯塔》使用同一份[委托](file:///D:/Guoling-Acceptance/prearranged-1227/compare/cases/first/prompt.txt)和两份材料，首发相差 1 毫秒。双方使用订阅 `gpt-6.3-astra`、High，普通入口。果铃固定引用材料，原生 Codex CLI 在工作区沙箱中使用等内容文本和离线浏览器。原生有沙箱终端，果铃的本机命令需要独立审批。本次不扩大系统权限。按[事前判据](file:///D:/Guoling-Acceptance/prearranged-1227/compare/cases/判据.md)匿名实操，按[事前计量约定](file:///D:/Guoling-Acceptance/prearranged-1227/compare/metrics/口径.md)核算。估算积分按每百万未缓存输入 200、缓存输入 10、输出 1,000 计算，推理仅计一次。实际订阅扣费未知。

### 《留一格给灯塔》 · 交件参数稳定前的构建 `285e62585134`

[两份匿名稿](file:///D:/Guoling-Acceptance/prearranged-1227/compare/qa/first/盲验.md)各 30 组读数和灯塔状态正确。独立页可离线操作，原件把薄云 12 时发电从 5 改到 4，重开以后同一排班从亮变灭。果铃稿在竖屏下需要短滚动，原生稿控件较小。两边均无返修。[逐项计时、用量与原件](../../../output/prearranged-1227/compare/对照结果.md)

| 计量 | 果铃 | 原生 Codex |
|---|---:|---:|
| 作者用时，含自查和工具 | 686.977 秒 | 685.548 秒 |
| 加准备、成功冷开、自动实操 | 720.437 秒 | 716.115 秒 |
| 再加失败补验去重和单独阅图 | 757.778 秒 | 769.748 秒 |
| 未缓存输入 / 缓存输入 / 输出 | 72,889 / 564,704 / 27,063 | 54,999 / 950,389 / 26,821 |
| 含缓存估算积分 | 47.28784 | 47.32469 |

作者用时多 0.21%，估算积分少 0.08%，基本持平。少用的缓存输入节省 3.85685 积分，多出的未缓存输入和输出分别增加 3.578 和 0.242 积分，抵消了大部分差额。冷开脚本等待标签选中时两边都曾超时，原生多一次补测。不能将夹具时间差算给产品。共同阅图 33.648 秒单列，本题从调度启动到共同阅图结束的墙钟为 931.536 秒。

**耗时去向。** [果铃的 20 次请求](../../../output/prearranged-1227/host/compare1-steps.json)中，从发出到收到完整响应合计 670.931 秒，所有工具的执行区间合计 11.313 秒，含三次自动观察 2.089 秒。原生有 28 次用量更新。果铃作者自行选择分六次写出数据、逻辑、图形、界面、样式和网页，输出量与原生接近。果铃在 628.311 秒首次交出独立页，比原生早 12.013 秒，随后仍用 58.666 秒复查、补说明、收尾。减少轮次本身没有换来等比例提速。软件不能替作者决定删掉哪项创作或检查。

**实测后回到 C 修正。** [第 7 到第 8 轮](file:///D:/Guoling-Acceptance/prearranged-1227/compare/runs/first/astra/A/initial/wire.jsonl)之间，首个网页到达，普通补丁的声明从 1,090 变为 1,792 字节。第 8 轮仅命中 4,758 个输入，未缓存 23,870 个，占全题 32.75%。[回执](file:///D:/Guoling-Acceptance/prearranged-1227/compare/runs/first/astra/A/initial/requests.jsonl)能证明同时出现，不能隔离服务端缓存波动。新版在有完整固定材料和相应操作授权时，从开工就提供相同的可选交件字段。实际执行仍需要可交付的有效稿、相符修订和明确选择。没有预设目标、增加常规步骤或隐藏模型请求。[入口](../../../src/main/workbench/execution/ordinaryEntry.ts) · [补丁说明](../../../src/main/workbench/execution/creationEntry.ts) · [22 项定向检查](../../../output/execution-checkpoints/1798345360411-c7aa6188/command.log)

### 《泥岩侦探社》 · 最终构建 `61ce8a98a454`

新题用[相同委托](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/cases/first/prompt.txt)、两份原材料与[预先确定的判据](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/cases/判据.md)，提交相差 16 毫秒。考查手指或鼠标实际扫沙、保留两块岩板的不同进度、按线索推理、错误指认反馈和馆员更换线索。两方自行选技术栈和制作顺序。没有人为分配作者或要求选择工作流。

[匿名首版等质通过](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/qa/first/盲验.md)，没有返修。p 为原生，q 为果铃。两个独立网页断网完成两案、盖章、重开。两份原件在副本只改红崖趾数 3 → 4，图案、候选和答案同步改变，旧答案不再成立。竖屏仿真中，两件都出现过扫沙后立即点动物首次未选中，同处再点可完成。此现象在两件独立作品中均存在，没有实机结论。

| [实测记录](../../../output/prearranged-1227/compare2/对照结果.md) | [果铃交件](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/runs/first/astra/A/initial/artifact/show.html) | [原生 Codex 交件](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/runs/first/astra/C/r1/artifact/show.html) |
|---|---:|---:|
| 作者用时，含自查和工具 | 784.653 秒 | 736.930 秒 |
| 加准备、冷开和自动实操，含补验 | 915.762 秒 | 823.613 秒 |
| 再加分件阅图与诊断，按时间去重 | 982.160 秒 | 980.471 秒 |
| 未缓存输入 / 缓存输入 / 输出 | 60,996 / 753,194 / 25,622 | 49,061 / 1,380,516 / 27,576 |
| 含缓存估算积分 | 45.35314 | 51.19336 |

作者多用 6.48%，估算少 11.41%。果铃少用 627,322 个缓存输入和 1,954 个输出，抵消了多用的 11,935 个未缓存输入。自动实操时间包含验收脚本误点和点选补验，独立阅图与诊断时间也有差异。[总计量](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/metrics/measured.json)中共同阅图 55.863 秒，扣除重叠后另计 44.231 秒。两边并行，从启动到共同验完墙钟 1,229.563 秒。

**首轮执行记录。** 果铃[22 个模型响应](../../../output/prearranged-1227/host/compare2-steps.json)，原生 36 次用量更新。果铃从请求开始到结束合计 705.751 秒，含发出至收到 HTTP 首部 110.276 秒。工具合计 62.317 秒，其中作者主动检查 8 次共 42.542 秒，宿主自动观察 6 次共 9.287 秒。其他环节 16.585 秒。原生可见工具合计 52.837 秒，其余 684.093 秒包含模型和其他环节。两边均无工具审批。[计时口径](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/metrics/timing.json)不同，保留完整等待，不能把首部延迟全部归给网络或归给果铃。

**回看参数变化。** [实际发送记录](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/runs/first/astra/A/initial/wire.jsonl)中补丁声明全程为 1,760 字节。第 5 轮写出入口，输入 15,752，自动观察后第 6 轮命中 15,749。[第 3 至 22 轮](file:///D:/Guoling-Acceptance/prearranged-1227/compare2/runs/first/astra/A/initial/requests.jsonl)每次命中均为上一轮输入减 3。第一题同一时点出现的大段失效本次没有重现。两题材料、产物、模型路径各异，无法据此测得单项修复的因果收益。

**为什么时间还没降下来。** 两题的作者都自主选择串行写作，果铃的模型请求占作者耗时约 98% 和 90%。第二题即便完全消去宿主自动观察的 9.287 秒，仍填不平 47.723 秒的差距。第 14 到 21 轮收到响应头前用时从早期约 1 秒升至 9 至 12 秒，同期界面探测也变慢，原因未隔离。若再出现长等待，先对齐同次请求的发出、首部、首段内容、工具与界面时序。没有依据用强制分工、代写创作计划、猜测结束或减少质量检验换取速度。

<a id="rc"></a>
## 本地候选

[Windows x64 便携 EXE](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/guoling-workbench-portable-0.0.1.exe) · [版本和构建身份](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/artifacts.json) · [打包记录](../../../output/execution-checkpoints/1798345597978-cb6ccb77/result.json)

版本 0.0.1，156,155,454 字节，构建 `2026-12-27T04-24-20-102Z-61ce8a98a454`。[16 项制品检查](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/report.json)全部通过，20 条已复核的程序引用没有未决项。[留存制品](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/identity.json)与实测版本一致。使用独立用户目录直接启动便携程序。以下均为自动化驱动的实际界面操作，竖屏使用触控仿真。没有替换日常安装或对外发布。

| 最终版的入口 | 实际结果 |
|---|---|
| [真实 Codex ACP · Luna Max](../../../output/prearranged-1227/rc-live/验收结果.md) | 两份材料首创《山坡巡灯站》。未存手改为“山风巡灯站”和“松林岗”，要求每节电池由 15 分改为 10 分。保存、冷开，风口装满 6 节仍差 15 分。再把茶坡从 50 分改为 45 分，4 节缺 5 分、5 节余 5 分。原件和两份独立交班页均保留手改与规则。[独立验收五份副本](../../../output/prearranged-1227/rc-live/recipient/result.md) |
| [带媒体的 GLX 工程](../../../output/prearranged-1227/rc/README.md) | 调序保存、退出、冷开后导出。保留 20 页、77 条目和 12,258,881 字节视频。Edge 断网实操目录、固定和相对跳转、水压、答题及播放视频。独立交付时保留媒体目录，或直接交付[完整 ZIP](../../../output/prearranged-1227/rc/candidate-61ce8a98a454/glx/深蓝之下.zip)。 |
| [内置普通会话](../../../output/prearranged-1227/rc-menu/README.md) | 本机固定响应。四次请求的补丁完整定义相同。首次写稿省略结束信号，修订 0、1 自动观察，未提前交件。明确交件后原件修订 2 保存并导出，独立页断网触控 11 → 18。完整工具菜单在第二轮另增加三项，不能由补丁声明推断所有请求前缀都稳定。 |
| [《潮线灯港》外来 Canvas 工程](../../../output/prearranged-1227/rc3-other/README.md) | 三次启动实物。导入 24 项，联改 3 → 5，撤销 3、重做 5。冷开试划剩 4，再改初始值为 6 时进度仍是 4。再次冷开[第 5 版作者工程](file:///D:/Guoling-Acceptance/prearranged-1227/rc3-other/author/潮线灯港-r1-reopen.glx)无未存改动，首港初始值 6。21 张 WebP 全部可用。[独立页](file:///D:/Guoling-Acceptance/prearranged-1227/rc3-other/reader/r1-reopen/潮线灯港.html)桌面和竖屏完成按住预演、松开、撤回、靠泊和第二港双船操作，零网络访问。 |

Luna 三次委托合计 803.641 秒，含 29 次单次批准的等待 194.167 秒。未缓存输入 90,729、缓存输入 3,106,243、输出 27,543。首次试用文档句柄复制被明确拒绝，未改变文件。作者随后读回正文，写出[作者交班页](file:///D:/Guoling-Acceptance/prearranged-1227/rc-live/cold/snapshot/巡灯交班.html)。又从正式按钮[另行导出](file:///D:/Guoling-Acceptance/prearranged-1227/rc-live/delivery/巡灯交班.html)，两份独立交件分别在空目录断网实操，只请求自身。以上耗时不跨模型计入 Astra 对照。

**证据范围。** [新隔离配置](../../../output/prearranged-1227/rc-live/recipient/preflight.md)没有内置订阅登录，未复制日常凭证。真实内置作者见同源构建对照，便携版内置路径仅以本机固定回复证明执行机制。正式 Codex ACP 属于另一入口。若需要验明便携版内置订阅端到端实发，需在独立配置中正式登录后使用新委托。各入口的真实采纳、模型耗时与用量分开报告。

**已登记的展示问题。** [最后预览卡](file:///D:/Guoling-Acceptance/prearranged-1227/rc-menu/r1/terminal.png)显示“版本 0”和“此版保存未确认”。对应对象是刚打开的交付页，原件第 2 版已有保存与导出回执。卡片没标清文件名，容易误解。验收保留该提示，两份文件分别核实，没有发生丢稿或导出旧版。

### 早期候选的修复依据

保留首包 `3dbf67d22ee1` 的[原始报告](../../../output/prearranged-1227/rc/candidate-3dbf67d22ee1/report-before-reviewed-references.json)。新增六处匹配均来自打包后的第三方依赖，逐项核对[锁定的 npm 原包、来源和实际编译文件](../../../output/prearranged-1227/rc/candidate-3dbf67d22ee1/compiled-references.json)。只补充两条按文件、规则和制品摘要限定的程序引用记录，未删扫描。该包早于多材料续改修复，不能替新版验收。

第二包 `285e62585134` 通过 16 项制品校验。[《星台检票处》](../../../output/prearranged-1227/rc-desktop/验收结果.md)从真实 Codex ACP 订阅 Luna Max 首创、未存公告接力、两席改三席到冷开再改、正式交付。桌面和竖屏各验 9 个状态。竖屏提示短时遮挡文字但不影响操作。首创 436.926 秒，续改 145.843 秒，含 15 次单次授权。首次自动化没有定位到系统保存框，确认目录为空后重开原件，自动化只代选文件位置，正式导出成功。[外来工程](../../../output/prearranged-1227/rc-other/README.md)另验。
