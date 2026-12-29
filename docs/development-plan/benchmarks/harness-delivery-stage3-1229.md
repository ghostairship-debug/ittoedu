# 多文件交付第三阶段 · 分步导出保留原稿保存回执

2026-12-29，基于 main `dff414056`。**只修复分步交付的保存信息遗漏。** 同一轮先保存原件，再单独导出，主会话处理冲突和最终答复时都能看到匹配本次交付版本的保存事实。直接导出成功时，工作台的文件交付消息也会同时列出保存和导出结果。未改第一阶段导出策略，未采用[第二阶段](harness-delivery-stage2-1229.md)供料候选。

## 原因和修复范围

第二阶段货单记录中，第一笔 `write` 已把 04 茶罐改送木工房并写入 `orders.js`。下一笔 `write` 单独请求导出，外来旧页受保护。原有回执只从发起导出的请求中找保存记录，冲突后的主会话又只看该回执及后续结果，所以漏掉上一笔保存。无冲突时直接显示的文件交付消息也有相同遗漏。

- [保存事实](../../../src/main/workbench/execution/revisionDelivery.ts#L137)只取本轮已实际落盘、与导出入口或关联件版本相符的记录。复用交付时已经选定的版本和原有工具回执。未改过的依赖、无关输出或仅打开的文档不会因此被列为已保存。
- [单独导出](../../../src/main/workbench/execution/ExecutionEngine.ts#L7775)时随本批保留这些路径。[工作流回执](../../../src/main/workbench/execution/ExecutionEngine.ts#L8472)用相对路径补一行。[正常交付消息](../../../src/main/workbench/execution/ExecutionEngine.ts#L7049)只在展示时合并。没有重发源码、重复计数、复制历史工具消息、追加模型判断或增加磁盘读写。
- 保留原授权、旧页保护、另存决策、版本校验和终态判定。已保存只表示写入有据，不等于所有要求已实测，也不代表旧目标被覆盖。

## 货单复核

以[上轮底稿](file:///D:/Guoling-Acceptance/harness-delivery-stage2/O/cases/parcel/inputs/)的隔离副本，复用该轮已记录的三个工具选择。使用真实本地文件服务和离线导出，模型响应和预览状态由测试提供。没有向模型服务重发请求，也未改原验收件。

| 项目 | 实际结果 |
| --- | --- |
| 原稿 | `orders.js` 已写入，04 茶罐改送木工房 |
| 根目录 `show.html` | 拒绝覆盖，仍是旧货单 |
| `交付副本/show.html` | 写入成功，内含新货单和「石桥巡回站」 |
| 决策与末答收到的工作流回执 | 两处均只较原记录增加一行「已保存 orders.js」，含换行各 14 字符 |
| 调用与权限 | 同样四次请求位置，决策只有 `exportCopy`，末答没有工具；副本写成另有真实写出回执 |

[实际前后回执与落盘结果](file:///D:/Guoling-Acceptance/harness-delivery-stage3/parcel.json) · [复核脚本](file:///D:/Guoling-Acceptance/harness-delivery-stage3/parcel-receipt.test.ts) · [执行记录](file:///D:/Guoling-Acceptance/harness-delivery-stage3/parcel.log)

## 针对性回归

[改前复现](file:///D:/Guoling-Acceptance/harness-delivery-stage3/before.txt)确认允许另存、禁止另存和正常导出均缺先前的保存信息。同批修改加导出原本有保存记录，初次测试对序列化路径转义的断言已校正。

[多文件交付集成测试](../../../tests/integration/productionProject.test.ts#L154) [10 项通过](file:///D:/Guoling-Acceptance/harness-delivery-stage3/focused.log)。将补回的路径缩短为相对路径后，[4 个涉及路径通过](file:///D:/Guoling-Acceptance/harness-delivery-stage3/receipts.log)。其中单独写入的 `notes.txt` 确认存在，但未混入网页原稿回执。仓库使用 TypeScript 7，改由 CLI 检查四个变更文件及其依赖，修正测试读取消息时的字符串类型判断后，[类型检查通过](file:///D:/Guoling-Acceptance/harness-delivery-stage3/status-checked.json)，[相关三个冲突用例通过](file:///D:/Guoling-Acceptance/harness-delivery-stage3/decision.log)。各次复核的用例有重叠。

**边界与停止条件。** 本轮验证了交给模型的事实和本地交付结果，未重新生成自然语言答复，无法据此宣称末答准确率、时延或用量改善。原货单分步另存仍为 `completed`，根目录旧页仍未更新。若后续单独评估终态表达，可先对照同批和分步导出的已有记录。未启动后续开发，等待用户确认。
