# 果铃开发入口

用户最新指令优先。[DEVELOPMENT.md](DEVELOPMENT.md) 是仓库最高开发治理依据。旧方案、任务板标签和历史授权不启动工作。

## 开工读取

- 主 Agent 读[核心原则与授权边界](DEVELOPMENT.md)和[接手现场](docs/development-plan/CURRENT_STATUS.md#接手现场)开头，直接做用户指定的事。当前冻结架构与唯一执行蓝图见[GLX v2 可执行方案](docs/development-plan/GLX_V2_EXECUTABLE_PLAN.md)，AI-native 长程主线从[当前用户动作与恢复条件](docs/development-plan/NEXT_EXECUTION.md#active-frontier)进入。已掌握且未变的内容不重读。
- 跨会话接手核[任务板](docs/development-plan/TASK_BOARD.md)和实际写域。子 Agent 接收目标、写域、必要证据和直接源码。共享文件由一个集成者写入。
- 涉及数据、保存、布局、Runtime、权限或执行生命周期，查[架构合同](docs/development-plan/ARCHITECTURE_CONTRACT.md)对应条目与实际消费者。协调、验证与长命令见[操作参考](docs/development-plan/WORKING_PROTOCOL.md)。中断恢复用 `reconcile`，接续和收口用 `goal-audit`，未知副作用不重放。
- 开发任务验收后，主 Agent 用 `node scripts/execution-checkpoint.mjs task <patch.json>` 登记 `verified`、证据及逐文件清单，按[提交规则](docs/development-plan/WORKING_PROTOCOL.md#task-git)自动提交推送并核对回执。用户要求暂不提交时用 `gitFiles: []`。

## 内容任务入口

产品开发不加载创作方法。实际创作按需使用 [创作判断](.agents/skills/orchestrate-workflow/references/creation-method.md)、[通用编排](.agents/skills/orchestrate-workflow/SKILL.md)、[局部编辑](.agents/skills/edit-content/SKILL.md) 或 [外来 HTML 导入](.agents/skills/build-courseware-project/SKILL.md)；[能力操作](.agents/skills/workbench-usage/SKILL.md) 与 [创作参考](creative-reference/README.md) 分开读取，不预读全库。

保全未提交成果、人工修改和真实数据。内部可逆实现自主推进，越过[自主决策边界](DEVELOPMENT.md#自主决策边界)先交用户决定。提交、费用和发行以当前授权为准。
