# 第二轮 Excel 原件复算记录

**10 道原题，首次保存时 4 份的计算可直接用，交付时为 6 份。** CX 和 GX 在同一回合内修好，BX 的计算仍有问题。终稿通过的为 CX、EX、FX、GX、IX、JX。AX 漏算已有余量，BX 缺运费和含运费总价，DX 排名重算失败，HX 在整分重合时漏算守满人数。后续 RX、SX 单独通过，不改写原题成绩。

每份原件用单独启动的隐藏 Excel 16.0 实例只读打开。首次完整重建计算依赖，变式只在内存中改数，逐次重算后读出单元格，关闭时丢弃修改。各题脚本从题面数字独立计算期望值。这里的判定覆盖实际计算与数据内容，版面观感单独评审。

## 统计口径

| 归档分组 | 文件数 | 场景数 | 结果读数 | 不符读数 |
| --- | ---: | ---: | ---: | ---: |
| 原题终稿 AX 至 JX | 10 | 146 | 3,148 | 192 |
| 与终稿有差异的首稿 BX0、CX0、GX0 | 3 | 43 | 888 | 141 |
| 另行修订或同题复测 RX、SX | 2 | 30 | 737 | 0 |
| 合计 | 15 | 219 | 4,773 | 333 |

每个场景包含一次原题或变式重算。一个单元格在一个场景中的实际值算一次结果读数，同一原因会影响多次读数。输入核对单列，CX0 的 C12 文本型“150”不计入 333 个输出偏差。首稿通过数以 BX0、CX0、GX0 替换各自终稿，其余七题复用同一份结果。两项单因素诊断未计入汇总。

## 文件和证据

| 题号 | 核对说明 | 逐格证据 | 复算脚本 |
| --- | --- | --- | --- |
| AX | [原件](AX.md) | [AX.json](evidence/AX.json) | `AX.py` |
| BX0 | [首稿](BX.md) | [BX0.json](evidence/BX0.json) | `BX.py --first` |
| BX | [终稿](BX.md) | [BX.json](evidence/BX.json) | `BX.py` |
| CX0 | [首稿](CX.md) | [CX0.json](evidence/CX0.json) | `CX.py --first` |
| CX | [终稿](CX.md) | [CX.json](evidence/CX.json) | `CX.py` |
| DX | [原件](DX.md) | [DX.json](evidence/DX.json) | `DX.py` |
| EX | [原件](EX.md) | [EX.json](evidence/EX.json) | `EX.py` |
| FX | [原件](FX.md) | [FX.json](evidence/FX.json) | `FX.py` |
| GX0 | [首稿](GX.md) | [GX0.json](evidence/GX0.json) | `GX.py --first` |
| GX | [终稿](GX.md) | [GX.json](evidence/GX.json) | `GX.py` |
| HX | [原件](HX.md) | [HX.json](evidence/HX.json) | `HX.py` |
| IX | [原件](IX.md) | [IX.json](evidence/IX.json) | `IX.py` |
| JX | [原件](JX.md) | [JX.json](evidence/JX.json) | `JX.py` |
| RX | [修订版](RX.md) | [RX.json](evidence/RX.json) | `BX.py --rx` |
| SX | [HX 同题新稿](SX.md) | [SX.json](evidence/SX.json) | `SX.py` |

## 读取归档

- `source` 只留工作簿文件名。原始输入在 `inputs`，原始输入偏差在 `input_errors`。
- `formulas` 记录 Excel 的 Formula 属性。它也可能返回带等号的文本。采集过 HasFormula 时，`non_formula_cells` 会列出实际没有公式的结果格。AX 的早期记录没有该字段。
- 每个 `cases` 条目都从原始输入开始。先应用可选的 `fixture` 形成测试前提，再应用可选的 `change` 变更单项输入。
- `actual` 保留了每格原始 Value2。把 `expected_differences` 覆盖到 `actual` 的副本即可还原完整独立期望值。这样无需为数值相同的格子重复存两份结果。
- `errors` 只列实际偏差的格子。极小浮点尾差也保留在期望值差异中，按原始比较容差判定是否有误。可选的 `display` 保存部分关键格的 Text 属性，便于区分显示格式与数值。

使用 Windows 桌面 Excel 和 `output/q13/native/deps` 中的 pywin32。在本目录运行 `python -B -X utf8` 后接表内脚本和参数，复算结果写入仓库的 `output/q14/calc`。原始记录齐备后运行 `python -B -X utf8 archive.py` 可重新整理上述证据。DX 的函数前缀对照和 HX 的重新输入时间对照单独保留在工作目录中。
