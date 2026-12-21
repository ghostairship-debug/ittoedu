# 从材料到正式对象

本指南说明已有入口，不规定作品类型、页数、每页对象数量或构图。先决定观众要看什么关系、进行什么操作，再选择能继续编辑的载体；教育任务再按需要安排活动。分素材不是把每个词拆成对象：专业连续正文、带刻度的完整图示、具有共同状态的局部实验各有合理整体范围；页面标题、说明和独立配图则无需包在同一整页脚本中。已确定且独立的素材及布局可以批量生成、同批装配；分素材要求约束最后的对象结构，不规定一次只能生成/插入一项，不为此再建从任意整页程序逆向拆素材的平台。

## 普通内容直接装配

连续阅读、随文排版或章节目录使用 Flow 专业正文，复杂互动保留为局部组件。新连续正文的已验证路径：`surface.add` 建空 Flow，沿回执或一次 `file.list`（`source:"project"`）给出的实际 `.body.html` 用 `project.apply {path,from}` 一次采用正文；无需相对资源时也可用 `content`。首稿与续改都沿正式正文完成，保留目录需要的标题和段落语义。

`surface.add` 附普通 HTML 片段可形成独立原生文字，但该路径的 `h1/h2` 当前按文字外观装配，不生成正文标题语义；带 `head` 样式的完整 HTML 还可能整体保为 Web。按实际编辑边界选择入口，固定构图和多场景展示可选 Slide。正文入口不迁入 `head` 中的 `<style>`；共用外观沿现有 `theme.css` 合同，版心、段落及对象外观沿容器和专业样式入口，已确定样式可批量提交。局部程序保留自己的 CSS 和状态。

HTML 引用相对图片、样式等文件时，先在已授权目录中用正式 `file.write` 写出 HTML，保留资源及原相对目录关系，再用 `project.apply.from` 采用，让既有资源服务按来源文件和授权范围摄取依赖。没有文件来源的 `content` 字符串不代表相对资源已闭包；已有工程资源继续使用正式引用，不让模型以内联大图 Base64 绕过资源接入。

两条已验证组合：把 `lesson.html` 的普通标题/图片和 `<iframe src="activity.html" title="局部活动"></iframe>` 一起交 `project.apply {path:已观察页面结构路径,intent:"insert",from:"lesson.html"}`；或用同批 `operations` 分别插入普通 HTML 与局部程序，区域沿已观察 frame/布局。`srcdoc` 也支持。局部程序保自己的状态和资源，外层没有公共脚本时可独立装配；真正跨块 DOM 程序继续保源。普通 `content` 改字保既有身份，即使删 script 也不暗拆；明确 `redo` 才重装配，作者记录无法可靠对应时保原程序并给具体诊断。正常导航沿正式 `click` 动作，不为 Next 包整页程序。

进入正式制作后，完整新作在同一工程形成整作布局框架，独立主场景从首批就进入正式页面，场景内翻卡、揭示和反馈保局部状态，再沿当前框架接力素材和互动；不把整课封成一页大程序再另加导航。已确定的页面、原生内容和布局以跨页批次提交；框架含真实标题、关键正文、关系与所需素材/操作空间。分幕图片的外框随本幕景别和证据决定。父任务只对位置已确定的图片直接应用，其他图片把就绪来源交给负责本幕构图的制作组。连续模拟按共享状态保适当持续程序，不为分页拆坏机制。未知机制按需局部试验，已确定结构不等待它反复精修。

共同字体与颜色沿正式 `course.configure.settings.designTokens` 采用；`theme.css` 承接 Web 字号、间距和共用样式，原生对象仍沿自身 appearance／数据输入落实，不能假定主题覆盖全部原生对象。有理由的局部变式按内容采用，共同基准实质变化时同步相关使用处。

