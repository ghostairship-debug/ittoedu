# CG · 泥滩上的交点

[交接稿 r2](original.glx) · [呈现稿](presentation.md) · [装配警告节选](diagnostic.json) · [局改复本 r3](edited.glx) · [操作回执](record.json)

**前两页提前给出结论。第三页留了答题区，却没有题目按钮。** 最关键的一步是让孩子分别试“车最后”“竹耙最后”和“还定不下来”。这三种意见都无法点选。

| 第 1 页刚打开 | 第 3 页刚打开 |
| --- | --- |
| [![图中写稍后看，页底已写出答案](1-entry.jpg)](1-entry.jpg) | [![右侧题目下方空白，找不到三种意见](3-entry.jpg)](3-entry.jpg) |

### 上课时发生了什么

1. 首屏注明新印盖旧印，棕色耙纹和绿色蜗牛线容易辨认。但图中央写“稍后看”，底部已经说竹耙更晚。点 [B 蜗牛](1-wrong.jpg)再点 [A 竹耙](1-right.jpg)，反馈从提醒观察变成肯定判断。遮住交点的标记始终还在。
2. 点“看交点证据”直接翻到[车轮印那一页](1-evidence.jpg)。还没选，底部已经说车更晚，还提前交代了车和竹耙无法排序。再点 B 蜗牛，改选 [A 玩具车](2-right.jpg)。第二个“看交点证据”按钮只有上半截在屏内，点可见部分后进入第三页。两个按钮都绑定到 `step.next`。
3. 第三页画着两处交点，右侧选项区是空白。[鼠标在此向下滚动](3-wheel.jpg)后仍无选项。按左方向键[回到第二页](back.jpg)，上一次正确反馈还在。作品里的“上一页”位于画布下方。

### 为什么缺了最后一题

[呈现稿第 394–410 行](presentation.md#L394)为每个选项分别写了 `feedback`。本次构建的[原生单选输入](../../../../../../src/core/course/interactionComponentFactory.ts#L10)把反馈放在题目层，单个选项只收文字和正误标记。首轮 `project.apply` 在路径 `[0,7,3,5]` 给出 [`html-professional-declaration-retained`](diagnostic.json) 警告，三个选项的 `feedback` 都未获识别。[装配逻辑](../../../../../../src/main/workbench/contentApply/application/typedProfessionalHtml.ts#L52)保留原 HTML 和 JSON。诊断节选只列与单选对应的分支。

交接稿仍只有两个原生单选。第三题存成一个网页对象，内含 `guoling-native` 和数据脚本，三条反馈原文还在，没有生成可用的控件。课堂所需的“车印和耙纹的直接交点，或可靠的先后时间记录”也就无法通过选择呈现。离线浏览器没有报错。

验收时把第一页的原生标题改为“蜗牛和竹耙，谁来得晚？”。文件由 r2 保存至副本 r3，仅标题对象改变，重开、导出后[新文字可见](edited.jpg)，点 B 也仍有反馈。

从仓库根复跑，使用实际 RUN 目录替换 `<run>`。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/CG/original.glx" '竹耙和蜗牛：谁晚来？' '蜗牛和竹耙，谁来得晚？' output/q14/improved 45673
node "$base/mud.mjs" '<run>/workspace/original.html'
node "$base/mud.mjs" '<run>/workspace/cold.html' edit
```
