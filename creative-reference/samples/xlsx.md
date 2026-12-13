# Excel · 改一格，看当班该怎么办

[雨水花园 · 可编辑 XLSX](../../docs/creative-production/quality/evidence/xlsx/雨水花园.xlsx) · [看整页印样](../../docs/creative-production/quality/evidence/xlsx/base.png) · [换一种读者动作](../README.md)

**先看第一行决定。** 西园浇 7 畦，够用，余 1 吨。下一行写「西园再加 1 畦就要补水 4 吨」。这里的 4 吨只是假设。把输入改成 8 畦，这 4 吨成了当下的缺口，下一行改为不补水就至少少浇 1 畦。直写「缺 4 吨」会把两种情况混在一起。

![上面是输入、判断和余缺，下面左右两表在同一行给出实有与计划合计](../../docs/creative-production/quality/evidence/xlsx/base.png)

## 在副本里试算

用 `office.inspect` 找「单次浇灌试算」，将以下内容传给 `office.edit` 的 `content`。

```json
{"format":"xlsx","edits":[{"sheet":"单次浇灌试算","cell":"C5","value":8}]}
```

两池合计 36 + 24 = 60 吨，东园用 8 × 3 = 24 吨，西园用 8 × 5 = 40 吨。合计 H14 应为 64，差额 H5 应为 −4，判断 F5 为「不够」，E6 给出下一步。交接时保留委托要求的输入。

**改题时借这条计算关系。** C5 接收非负整数，G12 区分未填和零。H5 保留有符号的数值，F5 与 E6 都读它。改变每畦耗水量，先看 F12 的单位和进位方式。若用量允许分割，整数畦的建议就不再适合。多个池塘的比例或分组变化可参考[雾港夜报工作簿](../../docs/creative-production/editions/2026-12-13/README.md)，保留每组原数再算比率。
