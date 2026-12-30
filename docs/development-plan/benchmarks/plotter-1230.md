# 双轨探究的选配与实跑

2026-12-30 · 仅 feat/interactive-courseware · [试讲入口](file:///D:/Guoling-Acceptance/plotter-1230/双轨探究/index.html) · [离线包](file:///D:/Guoling-Acceptance/plotter-1230/双轨探究.zip) · [37.6 秒操作](file:///D:/Guoling-Acceptance/plotter-1230/qa/delivery/demo.mp4)

**结论**　双组读数课交标题和数据即可成课。Luna 在水温题和未参与调试的印数题中都采用了记录仪，分别交 212 和 173 个字符，没有写样式和脚本。实操中，学生可以把自选区间用作判断依据、改答、换段并恢复两份证据。Astra 独立稿的插画、情境语言和入门引导仍有优势。现有结果不支持声称整体超过 Astra 或模板库全部合格。

## 自写是怎么发生的

[前轮八次委托](course-paths-1230.md)中，五次成稿，四次整页自写，一次按场景装配并自写局部。另有两次断流、一次止损。主控先选教学意图。旧流程接着让作者填写通用场景，软件拿到稿子才有结构依据，完整网页会从原稿入口直接交付。G 选了 lab，作者仍把整份 HTML 放进唯一场景。日志没有显示作者比较过模板质量。

- 主控依据委托选教学方式。明确设计或不适配可走自由创作。软件优先遵守显式导航，再看分支路径、已有导航类型、章节、实验数据，最后用普通课页。
- 软件根据媒介、活动、分支、步骤等结构筛选课型和页面。专用实验装置优先，其余先看对应导航，再比较满足的条件数，同分用稳定标识。显式指定页面配方优先。没有按课名打分，也没有对候选作品做审美预测。
- 实验入口向作者直接提供 recordExperiment。标题与 lab 是默认输入，内置活动串起观察、读数、取证、判断。两组样本长度一致、横轴递增、标注单位一致且至少两点时可用双轨。单位比对只看标签，未标单位时依赖作者保证数据可比。其他数据使用通用实验台。
- custom 支持改编。单改主题、样式或脚本保留仪器，提供 pages 可以替换教学活动。自定原稿和原有输入仍可按原路径交付。选择改写为完整原稿时以自制文档为准。没有让模型搜模板库、读仪表代码或逐页调用工具。其他课型仍可能在写稿时自行重做。

## 真实整轮账目

[原题](file:///D:/Guoling-Acceptance/plotter-1230/desktop/cases/cool/initial.txt) · [桌面计量](file:///D:/Guoling-Acceptance/plotter-1230/desktop/observed.json) · [Astra 计量](file:///D:/Guoling-Acceptance/plotter-1230/bench/native-usage.json)

| 水温题 | 实际路径 | 首次落盘秒 | 整轮秒 | 整轮 AU | 首稿回包字符 | 首稿自写 JS + CSS 字符 | 成品字符 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| G | 实验意图，整页自写 | 266.7 | 344.8 | 108,393 | 24,980 | 18,261 | 24,387 |
| H | 线性场景，局部自写 | 187.4 | 243.9 | 92,949 | 12,028 | 5,051 | 92,789 |
| J | 实验数据和自定三场景，旧实验台 | 59.2 | 193.6 | 91,587 | 1,484 | 0 | 54,337 |
| K | 双轨，触发修订 | 12.4 | 201.3 | 63,620 | 164 | 0 | 72,066 |
| L | [双轨，改外观](file:///D:/Guoling-Acceptance/plotter-1230/desktop/runs/cool/L/luna/A/initial/artifact/index.html) | 10.5 | 21.7 | 6,796 | 212 | 0 | 72,744 |
| Astra High | [独立创作](file:///D:/Guoling-Acceptance/plotter-1230/bench/runs/cool-astra/C/astra/C/r1/artifact/index.html) | 155.0 部分 | 368.6 | 124,494 | 分次写入 | 成品 21,415 | 32,561 |

Luna 五行均为桌面 Max 默认档，G、H 为同题历史实跑，均在互动课件分支。每版一次，L 对 H 整轮时间少 91.1%，折算用量少 92.7%。AU 按未缓存输入加 0.05 倍缓存输入和 5 倍输出计算，推理已计入输出。整轮从提交计到结束，包含回读、修订和服务等待。首稿字符含结构和内容，成品按 LF 计且含软件代码。只有结合真实操作才能判断代码是否有用。模板研制成本另计，未测摊销或再次对主线重跑。

J 的独立主题选择使旧实现放弃记录仪，讨论页第二选项在屏下，修订差值又用 41,571 AU。K 的游标几何范围包含旁边文字，预览检查采样到了别的图元，修订用 55,347 AU。最终把标注和可拖动控件分层，保留预览检查。L 的三次请求无修订。[J 实操](file:///D:/Guoling-Acceptance/plotter-1230/qa/j/README.md) · [L 实操](file:///D:/Guoling-Acceptance/plotter-1230/qa/L/record.json)

Astra 用相同原题和空目录，一轮内实际使用浏览器并修订，首份完整标记在 295.9 秒。比较采用最终成品。它用原生工具，Luna 用工作台，环境与模型档位均不同，无法用差值单独估计模板收益。[Astra 实操](file:///D:/Guoling-Acceptance/plotter-1230/qa/astra/README.md)

## 课堂证据

- [水温课](file:///D:/Guoling-Acceptance/plotter-1230/works/water.html)在第 2 至 6 分钟分别降 10 和 6℃。第 6 至 8 分钟降 3 和 2℃。两版均可操作。Astra 的“最后四分钟”要求学生识别 4 至 8 分钟。双轨则根据学生选择生成判断、错答给追问、改对给算式依据，可将曲线按各自起点对齐。表盘保留实测值。保留原始 L 稿，后续改为记录簿并排色条共用尺度，解决 3 和 10 视觉等长的问题。
- [新题](file:///D:/Guoling-Acceptance/plotter-1230/desktop/cases/print/initial.txt)用不等间隔的累计数。[Luna M](file:///D:/Guoling-Acceptance/plotter-1230/desktop/print.json)首稿 29.3 秒，整轮 66.9 秒、21,230 AU，6 次请求含 3 次回读，无修订。[独立断网操作](file:///D:/Guoling-Acceptance/plotter-1230/qa/print/report.json)验证甲先领先、乙反超、全段各 60 张和逆序选点。跨题耗时有波动。另有[跨零气温](file:///D:/Guoling-Acceptance/plotter-1230/works/frost.html)人工数据样例。
- L、M 完成后增加等长换段挑战。软件从实测点找等长区间，优先比较领先关系反转，再看变化大小之差。接受所有满足条件的区间，找不到就不出这道题。使用原始作者输入重新装配，[水温课](file:///D:/Guoling-Acceptance/plotter-1230/qa/delivery/record.json)从 2 至 6 分钟迁移到 4 至 8 分钟，[印数课](file:///D:/Guoling-Acceptance/plotter-1230/qa/delivery-print/report.json)从 1 至 3 分钟迁移到 3 至 5 分钟。增强稿没有重新计模型时间。
- Electron 构建、两个相关套件 28 项通过。1366×768 断网 Edge 验证读数、遮表、改答、换段和恢复。另在游标修正后检查 960×540 和 390×844 模拟触控，窄屏需要上下滚动。未在真实教室或实体触控屏试用。[GLX 冷重开与普通、讲演导出](file:///D:/Guoling-Acceptance/plotter-1230/native/delivery/water/verification.json)覆盖四幕、三份共享原件及跨幕恢复。源分析保留动态属性无法静态判定的警告，离线导出和讲演运行未见资源错误。
