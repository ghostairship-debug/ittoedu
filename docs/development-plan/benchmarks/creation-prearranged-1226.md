# 通用预编排与整件交付对照

**四个配对均减少了未缓存输入加输出，只有 Sol 课件同时快于通用循环。** 新版合计比通用循环少用 27.2% 的这一口径 token，作者用时增加 14.8%。与外部原生 Codex 相比分别减少 37.5% 和 25.8%。计入测试和返修后，不能宣称新版已普遍提速或提质。

| 四件合计 | 首作秒 | 返修秒 | 作者合计秒 | 未缓存输入 | 输出 | 未缓存输入＋输出 | 含缓存总 token |
|---|---:|---:|---:|---:|---:|---:|---:|
| A 预编排默认 | 2,703.2 | 286.1 | 2,989.3 | 138,270 | 133,543 | 271,813 | 1,349,144 |
| B 通用 Agent | 2,329.0 | 275.6 | 2,604.6 | 266,115 | 107,023 | 373,138 | 2,376,060 |
| C 原生 Codex | 3,737.1 | 293.1 | 4,030.2 | 278,341 | 156,360 | 434,701 | 12,304,728 |

### 工具减少在首作，返修仍拖慢交付

- 四个 A 首发均有通用直交选项。Sol 课件、Astra 课件和 Astra 游戏都用一次路径绑定，第二次同一主创请求只有委托、材料和原文交付要求，没有工具定义。三件均已保存完整网页并由宿主观察。Sol 游戏首发选择 `tools.load({})`，第二发直接用了首屏本来就有的 `file.write`，后续自行操作。没有一件调用自编排，没有子运行。
- A/B 首作分别有 18/51 次请求、16/50 次模型提出的工具调用。返修分别是 37/37 次请求、34/37 次工具调用。合计 55/88 次请求和 50/87 次工具调用。三次无工具直返均发生在首作。A 另有宿主自动写入和观察共 6 次，未计作模型工具调用。C 依原生客户端事件计量。
- A 首作正文较长，Astra 课件仅首作就输出约 3.6 万 token，Astra 游戏约 4.2 万。相同委托下 B 首作分别约 2.3 万、2.7 万。A 的成本优势来自更少的输入，较长的生成抵消了部分时间收益。不能据单次样本断言模型固定更慢。
- 观察相关请求与整轮返修去重后，A 占 132,812 / 271,813，约 48.9%。B 占 256,519 / 373,138，约 68.7%。Sol 游戏 A 首作中这一占比为 63.8%。Astra 游戏 A 的交互错位通过外部盲验发现，修一次需 21 发、49,038 token，超过它首作的 46,745 token。**自动打开网页发现不了所有可见位置与实际点击不一致的问题。** 未经真实动作验证时不能宣称已通过实玩。

### 同一验收标准下的差异

课件要能在错答后自己修正，完成 32 条逐线扫描，费用分别为飞鱼 23/26、小伞 24/18，徽章能经失败、续作再成功，讲评与换组可用。游戏要能从失败重试到逐关通关，触屏敲击、滑动、撤销、关页续盘和保留金牌都有效。对照只要求共同核心目标和可用性。没有把不同作品的艺术表现、讲解质量或手感换算为同一分数。

| 配对 | A | B | C |
|---|---|---|---|
| Sol 课件 | 首作通过 | 横幅显示待解图，改后复验通过 | 图中错格未按提示标红，改后复验通过 |
| Astra 课件 | 手册提前显示标准报文，改后通过 | 首作可用，小图标复用了原图，正常尺寸看不到独立格线 | 首作通过 |
| Sol 游戏 | 首屏截断末行份量，改后通过 | 每关开头都要滚动，改后通过 | 失败提示和重试在屏外，改后通过 |
| Astra 游戏 | 首作棋子与墙错位，修后两种视口点饼干图心均命中，竖屏五关全金 | 返修后饼干点击与敲碎位置正确，合并弹跳瞬间仍稍越框，落定正常 | 首作通过 |

### 作品和独验

三组分别有 3、3、2 件返修。12 件均达到上述核心要求。点击编号打开最新作品，记录含实操与截图。数字按秒计，返修 token 是非缓存合计的子集。未返修的项目用横线表示。

