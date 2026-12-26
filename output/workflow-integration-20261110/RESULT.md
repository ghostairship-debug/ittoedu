# 通用 Workflow 正式集成与真实验收（2026-11-10）

> **历史报告**　当前目录缺少简报、退出后核验和部分指标附件，正文保留原相对路径。下列数字为当时记录，缺件部分未重新复算。

> **2026-11-10 接续纠偏：** 下文原 GLX“整体路径/首创通过”结论已撤回。三页往返走的是通用全局控制台，原作者内容未证明有有效跨页衔接；这不能满足 G16.whole-result-reliability。业务交互、画面、保存、新 PID 冷开和离线证据仍有效，原候选、原 glx-review.json、全部轨迹与成本原样保留。G16 此条件恢复 pending；软件内核和其他已验证范围不因此撤销。当前更正与后续证据见 ../workflow-intent-20261110/RESULT.md。

本轮从 magicbook0923 的 D:\果铃工作台、实际 HEAD 66e480a1 接续，正式改动已本地提交为 11138239（1113823996490601dbda10fab336241fe31630b7）。原有未提交检查点与用户文件保全；仅本地开发和提交，不 push、发布或覆盖日常安装。模型验证使用既有授权的 Luna High、原生并发 2，日常配置未改。完整模型轨迹保留，失败没有由人工补答案或重发覆盖。

## 1. 架构与已经打通的能力

采用 @langchain/langgraph 1.7.2 与 @langchain/langgraph-checkpoint 1.2.2。新 schemaVersion:2 由真正的 StateGraph、条件边、分支子图及持久化 interrupt 调度；线性分支收进子图，使本分支检查不受慢兄弟的 superstep 阻挡。适配集中在 LangGraphWorkflowHost 和 RunStoreCheckpointSaver，未重建 provider loop 或另一套工具系统。

ExecutionEngine 仍拥有 Agent 循环、原操作回执和任务状态；Gateway、History、事务、文件/文档权限、Job 及 RunStore 继续是业务权威。图 checkpoint 只保调度事实，放在原 RunStore owner 下，以 thread/revision 隔离；不复制工具正文、作品状态或子成果。schema1 旧阶段保留兼容，新图不走旧 ready-frontier；同一图没有两个调度 writer。后续新能力集中在版本2，旧阶段不继续扩建。

| 能力 | 本轮实际状态 | 边界 |
| --- | --- | --- |
| 独立原生 worker | 入容量队列前按原 callId 冻结局部 task/shared/inputs/profile/skills；独立会话与工作空间 | 普通直接委派仍保留原语义；不能把所有委派都称为隔离 worker |
| 真并行和异步检查 | 独立 worker 并行；各自完成后立即保存/检查，跨分支按依赖汇合 | 主 Agent 在图运行期间不另开一条并发协调模型循环 |
| 机械执行与交接 | 软件派发、等待原 Job、读取文字报告、核验和物化封存成果；工具节点复用文件、脚本、保存、校验 | 机械读取成功不等于作品质量通过 |
| 复合能力 | parallel 短写法展开 worker/check/可选 finish；已有脚本和 programmatic 可封装整段机械动作；成熟图仍是普通 JSON | 没有增设独立能力注册或业务状态系统 |
| 动态编排 | 模型可生成图、修改未开始部分、增加新身份节点；实际 adaptive 完成 revision2 | 不改写已启动节点，不重放未知副作用；自主编排尚未稳定交付 |
| 恢复和取消 | 原 callId/jobId/childRunId/result receipt 接回；新用户要求阻止旧图继续派发并取消原子作业 | 正式页冷恢复缺少原授权回执时保留 unknown，不从当前页重建旧写权 |
| 外部执行 | 原受控本地脚本/后台 Job 可作为工具节点；保留既有 CLI 接线 | 未实现通用外部 Agent CLI 的 session attach、成果协议及冷恢复；未用外部 Agent 执行本轮核心开发 |

