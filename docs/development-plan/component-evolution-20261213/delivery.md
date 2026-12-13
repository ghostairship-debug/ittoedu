# 发布后，读者需要带走什么

[返回总方案](README.md) · 2026-12-13 · 研发建议，尚未实施

**第一步让同一份数据在预览、离线网页和静态文件里给出同一结论。** 先让表、图、说明共用一份数据，再让有限输入驱动它们一起变化。读者双击离线网页就能试算，电脑上无需果铃、Excel 或本地服务器。

## 现有交付链

| 消费者 | 现在走的路径 | 改动落点 |
| --- | --- | --- |
| 桌面预览、助手观察、静态捕获 | [预览](../../../src/renderer/app/useCourseDelivery.ts#L205)、[观察](../../../src/renderer/authoring/generation/observationWorker.ts#L117)、[捕获](../../../src/player/componentPlatform/outputCapture.ts#L135)都读取 [Published 4](../../../src/shared/contracts/component-platform/published.ts#L15)。源码中 V3 名称是别名，读取仍要求版本 4 | 桌面默认[内置实现表](../../../src/player/components/defaultBuiltinRuntimeImplementations.ts#L1)有静态导入。新增的大型依赖按需加载。作者侧的文件读取、重算和源码编译留在桌面 |
| 单 HTML、网页 ZIP | [冻结快照](../../../src/renderer/workbench/delivery/buildDocumentExport.ts#L63)经[网页构建](../../../src/renderer/export/componentPlatform/buildHtml.ts#L47)把 Published 4 编成 `compiled-course-v2`，两种入口嵌入同一份[浏览器运行包](../../../scripts/build-compiled-player.mjs#L3) | 组件代码、数据随作品选取。把新库直接导入公共播放器会增加每件作品的体积。预览通过后仍需打开正式导出物 |
| PPTX、DOCX、PDF | [格式分派](../../../src/renderer/export/componentPlatform/delivery.ts#L50)直接消费冻结工程，只有实际需要画面才创建播放器 | 静态原生对象和捕获区域都用作者初态。若只修网页编译器，表和图可能仍取到旧数值 |

## 先确定要带的内容

1. **同一份数据。** 从冻结版本解析引用，给各视图同一份初值、选列和格式。静态写出与 Published 生成共用这一步。后续有限试算复用[桌面计算](../../../src/main/workbench/office/xlsxHeadlessCalculation.ts#L39)，对作者给定、可完整枚举的输入逐项算出所需结果，网页仅带输入范围、初值和共用结果表。一次切换同时更新图、表和文字。缺公式依赖、结果有误或无法穷举时，标出受影响的输入和输出，保留可读内容，禁止拿缓存值冒充试算。连续输入另评估。
2. **只投影读者需要的字段。** [现有实现](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L108)会展开定义、实例及[展示状态覆盖](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L215)。新增专业数据须分别投影基础值和覆盖值。给读者的出处、必要署名、资源绑定保留。作者定位、本地路径、更新比对材料及[组件库原始基线](../../../src/shared/contracts/component-platform/project.ts#L35)留在工程。不可整体删除 `authoring`，运行时还[按它解析资源](../../../src/player/components/ComponentRuntimeWorld.ts#L305)。
3. **沿用现有依赖解析。** 按实际生效的实现及各状态收集素材，计入全局层、背景、主题、字体、媒体和行内子项。源码按所属模块解析，共享代码保留各实例私有状态。[模块名清单](../../../src/core/publish/componentPlatform/dependencies.ts#L6)仅作诊断。旧程序[动态拼接资源名](../../../src/core/components/library/references.ts#L95)时仍可读整个运行素材目录。因此作者原工作簿、未选工作表和替换基线从源头就要与该目录分开，不能靠导出末尾按扩展名删文件。

## 按作品打包，按需要启动

| 问题 | 最小改法 |
| --- | --- |
| 哪些实现进入文件 | [编译器](../../../src/core/publish/componentPlatform/compileCoursePlayback.ts#L54)已按类型选动态实现，并对部分文字等生成静态视图。新增组件沿用[按键加载源码](../../../src/core/components/source/builtinSources.ts#L21)。有动态绑定的文字要进入更新路径，避免首屏正确、改数后仍显示旧结论。现有选择按类型生效，若整作文字都因此变重，再细分到实例 |
| 什么阻塞首屏 | [播放器启动](../../../src/player/componentPlatform/compiledPlayer.ts#L138)会装入整作页面结构、构造全部 Web 和源码工厂并初始化入选的内置模块。[运行时](../../../src/player/components/ComponentRuntimeWorld.ts#L902)已能推迟不可见内容程序的首次挂载。若启动耗时集中在此，先把工厂构造移到首次实际解析、挂载时，按实现或程序变体复用。读标题、查目标不执行程序。隐藏页的内置组件也可能挂载，需把解码等耗时操作推迟到实际使用时。全局行为、跨页联动和显式导航目标按既有时序就绪 |
| 单 HTML 能省什么 | [模板](../../../src/core/publish/componentPlatform/buildSingleHtml.ts#L30)内联数据、资源池和播放器。文件仍须整体读取，推迟初始化只能省首屏工作。缩小文件靠剔除不用的代码与材料、共用资源和[按显示需求处理图片](../../../src/core/publish/componentPlatform/imageDemand.ts#L36)。保留旧制品缺索引时的[现场推导](../../../src/player/componentPlatform/compiledPlayer.ts#L110) |
| 网页包怎样断网使用 | [ZIP](../../../src/renderer/export/componentPlatform/buildHtml.ts#L107)同时含独立文件和离线兼容脚本。本地解压双击会先加载 `course-assets.js`，[HTTP 路径](../../../src/core/publish/componentPlatform/buildSingleHtml.ts#L47)遇到需要同步素材目录的[隔离程序](../../../src/player/componentPlatform/compiledPlayer.ts#L119)也可能读取全量。若实测大附件拖慢冷开，先只将能确定引用范围的新附件分组，本地按需加载随包普通脚本，HTTP 读对应文件。共享附件只存一组，动态访问仍走原目录。避免依赖本地 `fetch`、远端 CDN 或追加服务 |

## 能力损失要让人看得见

- **网页。** [已有联网和缺件诊断](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L257)继续进入导出报告。联网轻量模式由作者选择。自编程序的在线接口和无法确定的外部依赖单列，不能凭生成成功承诺离线可用。可选组件失效时沿用[对象内诊断](../../../src/player/components/ComponentRuntimeWorld.ts#L730)，例如“报价表未载入，当前金额无法试算”。读者仍可翻页。入口本身无法启动才显示[整作失败](../../../src/core/publish/componentPlatform/buildSingleHtml.ts#L16)。当前网页包若缺整份素材脚本，本地入口会在挂载前失败，应提示完整解压。
- **静态交付。** [PPTX](../../../src/renderer/export/componentPlatform/pptx/index.ts#L165)尽量保留原生对象及可映射点击跳页，空间镜头和复杂局部取真实初态图。[DOCX](../../../src/renderer/export/componentPlatform/document/index.ts#L104)按长文输出，[PDF](../../../src/renderer/export/componentPlatform/print/index.ts#L89)排印长文、捕获固定页面。复用[导出说明和定位](../../../src/renderer/app/useCourseDelivery.ts#L139)，逐页说明保留、变静态、未输出或捕获失败。例如“第 2 页图表可编辑，金额按初穿 80 人计算。修改人数不会重算，请用网页试算”。无可映射页面时指向运行版。

## 怎样判断可以停

1. **正确性优先。** A1 用[旧印厂轮滑夜](../../creative-production/quality/round3/brief.md#L23)核对改数后的图、读数和静态初态。B 在预览、断网双击 HTML 和解压后的 `index.html` 切换[晨练目标](excel.md) 10 → 15 → 10，达标天数应为 6 → 3 → 6，结果与桌面重算相符。检查最终包无新增的作者专用材料。以后若拆分附件加载，再让非首屏附件缺失一次，确认说明可见、其余内容可用。
2. **按成本决定是否继续拆。** 用[三柜题](../../creative-production/quality/round3/glx/README.md)作无新增依赖的对照。比较改前后公共运行包、组件代码、数据、素材、完整 HTML 和 ZIP 的字节数，分别记录生成耗时、冷开至首次有效点击、首次打开重组件及回访耗时。入口文件大小不能代替首屏实际读取量，见[历史实测](../CURRENT_STATUS.md#L44)。若普通作品未带新库、试算正确、首屏没有可重复的退化，停在现有打包方式。仅针对测出的瓶颈继续拆分。若首屏收益被首次操作等待抵消，撤回该项延迟加载。
