import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { escapeHtmlAttribute } from '../../shared/html/htmlSourceEscaping'
import { elementAt, type EditorHit } from './glxSourceEditing'

type Cell = HTMLTableCellElement

export function readerEntry(address: string) {
  return '<input type="text" class="reader-entry" size="6" autocomplete="off" aria-label="填写 ' +
    escapeHtmlAttribute(address, '"') + '" style="box-sizing:border-box;width:100%;min-width:3em;font:inherit;color:inherit;background:transparent;border:0;border-bottom:1px dashed currentColor">'
}

export function isReaderCell(cell: Cell) {
  return cell.childNodes.length === 1 && cell.firstElementChild?.matches('input.reader-entry[type=text]')
}

export function emptyReaderCell(cell: Cell, linked: Set<string>) {
  return cell.localName === 'td' && !linked.has(cell.id) && !cell.textContent?.trim() &&
    Array.from(cell.childNodes).every(node => node.nodeType === 3 || node.nodeName === 'BR')
}
type Slot = { cell: Cell; row: number; col: number; height: number; width: number }
export type TableAction = '上方插行' | '下方插行' | '左侧插列' | '右侧插列' | '删除行' | '删除列' | '向右合并' | '向下合并' | '拆分单元格'

export function sourceTable(source: string, path: EditorHit['path']) {
  const index = path.map(step => step.name).lastIndexOf('table')
  const address = index >= 0 && elementAt(inspectHtmlSource(source), path.slice(0, index + 1))?.address
  if (!address) throw new Error('原稿中未找到这张表，程序生成的表格请编辑其数据。')
  const { from, to } = address
  // Template contents stay inert. Never mount the original scripts, handlers or URLs in the workbench.
  const template = document.createElement('template')
  template.innerHTML = source.slice(from, to)
  const table = template.content.querySelector('table')!
  let selected = table.querySelector<HTMLTableCellElement>('td,th')
  if (!selected) throw new Error('原稿没有可编辑的单元格，请检查表格数据。')
  let node: Element = table
  for (const step of path.slice(index + 1)) {
    node = node.children[step.index]
    if (!node || node.localName !== step.name || node.id !== step.id)
      throw new Error('表格内容已变化，请重新选择或编辑原数据。')
    if (node.localName === 'td' || node.localName === 'th') {
      selected = node as Cell
      break
    }
  }
  const initial = table.outerHTML
  let figure = ''
  function serialize() {
    const html = table.outerHTML
    return html === initial && !figure ? source : source.slice(0, from) + html + figure + source.slice(to)
  }
  return { table, selected, serialize, appendFigure(html: string) { figure = html } }
}

// A DOM cellIndex is not a column number once a row or column is spanned.
export function tableGrid(table: HTMLTableElement) {
  const rows = Array.from(table.rows)
  const grid: Slot[][] = rows.map(() => [])
  const slots: Slot[] = []
  let width = 0
  rows.forEach((tr, row) => {
    let col = 0
    for (const cell of Array.from(tr.cells)) {
      while (grid[row][col]) col++
      const remaining = (tr.parentElement as HTMLTableSectionElement).rows.length - tr.sectionRowIndex
      const height = Math.min(cell.rowSpan || remaining, remaining)
      const slot = { row, col, cell, height, width: cell.colSpan }
      slots.push(slot)
      for (let r = row; r < row + height; r++)
        for (let c = col; c < col + slot.width; c++) grid[r][c] = slot
      col += slot.width
      width = Math.max(width, col)
    }
  })
  return { rows, grid, slots, width }
}

function segments({ cell, width, height }: Slot) {
  const count = width * height
  const content = Array.from(cell.childNodes)
  if (count > 1 && content.length === count && content.every(node => node.nodeName === 'DIV') &&
    !cell.firstElementChild?.hasAttributes())
    return content as HTMLElement[]
}

