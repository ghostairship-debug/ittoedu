import path from 'node:path'
import { z } from 'zod'
import { columnName } from '../../../shared/workbench/xlsxCoordinates'
import type { RecordSheet } from '../office/workflowTable'
import type { XlsxCreationSheet } from '../../../shared/workbench/xlsxCreation'
import { tableMethod, documentMethod, recordOfficeInstructions, tableWithPage } from './recordOffice'
import type { ModelToolDefinition } from '../../../shared/workbench/modelProvider'
import { dataPageMethod, dataRangeSchema, selectData } from '../office/workflowData'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import { excel1900Value, visiblePoint } from '../../../shared/workbench/officeCellValue'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { briefInstructions, briefTool, prepareWorkflowBrief } from '../office/workflowBrief'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { presetSummaryLimit, readPresetMaterial, type PresetRead } from './presetMaterial'

/** A pinned book may also have the editor's automatic cursor. An active tab
 * or an explicit sheet/range alone never requests the rest of the workbook. */
export function workbookReference(input: ExecutionStart) {
  const { fileContext, documents } = input
  if (!fileContext || fileContext.officeCard || documents.length || input.inputContext?.attachments.length || input.materials) return
  const refs = fileContext.references
  const book = refs.find(ref => ref.pinned && ref.scope === 'file' && !ref.focus && /\.xlsx$/i.test(ref.path))
  if (!book || book.bindingVersion !== undefined && !book.fileVersion) return
  const canonical = (file: string) => normalizeWorkspacePath(path.resolve(input.workspaceRoot ?? '.', file))
  const source = canonical(book.path)
  if (input.boundReadPaths?.some(file => canonical(file) !== source)) return
  if (refs.some(ref => ref !== book && (ref.pinned || !['range', 'sheet'].includes(ref.scope) || canonical(ref.path) !== source
    || ref.fileVersion !== book.fileVersion || ref.bindingVersion !== book.bindingVersion))) return
  return { path: book.path, version: book.fileVersion, documentId: undefined }
}

// Charts and tables must refer to the same visible cells. Keep the original
// coordinates until the header has fixed the columns, including empty fields.
function visibleTable(sheet: Worksheet) {
  const unsupported = () => { throw new Error('请使用常规工具读取复杂工作表。') }
  if (sheet.mergedRanges?.length) return unsupported()
  type Cell = Worksheet['cells'][number]
  const rows = new Map<number, Map<number, Cell>>()
  for (const cell of sheet.cells) {
    const point = visiblePoint(sheet, cell.cell)
    if (!point) continue
    const { value, formula, numberFormat, numberFormatId, display } = cell
    if (formula && (value == null || /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)$/.test(String(value)))) return unsupported()
    if (value == null || value === '') continue
    // Do not turn 08:20 into a serial or a masked identifier into its raw digits.
    if (numberFormat?.includes(';') || (numberFormatId && !numberFormat)) return unsupported()
    if (typeof value === 'number' && numberFormat && !display) return unsupported()
    const { row, column } = point
    const line = rows.get(row) ?? new Map<number, Cell>()
    line.set(column, cell)
    rows.set(row, line)
  }
  if (!rows.size) return
  const indexes = [...rows.keys()].sort((a, b) => a - b)
  const header = rows.get(indexes[0])!
  const columns = [...header.keys()].sort((a, b) => a - b)
  if (indexes.length < 2 || [...header.values()].some(({ value }) => typeof value !== 'string' || !value.trim())) return unsupported()
  const hidden = new Set(sheet.hiddenRows)
  const body = indexes.map((index, i) => {
    const row = rows.get(index)!
    if ([...row.keys()].some(key => !header.has(key))) return unsupported()
    if (i) for (let n = indexes[i - 1] + 1; n < index; n++) if (!hidden.has(n)) return unsupported()
    return row
  })
  return { columns, body, names: columns.map(key => String(header.get(key)!.value)) }
}

type Table = NonNullable<ReturnType<typeof visibleTable>>
type CellRow = Table['body'][number]
const reading = (row: CellRow, column: number) => {
  const cell = row.get(column)
  return cell?.display ?? cell?.value ?? null
}

// Both outputs read the version already projected for this request. Select the
// public fields before expanding sparse rows and before sampling for the author.
function pageRows(tables: Map<string, Table>, sheet: string | undefined, embed: z.infer<typeof dataRangeSchema>) {
  const table = sheet !== undefined ? tables.get(sheet) : tables.size === 1 ? [...tables.values()][0] : undefined
  if (!table) throw new Error('请用 sheet 指定一张表头不重复的可见工作表。')
  const { columns, names, body } = table
  const indexes = new Map(names.map((name, i) => [name, columns[i]]))
  const { rows, fields } = selectData(body.slice(1), embed, name => {
    const index = indexes.get(name)
    if (index === undefined) throw new Error('请按原表列名指定筛选条件和发布字段。')
    return index
  }, reading)
  const chosen = (fields ?? columns).map(column => ({ column, name: String(body[0].get(column)!.value) }))
  return rows.map(row => Object.fromEntries(chosen.map(({ column, name }) => [name, reading(row, column)])))
}

// Word uses displayed readings. Excel uses numeric inputs and evaluated formulas
// with their original display formats, in the new workbook's 1900 date system.
function officeRecords(name: string, table: Table, word: boolean) {
  const { body, columns, names } = table
  const rows = body.slice(1).map(row => columns.map(col =>
    word ? reading(row, col) : excel1900Value(row.get(col))))
  return { name, columns: names, rows }
}