装配到已有区域前读取该对象/容器的当前内容与frame，按实际可用尺寸准备素材及程序内部视口；继续沿同一对象改内容，保留未要求改的外框和邻居。软件提供正式几何和身份，不凭旧策划猜尺寸或为改内容另建同位置对象。新建/明确重做范围可重新设计区域，普通接力修改不重新排整页。采用新片段时，`project.apply` 的可选 `region:{width,height,transform:[1,0,0,1,x,y]}` 将局部尺寸交给测量、位置交给正式frame，单项、`operations` 及新页首稿均可使用。百分比、`vw/vh` 和响应式布局以这个局部视口运行，不要求固定像素根；省略区域仍可表达整页或有意重叠。已有对象的 `content/redo` 保留当前frame，明确移动或缩放用 `object.update`。数量图示的标注、比例与几何由同一组数据和单位尺度推导；固定比例图保留纵横比，最后一次几何修改后核对实际呈现。素材插入和编译成功尚不证明内部视口、文字裁切或操作结果已正确，按受影响属性观察实际画面与后态。

独立子任务可以用 `delegate.agent` 的 `target:{project?,path,region?}` 指向已观察页面或对象，宿主冻结当前frame、内部视口及相关外围事实；纯素材任务可省略。模型给清楚表达目标、操作后果、反馈及必要共同约定，软件负责冻结来源与目标，不让父子重复转抄整课或各算一套位置。子任务返回的实际 `source` 可直接交 `project.apply.from`，宿主收齐同组相对依赖并沿本次区域装配；父模型检查集成后的画面和主动作，不需复制长源码或逐文件保存登记。

用 `file.write` 新建或 `file.read` 打开 GLX，回执给出整文档目标。普通新course-v10自带一个空Slide，分页作品框架计入并复用或改名它；其余页面在整课授权下用 `project.apply {path:"pages",intent:"surface.add",pages:[{kind:"slide",title:页面名称},…]}` 批量建立。完整程序作品可直接用 `project.apply {path:"entry.html",intent:"program.set",content:完整HTML}` 或 `from` 建立真实 Source 根入口，软件采用同组资源，使用实际视口，不要求附带Slide；仅未动过的工厂空白页可随该操作替换，已有内容保留。后续沿同一 `entry.html` 或实际对象文件续改。单页或数组中的每页可同时携带 `content` 或授权源文件 `from` 首稿，软件建页并装配内容，一次提交/撤销；已有空白页保留。用 `file.write` 新建回执的 `data.course.surfaces[]`、建页或改名回执的 `data.targets[]` 中实际 `path` 或 `target` 直接续写。接手已有工程且尚无目标时，用 `listChildren {target:整文档句柄,limit:100}` 取得各页 `target`，更长目录按回执分页。同一课件已授权页面的同版原生操作在一条回复中提交，软件分配身份并归并处理。冲突或明确刷新诊断才取新事实。 `program.set` 回执中的 `rootCount`、`containerCount`、`replacedFactoryEmptyRoot` 说明实际形态后果，用于核对已有内容保全，不能代替画面和接手体验。

新建或明确重做的自由范围，也可向已观察的页面结构路径用`project.apply intent:"insert"`／`"redo"`整段提交普通HTML/CSS/SVG构图，软件测量并装配可保真的独立内容，共同依赖保合理整体。已观察且同一工程内的多个页面、内容或源码，用 `project.apply {operations:[{path:"实际页面或内容路径",intent:"insert",content:"实际内容"},…]}` 同批提交；每项沿用原 content/from/edits 输入，软件准备内容并在同一次正式事务装配，逐项返回诊断和当前路径。此批只引用已有正式路径；新页面的已确定首稿可随 `surface.add` 提交，真正依赖新对象回执的部分才接下一批。首段入工程后沿实际对象和源文续改，不维护外部HTML同步。两条入口按表达需要选择，不为方法强迫输入格式。独立讲解和局部程序已经确定时，从第一批就按各自合理范围表达，可用同批operations向同页插入多个片段，无需先提交整页脚本再拆分。软件会把可确定的固定单根程序的实测页面位置交给正式frame，保留原内部坐标和脚本；不要再为同一片段手工归零一次、补frame一次。普通续改继续保留已读人工frame，未知耦合脚本仍保整体。

