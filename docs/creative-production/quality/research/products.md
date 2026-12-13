# 商业创作工具如何换稿，又给接手人留下什么

**换稿从用户手里的当前页出发。先保住他亲手调整的地方，再比较相同文字的两种排法。** 在本轮样本里，原框中换字成功，标题却压穿了两条分隔线。局部排完再看，版面修好了。经过第三方另存，署名仍能改，第 4 页图表却失去了果铃下一次改数所需的数据引用。交给下一位编辑时，值得问的是“他下次要改什么”。

[研究委托](../../../development-plan/quality-research-20261213/PROMPT.md) · [雾港母稿与题解](../../editions/2026-12-13/README.md) · [同题小样](#同题小样) · [七款产品](#七款产品) · [果铃接入建议](#果铃接入建议)

**证据口径**　2026-12-13 查看全部链接。产品行为按官方文档列出，未给出构建号的在线产品按访问日记录。论坛个案单列，无法据此估计发生率。亲手操作限于一个公开播放器、本地 Office 文件副本、LibreOffice 和仓库读写函数。没有登录这些商业编辑器、付费、另调生成模型、外发作品或操作 PowerPoint COM。没有对七款产品做统一生成或计时，文档中的示意动图也不计入实测。本节不能用于给模型打分。

## 同题小样

[试验计划](../evidence/products/plan.md)和[复现脚本](#复现与成本)随文提供。对照稿均为本地研究样本，文件名相对于 `output/q13/products/`。

### 保留署名，把待审标题从 16 字改到 37 字

从[十一幕放映稿](../../editions/2026-12-13/雾港夜报·少了17班准点船.pptx)取第 2 页。先在副本把“值班编辑”改作“校对小组”，模拟用户已确认的署名。署名要保留朱红、倾角和位置。两组都只允许处理题头，不能提前揭晓分线数据，右侧提问和表格保持原样。

> 四月和五月全港都开行了二百八十班船，五月准点的少了十七班，两条航线都变慢了

后半句是故意交给读者质疑的推断。自动润色若把它改成已证实的真相，恰恰破坏了这一页。不同产品的比较都以保留这句委托、保住署名和交接时能再改为准。

| A　只替换文字 | B　改同一标题的断行与版面 |
| --- | --- |
| [![第一行穿过报头下方双线，末字“了”独占第三行](../evidence/products/A.png)](../evidence/products/A.png) | [![逗号处分行，标题两行留在上下分隔线内，右侧红色署名保留](../evidence/products/B.png)](../evidence/products/B.png) |
| 失败稿 `A.pptx` · 46.5 pt 保持原框。第一行穿过报头双线，末字“了”独占第三行，压到下横线。两处越界都在表格之外。 | 修订稿 `B.pptx` · 在“班船，”后分行。字号 36.5 pt，固定行距 41 pt，框顶 100 pt、高 84 pt，保持原宽。文字完整，报头、提问、原生表格和倾斜署名均保留。 |

**本地实测**　Windows 上用 Python 3.13.18 标准库定点编辑原生 PPTX 文本框。独立配置目录中的 LibreOffice Impress 26.2.4.2 无界面读取并转 PDF，Poppler 26.11.0 渲染第 2 页，实际查看了[已改署名的起点](../evidence/products/signed.png)、A、B 和[再次编辑结果](../evidence/products/reedit.png)。A、B 各一次，B 是看过 A 后做的人工指定排版修订，没有独立盲评，也未拆分字号、断行和框高各自的效果。这些点数仅适用于该页。原稿的标题系普通文本框，不能把结果归给 PowerPoint 的占位符算法。

### 换程序另存，哪些编辑能力真的留下了

让 Impress 将 B 另存为另一份 `roundtrip/B.pptx`。从磁盘重开，脚本将“校对小组”改为“校对二组”，再次保存到 `reedit.pptx`并重新渲染。署名在，角度仍为 355°，红色仍可见，第 2 页有一张原生表格，讲者备注正文还在。备注页码字段中的缓存文本从“2”变成“&lt;编号&gt;”，未测放映时的页码。标题、署名编号从 7、14 变为 25、32。对象名仍含原来的短标题和“值班编辑”，可见正文已经改变。按旧名字猜正文和永久沿用旧编号都有问题。

| 第 4 页线图的检查 | 直接编辑的 B | Impress 另存 B |
| --- | --- | --- |
| 果铃读取 | 对象 8，近湾 90、95，外岛 50、60 | 对象 111，同样两组值 |
| 文件中的来源 | 内嵌工作簿存在，近湾引用 `Sheet1!$B$2:$B$3` | 内嵌工作簿和 `externalData` 消失，近湾引用变成 `0`，数值缓存还在 |
| 用果铃把近湾第二点改成 94 | 在内存中保存、重新解析后图表点和 B3 均为 94，外岛未变 | 同一操作返回“图表数据引用不是本地连续单行或单列范围，原件未修改” |

这是[发现引用改变后追加的验证](../evidence/products/chart-followup.md)。脚本每份各运行一次，先用 `inspectPptx` 找当前对象，再走 `editPptx` → `editChartValue`，没有把测试值写回作品。见[代码](../evidence/products/chart-followup.ts)与[读取和修改回执](../evidence/products/chart-followup.json)。失败发生在果铃对这份另存本的指定改点路径，不能推论所有编辑器都改不了，也不能推论查看 PDF 会破坏源文件。**交付时保留 B 作为复编稿。需要预览就让转换器读取副本，避免用它另存的文件覆盖母稿。**

### 公开播放器里的两个加号

**浏览器实测**　从 Genially [官方模板页](https://genially.com/template/basic-interactive-dashboard/)进入 [Basic Interactive Dashboard](https://view.genially.com/636a72376ea0760012d803a4?cache=true)。在匿名桌面会话中用 Playwright CLI 0.1.26，1280 × 720，单页，首屏可见六枚“＋”。两处实际操作如下。

1. 点左上 40% 区的“＋”。黑色提示盖住部分原信息，内容是如何介绍项目愿景。鼠标移到页首，提示消失，回到同一仪表盘。
2. 移到柱图上方的“＋”，尚未按下就出现另一段有关用动态内容讲故事的提示。点击后仍见此提示，移离后也消失。两段无法通过这两次操作留在画面上对照。

这只证明了模板中的临时解释。尚未测试触屏、键盘、编辑器、付费离线包或 PDF。模板演示使用占位文案，不能据此评判最终教学内容。**迁移推断**　雾港可以把“准点率的分母是什么”做成临时帮助。两封电报需要读者交叉比较，应使用可回看的展开状态，并把入口写成“拆近湾电报”“拆外岛电报”。即使都画成加号，也要让人知道哪一项会带来哪份证据。

## 七款产品

以下为**官方文档**可支持的操作范围。每款均套入上面的同一页，假设从空白或给定材料起稿、保文选版、换题头、保留署名，再把文件交给下一位编辑。各产品实际排出的 37 字标题和接手耗时都未知。

### 从空白到首稿，先决定哪些内容允许改写

| 产品与版本口径 | 生成或组装第一版，选择变化的范围 | 放到雾港任务里，保住什么 |
| --- | --- | --- |
| Gamma 5，旧稿仍可能用 Classic | [可从提示、原文或导入开始](https://help.gamma.app/en/articles/7838093-how-do-i-create-a-new-presentation-document-or-webpage-in-gamma)。[新版网格预设](https://help.gamma.app/en/articles/17572896-how-do-grids-and-freeform-editing-work-in-gamma)让正文按序重排，自由框可旋转并独立定位。 | 比较全宽题头与左右分区，署名可独立摆放。单块转自由框后不能直接转换回去，需及时撤销或还原旧版。网格变化后要看署名是否仍对着正确的提问。 |
| Canva，开发者 SDK 文档 | 从[品牌模板创建可编辑设计](https://www.canva.dev/docs/apps/mcp/tools/create-design-from-brand-template/)。[Autofill](https://www.canva.dev/docs/apps/mcp/tools/autofill-design/) 可读取字段后填入模板或现有设计，区分新稿与原位更新。该能力列出 Pro、Business、Enterprise。 | 有人改过署名时，从当前设计改标题比重新填空白模板更合适。[局部事务](https://www.canva.dev/docs/apps/mcp/tools/perform-editing-operations/)按页和元素编辑，提交前有草稿，示例包含逐项结果及缩略图。响应式页另有查找替换要求。未实调接口。 |
| Beautiful.ai，Slide AI 文档更新于 2026-03-26 | [单页探索多个 Smart Slide 方案](https://support.beautiful.ai/hc/en-us/articles/43350069148557-Create-and-Edit-your-Slides-with-Slide-AI)。可以回到初始提纲，也可以从当前页出发，保留原文另有选项。 | 选当前页并保留原文才能明确表达这次意图。文字不变仍需看署名位置。要手调可[转 Classic](https://support.beautiful.ai/hc/en-us/articles/360060075332-How-Do-I-Convert-My-Slide-to-a-Classic-Slide)，需 Pro、Team 或 Enterprise，转换后脱离原智能排布规则。 |
| Figma Slides 与 Figma Design，在线帮助 | [Slides 可混用不同模板中的版式](https://help.figma.com/hc/en-us/articles/26621828788631-Find-and-use-slide-deck-templates)。另看 Design 的[组件属性](https://help.figma.com/hc/en-us/articles/8883757553943-Edit-instances-with-component-properties)与[切换实例规则](https://help.figma.com/hc/en-us/articles/360039150733-Apply-changes-to-instances)。 | Design 以同名图层匹配文本修改，变体间其他属性还看原值是否相同。署名文字、颜色和位置分开核对。这里借用 Design 机制，未声称切换 Slides 模板遵循同样逻辑。 |
| Genially，在线新编辑器 | [空白画布或模板起稿](https://help.genially.com/en_us/how-to-start-creating-with-genially-SJNVcDSni)。[复制元素保留动作，锁定防误移](https://help.genially.com/en_us/how-to-edit-elements-in-genially-HyENsDS3i)，可[复制整作](https://help.genially.com/en_us/how-to-duplicate-a-genially-H1CrowSni)比较。 | 署名锁定只说明防移动。换掉近湾与外岛文字后，要分别点击确认复制来的动作仍指向正确电报。还需分清[编辑器自动保存和发布更新](https://help.genially.com/en_us/how-to-publish-changes-in-genially-HkJAcHNskl)。 |
| PowerPoint，Microsoft 365，部分版式命令也见 2024、2021 | 用[设计器](https://support.microsoft.com/zh-cn/powerpoint/create-professional-slide-layouts-with-designer)比较建议，或在[主题版式](https://support.microsoft.com/zh-cn/powerpoint/training/apply-a-slide-layout)中选题头和并排比较页。 | 重置能恢复布局并留住内容。保留署名文字和保留排版是两件事。只换题头时优先直接改当前文本框，不重置整页。 |
| [Keynote 15.4，Mac 指南](https://support.apple.com/guide/keynote/welcome/mac) | [主题布局与占位符标记](https://support.apple.com/zh-cn/guide/keynote/tan7a2b69972/mac)决定跨布局内容去向。普通布局图文可能成为背景，页内要改的内容应设为占位符。 | [重新应用布局](https://support.apple.com/en-euro/guide/keynote/tan584189747/mac)能留下内容，同时恢复占位符默认位置、样式和显隐。不能把手调过的印章视为必然保留。 |

### 换长中文，再到目标格式继续编辑

| 产品 | 长句放不下时 | 导出和复编的边界 |
| --- | --- | --- |
| Gamma 5 | [固定 16∶9 页面](https://help.gamma.app/en/articles/17572896-how-do-grids-and-freeform-editing-work-in-gamma)先缩放，仍可溢出并提示修复，可拆页。流式卡片向下长。若上下证据须同期可见，拆页将改变任务。 | [形状能按原生对象导出](https://help.gamma.app/en/articles/16951068-what-are-shapes-and-how-do-i-use-them)，[表格可编辑、备注可带出，但不提供对应 PPT 母版布局](https://help.gamma.app/en/articles/8022861-what-s-the-easiest-way-to-export-my-gamma)。[外观排错说明](https://help.gamma.app/en/articles/15939201-why-doesn-t-my-exported-pdf-or-powerpoint-match-what-i-see-in-gamma)以演示态为准。能改一页仍未证明可批量换母版。 |
| Canva | [resize-design](https://www.canva.dev/docs/apps/mcp/tools/resize-design/)改画布、重排并另建副本。它不处理单个文本框。字段填充成功后看标题与分隔线相交处。 | [导出接口](https://www.canva.dev/docs/apps/rest-apis/reference/exports/create-design-export-job/)列有 PPTX，未见该接口承诺所有标题、图表关系和动作在 PowerPoint 保真。若按季度改稿，保留可编辑源设计。 |
| Beautiful.ai | [表格有自动字号](https://support.beautiful.ai/hc/en-us/articles/360021565092-Formatting-your-table)，不能外推为任意中文题头都有同样的保底效果。长题头先比较保文布局，再局部排。 | [官方区分可编辑 PowerPoint 与图片 PowerPoint](https://support.beautiful.ai/hc/en-us/articles/30629528652685-Exporting-your-slides-and-presentations)。可编辑导出含备注，属付费功能，外部导出会失去本平台动画和转场。依赖点击揭晓时应实际播放。 |
| Figma | Design 的[自动布局](https://help.figma.com/hc/en-us/articles/360040451373-Guide-to-auto-layout-in-Figma)按轴配置包裹、填充和固定尺寸。正文框长高并不能让固定画板也自动容纳。 | [Slides 导出](https://help.figma.com/hc/en-us/articles/24848334599447-Export-from-Figma-Slides)可选可编辑等效对象或将形状和图像转位图。实时互动和代码块仍会静态化，渐变改纯色，缺字体会替换。 |
| Genially | [滚动文本块](https://help.genially.com/en_us/how-to-add-scrollable-text-in-genially-ryjgR2Czl)能容纳长说明。文档明确提示下载、PDF 和打印时超框内容可能被裁掉。关键信息应在首屏可见。 | [互动 PDF](https://help.genially.com/en_us/how-to-download-a-genially-as-an-interactive-pdf-HkOUqvH3j)将弹窗变成独立页面，“返回”快捷方式会到第一页。[离线 Viewer](https://help.genially.com/en_us/how-to-download-a-creation-to-view-it-offline-with-genially-viewer-SknnkxbyMl)支持交互但不含隐藏页，联网资源另计。这些是付费观看交付路径，复编应另留源稿。 |
| PowerPoint | [形状文本框](https://support.microsoft.com/zh-cn/office/graphics-visuals/format-object-text-box-pane)可保持原状、缩字或撑高形状。[正文占位符](https://support.microsoft.com/zh-cn/powerpoint/split-body-text-between-two-slides)部分场景还可拆页或分栏。不能把正文拆页选项当成任意题头的自动修复。 | [普通演示文稿和图片演示文稿都可以叫 .pptx](https://support.microsoft.com/zh-cn/powerpoint/file-formats-that-are-supported-in-powerpoint)。至少重开改一处真正要维护的内容。图表用“改一个点”检查，单凭能选中对象无法判断。 |
| Keynote | [默认双控制柄文本占位符](https://support.apple.com/zh-cn/guide/keynote/tan7a2b69972/mac)可随框调字体。需要手调字号时，先恢复成八控制柄文本框。 | [可以打开、编辑并保存 PPTX](https://support.apple.com/zh-cn/guide/keynote/tan72232b56/mac)。[兼容性表](https://www.apple.com/keynote/compatibility/)说明导入时鼠标悬停与点击会映射到轻点，SmartArt 作为形状导入。这里证据方向是 PPTX 导入 Keynote，不据此判断反向导出。 |

### 四个用户反例怎样改变判断

- **长尾文字。** [Canva 用户，2026-04-02](https://www.reddit.com/r/canva/comments/1sa9o6u/bulk_create_and_text_size/)遇到批量填入后少数长句折到第二行。若统一按最长句缩字，大部分短句会不好看。它反驳的是一刀切的字号策略，不能据此断言 API 缺少某功能。
- **往返后出现旧值。** [Figma 论坛，2026-09-18 发帖，11-24 追加复现](https://forum.figma.com/report-a-problem-6/overrides-on-instances-inside-instances-get-reset-inconsistantly-58140)描述子组件在不同父变体下切换，再切回时出现旧选择。若果铃今后提供往返切版，值得测“改署名 → 换版 → 再改 → 换回”，只测第一跳容易漏掉此类问题。
- **可编辑的接手成本。** [Gamma 使用者，2026-08-27](https://www.reddit.com/r/AIToolBench/comments/1vzxwwq/what_do_you_actually_do_when_a_client_wants_the/)为客户交季度更新稿，报告导出后需花时间整理文本框。没有文件、版本或独立复现，不能套到 Gamma 5 当前实现。可借用的验收任务是让接手人真改一季数据。
- **字体名一致也可能显示不同。** [微软中文社区，2024-12-25](https://learn.microsoft.com/zh-cn/answers/questions/2136747/ppt)报告 Windows 11、Office LTSC 2021 上部分微软雅黑文本异常，同文件在别的电脑正常。根因未定。跨机交付若实际遇到异常，先比对具体页面和文本框，避免直接全稿替换字体。

## 果铃接入建议

源码按 2026-12-13 的工作树 `e2e65ee5` 查阅，含其他开发者进行中的修改。下列建议没有改动产品或 Skill。避免为了复刻厂商流程增加常驻步骤。

| 失败与责任 | 已有能力、最小接入点 | 试一次就能证伪的检查 |
| --- | --- | --- |
| 选版丢署名，或模型顺手把待审句改成正确结论 | 作者决定原文是否可以改写。母稿改编从现稿复制，只填本次看到的字段。[整课与单页替换](../../../../src/core/course/courseProductivityEdits.ts)中的 `planCourseTemplateFieldEdits`、`pageRemix` 已核对原文和富文本属性，[工具入口](../../../../src/core/tools/DocumentToolGateway.ts)已有 `surface.remix.inspect` 与 `course.productivity`。先用它们，无须加一套占位符语言。 | 在两页写入同名“编辑手记”，只换其中一页的题头。检查另一页、印章、待审句末尾是否保留。若用户刚改过同一字段，重新读取当前内容再决定。 |
| 软件确认替换，肉眼看到文字压线 | `pageRemix` 的 `capacity` 给出外框尺寸。它没有保证新文案装得下。[原生自动尺寸](../../../../src/core/tools/nativeTextLayout.ts)和[画布测量](../../../../src/core/tools/prepareNativeTextFrame.ts)处理特定自动伸展场景。固定框若已出现问题，可针对受影响对象给出实测越界位置和相邻内容局部图，作者决定断句、缩短还是另排。PPTX 另看目标渲染，不能把 GLX 测量当成交付截图。 | 让 A 暴露上下压线，B 两行完整。若固定框只按字数报警，或擅自缩小所有标题，这个建议尚未达到目的。 |
| 另存后使用旧编号，改字可以，改图表失败 | [对象与版本定位](../../../../src/main/workbench/office/resolveOfficeEdit.ts)已配合[原生对象读写](../../../../src/main/workbench/office/pptxContent.ts)使用。交接新文件时重新 `office.inspect`，从当次结果取对象。原图表读取有 `embeddedWorkbook`，[改数实现](../../../../src/main/workbench/office/pptxAdvanced.ts)还会分辨单元格引用和字面值。需要改数据时，复用该处具体诊断，告诉作者可回到含工作簿的源稿。不能一概拒绝无工作簿的图表。 | 用本页两份 B 的内存副本把近湾 95 改为 94。能走通时读缓存及对应 B3，失败时指出不能定位的源引用。不要把重建数据或换图当成普通改点的默认补救。 |
| 展示文件可看，读者却不能回看证据或提交判断 | 先由作者决定本次交付需要运行还是放映。[PPTX 导出器](../../../../src/renderer/export/course/buildCoursePptx.ts)已有静态填写区、组件快照和导出警告。把相关警告带入交接说明。需要交互的任务保留 GLX 及已验离线版本，演讲可另排停页和揭晓。 | 在实际交付物里分别执行一次判断、两次揭示、一次回看。如果只保留静态版，说明哪一步改由主持人完成。 |

**建议给常用入口的短提示**　沿用当前稿，只改委托指定的对象。文字明显变长时看改动处和邻近内容，交接时用目标文件试改下一位接手人最可能改的那一项。

做自然语言属性编辑看[整句替换与 PDF 反例](layout.md)，设计揭示和数据反馈看[交互与图形](interaction.md)，制作可运行交付物看[GLX 操作示例](../05-glx.md)。本轮只借鉴公开的操作机制，未复制厂商模板、字体或代码，未核验任何模板的商用再分发授权。各产品订阅资格以所链功能页面为限，未进行费用或耗时排名。

## 复现与成本

[预登记](../evidence/products/plan.md) · [本地脚本](../evidence/products/probe.py) · [起点与 A](../evidence/products/A.json) · [B](../evidence/products/B.json) · [往返重开](../evidence/products/reopen.json) · [图表追查](../evidence/products/chart-followup.json)

本次大文件留在本机 `output/q13/products/`，上方原件与结果图可随文档查看。重新生成时在仓库根目录执行以下 PowerShell。使用含中文字体的 Windows、已安装的 `soffice.com`、`pdftoppm`、Python 3.13、Node 24 与仓库依赖。脚本按相对路径读取已有十一幕母稿，所有写入留在新目录。不同字体和版本可能改变断行。A 若在本机没有问题，按原计划停在 A，记录环境差异。若要重放已发生的另存反例，继续 B 和后两步。

```powershell
$work = "output/q13/products-repro-$(Get-Date -Format yyyyMMdd-HHmmss)"
New-Item -ItemType Directory -Path $work | Out-Null
$src = 'docs/creative-production/quality/evidence/products'
Copy-Item -LiteralPath "$src/probe.py","$src/chart-followup.ts" -Destination $work
Push-Location $work
python -X utf8 probe.py A
# 对照 signed.png 与 A.png，确认上下线，再按需继续
python -X utf8 probe.py B
# 看 B.png，再检查同格式另存和图表编辑
python -X utf8 probe.py reopen
../../../node_modules/.bin/tsx.cmd chart-followup.ts
Pop-Location
```

2026-12-13 上海时间 15:35:52 开始。公开浏览器 15:38–15:40，首个命令的附加查询参数被 Windows 命令行截短，实际打开的地址已写在上文，仍是同一官方样例。起点及 A 合计 55.75 秒，B 25.96 秒，另存、再编辑和渲染 51.29 秒，图表两份内存验证合计 0.94 秒。这些读写耗时包含工具工作，图表脚本只计 Node 进程内执行时间，均未计创作模型生成速度。1 名研究子智能体在主任务内并行执行，含查阅、一次指定排版修订、追加反例和报告核对共约 13 分钟。没有真人受试者和新增付费调用。
