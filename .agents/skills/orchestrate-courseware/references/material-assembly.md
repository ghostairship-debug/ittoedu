# 原件、画布与数据联动

把可继续修改的内容放在实际原件里。示例中的名称、路径、坐标和版本仅说明关系，沿当前工程和用户的实际材料决定。普通作品可直接用标准 HTML、CSS、SVG 和脚本，不用先规划一套对象清单。

## 文件与素材

在工作区、已授权材料和当前工程里找内容。`file.list {source:"project"}` 查看本工程原件。`file.read {source:"project",path:"index.html"}` 读当前页。`file.grep {source:"project",query:"维修间"}` 查找引用。已知目标时直接读相应文件。文本原件按[制作与交付](production.md)用 `file.patch` 或 `file.write` 修改。

保留原图、字体、视频、字幕、脚本和数据的相对引用。页面在 `pages/lab.html`，原图在 `images/lens.webp` 时，页面里用 `../images/lens.webp`。给导入或装配入口提供可访问的原件。工作区有文件、图像生成成功或搜索到网址，都不能证明原件已进入当前工程。沿实际文件列表和画面确认。缺图时核对路径、大小写、来源和授权范围，只补受影响的部分。

按用途决定放置方式。图注和照片有共同排版时可在 HTML 中用 `figure` 与 `figcaption`，准确的位置、轨迹与矢量绘图可用 SVG。需要独立拖动、缩放、分组、应用镜头或替换原件时用画布块。连续变化和游戏保留数据、绘制、命中测试和反馈之间的关系。承担真实记录的照片和录音按原意采用，生成内容说明其性质。

## 页面与画布块

页面 ID 代表稳定身份，`path` 是实际原件地址。页面顺序和章节从 `deck` 读取，几何、状态和镜头从 `canvas` 读取。`file.read` 用 `source:"project"` 加相应 `section`。正式工程关系由 `project.edit` 处理，输入包含本次 `operationId`、当前 `expectedRevision` 与 `operations`。批中可以依次引用刚创建的身份。授权限于具体页面的制作组把跨页或共享改动交给主任务。

要将已有 `images/lens.webp` 放在 `lab` 页，可采用下列操作。`x,y` 是页内位置，`w,h` 是宽高，`z` 是层级。

```json
{"op":"block.place","block":{"id":"lens","pageId":"lab","path":"images/lens.webp","shared":true,"frame":{"x":80,"y":112,"w":580,"h":360,"z":2}}}
```

位置变化用 `block.move` 的 `blockId,x,y`，需要时带 `z`。大小用 `block.resize` 的 `blockId,w,h`。一组需要协同移动的块可用 `block.group` 的 `blockIds,groupId`，同组成员属于同一页。`block.duplicate` 指定 `blockId,newBlockId`，共享原件时沿用路径，独立副本给新的 `copyPath`。原件本身含交互时，缩放后要核对按钮与命中位置。画布的重叠、越界提示结合真实构图判断，保留有意的叠放和出血。

页面已有 HTML 可以保留整体。用户要抽取局部成为独立原件时，依据实际读到的 HTML 区间和可用工具定义处理。`fileMutations` 的 `start,end` 按原文 UTF-16 范围取值。预先判断相关样式、脚本和素材会否随抽取丢失，强耦合内容可以维持同一原件。

## 共享程序与独立内容

贯穿全作的空间、角色、镜头运动或连续试算可以在同一程序里切换情境，保留必要的状态和坐标。若多页共用视觉语言或算法，可让它们引用相同的 CSS、脚本或 SVG。共享脚本文件不会自动同步各页运行中的变量。需要保持连续记录的操作留在能同时读写这份记录的程序里。

主任务对共享部分负责，向制作组传递实际原件路径和约定，并说明哪些部分可自由发挥。按内容选择 CSS Grid、Flex、绝对定位或 SVG 坐标。固定画幅内同时展示图像和说明时，可先给标题、反馈与主要操作留空间，再决定素材裁切。依据同版实图检查中文换行、焦点与最拥挤状态。交互用真实状态驱动，实际使用要拖动或缩放时就验证这些动作。普通导航见[导航与控制](teacher-controller.md)，状态与镜头见[场景与互动](native-scene-interaction.md)。

## Excel、Word、PPT 与网页

实际文件可以作为工程内原件共同呈现。已提供 `office.inspect` 和 `office.edit` 时，用授权原件与工具返回的定位信息读取和修改。保留公式、格式及人工编辑。工作表数据的变化应传到使用它的字段、图形和结论。把联动关系留在同一工程里，不承诺工程外的同名文件自动同步。

`file.read {source:"project",section:"bindings"}` 可查看已有绑定。建立关系前先确认来源工作表和接收字段确实存在。下面假设工作簿、目标原件、目标字段都已可用，示例为 `project.edit` 的一项操作。

```json
{"op":"binding.link","binding":{"id":"price-link","from":{"path":"originals/prices.xlsx","sheet":"价格","field":"B2"},"to":{"path":"offer.html","field":"price"}}}
```

一个目标字段使用一个明确来源。原关系用 `binding.update` 或 `binding.unlink` 按 `bindingId` 处理。要核对改动，选一个能看出差异的已授权输入，确认所需的 Word、PPT 和网页位置显示正确，保存后按交付要求检查。不要为演示而更改用户真实数值。

要授权网页读取指定计算结果，显式工作流可随单个 HTML 入口提交 `program.workbook`，例如 `{from:"材料/登记.xlsx",sheet:"登记",read:["B2","C2"]}`，附件则用 `attachmentId` 替代 `from`。网页可用 `workbook.sheet("登记").cell("B2")` 读取公开值。给出本作确需公开的范围，读者成品只依赖已提供的数据。试算需要的输入区间、输出和有效值按本作决定。精确标签、图形比例与解释共用同一份数据，空值和异常值给出可理解的提示。

独立数据展示并不要求工作簿。小表格可以采用语义化的 HTML 表格，有计算时用可编辑的 JSON 或 JS 数据驱动图形和表格。内容质量按准确性、可读性和后续接手需要判断。