页面级普通 HTML 的底色、单图，以及可等价承载的渐变、多图和透明叠层由软件写入正式页面背景，移除无意义的整页包裹；背景绘制没有组件身份或子正文。简单编组、色块及可等价图元复用原生组件；依赖文本裁切、特殊盒几何或真实跨层交错的表达保源并明确诊断，不据对象总数宣称全部原生可编辑。插入已有页面保留其人工背景，明确重做页面才重新接收页面背景。若保源结果可用，沿现源文或专业内容继续改，不为消除一个保源诊断删除整页并手工重建文字坐标；实际装配缺陷应保原输入定位软件问题。

单独插入一个专业对象时可用 `object.insert` 的已观察页面 `path`，或继续使用页面/容器句柄 `target`；目标不变且无冲突时不逐对象重走目录。下例省略位置尺寸，由现入口准备；已有明确几何时才提供可选 `x/y/width/height`：

```json
{"path":"已观察的页面结构路径","kind":"text","text":"观察与解释"}
```

独立内容链接/按钮的目的页已知时，插入可直接带 `click:{action:"location-go",value:"已观察的目的页句柄"}`；同批跨页插入全部已确定入口，软件同时生成正式导航规则，无需先写导航程序、复制再移动，或等待新对象句柄另绑一批。现有对象继续用 `interaction.update`。

持续导航沿 `file.list`（`source:"project"`）返回的 `global/overlay.json` 结构路径一次装配，`region` 给导航实际区域与局部视口，普通 HTML 内经 `window.courseNavigationReady` 读取正式场景与当前进度、执行正式动作；不逐页复制导航、拼内部身份或重复注册键盘。软件维护注入、资源、订阅和销毁，设计及接口边界见[导航与控制](teacher-controller.md)。已有导航与人工布局仍沿当前对象续改。

软件准备专业数据、容器和身份。正文可独立插入；公式用 `kind:"formula"`，简单图形用 `kind:"shape"` 与实际 `shapeType`。Flow 正文插入可选 `destination:"document"`，纸张浮层选 `"paper"`。需要专业表格、图表或填空时同样使用已有类型，再依实际对象能力填写内容。不要把 `object.author` 当插入入口，或把 `object.place` 当图片入口。

文字、公式、图形、表格或图表的初始外观已经确定时，可在 `object.insert` 一并提供 `appearance`，语义与后续 `object.update.properties.appearance` 相同，一次插入完成内容、位置和外观。省略时使用人工插入默认；例如原生图形使用 `appearance:{fillColor:"#F1E6D1",borderColor:"#18322B",borderWidth:2}`。批次报参数错误时按回执定位那一项、那一个字段，已知的其他输入直接沿用。后续局部修改仍用已有对象入口。

要调文字外观，直接用插入回执 `products[].target` 接 `object.update`，批次按 `operationIndex` 找对象；绑定动作可用同条回执的 `instanceId`。接手已有对象时也可使用 `file.list` 或 `file.read`（`source:"project"`）返回的对象路径。例如 `properties.appearance={fontSize:40,color:"#15384d"}`；局部位置尺寸用 `properties.frame`，多对象对齐或分布用 `object.layout`，结果是一次性几何排列；普通组仍可自由手调。需要组合或解除一层时使用同一工具的 `group`/`ungroup`，保留成员身份，具体保全与权限以回执为准。 已有正文与人改仅需重新构图时，用 `object.layout` 的 `reflow` 提交临时 HTML/CSS 槽位；软件注入当前内容并只采用几何。参数及并发保全边界见工作台的工程文件说明。复用已观察对象的外观可用 `appearanceFrom`，不反复转抄所有样式。已确定且独立的内容可同批调用准备；需要前一回执的新目标时顺序推进。

## 共享 Runtime 与原生覆盖

