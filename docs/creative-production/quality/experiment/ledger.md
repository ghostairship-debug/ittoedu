# 逐次交接和成本

[实验结论](../11-experiments.md) · [逐次请求、工具、失败和成本](measurements.json) · [提交前计划](protocol.md) · [第二轮](iteration.md)

以秒计，四舍五入到 0.1 秒。首存与末存是本轮目标文件的写入回执。ACP 交接列为回合结束，解析为其后独立读取落盘字节。OAuth 交接列为最终版本解除编辑锁，解析列为独立进程打开并完成页面检查。两个口径不可当作同一指标。原生程序的另存复核在[原生记录](native/README.md)。模型没有提供金额。全量 Token 明细见 JSON，输入与缓存的协议口径见[实验报告](../11-experiments.md)。

| 编号与原件 | 首存 | 末存 | 交接 | 解析 | 输入 | 缓存读 | 输出 | 结果与调用 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| [PA](runs/PA.pptx) | 43.2 | 43.2 | 69.3 | 69.3 | 60,125 | 219904 | 2,069 | [动作](runs/PA-calls.json) · [印样](runs/PA.pdf) |
| [WA](runs/WA.docx) | 67.0 | 67.0 | 80.9 | 80.9 | 57,849 | 237568 | 2,341 | [动作](runs/WA-calls.json) · [印样](runs/WA.pdf) |
| [XA](runs/XA.xlsx) | 57.4 | 118.5 | 128.2 | 128.3 | 63,814 | 587264 | 2,786 | [动作](runs/XA-calls.json) · [印样](runs/XA.pdf) · [试算](runs/XA.json) |
| [GA2](bridge-tests/GA2/final.glx) | 127.6 | 316.0 | 375.7 | 410.1 | 1,834,326 | — | 14,075 | [completed](bridge-tests/GA2/README.md) |
| [XB](runs/XB.xlsx) | 45.2 | 45.2 | 86.4 | 86.4 | 38,901 | 259712 | 2,269 | [动作](runs/XB-calls.json) · [印样](runs/XB.pdf) · [试算](runs/XB.json) |
| [WB](runs/WB.docx) | 48.1 | 48.1 | 70.6 | 70.6 | 39,691 | 161792 | 2,130 | [动作](runs/WB-calls.json) · [印样](runs/WB.pdf) |
| [WF](runs/WF.docx) | 66.0 | 66.0 | 111.1 | 111.2 | 43,331 | 346624 | 2,787 | [动作](runs/WF-calls.json) · [印样](runs/WF.pdf) |
| [WC](runs/WC.docx) | 44.2 | 44.2 | 61.2 | 61.3 | 59,195 | 211200 | 1,645 | [动作](runs/WC-calls.json) · [印样](runs/WC.pdf) |
| [WH](runs/WH.docx) | 57.6 | 57.6 | 102.8 | 102.8 | 56,404 | 318720 | 2,725 | [动作](runs/WH-calls.json) · [印样](runs/WH.pdf) |
| [WD](runs/WD.docx) | 87.1 | 87.1 | 103.2 | 103.3 | 72,246 | 409984 | 2,695 | [动作](runs/WD-calls.json) · [印样](runs/WD.pdf) |
| [PS](runs/PS.pptx) | 40.2 | 40.2 | 54.1 | 54.2 | 61,121 | 224768 | 1,420 | [动作](runs/PS-calls.json) · [放映](../evidence/ppt/README.md) |
| [WR](runs/WR.docx) | 82.7 | 82.7 | 95.1 | 95.2 | 65,371 | 460416 | 2,109 | [动作](runs/WR-calls.json) · [印样](runs/WR.pdf) |
| [WN](runs/WN.docx) | 83.9 | 83.9 | 97.5 | 97.6 | 53,383 | 551552 | 2,140 | [动作](runs/WN-calls.json) · [印样](runs/WN.pdf) |
| [U0](runs/U0.docx) | 213.5 | 213.5 | 249.6 | 249.7 | 40,238 | 360320 | 2,712 | [动作](runs/U0-calls.json) · [印样](runs/U0.pdf) |
| [U2](runs/U2.docx) | 49.8 | 49.8 | 93.0 | 93.0 | 55,217 | 298112 | 3,104 | [动作](runs/U2-calls.json) · [印样](runs/U2.pdf) |
| [WS](runs/WS.docx) | 32.6 | 32.6 | 45.1 | 45.2 | 44,028 | 176512 | 1,162 | [动作](runs/WS-calls.json) · [印样](runs/WS.pdf) |
| [U1](runs/U1.docx) | 64.5 | 64.5 | 88.3 | 88.3 | 61,137 | 233216 | 2,359 | [动作](runs/U1-calls.json) · [印样](runs/U1.pdf) |
| [XS](runs/XS.xlsx) | 47.8 | 47.8 | 60.4 | 60.4 | 47,759 | 206208 | 1,596 | [动作](runs/XS-calls.json) · [印样](runs/XS.pdf) · [试算](runs/XS.json) |
| [GB](bridge-tests/GB/final.glx) | 232.9 | 340.3 | 425.8 | 459.4 | 1,265,693 | — | 17,427 | [partial](bridge-tests/GB/README.md) |
| [U3](runs/U3.docx) | 86.4 | 86.4 | 101.4 | 101.4 | 56,479 | 354688 | 3,297 | [动作](runs/U3-calls.json) · [印样](runs/U3.pdf) |
| [U4](runs/U4.docx) | 52.5 | 52.5 | 69.0 | 69.0 | 51,051 | 183168 | 2,322 | [动作](runs/U4-calls.json) · [印样](runs/U4.pdf) |
| [U5](runs/U5.docx) | 48.5 | 48.5 | 69.5 | 69.6 | 86,505 | 113280 | 2,062 | [动作](runs/U5-calls.json) · [印样](runs/U5.pdf) |

动作文件只记录进入 Office 执行函数并返回的参数。前置拒绝如 XA 的 updates 字段、重复创建冲突等见 measurements.json 的 actions，失败的模型回复与工作区原件保留在本机。没有把桌面设置、会话或原始日志收入文档。

## 独立审阅前先隐藏映射

月球邮局按 K11–17 依次为 WC、WH、WA、WB、WD、WF、WE。纸桥 R1–3 为 GA2、GE、GB。站台 L1–3 为 PS、PA、PE。花园 J1–4 为 XB、XE、XS、XA。声音馆 H21–28 为 UE、U3、U1、U4R、U3R、U4、U2、U0。字母 E 指各题的强稿。U5、WS 及 WN、WR 不在这些匿名批次中。
