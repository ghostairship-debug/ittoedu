# 曲线排布能替作者省多少绘制工作

**建议按需提供一个小函数，已有循环能复用时继续用原循环。** 两个局部算上画形、首次说明和引用，软件预供函数共需 5,130 字节，熟练作者自行抽取循环需 5,320 字节，差 190 字节（3.57%）。若作者还得抄函数正文，反而多写 212 字节。本实验能证明省掉了弧长采样和转角计算，无法证明创意提高或整件作品提速。

[打开离线示例](../../../scripts/research/creative-leverage-r6/curves/index.html)可切换三种排法，点「换一条线」或修改路径再按回车。两种局部共用[同一函数](../../../scripts/research/creative-leverage-r6/curves/along.js)，母形、轮廓、颜色、尺寸和构图由作者分别绘制。没有复用上轮美术。

## 实际改线

| 独立局部 | 原线 | 只改 d 属性后 | 刻意保留的例外 |
|---|---|---|---|
| 横向剧场脚灯，弧长每 44 单位一个，倍率 0.72 → 1.22 | [792.3，19 盏](../../../output/amp-r6/curves/stage-before.png) | [836.0，20 盏](../../../output/amp-r6/curves/stage-after.png) | 第 6 盏换成熄灭的母形，第 14 盏额外转 12° |
| 纵向浮游生物习作，弧长每 18 单位一个，倍率 1.15 → 0.27 | [558.1，31 个](../../../output/amp-r6/curves/drift-before.png) | [582.2，32 个](../../../output/amp-r6/curves/drift-after.png) | 第 5 个位置留空，第 12 个位置放大 1.4 倍，再转 −9° |

作者输入保留在示例的 SVG 定义和[两段调用](../../../scripts/research/creative-leverage-r6/curves/calls.js)中。以母形原点为锚，局部正 x 轴与切线对齐。软件从路径起点按步长取样，用前后各 0.5 个单位的点近似切线，按已走弧长占比插值缩放，最后生成原生 SVG `<use>`。尾端余量保留。两种手写法也只需改一次引导线，改线不构成原型的独有优势。

**急弯仍需作者取舍。** [改线后的附肢](../../../output/amp-r6/curves/drift-after.svg)在身体中段内弯处交叠。等距的是锚点，笔尖间距会受曲率和笔长影响。例外跟随起点数起的序号，改步长或反转路径后要复看。此函数面向连续开曲线，不自动处理闭合接缝、拐角、避碰或变形贴合。

## 计入引入和复用

[独立循环](../../../scripts/research/creative-leverage-r6/curves/loops.js)逐例直接绘制。[共用循环](../../../scripts/research/creative-leverage-r6/curves/shared.js)由作者先写一次计算，再以回调控制每一笔，作为更强的基线。均按 UTF-8 字节计，换行统一 LF，各代码块去首尾空白后相加。绘图包含整段初始 SVG，三组共用。排布包含函数声明、参数和局部例外。验证页面、切换控件、截图脚本和第二条路径不计入创作量。

| 输入 | 仅做脚灯 | 仅做附肢 | 按脚灯、附肢先后各做一次 |
|---|---:|---:|---:|
| 共用绘图 | 2,356 | 2,161 | 4,517 |
| 逐例写循环 | 494 | 544 | 1,038 |
| 作者自抽循环，正文 522，调用 126 / 155 | 648 | 677 | 803 |
| 已有 along，仅计调用 | 143 | 140 | 283 |
| 软件已提供，另计[简要说明](../../../scripts/research/creative-leverage-r6/curves/usage.txt) 298 和引用 32 | 473 | 470 | 613 |
| 作者自己带入 along 正文 732，免说明与引用 | 875 | 872 | 1,015 |

- 方法已装好、一次说明即可复用时，首例相对单写循环省 21 或 74 字节。第二例新增 140 字节，对已抽好循环的作者只省 15 字节。若两个任务要各自重新引入，合计 943 字节。
- 自带正文相对两次单写循环到第二例才省 23 字节，若再计说明则不回本。对已有共用循环的作者，两个调用合计 281 字节，比 along 的 283 还少。已有便捷循环、固定直排或只复制两三笔时，不值得专门教新入口。
- 调用每个局部一次。浏览器展开的笔触标记在脚灯两帧分别为 2,555 / 2,680 字节，附肢为 4,181 / 4,291 字节。把展开结果交给下游，传输仍随笔数增长。若将来在产品中试用，应让原有可编辑源码保留路径、母形和调用，由软件计算派生图元。旧版 [HTML 内容处理](../../../output/amp-r6/base/src/core/tools/ToolTargets.ts#L516)已有源码归属，此处尚未接入。

## Chrome 复测范围

[测量记录](../../../output/amp-r6/curves/report.json)和[复测脚本](../../../scripts/research/creative-leverage-r6/curves/run.cjs)记录本机 Chrome 159.0.8154.58，关闭 GPU。在页面实际切换排法、点击改线，四帧共 102 个笔触。两种手写法逐笔与原型比对，图形引用和浏览器计算的变换矩阵全部一致。

脚灯四组截图比较均无像素差异。附肢原线与[单独循环](../../../output/amp-r6/curves/drift-before-loop.png)相差 205 像素，改线与[共用循环](../../../output/amp-r6/curves/drift-after-shared.png)相差 194 像素，其余两组一致。差异集中在固定头部，前次采样两处差异都落在共用循环，未确定原因。未据此声称截图逐像素相同。

在工作树根目录运行以下命令可重建输出，需本机 Chrome 和可解析的 playwright、pngjs。

```powershell
$env:NODE_PATH = 'D:/果铃工作台/node_modules'
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch/ai_scratch.py'
python -I $scratchTool run browser node scripts/research/creative-leverage-r6/curves/run.cjs
```

页面中的临时输入刷新后重置。[独立 SVG](../../../output/amp-r6/curves/stage-after.svg)保留路径与可编辑矢量实例，重新排布依赖示例源码。未改产品，未试 GLX 保存重开、宿主工具调用、导出播放或模型独立创作，未测 Token、耗时及费用。
