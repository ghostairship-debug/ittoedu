# 如何核对这次对照

[结论和全部原稿](../README.md) · [预登记](../protocol.md) · [共同题面](../brief.md) · [评分依据](../answer.md)

## 作者实际得到的东西

四个新上下文各只接受一个委托，工作目录分别隔离。作者收到同一段指令，仅目录代号不同，要求只读自己的 run.md 和 brief.md、按指定方式独立交付、不得查看历史及答案。组间区别见 [裸跑操作说明](raw.md)、[果铃操作说明](guoling.md)。允许使用本机程序、字体和统一的 PowerPoint 印样。果铃组通过[调用适配器](guoling.ts)向工作台的 DocumentHostService、AgentFileService 发送请求，操作参考为当时的 [Skill](SKILL.md.txt) 与 [PowerPoint 用法](pptx.md.txt)。两组都不能联网、找别人代写、调用外部模型或现成题图。

| 作者代号 | 盲号 | 首稿 | 成稿 | 实际创作源 | 首次输出与最终渲染 |
| --- | --- | --- | --- | --- | --- |
| amber | 47 | [PPTX](../decks/47/first.pptx) | [PPTX](../decks/47/final.pptx) | [插画](../decks/47/source/art.cjs) · [页面](../decks/47/source/deck.cjs) · [改稿](../decks/47/source/polish.cjs) | [首稿](../decks/47/first/native.json) · [成稿](../decks/47/final/native.json) |
| umber | 66 | [PPTX](../decks/66/first.pptx) | [PPTX](../decks/66/final.pptx) | [首稿输入](../decks/66/source/first-deck.json) · [成稿输入](../decks/66/source/deck.json) · [调用](../decks/66/source/calls.jsonl) | [首稿](../decks/66/first/native.json) · [成稿](../decks/66/final/native.json) |
| coral | 85 | [PPTX](../decks/85/first.pptx) | [PPTX](../decks/85/final.pptx) | [最终脚本](../decks/85/source/make.cjs) · [被覆盖中间稿的原图](../metrics/coral-intermediate.png) | [首稿](../decks/85/first/native.json) · [成稿](../decks/85/final/native.json) |
| jade | 26 | [PPTX](../decks/26/first.pptx) | [PPTX](../decks/26/final.pptx) | [首稿输入](../decks/26/source/deck.json) · [成稿输入](../decks/26/source/deck-final.json) · [调用](../decks/26/source/calls.jsonl) | [首稿](../decks/26/first/native.json) · [成稿](../decks/26/final/native.json) |

PPTX 原件来自作者工作目录。工作台回执副本中的工作区路径换成了占位符。85 在同一路径二次调整，原脚本和第一次精修 PPTX 未单独保留，首次精修拼图由工具当时返回的 PNG 恢复。未拿后续源码模拟旧版本。

## 计分和用量

- [采集脚本](usage.py)依据作者子会话标识选中这四条制作记录。时间取首次 turn_context 到首次 task_complete，精确到毫秒。落盘取作者目录文件修改时间，另与实际工具调用时间交叉核对。 [逐次计量](../metrics/overhead.csv)按累计上报更新记录。第一版从首个请求到生成调用完成使用 first_build_total_tokens，包含同一调用内的渲染等操作。first_total_tokens 是写盘前最近快照，可能漏掉整个生成调用，不用于主表。
- 最终输入包含缓存，输出包含推理。先看平台返回的 total_tokens，再分别看 cached_input_tokens 和 output_tokens。未命中缓存的输入加输出仅用于观察构成，不代表费用。未返回按次金额。研发、评审和核验见[团队用量](../metrics/team.json)，按本轮起点前后累计值之差列示。主会话 integration 截止到所示快照，含文档和协调。没有把辅助调用摊到四份成稿上。
- [归档脚本](collect.py)为四个代号各分配一个不重复的随机编号，只向盲审目录复制题面、六张投影片、拼图和讲稿。四个评审的阅读顺序为 26/47/85/66、47/66/26/85、66/85/47/26、85/26/66/47。未给出答案、身份、成本或其他意见。四组评分原值见 [A](../reviews/a.json)、[B](../reviews/b.json)、[C](../reviews/c.json)、[D](../reviews/d.json)。[汇总脚本](score.py)按协议计算每位总分和中位数，结果见[分数表](../metrics/scores.json)。
- 以上脚本为留存的实验版本，依赖原机日志和 output/q15 目录结构。原位置为 output/q15/engine。保留的 [计量明细](../metrics/usage.json) 和评审 JSON 可以在无作者会话的机器上直接复算结果。四份作者记录共 63 次计量更新，按时钟并行。没有给出虚构的单次计费、人工编辑时间或运行成功概率。

## 原生效果与复验

[render.ps1](render.ps1)在后台只读打开指定 PPTX，逐页导出 1280 × 720 PNG 并测量文字边界。[native.py](native.py)根据实际页序提取讲稿、图表缓存和拼图。原始四稿无 PowerPoint 原生表格。后续部件回放才增加表格，PowerPoint 返回单元格文字的局部坐标，因此[回放版](native-cells.py)只在单元格内核对宽高，外框按幻灯片坐标核对。直接拿局部坐标和整页位置比较，会在 33 个单元格上都误报。两版都以 1 磅容差记录普通文本越框。图形与字相互遮挡、柱顶数字、场地光线和叙事好坏仍需看实际画面。

在 Windows、PowerPoint 16.0、PowerShell 7、Python 及 Pillow 环境中，可在独立工作目录里重用导出脚本。保留脚本名 render.ps1，旁边放原解析程序 native.py。若验证带表格的复用稿，复制 native-cells.py 到独立目录并命名为 native.py。两个参数为 -FilePath 和 -Out。仅关闭脚本自行打开的副本。PowerPoint 轮候和导出毫秒保存在各份 native.json，首次和最终导出的锁等待均不超过 3 毫秒。66 最终原生导出由外部执行，没有把外部印样等待加给作者。

产品工程验证包括两套 TypeScript 项目检查、能力清单生成与一致性检查，以及参考库安装布局、图形与表格、文字与数据关联、旧稿兼容、GLX 属性选择、Word 流程与 Excel 数据条的定向测试。集成时把图库缩略图误当成可调用场景，已修正测试以实际画稿链接为准。实际对照页在 Chrome 本地文件模式验证了首末稿、四个快捷对比、翻页联动、讲稿、放大和窄屏。未做全仓测试、打包发布或实体纸张打印。

收口时仓库的历史 goal-audit 仍停在 G09.professional-canvas。旧验收对象与当前 PptxFileEditor.tsx 不一致，[仓库状态](../../../../development-plan/CURRENT_STATUS.md)已记录，本轮未改此文件或旧证据。这项历史审计没有通过，不能把本次聚焦验证当作全仓验收。
