# LangGraph 对等适配原型（2026-11-10）

## 结论

此前以“LangGraph 必须再引入 Agent/provider 循环，或必然形成第二个状态权威”排除它，论证不成立。LangGraph 是可嵌入的图运行时；节点可以是普通 async 函数。此次固定版原型已经让一个普通图节点调用未修改的果铃 ExecutionEngine，实际通过原 AgentFileService 读取文件并使用原 RunStore 保存、冷读运行记录，没有使用 LangGraph Agent、模型适配器或外部模型。

这不是完成了产品迁移。当前可执行证据足以把 LangGraph 提升为“Agent 外通用编排层”的首选适配候选；不能再以仅证明自研 DAG 能运行作为内核选型的对等比较。下一项应验证原持久化/授权适配与实际跨节点恢复，再决定替换现有薄图调度职责。当前图定义校验、权限和副作用语义仍是可复用成果。

## 实际执行结果

入口：run-spike.mjs。依赖只装在本目录；根 package.json、lockfile、产品源码和 dist 均未修改。

| 案例 | 结果 | 证据边界 |
| --- | --- | --- |
| StateGraph 普通 async 节点 + 注入宿主执行适配器 | 通过 | 没有 createAgent 或 LangGraph provider loop |
| Send 的两个独立 worker 输入与 Skill 清单 | 通过 | 每个执行适配器仅收到自己的 id/number/task/skills；worker 是确定性 fixture，不是付费子 Agent，Skill 名单尚非产品解析器 |
| 独立子图流水推进 | 通过 | 最大并发 2；fast.check.start 在 slow.work.finish 前发生，使用门控而非随机耗时判断 |
| 平铺图对照 | 通过 | 同一 superstep 的慢分支未完成时 fastCheck 不启动；不能把普通并行图说成无屏障异步 DAG |
| 实际 Node 机械进程与条件汇合 | 通过 | 启动 mechanical-worker.mjs 子进程一次，14+26=40，进入 accepted 分支 |
| interrupt + checkpoint 续接 | 通过 | 重新编译图实例但复用 MemorySaver；prepare=1、interrupt 节点进入=2、apply=1 |
| 同步检查点屏障 | 通过 | 阻塞 step 0 的 saver.put 时首用户节点未进入；阻塞完成 step 1 的写入时下一 effect 未进入 |
| 真实果铃 ExecutionEngine 节点 | 通过 | 2 次本地 stub provider 请求，1 次真实 file.read；原运行 completed，原 RunStore 冷读 completed，record.workflow 未启用 |

results.json 保存前五组语义案例和顺序时间线，总计 111.037 ms。这是小型机制原型运行时间，不是产品性能基准。
real-engine-results.json 保存实际 Engine 案例，原运行 ID 为 e46e838f-1326-4582-9026-63f7b8d772c2。

安装 durable job：1794268866221-8fde6689，22 个依赖条目安装成功，日志报告 23 秒。
最终测试 durable job：1794269018602-9d1880ef，passed / exit 0。
首次原型 1794268974863-74ce1b3a 因节点名称与 state channel 同名而在编译时失败；修正原型命名后通过，失败日志仍保留。

## 持久化核验中需要纠正的事实

固定安装 @langchain/langgraph@1.7.2，其 Git tag 对应 commit：

2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c

官网 JavaScript checkpointers 页面当时仍写 sync 主要在 invocation 结束时等待，首用户节点可能先于首次检查点提交。该描述与已发布 1.7.2 源码及此次运行结果不一致：

- libs/langgraph-core/src/pregel/loop.ts 的 completed-superstep 路径在安排 checkpoint 后，sync 模式执行 _awaitCheckpointerPromises()，然后才继续下一步。
- 该修复已记在 1.4.8 CHANGELOG，PR #2604。
- 本原型直接阻塞固定版 saver.put 的 Promise，证实 step 0 和 step 1 屏障。

因此，不能再把上述过期 JS 文档当作当前 LangGraph 必然缺少同步屏障的证据。源代码、固定包和实际原型三者共同用于本次结论。

但同步写检查点仍不等于外部副作用 exactly-once。进程可能在副作用发生后、结果回执可靠保存前退出；节点/interrupt 也可从函数开头重进。外部进程、原生子运行和工具仍须使用果铃的稳定操作身份、durable admission、原回执查询，以及 unknown 不重放的规则。

