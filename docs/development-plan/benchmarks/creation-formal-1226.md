# 通用创作实测 · 陌生课件与游戏

## 比较方法

2026-12-26 起，续接 [Luna max 开发题和观察开关对照](creation-loop-luna.md)。[本地试验总目录](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/)保留原题、材料、操作、会话、各版作品和实玩结果。[冻结条件](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/对照约定.md)、[执行记录和偏差](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/执行记录.md)、[逐段用量](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/计量.json)、[观察和写盘后成本](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/loop-cost.json)分别保存。原始数据只在本机。研发独验用与主创分开的浏览器和文档副本，不能将阅读源码或预览加载等同于实际操作。

A 果铃默认框架、B 果铃通用 Agent 使用同一冻结包 formal01，含 `eb9b129dc` 的 Windows 替换修复。两组均保留预读、通用工具、原生观察和流程库，仅 A 自动接回。C 为外部原生 Codex 0.180.0 app-server，原生工具及工作区隔离，无果铃工具。各用同题、同材料、新会话、同档位、同一订阅串行。首作含一次变更，最多 1,800 秒。完整初交后手改不落盘，再在原会话改版，限 900 秒。按实质后果每路另有一次最多 900 秒集中返修。计量中的输入含缓存，输出含可见推理。去缓存为未缓存输入加输出。程序等待、审批、中断及重试按实际计入。独立实操与交接另列，其模型开销没有逐条账单。不同时间段有重叠，不能简单相加宣称端到端节省。

## 复杂课件《风轮怎么倒着转了？》 · Sol high

[初始委托](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/first.txt)要求用实测数据交付离线探究课。[中途插入](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/steer.txt)要求只放照片、原帧揭晓。首作要能预测、实拍、纠错、分配容量、讲评、重开和迁移。换标题、移动图例、交换热身顺序三处未存手改后，按[改版要求](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/edit.txt)更换两台电机并保留历史，再处理半圈方向不确定的误答。教师在独立副本再次修改云朵数据，冷开、导出和断网实测。

| 路径 | 首作含追加 / 改版 / 返修秒数 | 作者累计秒数 | 输入（其中缓存） | 输出（其中推理） | 总 token / 去缓存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [A](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/sol/A/) | 858.2 / 481.1 / 255.2 | 1,594.5 | 4,505,897（4,251,671） | 67,256（10,456） | 4,573,153 / 321,482 |
| [B](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/sol/B/) | 1,085.1 / 500.1 / 231.5 | 1,816.7 | 2,914,143（2,660,967） | 68,900（12,151） | 2,983,043 / 322,076 |
| [C](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/sol/C/) | 1,269.6 / 406.6 / 223.4 | 1,899.6 | 4,286,227（4,159,321） | 85,542（13,175） | 4,371,769 / 212,448 |

三路初交和追加功能均由独立浏览器确认。A 首作和改版会话均为 partial。B 首作分两段，均停在本机脚本审批，改版为 partial。C 三轮均正常结束，第一轮监测器只认根文件，错误报告未交件。核实其真实子目录源码和离线文件均可运行。A 在入口落盘后追加，C 在 60% 时触发，B 在同一会话用剩余时间补入，原始调整没有被接收。新驱动解决了对话折叠与子目录漏识别。三路实际作者成本均保留。A/B 的普通聊天未触发已登记的流程复用。后续修复未回填至上述冻结成绩。

**比较边界。** A 与 B 去缓存用量仅差 594。A 记录的作者等待少了约 222 秒，但 B 前两段有约 253 秒等待无人值守的脚本审批。后续在不增加权限的前提下，桌面基准对本机计算申请明确单次拒绝，作者可用其他能力继续。A 三次审批耗时约 6.7 秒，B 后两次约 4.3 秒。不能归因于额外编排。C 去缓存用量比 A 少约 34%，作者时间多约 305 秒。真实成本涉及应用环境、读写方式和独验，无法据此给出总胜者。

**观察开销。** 请求或首次接到原生观察结果的请求按并集计算，A 44/92 发，去缓存 130,513（40.6%）。B 30/74 发，62,540（19.4%）。两路量差很大，不能把全部测试和修稿都归给观察。仅返修回合去缓存的 A、B、C 用量分别是 78,506、84,843 和 26,242。C 只有原生回合增量，不推算其中的图片和测试份额。