实际进程崩溃测试覆盖“副作用回执提交后、图 checkpoint 前退出”以及“效果发生而回执未知”；跨新进程恢复不重放原操作。此证据与下面未人为中断的真实模型样本分开。

## 2. 任务能力与上下文

沿原 ToolCatalog、Gateway、ExecutionEngine、Skill 服务装配 general/glx/office。分类依据显式选择和任务引用，不按用户文字关键词或无关当前打开文档推断。general 保留原生助手、文件、脚本、计算、搜索、Workflow；果铃/Office 工具、Skill 目录及提示按需进入。混合任务可沿现有 tools.load、具名发现和 Skill 读取扩展，实际授权仍由原 owner 检查。

真实 generic 初始均为 general、skills=[]，没有 GLX/Office 专用定义或创作提示；原生子任务实际可用。真实 GLX 主任务从 general 的 61 项工具按需展开；两个 GLX child 初始各 81 项工具、Office 为 0。两个 child 选了相关 Skill，仅 comparison 实际读取 orchestrate-courseware 正文，不能把选择等同于正文已消费。

GLX 冻结材料仅是各自页面及其依赖，没有其他页面或父完整历史；初始是宿主系统消息加本子任务输入。原先宿主目标文件清单在两处重复列出，现只对身份、版本及完整成员均验证一致的目标组投影为摘要和完整清单读取指针。普通委派、显式来源和不一致清单不折叠；文件、版本、权限和完整清单均保留。

原两份输入调用修改后的真实 NativeTaskRunner.input 重建：comparison 27,142→9,410 UTF-8 字节，context 57,219→7,900 字节；来源简报条目分别 36→2、89→2。此为零模型重建，未测修后 Provider Token，不能回填 GLX 用量。证据：brief-projection-check.json（`glx/brief-projection-check.json`）。

真实 direct 还暴露工具发现开销：wire alias 未命中，继而显式全目录查询。原回执 108 项/238,546 字节，模型实际只收摘要及约 24 KB 第一页，该页没有完整 GLX/Office schema。后续窄修使 programmatic 无参 describe 沿当前任务目录，具名查询精确兼容已披露 wire alias；tools.load 空参提供紧凑发现而不装配/授权，加载后的同脚本查询刷新原目录。取消/关闭期间不能残留披露变更。原对照不回填。

## 3. 同版通用文件处理对照

任务是订单 CSV 与库存 CSV 的两份 JSON 报表，覆盖最新版本去重、负数、取消/失效数据、无有效项目和确定排序。三组使用同一冻结源码、构建、模型/强度、输入和质量 oracle，分别一次原始 root，顺序执行。通过真实产品 Engine、provider、Gateway、Native Job 和 RunStore；这是受控执行链对照，不是自然 UI 意图路由 A/B。预编排组事先提供图和检查脚本，Engine 先执行分支，父模型仅作一次最终概述；准备该复用流程的开发成本不计入运行内时间。直接/自适应组由模型选择调用或配置图。答案由真实模型生成，验收 oracle 不作为答案交给模型。

| 模式 | 质量 | 首次合格观察上界 | 原 run.end 耗时 | 主/子请求 | 主/子 Total Token | 全树 Total Token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 直接 | 通过 | 110.479 s | 123.424 s | 11 / 0 | 231,991 / 0 | 231,991 |
| 预编排 | 通过 | 41.355 s | 46.618 s | 1 / 9 | 19,039 / 167,603 | 186,642 |
| 自适应 | 未交付、partial | 无合格时点 | 472.688 s | 9 / 26 | 243,922 / 476,130 | 720,052 |

“首次合格”要求目标文件通过同一业务 oracle、两项真实机械检查成功、完整读取的来源/输出摘要对应同一批字节，再被观察到通过。名义轮询 500ms，direct/parallel 最大观测间隔 551/516ms。仅文件先正确的时点为 92.042/40.841s，不替代带检查的上界。三组请求 usage 全部有报告；cached input 和 reasoning 是子集，没有重复加进总数。

