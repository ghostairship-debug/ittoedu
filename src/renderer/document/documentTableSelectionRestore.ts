import { CellSelection } from 'prosemirror-tables'
import { NodeSelection, TextSelection, type Transaction } from 'prosemirror-state'
import type { Node as PMNode } from 'prosemirror-model'
import { documentBlockChildren, type DocumentContent } from '../../shared/document/content'
import type { FlowTableBlock } from '../../shared/courseProjectTypes'
import type { DocumentTableEditorTarget } from './documentTableEditorPort'

export interface PreviousDocumentTableSelection extends Pick<DocumentTableEditorTarget, 'tableId' | 'tablePosition' | 'anchor' | 'head' | 'cellText'> {
  previousTable: FlowTableBlock
  /** Pass true only for an original ProseMirror CellSelection. */
  wasCellSelection?: boolean
}

type Slot = NonNullable<DocumentTableEditorTarget['anchor']>

function findTable(blocks: DocumentContent['blocks'], id: string): FlowTableBlock | null {
  for (const block of blocks) {
    if (block.id === id) return block.type === 'table' ? block : null
    const children = documentBlockChildren(block)
    if (children) {
      const nested = findTable(children, id)
      if (nested) return nested
    }
  }
  return null
}

/** Preserve a surviving identity; otherwise choose the nearest old neighbor, then the same grid index. */
function nearestId(oldIds: string[], newIds: string[], wanted: string): string | null {
  if (newIds.includes(wanted)) return wanted
  if (!newIds.length) return null
  const oldIndex = oldIds.indexOf(wanted)
  if (oldIndex < 0) return null
  const surviving = newIds.filter(id => oldIds.includes(id))
  if (surviving.length) {
    surviving.sort((a, b) => {
      const da = Math.abs(oldIds.indexOf(a) - oldIndex), db = Math.abs(oldIds.indexOf(b) - oldIndex)
      return da - db || oldIds.indexOf(a) - oldIds.indexOf(b)
    })
    return surviving[0]!
  }
  return newIds[Math.min(oldIndex, newIds.length - 1)]!
}

function recoverSlot(slot: Slot | null, before: FlowTableBlock, after: FlowTableBlock): Slot | null {
  if (!slot) return null
  const oldColumns = before.columns.map(column => column.id)
  const newColumns = after.columns.map(column => column.id)
  const columnId = nearestId(oldColumns, newColumns, slot.kind === 'header' ? slot.columnId : slot.cell.columnId)
  if (!columnId) return null
  if (slot.kind === 'header') return { kind: 'header', columnId }
  const rowId = nearestId(before.rows.map(row => row.id), after.rows.map(row => row.id), slot.cell.rowId)
  if (!rowId) return { kind: 'header', columnId }
  const merged = after.merges?.find(region => region.rowIds.includes(rowId) && region.columnIds.includes(columnId))
  return { kind: 'cell', cell: { rowId: merged?.rowIds[0] ?? rowId, columnId: merged?.columnIds[0] ?? columnId } }
}

