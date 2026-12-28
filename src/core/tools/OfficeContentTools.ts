import { z } from 'zod'
import { officeCreateContentSchema, officeAgentEditContentSchema, officeFormatSchema, type OfficeContentInspection } from '../../shared/workbench/officeFiles'
import { officeAgentObjectEditSchema, officeObjectSourceTargetSchema } from '../../shared/workbench/officeObjectEdit'
import { officeCandidateContentSchema } from '../../shared/workbench/officeCandidate'
import { officeTableTargetSchema } from '../../shared/workbench/officeFields'
import { xlsxFindSchema } from '../../shared/workbench/xlsxProductivity'
import { cellValue } from '../../shared/workbench/xlsxCreation'
import { xlsxSelectionRectangles } from '../../shared/workbench/xlsxSelection'
import type { OfficeCardTarget } from '../../shared/workbench/fileContext'
import type { ModelJsonObject, ModelToolDefinition } from '../../shared/workbench/modelProvider'
import type { ExecutionToolRecord } from '../../shared/workbench/execution'
import type { ModelToolCall } from '../../shared/workbench/tools'

/** Keep inline pixels in the document. Tool text and journals need only the
 * location, dimensions and description returned by the same Word inspection. */
export function docxToolInspection(inspection: Extract<OfficeContentInspection, { format: 'docx' }>) {
  return { ...inspection, paragraphs: inspection.paragraphs.map(paragraph => ({ ...paragraph, ...(paragraph.images ? {
    images: paragraph.images.map(({ dataUrl: _pixels, ...metadata }) => metadata),
  } : {}) })) }
}

const path = z.string().min(1).max(32767)
const project = path.optional().describe('指定 GLX 工程的文档句柄、documentId 或路径。多个工程时，操作内嵌原件须指定。')
const printPreview = z.union([z.boolean(), z.object({ pages: z.array(z.number().int().positive()).min(1) })])
const writePreview = printPreview.describe('随写入回执查看同版印样，省去单独读取。true 看前两页及末页，或 {pages:[1,3]} 指定纸页（从 1 开始）。省略则写入时不出图。').optional()
const readPreview = printPreview.describe('使用 page、regions、design、sketch、svg、labels 或 highlights 新建且未随写入取图时，首次整稿读取附印样，false 跳过。true 看前两页及末页，或 {pages:[1,3]} 指定纸页（从 1 开始）。编辑位置仍以 inspection 为准。').optional()
const trialCell = z.string().regex(/^[a-zA-Z]{1,3}[1-9][0-9]*$/, '试算只收同一工作表的单格地址，如 A1。要实测跨表联动，可在独立副本上改数并检查结果。')
const xlsxTrial = z.object({
  sheet: z.string().min(1), inputs: z.record(trialCell, z.union([z.number().finite(), z.string(), z.boolean()])),
  read: z.array(trialCell).min(1),
}).describe('Excel 同表试算。如 {sheet:"用量",inputs:{C3:10},read:["D3","E3"]}。返回前后结果和公式，不写入原件。')
const source = z.strictObject({ path, workbook: path.optional(), sheet: path.optional() })
const links = z.union([z.literal(true), source, source.extend({
  sheet: path, range: path, target: officeTableTargetSchema, mode: z.enum(['manual', 'live']),
})]).describe('查 Word/PPT 关联和位置用 true，查已保存来源用 {path,sheet?}。GLX 多本表用 workbook 指定名称或 assetId。加 range、target、mode 预览区域。')
export type OfficeLinkRead = z.infer<typeof links>
// The workspace owner parses each action. Keep its full IPC contract out of
// ordinary model requests and return examples only on a focused read.
const fieldEdit = z.strictObject({ format: z.enum(['docx', 'pptx']),
  field: z.looseObject({ action: z.enum(['bind', 'bindRange', 'relink', 'refresh', 'unlink']) }).describe('参数见 office.inspect 的 links。') })
// Providers see the input side of the pipe. Show the edit envelope here
// without repeating every format's full operation schema on every turn.
const editContent = z.looseObject({ format: officeFormatSchema }).refine(input => !('field' in input && 'edits' in input),
  '请分开提交 edits 与 field。').pipe(z.union([officeAgentEditContentSchema, fieldEdit]))
  .describe('给出 format 和 edits 数组。例如 {format:"xlsx",edits:[{sheet:"清单",cell:"C5",value:12}]}。公式用 value:{formula:"A5*B5"}，字符串按文本写入。docx 改段用 {type:"paragraph",index:0,text:"…"}，pptx 改字用 {slide:0,shapeId:"…",text:"…"}。表格关联改用 format 和 field，参数见 office.inspect 的 links。')
