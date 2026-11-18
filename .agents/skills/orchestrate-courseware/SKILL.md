---
name: orchestrate-courseware
description: 使用果铃正式工程创建和续写可编辑作品；说明内容采用、组件与 Runtime 组合、局部修改、保存和交付的已有能力与边界。创作方法、视觉和素材参考按任务需要读取，外来 HTML 导入与已有作品短修改走对应入口。
---

# 创建与续写正式作品

完整新作先理解需求，形成、复用或更新一份供用户审阅、可继续修改的策划 MD，默认使用 `<作品名>/01-创作策划.md`。顺序是需求 → 人读策划 → 默认用户确认 → 内联技术 design/plan → 生产。策划明确本次目标、内容主线、关键正文、视觉与体验取舍、主要动作和反馈；写好后用 `ask_user` 的 `currentDraft` 引用当前策划，请用户确认。已有明确自动推进授权时只跳过等待，仍在生产前提供策划；不能以自动推进、技术 design 或分组任务代替它。

先检查用户材料、已有策划和当前作品。已确认且适用的成熟策划直接复用，只更新实质变化；无实质变化不重复确认。新策划的目录尚不存在时，可在同一工具轮依次发 `file.mkdir`、`file.write {mode:"create",…}`，沿保存回执和已写正文继续。简单局部编辑不强制新增整作策划或重新走确认。用户明确要求策划 MD 时必须交付。按本次作品需要写清决定，不设固定字数、章节数、逐页审批或文件存在检查门。

新写策划时，实际写稿者使用[创作策划](references/creation-plan.md)。若委派写稿，在该任务指定 `skills:["orchestrate-courseware#references/creation-plan.md"]`，宿主直接提供参考。制作组采用已确认的策划和当前单元决定，无需再取策划骨架。需进一步细化内容、视觉或互动时，按需读[创作方法](references/creation-method.md)。成熟文案、模板与素材直接引用。工具参数以宿主当前发现结果为准。

把已确认或已授权自动采用的整体体验映射到技术记录：显式导航或沉浸式内容推进用 `task.note.experienceFlow` 的 `designed`，采用已检查的模板或当前路径用 `existing`，自由探索或静态使用、不需导航用 `open`。`summary` 简述相关结构、主要动作与结果和必要衔接；只有一个当前 GLX 时可省略 target，否则使用整文档句柄。技术记录引用策划决定，不重抄整份正文或另建登记表。模板已有合适路径直接采用，不单设导航设计工序；沉浸式推进可由内容动作完成，开放游戏可以没有目录、翻页、返回或终点。

策划已经明确可独立编辑的场景、分幕或结局时，先用 `file.create` 的 `kind:"course-v10"` 建 GLX，复用并命名首个空白 Slide，其余用 `project.apply {path:"pages",intent:"surface.add",pages:[{kind:"slide",title:场景名},…]}` 批量创建。场内揭示、重看和变体用 `presentation.update` 的命名状态，跨场景线索或选择用 `course.logic` 声明共享状态。沿建页、建状态和插入对象的原回执取得下一步目标，已返回的路径、句柄或身份直接续用。正式动作、对象进退场和场景转场用 `interaction.update`。实景、人物或材质细节用 `media.insert` 装成单独可编辑的图片对象，标注、图示和控件仍可独立编辑。局部 Runtime 承载连续绘制、计算和互动。整作使用 `entry.html/program.set` 适用于依赖同一时钟、相机或高频共同模拟的连续世界，或用户明确指定的完整程序。[原生场景、状态和互动示例](references/native-scene-interaction.md)

局部编辑与已有确认策划的续作可直接制作。完整新作在策划确认或已有自动授权后进入生产。有可独立交付的工作单元时，建立正式空页并用 `workflow {action:"start",preset:"creation",project,design:{mode,summary,shared?},requirements?,units,depth?,destination?}`。`design.shared` 写各组必须共用的字体、色彩语义、文本安全区、操作语义和跨幕连续性。把各幕具体构图、可用正文、关键动作和对应后果交给 `units[].task`，把适用图片或可复用动效的真实来源交给 `units[].materials`，单元说明交代素材用于哪幅画面。生成或选素材前，确定镜头要让观众看见什么。选择会改变人物、物件或事件时，在各结局任务里写清要上的画面，并按需要采用原生状态、不同裁切、局部动效或新素材。按耦合、工作量和真实依赖分组，一个单元可负责一页或多页，`after` 只列必要前置单元。已确认的独立单元可先生产。

