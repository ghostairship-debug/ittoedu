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
