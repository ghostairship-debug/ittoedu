---
name: orchestrate-workflow
description: 用意图计划协调有独立产物、机械处理或成果依赖的复杂任务；软件生成执行协议、派工、交接、保存和检查，模型负责业务与必要修订，简单任务直接完成。
---

# 按任务需要组织 Workflow

目标与操作明确时直接执行。普通连接按已开放的工具处理文件、保存、导出、观察、计算、命令和提问。只有当前任务已提供 `workflow` 且需要编排独立产物、机械步骤或成果依赖时才使用以下入口。按业务安排工作，主助手负责重要取舍与实际交付。

通用入口为 `workflow {action:"start",plan:{name?,shared?,materials?,tasks:[{name,task,after?,materials?,output?,check?,capabilityProfile?,skills?}]}}`。任务名表达业务含义，`after` 引用真实前置任务。`task` 说明本项完整目标、业务规则和交付要求，`shared` 只放必须共用的约定。软件生成节点、操作身份和依赖图，负责派工、等待和下游交接。

材料只点名本项需要的已授权来源；软件解析和冻结实际字节/版本，依赖成果自动随任务交接。`tasks[].materials` 覆盖公共材料，空数组表示不附公共材料。材料实质歧义由模型判断，不把文字中的任意路径当授权。`output:{path,format?,requiredKeys?}` 指定相对交付文件；JSON 文件自动检查格式，可声明顶层键。软件从原封存成果按名称读取、校验并保存。格式和键通过不等于业务正确，不抄截短摘要补大文件。

机械处理可以采用已有工具。受管 Python 用 `compute.run`，已具备独立命令授权时可用 `local.run`。按需用 `file.read` 搭配 `source:"jobs",job` 查询作业。分支可以用 `check:{name,input}` 声明当前已提供、适用于这个任务的检查调用。它在本分支交付后执行，无需等待其他独立分支。

## 选择任务与阶段

按任务选择 general/glx/office 和必要 Skill，默认 general。`skills` 填名称时宿主提供 `SKILL.md`，填 `名称#references/文件.md` 时提供指定参考。混合任务按当前连接已提供的工具和授权执行。已装入的正文直接使用，不重复寻找。

完整新作的内容策划与呈现脚本用各自独立的 `plan.tasks`，默认 general。在实际写稿任务的 `skills` 分别指定 `orchestrate-courseware#references/creation-plan.md` 与 `orchestrate-courseware#references/presentation-script.md`。每项 `task` 传该阶段实际需求，`materials` 选作者要采用的内容与素材。使用 `output:{path:"作品名/01-创作策划.md",format:"text"}` 或第二轮的呈现脚本路径时，这类单稿任务以最终答复交付完整正文，宿主封存并保存到声明路径。已授权自动推进时，第二轮用 `after:["内容策划任务名"]` 消费第一轮真实成果。需先审阅时只安排当前已授权阶段，确认后沿实际保存文件接续。

呈现作者可以按每幕一个 HTML 围栏交稿，上屏正文和互动各写一次，共用 CSS 集中一处，讲者说明放在围栏外。交代采用的素材与已核实的画面事实，作者需亲自查看的原图放入 `materials`。纯文字按用户要求交稿。用户授权新建并保存连续互动 GLX 时，用 `output:{path:"index.html",program:{create:"作品.glx",save:true}}`，以相对路径引用已给材料。父工作区只收到装配后的 GLX。

用户明确要自动制作并保存新讲演时，给呈现任务声明 `output:{path:"作品/02-呈现脚本.md",format:"text",slides:{create:"作品/展览.glx",assetBase:".",save:true}}`。这里的 `.` 表示素材已经在工作区根目录，稿内直接写相对文件名。稿件和素材同目录可省略 `assetBase`。使用其他目录时交接已经存在的目录，任务引用的材料名与脚本引用保持一致。软件保存呈现稿后创建工程并装配。看局部诊断，页数相符也可能有空页。遇到缺图先确认引用和真实来源，沿原稿修受影响部分。需要先审稿时按已授权阶段交人读稿。

阶段转换时使用新的独立任务。同阶段修订可以接续。按需要交接完整成果与相关材料，成熟内容直接复用，局改只组织必要任务。

## 已有入口或当前工程

有实际网页入口并授权新建和保存可编辑作品时，可直接调用以下 `workflow`。`from` 是工作区相对路径，软件读取获授权的原件及其引用。完整内联 HTML 或逐页 HTML 数组用 `html` 替换 `from`。若还需离线网页，加 `offline:"展览.html"`。已满足交付条件且无需其他核对时才加 `finish:true`。

