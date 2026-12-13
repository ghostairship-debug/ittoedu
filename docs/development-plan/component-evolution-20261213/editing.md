# 专业组件怎样共编、复制和更新

[返回总方案](README.md) · [数据与试算](excel.md) · [互通评估](../GLX_INTEROP_ASSESSMENT_20261213.md)

**首版让作者在同一容器内改一个单元格，独立原生图和指定读数一起变。** 例如把[跟滑场预计完成数](../../creative-production/quality/round3/answer.md)从 78 改成 77，保留手排位置和旁边同样写着 78 的自由文字。下文是研发建议，引用源码说明可复用的现状。

## 首版　改一次，撤销一次

1. **把数存一处。** 直接选已有原生表，或用给出的数建表。[表格](../../../src/components/table/data.ts#L40)已有行、列和单元格 ID。图点和读数直接引用来源实例及格子 ID，重排不跟行号走。到 B 的试算结果才用输出别名。[图表](../../../src/components/chart/data.ts#L29)目前要求具体数值，需支持保存引用，在绘制和导出时解析为数值。独立图表继续用固定值，绑定后只写来源，缺值不补零。[Project 11](../../../src/shared/contracts/component-platform/project.ts#L65) · [专业数据消费](../../../src/core/components/validateComponentData.ts#L13)
2. **分清改动范围。** 选中关联数值时给出“改源表”入口。独立读数可单改前后缀。若只想改这处数字，明确解除这一处关联并转成固定值，撤销可恢复引用。改标题、颜色、位置只动所选对象。指定[演示状态](../../../src/core/drivers/courseV10Operations.ts#L629)时仅改该状态支持的覆盖，其他状态和基础稿保留。
3. **人和助手接续编辑。** 人工属性栏与助手工程工具读同一当前稿，软件把选区解析到工程、实例、状态和专业字段。未完成的输入法组合或无效值留在编辑器并提示。一次插入把定义、实例、引用、必要资源和实际用到的状态声明一起提交。局改只提交改动字段和实际读取依赖。允许合入时保留无关手改，同格、依赖或目标已变就报具体位置，重读后再改。异步结果不跟随新选区。[人工入口](../../../src/renderer/documents/CourseV10DocumentBridge.ts#L417) · [助手入口](../../../src/core/projectFiles/componentPlatform/coordinator.ts#L442) · [依赖检查](../../../src/core/drivers/courseV10Operations.ts#L519)
4. **复用正式历史。** 每次操作归入一个 [ComponentEdit 批次](../../../src/shared/contracts/component-platform/operations.ts#L41)，由 [DocumentSession](../../../src/core/documents/DocumentSession.ts#L360) 提交，一次撤销或重做连同资源、绑定一起恢复。按现有设置保存 GLX，[保存中新增的改动](../../../src/core/documents/DocumentSession.ts#L673)仍显示未保存。冷开只从[工程归档](../../../src/core/drivers/codecs/courseProjectV10Archive.ts#L118)恢复。

**接入外部选区时**，明确取自当前稿还是磁盘版本。Excel 或 CSV 取指定范围的固定快照，在数据摘录中保存可编辑内容和必要出处。后续离散试算只带实际需要的输入、输出及默认值。原工作簿不混入发布素材，作者侧定位和比对材料从[发布投影](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L215)剔除。读者操作只改 [API 5 运行态](../../../src/shared/contracts/component-platform/runtime.ts#L68)，不改 GLX 和原件。

## 复制时，跟着走的是哪份数据

| 作者动作 | 建议结果 |
| --- | --- |
| 同容器只复制图或读数 | 新对象沿用同一份表，两个对象可独立排版。移动原对象保留身份。 |
| 连表一起复制 | 新表有独立身份。同批图和读数指向新表，其余对象仍指向原表。 |
| 跨工程粘贴或存库再插入 | 后续按需带上所选显示依赖的快照，同批多个显示只带一份。独立于原工程。明确要求复用目的数据时才重绑到兼容输出。 |
| 只剩显示，找不到对应数据 | 保留能编辑的内容，指出缺失的输出和受影响对象，允许重新绑定。仅作者明确选择后才把可确认的结果转成固定值。 |

现有[剪贴板](../../../src/core/course/courseObjectEdits.ts#L424)与[库插入](../../../src/core/components/library/insert.ts#L128)分开规划，两个入口都需识别新增专业引用。后续若用标量状态传试算结果，复制数据实例要分配独立输出键，并改同批消费者。当前同工程粘贴只对特定组件做专门处理，不能假定普通状态声明会自动隔离。

沿用[提取](../../../src/core/components/library/extract.ts#L39)和[专业复制](../../../src/core/components/library/professionalCopy.ts#L4)。先收齐选择范围、必要数据实例、行为、状态覆盖、定义、素材及源码依赖，再按本批映射改写实例、资源、模块、状态及专业字段引用。表内局部键随表解释，需换号的行列、单元格、文字范围及其引用一起改。普通文字、来源坐标不参与替换。缺失外部目标给出定位，禁止按同名猜绑。库内条目保留原样。

## 后续按需做两种更新

**刷新来源内容。** 作者重新选源并查看差异。仅对仍关联的字段，比较上次采用的来源值、当前作者值、新来源值。比对材料只用于判定变更，不参与运行。当前值未改可采用新值，来源未改或双方已相同则保留当前值。两边改成不同值、原行已删或坐标无法确认时，列出位置和差异，先保留本地。可选采用新值或保留本地并解除该字段关联。无来源或无基线时保留快照，可重新指定映射后明确采用。只更新确认的依赖组及相应基线，连同引用一次撤销。手调布局、图例、自由文字均不重建。[旧样件](../../creative-production/quality/round3/links/README.md)仅验证过 PPT 图表文字保护。

**升级共享定义。** 已有局改继续可用。程序内可定位的文字、图片沿用[实例作者记录](../../../src/shared/contracts/component-platform/runtime.ts#L106)，单实例改程序沿用[局部实现与共享文件写时复制](../../../src/core/components/source/sourceAuthoringEdits.ts#L16)。明确升级共享定义时列出全部引用及私有覆盖，按[库来源基线](../../../src/core/components/library/updateSource.ts#L47)检查源码和参数差异。无基线或有手改时展示可知差异，未明确同意替换就保留。若新参数无法承载现有数据，或原局改找不到目标，保留旧版并指出需迁移的位置。升级保留实例内容、布局与私有实现，禁止用库示例覆盖。

静态核对发现，[人工更新](../../../src/renderer/components/commitComponentPackageAuthoring.ts#L26)向[替换逻辑](../../../src/core/components/library/replacement.ts#L9)传入当前资源，[助手更新](../../../src/core/tools/DocumentToolGateway.ts#L2817)未传，可能漏掉只改过工作区文件内容的情况。扩展升级前让两端使用相同的当前资源和差异判断。

## 最小验收

- **首版**　人工移动图，助手将表中 78 改成 77，图和关联读数同步。撤销一次恢复 78，图的位置不变。重做后调换两行，跟滑场类别仍对应 77。保存后用新会话打开 GLX 应见 77 和手调位置。复制整组，改副本只影响副本。
- **接入外部选区时**　移走 Excel，冷开 GLX 仍能改表和图。加入试算后，再验证退出试算时作者默认值未变。
- **新增相应能力时**　把两个显示一起带到有同名状态的工程，检查它们共用一份新数据且不影响旧对象。再让来源和本地改同一字段，刷新保留冲突处和手调位置。仅手改共享源码文件后从助手升级，应能看到差异，取消后两处实现均不变。
