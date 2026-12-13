# 一条轮廓怎样改变文字的位置

**作者先决定字和形谁包住谁、要跨过哪条边、何时让字出现。** 软件可以从一条手绘闭合路径和可改文字算出落点，让同一份原文在三种构思里试读。值得保留的是这一步相对定位和画面反馈。哪种关系符合题意，仍由作者决定。

[打开离线研究样件](../../../output/amp-r6/structure/index.html)　·　[浏览器读数](../../../output/amp-r6/structure/observations.json)　·　[源码](../../../scripts/research/creative-leverage-r6/structure/index.html)

## 从作者用笔的位置入手

第四轮 [quartz 初始画面](../../../output/amp-r6/fixtures/round4/evidence/quartz/page.png) 的大轮廓占满页宽，标题下的深色从内部过渡到翅面。[作者代码](../../../output/amp-r6/fixtures/round4/evidence/quartz/source/final.cjs) 第 191–196、236–237 行把周围的纹理压低。第五轮 [oak 点击后](../../../output/amp-r6/fixtures/round5/evidence/oak/after.png) 的内缘还随字块收窄，揭示内容落在下方暗区。[作者代码](../../../output/amp-r6/fixtures/round5/evidence/oak/source/final.cjs) 第 184–189、209–227、269–272 行分别处理外轮廓、内缘、标题衬底和替换文字。

两位作者都为字预留了细节稀疏的区域。可以把这个做法反过来试。先手绘一个没有题材指向的弯曲形体，试读作者想放进去的一行字，再决定是否需要画内缘。样件只借鉴空间关系，形体、套色线和文字均为本次新作。

## 同一条路径和“纸上回旋”

| 作者意图 | 浏览器实际结果 |
| --- | --- |
| [围合](../../../output/amp-r6/structure/inside.png)　单行，四周留 32 | 字块连留边需要 669 × 227。中间偏左的一段有连续宽度 704，细线在文字周围减弱，右尖保留密集的纹理。 |
| [穿行](../../../output/amp-r6/structure/cross.png)　形体旋转并偏到右边，字块沿中线向左伸出 44% | 中线与左缘在横坐标 335 处相交。形体切过“上”的横画，同一笔的两部分用两种颜色读出来。 |
| [揭晓前](../../../output/amp-r6/structure/negative.png) → [按下后](../../../output/amp-r6/structure/revealed.png)　让形体变成纸色，文字分两行靠内缘 | 先依照完整文字测出 370 × 384 的空间，退让纹理后隐藏文字。浏览器实际按下“揭晓文字”后，原文出现在这块留白中。 |

切换试稿只改变一组可继续改动的关系参数。试着在“穿行”里拖动“伸出形外”，可让边缘从笔画挪到字缝。勾选“素形”可去掉线纹，单独观察字形与边缘。试稿同时改动了角度、位置、字号等参数，适合比较构思，无法据此归因某一参数的审美收益。

**失败例只改字号。** 围合稿从 142 调到 211，文字连留边需要 963 × 305。此高度下的最宽连续区域只有 811，还缺 152 个画布单位。[橙色虚框和青色实框](../../../output/amp-r6/structure/too-wide.png) 分别标出需求和可用范围。这代表“完整围合并留足边距”无法满足，文字仍能读。作者可以选择断行、改形或索性让笔画越界。样件保留原字号和原文。

## 软件具体承担什么

- 浏览器用 SVG 的 `getBBox()` 测量排好行的文字盒，在 1120 × 680 的画布上以同一条路径和变换取得覆盖范围。围合时沿整段字高和上下留边逐行取交集，在满足宽度的连续区段中选最接近目标高度的一段。无法容纳时保留最宽区段，列出差额。
- 穿行时只取字块水平中线和轮廓的交点。作者给出伸出比例，软件反算起笔位置，形内外引用同一个 SVG 文字组，按轮廓裁出两色。“44%”描述字块宽度比例，无法代表每个笔画的面积比例。
- 套色线由手绘轮廓反复缩放、转动生成，文字周围的径向蒙版跟随实测文字盒。改成[五边形和“风起时”](../../../output/amp-r6/structure/changed.png) 后，字块连留边变为 519 × 227，连续宽度为 668。[去掉线纹](../../../output/amp-r6/structure/simple.png) 仍保持同一落点。

**验证边界**　这里验证了浏览器内的重算和点击显现。采样以一个画布单位为步长，文字盒含字体留白。极细的凹凸、未安装相同字体时的换字表现仍需看实图。样件未接入果铃，刷新恢复初始值，没有验证 GLX 保存、导出或独立创作得分。

## 本机复现

在隔离工作树根目录运行[实绘脚本](../../../scripts/research/creative-leverage-r6/structure/capture.cjs)。脚本复制单页到成果目录，使用本机 Chrome 点击、改字、换路径并截取 SVG 画面。

```powershell
$env:NODE_PATH = 'D:/果铃工作台/node_modules'
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
python -I $scratchTool run browser node scripts/research/creative-leverage-r6/structure/capture.cjs
```