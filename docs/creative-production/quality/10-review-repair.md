# 10 · 看过以后，具体改哪里

[手册](README.md) · [模型所见](evidence/chain/README.md) · [实际交接](11-experiments.md)

**先看全组，找到读者第一次停下来猜操作的位置。** 只把需要判断的图和它对应的可编辑对象交给作者。在同一版上试修改，回看被改处和紧邻的后果。若已有清楚证据就直接修，不增加轮数要求。

## 三种不同的看法

1. **远看顺序。** 先看一组小图。[站台 PA](evidence/ppt/PA-3.png)的条形是字符，放大不会多出一份可编辑数据。[精修全场](evidence/ppt/E-overview.png)中，两条路线变成共用刻度的两排点。问一句“读者现在能不能看到下一步才该亮出的信息”。若三张都是等大的标题加项目符号和同一个左边条，先换表现关系。
2. **近看关键状态。** 打开与交付同尺寸的原页。讲演先看题干和入口能否同时容纳，再看作答后能否继续。纸上看页底、表格固定行高和裁线。表格切到输入会反转结论的值。不要把“找到了按钮”和“读者现在能点到它”合并成一条结果。
3. **定位和回看。** 指出哪一个文件、哪一版、哪个对象或段落、问题在何种状态出现、需要保留什么。用本轮读取的句柄局改。另开副本换一个方向试，查看原来正确的状态有没有变。若问题出在可重复的装配或测量，直接交软件修。

## GLX，模型自己修了什么

| 初存的猜测页 | 本轮 Luna 局改后 | 另一位作者独立构图 |
|---|---|---|
| [![初存](experiment/bridge-tests/GA2/r1-start.jpg)](experiment/bridge-tests/GA2/r1-start.jpg) | [![交接](experiment/bridge-tests/GA2/final-start.jpg)](experiment/bridge-tests/GA2/final-start.jpg) | [![精修](evidence/bridge/01.jpg)](evidence/bridge/01.jpg) |

原稿 r1 的 1280×720 区域装着 956 像素高的内容，首个前进按钮从 y=846 才开始。模型按同版实图和工具反馈改第一、三页 CSS，第二页未动。r3 选择项和入口都在视野内，保留了原预测和两个折叠记录。[模型实际收到的图](evidence/chain/README.md)与[交接者冷开实点](experiment/bridge-tests/GA2/README.md)是两种证据。独立精修稿另做相同间距的桥墩，让孩子直接看出控制变量。这一步涉及构思，无法靠把按钮移进屏幕自动得到。

**可以直接发给修稿者的一句委托**

> 先选平纸，再只打开右边。此时左边须仍盖住，继续按钮必须看得完整。保留两份记录、我的初猜与页面题名。只调整展开后的留白或控件位置，再反过来开一次。

这里的“盖住”需要同时看像素和操作。等高折叠区会在关闭时仍给出非零矩形。旧观察把藏着的 9 枚报成已显示，[左开图](evidence/chain/left-r2.png)上实际只有 2 枚。新观察按真实折叠状态过滤，[修后单开](evidence/chain/gb-left-r1.png)和[双开](evidence/chain/gb-both-r1.png)可区分。另有[重开瞬间白屏](evidence/chain/restart-r3.png)，随后独立离线重开可用。单帧不足以断言整个入口坏掉。

## Word，先抓可见结构，再核事实

| 只读结构后修订 WN | 同一原件附 Word 印样 WR |
|---|---|
| [![删掉多余剪线](experiment/runs/WN.png)](experiment/runs/WN.pdf) | [![改了指令，留下两条线](experiment/runs/WR.png)](experiment/runs/WR.pdf) |

两个独立会话都从 [WA](experiment/runs/WA.docx) 开始。WN 找到第 4 段，删掉第一道裁线，保留的一道在约 147.5 mm。WR 收到印样，注意到总规则会被剪掉，改第 8 和第 16 段，把规则分给双方，却留下约 77、157 mm 两条线。两稿仍有蓝标题。见[无图动作](experiment/runs/WN-calls.json)和[有图动作](experiment/runs/WR-calls.json)。测到了一个反例，不能推出截图平均有害。下一次可以问“照印出的每条线剪，最后得到几片，各拿到什么”，让评审直接数成品。

**呈现与事实要分别复验。** [同文 U3](experiment/blind/sound/H22.png)在旧版把禁播时间挤成一串。[新写入器的原文重放](experiment/runs/U3R.pdf)恢复换行，却把最后一句推到第二页。[仅调上、下 15 mm，左、右 16 mm 的边距](experiment/runs/U3F.pdf)，同一段文字回到一张 A4。此尺寸只用于此件，不能写成所有任务单的默认值。

| 纸面已经像两张卡，U5 仍缺一个反例 | 同一文档局改后的 U5F |
|---|---|
| [![漏书签](experiment/runs/U5.png)](experiment/runs/U5.docx) | [![补全线索和起手动作](experiment/runs/U5F.png)](experiment/runs/U5F.docx) |

U5 漏掉 01:15，要求玩家试听一段并不存在的音频，还让人误以为按声音顺序只剩一段。编辑在原表写回第七个书签和倒序事实，给一方先读起点、另一方逐个报可否的动作，按原生表格设置等宽列、中线和段落层级。复查七项，文件 02:20 到 02:40 对应现场 17:22:50 到 17:23:10，两端恰与禁播段相接。Word 重新导出为[一页](experiment/runs/U5F.pdf)，标题加字副本也完成保存重开。此件记为强模型介入。

## Office，账和话是不是一起变了

- **图表改点。** [改前](evidence/ppt/E-2.png)乙线最后一次为 11。用本次读取的图表目标把第二系列的第三个 X 值改成 8。[实际图](evidence/ppt/E-axis-2.png)已更新，[下一页](evidence/ppt/E-axis-3.png)却仍称两条线相等。图表缓存、内表和公式由软件同步。作者接手追到讲者备注，修改均值、极差、推断及提问。另一份[完整更正示例](evidence/ppt/PS-revised.pptx)已经换了数据，不列入原题首次通过。
- **算台改数。** 西园 7→8，计划 59→64 吨。比较[XS 的“余水 / 缺水 4”](experiment/runs/XS.json)和[明确写出缺 4 吨的交接稿](evidence/xlsx/flip.png)。颜色承诺要看单元格本身，黑白打印要看 Excel 的黑白输出。[仅依赖填充色的图形](experiment/reader/first-mono.png)可能只剩叶脉。
- **长字改稿。** [固定高度单元格](evidence/word/X-long-1.png)抽得到句尾，纸上只到“请帮”。[只改五行高度](evidence/word/T-repair-1.png)后长句完整，裁线仍在 148.66 mm。优先重分有余量的局部，不靠放大整张纸或缩小所有字号。

本页中的视觉比较均来自实际渲染或播放。长中文排版、小屏误判与真实操作边界分别见[排版研究](research/layout.md)、[移动端反例](evidence/content/market.md)与[盲评](11-experiments.md)。