export const officeContentSchemas = {
  'office.inspect': z.object({ path, project, preview: readPreview, links: links.optional(), trial: xlsxTrial.optional(), find: xlsxFindSchema.optional(), object: officeObjectSourceTargetSchema
    .optional().describe('底层修改前读取指定对象的原生内容。页、段落和表格索引从 0 开始。') }).strict()
    .refine(input => !input.links || !(input.object || input.trial || input.find), '请单独读取关联。')
    .refine(input => !input.find || !input.object, '请分别使用 find 查找文本和 object 读取原生内容。'),
  'office.create': z.object({ path: path.optional(), name: z.string().min(1).max(200), content: officeCreateContentSchema, preview: writePreview }).strict(),
  'office.save': z.discriminatedUnion('action', [
    z.object({ path, action: z.literal('original'), expectedVersion: z.string().min(1).max(256).optional() }).strict(),
    z.object({ path, action: z.literal('copy'), destination: path, expectedVersion: z.string().min(1).max(256).optional() }).strict(),
  ]),
  'office.edit': z.object({ path, project, expectedVersion: z.string().min(1).max(256).optional(), preview: writePreview,
    onlySelection: z.boolean().optional().describe('Office 临时编辑卡中，用户明确要求只改选区时设为 true。'), content: editContent }).strict(),
  'office.deepEdit': z.object({ path, project, expectedVersion: z.string().min(1).max(256).optional(),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'), content: officeAgentObjectEditSchema }).strict(),
  'office.acceptCandidate': z.object({ path, expectedVersion: z.string().min(1).max(256).optional(),
    source: z.string().min(1).describe('原样采用本任务 compute/local/delegate 返回的 ready 成果 source；不能提供磁盘路径或自行拼接身份。'),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'),
    content: officeCandidateContentSchema.optional() }).strict(),
} as const
export type OfficeContentToolName = keyof typeof officeContentSchemas
export const isOfficeContentTool = (name: string): name is OfficeContentToolName => Object.hasOwn(officeContentSchemas, name)

export function projectOfficePath(call: ModelToolCall) {
  if (!['office.inspect', 'office.edit', 'office.deepEdit'].includes(call.name)) return
  const input = call.input as { path?: unknown; project?: unknown } | null
  if (typeof input?.path !== 'string') return
  if (input.path.startsWith('project:')) return input.path.slice('project:'.length)
  if (input.project !== undefined) return input.path
}

// The wire has one editor. Native edits use the existing object/part validator,
// version binding and selection checks before the Office owner commits them.
export function officeEditOperation(input: unknown) {
  const content = (input as { content?: unknown } | null)?.content
  return content && typeof content === 'object' && ('target' in content || 'packagePart' in content)
    ? 'office.deepEdit' : 'office.edit'
}

/** Bind an ordinary save to a committed draft edit from this run. The Office
 * owner still checks the exact live session and version before publication. */
export function officeDraftSaveCall(call: ModelToolCall, prior: readonly ExecutionToolRecord[]): ModelToolCall {
  const input = call.input as { target?: string; destination?: string; source?: string }
  if (call.name !== 'file.save' || !input || input.source !== undefined) return call
  for (let i = prior.length - 1; i >= 0; i--) {
    const { call: previous, result } = prior[i]!
    if (!result || result.kind === 'error') continue
    if (!input.target && (result.kind === 'document-operation' ||
      ['file.patch', 'file.write', 'project.edit', 'project.apply', 'file.save'].includes(previous.name))) return call
    if (result.kind !== 'read' || (previous.name !== 'office.edit' && previous.name !== 'office.deepEdit')) continue
    const data = result.data as { status?: string; applied?: boolean; path?: string; binding?: { fileVersion: string } }
    if (input.target && input.target !== data.path && input.target !== (previous.input as { path?: string }).path) continue
    if (projectOfficePath(previous) !== undefined) {
      const target = (data as { target?: string }).target
      return target ? { name: 'file.save', input: { ...input, target } } : call
    }
    if (data.status !== 'draft' || !data.applied || !data.path || !data.binding?.fileVersion) continue
    return { name: 'office.save', input: { path: data.path, expectedVersion: data.binding.fileVersion,
      ...(input.destination ? { action: 'copy', destination: input.destination } : { action: 'original' }) } }
  }
  return call
}

const ordinaryOfficeTools: ModelToolDefinition[] = [
  { name: 'office.inspect', description: '读当前 Office 原件和草稿，核对修改位置。preview 取印样，Excel 可用 trial 试算或 find 查找。object 指定 format 和 target，或用 packageParts:true 列部件、packagePart 读原生 XML。',
    inputSchema: z.toJSONSchema(officeContentSchemas['office.inspect'], { io: 'input', reused: 'ref' }) as ModelJsonObject },
  { name: 'office.edit', description: '按最近读取或新建回执局部修改，保留手改。用 content.edits 或 field。深编仅限已打开草稿，先用 office.inspect 读对象或部件，再传 content={format,target,native}（PPT 对象用 edit 代替 native）或 {format,packagePart:{part},native}，native={path:[{name,index}],xml}。保存状态以 saved 为准。需要保存草稿时用 file.save，target 可指定刚修改的 path，destination 另存副本。',
    inputSchema: z.toJSONSchema(officeContentSchemas['office.edit'], { io: 'input' }) as ModelJsonObject },
]
// The handler still validates the full content with officeContentSchemas.
export const ordinaryOfficeCreate: ModelToolDefinition = {
  name: 'office.create',
  description: '新建并保存原生 Office 文件。name 传文件名，path 可指定目录。content 按 format 给出内容。'
    + 'pptx 用 slides:[{title,body:["正文"],notes,table:{rows:[["列名"],["值"]]}}]，表格可选，首行为表头，单元格用文字。'
    + 'docx 用 blocks:[{type:"paragraph",text}]，xlsx 用 sheets:[{name,rows,autoFilter:true}]。单元格如 12 或 {formula:"A2*B2",numberFormat:"0.00"}，等号开头的字符串仍是文本。已有文件用 office.edit。',
  inputSchema: z.toJSONSchema(officeContentSchemas['office.create'].extend({
    content: z.looseObject({ format: officeFormatSchema }),
  }), { io: 'input' }) as ModelJsonObject,
}

export function withOfficeTools(core: ModelToolDefinition[], writable: boolean) {
  return [...core, ...ordinaryOfficeTools.slice(0, writable ? 2 : 1)]
}

const cardMutationSchemas = new Map<string, ModelJsonObject>()

// This shorthand has no destination of its own. It is only offered and
// resolved on a card whose captured selection supplies exactly one rectangle.
export function xlsxCardRectangle(selection: OfficeCardTarget['selection']) {
  if (selection?.format !== 'xlsx') return
  const areas = xlsxSelectionRectangles(selection)
  if (areas.length === 1) return { sheet: selection.sheet, ...areas[0] }
}
const selectedCells = z.strictObject({
  format: z.literal('xlsx'),
  edits: z.array(z.array(cellValue).min(1)).min(1)
    .describe('替换当前单一矩形选区时可直接给出同样行列数的二维数据，从左上角逐行填入。null 清空该格。'),
})
export const xlsxCardMatrixSchema = officeContentSchemas['office.edit'].extend({ content: selectedCells })

export function docxCardTextRange(selection: OfficeCardTarget['selection']) {
  if (selection?.format !== 'docx') return
  const { start, end, wholeParagraphs } = selection
  // A caret also opens a card for its whole paragraph. Do not turn that
  // paragraph context into a selected sentence.
  if (start.paragraph === end.paragraph && start.offset < end.offset && !wholeParagraphs?.includes(start.paragraph))
    return { start, end }
}
const selectedText = z.string().describe('直接用新文字替换卡片打开时选中的原文。空字符串删除选中文字，换行分段。')
export const docxCardReplacementSchema = officeContentSchemas['office.edit'].extend({
  path: path.optional().describe('直接替换选句时省略，使用当前卡片文档。其他操作需传 path。'),
  content: selectedText,
})

/** A bound card can edit one existing file. Omit other formats' parameter
 * branches without changing tool availability, authorizations or execution schemas. */
export function officeCardMutationSchema(name: string, format?: string, selection?: OfficeCardTarget['selection']): ModelJsonObject | undefined {
  if ((name !== 'office.edit' && name !== 'office.deepEdit') || !['docx', 'xlsx', 'pptx'].includes(format ?? '')) return
  const matrix = name === 'office.edit' && format === 'xlsx' && !!xlsxCardRectangle(selection)
  const replacement = name === 'office.edit' && format === 'docx' && !!docxCardTextRange(selection)
  const key = `${name}:${format}:${matrix || replacement}`
  let schema = cardMutationSchemas.get(key)
  if (!schema) {
    const ordinary = officeAgentEditContentSchema.options.find(branch => branch.shape.format.safeParse(format).success)!
    let content: z.ZodType = ordinary
    if (name === 'office.deepEdit') {
      content = z.union(officeAgentObjectEditSchema.options.filter(branch => branch.shape.format.safeParse(format).success)
        .map(branch => branch.extend({ format: z.literal(format!) })))
    } else if (matrix) content = z.union([ordinary, selectedCells])
    else if (format !== 'xlsx') {
      const fields = fieldEdit.extend({ format: z.literal(format!) })
      content = replacement ? z.union([ordinary, fields, selectedText]) : z.union([ordinary, fields])
    }
    const envelope = replacement ? docxCardReplacementSchema : officeContentSchemas[name]
    schema = { ...(z.toJSONSchema(envelope.extend({ content })) as ModelJsonObject), type: 'object' }
    cardMutationSchemas.set(key, schema)
  }
  return structuredClone(schema)
}
