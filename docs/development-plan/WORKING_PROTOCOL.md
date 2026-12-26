# 开发操作参考

治理原则统一见 [DEVELOPMENT](../../DEVELOPMENT.md)。本页只在实际动作需要时读取；历史版本按[归档索引](../archive/README.md)查询。

<a id="refactor-evidence-and-preserved-behavior"></a>
<a id="core-journey-selection"></a>
<a id="shared-business-closure"></a>
## 1. 定位与改动

从用户实际入口、当前稿和直接消费者定位。结构迁移在现有任务说明中写明原责任、目标责任和受影响保留行为；实际基线包含有效未提交成果。保持单一业务 owner，同批接通必要消费者并退出被替代决定，不以 re-export、空 Facade 或第二 writer 收尾。

<a id="enforceable-methodology"></a>
接口、能力说明和实际分发消费者同源更新。产品基础正确性不依赖创作 Skill；生成器已有语义核验时不紧接同义 check。没有产品影响的文档改动只检查入口、链接、生成一致性和范围。

## 2. 何时停止或改道

能决定修改边界就停止调查；目标与可信失败路径覆盖后停止追加验证。新问题只有影响当前承诺或推翻有效证据才扩面。遇产品边界按方法论暂停相关支线；用户明确要求只研究/只整理时不进入产品开发。

## 3. 敏感边界

涉及数据/Schema、History、保存、跨进程异步、Runtime/Player、权限或核心入口时，核对 [架构合同](ARCHITECTURE_CONTRACT.md) 的相关部分、直接调用双方及失败/撤回路径。对真实用户文件用副本；不把“敏感”扩大为全仓矩阵或通读历史。

<a id="independent-structural-review"></a>
### 3.1 独立评审

迁移正式 writer/History/保存/资源所有权、替换成熟核心入口或算法、删除受支持消费者、改变权限或实质削弱验收保护时，由未参与该候选实现的另一执行者审实际 diff、调用者和证据。已批准方案可直接实施，候选交付前完成此审查；新结构选择未定时先核边界。有效评审复用，修正仅补相关差异；风格建议不阻断，作者自检不冒充独审。

## 4. 选择充分验证

| 本次改变的属性 | 首选证据 |
|---|---|
| 局部逻辑/合同/类型 | 最近层真实测试或类型检查 |
| 保存、历史、资源、恢复 | 正式消费者的往返与必要失败反例 |
| UI、视觉、布局、互动 | 对应实际入口与渲染 |
| 领域职责/依赖方向 | 实际调用与现有边界检查，加代表行为 |
| 制品身份/完整性 | 仅这类目标使用 hash/字节比较 |

验证数量由风险决定，不设“最多三条”或固定全矩阵。先看命令过滤和 npm 生命周期，避免局部检查暗中启动全量构建、模型或收费调用。已有相关集成必需检查保留；只有受影响、失败含混或真实集成风险才扩大检查。

不把零匹配、skip、缺报告或只到准备阶段当通过；不删除正确断言、提高重试或改基线洗绿。原测试错误或等价覆盖迁移要说明依据；实质保护变化纳入独审。重试须有新信息或明确瞬时故障依据；无关历史红例记录后返回主线，任务要求恢复的旧能力仍需完成。真实模型验收中不由验证者代写作者作品。

## 5. 协调与任务卡

跨执行者/会话交接、重叠写入或真实阻断才建卡，使用 [六字段模板](TASK_CARD_TEMPLATE.md)。`active` 要有当前唯一 writer；共享实体文件顺序集成，独立叶子可在明确范围内并行。先核旧 active 的实际接手事实，不按日期抢锁，也不让无人执行的历史锁永久阻塞工作。

任务板由 `npm run generate:task-board` 生成，不手改。当前卡完成后删除；未完成目标先在唯一结果/执行方案中承接，历史任务不继续充当当前协调卡。写锁按模板的现有标签表达；`legacy-inventory` 台账单独一个 writer，不另造登记平台。

## 6. 删除与撤回

删除实现前核实际静态/动态消费者、配置/IPC、保存/运行/导出及支持义务；`legacy` 名称或新目录存在不构成删除依据。沿现有 `inventories/legacy-consumers.json` 核查，不另建台账。撤回只针对本批候选，保全原有 dirty、用户文件、人工修改与恢复稿。

Windows worktree 的共享依赖若为 junction/symlink，清理只移除本轮创建的连接，禁止沿连接递归删除真实目录。

## 7. 交付与外部动作

结果只记录一处：改好了什么、直接证据、仍未完成什么、下一步。状态页只在交接或重要变化时写短摘要，计划不复制日志。代码候选、实际用户体验、作品合格与用户验收分别说明。

用户已授权在本仓库按已验收的开发任务提交推送。打包发行、部署、新凭据、采购与收费渠道仍按当次授权执行。开发模型配置不改产品默认。当前有效账号和限制见[当前状态](CURRENT_STATUS.md)。

<a id="task-git"></a>
### 任务验收后自动提交推送

本地开关为 `git config --local guoling.autoPush origin/main`，只在跟踪该目标的 `main` 上使用。新克隆默认关闭。用 `git config --local --unset guoling.autoPush` 关闭本机当前仓库的自动提交和推送。

