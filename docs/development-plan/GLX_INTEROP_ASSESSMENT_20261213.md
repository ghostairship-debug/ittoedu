# 果铃工作台与 GLX 互通评估

2026-12-13，按本地 main 当前工作树，含尚未发布的实现。本文用于产品取舍，未启动研发或改变默认行为。

**建议先让用户能把已经做好的内容放进另一件作品，保留来源、可编辑性和必要的交互。** 果铃已有丰富的文件处理能力。最影响创作效率的断点发生在用户需要从现有文件选一部分、复用到多处、改稿、发布以及收回使用结果时。

核对了工作台打开入口、文件服务、助手工具、GLX 工程、发布播放器和导出实现。用 75 种扩展名调用当前的文件类型分流函数，另复用已有原生 Office 与离线播放证据。没有拿每一种格式的实文件重做桌面验收。下文“未见”表示没有找到相应的产品入口及执行路径。可通过脚本、自编程序或外部应用完成的操作单列。优先级按本项目创作目标建议，未用市场占有率加权。

## 1　常用文件能走到哪一步

| 材料 | 当前能完成 | 对用户仍然费力的部分 |
| --- | --- | --- |
| DOCX、XLSX、PPTX | 分别有原格式编辑、保存、另存和助手局改 | 三者接入材料、工程和交付的深度不同，详见下表 |
| DOC、PPT、XLS | 默认系统打开。DOC、PPT 可通过专门导入入口转换副本，需可用转换环境 | 旧 XLS 缺同等兼容入口。旧二进制原格式回写未打通 |
| DOCM、XLSM、XLSB、PPTM，DOTX、XLTX、POTX 等模板及放映格式 | 常见变体默认外开 | 缺直接读取常用内容、据模板新建、明确保留范围的入口。兼容读取与执行宏应分别评估 |
| WPS 专有 WPS、ET、DPS，ODT、ODS、ODP、RTF | 后四类默认外开。前三类无专门分流 | 二进制文件落到未知文本候选不能保证可读。WPS 保存的标准 DOCX 等按相应标准格式判断 |
| PDF | 查看、旋转、排序、删页、画笔、高亮、保存和另存。助手按页查原文或看页图 | 缺可直接引用的页内阅读、跨文档合并与拆分工作流、扫描件批量 OCR、表格提取到工作表、表单填写和正式签署的完整链路 |
| OFD、EPUB、MOBI | 未见专用读写器 | 有公文、票据或电子出版需求时按场景做阅读与提取 |
| TXT、Markdown、HTML、CSS、JS、常见源码 | 普通 UTF-8 源文读写，Markdown 有排版与源码，HTML 可运行预览及局改 | 从已发布网页无损还原原作者项目、把整件混合 GLX 交成可继续改的纯 Markdown 均未打通 |
| CSV、TSV、JSON、JSONL、XML、YAML | 文本读写、部分材料入口和计算工具。TSV 可粘贴到表格或图表 | 缺编码与分隔符预览、保留前导零和日期口径、网格清洗、合并查询、刷新已有图表及另存数据的统一入口 |
| SQLite、Parquet、数据库和在线表格 | 可借本机计算、外部工具处理部分任务 | 缺内置查询、字段映射、可刷新数据源与多维表格视图 |
| PNG、JPEG、WebP、AVIF、GIF、SVG | 前四类可编辑单帧图。GIF、SVG、多帧图以预览为主。SVG 可改源码，PPTX 能取用部分原生矢量图元 | 通用 SVG 图层编辑、动画逐帧编辑和原稿跨媒介联动不完整。HEIC、TIFF、PSD 等默认外开 |
| MP4、WebM、MP3、WAV、M4A、OGG，SRT、VTT | 一般音视频双击走系统，GLX 可直接使用多种音视频。分镜可剪入视频并导出 WebM。字幕文件可进资料库作文字 | 缺通用转码、逐字转写、独立字幕轨、自动对时、多轨混剪及成片与工程双向更新 |
| ZIP、7z、RAR | 通用压缩包默认外开。分镜 ZIP、网页包、组件包各有特定用途 | 未见通用包内预览、搜索和选择性提取再交给助手的统一界面 |
| EML、MSG、ICS、VCF | 其中部分文件可按普通文本打开 | 缺邮件会话、附件、日历事件、联系人等结构化处理 |
| XMind、draw.io、Visio、Figma、PSD、CAD、三维模型、Notebook | 已有 Mermaid 图示、空间镜头、关系连线、HTML 程序和 Python 计算等相邻能力 | 未见上述专业工程格式的通用原生编辑与往返。优先按真实客户材料提供可用的局部导入 |

