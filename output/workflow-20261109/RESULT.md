# 通用 Workflow：架构、实现与真实验证（2026-11-09）

> **历史报告**　退场附件可用 `git show archive/integrated-20261215:output/workflow-20261109/metrics.json` 查阅，同目录还有 `glx-review.json` 和 `metrics.mjs`。

状态：通用核心已集成，真实动态资料处理与 Excel 共编通过；GLX 三阶段完成，但作者选定的整体使用路径仍未落实，弱模型创作可靠性目标尚未达成。基线 HEAD `603d542e`；复用 `ws_96838155f7`，保全开工前未提交项。此文件是本轮唯一结果说明，原始过程证据位于同目录及 `../workflow-product-20261109/`。

本轮授权范围：按用户的通用 Workflow 请求，在既有执行系统中研究、实现预编排与自适应图、真实跨任务验证，并保持简单任务直接执行及原模型配置。本地提交已授权，push、发布、覆盖日常安装不在本轮范围。通用底座可用与弱模型产品效果分别结算，不因软件测试通过改变后者结论。

## 1. 技术路线

选择在现有 ExecutionEngine 内增加轻量 JSON 图调度层，复用 RunStore、executeHost、工具网关、DocumentSession、History、Office owner、原生任务容量和作业回执。没有另建 provider loop、权限服务、业务数据库或副作用日志，也没有新增 npm 依赖。

路线收敛依赖真实 Engine 原型：不带图的直接任务仍只需一个 provider 请求；输入图可经原文件网关先执行；动态图可以并行读、条件分支和引用写入；新 RunStore 冷读后沿同任务续接，已完成写入不重放。这个原型回答了“既有执行链是否足以承载图”的关键疑问，没有为比较框架而重建执行系统。