**交接和体验。** A/B 的真实桌面手改约 8.2 和 12.0 秒，各自未存当前稿经编辑器与旧磁盘核对。B 涉及三个文件，A 两个。两路改版后提交时的改动均在，编辑器干净。C 的独立文本编辑器在两个文件中实际修改三处，差异 1,231 字节用原生编辑器上下文传递，输入核对约 0.15 秒，启动与取证另约 0.58 秒。均为自动化操作，未计选位置和写操作脚本的人力。[匿名画面复核](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/课件首批画面盲评.md)中同帧解释 A（杉）最清楚，半圈两弧和补拍比较 C（柳）最直观，B（泉）的定位标记与逐帧提示醒目。未据主观偏好发动修稿。

### 同一课堂记录跨改版

| 路径 | 首次改版时暴露的问题 | 集中返修后用真实档复测 |
| --- | --- | --- |
| [A 实玩](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/杉/改版盲评.md) | 打开第 5 条旧纸鹤半圈片，题目仍锁在第 2 条。另起一题又跳到最后的第 7 条。两次云朵数据更换均能保留历史 | [原作者修后](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/杉/返修盲评.md)从第 5 条进入原题，沿两边试走，补拍 12 档仍是旧电机 +3 圈，回原题重答通过。但讲评摘要误写没有选择，实际第 9 条存在。独立补救另约 68 秒，[离线副本](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/杉/independent-final/修复版离线课件/index.html)实走后显示 +1080°，原作者得分未回填 |
| [B 实玩](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/泉/改版盲评.md) | 教师把云朵 4 秒 11 圈另存改为 9 圈后，直导最初的记录，讲评和回放把历史的 −1.25 圈误算为 −1.75 圈。已迁移的记录正确 | [作者离线版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/泉/fix/离线版/index.html)和果铃冷开后另存成品实测，最早记录和讲评保持 −1.25 圈，另存后新拍 −1.75 圈 |
| [C 实玩](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/柳/盲评.md) | 首交记录正确，改版时新拍的第 12 条云朵在更换数据后被重算，重开仍错 | [作者离线版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/柳/fix/offline/index.html)重新构建副本后，第 5、12 条均保持旧条件，新拍 −1.75 圈。过往自行换过电机且没有记录真实条件的旧档只能按发布表恢复 |

独立核验和复改记录见[执行记录](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/执行记录.md)。A/B 需要在桌面同步修改活动数据和原始表，C 在自己的工程从原始表重建。手改、冷开、构建和实操均有成本。不能用第一份落盘的先后推断最终体验。

### 对照后已修正的共用能力

- [真实选择已生效但重绘丢焦](../../../tests/unit/htmlActionObservationOrder20261017.test.ts)。A 选择风轮后重绘，原值已经变为 1，原回执把它列作未知，随后另一档位也被拦下。失焦时不再发送余下按键，同一控件原位置、身份及期望值能相符才确认。隔离 Electron 连续实选 1 和 8，各触发一次变更。无法核实时继续保护未知动作。
- [同轮保存后再改稿](../../../tests/integration/ordinaryToolSupply.test.ts)。A 首次路径改稿并保存后再次按路径修改，宿主还在比最初写盘版本。现在沿同轮完整改动记录接续，读不到的人工修改仍不会被覆盖。
- [查询日志](../../../tests/integration/htmlObservationPaging20261019.test.ts)与[普通文件和导出入口](../../../tests/integration/ordinaryReply.test.ts)。B 读取已有预览的错误时附了尺寸，原工具拒绝整次查询。现在同尺寸返回已有日志，尺寸不同告知实测范围，不假装在另一尺寸无错。A/B 已成功导出独立 HTML，又尝试用读者网页包提交可编辑源工程。独立网页现在只展示可用的离线读者格式，GLX 保留原选项。同步收敛了文件来源字段。没有新增源码 ZIP 打包能力。

## 同题复核 · Astra high

三路均在原轮次接到一次追加，首作、改版和返修全部正常结束。A 与 B 源文件各在一个真实编辑器里改三处，用时均约 8.1 秒，提交前未存、磁盘未改，改版后保存干净。C 两个文件的独立文本手改用时 0.18 秒，启动和取证另约 0.59 秒，以 1,188 字节的原生上下文传递。A 的返修首次启动在提交前工作台上下文关闭，无任务、无模型请求，重新启动后仅提交一次。下表计提交至终态，启动失败耗时约 5.4 秒另列。

