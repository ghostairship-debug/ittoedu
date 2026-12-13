# 边线能让开字，作者还要决定什么

**作者指定“标题在框内、提示和揭示在框外”，软件就能算出衬底可以外扩多少。** 在两份同源稿里，只改一个 `padding` 就消除了提示与边线的重合。交互和标题改框后的跟随均保留。上方只多出一行空白像素，仍显紧凑。研究没有证明哪种间距更好看，也没测作者能省多少时间。

[并排看局部，点开全图](../../../output/amp-r6/clearance/index.html)　·　[数据摘要](../../../output/amp-r6/clearance/summary.json)　·　[区间求解](../../../scripts/research/creative-leverage-r6/clearance/interval.cjs)　·　[浏览器测量](../../../scripts/research/creative-leverage-r6/clearance/measure.cjs)

## 两份冻结稿的结果

用 Chrome 159 断网按设计尺寸显示，1 个设计单位对应 1 个屏幕像素。研究设定边线和字迹之间至少留一行空白像素，取与原意最接近的可行整数。表内“共用像素”指字迹与描边画在同一屏幕位置的像素数，包含抗锯齿边缘。

| 实测 | [flint 原件](../../../output/amp-r6/fixtures/round5/evidence/flint/original.glx) | [sand 原件](../../../output/amp-r6/fixtures/round5/edits/sand/original.glx) |
|---|---|---|
| 可行区间与选值 | 0–19，24 → 19 | 0–20，24 → 20 |
| 上方提示与边线共用像素，点击前后相同 | 238 → 0 | 269 → 0 |
| 提示净空 | −4 → 1 px | −3 → 1 px |
| 点击后揭示净空 | 1 → 6 px | 0 → 4 px |
| 标题框宽高各加 10% 后，提示 / 揭示净空 | 1 / 6 px | 1 / 4 px |
| 可编辑副本与逐状态证据 | [改衬底](../../../output/amp-r6/clearance/flint/padded.glx) · [改框](../../../output/amp-r6/clearance/flint/resized.glx) · [读数](../../../output/amp-r6/clearance/flint/report.json) | [改衬底](../../../output/amp-r6/clearance/sand/padded.glx) · [改框](../../../output/amp-r6/clearance/sand/resized.glx) · [读数](../../../output/amp-r6/clearance/sand/report.json) |

净空沿指定方向量到边线的外沿，负数表示越过这条边界。两稿揭示文字从一开始就没有像素与边线重合。它们的 DOM Range 却都与边线相交。若直接按 Range 求上限，只能得到 17、18，分别少了 2 px。若允许字迹与边线紧贴，仅要求外侧无共用像素，几何上限可放宽到 20、21。后两组为推算值，实际渲染了表内选值。

**16 px 是标题框到揭示文字框的距离。** 原稿、调整稿、改框稿都实点了标题，均在点击后出现文字，实测框距均为 16 px。上方提示框距一直是 12 px，点击后仍存在。flint 原题名“夜间开放”照留，改错标题及提示退场属于另外的创作决定。sand 在衬底之后还有一层图案，沿原有跟随关系自动改变外框。前景图案、馆签、颜色、文字及交互均无另行修改。

## 求解与反例

1. 从已有 `frameLink` 找到独立矩形衬底和同一锚点四侧的文字。每一状态只计当时可见的字。逐行取 DOM Range，在行内用文字显隐截图的像素差测字迹，去除字影。另以原生描边及 CSS 边线变透明、宽度保持的渲染分离边线。两稿共用同一外框，sand 的 CSS 边框使画布实际起点右下移了 1 px，不能只用外框坐标。
2. 对每一侧，标题字迹必须留在边线内。下限为“向内的描边宽度 + 留空 − 标题字迹到标题框该边的距离”，最低为零。旁注必须留在各自指定的外侧。上限为“旁注字迹到标题框该边的距离 − 描边外扩量 − 留空”，同时限制边线在页面内。把点击前后的区间求交，取最接近原值的整数，改框再量。此处两次都是上方提示决定上限。求解函数不读取题名、题目坐标或特定间距。
3. [无解反例](../../../output/amp-r6/clearance/flint/counterexample-after.png)仅在另一个临时副本里把揭示框距改为 −11 px，让实际字迹向标题框内探入 1 px。点击前仍可解，点击后下限为 0、上限为 −3。此时文字画在衬底里面，虽然没有与边线共用像素，却违反“揭示在框外”的意图。求解返回空值，不挪文字、不换标题，也不阻止保留原图。作者若要把文字收进框里，需改用对应关系。

这次只处理正放、无缩放、整像素的实线矩形，测到的文字行彼此分离。按指定侧别让开整条边，对偏到角外的文字可能保守。刻意跨边的图案、任意曲线、阴影、动态变形、字迹互相遮挡或字体替换，都不能套用这次结论。两个样本共享一份构图，尚未验证跨题材泛化。截图差分供研究校准，未接入产品，也没有设成保存条件。

## 复现

[运行脚本](../../../scripts/research/creative-leverage-r6/clearance/run.cjs) 用 [基线编辑与发布适配](../../../scripts/research/creative-leverage-r6/clearance/render.cjs) 读取原件，通过原组件操作改跟随参数，保存并重新读取派生 GLX。用基线 HTML 导出器和各自冻结的播放器渲染。仅输出研究目录内的副本和证据，未在桌面编辑器交互验收。

```powershell
$env:NODE_PATH = 'D:/果铃工作台/node_modules'
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch/ai_scratch.py'
python -I $scratchTool run review node scripts/research/creative-leverage-r6/clearance/run.cjs
node scripts/research/creative-leverage-r6/clearance/compare.cjs
```
