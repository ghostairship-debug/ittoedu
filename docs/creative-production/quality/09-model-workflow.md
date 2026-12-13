# 09 · 给模型一件事做，再让它看到结果

[手册首页](README.md) · [看稿与局改](10-review-repair.md) · [实际请求与截图](evidence/chain/README.md) · [同题试验](11-experiments.md)

**先写清读者的第一步和完成后能看见的变化。** 模型决定取舍、先后和构图，工作台承担测量、素材绑定、对象定位、计算和保存。交接时给下一位作者一处能改的对象、一条能复走的动作，以及尚未证实的部分。

## 可以直接发的短委托

> 给小学生做三页可编辑的《纸桥实验室》。先猜平纸还是波纹纸能托住更多硬币，不打分。第二页让孩子分别点开两份同条件记录，平纸 2 枚、波纹纸 9 枚。结尾只说这次能说明什么，可以返回。每页有自己的按钮。只用这组虚构记录，不找图。可以自动制作、检查并保存成 GLX。

这是[实际委托 G](experiment/protocol.md)的短写。技术参数由宿主和工具处理。需要先看策划的用户可以明确说“先给我看证据顺序，等我确认”。已有稿只改一处时直接指明文件与位置，例如“把第三页乙线最后一次改成 8 分钟，连同受影响的结论和备注一起更新，保留其余版式”。[实际改数后的三个版本](06-pptx.md)能说明为什么只改柱高仍不够。

| 手头有什么 | 交给模型的判断 | 软件和接手人分别查什么 |
| --- | --- | --- |
| 一句需求和原始材料 | 找出观众容易误判的一点，把证据分到行动前后。无图时用可比较的形状、数和位置 | 同一动作前后各看一眼。第二条是否提前出现，第一次看到的按钮能否直接按 |
| 有参考，想换风格 | 只借一个可说明的关系，如“先猜再揭开”，另选本题最合适的视觉语言 | 参考给的是正文、图还是结构回执，分别记录。无原图时不能声称看过裁切和留白 |
| 有可编辑母稿，形制已合适 | 在副本上换故事与事实，按角色检查所有残留文案 | 原生对象、填写区、公式和备注保留下来了吗？可试[两人纸卡母稿](evidence/word/M.docx) |
| 已有一版，只剩局部问题 | 说清哪页、哪个对象、哪个状态、妨碍什么，再决定改动 | 先读当前对象和版本。改后按同一动作或同一输入回看，重开验证最终文件 |

如果读者连第一步都找不到，先处理入口。若入口清楚而错误来自表里的计算、导出后的图表或预览误报，转去对应软件环节。一次艺术指导可以提问“先揭哪条证据，哪句话应暂时拿掉”，把接手整份源文件精修、提供可编辑母稿、只给短建议分开统计。[选择视觉方向](03-art-direction.md)和[安排读者动作](04-content-interaction.md)按需查阅。

## 同一句委托，主任务和两位作者分别收到了什么

2026-12-13，Windows，GPT-6 Luna High。源码基点 `e2e65ee50`。直连 OAuth 使用两个不同的桌面开发构建。第二轮改过入口提示和观察代码，随机生成的稿件也不同。每组一次，能从本机请求定位实际行为，不能据此推断成功率或把质量变化单独归给提示词。

| 实际交接 | GA2 · 首轮提交 | GB · 新构建 |
| --- | --- | --- |
| 主任务首轮 | 通用能力，64 项工具，218 字符用户消息，无指定 Skill 正文 | 同左 |
| 首次找方法 | 先 `skills.list`，只列通用编排、研究、数据三项，随后读的是 `orchestrate-workflow`，4,086 字符 | 第一个工具直接读取 `orchestrate-courseware`，3,069 字符，无截断 |
| 策划作者 | 收到 `creation-plan.md` 正文 1,235 字符，1 次请求 | 同左 |
| 呈现作者 | 收到 `presentation-script.md` 正文 3,939 字符，另有策划稿 1,090 字符 | 同名同长度的方法资料，另有策划稿 824 字符 |
| 初次装配 | 自动采用呈现稿，三页保存为 r1。检查首屏按钮时无法定位，尚未点击 | 正式装配拒绝将有效原生题埋在整体网页中。主任务补读 `production.md`，自行重写三页后首次保存 |
| [图像交付](evidence/chain/README.md) | 25 次主请求中，12 次带新图，共 14 张。两位子作者各一次请求，未附图 | 21 次主请求中，7 次各带一张新图。两位子作者各一次请求，未附图 |
| 从发送算起 | 首次有内容的保存 127.6 秒，最后保存 316.0 秒，可编辑 375.7 秒。主任务完成，冷开 3 页 | 首次有内容的保存 232.9 秒，最后保存 340.3 秒，可编辑 425.8 秒。主任务部分完成，冷开 3 页 |

