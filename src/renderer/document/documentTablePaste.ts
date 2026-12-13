import { Fragment, type Node as PMNode, type Slice } from 'prosemirror-model'
import { TextSelection } from 'prosemirror-state'
import { CellSelection, TableMap, isInTable, selectedRect, __pastedCells, type Rect } from 'prosemirror-tables'
import type { EditorView } from 'prosemirror-view'

// Use physical coordinates throughout. A cell can start in an earlier row,
// and counting nodes in a row would shift the following columns to the left.
function eachCell(table: PMNode, visit: (cell: PMNode, rect: Rect) => void) {
  const map = TableMap.get(table)
  table.forEach((row, rowPos, top) => {
    let left = 0
    row.forEach((cell, offset) => {
      while (left < map.width && map.map[top * map.width + left] !== rowPos + 1 + offset) left++
      const right = left + cell.attrs.colspan
      visit(cell, { top, left, bottom: top + cell.attrs.rowspan, right })
      left = right
    })
  })
}

export function pasteDocumentTable(view: EditorView, slice: Slice, diagnostic: (message: string) => void) {
  const { selection, schema } = view.state
  if (!isInTable(view.state)) return false
  const first = slice.content.firstChild
  let source: PMNode
  if (first?.type === schema.nodes.table_container) {
    // Only unwrap a standalone grid so we never discard a caption.
    if (slice.content.childCount !== 1 || first.childCount !== 1 || slice.openStart || slice.openEnd) return false
    source = first.firstChild!
    // A single HTML cell pasted into text must leave surrounding text in the cell.
    if (selection instanceof TextSelection && source.childCount === 1 && first.attrs.data.columns.length === 1) return false
  } else {
    // An internal cell selection supplies an open slice of rows or cells.
    if (!first?.type.spec.tableRole) return false
    const area = __pastedCells(slice)
    if (!area) return false
    source = schema.nodes.table.create(null, area.rows.map(row => schema.nodes.table_row.create(null, row)))
  }
  const size = TableMap.get(source)
  if (!size.height || !size.width) return false
  const target = selectedRect(view.state)
  const { top, left, table, tableStart } = target
  const bottom = selection instanceof CellSelection ? target.bottom : top + size.height
  const right = selection instanceof CellSelection ? target.right : left + size.width
  const header = table.firstChild?.firstChild?.firstChild?.attrs.key?.startsWith('column:')
  const width = Math.max(target.map.width, right)
  const rows = Array.from({ length: Math.max(target.map.height, bottom) }, (_, y) => {
    const type = header && y === 0 ? schema.nodes.table_header : schema.nodes.table_cell
    return Array<PMNode | null>(width).fill(type.createAndFill())
  })

  // Null slots belong to a spanning cell. Leave only its anchor in the PM row.
  function place(cell: PMNode, original: Rect, part: Rect) {
    if (part.bottom <= part.top || part.right <= part.left) return
    const { top: y, left: x } = part
    const type = header && !y ? schema.nodes.table_header : schema.nodes.table_cell
    const attrs = { ...cell.attrs, rowspan: part.bottom - y, colspan: part.right - x,
      colwidth: cell.attrs.colwidth?.slice(x - original.left, part.right - original.left) ?? null }
    for (let i = y; i < part.bottom; i++) rows[i].fill(null, x, part.right)
    rows[y][x] = x === original.left && y === original.top
      ? type.create(attrs, cell.content, cell.marks) : type.createAndFill(attrs)
  }

  eachCell(table, (cell, r) => {
    if (r.right <= left || r.left >= right || r.bottom <= top || r.top >= bottom) {
      place(cell, r, r)
      return
    }
    // Keep every portion of an existing merge outside the pasted rectangle.
    // Only the portion containing its original anchor retains the old text.
    if (r.top < top) place(cell, r, { ...r, bottom: top })
    if (r.bottom > bottom) place(cell, r, { ...r, top: bottom })
    const band = { ...r, top: Math.max(top, r.top), bottom: Math.min(bottom, r.bottom) }
    if (r.left < left) place(cell, r, { ...band, right: left })
    if (r.right > right) place(cell, r, { ...band, left: right })
  })

  let splitHeader = false
  eachCell(source, (cell, r) => {
    for (let y = top + r.top; y < bottom; y += size.height) for (let x = left + r.left; x < right; x += size.width) {
      const part = { top: y, left: x, bottom: Math.min(bottom, y + cell.attrs.rowspan), right: Math.min(right, x + cell.attrs.colspan) }
      if (header && y === 0 && (part.bottom > 1 || part.right > x + 1)) {
        splitHeader = true
        part.bottom = 1
        part.right = x + 1
      }
      place(cell, part, part)
    }
  })
  const grid = table.copy(Fragment.fromArray(rows.map(row =>
    schema.nodes.table_row.create(null, row.filter((cell): cell is PMNode => cell !== null)))))
  const tr = view.state.tr.replaceWith(tableStart, tableStart + table.content.size, grid.content)
  const map = TableMap.get(grid)
  const anchor = map.map[top * map.width + left], head = map.map[(bottom - 1) * map.width + right - 1]
  view.dispatch(tr.setSelection(CellSelection.create(tr.doc, tableStart + anchor, tableStart + head)))
  if (splitHeader) diagnostic('表头每列需有独立标题，已拆开表头中的合并单元格，内容保留在左上格。')
  return true
}
