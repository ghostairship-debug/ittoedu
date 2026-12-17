import { z } from 'zod'
import { tableNativeContentObjectSchema } from '../../shared/contracts/native-v1'
import type { NativeTableContent, NativeTableCell, NativeTableColumn, NativeTableRow } from '../../shared/contracts/native-v1/types'
import { documentTextContentSchema, documentTextLength, plainDocumentText, type FlowTextContent } from '../../shared/document/content'
import { nanoid } from 'nanoid'
export type TableCell = Omit<NativeTableCell,'text'> & { readerFill?: true } & ({text:string;content?:never}|{content:FlowTextContent;text?:never})
export type TableColumn = NativeTableColumn & {header?:FlowTextContent}
export type TableRow = Omit<NativeTableRow,'cells'> & {cells:TableCell[]}
export const TABLE_TRIAL_STATE = 'table.trial:'
/** Only the visible results selected by the author. Workbook files and paths stay outside GLX. */
const tableTrialSchema = z.object({
  input: z.string().regex(/^[A-Z]{1,3}[1-9]\d*$/),
  readerLabel: z.string().trim().min(1).optional(),
  minimum: z.number().int(), maximum: z.number().int(), original: z.number().int(), value: z.number().int(),
  fixed: z.array(z.object({ id: z.string().min(1), text: z.string().max(20_000) }).strict()).max(20_000).optional(),
  cells: z.array(z.object({
    id: z.string().min(1), values: z.array(z.string().max(20_000)).min(2).max(101),
  }).strict()).min(1).max(20_000),
}).strict().refine(trial => trial.maximum > trial.minimum && trial.maximum - trial.minimum <= 100
  && [trial.original, trial.value].every(n => n >= trial.minimum && n <= trial.maximum)
  && trial.cells.every(cell => cell.values.length === trial.maximum - trial.minimum + 1)
  && tableTrialCellIds(trial).size === trial.cells.length + (trial.fixed?.length ?? 0),
  '工作簿试算范围或结果不完整。')
