# Workflow 重新评估与受控模型对照（2026-11-10）

状态：本轮架构重评、两次受控复测和观察器窄修已完成；目标通用编排层尚未迁移交付。基线 `ae202bf193e8069f8411253f9da8aab49c62f8bc`，复用 `ws_96838155f7` / `D:\果铃工作台`。本轮由用户指出的架构偏差触发：目标是主智能体编排、独立上下文子任务、脚本/外部Agent适配、并行生产和异步检查；上一轮GLX实际只是同一主运行的三阶段。旧结果不改写。

## 1. 纠正选型与范围

上一轮证明了自研DAG能接入原Engine，却没有用对等适配原型比较成熟内核。保留原模型循环、权限、History和持久化事实，并不要求在模型循环内自建调度器。LangGraph普通async节点已经成功调用未修改的真实ExecutionEngine，因此“成熟框架必然重建执行系统/形成第二个业务状态权威”不能成立。

当前路线改为：优先适配LangGraph作为Agent外的编排内核；保留果铃的JSON定义校验、能力注册、权限、事务、操作身份、版本和真实回执。Mastra作为第二候选，它的普通函数步骤同样不要求换掉果铃Agent。旧phase运行只保留原语义兼容，不静默把旧`kind:agent`改成子Agent，也不让两个调度器共同推进同一图。完成持久化与取消恢复适配后再替换试点调度职责；本轮尚未宣称产品迁移完成。

可复用的是已有执行安全与领域边界；应停止继续把单一`activeNodeId`主线程阶段调度扩展成长期通用内核。后续所需的循环、子图、动态分发、并行合并和恢复都是成熟内核已有的基础能力，不能在成本比较时删掉这些目标，再用零依赖解释自研更轻。

## 2. 当前产品到底具备什么

| 事实 | 当前边界 |
| --- | --- |
| `create/change/research`预设各有三个agent阶段 | 都使用同一个ExecutionEngine运行；没有独立worker、上下文或Skill配置 |
| `needs`传递阶段依赖和显式inputs | 不裁掉原messages；已加载工具族和历史继续累积 |
| 原生NativeTaskRunner已有独立子run/会话/工作区及容量管理 | 不是本轮新Workflow预设实际采用的路径；尚无节点级必要Skill/上下文合同 |
| tool节点可组合`delegate.agent`、`compute.run`、`local.run`和`job.wait` | 作业接受与完成分开；模型仍须拼launch/wait/结果引用。没有完整图级组合验收 |
| 原生/脚本作业可以后台重叠，纯读图节点也有并行 | `job.wait`仍串行轮询，批次结算后才推进frontier；主agent阶段占用时图推进停住，不是独立异步调度层 |
| 现有外部委派/本地进程入口可复用 | `delegate.start`为受验证开关限制的Codex特定路径，不是可随意插入任意外部Agent CLI的通用adapter；本轮未开启或调用 |

代码核查范围：`src/shared/workbench/workflow.ts`、`workflowGraph.ts`、`workflowExecution.ts`、`ExecutionEngine.ts`、NativeTaskRunner、DelegationJobService及相关工具服务。没有把“图可以引用某个工具”当作该完整编排模式已在产品中交付。

## 3. 对等技术原型

详细机制、源码、固定依赖和官方来源见[LangGraph原型](langgraph-spike/README.md)，不在此重复整个研究表。

- 固定`@langchain/langgraph@1.7.2`，独立目录安装，生产package/lock和runtime未修改。
- 两个不同输入/Skill名单的确定性worker通过Send并行；独立子图里快分支的check先于慢分支生产结束。平铺图对照存在superstep屏障，不能把普通并行图当作任意无屏障异步DAG。
- 实际Node机械子进程和条件汇合通过；一个普通图节点调用真实ExecutionEngine→AgentFileService→RunStore，真实file.read回执与新Store实例回读通过，provider是本地stub，外部模型0调用。
- interrupt后前驱一次、中断节点进入两次、后续作用一次；固定版本sync检查点的提交等待经阻塞saver验证。MemorySaver不是冷进程或掉电耐久证据。
- 最终durable job `1794269018602-9d1880ef`通过；首次节点与state channel同名失败保留。原型执行111.037ms不是产品性能指标。
- 整个隔离node_modules约50.67MB，22个依赖条目均标MIT；单LangGraph包npm展开约4.62MB。这里包含源码/types/maps/docs，不是安装包增量或内存测量。

