# 通用架构与专业工作流边界 · 第一阶段

2026-12-29 · [实测约定](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/protocol.md) · [来源与构建目录](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/snapshot.json) · [候选产品差异](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/finalBuild.patch) · [实际请求分账](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/audit.json)

**保留边界修复，未取得整件性能收益。** B 四题原件的主操作和手改通过，额外存档一次读空，补证正常。相对 A，主会话少用 31.98% AU，整件合计多等 17.740 秒，多用 5,052.50 AU。真实菜单、供料和操作归属变得更清楚，尚未证明复杂任务会稳定委托或更快。停止于第一阶段。

## 范围与取舍

- [普通入口](../../../src/main/workbench/execution/ordinaryEntry.ts)保留少量定位后直改、首发委托和明确选择操作。主会话收到同页选区可随原话交作者的提示。作者仍可拿原图和当前稿。动画取帧、专业复看、参数和实现保持原样，后续由独立分支负责。按实际可用性列出 run 和有具体未知时可用的开放探索，不增加新工具、路由请求、关键词或次数门槛。
- [材料入口](../../../src/main/workbench/execution/presetEntry.ts)负责表格、PDF、图片、工作簿的首次摘要、可见菜单、扩展动作和显式参数匹配。表格查行保留，完整简报和 PDF 不再被通用入口追加文件查读。仅固定局部选区时保留对应的文档操作，不为多文件作者假定整份原件。按需加载及原来的授权仍可用。CSV 内联导入说明由[原件上下文](../../../src/main/workbench/execution/sourceContext.ts)共用。
- [执行引擎](../../../src/main/workbench/execution/ExecutionEngine.ts)保留版本、授权、实际执行、保存与结果接续。材料编译从预置入口取得。首次候选、补选缺口和部分交付后均明确继续尚缺的目标，避免默认要求主会话自行实现。按名增加读取等能力后仍保留已提供的工作流，明确选择完整编排时才替换它。原有一次性目录仍只展开一轮。
- [GLX 绑定](../../../src/main/workbench/execution/workflowExecution.ts)按照计划保存与创建目标的实际关联决定初次保存归属。[交付模块](../../../src/main/workbench/execution/existingDelivery.ts)判断能否按照原提交重试拒绝的离线导出。移除通用引擎对具体节点后缀的判断。未改变覆盖权限与未知副作用处理。
- [网页差异](../../../src/main/workbench/execution/htmlPageChanges.ts)同时给出文字和变更通知是否完整。跨轮更新不再比对两句中文提示，外部 ACP 沿用原文。没有变更缓存算法、模型档位、专业作者交稿策略或复检要求。

## 实测方法

A 固定开工时的主线 `ac120b2f2`，已包含上轮报告之后的缓存、回执和重复写入修复。B 仅叠加本次产品差异。两版从隔离源码构建，原始历史构建各自运行。每题三版使用同一底稿、要求、权限和内置订阅 `gpt-6.2-sol / high / default`，各自新工作区、新会话，场景准备好后同步放行。每格一次。两轮海风保留同一会话，静态题用真实鼠标框选。没有强制选用直写或委托。计量与断网独验分别进行，模型不会收到独验结果。

AU 计未缓存输入 + 缓存输入 × 0.05 + 含推理的输出 × 5，只用于对照。主会话占比、工具次数和请求数量用于归因。桌面窗口隐藏，实际点击到交回包含宿主等待和观察开销，尤其是保留持续取景的测量。静态题点击后释放连续取景。小样本无法估计稳定速度、路由概率或服务端缓存收益。各题历史强版按场景选择，不能拼成一个历史产品版本。

## 同题同档实测

每格为交回秒数 / 全部角色 AU / 请求数。海风从首点到两轮结束，其他题从点击至交回。历史组均在本轮实发。