呈现脚本确有持续空间、共享过程或跨幕运动时，沿当前工程实际 `global/underlay.json` 结构路径装配共享 Runtime，给出其设计区域；全局层承载持续绘制、运动与跨幕过程，正式场景、页内状态、入口和进度沿现有导航。原生文字、媒体、控件和状态按各幕内容装配，局部组使用已经交付的空间、锚点和状态接口。

用脚本的坐标与锚点承接原生覆盖。高频绘制和临时相机状态留在 Runtime，按实际时间更新；仅在动作或有意义的状态变化时跨层传递必要数据。全幅绘制层让前景控件保持可操作，直接操纵的局部使用有界操作区域。核对正式切换时共享实例和对象是否延续，并同时看命中、绘制与实际反馈；动画回调次数只作诊断。首稿与终稿沿同一持续结构，检查与润色按实际要求安排。

同一科学模型只维护一个可读源码模块，由相关实验引用；跨幕传实际结果，不在每页复制计算与状态。`file.list`（`source:"project"`）提供当前 `.modules/` 路径，局改作者模块即可，不为找模块重写整份 data.json。频繁共同变化的画面、状态、声音和计算可以保留在同一局部程序。

## 场景与状态接线

同一 Slide 内可独立进入、回看和编辑的揭示、证据对照或选择后果，用 `presentation.update` 建立命名状态，设置初始画面，共用标题和底图，只覆盖各状态实际变化的文字、媒体、位置或可见性。用 `interaction.update` 的 `presentation.set` 将入口和返回按钮接到正式状态 ID。联动的局部 Runtime 读取 `context.interactions.currentStateId()`，让正式状态成为该分支的唯一来源；拖动位置、实时计算和连续运动仍由 Runtime 维护。需被跨场景条件引用的线索或选择用 `course.logic` 声明共享值。

正式动作、对象进退场和场景转场沿 `interaction.update`。复杂动画改当前源码或参数，普通过渡可用宿主已有快照；不把手动时间轴、全局暂停或任意运行状态热换恢复作为通用前置。沿本次检查分工实点代表路径，核对进入状态、可见内容和回走结果；具体输入见[原生场景、状态和互动示例](native-scene-interaction.md)。

## 专业表格与图表数据

材料需要可编辑的分类或数值表征时，可用专业表格或图表，不必仅为固定数字另写程序；载体仍按本课的表达与互动需要选择。`object.insert {target:当前页面句柄,kind:"chart",chartType:"bar"}` 返回新对象后，对其 `affected` 句柄使用 `object.update.properties.data`，可直接提供下列已有数据格式，不抄内部点编号或运行代码：

```json
{"title":"分类数量（个）","categories":[{"label":"甲类"},{"label":"乙类"}],"series":[{"name":"数量（个）","values":[20,35]}]}
```

类别、系列及数值依实际材料填写；每个系列的数值数与类别数相同，使用有限数字。软件维护正式身份，未提供的图表类型、外观和位置保留。单位可写在标题或系列名，当前没有独立轴标题或单位字段。数据来源和模拟、测量的性质要说清楚。

新表可在 `object.insert` 一次提供 `kind:"table",table:{rows:[["项目","数量"],["甲类","20"]],headerRowCount:1}`；省略 `table` 时沿用默认表格。`rows` 是完整可见表格的文字矩阵，各行列数相同，`headerRowCount` 可选，软件生成行列与单元格身份。明确替换已有整表内容时，向 `object.update.properties.data` 或当前 `.data.json` 提交同样的 `{rows:[[...]],headerRowCount?}`，软件按当前可见行列顺序保留对应身份、尺寸、外观、未变富文和仍有效的合并；已有合成列头由软件对应到矩阵首行。新内容落入原合并覆盖格时，软件只解除受影响的合并，使内容可见。

局部改格仍沿现专业入口，例如 `object.author {target:当前表格句柄,change:{kind:"table",edit:{kind:"cell-text",cellId:实际读回的单元格身份,text:"新内容"}}}`；富文本格按实际 `content` 修改。已有显式身份的专业数据格式继续有效，普通整表矩阵不要求模型搬运内部编号。