## RunStore 适配还要做什么

本原型真正复用的是“已有 Engine 的 RunStore”，**没有实现 LangGraph checkpointer → RunStore 的适配**。MemorySaver 的暂停/续接只演示同一进程内语义；没有声称进程重启、断电耐久或故障注入通过。

官方 BaseCheckpointSaver 当前合同至少包括：

- getTuple(config)：checkpoint、metadata、parentConfig、pendingWrites。
- put(config, checkpoint, metadata, newVersions)：提交新的检查点。
- putWrites(config, writes, taskId, taskPath?)：保存并行节点中间写入；必须遵守对应版本的写入排序约定。
- list(config, options)：按线程/命名空间读取历史。
- deleteThread(threadId)：生命周期清理。

适配必须保存 thread/checkpoint namespace、channel values/versions、parents、pending writes 等运行时数据；当前 WorkflowState.nodes.status 并不是该合同的替代品。

现有 ExecutionRunStore.save 对文件 I/O 排队且 fsync，但在调用时捕获整个 record；它不自动合并两个独立 writer 的过期副本。正确接法应让已有任务 owner 串行接收 checkpointer 提交，或者明确拆分不同事实的持久 owner。不要让旧 advanceWorkflow 与 LangGraph 同时决定同一节点是否可启动；UI 的节点状态应由单一调度源投影。即便都存在一个文件里，双 writer 也不会自动安全。

建议把图运行时职责放在 Agent 外：

- 通用编排运行时拥有图控制流、依赖、子图与图检查点。
- 果铃 Host 执行接口拥有权限、工具事务、外部 job/进程身份、取消、版本和原始回执。
- 现有 ExecutionEngine 继续作为 Agent 节点内部的模型/工具循环；简单任务直接调用它。
- 外部 CLI、脚本、纯工具和校验节点通过注册的宿主 adapter 执行；模型不能用任意生成的 JS 获得进程或文件权限。
- 输出主要传递 artifact/receipt/childRun 引用。把整个主历史继续塞入每个 worker 并不是 LangGraph 的要求。

此次真实 Engine 案例通过公开 start/wait 调用，不触碰私有 executeHost。产品接入独立工具节点仍需公开一个受控宿主执行接口或提取现有会话执行职责；绕过私有方法直接调用文件/进程服务不算完成适配。NativeTaskRunner 目前又要求有效父运行/权限派生，这部分关联与取消恢复也未在本原型迁移。

## 动态编排与长期成本的公平比较

LangGraph 已提供条件路由、循环、Send 动态分发、reducer 合并、subgraph、interrupt、checkpoint 和 retry 等内核能力。JSON 图描述、允许的节点注册、权限校验、版本/CAS、工具结果解释和产品验收仍属于果铃。引入框架不能删除这些产品合同。

生成可持久化 JSON 后再编译成真正节点/边的方式值得优先验证；不应只把现有自研调度循环整体包进一个 LangGraph 节点，再称已复用其图调度。对暂停图修改拓扑，官方支持边和新节点变更，但待恢复节点不能随意删除/改名。果铃“只改 pending”的规则如何映射与迁移，仍须具体测试。

现有薄图的优势是近期改动少、已与原 stop/steering/receipt 合同接通、简单执行无新包。它目前缺少循环、独立子图、Agent 上下文隔离以及更完整的异步生命周期。若这些本来就在明确目标里，继续逐项自研会承担相应实现、恢复和升级测试成本；不能把它们从比较中排除后再宣称自研更轻。

LangGraph 的成本则是适配持久化合同、宿主取消/恢复映射、状态 reducer 学习、版本升级和依赖体积。普通图的 superstep 屏障确实影响时延；本原型证明独立子图可让每条支线内部继续推进，最终汇合仍等待各支线。不是免费获得任意 ready-node 即时调度语义。

下一项最小产品适配应覆盖四个实质场景，而非继续扩大 toy 示例：

1. 用现有任务 owner 完成 checkpoint adapter，并执行冷进程恢复。
2. 在工具返回之后、图 checkpoint 之前注入中断，凭原 callId 找回回执，不再次写入。
3. 外部 job/原生子 Agent 重连原 jobId/runId，验证取消和新用户要求阻止旧计划继续。
4. 保留同一产物版本的输入与证据引用，接入一个真实短工作流；不以图 completed 代替交付合格。