预编排本样本合格上界缩短约 62.6%，全树请求 11→10，总 Token 约少 19.5%。但 input/cached 分别为直接 229,140/195,328、预编排 185,032/88,576；未缓存输入 33,812→96,456，不能据总 Token 推断费用降低。直接执行还包含已确认的发现绕路，因此该百分比不是后续修复版本的保证，也不是稳定或普遍提速证明。

软件责任有实际记录：预编排 6 个图节点、14 个 host 工具回执，包括 2 次派工、4 次等待、2 次保存、2 次检查及其读取；全树 21 次工具调用（model 7/host 14），直接 17（11/6）。两 child 重叠 37.158s。收入检查实际工具执行约 400.5ms，开始时库存 child 尚未结束（提前 1.115s），检查结束后库存仍运行约 715ms。等待由软件承担，没有要求主模型轮询。

自适应不是 provider 失败：35 请求均完成，出现 7 个工具错误。先把 outputs 放错层级，再遗漏 delegation.sources，使两个隔离 child 找不到 CSV；软件没有越界读取父工作区。模型保留旧失败节点并在 revision2 增加两个新 worker，生成了候选，但候选内容格式与任务约定不一致，保存又猜错结果引用路径，最终没有父目录产物，也没有两项成功检查。四个 child 和所有返工均计入；未用独立重发或人工答案补成功。

退出后新 Node 进程读取了 9 个原 RunStore 记录，status/requests/tools/workflow 等原运行事实一致，完整记录经原验收的同等脱敏投影后 9/9 相等；原始记录与脱敏 evidence 的摘要不同不代表持久化损坏。direct/parallel 四份结果仍与已验字节一致。parallel/adaptive 分别保留 25/56 个图 checkpoint。此为实际冷读，未冒称这三组经历了崩溃续跑或 UI 冷开。

主要证据：metrics.json（`general/metrics-osVhjq/metrics.json`）、可读指标（`general/metrics-osVhjq/metrics.md`）、退出后核验（`general/postrun-readback.json`）。原轨迹：general/direct-ejSuBo、parallel-Qa9dZX、adaptive-3sOu5f。

## 4. GLX 三页首创（历史原结论；作者路径通过已按页首纠偏撤回）

原首创《雨水去哪儿》r10通过三页真实使用路径、预算 8000→5000→10000、三方案切换、超预算保留选择、700/500/0 升减少量和建议输入。独立保存、新 PID 冷开及自包含离线 HTML 通过；三页截图已由 root 直接看过，未见标题叠压或操作遮挡。原作采用已有全局控制台完成 0→1→2→1→0，不强制另造导航。三标题均是独立 guoling.text；交互完整源保存在 data.html，第三页原生 textarea 的完整 HTML 也保留。原候选与后验 project.json 完全一致，没有返修作品来换取通过。

| 主体 | 请求 | Total Token |
| --- | ---: | ---: |
| 主 Agent | 32 | 2,238,215 |
| 两个 child | 21 | 1,053,135 |
| 全树 | 53 | 3,291,350 |

原 root 运行 773.356s；全部 53 请求有 usage、provider 失败 0。工具共 68 次（model 54/host 14），其中软件 10 次 Job 等待、2 次派工、2 次页面读取检查。存在 11 个工具错误并在原 run 内处理，其中 4 次 child 使用父句柄被权限边界拒绝。

两个 worker 真实重叠 72.725s，较快页面检查比慢 child 结束早约 116s。但只有 comparison 实际制作了正式页面，context 只核对父已建立的页面；GLX 分工仍有浪费，不能声称两个制作分支都有效生产。两项图检查只是机械读取，真正业务和画面验收由后验另做。

GLX 没有连续质量 oracle，首次合格 T1 保留 null；773.356s 是运行时长。此前 High 明确路径样本仍有标题叠压、Max 同题样本通过，模型/提示/构建不同，不据此计算严格同质量提速。完整质量边界与实际截图见 [glx-review.json](glx/glx-review.json)，原全树用量见 metrics.json（`glx/metrics.json`）。跨页后预算/建议状态保持、手工修改标题回存未另验。

