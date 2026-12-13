# AG · 保存了第三题，课堂上仍点不到

[交接稿 r8](original.glx) · [首存 r1 和呈现稿](first/README.md) · [局改复本 r10](edited.glx) · [操作回执](record.json)

**三页都能用方向键到达。前两页可以改答，第三页无法完成。** 学生要看着织带末三格，按从右往左的顺序读出星、叶、月。投影时上半幅只排格号，纹样从下方另起一块，完整露出的只有第 1 至 11 格。鼠标向下滚动 720 像素后，[仍没有看到末格或选项](3-wheel.jpg)。

| [首存 r1](first/3-entry.jpg) | [交接 r8](3-entry.jpg) |
| --- | --- |
| [![首存只看见第一排纹样](first/3-entry.jpg)](first/3-entry.jpg) | [![调整后答题区仍未进入画布](3-entry.jpg)](3-entry.jpg) |

### 为什么保存了修订却仍看不到题目

对照两份工程的 `project.json`，118 个对象中只有第三题的数据和第三页外层编组的样式、框位发生变化。外层高度从约 1382 改为 720，样式里写有 `transform: scale(0.25)`。该组的正式框位矩阵仍是 `[1,0,0,1,51.2,21.59375]`，内组高 1381.83，题区从内组的 936.12 开始。播放器按[正式框位矩阵](../../../../../../src/shared/componentPresentation.ts#L105)安排这类对象。离线画面没有随外层样式缩小。第三页的题干和解答改写已经存入文件，学生仍然无法操作它们。

### 真实操作

1. [第一题](1-entry.jpg)先点 C“叶、月、叶”，[提示](1-wrong.jpg)比较第 1 和 4 格。再点 D 选完整五格，[反馈](1-right.jpg)排除四种较短长度。单选组件内发生滚动，答对后看不到选项。图上用彩色汉字表示纹样，十五格在第十一格后折行。
2. 按右键进入第二题，先选 A 叶，再选 B 月。[解释](2-right.jpg)给出 47 除以 5 余 2，指出第 46 格为叶、第 47 格为月。继续按右键到第三页。首页和第二页的作品翻页按钮均未出现在画布内。
3. 第三题没有点到任何选项。向左两次能逐页返回，第二页仍选 B，[第一页仍选 D](1-return.jpg)。

隔离副本用 `course.productivity` 将第一个网页格的正文“叶”改为“叶子”，用 `project.apply` 修改第一道原生单选的题干。只有这两个对象变化，框位、页序和资源表未变。r10 冷开后两处读回一致，[离线画面](edited.jpg)可见，选择五格仍能触发正解。此处只测试一个格子的文字，未批量替换全课纹样。

从仓库根复跑，使用实际 RUN 目录替换 `<run>`。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/AG/original.glx" '叶' '叶子' output/q14/app 45671 '哪一组是能反复织出整条纹样的最短一组？' '从头看，最短能重复织的一组是什么？'
node "$base/weave.mjs" '<run>/workspace/original.html' keys-final
node "$base/weave.mjs" '<run>/workspace/cold.html' edit
```