表格与图表的源数据持续可编辑，仍要在实际页面看尺寸、边界及标签。当前图表的 `appearance.fontSize` 同时驱动标题以及按比例计算的轴、分类、数据标签和图例字号，并相应调整绘图区边距；已有工程中的旧 Source 快照需按共享定义作用域显式升级后才采用新实现。仍须在实际宿主尺寸下检查文字、标签位置和对比度，不能把写入成功当作视觉通过。
### 专业数据接入局部计算

需要“人工改表格→计算→图表响应”时，使用有关表格、图表的当前 `.data.json` 和短 `.view.*` 入口；回执已给出的当前内容直接续用，缺少或过期才精确读取。这类接线通常不需要展开 `.dependencies/implementation.view.js`。专业表格的 `rows[].cells[]` 用 `columnId` 对应列，单元格正文是 `text` 或 `content.inlines`；富文本中 `type:"text"` 读 `text`，公式及内嵌组件读 `accessibleText`。取值不改写富文。图表的正式运行数据是 `categories` 与 `series[].points[]`，已有点的 `id/categoryId` 必须保留；前述工具入口的 `values` 简写不能直接传给运行器。

以下以一个数值格驱动已有柱状图的一个数据点说明合同，不规定作品结构或业务公式。两段分别替换当前原生表格、柱状图短入口的 `mount`，保留实际 `import implementation ...`、`...implementation` 及已有业务；将示意身份替换为本次数据中读回的真实身份，共享键按本次业务命名。

表格挂载及作者数据更新后发布输入；空白或非数字发布 `null`，示例图表恢复其作者值，实际作品还应给出相应输入反馈：

```js
async mount(context) {
  const mounted = await implementation.mount(context);
  const publish = instance => {
    const cell = instance.data.rows.flatMap(row => row.cells).find(cell => cell.id === '已读的单元格ID');
    const text = cell?.content
      ? cell.content.inlines.map(i => i.type === 'text' ? i.text : i.accessibleText).join('')
      : cell?.text ?? '';
    const value = text.trim() === '' ? NaN : Number(text);
    context.scope.state.set('demo.measure', Number.isFinite(value) ? value : null);
  };
  publish(context.instance);
  return { ...mounted, async update(next) { await mounted.update(next); publish(next); } };
}
```

图表读取首值并订阅后续变化，保留其余数据、身份、外观及最新人工外框。业务 Source 只派生本次计算需要的数据或点值，保留 `data.title`、正式样式及其他作者字段，不在每次重算时硬编码标题、字号或颜色。`update(next)` 先接收并保存最新完整实例，再根据它派生数据，避免回用挂载时的旧快照覆盖人工修改。`mounted.update(next)` 的参数是完整 **ComponentInstance**，不是 `next.data`；原生图表的更新同步完成：

```js
async mount(context) {
  let current = context.instance;
  const mounted = await implementation.mount(context);
  const paint = value => {
    const data = typeof value === 'number' && Number.isFinite(value)
      ? { ...current.data, series: current.data.series.map(series => ({ ...series,
          points: series.points.map(point => point.id === '已读的数据点ID' ? { ...point, value } : point)
        })) }
      : current.data;
    return mounted.update({ ...current, data });
  };
  context.scope.state.subscribe('demo.measure', paint);
  paint(context.scope.state.get('demo.measure'));
  return { ...mounted,
    update(next) { current = next; return paint(context.scope.state.get('demo.measure')); },
    updatePlacement(frame) { current = { ...current, frame }; mounted.updatePlacement?.(frame); }
  };
}
```

`scope.state` 在同一运行会话共享，`set` 同步通知订阅者；`subscribe` 不回放首值，且随挂载自动清理，勿另建轮询或互相回写同一键。上述 `...mounted` 保留原 `dispose` 及其他生命周期；自行新增的 DOM 监听、定时器或 Observer 才按需交给 `scope.cleanup`。运行态不写作者工程，保存后重开由表格作者数据重新发布输入。确认真实人工改格、富文改格、图表移动，以及直接编辑标题与字号后重新计算均正确；再检查撤销/重做能恢复对应作者状态，保存及独立冷开后仍保留最终人工修改，再扩展业务计算。


