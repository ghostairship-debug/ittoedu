# 整课的动态设计与同题实跑

**保留自选，暂不合主线。** 三套视觉可以搭配不同教法。软件接手课堂交互和画面动作以后，Luna 的六页课件显著省时省量，同时暴露了预测误判和提前揭晓。Astra 选择了自写工程，首次交付被旧解析规则挡住，导致重写。现有证据不足以证明弱模型已追平强模型，或所有作品都能从装配中获益。

[打开四堂课](file:///D:/Guoling-Acceptance/lesson-studio-1230/整课体验/index.html) · [45 秒实际操作](file:///D:/Guoling-Acceptance/lesson-studio-1230/四堂课动态实录.mp4) · [整包](file:///D:/Guoling-Acceptance/lesson-studio-1230/互动课堂-四套整课.zip) · [六次实发及证据](file:///D:/Guoling-Acceptance/lesson-studio-1230/同题实跑.html)

## 谁来决定用法

[已有的创作委托](../../../src/main/workbench/execution/productionWorkflow.ts)按教学行为选路。只有新建 HTML 且没有约定设计时才建议使用。软件不按题目、年级、学科关键词分流，不预读模板，不另开模型轮次。命中取决于主控，不保证每次都选对。原有单题同屏仍可选。作者发现不适合时可以交自定成品，分件也能直接交完整工程。未选、续改和返修不应用整课配方。

| 教学意图 | 软件提供的推进和回看 | 默认画风 |
|---|---|---|
| 先猜后证 explore | 首个选择保留最初判断，实验中可回看，末页讲评 | 田野手记 |
| 回读原文 reading | 一键回到首篇，再回到练笔或问题所在位置 | 手绘黑板 |
| 例题迁移 practice | 回看前面最近的分步例题，保留改答与讲评 | 蓝色仪表 |
| 自排多页 course | 按作者顺序组页，无预设的回读关系 | 手绘黑板 |

作者可换画风。只有题名、页序列和每页标题必填。图文、任务、分步揭示、对照、选择、排序和自写交互可组合。选择和排序同页时分别保留答题记录。单题依然有单独入口，复杂作品可自写脚本或全部自由创作。生成物是用户可编辑的页面，源工程按入口、样式、交互分件，页面内容保存在入口各段，无第二套需同步的运行时数据。

[装配器](../../../src/main/workbench/execution/coursePage.ts)按主题选择[动效](../../../src/main/workbench/execution/courseMotion.ts)。黑板逐行露字、落粉和擦痕，田野水彩洇开与叶脉舒展，仪表刻度与光迹。线图自动描线，配合分步展开。已有脚本的实验保留自己的时间轴。切页或切换减弱动态时清理临时画布。[对照和排序](../../../src/main/workbench/execution/courseActivity.ts)按实际触点和词块位置移动。[导航](../../../src/main/workbench/execution/courseNavigation.ts)共用现有 GLX 页游标，翻页笔先展开步骤再翻页。

## 四份设计样课的范围

每套六页，均有可拷走的单文件、讲演版、GLX、三件源工程和生成前的教学稿。它们由协作作者创作，用于看设计与能力上限，未计为 Luna 或 Astra 的生成成绩。

- [周长与面积](file:///D:/Guoling-Acceptance/lesson-studio-1230/works/geometry.html) 用黑板配先猜后证。只给文字、普通 SVG 与题目，没有作者脚本、样式、按钮或事件。描线、分步、滑动叠图、排序、迁移和初猜回看均由软件完成。[零脚本教学稿](file:///D:/Guoling-Acceptance/lesson-studio-1230/samples/geometry.json)
- [鹿柴](file:///D:/Guoling-Acceptance/lesson-studio-1230/works/reading.html) 点诗句切换人声轨迹、夕照和青苔，回到原文后再返回练笔。
- [太阳与影子](file:///D:/Guoling-Acceptance/lesson-studio-1230/works/field.html) 拖动太阳，光线、影尖、角度和长度同步变化，比较图将两次读数留在分隔线外。
- [月球货运车](file:///D:/Guoling-Acceptance/lesson-studio-1230/works/studio.html) 试车、读速度图、测算、排序和迁移，返看例题后恢复作答位置。诗境、太阳几何和制动物理为三份课各自编写的内容。

[GLX 记录](file:///D:/Guoling-Acceptance/lesson-studio-1230/native/)覆盖接口冷开、普通与讲演离线导出、目录跳转、翻页笔键逐步展开、回退和换班重开。桌面浏览器实操四课。语文、太阳与货运车还做了手机竖屏触控模拟，修复拖动中断、菜单压字、讲评遮挡和改正后旧提示。小屏课名可能省略，图内最小辅助字约 9 至 10 像素。未使用实体手机、实物翻页笔或完整桌面编辑器界面。减弱动态覆盖软件生成的动效，作者自写活动仍由作者控制。

## 实跑口径

[全新五年级科学委托](file:///D:/Guoling-Acceptance/lesson-studio-1230/bench/cases/swing/initial.txt)要求六页左右的摆长探究、逐轮记录、预测改答、回顾和可离线修改的工程。每格都是独立工作区的一次普通桌面实发，没有人工指定画风或介入修稿。M 为主线 a7594b858，A 为此前黑板分支 86e52aff0，B 为冻结的整课分支 eb112d13d。Luna Max 的 M 晚于 A 和 B 启动，Astra High 三组同步启动，均为默认订阅档。两档的绝对时间受服务负载影响。此前单题四组见[历史试验](inquiry-1230.md)，没有计入本表。

[可复核计量](file:///D:/Guoling-Acceptance/lesson-studio-1230/bench/independent-usage.json)从提交计到整轮结束，包含自然回读、自测和返修。AU 为未缓存输入加缓存输入乘 0.05 加含推理输出乘 5，并非货币。作者净稿为交付所用的正文和源码字符，排除协议、机械装配、独立副本。另看有效课堂行为和错误，不能用字符多寡代替质量。Luna 三组入口在工程子目录，Astra 三组在工作区根目录。

| 模型 | 版本 | 整轮秒 | AU | 请求 | 首交作者净稿 | 最终工程字符 | 断网课堂实操 |
|---|---|---:|---:|---:|---:|---:|---|
| Luna Max | M | 607.7 | 170,169 | 3 | 54,639 | 54,640 | [改数后表格更新，末页讲评仍写旧数，部分反馈需滚动](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-LM/review.md) |
| Luna Max | A | 699.3 | 208,925 | 6 | 57,254 | 57,255 | [单摆角度图错，末页讲评在屏外](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-LA/review.md) |
| Luna Max | B | 202.7 | 90,023 | 11 | 2,747 | 41,557 | [初猜和三轮可回看，公平题泄题，迁移题全判对](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-LB/README.md) |
| Astra High | M | 685.6 | 170,602 | 3 | 75,580 | 75,581 | [改数和讲评联动，半程与整程画面方向反了](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-AM/review.md) |
| Astra High | A | 670.6 | 167,894 | 3 | 70,135 | 70,136 | [改答、模拟暂停续播、回顾与改数联动均过，图注略挤](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-AA/README.md) |
| Astra High | B | 931.1 | 270,552 | 28 | 首稿未保存 | 32,463 | [自行重写后六页能教完，迁移按长短判题，未模拟新摆计时](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-AB/README.md) |

最终工程字符计源文件，含机械装配，排除独立副本和说明文档。A 两次都选了旧单题入口但交完整工程，实际走自由创作。B 仅 Luna 真的使用了模板。不能将两档之间的差异直接归因于模板。

Luna B 相对 M 整轮时间少 66.6%，AU 少 47.1%，相对 A 分别少 71.0%、56.9%。首批写齐 105.2 秒、30,547 AU，作者净稿没有脚本或整段样式表，有四处行内样式、一幅 SVG。软件另装配 38,786 字符，不计为作者产能。主控首轮输入 1,359 token，A 为 1,370，M 为 1,299。正文作者输入 1,433 token，A 为 718，包含本次主控补充的长说明和可选内容接口。没有把运行时代码发给首创作者，仍有选路与上下文成本。之后七轮读取、同步改两份按钮说明与答复合计另耗 59,476 AU。

Astra B 整轮时间比 M 多 35.8%，AU 多 58.6%。作者选择自写分件。首稿 54,623 字符，文件前有说明，旧解析器整批拒收。随后主控重写、自测和另写使用说明。整轮返回字符 92,077，包含废稿与工具参数。对比中 Astra A 的课堂动作最完整。没有证据支持对所有整课强制装配。

## 实跑后修正

以下为 933d34a4f 的原稿回放，未重新实发，表内用量与评分不改。

1. 所有选项同一判定或没有判据时只记录，不再给每个预测打绿勾。选择题有区分时仍可判分。证据放回主内容侧，给作答留空间。Luna 同一作者回包的第五页从 [1031 像素](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-LB/folder-15-transfer-record-whole.jpg) 收到 [768 像素](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/replay/record.jpg)。实测素图描线、初猜回看、同页选答与排序、减弱动态。不能据此推断预测已具备证据判分，作者正文仍会泄题。
2. 将实际页数、步骤页码、推进与换班方式写入已有交稿回执，未新增模型调用。减少回读与返修的幅度未验证。
3. 新建工程有合法文件头时接收前置说明之后的原件，保留原有目标、相对路径、修改与导出检查。这是分支上的通用交付修复。[Astra 原始首稿](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/free/index.html)可直接收下 13 件，断网全程通过，预测反馈和末页标签仍有局部重叠，见[独立回放](file:///D:/Guoling-Acceptance/lesson-studio-1230/qa/swing-AB/appendix/README.md)。
4. 讲演版重开改用既有宿主重开，例题返回后让讲评重新进入可视区。Electron 构建、16 项整课集成与后加的前言退出用例、3 项工程解析用例通过。[构建与测试日志](file:///D:/Guoling-Acceptance/lesson-studio-1230/build/)
