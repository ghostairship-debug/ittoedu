import { z } from 'zod'
import { officeCreateContentSchema, officeAgentEditContentSchema } from '../../shared/workbench/officeFiles'
import { officeAgentObjectEditSchema, officeObjectSourceTargetSchema } from '../../shared/workbench/officeObjectEdit'
import { officeCandidateContentSchema } from '../../shared/workbench/officeCandidate'
import { officeTableTargetSchema } from '../../shared/workbench/officeFields'
import { xlsxFindSchema } from '../../shared/workbench/xlsxProductivity'
import { cellValue } from '../../shared/workbench/xlsxCreation'
import { xlsxSelectionRectangles } from '../../shared/workbench/xlsxSelection'
import type { OfficeCardTarget } from '../../shared/workbench/fileContext'
import type { ModelJsonObject } from '../../shared/workbench/modelProvider'

const path = z.string().min(1).max(32767)
const printPreview = z.union([z.boolean(), z.object({ pages: z.array(z.number().int().positive()).min(1) })])
const writePreview = printPreview.describe('随写入回执查看同版印样，省去单独读取。true 看前两页及末页，或 {pages:[1,3]} 指定纸页（从 1 开始）。省略则写入时不出图。').optional()
const readPreview = printPreview.describe('使用 page、regions、design、sketch、svg、labels 或 highlights 新建且未随写入取图时，首次整稿读取附印样，false 跳过。true 看前两页及末页，或 {pages:[1,3]} 指定纸页（从 1 开始）。编辑位置仍以 inspection 为准。').optional()
const trialCell = z.string().regex(/^[a-zA-Z]{1,3}[1-9][0-9]*$/)
const xlsxTrial = z.object({
  sheet: z.string().min(1), inputs: z.record(trialCell, z.union([z.number().finite(), z.string(), z.boolean()])),
  read: z.array(trialCell).min(1),
}).describe('Excel 只读试算。如 {sheet:"用量",inputs:{C3:10},read:["D3","E3"]}。返回变更前后的结果和公式，不写入原件。')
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
const editContent = z.looseObject({}).refine(input => !('field' in input && 'edits' in input),
  '请分开提交 edits 与 field。').pipe(z.union([officeAgentEditContentSchema, fieldEdit]))
  .describe('给出 format 和 edits 数组。例如 {format:"xlsx",edits:[{sheet:"清单",cell:"C5",value:12}]}。docx 改段用 {type:"paragraph",index:0,text:"…"}，pptx 改字用 {slide:0,shapeId:"…",text:"…"}。表格关联改用 format 和 field，参数见 office.inspect 的 links。')