父任务在生产展开前或早期准备被依赖的主题、全局实例、共享状态和跨页约定，也可交给现有合适单元并精确授权。目的入口已知或点击同时要写状态、判断条件时，由源场景制作组直接接完整动作。单纯跨组跳转需要等目标组建好命名入口时，可在创建 Workflow 时提供 `links`，约定实际作者控件名与目标状态，宿主在保存前接通。示例见[原生场景、状态和互动](references/native-scene-interaction.md)。子任务在获授范围直接提交共同草稿，完成即交回。软件接收正式版本、执行机械检验并保存。检查使用实际共享版本，修后只重查受影响范围。

普通首版使用 `draft`。制作组只补本组独有且尚无有效证据的代表画面与关键动作。已声明由宿主接线或合流验证的路径，留给保存后的 `entryCheck`，其中应走到实际承诺的分支结局和回走结果。用 `view.check` 的动作回执和画面核对当前版本，含分支时沿各自落点复用已有画面。具体渲染、裁切、稳定遮挡或交互结果错误才局部返修，只复验受影响的结果。正常字体回退、装饰叠层和未验证诊断留作观察事实；转场就绪由宿主处理。确需独立判断时，在有关范围声明 `review:{criteria,checks?:["content"|"visual"|"interaction"],maxRepairs?}`，由只读检查员承担该范围，生产者与父任务复用其结论。`final` 按明确终稿要求补足必要检查。

根任务从原始目标确定必要内容、媒体、主要交互、可编辑性和已选择的作者功能；省略独立检查不删除这些要求，也不把已知缺陷算作合格。使用创作 Workflow 时，`requirements.criteria` 保留必须成立的结果；`checks` 只列仍需独立判断的 `content`、`visual` 或 `interaction`，省略或空数组不派额外模型检查。只需局部判断时用相关单元的 `review`，不扩大到其他单元；它不能降低已声明的任务要求。可机械核对的 `conditions` 使用 `{id,description,paths?,kind,...}`：`native-text` 以精确 `text` 核对必须直接编辑的文字，`visible-text` 以精确 `text` 核对必须可见的内容，`author-navigation` 以 `actions:["previous"|"next"|"directory"]` 核对本任务选用的作者导航；只列实际承诺的动作。`paths` 限定适用范围，省略则用于每个工作范围。需要判断布局或主要体验时采用相应实际画面或动作证据，文字存在与正式动作绑定不能替代它们。

独立检查始终消费宿主带入的原始目标、本范围必要质量约定与真实候选来源，生产者自述不能降低要求。普通首版可省可选润色，不能用保存成功、解锁或 Workflow 结束替代这些条件达成；失败结算保留真实结果并让用户接手。

让内容、接线和检查承接所选体验，保留用户要求、人工添加及已有作品的合法控制。确实不需宿主补充导航时，用 `course.configure` 设置 `playback.hostNavigation:"intentionally-hidden"`；`controls:"none"` 只隐藏作者控制台，不能代替它。显式导航与主题和主要动作相协调，不固定每页按钮或统一底栏。自定义作者控件用 `bindControl(element, action)` 同时接通点击与覆盖事实，程序化动作仍可用 `execute(action)`。`view.observe` 的 `navigation.formalBindings` 是当前可见正式绑定，可能包含既有控制台，`hostFallback` 是软件补充；二者都不证明作者主要路径已走通。需要验用跨页推进时，检查作品实际动作是否到达目标内容并产生预期结果；开放使用检查其主要操作即可。按真实目标选择必要证据，不把生产候选当作已验用。跨页沿正式导航，接线按需读[导航与控制](references/teacher-controller.md)。

