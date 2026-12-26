# 第五批果铃与原生 Codex 同题对照

2026-12-26 · [本机试用构建](file:///D:/果铃工作台/output/interactive-1226-batch5/启动果铃工作台.cmd) · [判据](file:///D:/Guoling-Acceptance/batch5-1226/compare/cases/判据.md) · [运行口径](file:///D:/Guoling-Acceptance/batch5-1226/compare/metrics/运行口径.md) · [分项计量](file:///D:/Guoling-Acceptance/batch5-1226/compare/metrics/measured.json)

**续改这一题达到同等质量，果铃作者交付用时少 33.3%，估算积分少 35.6%。两道首创的磁盘成品均落后于原生 Codex。** 多文件题遇到响应中断，补充单页题在时限内没有把交互保存到文件，事后单独取出的未存原文通过双端实操。只把续改纳入等质比较。当前证据支持保留按需传稿、手改保护和原生导出，尚不能证明普遍提速、降本或首创质量追平。

| 委托 | 果铃 | 原生 Codex | 能回答的问题 |
|---|---|---|---|
| 灯船夜航 · 同稿续改 | 通过，84.93 秒，6.139 积分 | 通过，127.30 秒，9.525 积分 | 该题可比速度和成本 |
| 拾味冰铺 · 多文件首创 | 响应中断，缺入口和独立页 | 通过，633.36 秒，35.189 积分 | 只有原生交齐 |
| 萤火晚安 · 单页首创 | 截止时磁盘缺交互 | 截止时磁盘可玩 | 均触及时间上限，只比现有文件 |

优先查长响应中断和同一委托中已改未存的交付时机。作者明确要交付的文件要能尽早形成可带走的版本，普通预览、用户未保存手改和停止仍应保留原语义。不能把超时当作替用户保存的授权。随后看启动、材料引入和实际输入增量，避免用扩大上下文、强制分工或私有创作库换取局部指标。

## 如何读这次比较

同题同时放行，多文件首创相差 13 毫秒，续改相差 9 毫秒，补充单页首创在同一毫秒提交。双方每题各一份委托，使用原订阅 GPT-6.3 Astra High 默认服务档。果铃为普通聊天、工作区写入与原生观察，验收程序拒绝额外本机执行审批。原生组为官方 Codex CLI 0.180.0 新线程，使用工作区写入和离线 Playwright。两边沿用各自工具和沙箱。结果比较这两种使用方式，不能单独归因于某次代码改动。

[首创](file:///D:/Guoling-Acceptance/batch5-1226/compare/cases/first/prompt.txt)各限 720 秒。[续改](file:///D:/Guoling-Acceptance/batch5-1226/compare/cases/second/prompt.txt)各限 240 秒，独立底稿，两种编辑器提供同一份未存全文，磁盘保留旧稿。多文件首创中断后，追加全新[单页题](file:///D:/Guoling-Acceptance/batch5-1226/compare/cases/short/prompt.txt)，[另定判据](file:///D:/Guoling-Acceptance/batch5-1226/compare/cases/short/判据.md)，各限 480 秒，单独列报。按题随机分成 p 和 q，独验先看实际动作、画面与可维护性。多文件题的原件和移到空目录的单页分别在桌面鼠标及 390 × 844 竖屏触控仿真下离线操作。单页题只交一个文件，同样隔离实操。手机实机和真人手感未测。

- 作者用时从提交到停止生成，包含工具、观察和作者自行修订。写出文件仅是可见的时间点，首次可玩的精确时刻未连续探测。合格判断以终稿独验为准。
- 含验收的工作时间为作者、冷开、独立实操及改数据复核的区间并集。另列启动、配置与模拟手改。实际墙钟含等待另一组、匿名交接和排队。事后人工评图与研发不计。各题分别计时。
- 计入全部已知消耗。果铃按请求回执，原生按去重后的累计用量增量。按 [Codex 标准档公开积分费率](https://developers.openai.com/codex/pricing/#token-rates)，每百万未缓存输入、缓存输入和输出分别折 200、10 和 1,000 积分。推理已含在输出中。未取得逐题订阅账单，以下均为统一估算。

## 同稿续改《灯船夜航》

**两组同等达标，无需返修。** 四种打开方式各实操 27 次。两边都保住了未存展签、字色和字重。柳桥旧解 6 盏被拒，7 盏缺鱼灯时保留月灯与莲灯并给出明确提醒，能原地调整。连撤、换站清空、中途重开和三句寄语正确。在各自原件副本仅将站点数据 7 改为 8，实操均拒绝原 7 盏并接受 8 盏。两份画面的区别主要是夜场标签圆角和提示措辞。

| 指标 | 果铃 p | 原生 Codex q |
|---|---:|---:|
| 入口首次落盘 / 独立页首次落盘（秒） | 46.47 / 50.35 | 36.75 / 78.40 |
| 作者用时（秒） | 84.93 | 127.30 |
| 冷开 / 主要实操 / 改数据复核（秒） | 22.49 / 4.90 / 0.75 | 16.24 / 4.73 / 0.81 |
| 含验收的工作时间（秒） | 113.07 | 149.07 |
| 准备（含载入和模拟手改，秒） | 26.52 | 4.83 |
| 计入准备的工作时间（秒） | 139.59 | 153.90 |
| 提交至最后独验的实际墙钟（秒） | 176.14 | 176.20 |
| 未缓存输入 / 缓存输入 / 输出 | 15,771 / 67,637 / 2,308 | 16,922 / 285,192 / 3,289 |
| 总 token | 85,716 | 305,403 |
| 估算积分 | 6.139 | 9.525 |

作者用时少 33.3%，含验收的工作时间少 24.2%，加上准备后少 9.3%。果铃准备中约 18.4 秒是启动和配置，8.0 秒是开稿与手改。原生分别约 4.3 秒和 0.55 秒。果铃先交稿，等待和交接间隔共 63.1 秒，原生为 27.1 秒，所以两组最后验完的时刻接近。

[果铃原件](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/second/p/index.html) · [独立页](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/second/p/夜航.html) · [竖屏](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/p/single-portrait-missingfish.png) · [实操](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/p/report.json) · [改表](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/p/source-edit/result.json)

[原生原件](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/second/q/index.html) · [独立页](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/second/q/夜航.html) · [竖屏](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/q/single-portrait-missingfish.png) · [实操](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/q/report.json) · [改表](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/second/q/source-edit/result.json)

### 缓存与成本

总 token 少 71.9%，折算积分少 35.6%。节省的 219,687 个 token 中，217,555 个是缓存输入。相同数量的未缓存输入按标准费率是缓存的 20 倍，输出是 100 倍。按三类分开算，果铃消耗 3.154、0.676、2.308 积分，原生消耗 3.384、2.852、3.289 积分。只要少写 1,000 个输出 token，就与少传 10 万个已缓存输入 token 的节费相当。不能据此删减必要创作或观察。

[果铃 8 次完整响应](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/second/astra/A/initial/requests.jsonl)的输入缓存占比为 81.1%，[原生 16 次去重用量更新](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/second/astra/C/r1/external-events.jsonl)为 94.4%。首轮为 0 / 5,605 与 6,912 / 10,537。之后每次的缓存输入都恰好比上次输入少 3。按相邻记录比较，前文总量分别为 67,658 和 278,325，差额只有 21 和 45。这个近似指标支持两边在本题都良好复用了前文，无法从计数确定服务端逐段命中位置。原生首轮已有较多缓存，后续累计重读前文也更多。果铃下一步更值得看首轮可共享部分和每次新增的工具回执。

## 多文件首创《拾味冰铺》

**只有原生 Codex 达标。** 果铃的结果缺入口、样式和独立页，无法按同等质量算速度比、节费率或把本题放入达标平均值。失败所耗时间和用量保留在这里。

| 指标 | 果铃 q | 原生 Codex p |
|---|---:|---:|
| 终态 | 部分完成，无法运行 | 通过冷开与实操 |
| 作者用时（秒） | 606.99 | 633.36 |
| 未缓存输入 / 缓存输入 / 输出 | 已知 14,467 / 26,492 / 12,074 | 38,048 / 680,555 / 20,774 |
| 估算积分 | 至少 15.232 | 35.189 |

果铃首轮已收到两份完整材料，仍用了 15.2 秒列目录。随后自选串行写入，未用并行。第一次写配方耗时 106.6 秒，输出 2,203，其中推理 2,046。到第 402 秒完成配方、场景、甜品和交互四份脚本。预先提供功能没有消除这次探查，也没有让模型自动并行。[请求记录](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/first/astra/A/initial/requests.jsonl)和[写入时点](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/first/sync/observed.jsonl)可复核。

[第 6 次实发](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/first/astra/A/initial/runs.json)收到 HTTP 200，最后一次读到正文后 30.45 秒报 `chatgpt-transport / unknown`。从提交到首次失败为 500.60 秒。执行器随后等待与尝试 106.38 秒，[隔离脚本](file:///D:/Guoling-Acceptance/batch5-1226/compare/driver/desktop/bench.cjs)拦下 5 次重试，均未再次发出。这段等待计入本轮实测，不能推断无拦截时的重试结果。缺件核对另用 0.69 秒，提交至独验确认失败实际 656.04 秒。末次用量未知，不重发、不接续。现有回执无法确定中断根因，不能归因为额度、缓存或本地超时。

原生首次写出独立页约 492.8 秒，此后继续观察和修订，约 595.9 秒再次写出。作者交付、冷开与实操合计 663.54 秒，含准备 668.10 秒，提交至最后独验墙钟 667.59 秒。四种打开方式均能辨认各层食材，提交错序保留原碗，连撤、更换订单、两句签语和重开均正确。配方数据可单独修改。竖屏保留订单、三盘食材、成品与反馈。

[果铃缺项](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/first/q/report.json) · [原生实操](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/first/p/report.json) · [桌面](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/first/p/source-desk-served.png) · [竖屏](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/first/p/single-portrait-wrong.png) · [原生独立网页](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/first/p/拾味.html)

## 补充单页首创《萤火晚安》

**两边都到达本次设定的 480 秒上限。** 这项补充对照衡量限时落盘结果。无法判断两边自然完成要多久、最终成本多少，或果铃继续运行是否会主动保存。没有追加模型请求补齐。

| 指标 | 果铃 p | 原生 Codex q |
|---|---:|---:|
| 首次写文件（秒） | 341.61 | 170.48 |
| 提交至停止（秒） | 480.42 | 480.10 |
| 已知未缓存输入 / 缓存输入 / 输出 | 14,282 / 18,337 / 15,093 | 29,673 / 187,600 / 13,591 |
| 估算积分下界 | 18.133 | 21.402 |

果铃先展开工具，随后单次写入约 333 秒，输出 10,257 个 token，其中推理 2,240 个。保存的 HTML 留有脚本占位。约第 460 秒返回的局改另用 4,742 个输出 token，之后查看预览。[写入记录](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/short/astra/A/initial/runs.json)中首次写入已保存、局改未保存。[终态](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/short/astra/A/initial/result.json)为修订 1 且仍有未存修改。独立页只有玻璃罐、0/3 及放飞按钮，没有能点的萤火虫。这里暴露了当前稿与可交付文件的差异。

**单独复核果铃未存稿。** 从原隔离环境的编辑日志读取停止时修订 1，未修改对照原件，也未补写代码。[版本记录](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/diagnostic/short/receipt.json)确认已存修订 0 为 19,165 字节，当前稿为 30,738 字节。取出的[未存原文](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/diagnostic/short/draft/index.html)可离线独立运行。[竖屏画面](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/d/inspect-portrait-open.png)能看清月夜、湖岸与三只发光的虫。[另验](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/d/report.json)中桌面、竖屏各 9 次输入都通过，重复点击不多计，收齐、放飞、重玩正确。由此能定位实际差距在保存时机。不能把事后取出的版本当作截止前已交付的文件。

原生分段写入同一文件。桌面和竖屏都能看到月夜、湖面、植被、透明玻璃罐和三只发光的萤火虫，离线实操通过，重复点、收齐、放飞及重玩均正确。正式对照只验两边停止时的磁盘文件。含冷开、有效定位及实操的工作时间为 509.44 / 522.82 秒，提交至最后独验墙钟为 573.22 / 581.55 秒。首次定位的选择器语法错误已修正，两边同样按实际点击和截图评判，见[实操记录](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/验收.md)。这些时长只代表限时试验。

[果铃磁盘画面](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/p/inspect-portrait-open.png) · [果铃实操](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/p/report.json) · [原生磁盘画面](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/q/inspect-portrait-open.png) · [原生实操](file:///D:/Guoling-Acceptance/batch5-1226/compare/qa/short/q/report.json) · [原生独立网页](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/blind/short/q/index.html)

## 工程证据与适用范围

采用 [开发方法论](../../../DEVELOPMENT.md#ai-native-最高原则)约定的分工。没有增加私有动画、游戏、交互框架或题材路由。标准代码、表现、接口、分工和是否继续修改由作者自己决定。可选编排按文件选取真实原件，软件复用共同材料、等待必要依赖并核对实际使用的版本。材料齐全时按权限提前提供导出工具。导出回执报告静态依赖处理和可能的动态风险，运行结果另验。

- [《借光》原稿测量](file:///D:/Guoling-Acceptance/batch5-1226/context/actual-measure.json)中，首轮材料从 60,480 降到 32,417 字节，减少 46.4%。大脚本可按位置补读，选区与未存手改优先交原文。该数值不代表请求 token 或节费比例。
- [按需读稿](file:///D:/Guoling-Acceptance/batch5-1226/context/context.log)新增 3 项通过。[并行与手改](file:///D:/Guoling-Acceptance/batch5-1226/parallel/creation-source.log)27 项通过，单独选用的固定稿再次修改后不再误报完成。[真实导出](file:///D:/Guoling-Acceptance/batch5-1226/export/gateway-final.log)通过。受控并发峰值为 3，实际作者是否使用另计。
- 入口与回执 16 项通过。集成复核首轮 24 项通过，能力清单有 1 处说明措辞不一致。统一说明并重新生成后，原失败项和相关菜单检查均通过。三套 TypeScript、能力清单核验、桌面与渲染构建通过。保留此前构建和试件，未发布。