GA、GA1 在界面选工作区时中断，还未发送模型请求。上表只列真正发送的两次。时间包含子任务和轮内修订，不含随后独立验收。没有记录用户首次看见画面的时间。

**入口没有列出时可以按名直读。** [实际入口](../../../src/main/workbench/execution/ExecutionEngine.ts)里 `NATIVE_CREATION_GUIDANCE` 已改为给出 `skills.read({skill:"orchestrate-courseware"})`。新建于空工作区时，[能力路由](../../../src/main/workbench/execution/ExecutionContextProjection.ts)读取任务设定、固定目标和明确引用，不从用户自然语言猜领域。[Skill 目录](../../../src/main/workbench/skills/ScopedSkillService.ts)按领域过滤，[按名读取](../../../src/core/tools/DocumentToolGateway.ts)走已登记的正文。用真实网关在工作区权限和只读权限各试一次，两次均读取到完整入口，能力仍为通用、未新增工具、文件权限未变。保持小目录即可。

**交给下一位作者的文字要够用。** 策划明确“先猜、哪两条暂时藏住、结束时能说到哪里”。呈现任务用 `after` 承接已保存的策划，在 `materials` 中列明真正要用的来源。[工作流](../../../src/core/tools/WorkflowIntent.ts)把依赖和交付编到同一张图里，[隔离交接](../../../src/main/workbench/execution/workflowExecution.ts)只给节点目标、共享约定及依赖回执。不要假定子作者拥有父会话。短稿按[冻结输入](../../../src/main/workbench/delegation/freezeTaskInputs.ts)内嵌，长稿保有原文件读取途径。素材目录只表明有材料。首轮原生文字呈现任务在支持读图时，按[实际来源顺序](../../../src/main/workbench/delegation/NativeTaskRunner.ts)最多尝试六张图的缩略表示，必要时再读原图。两次纸桥都没提供图片，这一分支只查了源码。

## 一次看稿怎样改变交付

| 保存后看见的问题 | 修订工作稿的同一处 |
| --- | --- |
| [![首屏题目掉行，前进按钮在屏外](evidence/chain/entry-r1.png)](evidence/chain/entry-r1.png) | [![问题一行，选项和导航同时可见](evidence/chain/entry-r2.png)](evidence/chain/entry-r2.png) |

GA2 首存时，首屏“看看记录”的上沿在 846，讲演区只有 720 高。原稿已有按钮，滚动可到达。主任务主动补看整页、读取三个页面，分两次改首尾页样式，保留中间记录页，保存 r3。交接者在[重开及离线操作](experiment/bridge-tests/GA2/README.md)里量得首屏按钮底边在 669。三页各有一个网页对象，能改内部文字。需要单独拖动标题时，先看[另一份含原生文字的稿件](evidence/bridge/README.md)。

GB 首次失败要分开处理。[原生声明检查](../../../src/main/workbench/contentApply/application/typedProfessionalHtml.ts)发现有效 `guoling-native` 位于需要整体保留的 HTML 内，[事务](../../../src/core/tools/DocumentToolGateway.ts)返回 `not_committed`。这时空工程和两份稿件都在，不能交付空壳。模型改用 `pages` 与 `sharedCss` 直接装配，第一次误把正文 `.html` 路径填入 `firstPage`，按[正式首个空白页的结构路径](../../../src/core/projectFiles/componentPlatform/coordinator.ts)换回 `.json`，三页才提交。第一稿脚本两种“点开”都用线性 `step.next`，说明还抢先写出 2 和 9。工作稿改成分别可开的折叠区。读初稿时发现的问题需要再看成品，不能把早期脚本当最终操作结果。

**要复验的是具体状态。** 先看读者从哪里开始，再看行动后的页面，最后回到修改处。GA2 第一次点开左侧时，图片只有 2 枚，结构文字却同时写了 2 和 9。浏览器给隐藏的折叠区正文保留了尺寸。修复[实际采集器](../../../src/main/workbench/observation/HtmlActionPageScript.ts)后，GB 第一次只报 2，第二次才报 2 和 9。[同次图文对照和 Chrome 复现](evidence/chain/README.md)区分了作者泄题与观察误报。这两次主任务拿到的是关键状态图，并无自动生成整套缩略图墙的证据。

**GB 为什么显示部分完成？** [脱敏记录](evidence/chain/trace.json)里，原工作图的装配失败，图中的保存和两项检查仍待处理。后来的直接写入另有两次成功保存。工作台[结算](../../../src/main/workbench/execution/executionOutcome.ts)仍保留最初没兑现的原生题，模型最后调用的 `workflow.complete` 只能结束活动助手阶段，不能覆盖这些事实。[最终文件](experiment/bridge-tests/GB/final.glx)用网页单选承载初猜，能操作和改正文，未生成独立原生选择题。[独立实测](experiment/bridge-tests/GB/README.md)还发现两条记录展开时按钮底部出框 7 像素。要独立原生题的用户仍需返工。只需网页单选的用户可以沿用已保存内容，先收紧记录区和导航间距。