共同构图可用整段HTML/CSS交 `project.apply {path,intent:"insert",content}` 一次测量装配，软件生成各对象frame和身份。普通标题可用h1/h2测量；必须为原生的标题可用nativeType:"text"及inputs:{text,appearance?:{fontSize,bold,color}}，避免不等价CSS字体导致保留Web。原生文字、表格、图表和独立选择题用有CSS尺寸的 `<guoling-native>` 数据块，JSON为 `{nativeType:"text"或"table"或"chart"或"choice",inputs:{text:…或table:…或chart:…或choice:…}}`，JSON放在标签正文、application/json脚本或data-native属性中；选择题评分选项明确correct:true。与object.insert同一业务输入，得到可分别编辑的对象，不逐对象手算坐标。实际组合例见[工程文件](../workbench-usage/references/project-files.md#共同排版的原生组合)。局部程序可放同目录iframe/srcdoc，或用operations同批表达。外层可执行脚本会使共同范围整体保源，普通Next用正式对象的 `click:{action:"scene.next"}`。按需见[实际装配入口](references/material-assembly.md)。具有共同排版关系的局部可用 `data-gl-layout="stage"` 声明软件适配，示意和限制见[局部布局](references/web-composition-examples.md)；不声明的内容仍正常采用。

写回执保提交、路径、版本和诊断，完整正文与资源留在原 owner；只有实际交付的短软件入口可有 `content/complete:true`。大查询按回执 `nextOffset` 或原来源继续，`full:true` 超本轮容量时仍会分页，不表示已看过完整文件。媒体沿成果 `source` 或同目录资源采用，无需搬音频 Base64。

模型负责内容、构图、视觉、操作反馈与所需局部程序；软件负责身份、正式目标、资源、测量装配、事务、History及保存。从第一个正式片段起沿同一工程推进，人和AI读取当前内容、数据及源码，保留人工位置和修改。新建或明确重做的自由范围可用普通HTML/CSS整体表达构图，由现工程入口测量并装配可保真独立内容，不要求逐对象手写坐标或维护身份。局部内容可随采用传入设计区域，软件把区域尺寸用于测量视口、位置交给正式frame；已有对象续改保留当前外框。共享计算、控制和排版关系的局部实验保合理整体，独立讲解和素材不被脚本吞并；复杂表达不为可抽取而降级。分素材可批量生成与装配，子任务返回的成果来源可直接采用并由软件收齐依赖；首段入工程后续改当前工程内容，不另写整课HTML反复重导覆盖。

普通修改通过当前正式目标及事务提交，保留范围外内容、人工布局和已有资源；不覆盖外部整作再重导。读取当前稿，不要求先保存来同步人工与 AI 上下文。首次生成文件沿宿主既有初次保存流程，后续落盘按用户要求与实际回执；恢复稿、GLX 保存和 HTML 导出分别说明，不能相互替代。用户要求保存重开、预览或离线交付时，沿相应真实入口验证承诺的编辑和交付能力；导出验收从作品实际入口走通作者设计的主要路径，编辑器页签或软件兜底能翻页不能作为作者导航完成的证据。按需见共享[工程文件](../workbench-usage/references/project-files.md)、[运行与观察](../workbench-usage/references/observation.md)与[文件及保存](../workbench-usage/references/files-and-delivery.md)。

续作读当前有关对象及资源，内容程序优先改实际 `.content.html`／`.data.json`，复用成熟实现的更新与清理。只有需要宿主端口或改变实现时才读 `.view.*`／`.source/…`；短入口保留真实 import、`...implementation` 和原 `mount` 返回的实例，不为普通正文、样式或脚本重写完整 API5 实现。已知源文短改用已有 `project.apply.edits`，不为改一句话重抄长源码。普通短修改走 `edit-content`，已有第三方HTML保真导入走 `build-courseware-project`。完整局部机制参考见[表达范例](references/web-composition-examples.md)，用于理解操作、反馈与构图，不是所有作品必套模板。
