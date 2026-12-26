# 历史归档 · 果铃二期 A、B 首件实测 · 2026-12-17
> 此文保留当时的证据和行号，原有任务和排期已结束。部分材料仅存原机。已退场的同目录文档见 Git 提交 `0e690dcb6`，现行任务见[当前入口](NEXT_EXECUTION.md)。
**一份 GLX 已能同时带走 Excel 原件、互动程序和主创自制工具。** 同一份春游稿经过桌面改表、保存、工具接续改编、再次冷开，并直接导出了给家长的网页。三项产品取舍已按方案第 8 节（`GLX_PHASE_2_PROPOSAL.md`）确认。以下仅说明已做和已验证的范围。

## 直接试用

- 用[本机开发版](../../output/next-creation-preview/启动果铃创作开发版.lnk)打开[最终 GLX](../../output/glx-phase2-20261217/交付/周五能一起出发吗-75-24.glx)。单击右侧表格选择，直接按住拖动，双击百分比进入 Excel。改 F1 后按回车，退出编辑，撤销一次比较表格与左侧结果。
- [家长互动网页](../../output/glx-phase2-20261217/交付/周五能一起出发吗-家长版.html)可以直接断网打开。开场乙班 24 人，试算 42/60，报名率 70%，离 75% 差 3 人。调到 27 人成行。恢复实报回到 23 人，刷新回到开场，便签清空。
- 新作可从「元素」里的 Excel 工作簿区新建、选文件或采用已打开稿件，也可拖到画布。属性面板可指定局部范围、取出 XLSX、关联互动程序，已有工作簿可再放置一个视图或分成独立副本。选区取值的表格、独立文件及只给助手看的附件保留原用途。
- 「导出 → 单文件 HTML」保留整个画布。「导出 → 导出设置 → 互动网页（单 HTML）」可单独选择已关联的独立程序，按浏览器宽度显示。使用子对象、行为或共享状态的程序继续使用整件交付。

## 同一件作品的过程和证据

| 环节 | 实际结果 |
|---|---|
| 主创与首稿 | 本次 Codex 主创读[旧报名原表](../../output/glx-phase1-20261216/comparison/runs/glx-change/报名.xlsx)和自制工具结果，编写[独立 HTML 源码](../../output/glx-phase2-20261217/author/index.html)。图形与交互为原创 SVG 和程序。通过[装配脚本](../../output/glx-phase2-20261217/assemble.ts)调用正式操作生成[70% 首稿](../../output/glx-phase2-20261217/周五能一起出发吗.glx)。原件只有一份，三个视图分别显示 A1:C3、E1:F1、H1:I4。另用[工具接口实测](../../output/glx-phase2-20261217/evidence/agent/gateway.json)验证可从工程路径插入、读取、复用工作簿和绑定程序。 |
| 桌面人工接手 | [Electron 操作记录](../../output/glx-phase2-20261217/evidence/final/desktop.json)覆盖整表拖动及撤销、双击 F1、C3、I1。F1 改为 65%，41/60 达到 39 人要求，页首、表与试算一起成行。[改后画面](../../output/glx-phase2-20261217/evidence/final/changed-65.png)。撤销回 70%。单改 C3 为 27，实报和开场同时变为 45/60，再撤销。 |
| 公式与取出 | 75% 稿复制到只有 GLX 的新工作区，在独立进程[重开](../../output/glx-phase2-20261217/evidence/final/reopened-75.png)。只把 I1 的比较由 `>=` 改成 `>`，人数要求从 45 变 46，撤销恢复。用本机 Excel 16 打开[取出的工作簿](../../output/glx-phase2-20261217/evidence/verified/extracted-75.xlsx)，在临时副本把 C3 改到 27，另存重开仍是成行、75%。[Excel 读回](../../output/glx-phase2-20261217/evidence/verified/excel-reopen.json)。 |
| 续改当前稿 | [真实桌面保存的 75% 稿](../../output/glx-phase2-20261217/evidence/verified/author-75.glx)交给新会话。通过正式 Session 写一处未保存的工程标题，再用 Gateway 读取原表与原 HTML，改开场 24 及暂缓邀请。保留标题、去年 70% 例句、小鸭达标反馈与原加减恢复。[修改记录](../../output/glx-phase2-20261217/交付/adaptation.json)。其中动态 CSS 变量收到一条静态分析提示，下游网页实际断网运行正常。 |
| 独立交付 | 在[另一个只含改编 GLX 的桌面进程](../../output/glx-phase2-20261217/evidence/parent/desktop.json)导出家长网页。包内仅有互动程序，未携带工作簿、脚本与右侧原表。核对[开场显示和包内容](../../output/glx-phase2-20261217/evidence/parent/opening.json)、[390 宽触控记录](../../output/glx-phase2-20261217/evidence/parent/reader-390.json)和[1366 宽鼠标记录](../../output/glx-phase2-20261217/evidence/parent/reader-1366.json)。离线测 26→27→26、恢复、便签和刷新。[手机宽度画面](../../output/glx-phase2-20261217/evidence/parent/opening-390.png)。 |
| 同稿工具复用 | [工程自带脚本](../../output/glx-phase2-20261217/tools/spring-trip.py)声明 openpyxl 3.1.5。已核实[首次安装和两个新进程复用](../../output/glx-phase2-20261217/tools/README.md)。另在只有[首稿](../../output/execution-checkpoints/1797442615754-fd8d349e/command.log)或[最终稿](../../output/execution-checkpoints/1797443197870-42826b50/command.log)的新工作区，经过真实文件打开、工具发现和计算服务，分别核对乙班临界人数 24 和 27。网页无需 Python。 |

