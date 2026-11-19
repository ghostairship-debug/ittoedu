---
name: orchestrate-workflow
description: 用意图计划协调有独立产物、机械处理或成果依赖的复杂任务；软件生成执行协议、派工、交接、保存和检查，模型负责业务与必要修订，简单任务直接完成。
---

# 按任务需要组织 Workflow

目标与操作明确的简单任务直接执行。复杂任务先判断独立产物和真正的依赖。通用 Workflow 不预设阶段，业务 Skill 已确定的阶段按实际产物与依赖组织；不要为使用流程增加 Planner 或把每个工具动作拆成节点。主助手负责目标、重要取舍和最终结果。

普通入口为 `workflow {action:"start",plan:{name?,shared?,materials?,tasks:[{name,task,after?,materials?,output?,check?,capabilityProfile?,skills?}]}}`。任务名表达业务含义，`after` 引用必要前置任务；`task` 写本项完整目标、业务规则和交付要求，`shared` 只放必须共用的约定。软件生成节点、操作身份及依赖图，负责派工、等待和下游交接，不填写 delegation、outputs、job 或结果 JSON 路径。

材料只点名本项需要的已授权来源；软件解析和冻结实际字节/版本，依赖成果自动随任务交接。`tasks[].materials` 覆盖公共材料，空数组表示不附公共材料。材料实质歧义由模型判断，不把文字中的任意路径当授权。`output:{path,format?,requiredKeys?}` 指定相对交付文件；JSON 文件自动检查格式，可声明顶层键。软件从原封存成果按名称读取、校验并保存。格式和键通过不等于业务正确，不抄截短摘要补大文件。

机械批量处理、构建、渲染和检查使用现有工具/程序；成熟计划可以作为普通 JSON 或业务 Skill 复用，无需另一套注册系统。`check:{name,input}` 在本分支交付后立即执行，不陪慢分支等待。任意业务检查的规则仍需设计；已有程序直接采用。要写 programmatic 时用其真实 tools.call/tools.describe 端口，它不是 Node/shell 环境。必要时仍可直接使用底层工具。

按任务选择 general/glx/office 和必要 Skill，默认 general。`skills` 填名称时宿主提供 `SKILL.md`，填 `名称#references/文件.md` 时提供指定参考。混合任务沿 `tools.load` 与具名发现扩展，加载不增加授权。正式页生产使用 creation 的 `units` 按耦合、工作量和真实依赖分组，制作 worker 自动读取 `orchestrate-courseware#references/production.md`。单纯跨组跳转需等待目标命名入口时，`links` 声明生产页上的源作者控件名和目标入口，宿主保存前接通。含条件或其他动作的规则由源组完整实现。生产者承接设计目标、理由、必要共享决定与局部自主空间，负责获授范围的内容和必要快检，交回后由软件核对正式成果和保存。`review` 复用画面与动作证据，对有依据的主要缺陷局部返修，修后检查受影响处。

完整新作的内容策划与呈现脚本用各自独立的 `plan.tasks`，默认 general。在实际写稿任务的 `skills` 分别指定 `orchestrate-courseware#references/creation-plan.md` 与 `orchestrate-courseware#references/presentation-script.md`；每项 `task` 写本阶段完整要求，`materials` 只选其需要的已有来源，`shared` 不装父会话技术历史。模型填写的是 `output:{path:"作品名/01-创作策划.md",format:"text"}` 或第二轮的呈现脚本路径，宿主将其编译为 files 交付并保存。自动推进时第二轮用 `after:["内容策划任务名"]` 消费第一轮真实成果，不把尚未生成的文件提前当作公共材料。需先审阅时只安排当前已授权阶段，确认后用实际保存文件继续。已有确认与自动授权持续有效，分层不增加审批。

阶段转换开始新的 worker；同阶段修订可以续接。按所需材料和依赖交接完整成果，不复制父会话，不用摘要代替实际文件。内容或表达已经成熟时直接复用，局改只组织必要任务。

用 status 看当前业务任务、revision 和原回执；revise 带 plan/revision/reason 可只提交未开始的剩余任务，软件保留已执行历史。已确定失败的检查，可用 `{action:"revise",revision,reason,repairs:[{task:"原业务任务名",check:{name,input}}]}` 修正：软件仅允许原回执证明无副作用的失败读取或只读程序，生成新身份，保留旧失败。worker、写操作、含写程序与未知副作用不借此重放。新用户要求先阻止旧图派发，审阅后修订或 resume；停止、版本和权限边界沿原 owner。

完整图/条件分支/旧 parallel 仅在确有需要时 `describe detail=graph` 展开；普通任务不先读完整协议。schema1 及旧 create/change/research 仅兼容历史主助手阶段，不当成独立子助手。

原生接线见[场景与互动示例](../orchestrate-courseware/references/native-scene-interaction.md)。用 `entryCheck` 约定合流后的必要点击，`expect:{path,state?}` 引用正式页面与准确命名状态；选择后仍留在同一幕时指定状态。按作品实际承诺走到分支结果和必要回走。宿主接线并保存后，从作者入口实点和记录结果。制作单元只补独有的必要交互和代表画面，已安排给宿主的出口在制作阶段沿用约定的控件身份。检查复用有效动作回执及其画面。

图完成、保存与用户目标合格分别判断。检查当前真实成果和必要使用路径，达到当前交付要求即结束；普通首版不追加未要求的终稿验收或反复微调。
