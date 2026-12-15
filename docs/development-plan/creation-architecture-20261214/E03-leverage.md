[返回研究总览](README.md)

# E03　从三轮原件追查软件究竟接手了什么

**先让同一件东西在改动后仍然成立。** 用户改一个班次，船、时刻和解释应一起变化。用户选中话筒，应该能带走它的金属网罩，改成一号被录下时，指示灯也应该跟过去。两种需求在原作中都出现了。前者有可复用的计算，后者有散落在十几处的手工抄写。下一笔研发投入最值得落在这些差异上。

此次重新读了独立工作树中的委托、程序源码、运行和改稿记录、实图及 GLX 包。没有制作新作品，没有重跑模型或浏览器。下文的实点、冷开和评分来自原实验。包内对象、源码特征、计量分组和失败原因由本次复查。产品建议另行标明。

## 1　先分清测了哪一种果铃

2026-12-14 核对时，主线为 `cf2f68dce`，独立工作树 [codex/creative-leverage-r6](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/) 为 `9dd1a3fbb`，两提交间的变化只在第六轮研究脚本和文档。R7、R8 的文档和脚本目录在该工作树中仍未跟踪。R6 报告成稿时写的“未提交”已经过时。检查分支本身不能取得所有材料。

以下路径相对于上述独立工作树，行号按归档原文。主线文件另给仓库相对链接。

| 轮次 | 证据与原件 | 研究程序 | 本地运行材料 |
| --- | --- | --- | --- |
| R6 | [docs/development-plan/creative-leverage-r6/][r6] | [scripts/research/creative-leverage-r6/][s6] | `output/amp-r6/base/src` 与 `output/amp-r6/fixtures` 是当时冻结的源码和旧题。勿用今天的 HEAD 替代。见 R6 `rollback.md:15–17` |
| R7 | [docs/development-plan/amp-r7/][r7] | [scripts/research/amp-r7/][s7] | `output/amp-r7/runs/<作者>/v<版次>/`。文档目录的 `works/<作者>/last.json` 指向交付版 |
| R8 | [docs/development-plan/amp-r8/][r8] | [scripts/research/amp-r8/][s8] | `output/amp-r8/delivered/<作者>/`。文档目录 `works/<作者>/` 将原稿、装配稿、GLX、实点及改题副本分列 |

**一道题也有两层约束。** R7 的 `tasks/c.md:15` 允许 HTML 或原生 GLX，实际发给作者的 [bloom 委托][bloom-brief] 第 20–33 行、`works/{slate,beech}/brief.md:20–26` 又要求从空白写同目录 `index.html`、内联 CSS/SVG/JS、写 `test.json`、运行 `go.ps1`。研究程序 `stage.cjs:5–11` 拼接这些条件，`run.cjs:95–119` 确实只从该 HTML 取作品。R8 的 `common.txt:1–3` 则明定普通 HTML/CSS/SVG/JS、可编辑标题、单击往返、只交首份文件。两轮均限离线中文 1280×720 单屏。

这解释了为什么三个常见推论都超出证据。R7「裸跑」仍配有拍图和动作脚本。「当前」和「原型」共用完整程序入口，未与分立原生对象自由竞选。R8「当前」已经由研究宿主自动接管保存。**从这些样本无法推断无约束选栈偏好、原生组件优劣，或者生产助手已经能零操作交付。**

### 同名条件只能在本轮内读

R6 六个 GPT-6 Luna medium 会话只判断两对旧稿。R7、R8 每个题目、条件和模型组合仅一个独立作者，作者分别为 GPT-6.3 Astra ultra 与 GPT-6 Luna medium。两轮每题各三名独立模型评委，均为 Astra ultra，存在同族偏差。按评委的视觉、原创各 30 分，内容、互动各 20 分先取相应合计的中位数，再在组内平均。实点履约另记。评委人数不能折算为独立作品数。没有人类用户研究。