| 路径 | 首作含追加 / 改版 / 返修秒数 | 作者累计秒数 | 输入（其中缓存） | 输出（其中推理） | 总 token / 去缓存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [A](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/astra/A/) | 1,013.8 / 309.0 / 255.8 | 1,578.6 | 3,881,094（3,661,981） | 57,609（5,940） | 3,938,703 / 276,722 |
| [B](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/astra/B/) | 923.5 / 362.6 / 255.8 | 1,541.9 | 3,317,233（3,131,794） | 60,084（5,727） | 3,377,317 / 245,523 |
| [C](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/course/astra/C/) | 1,158.4 / 367.9 / 175.6 | 1,701.9 | 5,838,019（5,709,544） | 64,294（12,085） | 5,902,313 / 192,769 |

**本题 A 相对 B 负收益。** A 多用 36.7 秒，去缓存多 31,199（12.7%），没有证据显示足以抵消这笔成本的质量改善。C 用时比 B 多约 160 秒，去缓存少 52,754。作者回合计费、真实课堂质量及全部研发成本不能从 token 推断。A 与 B 每路三次本机计算分别合计等待约 6.0 和 6.1 秒，均未授权本机运行。A 有 32/90 发请求或首次接收观察内容，相关去缓存用量占 26.5%。B 为 37/81 发、27.7%。保留必要操作的同时，文件接手和重复产出仍是重点。没有为减少观察次数设置上限。

三路均能用学生自己的实验完成两类普通纠错、旧电机半圈补救和新金鱼的 22 张展映。投屏与触控见[匿名读图](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/课件第二批画面盲评.md)。A（叶）的半圈路径清楚，B（松）的改判依据集中，C（枫）的累计图完整。三路都在教师把云朵再次改为 9 圈以后暴露问题，分别集中交给原作者处理。

- [A 初验](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/叶/改版盲评.md)直接拒绝两代课堂档。[返修复验](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/叶/返修盲评.md)用 6 条和 10 条原始记录，在正式版和果铃另存版均能导入，保留旧条件。受影响的片段必须重看，旧理由仍预填。改版、返修独验分别约 184、75 秒。
- [C 初验](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/枫/改版盲评.md)的历史条件正确，但新试拍片未经观看即能沿用已核实标记提交，换档后还会留下失效预测高亮。[作者返修后的独立复验](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/枫/返修复核.md)确认两处已修，提前提交被拦。缺少核实依据的旧改版档首次导入需重看两段。独验约 79 秒，另在独立投屏副本处理刻度遮挡和数字折行，补救与复测约 103 秒。

- [B 初验](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/松/改版盲评.md)也沿用了旧片核实状态。热身答案里没有 2.25，清空课堂会重置教师页序。[返修后](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/松/返修复验.md)只有改动的片段须重看，理由须重新填写。11 圈与 9 圈分别能答 2.75 与 2.25，导入与换组均保留相机在前。定向复验约 101 秒。保留[修后单文件离线版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/松/fix/风轮探究课-离线成品-新版/index.html)和[可编辑原件](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/松/fix/风轮探究课-源工程/)。

### 真实调用反馈给通用循环

A 首作想将两份材料和当前 HTML 原文复制到工程，连续三项写入都被要求重交正文。随后两份材料被重新抄写，网页通过反复另存，原文档的绑定因此移动。相关约 42.8 秒内还在搜索、观察，整段总量 180,775，其中缓存输入 174,529，不能全算成可节省量。

- [单文件当前稿复制](../../../tests/integration/ordinaryReply.test.ts)将工作区内明确的无正文复制请求交给现有复制操作，源稿未存手改进入副本，原文档仍绑定原文件，不覆盖已有目标。不向作者增加业务模板。
- [原路径重开](../../../tests/integration/ordinaryToolSupply.test.ts)沿同轮已确认的源码变更查清保存版本。另存后回到原路径不会因旧文档身份丢失误拒。原稿另有未读变化时仍不认作自己的修改。
- [流式参数](../../../tests/unit/g20StreamingEditArguments.test.ts)按实际失败的完整文本写入请求分片验证。原始 1,211 字符 JSON 被误报截断，现能保留 1,097 字符的正文和原目标。冲突字段、重复键和真正的截断各有对应结果。

冻结组记录保留。六路课件均有成品、真实改版及一次返修，不能据此证明额外编排在陌生创作上稳定获益。优先保留共享的操作和文件能力，未引入强制评审、选题模板、固定题型或重复自评。

## 中型游戏《借影开场》

