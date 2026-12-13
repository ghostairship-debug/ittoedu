# PowerPoint · 一天领先，三天也领先吗？

这是 `office.create` 的参数。开场只给一天，等观众判断。第二页整幅图给读数，第三页同样大的合计数给核对。

```json
{
  "name": "还书记录.pptx",
  "preview": true,
  "content": {
    "format": "pptx",
    "chartText":true,
    "design": {"background":"FFF9ED","ink":"173341","accent":"A13824"},
    "slides": [
      {
        "title":"周三西馆多收 4 册，三天合计呢？",
        "design":{"background":"173341","ink":"FFF9ED","accent":"F6B664"},
        "body":["东馆多　　西馆多　　一样多　　还不能确定"],
        "notes":"先猜一猜，投一票。请一人说说缺哪两天的记录，再翻页。"
      },
      {
        "title":"把每个馆三天收回的书加起来",
        "chart":{"type":"column","dataLabels":true,
          "categories":["周一","周二","周三"],
          "series":[{"name":"东馆（册）","values":[9,4,5]},{"name":"西馆（册）","values":[2,7,9]}]},
        "notes":"请两组各读一个馆的柱子，听到两组的合计再翻页。"
      },
      {
        "title":"三天合计一样多",
        "highlights":[{"label":"东馆","value":"{{东馆（册）.sum}} 册"},{"label":"西馆","value":"{{西馆（册）.sum}} 册"}],
        "body":["东馆　9 + 4 + 5　　　西馆　2 + 7 + 9"],
        "notes":"周三西馆多收 4 册，恰好补上前两天合计少收的 4 册。"
      }
    ]
  }
}
```

逐次比较用 `column`，分类名长可用 `bar`，连续变化可用 `line`。看第二页能否直接读出六个值，系列能否分清。图文会按内容量左右或上下排。仍拥挤时，把解释移到讲稿，给图留宽。

在 content 开启 `chartText:true` 后，用全稿唯一的普通系列名，跨页引用显式数值的 `sum`、`count`、`min`、`max`、`mean`、`median`。标题、正文、重点值、标签和备注都可以用。单位由作者给出。缺数、同名或无法解析时保留标记并提示所在页。未开启时双花括号原样保留。

若西馆周三从 9 改成 7，按读到的对象给 `edits` 一项 `{type:"chartValue",slide:1,shapeId,series:1,point:2,value:7}`。只这张图的系列和点在此位置。重算三天合计，西馆 16 册，东馆多 2 册。编辑的 content 也可开 `chartText:true`，把西馆大字的文本改为 `{{西馆（册）.sum}} 册`。同批先改图再取数，未选中的文字不变。改开场差额、结尾标题、西馆大字和加法，再用 `{type:"notes",slide:2,text:"西馆周三追回 2 册，三天合计仍少 2 册。"}` 改已有备注页。读回讲稿，对照第一、三页承诺和第二页实图。换图用 `replaceImage` 和授权图片 `source`。

## 在一张画面里安排文字、插画与数据

读者需要看懂的关系可以直接画出来。比如一份池塘调查，把水位变化留在同一根测量尺上，让观众先猜哪一天异常，再看实际记录。讲到原因时，镜头可以移到取样处。仅凭水位不能断言原因，讲稿应交代还缺哪项证据。

先想一个只有这个题材才有的画面动作。连续两页共用一个位置，让证据出现、消失或改变尺度。手绘标记、成对的形状、字的大小与间隔都可以传递内容。没有适合的图时，让真正要比较的对象成为画面主体。把口头解释放在 notes。定稿前遮住标题，看画面还能否提示讲者说出本页独有的那件事。

