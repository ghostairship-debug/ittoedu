# 06　竞争路线、外部证据与反方评审

[总览](README.md) · [主动决策](01-decide.md) · [研发边界](05-engineering.md)

**选择软件持有任务、按需调用创作者。** 理由是能将无关的工程操作从创作请求中真正移走，也能让专业结果在同一作品里连续生效。它没有解决所有创意判断，也没有证据表明只要不让模型用工具，作品就会更好。

资料核对至 2026 年 12 月 14 日。研究论文和相邻软件为方法证据，商业行为来自公开操作说明，未实际登录或试用。源码只说明所引版本的路径，无法证明已在果铃运行。所有工作台行为建议均须另行讨论。

## 一　同一个目标下竞争

比较一件真实难事。用户想在现有网页中加入“先猜再解释”的互动，保留已排好的图、可改变数据，一周后换数据继续用。哪种方案在信息未知、交付变化时仍可靠？

| 竞争路线 | 最强理由 | 最能推翻它的反例 | 在果铃的取舍 |
|---|---|---|---|
| 一名自主 Agent 看工程、调用工具、完成整件 | 试过才知道应改什么，创作方向能随新发现迅速变化，跨领域代码调试很有优势 | 仅改一句话仍需找文件、读协议、回填 ID；作者可能从未想到先读真实图片 | 保留给探索性程序开发、上下文高度耦合或确实需要连续实验的任务。明确的普通任务先由软件准备 |
| 每类作品固定一条流程 | 相同格式反复交付时，顺序与验收容易解释 | 只想换图却重做策划，想跳过讲解直接探索却必须先生成每页文案 | 保留完整的专业局部做法和用户主动选择的模板，移出普通作品的必经路径 |
| 初次主 Agent 生成完整任务图，此后严格执行 | 工作范围和分工清楚，便于并行。最接近当前已有执行器 | 新数据让原来的唯一答案失效，旧图还在按原答案生成解释 | 主 Agent 只锁定真实决定与必要先后，允许尚未开始的工作根据证据变化 |
| 全局自动规划器从结果反推所有步骤 | 固定目标、前提和可观察效果充分时，可找出比人工安排更短的路径 | “更有感染力”没有可靠的状态判断；让每项能力声明所有影响，维护量和组合分支迅速上升 | 只在有清楚消费者的局部倒推，优先图片、数据与交付依赖 |
| 全局事件系统，任何适用能力都可以自己启动 | 新能力容易响应新材料，发现原计划没想到的机会 | 海报触发识图，识图触发排版，排版又触发重绘。费用、节奏和人的选择难控制 | 领域服务只给事实或建议，由原执行会话决定是否采用 |
| **软件按目标和当前缺口调度，保留完整创作者** | 已有动作可以不调用 AI，创作模型获得真实输入，未知表达仍可自行编程 | 如果软件无法识别目标、不给关键原件、拒绝修订或把所有任务切碎，同样会失败 | **推荐。** 失败时扩大创作单元、保留普通源码路径，必要时回到掌握整体的作者 |

## 二　哪些研究改变了技术选择

### 让软件选择，先要求输入和结果可解释