// Preserve the actual selected slots. A merged cell may cover a corner of
// the rectangle without its owner being part of the original selection.
function remainingCells(tr: Transaction, previous: PreviousDocumentTableSelection, table: PMNode, at: number) {
  const { anchor, head, tablePosition } = previous
  const before = tr.before.nodeAt(tablePosition)
  if (!before || !anchor || !head) return null
  const original = CellSelection.create(tr.before, slotPosition(before, tablePosition, anchor), slotPosition(before, tablePosition, head))
  const keys = new Set(original.ranges.map(range => range.$from.parent.firstChild!.attrs.key))
  const rows: number[][] = []
  table.descendants((node, offset) => {
    const role = node.type.spec.tableRole
    if (role === 'row') rows.push([])
    if (role === 'cell' || role === 'header_cell') {
      if (keys.has(node.firstChild!.attrs.key)) rows[rows.length - 1].push(at + 1 + offset)
      return false
    }
  })
  const kept = rows.filter(row => row.length)
  if (!kept.length) return null
  if (original.$anchorCell.index(-1) > original.$headCell.index(-1)) kept.reverse()
  const column = (slot: Slot) => previous.previousTable.columns.findIndex(c => c.id === (slot.kind === 'header' ? slot.columnId : slot.cell.columnId))
  const reverse = column(anchor) > column(head)
  const start = kept[0], end = kept[kept.length - 1]
  // Try the opposite diagonal if a merge occupies one of the corners.
  // If neither describes the remaining cells, never expand into a neighbor.
  let best: CellSelection | null = null
  const count = kept.reduce((sum, row) => sum + row.length, 0)
  for (const backwards of [reverse, !reverse]) {
    const selection = CellSelection.create(tr.doc, start.at(backwards ? -1 : 0)!, end.at(backwards ? 0 : -1)!)
    if (!selection.ranges.every(range => keys.has(range.$from.parent.firstChild!.attrs.key))) continue
    if (selection.ranges.length === count) return selection
    if (!best || selection.ranges.length > best.ranges.length) best = selection
  }
  return best ?? CellSelection.create(tr.doc, start.at(reverse ? -1 : 0)!)
}

function slotPosition(tableNode: PMNode, tablePosition: number, slot: Slot | null): number {
  if (!slot) return -1
  const key = slot.kind === 'header' ? `column:${slot.columnId}` : `cell:${JSON.stringify([slot.cell.rowId, slot.cell.columnId])}`
  let result = -1
  tableNode.descendants((node, offset) => {
    if (result < 0 && node.type.spec.tableRole && node.firstChild?.attrs.key === key) result = tablePosition + 1 + offset
    return result < 0
  })
  return result
}

/** Set the selection on an already replaced transaction, without making a second history entry. */
export function restoreDocumentTableSelection(
  transaction: Transaction,
  previous: PreviousDocumentTableSelection,
  nextContent: DocumentContent,
): Transaction {
  const after = findTable(nextContent.blocks, previous.tableId)
  if (!after) return transaction
  let tablePosition = -1
  transaction.doc.descendants((node, position) => {
    if (tablePosition < 0 && node.type.name === 'table_container' && node.attrs.id === previous.tableId) tablePosition = position
    return tablePosition < 0
  })
  const tableNode = tablePosition < 0 ? null : transaction.doc.nodeAt(tablePosition)
  if (!tableNode) return transaction
  const deleted = after.rows.length < previous.previousTable.rows.length || after.columns.length < previous.previousTable.columns.length
  if (previous.wasCellSelection && deleted) {
    const cells = remainingCells(transaction, previous, tableNode, tablePosition)
    if (cells) return transaction.setSelection(cells)
  }
  const anchor = slotPosition(tableNode, tablePosition, recoverSlot(previous.anchor, previous.previousTable, after))
  const head = slotPosition(tableNode, tablePosition, recoverSlot(previous.head, previous.previousTable, after))
  if (anchor >= 0 && head >= 0 && previous.wasCellSelection && !deleted) {
    try { return transaction.setSelection(CellSelection.create(transaction.doc, anchor, head)) } catch { /* A changed merge may erase the rectangle. */ }
  }
  const chosen = anchor >= 0 ? anchor : head
  // The slot includes its stable cell key. Never transfer a range to a deletion fallback.
  const text = previous.cellText
  if (chosen >= 0 && text && transaction.doc.nodeAt(chosen)?.firstChild?.eq(text.$anchor.parent)) {
    return transaction.setSelection(TextSelection.create(transaction.doc, chosen + 2 + text.$anchor.parentOffset, chosen + 2 + text.$head.parentOffset))
  }
  if (chosen >= 0) return transaction.setSelection(TextSelection.create(transaction.doc, chosen + 2))
  if (NodeSelection.isSelectable(tableNode)) return transaction.setSelection(NodeSelection.create(transaction.doc, tablePosition))
  return transaction
}
