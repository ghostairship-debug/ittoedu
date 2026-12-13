# 保留 Loam 的画面，只借 Sand 的位置关系

**可以在原对象上恢复 16 px 跟随，无需丢掉作者选择的构图。** 从 [Loam 首次有效稿](../../../output/amp-r6/fixtures/round5/edits/loam/original.glx)另存，保留原生文字、蛾翼图案、颜色、阴影、所有对象 ID、层序和互动。第一次只恢复跟随，发现任务卡与衬底相叠。第二份副本再收窄原生矩形衬底，消除了提示穿线和两框重叠。

[收窄衬底的 GLX](../../../output/amp-r6/retain/clear.glx) · [离线点击标题](../../../output/amp-r6/retain/clear.html) · [点击前](../../../output/amp-r6/retain/clear-before.png) · [点击后](../../../output/amp-r6/retain/clear-after.png) · [改框后](../../../output/amp-r6/retain/clear-resized-after.png)

## 为什么只借一条关系

[Sand](../../../output/amp-r6/fixtures/round5/edits/sand/original.glx)和 Loam 的[委托](../../../output/amp-r6/fixtures/round5/edits/loam/source/brief.md)相同。两份稿都由一个原生文字对象触发另一个文字对象入场。脚本分别读取各自的点击规则，识别触发者和被揭示对象，取 Sand 已存的下方关系和间距，用 Loam 自己的触发者作为锚点。未写死实例编号、坐标或标题文案。

Sand 的标题和任务框同宽，默认左对齐就能居中。Loam 的任务框宽 590，标题宽 700，直接套用默认左对齐会让任务卡左移 55 px。脚本依据 Loam 两框原来共用的水平中心显式保留居中。任务框仍为 590×52，原生文字内容和装饰均沿用本稿。

## 两步实测

表内均为 1280×720 下的浏览器外框间距，单位为 px。负数表示框相叠。提示和任务与衬底的框距不能当作笔画之间的留白。

| 保存稿与实图 | 标题下沿到任务上沿 | 两框中心水平偏差 | 提示框到衬底 | 衬底到任务卡 | 证据 |
| --- | ---: | ---: | ---: | ---: | --- |
| [原 Loam](../../../output/amp-r6/retain/original-after.png) | 54 | 0 | −12 | 30 | [实点](../../../output/amp-r6/retain/original-play.json) |
| [只恢复跟随](../../../output/amp-r6/retain/linked-after.png) | 16 | 0 | −12 | −8 | [写入与冷开](../../../output/amp-r6/retain/linked.json) · [实点](../../../output/amp-r6/retain/linked-play.json) |
| [只恢复跟随后改框](../../../output/amp-r6/retain/linked-resized-after.png) | 16 | 0 | −12 | −8 | [写入与冷开](../../../output/amp-r6/retain/linked-resized.json) · [实点](../../../output/amp-r6/retain/linked-resized-play.json) |
| [另收窄衬底](../../../output/amp-r6/retain/clear-after.png) | 16 | 0 | 1 | 5 | [写入与冷开](../../../output/amp-r6/retain/clear.json) · [实点](../../../output/amp-r6/retain/clear-play.json) |
| [收窄后改框](../../../output/amp-r6/retain/clear-resized-after.png) | 16 | 0 | 1 | 5 | [写入与冷开](../../../output/amp-r6/retain/clear-resized.json) · [实点](../../../output/amp-r6/retain/clear-resized-play.json) |

1. [只恢复跟随的副本](../../../output/amp-r6/retain/linked.glx)只改变任务的跟随关系及软件推导出的外框。[原图](../../../output/amp-r6/retain/original-before.png)和[恢复后的首屏](../../../output/amp-r6/retain/linked-before.png)在同一播放器下相差 0 个像素。点击后，任务卡进入衬底 8 px。上沿仍从提示文字中穿过。
2. [第二份副本](../../../output/amp-r6/retain/clear.glx)基于第一份，仅改原生衬底的外扩。取现有上下两侧框距 12、16 的较小值，预留一道原描边的宽度 1，外扩从 24 收至 11 px。这是按本稿矩形与两张文字框分离的意图选择的参数。实图中提示已避开边线，任务卡与衬底分开。卡内原文字位置仍偏下，未改排版。

两份稿各自[放大标题](../../../output/amp-r6/retain/linked-resized.glx)至 732×202 并另存。[收窄后改框的 GLX](../../../output/amp-r6/retain/clear-resized.glx)中，原生衬底从 722×192 跟随至 754×224，任务卡右移 16、下移 32，尺寸保持不变。五份播放记录均在断网环境中实点原生标题，确实出现“先关掉手电，再看白布上停了几只蛾。”，点击提示保留。

## 软件边界

本实验使用**内部文档事务**。当前基线 [object.update](../../../output/amp-r6/base/src/core/tools/toolSchemas.ts) 能写绝对外框，[object.compose](../../../output/amp-r6/base/src/core/tools/ComponentComposeTool.ts) 能为新对象建立跟随。未找到通过这两个公开工具原位改已有对象跟随关系的参数。[实验脚本](../../../scripts/research/creative-leverage-r6/retain/apply.cjs)使用 [captureComponentOperation](../../../output/amp-r6/base/src/core/drivers/courseV10Operations.ts) 规划单项 instance.patch，原 [frameLink](../../../output/amp-r6/base/src/shared/contracts/component-platform/frameLink.ts) 逻辑推导外框，DocumentHostService.internalAPI.dispatch 接受事务。没有直接改写项目 JSON。

每步均从副本正式保存，再由新宿主打开，实测模型完整保留。每次修改增加一个撤销记录，未实际操作撤销。[角色定位](../../../scripts/research/creative-leverage-r6/retain/roles.cjs)只处理本例可唯一识别的文字点击揭示对。[播放脚本](../../../scripts/research/creative-leverage-r6/retain/play.cjs)复用[导出适配器](../../../scripts/research/creative-leverage-r6/clearance/render.cjs)和 Loam 存档播放器，重新从每份 GLX 构建播放数据，使用 Chrome 159 软件渲染。未接入 AI 工具、编辑界面或 PPTX，未重新盲评，也未测新作者的效率。两稿同源，本次证明局部恢复可行。

## 在隔离工作树复核

在根目录运行以下命令，保留 `output/amp-r6/base`、`output/amp-r6/fixtures/round5` 及上述脚本。重跑会重建 `output/amp-r6/retain` 下的同名实验副本。

```powershell
$env:NODE_PATH = 'D:/果铃工作台/node_modules'
$env:TSX_TSCONFIG_PATH = 'output/amp-r6/base/tsconfig.json'
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch/ai_scratch.py'
$folder = 'scripts/research/creative-leverage-r6/retain'
python -I $scratchTool run review node --require "$env:NODE_PATH/tsx/dist/cjs/index.cjs" "$folder/apply.cjs"
python -I $scratchTool run review node --require "$env:NODE_PATH/tsx/dist/cjs/index.cjs" "$folder/apply.cjs" clear
python -I $scratchTool run review node --require "$env:NODE_PATH/tsx/dist/cjs/index.cjs" "$folder/play.cjs" original linked linked-resized clear clear-resized
```
