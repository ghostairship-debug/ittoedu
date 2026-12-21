---
name: orchestrate-workflow
description: 用意图计划协调有独立产物、机械处理或成果依赖的复杂任务；软件生成执行协议、派工、交接、保存和检查，模型负责业务与必要修订，简单任务直接完成。
---

# 按任务需要组织 Workflow

目标与操作明确的简单任务直接执行。复杂任务先判断独立产物和真正的依赖。通用 Workflow 不预设阶段，业务 Skill 已确定的阶段按实际产物与依赖组织；不要为使用流程增加 Planner 或把每个工具动作拆成节点。主助手负责目标、重要取舍和最终结果。

普通入口为 `workflow {action:"start",plan:{name?,shared?,materials?,tasks:[{name,task,after?,materials?,output?,check?,capabilityProfile?,skills?}]}}`。任务名表达业务含义，`after` 引用必要前置任务；`task` 写本项完整目标、业务规则和交付要求，`shared` 只放必须共用的约定。软件生成节点、操作身份及依赖图，负责派工、等待和下游交接，不填写 delegation、outputs、job 或结果 JSON 路径。

材料只点名本项需要的已授权来源；软件解析和冻结实际字节/版本，依赖成果自动随任务交接。`tasks[].materials` 覆盖公共材料，空数组表示不附公共材料。材料实质歧义由模型判断，不把文字中的任意路径当授权。`output:{path,format?,requiredKeys?}` 指定相对交付文件；JSON 文件自动检查格式，可声明顶层键。软件从原封存成果按名称读取、校验并保存。格式和键通过不等于业务正确，不抄截短摘要补大文件。

机械批量处理、构建、渲染和检查使用现有工具/程序；成熟计划可以作为普通 JSON 或业务 Skill 复用，无需另一套注册系统。`check:{name,input}` 在本分支交付后立即执行，不陪慢分支等待。任意业务检查的规则仍需设计；已有程序直接采用。在已提供 `programmatic.execute` 的专业任务里，脚本内的 `tools.describe` 与 `tools.call` 只访问明确授予的操作。该环境没有 Node 或 shell。

## 选择任务与阶段

按任务选择 general/glx/office 和必要 Skill，默认 general。`skills` 填名称时宿主提供 `SKILL.md`，填 `名称#references/文件.md` 时提供指定参考。混合任务按当前连接已提供的工具和授权执行。已装入的正文直接使用，不重复寻找。

完整新作的内容策划与呈现脚本用各自独立的 `plan.tasks`，默认 general。在实际写稿任务的 `skills` 分别指定 `orchestrate-courseware#references/creation-plan.md` 与 `orchestrate-courseware#references/presentation-script.md`。每项 `task` 传该阶段实际需求，`materials` 选作者要采用的内容与素材。使用 `output:{path:"作品名/01-创作策划.md",format:"text"}` 或第二轮的呈现脚本路径时，这类单稿任务以最终答复交付完整正文，宿主封存并保存到声明路径。已授权自动推进时，第二轮用 `after:["内容策划任务名"]` 消费第一轮真实成果。需先审阅时只安排当前已授权阶段，确认后沿实际保存文件接续。

派给呈现作者时，若原生讲演已能分幕制作，在该项 `task` 明确写入“逐幕自由设计实际 HTML，上屏正文、素材和互动各写一次，共用 CSS 一次，讲者说明在围栏外”。点名要引用的素材，将已核实的画面事实随任务交接；作者需亲自查看的原图放入 `materials`。纯文字按要求交稿。用户授权新建并保存连续互动 GLX 时，用 `output:{path:"index.html",program:{create:"作品.glx",save:true}}`，以相对路径引用已给材料。主工作区只收到装配后的 GLX。

用户明确要自动制作并保存新讲演时，给呈现任务声明 `output:{path:"作品/02-呈现脚本.md",format:"text",slides:{create:"作品/展览.glx",assetBase:".",save:true}}`。这里的 `.` 表示素材已经在工作区根目录，稿内直接写相对文件名。稿件和素材同目录可省略 `assetBase`。使用其他目录时交接已经存在的目录，任务引用的材料名与脚本引用保持一致。软件保存呈现稿后创建工程并装配。看局部诊断，页数相符也可能有空页。遇到缺图先确认引用和真实来源，沿原稿修受影响部分。需要先审稿时按已授权阶段交人读稿。