| 题目 | A 当前 | B 候选 | 独立历史组 | B 相对 A |
|---|---:|---:|---:|---:|
| [海风连续两改](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/sea/metrics.json) | 15.524 / 6,448 / 4 | 14.441 / 6,492 / 4 | S 10.574 / 2,394 / 2 | −1.083 秒，+44 AU |
| [静态选区改色](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/static/metrics-ABH.json) | 10.104 / 4,002.30 / 3 | 9.686 / 3,773.65 / 3 | H 16.728 / 13,765.10 / 4 | −0.418 秒，−228.65 AU |
| [松林再盖一枚](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/post/ledger.json) | 31.632 / 17,120.90 / 6 | 42.109 / 20,527.75 / 7 | D 83.889 / 36,896.05 / 9 | +10.477 秒，+3,406.85 AU |
| [渡灯退一步](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/metrics/README.md) | 65.663 / 24,882.65 / 5 | 74.427 / 26,712.95 / 6 | H 76.476 / 22,468.95 / 3 | +8.764 秒，+1,830.30 AU |
| 四题相加 | 122.923 / 52,453.85 / 18 | 140.663 / 57,506.35 / 20 | 分题选择 | 等待 +14.43%，用量 +9.63% |

[逐发归属](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/audit.json)核对三版合计 56 发、56 次派发，全部有用量，共 185,484.30 AU。A 全部由主会话完成。B 主会话 16 发 35,679.40 AU，作者 4 发 21,826.95 AU。B 相对 A 多用 1,514 个未缓存输入、9,470 个缓存输入和 613 个含推理输出。折算后分别多 1,514、473.50、3,065 AU。不能从这里推断是某一句提示导致了选路或推理量变化。

### 轻量直出

[海风实发](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/sea/runs/point/initial-ABS-0/launch.json)使用同页未存署名，先点选标题再改颜色。A、B 都是首发直接写、同版机械观察及主会话短答，两轮没有委托、扩展、补读或返修。B 的第二轮比第一轮结束早 2.013 秒点击，0.542 秒后实发。S 用 [ce4c6637c 的原始快速构建](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/sea/history.json)，每轮一次原文直交，没有写后模型复检。[六份阶段存稿断网读回](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/sea/offline.json)均通过，包含未存署名。

| 版本 | 首次可再编 | 二改点击至实发 | 二改点击至可再编 | 首点至两改可再编 |
|---|---:|---:|---:|---:|
| A | 5.102 | 0.657 | 5.301 | 11.894 |
| B | 5.134 | 0.542 | 5.424 | 11.972 |
| S | 3.968 | 0.894 | 4.352 | 9.730 |

B 两次可再编辑合计时点比 A 晚 0.078 秒。交回略快，体验接近。S 更快且成本更低，保留目前复检要求。

[静态题](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/static/criteria.md)在同页放两个相同橙色圆点，先手改署名不存，再真实框选右侧。三版均只把目标改为 #2563eb，[断网截图和颜色取样](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/static/offline.json)通过。A 的 [实际输入](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/static/runs/static/A/sol/A/initial/author.jsonl)有代码动画说明，B 的 [输入](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/static/runs/static/B/sol/A/initial/author.jsonl)保留原图和交接提示，去掉专业复看说明。两组均四项工具，读一次、直写、短答。H 采用此前同页带图改色成功的 c02e62335 构建，首发 14 项，额外观察一次。该题为新增静态场景，没有既往同题排名。

### 松林与渡灯

[松林独验](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/post/review-post/verdict.md) · [解盲](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/post/review-post/key.json) · [同一滚动位置对比](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/post/review-post/same-scroll/report.json)。空封禁用、重复雪狐、超额拒寄、退章后再盖当前末枚、清空、恰好七枚寄出及下一封均通过。B 为 k，手机按钮 97×44，放在底部操作区，初始屏需滚动。A 为 m，70×44，D 为 r，64×44，均在选章处首屏可见。手机滚动至同一位置后均可就地完成 4→8→4。B 保持原稿操作区高度，首次发现按钮稍难。D 为历史强版 da5293192f70，写盘成功，[界面](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/post/runs/D/sol/A/quick/terminal.png)显示退章结果未验证，终态 partial。末答声称已测，独验通过不替代当次回执。

