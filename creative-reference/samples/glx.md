# GLX · 两份证据，读者自己选顺序

[纸桥实验室 · 可编辑 GLX](../../docs/creative-production/quality/evidence/bridge/纸桥实验室.glx) · [只揭开右边时的画面](../../docs/creative-production/quality/evidence/bridge/04.jpg) · [换一种读者动作](../README.md)

**先试右边。** 先猜「平放」，去看记录，点波纹纸桥。它下面的按钮变成 9 枚硬币，平纸桥下面仍是一枚可按的黄键。底部留着「我猜平纸桥能托住更多硬币」。再揭开左边的 2 枚，两排长度可以直接比。结尾只说这次多 7 枚，拉远桥墩会怎样还得再试。

![相同桥墩、相同视角，右边已揭开，左边还保密](../../docs/creative-production/quality/evidence/bridge/04.jpg)

**借走这个关系。** 两边始终同尺度、同位置。第一下只动一边，另一边仍可操作。把揭示写成「先点左再点右」的两步翻页，会让选择顺序失效。回看保留本轮记录，「重新猜一次」才清空。别据此承诺关闭文件后保留进度。

## 在副本里改

- 想换年龄段，沿 `surface.remix.inspect` 的整课结果找「先猜猜」的「引导语」。例如把「猜一猜，哪座桥能托住更多硬币？」改成「你觉得哪座桥能托住更多硬币？」。用返回字段做 `course.productivity` 局改。桥身和桥墩是一张图里的形状。
- 想换记录，沿 `project.list` 找全局「硬币实验台」的 `.content.html`，再用 `project.read` 搜 `const facts`。这是程序里实际共用的两项数据。

```js
const facts=[{name:'平纸桥',count:2},{name:'波纹纸桥',count:9}]
```

这里改数会影响按钮下的读数、硬币和末页差值。原程序按第二项减第一项，第三页另有原生结论。若高低互换或打平，要改比较方向、措辞和硬币排法。换过后试「右先开 → 回看 → 重猜 → 左先开」，确认没点的一边没有先露出答案。

同一时刻要随拖动读两组温度，借[热浪中的一间房](../../docs/creative-production/works/sound-shapes/热浪中的一间房.glx)的同轴读数。需要夹存一次试排再取回，看[雾港夜报](../../docs/creative-production/editions/2026-12-13/README.md)的调度桌。

## 要看出一轮里哪里变了

一条图带有两处读序。先确定第 1 格在哪头，再决定读者从哪里看。比如年历从左开始，读者从最后一格往回读，编号仍从左到右。用 `<div data-guoling-repeat="8"><b>开<span data-guoling-index></span></b><b>休<span data-guoling-index></span></b></div>` 写一组，软件展开八格。若第 1 格确实在右边才给容器加 `dir="rtl"`。静态格不带 id 或按钮。装配后单格可改，原始周期不再控制改过的格子。
