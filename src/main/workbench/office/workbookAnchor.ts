import { createHash } from 'node:crypto'
import { shiftEmbeddedWorkbookRef } from '../../../shared/workbench/embeddedWorkbook'
import type { OfficeExcelCell, OfficeExcelSource } from '../../../shared/workbench/officeFields'
import { reverseWorkbookEdits, type WorkbookChanges, type WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'

type Anchor = NonNullable<OfficeExcelSource['anchor']>

/** A location created by an insertion exists only on branches containing
 * that insertion. Hash canonical operations once per book, not once per cell. */
function prefixes(moves: readonly WorkbookStructureEdit[]) {
  const digest = createHash('sha256'), keys: string[] = []
  return (length: number) => {
    while (keys.length < length) {
      digest.update(JSON.stringify(moves[keys.length], ['type', 'sheet', 'name', 'index', 'count', 'rows', 'fixed', 'columns',
        'targetSheet', 'from', 'to', 'row', 'column']))
      keys.push(digest.copy().digest('hex'))
    }
    return keys[length - 1]
  }
}

/** Undo the saved moves until the cell's first appearance. Most fields can
 * address the original sheet directly, independent of later edits or undo. */
export function workbookAnchorWriter(moves: readonly WorkbookStructureEdit[] = []) {
  const reversed = reverseWorkbookEdits(moves), prefix = prefixes(moves)
  return ({ sheet, cell }: OfficeExcelCell): Anchor => {
    let point = { sheet, range: cell }
    for (const [index, edit] of reversed.entries()) {
      // A new reading in a vacated cell starts after the cut. Rewinding
      // further would attach it to the record now on the other sheet.
      const previous = shiftEmbeddedWorkbookRef(point, { format: 'xlsx', edits: [edit] }, 'field')
      if (!previous || previous.overwritten) {
        const from = moves.length - index
        return { sheet: point.sheet, cell: point.range, from, prefix: prefix(from) }
      }
      point = previous
    }
    return { sheet: point.sheet, cell: point.range, from: 0 }
  }
}

/** The workbook already contains the edits. Only replay them on the reference,
 * never on the bytes or on a coordinate advanced by an earlier refresh. */
export function workbookAnchorReader(moves: readonly WorkbookStructureEdit[] = []) {
  const prefix = prefixes(moves), all = [...moves]
  return ({ embedded, anchor, sheet, cell }: OfficeExcelSource): OfficeExcelCell => {
    if (!embedded) return { sheet, cell }
    if (!anchor || typeof anchor.from !== 'number' || anchor.from > moves.length || anchor.from && anchor.prefix !== prefix(anchor.from))
      throw new Error('当前工程版本无法确认原单元格的位置，请重新选择来源单元格。')
    const point = shiftEmbeddedWorkbookRef({ sheet: anchor.sheet, range: anchor.cell },
      { format: 'xlsx', edits: anchor.from ? all.slice(anchor.from) : all }, 'field')
    if (!point) throw new Error('原单元格或工作表已删除，请重新选择来源单元格。')
    return { sheet: point.sheet, cell: point.range }
  }
}

/** A cut can merge two readings at one address. Keep the overwritten
 * destination's earlier position so a saved undo restores both readings.
 * The adopted version still identifies the value actually in the document. */
export function savedWorkbookField(source: OfficeExcelSource, adopted: string, version: string, changes?: WorkbookChanges) {
  const { anchor } = source
  const history = (from: string) => from === version ? [] : changes && Object.hasOwn(changes, from) ? changes[from] : undefined
  const prior = typeof anchor?.from === 'string' ? history(anchor.from) : undefined
  const edits = prior ?? history(adopted)
  if (edits === undefined) return source
  const start = prior && anchor ? anchor : source
  const point = edits && shiftEmbeddedWorkbookRef({ sheet: start.sheet, range: start.cell }, { format: 'xlsx', edits }, 'field')
  if (!point) {
    const reason = edits === null ? '工作簿结构变更记录不完整' : '原单元格或工作表已删除'
    throw new Error(reason + '，请重新选择来源单元格。')
  }
  const remember = point.overwritten && !prior
  if (!remember && point.sheet === source.sheet && point.range === source.cell) return source
  return { ...source, sheet: point.sheet, cell: point.range,
    ...(remember && { anchor: { sheet: source.sheet, cell: source.cell, from: adopted } }) }
}

export function resolveWorkbookCell(source: OfficeExcelSource, moves?: readonly WorkbookStructureEdit[]) {
  return workbookAnchorReader(moves)(source)
}