```json
{"action":"start","program":{"create":"展览.glx","from":"展览/index.html"}}
```

已有工程仅保存当前稿时可直接用 `file.save`。需要交付副本或导出离线网页时，`workflow` 也支持以下输入。`target` 取整工程实际句柄，按授权选用 `saveAs`、`offline` 或两者。要继续核对可加 `continueAfterSave:true`。

```json
{"action":"start","delivery":{"target":"当前工程句柄","saveAs":"展览-校订.glx","offline":"展览-校订.html"}}
```

## 正式作品的制作编排

工程与页面准备见[制作入口](../orchestrate-courseware/references/production.md)。主任务先用已授权的 `file.write` 创建必要原件，再用 `project.edit` 安排页面、画布和共享关系。用 `file.read {source:"project",section:"deck"}` 核对正式页 ID 和原件路径。已有可用页面就沿用。可独立交付时，用 `workflow {action:"start",preset:"creation",project,design:{mode,summary,shared?},requirements?,units,links?,entryCheck?,depth?,destination?}`。`project` 取本次整工程句柄。工作单元使用 `units[].paths` 中的原件路径，如 `["pages/lab.html"]`。每页只由一个生产单元负责。

`design.mode` 用 `designed` 表示已设计的显式或沉浸推进，`existing` 表示沿用已检查的现有路径，`open` 表示无需显式导航的开放使用。`summary` 承接已确定的体验，软件据此写入体验记录；不另抄一份正文。`design.shared` 只放各组确需共用的字体、色彩语义、文本安全区、操作和持续状态约定。`units[].task` 交代本段实际内容、呈现决定、理由和可自主调整范围，`materials` 交实际素材来源及用途。按耦合、工作量和真实依赖分组，一个单元可负责一页或多页，`after` 只列必要前置。

主任务维护发布给各组的共享资源、工程关系与最后整合。制作组用 `file.read` 读取本组实际页面，用 `file.patch` 沿原文局部续改，工程文件均指明 `source:"project"`。对共享空间或跨幕运动，主任务提前确定决定其他单元工作的关键接缝，向相关单元传递可用的坐标、状态和运动约定。其他独立工作可继续。详见[共享程序与独立内容](../orchestrate-courseware/references/material-assembly.md#共享程序与独立内容)。

`requirements.criteria` 保留原任务必须成立的内容、媒体、主要体验及编辑要求；`conditions` 只声明可机械核对的 `native-text`、`visible-text` 或 `author-navigation` 条件，并按需限定 `paths`。具体字段取当前工具定义。独立判断用 `checks` 选择仍需检查的维度；省略或空数组不额外派模型检查，也不删除原要求。只需局部判断时声明本单元 `review` 和有限返修范围，生产者与主任务复用其结论。`draft/final` 的检查投入按实际交付需要选择。

目的已知，或一次点击还要写状态、判断分支时，由源场景组实现完整动作。单纯跨组跳转需等目标命名入口时，用 `links` 声明源作者控件名及目标页面/状态，宿主保存前接通。用 `entryCheck` 声明合流后的必要点击，`expect:{path,state?}` 指向准确落点；按实际承诺覆盖分支结果与必要回走。制作组只补未交给独立检查者或宿主的独有画面与动作。具体接线见[场景与互动](../orchestrate-courseware/references/native-scene-interaction.md)。

软件按本次约定读取正式版本、执行检查和保存。交付路径使用 `destination`，省略时沿工程原有文件绑定保存。检查期间保持相关范围只读，其他独立生产可继续。分别核对执行记录、保存回执和实际成品。

## 继续、修订与收口

用 `workflow {action:"status"}` 看当前业务任务、`revision` 和原回执。`action:"revise"` 带 `plan`、`revision` 与 `reason` 修订尚未开始的任务。修正已确定失败的只读检查时用 `{action:"revise",revision,reason,repairs:[{task:"原业务任务名",check:{name,input}}]}`。软件沿原回执核对副作用，生成新的检查身份并保留原记录。已执行的工作单元、写操作和结果不明的操作不借此重放。收到新要求后查看已暂停的工作，按实际变更修订或接续。

确需查看完整图和条件分支时，用 `workflow {action:"describe",detail:"graph"}`。普通任务无需先展开全部协议。

检查当前真实成果和必要使用路径，达到当前交付要求即结束；普通首版不追加未要求的终稿验收或反复微调。保留失败、已知问题和接手路径，修后产物不冒充原始首稿。
