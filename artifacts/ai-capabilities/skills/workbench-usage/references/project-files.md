# 在 GLX v2 工程里创作

以当前工程的标准原件、页面顺序、画布关系和数据联动为准。软件负责封装、撤销、恢复与保存。原件可以是完整的 HTML 程序，也可以分为多个文件，使用你为作品选择的结构和表现方式。已有工程按用户要求续改，保留未涉及的手改、素材、互动和导航。

## 找到目标

已从用户操作取得页面和选区时，先看 `pageId`、`selection` 和相应的 `path`。没有位置线索才列目录或搜索。切换界面不会改变任务已获授权的范围。

- 在已授权工作区打开已有工程可以用 `file.read` 传工作区相对路径和 `detail:"object"`。核对回执中的文档身份及是否可写。连接只给了文件操作权限时，不能假设当前打开的工程也已授权。
- 需要新建工程且本次允许新建时，可用 `file.write` 传 `mode:"create"` 和 `kind:"glx-v2"`。软件建立空白工程和首页。先看回执或目录中的实际首页路径，按作品需要复用这页。不要把整份课件或清单 JSON 当作新建文件的正文。
- 工程内操作用 `source:"project"` 和工程内相对路径，工作区的同名文件另有自己的路径。若本次有多个工程，用 `project` 指定已取得的目标句柄。关系编辑只在当前工具能唯一确定获授权工程时进行。
- 外接 MCP 使用当前连接返回的工具定义和句柄。外接任务获准使用工作副本时，沿该副本处理已有未保存修改，核对回流结果。不能把磁盘上同名文件当成本次当前稿，也不能把外接任务结束当作已经保存。

| 需要的事实 | 读取方法 |
|---|---|
| 原件目录、文件路径和类型 | `file.list {source:"project"}`，可传目录 `path` 或名称 `query` |
| 页面标题、尺寸、章节、顺序和导航 | `file.read {source:"project",section:"deck"}` |
| 块的位置、引用、分组、镜头和命名状态 | `file.read {source:"project",section:"canvas"}` |
| 数据来源、目标和已有联动 | `file.read {source:"project",section:"bindings"}` |
| 文本原件，包括页面、样式、脚本和数据 | `file.read {source:"project",path:"实际相对路径"}` |
| 查找定义、文案和引用 | `file.grep {source:"project",query:"原文"}`，需要时加 `path` |
| Office 原件 | 有相应授权时用 `office.inspect`，路径写作 `project:工程内相对路径`，沿实际返回的工作表、页或对象继续 |

长文件或搜索结果有 `hasMore` 时把 `nextOffset` 传给下一次的 `offset`。文件正文位置以 UTF-16 为单位，搜索分页按匹配项计数。读取同一段长文件可传该文件的 `version`，避免将两个版本拼在一起。关系读取返回工程的 `revision`。目录、工程和单个文件的版本各有用途。

## 改原件

局部改用 `file.patch`。下例假定当前页面路径是 `panels/intro.html`，且已核对原文。单处也可把 `oldText` 和 `newText` 放在输入顶层。

```json
{"source":"project","path":"panels/intro.html","edits":[{"oldText":"<h2>南门</h2>","newText":"<h2>北门</h2>"},{"oldText":"const gate = 'south'","newText":"const gate = 'north'"}]}
```

同一文件多处修改基于同一版原文，范围不交叉。原文多次出现时补足上下文，或用当前文件的精确 `range:{from,to}` 区分。可以用该文件的 `expectedVersion` 限定版本。样式、脚本、数据和动态文案按真实来源修改，保留其他分支与交互状态。

- 新建文本原件用 `file.write {source:"project",path,mode:"create",content}`。引用相对路径时考虑引用者所在目录。
- 确需整份替换时传 `mode:"replace"`、完整 `content` 和该文件最新的 `file.read` 回执里 `version` 对应的 `expectedVersion`。局部修改无需为此重写整份文件。
- 图片、影音和 Office 的二进制原件不走文本写入。使用本次已提供的相应能力。不要把一个私有路径或临时任务句柄当作可交付的原件。
- 多文件改动逐项看回执。页面有模块或依赖时一起考虑相对引用。改动共享脚本可能同时改变多页，用户只要求一处时先区分共享和独立副本。

## 改工程关系

获整份 GLX 写权限且工具列表提供 `project.edit` 时，按已读修订提交一组关系。输入包括本次唯一的 `operationId`、实际 `expectedRevision` 和 `operations`。下面假定刚读取的修订为 7，页面和块标识均来自该工程。换用本次的真实值。

```json
{
  "operationId":"move-chart-01",
  "expectedRevision":7,
  "operations":[
    {"op":"block.move","blockId":"chart","x":120,"y":100},
    {"op":"block.resize","blockId":"chart","w":560,"h":340},
    {"op":"page.update","pageId":"overview","patch":{"title":"到场人数"}}
  ]
}
```

同一次关系操作一起校验和提交。先写原件后改关系时，用写入后的新修订。新页、新块和新关系使用工程内不冲突的标识。已有内容使用读取到的标识，避免靠页码或同名猜测。

- **页面** 用 `page.add` 引用已存在的页面原件，提供 `page:{id,title,path,width,height}`。用 `page.move` 改从零开始的顺序，必要时给 `chapterPath`。用 `page.update` 改标题、尺寸、章节或 `nextPageId`。用 `page.duplicate` 提供新页标识和新路径。删除用 `page.remove`。保留至少一页。改顺序后核对真实导航，特别是指定跳转和页面自带的按钮。
- **内容块** 用 `block.place` 放置现有原件，提供 `block:{id,pageId,path,frame:{x,y,w,h,z}}`。位置和尺寸按页面坐标，层次由 `z` 表达。已有块可用 `block.move`、`block.resize`、`block.group`、`block.ungroup` 或 `block.remove`。组合保留成员的原件身份。只改位置时不必重写内容。
- **复用** 共享块可用 `block.duplicate` 沿用同一原件。传 `copyPath` 建立独立副本，保持原件格式一致。若从 HTML 页面提取供多页使用的模块，`fileMutations` 提供 `{fromPageId,modulePath,start,end}`，以原 HTML 精确范围 `[start,end)` 提取，同时在原页和另一页放置引用该模块的共享块。仅需改文字时直接改原件。
- **镜头与状态** 用 `camera.add`、`camera.update` 或 `camera.remove`。新镜头以块标识 `blockId` 或视口 `viewport:{x,y,w,h}` 二选一定位。命名状态用 `state.add`、`state.update` 或 `state.remove`。按设计设置初始状态和可见块，检验实际进入、切换和返回。
- **数据联动** 用 `binding.link`、`binding.update` 或 `binding.unlink`。来源和目标由实际原件路径及字段确定。先确认数据的权威来源、单位和受影响位置。改变一个数值时优先改真正的来源，保留公式和可编辑图表。需要核对联动时观察各目标实际结果。

## 核对与交付

原件写入看 `status`、`revision` 和文件 `version`。关系编辑看 `operationId`、`beforeRevision`、`revision` 及 `overlaps`、`outOfBounds`。叠层可以是有意设计，结合实际画面判断。原文、版本或目标冲突时保留双方内容，重读相关位置再决定如何续改。结果未知先查原操作，避免重复新建或插入。

源码核对能说明哪些文件和内容发生变化。视觉、动画和交互问题按需看同版画面并实际操作，详见[运行与观察](observation.md)。成功修改进入当前稿，用户要求落盘时再按[文件与保存](files-and-delivery.md)保存工程。修改、保存和导出分别以各自回执为准。
