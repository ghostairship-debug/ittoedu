# 多文件交付第一阶段 · 原位更新与独立副本

2026-12-29，基于 main `5d0d9bf80`。完成[方案](file:///D:/Guoling-Acceptance/harness-next-review-1229.md)第一项。只处理多文件交付与实际文件入口，供料未改，未替换体验包。汇报后等待用户确认。

**货站原稿与可带走的新版首次交付即同步，根目录旧页保留。** 真实普通发送 1 轮，3 次模型请求、16.524 秒、37,462 AU，全部有用量。实点结果入口，打开了 `交付副本/show.html`。原目标没有被覆盖，所以原路径更新仍为部分完成（`partial`）。原稿与独立页通过内容、手改和玩法验收，不将另存算作原位成功。

[实际分件原稿](file:///D:/Guoling-Acceptance/harness-delivery-stage1/runs/parcel/A/sol/A/order/artifact/index.html) · [新版独立页](file:///D:/Guoling-Acceptance/harness-delivery-stage1/runs/parcel/A/sol/A/order/artifact/交付副本/show.html) · [结果截图](file:///D:/Guoling-Acceptance/harness-delivery-stage1/runs/parcel/A/sol/A/order/delivery-ui/result.png) · [点击后](file:///D:/Guoling-Acceptance/harness-delivery-stage1/runs/parcel/A/sol/A/order/delivery-ui/opened.png) · [逐轮账本](file:///D:/Guoling-Acceptance/harness-delivery-stage1/metrics/README.md)

## 改动和边界

- 普通发送中，主会话在同次写入时请求导出，或先改稿再单独导出，都复用委托作者已有的目标冲突处理。在交稿结束信号前识别导出服务明确返回的同名冲突，带上当时的文档版本和实际目标。原文件受保护时，主会话只需结合用户要求选择已有的无参数 `exportCopy` 或说明目标未更新。另存后只回报结果，没有再改原稿、抄写离线页或连续生成副本。未改变原有授权和正常导出条件，未知结果不触发另存。用户另行指定直接编辑独立页的能力不变。
- 直改拆开发送工具调用时，修改磁盘脚本未必立即改变已打开的 HTML 修订。该入口现在复用已有的关联件版本核对和资源刷新，沿已确认写入链取得导出依据，未放宽写盘校验。
- 收起执行记录时，已有文件入口也会展示同版写出的离线页，使用相对路径区分同名文件。原目标被拒时明确说明未更新。点击按本轮操作编号回查实际导出回执并打开文件，不从模型回答或静态文件名猜路径。未写出、只有生成结果或版本不匹配的导出不提供新版按钮。
- 主要变动在 [ExecutionEngine](../../../src/main/workbench/execution/ExecutionEngine.ts)、[执行结果](../../../src/main/workbench/execution/executionOutcome.ts)、[时间线](../../../src/renderer/workbench/ExecutionTimeline.tsx)与[文件打开回调](../../../src/renderer/workbench/ExecutionAssistant.tsx)。没有增加常驻工具、模型路由、导出登记表或必经预览。

## 同题实发

沿用[第五阶段](harness-revised-stage5-1229.md)的原货站底稿、[委托原文](file:///D:/Guoling-Acceptance/harness-delivery-stage1/cases/parcel/order.txt)、入口和 Sol High 默认档。隔离工作区新会话，保持原稿铜牌“石桥巡回站”和深绿字色，04 茶罐改送木工房，保留原始发货单及便条。根目录带有手改之前的外来旧页，实验未迁移该旧页的导出历史。这与同源且未被改动的旧页不同。

| 同题 | 模型请求 | 用户补充反馈 | 点击至交回秒 | AU | 独立页结果 |
| --- | ---: | ---: | ---: | ---: | --- |
| 第五阶段主线首交 | 6 | 0 | 39.565 | 52,823.65 | 直接编辑旧页，漏字色 |
| 第五阶段主线含修 | 8 | 1 | 46.004 | 89,929.80 | 补色后根目录旧页内容同步 |
| 本次首交 | 3 | 0 | 16.524 | 37,462.00 | 从原稿导出副本，三项均同步，旧页未改 |

按能带走正确新版计，较历史含修少等 29.480 秒（64.08%），少 52,467.80 AU（58.34%）。时间从工作台点击发送至执行终态，不含打开应用、人工发现问题、点击文件与独立验收。两组最终文件位置不同，仅一个样本。模型也自行选择了更少的读写，不能将全部差额归因于代码变化。

本次首发即提交一处局改和导出，入模 33,864 token，前次是 33,740。7.000 秒取得原稿保存回执，7.225 秒确认旧目标被保护，11.998 秒取得副本写出回执，之后 4.526 秒交回。三发依次为直接交稿、决定另存、说明结果，各用 35,029 / 1,138 / 1,295 AU。首发占 93.51%，输入成本仍在。最终回复明确指出应带走哪个文件，并说明尚未断网实测。以下离线验收由独立脚本在终态后完成。

## 验证与失败处置

- [实点回执](file:///D:/Guoling-Acceptance/harness-delivery-stage1/runs/parcel/A/sol/A/order/delivery-ui/check.json)记录了原稿和副本两个文件入口。可信点击命中“打开离线页：交付副本/show.html”，实际打开路径、选中标签和干净文档绑定一致。根目录 `show.html` 仍是旧货单，原文件与两份来料未改。
- [分件桌面鼠标](file:///D:/Guoling-Acceptance/harness-delivery-stage1/review-parcel/order/d1/index-mouse-events.json)为 1366×768，[独立页触摸仿真](file:///D:/Guoling-Acceptance/harness-delivery-stage1/review-parcel/order/d1/show-touch-events.json)为 390×844。将新版独立页单拷到空目录，阻断网络。两个入口均显示石桥巡回站、字色 rgb(23, 79, 70)、04 木工房，实际拨岔、双送、退拍、重做、5/5 通关和重来通过，无联网或运行错误。未测实体手机。[核对结果](file:///D:/Guoling-Acceptance/harness-delivery-stage1/review-parcel/outcome.json) · [独立页首屏](file:///D:/Guoling-Acceptance/harness-delivery-stage1/review-parcel/order/d1/show-touch-start.png)
- [固定响应的交付测试](../../../tests/integration/productionProject.test.ts)首轮暴露两个问题。拆分提交时，副本写出前检测到旧关联资源，已按上文修复。禁止另存的测试误把内部 remainingGoal 当成用户可见答复，改为核对实际答复、partial 状态和副本未创建。修复后，直改、委托、允许和禁止另存以及同源冷开等[交付用例](../../../tests/integration/reuseDestination.test.ts)选跑 13 项通过。界面选跑 5 项通过。隔离 renderer、electron 构建和主项目 TypeScript 检查通过。仅一次真实发送，未用模型重跑测试失败。
- 本次只验证客户端对真实交付冲突的处理。禁止另存时主会话按已有委托判断允许范围，未增加按用户措辞分流的宿主规则。原稿和独立页各有手改时不自动合并。

## 下一步

建议另行确认后再做关联源码供料对照。先看真实委托“只送中转”时能否减少重复输入，只有初交质量、含修总量有收益才用货单检查直改。沿用本轮稳定的交付逻辑。未启动此项，未改供料或打包发行。
