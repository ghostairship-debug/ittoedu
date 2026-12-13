# AI 创作与软件执行的分工验证

2026 年 12 月 12 日，本地开发版本。AI 决定内容、构图、节奏、修改意图和审查意见。软件定位对象，计算几何和数据，绑定资源、版本和权限，执行修改、撤销、保存与可重复的播放检查。

## 真实旧稿回放

用《照片能证明什么？》原有策划、逐幕 HTML 稿和四张馆方照片，在隔离工作区重放。两个创作角色返回原稿，主助手发出工作流并接收结果。软件实际保存两份稿件，在新的子目录里建立工程，装配、保存、检查、解除编辑锁。独立文档服务重开得到 **12 页、4 张 JPEG**。Electron 实点选择题两步，检查通过，交回一张代表画面。这部作品没有触发自动揭示检查。另一个两页样本验证了揭示和翻页，并故意用错误的预期落点验证问题反馈。

- [回放报告](../../output/ai-owner-20261212/check-82iZF3/result.json) · [重开用的工程副本](../../output/ai-owner-20261212/check-82iZF3/重放-照片能证明什么.glx) · [回放脚本](../../output/ai-owner-20261212/replay.mjs)
- [逐页字段对照](../../output/ai-owner-20261212/slots.json)涵盖原作和回放副本。两份的 40 处网页正文都逐页对应。整课 113 个字段还包含作品名和 12 个页面名。第 6 页一句混合样式正文在整课中分三段，单页以完整文本框改写，因此单页合计 98 个字段。
- [两页实点与错位测试](../../tests/integration/workflowCheckRepair20261110.test.ts)和[创建、续接、交付测试](../../tests/integration/workflowIntentNative20261110.test.ts)覆盖从空白工程、已装配工程继续，防止同路径换稿时写错对象。保存后可人工修改。

主助手请求两次，策划与呈现各一次。该计数只说明预置回复下的调度路径。没有重新调用 Luna，没有测量新模型的创作质量、耗时、费用或 Token 降幅。旧样本的真实模型结果见[上次记录](CANVAS_COEDIT_20261212.md)。

## 操作与验证

| 入口 | 软件承担的工作 | 已核实 |
|---|---|---|
| 设计画布 | 从对齐和等距要求计算旋转后的边界与位置，沿用选区、锁定与历史 | [布局用例](../../tests/unit/studioDesignLayerAi.test.ts)。从助手输入框点铅笔打开[差异预览](../../output/studio-ui/check-R9oPWX/selection-preview.png)，应用、撤销，保留对话草稿 |
| 分镜剪辑 | “AI 编排分镜”按镜头顺序、时长或相对权重排整条时间线，约束原片范围、舍入与总时长 | [整条时间线](../../tests/unit/studioTimelineCard.test.tsx)和[时长分配](../../tests/unit/studioStoryboard.test.ts)。写入草稿不预设优化方向或要求保持总时长。建议依据名称、文字和时间数据，不分析逐帧画面 |
| 工作流画布 | 确认时可勾选 HTML、Word、Excel、PPT。默认选择没有下游的这些文件节点。未勾选的候选仍可供下游使用 | [三套模板](../../tests/unit/studioPlan.test.tsx)分别生成 3、2、1 个保存节点。三个 Office 成品都经实际子任务、封存、保存、重新解析。离线 Chrome 打开单文件 HTML，样式、SVG、延迟脚本、两级模块和点击有效。缺少本地脚本明确报错，保留候选。同名文件不覆盖 |
| 讲演与素材 | 新讲演用 `output.slides: {create:"作品.glx",save:true}`。软件创建目录，定位首个空白页并复用同版播放结果。已知素材路径可直接调用 `material.read` | [双图与按需回读](../../tests/integration/g20TwoImageExecution.test.ts)、[70 页材料续读](../../tests/integration/g20MaterialPreparation.test.ts)和[续接授权](../../tests/unit/auditAllAiMaterials.test.ts)。读过的前一批不再反复标为未读 |
| 单页改写 | 复用整课网页正文和作者记录。用短编号填要改的部分，保留其余文字和原页 | [纯网页页、混排、命名状态、撤销与重开](../../tests/integration/courseWebText20261212.test.ts) |
| 独立检查 | 有可信子任务与观察证据时，由宿主绑定候选身份 | [同一候选的判断](../../tests/integration/creationInteractionPipeline20261110.test.ts)。仍拒绝相互矛盾的身份和缺失的必要证据 |
| 独立 HTML | 元素卡通过 `html.update` 修改属性、样式和唯一直接正文。软件转义、合并并跟踪同步作者记录后的选区 | [正式工具链](../../tests/integration/coreExperienceHtmlAuthorAI.test.ts)与浏览器属性交接。保留混排子元素、手工样式、冲突检查和撤销重做，复杂结构仍可沿源码入口编辑 |
| Word 与 PPT | 根据授权图片引用插图或原位换图，自动计算尺寸、定位幻灯片与图表、复用部件版本 | [Office 工作线程](../../tests/integration/unifiedOfficeEngine.test.ts)实写并重读 1600 × 800 的 3.85 MB PNG，验证图表和动画修改、选区和过期版本。修复大图校验栈溢出 |
| Excel | `office.inspect.find` 按范围查找，`replaceText` 替换可见文本常量，`crossSummary` 向新表写汇总并避让重名 | [真实文件与人工并发](../../tests/integration/xlsxProductivityAgent.test.ts)。隐藏表、深度隐藏表和隐藏行列不误改。导入样本中公式 1+1 缓存为 900，重开后源表与汇总均为 2。人工预览在使用缓存时提示，写入前重算 |
| 图像和 PDF | 框选或涂抹后，软件沿用实际遮罩和页坐标。图片可选择马赛克强度，PDF 可选择高亮颜色。用户确认后应用 | [PNG 像素及 PDF 原生高亮](../../tests/integration/mediaRegionAi.test.tsx)。多笔操作可一次撤销，普通引用保持只读。未扩展到任意生成式修图或 PDF 正文重排 |

## 证据范围

本地模型由确定性答复替代。浏览器中的设计画布使用生产渲染器和模拟桌面桥，讲演播放用实际 Electron，Office 用实际文件服务与格式解析。未调用外部付费连接、未运行 Word 或 WPS 客户端、未发布安装包。单文件 HTML 验证覆盖已封存的本地依赖，运行时计算的资源地址与联网行为未验证。

已通过[类型检查](../../output/execution-checkpoints/1797089759122-f1eb8394/command.log)、[能力清单检查](../../output/execution-checkpoints/1797089451048-93f948ea/command.log)、[播放与渲染构建](../../output/execution-checkpoints/1797088803086-ac5a3069/command.log)和[桌面构建](../../output/execution-checkpoints/1797089564932-95335927/command.log)。全项目历史 `goal-audit` 在[开工前](../../output/ai-owner-20261212/goal-before.log)和[收口时](../../output/ai-owner-20261212/goal-after.log)均停在 G09.professional-canvas。历史验收所记录的 PptxFileEditor.tsx 已变化。保留当时的验收记录，本批新测试仅覆盖上表。
