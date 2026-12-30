# 同屏探究 · 黑板手绘

**选用这套模板，软件就负责整块黑板的设计。** 前一版提供了排版和判题，但仍让作者设计页面。上一轮 Luna 的 4,396 个净稿字符中有 2,302 个是 CSS。现在 `fillInquiry` 常规交稿只需要标题、图文和课堂任务，特殊互动可选脚本。没有新增设计步骤、参考代码阅读或模型调用。

## 视觉如何固定

- 深绿擦痕黑板、木槽、纸飞机、书和粉笔是一张离线底图。四角单独缩放，窄屏保留题头和木槽。课题、文章、题图和讲评仍为独立、可改的 HTML 或 SVG。
- 黄粉笔题头、双笔下划线、灯泡和竖向分隔统一出自模板。诗文、署名、表格、普通控件和选项各用相应的板书排法。手机改为上下分区。
- 选项用蓝色圈号。改选后，颜色、批改符号和文字讲解一起换到新选项，重来清空讲评。
- [板书实现](../../../src/main/workbench/execution/inquiryBoard.ts)和[离线素材](../../../src/main/workbench/execution/inquiryChalkboard.json)由宿主装入结果。底图为本轮生成插画，打包为 51,576 字节 WebP。单页内嵌需约 69 KB 的 Base64，首创作者不接收底图。字体使用设备的华文新魏、楷体及后备字库，不随课件分发商业字库，缺字库的设备笔形会不同。

仍由主控在新建、未指定设计且适合画面与任务同屏时自选。完整网页原样交付，既有作品不换皮。旧版 `css` 回包仍可读，新工具不再提供此字段。保留作者明确写入的局部图形属性和特殊交互。

## 实跑发现的选路问题

沿用[上次三年级看图题](file:///D:/Guoling-Acceptance/inquiry-print-1230/cases/class/initial.txt)，Luna Max 默认服务档，新工作区。教师没有指定黑板。初版 `9887971c2` 主控选择了黑板，作者却交了[整页仿黑板](file:///D:/Guoling-Acceptance/inquiry-print-1230/runs/luna/P/luna/A/initial/artifact/index.html)，包含自写样式和脚本。全程 126.6 秒、36,149 AU。虽然成品也有深绿背景，但没有使用预设板书。只从表单移除 CSS 字段无法解决两次决定版式的问题。

调整后，使用 OpenAI Chat 和 Responses 协议的常规请求，若主控已选同屏探究单页，作者用工具提交正文。主控、普通单页、分件工程、纯文本续写和最终答复保留原有交付方式。有显式工具策略时尊重原策略。其他协议仍可用同一正文入口，未强制格式。

第二次 `45a51f6da` 作者没有写 CSS 或脚本，但漏标了正确项，初稿没有响应点选。模型主动读回并返修。最终版把选项改成内容、正误和讲解三个字段，软件生成按钮和标记。对于旧的仅有讲解而缺答案标识的片段，按原文显示讲解，不猜对错。

| 同题同档 | 作者首稿 | 首次写入 | 全程 | 整轮 AU | 调用 |
|---|---|---:|---:|---:|---:|
| 初版 | 自写整页 | 109.3 秒 | 126.6 秒 | 36,149 | 3 |
| 指定正文交稿 | 缺正误，后返修 | 70.6 秒 | 162.3 秒 | 54,300 | 12 |
| 按选项交内容 | 自动装配，一稿交完 | 49.5 秒 | 57.3 秒 | 16,699 | 3 |

[末次实跑原件](file:///D:/Guoling-Acceptance/inquiry-print-1230/黑板实跑原件.html) · [模型实际提交内容](file:///D:/Guoling-Acceptance/inquiry-print-1230/lessons/live.json) · [三次计量](file:///D:/Guoling-Acceptance/inquiry-print-1230/report.json)

末次 `242e8e2fb` 的作者负责三幅 SVG、文字和判断。字段内文字共 1,725 个 Unicode 字符，未含 JSON 包装及布尔值。自写页面样式、按钮和脚本均为零。实跑仍有题图自带图注与模板圈号重复、长标题偏高、窄屏图偏小的问题。随后只改软件排版，保留原始提交，得到[同稿复装](file:///D:/Guoling-Acceptance/inquiry-print-1230/巧克力看图题·同稿复装.html)。图注与默认圈号二选一，窄屏逐行展示图形，长题头适度缩小。未将复装记作新一轮模型成绩。

每次均在修改后独立提交一次，保留主控不同的交代、模型主动复核及返修。AU 以未缓存输入、缓存输入、输出分别乘 1、0.05、5 后相加，代表用量。单题不能据此估计普遍提速或弱模型与强模型差距。

## 看样张

| 独立网页 | 原稿 | 画面 |
|---|---|---|
| [小池里的初夏](file:///D:/Guoling-Acceptance/inquiry-print-1230/小池里的初夏.html) | [诗文与问题](file:///D:/Guoling-Acceptance/inquiry-print-1230/lessons/poetry.json) | [讲评](file:///D:/Guoling-Acceptance/inquiry-print-1230/review/poetry-1366-right.png) |
| [花丛里的小访客](file:///D:/Guoling-Acceptance/inquiry-print-1230/花丛里的小访客.html) | [观察数据表](file:///D:/Guoling-Acceptance/inquiry-print-1230/lessons/science.json) | [竖屏](file:///D:/Guoling-Acceptance/inquiry-print-1230/review/science-390-wrong.png) |
| [巧克力里的分数](file:///D:/Guoling-Acceptance/inquiry-print-1230/巧克力里的分数.html) | [上轮 SVG 与讲解重新编排](file:///D:/Guoling-Acceptance/inquiry-print-1230/lessons/math.json) | [错选](file:///D:/Guoling-Acceptance/inquiry-print-1230/review/math-1366-wrong.png) |

三份展示稿的作者层均未提供 CSS 或脚本。分支构建和互动课件集成测试 14 项通过。[离线实操](file:///D:/Guoling-Acceptance/inquiry-print-1230/review/qa.json)用 Edge 打开独立文件，分别以 1366×768 鼠标、390×844 触控模拟查看首屏、错选、改选、重来。未测实体手机。展示稿不计作新的弱模型实跑。
