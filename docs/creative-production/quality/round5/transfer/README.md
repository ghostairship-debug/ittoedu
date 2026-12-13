# 从岩层剖面到《回声》

> 第五轮实验归档。2026-12-14 已撤回本页演示的材质写入与复用改动。表中参数和操作记录仅供复盘当时的实验版本。见[本轮归档说明](../README.md)。

本项验证一次跨工程的原生材质复用，不参加创作评分。两份单页的文字、背景、结构和版式由各自的独立样稿给定。它们只共用原生对象的构造函数，图案由第一份工程单独创作。没有调用模型或生图服务。

| 事项 | [褶皱](strata.glx) | [回声](echo.glx) |
|---|---|---|
| 尺寸及对象 | 1440 × 810，原生矩形剖面 | 840 × 1180，原生标题文字 |
| 实际画面 | [横幅截图](strata/page.png) · [离线 HTML](strata/standAlone.html) | [竖幅截图](echo/page.png) · [离线 HTML](echo/standAlone.html) |
| 唯一网关编辑 | `object.compose` 提交渐变和 960 × 100 的透明 SVG 纹理 | `object.update` 的 `properties` 只含 `appearanceFrom: {target, fields: ['paint']}` |
| 此次请求 input 的 JSON 字节数 | 2,835 | 124 |
| 此次网关调用 / 宿主保存 | 71.17 ms / 713.37 ms | 34.03 ms / 677.22 ms |
| 保存版本 / 当前版本 | 1 / 1，dirty 为 false | 1 / 1，dirty 为 false |
| GLX 文件大小 | 9,240 字节 | 4,970 字节 |

原图在 A、B 之间沿一条连续薄层读出弯曲方向。新图将纹理裁进可编辑的“回声”两字，图下橙色和青色的弧线分别指向墙面和耳朵。箭头、声波示意图和文字都来自新图自身。原材质中的 960 × 100 平铺尺寸保持原值，换到小字号时可见的花纹会减少。

## 证据与代价

[网关与保存记录](receipt.json) 中的请求来自 DocumentHostService.tools.execute。第一次经 saveWithFact 落盘，第二次在全新的 DocumentHostService 中从磁盘打开来源，给来源的整对象签发只读句柄，来源文档无可写目标。目标工程是独立新建的，所有内容对象仍为内置类型。目标与来源背景材质内容相同，接收端自动改用文字裁剪和透明字色，源工程修订未增加。

本次省去的是重新输入材质。两次样稿初始化、重新组织画面、打开来源、签发句柄、保存和导出都未计入网关调用耗时。两种操作各测一次，不能从数值推断创作提速、模型用量或其他题材成功率。两份工程各自保存了内联材质，该背景样式在每份中占 3,990 个未压缩 UTF-8 字节。每份都可单独离线播放。

GLX 使用 CourseV10Driver 从落盘文件重新读取。首次严格比较将读取端的无原型对象和普通对象判为不同。用项目的 equalComponentValue 比较字段后，标题文字、字号、外框和其余对象没有变化。此次只重读了文件，基准由同一确定性样稿重建并对齐随机根页 ID，未重放编辑和保存。

[褶皱播放记录](strata/report.json) 和 [回声播放记录](echo/report.json) 均来自产品编译播放器和正式 HTML 构建器，按设计尺寸断网打开，无播放错误、外网请求或文字溢出。两份报告各提示两处浏览器 Range 文字框交集。用原 HTML 在隔离浏览器中逐个隐藏相关对象，测量画面上实际变化的像素边界。[褶皱字形](strata/range-check.json) 相隔 26、24 行像素，[回声字形](echo/range-check.json) 相隔 84、87 行，四处均未发现可见字形重叠。随后从实际字体度量墨迹边界，[横版复核](../probe/ink-strata.json)和[竖版复核](../probe/ink-echo.json)均已消除误报，保留初次报告便于复查。未测试点击、桌面交互、PPTX 或其他视口。

## 脚本

从仓库根目录运行，临时文件用本机 AI-Scratch 分配。原始创建脚本 [transfer.cjs](transfer.cjs) 仅用于空白输出目录，宿主不会覆盖已有工程。复查现有结果时只需读回和对应的像素测量。[run.ts](run.ts) 由本轮共享的播放器验证脚本改成单页静态观察。

```powershell
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
python -I $scratchTool run review node --import tsx output/q17/transfer/transfer.cjs --read-back
python -I $scratchTool run review node --import tsx output/q17/transfer/run.ts strata --check-ranges
python -I $scratchTool run review node --import tsx output/q17/transfer/run.ts echo --check-ranges
```

不带 `--check-ranges` 的播放器脚本会从 GLX 编译独立 HTML 并重新生成当前截图及报告。