仍需完成：图checkpointer与果铃持久化owner的适配；原生childRun/jobId重连；Stop/用户调整；工具已完成而图checkpoint未落盘的故障窗口；正式Skill/上下文隔离与真实模型验收。图状态、Agent运行状态和文档状态各管不同事实；同一事实只保留一个writer。框架不能替代副作用幂等与unknown不重放。

## 4. Luna与要求明确度：受控对照

此前不是从未明确要求导航。`output/navigation-repair-20261109/repair-MEWOzy`与`repair-Sb98Bu`均明确要求从首页进入比较、建议并返回。前者276.047秒/24请求/28工具失败，还暴露软件CSS丢失；后者1687.257秒/85请求/134工具，r20经13步作者路径和独立Chrome通过。成功返修不等于首次创作稳定，也不支持“Luna根本做不到”。

本轮最多两个新的长模型样本，条件为：既有原始要求/high → 首创前置明确整体路径/high → 完全相同明确要求/max。新要求只指定最终用户可操作的作品内跨页路径，不给代码、按钮样式或工具顺序；不改生产Skill或预设。默认模型配置不改；临时实验allowlist扩展xhigh/max，零模型隔离检查8/8通过（`1794269166114-c5350974`）。服务目录没有明确effort能力字段，不能以allowlist证明服务支持，实际请求与回执另记。

两新样本固定使用上轮build `2026-11-09T15-33-17-325Z-603d542efb4a`，相同prompt SHA256 `3ace76bb6dcee8de04e028d04a802d60ef954fdcc3c8a76039348456c1a89f9b`。`comparison-identity.json`固定选定runtime、harness、case和lock文件；不是整目录不可变声明。前置明确要求只对本实验生效，不把作者导航模式变成全产品硬规则。

### 明确要求 / High：导航实际通过，整体未合格

原run `cdf0cb83-1af4-4a49-90db-53ba3219e89d`以partial结束，harness因要求completed而保留failed。803.510秒、54请求/55工具、3,925,615报告总Token，54/54用量完整，无子run。make283.188秒，check456.279秒；check占主要成本，不能整体算流程固定开销。完整输入/缓存/输出/推理、失败和角色证据见[新总账](metrics.json)。

模型明确写入原生页选择对象和`node.click → location.go`规则，并坦诚声明：HTML观察工具没有提供页选择对象句柄，因此不能证明实际点击路径通过。独立Chrome对原HTML真实点击“02 · 比较”→“03 · 建议”→“01 · 情境”，正式location和可见root依次0→1→2→0，原SHA前后不变。证据：[high-review.json](high-review.json)、`consumer-WOCK5d/evidence.json`。这证明本样本明确要求下High能实现导航，不是又一次遗漏接线；一次成功仍不等于稳定首创。

同时发现确定的软件接线缺口：原生互动用`data-guoling-node-click`标记可点击对象，`HtmlActionPageScript`的控件判断、文字归属和meaningful过滤都不认识它。外层tabindex视口收走导航文字，回执只提供整页句柄，点击中心当然不能命中右上页选。这里不是旧样本“收到导航告警仍忽略”：本次告警为空，模型正确报告未验通。独立窄修已完成，见下文；冻结模型样本不回填修后能力。这一缺口不改写上轮实际未创建导航绑定的失败。

整体质量仍失败：首页原生标题与眉题叠压。后续独立9步实际操作验证草地/透水砖计算、预算8000→5000→10000、超预算选择保留、建议输入和返回时预算/选择保持，见`consumer-mlCmCf/evidence.json`；GLX冷开原harness未走到，不扩称已验。主Agent已经目检三页截图。初始独立消费者因open-shadow下多个body造成库存读取strict错误，仅修观察器并保留原失败`consumer-WPoKRS`，没有改作品。

