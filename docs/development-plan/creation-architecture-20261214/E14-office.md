[返回研究总览](README.md) · [画布操作](E02-canvas.md) · [主创与软件的分工](E04-authoring.md) · [前次 Excel 提案](../component-evolution-20261213/excel.md)

# E14　把一份 Excel 算台变成四个可独立编辑的网页对象

**建议保留 Office 原格式编辑和现有计算通路。HTML 优先补一项能力，让选中的原数或公式结果同时供表格、图形、标题片段和交互取用。** 四个对象各自排版，一次取数，一次切换。制作一份工作簿时直接交付 XLSX。制作网页时，读者不需要安装 Office。只有作者确实要持续维护整本工作簿，才让作者工程持有工作簿副本，或显式连接外部工作簿。

**最值得先做的是把数字的含义、来源与显示分开。** 这能让软件发现把“少 35 班”误用为“下降 35 个百分点”的绑定，还可以主动找出一班之差就翻转结论的地方。直接换一个电子表格编辑器解决不了这两个问题。也无需为此先实现全套 Excel 兼容。

本篇于 2026-12-14 只读核对本地工作区（读取时 HEAD 为 `cf2f68dce`）、既有 XLSX 包内 XML、留存读数、上游源码与正式文档。下文区分**原件事实、历史实测、源码能做的事和拟议方案**。未新建作品、运行应用、调用模型试作或做引擎对跑。上游源码按链接所列版本，不推断本机已装相同构建。

## 1　先看用户要完成的一次操作

> 用这份值班算台做一页夜报。能改外岛班次，看什么时候保不住四月的准点班数。标题要短，放大一班之差。表格和图我还要自己挪。

### 原件里有什么

只读查看[《雾港夜报·值班算台.xlsx》](../../creative-production/editions/2026-12-13/雾港夜报·值班算台.xlsx)四张表的单元格、公式与保存值。以下地址属于这份原件，换一本表不能照搬。原始数据为教学虚构。

| 原位置 | 文件内的含义 | 作品应怎样消费 |
|---|---|---|
| 分线底账 C6:D9 | 四月近湾 180/200、外岛 40/80，五月近湾 95/100、外岛 108/180，分子是准点班数 | 原始记录，试排不动。按月和航线识别，排班占比与准点率分列 |
| 分线底账 B14、C14、D14、G14 | 外岛准点率 0.5 → 0.6，D14 的公式已乘 100，缓存约 10。G14 是外岛开行占比的变化，约 +35.71 个百分点 | 比率格式化成 50%、60%。D14 直接以百分点展示，不能再乘 100。G14 不可代替 D14 |
| 校样 C7:C9、F7:F8 | 实绩准点数 220 → 203，少 17 班。全港准点率约 78.57% → 72.50% | 分母为各月开行数，本例都是 280。总体下降约 6.07 个百分点。不能平均两条线的比率 |
| 调度桌 C5、E5、H5 | 外岛开行假设，初值 140。总班数 280 来自四月，H5 判定是否为允许范围内的整数 | 只让读者改假设。无效输入时原表 A14:C14 会回看四月，界面应显示“回看四月”，不能仍标作试排 |
| 调度桌 G5、C8、E8、G8 | 近湾开行、预计准点班数、预计准点率、相对四月多或少的班数。初值依次为 140、217、0.775、−3 | 由同一次计算同时给表、图、标题和反馈。保留“预计”，允许小数 |
| 调度桌 A16、C19、D19 | 每增调一班的影响为 −0.35 班。临界值为 131。D19 还处理同率、无交点、须至少达到某班数等分支 | 可以优先展示临界前后两档。不能把“不超过 131”写成所有批次通用的结论 |
| 核稿单 G7、C18、C19，校样 A11 | G7 是一种分解中换排班的 −35 **班**。C18 是带条件的标题建议。C19 是手写定稿。A11 是普通提问 | 三种文字分别处理。更换数据可更新建议，手写定稿保留，旧问题只提示复核 |