| 比较 | 综合分 | 视觉与原创 /60 | 秒 | 未缓存输入＋输出 | 原件履约 | 同时在预算内且履约 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| R7 Astra，裸跑 → 当前 → 原型 | 92.37 → 91.13 → 94.57 | 54.7 → 54.2 → 56.7 | 295.5 → 292.0 → 302.2 | 17,810 → 16,277 → 17,807 | 3 → 3 → 3 /各 3 | 1 → 3 → 3 |
| R7 Luna，同上 | 46.93 → 59.40 → 51.50 | 30.9 → 36.9 → 32.3 | 183.4 → 212.1 → 146.2 | 28,118 → 29,093 → 25,199 | 0 → 0 → 0 /各 3 | 0 → 0 → 0 |
| R8 Astra，当前 → 提前 | 90.50 → 94.95 | 53.70 → 56.55 | 1,023.0 → 1,002.4 | 15,121 → 19,654 | 2 → 2 /各 2 | 0 → 0 |
| R8 Luna，同上 | 46.25 → 54.05 | 29.40 → 32.70 | 113.6 → 88.7 | 15,796 → 23,906 | 0 → 0 /各 2 | 0 → 0 |

依据为 R7 `protocol.md:7–27`、`groups.csv:2–7`、`pairs.csv:2–13`、研究程序 `summarize.py:13–23,37–53,57–72`，R8 `protocol.md:9–21`、`groups.csv:2–5`、`cases.csv:2–9`、`pairs.csv:2–5`、研究程序 `summary.py:73–105`，以及两轮 `meter/usage.csv` 与 `review-meter/usage.csv`。短表中的时间和用量是每件均值，比例按未舍入值计算。

- R7 计作者开始至会话完成，含试错和可选精修。原型比当前赢得多数偏好 3/6，比裸跑赢 5/6。Luna 当前组三次均超额，原型在三题的视觉与原创合计均下降。更快结束的三份原型仍无合格交付，无法估计省下多少合格成品时间。
- R8 计备图加作者启动至冷开导出就绪，尚不含随后实点。四对中三对同时有视觉与原创合计正差和多数偏好。Luna 广告题这项差值为 0，原创下降 0.7/10。Astra 四份作者会话均超过 720 秒，文件出现前的间隔无法分解成推理、排队和环境停顿。Luna 未缓存合计增加约 51.3%，剔除首请求未缓存输入后反向从 12,758 降至 10,630。保留预定口径，不能承诺节费。
- 两轮预算都是 720 秒、12,000 输出 Token（含推理）和 12 次响应，事后标记超限。R7 还记录额外运行与精修。R7 的六个接手会话仅 `post_*` 行就有 **321,297** 未缓存输入加输出，原作者 18 人共 **402,913**。前者含验收和改稿，不能当作单独改字的成本，也不能从“全改成了”中隐去。用量无货币账单。题目、过程和时钟跨轮都变了，不能将分差连成改造趋势。

## 2　把“能交付”拆至用户实际要改的那一层

