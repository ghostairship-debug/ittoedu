# 原生场景、状态和互动示例

在交互展览中，用「大厅」「维修间」两个正式场景表现一次调查。「大厅」先用横向全景交代面板与入口。点「查看磨损」后切进同一场景的「磨损特写」状态，局部放大露出两处缺口，主操作变为「去维修间」。「维修间」并列旧齿轮和备用部件供比较，选项贴近对应证据。两个结局可共用同一展台底图，在「停机检修」显示卸下的齿轮和停机牌，在「换机运行」显示装上的备用机与变化的读数。共用字体、色彩含义和操作反馈；各幕取景和对象位置沿本幕的主要证据安排。标题、图像、标注和按钮分别保留为可编辑对象。

用首个 Slide 作「大厅」，再按策划批量建立其余正式场景。首个场景用 `file.write` 新建回执 `data.course.surfaces[]` 的实际 `path` 和整页 `target` 接续；建页或改名用 `project.apply` 回执 `data.targets[]` 对应的页面。用 `presentation.update {target:整页句柄,action:"add",title:"磨损特写"}` 建命名状态，回执 `states[]` 的 `target` 直接用于该状态内的裁切、显隐、标注和按钮，`pageTarget` 和 `stateId` 用于整页规则。需要跨场景保存发现事实时，用 `course.logic` 的 `course-state.add` 声明布尔键 `gearDamageFound`，默认 `false`。点击原生按钮用 `interaction.update` 的既有规则依次执行 `course-state.set` 和 `presentation.set`。需要条件时用 `course-state.compare`。在批次里按 `operationIndex` 取 `states[]`、`products[]` 的相应记录；只有缺少下一步所需事实或目标已变时，才精确读取该范围。

目的入口已知时，源场景的生产者在自己范围内直接写出跳转。普通跳转可在对象上设置 `click:{action:"location-go",value:目的页句柄}`。需要同时写状态或判断条件时，在派发前准备必要的目标状态，源组使用 `interaction.update` 接完整动作。单纯跳转若需等待另一组建好入口，在创作 Workflow 声明 `links:[{from:{path:大厅正式路径,control:"维修间入口",states:["磨损特写"]},to:{path:维修间正式路径,state:"检查台"}}]`。制作组用 `object.update.properties.label` 设唯一作者控件名「维修间入口」，观众看到的按钮文字可为「去维修间」。两端使用生产范围内的正式页面路径，`states` 和 `state` 按需要引用各自页面的命名状态。宿主在正式保存前解析并接通这条跳转，制作组沿用约定的控件名和状态名。

制作组从自己场景的实际入口核对「查看磨损」能否显出缺口；如「去维修间」已交宿主接线，合流后再实点。两个结局需要表现不同后果时，`entryCheck` 走到实际的两处结局，复用落点的画面核对齿轮、备用机和读数。出现严重渲染、稳定遮挡或结果错误时只处理有证据的位置；转场就绪由宿主处理。

## 图片与原生动效

「大厅」的全景与细节照片保持机型、光向和缺口的位置一致。已有照片裁切后仍能看清缺口就直接采用；否则用 `image.generate` 补足镜头，或用 `image.edit` 的 `references` 传入已选全景，派生同一部件的特写。两种结局的道具和可见动作随各自素材交给制作组。图像聚焦主体，标题、标注、图示和按钮由原生对象承担。需要精确构图时，沿就绪成果的 `source` 装入「磨损特写」状态，例如 `media.insert {target:状态页面句柄,source:特写来源,fit:"cover",frame:{width:640,height:360,transform:[1,0,0,1,96,96]}}`。宿主自动登记图片和状态显隐。替换现有图片可用 `media.apply` 保留外框。生成时已有明确的插入或替换目标，可以用 `image.generate/edit` 的 `application` 由宿主直接应用。保存时沿用正式回执中的图片和对象身份。

进入「磨损特写」时，用下列 `interaction.update` 规则让新显示的图片淡入。制作时用整页句柄、实际状态 ID，以及插入回执 `products` 中的实际 `instanceId` 替换示例值。

```json
{
  "target": "大厅场景句柄",
  "change": {
    "kind": "add",
    "rule": {
      "name": "展示缺齿特写",
      "enabled": true,
      "trigger": {"type": "presentation.enter", "stateId": "磨损特写状态 ID"},
      "conditions": [],
      "actions": [{
        "start": "after-previous",
        "delayMs": 0,
        "action": {"type": "node.enter", "nodeId": "特写实例 ID", "effect": "fade", "durationMs": 320, "easing": "ease-out"}
      }]
    }
  }
}
```

跨场景切换可在 `scene.go` 动作设置 `transition:{effect:"fade",durationMs:400}`。连续变化随作品需求采用已有组件，例如用 `asset.search` 查「连续阶段背景」，匹配后用返回身份调用 `asset.use` 并连接作品的进度值。雨雾、光影或粒子等需要连续绘制时可用独立 Runtime 层，正文和控件保持独立。沿代表性路径实际触发一次，确认画面确有运动和预期落点，且操作仍可达。