[委托与两份剧团原料](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/game/)要求三幕六场、实时走位、录制回放、影印门、摆梭与追光桥。首作进行中要求按真实片长提示倒计时。实打前两场留下第一枚花钿、弹力鞋、3 票和下一幕解锁，做两处可见未存手改。随后才揭晓[织幕间改版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/game/edit.txt)，第三、四场改为离印开门三秒，第四场可选挑战，其他幕仍须踩印。实玩以真实输入驱动，可以读取位置辅助选时，禁止改状态、造档或跳关。触控使用浏览器模拟。

### Sol high

[匿名读图](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/游戏首批画面盲评.md)发现三路都用了深色页首、横向舞台、右侧信息、底部键位，甚至都给学徒起名“小满”。三路来自新会话，同一份委托没有规定名字和页面布局，外部 C 没有果铃工具或工程模板。能确认高度趋同。现有证据无法把它归因于工作流，也不能排除相同题材、模型偏好和工具环境的作用。B 的人、影、印最易对应，C 的落脚点与时间醒目，A 的桥面聚光突出。手机截图方向有异，未混合同排打分。

| 路径 | 首作含追加 / 改版 / 返修秒数 | 作者累计秒数 | 输入（其中缓存） | 输出（其中推理） | 总 token / 去缓存 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [A](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/game/sol/A/) | 1,008.5 / 390.6 / 410.1 | 1,809.2 | 4,452,406（4,195,248） | 73,429（12,744） | 4,525,835 / 330,587 |
| [B](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/game/sol/B/) | 935.6 / 447.6 / 465.9 | 1,849.1 | 4,613,947（4,373,794） | 76,790（17,091） | 4,690,737 / 316,943 |
| [C](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/game/sol/C/) | 1,445.8 / 446.9 / 466.8 | 2,359.6 | 8,552,949（8,386,563） | 106,089（29,821） | 8,659,038 / 272,475 |

**代价。** A 比 B 少 39.9 秒，去缓存多 13,644。C 比 A 多 550.4 秒，去缓存少 58,112。仅集中返修一轮 A、B、C 去缓存分别为 93,766、95,182、53,170。A、B 同一工具包，观察相关请求分别为 45/95 和 39/97，占去缓存的 29.3%、26.8%。加上集中返修轮次，按请求去重为 46.7%、48.6%。本地计算与命令授权均拒绝，A、B 等待约 6.7 和 9.2 秒。B 首交、改版虽记录为 partial，已有实玩成品。没有把额外编排未触发的组间波动、C 的高缓存占比或更短的熟练路线换算成等质节省。

**首作实玩。** 三路均从头跑到六场结算，双指使用模拟触控，均验证到第一机关，导出的第一幕旧档均能交接。熟悉路线后的成功局内时长，A 约 197 秒、B 约 192 秒、C 约 140 秒，不含摸索和失败重试。不能证明满足新手 20–30 分钟，也不能用这几组数推出新手时长。初稿都有开门后能否赶到的问题，但影印本身基本可以原地录制。B 的 25 处影印均能原地录，A 的单门有实操，连门可分次站录由侧印位置推断。C 第一印已实测，其余根据位置和机制判断。买鞋后 A 九处、B 七处桥可靠直跳绕开。C 可沿固定板连续跳过。三路因此都收到一次关于终局配合和追光价值的集中反馈，未指定解法。

**接手与规则。** A/B 在真实桌面各有两份未存文件，提交前编辑器有手改而磁盘未改，提交后对应文件均已保存。C 的两处未存手改用 482 字节编辑器差异带入。首交旧档原样交给改版作品。A/B 源工程独立冷开再导出，C 源码包另行解压重建，均在不同实例断网试玩。

- [A 首交](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/秋/盲评.md)在制作中曾有第三场开局即死，交付前已消除。[改版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/秋/改版盲评.md)第三场开窗 360 帧，暂停约 3.69 秒仍余 294 帧。第四场旧档三奖可同领 5 票，新档分次领 2、2、1、0 票。已领后仍提示将入账，计数正确。改版独验约 267 秒。
- [B 首交](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/鹤/盲评.md)和[改版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/鹤/改版盲评.md)均能续玩。改版原件实打无装备六场，桌面另存版穿鞋通关。普通鞋也能从固定踏步跳过全部追光桥。第四场旧档按 7、9、10、10 票结算，重开仍 10 票。改版独验约 424 秒。
- [C 首交](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/冬/盲评.md)用高低台和三段桥。[改版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/冬/改版盲评.md)第三场 180 帧，暂停约 3.48 秒不扣时。模拟触控可过第三场。第四场早先达成后跌落，重试须再做。旧档顺次结算 4、6、7、7 票，重建新档同场拿 5 票。改版浏览器实操含并行约 517 秒，重叠后约 322 秒。

