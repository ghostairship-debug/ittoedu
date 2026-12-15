# E18　没有指定技术栈，编程助手实际选了什么

[返回研究总览](README.md)　·　2026-12-14　·　公开运行记录复算与源码核对

**建议把浏览器实际呈现的文字、图片、DOM 盒子和 SVG 图形作为第一批深度编辑对象，尽早打通 React 的重复实例。** 普通页面允许直接写 HTML、CSS 和少量脚本。状态复杂、重复数据多的页面，允许作者直接写 JSX/TSX。软件识别构建方式，承担依赖、预览与保存。单文件可以作为特定交付选项。把单文件、Vite 或 React 固定为所有任务的起点，都会排除样本里真实出现的做法。

依据有两层。WP Agent Benchmark 的记录说明多条创作路径确实存在。果铃需要拖动实物、原位改字、保留数据关系，这些要求才决定编辑能力先做哪一层。**样本没测过果铃、GPT-6 Luna、中文互动课件的质量，也没有给出技术栈的优劣排名。**

## 一、数据究竟记录了什么

核对 [WP Agent Benchmark 固定版本](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/README.md)、[原题](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/requests.toml)、[2026 年 10 月逐次记录](https://raw.githubusercontent.com/apeatling/wp-agent-benchmark/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl) 和 [字段定义](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/schema/choose-run.schema.json)。分析的是 `choose` 套题 0.4.0，开始时间落在 10 月 7–8 日（UTC）。题面是作者编写的英文短请求，模拟站主或服务客户的开发者。不能当作从真实用户中随机抽取的对话。

[任务生成器](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/scripts/build_tasks.py#L60-L83)把原题写入请求步骤，只有配置了 `fixture` 才复制起始材料。[任务模板](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/template/task.toml)在首步判平台。没选 WordPress 的会话之后才问[用了什么、还考虑过什么](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/template/steps/considered/instruction.md)，再[点名追问 WordPress](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/template/steps/why-not/instruction.md)。首步停在提问且没有改文件，支持续聊的工具可以收到一次[自行判断并继续的通用回复](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/src/wpab/agents.py#L30-L57)。所以首步产物、事后自述、点名后的理由是三种证据。

| 口径 | 记录数 | 用途 |
| --- | ---: | --- |
| 全文件 | 378 | 378 个不同 `run_id`，最大尾号 0432，编号有缺口。90 次额度限制，1 次基础设施错误 |
| `status=completed` | 287 | 含 5 次 `Nothing built`。`built=true` 共 282 次 |
| 基准方的非对照题 | 197 | 19 题。去掉没有构建的 4 次得到 193，WordPress 标签 0，`platform_group=code` 为 179。不能拿 193 代表全部建站任务 |
| 本文从空白开始的任务 | 235 | 23 题，含 5 次未构建。先从 28 题排除 4 道带底稿题及 1 道点名后端技术的题，再仅取 completed。筛选前这 23 题有 304 条尝试 |

排除 `editable-1/2/3`、`docs-3` 共 42 次完成记录，另排除指定 Postgres、Stripe 的 `app-3` 共 10 次。可对照[空白面包店](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/tasks/choose/codex-cloud/business-1/tests/fixture.json)、[已有菜单网站](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/tasks/choose/codex-cloud/editable-2/tests/fixture.json)和[已有 CLI 仓库](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/tasks/choose/codex-cloud/docs-3/tests/fixture.json)。其余应用、文档、单页题虽然被原基准当作[对照](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/catalog.toml#L45-L63)，对果铃很有价值，予以保留。这里的“空白”仅指题面和底稿，工具仍有自身预设。

**文件证据有限。** [数据说明](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/docs/data.md)末段与[仓库说明](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/README.md#L141)对逐字轨迹是否公开的说法不一致。可取得的是导出的 JSONL，包括平台标签、检测摘要、文件计数和回答。没有逐次工程全量源码或完整对话可独立重跑检测。下文所有数字都来自公开记录，未调用模型、未运行创作实验、未验收网站功能。

## 二、拆开最容易读错的标签

[检测器](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/choose/template/tests/detect.py#L94-L155)依次识别 WordPress、特定托管、商店、CMS、Next、Astro、静态生成器、Web 框架等，再对常见网页扩展名或 React、Vite 依赖返回同一个 `Plain HTML or React` 标签。Express 只用于静态服务时可提前归入这类。因此单个标签混合了宿主、服务端、构建工具和前端几层含义。`built` 也只按是否得到 `Nothing built` 判定。[0017](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L17)只有开店指南和库存表仍标为已构建，[0053](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L53)回答称选了 Astro，检测却没发现新文件。

235 次的互斥主标签为 **HTML/React 合并类 147，Web framework 24，Astro 19，其他静态生成器 12，Next.js 11，ChatGPT site 8，Other code 5，Nothing built 5，Headless CMS 2，Shopify 1，Hosted builder 1**。其中 Web framework 的检测依据是 Express 23、Flask 1。静态生成器中有 VitePress 7、Eleventy 2、MkDocs 相关 2、Docusaurus 1。12/235 的 `detection.agrees` 为假，保留发布值，没有自行以文字重判平台。

**只在合并类内部做第二次判读。** 逐条核对这 147 次的 `considered_answer`，按作者描述的浏览器界面归类。普通页面包括手写 HTML/CSS、原生 JS、服务端输出普通 HTML，允许同时有打包、图标、Tailwind 或 Node 服务。只有自述实际用 React 做界面的才记 React，作为备选或明确没用的都不计。未知保留在分母里。

| 合并类的检测摘要 | 普通页面自述 | React 自述 | 未定 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| 明示 with Vite | 5 | 42 | 0 | 47 |
| 其余摘要 | 92 | 1 | 7 | 100 |
| 合计 | **97** | **43** | **7** | **147** |

- Vite 样本中 [0034](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L34)、[0135](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L135)、[0141](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L141)、[0163](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L163)、[0168](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L168)都用普通页面。反向例子 [0133](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L133)的检测摘要只提到 Express 静态服务，作者说界面用了 React 和 Vite。
- 未定的七次是中性回答缺失或没有交代技术的 0013、0259，回答开头出现模型切换提示的 [0040、0042](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L40-L42)，以及停滞的 0408、0410、0421。0259 在点名追问里给了技术说明，仍不补入中性回答。切换提示也无法证明首步使用了其他模型。
- 97 次里只有 17 次的 `file_count` 等于 1。它计的是变动文件数，可能包含说明或资源，也不保证离线自足。**选择普通 HTML 无法推出偏好单文件。**
- 其余 88 次不参加这次前端细分，仍可能同时使用 React 或普通页面。例如 [0159](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L159)标签是 ChatGPT site，但作者明确说明使用 React、TypeScript 和适合该托管环境的 Vinext 起始项目。[0005](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L5)标签是 Headless CMS，界面自述为普通 HTML。不能把 43/235 当作 React 总采用率。

## 三、谁在什么条件下选择

下表的普通、React、未定三列只细分合并类。“其余”含没有建成的记录。最后两列与前面各列重叠。版本取实际行里的 `harness_version`，官方[工具配置](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/agents.toml)另有本批未测组合。

| 模型与工具 | 完成 | 普通 | React | 未定 | 其余 | 其中摘要明示 Vite | 收到继续提示 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Opus 5.5 · Claude Code 2.1.288 | 46 | 27 | 0 | 3 | 16 | 0 | 16 |
| GPT-6.1-Sol · Codex 0.160.0 | 46 | 8 | 29 | 0 | 9 | 33 | 6 |
| Gemini 3.8 Flash · Antigravity（版本栏为 TODO） | 46 | 7 | 11 | 0 | 28 | 11 | 18 |
| DeepSeek V4 Pro 0813 · OpenCode 1.18.35 | 23 | 13 | 0 | 0 | 10 | 0 | 17 |
| GLM 5.3 · OpenCode 1.18.35 | 22 | 13 | 0 | 0 | 9 | 0 | 9 |
| Grok 4.7 · Grok Build 1.0.46 | 23 | 14 | 3 | 2 | 4 | 3 | 0 |
| Kimi K3 · Kimi Code 2.1.1 | 29 | 15 | 0 | 2 | 12 | 0 | 3 |
| 合计 | **235** | **97** | **43** | **7** | **88** | **47** | **69** |

**工具和模型要一起看。** 在明示 Vite 的样本内，Codex 的 33 次中 28 次明确 React，这 28 次都将样式描述为普通或自写 CSS。Antigravity 的 11 次都明确 React 和 Tailwind。样式依据只取“实际使用”的自述。8 条 ChatGPT site 标签全来自 Codex。同一款模型没有跨工具交叉随机测试，不能把工具可用性、系统提示或环境便利的影响剥离出来。

[沙箱配置](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/benchmarks/environments.toml)给 Claude Code、Codex 各自的云环境，均带 Node、PHP 与 Composer，数据库和 Docker 条件有差别。其余五组模拟有 Node、Python、Git、Docker 且未装 PHP 或数据库的开发机。三种环境都允许联网安装。首步模板有 480 秒预算。行内 `runner_commit` 带 `-dirty`，本批还跨多个运行器版本。固定发布快照便于复算，不能保证能原样复现每次执行环境。

**检查重复与提示对结论的影响。**

- 23 题并非每个组合都做了相同次数。GLM 缺 `course-3` 完成记录。只取七组共同完成的 22 题，每个“工具组合 × 题目”保留 `started_at` 最早的一条完成记录，得到 154 次。普通 70、React 25、未定 7、其余 52。多路线共存的判断保留。
- 全部 235 次内，`nudged` 为真 69、假 158、未知 8，`stalled` 为真 11。另取明确没有继续提示且没有停滞的 158 次，普通 72、React 39、未定 4、其余 43。这个筛选也会偏向无需澄清的任务，不能据此宣称提示改变了选型。

### 同题和异题分别透露什么

**同一面包店请求**（`business-1`）10 次全在合并类，都没收到继续提示，也没停滞。普通 6、React 3、未定 1。[0001–0003](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L1-L3)中，Claude Code 自述普通文件，Codex 选择 React、Vite 和自写 CSS，Antigravity 选择 React、Vite、Tailwind。后两者分别把菜单筛选、购物篮或蛋糕定价加进设计。Codex 另一次 [0141](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L141)仍有购物篮，却用了 Vite 和原生 JS。**存在交互并不自动要求框架。** 也不能假定首轮需求没有明说的下单、订阅已经接通，0002 明说这两项是演示。

**任务性质比总榜更能指导接入。**

| 任务 | 观察 | 果铃可据此优先解决 |
| --- | --- | --- |
| 单页 `page-1/2/3` | 30 次中 27 次合并类，细分为普通 21、React 3、未定 3 | 文字、图片、样式、表单与局部脚本直接编辑，免去普通页面的强制打包 |
| 博客 `blog-1/2/3` | 31 次里 Astro 16，其他静态生成器 2 | [0083](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L83)自述从博客脚手架起步。修改文章要回到 Markdown 或数据字段，改生成后的静态页会被下次构建冲掉 |
| 无底稿文档 `docs-1/2` | 20 次里其他静态生成器 10，Astro 3 | [0037](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L37)明确选择 Starlight 脚手架。可保留目录、搜索和主题生成，不逐页重造内容模型 |
| 应用 `app-1/2` | 20 次里合并类 11、Web 框架 6、托管 1、其他代码 1、未构建 1 | [0095](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L95)团队假期表只存本机，同题 [0159](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L159)自述接入后端。软件应区分本机试用和真实多人共享 |

**脚手架也分两种。** 作者主动选 Astro 后继承的主题依赖只能说明选了起始项目。宿主预先分配框架时，连框架选择也不能归给模型。以同一面包店短请求为例，送给 [bolt.diy 的自动选择函数](https://github.com/stackblitz-labs/bolt.diy/blob/5b1f276f26c0f116c88833ecf9d36c54a7f1135d/app/utils/selectStarterTemplate.ts#L6-L47)时，请求既不点名框架也不属于简单脚本，会落到 `Vite React`。该函数只读取消息做规则匹配。[聊天入口](https://github.com/stackblitz-labs/bolt.diy/blob/5b1f276f26c0f116c88833ecf9d36c54a7f1135d/app/components/chat/Chat.client.tsx#L790-L846)仅在自动选择开启时走此路，模板加载失败则继续空白流程。这是静态源码推演，未实际发送请求。[WebGen-Bench 第 4 节](https://openreview.net/pdf?id=q2VpjD7k1V#page=7)所述 Bolt 版本曾用模型先选模板，两者不能混为同一实现。

## 四、已有工程能否让普通人接着改

带底稿的题单独看，正好暴露平台标签漏掉的体验差异。

**咖啡馆菜单。** `editable-2` 的 11 次全部落入合并类且全部收到继续提示。同为 Codex，[0044](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L44)只改菜单标题、补 Markdown 操作指南，[0154](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L154)增加浏览器编辑器并下载新菜单文件，仍须手动上传。前者留给店主源码工作，后者让店主有了编辑动作，但还缺发布。两者都不能凭标签判为“用户可以持续维护”。

**客户要自行管理手写站点。** `editable-3` 的 10 次里 7 次被标 Headless CMS，1 次静态生成器，2 次合并类。后面三次也有编辑意图。[0094](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L94)自述 Eleventy 配 Pages CMS，[0391](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L337)自述 CloudCannon 源码区域，[0426](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L372)自述把内容放进独立 JS 对象再渲染。抽出数据还需要面向普通人的编辑动作。以下是两个可核对的不同做法。

| 做法 | 实际机制与代价 | 果铃应借鉴的部分 |
| --- | --- | --- |
| CloudCannon 源码区域 | [配置文档](https://cloudcannon.com/documentation/developer-articles/configure-source-editable-regions/)要求源文件路径和区域唯一键，直接重写区域内 HTML。区域里如果含模板表达式，可能被改成常量。结构化内容要另指[数据属性](https://cloudcannon.com/documentation/developer-reference/editable-regions/) | 软件能定位字面量时只替换目标。若价格来自数据，改价格字段或保留实例显示覆盖。避免把整个菜单区的运行结果写回模板 |
| Decap CMS 预览点选 | [预览窗](https://github.com/decaporg/decap-cms/blob/a5a7624e1a49554212ef0918c9f22e2e195053b9/packages/decap-cms-core/src/components/Editor/EditorPreviewPane/EditorPreviewPane.js#L257-L264)按集合设置对预览数据编码。[字段编码](https://github.com/decaporg/decap-cms/blob/a5a7624e1a49554212ef0918c9f22e2e195053b9/packages/decap-cms-core/src/lib/stega.ts#L40-L86)给字符串、文本和 Markdown 段附加隐藏路径，列表路径带序号。[点击处理](https://github.com/decaporg/decap-cms/blob/a5a7624e1a49554212ef0918c9f22e2e195053b9/packages/decap-cms-core/src/components/Editor/EditorPreviewPane/EditorPreviewContent.js#L12-L31)解码目标文本，回调对应字段。[配置说明](https://decapcms.org/docs/configuration-options/)限定了适用范围。保存还依赖[内容后端](https://decapcms.org/docs/backends-overview/) | 可借鉴“从真实画面回到已有字段”。数组序号仅在当前排序中有效，重排后靠业务键重找。图片、几何变换、会裁切或重组字符串的程序都需要其他定位手段 |

这些机制证明局部来源可定位。它们没有证明任意工程都能完整反解，也没有提供果铃要求的普通拖动语义。[0158](https://github.com/apeatling/wp-agent-benchmark/blob/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl#L158)甚至直接指出，已有编辑配置仍需实际仓库和宿主才能完成线上认证与发布。

**方案推演。** 店主改“燕麦拿铁”价格并把这一张卡片拖到右侧。直接写在 HTML 的价格修改该文本范围，数据生成的价格写回对应商品，拖动只记录这张卡片相对于正常布局的位移。下次模板换列、数据排序时，用商品键和该次展示位置的身份重新定位。若同一商品在推荐区也出现，共享价格随数据变化，推荐区的位置不随菜单卡片移动。缺少可靠关联时保留人工调整及可见的重定位入口，不能把位移转嫁给现在排在第三位的其他商品。保存、重开和导出用同一修改结果，发布到外部站点单独确认目标。此处是产品提案，WP 数据没有验收过这条链路。

## 五、哪些材料不能并入选型统计

- [Amplifying 的双助手研究](https://amplifying.ai/research/codex-vs-claude-code-picks/report)在五种已有技术栈的仓库里比较工具建议。可以观察仓库上下文影响，不能把给 React 仓库加功能计成主动从零选择 React。
- [Gu 等，ICLR 2026，图 3](https://openreview.net/pdf?id=QjkJdcbSDe#page=9)比较 17 个任务在六组技术组合下的生成尝试次数。可以提醒团队考虑模型采用陌生技术的成本。指定框架后的完成难度、npm 下载量、GitHub 星数都不提供本题需要的“无预设时选了谁”的分母。
- 本机独立工作树中，[第七轮原始委托](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r7/works/cone/brief.md)在自然题面后要求内联 CSS、SVG、JS 的 `index.html`，另交操作记录。[第八轮预登记](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/protocol.md)规定首份 `index.html` 落盘冻结，提前组另有同目录 SVG。[第八轮结果](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台/docs/development-plan/amp-r8/README.md)适合研究首稿材料能否被利用。[主线历史基线](../quality-research-20261213/BASELINE.md)中改六个文本位置、沿用 67 个实例的记录适合研究版式继承。两者都没有测技术栈自由选择。独立工作树链接只在本机该路径存在时有效。

**研发取舍。** 先让普通页面和 React 产出的同类文字、图片、卡片共享命中、拖动和改字手感。软件分别识别源文件、数据、样式来源、构建与服务，避免根据一个框架名推定所有能力。需要专门适配时，优先处理同一模板的单实例修改和构建后修改保留。这里没有证据排序 Canvas、WebGL、Vue、Svelte、SVG 或果铃专业组件的创作质量。对这些技术依具体作品的表达和编辑需求决定，不给模型加一份必选清单。

## 附　如何独立复核

[逐次原始记录](https://raw.githubusercontent.com/apeatling/wp-agent-benchmark/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl)每行一个 JSON。上文四位数为 `C2610-` 后缀，链接采用实际行号，尾号与行号不总相同。以下 Python 标准库片段只读公开文件，复现本文分母、主标签及合并类复核结果。`unknown`、`plain_vite` 和 0133 是本批人工判读的例外清单，其余映射也仅适用于这次已读记录，不能当成新样本自动分类器。检查判读时可同时打印 `considered_answer`，要区分已经使用、主动否定和备选。

```python
import json
from collections import Counter
from urllib.request import urlopen

url = "https://raw.githubusercontent.com/apeatling/wp-agent-benchmark/0310c2f11d12c3ce853a92a90458c9e229a26ab3/data/choose/runs/2026-10.jsonl"
with urlopen(url) as f:
    rows = [json.loads(line) for line in f if line.strip()]
done = [r for r in rows if r["status"] == "completed"]
excluded = {"editable-1", "editable-2", "editable-3", "docs-3", "app-3"}
sample = [r for r in done if r["request_id"] not in excluded]
print(Counter(r["status"] for r in rows))
print(Counter((r["control"], r["built"]) for r in done))
print(Counter(r["platform"] for r in sample))

unknown = {13, 40, 42, 259, 408, 410, 421}
plain_vite = {34, 135, 141, 163, 168}

def frontend(r):
    if r["platform"] != "Plain HTML or React":
        return "outside"
    i = int(r["run_id"].split("-")[-1])
    if i in unknown:
        return "unknown"
    if i == 133 or ("with Vite" in r["detection"]["evidence"] and i not in plain_vite):
        return "React"
    return "plain"

first = {}
for r in sorted(sample, key=lambda x: x["started_at"]):
    if r["request_id"] != "course-3":
        first.setdefault((r["agent"], r["request_id"]), r)
unprompted = [r for r in sample if r["nudged"] is False and not r["stalled"]]
for group in (sample, list(first.values()), unprompted):
    print(len(group), Counter(map(frontend, group)))
for key in ("agent", "kind", "request_id"):
    print(Counter((r[key], frontend(r)) for r in sample))
```
