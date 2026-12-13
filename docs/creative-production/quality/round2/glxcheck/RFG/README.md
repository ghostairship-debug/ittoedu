# RFG · 左边添上的栗子看得见了，右盘仍接不住栗子

[接手前 FG r2](../FG/README.md) · [修订交接稿 r6](original.glx) · [验收复本 r7](edited.glx) · [操作与图形记录](record.json)

**三题可做，按原委托部分通过。** 最后一题已能看见左盘新增的栗子，两种平衡方法都判对。水果数量和横梁倾斜方向正确，但托盘升降时水果仍留在原来的高度。孩子如果只数盘里的水果，会和旁边的文字对不上。

| [接手前，左边添一颗](../FG/3-leftAdd.jpg) | [修订后，同一动作](3-leftAdd.jpg) |
| --- | --- |
| [![只有梨和桃](../FG/3-leftAdd.jpg)](../FG/3-leftAdd.jpg) | [![梨和桃下面出现一颗栗子](3-leftAdd.jpg)](3-leftAdd.jpg) |

### 从头试到尾

[开场](1-entry.jpg)仍有一颗栗子落在右盘外。揭晓按钮先禁用，[两边各拿一颗](1-take.jpg)后左边剩梨，右边剩三颗，天平保持平衡。再点[揭晓](1-reveal.jpg)得到等量移除的解释。接手时未修改第一页。

第二页取消了原先默认选中三颗的样式。[进页](2-entry.jpg)时三项都没高亮，换成 [1 颗](2-1.jpg)、[2 颗](2-2.jpg)、[3 颗](2-3.jpg)后，依次右低、平、左低。图注已移到秤下方。一颗时说明仍只强调少了一个桃，没解释换回一颗栗子为什么不够。[重试](2-reset.jpg)后图形和文字回到原题，三颗按钮仍是黄色。

第三页从[梨和桃对六颗栗子](3-entry.jpg)开始，连续点三种操作，中间不重置。

| 操作 | 实际结果 |
| --- | --- |
| [左边添一颗](3-leftAdd.jpg) | 左边梨、桃和一颗栗子，右边六颗，天平平衡 |
| [右边添一颗](3-rightAdd.jpg) | 左边新添的栗子消失，右边七颗，右侧更低。上排三颗压在横梁上 |
| [右边拿一颗](3-rightTake.jpg) | 右边五颗，天平平衡。右侧栗子聚在秤盘左边 |

[重试](3-reset.jpg)恢复六颗，连续两次点上一页可[回到第一页](1-return.jpg)。整轮共 15 次点击。第二、三页把水果缩小并排到托盘附近，修订稿仍用独立的定位区画水果。记录中的相同水果在横梁转动时没有一起升降。

### 老师能改什么

每页仍是一个 HTML 程序对象。通过果铃 `project.apply` 在第一页源码中改标题和 SVG 秤座颜色，复本保存到 r7。另起进程读回，离线[再次拿走并揭晓](edited.jpg)，两处修改均可见。可改源码，未提供能独立拖动的梨、桃和秤盘。两次导出都提醒动态 HTML 依赖无法完全静态确认，本轮断网播放未记录外部请求或页面错误。未做教室后排识读测试。

从仓库根复跑，使用实际 RUN 目录替换 `<run>`。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/RFG/original.glx" '梨和栗子，怎样看出相等？' '一个梨能换几颗栗子？' output/q14/transfer 45676 '#e6ad45' '#64bdb7' html
node "$base/balance.mjs" '<run>/workspace/original.html'
node "$base/balance.mjs" '<run>/workspace/cold.html' edit
```
