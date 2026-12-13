# 只让点击提示退场

第四轮 cobalt 原作与副本在点击前的 1280 × 720 画面完全相同。实点标题后，只有箭头和“点击标题，揭晓观察任务”两处不同。原任务的内容、呈现位置和字效都保留。此对照可用于评估提示残留对同一作品的影响。它没有测量独立创作能力，也不能单独解释两幅不同作品的分差。

[点击前](page.png) · [点击后](after.png) · [离线演示](standAlone.html) · [可编辑副本](variant.glx) · [实点记录](report.json) · [差异记录](comparison.json)

## 同一画面上的差异

对照第四轮归档的 `docs/creative-production/quality/round4/evidence/cobalt/` 原图和原始 GLX。两次浏览器版本均为 159.0.8154.58。下表对比两版在同一操作状态下的截图，像素坐标从左上角 0 开始，含两端。

| 比较 | 变化像素 | 位置 |
|---|---:|---|
| 点击前，整页 | 0 | — |
| 点击后，提示箭头 | 502 | x 458–499，y 488–526 |
| 点击后，提示文字 | 2,944 | x 508–770，y 506–527 |
| 点击后，上述两处以外 | 0 | 包括标题、背景其他部分和观察任务 |

副本从 GLX 冷读导出独立 HTML，在断网浏览器里点击 (640,315)，浏览器记录可信事件命中原生标题。原任务“先关掉手电，再看白布上停了几只蛾。”在 (290,416) 出现，外框 700 × 56，距标题框底部 16 像素。无外部请求、浏览器错误和警告。只核验此尺寸的一次真实点击，未重做其他尺寸或 Office 验收。

## 修改范围

直接在第四轮 `output/q16/runs/cobalt/final.glx` 的内存副本上用文档工具执行三次修改。原画由同目录的 `final.cjs` 生成，本次未重新绘制。

1. `course.logic` 增加默认值为假的布尔状态 `mothPromptDismissed`。
2. `object.update` 让原背景组件订阅此状态。状态为真时隐藏其原 SVG 中的箭头组。箭头原本在颗粒滤镜下，保留原位置、图层与绘制顺序。
3. `interaction.update` 为原生标题追加一条点击规则，同步执行提示文字的 `node.exit` 和 `course-state.set`。原任务的 `node.enter` 规则完整保留。

冷读比较的项目变更限于修订号、状态声明、背景组件的实现及互动规则数据。原提示文字对象、标题、衬底、观察任务和其他组件数据均未变。第一次执行误将内部的 `moduleBindings` 字段传给更新工具，网关拒绝了该项。修正为公开的源码字段后，从原文件重新执行。

## 复查

[副本生成](run.cjs) · [离线渲染](render.ts) · [像素和对象比较](compare.cjs)。渲染脚本由第四轮脚本去掉 PPTX 导出与播放器中间文件写入。复跑会更新此目录的结果，在仓库根目录运行。

```powershell
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
python -I $scratchTool run review node --import tsx output/q17/ablation/run.cjs
python -I $scratchTool run review node --import tsx output/q17/ablation/compare.cjs
```
