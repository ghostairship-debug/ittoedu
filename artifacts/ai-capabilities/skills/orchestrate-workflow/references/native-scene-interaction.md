# 正式场景、状态和互动示例

调查展里，「大厅」用全景交代面板和入口，选择「查看磨损」后露出缺口。「维修间」并列旧齿轮和备用部件，选项贴近证据。「停机检修」显示拆下的零件与停机牌，「换机运行」显示运转中的备用机和读数。取景、操作和反馈由情节决定。

## 组合原件和命名状态

先从 `deck` 和 `canvas` 取得本作的页面与原件身份。下面假设大厅页 ID 是 `hall`，特写原件 `images/wear.webp` 已在工程内，标题和控件写在页面 HTML 中。`project.edit` 的 `operations` 可以一起提交以下关系。

```json
[
  {"op":"block.place","block":{"id":"wear-photo","pageId":"hall","path":"images/wear.webp","frame":{"x":96,"y":96,"w":640,"h":360,"z":1}}},
  {"op":"state.add","state":{"id":"overview","pageId":"hall","name":"大厅全景","initial":true,"visibleBlockIds":[]}},
  {"op":"state.add","state":{"id":"detail","pageId":"hall","name":"磨损特写","visibleBlockIds":["wear-photo"]}}
]
```

`visibleBlockIds` 列出该状态下所有应显示的画布块。已有展品需一起显示就保留其 ID。页面 HTML 内部的展开、计分、动效和可访问反馈由页面本身实现。标题与按钮要避开遮挡。大厅里可以写 `<button data-state="detail">查看磨损</button>`，提供 `<button data-state="overview">回看全景</button>`。只改变视点可改用镜头，见[导航与控制](teacher-controller.md)。

## 接到下一场

目的地已知时直接用 `<button data-jump="repair">去维修间</button>`。需要同时记录选择或判断条件时，源作者在程序中完成相应逻辑。跨场景的连续记录由同一个实际持有数据的程序管理。

若制作组各自负责正式页面，目的入口尚待整合，源组可以先放 `<button aria-label="维修间入口">去维修间</button>`。在 `workflow` 的 `preset:"creation"` 中约定下列 `links`。两个路径都属于本次生产范围，两个命名状态由主任务在工程关系中准备。

```json
[{"from":{"path":"index.html","control":"维修间入口","states":["磨损特写"]},"to":{"path":"repair.html","state":"检查台"}}]
```

宿主按唯一的可用控件名或文字匹配，在保存前接线。交给宿主接线的控件保留给这一条操作，已有点击处理或跳转的控件由原作者负责。`from.states` 限定触发时机，`to.state` 指向目标页状态名，无需限定时可省略。显隐和提示仍按实际设计处理。合流后可用 `entryCheck` 校验实际落点。

## 素材和动作

让全景与特写的机型、光向和缺口位置一致。已有照片裁切足够时直接采用。需要新图且当前连接与授权允许时，用 `file.write` 的 `mode:"create",kind:"image",prompt`，需要参考图才加 `references`。图像服务可能单独计费，沿原有授权执行。候选图片按实际来源保存或导入，确认它已在工程中，再按原件路径引用。

雨雾、光影或粒子可由页面 CSS、SVG 或 Canvas 表达，正文和交互入口保留独立可编辑性。代表性检查可以从大厅打开特写，再去维修间，核对落点和读数。证据有效就沿用，仅补仍会改变交付判断的动作。
