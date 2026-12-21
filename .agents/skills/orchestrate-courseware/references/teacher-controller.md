# 内容导航、镜头与现场控制

先确定这部作品需要什么路径。讲演可能需要顺序推进和回看，展厅可以让观众自由选区，开放游戏也可以只在同一个程序中活动。保留作品已有的合理控制，按用户需要选择地图、目录、分页、连续滚动或情境化动作。常用入口清楚、好找、便于触摸，控制与主要内容不互相遮挡。

## 读当前工程

`file.read {source:"project",section:"deck"}` 读取页面 ID、标题、原件路径和顺序。`section:"canvas"` 读取镜头、状态及所属页面。用实际 ID 连接控件。页码、展示名和页面文件名都可能随着作者调整而变化。已有准确身份时直接采用。

## 写在正式页面里的入口

原件里的普通按钮可以直接声明目标。以下 ID 为示例，换成当前工程中已存在的值。

```html
<button data-jump="repair">进入维修间</button>
<button data-state="detail">查看磨损</button>
<button data-jump="repair" data-state="bench">到维修间检查台</button>
<button data-camera="teeth">看清缺口</button>
```

`data-jump` 指定正式页面，`data-state` 和 `data-camera` 分别指定命名状态或镜头。与跳页组合时目标状态或镜头属于目的页。需要按状态限制跳转，可在已有跳转按钮上加 `data-jump-when='["detail"]'`。可见性、读者提示和不可操作时的解释按本作处理。仅展开一条记录可使用 HTML `details`，无需创建跨页关系。

希望调序后仍去当前页的下一页时，在多页作品的按钮事件中使用 `window.reader.next()` 或 `window.reader.previous()`。希望调序后仍到指定展品时用稳定 ID，如 `window.reader.go("repair")`。对于已经声明了固定出口的页，`window.reader.jump()` 沿该页 `nextPageId` 前进。`window.reader.state("detail")` 和 `window.reader.camera("teeth")` 分别进入状态和镜头。以上接口由 GLX 的预览或读者环境提供，独立打开原件 HTML 需要网页自己的实现。普通一次跳转可直接使用上面的声明。

按业务条件选择路径时，让读者的实际选择决定结果，例如在当前程序中完成一次测量，再根据真实读数进入相应场景。保存记录和打开页面是两个动作。页面跳转本身不负责替作者存储分数或恢复进度。

## 编辑顺序、目录与镜头

`project.edit` 的 `operations` 中，`page.move` 使用稳定 `pageId` 和从 0 开始的位置 `index`。`page.update` 可用 `patch:{nextPageId:"repair"}` 设定固定出口，`nextPageId:null` 清除。`chapterPath` 表达章节层级，`showToc` 位于 `page.update` 操作本身。举例，`{op:"page.update",pageId:"hall",patch:{chapterPath:["展馆","入口"]},showToc:true}`。已有页面自己的路径和读者界面提供的顺序按钮分开判断。

镜头可对准已经放置的块，如 `{op:"camera.add",camera:{id:"teeth",name:"齿轮缺口",pageId:"hall",blockId:"wear-photo"}}`。也可用页内区域 `viewport:{x:100,y:120,w:280,h:160}` 替换 `blockId`。同一镜头保留一个目标。编辑镜头用 `camera.update`，命名状态的可见块见[场景与互动](native-scene-interaction.md)。

## 现场核对

实际走一条能反映核心体验的路径。跨页后核对稳定页面 ID 和预期状态，放大后看重点是否仍在画面内，回退后看该保留的选择是否存在。讲者要求控速、暂停、重播或复位时，在作者程序中实现并明确哪些值重置、哪些保留。若用户只需浏览，简单、可预测的翻页就够了。

证据优先来自同一版本的实际画面与点击。读者界面提供的补充按钮可以帮助定位，验证作者自设入口时应点击入口本身。已有有效证据可以复用。
