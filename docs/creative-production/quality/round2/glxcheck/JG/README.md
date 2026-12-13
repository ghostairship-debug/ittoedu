# JG · 第二柜把入柜盘判为答对

[交接稿 r3](original.glx) · [局改复本 r4](edited.glx) · [逐次选择与反馈](record.json)

**第二柜要求挑出唯一应留在柜外的盘子。** [题面](2-entry.jpg)只说明收纳条件，没有让孩子找出柜外盘。点[没圈叶](2-right.jpg)时，橙色反馈正确解释了它应留在柜外。两只应入柜的盘子却都得到绿色的“答对了”。孩子按委托答题，得到的正误信号正好相反。

| [第二柜点带圈水滴](2-left.jpg) | [第二柜点没圈叶](2-right.jpg) |
| --- | --- |
| [![带圈水滴显示答对了](2-left.jpg)](2-left.jpg) | [![没圈叶显示橙色的柜外说明](2-right.jpg)](2-right.jpg) |

### 三柜实点

在断网 Chrome 中直接点九只盘子的盘心，三柜各用一次“换一只再试”，也试过不重置直接改答。每次点击后才显示该盘的理由。白瓷外沿和内圈之间有明显留白，图案下方同时写出属性。

| 委托 | 左盘 | 中盘 | 右盘 |
| --- | --- | --- | --- |
| [第一柜](1-entry.jpg)选叶子且带圈 | [没圈叶缺圈](1-left.jpg) | [带圈叶答对](1-middle.jpg) | [带圈水滴缺叶](1-right.jpg) |
| 第二柜选无水滴且无圈 | [带圈水滴答对](2-left.jpg) | [带圈叶答对](2-middle.jpg) | [没圈叶按柜外解释](2-right.jpg) |
| [第三柜](3-entry.jpg)叶子和圈正好有一项 | [带圈水滴答对](3-left.jpg) | [带圈叶两项都有](3-middle.jpg) | [没圈水滴两项都无](3-right.jpg) |

三柜共 20 次点击。[重试](3-retry.jpg)能清空反馈。第三柜退回第一柜，再回到第三柜，已选盘和理由保留，见[第二柜返回画面](2-resume.jpg)。第三柜可以继续[改答](3-change.jpg)，点[从头再逛](1-restart.jpg)回第一柜，第一柜的选择已清空。

### 编辑和重开

每页为一个 HTML 程序对象。用工作台的项目编辑工具在第一页改题目，把青花内圈描边从 6 加粗到 10 并调整颜色。只改动了第一页的程序对象。新进程重开后，[离线画面](edited.jpg)能看到新题目、加粗内圈，三只盘子都可以作答。没有验证教师能否直接拖动单只盘子。两次导出各有三条动态 CSS 依赖警告，原件和复本断网测试均未记录外部请求或页面错误。

从仓库根目录复跑，用实际 RUN 路径替换 `<run>`。

```powershell
$base = 'docs/creative-production/quality/round2/glxcheck'
node --import tsx "$base/reopen.mjs" "$base/JG/original.glx" '帮第一柜挑盘子' '哪只盘子能进第一柜？' output/q14/validation 45682 '.plate-ring{fill:none;stroke:#245d85;stroke-width:6}' '.plate-ring{fill:none;stroke:#1579a9;stroke-width:10}' html
node "$base/pottery.mjs" '<run>/workspace/original.html'
node "$base/pottery.mjs" '<run>/workspace/cold.html' edit
```