### 同prompt / Max

durable job `1794270331518-2ca34aef`通过，run `5ccff21d-d1e8-425a-bb30-fc01e104ede0` completed。冻结selection为`reasoning.effort=max`，58次回执均正常返回`gpt-6-luna`，没有降档或新模型fallback；回执没有effort echo，不能据此判断内部实际思考预算。日常owner角色hash保持，两个新样本均未复制凭据。

Max也先被旧观察器挡住，随后在作品`global/overlay.json`新增标准HTML三按钮导航，使用已有`navigation.bindControl`和当前页订阅；这是作品r4→r5的修复，没有修改冻结runtime。首次按钮点击的后继观察曾失败，但dispatch/applied为真，下一次重观察确认已进入第2页，原错误保留。模型随后实际操作预算、方案、建议和返回。详细链路见`audit-notes.md`。

最终r5经原harness正式保存、独立进程离线冷开及同版HTML导出通过；原harness的`authored-path-pending`和candidate未判质量保持原貌。另由root对未修改的HTML独立验用：顶部作者按钮0→1→2→0（`consumer-k6SK8n`），10步原生下一页/上一页、两方案与两次预算变化、建议输入及跨页保持（`consumer-aSTNIa`）通过。三页1280×720画面逐页检查，未见标题叠压或主要内容裁切；实际GLX含三个独立原生标题、完整HTML程序源码，r5与磁盘hash一致。结论是**本样本满足本次代表性桌面要求**，边界见[max-review.json](max-review.json)。没有扩称移动端、可访问性全矩阵或单独人工改标题回存已验。

| 新样本 | 原运行秒 | 请求/工具 | 输入（其中缓存） | 输出（其中推理） | 总Token | 独立结论 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| 明确要求/High | 803.510 | 54/55 | 3,892,169（1,186,432） | 33,446（24,632） | 3,925,615 | 导航与业务交互通过，视觉失败，原run partial |
| 同prompt/Max | 1509.518 | 58/67 | 5,592,085（1,327,488） | 66,780（55,003） | 5,658,865 | 本次桌面要求通过，原run completed |

两样本共112请求/122工具，报告用量112/112完整，各1个root且无child。Max check为918.949秒/36请求/40工具，包含观察器障碍下的检查与返修。这里的秒数是原run.end墙钟，含内部返修；独立合格确认发生在后验，未连续捕获精确首次合格时点。单样本不支持稳定成功率或Max必然更优的因果判断。两个新长模型样本已用完，没有追加付费生成。

原始evidence/status保持原貌，独立判断另列。主模型自然完成、保存冷开、整体路径合格分别记录；不把未报告Token当0。

## 5. 上轮为什么变慢

上轮GLX：541.684秒/35请求/32工具/1,908,108报告总Token；历史同题W0为260.888秒/18请求/19工具/700,118Token，W1为297.048秒/24请求/23工具/1,030,231Token。均未通过当时的作者路径要求，不能用结束时间冒充首次合格效率；跨构建和不同制作轨迹也不足以把全部差额归因于Workflow。

| 上轮GLX阶段 | 请求/工具 | 阶段秒 | 输入Token | 其中缓存 |
| --- | ---: | ---: | ---: | ---: |
| design | 2/1 | 21.138 | 38,111 | 36,096 |
| make | 27/26 | 436.344 | 1,421,724 | 574,080 |
| check | 5/4 | 78.756 | 414,489 | 124,800 |

另有一次workflow启动请求，provider4.415秒、工具执行约74ms；没有workflow.status调用。check实际做了观察、输入、保存、导出和最终回复，不能把78.756秒全部算为流程空转。主成本在制作、更多读取/观察、交互和增长的上下文。