export const officeContentSchemas = {
  'office.inspect': z.object({ path, preview: readPreview, links: links.optional(), trial: xlsxTrial.optional(), find: xlsxFindSchema.optional(), object: officeObjectSourceTargetSchema
    .optional().describe('底层修改前读取指定对象的原生内容。页、段落和表格索引从 0 开始。') }).strict()
    .refine(input => !input.links || !(input.object || input.trial || input.find), '请单独读取关联。')
    .refine(input => !input.find || !input.object, '请分别使用 find 查找文本和 object 读取原生内容。'),
  'office.create': z.object({ path: path.optional(), name: z.string().min(1).max(200), content: officeCreateContentSchema, preview: writePreview }).strict(),
  'office.save': z.discriminatedUnion('action', [
    z.object({ path, action: z.literal('original'), expectedVersion: z.string().min(1).max(256).optional() }).strict(),
    z.object({ path, action: z.literal('copy'), destination: path, expectedVersion: z.string().min(1).max(256).optional() }).strict(),
  ]),
  'office.edit': z.object({ path, expectedVersion: z.string().min(1).max(256).optional(), preview: writePreview,
    onlySelection: z.boolean().optional().describe('Office 临时编辑卡中，用户明确要求只改选区时设为 true。'), content: editContent }).strict(),
  'office.deepEdit': z.object({ path, expectedVersion: z.string().min(1).max(256).optional(),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'), content: officeAgentObjectEditSchema }).strict(),
  'office.acceptCandidate': z.object({ path, expectedVersion: z.string().min(1).max(256),
    source: z.string().min(1).describe('原样采用本任务 compute/local/delegate 返回的 ready 成果 source；不能提供磁盘路径或自行拼接身份。'),
    onlySelection: z.boolean().optional().describe('用户明确要求只改选区时设为 true。'),
    content: officeCandidateContentSchema }).strict(),
} as const
export type OfficeContentToolName = keyof typeof officeContentSchemas
export const isOfficeContentTool = (name: string): name is OfficeContentToolName => Object.hasOwn(officeContentSchemas, name)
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
export const officeContentTools = (Object.keys(officeContentSchemas) as OfficeContentToolName[]).map(name => ({
  name,
  description: ({
    'office.save': '保存本任务刚改过的 Office 草稿。用户明确要保存原件时用 action:"original"。保留原件另交新表用 action:"copy" 和新文件路径 destination，源草稿保留。GLX 实时关联跟随已保存文件，换表要另关联新路径。',
    'office.inspect': '读取当前 DOCX、XLSX 或 PPTX 的共同草稿、表格、工作表、幻灯片对象、图表和动画。传 path 读取内容，加 preview:true 取得实际印样及定位线索，office.edit 自动绑定此次观察到的版本。XLSX 可用 trial:{sheet,inputs:{C3:10},read:["D3"]} 在副本试算。传 find:{text,sheets?:"all"|表名数组,areas?,caseSensitive?,exact?,formulas?} 仅返回可见命中 matches。底层编辑可用object:{format:"xlsx",packageParts:true}列部件，用object:{format:"xlsx",packagePart:"xl/workbook.xml"}读部件，format须与文件一致。',
    'office.create': '用内容新建并保存 Word、Excel 或 PowerPoint 原格式文件。content 提供段落/表格、工作表数据/公式或幻灯片内容；软件负责文件组装、登记和保存。path 为目标目录，省略时用会话所属位置；name 为文件名。最外层加 preview:true 同时返回印样和可编辑位置。',
    'office.edit': '沿用本任务最近一次读取或写入回执中的版本和位置，未观察时先 office.inspect。最外层加 preview:true 同时查看修改后印样。局部修改进入统一撤销历史，已打开文件保留可编辑草稿，写盘以 saved 为准。DOCX 的 tableRowHeight 用 table、row、minHeightMm 改行高，0 恢复自动。insertImage 在 after 段落后插图，PPTX replaceImage 原位换图，两者直接传本任务图片 source 或 resource 到 source 字段。imageSize 用 images[].index 定位，单改替代文字只填 image 和 alt。XLSX 公式编辑用 {sheet,cell,value:{formula:"A1+B1"}}，字符串不计算。支持工作表、chartAdd 图表、crossSummary 可见行交叉汇总到新表、replaceText 跨表替换可见文本常量。不支持的公式保留并报告计算范围。PPTX 沿用零基 slide、shapeId，软件补齐幻灯片及图表部件和版本。replacePhrase 用 from、to 原位换唯一短语。chartValue 给出 series、point 和 value，同步数值缓存和内嵌工作簿。notes 用 slide 和 text 整页改已有演讲者备注，可与 chartValue 同批提交。animationTiming 仅改可编辑行为时长。',
    'office.deepEdit': '当常规 office.edit 无法表达需要的修改时，按对象或原生 XML 部件修改已打开的 Office 草稿。可增删、重组原生节点并更新依赖关系。先用 office.inspect 读取目标，PPT 对象给 slide 和 shapeId，原生部件给 part，软件沿用观察版本。修改进入当前草稿和统一撤销历史。冲突时按报错位置读取最新稿并修正。',
    'office.acceptCandidate': '接受本任务已就绪的完整 DOCX/XLSX/PPTX 候选。先 office.inspect 读取原件版本及将修改的原生部件；用 compute.run 等既有工具在冻结输入副本上生成候选，原样传回 source。content.changes 声明目标部件、原部件版本和可选 XML 子树，未声明结构必须保全。软件校验实际差异、关系和选区，合并无关人工草稿，对最终 Excel 重算，并进入共同 History；打开的文件保持未保存。不要另行覆盖原件。冲突或无法证明保全时拒绝。路径声明错误且回执确认未修改时，按当前XML纠正声明后可重试同一ready候选；不得扩大目标范围或把拒绝回执报告为修改成功。',
  })[name],
  inputSchema: { ...(z.toJSONSchema(officeContentSchemas[name]) as ModelJsonObject), type: 'object' },
}))