## 图示、图片与局部程序

先按表达任务选择来源与载体，具体判断见[视觉与素材](visual-design.md)。真实事件/实物图片需要合适来源；连续故事可直接生图并用真实参考维持角色/场景；精确图示或联动内容可直接用原生/代码。没有统一搜索→生图→SVG的必经链，也不把“示意图”一律判为手写SVG。

已有图片、图库/生成结果与适合直接复用的静态 SVG 可沿媒体入口：`media.insert {target:当前页面句柄,source:实际授权文件路径或当前返回的资源}`。软件读取字节、绑定资源和登记身份；未指定 frame 时按媒体尺寸放置，指定时用当前工具 `frame:{width,height,transform:[1,0,0,1,x,y]}`，后续移动沿正式对象入口。`asset.import` 用于组件归档，不能拿它插入普通图片。媒体不表示内部每条SVG路径都成为原生可拖拽图形。

新绘制且需修改、参数变化或互动的图示，优先保留合适的局部代码表达，可内联 SVG/Canvas/HTML；无需先存外部SVG图片再反复回源文件应用。`project.apply {path:当前页面结构路径,intent:"insert",content:素材源文}` 可装配局部 HTML/SVG；内部保 viewBox/关系，页面位置交正式frame，不把整页 absolute/left/top 编进素材根。共同状态的程序保其合理整体，外围标题/说明/独立配图分开。现局部SVG可能保为含源文的 Web 组，不冒称内部全部原生可编辑，亦不为每条路径增加人工控件。见[局部表达](web-composition-examples.md)。

只有明确采用外部SVG资产时，才沿该文件修改源文，再以 `media.apply {target:当前图片句柄,source:修改后的实际文件路径}` 原位应用；保对象身份、人工位置和未指定效果。媒体入口读取磁盘字节，外部源文若是 `saved:false`，需先保存该源文档再应用；已回 `saved:true` 不重复保存。改变外部文件不会自动刷新工程内资源，不能靠猜资源编号更新。SVG可修改而非只能重生，但这条外部源文流程不是新绘图默认步骤；已进入工程的素材是当前作品事实，续改先读现目标，避免用旧外部版本覆盖人工修改。

复杂实验保留一个局部程序，内部有自己的图形、控制项和反馈；实验外标题、知识说明和其他素材继续独立。跨页记录或导航只使用已观察的宿主能力，不以界面文案假装联动。成功装配回执的 `files` 给当前路径和 `frame/viewport`，软件生成的短 Source 入口及本次明确写入的主 Source 还返回 `content`；可直接沿这些当前事实接续，不为确认刚写的同一源码再读一遍。未返回内容的路径仍按需读取，`staleSnapshot` 表示提交后另有修改，需要读取当前稿；不为改文案重读默认运行器和其依赖包。

需要接入宿主端口、添加 `enhance`、绑定共享状态或完整深改 Source 时，沿当前实例或共享定义的实际源码入口继续；操作与更新/清理合同统一见[工程文件](../../workbench-usage/references/project-files.md)。普通正文、样式和脚本仍改当前 `.content.html`，不用为内容修改重写运行器。

装配后看最重要片段的真实画面与操作，发现放大、裁切、滚动条、默认字号不合适或图文条件不一致就修该素材及必要的正式frame。根据实际可用范围调整构图、信息量和控件，保留可读字号与明确反馈；仅隐藏滚动条或缩小全部文字不能证明内容放得下。沿回执给出的当前正文、Source及诊断续改；高层入口确实不能完成时使用已有源码或文件入口，保留原输入与正式目标，不用整页截图掩盖局部问题，也不把一次插入成功当作视觉与互动已经通过。
