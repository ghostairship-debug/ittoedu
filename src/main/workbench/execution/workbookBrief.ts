import path from 'node:path'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'
import type { ExecutionStart } from '../../../shared/workbench/execution'
import { visiblePoint } from '../../../shared/workbench/officeCellValue'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { briefTool, prepareWorkflowBrief } from '../office/workflowBrief'
import type { AgentFileService } from '../../../core/tools/AgentFileTools'
import { readPresetMaterial, type PresetRead } from './presetMaterial'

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
function visibleMatrix(sheet: Worksheet) {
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
  // Even an array of zeroes takes at least two characters per cell in JSON.
  // Avoid allocating a dense matrix for a sparse worksheet that cannot fit.
  if (indexes.length < 2 || indexes.length * columns.length * 2 > 2400
    || [...header.values()].some(({ value }) => typeof value !== 'string' || !value.trim())) return unsupported()
  const hidden = new Set(sheet.hiddenRows)
  return indexes.map((index, i) => {
    const row = rows.get(index)!
    if ([...row.keys()].some(key => !header.has(key))) return unsupported()
    if (i) for (let n = indexes[i - 1] + 1; n < index; n++) if (!hidden.has(n)) return unsupported()
    return columns.map(key => row.get(key))
  })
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
  const numbers = new Map<string, (number | undefined)[][]>()
  const sheets = new Map<string, unknown>()
  for (const sheet of inspection.sheets) {
    if (sheet.state) continue
    const rows = visibleMatrix(sheet)
    if (!rows) continue
    numbers.set(sheet.name, rows.map(row => row.map(cell => typeof cell?.value === 'number' && !cell.dateSystem ? cell.value : undefined)))
    sheets.set(sheet.name, rows.map(row => row.map(cell => cell?.display ?? cell?.value ?? null)))
  }
  const workbookBrief = prepareWorkflowBrief(JSON.stringify(Object.fromEntries(sheets)), numbers)
  return { tool: briefTool, versions: [version], workbookBrief,
    summary: '工作簿可见数据（键为工作表名，首行为表头，不含隐藏表、行和列）。需要公式、样式、定位或编辑时用 tools.load。\n' + workbookBrief.schema }
}
