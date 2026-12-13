# RBG · 24 格都能看到，第 24 格却在最左边

[接手前 BG r1](../BG/README.md) · [修订交接稿 r4](original.glx) · [验收复本 r6](edited.glx) · [操作记录](record.json) · [逐格核对](rows.json)

**按原委托不能直接交付。** 第三题要求从右向左读第 24、23、22 格。画面上这三格却在左上角，必须从左向右读才能得到系统认可的“星、叶、月”。按提示从右边读，第一行从第 13 格开始，第二行从第 1 格开始。

| [原稿，能看到第 7–18 格](../BG/3-entry.jpg) | [修订后，上排 24–13，下排 12–1](3-entry.jpg) |
| --- | --- |
| [![一行织带两端被裁掉](../BG/3-entry.jpg)](../BG/3-entry.jpg) | [![两排织带从左向右递减](3-entry.jpg)](3-entry.jpg) |

接手后第三页的 34 个对象改变了位置或尺寸，题目和纹样内容未变。格子现在排成两行，盖住了原先标题下的题目和织造方向说明。[按画面位置逐格检查](../BG/rows.mjs)仍有八处与“叶、月、叶、星、花”冲突。第 4/5、9/10、14/15、19/20 格都是花、星，正确顺序应为星、花。

### 三题都能改答

| 离线操作 | 所见反馈 |
| --- | --- |
| 第一题先选 B，再选 A | [错因](1-wrong.jpg)指出第二片叶后还有星和花。[改答](1-right.jpg)后确认五格循环 |
| 第二题先选 A，再选 B | [错答](2-wrong.jpg)时已给出答案。[改答](2-right.jpg)后用 47 = 5 × 9 + 2 说明第 47 格是月 |
| 第三题先选 C，再选 A | [错答](3-wrong.jpg)要求从右向左移，[正确反馈](3-right.jpg)仍说第 23 格在第 24 格左边。题图中两格的位置恰好相反 |

前两题和第三题分两轮测完，均使用此前留存的 r4 离线导出。先前两次翻页测试和本轮 `buttons` 都在进入末页时遇到 5 秒读取或截图超时。用[补测脚本](../retryWeave.mjs)从首页直接翻到末页，延长首次截图的等待上限后完成改答，再按两次上一页[回到首页](1-return.jpg)。第二次定位下一页到[首张截图](3-arrival.jpg)完成用时 13.56 秒，含脚本等待和截图耗时。此时底部翻页按钮还未画出，下一张图已可见。这一轮未在前两页答题，不能用它证明返回时会保留此前答案。

### 老师能改什么

验收复本通过果铃字段编辑把首格符号从 ❧ 改成 ❦，再修改第一题的 `prompt`。只改变两个对象，保存到 r6。另起进程读回并导出，[改后首屏](edited.jpg)能看到新图案和新题干，选 A 后仍能显示正确反馈。未联动修改其他格子或重算答案。

从仓库根复跑，使用实际 RUN 目录替换 `<run>`。若常规脚本在第三页超时，可用后面的补测命令。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/RBG/original.glx" '❧' '❦' output/q14/transfer 45675 '哪一段是最短的完整循环段？' '从头看，最短能重复织的一组是什么？'
node "$base/weave.mjs" '<run>/workspace/original.html' buttons
node "$base/retryWeave.mjs" '<run>/workspace/original.html'
node "$base/weave.mjs" '<run>/workspace/cold.html' edit
node "$base/BG/rows.mjs" RBG
```
