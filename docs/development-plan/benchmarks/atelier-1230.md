# 探究工坊的动态实验与课堂证据

2026-12-30 · feat/interactive-courseware · [试讲五课](file:///D:/Guoling-Acceptance/atelier-1230/探究工坊/index.html) · [离线包](file:///D:/Guoling-Acceptance/atelier-1230/探究工坊.zip) · [41 秒操作录像](file:///D:/Guoling-Acceptance/atelier-1230/qa/demo/demo.mp4)

**结论**　这次只把双组可比测量课的探究过程做深。第二轮两名独立评审在山谷题都选新版带探究课，理由是学生选择的证据能一路用于解释、改答和迁移。两人也都认为 Astra 独立稿的全图读数更清楚。该轮用 Luna 首稿重新装配，末次投屏标值优化发生在盲评之后。没有跨课型或真实课堂学习效果的优胜结论。保留在分支，不合主线。

## 设计取舍

- [PhET 的交互模拟研究](https://phet.colorado.edu/en/research)和 [Mechanical Watch](https://ciechanow.ski/mechanical-watch/)给出的启发是让图形、位置和读数相互解释。仪表、曲线、杯盖和凝露、印刷滚筒、共尺滑块随同一行数据变化。山湖按明确的钟点表现天色。插画表达观测情境，数值以实测列为准，动画不新增采样点。
- 参考 [Distill 对预测与交互的讨论](https://distill.pub/2020/communicating-with-interactive-articles/)和 [Explorable Explanations](https://worrydream.com/ExplorableExplanations/)，拖动预测时画虚线，揭晓时延伸实线，保留误差。点起点或终点回到那一笔，起点对齐可把绝对读数和变化量分开看。所有图形由本地矢量与代码绘制。
- 选择 lab 后沿用 recordExperiment。必填仍为题名、横轴名称与刻度、数据列。作者可声明预测、横纵轴单位和实物类型，软件只装配选中的运行代码。未选实物使用共尺比较，不猜课名，不向模型发送模板源码或候选清单。可替换课页、局部加样式和脚本或自交整份 HTML。自编页保留显式预测，插图和默认判答随内置教学流程提供。
- 从相邻观测追问采样边界，或直接点两次定区间。答错先回看数据，判断正确还可以填两组变化量。误填终点另行提示，教师可直接展开讲评。换段找反例、存档和回到这段都沿用实测数据。课堂记录存在当前页内，重开课程清空。

## 同题计量

[山谷新题](file:///D:/Guoling-Acceptance/atelier-1230/qa/round/brief.txt) · [Luna 山谷逐次记录](file:///D:/Guoling-Acceptance/atelier-1230/desktop/ridge.json) · [Luna 水温逐次记录](file:///D:/Guoling-Acceptance/atelier-1230/desktop/cool.json) · [Astra 计量](file:///D:/Guoling-Acceptance/atelier-1230/bench/native-usage.json)

| 同题实跑 | 首次落盘秒 | 整轮秒 | 整轮 AU | 首稿参数字符 | 作者 JS + CSS 字符 | 文件字符 | 交付观察 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 山谷 N | 13.23 | 23.44 | 6,990 | 250 | 0 | 108,717 | 采用预测和山湖。未动滑杆与翻页问题后续修复 |
| 山谷 Q | 15.07 | 25.49 | 7,719 | 212 | 0 | 109,560 | 原版核对 13/8 与 11/6 通过 |
| 山谷 S | 129.12 | 390.84 中止 | ≥176,163.90¹ | 3,614 | 1,231 | 108,524 | 自编五页，选预测却未装配。返修中止 |
| 山谷 Astra High | 330.40 | 408.23 | 153,444 | 分次写入 | 成品 31,686 | 33,270 | 一轮独立创作，含自验 |
| 水温 O | 39.81 | 50.71 | 15,004 | 212 | 0 | 81,897 | 杯名括注被当成不同单位，退回普通台 |
| 水温 P | 23.04 | 64.35 | 22,954 | 232 | 0 | 105,900 | 原稿把分钟放在单一单位字段，装配成温度单位 |
| 水温 R | 23.14 | 57.99 | 16,954 | 230 | 0 | 115,980 | 分开单位，杯盖和数值正确。2 至 6 分钟降温 10 与 6℃，举证通过 |

¹ S 的 32 次请求有 31 份计量，合计 176,163.90 AU。28 轮响应共发起 53 次读取，停止的是旧版正在进行的返修。原版保留在本机。后续仅用相同作者输入重新装配，未重新计整轮。S 自写文字题用关键词辅助，不能可靠判定学生论证。新版将显式预测从默认页中分离，另在原有交付回执写明可用动作。没有实证证明修复后这条自由改编路径能稳定降耗。

Luna 为桌面 Max 默认档，Astra 为原生 High 默认档。题面相同，各版本各一次，路径与模型不同，不能把差值都归功于模板。AU 为未缓存输入加 0.05 倍缓存输入和 5 倍输出，推理已计入输出。首次落盘仅代表文件写入。参数含 JSON，成品按 LF 长度，代码列只计作者脚本与样式，Astra 按最终 HTML 的 script 与 style 元素计。成品更大，模板研发开销没有摊入单次。代码的实际用途用成功完成的教学动作核对。[上次水温 L](plotter-1230.md) 21.7 秒、6,796 AU，R 的质量改进伴随更长时间和更多用量。此次没有重新实跑主线或整库四组。

## 课堂验收

1. [首轮教学盲评](file:///D:/Guoling-Acceptance/atelier-1230/qa/compare/teach/review.md)偏向 X 原生 Astra，[交互图证](file:///D:/Guoling-Acceptance/atelier-1230/qa/compare/visual/)偏向 Y 新装配。修订了预测页的操作层次、交点辨识、纵轴换挡、点两下选段、举证与采样边界。
2. [第二轮课堂盲评](file:///D:/Guoling-Acceptance/atelier-1230/qa/round/lesson/report.md)和[动态盲评](file:///D:/Guoling-Acceptance/atelier-1230/qa/round/art/report.md)独立试用匿名副本。杉为原生 Astra，岚为 Luna N 的 250 字符稿重新装配。8 至 12 时分别升 10 与 4℃，10 至 14 时分别升 8 与 3℃。之后增加纵轴单位和稀疏点标值，密集时优先保当前点，遮表时隐藏数字。
3. [冻结版实操](file:///D:/Guoling-Acceptance/atelier-1230/qa/demo/tour.json)覆盖五课，离线 Edge 1366×768 的 16 个截图状态等高，无外部请求或脚本异常。6 至 10 时故意填两组终点 4/4，再改 7/3，通过并恢复记录。[自编五页](file:///D:/Guoling-Acceptance/atelier-1230/qa/projection/custom.jpg)复验预测和揭晓，390 像素宽能操作，需上下滚动。印数课是在旧稿上手选机械插画，水位和晨昏是新编装配样例。
4. [水温 GLX 冷开与导出](file:///D:/Guoling-Acceptance/atelier-1230/qa/glx-shipping/verification.json)验证四场景、离线和讲演版。长杯名在仪器与表格保留全称，讲评在名称可区分时简写。导入有动态资源引用诊断，离线未发现运行错误。未实测实体投影、触屏或真实学生。[编译与用例](file:///D:/Guoling-Acceptance/atelier-1230/build/shipping-test.log)中相关的 29 项通过。
