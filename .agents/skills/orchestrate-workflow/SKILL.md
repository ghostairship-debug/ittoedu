---
name: orchestrate-workflow
description: 为存在独立分工、机械处理或成果依赖的复杂任务使用通用 Workflow，按需安排隔离子助手、并行分支和异步检查，复用图并调整未执行工作；简单任务直接执行。
---

# 按任务需要组织 Workflow

目标与操作明确的简单任务直接执行。复杂任务先判断哪些工作有独立产物、哪些检查能由软件完成；不要为使用流程增加 Planner 或把每个工具动作都拆成节点。主助手负责目标、取舍、必要协调和整体结果。创作的使用方式仍由内容目标决定，开放探索、沉浸式推进、显式导航和已有模板路径均可。

优先用短写法 `workflow {action:"start",preset:"parallel",tasks:[{id,task,shared?,inputs?,capabilityProfile?,skills?,delegation?,check?}],finish?}`。每项生成一个独立原生子助手；可选 `check:{name,input}` 在该分支完成后立即执行。仅在确需独立整合时增加 `finish`，它会获得各分支成果。软件接管原作业派发、等待终态、文字结果读取和依赖成果物化，无需模型逐个启动或填写 `job.wait`。受理成功不等于任务完成；文件成果仍需沿正式 `artifact.save` 等工具交付，正式页面沿原事务提交。

为每个 worker 在 `task` 写完整的局部目标、质量要求和交付边界，文件任务明确字段、类型与排序等内容格式；`shared` 只放共同约定，`inputs` 放局部 JSON 说明或前置结果。`inputs` 中的路径字符串不会隐式复制文件，实际文件材料用 `delegation.sources`。不要复制父完整历史、无关要求或其他分支内容。按任务选择 `capabilityProfile:general|glx|office` 和必要 `skills`；默认 general，不继承父领域。`delegation` 复用 `delegate.agent` 的 delivery/outputs/target/sources/sourceVersion/model 字段，省略时交付文字；outputs 和 sources 均在 delegation 内。正式页交付必须使用父任务已观察且获授权的独立目标。披露不增加授权；缺少能力时沿 `tools.load` 发现并加载，技能按需读取。

有条件分支或更复杂依赖时，用 `start.definition:{schemaVersion:2,name,nodes}`。`worker` 节点承载独立任务，`tool` 节点承载正式工具 `call`，`needs` 声明依赖，`when` 根据前置输出选分支。独立分支可并行，线性分支内的检查可先于慢分支推进；跨分支汇合等待其依赖。确定性的批量操作、构建、渲染和验证优先封装成一个已有脚本或 `programmatic.execute` 调用，不让模型反复选择工具和补机械参数。

在工具输入或 worker 的 inputs/delegation 中，用 `{$ref:{node:"节点id",path:["字段"]}}` 引用真实回执。软件传递结果及可验证来源，并为下游 worker 冻结封存成果；不要由父模型手抄。节点输出沿正式 ToolResult，业务字段通常在 `data`，文件作业成果通常在 `data.snapshot.artifacts`；以实际回执字段为准。大内容从原来源读取，不凭截短摘要补全。

用 `status` 查看 revision 和原回执；`revise` 携带最新 revision、完整新图和 reason，只修改未开始部分。新用户要求会先停止旧图后续派发并取消原子作业；审阅后修订，仍适用时用 `resume`。已开始的身份和已提交结果保留。已确认失败的纯读工具可显式 `retry`；worker、写入和未知副作用不能借 retry 重放。冷恢复只核对原记录，未确认的执行保持未知；正式页缺少原授权回执时不恢复写权。

`schemaVersion:1` 的 agent 阶段及旧 create/change/research 预设仅用于兼容原主助手阶段语义；新隔离编排使用版本2或 parallel。不要把阶段切换当作新子助手。

用现有文件工具把成熟图保存为普通 JSON，后续读取并传给 `start.definition`。业务 Skill 只保留适用条件、必要输入和成果约定，不另设调度或状态系统。图完成、文件保存和用户要求达标分别判断；汇合后对真实产物做必要检查，达到要求即交付。
