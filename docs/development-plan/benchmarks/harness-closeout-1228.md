# 果铃创作工作流收口与复现

2026-12-28 · 后续工作区 `D:/果铃工作台` · 分支 `main` · [五阶段方案](../HARNESS_BATCH3.md)

主线接收从 `ca1d59a0d` 开始的两批预编排工作流和补提修复 `03e1aeb91`。普通创作由主会话发现和选择工作流。作者节点按任务直接交稿或按需补读，软件按明确委托装配、保存、检查和交付。保留用户手改、已有工程和当前主线的动画与视频能力。

## 取舍和依据

| 来源 | 留在产品里的能力 | 判断依据与边界 |
|---|---|---|
| [第一批](harness-first-1228.md)和[第二批](harness-second-1228.md) | 单作者直出、定位附近供料、可超出定位补读、分件首创和修改、同版交付、拒绝覆盖后按允许范围另存 | 第一批两题的含修时间和折算 AU 有实际收益。第二批原始 token 优势不能换算成相同比例的 AU 或时间优势。无可靠定位时保留整稿，长稿结构索引未升为默认。 |
| [开放线](file:///D:/Guoling-Acceptance/open-7187-1228/交付说明.md)与[内部线](file:///D:/Guoling-Acceptance/internal-a3d6-1228/交付说明.md) | 预编排单页可把明确引用的 CSV、TXT 当前稿一起打进离线页。表格能按位置比较、取单格或换表保留选中格。色板可改具名的十六进制 CSS 变量。保留工作簿副本版本，说明固定值与公式联动差异 | 全文导入只适合允许整表或全文交付的内容。行列换序时没有按业务主键配对。手改保留和装配属于可单独复现的能力，未据此推断模型用量。 |
| [整合版复盘](file:///D:/Guoling-Acceptance/closeout-1228/integration/integration-1228.md)与旧树末尾修复 | 同一入口收到无效收尾后可沿原目标重导。只有当前交件与已有写入回执吻合才接续修订。原文局改沿用未受影响的引用。独立页和 GLX 离线装配识别自包含模块 | 补测先复现旧修订导致的重导失败，修复后通过。另测了部分读稿后由作者写盘、编辑器保存、用户再手改的分叉。保留被拒的诊断，不重放成功写入，不自动保存后来的人改。 |
| [触摸实测](file:///D:/Guoling-Acceptance/closeout-1228/touch/merged-final/actions.json)与[控件滚动复现](file:///D:/Guoling-Acceptance/internal-a3d6-1228/qa/select-native/README.md) | 触摸试用能看见按下、抬起和实际点击的不同目标，截图进入未发送草稿。输入后按原控件当前位置读回。普通连续操作仅回传末图，显式逐帧和时序请求继续生效。无叠层的整页 HTML 可展开，保留浏览状态 | Electron 手机仿真读到未保存修订，截图可回看和移除。离线 Chromium 验证翻页与切换宽度保留输入。未用实体手机，色板核到编辑命令。 |

不引回旧的多入口路由、通用工具整包和自主打磨。旧版通用探查工具与专用地理素材不进入默认供料。增量连接在既有样本中缩减传输字节却没带来端到端收益，额外 SQL 节点也缺乏同等质量下的收益证据。保留[原始取舍](file:///D:/Guoling-Acceptance/closeout-1228/integration/integration-1228-cases.md)供后续定位。

## 记录和基线在哪里

- [历史基线索引](file:///D:/Guoling-Acceptance/harness-baselines-1228/README.md)列出单页 H、多件工程 word、第一批 D、第二批 B、F、G 及修订版。旧工程版已带原依赖独立迁出，旧路径只做兼容。部分冻结版仍共享主仓库只读依赖，升级主仓库依赖时核对这些构建。已退役的单项变体可按记录重建。
- [本机归档](file:///D:/Guoling-Acceptance/closeout-1228/)按 open、internal、integration、harness 分开保存提交号、未提交检查点、运行记录和历史复盘。对应 Git 恢复引用为 `refs/archive/20261228/worktrees/<名称>`。历史记录中已撤销的工作树路径仅标记来源，复跑使用索引里的当前入口。
- [第一批账本](file:///D:/Guoling-Acceptance/harness-first-1228/metrics/)、[第二批分段账](file:///D:/Guoling-Acceptance/harness-second-1228/metrics/stages.md)、[试用样件](file:///D:/Guoling-Acceptance/internal-a3d6-1228/试用作品/打开作品.html)和手改、返修、交付版本等复现证据留在验收目录。样件可能直达封存原件，修改前复制对应目录。清理范围包括重复交付包、构建、临时工作区副本、过程稿与非关键截图，保留计量记录。

## 本次验收到哪里

主线 `5b3969d9a` 已快进合入并推送。四棵工作树[撤除](file:///D:/Guoling-Acceptance/closeout-1228/retired-trees.jsonl)后，从主线[构建桌面端](file:///D:/Guoling-Acceptance/closeout-1228/main-desktop.log)并[实测未保存稿与触摸试用](file:///D:/Guoling-Acceptance/closeout-1228/touch/main/actions.json)。试用样件入口 45 个本地链接均可打开。三套驱动的离线计划分别载入 [H](file:///D:/Guoling-Acceptance/closeout-1228/harness-first-1228-dry.json)、[word](file:///D:/Guoling-Acceptance/closeout-1228/harness-second-1228-dry.json) 和 [DAG 对照基线](file:///D:/Guoling-Acceptance/closeout-1228/harness-dag-1228-dry.json)。这只验证了构建选择与依赖路径。

清理清单包括 [9 份旧分发件](file:///D:/Guoling-Acceptance/closeout-1228/retired-distributions.jsonl)、[43 个旧构建目录](file:///D:/Guoling-Acceptance/harness-baselines-1228/retired.jsonl)以及[第一轮 5,596 件](file:///D:/Guoling-Acceptance/closeout-1228/pruned-trials.json)和[第二轮 2,796 件](file:///D:/Guoling-Acceptance/closeout-1228/prune-remaining.json)试验文件。保留原始计量、输入和对照所需的封存样件。

两套 TypeScript 检查通过。[核心回归](file:///D:/Guoling-Acceptance/closeout-1228/harness-final.log)覆盖 8 组 77 项，另有[读稿与操作](file:///D:/Guoling-Acceptance/closeout-1228/extra-regressions.log)、[离线阅读](file:///D:/Guoling-Acceptance/closeout-1228/reader-offline.log)、[色板和表格](file:///D:/Guoling-Acceptance/closeout-1228/palette-csv.log)及 Office、触摸专项。各组有交叉，不累计为独立题数。

本轮没有新增付费模型实测，旧报告描述各自冻结版。合入后的质量、含修时间和折算 AU 仍需同档对照。下一步等用户启动[第一阶段](../HARNESS_BATCH3.md#stage-1)，先复盘连续短改的入口、供料、收尾和跨轮缓存。每阶段汇报结果、分析和下一阶段思路后停止，等确认再继续。
