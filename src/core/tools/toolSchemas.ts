import { z } from 'zod'
import { componentBackgroundSchema, componentFlowAuthoringSchema, componentFlowBodyLayoutSchema, componentFlowPlacementSchema, componentFrameSchema, componentVisibilitySchema, componentBuiltinImplementationSchema, jsonValueSchema } from '../../shared/contracts/component-platform/schema'
import { courseProjectDesignTokensSchema } from '../../shared/contracts/design-v1/schema'
import { projectHostNavigationSchema, projectPresenterSettingsSchema } from '../../shared/contracts/playback-v1/schema'
import { tableNativeContentObjectSchema } from '../../shared/contracts/native-v1/schema'
import { documentTextContentSchema, documentTextStyleSchema } from '../../shared/document/content'
import { chartDataSchema, chartTableDataSchema } from '../../components/chart/data'
import { interactionActionSchema, interactionActionStepSchema, interactionRuleContentSchema } from '../../shared/interactionSchema'
import { courseStateDeclarationSchema } from '../../shared/contracts/course-state/schema'
import { courseProjectLogicSchema } from '../../shared/contracts/component-platform/schema'
import { courseProjectAudioSettingsSchema, courseProjectSoundDefinitionSchema } from '../../shared/contracts/media-v1/schema'
import { RECIPE_CATALOG } from '../course/courseRecipeEdits'
import { shapeDataSchema, shapeStyleSchema } from '../../components/shape/data'
import { tableContentInputSchema } from '../../components/table/data'
import { interactionBusinessInputSchemas, isInteractionKind } from '../course/interactionComponentFactory'

