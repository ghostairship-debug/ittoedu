# 第二轮 Office 原生验收

[41 份交付原件及 BX 首稿的原生验收回执](evidence/README.md) · [印样对照](../作品对照.html) · [Excel 复算](../calculation/README.md)

从仓库根目录运行。传入已交付的编号，脚本依次从 `output/q14/acp/<编号>/` 选取唯一的 `.docx`、`.xlsx` 或 `.pptx`，忽略 Office 的 `~$` 临时文件。若同目录有多个文件，用 `--file` 指定文件名并单独运行这个编号。可用 `--acp` 切换输入根目录。脚本只读取已生成的本地文件，不调用模型。

```powershell
$check = 'docs/creative-production/quality/round2/native/check.py'
python -B $check W1 X1 P1
python -B $check X1 X2 --input 'X1=C9=8' --input 'X2=计划表!B8=8'
python -B $check W2 --file '成品.docx'
```

示例编号和单元格都是占位符。环境为本机 Windows、Python 3.13 和 Microsoft Office 16.0，复用 `output/q13/native/deps` 的 pywin32、PyMuPDF、psutil。

## 文件与证据

每个编号写到 `output/q14/native/<编号>/`。同号重跑会更新同名副本和报告，重新导出 PDF 并替换数字页图。用于验收的原件仅通过文件系统读取，Office 在新启动的隐藏 COM 实例中打开其未修改副本。先以只读方式导出 `proof.pdf`，再关闭、以可写方式打开 `edit.<扩展名>` 做一次局部修改，保存、关闭并从磁盘只读重开。脚本不切前台、不发送打印任务、不更改打印设置，不会强制结束进程。PowerPoint 可能复用已有进程，若检测到 PowerPoint 正在运行，该编号会记录跳过原因；请按批次串行运行。

- `1.png` 至 `N.png` 是 PDF 各页 180 dpi 图。保留原稿页面设置，Excel 按工作簿原有打印区域导出。报告中的 `pageCount` 与 `pages` 对应 PDF 实际页数、每页像素、毫米尺寸及可提取文字。
- Word 记录正文、表格和图形数量。在副本开头插入“【校样】”，重开核对完整正文。
- Excel 的 `original`、`after` 以“工作表名!地址”索引，值为原始值和显示文字。另存公式、图表数和 `changed` 中重算前后的公式结果。默认优先选可追踪到直接依赖公式的数值常量，找不到时选首个数值常量，增加 1。可按题意用 `--input` 逐个指定数值输入和新值，省略工作表名时用第一张表。重开核对输入、全部公式和重算结果。自动挑选只验证联动，判断特定业务条件应明确指定输入。
- PowerPoint 的 `slides` 记录每张幻灯片的文字、图形数量、图片名称及替代文字、原生图表名称、表格内容和演讲者备注。`embedded` 为包内嵌入文件。首张幻灯片在已有文字前加“【校样】”，无文字时添加小文本框，重开核对页数、首张文字及其备注。图片内容看对应页图，图表名称本身不证明图表数据可编辑。
- `result.json` 的 `reopened` 记录保存重开核对。`ok` 还要求导出至少一页，Excel 至少一个公式结果变化。任何编号失败都会继续处理余下编号，最终退出码为 1。具体异常看 `error`，若提示 `CHECK` 查看重开结果和公式变化。局改失败时若已有 PDF 仍会保留页图。通过脚本检查不代表内容、视觉和打印实物已经人工验收。

## 上轮样件复核

在 `output/q14/native/_samples/` 放入 q13 的 WA、XA、PA 原件副本，子目录名增加 `_smoke_` 前缀以便区分。复核命令如下。

```powershell
python -B $check --acp output/q14/native/_samples _smoke_WA _smoke_XA _smoke_PA --input '_smoke_XA=雨水花园!C9=8'
```

三份均在本机 Microsoft Office 16.0 导出且副本编辑后保存重开核对通过。WA 为 1 页。XA 为 2 页，指定 C9 从 7 改为 8 后，4 个公式结果变化，总需求从 59 变为 64，余量从 1 变为 −4，提示改为“水量不足”。PA 为 4 页，能读取四段主持人备注，连续两次串行运行也均通过。以上仅为工具自检，不计入第二轮结果。