- [Poole 与 Mackworth，目标回归](https://www.cs.ubc.ca/~poole/aibook/3e/html/ArtInt3e.Ch6.S3.html)及[部分序规划](https://www.cs.ubc.ca/~poole/aibook/3e/html/ArtInt3e.Ch6.S5.html)给出从想要的结果反查前提、尽量少指定次序的依据。果铃可以问“要交离线网页，哪些图片还没有可用原件”，不能据此求出最佳开场。适合确定的局部制作与打包。
- [Hearsay-II 的注意力分配](https://ijcai.org/proceedings/1977/7)把识别机会和实际执行区分开。果铃可在表格进入项目时发现可比较的数据，把可信的观察带给正在创作的人。不要把语音识别任务的评分目标迁成通用审美权重。
- [VS Code 的粘贴控制器](https://github.com/microsoft/vscode/blob/main/src/vs/editor/contrib/dropOrPasteInto/browser/copyPasteController.ts#L276-L288)先根据偏好和可用 MIME 缩小候选，再看[实际数据和可用实现](https://github.com/microsoft/vscode/blob/main/src/vs/editor/contrib/dropOrPasteInto/browser/copyPasteController.ts#L345-L365)。借鉴“当前动作和材料筛选实现”，不用所有实现同时向主创自我介绍。文件类型只能说明可用性，不能说明哪幅图符合创意。
- [Palimpzest 论文](https://arxiv.org/abs/2405.14696)与[优化器源码](https://github.com/mitdbg/palimpzest/blob/main/src/palimpzest/query/optimizer/optimizer.py#L382-L435)区分请求的逻辑结果和执行策略，优化器还需实际代价模型。[LOTUS 的语义筛选](https://github.com/lotus-data/lotus/blob/main/lotus/sem_ops/sem_filter.py#L378-L443)让普通程序按需调用模型，带有可选的辅助模型与级联。它们支持将 AI 作为局部计算步骤。开放创作缺少一致的质量函数，没有依据为每件作品先跑若干计划采样成本。
- [ToolRet 的工具检索评测](https://aclanthology.org/2025.findings-acl.1258.pdf#page=6)显示，大规模语义候选排序仍有明显困难。即使检索到能处理的服务，也缺少“应否现在执行”的证据。果铃先利用明确动作、输入类型和准备交付的结果，再将语义检索限定在可选发现。

### 增量计算可以省事，生成操作不能随意重放

- [Adapton](https://adapton.org/)将输入变化与实际需要结果分开。[Skyframe 的 compute 规则](https://github.com/bazelbuild/bazel/blob/8.0.0/src/main/java/com/google/devtools/build/skyframe/SkyFunction.java#L30-L50)允许执行时发现依赖、等待后重新进入。借用到“先查到附件，再生成局部预览”。一项生图任务即使输入相同，也不能像重新计算布局一样自动重发。
- [Vue 中文计算属性文档](https://cn.vuejs.org/guide/essentials/computed)与[依赖更新源码](https://github.com/vuejs/core/blob/v3.5.13/packages/reactivity/src/effect.ts#L285-L395)说明计算失效与求值可以分开。引入一处数据更新时，保留仍有消费者的关系，撤销不再使用的分支。任意程序目前未访问某资源，不能据此从离线包删除它。
- [Build Systems à la Carte `8](https://www.cambridge.org/core/journals/journal-of-functional-programming/article/build-systems-a-la-carte-theory-and-practice/097CE52C750E69BD16B78C318754C7A4)讨论动态依赖与非确定结果。果铃要以实际采用的结果为依据，同一提示并不等于同一幅图。组合行动区时应跟随采用的那一版图。
- [LangGraph JS 任务准备](https://github.com/langchain-ai/langgraphjs/blob/2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c/libs/langgraph-core/src/pregel/algo.ts#L858-L910)与 [Prefect 的 map](https://github.com/PrefectHQ/prefect/blob/5030ad1878b8007302748cf82ce11764d91a42ee/src/prefect/task_runners.py#L150-L233)展示了运行中按实际集合派发。它们不负责决定为什么值得生成这些内容。果铃已有节点身份和结算，先用原图修订；同一节点无区分地派发多次会让局部取消和失败不易归属。[Temporal 的活动幂等说明](https://docs.temporal.io/activity-definition#idempotency)也提醒服务已完成、本地回执仍缺失的情况。

### 主动性以作者能否继续掌控为准

- [Horvitz，混合主动权界面](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/11/chi99horvitz-1.pdf#page=6)把执行、沟通与等待放在一起权衡。对果铃，适合的低成本做法是在已知权限内先准备可逆结果，只有一个答案会明显改变后续工作时才问。无需先训练判断人是否需要帮助的模型。
- [PowerPoint Designer 中文操作说明](https://support.microsoft.com/zh-cn/powerpoint/create-professional-slide-layouts-with-designer)给出真实触发和暂停条件。插入素材可出现设计建议，选择后可撤销，多人同时编辑同一页时不提供相应建议。借用触发与采用分离，不照搬主题和模板范围。
- [Photoshop 移除工具](https://helpx.adobe.com/photoshop/desktop/repair-retouch/remove-objects-fill-space/remove-unwanted-objects-and-distractions.html)及[参考图](https://helpx.adobe.com/photoshop/desktop/create-open-import-images/create-images/use-reference-images-for-consistent-results.html)说明用户给目标和范围，应用可按情况选择如何完成，参考还可区分单个对象和整体。创意方向、调用模式和写回层不可混为一件事。[Krita 插件的 Live 调度](https://github.com/Acly/krita-ai-diffusion/blob/d9bf62a96a5d2655dbb91e0ee202db93c0a67390/ai_diffusion/model/model.py#L1244-L1387)还展示了显式开启后根据变化合并工作。不能反过来让果铃每次拖动都自动花费一次推理。
- [Gamma 初创](https://help.gamma.app/en/articles/15002203-how-do-i-create-with-agent-in-gamma)、[后续编辑](https://help.gamma.app/en/articles/8033284-how-do-i-edit-my-content-with-ai)与[图片页限制](https://help.gamma.app/en/articles/17238075-what-are-image-slides-and-how-do-i-use-them)提供整稿与局部共存的参考。整页变图片后无法按普通对象移动和改图表数据，正是果铃需要避免的真实代价。

### 强弱分工的证据不支持设为默认

- [AI Chains](https://arxiv.org/abs/2110.01691)说明可分的中间步骤有利于理解与调整，[PromptInfuser](https://research.google/pubs/promptinfuser-how-tightly-coupling-ai-and-ui-design-impacts-designers-workflows/)强调真实 UI 与模型输出一起设计。可以让用户看到影响结果的中间材料与局部选择，不必让用户管理完整流程图。
- [多智能体扩展研究](https://arxiv.org/abs/2512.08296)显示协作收益随任务性质不同。不能从分析任务迁移出“每页一个作者”的规则。[DOC 的长故事规划](https://aclanthology.org/2023.acl-long.190/)及[实现](https://github.com/yangkevin2/doc-story-generation/blob/main/story_generation/draft_module/beam_candidate.py#L126-L195)支持把全局方向、相关人物与近期内容一起保留，同样不能保证网页作品质量。
- [RouteLLM](https://arxiv.org/abs/2406.18665)及其[调用位置](https://github.com/lm-sys/RouteLLM/blob/0b64fdafe049e596a3f5657c219329f24af24198/routellm/controller.py#L105-L115)展示了从偏好选择模型的办法，所引实现只使用最后一条消息。对“把这两张图换一下”，有时只需交换引用，有时会提前泄题，必须知道作品状态。[FrugalGPT 的级联实现](https://github.com/stanford-futuredata/FrugalGPT/blob/2b23e6acbd4b39f71912816640dcc59e45aa4b5e/src/FrugalGPT/llmcascade.py#L121-L142)依赖某种质量判断来决定是否升级。果铃不能默认先让弱模型完整做坏一遍再由强模型重做。

## 三　用旧作品反驳新架构

| 真实记录 | 对本次方案的反证 | 设计处理 |
|---|---|---|
| [月球邮局原件核对](../../creative-production/quality/experiment/native/README.md#L24)与[交付账本](../../creative-production/quality/experiment/ledger.md#L17) | 强指导版仍把剪开后两人需要的东西放错半张。保留母稿结构的另一版各半自足。两者时间接近，不能据此证明增加指导普遍有效 | 把可直接用的版面和各半的真实可用区交给作者。明确保留结构时让软件应用。母稿由用户选择 |
| [纸桥原稿](../../creative-production/quality/experiment/bridge-tests/GB/README.md#L22) | 两个独立揭开动作被同一推进指令代替，页脚提前给出答案。分工交稿了，目标仍未达成 | 把完整选择、揭示和反馈留在同一创作决定里。若普通浏览器交互已能完成要求，别因没用特定原生题型再创作 |
| [R6 沿线排布](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/creative-leverage-r6/curves.md#L3) | 预供能力连说明与自写循环仅差 190 字节；还要抄函数正文时反而多写 | 接走完整计算与可调关系才有投入价值。不能按新增库函数数目判断 |
| [R7 三题](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/README.md#L17) | 六位原型作者都没用新增绘制等函数。对比当时果铃组，Astra 审美创意 54.2→56.7，Luna 36.9→32.3，后者仍为 0/3 | 只把函数写进说明没有变成实际工作。作品仍要独立判断 |
| [R8 时间与结论](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/README.md#L30)与[检索遗漏](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/retrieve.md#L15) | 提前组部分审美改善，核心履约仍与当前组各 2/4。Astra 四份均超 720 秒；Luna 四份均未完整履约。事后词对规则在八个旧题上一次选出零组 | 强弱分工、提前给图和搜索收益都是待验假设。不能把没选中素材一律算成模型的问题 |
| [R8 实点与失误](../creation-architecture-20261214/E03-leverage.md)及[裁切记录](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/overflow.md#L7) | acorn8 的按钮真实可点，却因标签含“返回”被自动探测跳过。topaz8 的按钮真的落在 720 高画面以下，舞台空白又可以响应 | 无法识别、看不见、不可操作和叙事错误四者分开。不凭“没识别到”派返工 |

R6–8 位于独立工作树，不能当作主线能力。R7/R8 的十三份 Luna 作品仅涵盖五个受限单屏题及不同条件。协议限制外部生图或检索，不能推出模型在充分素材条件下的水平。也不能保证打开图片能力就达到某个分数或耗时。

## 四　反方意见造成的实际修订

- **空白工程无消费者。** 新建由已确认的交付目标起步，未命名的创意保留为整件任务。删掉现成列表实现，仍有直接交普通代码的路。[01](01-decide.md)
- **把语义理解偷藏在软件里。** 海报和排期同名时，只有可靠身份与可读字段才直接判冲突。否则把两边原料给首次创作或规划模型。缺局部图时先查是否知道原图与区域。[02](02-context.md)
- **图片没写错，点击区却过期。** 柜门点击位置依赖实际参考图，改底图应复核受影响区域，不能只比较程序文件。用户的位置手调和与图无关文案独立保留。[03](03-assemble.md)
- **新创意在半路出现。** 允许带半稿交出缺项，软件备好票根后交还同一作者。没有可区分的交接时机，就不能声称替一次已经结束的完整回答节省了生成成本。[04](04-cases.md)

如果软件为了调用 AI，迫使作者事先理解并选出大量专业工具，或连最普通的改字也必须再跑整套计划，这个架构就没有成立。此时应修正决定与交接的位置，不能继续把名词藏进更长的提示。
