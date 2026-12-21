import { createHash } from 'node:crypto'
import { shiftEmbeddedWorkbookRef } from '../../../shared/workbench/embeddedWorkbook'
import type { OfficeExcelCell, OfficeExcelSource } from '../../../shared/workbench/officeFields'
import { reverseWorkbookEdits, type WorkbookStructureEdit } from '../../../shared/workbench/workbookStructure'

type Anchor = NonNullable<OfficeExcelSource['anchor']>

/** A location created by an insertion exists only on branches containing
 * that insertion. Hash canonical operations once per book, not once per cell. */
function prefixes(moves: readonly WorkbookStructureEdit[]) {
  const digest = createHash('sha256'), keys: string[] = []
  return (length: number) => {
    while (keys.length < length) {
      digest.update(JSON.stringify(moves[keys.length], ['type', 'sheet', 'name', 'index', 'count', 'rows', 'fixed', 'columns']))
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
      const previous = shiftEmbeddedWorkbookRef(point, { format: 'xlsx', edits: [edit] })
      if (!previous) {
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
    if (!anchor || anchor.from > moves.length || anchor.from && anchor.prefix !== prefix(anchor.from))
      throw new Error('当前工程版本无法确认原单元格的位置，请重新选择来源单元格。')
    const point = shiftEmbeddedWorkbookRef({ sheet: anchor.sheet, range: anchor.cell },
      { format: 'xlsx', edits: anchor.from ? all.slice(anchor.from) : all })
    if (!point) throw new Error('原单元格或工作表已删除，请重新选择来源单元格。')
    return { sheet: point.sheet, cell: point.range }
  }
}

export function resolveWorkbookCell(source: OfficeExcelSource, moves?: readonly WorkbookStructureEdit[]) {
  return workbookAnchorReader(moves)(source)
}
