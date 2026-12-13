# 直接改首稿，能少传多少内容

**果铃现有工具能原位改样式。要更改相对位置，两件样本都可以只换一层，但换层会产生新 ID。** Bay 完整复现了作者终稿点击前后的画面。Flint 只复现提示这一项，直接改框的版本丢了跟随关系。建议先让精修从已保存的首稿继续，保留局部修改和改后看稿的机会。当前证据无法判断新作者会省多少时间或提高多少分。

## 实际提交给软件的内容

每行独立从作者的 `source/first.glx` 副本开工。[研究脚本](../../../scripts/research/creative-leverage-r6/delta/recipes.cjs)先按名称定位对象，取得目标句柄，再调用已有的 DocumentToolGateway。每行只有一次写入请求，详情中保留工具原始输入、回执和目标 ID。

| 原稿与意图 | 写入方式 | 句柄数 | input 字节 | 保存冷开与再编辑 |
| --- | --- | ---: | ---: | --- |
| Flint 提示上移、变小 | [object.update](../../../output/amp-r6/delta/flint-frame-request.json) | 1 | 110 | [保留提示 ID，失去跟随](../../../output/amp-r6/delta/flint-frame.json) |
| Flint 同一修改，保持相对位置 | [batch 三步](../../../output/amp-r6/delta/flint-linked-request.json) | 3 | 528 | [仅提示换 ID，另外七个节点原样保留](../../../output/amp-r6/delta/flint-linked.json) |
| Bay 仅将标题缩进 16 px | [object.update](../../../output/amp-r6/delta/bay-style-request.json) | 1 | 81 | [仅标题样式变化](../../../output/amp-r6/delta/bay-style.json) |
| Bay 缩进并改衬底图案与外扩 | [batch 两步](../../../output/amp-r6/delta/bay-linked-request.json) | 2 | 2,622 | [仅衬底换 ID，标题保留 ID，另五个节点原样保留](../../../output/amp-r6/delta/bay-linked.json) |

四次提交均得到 applied，撤销深度各增加一。宿主保存后由独立 DocumentHostService 冷开，读回模型与保存时一致。对照首稿检查了非目标节点的身份与内容、图层顺序、页面其他字段、工程设置和资源。目标字段与作者终稿按结构比较，排除重建时产生的对象 ID。两份批改稿的目标均相符。未实测撤销操作。

### Bay 的完整修改

[首稿](../../../output/amp-r6/fixtures/round5/evidence/bay/source/first.glx)保留了整页蛾翼、标题纹理和点击规则。删除旧衬底后，向标题提交一次 object.compose，加入外扩从 70 改到 110 px 的衬底，同时修改标题缩进。新图案直接采用作者[旧回执](../../../output/amp-r6/fixtures/round5/evidence/bay/source/calls.jsonl)中已展开的 2,154 字节 SVG，全部计入请求。未重新绘制，也没有将 35,040 字符的整页图案再次送入网关。

[局部改后 GLX](../../../output/amp-r6/delta/bay-linked.glx) · [离线播放](../../../output/amp-r6/delta/play/bay/play.html) · [点击前](../../../output/amp-r6/delta/play/bay/before.png) · [点击后](../../../output/amp-r6/delta/play/bay/after.png) · [实点记录](../../../output/amp-r6/delta/play/bay/report.json)

离线 Chromium 159 在 (640,315) 实点原生标题“灯熄以后”，提示退场，任务出现。同一浏览器版本、软件渲染、1280×720 视口下，点击前后两张图分别与[作者终稿](../../../output/amp-r6/fixtures/round5/evidence/bay/original.glx)的对应截图相差 [0 个像素](../../../output/amp-r6/delta/frames.json)。冷开后另做一次未保存的改框，把标题向下移 32 px，宽高各加 32 px，实读衬底从 920×390 增到 952×422，四边仍各外扩 110 px，任务间距仍为 16 px。

### Flint 的反例

[首稿](../../../output/amp-r6/fixtures/round5/evidence/flint/source/first.glx)提示在标题下方 18 px，与任务相撞。两种写法都能把提示移至 y=194、高 24、字号 13。直接写绝对框会解除原跟随，见[原回执 frameLink 变成不存在](../../../output/amp-r6/delta/flint-frame-request.json)。同样挪动并放大标题后，[这份副本](../../../output/amp-r6/delta/flint-frame.glx)的提示仍停在 y=194，距标题 44 px。