// Keep rich contents in ordinary HTML blocks. For an imported span containing
// just one piece of content, splitting leaves that content in its first cell.
function merge(a: Slot, b: Slot | undefined, right: boolean) {
  if (!b || (right ? a.row !== b.row || a.height !== b.height : a.col !== b.col || a.width !== b.width)
    || a.cell.parentElement?.parentElement !== b.cell.parentElement?.parentElement)
    throw new Error('请选择同一分区内边缘对齐的两个相邻单元格，可先拆分已有合并。')
  const groups = [a, b].map(slot => {
    const blocks = segments(slot)
    if (blocks) return blocks
    const parts = Array.from({ length: slot.width * slot.height }, () => slot.cell.ownerDocument.createElement('div'))
    parts[0].append(...Array.from(slot.cell.childNodes))
    return parts
  })
  for (const attr of Array.from(b.cell.attributes)) {
    if (!['colspan', 'rowspan'].includes(attr.name)) groups[1][0].setAttribute(attr.name, attr.value)
  }
  const children = []
  if (right) {
    for (let i = 0; i < a.height; i++) children.push(...groups[0].slice(i * a.width, (i + 1) * a.width),
      ...groups[1].slice(i * b.width, (i + 1) * b.width))
    a.cell.colSpan = a.width + b.width
  } else {
    children.push(...groups[0], ...groups[1])
    a.cell.rowSpan = a.height + b.height
  }
  a.cell.replaceChildren(...children)
  b.cell.remove()
  return a.cell
}

export function changeTable(table: HTMLTableElement, selected: Cell, action: TableAction): Cell {
  const { rows, grid, slots, width } = tableGrid(table)
  const at = slots.find(slot => slot.cell === selected)!
  const { row, col } = at
  const blank = (tag = 'td') => table.ownerDocument.createElement(tag) as Cell
  function insert(r: number, c: number, cell: Cell) {
    const next = grid[r].find((slot, i) => i >= c && slot?.row === r && slot.col >= c)
    rows[r].insertBefore(cell, next?.cell ?? null)
    return cell
  }
  switch (action) {
    case '向右合并': return merge(at, grid[row][col + at.width], true)
    case '向下合并': return merge(at, grid[row + at.height]?.[col], false)
    case '拆分单元格': {
      if (at.width * at.height === 1) throw new Error('当前单元格没有合并。')
      const parts = segments(at)
      selected.removeAttribute('colspan')
      selected.removeAttribute('rowspan')
      for (let r = row; r < row + at.height; r++) for (let c = col; c < col + at.width; c++) {
        const cell = r === row && c === col ? selected : insert(r, c, blank(selected.localName))
        if (parts) {
          const part = parts[(r - row) * at.width + c - col]
          for (const attr of Array.from(part.attributes)) cell.setAttribute(attr.name, attr.value)
          cell.replaceChildren(...Array.from(part.childNodes))
        }
      }
      return selected
    }
    case '上方插行':
    case '下方插行': {
      const r = action === '上方插行' ? row : row + at.height
      const section = rows[row].parentElement!
      const tr = table.ownerDocument.createElement('tr')
      // A zero rowspan, or a span clipped by the section end, would otherwise
      // consume cells from the new last row and shift subsequent columns.
      if (rows[r]?.parentElement !== section) {
        for (const slot of new Set(grid[r - 1])) {
          if (slot && slot.height !== slot.cell.rowSpan) slot.cell.rowSpan = slot.height
        }
      }
      section.insertBefore(tr, rows[r]?.parentElement === section ? rows[r] : null)
      let focus: Cell | undefined
      for (let c = 0; c < width; c++) {
        const span = grid[r]?.[c]
        if (span && span.row < r && rows[span.row].parentElement === section) {
          if (span.col === c) span.cell.rowSpan = span.height + 1
        } else {
          const cell = blank(section.localName === 'thead' ? 'th' : 'td')
          tr.append(cell)
          if (c === col) focus = cell
        }
      }
      return focus ?? tr.cells[0]
    }
    case '左侧插列':
    case '右侧插列': {
      const c = action === '左侧插列' ? col : col + at.width
      let focus = selected
      rows.forEach((_, r) => {
        const span = grid[r][c]
        if (span && span.col < c) {
          if (span.row === r) span.cell.colSpan++
        } else {
          const added = insert(r, c, blank(grid[r][col]?.cell.localName))
          if (r === row) focus = added
        }
      })
      return focus
    }
    case '删除行':
    case '删除列': {
      const deletingRow = action === '删除行'
      const removed = deletingRow ? grid[row] : grid.map(line => line[col])
      if (removed.some(slot => slot && (deletingRow ? slot.height : slot.width) > 1))
        throw new Error('此处跨越合并单元格，请先拆分再删除，避免丢失内容。')
      const keep = slots.filter(slot => deletingRow ? slot.row !== row : slot.col !== col)
      if (!keep.length) throw new Error('需要保留至少一个单元格。')
      if (deletingRow) rows[row].remove()
      else for (const slot of removed) slot?.cell.remove()
      return keep.find(slot => slot.row >= row && slot.col >= col)?.cell ?? keep.at(-1)!.cell
    }
  }
}