const semanticId = z.string().min(1)
const clickInteractionInputSchema = z.object({
  action: z.enum(['audio-play', 'location-go', 'scene.next', 'scene.previous']), value: semanticId.optional(),
}).strict().superRefine((value, context) => {
  if ((value.action === 'audio-play' || value.action === 'location-go') && !value.value)
    context.addIssue({ code: 'custom', path: ['value'], message: '播放声音或跳转指定页面需要目标引用' })
})
const professionalAppearanceInputSchema = z.record(z.string(), jsonValueSchema)
export const textFormatInputSchema = z.object({ target: semanticId, style: documentTextStyleSchema }).strict()
export const objectLayoutInputSchema = z.object({ targets: z.array(semanticId).min(1), intent: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('align'), alignment: z.enum(['left', 'center', 'right', 'top', 'middle', 'bottom']) }).strict(),
  z.object({ kind: z.literal('distribute'), axis: z.enum(['horizontal', 'vertical']) }).strict(),
  z.object({ kind: z.literal('group') }).strict(),
  z.object({ kind: z.literal('ungroup') }).strict(),
  z.object({kind:z.literal('reflow'),html:z.string().min(1).describe('临时HTML/CSS构图，按targets顺序使用空div data-layout-ref="0"、"1"等，每个恰好一次。文字/公式注入当前正文，其余按现有外框测量；只应用几何，不保存包装或改业务。父子对象分层选择，卡片尺寸不自动调整子对象。'),viewport:z.object({width:z.number().int().positive(),height:z.number().int().positive()}).strict().optional()}).strict(),
  z.object({ kind: z.literal('columns'), columns: z.array(z.array(semanticId)).min(2).optional(),
    ratios: z.array(z.number().positive()).min(2).optional(), gap: z.number().nonnegative().optional() }).strict(),
]) }).strict()
export const teacherEnsureInputSchema = z.object({target:semanticId,placement:z.enum(['global','content']).optional(),presentation:z.enum(['console','directory','top','side','progress']).optional()}).strict()
export const surfaceRecipeInputSchema = z.object({ target: semanticId, recipeId: z.enum(RECIPE_CATALOG.map(recipe => recipe.id)),
  slots: z.record(z.string(), z.string()), accentTokenId: semanticId.optional(),
  placement: z.enum(['new-page', 'current-page']).optional().describe('内容配方省略或new-page时新建页；current-page把独立题干与完整互动插入当前基础演示/空间页，保留已有内容，仅支持选择、揭示、分类排序、连续变量。背景必须省略placement，适用范围用slots.scope。'),
  x: z.number().finite().optional(), y: z.number().finite().optional(),
  width: z.number().finite().positive().optional().describe('current-page的题干与互动组合区域宽度；省略用页面比例默认。'),
  height: z.number().finite().positive().optional().describe('current-page的题干与互动组合区域高度；x/y是区域左上角，省略沿已有插入默认。'),
}).strict()
export const courseProductivityInputSchema = z.object({ target: semanticId, request: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fields'), scope: z.literal('course'), replacements: z.record(semanticId, z.string()).optional()
    .describe('手填时提供 surface.remix.inspect(scope=course) 的字段引用和新文字。'),
    table: z.object({ from: semanticId.describe('任务已授权的 Markdown 对照表文件路径。'),
      columns: z.object({ page: semanticId, original: semanticId, replacement: semanticId }).strict()
        .describe('填写实际表头。page 列采用从 1 起的页码或完整页面名称。'),
      lineBreak: semanticId.optional().describe('仅当业务表用特定文字表示换行时，填写该字面标记。'),
    }).strict().optional().describe('有馆方等用户定稿对照表时直接采用整表，target 用副本的文档句柄，无需逐行誊写。'),
  }).strict().superRefine((request, context) => {
    if (Boolean(request.replacements) === Boolean(request.table))
      context.addIssue({ code: 'custom', message: 'fields 需要提供 replacements 或 table 其中一种。' })
  }),
  z.object({ kind: z.literal('text'), scope: z.enum(['page', 'surface', 'course']), find: z.string().min(1), replacement: z.string() }).strict(),
  z.object({ kind: z.literal('color'), scope: z.enum(['page', 'surface', 'course']), tokenId: semanticId,
    property: z.enum(['text', 'fill', 'stroke', 'background', 'all']) }).strict(),
]) }).strict()
export const surfaceDuplicateInputSchema = z.object({ target: semanticId,
  title: z.string().optional().describe('新页面标题；省略时沿用此操作默认的副本标题。'),
  placement: z.enum(['after-reference', 'end']).optional().describe('默认在参考页后插入；end 放到参考页所在容器末尾，保持其他页面顺序。'),
}).strict()
export const surfaceRemixInputSchema = surfaceDuplicateInputSchema.extend({ replacements: z.record(z.string(), z.string()) })
const objectInsertOptionsSchema = z.object({
  label: z.string().trim().min(1).optional().describe('对象在编辑器图层中的名称，可用于宿主跨组接线；可见文字用 text。'),
  click: clickInteractionInputSchema.optional().describe('同次绑定正式点击规则；location-go 的 value 使用已观察目的页面句柄或路径；scene.next/scene.previous无需value，audio-play 使用已配置声音。'),
  text: z.string().optional(), shapeType: shapeDataSchema.shape.shapeType.optional(), chartType: z.enum(['bar', 'line', 'area', 'pie', 'donut']).optional(),
  table: tableContentInputSchema.optional().describe('表格的完整可见文字矩阵 {rows:[[...]],headerRowCount?}；软件分配行列/单元格身份，仅 kind=table 使用。'),
  chart: chartTableDataSchema.optional().describe('图表分类与系列数值；软件分配分类、系列和点身份，仅 kind=chart 使用。'),
  choice: interactionBusinessInputSchemas.choice.optional().describe('独立选择题可用 options:[{text,correct:true?}]，或 rule 配 options:[[实际属性],…] 自动判题。已有题干可省略 prompt，按答案数推导单选或多选。'),
  reveal: interactionBusinessInputSchemas.reveal.optional().describe('独立逐步揭示：steps为真实步骤数组，initialStep默认0。'),
  sort: interactionBusinessInputSchemas.sort.optional().describe('独立排序：items为项目文字数组；默认其顺序就是正确顺序，也可用correctOrder序号数组明确。'),
  variable: interactionBusinessInputSchemas.variable.optional().describe('独立连续变量：min、max、multiplier为业务事实；value默认min，step默认范围的1/100。'),
  x: z.number().finite().optional(), y: z.number().finite().optional(), width: z.number().positive().optional(), height: z.number().positive().optional(),
  center: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(), index: z.number().int().nonnegative().optional(),
  after: semanticId.optional().describe('同一插入容器内已观察的整对象句柄，在该对象之后插入。'),
  at: semanticId.optional().describe('已观察的Flow正文光标或文字选区句柄；保所选内容，在逻辑末端拆段插入。'),
  destination: z.enum(['document', 'paper']).optional(),
}).strict()
const shapeInsertOptionsSchema = objectInsertOptionsSchema.extend({ kind: z.literal('shape'),
  appearance: shapeStyleSchema.partial().strict().optional().describe('图形的专业样式，填写 fillColor、borderColor、borderWidth 等实际字段。省略字段保留默认样式。') })
