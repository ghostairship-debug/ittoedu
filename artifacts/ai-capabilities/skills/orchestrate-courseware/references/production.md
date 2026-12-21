# 制作与交付

使用已经成熟的策划、呈现脚本、素材与当前工程，保留用户决定的内容和必要约定。局部表现由制作者结合真实画面完善。发现内容或因果有误时，只反馈并调整受影响部分。已有确认和自动推进授权持续有效。

## 选择制作方式

需要保留学习者的操作、连续空间、动态物件或共享计算时，可以把完整体验保留在同一 HTML 程序里，按需分出 CSS、SVG、脚本、数据或媒体。需要独立进入、调序和回看的章节可用正式页面。希望独立拖放、缩放或联动的原件用画布块。页面内部仍可自由设计排版、游戏、动画和控件。按内容关系和接手方式划分，不规定对象数量、页面数量或模板。

常改的正文保留为文字，照片和音频保留原件，表格和图示保留驱动它们的数据。改变标签后，控件仍能操作。移动标记时，点击区跟随标记。需要讲者控制的揭示可以用命名状态，任意顺序探索可以用独立控件。图像旁的题目、答案和解释一同布局，按约定在选择后给出相应反馈。讲者说明与制作提示留在脚本中。

## 直接进入当前工程

普通任务用已提供的文件工具。新建空白工程用 `file.write {mode:"create",name:"展览.glx",kind:"glx-v2"}`。已有作品从当前文档继续。工作区文件需要接管时用 `file.read {path:"展览.glx",detail:"object"}`。整工程句柄取实际回执的 `target`，不要从文件名猜测。给出多个工程时确认正在操作的是哪一份。

1. 已知页面路径可直接 `file.read {source:"project",path:"index.html"}`。需要找路径时用 `file.list {source:"project"}`。`file.read {source:"project",section:"deck"}` 读正式页的 ID、原件路径与顺序。按需把 `section` 换成 `canvas` 或 `bindings`。工程内的文件操作可带 `project` 指定已授权句柄。
2. 修改当前原件用 `file.patch {source:"project",path:"index.html",oldText:"刚读到的文字",newText:"修订内容"}`。重名时给 `range:{from,to}` 指向同版原文的 UTF-16 区间。新原件用 `file.write {source:"project",mode:"create",path:"repair.html",content:"<h1>维修间</h1>"}`。整份替换用 `mode:"replace"` 和该文件刚读到的 `expectedVersion`。二进制原件沿相应的媒体、Office 或导入入口处理。
3. 已提供 `project.edit` 时，用它改页面、画布块、镜头、状态或绑定关系。`expectedRevision` 取当前工程最近回执的版本，`operationId` 标识本次操作。下面假设刚创建了 `repair.html`，当前版本恰为 3。

```json
{"operationId":"add-repair-room","expectedRevision":3,"operations":[{"op":"page.add","page":{"id":"repair","title":"维修间","path":"repair.html","width":1280,"height":720}}]}
```

已有首页直接沿其原件制作。页面改名、调序或删除分别用 `page.update`、`page.move` 或 `page.remove`。原件正文沿文件工具局部续改。软件维护四份工程关系，无需自己重写 `.guoling` 下的文件。只获授页面的制作组改本组页面，主任务处理跨页关系及整件交付。

## 使用已有工作流

只在当前任务提供 `workflow` 且确需编排时使用。已有完整网页入口并授权新建和保存工程，可用 `workflow {action:"start",program:{create:"展览.glx",from:"展览/index.html"}}`。也可以用 `html` 传完整 HTML 或逐页 HTML 数组，与 `from` 任选其一。另需离线成品时加 `offline:"展览.html"`。已有工程沿当前版本续改。

连续互动程序由独立任务制作时，可在 `plan.tasks[]` 声明 `output:{path:"index.html",program:{create:"作品.glx",save:true}}`。作者把引用的材料和脚本交成同一组文件，宿主从封存组装配并向父工作区交付 GLX。

分页讲演的呈现任务可用 `output:{path:"作品/02-呈现脚本.md",format:"text",slides:{create:"作品/展览.glx",assetBase:".",save:true}}`。`assetBase:"."` 表示素材在工作区根目录，同稿同目录可省略。每幕有自己的顶层 HTML 围栏，共用样式放一个 CSS 围栏。已有空白稿可把 `create` 换成实际 `project` 和首页原件 `firstPage`。保留现有内容的续作直接修改对应页面。复杂分工见[工作流](../../orchestrate-workflow/SKILL.md)。

## 检查与交回

核对创建、编辑、保存各自回执。`project.edit` 返回 `applied` 说明工程关系已提交。查看本次受影响的页面和诊断，尤其是缺失的脚本或图片。缺件时按实际引用补齐或改正路径。若版本冲突，先取当前稿核对手改。若操作结果不明，先查原记录，避免重复建页或覆盖已有成果。

看同版首屏和关键动作后的实际画面。`view.observe` 补看缺失画面，`view.check` 可按真实控件名或句柄点击、输入并核对预期。看结果中具体匹配和停下的步骤。需要断网、重开或独立交付时，从实际成品验证该差异。没有图像或实点证据时说明尚未验证的范围。

固定画幅先留出标题、操作和反馈位置，再按余量布置照片。CSS Grid 可用 `auto minmax(0,1fr) auto` 分出三段。测试最占空间的反馈，看按钮和出处能否读到、能否继续。任选两份材料时可先开右侧，看左侧是否仍合着，再开另一份比较。试算选一个能区分参照的输入，核对数据、图形和结论一起变化。改后只复看受影响部分。

按授权以整工程句柄调用 `file.save`。核对结果、保存版本与当前版本以及 `dirty`。用户要独立网页时用 `document.export`，按需要选择 `html-offline`、`html-online` 或 `web-package`。留意外部依赖警告，已写出文件时仍可能需要联网。说明已保存内容、已实测路径和仍缺的结果。

## 按问题取用方法

- [装配方法](material-assembly.md)讲解原件、几何、数据联动和素材。
- [场景与互动](native-scene-interaction.md)与[导航与控制](teacher-controller.md)说明命名状态、镜头和跨组接线。
- [表达范例](web-composition-examples.md)用于理解构图和互动，也可完全自行设计。
- 明确要求重开后续玩时再看[学习进度](learning-progress.md)。
