# 让标题带着内容走

[演示，点击标题](../../docs/creative-production/quality/round4/evidence/transfer/play.html) · [原生母稿](../../docs/creative-production/quality/round4/evidence/transfer/original.glx) · [改字改框后](../../docs/creative-production/quality/round4/evidence/transfer/changed.glx) · [实际生成代码](../../docs/creative-production/quality/round4/evidence/transfer/source/final.cjs)

![翅膀形成外轮廓，标题纹理取自鳞片](../../docs/creative-production/quality/round4/evidence/transfer/page.png)

## 可以借走什么

**形象在外侧，质感进入字形，信息保留在原生层。** 这张自然馆海报里，大翅膀形成阅读方向。笔画里重复更小的鳞纹，让标题成为夜蛾的一部分。亮色纹理在字的边缘停止，字内渐变与翅缘同色。中间的暗衬底给细笔画留出对比度。换成地质剖面时，可以让岩层的折线穿过大字，剖面上的数字和单位仍用原生标注。密集小字、长句和需要跨软件编辑的表格不宜照搬装饰。

- 只改文字就改标题，原有渐变和鳞纹会由新字形裁切。当前验证覆盖同长度换字。不同字数要重新看换行和留白。
- 希望内容跟随某一对象时，在自由布局中用 `object.compose`。贴着轮廓的效果用本体 CSS，独立装饰用前景或衬底。整页插画单独留在画幅上，修改标题框不应放大整张图。
- 希望点击后让人看到结果时，把同位的提示和结果一起交给软件。若希望图例始终可见，就保持常显。不要给每个元素都加动效。
- 接手时选中跟随对象可见锚点和方位。母版中单独拖动、缩放或旋转可独立放置。展示状态的单独位置只覆盖该状态。

## 一个处理方法，两种使用场景

[夜蛾迁移稿](../../docs/creative-production/quality/round4/evidence/transfer/source/final.cjs)中，作者决定画什么、用什么笔触和文字，软件负责将衬底、提示、任务和点击连在一起。下面是相同方法用于图表讲解时的最小结构。示例图周一 18 人、周二 22 人，结论必须随实际数据改写。这两句是作者撰写的原生文本，没有绑定动态数据。

```js
await call('object.compose', {
  target: chart,
  add: [
    {kind:'shape', relation:'behind', padding:12, appearance:{fillColor:'#112838',borderWidth:0}},
    {kind:'text', relation:'below', gap:16, text:'点图看变化', reveal:'until-click'},
    {kind:'text', relation:'below', gap:16, text:'周二比周一多 4 人', reveal:true}
  ]
})
```

[失败实图](../../docs/creative-production/quality/round4/evidence/wheat/after.png)里的两句都可编辑，点击后却互相遮住。[交替显示](../../docs/creative-production/quality/round4/evidence/exchange/after.png)消除了这处遮挡。只有明确表达了退场关系，软件才应移除提示。发布成独立 HTML 可以保留这套表现，PPTX 仍需为不支持的字效和交互另做设计。

这份母稿由强模型将高分原稿迁入新机制，未作为 Luna 的独立成绩。[实验依据和局限](../../docs/creative-production/quality/round4/README.md)。