const otherInsertOptionsSchema = objectInsertOptionsSchema.extend({
  kind: z.enum(['text', 'formula', 'table', 'chart', 'input', 'choice', 'reveal', 'sort', 'variable']),
  appearance: professionalAppearanceInputSchema.optional().describe('可选初始专业外观，只覆盖提供字段。新建文字、公式、图表提供 backgroundColor 时默认不透明，显式 backgroundOpacity:0 保持透明。文字/公式支持 fontSize、color、bold、lineHeight、shadows 等。表格、图表使用其公开专业 style 字段。input 和独立互动组件不接受 appearance。'),
})
export const objectInsertInputSchema = z.union([
  z.discriminatedUnion('kind', [
    shapeInsertOptionsSchema.extend({ target: semanticId }),
    otherInsertOptionsSchema.extend({ target: semanticId }),
  ]),
  z.discriminatedUnion('kind', [
    shapeInsertOptionsSchema.extend({ project: semanticId.optional(), path: semanticId }),
    otherInsertOptionsSchema.extend({ project: semanticId.optional(), path: semanticId }),
  ]),
]).superRefine((value, context) => {
  if (value.table && value.kind !== 'table') context.addIssue({ code: 'custom', path: ['table'], message: 'table 内容仅用于插入表格' })
  if (value.chart && value.kind !== 'chart') context.addIssue({ code: 'custom', path: ['chart'], message: 'chart 内容仅用于插入图表' })
  for (const kind of ['choice', 'reveal', 'sort', 'variable'] as const) {
    if (value[kind] && value.kind !== kind) context.addIssue({ code: 'custom', path: [kind], message: `${kind} 内容仅用于插入对应互动` })
    if (value.kind === kind && !value[kind]) context.addIssue({ code: 'custom', path: [kind], message: `请提供 ${kind} 的真实业务输入` })
  }
  if (isInteractionKind(value.kind) && value.appearance !== undefined)
    context.addIssue({ code: 'custom', path: ['appearance'], message: '互动外观通过创建后的局部 Source 或 style 调整；不使用专业元素 appearance。' })
  if ([value.index, value.after, value.at].filter(value => value !== undefined).length > 1)
    context.addIssue({ code: 'custom', message: 'index、after、at 只能指定一种插入位置' })
  if (value.at && value.destination === 'paper') context.addIssue({ code: 'custom', path: ['at'], message: '正文光标只能用于正文插入' })
})
const tableShape = tableNativeContentObjectSchema.shape
const tableEditSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reader-fill'), cellId: semanticId, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal('cell-text'), cellId: semanticId, text: z.string() }).strict(),
  z.object({ kind: z.enum(['cell-content', 'last-cell-append']), cellId: semanticId, content: documentTextContentSchema }).strict(),
  z.object({ kind: z.literal('cell-style'), cellId: semanticId, stylePatch: tableShape.rows.element.shape.cells.element.shape.style.unwrap().partial() }).strict(),
  z.object({ kind: z.literal('table-style'), stylePatch: tableShape.style.partial() }).strict(),
  z.object({ kind: z.literal('row-height'), rowId: semanticId, height: z.number().positive() }).strict(),
  z.object({ kind: z.literal('column-width'), columnId: semanticId, width: z.number().positive() }).strict(),
  z.object({ kind: z.literal('merge'), region: z.object({ rowIds: z.array(semanticId).min(1), columnIds: z.array(semanticId).min(1) }).strict() }).strict(),
  z.object({ kind: z.literal('split'), rowId: semanticId, columnId: semanticId }).strict(),
  z.object({ kind: z.literal('insert-row'), referenceRowId: semanticId, position: z.enum(['before', 'after']) }).strict(),
  z.object({ kind: z.literal('delete-row'), rowId: semanticId }).strict(),
  z.object({ kind: z.literal('reorder-rows'), orderedRowIds: z.array(semanticId).min(1) }).strict(),
  z.object({ kind: z.literal('move-row'), rowId: semanticId, direction: z.enum(['up', 'down']) }).strict(),
  z.object({ kind: z.literal('insert-column'), referenceColumnId: semanticId, position: z.enum(['before', 'after']), width: z.number().positive().optional() }).strict(),
  z.object({ kind: z.literal('delete-column'), columnId: semanticId }).strict(),
  z.object({ kind: z.literal('reorder-columns'), orderedColumnIds: z.array(semanticId).min(1) }).strict(),
  z.object({ kind: z.literal('move-column'), columnId: semanticId, direction: z.enum(['left', 'right']) }).strict(),
])
const chartShape = chartDataSchema.options[0].shape
const chartEditSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('title'), value: z.string() }).strict(),
  z.object({ type: z.literal('category'), categoryId: semanticId, label: z.string() }).strict(),
  z.object({ type: z.literal('series'), seriesId: semanticId, name: z.string().optional(), color: z.string().optional() }).strict(),
  z.object({ type: z.literal('point'), seriesId: semanticId, categoryId: semanticId, value: z.number().finite() }).strict(),
  z.object({ type: z.literal('style'), patch: chartShape.style.partial().extend({ holeSize: z.number().min(10).max(90).optional() }) }).strict(),
  chartTableDataSchema.extend({ type: z.literal('data') }).strict(),
  z.object({ type: z.literal('chart-type'), chartType: z.enum(['bar', 'line', 'area', 'pie', 'donut']), retainedSeriesId: semanticId.optional() }).strict(),
])
const inputRuleConfigSchema = z.discriminatedUnion('answerType', [
  z.object({ answerType: z.literal('text'), answers: z.array(z.string()).min(1), correct: z.array(interactionActionSchema).min(1), error: z.array(interactionActionSchema).min(1) }).strict(),
  z.object({ answerType: z.literal('number'), min: z.number().finite(), max: z.number().finite(), correct: z.array(interactionActionSchema).min(1), error: z.array(interactionActionSchema).min(1) }).strict(),
])
export const objectAuthorInputSchema = z.object({ target: semanticId, change: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('table'), edit: tableEditSchema }).strict(),
  z.object({ kind: z.literal('chart'), edit: chartEditSchema }).strict(),
  z.object({ kind: z.literal('text-interaction'), intent: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('annotation'), content: z.string().min(1), label: z.string().optional() }).strict(),
    z.object({ kind: z.literal('input'), label: z.string().optional(), placeholder: z.string().optional(), acceptedAnswers: z.array(z.string()).optional() }).strict(),
  ]) }).strict(),
  z.object({ kind: z.literal('input-rules'), request: z.discriminatedUnion('mode', [
    z.object({ mode: z.enum(['apply', 'rebuild']), config: inputRuleConfigSchema }).strict(), z.object({ mode: z.literal('unmanage') }).strict(),
  ]) }).strict(),
]) }).strict()