## 5. 验证与本轮收口修复

已有关键证据：
- LangGraph/checkpointer 7 项通过，含真实子进程在两种副作用窗口退出后恢复；checkpoint namespace、分支检查、条件及 revision 隔离均覆盖。
- Engine/图核心最终 5 文件 59 项通过：1794281999681-ecc42378。新增终态投影测试保留失败后主 Agent 继续修订的机会，只在父 owner 真正结束后将未完图收敛为 paused；原未知节点及操作身份保持。
- Native 原执行/源物化/取消集成 74 项、正式页 cold unknown 9 项、目标简报投影相关 10 项通过；既有实际 Engine+Native+Job+LangGraph 交接测试只替换 provider。
- 任务能力集成 48 项通过；后续 programmatic 发现窄修 10 项任务隔离和 11 项真实 Chromium/回执/并发/取消通过。首轮新增只读测试误期望写型 delegate.agent，已仅纠正为 delegate.readonly；workspace 下 delegate.agent 仍实际覆盖。
- 最终 Native 兼容/续接回归 7 文件 50/50 通过：1794282739406-351084c8，含真正消费文字成果的普通委派→isolated model resume→UI resume 链，原要求缺失/篡改不启动新 child。另两位未实施者分别审查来源/续接和真实 journal 身份区分，无阻塞。
- 能力生成器已生成且 --check 通过（154 文件），差异空白检查通过。最终统一 main/electron/e2e 类型检查通过：1794282912262-967de7ef。最后一次类型失败仅为新增测试的 JSON Schema 类型注解，已修测试，不改 runtime。
- 本地提交 11138239 包含 72 个文件；提交后同源构建通过：1794283066282-ae1ef5bd，buildId 为 2026-11-10T03-58-12-879Z-111382399649。构建未覆盖日常安装，也未新发付费模型验证；上面的真实样本仍保留各自原构建及原成本。

保留的早期失败：semanticRead20261019 两个旧断言仍期待对非法参数自动附 read 提示；未修改的 ToolInputDiagnostic 已按既有合同让模型修参数，未把它记成整库通过。没有运行全库大矩阵。所有开发失败日志保留，不以最后一条 passed 擦除过程。

本轮真实轨迹后的修复还包括：ordinary delegate 不因父已附 schema2 被误认为失效 worker；isolated 子任务显式续接沿原身份、来源和版本延续局部要求，不能倒灌父完整历史或恢复旧授权。显式 profile/skills 新选择按原接口应用，UI 续接继承最近局部选择；来源不可信时明确失败。Workflow 的公开说明澄清 inputs 不自动复制路径文件、sources/outputs 的位置；未声称这一说明已在新付费样本证明自适应改善。

## 6. 结论与接续（历史时点；当前状态见页首纠偏）

成熟内核已进入生产执行体系，独立上下文、软件等待/保存/检查和跨领域文件处理已真实打通。预编排有限样本获得明确的合格时间收益；自适应编排本样本失败，GLX 首创通过但尚无严格同构建直接对照。不能把“图完成”或“有重叠”当作普遍净收益。

下一优先事项是让文件来源、产物内容契约、结果选择与交付成为可复用的软件能力，减少主模型猜字段和手写图参数；根据真实新任务验证这些变化，不重复旧失败刷样本。继续保留简单任务直接执行及创作形态自由。通用外部 Agent CLI 协议、正式页冷态授权重接和更完整的失败图重规划仍未交付。

既有检查点的本轮实施任务 WORKFLOW-HOST-ADAPTER-20261110 已 verified；goal-audit 与 stage closeout 均通过，无 starting/running/orphaned 作业。G16 仍为 partial：whole-result-reliability 已按原证据核验，qualified-cost 仍 pending；沿现有 WORKFLOW-ACCEPTANCE-EVIDENCE-20261109 保留未完去向。G13 独立第二设备条件保持 partial。未进行 product closeout。当前没有需要改变产品默认行为、扩大权限或新增费用渠道的决策请求。