保留关系的办法是删旧提示、按标题上方 12 px 新建提示、还原前景层序。冷开再挪标题后，提示移至 y=226，实测仍隔 12 px，任务仍隔 16 px。两次局部换层的对象均未被点击规则引用，无法据此保证替换其他已被引用的对象也能保留其外部关系。

[局部改后 GLX](../../../output/amp-r6/delta/flint-linked.glx) · [离线播放](../../../output/amp-r6/delta/play/flint/play.html) · [点击前](../../../output/amp-r6/delta/play/flint/before.png) · [点击后](../../../output/amp-r6/delta/play/flint/after.png) · [实点记录](../../../output/amp-r6/delta/play/flint/report.json)

实点后任务出现，提示保留。作者旧标题“夜间开放”和细线穿过提示的问题都还在。原作者终稿还改了背景 SVG 和衬底圆角，本次保留初稿这两项。旧截图记录未声明软件渲染，本次开启软件渲染，整图有差异。只能确认提示对象的效果与跟随，不能把 528 字节当作整份终稿的重制开销。

## 三种成本要分开读

- **作者脚本。** [第五轮实验壳](../../../output/amp-r6/fixtures/round5/methods/lab.cjs)每次加载种子，作者在首稿脚本上改出完整终稿脚本。Flint 从 2,723 到 2,600 字节，文本差异为增加 3 行、删除 3 行。Bay 从 13,432 到 13,613 字节，增加 8 行、删除 7 行。完整文件大小与实际新写的文字量不同，循环展开的 SVG 也会放大工具输入。
- **软件请求。** 按 `Buffer.byteLength(JSON.stringify(input))` 计算 UTF-8 字节，包含句柄与批内操作。旧日志只取成功终稿的写入，[Flint](../../../output/amp-r6/fixtures/round5/evidence/flint/source/calls.jsonl)两次共 2,730 字节，[Bay](../../../output/amp-r6/fixtures/round5/evidence/bay/source/calls.jsonl)三次共 43,905 字节。旧实验从种子重放，当前实验从已有首稿继续。数字仅覆盖写入输入，未计目标查找、工具描述、响应、存盘、渲染或核验。当前隔离基线的 [object.compose](../../../output/amp-r6/base/src/core/tools/ComponentComposeTool.ts) 没有第五轮的 canvas、paint 等字段，能打开已有画层。这是历史请求和当前续改的对照。
- **用户实际成本。** 这里已知修改目标，并能从旧日志直接取得衬底，没有新作者选择方案、绘制或排错。[第五轮全程用量](../../../output/amp-r6/fixtures/round5/meter/usage.csv)只适用于原实验。当前不能据请求缩小推算模型 Token、费用、端到端耗时或作品得分。

## 复核

[编辑与读回](../../../scripts/research/creative-leverage-r6/delta/edit.cjs)使用宿主打开首稿副本、经正式网关编辑、调用 saveToPath，再交给新宿主。点击验证由[播放器脚本](../../../scripts/research/creative-leverage-r6/delta/render.cjs)重新读 GLX、编译并断网运行，[画面对照](../../../scripts/research/creative-leverage-r6/delta/compare.cjs)按解码后的 RGBA 比较。首次导出 Flint 时实验脚本缺少 TypeScript 动态导入支持，[错误已保留](../../../output/amp-r6/delta/play/flint/failed.jsonl)，注册加载器后复测成功。未运行整窗编辑器或 PPTX。未修改产品。

以下命令在隔离工作树根目录运行，会重建本实验的同名副本和报告。需要保留 `output/amp-r6/base` 与 `fixtures/round5`。

```powershell
$env:NODE_PATH = 'D:/果铃工作台/node_modules'
$env:TSX_TSCONFIG_PATH = 'output/amp-r6/base/tsconfig.json'
$scratchTool = Join-Path $env:LOCALAPPDATA 'AI-Scratch/ai_scratch.py'
foreach ($step in 'edit','render','compare') {
  python -I $scratchTool run review node --require "$env:NODE_PATH/tsx/dist/cjs/index.cjs" "scripts/research/creative-leverage-r6/delta/$step.cjs"
  if ($LASTEXITCODE -ne 0) { break }
}
```