const ruleDraftSchema = z.object({ ...interactionRuleContentSchema.shape,
  actions: z.array(interactionActionStepSchema.omit({ id: true }).extend({ id: semanticId.optional() })).min(1),
}).strict()
export const interactionUpdateInputSchema = z.object({ target: semanticId, change: z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['add', 'reveal']), rule: ruleDraftSchema }).strict(),
  z.object({ kind: z.literal('update'), ruleId: semanticId, rule: ruleDraftSchema }).strict(),
  z.object({ kind: z.enum(['remove', 'duplicate']), ruleId: semanticId }).strict(),
  clickInteractionInputSchema.safeExtend({ kind: z.literal('click') }).strict(),
]) }).strict()
const guardSchema = courseProjectLogicSchema.shape.navigationGuards.element
export const courseLogicInputSchema = z.object({ target: semanticId, change: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('course-state.add'), declaration: courseStateDeclarationSchema }).strict(),
  z.object({ kind: z.literal('course-state.update'), key: semanticId, declaration: courseStateDeclarationSchema }).strict(),
  z.object({ kind: z.literal('course-state.delete'), key: semanticId }).strict(),
  z.object({ kind: z.literal('navigation-guard.add'), guard: guardSchema.omit({ id: true }) }).strict(),
  z.object({ kind: z.literal('navigation-guard.update'), guardId: semanticId, guard: guardSchema.omit({ id: true }) }).strict(),
  z.object({ kind: z.literal('navigation-guard.delete'), guardId: semanticId }).strict(),
  z.object({ kind: z.literal('network'), network: courseProjectLogicSchema.shape.network.unwrap() }).strict(),
]) }).strict()
export const courseMediaInputSchema = z.object({ target: semanticId, change: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('audio'), settings: courseProjectAudioSettingsSchema.omit({ sounds: true, channelVolumes: true, narrationDucking: true }).partial().extend({
    channelVolumes: courseProjectAudioSettingsSchema.shape.channelVolumes.partial().optional(),
    narrationDucking: courseProjectAudioSettingsSchema.shape.narrationDucking.partial().optional(),
  }) }).strict(),
  z.object({ kind: z.literal('sound'), soundId: semanticId, settings: courseProjectSoundDefinitionSchema.omit({ id: true }).partial().nullable() }).strict(),
  z.object({ kind: z.literal('import-sounds'), assets: z.array(semanticId).min(1) }).strict(),
]) }).strict()