核对入口有[文件分流](../../src/shared/workbench/sourceFileKind.ts#L14)、[文件树调用](../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController.ts#L267)、[文本驱动](../../src/core/drivers/TextDriver.ts#L63)、[原件编辑器](../../src/renderer/lessonWorkspace/view/WorkspaceContentHost.tsx#L186)、[图像处理](../../src/main/workbench/mediaFiles/imageFileEditing.ts#L6)、[PDF 操作](../../src/main/workbench/mediaFiles/pdfFileEditing.ts#L57)、[媒体拖入](../../src/renderer/lessonWorkspace/workspaceMediaDrag.ts#L16)和[旧格式转换](../../src/main/workbench/office/legacyImport.ts#L8)。主窗口路由、素材入口和助手可读范围各不相同。

## 2　GLX 与各格式之间的断点

| 来源 | 今天怎样进入 GLX | 从 GLX 能交付什么 | 还差什么 |
| --- | --- | --- | --- |
| Word | DOCX 当前稿或文件可转长文页面 Flow，文件导入可追加。文字、列表、表格、部分图片和公式可编辑 | 每个 Flow 可分别出 DOCX，部分表格、公式和图表为原生对象 | 选一个章节嵌入、按段追溯和更新、保真对照原页。原页眉页脚、批注、脚尾注、修订历史与内嵌图表不完整进入 Flow |
| PowerPoint | PPTX 可转换或追加演示页。能编辑文字、形状等，部分交互可转换，导入可保留源稿字节 | 演示页可出 PPTX，支持原生对象和部分点击跳页。空间镜头以静态图输出，Flow 不作为演示页输出 | 在当前页面中嵌入一段原稿放映、按需保留备注、复杂动画与母版、替换来源时维持本地修改 |
| Excel | 可引用工作表和选区给助手，可粘表、取计算结果造原生表图，也能解析部分 PPT 图表内嵌表 | Word 或 PPT 图表可带内嵌工作簿。GLX 正式导出菜单未见独立 XLSX | 直接取选区作为可试算组件、让多图共用一份数据、断网重算、改后把结果带回工作簿 |
| PDF | 可提取文本和页图用于创作 | GLX 可生成静态 PDF，长文排版打印，复杂交互取画面 | 作品内翻阅原 PDF、按页或矩形跳转、搜索及从图表结论直达原文证据 |
| Markdown、TXT、CSV | 前两者可进 Flow。特定讲演脚本能装配多页。文字材料可把正文与出处放入工程 | Flow 正文有可读写的 Markdown 和 HTML 投影 | CSV 作为可刷新数据表，引用材料更新后定位受影响的正文、讲稿及题目 |
| HTML 与程序 | 可新建作品或导入已有页，保留可运行程序、可定位对象和源码编辑路径 | 单文件 HTML、网页 ZIP 复用播放器。工具另可选联网轻量模式 | 已发布网页缺少完整作者工作区，重新导入不保证恢复原工程。在线接口仍需网络 |
| 设计画布、分镜 | PNG、视频成品可进 GLX。设计可另存图层 JSON，分镜可另存含素材的 ZIP | 媒体随网页播放，平台静态输出按对象能力处理 | 直接把可改图层或时间段放进 GLX，改一次设计后刷新全作引用，GLX 讲演、音轨和互动过程直接出成片 |
| GLX 自身 | 可组合长文、演示、空间视图和程序，可跨工程复用对象、页面和结构 | GLX 保留作者工程。网页可运行，Office 和 PDF 承载有限的对象和交互 | 同材料多版本发布时保留来源、增量更新和人工排版。可运行网页不自动拥有工作台文件权限或桌面计算环境 |

直接依据有[人工导入菜单](../../src/renderer/ui/CourseImportMenu.tsx#L14)、[Word 转换边界](../../src/main/workbench/office/flowDocumentImport.ts#L181)、[演示源文件](../../src/renderer/project/pptxImportTransaction.ts#L195)、[时间线转换](../../src/renderer/project/pptxImport.ts#L404)、[聊天选区](../../src/renderer/workbench/composerFileReferences.ts#L80)、[材料快照](../../src/renderer/authoring/tools/materialCitationTool.ts#L10)、[组件复用](../../src/core/tools/AssetSourceTools.ts#L42)、[格式分派](../../src/renderer/export/componentPlatform/delivery.ts#L52)、[演示导出](../../src/renderer/export/componentPlatform/pptx/index.ts#L187)、[网页编译](../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L49)和[网络行为提示](../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L257)。

## 3　常用办公和软件能力还有哪些未覆盖

| 任务 | 已有基础 | 优先补的实际缺口 |
| --- | --- | --- |
| 处理一份经常变化的业务表 | 公式、试算、筛选、排序、验证、数据条、五类原生图表、跨表汇总 | 部分操作无法组合。例如工作表已有图形、筛选或验证时，排序会被拒绝，排序范围含公式也受限。[选区插图表](../../src/main/workbench/office/xlsxChartWriter.ts#L28)支持 1–200 行数据。交叉汇总是当时的快照。复杂依赖重算、透视刷新、外部数据更新仍有限 |
| 完成多人审阅的长文 | 标题、大纲、查替、分节、页码、版式预览、助手局改及历史 | 含修订或域的结构有编辑限制。完整批注讨论、接受或拒绝修订、版本比较、自动目录与交叉引用、批量套打仍缺闭环 |
| 接手公司演示模板 | 编辑版式、备注、切换、动画和时序，能播放原稿 | 母版制作、主题与字体批量替换的完整流程、复杂动画编辑和跨格式续作 |
| 用多份资料持续更新报告 | 项目文本资料、课例材料、GLX 教学材料库、文件与单份文档检索 | 三处资料范围不同。缺跨库检索、可回到原页原格的出处、版本变化提示、一次改数同步多份交付。XLSX 有独立工具，通用文档附件提取器主要处理 PDF、DOCX、PPTX |
| 由设计转演讲、短片和交互图解 | 图层设计、分镜、原声、逐镜字幕、语音合成、可编辑图表、Mermaid、空间巡游 | 同一图层跨媒介继续编辑，讲解音频、字幕、镜头和动作共用时间线。专业矢量图解、自由白板和录屏剪辑仍分散 |
| 批量、定期生产作品 | 可视工作流含检索、文件、图片、HTML 和三类 Office。内置助手创作工作流可直接操作 GLX | 两套入口能力不齐。可视工作流未见专用 GLX 输出节点。本机定时任务需应用和工作区打开，新建只读会话，不带打开的文档，不能直接定期写回工程 |
| 收集用户输入、形成下一份文件 | 原生选择、填写、判题、事件、状态变量。自编程序可显式保存本机进度 | 缺通用表单设计、个人结果下载、离线回收合并到 Excel、多人汇总和跨设备续用。工作台生成工作簿的能力不会自动进入网页 |
| 与同事协作、交付给客户 | 本地文件、共同草稿、变更历史、可运行文件、受管浏览器、外部工具接口 | 未见一体化团队空间、多人实时共同编辑、托管分享与更新、细粒度协作权限和版本回退服务 |
| 日常事务与业务系统 | 搜索、网页操作、本地计算、助手委派、参数化流程 | 内置邮件收发、通讯录、会议纪要与行动项、日历同步、团队任务看板、云盘同步、审批签署、数据库连接等尚未形成完整产品入口 |
| 教学和出版 | 可离线互动、带讲稿的演示、长文、空间漫游和纸面交付 | 教师汇总、题库与作业收发、学习平台成绩回传，以及整作 EPUB、视频、可打印练习与答案按需分发 |

核查用到[工作表排序](../../src/main/workbench/office/xlsxContent.ts#L440)、[汇总与图表](../../src/renderer/documentFiles/office/XlsxProductivityTools.tsx#L100)、[Word 受保护内容](../../src/main/workbench/office/docxContent.ts#L178)、[演示设计](../../src/renderer/documentFiles/office/PptxDesignTools.tsx#L66)、[材料工具](../../src/core/tools/MaterialTools.ts#L29)、[项目资料](../../src/renderer/workbench/studio/StudioLibrary.tsx#L124)、[分镜](../../src/renderer/workbench/studio/StudioStoryboard.tsx#L238)、[可视工作流](../../src/shared/workbench/studioPlan.ts#L4)、[定时计划](../../src/renderer/workbench/studio/StudioSchedule.tsx#L174)、[运行状态和进度](../../src/shared/contracts/component-platform/runtime.ts#L63)、[本机进度存储](../../src/player/components/runtime/ComponentProgressStore.ts#L38)和[服务接入现状](GUOLING_STUDIO_20261212.md#连接器清单与接入顺序)。

## 4　建议的投入顺序

优先考虑每次创作都要重复做的事、能让多少种媒介一起受益、读者离开工作台后还能得到什么。下列是产品建议，不是开发排期。

| 顺序 | 建议投入 | 最能说明价值的一次使用 |
| --- | --- | --- |
| 1 | Excel 选区与 CSV 数据进入 GLX，图、文、表共用数值 | 作者指定输入和输出格。读者在离线 HTML 改数量，图、金额、条件说明同时变化。支持范围外的公式说明能展示什么，不能把固定数字当实时试算 |
| 2 | Word 章节、PDF 页段、PPT 页组原位阅读 | 点击一个结论直接看到原表、页码或原文。可选保持原貌或转可编辑内容。项目侧能更新选段，发布时仅带所需材料 |
| 3 | 设计图层、讲稿、分镜、音视频互通 | 改一次主视觉，演示、图解与视频对应镜头能选择更新，作者保留手调位置和文字 |
| 4 | 读者操作结果返回工作台 | 单人先能把试算或答题结果带走，作者能从多份结果合成 Excel。需要多人实时收集时再设计服务端 |
| 5 | 接入可视工作流和批量更新 | 从换过数据的文件生成同一版本的 GLX、HTML、讲义和演示稿，列出不能沿用的内容。先解决可追溯更新，再考虑无人值守和外发 |

旧 XLS 兼容导入、编码选择、常用压缩包浏览、扫描件识别等可以围绕实际材料穿插补齐。邮件、云盘、完整在线协同和专业工程编辑器需要独立的产品判断，单纯补齐文件扩展名不能说明产品价值。

### 用已有材料判断是否值得做

沿用[旧印厂轮滑夜](../creative-production/quality/round3/brief.md)即可。把分组完成率与报名结构放入一份表，作者选择展示区域和可改的“初穿人数”。拨款条件和对应的现场手记做成可展开的证据。读者在断网浏览器里把人数从 80 调到 73，再调到 72，能看到 1,800 元跟滑切换为 1,260 元自由场，且可保留本次试算。作者更新报价时，重新取数并提示哪些解释需要重写，保持已排好的图和文字。

已有可复用的局部证据包括[工作簿重算与原生往返](../creative-production/quality/round3/excel/README.md)、[图表改数关联讲稿与保护手改](../creative-production/quality/round3/links/README.md)、[分层画稿与表格复用](../creative-production/quality/round3/implementation.md)及[断网实点](../creative-production/quality/round3/glx/README.md)。完整跨格式流程尚未实现。将来评估该能力，最值得记录的是原数要写几次、改数要重做几处、是否还要切软件、离线可用程度，以及新增的交付体积和时间。