export type TableTrial = z.infer<typeof tableTrialSchema>
export function tableTrialCellIds(trial: { cells: { id: string }[]; fixed?: { id: string }[] }) {
  return new Set([...trial.cells, ...(trial.fixed ?? [])].map(cell => cell.id))
}
export type TableData = Omit<NativeTableContent,'rows'|'columns'> & {rows:TableRow[];columns:TableColumn[];caption?:FlowTextContent;headerEnabled?:boolean;trial?:TableTrial}
/** Plain author content; row, column and cell identities are assigned by the table owner. */
export const tableContentInputSchema = z.object({
  rows: z.array(z.array(z.string().max(20_000)).min(1).max(100)).min(1).max(1000),
  headerRowCount: z.number().int().nonnegative().optional(),
}).strict().superRefine((value, context) => {
  const width = value.rows[0]?.length
  value.rows.forEach((row, index) => {
    if (row.length !== width) context.addIssue({ code: 'custom', path: ['rows', index], message: '表格每行的单元格数量必须相同' })
  })
  if (value.headerRowCount !== undefined && value.headerRowCount > value.rows.length)
    context.addIssue({ code: 'custom', path: ['headerRowCount'], message: '表头行数不能超过总行数' })
})
export type TableContentInput = z.infer<typeof tableContentInputSchema>
const native = tableNativeContentObjectSchema
const cell = native.shape.rows.element.shape.cells.element.extend({ readerFill: z.literal(true).optional() })
const richCell = cell.omit({text:true}).extend({content:documentTextContentSchema}).strict()
// Source supplies JavaScript objects: an optional content slot may be explicitly
// undefined. Normalize only these two slots; real conflicts and unknown keys stay strict.
const tableCellSchema = z.preprocess(value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const input = value as Record<string, unknown>
  const emptyText = Object.hasOwn(input, 'text') && input.text === undefined
  const emptyContent = Object.hasOwn(input, 'content') && input.content === undefined
  if (!emptyText && !emptyContent) return value
  const normalized = { ...input }
  if (emptyText) delete normalized.text
  if (emptyContent) delete normalized.content
  return normalized
}, z.union([cell, richCell]))
export function tableCellContent(value: TableCell): FlowTextContent { return value.content ?? {inlines:[{type:'text',text:value.text}]} }
export function canFillTableCell(cell: TableCell, isHeader: boolean, controlled?: ReadonlySet<string>) {
  return !isHeader && !controlled?.has(cell.id) && (cell.content ? !documentTextLength(cell.content) : !cell.text)
}
/** Resolve only this table cell's authored text slot, including its rich-text upgrade. */
export function tableCellTextField(data: unknown, path: readonly string[]): { path: string[]; cell: TableCell } | null {
  if (path.length !== 5 || path[0] !== 'rows' || path[2] !== 'cells' || !['text', 'content'].includes(path[4])
    || !/^(0|[1-9]\d*)$/.test(path[1]) || !/^(0|[1-9]\d*)$/.test(path[3])) return null
  const result = tableDataSchema.safeParse(data)
  if (!result.success) return null
  const cell = result.data.rows[Number(path[1])]?.cells[Number(path[3])] as TableCell | undefined
  return cell ? { path: [...path.slice(0, -1), cell.content ? 'content' : 'text'], cell } : null
}
/** Shared human/AI upgrade; cell identity, geometry and all unselected content stay owned by the table. */
export function tableCellRichTextEdit(data: unknown, path: readonly string[], content: FlowTextContent): { path: string[]; value: TableCell } | null {
  const field = tableCellTextField(data, path)
  if (!field) return null
  const { text: _text, ...cell } = field.cell
  return { path: field.path.slice(0, -1), value: { ...cell, content: documentTextContentSchema.parse(content) } }
}
export function tableLayoutCellContent(data:TableData,cell:{id:string;columnId:string;text:string}):FlowTextContent {
  const body=data.rows.flatMap(row=>row.cells).find(value=>value.id===cell.id)
  if(body)return tableCellContent(body)
  const header=cell.id===`flow_header_${cell.columnId}` ? data.columns.find(column=>column.id===cell.columnId)?.header : undefined
  return header ?? {inlines:[{type:'text',text:cell.text}]}
}
/** Disposable measurement/algorithm input. It is never written as a second author body. */
export function toNativeTableData(data:TableData, includeHeaders=true):NativeTableContent {
  const rows=data.rows.map(row=>({...row,cells:row.cells.map(cell=>{const {content,readerFill:_readerFill,...fields}=cell;return {...fields,text:content ? plainDocumentText(content) : cell.text!}})}))
  const headers=includeHeaders && data.headerEnabled!==false && data.columns.some(column=>column.header)
  if(headers) rows.unshift({id:'flow_table_header',height:40,cells:data.columns.map(column=>({id:`flow_header_${column.id}`,columnId:column.id,text:plainDocumentText(column.header ?? {inlines:[]})}))})
  return {columns:data.columns.map(({header,...column})=>column),rows,headerRowCount:headers ? data.headerRowCount+1 : data.headerRowCount,style:data.style,...(data.merges ? {merges:data.merges}:{})}
}
export const tableDataSchema=z.object({...native.shape,trial:tableTrialSchema.optional(),columns:z.array(native.shape.columns.element.extend({header:documentTextContentSchema.optional()}).strict()).min(1).max(100),
  rows:z.array(native.shape.rows.element.extend({cells:z.array(tableCellSchema).min(1).max(100)}).strict()).max(1000),caption:documentTextContentSchema.optional(),headerEnabled:z.boolean().optional()}).strict().superRefine((data,ctx)=>{
  // The synthetic column header is a view row, outside the authored body capacity.
  const projectionSchema=tableNativeContentObjectSchema.safeExtend({rows:z.array(native.shape.rows.element).min(0).max(1001)})
  const result=projectionSchema.safeParse(toNativeTableData(data as TableData))
  if(!result.success)for(const issue of result.error.issues)ctx.addIssue({code:'custom',message:issue.message,path:issue.path})
  if (data.trial) {
    const trial = data.trial
    const byId = new Map((data as TableData).rows.flatMap(row => row.cells.map(cell => [cell.id, cell] as const)))
    for (const { id, text } of trial.fixed ?? []) {
      const cell = byId.get(id)
      if (!cell || plainDocumentText(tableCellContent(cell)) !== text) {
        ctx.addIssue({ code: 'custom', path: ['trial'], message: '单项试算的其他条件已固定。请修改原工作簿后刷新，或先解除试算。' })
        break
      }
    }
    for (const { id, values } of trial.cells) {
      const cell = byId.get(id)
      if (!cell || plainDocumentText(tableCellContent(cell)) !== values[trial.value - trial.minimum]) {
        ctx.addIssue({ code: 'custom', path: ['trial'], message: '此格随工作簿试算变化，请修改试算输入或先解除试算。' })
        break
      }
    }
  }
})
export function parseTableData(value:unknown):TableData{return tableDataSchema.parse(value) as TableData}
export function createTableData(options:{rows?:number;columns?:number;idFactory?:()=>string}={}):TableData {
  const id=options.idFactory ?? nanoid,columns=Array.from({length:options.columns ?? 3},()=>({id:`col_${id()}`,width:200}))
  return parseTableData({columns,rows:Array.from({length:options.rows ?? 3},()=>({id:`row_${id()}`,height:40,cells:columns.map(column=>({id:`cell_${id()}`,columnId:column.id,text:''}))})),headerRowCount:0,
    style:{fillColor:'#ffffff',fillOpacity:1,borderColor:'#d1d5db',borderOpacity:1,borderWidth:1,lineStyle:'solid',textColor:'#1f2937',fontFamily:'sans-serif',fontSize:16,horizontalAlign:'left',verticalAlign:'middle',cellPadding:8}})
}