const backgroundInputSchema = componentBackgroundSchema.extend({ source: z.string().min(1).optional()
  .describe('来源返回的 source 或已授权图片路径；软件登记资源，不需要拼接 assetId。') })
export const courseConfigureInputSchema = z.object({ target: z.string().min(1), settings: z.object({
  title: z.string().optional(), background: backgroundInputSchema.nullable().optional(),
  designTokens: courseProjectDesignTokensSchema.nullable().optional(),
  playback: z.object({ controls: z.enum(['canvas', 'none']).optional(), keyboardNavigation: z.boolean().optional(),
    hostNavigation: projectHostNavigationSchema.optional().describe('宿主补充导航策略：intentionally-hidden 明确关闭，auto 恢复自动补充；保留已有作者导航。'),
    presenter: projectPresenterSettingsSchema.optional() }).strict().nullable().optional(),
}).strict() }).strict()
export const surfaceConfigureInputSchema = z.object({ target: z.string().min(1), settings: z.object({
  title: z.string().optional(), background: backgroundInputSchema.nullable().optional(),
  flowLayout: componentFlowAuthoringSchema.shape.layout.partial().optional(),
  resize: z.object({ designSize: z.object({ width: z.number().positive(), height: z.number().positive() }).strict().nullable(),
    mode: z.enum(['preserve', 'contain']).optional(), surfaceIds: z.array(z.string().min(1)).optional(), includeGlobal: z.boolean().optional() }).strict().optional(),
}).strict() }).strict()

export const objectStructureInputSchema = z.object({ target: z.string().min(1),
  action: z.enum(['remove', 'duplicate', 'move', 'reorder']),
  destination: z.string().min(1).optional().describe('move/duplicate 的已观察页面或容器句柄；省略duplicate保留原归属。'),
  index: z.number().int().nonnegative().optional(),
  direction: z.enum(['front', 'back', 'forward', 'backward']).optional(),
}).strict().superRefine((value, context) => {
  if (value.action === 'move' && !value.destination) context.addIssue({ code: 'custom', path: ['destination'], message: '移动需要目标容器' })
  if (value.action === 'reorder' && !value.direction) context.addIssue({ code: 'custom', path: ['direction'], message: '排序需要方向' })
})
export const objectPlaceInputSchema = z.object({ target: z.string().min(1), placement: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('global'), plane: z.enum(['underlay', 'overlay']).optional(), visibility: componentVisibilitySchema.optional(),
    atSurface: z.object({ surfaceId: z.string().min(1), visible: z.boolean() }).strict().optional() }).strict(),
  z.object({ kind: z.literal('flow-body'), parent: z.string().min(1).nullable().optional(), index: z.number().int().nonnegative().optional(),
    layout: componentFlowBodyLayoutSchema.partial().optional() }).strict(),
  z.object({ kind: z.literal('flow-overlay'), placement: componentFlowPlacementSchema, frame: componentFrameSchema.optional(),
    index: z.number().int().nonnegative().optional() }).strict(),
]) }).strict()