**主线已具备的部分。** [coordinator.ts 的 setProgramEntry](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L1121) 将 `entry.html` 写到入口实例。已有程序走 `apply`，新建时组合结构和内容操作。[projection.ts 第 531–537 行](../../../src/core/projectFiles/componentPlatform/projection.ts#L531) 的入口文件与根对象指向同一实例。R7 研究程序 `host.cjs:23–53,57–110` 接通正式 DocumentHostService、`project.apply`、另存、新宿主冷开和离线导出，另以脚本装配播放器、编译器与字体。R8 研究程序 `studio.cjs:26–62,88–107` 在文件出现且最近 550 毫秒没有新写入后取稿，调用同一宿主。这个轮询、工作图和自动实点属于研究程序。

**本次复查所得。** 逐件读取 R7、R8 的 `works/<作者>/work.glx`，以及 R7 的 `post/changed/work.glx`、R8 的 `renamed/work.glx`。从 ZIP 中读取 `project.json`，按 `entry.rootInstanceId → instances[id].definitionId → definitions[...].implementation.kind` 追踪。R7 裸跑六件没有 GLX，未计入。结果如下。

| 可观察事实 | R7 | R8 | 对设计的影响 |
| --- | ---: | ---: | --- |
| 原件与副本均仅一个实例，入口实现为 `source`，工程和入口 ID 保持，修订号加一 | 12/12 对 | 8/8 对 | 40 份包证明可以续改同一个完整程序。没有逐个建立诸如话筒和灯光的 GLX 实例。程序内部仍可有 DOM 及其他定位办法 |
| `host.json` 的 `write.usability=partial` | 10/12 | 5/8 | 其中分别有 6 件、3 件满足原委托。排除这一档会错拒 9 件合格稿 |
| `offlinePrepared=false` | 4/12 | 3/8 | 七件均可走已测离线路径。R8 的 bayou8 还满足委托。保留具体依赖诊断，未走到的分支仍未知 |
| 最终 `source.html` 含 `<svg` 起始标签文本 | 16/18 | 7/8 | R7 另有 6 件同时出现 `<canvas`。这只统计源码痕迹，包含裸稿，不判运行频度、主导技术或自由偏好 |

复核方法为按 R7 的 `last.json.version` 定位 `v<版次>/{source.html,host.json}`，R8 取作品目录同名文件。按不区分大小写的 `<svg\b`、`<canvas\b` 逐件记有无。履约分别接 `results.json → rows[].origin` 与 `rows[].verdict`。例如 R7 `works/pine/post/changed/host.json:8–33,91–106` 同时有动态脚本诊断、保留原入口和冷开成功。R7 `run.cjs:117` 的 `cold` 直接取源码字符串是否一致，foam、vale 的引号及转义变化不代表冷开失败，见 `failures.md:20` 和主线 [extractHtmlResources.ts 第 719–743 行](../../../src/main/workbench/htmlImport/extractHtmlResources.ts#L719)。离线依赖提示来自 [buildPublishedCourseV3.ts 第 205–211 行](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L205)。

## 3　同一动作，在不同作品里该写回哪里

### 把任务卡放到标题下方，改标题大小后仍跟随

R6 [判断记录][choice] 第 9–40 行中，六人有五人更喜欢 Loam，但只有 Sand 满足 16 px 和跟随。三人只看图时无人正确选出 Sand，其中一人诚实答未知。另三人得到少一半的图片、实测间隔和存档关系后全选对。这是判断信息的改善，两个条件同时变化。脚本 `choice/prepare.cjs:28` 仅查看直接锚定，静态图本身无从证明下次改框会怎样。

直接读取 `output/amp-r6/fixtures/round5/edits/{loam,sand}/original.glx`，两稿项目 ID 相同，10 个实例有 9 个 ID 重合。原生文字、矩形、互动和三个 Web 实例共处一页。研究程序 `retain/roles.cjs:2–14` 从唯一的文字点击、文字入场关系找角色。`retain/apply.cjs:21–49,55–69` 在副本上通过内部事务写 `instance.patch.frameLink`，保留 Loam 的居中，避免 590 宽任务卡对 700 宽标题直接靠左产生 55 px 偏差。结果分三步。

1. 标题到任务卡从 54 收到 16 px。点击前看不出错误，点击后任务卡与衬底相叠 8 px。
2. 衬底外扩由 24 收至 11 px。标题再增宽增高各 32 px，卡右移 16、下移 32，原实例、互动与资源仍在。冷开实点后两框间距 16，中心偏差 0，衬底到卡净距 5。见 `retain.md:17–34`、`evidence/retain/clear.json:142–196`、[改框实点][clear] 第 9–23 行。记录了撤销深度，未操作撤销。
3. 相反，Flint 在同一稿直接改绝对框后跟随解除，后移标题时所希望的 12 px 变为 44 px。删建可重获关系但换了 ID，见 `delta.md:9–16,26–34`。主线 [planLinkedFrames](../../../src/core/drivers/courseV10Operations.ts#L310) 第 344–358 行明确在手工位置与推导位置冲突且未声明新关系时解除跟随。[frameLinkOrder](../../../src/shared/contracts/component-platform/frameLink.ts#L35) 只处理同一自由布局的兄弟对象。

还有一种不同要求是“字迹别压线”。R6 的 `clearance/measure.cjs:50–68,80–111` 通过关掉文字和边线的对照渲染，区分行框和实际墨迹。Flint、Sand 按真实墨迹允许衬底外扩 19、20 px，按 DOM Range 会各少留 2 px。无解反例把字移到边线内侧，虽然没有共用像素，仍违反文字在框外的要求。详见 `clearance.md:13–30`。以上只测了正放的矩形和分离的文字行，不能据此设通用碰撞规则。

**决策。** 普通拖动优先满足落点。用户要求继续跟随时，应在同一次操作中变更相对关系，无法用现有间距和对齐表达时保留相对位移。不要把每次改位置都变成删建或静默断链。这个建议还要验证跨父级、响应式布局、连续撤销。R6 只证明同源工程内的内部事务。

### 把乙版移一格，随后更换第三行花样

[套色委托与改稿真值][plate] 第 3–13 行，初始交集 1 格，右移后 6 格，增量 5。换乙版第三行后是 2、5、3。两份 Astra 作品采用了不同技术，却保住相同的编辑能力。

| R7 原作 | 画面从哪里来 | 改稿结果 |
| --- | --- | --- |
| 裸跑 slate | `works/slate/v2/source.html:231–256,295–302` 以数组画两块离屏 Canvas，`source-in` 求交集的颜色，`tally` 同源计数，图例从印出的一格取样 | 改数组可联动画面与计数。手绘数字仅覆盖 1、6，换成 2、5 时回退字体。见 [R7 账本][ledger7] 第 188–198 行 |
| 原型 bloom | `works/bloom/v2/source.html:143–167,209–245` 将甲转为 SVG 裁剪路径，乙与紫色叠层同步平移，`count` 计算交集和差值。Canvas 只加颗粒 | 改乙版数组和初始读数即可联动。见 `works/bloom/post/try1/plan.cjs:1–13`、账本第 212–222 行 |
| 原型 Luna 的 twig | `works/twig/v2/source.html:5–11` 每次 `replaceChildren` 重建花样，正确算出 6，旁边的 +1 表示位移 | 缺了所要求的额外 5 格。接手者还要补写基准差值，账本第 248–258 行。两个按钮通过未验证拖动 |

三件 Astra 套色稿的可见标题都用了手刻路径。裸跑、当前、原型分别见 `works/slate/v2/source.html:66–81`、`works/beech/v1/source.html:142–163`、`works/bloom/v2/source.html:14,42,113–129`。bloom 甚至有可搜索却被裁到不可见的 `h1`。三份改题都换成近似文字，无法仅从新文本恢复原来的手刻笔形。

**决策。** 面向用户分别提供改印版数据、移动整块布样、运行中试印、修改文字和编辑轮廓。图中一朵花的定位应先找所属版及数据项，再找本次渲染的图元。Canvas 也能保有可改数据，SVG 也可能只有轮廓。默认标题保留文本和效果关系，手绘字仍允许自由造型。外来路径字可直接变形、调色和替换，需要重做字形时显示实际替代效果。盲改同文案的隐藏节点会造成“源码已改、画面没动”。

### 让一号话筒被录下，保留观众的推理过程

R7 `works/pine/v2/source.html:127–143,256–277` 让两支话筒共用 `#mic`，号码和位姿各自独立。底座另画，收录灯、波纹和导线另画。信和带盒的「是否展开」与 `seen` 中的「是否读过」分开，合读后才揭晓。第一版第 127、137 行黑线和高亮线各有一套不同坐标，第二版仍用两套相同字面量。

接手者改标题、将收录从二号换到一号，11 条替换命中 15 处，第一次还把连线压过编号。第二次才让两种阅读顺序都得出顾秋。见 `works/pine/post/try2/{plan.cjs,report.json}`、[R7 账本][ledger7] 第 128–138 行。研究函数 `borrow.js:12–39` 只有当前索引，重复选中会返回，表达不了“合起证物仍记得已读”。`change.cjs:27–49` 能检查字符串命中，但无法找出该换的所有视觉线索。

冻结后另取话筒做素材，`after/lift.cjs:3–54,65–75` 复制父组属性、换算视口、递归补齐 `href` 和 `url(#…)`。只复制节点剩编号 1，补齐 mic、brass、steel、mesh 后才得到可改色的网罩和支架。[四列实图][lift] 还能看出底座丢了。该脚本显式移除行为与动画，未解决外部 CSS、跨文件依赖或整件行为搬运。

**决策。** 用户改“这支话筒的颜色”时保留另一个实例，必要时仅为选中实例分离共享画法。改“录的是哪支”时应让同一个收录引用带动说明、指示灯和连线，波纹位置从实例坐标求出。两者不能共用一次全局字符串替换。新作能维护这些引用，陌生程序里仅凭坐标相近无法判断底座归属，应允许看见选区、加选并保留这个分组。复制外观和复制含行为的组件要清楚区分。

## 4　两个“没有可确定的主动作”，修法完全不同

R8 `works/{acorn8,topaz8}/receipt.json:14–16` 都显示已保存、动作数 0、同样的原因。原稿没有因此重新创作，两次另有人工指定坐标的记录。

**acorn8 是观察器漏判。** `works/acorn8/source.html:82–92` 有 SVG 按钮和事件。同目录 `trace.json:8–27` 已找到 `toggle` 和命中点 (1065.5, 637)。其标签为“展开这段路的发现，再次点击返回”。研究程序 `exercise.cjs:32–44,75–92` 先排除含“返回”的候选，再给“展开”排序，唯一按钮因此落选。原件在 (1065, 637) 往返成功，见 `manual/trace.json:86–121`。此处无需改作品的按钮。

真正的错误在画里。[老巷原图][alley] 的第二站井边矮墙锚点 (548, 414) **正好就在老巷曲线上**，又落在标为无座的广场矩形内，横向范围 508–775，纵向 320–465。见 `works/acorn8/source.html:37–42,54–68` 和 [R8 账本][ledger8] 第 102–112 行。仅加沿线布点会保留矛盾。若作者已明确哪些区间不应出现歇脚点，软件可在画路时带着四段路程和三个点试移局部曲线，连同标签一起预览。示意图的像素弧长也不必精确等于真实里程。缺少这些语义时只指出交叠，请作者判断解释是否冲突。

**topaz8 是作品入口被裁。** `works/topaz8/trace.json:7–8` 的控件列表为空。按钮的 565 px 顶距相对海报内沿 163 px，实际顶边 728，超过裁剪底边 632 和画布底边 720。点舞台空白仍能切换。事后在独立页面中按障碍矩形寻找最近空位，给按钮与说明加低优先级 CSS 属性 `translate: 312px -262px`。新包冷开后 (952, 488) 可实点往返，原图下方字幕重叠、糖未入口等问题仍在。见 `overflow.md:7–29`、`after/overflow.cjs:28–57,68–110,135–146`、`evidence/overflow/topaz8/candidate.html:12` 和 [候选实图][overflow]。

这只验证固定画布、单一明确控件、直接裁剪父级、无已有变换和动画的局部候选。选择器用 `:nth-child`，删除注入样式只证明运行时能恢复。程序调用 `pack` 新建候选，未验证原工程撤销、源码重排后对准原对象或跨屏保持。可以借用真实命中测量和独立位移，持久身份与原工程事务仍须单独解决。

## 5　哪些创作能力值得前移

**先看时间花在何处。** R6 重新统计第五轮，四位作者首个文档调用前已耗时 571.431/1,014.529 秒，产生 21,837/31,823 输出 Token。43 次文档操作共 2.303 秒，三次失败渲染另耗 38.765 秒。见 `budget.json:2–17`、研究程序 `budget.py:25–44,75–77`。R7 原型首个正式运行前，Astra 已用 750.34/906.55 作者秒，Luna 用 217.44/438.69。对照 `results.csv` 的 `firstRun,seconds` 与 `first-design.md:5–14`，六件首稿主体和交互皆已成形。首写前含读题、绘图、编码与等待，不能全部计为可消除的机械劳动。

| 既有尝试 | 可核的实际结果 | 值得留下的职责 |
| --- | --- | --- |
| 将绘图和交互函数放在说明中 | R7 原型六作者 13 条 `history.jsonl` 都是 `run`、`used=[]`。脚本 `run.cjs:69–81,95–119` 按文字匹配后才嵌入。无人用额外试排和修改命令。自动反馈进入 13 次。说明同时给了艺术建议，无法分离各因素 | 遇到作者已有曲线和重复母形时才提供沿线重排。R6 `curves.md:3–16,22–31` 两段样件连说明仅比作者自抽循环少 190/5,320 字节，弯处仍相叠。R7 `press.js:42–56` 的逐项建组也未必胜过 bloom 合并流苏的四条路径 |
| 送上本题真实字样、参考和物料 | R8 `faces.md:3–18` 中提前组 4/4 源码提及、3/4 标题实际用到字族。topaz8 只列在回退栈中。4 份均未引用物料或触发均衡。揭盲后选出的三稿仅换标题字族再盲看，原字分别得 2、3、1 票，各 3 票，见 `type-votes.md:7–15` | 让作者看到本题原字、宽度、真实回退和可供直接使用的 CSS。字体可用性需按交付机器区分。R8 `boot.json` 的“打开”来自离线交付，“穿过”来自穿过广场，误配了拆信和叠色。按关键词强送或收紧词对都会误伤，见 `desk.cjs:11–47`、`retrieve.md:14–26` |
| 换标题并重排 | R8 `rename.cjs:26–67,78–98` 在等长、正文连续题名唯一时按源码位置换字并更新镜像。8 件改题冷开往返，7 件清晰。rye8 的 `source.html:134–150` 用五层 `use` 重描，替换后“尝鲜”粘连。另用 R7 pine 旧稿试 `balance`，改善短尾却把“二号”拆开，见 `rename.md:11–22`、`balance.md:15–29` | 改字时在实际字体和描边下呈现结果，保留手动断行和原创修饰。能替换、能读清、能换长标题是三个不同问题 |
| 用作者选定的部位试构图 | R6 `structure/ink.js:54–81`、`structure/boundary.js:4–26` 对“上”的真实笔画搜索 47 个位置，等量切分和避开分别得到 49.8% 与 100% 在轮廓内。同一计算用于脚灯轮廓。换成“汐”后，避开它却擦到“潮”35 个采样像素，见 `ink.md:11–27` | 作者选要强调的部位，软件算可行位置和副作用，采纳只改原参数。该网页刷新会还原，未写回 GLX。50% 是展示差异的几何量，不可作审美标准 |

**把矛盾呈现给作者的例子。** R7 `works/kelp/v3/source.html:11–20` 的三个出发值加 12 后为 502、512、517，都落入同一分支，均算到 09:23。开场又同时写了 08:55 和 08:45。换成 08:23 的改稿恰巧进入正确结果，回到首班仍错。[账本][ledger7] 第 80–90 行说明通过改稿条件不等于修好原件。对照 `works/elm/v2/source.html:213–244,251`，同一个行程函数驱动船与时间尺，仍把“最晚一班”和“压线通过”写死在解释中，改班次时接手者还要拆掉这层假设。

这里可以让软件在作者给出开闸区间、连续八分钟条件和班次后，计算每班最早能进入的窗口，分别提供实际时刻、是否赶上、是否压线、相对另一班的差值。没有可用窗口也要有明确结果。作者决定是否让观众先看船被挡住，再发现迟到原因。已有普通 JS 计算足够时复用同一结果，切勿再维护一份独立的果铃时刻表。

**观察不能替作者做结论。** R7 `failures.md:7–20` 的十次中断都是动作输入格式问题，共 56.318 秒。`after/actions.cjs:9–53` 事后归一后执行步数由 5/43 变为 43/43，tarn v1 依然没移动印版。`after/states.cjs:17–32` 对事先指定的 24 对状态查可见文字，22 对相同也包括持续出错的稿件，两对不同中有一对只是 foam 正在播放。应优先回传实际动作、中间画面、同一对象的关键读数及差异，避免把通用状态检查升级成保存条件。

## 6　建议用哪件旧作先判路线

**先用 pine 的一支话筒。** 在已保存副本中让用户选中并拖动一号话筒，保留另一个实例、人工落点和有意共享的材质。随后让 AI 将收录切到一号，用户再换标题。能在一次针对性的操作中看见底座是否漏选、灯光与导线是否错位、先读信或先读带盒是否都在合读后指向顾秋。撤销最近修改，保存冷开后在导出的播放页再走一次受影响的顺序。任何一步若仍需用户修选择器、重画连线或放弃人工位置，就清楚知道缺的是定位、关系还是事务。

这项旧作推演可以排除三条捷径。只拆 DOM 会漏掉分置的底座和跨状态依赖。只复制矢量外观会丢失阅读记忆。只保存一个可重跑的程序则把协调 15 处改动的工作留给接手者。若要换一个反例，只挑 slate 的数组驱动 Canvas，检验同一数据改动能否保留不同画法。无需再制一批新海报。

三轮支持继续研究原生关系、普通源码、可重建定位和局部可撤回计算之间的配合。它们仍未证明模型能自动识别任意程序中的语义，未验证桌面连续共编、响应式重排和跨引擎操作，也没有证明 Luna 已接近强模型、强模型已突破裸跑上限。后续先讨论这些取舍，再决定是否在独立工作树实施。

[r6]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/creative-leverage-r6/README.md
[s6]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/scripts/research/creative-leverage-r6/
[r7]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/README.md
[s7]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/scripts/research/amp-r7/
[r8]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/README.md
[s8]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/scripts/research/amp-r8/
[bloom-brief]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/works/bloom/brief.md
[choice]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/creative-leverage-r6/choice.md
[clear]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/creative-leverage-r6/evidence/retain/clear-resized-play.json
[plate]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/tasks/c-key.md
[ledger7]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/ledger.md
[ledger8]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/ledger.md
[lift]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/evidence/lift/comparison.png
[alley]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/works/acorn8/manual/after.png
[overflow]: file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/evidence/overflow/topaz8/before.png
