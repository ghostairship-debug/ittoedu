# 弱模型做稿，在哪一步给帮助

**先让模型选对要讲的关系，再给它看最容易失败的成品状态。** 有可重复使用的构图和数据关系，优先在副本上局改。若读者第一眼看错主体、先看见答案，值得试一次强模型指导。若判断区挡住输入框，先查装配前后同一页，继续润色策划很难解决遮挡。

查阅于 2026-12-13。下文数字均为作者报告，含模型评分和预印本。果铃部分为 `e2e65ee50` 源码核读与试验建议。Luna 的实测另按[本地预登记](../experiment/protocol.md)解释。参见[历史误读与遮挡](../../../development-plan/quality-research-20261213/BASELINE.md)和[可改原件](../../editions/2026-12-13/README.md)。

## 哪些信息值得给

| 选择 | 一手证据及反例 | 在果铃怎样用 |
| --- | --- | --- |
| 按页的用途匹配参考 | [PPTAgent，EMNLP 2025，表 7–8](https://aclanthology.org/2025.emnlp-main.728.pdf#page=7) 用两种 72B Qwen 组合。相对随机抽参考页，按大纲匹配后连贯性 3.36 → 4.48，设计 3.30 → 3.27，均为五分制。去掉内容结构提示，整套无执行错误生成率从 95.0% 降至 78.8%。后者只衡量能否生成。 | 在[创作参考](../../../../creative-reference/README.md)找“让两人分别持有一半证据”，比搜“报纸”更能指导分工。只借证据分配，舍掉报头和旧答案。需要继承版式时另记母稿组。 |
| 少量相关示例，保留关键原文 | [KATE，表 4](https://aclanthology.org/2022.deelio-1.10.pdf#page=6) 在 ToTTo 表转文字任务中，GPT-3 随机示例与 RoBERTa 近邻示例的 PARENT 分数为 39.3 和 50.6，无重叠子集为 37.0 和 45.5。这是文本指标。[LongBench v2，图 4](https://aclanthology.org/2025.acl-long.183.pdf#page=8) 中，Qwen2.5-72B 检索 32k 相对 128k 整窗高 4.1 个百分点，GPT-4o 最佳检索仍比整窗低 0.6 点。 | 常驻用户目标、不得改动项、单位和必要证据。缺方法再用 `file.search` / `file.read` 取一段，没有合适例子就跳过。跨页因果和表头随数据保留，不按固定长度截断。 |
| 针对已见误读给正反例 | [Contrastive CoT，表 2–3](https://arxiv.org/pdf/2311.09277#page=5) 用 GPT-3.5-Turbo-0301、4 个示例，在 500 道 GSM8K 上从普通分步示范的 69.2% 到正误对照的 79.0%。未控制等长输入，也未测审美。 | 给另题的一行对照即可。“从 40% 到 50%，增加 10 个百分点，若说增加 10% 就混淆了相对变化。”换本题数据检验迁移，别把目标答案放进提示。 |
| 先比较两种草图 | [Sketch2Code，NAACL 2025，§5–6](https://aclanthology.org/2025.naacl-long.198.pdf#page=8) 让三种模型依草图还原网页。模拟用户反馈中，布局结构提示最有效。模型主动提问后每问平均视觉相似度下降 1.12%，改用专家问题上升 0.58%。这是网页还原，相似度不能衡量原创。 | 只在主次不明时，于已有策划轮比较“左右并列”和“先遮住后一半”。要同时比较就并列，需独立初判就分时出现。若给用户选择，说明两版各让人先看到什么。论文没有验证双草图胜过单稿。 |

## 看图能改善什么，可能改坏什么

[DeepPresenter 中文团队说明](https://www.iscas.ac.cn/xwdt2016/kyjz2016/202603/t20260324_8168898.html)提到 9B 接近 GPT-5。[ACL Findings 2026 论文 §4、表 2–4](https://aclanthology.org/2026.findings-acl.1578.pdf#page=5)给出条件。从 1,024 个训练任务筛得 802 条轨迹微调，另留 128 题。9B 与同框架 GPT-5 的综合分为 4.19 和 4.22，内容分为 3.52 和 3.79。综合分混合规则检查及 GPT-5 对内容、样式的评分。9B 去掉环境检查降至 3.82，去掉双角色降至 3.23。检查同时含稿件诊断和渲染，分工同时改变任务拆解。无法据此推出通用弱模型换一条指令或多开一个会话即有同样收益。

[ReDeck 预印本，表 2](https://arxiv.org/pdf/2609.00194#page=9)让 GPT-5.4 处理 100 篇科研论文，每篇 3 个随机种子。下表摘取同一系统的变体。空间项是视觉模型判定未出现四类布局错误的比例，内容项看能否从成稿回答原文问题，组织项含叙事和视觉层级。均按论文百分尺度。

| 反馈方式 | 空间 | 内容 | 组织 |
| --- | ---: | ---: | ---: |
| 初稿 | 64.1 | 80.4 | 62.8 |
| 每轮文字批评 | 68.2 | 76.8 | 60.5 |
| 每轮截图批评 | 78.4 | 78.2 | 65.1 |
| 仅逐次改动返回渲染反馈 | 80.2 | 78.5 | 59.4 |
| 逐次反馈加选择性整稿复核 | 91.5 | 88.6 | 71.2 |
| 每轮全跑 237 项检查 | 62.8 | 80.1 | 62.5 |

**看图修掉碰撞，仍可能删掉证据。** 改后核原先读者必须能回答的问题。只对有缺陷或改变过的状态追加反馈。表中比较没有匹配总 Token 和时间。[附录 O，表 12–13](https://arxiv.org/pdf/2609.00194#page=29)将反复编辑和两类核验交给 GPT-5.4-nano，GPT-5.4 仍负责规划和最终提交。相对全程 GPT-5.4，平均修订费用 1.74 → 0.28 美元，端到端 3,586 → 1,450 秒，空间 91.5 → 89.8，内容 88.6 → 87.8。轻量版仍超过本地单次 20 分钟预算。一次性指导能保留多少收益尚待测。

### 源码里“检查过”有三种含义

核读 [ICIP-CAS/PPTAgent v1.1.38](https://github.com/icip-cas/PPTAgent/tree/2419d30b134a71486523e95ded60b32489fd3c61)，即 DeepPresenter 版本。仓库根 [MIT 许可](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/LICENSE)要求保留声明。以下仅借方法，模型、数据、第三方依赖和素材要分别核权。

1. [中文设计角色](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/deeppresenter/roles/Design.yaml#L11-L17)要求逐页检查。[inspect_manuscript](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/deeppresenter/tools/reflect.py#L65-L117)统计页数、语言和图片引用，不验证论据。
2. [inspect_slide](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/deeppresenter/tools/reflect.py#L24-L62)先尝试转换。只有设计模型支持多模态且打开 `heavy_reflect` 时才返回 JPEG，其余成功路径只返回有效提示。
3. [PlaywrightConverter.convert_to_pdf](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/deeppresenter/utils/webview.py#L119-L166)从 HTML 打印 PDF 再转图。[原生文本和图片另行写入 PPTX](https://github.com/icip-cas/PPTAgent/blob/v1.1.38/deeppresenter/html2pptx/html2pptx.js#L549-L693)。要判断导出后换行和图表可编辑性，仍需重开 PPTX。

## 如何在果铃判一次回修有没有用

1. **先隔离原因。** 同一任务、原始数据、素材、推理档和工具版本，分列 Luna 自主、加局部参考、改可编辑母稿、只收一次强指导、强模型精修。指导只给主体、证据顺序、需保留的动作和理由，不给源码、成稿或答案。强模型再介入就记精修。按预登记选小样，不叠加全部条件。
2. **查模型拿到什么。** [正式装配](../../../../src/core/tools/WorkflowIntent.ts#L119-L157)前后比较同页。同一存档先看全局缩略图，再用 [view.observe](../../../../src/core/tools/ViewObserveTools.ts#L5-L7) 看关键页，[view.check](../../../../src/core/tools/ViewActionTools.ts#L125-L145) 看操作后的状态。常规批量检查顶层只带最后可用画面。直连[工作流可另附步骤图](../../../../src/main/workbench/execution/ExecutionEngine.ts#L4599-L4655)，[反向 MCP](../../../../src/main/workbench/external/ExternalMcpService.ts#L721-L741) 按返回的图片列表发送。仅见资源编号、收到外部视觉结论、主模型实际收到图分开记。发送成功仍需看模型是否指出画面中的具体问题。
3. **用一次可定位的改动检验。** 例如“第二页说明压住输入框。把说明上移，保留题意与初判。同视口再输入，确认提交前仍只看见合计”。画面能看出遮挡，编辑目标另从当前对象读取。GLX 换文字沿[同次字段和目标](../../../../src/core/tools/DocumentToolGateway.ts#L3797-L3802)，构图另用对象布局。Office 用 [office.inspect → office.edit](../../../../src/core/tools/OfficeContentTools.ts#L46-L49) 定位段落、单元格、幻灯片对象，另看目标软件重开后的页。记录发现、命中、修好、误改四项，轮数和强模型时间计入成本。
4. **用相反数据找旧结论。** [SpreadsheetBench，表 2](https://arxiv.org/pdf/2406.14991#page=9) 要求同一程序通过一题的全部数据变体，GPT-4o 单轮 15.02%，多轮反降至 13.27%。作者指出重复读入开头行。[历史工作簿](../../editions/2026-12-13/README.md)交换两期记录后，除核 122 班时的 203.20，还要查校样 A11、图例与定稿。该动作能揭露“公式正确、题干仍旧”。

**评审只提供线索。** [ICLR 2024，表 2–3](https://arxiv.org/pdf/2310.01798#page=4) 的 GPT-4 在 200 道 GSM8K 中两轮自行反思从 95.5% 降至 89.0%，用标准答案决定何时停止却达 97.5%。[MT-Bench，表 2](https://arxiv.org/pdf/2306.05685#page=5) 对相近文本交换顺序，默认 GPT-4 评委仅 65% 一致。两者均未测课件。就演示文稿而言，[PPTAgent 表 8](https://aclanthology.org/2025.emnlp-main.728.pdf#page=8)中模型与人工评分的 Pearson 相关系数为设计 0.90、连贯 0.55。匿名随机顺序，先操作再给偏好。争议稿可换序，保留分歧。哪一步误读、输入改变后结论是否跟着变，比模型总分更能指导下一改。

**最小接入建议。** 策划轮只在缺方向时借一个方法。呈现轮沿用已返回的图和动作回执，先试一句“指出读者在哪一步会看错或做不下去，只改相关对象，回看时保留原证据”。若呈现稿正确、装配后才错，把同页前后图和对应对象交给装配实现者。无具体问题就收工，不增加固定评审轮次。