这四项通过后可以迁移试点，退出试点里的旧调度职责；没通过就保留明确阻塞事实，而不是宣称已完成通用基础设施替换。

## 依赖、许可与离线边界

dependency-evidence.json 与独立 package-lock.json 保存此次可复核数据：

- LangGraph 单包 npm unpackedSize：4,619,124 bytes。
- 隔离安装的完整 node_modules：50,674,864 bytes / 5,612 文件 / 22 个 package-lock 依赖条目。
- 22 个条目的 license 字段均为 MIT。正式分发仍须保留相应版权与许可文本。
- 上述安装目录包括源码、类型、map、文档和完整传递依赖，**不是** Electron 安装包增量、压缩体积、内存占用或启动耗时；本轮没有打包基准。
- 包包含 @langchain/core、checkpoint、SDK、langsmith 等依赖，但未要求启动 LangSmith/Agent Server，也没有安装模型 provider 包或调用模型。
- 此次未执行断网注入或网络流量审计，因此只证明无需外部模型完成这些本地案例，不把它写成所有环境配置下零网络连接的保证。

## 同类候选的纠正

Mastra 的 createStep.execute 也可以调用普通函数，不能因为它还提供 Agent 就推断必须接管果铃 Agent。其官方动态工作流直接支持 JSON 引用已注册 primitives，值得作为第二候选；本轮未安装或对等实测它，也没有据官方 HTTP 示例推断必须部署整套服务。

DBOS TypeScript 的官方当前集成说明要求 PostgreSQL，且提示不可由常规 JS bundler 直接打包；在本项目离线 Electron 约束下适配负担更明确。XState 是成熟状态机/actor 路线，但稳定版的恢复会重启 invocation，不能直接当作副作用去重的 durable workflow 内核。Effect Workflow 是可继续比较的底层方案，但会引入其 Effect/Layer 编程模型，本仓库目前没有该基础；尚无证据它比 LangGraph 更低成本。

因此本次推荐是优先完成 LangGraph 宿主适配，保留 Mastra 为第二候选，而不是立即宣称任何框架全面优胜或继续默认自研。

## 官方证据 URL

- 定位与不必使用 LangChain Agent：https://docs.langchain.com/oss/javascript/langgraph/overview
- 节点、普通状态、图迁移：https://docs.langchain.com/oss/javascript/langgraph/graph-api
- Send 与独立输入：https://docs.langchain.com/oss/javascript/langgraph/graph-api-send-command
- 子图：https://docs.langchain.com/oss/javascript/langgraph/use-subgraphs
- Checkpointer 合同：https://github.com/langchain-ai/langgraphjs/blob/2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c/libs/checkpoint/src/base.ts
- 1.7.2 tag 到 commit：https://api.github.com/repos/langchain-ai/langgraphjs/git/ref/tags/@langchain/langgraph@1.7.2
- 固定版 sync 屏障：https://github.com/langchain-ai/langgraphjs/blob/2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c/libs/langgraph-core/src/pregel/loop.ts#L1288-L1293
- 1.4.8 修复记录：https://github.com/langchain-ai/langgraphjs/blob/2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c/libs/langgraph-core/CHANGELOG.md#L325-L333
- 当时落后于实现的官网 JS 文档：https://docs.langchain.com/oss/javascript/langgraph/checkpointers
- 固定版许可：https://github.com/langchain-ai/langgraphjs/blob/2d4f48ddaeeafb015320420dfc77d4d7dbd3a43c/LICENSE
- 固定版 npm 元数据：https://registry.npmjs.org/@langchain%2flanggraph/1.7.2
- Mastra 普通步骤：https://mastra.ai/docs/workflows/overview
- Mastra JSON 动态工作流：https://mastra.ai/blog/introducing-dynamic-workflows
- DBOS 当前嵌入约束：https://docs.dbos.dev/typescript/integrating-dbos
- XState 恢复语义：https://stately.ai/docs/persistence
- Effect Workflow 接口：https://effect.website/docs/v4/api/effect/workflow/WorkflowEngine
