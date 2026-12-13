# 原稿回放与指定修改

**同样的 Luna 输入，果铃能保住 IW 的五行步道文字，也能把 EG 首次被拒的呈现稿存成含两道原生题的课件。JW 仍超页。** 缩短展签、改用时刻字段、扩充暗号纸答题区都另给了修改参数。这里只归档已有实测，不改[原始交付记录](metrics/ledger.md)，不增加创作样本。

## 原样回放

| 输入 | 复查结果 | 仍未解决 |
| --- | --- | --- |
| [IW 红松岭带队卡](metrics/runs/IW.json) 的原 `office.create` | [原印样](after/word/IW-old.pdf)把五行步道挤成三行。[回放印样](after/word/IW.pdf)保留五行和缩进，[副本](after/word/IW.docx)能[单改第三行](after/word/IW-edit.json) | 中、右竖线仍错位，备注横线仍挤在第一列 |
| [JW 迎风巷的六张老照片](metrics/runs/JW.json) 的原 `office.create` | [原件末页](after/word/JW-old-2.png)没有文字，却有两条横线。[墨迹测量](after/word/measurements.json)显示距页顶 11.9–26.3 毫米。[回放副本](after/word/JW.docx)的 [Word 印样](after/word/JW.pdf)仍有两页 | 末题第二行书写区跨页。另把表后尾段压到 1 磅也[仍为两页](after/word/pdf-results.json) |
| EG 弹珠落进谁的窝的[首份呈现稿](after/EG/02-呈现脚本.md) | [当时导入被拒](egrecovery/README.md)。相同脚本经离线 Chrome 测量、文档服务装配后可[保存](after/EG/弹珠落进谁的窝.glx)。[冷开读回](after/EG/summary.json)有 3 页、130 个实例、2 道原生题和试验甲乙两个状态 | 仍为 `partial`。两题均不自动判分。末题高 315 px，反馈最多需 492 px，重玩按钮遮字 |

EG 回放从首次被拒的脚本开始。[原交接稿 r8](glxcheck/EG/README.md)后来改成三整页 Web，未被覆盖。回放件在断网播放器中[猜狐狸后揭晓兔子](after/EG/route.png)、[展开甲乙路线](after/EG/both.png)、[选双右看到成功说明](after/EG/win.png)，再[回到首页](after/EG/cold.json)。第三页选项已写明落点，左图仍标双左初始值，未证明可以独立拨动两根拨片。

## 指定修改，另看效果

- **JW 缩短六行展签。** [只把六行的最小行高从 19 改为 17.5 毫米](after/word/JW-edit.json)，[副本](after/word/JW-local.docx)回到 [A4 一页](after/word/JW-local.pdf)。正文、表格文字和三行约 14 毫米的作答区都保留。另在 Word 16.0 改 [IW 步道第三行](after/word/word-edits.json)和 [JW 末题第二格](after/word/JW-word-edits.json)，保存重开后让果铃改副标题或行高，[两处手改均保留](after/word/interleaved.json)。未做纸张试印。
- **HX 按时刻录入。** [原件](metrics/runs/HX.xlsx)在忙时结束改成 12:20 后[把阿竹漏算](calculation/HX.md)。保留[原请求](metrics/runs/HX.json)的公式，仅将 B2、D2、B4:C8 共 12 个小数改用 `time` 字段。[替换后初始表](after/HX/hx-original.xlsx)和[同刻副本](after/HX/hx-same.xlsx)均为试验件。[果铃](after/HX/hx-local.json)和 [Excel](after/HX/hx-excel.json)核对 G5、G6、G9，原时段、结束改成 12:19、12:20、12:21、两端改成 10:40–11:20 时，守满人数依次为 **1、1、1、0、2**。此处只测这五组。另有[同题新作 SX](calculation/SX.md)的独立结果。
- **RFW 重建换行修改。** [原接手记录](metrics/runs/RFW.json)中可查的成功编辑把两段原文换回自身，作者也说明作答区未改。以[编辑前文件](after/RFW/RFW-before.docx)为底稿，[另拟四段换行参数](after/RFW/RFW-reconstructed.json)，得到[修改副本](after/RFW/RFW-fixed.docx)。对照[原印样](after/RFW/RFW-before.pdf)和[修改后印样](after/RFW/RFW-fixed.pdf)，前两题各有两行，末题两条作答线单独成行，仍为一页。被拒请求的完整参数未留存，无法证明精确复原或原接手已修好。