首个check的准备载荷1,078,445B、输入79,069Token，其中缓存24,960；显式design+make交接约380字符，原历史仍在。载荷字节数不是Token、也不是已捕获的线上wire正文。GLX没有子Agent或并行制作；已有analysis纯读节点有135/123ms重叠，不能说整个系统没有异步能力。

现有结果支持“上一轮没有兑现减负机制”，不支持“用户提出的隔离多智能体方案无效”。对三页短任务，启动、分工、交接、合并确可能大于节省；但不能仅按页数判断，互动复杂度和依赖才决定有无足够独立工作。分支并行降低关键路径的同时可能增加总Token，应同时计量全树用量、首次合格和必要返修。

## 6. 修正后的实施优先级

1. 首先建设Agent外的成熟内核适配与单一图调度owner：编排主Agent只承担目标、共享约定、取舍和必要重规划；普通任务仍直接调用原Engine。
2. 一个worker只接当前任务、必要共享约定、明确输入/输出引用和相关Skill入口；完整材料可按授权引用读取。给每个子Agent复制整个父历史不算隔离。
3. 先接原生Agent、机械脚本与校验；统一adapter还需说明外部Agent CLI的启动/附着、取消、结果/日志、文件范围和恢复身份，不能只视作任意shell字符串。
4. 用独立分支子图把生产与该分支检查串起来，使A的检查不等B生产；在汇合处处理版本/写入范围与整体体验。局部检查不替代跨部分实际验用，检查结果需对应实际产物版本。
5. 在冷恢复、既有副作用回执、取消/新要求不丢失通过后，接一个真实跨场景小工作流，计量全树上下文/Token、并发重叠与返修。既有三阶段测试不是这项目标的验收。

本轮原型与受控测试不冒充已经交付目标架构。G16的可靠性与成本收益目标保持未满足；不因一次提示或effort改善把有限样本写成稳定能力，也不继续以增加提示阶段替代真实worker编排。

## 7. 已交付的产品窄修与验证

`HtmlActionPageScript.ts`只补充识别现有`data-guoling-node-click`标记，使原生目标拥有自身文字和几何。没有按页面、导航文案或样片写专用规则；原权限、可见性、disabled、遮挡命中、fingerprint与实际输入派发守卫保持。

- 定向单测12/12：`1794272190304-b2e0ecb5`；main/unit类型：`1794272226310-81e4c9c1`；e2e类型：`1794272228104-3b82c137`，均通过。
- 真实Chrome旧/新消费者：`1794272432622-7e237549`通过。同一High HTML旧版0独立页选句柄、新版3个110×42句柄；真实HtmlActionService→页面目标校验→trusted mouse click，作者路径0→1→2→0。原HTMLhash不变、0模型/网络请求。说明和首次fixture时序失败保存在[observer-consumer](observer-consumer/README.md)。context/lease/frame port为明确fixture，限main frame，不冒充全Electron IPC或修后模型复测。
- 首跑fixture的document capture晚于原生capture，切页后旧标记已退休；只将被动取证增加到window capture并保留晚观察，未修改作者或生产处理器。首失败`1794272098210-1025d090`原样保留。
- 增量源码构建`1794272483688-cd191a38`通过，更新受影响Electron产物，身份见`build-info-observer-fix.json`；模型比较仍使用原冻结build，未补跑模型。

产品修复本地提交`8c807126`。源码构建的buildId基于提交前HEAD `ae202bf193e8`，包括同一已验观察器补丁；`build-info-observer-fix.json`保存构建身份，不能把它称作未修改的ae版本。没有push、发布、安装或覆盖日常版本。

默认模型、原用户成果和事前未提交文件保持。接续`WORKFLOW-HOST-ADAPTER-20261110`应完成Agent外LangGraph宿主/checkpointer适配及两个真实隔离Native分支，包含分支完成即检查、正式版本汇合、原callId/jobId恢复和Stop/新要求阻止旧派发。旧三阶段仅兼容保留；通用外部CLI adapter及Word/PPT在新内核下的真实集成尚未完成。
