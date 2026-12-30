# 开发状态

2026-12-30 · [创作工作流](HARNESS_REFACTOR.md) · [下一动作](NEXT_EXECUTION.md#active-frontier) · [交接说明](NEXT_EXECUTION.md#launch)

## 接手现场

**[探究工坊一题三组](benchmarks/atelier-flow-1230.md)** 分支能选中并装配工坊，但实际作品在自编界面中重画了图表和舞台。精准局改沿用通用能力。整组时间与用量不能归因为模板收益。

**[整课与元模板六组对照](benchmarks/duet-1230.md)** 首轮 18 件齐，12 件分支稿均自编，无法归因模板。Luna 主线 18.83 分，固定组 17.83，元模板组 16.17。第二轮预选只在隔离环境启用。

**[课件互动与真实使用](benchmarks/bridge-1230.md)** 仅互动课件分支。前三题五对完整数据均分持平，但可直接授课由 5 份降至 4 份。Luna 三份都交自由稿，时间增加 18.1%，用量增加 21.7%。Astra 的两份高分稿用全屏自编界面接管，不能当作模板效果。修订回放与新增实跑分开计。

**[元模板实测](benchmarks/ensemble-1230.md)** 仅互动课件分支。16 格正式实跑有 15 份交件，另有一份独立诊断。前三题 Astra 合计节省 70.7% AU，评分有回退。Luna 计入返修多用 35.5% AU。两份新纸本稿，没有完整动态场景自动命中。

**[探究工坊](benchmarks/atelier-1230.md)** 在互动课件分支内把双组观测做成动态实物、预测、图上选段和学生举证。第二轮两名评审均偏向新装配稿带探究，Astra 独立稿全图更易读。五页自编稿曾丢预测导致反复读回，修复后已用原稿实操，未重测该路径成本。

**[双轨探究](benchmarks/plotter-1230.md)** 已接入互动课件分支，未合主线。Luna 水温课交 212 字符，整轮 21.7 秒、6,796 AU。未参与调试的印数课交 173 字符，66.9 秒、21,230 AU。均未手写控件。后加等长换段挑战以原稿回放验证。Astra 独立稿和记录仪各有长处，不能推断模板普遍优胜。

**[课堂推进与轻量选配](benchmarks/course-paths-1230.md)** 已接入互动课件分支，未合主线。7 堂离线课共 44 个场景，支持板块续讲、线性、分支剧情、任务地图、实验台和证据调查。扩容测试保持作者工具大小不变。真实委托存在自写和断流，不能把主控选中形式当作软件完成装配。

**[整课预编排与六组实跑](benchmarks/lesson-studio-1230.md)** 已接入互动课件分支。四套六页样课验证动态、教学推进、离线与 GLX，几何课作者稿无脚本或样式。同题对主线，Luna 少 66.6% 时间和 47.1% AU，教学出现误判；Astra 自写首稿被拒后重写，多 35.8% 时间和 58.6% AU。两处已修，有原稿回放，未重测全轮收益。保留自选，不合主线。

**[同屏探究改成手绘黑板](benchmarks/inquiry-board-1230.md)**，软件固定插画、板书、排版与讲评。主控自选后，作者提供教学内容及必要的特殊互动。Luna Max 同题末次实跑自动装配，零自写 CSS、按钮及脚本，57.3 秒、16,699 AU。此前一次整页退出、一次漏标返修一并保留。仅互动课件分支，未合主线。

**同屏探究可一次交正文并按需装配单题讲评**，见[五版实跑与样张](benchmarks/inquiry-light-1230.md)。Luna Max 自选后一稿交完，零自写 JS。三分之一看图题与旧模板相比，首稿 156.3 → 56.7 秒，43,686 → 16,294 AU。盲验后另以同稿验证手机讲评保留三图、重来恢复题干。单题结论，未合主线。

**同屏探究已接入互动课件分支**，见[两轮四组实跑](benchmarks/inquiry-1230.md)及[本机八份原件](file:///D:/Guoling-Acceptance/inquiry-1230/打开实跑课件.html)。第二轮找钥匙中两档均自行交正文，Luna 时间降 30.0%、折算用量降 25.3%，Astra 分别降 38.8%、38.4%。Luna 核心互动接近，选中与对错标志仍冲突。首轮自行车有效装配为零。保留自选与自由整页，不合主线。

**互动课件同题复跑** 见[首稿、试课、续改和成本](benchmarks/lesson-flow-1230.md)与[本机作品](file:///D:/Guoling-Acceptance/lesson-flow-1230/看实跑作品.html)。按是否需要实操交接，材料已齐时省去重复查目录。科学局改取得双降，数学仍未胜过历史强版。地理 Sol 比主线快 1.5%、多用 0.1%，改表后讲解仍沿用旧数。Astra 首稿断流。保留独立分支，未合主线。

**互动课件独立分支** [工作流与实课对照](benchmarks/interactive-courseware-1230.md) · [离线作品](file:///D:/Guoling-Acceptance/courseware-1230/交付/作品对照.html)。分支 `feat/interactive-courseware` 从 `a7594b858` 分出。复用普通制作委托，串起原稿、课堂材料、同版交付与学生操作。英语和语文的两轮总投入有下降，地理投屏课有反例。未合并主线，未更新体验版，与代码动画分支独立。

**[通用作者断流接续与委托供料](benchmarks/lite-recovery-1230.md)已收口，等待用户确认。** 文本链路在 900.53 秒断开时仅空闲 67 毫秒，具体断开方未知。纯生成作者保留未交稿片段，本轮可精确接续一次。独立模拟断点、真实 Astra 余文验证通过。新题[三份借阅周报](file:///D:/Guoling-Acceptance/lite-recovery-1230/交付/作品对照.html)均通过桌面和手机模拟离线操作，交付后零返修。改后果铃 308.51 秒、80,182.40 AU，较开工冻结版少 60.53% AU，较原生少 42.70% AU。节省主要来自大依赖按需读，单题不推断普遍提速。未重跑长稿，未发体验包。

**[Astra xhigh 双题实测](benchmarks/astra-general-1229.md)已收口。** 冻结 `4fd737061`，仅做实验。[四份离线作品](file:///D:/Guoling-Acceptance/astra-general-1229/交付/作品对照.html)均可打开。含返修，果铃游戏比原生快 37.16%、少 40.05% AU，两款均实走五章至结局。课件含中断、续作和修讲评慢 21.36%，一次断流用量未知。两题各做一次，尚无普遍提速或质量领先结论。

**[通用架构收口与 1229 本机体验版](benchmarks/harness-closeout-1229.md)完成，等待用户确认。** 单页自动引用不再改变长稿全文或索引选择，共用 read 声明补明查词参数限制。[独立体验包](file:///D:/果铃体验版-1229/启动果铃体验版.lnk)通过改字、保存、重开和离线导出。相同编译产物的隔离源码应用两组新题共 14 发全部计量。种子首创、手改后直改标题、添加豌豆和集市分件加独立页均可用。两次首创等待约 257 和 441 秒，旧工具测试另有 40 项失败。未更换旧版、未发行，动画仍归独立分支。

**[通用架构边界第三阶段](benchmarks/harness-boundary-stage3-1229.md)结束，等用户确认。** 作者可分段读长样式，单次搜索共用重叠原文，主会话保留轻量直出和按需委托。四题按相同页面引用，F 等待 −9.34%、全角色 AU −3.53%；松林换冷开样本则总 AU +11.80%。渡灯与海风提前可改，松林退步。中途转交已实见但重读明显，F 改分值题五读直写。121 发全计量，受控松林 D 子任务等待额外命令审批时停止，无交件，不重放。未动动画分支，未发行。

**[通用架构边界第二阶段](benchmarks/harness-boundary-stage2-1229.md)结束，等待确认。** 保留作者短引文、并读和发现联动后用既有委托传位置，自动附原文两试都重读，已撤回。最终 F 四题异时单组对本轮 A 合计等待 −9.61%，主会话 AU −65.67%，全角色 AU −3.20%。渡灯收尾更快但可再编辑晚 4.619 秒，松林慢 3.428 秒且更贵。轻量直出及手改、存档可用。含对照和撤回试验合计 94 发均已计量。未验证自然中途转交率，动画归独立分支。

**[通用架构边界第一阶段](benchmarks/harness-boundary-stage1-1229.md)已结束，等用户确认。** 材料预置负责自身菜单和编译，补读保留已有工作流，选区提示收短，交付归属和变更通知完整性回到产生事实的模块。四题三版 56 发均有计量。候选保留海风两次首发直写和渡灯自主委托，较开工版主会话 AU 下降 31.98%，整件合计慢 14.43%、总 AU 增加 9.63%。渡灯 3/7 另存档首次读空，加入启动前只读记录后通过，首次原因未明。代码动画后续只由独立分支接手。

**[主会话与专业工作流分工第二阶段](benchmarks/harness-main-stage2-1229.md)完成，等待确认。** 现有单页带图委托可把选区与原稿交给实际作者，作者按需复看已保存同版动画。狐狸换位、只问不改和落脚均通过。最终落脚题 4 发 33.523 秒，主会话只委托与答复，作者含复看 10,756.60 AU，较历史 H 少 81.78%。轻量两改仍首发直写，慢 1.715 秒、多 58 AU。后台持续取帧影响等待，未证明普遍提速。112 发中开发前 A 有 1 发连接中断、用量未知，未重放。未更新体验包。

**[主会话与专业工作流分工第一阶段](benchmarks/harness-main-stage1-1229.md)完成。** 保留原有自然分工、轻量直出和同版复检。局改回执补足首尾，文件补证沿用短上下文，作者随稿说明关键行为和保留依据。未采用扩大委托倾向的两版提示。海风两轮直接写，松林主会话修改，渡灯一次委托后直接收件。三题首交均通过，较开发前主会话 AU 少 42.59%，全程合计慢 31.975 秒、多 4,327.30 AU，主要差在渡灯交稿前。含历史与候选共 87 发均计量，未更新体验包。

**[交稿复检第二阶段](benchmarks/harness-review-stage2-1229.md)完成。** 同页连续新要求可在上轮保存后的复检期间提前生成，按序写入。已有网页局改后主会话收到同版页面状态与预览来源。海风两次首发直写，二改实际发出从 1.723 降到 0.433 秒。松林保住原稿可见范围，多 7.485 秒和 4,060.90 AU。渡灯当前版误把隔离页当用户现场，改坏空存档初态，最终版通过空存档、两种旧进度与矮屏独验。共 108 发均已计量，尚未证明普遍提速降耗。未更新体验包。

**[交稿复检第一阶段](benchmarks/harness-review-stage1-1229.md)完成。** 保留主会话首发直写。交件时按实收回执答复，排队的普通单页新要求在前件已结清时恢复直出。海风两改均直写，首改 4.430 秒可再编，串行复检使全程从 8.979 增到 17.343 秒。松林首次答齐，38.905 秒，当前版含补问 50.765 秒。两题 47 发均已计量。本轮未扩展自动观察或更新体验包。

**[多文件交付第三阶段](benchmarks/harness-delivery-stage3-1229.md)已完成，等用户确认。** 分步导出按同轮入口与版本补回原稿保存事实，货单复核只增加「已保存 orders.js」一行。未增加工具、模型轮次或授权，未改终态判定。原底稿本地复核与定向集成测试通过，无模型实发。

**[多文件交付第二阶段](benchmarks/harness-delivery-stage2-1229.md)已完成，候选未合入。** 两题合计少用 22.61% AU，等待增加 11.97%。把手两稿实操通过。改货单分件与副本正确，但多等 9.742 秒，曾发现分步导出末答遗漏先前的原稿保存回执。新增 14 发全部已结。保留原有供料策略。

**[多文件交付第一阶段](benchmarks/harness-delivery-stage1-1229.md)已完成。** 主会话直改与委托作者共用冲突另存，拆开交稿时刷新已改关联件，离线页按写出回执直接打开。货单一次发送 3 发、16.524 秒、37,462 AU，三发已结。原稿及交付副本双端验收通过，原路径旧页未改，状态 partial。

**[修订方案第五阶段](benchmarks/harness-revised-stage5-1229.md)已完成。** 松林与货站五项修改按实际新版首交 2/5，补答一次、返修两次。货站新增把手的离线页在交付副本，根目录仍旧。有效含修 40 发、308.501 秒、252,636.75 AU。计入中断与隔离对照共 50 发，雪狐首次第 4 发用量未知，不重放。减少关联源码的对照在货单题上节省费用，首交遗漏扩大，未合入。

**[修订方案第四阶段](benchmarks/harness-revised-stage4-1229.md)已完成。** 只给受委托修改独立 HTML 的作者增加一句同屏提醒。渡灯撤销题首交合格，较上阶段相同底稿含修 9 → 5 发、71.341 → 74.656 秒、38,295.15 → 28,006.55 AU。少一次用户返修但未提速。新增 5 发均已结，未扩大预览或自动返修，未替换体验包。

[修订方案第三阶段](benchmarks/harness-revised-stage3-1229.md)采用两句分工和交付说明，不改工具和保存流程。渡灯独立同稿两题含一次布局返修，14 → 12 发，118.396 → 101.702 秒，54,622.35 → 51,944.30 AU。主要收益集中在改价，撤销含修仍较慢、较贵，主会话承担更多阅读和写入。小船本地回放未重现上次 39.615 秒等待，原因未定。海风与渡灯合计实发 29 次均已计量。

[修订方案第二阶段](benchmarks/harness-revised-stage2-1229.md)主输入框和元素卡只留“发送”，沿用 write 与单作者 produce。海风同题改色 2 → 1 发，仍比旧专用入口多 600 AU。点选标题只讨论和换成互动动画均通过。渡灯两边均需一次桌面布局返修，含修 20 → 14 发，171.533 → 131.499 秒，72,930.45 → 59,354.90 AU。主会话工作量上升，旧文复写未减少。该阶段 45 次实发，海风一笔响应头前中断，用量未知，未重放。

[修订方案第一阶段的历史对照](benchmarks/harness-revised-stage1-1228.md)保留旧专用入口的结果。渡灯当时普通发送含返修 145.203 秒、54,981.90 AU，保存后 0 发。旧版撤销轮有一次传输中断，用量未知，后续通过独立消息完成。保留原账，不重放。

**创作 Harness 已合入 `main`，后续在 `D:/果铃工作台` 开发。** [收口与复现](benchmarks/harness-closeout-1228.md)列出提取内容和取舍。合入点 `5b3969d9a` 已在主线构建，触摸试用和未发送草稿通过离线实测。两条研究线、中间整合版及前两批开发工作树已经撤除。[历史基线](file:///D:/Guoling-Acceptance/harness-baselines-1228/README.md)可独立于这四棵工作树使用。

[第三批第五阶段和五阶段取舍](benchmarks/harness-third-stage5-1228.md)已完成。《潮汐调度室》真实交接、软件汇合、手改旧档、局部返修和独立交件通过。并行比同节点串行首创快 44.04%，比单作者首创只快 5.63%、多用 67.11% AU。相对单作者全程含修慢 38.56%、多用 74.94% AU。同稿预读没有少发请求。保留单作者按需读，仅修正嵌入预览自动聚焦提示的级别。未更换体验包，等用户决定。

[第三批第四阶段](benchmarks/harness-third-stage4-1228.md)已交付[本机体验版](file:///D:/果铃体验版-1228/启动果铃体验版.lnk)。工作台手改、点选交给外部 Codex、保存、冷开再改和断网交件通过。冷开回到未连接的果铃 AI，未迁移登录。外部通路单轮 94.585 秒含四次授权等待 45.125 秒，不能用来评价内置流程。窄屏木牌落款难辨。用户体验和实体手机待验。

[第三批第三阶段](benchmarks/harness-third-stage3-1228.md)已完成。《渡灯小铺》两端从首创到三次修改、重开和独立交件通过。果铃保留未保存的文字和填色、旧亮灯进度。首创早 54.336 秒，续改累计晚 79.841 秒，整体多等 4.16%、少用 9.17% AU。浅色木牌上的手改落款难读。

[第三批第二阶段](benchmarks/harness-third-stage2-1228.md)已完成。松林两件首稿双端可用，反馈提示省时省量，直接点章仍看不全。货站共用原件版少一次补牌、少改一处，但含修及续改共多 47.624 秒、13,445.85 AU。两条试验提示均未设为默认。

[HTML 预览存档已修复](benchmarks/preview-progress-1228.md)。《极光邮局》在工作台连续两次换版保留进度，两个同名同内容的文件各自读写。切回、关开文件、重启客户端和未命名稿首次“保存并关闭”通过。未发行或替换日常安装。

[第三批第一阶段](benchmarks/harness-third-stage1-1228.md)保留当时的失败记录及成本。主线点选改字、改色均在 6 秒内可继续编辑。分块与重开都未带来作者跨轮首发命中。试验入口和软件回执未设为默认。

### 12 月 27 日及更早的现场

**[默认创作与实发对照](benchmarks/workflow-first-1227.md)产品源 `3774f6c62d40`。** 普通入口提供写、读、运行和一个按名取用的专业扩展入口。宿主按有效版本保存、装配、交付和执行已选操作。保留单件直交和作者明确交出的局部探索。未发布或替换日常安装。

两题首创及续改最终同档。分件首版在手机仿真裁切，计入返修后，四项合计比原生 Codex 多用 37.44% 创作时间、10.91% 含缓存估算积分。仍有反复看目录、重读、跨委托重新取材和桌面预览漏验移动布局。[逐轮实发及实物](file:///D:/Guoling-Acceptance/workflow-first-1227/named/实发对照.md) · [早前中断请求](#已结请求不重发)。最终批次已结，不重发。

[前版普通创作预编排](INTERACTIVE_CREATION_PLAN.md#prearranged)产品源 `93414ba4a50d`。[当时的逐层实操、同档盲验和发布判断](benchmarks/default-prearranged-1227.md)。

[Windows x64 便携候选](file:///D:/果铃工作台/output/default-1227/rc/candidate-93414ba4a50d/guoling-workbench-portable-0.0.1.exe)与[本机验收范围](benchmarks/default-prearranged-1227.md#rc)。16 项制品检查通过。最终构建实发《把大海挂到天上》两端同档通过，首创仍有重复查读和初稿后缓存输入下降。《一船茶，一船灯》果铃第 19 发结果未知，缺独立页，见[对账边界](#已结请求不重发)。两题不足以证明稳定优势或全部发布条件满足。未签名、未发布、未替换日常安装。

[上一版轻量创作任务包](benchmarks/lightweight-1227.md)产品源 `3ab48b96a679` · [当时的 Windows x64 便携版](file:///D:/果铃工作台/output/light-1227/rc/candidate-3ab48b96a679/guoling-workbench-portable-0.0.1.exe) · [本机成品实操和边界](benchmarks/lightweight-1227.md#rc)。

**[上轮联审任务包](INTERACTIVE_CREATION_PLAN.md#work)产品源 `61ce8a98a454`。** [上一版 Windows x64 本地便携版](file:///D:/果铃工作台/output/prearranged-1227/rc/candidate-61ce8a98a454/guoling-workbench-portable-0.0.1.exe) · [逐层实操与交付判断](benchmarks/prearranged-1227.md) · [同模型同档等质对照](benchmarks/prearranged-1227.md#pair)。仅供本地验收，未签名、未对外发布或替换日常安装。

普通写稿没有明确结束信号时允许继续。果铃按实际依赖接稿、自动观察更新、保留未存手改，按作者已有选择保存、导出与回看。拒写和换名看实际版本与绑定。工具、玩法、分工、检查和结束时点由作者决定。第一层实测与领域动作通过，未新增细分包。区分固定响应验证的机制、真实作者的选择和交付件能否操作。

两道 Astra High 新题均首版等质。上一构建《留一格给灯塔》创作用时和含缓存估算成本基本持平。最终构建《泥岩侦探社》创作用时多 6.48%，估算成本少 11.41%。没有证据表明复杂首创已稳定提速。最终包用真实 ACP 订阅完成《山坡巡灯站》，内置连接在全新隔离目录需重新登录，成品内置会话用固定回复验证。预览卡仍可能把独立页的版本显示得像原稿，详见[验收范围和保留问题](benchmarks/prearranged-1227.md#rc)。已结束的创作、续改及对照均不重发。

此前长程开发的[候选 2](file:///D:/果铃工作台/output/longrun-1227/candidate-2/guoling-workbench-portable-0.0.1.exe)及[当时的发布判断](benchmarks/interactive-longrun-1227.md)保留备查。含外置媒体的 GLX 网页请带完整媒体目录或交付 ZIP。未测实体手机。

此前 Astra High《露珠剧场》两组同等达标，果铃作者耗时多 6.4%，含准备及独验的有效工作时间多 10.3%，同费率估算积分少 6.4%。原委托已结，不自动续发或发行。

### 前批记录

**[第六批](INTERACTIVE_CREATION_PLAN.md#batch6)已构建，[启动果铃工作台](file:///D:/果铃工作台/output/interactive-1226-batch6/启动果铃工作台.cmd)。** [无生成总时限的同题对照](benchmarks/interactive-comparison-batch6-1226.md)中，两组均交齐两题。果铃《照花窗》作者耗时多 29.6%，估算积分高 2.9%。《渔歌鲜集》作者耗时少 26.6%，积分低 21.8%。本轮果铃 32 次响应全部收齐，实际协商到 HTTP/2。首创作者仍选择串行，导出后的自检与收尾花了 153.84 秒。两题不代表稳定故障率或整体收益。未发布。

[第五批](INTERACTIVE_CREATION_PLAN.md#batch5)保留于[此前的试用入口](file:///D:/果铃工作台/output/interactive-1226-batch5/启动果铃工作台.cmd)。[同题实测](benchmarks/interactive-comparison-batch5-1226.md)分别看多文件首创、同稿续改和单页首创。按需提供大型脚本、按实际依赖传稿、核对手改和离线导出。保留作者自选技术与分工，未发布。

《灯船夜航》两组同等达标，果铃作者用时少 33.3%，含启动和独验的工作时间少 9.3%，标准档估算积分少 35.6%。《拾味冰铺》果铃中断，原生通过。《萤火晚安》两组到时停止，原生磁盘页可玩，果铃磁盘页缺交互，[未存修订](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/diagnostic/short/receipt.json)另验可玩。停止的委托不续跑，不能据此声称整体提速。

[第四批](INTERACTIVE_CREATION_PLAN.md#batch4)保留于 [旧试用入口](file:///D:/果铃工作台/output/interactive-1226-batch4-trial/启动果铃工作台.cmd)。连续返修、缺交结算、固定稿手改与末帧检查见[离线验收记录](file:///D:/Guoling-Acceptance/batch4-1226/report.md)。该批未实发、未发布。

[第三批](INTERACTIVE_CREATION_PLAN.md#batch3)保留于 `output/interactive-1226-final`。当时聚焦回归合计 676 项通过，含首轮超时后复核的 3 项，另 1 项素材回放未启用。受控 3+1 峰值 3。

[实发与断网报告](file:///D:/Guoling-Acceptance/batch3-final-1226/report.md)记录首轮仍展开工具，随后自选 3 作者并行。第 5 发传输中断，只有入口和数据落盘，桌面与竖屏均不可玩，未导出。禁止重发。

**[第二批第 2 轮已签收](file:///D:/Guoling-Acceptance/batch2-eval-1226/review/03-Antigravity-结论.md)。** `7aa6a26f6` 的试用入口保留在 `output/interactive-1226-batch2/启动果铃工作台.cmd`。已打开的依赖先保存，再凭磁盘版本回执衔接入口刷新。末步未验证时，前置步骤命中也不能判整批通过。见[修订说明与证据](file:///D:/Guoling-Acceptance/batch2-eval-1226/review/02-Codex-修订说明.md)。

联审第 1 轮新增实发为零。此前唯一实发《转角风筝铺》在第二次依赖刷新时跳过合并交付，后续分步完成，2 步检查通过。原件和独立页均通过断网独验。[原始实发与联审前回放](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/report.md)保留。两次补修均只做离线验证，未发布。

**[第一批](INTERACTIVE_CREATION_PLAN.md#batch1)保留。** `output/interactive-1226-batch1/启动果铃工作台.cmd` 对应 `eab186857`。开发收口时只用离线模拟回复，后续三题定向实发已单独评审。

**交互内容首版本机可试用。** [实物、构建和计量](benchmarks/interactive-creation-1226.md)覆盖《叠光工房》从普通聊天、材料、四文件创作到未存手改、AI 续改、冷开再交，以及外来 Canvas 工程《潮线灯港》的跨文件编辑、保存与交付。默认通用预编排，交互内容创作只补可选能力。[Astra 三组盲测](benchmarks/interactive-creation-1226.md#astra-三组并行盲测)中，同稿续改和外来工程《借光》均通过，首创三组都在 300 秒截止时缺少可用入口。尚未验证普遍提速、真人真机或作者自主发现未知缺陷并完成返修。未对外发行。

以下保留开工前基线，当前实测范围以上述交付记录为准。

| 已有证据 | 开工前的待核项 |
|---|---|
| [同稿交接](benchmarks/creation-handoff-1226.md)中，预约单和装船游戏完成首交、局改和再交。两份独立网页都保留了未存的内容和布局手改，冷开可编辑。装船关闭领域库、建图和普通兜底仍可完成 | 较大材料、多文件工程、跨轮接续、共享定义与实例、实际导出和独立运行。手机证据来自触控仿真 |
| [实测与定位](benchmarks/creation-integration-1226.md)已有预览、输入、命中和来源依据。合并检查在两份同稿回放中各省一次往返 | 连续画面、异步反馈、Canvas 与 WebGL 的实操定位。动画尚未结束时可能需要补看 |
| [四组对照](benchmarks/creation-prearranged-1226.md)的新版首作中 3/4 直接交件。计入返修，对内部通用循环，未缓存输入加输出少 27.2%，作者用时多 14.8%。对外部原生 Codex 分别少 37.5% 和 25.8% | 尚无普遍提速结论。早期 [579 次请求](benchmarks/creation-live01-1226.md)与[首次改入口](benchmarks/creation-default-1226.md)属其他版本，不能混算 |
| [GLX v2 集成](GLX_V2_INTEGRATION.md)和[旧栈退场](GLX_V2_CUTOVER.md)已有原范围验收 | 本轮需要用实际工程查当前版能否保留手改、跨文件再编辑和脱离工作区交付 |

## 未完承诺

`goal-audit` 中 G01–G27 在原判据下均已签收，另列 6 个不可用的历史构建路径。旧目标、[28 个能力包和联合验收](ai-native/10-decisions.md#goals)、本轮[六项用户动作](INTERACTIVE_CREATION_PLAN.md#usable)各有范围。旧状态不代表本轮完成，不据此重开旧项目。

## 已结请求不重发

新请求先核意向、[账号与费用范围](AI_NATIVE_RECURSIVE_GOAL.md#model-scope)、实际回执和本机恢复记录，不并发占用登录。下列未知请求及依赖保持暂停，其他独立工作可以继续。

- **[《四日花房》第二发](file:///D:/Guoling-Acceptance/workflow-first-1227/final/runs/second/astra/A/initial/requests.jsonl)** `304c5e3a-c5f8-4394-9465-1a7a5f2054d9.attempt-1` 和 **[《雾岭末班车》中间版第十一发](file:///D:/Guoling-Acceptance/workflow-first-1227/three/runs/second/astra/A/initial/requests.jsonl)** `2f13fbd8-0265-4f96-a0e0-a19a80ca8f8b` 均在 HTTP 200 后接收中断。两次未知用量各自保留，仅在原服务提供对应终态时补账。不得续发其依赖、重放或用后来独立会话冲抵。两份原稿都没有交齐。

- **《一船茶，一船灯》** 果铃第 19 发 `d72bc8bd-d3df-40fc-9e08-923b39342e01.attempt-1` 在接收函数参数时发生 `UND_ERR_SOCKET`。[原始响应记录](file:///D:/Guoling-Acceptance/default-1227/compare-next/runs/first/astra/A/initial/requests.jsonl)显示 HTTP 200、body-read、结果未知，前 18 发有用量。保留已确认的原件，不补写、不续跑、不重发。若有可核对的原服务终态和用量，先按原请求身份对账。旧题未交单文件成品，不得用冷开或其他题的结果替代。

- **第五批《拾味冰铺》**果铃第 6 次实发在收到 HTTP 200 后响应流中断，`chatgpt-transport / unknown`，用量未知。终态 `partial`，仅留下四份脚本，缺入口、样式和独立页。[请求记录](file:///D:/Guoling-Acceptance/batch5-1226/compare/runs/first/astra/A/initial/requests.jsonl)中的后 5 次重试已由验收脚本在本地拦截。保留原件和记录，不重发或续跑其依赖。

- **第三批《南栀窑·釉色试片架》**仅一次委托，6 发中 5 发完整。[样式作者第 5 发](file:///D:/Guoling-Acceptance/batch3-final-1226/live-case/live/raw/5.receipt.json)在 HTTP 200 后正文中断，`chatgpt-transport / unknown`，用量未知。385.438 秒已停止。主运行 `720df64f-e037-446c-8185-ab6ee155a088`、全部作者和依赖均不重放。[汇总](file:///D:/Guoling-Acceptance/batch3-final-1226/summary.json)仅计完整 5 发的用量。

- [芦湾听蛙、云影暗房、丝网套色台](file:///D:/Guoling-Acceptance/batch2-eval-1226/report.md)和[转角风筝铺](file:///D:/Guoling-Acceptance/batch2-eval-1226/batch2/live-case/metrics.json)均已结，不重发。前置三题共 44 发，第二批单题 7 发，均已收到完整回执。保留首次跳过交付及后续实耗。

- **叠光工房**的讨论、首作、同稿续改和对照按[本次逐组回执](benchmarks/interactive-creation-1226.md)接续。保留导出预览误报及额外返修的原始成本。[Astra 外部组补测](benchmarks/interactive-creation-1226.md#astra-外部组补测)成品通过，当时导航受客户端审批策略阻断。修复后另用[随机换位小任务](benchmarks/interactive-creation-1226.md#astra-自主浏览器实测)验证了原生模型回合的导航、实操、读图和判断。两轮均已结，不重发。
- **雾谷缆车邮局和借光**已按[三组盲测回执](benchmarks/interactive-creation-1226.md#astra-三组并行盲测)结束九次提交。三次首创超时，末段用量未结全，未知在途请求不重放。续改使用独立同稿，六份续改与交接均通过，不计作首创通过。不自动追加试验。

- **J01 小满缝补社**的续作在 `sending` 后收到 `response.failed`，用量和结果未知。不要重试或发出依赖它的第二次通知。
- **双件首轮独验**的第 19 包在响应头前断开。**R4 独立对照**的果铃第 14 次和外部客户端重连均缺完整回执。
- [G27 蝙蝠的回声尺](GLX_V2_G27.md#echo)、[白榆里](GLX_V2_G27.md#repairfair)、既有 ACP 和创作对照已结。保留内置续改未存、网页输入值未写回、片段交件和缺计量等首次结果。

<details>
<summary>按委托查早期已结与中断回执（含仅本机可用的 output 资料）</summary>

[雾海救援](../../output/ai-native-ultra/astra-three-edit-1221/comparison.csv)、[山谷小影展](../../output/ai-native-ultra/luna-fast-three-1221/comparison.csv)、[晚风花带](../../output/ai-native-ultra/luna-fast-unsaved-1221/SUPERVISION.md)均已结束。当时内置续改快于原生但非缓存输入仍约三倍，缺局部擦除，受管 ACP 预览错位。不得重发或以固定回放代替新题独验。

以下按委托记录首次结果，J06 独立外部对照另列。

| 实际委托 | 已有证据与限制 |
|---|---|
| [外接 Codex 两次独立操作](../../output/ai-native-ultra/acp-current/integration/核账.md) | 首次在审批时由验收脚本中止，未写 tide.html，原生与果铃核实取消，27,461 tokens。后一次单次允许修改 pine.html，0.170.0、codex-acp 2.16.1、ACP v2、GPT-6.3 Astra，改后接回及独立实点通过，54,893 tokens。含缓存的输入栏后续仅离线核对 |
| [J01 小满缝补社](../../output/ai-native-ultra/firstwork/独验记录.md) | 本地观察器首败在联网前。唯一一次 GPT-6 Luna Max 已完整回执，输入 336、输出 13,969（推理 7,177），零工具，254.813 秒收到正文，255.253 秒出现工作稿。保留首败与交件。[续作](../../output/ai-native-ultra/poster-autonomous/usage.jsonl)一次 sending 后 response.failed，用量和结果未知，自动重试已拦。暂停该请求及依赖它的第二次通知 |
| [小队选区续改](../../output/ai-native-ultra/caption-accept/README.md) | 一次 GPT-6 Luna Max，零工具，422 输入、357 输出，完整收齐，禁止重发。原答声称改名，未交付。撤回旧版根据声明覆盖选区及根据片段前后措辞写入的通过结论。[原回放](../../output/ai-native-ultra/ordinary-main/选区写回复核.md)保留 |
| [I15 装箱](../../output/ai-native-ultra/i15-live/README.md) | 首败保留。后一次 32 次请求均收齐，1,194,372 tokens。模型最终改对规则，独验者保存导出。[投影对照](../../output/ai-native-ultra/i15-projection/projection.json)仅验证固定前缀的传输变化 |
| [J02 同名场次](../../output/ai-native-ultra/j02-live/README.md) | 4 次请求收齐。改对东门并保留两处手改，提交后选区曾丢失。另有同稿试玩隔离和[并发冲突](../../output/ai-native-ultra/file-compare-delta/review.md)局部证据 |
| [书店换料](../../output/ai-native-ultra/book-live/README.md) | 18 次请求收齐。模型沿原脚本更新排期，验收者另存，依赖有人工准备。不同于上述内嵌表回填的冷开验收 |
| [G16 电台双件](../../output/ai-native-ultra/g16-entry/README.md) | 旧专项 Luna Max 已停，124 发全部收齐，12,344,345 tokens，含缓存输入 10,216,340。两件落盘，交班矛盾仍在，首次合格时间未知。保留[作者规则错误](../../output/ai-native-ultra/g16-cost/交班复核.md)与[点击误投修复](../../output/ai-native-ultra/g16-input/离线复核.md)的区别。此题不重发 |

[22 页长稿与带场单](../../output/ai-native-ultra/long-first-current/README.md)在 b77e851c5 已结，内置 34 发 34 回，独立 Codex 一轮自然结束。G02 [本次首稿独核](../../output/ai-native-ultra/long-first-current/首合格复核.md)按带场顺序从提交到合格文件为 582.929 与 585.093 秒，独立早版 487.188 秒已能先投票，合计数提前展示。计启动为 614.442 与 592.026 秒。非缓存输入 87,582 与 85,634，未核实际费用。两份都能在果铃接手，未证内置作者优势、稳定速度、[协作净收益](../../output/ai-native-ultra/g16-cost/并行可比性.md)或尾部表现。[长稿与三组连续生产独核](../../output/ai-native-ultra/v3-current/长稿并账独审.md)已补计到换人再交，仍缺主动人工与等待分账。无实发续作，不重发。

[R5 展厅和仓单](../../output/ai-native-ultra/independent-compare-r5/README.md)双方首创及两次续改均已结，果铃 81 发 81 回，外部 3 轮完成。果铃首个合格双件 738.891 秒，未达十分钟。三轮终版落盘累计晚 21.927 秒，正式答复早 10.891 秒。果铃模拟接手少一次技术求助，换人改仓位又多改一处。前两次验收取件有额外人工。G16 已核本次多件交接，未证整体速度、费用或协作净收益。

[J06 首组独立对照](../../output/ai-native-ultra/independent-compare-r2/README.md)已完成同一委托的首创与两次改编。双方均可独立接手，果铃两次改编需人工从回复取件。客户端累计仅快约 18 秒，计入取件间隔后先后翻转。外部自主浏览器受限，缓存占比不同，费用未知。未证明整件净收益。后续回放不改首次结果。[布巷](../../output/glx-recursive-1218/audit/现版累计独算.md)仅为内部比较，另保留[单件网页体积代价](../../output/playwright/independent-1219/README.md)。

[三组交齐时点](../../output/ai-native-ultra/v3-current/合格时点.md)按三轮必要文件算，果铃相对独立 Codex 纸编晚 170.900 秒、周转箱早 209.194 秒、展厅晚 21.927 秒。三轮答复均较早。[体积](../../output/ai-native-ultra/v3-current/交付体积.md)和[接手取舍](../../output/ai-native-ultra/v3-current/取舍独核.md)分列。展厅提示少一次技术求助，换仓位仍需同步维护两处。

[双件首轮独验](../../output/ai-native-ultra/author-transfer-current/结算.md)外部 507.177 秒出现首份获验版本。果铃 55d0a1786 在 260.087 秒中断，前 18 包已报 166,989 tokens，未交件。**第 19 包在响应头前断开，结果和用量未知，独验拦住重试，本题及依赖暂停。** [修后](../../output/ai-native-ultra/author-current/工具展开与创作方法.md)普通展开工具不再自动追加制作流程。未证提示与断线的因果关系。

[R4 同档独立对照](../../output/ai-native-ultra/independent-compare-r4/00/独验记录.md)双方均实发并在交件前中断。果铃完成 13 次，第 14 次结果与用量未知。外部客户端一轮中断，重连回执不完整。两端本题及依赖暂停。中间件只用于离线实证，不代签双件、成本或净收益。

[两组独立复算](../../output/ai-native-ultra/v1-recheck/README.md)中，按三轮必要文件实际交齐时点分别加总，纸编网页果铃晚约 171 秒。按客户端加部分接手等待另算慢约 76 秒，两种口径不能相加。周转箱组同档 High，双方均交齐，果铃累计交齐早约 209 秒，严格断网接手仍[缺证](../../output/ai-native-ultra/r3-reprint/README.md)。两组未证整体质量、成本与效率优势。[历史独立裸答](../../output/ai-native-r01/comparison.md)仅支持旧版本首交。不得为复用旧客户端取用登录凭据或重发已结请求。

</details>

## 历史与恢复

早期现场与逐项复算见 `git show 0e690dcb6:docs/development-plan/CURRENT_STATUS.md`。检查点与冷档同目录保留，早期未提交现场另存于本机 `output/ai-native-ultra/subtraction-1221/`。恢复见[操作参考](WORKING_PROTOCOL.md)和[归档说明](../archive/README.md)。