[历史基线](../quality-research-20261213/BASELINE.md#L33)记录某稿五组试算通过后，速览仍把外岛准点率 50% → 60% 写成下降 35 个百分点。[反向改题](../quality-research-20261213/BASELINE.md#L11)又留下旧问题。文件中确实存在 −35 班，但没有证据证明模型具体从哪个格子抄错。**改造目标应覆盖读数、单位、比较对象和关联文案。单测计算函数只能覆盖其中一段。**

### 推演同一页的四种表现

下表按原公式独立代入，便于检查设计。原件只存初始输入。131、132 的预期结果也见[原作品说明](../../creative-production/editions/2026-12-13/README.md)。没有在新播放器里跑过这条联动。

| 外岛试排（班） | 近湾试排（班） | 预计准点（班） | 比四月实绩（班） | 标题中随数变化的片段 |
|---:|---:|---:|---:|---|
| 140 | 140 | 217.00 | −3.00 | 预计少 3.00 班 |
| 131 | 149 | 220.15 | +0.15 | 预计多 0.15 班 |
| 132 | 148 | 219.80 | −0.20 | 预计少 0.20 班 |

本例可用 `(280 − 外岛班数) × 0.95 + 外岛班数 × 0.60` 独立核算。**产品直接消费工作簿结果。** 这条式子只用来解释预期，不在网页再写一份。若先四舍五入到整班，后两档都显示 220，已无法回答用户的问题。

1. **表格**同时列出实际和试排，允许编辑列名、宽度、字体、边线、显示精度。输入格和公式结果视觉可分。双击结果可定位公式及相关输入，不把 219.80 回填进 C8。
2. **图形**以 G8 的零点表示“达到四月实绩”，左右标出差额。保留原数标签、基准和单位。固定本次比较的轴尺度，避免切换时正负条看似一样长。作者可以自由移动整个图，在图内拖注释。分类顺序、轴范围、数据值各有独立操作。
3. **标题**把“只调一班”做成作者可原位改写的引题，将“预计多／少／持平 + 数字 + 班”作为同一受数据驱动的短语。按原值判断方向，按作者精度显示。遇到“少 0.00”主动增加位数或用“差额小于 0.01 班”，不可偷偷改判相等。手写文字与数据同时变化时只更新已关联片段。
4. **互动**先让读者选临界前后两档，或回到初值。表和图选中同一档，键盘切换和点击结果相同。选择 131 后再加一班，强调变化量 −0.35 班和相对四月的 −0.20 班是两个基准。交互脚本只拿这次获准公开的数据，不能借此打开整本工作簿。

这里能放大主创能力的细节是**软件可从允许的结果里发现相邻档的符号变化，并把关键两档和依据递给作者**。若已有 C19、D19，就沿用原表含义。只有离散全量结果时，才逐对找交点。多次翻转就列出多段，不能假设单调。找不到翻转不造故事。模型仍决定讲哪一段、怎样组织戏剧性和如何下标题。无需它主动寻找“临界值分析”工具、查函数名、登记格子 ID、写同步回调或再造一份计算模型。

## 2　现有果铃已做到哪里

| 用户动作 | 真实执行位置 | 当前能依赖的事实与断点 |
|---|---|---|
| 在 Excel 网格点选并输入 | [XlsxFileEditor](../../../src/renderer/documentFiles/office/XlsxFileEditor.tsx#L39) 的本地 drafts 和 [commit](../../../src/renderer/documentFiles/office/XlsxFileEditor.tsx#L155)，[材料引用](../../../src/renderer/workbench/composerFileReferences.ts#L80) | 能选工作簿、工作表或单元格给助手。尚在输入的文字可早于共同草稿。取选区时先完成当前格的编辑，失败则保留输入并指出位置，不能退回磁盘旧数 |
| 人或 AI 改一格，期间另一人又改了标题 | [OfficeFileService.stageContent](../../../src/main/workbench/office/OfficeFileService.ts#L351)、[mergeOfficeContent](../../../src/main/workbench/office/officeDraftMerge.ts#L302)、[saveWorking](../../../src/main/workbench/office/OfficeFileService.ts#L207)、[moveHistory](../../../src/main/workbench/office/OfficeFileService.ts#L460) | 主进程将基稿、提议和最新草稿合并，基于合并后的网格重算，检查版本后进入草稿历史。草稿更新与写盘有不同结果。已有版本冲突处理值得留用，不能据此承诺两个独立文件一次原子保存 |
| 修改了计算输入 | [applyOfficeContent](../../../src/main/workbench/office/OfficeContentService.ts#L14) 对比 [xlsxCalculationInputs](../../../src/main/workbench/office/xlsxCalculationInputs.ts)，再进入 [recalculateXlsx](../../../src/main/workbench/office/xlsxContent.ts#L754) | 输入投影考虑公式、常量、名称、隐藏行、筛选、设置等。普通改列宽不会仅为刷新画面触发重算。原件数据、样式、关系仍由 OOXML 包维护。新建和编辑也有不同的自动尺寸策略 |
| 让工作簿重算 | [calculateXlsxHeadless](../../../src/main/workbench/office/xlsxHeadlessCalculation.ts#L39)、[共享公式读取](../../../src/main/workbench/office/xlsxFormulaReader.ts)、[回写缓存与重算标志](../../../src/main/workbench/office/xlsxContent.ts#L810) | Node 内把所需计算数据交给 Univer，处理 1900/1904 日期系、名称与部分隐藏行语义。对不支持的引用、上下文、迭代、溢出等返回诊断。当前整簿完整性判断失败会保留公式、清除公式缓存。完成重算也可能有真实错误格。还会设置自动计算、打开重算等标志，不能以“已保存”断言以后 Excel 打开数值必然相同 |
| 让助手试一个数 | [office.inspect 的 trial](../../../src/core/tools/OfficeContentTools.ts#L13) → [传入观察到的字节](../../../src/main/workbench/execution/AgentFileService.ts#L489) → [trialXlsx](../../../src/main/workbench/office/xlsxTrial.ts#L22) | 只改工作线程副本，不写草稿、历史或原件。输入和所取输出按一个工作表寻址，公式本身可依赖其他表。before 为文件缓存。同值输入可跳过重算并给出 trial-unchanged，公式 after 可能为空。不能把这一入口循环调用当批量试算实现 |
| 从选区做原生图，随后改数 | [chartXml](../../../src/main/workbench/office/xlsxChartWriter.ts#L28)、[inspectXlsxCharts](../../../src/main/workbench/office/xlsxChartInspection.ts#L55)、[XlsxChartPanel](../../../src/renderer/documentFiles/office/XlsxChartPanel.tsx#L12) | 新图的系列直接指工作表区域，不另造值缓存。预览区用来源和当前值生成图与表，引用失效或缺少公式结果时不盗用旧图缓存。这是可复用的局部设计。创建入口限制 1–200 行数据、1–20 个系列，不能外推为任意 Excel 图完整兼容 |
| 改图后刷新讲稿 | [pptxChartLinks](../../../src/main/workbench/office/pptxChartLinks.ts#L164)、[图表编辑](../../../src/main/workbench/office/pptxAdvanced.ts#L178) | 指定 linked 时，结合来源、引用和上次展示值刷新相关文字。只改过文字样式可继续跟随，手写数字保留并提示。触发来自果铃改图，外部改完 PPT 不会自动广播给 GLX |
| 把数放进 GLX 再导出 | [表格字段](../../../src/components/table/data.ts#L6)、[图点定义](../../../src/components/chart/data.ts#L6)、[图表输出](../../../src/components/chart/output.ts#L6)、[PPT 输出](../../../src/renderer/export/componentPlatform/pptx/drawings.ts#L128) | 表格有行列格身份，值主要是文字或富文本。图点接受有限数字。专业输出能生成语义系列。尚缺取同一来源的步骤，不能把“可把数写进图”算作“改一处四处跟随” |
| 离线发布后改输入 | [状态订阅](../../../src/player/components/ComponentRuntimeWorld.ts#L1150)、[静态编译判断](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L54)、[发布实例与演示覆盖](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L215) | 已有运行状态与更新机制。普通文本可能被静态编译。如果只改编辑器，标题会在成品冻结。只清理基础实例的作者数据，演示状态覆盖仍可能带出原件定位或未选原数 |

**历史实测可复用的范围。** [晨练日志](../../creative-production/quality/round3/excel/README.md)的 [Excel 读数](../../creative-production/quality/round3/excel/excel.json)、[果铃回写](../../creative-production/quality/round3/excel/workbench.json)和[返还件读数](../../creative-production/quality/round3/excel/return.json)记录了 Excel 16.0 Build 20625 和源码服务之间 10 → 15 → 10 分钟往返。达标天数 6 → 3 → 6，首日差额 +2 → −3 → +2，Excel 写回共享公式仍能读取。[讲稿实测](../../creative-production/quality/round3/links/README.md)中图值 5 → 8 后标题总数 18 → 21，手写 99 和移动后的斜体标题保留。两条证据分别覆盖**工作簿往返**与**局部文字保护**，均未证明跨 GLX 联动、实际安装包、WPS 或全部公式兼容。[当前状态](../CURRENT_STATUS.md#L13)也保留实机边界。

## 3　四种引擎各能接手哪一步

先用相同问题判断。能否定位到**这一份工作簿的这张表、这一处格子**？改数后何时读到新值？谁负责保存原格式？是否适合交给离线读者？

| 路线 | 实例与编辑 | 计算及保存 | 取舍 |
|---|---|---|---|
| 现有 OOXML 局部编辑 + Univer 计算 | 果铃工作版本、表和格子。内部投影使用独立 workbook ID | 保留 OOXML 包，计算后写缓存，原件保存沿用文件服务 | **优先延续。** 覆盖已有任务，代价是处理局部格式、公式语义和缓存失效。复杂外链、透视刷新不能承诺 |
| ONLYOFFICE Docs | 一个共同编辑会话中的活动工作簿，按表和范围定位 | 文档服务负责共同编辑和生成文件，宿主接保存回调 | 有多人在线全稿编辑需求时再评估。承担服务部署、版本协调和授权成本，不随每个单页打包 |
| LibreOfficeKit 与 UNO | 前者提供视图、选区和命令，后者提供可读写文档模型 | Calc 可在副本重算，用格式过滤器另存 | 适合作为已有安装环境中的兼容工具。分块编辑、完整组件和格式转换成本高，不用作通用 HTML 画布 |
| SpreadJS | 工作表、区域到对象属性的双向绑定，浏览器侧网格 | 能在前端计算、导入导出，JSON 可保留绑定源 | 作者明确需要完整网页表格应用时有竞争力。引入商业运行库和格式往返验证。只改一个选择器收益小 |

### 3.1　Univer 的计算值得留，文件转换可独立决策

当前 [package.json](../../../package.json#L102) 固定 `1.3.1`。同版本 [FRange.setValue](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/sheets/src/facade/f-range.ts#L1351-L1366) 将 `unitId`、`subUnitId`、范围和值送入命令。读取时 [getValue、getDisplayValue](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/sheets/src/facade/f-range.ts#L512-L569) 和 [getFormula](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/sheets/src/facade/f-range.ts#L892) 分开。多份工作簿同时存在时，可以显式指向目标。当前果铃每次投影生成新的随机 unitId，不能把它当成冷开后仍有效的来源 ID。

[executeCalculation](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/engine-formula/src/facade/f-formula.ts#L144-L146) 发出强制计算命令。[onCalculationResultApplied](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/engine-formula/src/facade/f-formula.ts#L215-L235) 等待模型应用结果。继续追到 [waitForLatestApplied](https://github.com/dream-num/univer/blob/c6178bb0aae5b6d13aaadedbb87639a332d3f5e4/packages/engine-formula/src/services/formula/formula-calculation-session.service.ts#L202-L319)，它复查最新会话，并在已有初始化、未启动新一轮等条件下允许等待正常结束。**等待返回本身不能证明指定输入真的产生了新结果。** 单实例批量复用时应顺序改值、观察本轮结果、读取目标格与错误，随后才换档。并发写入后各自等待“最新”有把多档都记成最后一档的风险。

另须区分 [开源核心 Apache-2.0](https://github.com/dream-num/univer)、[跨工作簿公式及外部链接资源](https://docs.univer.ai/zh-CN/guides/sheets/features/core/formula)和[官方导入导出链路](https://docs.univer.ai/zh-CN/server/import-export)。后者文档说明快照模式也依赖转换后端和 Pro 模块。果铃当前只把计算所需数据交给核心插件，`workbook.save()` 返回模型快照，原 XLSX 由自己的包写入器处理。若改为全量转换，需要逐项重新证明共享公式、图表、格式、未知部件与原件关系的往返，不能从“支持 XLSX”直接跳到替换。

### 3.2　ONLYOFFICE 的强项在完整编辑会话

[SDKJS 的 Api.GetSheet](https://github.com/ONLYOFFICE/sdkjs/blob/9d2138866d929be32f1d107e8b5bfae36156e097/cell/apiBuilder.js#L1080) 与 [ApiWorksheet.GetRange](https://github.com/ONLYOFFICE/sdkjs/blob/9d2138866d929be32f1d107e8b5bfae36156e097/cell/apiBuilder.js#L9709) 可定位选区。[ApiRange.SetValue](https://github.com/ONLYOFFICE/sdkjs/blob/9d2138866d929be32f1d107e8b5bfae36156e097/cell/apiBuilder.js#L11501-L11580) 经解析写值，处理合并格、清缓存和 `onWorksheetChange`。[GetValue2](https://github.com/ONLYOFFICE/sdkjs/blob/9d2138866d929be32f1d107e8b5bfae36156e097/cell/apiBuilder.js#L11636-L11676) 读取无格式值。选区变化只告诉宿主哪里需重读。看见输入事件时，求和结果可能尚未可读。

一个具体版本差异值得注意。[API 总表](https://api.onlyoffice.com/docs/office-api/usage-api/spreadsheet-api/Api)把 `RecalculateAllFormulas` 列为布尔返回。所查 [SDKJS 实现](https://github.com/ONLYOFFICE/sdkjs/blob/9d2138866d929be32f1d107e8b5bfae36156e097/cell/apiBuilder.js#L7883-L7989)遍历公式并比较新旧值，可调用日志函数，函数体末尾未见布尔返回。相邻的 `Api.Calculate` 调用依赖引擎的 `forceCalculate()`，注释标明自 10.0.0 提供，`Redraw` 只重绘。若接入，应按实际目标版本读取指定输出，不把重绘、方法名或布尔返回当作外部数据更新证明。

外围宿主的 [Automation API](https://api.onlyoffice.com/docs/docs-api/usage-api/automation-api) 需要额外付费的 Docs Developer 能力。编辑器销毁后旧 connector 的回调可能不回来。[开源 SDKJS](https://github.com/ONLYOFFICE/sdkjs) 标示 AGPL-3.0，不能据此推断所有自动化入口已经可用。[保存回调](https://api.onlyoffice.com/docs/docs-api/usage-api/callback-handler)区分待保存的状态 2、编辑中强制保存的状态 6 及失败。宿主仍需取回对应文件并持久化。若将来采用，应让文档会话独占该工作簿版本，回调带回的成果进入现有文件服务，禁止另一套草稿同步覆写。只为拿四个格子就部署共同编辑服务，成本与收益不匹配。

### 3.3　LibreOfficeKit 的可见位置和 UNO 的数据地址分工不同

[官方说明](https://docs.libreoffice.org/libreofficekit.html)将分块渲染列为实验接口。[LibreOfficeKit.hxx](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/include/LibreOfficeKit/LibreOfficeKit.hxx#L55-L78) 中 `saveAs` 位于稳定区，交互功能受 `LOK_USE_UNSTABLE_API` 等条件控制。初始化后可发送 [postUnoCommand](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/include/LibreOfficeKit/LibreOfficeKit.hxx#L337)，接收[单元格游标、公式](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/include/LibreOfficeKit/LibreOfficeKitEnums.h#L323-L347)和[地址回调](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/include/LibreOfficeKit/LibreOfficeKitEnums.h#L582)。[doc_getCommandValues](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/desktop/source/lib/init.cxx#L6879-L6896)针对 `.uno:CellCursor` 获取视图游标信息。可据此定位人当前点选的格子。页面像素变化本身没有提供数据依赖关系。

只要计算值时，直接沿 UNO 模型更合适。[ScCellObj](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/sc/source/ui/unoobj/cellsuno.cxx#L6045-L6068) 区分公式与数值读写，[XCell](https://api.libreoffice.org/docs/idl/ref/interfacecom_1_1sun_1_1star_1_1table_1_1XCell.html) 说明文本格读 `getValue()` 也会返回 0。须连同单元格类型、结果类型、文本与错误一起取。[ScModelObj.calculate / calculateAll](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/sc/source/ui/unoobj/docuno.cxx#L3048-L3069) 分别执行普通重算和强制完整重算，符合 [XCalculatable](https://api.libreoffice.org/docs/idl/ref/interfacecom_1_1sun_1_1star_1_1sheet_1_1XCalculatable.html) 的区分。

[XLSX 导出过滤器](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/desktop/source/lib/init.cxx#L328)与 [doc_saveAs](https://github.com/LibreOffice/core/blob/150610c3214e527a1f84eb092917cf9490dfb2d7/desktop/source/lib/init.cxx#L3904-L3907) 显示另存到目标与接管文档身份有别。格式转换可能改写关系和布局。因此建议只在副本上用 Calc 取指定结果，标明引擎，复杂业务以作者指定环境为准。果铃现有 [LibreOffice 打印预览](../../../src/main/workbench/office/WordLayoutRuntime.ts#L193)采用 PDF 导出，并不证明已接入分块编辑或 UNO 重算。若要分发完整运行库另核对[上游许可与组件清单](https://www.libreoffice.org/licenses/)及安装体积。

### 3.4　SpreadJS 最有用的示范是数据绑定与保存分开

[单元格绑定](https://developer.mescius.com/spreadjs/docs/features/binding)的公开用法是将对象包成 `CellBindingSource`，以 `setBindingPath` 指定每个格子读写的属性，再由 `setDataSource` 连接。[实际示例源码](https://developer.mescius.com/spreadjs/demos/features/workbook/data-source-serialization)提供两个实例，可以把 `includeBindingSource` 开关传给 `toJSON`，再用 `fromJSON` 在另一本表上恢复。这个开关正好展示“传一个视图”与“连源数据一同交付”的区别。它演示的是可序列化的绑定数据，不能证明外部系统、权限或网络连接也能随之恢复。

[编辑事件](https://developer.mescius.com/spreadjs/docs/scevents/events-reference)含 ValueChanged、RangeChanged、CalculationProgress 等。[手动计算](https://developer.mescius.com/spreadjs/docs/features/formulas/calculation-mode)需主动调用 `calculate`，使用 [CalcWorker](https://developer.mescius.com/spreadjs/docs/features/formulas/incremental-calculations) 时，依赖结果的排序和导出应等待 `waitForAllCalculations()`。由此可借鉴“点选、源数据已改、输出可读、已持久化”分开处理。隐藏网格也无法绕过计算时序。

[客户端 Excel 交换文档](https://developer.mescius.com/spreadjs/docs/excelimpexp/excelclient)明确举出维度小计生成区域引用、与 Excel 透视表语义公式有别的情形。加上[开发和部署授权](https://developer.mescius.com/spreadjs/licensing)，任意作者分发、断网双击和多个部署域名的条件须单独确认。此处只核对了官方可运行示例的公开代码、API 和限制，未接触商业内核。若未来页面本身就是需要筛选、冻结、批量录入的表格应用，可以把它与 Univer 网格并列比较。普通展示页只要几个数字，无需把编辑器和数据源一起下发。

## 4　建议怎样接入 HTML 和 GLX

### 4.1　先分清作者到底在改哪一份

三种操作的保存责任不同。不要求每位作者先选架构。一次性引用按“取入所选数据”理解，要求保留整本公式或持续跟踪外部更新时才出现相应操作。以下默认行为供讨论。

| 作者的目标 | 谁能改数，GLX 留什么 | 丢失源文件、撤销与跨工程复用 |
|---|---|---|
| “这几行放到页面里，我接着改” | 选区取入一次。普通文字可直接用原生表。需要保留类型时，选区自己的数据只存一份，行、列、格子在工程内有稳定身份。公式原来算出的数标为“取入值”，可独立改。只取结果不能承诺继续执行原公式 | 移走 XLSX 后仍能改，撤销改的是工程。重取是明确动作，比较上次取入、本地修改和外部新值，冲突只落到对应格。跨工程复制相关数据一次并重连所有图文引用 |
| “连公式一起带走，以后在这份工程里改” | 由作者工程保存一份受控工作簿副本，继续调用现有 Office 读写和重算。数据视图只指向副本，不能兼有一份可编辑 JSON 镜像。原始外部文件不随改动变化。副本保存须与工程修订一起恢复，避免藏在进程临时目录 | 原路径失效仍有工作簿。若另有外链，副本也可能缺少其依赖。撤销恢复副本的原输入和对应展示。跨项目若只需图文，默认带选定数据，确需完整公式再明确带走工作簿 |
| “这本每周更新，请沿用它” | 外部工作簿拥有原值。GLX 只记来源定位、采用版本、选中字段与最后一次可用结果，保留来源未保存或已存盘的区别。写回通过原文件草稿。GLX 的“更新本页”可独立撤销 | 断源时显示上次采用的版本和可用范围。可重选来源、继续使用已算档或转为独立数据。仅撤销网页更新不会反向改写已另存的 Excel。跨工程避免默认沿用另一台电脑的绝对路径或写入权 |

**第一步只需第一行加有限档展示。** 后两行是确有“继续维护公式”或“持续刷新”需求时的备选。若先做工作簿副本，优点是持续重算，代价是包体、未选数据被带入作者工程和跨文档历史。若只做活链接，移走原件、离线冷开都可能受阻。对原本已经有单一数据源的 React 或自编程序，直接绑定其公开输出，避免额外复制成一张果铃表。

### 4.2　编辑时从属性回到拥有它的对象

以已有[实例和作者改动](../../../src/shared/contracts/component-platform/project.ts#L60)为起点，每个受数据驱动的属性只需知道“从哪份数据取哪一项、怎样显示”。例如“这个短语取调度桌的预计差额，以班为单位保留两位，按正负换词”。显示格式可局部覆盖。反向查出“这个格被哪些视图使用”的索引随工程重建，图表的 SVG、运行时节点和四份已展开数字不作为四套作者数据保存。

| 人的动作 | 实际修改 | 不应连带变化的部分 |
|---|---|---|
| 拖动图、标题、表或控制器 | 所选实例的可见位置。组内成员也能直接移动。独立数据标签跟着对应行的坐标原点加人工偏移 | 不改数据、列顺序、图表轴或同源的其他实例。交互时切换档位，人工偏移仍在 |
| 单独把图上某个可选标记拖开 | 允许落在目标位置。若标记的位置原本编码数值，保留真实数据锚点并连线到移出的标记，或让作者明确转成独立图形。轴上的实测位置要能辨认 | 普通拖动不能改 Excel、把读数伪造成新观测或移动整个系列。改值用单独的数值操作。参见[图形与数据的比较](E16-data-art.md) |
| 双击“预计少 0.20 班”改成自己的句子 | 非数据文字原位修改。可改整个关联短语的措辞、精度或单位显示。直接把动态数字改成固定文字时明确显示“仅此处固定”，可撤销、恢复关联 | 不把固定文字推回工作簿。其他页面仍用来源。AI 随后修改配色和尺寸，不覆盖已固定的文案 |
| 在普通原值格里把 140 改成 131 | 仅写一次来源，按本次源修订派生同一组输出。作者改的是默认试排还是实际记录，入口显示来源和影响范围 | 不能从“预计准点 220.15”自动倒推应该改班次、比率还是底账。可直接跳到既有试排输入。没有唯一反解时保留编辑显示的能力 |
| 插入行、拆分列、更名工作表、排序、替换原件 | 内部结构编辑沿已知操作平移引用。外部重取优先在来源版本内用表对象、名称或表头和唯一业务键，例如“月份＋航线”。必要时展示旧值和新候选 | A1、表序号和 OOXML 部件名都只在相应版本内可靠。重名、键重复、同路径换本或找不到原格时不静默指到邻行。只需重指一次来源，受影响视图共同恢复 |

如果用户在同一工程复制一个图做不同配色，默认继续引用同一数据，“独立一份数据”才分开。删除原生表的可见外框时，若还有引用，保留它所承载的数据并让作者能从图中回到数据。删除数据本身时列出受影响的对象，允许保留明确标识的已取值。这个区别比把每一个表格单元格都提升成画布节点更重要。

### 4.3　单位和条件是内容的一部分

[SpreadsheetML 公式说明](https://learn.microsoft.com/office/open-xml/spreadsheet/working-with-formulas)将公式 `f` 与上次计算的缓存 `v` 分开。[百分比格式](https://learn.microsoft.com/troubleshoot/microsoft-365-apps/excel/format-cells-settings)显示时乘 100。果铃已有 [cellScalar](../../../src/main/workbench/office/xlsxContent.ts#L143) 和 [inspectXlsx](../../../src/main/workbench/office/xlsxContent.ts#L922)，可获得原值、公式、部分格式与显示文字。后者会汇总公式错误，普通格子返回值未逐格保留完整的 OOXML 类型。**选区提取应在仍能看见单元格类型的位置区分错误和文字。** 例如 `#N/A` 可以是错误，也可以是用户实际键入的字符串。空格、空字符串、零、“待核”、缺少公式缓存也不能合并。

对表格选区只保留实际会用到的含义。分母取“开行”，量取“准点”，比较单位取“百分点”，范围取“五月、外岛”，性质取“实绩”或“预计”。由表头、相邻注释、原格式和运算共同提供线索。原数用于比较，格式用于显示。格式无法解释时可保留原表显示样例，改值后不要沿用旧显示串。隐藏行与筛选后的可见行影响汇总时，取入范围与计算依据分别说明。编号 `001` 保持文字，日期序列按原工作簿的日期系统解释。

[UCheck](https://web.engr.oregonstate.edu/~erwig/papers/UCheck_JVLC07.pdf#page=4) 使用表头层级和公式推导单位。[Williams 等，VL/HCC 2020](https://www.microsoft.com/en-us/research/publication/understanding-and-inferring-units-in-spreadsheets/) 研究把逻辑约束和概率标签结合，减少必须人工提供单位的关键格。第一步只借最便宜的线索。若短语要求“百分点”却指向 G7 的“班”，就展示更可能的同名指标及原表位置。**两个指标即使都是百分点，也可能一个描述准点率、另一个描述排班占比。** 这类含义要靠列标题、比较对象和作者意图共同决定。没有把握时允许先取数，将歧义留在涉及该判断的位置，不建设全工作簿单位推理系统。

## 5　重算、刷新、保存和发布的具体边界

### 一个输入，四个对象同一时刻换档

1. **取当前稿。** 网格先完成用户正在编辑的格子。沿现有草稿读取工作版本，记下本次选择、工作簿版本和允许使用的输入输出。只取静态记录时直接结束，避免加载计算引擎。
2. **作者端算档。** 在一个工作线程内从同一份不可变输入建立计算投影，优先复用已有工作簿重算路径。先支持确定、有限的输入。初值也要实际重算，不能用同值编辑跳过。批次内顺序更新，确认实际输入、本轮结果和每个目标格的类型。无关公式阻断全簿计算时先保留可用取值。只有能确知依赖时才缩小到所需范围，不能靠正则漏掉名称、筛选语义、动态寻址或其他分支后声称已算全。[现有 A1 重写器](../../../src/shared/workbench/xlsxReferenceSyntax.ts#L33)适合改地址，单独使用不能证明依赖完整。
3. **交付一组结果。** 作者改源时，旧版可暂留并标“上次结果”，直到这版可用。切档时，整个视图组只消费一条选中结果记录。不要先广播标题数值，再分别更新图、表和提示。可用[运行状态](../../../src/shared/contracts/component-platform/runtime.ts#L74)传一次选中档或结果对象，让订阅者读同一版。快速连改、撤销或关闭后，迟到结果只能对应当初的来源修订。缺少关键格时该档提示原因，其他完整档位照常可用。
4. **持久化。** 通过现有 [DocumentSession](../../../src/core/documents/DocumentSession.ts#L360)提交作者选择、默认档及对应结果。一次作者操作有一个可撤销的来源变化，派生图文不另写四条历史。工程冷开从已采用版本重建四种视图。若源已改但重算未完成，保存新输入和待计算状态，旧数保留原版标识。恢复时不自行重放外部写入或刷新请求。读者临时操作不修改作者默认档，页面回看保留本次选择，重新开始恢复默认。
5. **导出。** 沿[同一交付快照](../../../src/renderer/export/componentPlatform/delivery.ts#L32)解析所有视图。发布 HTML 只需允许的档位、必要读数、展示格式和用户能理解的口径。基础实例与各演示状态都清除作者定位、原文件路径、未选记录和公式依赖资料。保留已声明的动态文字，不能让静态优化冻结它。打印采用指定初态，说明试算条件。Word、PPT 可在支持时生成[内嵌数据的原生图表](../../../src/renderer/export/componentPlatform/document/wordProfessional.ts#L110)，图表副本与网页之间不承诺持续同步。要交付可继续算的 XLSX，走工作簿本身的保存，不从网页截图还原。

对三档试算，成品只需三组实际结果。若承诺外岛可选 0 至 280 的每个整数，需要拿到全部 281 档，不能只算几个点后插值。大量组合、连续输入、随时变化的行情或随机函数可能不适合枚举。只有明确需要时评估随网页携带可用公式子集，或明确依赖在线服务。[上轮独立打包观察](../component-evolution-20261213/excel.md#为什么暂缓随作品带公式引擎)中一份浏览器脚本压缩后约 1.97 MB，且需处理 Node 依赖和渲染生命周期。这是旧样例的单独包大小，不能当作本轮实际交付增量。

### 需要外部引擎时，界面应该说到哪一步

| 已知情况 | 可交给用户的说法和动作 |
|---|---|
| 原件有缓存，未重新计算 | 展示“原表保存值”。可用于选定版本的静态引用。若用户改了会影响结果的输入，就不再把它标成当前计算值 |
| Univer 能算，目标格为数值且口径有效 | 标明本次按哪份工作簿和输入计算。若 Excel 与其他引擎结果不同，保留各自来源，按作者指定的交付环境取用，不能自动挑更顺眼的数 |
| 依赖动态数组、迭代、外部工作簿或刷新服务，当前路径无法可靠计算 | 定位具体输出和原因。保留原公式及已经能用的部分。可以在作者已有的兼容环境对副本重算，或由作者重新提供计算后的版本。没有新结果时提供带版本说明的固定值或移除该不可计算档，由作者决定 |
| 外部文件移走，只有上次采用数据 | 仍可改排版、引题、颜色，继续使用已算好的档。明确哪些可独立改、哪些需要重连。重选文件时比较表头与关键记录。不能从一份导出的图或标签恢复完整公式 |
| 用户保存外部表后又改了 GLX 标题 | 更新时只替换仍绑定的数和条件短语。保留定稿、手动位置及格式。若正文提到旧结论但没有绑定，展示相关的旧句供复核，避免全局查找替换同名或同数的文字 |

**具体到 Excel 原生重算。** 这是将来需要时的适配建议。优先使用用户已有且明确要用的桌面环境和独立副本。Excel 的[完整重算](https://learn.microsoft.com/office/client-developer/excel/excel-recalculation)可能影响同一应用实例打开的其他工作簿，应限定本次副本所在实例。[打开时更新外部工作簿链接](https://learn.microsoft.com/en-us/office/vba/api/Excel.Workbooks.Open)与[刷新外部数据和透视表](https://learn.microsoft.com/zh-cn/office/vba/api/excel.workbook.refreshall)是不同动作，后者还可在后台继续。普通取数不能推定用户希望访问外部源。

已要求刷新时，针对 QueryTable 可查看 [AfterRefresh 的 Success](https://learn.microsoft.com/en-us/office/vba/api/excel.querytable.afterrefresh)。再结合 [Application.AfterCalculate](https://learn.microsoft.com/en-us/office/vba/api/excel.application.aftercalculate)判断待处理查询和后续计算是否结束。这个应用级事件不能单独证明某条连接成功、特定版本已保存或目标值正确。其他连接拿不到成功依据就说明尚未确认。只有要求返回修订过的文件时才另存副本，从最终文件读回指定单元格及公式。仅要读数时无需改写外部文件。

## 6　对 Word、PowerPoint 与开放工程的启示

**原格式编辑、取出某一部分自由创作、把作品重新导出**是三种用户意图。新工程无需为兼容旧版而保留现有结构，但应保留这三种动作的区别。

- **Word。** 要改原文中的一个表或段落，复用[按表、行、格和文字属性编辑的入口](../../../src/main/workbench/office/docxObjectCompiler.ts#L32)。要将一章加入网页，可按[当前草稿](../../../src/main/workbench/office/importWordDraft.ts)取正文。现有 [Flow 导入](../../../src/main/workbench/office/flowDocumentImport.ts#L181)说明了修订、页眉、脚注、内嵌图和浮动位置的边界。可保留原件供继续修改，同时将取出的题图、段落与注释分开摆放。要求原页位置时可附原页作为校对依据，不能以整页图片冒充可编辑正文。
- **PowerPoint。** [pptxFocus 和选择恢复](../../../src/renderer/documentFiles/office/pptxCanvasCommands.ts#L53)能在同一稿内沿幻灯片部件、形状 ID、表格选区定位。[原生对象写入](../../../src/main/workbench/office/pptxObjectCompiler.ts#L17)核对具体形状。[转课件事务](../../../src/renderer/project/pptxImportTransaction.ts#L195)可保留源 PPTX，并对缺目标的交互给出说明。将一个图移出原组后单独排版，位置属于新实例，数据仍可指同一源。若同时要求回写原幻灯片，要处理原组的坐标变换、主题与布局，不能把网页坐标直接塞进原件。
- **开放 HTML。** 对已有程序，只接必要的输入、输出、选区和能确认的写入点。作者仍可用 HTML 表、SVG、React、ECharts 或原生图表现同一组结果。一个程序能绘出柱子，不等于可从像素反推其公式。若内部数据没有公开地址，先允许移动整块、插入独立可编辑标注、关联外部已知数据，再随可定位属性增加编辑深度。默认创作路径应主动提供这些地址，避免要求作者为接表改写整页。

## 7　最小投入顺序与能推翻方案的证据

以下只列将来进入开发后值得做的检查，均未在本轮实施。

| 顺序 | 一次实际操作 | 何时必须调整方案 |
|---|---|---|
| 先在普通 HTML 和现有组件接通一个事实值 | 一个格子供表、图和短语共用。用户把图和短语拖开、改引题，再改原数，撤销后保存冷开，导出网页继续读同一个值 | 若需要重复维护系列数组和标题字符串，或导出只保留初态，先修来源和发布路径。换办公套件不会解决 |
| 再接 Excel 选区与有限档 | 用[已有 JX.xlsx](../../creative-production/quality/round3/excel/JX.xlsx)，取 B2 为输入，A5:E12 及 C14:C16 为所需数据。10 → 15 → 10 时，首日差额 +2 → −3 → +2，达标天数 6 → 3 → 6。移走原件后冷开和断网切换，核对图、文字、表、按钮与默认档 | 默认 10 被跳过、档位串值、冷开丢来源、用户手排位置回退，任何一项都足以证伪该链路。无需另做批量题材 |
| 需要跨表语义时再用《雾港》 | 用 131 和 132 两档观察差额翻转。原数换期后，两线变化方向和全港变化方向都反过来，核稿单的手写定稿不被覆盖。先前写死的 A11 要能找到出处，供作者复核 | 若只能读显示串、把“班”接到“百分点”、把 0 当缺失，或擅自覆盖作者的结论，应回到类型与具体属性的归属。不能把问题交给主创多读一遍长说明 |
| 有明确需求才扩大全格式编辑或外部重算 | 只选择一份现有路径无法处理、且实际要交付的代表工作簿。在目标软件打开修改后的副本，核对关键格、单位、公式和要求保留的部件 | 如果必须带完整工作簿才能实现一个网页控件，先重估交付边界。若核心操作确实是在线多人共同维护全稿，再比较 ONLYOFFICE、Univer 或 SpreadJS，重新核对授权及运行环境 |

第一项和第二项能直接回答是否值得继续。看作者改一次要写几处、能否继续手改、最终网页在没有原件时是否仍然可信。若网页联动本身成立，之后按实际需求加大编辑范围，无须先建设一个统一所有办公文档的中间格式。