A 和 B 都选择主会话修改，均未展开目录。A 四次读用 9.544 秒，B 五次读用 18.809 秒。B 在查原有事件和控制区后，又定位样式、隐藏状态和图标，最后一次搜索 7.267 秒、3,978.25 AU。B 写稿单发 14.181 秒，略快于 A 的 14.809 秒。多次读取主要发生在写前，不能据次数将其一概判作无效。精简菜单仍允许主会话自己研究作品。未使用候选流程库的普通网页，不能据此判断修改部分复用提示的收益。

[渡灯独验](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/review/quality.md) · [解盲](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/metrics/lamp/key.json)。A 为 r，B 为 u，H 为 s。H 采用 [c5ebd58c3 加当时矮屏提醒的独立原构建](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/historical.json)。三版在 1366×768 和 390×844 触摸仿真均保留原 2/7、招牌、落款和色彩。空档、连退、刷新禁退、离岸禁退、到岸重开和重来均正常。三个撤销按钮均完整可用，A 61×32、B 68×44、H 55×21。松林和渡灯[六个工作区](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/originals.json)均只改 index.html，其他来料未改，没有增删件。

**额外存档有一次未解释的异常。** B 的[独立鲤鱼灯记录](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/review/other-progress-u.json)中原稿已存 3/7，关闭换稿后原始 localStorage 值为 null，显示零。成品沿用原键和加载逻辑，未见删除存档。仅增加页面启动前的只读记录，[复核](file:///D:/Guoling-Acceptance/harness-boundary-stage1-1229/light/review/other-progress-observed-u.json)确认启动前已有 fish，随后 3→8→3，刷新仍为 3。首次没有脚本启动前记录，无法归因。不能宣称所有存档一次通过。

渡灯 A 两读后直写，保存后再读一次，B 首发委托，作者三读一次交九处修改，主会话看回执答复。H 一次委托，作者一读交回，未做主会话写后复检。A、B、H 实际可再编辑时点为 46.184、70.463、75.548 秒。B 保存前比 A 多 23.311 秒，保存后从 24.295 降到 9.748 秒。作者末次交稿 50.063 秒、15,422.35 AU，占整题 AU 的 57.7%。B 保留了作者自主实施和主会话轻量收件，等待和成本都高于 A。

## 机械验证和边界

- 在冻结 A 的隔离副本复现 PDF、完整简报多带 file.read、单元格选区带出多文件创作入口。改后对应真实引擎测试通过。图片规格、PDF、表格及原表版本变化验证复用现有集成用例，没有另发真实模型。
- [混合交付用例](../../../tests/integration/builtinTableWorkflow.test.ts)的原模拟在只展开一轮的目录结束后仍发送未提供的操作。按原约定显式按名选后续三项，补充目录收回、已选工具与原工作流共存断言。保留审批、手改、站点、演示稿和清单验收。手改缓存、选区原图、作者复核、局改回执、候选补选、GLX 保存和拒绝后重试均有定向覆盖。
- 早期并行验证中署名和工作簿有超时，隔离后相应用例通过。单独冷启动 JSON 制表用例两次超出其五秒限制，按原文件顺序先运行现有建表用例后，该项 3.747 秒通过。未放宽时限，首次启动耗时仍需单列。TypeScript、隔离构建和改动文件差异检查通过。隔离构建无 Git 元数据、临时目录回收器日志轮换有占用提示，产物、请求账本及独验文件均已取得。
- 只做相关验证，未跑全库，未测实体手机。未变更工作流外部授权、模型配置或预设质量要求。没有开发代码动画、更新体验包或发行。

## 下一阶段建议，等待确认

优先用渡灯保存前的作者逐发记录，分清原稿读回、定位表达、实际创作和推理成本。以松林检查已有定位能否被真正执笔者复用，避免主会话展开研究后再委托。一次只改已证实的无效工作，保留原文扩读、必要推理、轻量直改和写后复检。额外存档若再现，先把换稿前、启动前和应用加载后的原始值对齐，再归因。没有证据支持强制委托、按次数分流或新增审稿角色。
