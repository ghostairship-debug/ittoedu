# 01 · 为什么能保存，读者却用不起来

[手册](README.md) · [原委托和原图](../../development-plan/quality-research-20261213/BASELINE.md) · [六件原作](../editions/2026-12-13/README.md) · [新试验](11-experiments.md)

**最能拉开差距的一步，是作者能预见读者拿到什么，下一步会怎么做。** 把纸剪开、把录音中的暂停扣掉、让柱子改变高度、把第二封电报藏到点击后，都比“统一使用一种高档风格”更能检验这个判断。2026-12-13 在本机重新打开原作，另用四个新委托和一道未见题复核。历史研发样本不进新分母。

## 雾港原作，按作品实际使用

| 当时 Luna 自主构图 | 同一幅渡轮原画，编辑团队定稿 |
|---|---|
| [![第三轮来稿](../../development-plan/quality-research-20261213/evidence/luna-glx-cover.png)](../../development-plan/quality-research-20261213/evidence/luna-glx-cover.png) | [![旧作定稿](../../development-plan/quality-research-20261213/evidence/edited-glx-cover.png)](../../development-plan/quality-research-20261213/evidence/edited-glx-cover.png) |

先看船首和题名之间的呼吸空间，再找哪一处能开工。构图的首要约束来自原画，左上已经留有暗部，右侧渡轮在提示故事的地点。另起大面积文字面板或让几块正文竞争同一视线，会浪费画师先做好的选择。两张图来自[不同轮次和视口](../../development-plan/quality-research-20261213/BASELINE.md)，不能用像素或交接速度给模型排位。第二页的[遮挡](../../development-plan/quality-research-20261213/evidence/luna-glx-choice.png)和[修订](../../development-plan/quality-research-20261213/evidence/repaired-choice.png)同时改变题目意图、布局和装配实现。

| 媒介 | 这次从原件复核的动作 | 可以迁移的判断 |
|---|---|---|
| [GLX](05-glx.md) | 一次初判，外岛先拆、再开近湾。从 238 移一签成 231，夹存、换到 203、取回 231，驳回过度断言，签发、回看与重开。[原生改字副本与实际操作](evidence/glxbench/issue.json) | 同一次行动相对上一手少 7，相对四月多 11。反馈要说清比较对象。换月数据后每签差额变 8，旧文案仍写 7，[回放](research/interaction.md)找到了常量 |
| [PowerPoint](06-pptx.md) | 放映 11 页，11 份备注。第 4 页把外岛五月 60 改 62，图和内表改变，旁注还写 60。[实测](evidence/ppt/README.md) | 停顿靠讲者，线索靠页序，信息出现的时刻决定题目是否成立 |
| [Word](07-docx.md) | 重新开调查材料、主持稿、席签。检查四人分发、页序、留白和实际裁线。[分发与手写](evidence/word/README.md) | 不把答案送到参与者手里。不用“页面只有一张”代替读过所有字。固定行高的句尾能在提取文本里存在却不在纸上 |
| [Excel](08-xlsx.md) | 调换两期，调度桌 122 为 203.20，123 为 202.80。旧提问没有随数改变。[原题翻转副本](evidence/xlsx/fog-swap.xlsx)和[改题稿](evidence/xlsx/fog-edit.xlsx) | 实绩 203→220 和两线同时下降可以同时成立。公式给出读数，编辑要决定哪一个可疑论断还值得问 |

旧小记者和听证会样本都继承了 67 个实例。只改题名、副标题和五处手记，不能证实模型会独立设计六幕。历史强稿也借用了原画、定制程序、文档排版和图表工具。给弱模型普通文字入口再把差距全归给智力，会漏掉工具供给这项变量。

## 换题时逐段追责

| 阶段 | 真实差别 | 谁能消除 |
|---|---|---|
| 选题与证据 | 《站台》先问甲或乙漏了相等的可能。强稿允许保留意见，先找两个极值才给平均 | 作者选比较对象、回答范围和停顿。软件只还原页序、图和备注 |
| 论证和叙事 | 《纸桥》一句“数字不一样”没回答谁多。强稿用这次多 7 枚，再问拉远桥墩后是否仍然成立 | 作者给出可以被数据支持的最强表述，注明反事实 |
| 素材 | 原作渡轮已是构图线索。新题双方均无现成图片，强稿自行绘制桥墩和邮筒 | 画面作者决定取舍与形状。工作台绑定资源，并保留位置、比例与裁切 |
| 构图与交互 | [纸桥原稿](experiment/bridge-tests/GA2/r1-start.jpg)按钮在首屏外，[修后](experiment/bridge-tests/GA2/final-start.jpg)能直接点；[独立精修](evidence/bridge/01.jpg)让桥本身承载实验条件 | 屏幕里该有什么由作者定。工作台用真实视口和点击结果定位 |
| 实现 | [PA](experiment/runs/PA.pptx)只有字符条，[PS](experiment/runs/PS.pptx)已有内嵌表和图。两稿接受相同标题正文框架，题材视觉仍弱 | 工作台提供可表达的图表对象。换数据后作者改正文、单位和讲稿 |
| 看稿与返工 | [U3](experiment/runs/U3.docx)有明确换行，在旧表格里全部并成一段。修复后[原文重放](experiment/runs/U3R.pdf)末句落第二页，[只改页边距](experiment/runs/U3F.pdf)回一页 | 软件无损表达，作者决定删哪句或改尺寸，再用真实输出复验 |

## 参照库按问题取用

需要连续调参时看[热浪](evidence/glxbench/heat-original.jpg)，15:30、16:00、16:30 的温差读数为 4、4、3.5℃，长页允许滚动。要让人选证据时用[纸桥](evidence/bridge/README.md)，让主要控件在当前画面内。只有数字时试[发芽记录](03-art-direction.md)，比较点数和直接查差。分发时用[森林电台](evidence/word/M.docx)，只复制可编辑副本。题材、角色关系、尺寸和要改的对象都不匹配时，跳过母稿。更多[参考入口](../../../creative-reference/README.md)。

