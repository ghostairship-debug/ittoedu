---
name: office-content
description: 新建或局部修改 Word、Excel、PowerPoint 原格式文件；适用于 DOCX 报告与表格、XLSX 数据与公式、PPTX 幻灯片文字，不用于课件导入或软件代码开发。
---

# 用内容交付 Office 文件

使用当前任务的材料与目标格式，先确定正文、数据或幻灯片内容。能力不明确时按需读共享指南的[发现与可用性](../workbench-usage/references/discovery.md)，内置用 `skills.read {skill:"workbench-usage",path:"references/discovery.md"}`；安装版用目录返回的完整名称。使用本轮实际提供的 Office 内容入口，软件负责 OOXML 组装、版本绑定、资源保留和原格式保存，不编写压缩包、关系表或修订编号。

新建使用 `office.create`：内容表达段落/表格、工作表数据/公式或幻灯片标题/正文/讲稿。文件名明确时沿用；未指定目录时使用会话所属位置。当前 PPTX 创建提供标题和正文布局，需要更复杂的视觉作品时使用当前可用的对应创作能力，不宣称已实现完整演示文稿排版。

想借用实物的版式或计算关系时，可从随附的[创作参考库]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/README.md)选一份可编辑原件。用 `file.copy` 复制到工作区已有目录。单个原件可同时用 `name` 给副本命名，再按回执路径编辑。

修改使用 `office.inspect` 读取真实文件，再由 `office.edit` 提交此次所改内容。唯一文案可直接替换；重复文案使用读取结果中的段落、表格单元格、工作表地址或幻灯片对象位置。宿主沿用本任务读取的版本，模型不抄写版本号；不重新创建文件来覆盖用户已有版式和媒体。

- **Word**　先想清楚读者在哪一页做什么。需要分发的任务单与答案分开，手写处按真实书写空间留白。按场景用 `tableColumnWidths` 排列，用 `tableCellStyle` 的 `height`（毫米）、`heightRule`（`atLeast` 或 `exact`）、`verticalAlign` 与单边 `border` 做票据、裁切线或手写格。固定高度前核对内容放得下。插图用 `insertImage` 指定前段和已授权图片 `source`。
- **Excel**　先放原数，标明单位和分母。让使用者一眼认出可改的输入、联动的推算、可追溯的实绩。输入数值用数字，公式用对象。新建一行可写 `[120,30,{"formula":"B2/A2"}]`，修改同一格用 `{"sheet":"核算","cell":"C2","value":{"formula":"B2/A2"}}`。两种入口里 `"=B2/A2"` 都是普通文字。按真实行列复核操作数，避开表头和说明。用 `columnWidths` 留足文字宽度，新建后按需用 `office.edit` 批量设置 `rangeStyle`，如输入用浅色底，比例用 `numberFormat:"0.00%"`，合计与注释拉开层级。查找和批量处理可用 `find`、`replaceText`、`crossSummary`。
  - 给长标题和说明安排版面。一个单元格装不下时，可用 `rangeStyle.style.wrapText:true` 并留足列宽。固定行高的普通格可用 `rowHeight` 的 `height:"auto"` 恢复自动行高。跨列合并时显式留足高度，旁边的空字符串也可能挡住文字。
  - 让输入的取值范围与结果一起生效。可数的份数用 `dataValidation` 的 `rule:{kind:"number",whole:true,minimum:下限,maximum:上限,allowBlank:false}`。当超额或非整数会产生无意义的结果时，公式也应给出具体纠正提示，避免负余量参与推算。
  - 改题时，从新数据独立推一次方向和单位。数量变化用原单位，两率相减用百分点。沿着读者会看到的提问、示例、图例、结论扫一遍，尤其留意公式不会更新的文字。让有意设疑的选项保有可答性，定稿与新结果一致。
  - 看 `inspection.diagnostics` 和结果格。遇到 `formula-cache-errors` 顺着依赖找第一处错误，检查引用格的实际值和类型，原位修正后重读。已保存的表用 `office.edit` 接着做。试算表可用一道能独立算出答案的输入对照期望，检查关键结果会随输入改变，交付时保留约定初值。对未支持的公式如实说明计算范围，不手填缓存。
- **PowerPoint**　把屏上证据和讲者解释分开。讲者需要等观众作答时，下一步再显示答案。需要复杂版式和图表时，可在支持的工作台中制作可编辑的分页讲演并导出 PPTX，再用原格式能力处理讲稿和细节。修改现有演示稿时沿用已读取的对象，保留未涉及的页面与素材。按 `slide` 和 `shapeId` 定位，原位换图用 `replaceImage` 和授权图片 `source`。图表与动画给出要调整的内容，软件沿用已观察的部件及版本。

依据保存回执交付原格式文件；部分完成或写入结果未知时沿用真实状态，不重复创建或盲目重放。已有文件的局部精修可同时使用 `edit-content` 的保留现状原则，无需加载课件创作或导入方法。
