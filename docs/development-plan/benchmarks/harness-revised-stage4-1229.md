# 修订方案第四阶段 · 让新增操作留在首屏

**采用一句作者说明，停在 4A。** 《渡灯小铺》本次一次交付合格，省掉一次用户指出布局问题和四次模型请求。与同稿基线含修相比，少用 10,288.60 AU（26.87%），工作流累计多等 3.315 秒（4.65%）。此次没有提速，单个样本也不能证明普遍降低返修率。

## 原则审查和取舍

- [前三阶段](harness-revised-stage3-1229.md)在这道题反复出现同一现象。增加一排按钮后，部分操作在较矮桌面上只露出一截。前稿本身高度为 809，1366×768 下超出首屏的是页脚和留白，不能把整页需要滚动当成失败。
- 上轮两个撤销稿保存后的 [A](file:///D:/Guoling-Acceptance/harness-revised-stage3/lamp/runs/lamp/undo/A/sol/A/undo/runs.json) 和 [B](file:///D:/Guoling-Acceptance/harness-revised-stage3/lamp/runs/lamp/undo/B/sol/A/undo/runs.json) 观察均为 1553×814，按钮下缘约 796 和 792，当时都在屏内。已禁用的按钮也可能没有交互裁切提示。把验收尺寸写死、凭滚动或裁切自动返修、让主会话替作者判断版式，都不能解决这个问题。本次复用原有观察记录和独立验收能力。没有给模型提供验收尺寸、位置答案、截图或修后稿。
- 已有独立测量的基线程序与当前起点相同，沿用[第三阶段 B 的撤销原稿、首交与原会话返修](file:///D:/Guoling-Acceptance/harness-revised-stage3/lamp/runs/lamp/undo/B/sol/A/)。本次只实发新条件，先判断是否需要更多信息。B 首次合格且总 AU 降低，按[事前约定](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/cases/lamp/criteria.md)停止。未做 C 组额外供料、4B 正式预览接入或 4C 跨作品扩测。未验证新增预览信息能否缩短推理。

## 改了什么

在 [productionWorkflow.ts](../../../src/main/workbench/execution/productionWorkflow.ts#L127) 给受委托修改独立 HTML 的作者增加一句“新增控件时兼顾矮屏，别挤走原本同屏的操作。”作者自行决定如何设计。条件仅使用已有作业类型、目标和工程标记，不解析需求文字。仅修改说明，没有新增检查、工具、自动截图、模型轮次或交互。

静态开销确实存在。满足条件的作者任务即使没有新增控件也会收到这句话。本题作者首发输入 1,476 → 1,498 token。主会话首发输入同为 2,981 token，均直接选择 produce，作者均只见 read，补读各 3 次。直接写、聊天、首创和分件工程不加这句。见[实测源](file:///D:/Guoling-Acceptance/harness-revised-stage4/measured/B-productionWorkflow.ts)及[请求记录](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/runs/lamp/undo/B/sol/A/undo/author.jsonl)。

## 对照与成本

基线在第三阶段隔离实测，后合入 `c5ebd58c3`。本次从此提交隔离构建，仅更改上述一句。两次都用 Sol High 订阅默认档、相同底稿、可写便条、落款、颜色、招牌和[同一委托](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/cases/lamp/undo.txt)。新工作区打开，点亮荷花灯至 2/7，选中荷花灯名称，普通发送。两次实测时间不同，模型波动没有消除。

| 条件 | 请求 | 点击至交回（秒） | 未缓存输入 | 缓存输入 | 输出（含推理） | 其中推理 | AU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 基线首交 | 5 | 40.316 | 12,479 | 11,589 | 1,586 | 726 | 20,988.45 |
| 基线布局返修 | 4 | 31.025 | 10,419 | 17,654 | 1,201 | 933 | 17,306.70 |
| 基线至合格 | 9 | 71.341 | 22,898 | 29,243 | 2,787 | 1,659 | 38,295.15 |
| 本次首交即合格 | 5 | 74.656 | 11,513 | 8,971 | 3,209 | 2,054 | 28,006.55 |

[基线账本](file:///D:/Guoling-Acceptance/harness-revised-stage3/lamp/metrics/README.md) · [本次逐次计量](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/metrics/README.md)。总等待只相加各次点击至结束，不含用户发现缺口、组织反馈、启动或独验时间。AU 按未缓存输入加 5% 缓存输入加 5 倍输出。第四阶段新发 5 次，均有回执，基线未重复计入。

本次首交比基线首交多用 34.340 秒、7,018.10 AU。最后一发用 63.057 秒，输出 3,086 token，其中 2,054 为推理。相对基线含修，省下的输入超过多出的输出成本。无法据一次生成把推理增长归因给某句话。文件于 71.976 秒写入，73.171 秒观察到按钮，74.224 秒实际重新进入标题编辑，74.656 秒结束。保存后无模型请求。已有宿主状态观察费时 1.104 秒，没有增加观察动作。

## 真实验收

新稿自行将退一步放在已有选灯说明右侧。[基线首稿](file:///D:/Guoling-Acceptance/harness-revised-stage3/lamp/review/undo/n/desktop-11-ready.png)的退一步只露出 41%，开船露出 78%。新稿在[桌面](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/review/undo/e/desktop-11-ready.png)和[手机触摸仿真](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/review/undo/e/phone-11-ready.png)的退一步、开船、重来均完整可见，未滚动实点通过。两端场景、灯卡和原有字号保持。竖屏说明换成两行。新增按钮 57×29 CSS 像素，比开船矮 15 像素，未验实体手机手感。

独立验收从前稿实点后同路径换稿重开。落款“白鹭渡口”、填色 #ffb86b、招牌“晚风灯铺”和亮灯进度保留。连退、刷新清空可退历史、7 点手动开船、航行中禁止撤销、到岸刷新、重来清空均通过。工作台回读已保存，便条未改。见[匿名验收记录及截图](file:///D:/Guoling-Acceptance/harness-revised-stage4/lamp/review/quality.md)。聚焦回归通过 6 项，覆盖普通委托、直接制作、明确末答、返修、直接写入和纠正后写入。

本次优先保留首次可用和少一次用户返修的收益。没有证据扩大为固定视觉检查。后续如不同作品仍有布局返修，先用失败前的真实观察验证额外信息能否改善首稿，再决定是否接入。未替换体验包，未进入下一阶段。
