# 让助手用一次编辑表达一组关系

[返回总方案](README.md) · [Excel 选区与试算](excel.md) · [互通现状](../GLX_INTEROP_ASSESSMENT_20261213.md)

**AI 决定拿什么作比较、读者能做什么、画面如何讲清楚。软件把同一份数据接到表、图和文字上。** 首期只在一个容器内完成。下面的编辑意图是研发建议，沿用现有工具，尚无可直接调用的绑定参数。

## 从一句话到可继续修改的作品

> 用选中的表画两根柱子，比较自由场和跟滑场。图上方写“预计独立完成（人）”。右边单独放大跟滑场的数字，改表时图和数字一起变。

以[旧印厂轮滑夜](../../creative-production/quality/round3/answer.md)为例，先给出同一份名单下两场的预计值。此时“改人数”指作者改表中预计值。让读者改报名结构、重新计算预计值属于后续试算。

| 作者的决定 | 助手交给软件的最短意图 | 软件要完成的操作 |
| --- | --- | --- |
| 自由场 60 人、跟滑场 78 人，图要同尺度 | 选中表 → 同容器柱图，按场次取预计人数 → 右侧读数取跟滑场那一格 | 已有原生表直接引用。若用户直接给数，软件只建一份数据。图和单独放大的 78 引用同一个值 |
| “草稿里跟滑场误填了 77，纠正为 78，标题别动” | 只改表中跟滑场的预计人数 | 一次可撤销修改更新引用处，保留标题、手调位置和其他对象。独立文案不按相同数字全稿替换 |
| “标题换行了，缩成‘预计完成人数’” | 只替换原题头短句 | 用标题对象路径局改，保留图和读数的引用，只看标题区域是否已能排在一行 |

**建议接在 [`project.apply`](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L122) 的插入与局改上。** 已有来源、目标和映射时一次提交，人工插入与助手共用正式编辑事务。缺的只是某列含义时只补这一项。软件维护来源版本、对象身份、布局、引用和撤销，回执只列实际改动、可续改路径和未完成项。完整信息按需回读。编辑入稿与保存到文件分别报告。

**接入 Excel 时，先允许作者明确取选区快照。** 以这份快照作为同一组图文的数据来源，原工作簿不随之改变。后续支持作者显式更新，再由助手复核受影响的结论。

**读者试算单独实现。** 作者指定“初穿人数”为输入，指定两场预计完成数、推荐场次和拨款金额为输出。助手可建议选择，软件沿[选区方案](excel.md)从同版稿逐值预计算。若后续提供相应公式表，读者离线试到 73 人仍见跟滑场 1,800 元，改成 72 人看到自由场 1,260 元。这里只改本次试算状态。支持范围外明确指出缺少哪项结果，保留能展示的内容并标为快照。

## 沿用现有入口，减少模型往返

| 已核对的入口 | 本方案如何接续 |
| --- | --- |
| [选区引用](../../../src/shared/workbench/fileContext.ts#L60)只携带定位与版本。[office.inspect](../../../src/core/tools/OfficeContentTools.ts#L54)可读共同草稿，在副本试算 | 软件从获准的来源取数。作者已选格子时沿用原选区，不让模型复述工作簿。现有副本试算不代表网页已经能算 |
| [工程文件视图](../../../src/core/projectFiles/componentPlatform/projection.ts#L449)把当前稿投影为页面、对象数据、样式和可用源码。[公开工具](../../../src/core/tools/ProjectFileTools.ts#L47)为 `project.list`、`project.read`、`project.apply` | 已知路径直接读，未知才列局部目录。拟在对象摘要中显示“数据来自哪张表、改动影响谁”。简单文字可用已读唯一短句做 `edits`。绑定值回到数据源改，共享定义与单个实例分开改 |
| [工具目录](../../../src/core/tools/ToolCatalog.ts#L258)按任务披露能力。[原生助手](../../../src/main/workbench/execution/ExecutionEngine.ts#L2481)与[受管 ACP](../../../src/main/workbench/delegation/AcpDelegationRunner.ts#L196)使用同一份[指定 Skill 回执](../../../src/core/tools/SkillTools.ts#L7) | 已知工具直用。缺定义才按名称或工具族用 `tools.load`，缺方法才用 `skills.read` 补相应章节。把最短用法放在相关操作旁，省去每轮注入完整手册 |
| [asset.search](../../../src/core/tools/HostToolServices.ts#L1301)合并内置能力、已有工程和获准目录，返回实际动作。[asset.use](../../../src/core/tools/AssetSourceTools.ts#L43)可取组件子树并填声明的业务值 | 拟增加“同尺度比较”“改数带动说明”等用途词与按需小样。简单创作只给数据和表达关系，软件排版。精细创作可只借一个部件，自己安排图形、构图和交互，继续用 HTML、SVG 或 Source。无匹配可直接原创 |
| [view.observe](../../../src/core/tools/ViewObserveTools.ts#L5)看真实画面，可截局部。[view.check](../../../src/core/tools/ViewActionTools.ts#L59)能在一次调用中输入、点击并看实际结果 | 标题换行只看受影响区域，首个试算可切换晨练目标 10、15 并核对对应输出。回执已有同版结果就复用。要证明离线可用，仍需打开导出的网页断网操作。无需为普通改稿逐页派评审 |

## 何时才用工作流

单处插入或局改直接执行。完整新作沿原有策划约定推进。助手的普通 [`workflow` 计划](../../../src/core/tools/WorkflowIntent.ts#L141)可用 `output.slides` 让软件把呈现脚本装配成 GLX。需要分工写正式页面时，[预设 `creation`](../../../src/main/workbench/execution/creationWorkflow.ts#L126)按目标路径交给制作任务，随任务带入制作参考，局部返修用 `edit-content`。同一组数据和图文交给同一制作任务，父助手无需抄回子稿。[可视工作流画布](../../../src/shared/workbench/studioPlan.ts#L4)当前文件节点为 HTML、DOCX、XLSX、PPTX。将来增加 GLX 节点也应调用同一编辑与交付实现。

## 为什么先做这一步

[第三轮对照](../../creative-production/quality/round3/README.md)中，Luna 开了取数选项却没有写引用。Astra 的原画和表格在[事后复用](../../creative-production/quality/round3/implementation.md)时，紧凑创建参数从估算 14,917 降到 5,941 Token。前者说明只给开关容易漏接，后者只证明旧稿表达可以缩短。优先看一次改数还需补几处、是否保留手改、模型为找到和使用能力多跑了几轮。[累计输入、缓存、输出和返工](../../creative-production/quality/round3/metrics/overhead.md)应分开看。以上为既有证据，尚未实测新方案的耗时、费用或创作质量。