const coordinate = z.number().finite()
const sourceAuthoringInputSchema = z.union([
  z.object({ kind: z.literal('source'), source: z.string(), language: z.enum(['javascript', 'typescript']).optional() }).strict(),
  z.object({ kind: z.literal('source'), from: z.string().min(1), language: z.enum(['javascript', 'typescript']).optional() }).strict(),
  componentBuiltinImplementationSchema,
])
/** Public component properties; the Gateway emits canonical ComponentEdit operations. */
export const objectUpdatePropertiesInputSchema = z.object({
  frame: z.object({ x: coordinate.optional(), y: coordinate.optional(), width: coordinate.positive().optional(), height: coordinate.positive().optional() }).strict().optional(),
  rotation: coordinate.optional(), opacity: z.number().min(0).max(1).optional(),
  visible: z.boolean().optional(), locked: z.boolean().optional(), label: z.string().min(1).optional(),
  viewportPinned: z.boolean().optional().describe('全局对象是否固定在视口中；不授予教师导航权限'),
  playbackInitialVisibility: z.enum(['inherit', 'hidden']).optional(),
  stateBindings: z.record(z.string().min(1), z.string().min(1).nullable()).nullable().optional().describe('显式状态别名，值为已声明的 courseState.key。仅合并提供的别名，单个 null 删除该别名，整体 null 清除；Source 增强用 bindings.get/set/observe(alias)消费。普通同课复制继续共享，已有托管输入键复制映射时同步重绑；任意 JS 字符串不改写。'),
  appearance: professionalAppearanceInputSchema.optional().describe('目标真实专业外观的局部参数；文字可用 fontFamily、fontSize、color、shadows、lineHeight 等。shadows 是对象数组，每项使用 x、y、blur、color。表格、图表与图形使用其公开专业样式。只应用提供字段，不改变正文、位置或省略参数；实际适用键与类型由目标领域数据验证。复制已观察对象的外观优先 appearanceFrom；显式 appearance 字段覆盖来源同名字段。不支持项明确反馈，文字范围格式使用 text.format。'),
  appearanceFrom: z.object({
    target: semanticId.describe('已观察来源整对象的只读句柄；软件按该来源当前捕获内容读取外观。'),
    fields: z.array(z.string().min(1)).min(1).max(64)
      .refine(fields => new Set(fields).size === fields.length, '复制的外观字段不能重复')
      .meta({ uniqueItems: true }).describe('明确复制的外观字段，例如 color、shadows；不复制正文、位置、尺寸或未列出字段。'),
  }).strict().optional().describe('从已观察且可读的整对象确定性复制指定外观字段；不需要模型转抄 CSS，也不补默认值。可与 appearance 合并，显式字段覆盖来源字段。'),
  data: jsonValueSchema.describe('Only supplied data properties change; omitted properties are preserved. Professional appearance, sizing, style, crop, feather, filters and poster records accept partial properties. Arrays and content values use their existing complete-value format.').optional(),
  style: z.record(z.string(), jsonValueSchema).describe('Only supplied style properties change; omitted properties are preserved. Use null to explicitly clear a CSS value.').optional(),
  implementation: sourceAuthoringInputSchema.nullable().optional().describe('源码只需 source 正文或 from 文件路径；省略 language 保留现有语言。null 恢复定义实现。workspace、模块和资源绑定由软件维护。'),
}).strict()

/** Paths bind the observed project file to its formal instance inside the Gateway. */
export const contentDependenciesSchema = z.array(z.string().min(1)).optional()
  .describe('仅填写生成本次修改确实依赖的其他已读取对象句柄或工程路径。例如用表格值更新图表时填表格路径。')
export const objectUpdateInputSchema = z.union([
  z.object({ target: z.string().min(1).max(100), properties: objectUpdatePropertiesInputSchema, dependsOn: contentDependenciesSchema }).strict(),
  z.object({ project: z.string().min(1).max(1000).optional(), path: z.string().min(1),
    properties: objectUpdatePropertiesInputSchema, dependsOn: contentDependenciesSchema }).strict(),
])

export const objectConvertOptionsInputSchema = z.object({
  to: z.literal('chart'),
  chartType: z.enum(['bar', 'line', 'area', 'pie', 'donut']).optional(),
  title: z.string().optional(),
  categoryColumn: z.number().int().positive().describe('Category column, counted from 1. Defaults to the first column.').optional(),
  valueColumns: z.array(z.number().int().positive()).min(1).describe('Numeric series columns, counted from 1. Defaults to all columns except the category column.').optional(),
}).strict()
export const objectConvertInputSchema = z.union([
  objectConvertOptionsInputSchema.extend({ target: z.string().min(1).max(100) }).strict(),
  objectConvertOptionsInputSchema.extend({ project: z.string().min(1).max(1000).optional(), path: z.string().min(1) }).strict(),
])
