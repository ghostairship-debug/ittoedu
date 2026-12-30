import { z } from 'zod'
import { MAX_XLSX_SELECTION_AREAS, parseXlsxSelectionRange } from './xlsxSelection'

const xlsxAreaSchema = z.string().min(1).max(32).refine(value => {
  try { parseXlsxSelectionRange(value); return true } catch { return false }
}, '无效或越界的 Excel 选区。')
const index = z.number().int().nonnegative()
const pptxTableCells = z.array(z.strictObject({ row: index, column: index })).min(1)
export type PptxTableCell = z.infer<typeof pptxTableCells>[number]

/** Discovery and reference metadata. No field here is a write grant. */
export const fileFocusSchema = z.object({
  page: z.number().int().nonnegative().optional(), part: z.string().min(1).optional(),
  shapeIds: z.array(z.string().min(1)).optional(), tableCells: pptxTableCells.optional(),
  sheet: z.string().min(1).optional(), range: z.string().min(1).optional(),
  ranges: z.array(xlsxAreaSchema).min(1).max(MAX_XLSX_SELECTION_AREAS).optional(),
  paragraphId: z.string().min(1).optional(), paragraph: z.number().int().nonnegative().optional(),
  image: z.number().int().nonnegative().optional(), imageName: z.string().min(1).optional(),
}).strict()
export const openWorkbenchFileSchema = z.object({
  path: z.string().min(1), name: z.string().optional(), format: z.string().min(1), active: z.boolean(),
  fileVersion: z.string().min(1).optional(), bindingVersion: z.number().int().positive().optional(),
  documentId: z.string().min(1).optional(), epoch: z.string().min(1).optional(), revision: z.number().int().nonnegative().optional(),
  focus: fileFocusSchema.optional(),
}).strict()
export const executionFileReferenceSchema = z.object({
  path: z.string().min(1), scope: z.enum(['file', 'page', 'object', 'sheet', 'range', 'paragraph']),
  focus: fileFocusSchema.optional(), pinned: z.boolean(),
  fileVersion: z.string().min(1).optional(), bindingVersion: z.number().int().positive().optional(),
}).strict()
const textPosition = z.object({ paragraph: index, offset: index }).strict()
const officeCardSchema = z.object({
  path: z.string().min(1),
  bindingVersion: z.number().int().positive(),
  fileVersion: z.string().min(1),
  project: z.strictObject({ documentId: z.string().min(1), epoch: z.string().min(1), revision: index }).optional(),
  separateBlockId: z.string().min(1).optional(),
  restrictToSelection: z.boolean().optional(),
  selection: z.discriminatedUnion('format', [
    z.object({ format: z.literal('docx'), start: textPosition, end: textPosition,
      wholeParagraphs: z.array(index).optional() }).strict(),
    z.object({ format: z.literal('xlsx'), sheet: z.string().min(1), range: xlsxAreaSchema.optional(),
      ranges: z.array(xlsxAreaSchema).min(1).max(MAX_XLSX_SELECTION_AREAS).optional() }).strict(),
    z.object({ format: z.literal('pptx'), page: index, part: z.string().min(1), shapeIds: z.array(z.string().min(1)).min(1),
      tableCells: pptxTableCells.optional(),
      text: z.array(z.object({ paragraph: index, run: index, from: index, to: index, prefix: z.string(), suffix: z.string() }).strict()).min(1).optional() }).strict(),
  ]).optional(),
}).strict().superRefine((value, context) => {
  if (value.project ? !value.path.startsWith('project:') || value.fileVersion.startsWith('office-draft:')
    : !value.fileVersion.startsWith('office-draft:'))
    context.addIssue({ code: 'custom', path: ['fileVersion'], message: '请使用当前原件的草稿版本。' })
  const selection = value.selection
  if (value.separateBlockId && !value.project)
    context.addIssue({ code: 'custom', path: ['separateBlockId'], message: '仅工程内的放置可以建立独立副本。' })
  if (selection?.format === 'xlsx' && (selection.range === undefined) === (selection.ranges === undefined))
    context.addIssue({ code: 'custom', path: ['selection'], message: 'Excel 选区必须且只能提供 range 或 ranges。' })
  if (selection?.format === 'pptx' && selection.tableCells && (selection.shapeIds.length !== 1 || selection.text))
    context.addIssue({ code: 'custom', path: ['selection'], message: 'PPT 表格选区须对应一张表格的单元格。' })
})
export const executionFileContextSchema = z.object({
  openFiles: z.array(openWorkbenchFileSchema), references: z.array(executionFileReferenceSchema),
  officeCard: officeCardSchema.optional(),
  storyboard: z.object({ version: z.string().min(1), data: z.string().min(1), single: z.enum(['still', 'video']).optional() }).strict().optional(),
}).strict()
export type OfficeCardTarget = z.infer<typeof officeCardSchema>