## Office 通过 ACP 做到哪一步

本轮反向 MCP 从隔离空间调用真实工作台服务。驱动明确指定 `office-content`，要求 `tools.load` 获取签名、`tools.call` 调用，并规定新建后重新检查。该条件能测工具是否把判断落实到文件，不能评价自然语言入口会不会主动选择这些工具。原始 A 组使用旧版正文，按当时的装配方式独立重现得到 2,381 字符，无截断。试验服务没有传入参考库根目录，正文中的占位符未替换。桌面[实际服务](../../../src/main/workbench/workbenchToolServices.ts)会传根目录。参考、母稿和印样组分别显式提供了文件。

| 条件 | 可复查的实际输入与动作 | 能据此说什么 |
| --- | --- | --- |
| WA 自主新建、WC 参考、WD 母稿 | WA 直接新建；WC 先检查《森林电台》再新建；WD 在副本上检查、编辑、复查 | 读取参考的结构和继承原生排版是两件事。效果对照见 [Word](07-docx.md) |
| WN 与 WR 从同一 WA 副本回修 | 二者都检查、编辑、再检查。只有 WR 在 `session/prompt` 加入一张 Word 整页印样 | 这是试验驱动补的图片，`office.inspect` 本身没有返回印样。没有自动回传改后印样的记录 |
| XA 试算单 | 首个 `office.edit` 把数组写成 `updates`，按回执改成 `content.edits` 后保存、重读 | 属于轮内自修。现行 [Office 方法](../../../.agents/skills/office-content/SKILL.md)已补全示例。是否能随改数复算另看 [Excel](08-xlsx.md) |
| PA、PS 图表 | 旧版 `office.create` 只接标题、正文、备注，PA 画出字符条。加入[页内图表字段](../../../src/shared/workbench/officeFiles.ts)后，PS 提交原生柱图 | [可编辑原件和改数证据](06-pptx.md)可核对图表和内嵌表，跨页文案和讲稿仍需作者复核 |

## 查错时沿着真实消费者往下走

1. **哪段文字进了上下文？** 两条链都用 [prepareTaskSkills](../../../src/core/tools/DocumentToolGateway.ts) 和 [formatTaskSkillContext](../../../src/core/tools/SkillTools.ts)交付明确指定的正文。链接不自动展开。看 `truncated`、`nextOffset` 和版本，超长回执还有[公开传输上限](../../../src/core/tools/modelDeliveryBudget.ts)。直连看首轮清单和后续 `skills.read`，ACP 从[任务装配](../../../src/main/workbench/external/ExternalMcpService.ts)追到[发送顺序](../../../src/main/workbench/external/acp/AcpAgentHost.ts)。客户端的内部上下文不可见。
2. **是否有图？** 声明有图的工具回执经[资源准备](../../../src/core/tools/HostToolServices.ts)交付，ACP 在 MCP 结果里另附图片块。直连先核对目标与修订，再将[观察图片](../../../src/main/workbench/execution/observationModelInput.ts)和文字送入[后续请求](../../../src/main/workbench/providers/ChatGPTResponsesProvider.ts)。[工作流复用](../../../src/main/workbench/execution/workflowSlideReviewFrames.ts)挑同版动作后的代表图，未执行的点击没有后态。已归档图片可按对应回执的 `context.read` 取回，旧元素句柄不能用来点新稿。
3. **改在哪里？** GLX 从 `project.list` 找结构路径，操作对象按 `project.read` 当前结果定位。点击只用最新观察返回的句柄。Office 用 `office.inspect` 读取实际草稿，按段落、表格位置、工作表与格址，或从零起的 `slide` 和 `shapeId` 局改。[文件服务](../../../src/main/workbench/execution/AgentFileService.ts)持有已观察的版本，[部件定位](../../../src/main/workbench/office/resolveOfficeEdit.ts)补齐幻灯片和图表版本。遇到人工修改，重读受影响处，保留其余内容。
4. **交出去的是什么？** 新讲演已获自动制作和保存授权时，呈现任务可给 `output.slides:{create:"作品名.glx",save:true}`。软件依次保存稿件、新建、采用正式页、保存工程，按可用路径实点。`commit` 说明应用状态，`savedRevision` 与当前版本对应才能说已保存。已打开的 Office 可能只改了草稿，看 `saved`。重开编辑、离线导出和实际播放分别留证，`document.export` 以 `written` 确认写出。[运行结束](../../../src/main/workbench/execution/executionOutcome.ts)和 [ACP 回合结束](../../../src/main/workbench/external/acp/AcpExecutionController.ts)都无法保证内容正确。

[逐轮记录与复查步骤](evidence/chain/README.md)说明证据边界。两次直连都只测本题 GLX，ACP 本节只核对 Office。没有做格式与通道互换的对照，不据此排名。