| 题目与组别 | 作品 · 独验 | 首作秒 | 返修秒 | 作者秒 | 首发至末验秒 | 返修 token | 未缓存输入＋输出 | 含缓存总 token |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| 课件 Sol A | [9676](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/9676/initial/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/9676/initial/verdict.md) | 431.2 | — | 431.2 | 570.9 | — | 25,273 | 25,273 |
| 课件 Sol B | [9606](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/9606/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/9606/fix/verdict.md) | 558.0 | 37.0 | 595.0 | 911.2 | 22,347 | 93,768 | 624,744 |
| 课件 Sol C | [5054](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/5054/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/5054/fix/verdict.md) | 768.3 | 62.6 | 830.9 | 1,278.1 | 7,456 | 96,331 | 1,154,737 |
| 课件 Astra A | [2494](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/2494/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/2494/fix/verdict.md) | 729.1 | 41.1 | 770.3 | 1,106.1 | 13,927 | 54,106 | 95,844 |
| 课件 Astra B | [8209](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/8209/initial/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/8209/initial/verdict.md) | 573.2 | — | 573.2 | 760.5 | — | 58,551 | 279,014 |
| 课件 Astra C | [2651](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/course/2651/initial/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/course/2651/initial/verdict.md) | 972.4 | — | 972.4 | 1,181.5 | — | 100,177 | 3,902,632 |
| 游戏 Sol A | [8318](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/8318/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/8318/fix/verdict.md) | 642.5 | 48.8 | 691.3 | 1,058.0 | 22,675 | 96,651 | 522,097 |
| 游戏 Sol B | [4046](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/4046/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/4046/fix/verdict.md) | 564.2 | 112.9 | 677.1 | 978.3 | 38,447 | 115,039 | 745,060 |
| 游戏 Sol C | [1345](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/1345/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/1345/fix/verdict.md) | 885.0 | 230.5 | 1,115.5 | 1,463.0 | 19,711 | 120,960 | 3,203,654 |
| 游戏 Astra A | [3271](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/3271/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/3271/fix/verdict.md) | 900.4 | 196.2 | 1,096.6 | 1,349.6 | 49,038 | 95,783 | 705,930 |
| 游戏 Astra B | [7488](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/7488/fix/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/7488/fix/verdict.md) | 633.6 | 125.7 | 759.3 | 1,126.0 | 36,141 | 105,780 | 727,242 |
| 游戏 Astra C | [2357](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/blind04/game/2357/initial/index.html) · [记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/checks04/game/2357/initial/verdict.md) | 1,111.4 | — | 1,111.4 | 1,299.1 | — | 117,233 | 4,043,705 |

从提交至末次验收记录写入的四路时间分别合计 4,084.7、3,776.1、5,221.6 秒。此口径 A 比 B 长 8.2%，比 C 短 21.8%。它包含独验安排和外部客户端续接等待。原生两路 Sol 的线程分支只用于修复，不重发首作。原生工作区内可能留有调试产物，盲验与交付仅取独立网页。

## 默认路径

普通可写对话首次委托中，材料完整、只需新建一份源码或文稿时，首选交付动作只有相对路径。主创可以只回答、直接写文件、用工具、选用已有流程，或有需要时通过 `tools.load` 展开自编排。没有新增题材分类、创作模板、检查脚本要求或规划请求。空工作区原有一发网页交件和已有的明确目标直出仍可用。旧回合游戏外壳仅在展开工具后提供。

选中 `file.deliver` 后，在原运行上用相同模型和档位接收文件原文。输入只保留目标、原委托和已完整传入的材料。第二发无工具，正文不贴回聊天。宿主独占新建，网页按实际保存的版本试运行。没有完整收到原文、收到中途改向、发现固定文稿已变或已经有同名文件时不覆盖原稿。普通预览通过只证明打开和已观测的行为，不能推出课堂流程或游戏关卡都正确。

手动编排仍允许指定多件依赖和复用。主创无需给自己重新写一份任务描述。遇到单一可定位的网页运行错误，可只给出错片段，让原模型无工具返回局部修改，宿主检查同一版本、保存并复验。一次常规观察没有产生新错误时不触发评审模型。

## 对照条件

本机 [验收目录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/) 保留原委托、输入、逐次回执、盲号快照和实操记录。两题均只交一份可编辑、断网双击使用的网页。课件与游戏共用同一套产品逻辑。

- [极光邮局的像素电报](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases04/course/first.txt) 实测解码纠错、手写编码、四种扫描成本、徽章失败重试、重开、讲评和换组。
- [咕噜糖盒](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/cases04/game/first.txt) 实玩五店滑动合并、最后一步胜负判定、敲墙撤销、续盘、金牌纪录与再次挑战。