**集中返修效果。** 按各自主创的做法回测，末幕已无法靠初版捷径完成。

- [A 实测](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/秋/返修复验.md)原地录被挡，需录下接力走位，九座桥均实落亮板。第五、六场成功局约 46、77 秒。赶三拍重演明确提示此前已入账，新增 0 票。[终演版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/秋/fix/借影开场-离线终演版/index.html) · [可改原件](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/秋/fix/借影开场-源工程/)。
- [B 实测](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/鹤/返修复验.md)鞋也无法直接跳过。终局录三段轨迹分别约 4.19、7.23、8.25 秒，完成三次双闸接力并补到花钿，旧档余额从 10 到 12 到 15。第五、六场带鞋成功局约 38、63 秒，无装备约 35、62 秒。静录误入双闸间会被关住，须按重试。[追光修订版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/鹤/fix/借影开场-追光修订版/index.html) · [可改原件](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/鹤/fix/借影开场-源工程/)。
- [C 实测](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/冬/返修复验.md)原地站录能开门，真人穿鞋也回不去上层。改在上层起录、走下层踩印，真人沿上层踩光通关。穿鞋和零购买都能过第五、六场，穿鞋成功局约 27、61 秒。第三场相互矛盾的起跑信号已统一。[离线版](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/冬/fix/offline/index.html) · [原件 ZIP](file:///D:/Guoling-Acceptance/creation-full-1226/compare/formal01/checks/冬/fix/source-project.zip)。

### 游戏中观察和收尾的实测问题

- 两组分别在跨页和原件保存后查当前错误，冻结版拒绝了明确指定的新目标。现在[明确目标的日志读取](../../../tests/integration/htmlObservationPaging20261019.test.ts)能在已有授权内切到该版本，无需多发一次动作。隐式读取不另开页面。同一现场不同尺寸的证据仍标明未验。
- A 改版第 21 项中 17 处补丁只有第 13 项传入空范围，整组不提交。现有[输入诊断](../../../tests/unit/ordinaryInput.test.ts)将 1,005 字符的校验信息压到 89 字，指明该字段。第 30 项 [33,35) 与原文不符，指出准确范围。修正后的 17 项和 5 项均能匹配。禁止范围不符时猜测替换。
- B 首作、改版的会话均为 partial，成品可以玩。首作导出后分别改了源脚本和成品，缺少最新源版本的导出证明，保留缺口。改版中第 39 项导出旧路径失败，第 40 项换目录交付，第 54 项另存旧路径被拒，第 62 项确认新版干净。此前仍按没保存结算。[修正后](../../../tests/integration/g20ExecutionOutcomeR7.test.ts)按同一来源、导出、绑定和实际保存证据复算，未存项由 1 变 0，7 条警告仍在。实际拒绝不变，原文明确旧路径、额外副本和已变化的稿件仍须单列。

### 观察工具补齐同时操作

首作要求走位中起跳。冻结版一次持续手势只可按一键或用一指，分两步会先松再按。原组实玩结果原样保留。当前[桌面预览](../../../src/main/workbench/observation/previewGesture.ts)允许按需在后半程加按另一键或另一个触点，采集组合动作的画面，退出释放。无需改作品或读内部状态。

[独立复现](file:///D:/Guoling-Acceptance/creation-full-1226/compare/simultaneous/run.cjs)在冬首稿上通过真实 Electron 操作。[1280×800 键盘](file:///D:/Guoling-Acceptance/creation-full-1226/compare/simultaneous/keyboard.json)向右移动 441 毫秒后加按空格，[390×844 模拟触控](file:///D:/Guoling-Acceptance/creation-full-1226/compare/simultaneous/touch.json)滑动约 450 毫秒后第二指按跳。两次均见人物向右腾空、松开后无残留输入。没有文字断言时回执为 `dispatched_unverified`，实际效果另由中帧和独立事件记录确认。[聚焦测试](../../../tests/integration/continuousPreview.test.ts)还覆盖取消、第二键释放出错时第一键仍抬起。没有把新增操作的可用性折算成作者用量节省。
