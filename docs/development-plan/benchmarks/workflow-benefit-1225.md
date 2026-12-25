# 专用入口与通用 Agent 的适用范围和交付对照

2026-12-25，基线 `169745751`。**优先扩展结构化数据交付。** 单份表格生成互动页，或一份数据联动生成内账和公开简章，两款模型都能用。已有多个组件的改造、跨文件组合办公和实时游戏仍由通用 Agent 处理。继续让普通对话选择，未改变默认模型或预选专用方法。

[离线体验与交互对照](file:///D:/Guoling-Acceptance/wf-benefit-1225/打开验收.html) · [冻结口径](file:///D:/Guoling-Acceptance/wf-benefit-1225/本轮口径.md) · [逐组账本](file:///D:/Guoling-Acceptance/wf-benefit-1225/账本.json) · [前次实测](file:///D:/Guoling-Acceptance/wf-core-1225/打开验收.html)

## 先核对上轮首包

| 原任务 | 实际首轮可做的事 | 这轮验证的适用范围 |
| --- | --- | --- |
| [竹岸花房](file:///D:/Guoling-Acceptance/wf-core-1225/office/astra/A/first/r1.input.json) | 固定未保存的 XLSX。流程只支持新建 PPTX。委托还要跨表计算、更新原站、生成 Excel 与 Word。两款均选 tools.load | 单份已打开的 JSON 生成 Excel 与 Word，二者分别选成文搭配表格、制表搭配文档 |
| [松风驿站](file:///D:/Guoling-Acceptance/wf-benefit-1225/front/选路说明.md) | 原有组件齐全，需要多文件改造。两版解析都没有唯一待补模块，两侧首包都只有通用工具 | 北湾花市父页已引用唯一缺失模块，属性、样式和保存接口完整。两款都选择单次创建 TSX |
| [月湾铸灯](file:///D:/Guoling-Acceptance/wf-benefit-1225/game/约定.md) | 两款都收到 game.create，选了 html.create。末 0.9 秒倒计时与仅在按键后结算的模板不匹配 | 冰湖拾星按回合计算滑行、钥匙和星数。两款都选择 game.create |

这三项可由输入、菜单、首答和执行记录复核。旧题只用于诊断，换题后的成绩不代表旧题已经提速。组件创建是内置作者入口，单屏游戏走游戏工具，办公和数据网页才调用 workflow。四项都没有强制指定方法。

## 修后对照

每格均为 **专用 / 通用**。时间从委托开始计算，写完取最后交件落盘，计入此前调用。结束含模型后续检查与答复。时间均为秒，token 含缓存和推理，原稿缺陷见下表后的实测记录。

| 场景 | 模型 | 写完秒 | 至写完 token | 结束秒 | 全程 token |
| --- | --- | ---: | ---: | ---: | ---: |
| 泊川夜校 | Sol | 18.1 / 82.9 | 3,926 / 14,442 | 18.4 / 96.7 | 3,926 / 34,127 |
| 泊川夜校 | Astra | 16.3 / 102.5 | 3,797 / 40,370 | 16.5 / 138.8 | 3,797 / 60,560 |
| 北湾花市配车台 | Sol | 114.6 / 274.7 | 7,335 / 42,874 | 114.6 / 301.6 | 7,335 / 82,903 |
| 北湾花市配车台 | Astra | 177.7 / 298.0 | 10,457 / 67,029 | 177.7 / 331.5 | 10,457 / 107,370 |
| 冰湖拾星 | Sol | 142.7 / 403.4 | 8,931 / 23,225 | 144.2 / 443.5 | 8,931 / 131,503 |
| 冰湖拾星 | Astra | 264.1 / 393.0 | 13,608 / 20,208 | 265.4 / 395.9 | 13,608 / 20,208 |
| 星港露天电影周 | Sol | 94.3 / 169.3 | 5,841 / 36,696 | 95.4 / 226.9 | 5,841 / 124,870 |
| 星港露天电影周 | Astra | 250.7 / 241.5 | 13,509 / 45,203 | 251.9 / 254.9 | 13,509 / 93,449 |

8 对里专用组全都少用 token，7 对更早写完。按各组相加，落盘前 67,404 对 290,047 token，少 76.8%，1,078.4 对 1,965.2 秒，少 45.1%。Sol 两项分别少 77.8% 和 60.3%，Astra 少 76.1% 和 31.5%。落盘包含需要修复的原件，不等于达到相同质量所需的总时间。全程 67,404 对 654,990 token，差距中包含通用组自检、印样和预览的开销。

- [泊川夜校](file:///D:/Guoling-Acceptance/wf-benefit-1225/office/结果.md)的四套均按 6 处手改算出公开 11 场 44 人。内账含 24 行、72 个公式和 48 个两位小数金额，改值后重算正确。匿名看印样偏好专用版表头和结果列。通用组主动要印样，专用组在交付后独立验收。**仅 [办公包](file:///D:/Guoling-Acceptance/wf-benefit-1225/office/交付/astra-A.zip)中的简章适合公开**，内账含内部数据，作者可读完整材料。
- [星港电影周](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/README.md)扩大了此前 JSON 的适用范围。整份固定 Excel 可用当前稿已重算的可见表格，指定工作表、筛选行和公开列。宿主从原表取数，网页作者只收两条样例。保留已有小表简报、启用库绑定及局部选区行为。42 场只发布 36 场、6 列，查验了未存改动、余票、人数、总价、售罄和复位。放开视觉限制后，[Sol](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/layout/sol-A/final.html)仍快但海报较弱，[Astra](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/layout/astra-A/final.html)海报与通用版接近、比价清晰，落盘反而晚 9.2 秒。通用 Astra 图标和按钮重用 ID 导致复位失效，[副本修复](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/astra-B/repair/index.html)通过。宿主限宽改为可覆盖的 max-width，重新装配两份原答后桌面、手机均居中。
- [北湾花市](file:///D:/Guoling-Acceptance/wf-benefit-1225/front/实测.md)核了三车双限、批量、撤销、断网保存、重试和刷新。原件 3/4 可直接交付。Astra 专用版起拖时移除上次提示，卡片上移 60 像素，中断第二次拖放。[独立修复版](file:///D:/Guoling-Acceptance/wf-benefit-1225/front/交付/Astra-A-修复.html)连续拖放通过。首屏匿名评审两端首选 [Astra 通用版](file:///D:/Guoling-Acceptance/wf-benefit-1225/front/交付/Astra-B.html)。Sol 专用版直接通过。
- [冰湖拾星](file:///D:/Guoling-Acceptance/wf-benefit-1225/game/结果.md)四份都用键盘与离线 Chrome 触控模拟走完三关，含败局、重试、开门、撤销和续档。通用版棋盘和操作反馈更好，首选 [Astra 通用版](file:///D:/Guoling-Acceptance/wf-benefit-1225/game/astra/B/first/index.html)。专用原件额外的标题栏重开会读回中途存档。模板现在支持注册作者的重开动作，缺省刷新明确标为重新载入，桌面按键不再挤压。四向绑定齐全时手机显示十字方向键。[修后手机复验](file:///D:/Guoling-Acceptance/wf-benefit-1225/game/qa/astra/A/pad-390/passed.png)包含 390 和 320 宽度，未测实体手机。

## 原始成绩、复测与成本

16 个初测会话，另有 4 个受改动影响的独立复测。上表只替换办公通用组与电影周专用组。每格一次，复测分时发起，沿用原题、权限、预算和未受影响的另一组。其余修复只对已有产物或原答离线复验，未回填到模型成绩。

- [办公通用初测](file:///D:/Guoling-Acceptance/wf-benefit-1225/office/原始结果.md)两份原始第 8 发均有正确数据和公式，原生创建工具不接受当时提交的单元格格式和筛选区域。Sol 最终写成公式文字，133,024 token、213.6 秒。Astra 最终只有一行示例且缺 Word，142,400 token、150.7 秒。修复普通创建入口兼容性后，[原答落盘](file:///D:/Guoling-Acceptance/wf-benefit-1225/office/repair/README.md)及两款从头复测均通过。之后又修正通用 Word 对 heading 和 Title 的处理，[三份原答](file:///D:/Guoling-Acceptance/wf-benefit-1225/office/repair/word/README.md)复验保留原生标题，可保存、重开和编辑。该修复未扣除复测中 Astra 一次被拒的成本。
- [电影周初测](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/README.md)专用 Sol 与 Astra 分别 43.6、69.0 秒落盘，3,157、4,290 token，功能通过。匿名比较中两份海报较弱，移除作者受限的样式要求后各重做一次，记录全部额外用量。[匿名截图](file:///D:/Guoling-Acceptance/wf-benefit-1225/data/blind/phone.png)只提供偏好证据。
- 真实执行引擎使用 gpt-6.2-sol 和 gpt-6.3-astra，均为 high、原订阅。A 提供内置入口，无启用的自定义流程。B 只关 workflowLibrary，保留通用创作及同一套技能与服务。按题冻结输入和相同软预算。办公两侧均允许引用一份完整 JSON 后直接新建 Office。前端与游戏比较用原基线，电影周两侧同版开启 Excel 入口。
- 20 个会话共 90 发，回执齐全，1,005,265 token 中未缓存输入 257,245、缓存输入 585,249、输出 162,771。没有据此推算现金费用。初测办公通用两组、电影周通用两组和 Sol 游戏通用组都在追加请求的本地预算预留阶段停止。Astra 游戏通用组的预览未验证出状态变化。均保留 partial，实物另验。并行、缓存、主动预览和抽样都会影响结果，不能外推出普遍胜率。