/** This records the user's limit, never the authority to edit an old selection.
 * Sending still needs the corresponding prepared Office card. */
export const officeOnlySchema = z.strictObject({
  path: z.string().min(1), selection: officeCardSchema.shape.selection,
})
export type ExecutionFileReference = z.infer<typeof executionFileReferenceSchema>
export type ExecutionFileContext = z.infer<typeof executionFileContextSchema>

const fileContextHeader = '已打开文件与本次引用（定位元数据，不包含文件内容，也不授予写入权限）：'
export function isExecutionFileContext(content: unknown) {
  return typeof content === 'string' && content.startsWith(fileContextHeader + '\n')
}

/** Kept separate from user text and authority; inspect the selected target before writing. */
export function formatExecutionFileContext(context: ExecutionFileContext | undefined): string {
  if (!context?.openFiles.length && !context?.references.length && !context?.officeCard) return ''
  const officeReference = !!context.officeCard || context.references.some(reference => {
    const opened = context.openFiles.find(file => file.path === reference.path)
    const format = opened?.format.toLowerCase() ?? reference.path.split(/[\\/]/).at(-1)?.split('.').at(-1)?.toLowerCase()
    return format === 'docx' || format === 'xlsx' || format === 'pptx'
  })
  return [
    fileContextHeader,
    '用户在当前消息中明确指定的目标优先；否则优先采用 pinned=true 的固定引用，再采用自动焦点引用。打开文件清单仅用于发现，不代表都被引用。',
    ...(officeReference ? [
      '元数据的 page、paragraph、image 使用从 0 开始的索引；用户界面的序号从 1 开始。图片 image 是选择时版本的绘图索引，结构变化后需结合所属 paragraph、媒体 part 与 imageName 重新核实；part 与 shapeIds 是保存时的 OOXML 身份，修改前仍需核实。',
      ...(context.references.some(reference => reference.focus?.tableCells) || context.officeCard?.selection?.format === 'pptx' && context.officeCard.selection.tableCells
        ? ['PPT 的 tableCells 列出选中单元格的零基 row、column，合并格取左上角。'] : []),
      'Excel focus.ranges 或 selection.ranges 表示同一工作表内多个独立矩形，区域之间的空隙不属于选区；不能用外接矩形代替。',
      ...(context.officeCard ? ['用 office.inspect 核对目标页、对象、段落或单元格，读取范围不增加写入权限。']
        : ['用 file.read(path) 读已引用的 Office 选区。按材料分片读取时再加 source=material。PPTX 的 pages 从 1 开始，DOCX 按段落、XLSX 按可见单元格读取。']),
    ] : []),
    JSON.stringify({ ...context, storyboard: undefined }),
    ...(context.officeCard?.project ? ['正在编辑 GLX 当前稿中的 Office 原件。沿用带 project: 前缀的原件路径。选区默认只提供上下文，明确要求只改选区时设 onlySelection=true。结果写回当前稿，无须另存。']
      : context.officeCard ? ['这是当前 Office 文件的临时 AI 编辑卡。选区是起始上下文。根据用户指令修改同一文件内必要的对象，保留其余内容。可按本任务已有授权读取其他文件和引用资料、进行计算并在冻结副本中准备候选。复杂整包修改用 office.acceptCandidate 接受已就绪的 source，不能通过本地代码或其他写入工具覆盖原件。用户明确要求只改选区时，每次修改都设置 onlySelection=true。若用户已启用仅修改此选区，工具会强制限制范围，且不提供能任意写入本地文件的 native compute/local；可用受控 Office 修改和只读材料工具。结果直接应用到当前草稿，请勿另行保存。'] : []),
  ].join('\n')
}