阶段转换开始新的 worker；同阶段修订可以续接。按所需材料和依赖交接完整成果，不复制父会话，不用摘要代替实际文件。内容或表达已经成熟时直接复用，局改只组织必要任务。

## 正式作品的制作编排

直接制作的建工程、提交和保存沿[制作入口](../orchestrate-courseware/references/production.md)，无需启动 Workflow。有可独立交付的单元时，主任务准备其正式目标页，再用 `workflow {action:"start",preset:"creation",project,design:{mode,summary,shared?},requirements?,units,depth?,destination?}`。制作 worker 自动得到同一制作入口和本单元实际任务，不重做前两轮策划。

`design.mode` 用 `designed` 表示已设计的显式或沉浸推进，`existing` 表示沿用已检查的现有路径，`open` 表示无需显式导航的开放使用。`summary` 承接已确定的体验，软件据此写入体验记录；不另抄一份正文。`design.shared` 只放各组确需共用的字体、色彩语义、文本安全区、操作和持续状态约定。`units[].task` 交代本段实际内容、呈现决定、理由和可自主调整范围，`materials` 交实际素材来源及用途。按耦合、工作量和真实依赖分组，一个单元可负责一页或多页，`after` 只列必要前置。

主任务负责全局底层、主题和共享状态的正式提交与集成；creation 制作单元只使用页面写域。共享空间或跨幕运动已有明确要求时，先让被依赖的共享 Runtime 在正式工程运行，实看一次正式切换，再装配依赖它的画面；素材与独立内容可同时准备。向有关单元传递可用的空间、锚点、状态和运动约定，具体实现按需读[装配方法](../orchestrate-courseware/references/material-assembly.md#共享-runtime-与原生覆盖)。共同决定有实质变化时，只同步和重验受影响单元。

`requirements.criteria` 保留原任务必须成立的内容、媒体、主要体验及编辑要求；`conditions` 只声明可机械核对的 `native-text`、`visible-text` 或 `author-navigation` 条件，并按需限定 `paths`。具体字段取当前工具定义。独立判断用 `checks` 选择仍需检查的维度；省略或空数组不额外派模型检查，也不删除原要求。只需局部判断时声明本单元 `review` 和有限返修范围，生产者与主任务复用其结论。`draft/final` 的检查投入按实际交付需要选择。

目的已知，或一次点击还要写状态、判断分支时，由源场景组实现完整动作。单纯跨组跳转需等目标命名入口时，用 `links` 声明源作者控件名及目标页面/状态，宿主保存前接通。用 `entryCheck` 声明合流后的必要点击，`expect:{path,state?}` 指向准确落点；按实际承诺覆盖分支结果与必要回走。制作组只补未交给独立检查者或宿主的独有画面与动作。具体接线见[场景与互动](../orchestrate-courseware/references/native-scene-interaction.md)。

软件接收正式版本、执行机械检验和保存，按约定实点交付入口。检查消费稳定的正式范围与共享版本，相关范围期间只读，其他独立制作继续。图结束、正式保存与作品合格分别判断，不能用其中一项替代其余已承诺结果。

## 继续、修订与收口

用 status 看当前业务任务、revision 和原回执；revise 带 plan/revision/reason 可只提交未开始的剩余任务，软件保留已执行历史。已确定失败的检查，可用 `{action:"revise",revision,reason,repairs:[{task:"原业务任务名",check:{name,input}}]}` 修正：软件仅允许原回执证明无副作用的失败读取或只读程序，生成新身份，保留旧失败。worker、写操作、含写程序与未知副作用不借此重放。新用户要求先阻止旧图派发，审阅后修订或 resume；停止、版本和权限边界沿原 owner。

完整图/条件分支/旧 parallel 仅在确有需要时 `describe detail=graph` 展开；普通任务不先读完整协议。schema1 及旧 create/change/research 仅兼容历史主助手阶段，不当成独立子助手。

检查当前真实成果和必要使用路径，达到当前交付要求即结束；普通首版不追加未要求的终稿验收或反复微调。保留失败、已知问题和接手路径，修后产物不冒充原始首稿。