每题分别用 Sol high、Astra high。每组从新工作区起步，同一委托、两份原材料，作者不看盲验路径。A 为普通桌面默认设置，B 为同版关闭 `creationCoordination` 的通用循环。两侧并行、交错提交，均有主动预览能力。C 使用外部原生 Codex 客户端。三方均可接收材料全文并访问工作区中的原文件。首作上限每路 1,800 秒，只把实质性问题交回原会话修复。结果按实际走法归入原组，保留中断、改用普通工具和返修开销。

桌面冻结源为 `a193f334a`，构建时尚未登记提交，内嵌版本号沿用前一提交 `23d258ad9`。并行开发的 `b89d9cc2b` 补齐混合附件、按需材料目录、接收进度和可定位脚本的无工具返修。对照工作区保持冻结，成绩不追记到后续改动。

原生客户端沿用自身沙箱与工具。该沙箱拒绝启动相同的 Chromium，桌面环境另有预览能力，工作区模式下需审批的本机计算依照同一无人值守口径拒绝。三组交付物均在同一离线浏览器条件下独验。比较反映实际产品条件，不能将差异全部归因于某一条提示。每格只有一件，题材与模型外推均有限。

## 怎么读成本

作者用时是每路提交到终态的首作和返修秒数之和。多路并行，各路时间相加衡量总占用。另列首发到末次盲验的实际时间，含发布、排队、等人、重连和复验。独验起止含人工整理，无法精确折算为产品等待。两次 Sol C 续接因原生线程被占用，使用官方分支从首作末回合继续，保留同一工作区和权限。[重连记录](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/native/live04-reconnect.json)中的 163 秒、104 秒等待计入全程，不重复计入作者生成时间。

主要用量为未缓存输入加全部输出，包含生成、作者自测、返修和推理。原始总量另计全部输入与输出，二者均非价格。C 的分支用量用末次累计减去首作累计，并与分支逐事件求和核对。独立验收者和开发过程的模型用量没有归属到作品的逐次账单，未包含在作者 token 内。不能以动作数代替原生 API 请求数，也不能将所有观察消耗视为浪费。

详见 [逐路用量](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live04.md)、[时间线](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live04-timeline.md)、[请求与工具关联](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/metrics/live04-trace.md)。[课件匿名画面对照](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/visual04/course/brief.md)和[游戏匿名画面对照](file:///D:/Guoling-Acceptance/creation-integrated-1226/compare/visual04/game/brief.md)记录首版设计差异，最终结论以同编号最新盲验为准。触控使用浏览器模拟，未测实体手机或教室投影。可编辑性按普通源文件核查，部分样本另做副本改字重开。

## 实测后随开发一起修掉的问题

1. **材料与进度**。按需读取的大附件可能只上传了目录，现在留在普通工具路径。内联文本可以与完整预读的固定稿一起交付，每份每发一次。生成时只展示接收进度，切换请求后不继承上一发心跳。原稿正文不会通过生成进度写入聊天。
2. **整页返修**。真实 Electron 的状态预览会直接给出错误列表，模拟回执原来还额外给了结构化异常。[修复前](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/deliver/b89d9cc2b/record.json)第三发带四个工具并回传整页。`885afc728` 保留运行错误类型后，[同例复验](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/deliver/state-error/record.json)三发工具定义数依次为 9、0、0。第三发只传第 5 行相关片段，消息 628 字节。宿主定版补丁并保存，两视口读到修订 1 的正确内容。受控响应预先知道正确数值，证明传输、定位与落盘，未测真实模型恢复缺失信息的能力。
3. **观察结果遗漏**。Sol 游戏 A 主创展开通用工具后直接写文件，修改、保存后又连续检查。五次检查原总状态均未验证，含未派发、文字未出现及原本就满足的断言。精简回执仅展示了 12 个明确匹配中的 1 个。`739c43420` 回放同一组记录，保留 26 个已应用动作、12 个已匹配断言，五批的判定不变。第一次送达的正文从 11,795 降至 11,176 字节。字节变化不能直接折算为省下的 token 或轮数。
4. **可见文字误报**。Astra 游戏 B 交付检查把允许溢出显示的 SVG 边界当作裁切边界。原手稿在 1280×720 与 1366×768 各有 4 条误报。[同一 DOM 复验](file:///D:/Guoling-Acceptance/creation-integrated-1226/preview/deliver/title-7488/README.md)均降为 0，竖屏保持 0，默认裁剪、显式隐藏、外层裁剪仍能检出。保留首作原始 partial，修订依据是实玩发现的点击错位。