// Apply source formats at the new coordinates, before any explicit output formats.
// Hidden rows and columns have already been removed from the imported table.
function copyNumberFormats(table: Table, sheet: XlsxCreationSheet) {
  const fields = new Map(table.names.map((name, i) => [name, table.columns[i]]))
  const formats: NonNullable<XlsxCreationSheet['regions']> = []
  sheet.rows[0].forEach((label, i) => {
    const source = fields.get(String(label))
    if (!source) return
    const column = columnName(i + 1)
    for (let r = 1; r < table.body.length; r++) {
      const format = table.body[r].get(source)?.numberFormat
      if (!format || typeof sheet.rows[r][i] !== 'number') continue
      formats.push({ range: column + (r + 1), numberFormat: format })
    }
  })
  if (formats.length) sheet.regions = formats.concat(sheet.regions ?? [])
}

function workbookTool(brief: boolean, office: boolean): ModelToolDefinition {
  const native = office ? z.toJSONSchema(tableWithPage.omit({ shared: true })).properties : undefined
  return { name: 'workflow',
    description: '从当前 Excel 可见数据制作离线互动单页，填 method="' + dataPageMethod + '"、targetFile、embed。按原要求编写交互，自动嵌入全部选中行，无需抄表。多表填 sheet。embed:"all" 发布整张表，限制范围用 {where:{列名:原值},fields:["发布列"]}，筛选和选列均可单用。'
      + (office ? '新建 Excel、Word 时不填 sheet，仅同时交网页时填 embed。可见列从 A 列排起，保留原表名。新表原列公式取当前实算值，成为固定值。需保留公式联动或分工作表时用 office.create。' + recordOfficeInstructions : '')
      + (brief ? '新建 PPTX 时只填 targetFile 和 slides。' + briefInstructions : '其他任务用 tools.load。'),
    inputSchema: { type: 'object', additionalProperties: false,
      properties: { ...native, ...(brief ? briefTool.inputSchema.properties as object : {}),
        method: { type: 'string', enum: office ? [dataPageMethod, tableMethod, documentMethod] : [dataPageMethod] },
        ...(!office && { sheet: { type: 'string' } }), targetFile: { type: 'string' },
        embed: z.toJSONSchema(dataRangeSchema) as ModelToolDefinition['inputSchema'] } } }
}

export type WorkbookMaterial = {
  workbookOffice?: { records(word: boolean): RecordSheet; applyFormats(sheet: XlsxCreationSheet): void }
  workbookBrief?: ReturnType<typeof prepareWorkflowBrief>
  workbookPage?: (sheet: string | undefined, embed: z.infer<typeof dataRangeSchema>) => ReturnType<typeof pageRows>
}

export async function prepareWorkbookEntry(run: PresetRead, files?: AgentFileService) {
  const ref = workbookReference(run.record.input)
  if (!ref) throw new Error('请明确引用工作簿。')
  const source = await readPresetMaterial(run, files, ref.path)
  const { bytes, version, name } = source
  if (ref.version && ref.version !== version) throw new Error('工作簿已改变。')
  const inspection = files?.workbookValues
    ? await files.workbookValues(run.record.runId, source, run.controller.signal)
    : (await projectEmbeddedWorkbookOffThread({ id: run.record.runId, name, bytes }, run.controller.signal)).snapshot.inspection
  const visible = new Map<string, Table>()
  for (const sheet of inspection.sheets) {
    if (sheet.state) continue
    const table = visibleTable(sheet)
    if (table) visible.set(sheet.name, table)
  }
  // Only the slide author needs every cell in the initial message. A page
  // request can use just the worksheet names, headers and record counts.
  const intro = '工作簿可见数据（键为工作表名，首行为表头，不含隐藏表、行和列）。需要公式、样式、定位或编辑时用 tools.load。\n'
  const numbers = new Map<string, (number | undefined)[][]>()
  const sheets = new Map<string, unknown>()
  let cells = 0
  for (const [name, { columns, body }] of visible) {
    cells += columns.length * body.length
    if (cells * 2 > presetSummaryLimit) break
    numbers.set(name, body.map(row => columns.map(key => {
      const cell = row.get(key)
      return typeof cell?.value === 'number' && !cell.dateSystem ? cell.value : undefined
    })))
    sheets.set(name, body.map(row => columns.map(column => reading(row, column))))
  }
  const sourceText = sheets.size === visible.size ? JSON.stringify(Object.fromEntries(sheets)) : undefined
  const brief = sourceText && intro.length + sourceText.length <= presetSummaryLimit ? prepareWorkflowBrief(sourceText, numbers) : undefined
  const tables = new Map([...visible].filter(([, table]) => new Set(table.names).size === table.names.length))
  const page: WorkbookMaterial['workbookPage'] = tables.size ? (sheet, embed) => {
    if (!sheet && visible.size > 1) throw new Error('工作簿含有多张表，请用 sheet 指定数据表。')
    return pageRows(tables, sheet, embed)
  } : undefined
  if (!brief && !page) throw new Error('请用通用工具读取工作簿。')
  const single = visible.size === 1 ? tables.entries().next().value : undefined
  const workbookOffice: WorkbookMaterial['workbookOffice'] = single ? {
    records: word => officeRecords(single[0], single[1], word),
    applyFormats: sheet => copyNumberFormats(single[1], sheet),
  } : undefined
  return { tool: page ? workbookTool(!!brief, !!single) : briefTool, versions: [version], workbookBrief: brief, workbookPage: page, workbookOffice,
    summary: brief ? intro + brief.schema : '当前工作簿的可见表头与记录数，公式已按当前稿重算。\n'
      + JSON.stringify([...tables].map(([sheet, table]) => ({ sheet, fields: table.names, rows: table.body.length - 1 }))) }
}