1. 主 Agent 核对集成结果并验收一个独立任务后，照常执行 `node scripts/execution-checkpoint.mjs task <patch.json>`。本次 `verified` 补丁列出 `evidence`、`modifiedFiles`，保留任务原有目标关联。按[分工](AI_NATIVE_RECURSIVE_GOAL.md#rounds)核对相应独立证据后逐项登记与提交，其他支线可继续。用 `commitMessage` 指定提交标题，省略时取首条变更说明或任务 ID。
2. 默认按本次 `modifiedFiles` 的仓库相对路径逐文件提交，增删改都可包含。清单含目录、产物或不属于本次提交的文件时，另给 `gitFiles` 替代清单。仅列完整归属本任务的文件，同一文件混有其他工作时先分开。不要带入凭据、个人资料和本地日志。检查点仅在确需交接且检查过内容时明确列入。
3. `gitFiles: []` 跳过本次 Git 操作。无文件和 `supportOnly` 的辅助任务默认跳过，后者可显式提供 `gitFiles`。仅从其他状态进入 `verified` 时触发，不沿用旧清单。单项测试通过、重复登记、恢复检查点和审计均不触发。
4. 检查命令回执中的 `git.status`。只有 `pushed` 表示已读回远端提交号，核对 `target`、`commit` 和 `files`。未改变文件不制造空提交。若部分暂存、分支不符或本地已有未同步提交，保留现场。推送失败会返回非零并保留本地提交与验收结果。先查 `git status -sb` 和 `git ls-remote origin refs/heads/main`，确认尚未收到且历史可快进后按报错中的精确提交号补推。不要强推、盲重放或把失败报成已同步。

## 8. 中断恢复

仅对已批准的历史五层范围，`goal-audit stage` 只读列出当前层必要条件、缺口与范围外诊断。`closeout stage` 复用同一判断，通过才前进。层级来自同一检查点中目标的 layer 与最后的通过回执。无参数的 `goal-audit` 和 `closeout product` 仍核对完整合同。首次尝试、返修与人工补交各自留证，禁止改写首次记录。

`EXECUTION_CHECKPOINT.json` 记录本轮任务、实际修改、验证、进程、日志与下一动作；它不拥有产品数据，也不代替 Git/文件/真实验收。主 Agent 集成任务状态，后台命令由 `scripts/execution-checkpoint.mjs` 自动登记、每 10 秒落盘、结束记录退出码。写入使用排他锁、同步临时文件和原子替换；上一份保留在 `output/execution-checkpoints/previous.json`。

- 新批次首次用 `node scripts/execution-checkpoint.mjs init <batch-id>`，已有状态不覆盖。恢复直接看 `reconcile` 返回的任务、关联判据、最近测试和未结进程。进行中和受阻的任务排在前面。单独只读查询用 `status`。进程存活不能证明工作有进展。
- 接续/收口用 `goal-audit` 核对目标与证据。已完成目标的 `output/**/win-unpacked/` 解包产物缺失时列入审计诊断，原回执及其复审继续校验。目标更新用 `goals <patch.json>`，提交的证据须能核验实物。阶段/产品收口用 `closeout stage|product`，未完条件及后续去向须保留，CURRENT/NEXT 只同步该差额。
- 工作单元开始/完成/受阻时调用 `task <patch.json>`；patch 包含 `id`、`status`（pending/in_progress/verified/blocked）、`modifiedFiles`、`changes`、`nextAction`、必要的 `blockers`；verified 必须附 `evidence`。只在重要里程碑同步状态页和执行方案。
- 测试、构建及可独立执行的确定性操作用 `run <spec.json>`。例如 `{"taskId":"T1-check","label":"定向回归","command":["node","node_modules/vitest/vitest.mjs","run","tests/unit/example.test.ts"],"timeoutMs":null,"nextAction":"核对行为结果"}`。示例中 `timeoutMs: null` 持续记录心跳并等进程实际退出。实验按[当前方案](INTERACTIVE_CREATION_PLAN.md#accept)设批次截止，保留已有结果和未决回执。有明确时限的命令沿用对应数字。命令使用真实程序和参数数组，不经隐式 shell。Windows npm 可通过 `node` 执行 npm CLI。启动即返回后台 supervisor PID、日志和结果文件，命令不依赖当前工具连接持续存活。
- 命令成功、失败或超时只记结果和日志。用 `task` 登记验收和确实受阻的任务。实际恢复工作时先把原任务改回 `in_progress`，再按结果签收对应判据。命令不覆盖任务的 `nextAction`。进行中的任务未填返回点且最近命令成功时，摘要可显示该命令给出的提示。
- 进程未结算时拒绝同任务重启、验收和收口。监督进程丢失且无结果时标为 `orphaned`，副作用未查清前不得重放。确认监督进程和子进程都已退出、核清副作用后，用 `resolve-run <resolution.json>`（`jobId`、`note`、`evidence`）单独保存依据。结算后进程记录为 `resolved`，原命令结果仍为 `unknown`。脚本从不自动重放。
- 检查点损坏时保留损坏文件后显式 `restore-previous`，随后重新核对 Git、当前进程和日志，不能把回退后的旧记录当作最新事实。此机制减少中断损失，不承诺主模型或聊天断线后还能继续作新判断。