[桌面与浏览器测试](../../tests/e2e/glxEmbeddedWorkbook.spec.ts)使用真实程序、鼠标、键盘和浏览器触摸模拟，保存对话框由测试指定输出位置。为检验 C3 变化额外跑的主线位于 `evidence/final`。家长稿沿用第一次成功保存的 `evidence/verified/author-75.glx`，当时导出后测试还误等了一个无警告时不会出现的预检弹窗。已修正测试，保留原始记录。

## 这次实际修正了什么

- 内嵌工作簿（`2541a96b6:src/core/course/embeddedWorkbook.ts`）按工程内资产身份保存原件，独立视图记录工作表和范围。Office 负责公式与有效稿。原件变更、所有放置处和程序读数经 DocumentSession 同次提交，状态样式不复制实报。异步计算期间新增引用会要求按新稿重算，不阻挡无关标题变化。取出原件前接收可提交的输入。
- 网页接口（`2541a96b6:src/shared/workbench/workbookRuntime.ts`）直接从当前工作簿的可见读数和试算序列生成。源稿保持普通 HTML，试算接口不再依赖专业图。拆分作者开场、实际报名和读者输入。工作表改名及插删行列按真实操作迁移可确定的引用。已有自由稿里写死的旧结论仍需按委托改编。
- 第一次桌面 65% 操作发现表格改变、完整网页沿用旧判定。原因是已有页面只比较 HTML 和模块，未把试算数据视为运行输入。现在运行时（`2541a96b6:src/player/components/runtime/ComponentRuntimeHost.ts`）在关联数据发生变化时重建对应程序，未修改内容的拖动不重启程序。程序重建可能重置其临时交互。
- 创作用 [compute.run](../../src/core/tools/WorkbenchServiceTools.ts) 接收 Python 源码或常规脚本，按当前授权读取原表、输入与工具。可以在工作区或 GLX 的 `tools/` 下保留工具，换会话使用。依赖声明和工具发现不触发执行。已声明的普通 wheel 按工作区和依赖在独立环境安装，原解释器不补装。停止安装未获确认时保持未知。安装隔离不等于操作系统进程隔离。
- 原生 Agent 可交回 PNG、JPEG、WebP 图片块、嵌入资源和工作区文件链接。已配置的直连图片工具可按需展开。已用本地现图验证接收、取消、GLX 换图及设计层采用，未执行新的第三方生图。

## 适用范围和下一步

1. 本次由 Codex 负责创作与编程，首次装配使用开发脚本，果铃内的模型调用顺序由测试驱动。真实工具执行、程序交付和人机交替已验证。仍未证明接入真实模型后能在无人指引下自主选用所有工具，也没有新的质量、时长或 token 对照。上期额度已用完，本次无新增付费请求。
2. 桌面端本次实测演示页。空间画布已接入并做定向检查，Flow 暂保留选区取值。首批网页试算支持单个有界整数输入，最多 101 档。每个程序本次连接一个工作簿试算区域，可读取另选的可见单元格。任意多变量、宏、外部引用、复杂跨表和逐像素还原尚未验证。真实报名原件没有隐藏名单，另有隐藏输入列诊断及[状态投影、并发和隐私测试](../../tests/integration/embeddedWorkbookDelivery.test.ts)。
3. [课堂整页版](../../output/glx-phase2-20261217/evidence/final/delivery-75.html)保留固定画布，开场为实报 23。手机上整页缩小，旧 Chromium 151 模拟触控点加号失败，系统 [Chrome 159](../../output/glx-phase2-20261217/evidence/final/reader-390.json) 通过。家长版是独立响应式网页，在旧版触控也通过。没有实体手机试验。
4. [开发版构建](../../output/execution-checkpoints/1797442947572-544270ea/result.json)、[主工程类型检查](../../output/execution-checkpoints/1797443038668-c20826a7/result.json)、[端到端用例类型检查](../../output/execution-checkpoints/1797443197870-af242d02/result.json)和[定向验证](../../output/execution-checkpoints/1797443038635-dbf0bf30/command.log)通过。旧 `slideWorkspaceV10` 的两个快捷栏定位用例在原版也失败，全局目标审计仍停在 G04 的旧证据变化。未以本次结果关闭旧目标。
5. 下一批可复用同一原件身份、放置和历史机制推进 Word、PPT、分层设计、多文件网页及跨对象联动。内置依赖获取先支持 Python wheel，其他技术栈保留已授权原生环境。未修改日常安装版，未提交或发布。
