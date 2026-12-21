---
name: office-content
description: 新建、看稿和局部修改可编辑的 Word、Excel、PowerPoint 原格式文件，含 DOCX 文稿与印件、XLSX 公式试算、PPTX 图表与讲稿。不用于课件导入或软件代码开发。
---

# 交付可继续改的 Office 文件

先想读者拿到成品要做的第一件事，把入口和依据放在眼前。用原材料推一次答案，再找能推翻它的反例。保留要求的原数、原句和单位，分清实录、推算、例外和未知。别替委托人新增收费、权限、承诺或办理条件。

- 新建用 `office.create {name,content,preview:true}`，沿用指定文件名。要借用[可编辑母稿]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/README.md)可用 `file.copy` 复制到已有目录，单件用 `name` 命名，再改副本。
- 接手已有文稿用 `office.inspect {path,preview:true}`。按回执定位，用 `office.edit {path,content:{format,edits:[…]},preview:{pages:[2]}}` 局改并回看受影响处。软件负责组装、版本绑定和保存。按回执区分已保存与草稿，结果未知先查原操作。
- **直接看写入回执里的实图。** `true` 看前两页和末页，指定纸页从 1 起。图够用就不再读整稿。像读者一样[拿成品试做](references/source-review.md)，看重点是否醒目、句尾与单位是否完整、证据和解释能否对应。缺关键画面才补读指定页。印样按打印页排，动画另看放映。没有图就说明核到了哪里。

只读当前格式。需要完整例子时沿链接读，例如 `file.read {source:"skill",sourceId:"office-content",path:"references/docx.md"}`。安装版沿用目录返回的名称。能力不明时看[发现与可用性](../workbench-usage/references/discovery.md)。

## Word · [给手留地方](references/docx.md)

单面工作单用 `format:"docx",page:{fitOnePage:true},blocks:[…]`。答题格留空，段落加 `writingLines:2` 留两行手写区。让软件分配余高，只在有实物尺寸要求时填 `minRowHeightsMm`，每行还另计上下两份 `paddingMm`。双人单用 `columnWeights:[1,1],borders:"columns"` 留中间剪线。遮住另一半，各自能开口和记录吗？合并线索再筛一遍，配对逐项划销，交换左右不算新组合。

看实际分页，末页没有文字也可能有横线，看图和 `inkBoundsMm`。可批量改 `{type:"tableRowHeight",table:0,row:1,minHeightMm:16}`，0 恢复自动。

## Excel · [让一个输入改变判断](references/xlsx.md)

`format:"xlsx"` 的 `sheets[]` 中把原数、单位、带方向的差额和决定排在一起。`regions:[{range:"C3",role:"input"},{range:"D3:E3",role:"output"}]`，文字指明可改格。时刻用 `{time:"9:05"}`，数字直接填，公式写 `{formula:"A3-B3*C3"}`，字符串不计算。相同算法只写首行公式，用表内 `fillDown:["D6:F10"]` 填到末行，固定参数用 $ 锁定。

核对刚好、超额、空白和零。需要改数时用 `office.inspect {path,trial:{sheet:"展墙",inputs:{C3:10},read:["D3","E3"]}}` 临时试算，不写回。对照 `data.trial` 与独立预期，读原表诊断。改公式用 `{sheet,cell,value:{formula:"A3-B3*C3"}}`。

## PowerPoint · [让观众先判断，再读图](references/pptx.md)

`format:"pptx"`。让观众在画面上看出变化。用 `svg` 自绘，或用 `svgFrom` 从[插画]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/samples/drawings/index.md)借一个动作，文字放 `labels`。整页可只给标题、`body`、原生 `chart` 和 `table:{rows:[…]}`，软件排图文。用 `design` 定色彩，`notes` 写口播。

主张比合计就把合计放在同页，想让听众先猜才留到下一页。用 `chartText:"linked"` 和 `highlights:[{label:"东馆",value:"{{东馆.sum}} 册"}]`，改 `chartValue` 时同样开启 linked 刷新引用。一次性取数用 true。核对分母和单位，结论用 `replacePhrase` 局改，讲稿用 `notes`。