| 研究路线 | 适用能力与本轮判断 |
| --- | --- |
| [Claude Code Dynamic Workflows](https://code.claude.com/docs/en/workflows) | 参考“模型形成编排、runtime掌握派发与汇集”的职责边界；脚本式多子任务适合大规模独立工作。本轮不引入 Claude Code 作为新的执行 owner。 |
| [LangGraph JS](https://docs.langchain.com/oss/javascript/langgraph/graph-api) | 成熟 StateGraph、条件边、循环、Send/Command 与检查点，是需要复杂子图/持久迭代时的首要复评候选。当前直接接入仍需将其 state/checkpointer 与果铃的已提交事实适配；本轮小型原型表明无需先付出此适配成本。未做各框架安装体积或性能实测。 |
| [Mastra Dynamic Workflows](https://mastra.ai/docs/workflows/dynamic-workflows) | 参考 JSON 定义、注册能力和统一执行入口；官方当前标 beta，已启动运行继续使用原图。本轮需要直接复用既有 Engine，并在同一任务安全修订未开始节点，未整体引入其 agent/storage 栈。 |
| [Temporal](https://docs.temporal.io/self-hosted-guide) | 持久执行和可靠活动调度值得借鉴；正式服务/worker 运维与当前本地单进程产品不匹配。不能把开发用单二进制或嵌入服务直接当成本产品生产分发方案。 |
| [Inngest](https://www.inngest.com/docs/self-hosting)、[服务端许可](https://github.com/inngest/inngest/blob/main/LICENSE.md) | 自托管并非不可行，但仍增加服务执行 owner；服务端 SSPL/Apache Future 条款不能等同于宽松许可 SDK。本轮没有采用或复制其代码。 |
| [DBOS TypeScript](https://docs.dbos.dev/typescript/reference/configuration) | 事务性持久工作流有吸引力；当前 TypeScript 系统数据库配置使用 Postgres，与现有离线桌面持久化重复。 |
| [XState](https://stately.ai/docs/persistence) | 适合状态机/交互 actor；恢复 snapshot 会重启 invocation，仍需原工具的身份与回执保障，不能自行解决未知外部副作用。 |
| graphlib / Workflow SDK 等 | 纯图算法或另一套 runtime/compiler 分别解决较窄或不同的问题，没有替代当前 Engine 集成的必要。 |

这里是针对果铃现状的兼容性判断，不是各框架总体优劣排名。未来增加高级调度，应继续经同一个工具执行边界；若循环、子图和回放复杂度持续增长，重新用小型适配原型评估 LangGraph，避免把本层扩成第二个执行引擎。

## 2. 统一模型与唯一状态权威

- `src/shared/workbench/workflow.ts`：`schemaVersion:1` 定义、agent/tool 节点、`needs`、`when` 和执行状态。
- `workflowGraph.ts`：JSON/图校验、DAG/引用范围、ready frontier、条件跳过、乐观 revision 修订；只解析 JSON 路径，不执行表达式。
- `workflowExecution.ts`：结果来源、阶段输入投影、作业接受与完成区分、未完成节点及新输入审阅判断。
- `ExecutionEngine.ts`：唯一调度 writer；provider 回合、工具执行、Stop、用户调整、最终结算都沿现有链路。图状态只是 `ExecutionRunRecord.workflow` 的可选部分，由原 RunStore journal/checkpoint 保存。
- `WorkflowTools.ts`：单一 `workflow` 控制工具及 create/change/research 三个短预设；仓库 `orchestrate-workflow` Skill 与原能力生成/发现体系已接入。这些是可修改的初始流程，不把尚未产生质量收益的 create 预设称为成熟可靠模板。

主助手决定内容、阶段及取舍；软件决定依赖何时满足、合法能力、调用身份、结果传递和恢复。agent 节点是当前主助手沿原模型执行的阶段；只有显式 delegate 才创建子任务。没有自动 Planner、模型升级或成本模型切换。

普通工具输出引用原 run/call/message；`complete.output` 提供显式阶段 JSON 并保留可读来源。当前阶段及必要依赖在每次请求中投影，原模型历史仍由同一个运行管理。原生子任务在接受委派时、容量排队前冻结需求和完整阶段输入；简报裁剪后可经子工作区的实际冻结文件读回完整内容，不扩大父历史读取权限。

检查阶段同时依赖最初的设计/修改范围/问题与制作/修改/分析成果，避免只接到一句“已完成”便失去原约定。作品的实际使用方式仍由作者选择，软件不强制页按钮或固定导航。

## 3. 已实现能力与边界

| 已实现 | 当前边界 |
| --- | --- |
| 无图直接执行、三种预设、模型生成同一 JSON 定义 | 简单任务默认不建图；预设选择与规划仍由模型按任务决定 |
| 串行、依赖汇合、条件跳过、独立纯读并行 | 复用既有纯读 allowlist；写入受原串行/事务边界控制，主助手阶段不并发 |
| 依赖输出 JSON 引用、工具/脚本/作业/原生委派组合 | 仅 agent/tool 两种图节点；脚本、用户决策和等待沿现有正式工具复用 |
| 修改未开始节点、追加节点、revision 冲突拒绝 | 已开始/结算节点不改写；尚无原生循环、Send/map、嵌套子图或补偿语法 |
| 暂停、同任务恢复、Stop、显式安全重试 | 直接 retry 限已确认失败的助手阶段/纯读取；写入和作业不自动重放 |
| 调度前保存调用身份，原回执查证，未发起节点换 attempt | 不承诺任意外部副作用 exactly-once；unknown 保留并阻断重复执行 |
| 用户调整及续接后的 `needsReview` | 旧图先交回模型；revise 或 resume 才确认既有输入版本，迟到调整不能被旧控制调用吸收 |
| provider 工具别名精确归一化 | 只匹配当前已公开工具的唯一真实别名，落盘 canonical；原控制参数保留，未知名称拒绝 |
| JSON 图可保存并重新调用，Skill 可发现 | 未建设自动成功路径学习、工作流市场、可视化图编辑器或自动成本调度器 |

阶段成功只代表本阶段交接，不能替代整项任务的文件保存、实际操作和质量验收。当前主阶段共用历史，不能声称已经实现节点级上下文隔离或普遍降低 Token。

## 4. 真实产品样本

全部使用隔离实验 profile 的 GPT OAuth / gpt-6-luna high，原有日常角色未升级。每个样本保留原 run、事件、失败、原文件、截图及选定 runtime/harness 前后哈希。没有把固定图 fixture 当作真实模型验收，也未把同机新 PID 当作 G13 独立设备验证。

| 样本 | 原运行区间 | 模型请求 / 工具 | 已知输入 / 输出 Token | 实际结果 |
| --- | ---: | ---: | ---: | --- |
| 动态资料处理，首次 | 93.650 秒 | 6 / 9 | 119,186 / 2,000 | 首个图因 provider 别名拒绝，模型自行纠正后图完成、业务数值正确；验收器因未约定字段类型而失败，原失败保留 |
| 动态资料处理，别名修复后 | 40.961 秒 | 4 / 6 | 77,617 / 1,358 | 真实别名归一化、两源并行读、分析输出引用写入、读回及来源保全全部通过；工具错误0 |
| Excel 人机共编 | 107.752 秒 | 11 / 8 | 293,104 / 2,057 | 人工未保存137、公式/跨表合计385、共同History撤销重做、显式保存及新PID离线打开通过；一次错误路径读取后修正 |
| GLX 三页创作 | 541.684 秒 | 35 / 32 | 1,892,576 / 15,532 | 三阶段 completed、r7保存/新PID冷开/同版离线HTML通过；入口缺作者跨页接线，作者所选整体路径未落实，独立作品验收失败 |

Token 统计为服务返回的已知输入/输出小计，缓存与 reasoning 是其中子集，不能重复相加或据此臆算金额。区间取原 `run.end`，不是会随后验变化的 updatedAt；未持续观测精确首次合格 T1。两次资料处理仅能说明本次接线错误被消除，不能由单样本耗时差宣布稳定提速。

资料处理第二次的最终文字还误把内部 agent 阶段称为外部 Agent；真实记录只有当前主 run/原 Luna。已明确节点语义，保留原错误表述，不把软件实际合规和模型自述混为一谈。Excel 也显示重复 status 和提前完成修改后的空阶段开销；这个小修改不应在默认路径机械套三阶段。

GLX 沿历史同一业务 brief，仅追加“使用 create 预设，可按实际调整”的一句指令，没有增加导航方案。design 明确选择三页自由切换，`task.note.experienceFlow` 也记录 designed；check 的输入包含 design 与 make。实际 check 只直接观察第三页、填写建议、保存、导出，收到两次作者导航覆盖不足诊断后仍自然结束。离线入口截图与实际控制库存没有作者切换入口；默认键盘/宿主功能存在，不能因此称作品绝对无法翻页，也不能代替本次作者约定已落实的证据。没有让验证者补写导航或借编辑器页签过关；原 harness 的 `authored-path-pending` 保留，独立失败另见 GLX 审阅（`glx-review.json`）。

GLX 分阶段为 design 21.138秒/2请求、make 436.344秒/27请求、check 78.756秒/5请求，另有1次启动请求；没有 status 查询或子任务。三条工具错误分别是作品建立前记录体验方式、错误的 surface.add 包装、过期输入句柄，均保留。主要成本在制作，不能归因于状态查询。历史 Luna W0 为260.888秒/18请求/19工具/700,118已报告总Token，W1为297.048秒/24请求/23工具/1,030,231Token，作者路径均失败；本轮541.684秒/35/32/1,908,108Token仍未合格，不具备同质量提速或稳定可靠性结论。跨构建且单样本，不把差值全归因于 Workflow。

全部四个模型样本合计784.047秒、56请求、55条工具记录、2,403,430个已报告输入+输出Token，用量覆盖56/56；无子run/native job。Office三次status所在整轮共29.755秒provider时间、82,679Token，这是整轮足迹，不能当作可直接扣除的因果增量。角色隔离证据证明owner角色配置hash不变、未复制凭据、仅实验profile覆盖为Luna high/native1；没有整个owner目录hash的证据。完整口径、缓存/推理子集及原失败见可重算指标（`metrics.json`）与汇总脚本（`metrics.mjs`）。

## 5. 验证与接续

最终统一回归 `1794239187801-c363d882`：13文件、175/175通过、0失败，35.62秒。覆盖真实Engine/工具入口、动态图/条件/引用/纯读并行、同RunStore恢复、Stop/用户调整/旧图审阅、未知副作用不重放、Office范围及原生子任务冻结交接。另有既有创作观察/NI07/体验测试28/28通过。早期失败均保留：缺失真实 DeliveryService 的 GLX fixture、旧 NI07 未安装协作服务/退役 task.finish、旧类型 fixture、能力目录及依赖预期已分别定位；没有通过删断言或延长 timeout 掩盖失败。

正式源码构建 `1794238372632-25c0d3e4` 通过，内含 Electron tsc；最终独审复算 player/renderer/electron 的全部构建输入与输出指纹和 source-launch-state 相符。实际GLX build为 `2026-11-09T15-33-17-325Z-603d542efb4a`。主工程类型 `1794238405435-bdea95ed`、E2E类型 `1794238407205-d95e341b`通过；主工程tsc后仅改过preset测试的依赖预期，已由最终10/10测试覆盖，不能称整棵最终工作树重新跑过主工程tsc。能力与Skill已由原生成器更新，未新增依赖。最后的 `git -c core.whitespace=cr-at-eol diff --check` 通过。

原生交接的排队快照、完整材料可读、停止和同身份去重由真实Runner/文件服务集成测试覆盖；本轮没有实际多模型并行任务，不能领取净并行收益。恢复测试用了新的RunStore冷读和相同任务续接，未做每个副作用窗口的OS强杀或掉电验证。Office真实新Workflow只测Excel，Word/PPT保持未验边界。

后续优先级：
1. 先做一个通用、最小的“验用义务—成果版本—真实回执”原型：Agent选择关键关系及验用方式；软件区分入口开始的真实动作轨迹和直接观察某个内部片段。允许开放使用、键盘/已有路径及显式修订约定，不按页数强加按钮。它必须依附现有观察/结果owner，不能新建文档writer或用一串完成字段冒充证据。本轮尚未实现，不把仅新增integrate提示阶段作为已解决机制。
2. 依据真实长任务决定阶段上下文隔离/投影优化；当前needs只控制依赖和显式inputs，主阶段仍共享历史。先减少无收益的阶段和status，简单任务继续直接执行；不默认提高模型。
3. 为明确需要的业务增加循环/子图、动态批量分发或持久定时等待；在复杂度增长前复评成熟调度内核，避免轻图层无限膨胀。
4. 进一步验证 Word/PPT、真实多智能体净并行收益和OS崩溃窗口；只在有新机制或新业务时做有界实验，不为改变负结果重复首创。既有G13独立设备条件不变。

本轮没有需要用户另行决定的产品定位或默认模型变化。仍未完成的是弱模型整体交付可靠性与成本收益；已有通用核心及两个跨领域成功样本不能替代这项目标。
