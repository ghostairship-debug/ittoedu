# AG · 首存稿第三页无法作答

[首存稿 r1](original.glx) · [呈现脚本](presentation.md) · [首存稿的改字副本](edited.glx) · [操作回执](record.json)

**方向键能往返，第三题不能在画布中作答。** [第三页](3-entry.jpg)完整露出了编号，下面的纹样只露出前 11 格，题目要求的末三格和选项都没有出现。[在画布中向下滚 720 像素](3-wheel.jpg)后仍看不到它们。用左右方向键可从第 1 页到第 3 页再逐页退回。首页画布内没有找到可以按下的“下一页”按钮。

[![第三页只有格号完整可见](3-entry.jpg)](3-entry.jpg)

[呈现稿](presentation.md#L125)把编号和纹样放成两组，格子最小宽高均为 1.8em，允许换行。24 个编号和 24 个纹样各占三行。保存后的第三页内容组高约 1382，答题区相对父级的顶部约在 936，讲演画布只有 720 高。首屏也有类似问题，翻页栏相对父级的顶部约在 902。

| 先选错 | 再改对 |
| --- | --- |
| [第一题选 B，误把两格当成一组](1-wrong.jpg) | [选 D 得到五格的解释](1-right.jpg) |
| [第二题选 A，提示除以 5 看余数](2-wrong.jpg) | [选 B，指出第 47 格是月](2-right.jpg) |

[第一题初始](1-entry.jpg)没有预先判分。答题区高度 205，首题答对后内容高 378，组件自动下滚 134，选项离开可见区。反馈框下缘在 817，超过视口 7 像素，最后一行贴底。第二题两次反馈都在框内。第三题没有用脚本绕过画布点击。

在另一份隔离副本上，把第一格网页正文“叶”改成“叶子”，把选择题的 `data.prompt` 改成“从头看，最短能重复织的一组是什么？”。只改这两个对象，框位、资源表和页序不变。正式保存至副本 r3，另起工作台进程冷开并导出。[改后首屏](edited.jpg)两处均可见，选择五格仍有正确反馈。

复跑时在仓库根目录执行。用实际输出目录替换 `<run>`。`keys` 会在第三页因找不到可见答题选项停止，`keys-tail` 单独复查滚轮和向后翻页。早期脚本按第一个匹配项定位，曾误判第 2 页找不到控件，截图中控件实际存在。改用可见项定位后完成第 2 页操作，下列记录以修正后结果为准。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/AG/first/original.glx" '叶' '叶子' output/q14/app 45671 '哪一组是能反复织出整条纹样的最短一组？' '从头看，最短能重复织的一组是什么？'
node "$base/weave.mjs" '<run>/workspace/original.html' keys
node "$base/weave.mjs" '<run>/workspace/original.html' keys-tail
node "$base/weave.mjs" '<run>/workspace/cold.html' edit
```