- 文字为主时给 title、body（字符串数组）、highlights 和 chart，软件分配图文空间。单页 `design` 可覆盖全稿的 background、ink、accent、fontFace。需要主图时加 `artPosition:"left"` 或 `"right"`。底图用 `"bleed"`，按画面比例居中裁切。读到的 [插画文件]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/samples/drawings/index.md)用 `sketchFrom` 指向实际路径，配色角色随主题变化。
- 自由构图时给 `title:""`，用 `svg` 字符串画主体，配 `artPosition:"bleed"` 和 `<svg viewBox="0 0 960 540">`。每个几何元素都是可改原生对象。支持 path、circle、ellipse、rect、line、polygon、polyline、g 变换、纯色、本地 use、线帽和虚线。可用 `var(--accent)`、`var(--ink)`、`var(--background)`。需要局改的元素写 id，回读名为 sketch-加该 id。渐变、外链、蒙版、滤镜、文字和 CSS 类不在此转换范围。看 diagnostics 了解哪一笔未画出。
- 原生可编辑文字放 `labels`，支持多条 `{"text":"估计","x":48,"y":40,"w":370,"h":80,"size":46,"bold":true,"color":"accent","align":"left"}`。左上角原点，整页 960 × 540 磅。size 是字号上限，align 可用 left、center、right。可单设字体 fontFace。若自定图表区，在 chart 内给 `"box":{"x":60,"y":155,"w":540,"h":310}`。这些手动区域由作者留空，软件不会把其他内容推开。图表和文字保留为原生对象。
- 需要把同一个数放在投影、图注与讲稿时，开启 `chartText:true`。除统计量外可写 `{{东馆（册）[周一]}}`，`{{东馆（册）[1]}}` 从 1 起，`{{东馆（册）.maxLabel}}` 给最高点名称，minLabel 同理，并列都列出。delta 是末项减首项。纯数字优先作为有效序号。改稿用 `{"type":"replacePhrase","slide":1,"shapeId":"5","from":"本周","to":"周一至周三"}`，给真实对象编号，保留其他文字。只在目标内匹配唯一原文，可选零基 paragraph。整页讲稿用 notes。

## 用形状引出主题

一场徒步总结会可以在开场借山脊线串起几站。把下面一句放在需要的那张幻灯片中，按题材重新选点。地理和数据关系用实际测量画，示意装饰不要让人误认成测量图。

```json
{"title":"走过山脊，哪一站最费力？","sketch":[{"points":[[5,38],[28,11],[47,26],[69,6],[95,31]],"width":0.8,"dots":1.5}],"notes":"先请走完全程的人指一指最难忘的地方。"}
```

每笔用局部坐标，右为正横向，下为正纵向，单点可画圆。加 `smooth:true` 得到曲线，`fill` 给出六位色并闭合。图形按原比例放入页面。已有笔画稿时，页内可用 `sketchFrom` 指向工作区或[随附题图库]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/samples/pptx.md)里的 JSON 文件，直接生成原生形状。核对图与标题留白。手改时按读取的对象用 `shapeStyle` 或 `transform`。图表均值取显式数值的算术平均，不把等权平均当成加权总率。

## 让同一个动作在两页里改变

例如在草地试飞，第一页线垂在地上。翻页让观众从人的姿势和线的松紧看出纸鸢已经升空。把地平线、人物和一两个色块留在原处。看完记得风筝却讲不出这次试飞有何变化，就应调整揭示的内容。单独一页能讲清就不必做成一对。

在[可拆的两幕]({{CREATIVE_REFERENCE_ROOT}}/creative-reference/samples/drawings/index.md)选一个合用的图层。把 `svgFrom` 换成实际 SVG 文件路径。单用它画默认整幅，同时给 `svg` 则只借用指定的部分。下面把 `before` 改成 `after` 就能转到第二幕。自己的几何可在图层前后穿插，`<g transform="translate(...) scale(...)">` 调整局部，`labels` 另放原生文字。

```json
{"title":"","artPosition":"bleed","svgFrom":"kite.svg","svg":"<svg viewBox=\"0 0 960 540\"><use href=\"#meadow\"/><use href=\"#before\"/></svg>"}
```

## 把图上要读的量讲清

如果先比合计，再拆分看差异，把合计放到观众当下能看到的地方。上面示例第二页也可同时加 `highlights:[{label:"东馆",value:"{{东馆（册）.sum}} 册"},{label:"西馆",value:"{{西馆（册）.sum}} 册"}]`。让听众先猜的场合仍可推迟揭晓。百分率通常不能直接相加。用原始分母算总率。

需要改数后继续跟踪，用 `chartText:"linked"` 创建，再用同一选项编辑 `chartValue`。果铃更新仍可定位且保留原值的引用，在诊断里指出被手改等需复核位置。只写 `true` 为一次性取数。PowerPoint 自己改图不会替果铃刷新这些字。即使引用更新，诸如「一样多」的文字判断仍由作者重写。


明细与图放在一起时，`table:{"rows":[["馆名","周一","周二"],["东馆","9","4"],["西馆","2","7"]],"emphasis":[1]}` 可省去逐格排字和画线。首行表头，1 是第一条数据，格内也可引用图表值。按内容与图表共享空间。需要自定位置时给 table.box 与 chart.box 各自的范围。表内引用写入时就要用 linked 才能继续跟踪。
