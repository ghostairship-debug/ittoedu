import type { DocxAdvancedEdit, DocxTableCellProperties } from '../../../shared/workbench/docxAdvancedEditing'
import { children, descendants, NS, textOf } from './officePackage'
import { docxEditError } from './docxEditErrors'

const child = (parent: Element, name: string) => children(parent, NS.word, name)[0]
const hasOpaqueChildren = (parent: Element, names: string[]) => Array.from(parent.childNodes).some(node => node.nodeType === 1 && ((node as Element).namespaceURI !== NS.word || !names.includes((node as Element).localName)))
function create(xml: Document, name: string, attributes: Record<string, string> = {}) {
  const element = xml.createElementNS(NS.word, `w:${name}`)
  for (const [key, value] of Object.entries(attributes)) element.setAttributeNS(NS.word, `w:${key}`, value)
  return element
}
function ensure(parent: Element, name: string) {
  let element = child(parent, name)
  if (!element) {
    element = create(parent.ownerDocument, name)
    const order = parent.localName === 'tcPr' ? 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange'.split(' ') : []
    const rank = order.indexOf(name), before = rank >= 0 ? children(parent, NS.word, '*').find(item => order.indexOf(item.localName) > rank) ?? null : name.endsWith('Pr') ? parent.firstChild : null
    parent.insertBefore(element, before)
  }
  return element
}
type LayoutCell = { node: Element; row: number; column: number; properties: DocxTableCellProperties; owner?: LayoutCell }

export function readDocxTableLayout(table: Element) {
  let simple = true, columns = -1
  const rows = children(table, NS.word, 'tr'), cells: LayoutCell[][] = [], properties: DocxTableCellProperties[][] = []
  let previousMerges = new Map<number, LayoutCell>()
  for (const [rowIndex, row] of rows.entries()) {
    let column = 0
    const rowCells: LayoutCell[] = [], nextMerges = new Map<number, LayoutCell>()
    for (const cell of children(row, NS.word, 'tc')) {
      const props = child(cell, 'tcPr'), spanNode = props && child(props, 'gridSpan'), colspan = Number(spanNode?.getAttributeNS(NS.word, 'val') ?? 1)
      const paragraphs = children(cell, NS.word, 'p')
      if (!Number.isInteger(colspan) || colspan < 1 || colspan > 1000 || !paragraphs.length || descendants(cell, NS.word, 'p').length !== paragraphs.length || hasOpaqueChildren(cell, ['tcPr', 'p'])) simple = false
      if (props && ['hMerge', 'cellIns', 'cellDel', 'cellMerge', 'tcPrChange'].some(name => descendants(props, NS.word, name).length)) simple = false
      const entry: LayoutCell = { node: cell, row: rowIndex, column, properties: { colspan: Number.isInteger(colspan) && colspan > 0 ? colspan : 1, rowspan: 1 } }
      const fill = props && child(props, 'shd')?.getAttributeNS(NS.word, 'fill')
      if (fill && /^[0-9a-fA-F]{6}$/.test(fill)) entry.properties.fill = fill
      const borders = props && child(props, 'tcBorders'), edges = borders ? ['top', 'left', 'bottom', 'right'].map(name => child(borders, name)) : []
      if (edges.length && edges.every(edge => edge && ['single', 'none', 'nil'].includes(edge.getAttributeNS(NS.word, 'val') ?? ''))) {
        const values = edges.map(edge => ({ style: ['none', 'nil'].includes(edge!.getAttributeNS(NS.word, 'val')!) ? 'none' as const : 'single' as const, color: edge!.getAttributeNS(NS.word, 'color') || '000000', width: Number(edge!.getAttributeNS(NS.word, 'sz') || 4) / 8 }))
        if (values.every(value => JSON.stringify(value) === JSON.stringify(values[0]))) entry.properties.border = values[0]
      }
      const merge = props && child(props, 'vMerge')
      if (merge) {
        if (merge.getAttributeNS(NS.word, 'val') === 'restart') nextMerges.set(column, entry)
        else {
          const previous = previousMerges.get(column)
          if (!previous || previous.properties.colspan !== entry.properties.colspan || textOf(cell, NS.word)) simple = false
          else { previous.properties.rowspan++; entry.properties.skip = true; entry.owner = previous; nextMerges.set(column, previous) }
        }
      }
      rowCells.push(entry); column += entry.properties.colspan
    }
    if (columns < 0) columns = column
    else if (columns !== column) simple = false
    if (hasOpaqueChildren(row, ['trPr', 'tblPrEx', 'tc'])) simple = false
    const trPr = child(row, 'trPr')
    if (trPr && ['gridBefore', 'gridAfter', 'ins', 'del', 'trPrChange'].some(name => descendants(trPr, NS.word, name).length)) simple = false
    cells.push(rowCells); properties.push(rowCells.map(cell => cell.properties)); previousMerges = nextMerges
  }
  if (!rows.length || columns < 1 || hasOpaqueChildren(table, ['tblPr', 'tblGrid', 'tr'])) simple = false
  return { simple, rows, cells, properties, columns }
}

function emptyCell(xml: Document, template?: Element) {
  const cell = create(xml, 'tc'), source = template && child(template, 'tcPr')
  if (source) {
    const properties = create(xml, 'tcPr')
    for (const value of children(source, NS.word, '*').filter(item => ['tcW', 'tcBorders', 'shd', 'tcMar', 'vAlign', 'textDirection', 'noWrap'].includes(item.localName))) properties.appendChild(value.cloneNode(true))
    cell.appendChild(properties)
  }
  const paragraph = create(xml, 'p'), paragraphProperties = template && children(template, NS.word, 'p')[0] && child(children(template, NS.word, 'p')[0], 'pPr')
  if (paragraphProperties) {
    const properties = paragraphProperties.cloneNode(true) as Element
    for (const protectedProperty of children(properties, NS.word, '*').filter(item => ['sectPr', 'pPrChange'].includes(item.localName))) properties.removeChild(protectedProperty)
    paragraph.appendChild(properties)
  }
  cell.appendChild(paragraph)
  return cell
}
function tableAt(body: Element, index: number) {
  const table = descendants(body, NS.word, 'tbl')[index]
  if (!table) throw docxEditError('表格不存在，请刷新文档后重试。')
  const layout = readDocxTableLayout(table)
  if (!layout.simple) throw docxEditError('此表格包含受保护或不规则结构；原件已保留，可继续编辑受支持的文字。')
  return { table, ...layout }
}
function protectRemoval(cells: Element[]) {
  const protectedNames = ['drawing', 'pict', 'object', 'sectPr', 'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'commentReference', 'footnoteReference', 'endnoteReference', 'fldChar', 'instrText', 'fldSimple', 'ins', 'del', 'moveFrom', 'moveTo', 'sdt']
  if (cells.some(cell => protectedNames.some(name => descendants(cell, NS.word, name).length))) throw docxEditError('所选单元格含图片、引用、域或修订；本次结构操作已停止，原件对象仍保留。')
}
function gridColumns(table: Element, count: number) {
  let grid = child(table, 'tblGrid')
  if (!grid) { grid = create(table.ownerDocument, 'tblGrid'); table.insertBefore(grid, children(table, NS.word, 'tr')[0] ?? null) }
  while (children(grid, NS.word, 'gridCol').length < count) grid.appendChild(create(table.ownerDocument, 'gridCol', { w: '2400' }))
  return grid
}
function removeTable(body: Element, table: Element) {
  table.parentNode!.removeChild(table)
  if (!children(body, NS.word, 'p').length) body.insertBefore(create(body.ownerDocument, 'p'), child(body, 'sectPr') ?? null)
}

export function insertDocxTable(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'insertTable' }>) {
  const anchor = edit.after < 0 ? undefined : descendants(body, NS.word, 'p')[edit.after]
  if (edit.after >= 0 && (!anchor || anchor.parentNode !== body)) throw docxEditError('请把光标放在正文段落中插入表格；嵌套表格仍保留原结构。')
  const xml = body.ownerDocument, table = create(xml, 'tbl'), properties = create(xml, 'tblPr'), borders = create(xml, 'tblBorders')
  const columnWidth = Math.floor(9000 / edit.columns)
  properties.appendChild(create(xml, 'tblW', { w: String(columnWidth * edit.columns), type: 'dxa' }))
  for (const name of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) borders.appendChild(create(xml, name, { val: 'single', sz: '4', color: 'B7C4D5' }))
  properties.appendChild(borders); properties.appendChild(create(xml, 'tblLayout', { type: 'fixed' })); table.appendChild(properties)
  const grid = create(xml, 'tblGrid'); for (let column = 0; column < edit.columns; column++) grid.appendChild(create(xml, 'gridCol', { w: String(columnWidth) })); table.appendChild(grid)
  for (let row = 0; row < edit.rows; row++) { const element = create(xml, 'tr'); for (let column = 0; column < edit.columns; column++) {
    const cell = emptyCell(xml), width = ensure(ensure(cell, 'tcPr'), 'tcW')
    width.setAttributeNS(NS.word, 'w:type', 'dxa'); width.setAttributeNS(NS.word, 'w:w', String(columnWidth)); element.appendChild(cell)
  } table.appendChild(element) }
  body.insertBefore(table, anchor ? anchor.nextSibling : body.firstChild)
}

export function editDocxTableStructure(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'tableStructure' }>) {
  const layout = tableAt(body, edit.table), { table, rows, cells, columns } = layout, xml = table.ownerDocument
  const target = cells[edit.row]?.find(cell => cell.column === edit.column && !cell.properties.skip)
  if (!target) throw docxEditError('目标单元格不存在或位于合并单元格内部。')
  const merged = cells.some(row => row.some(cell => cell.properties.colspan > 1 || cell.properties.rowspan > 1 || cell.properties.skip))
  if (edit.action !== 'splitCell' && merged) throw docxEditError('行列或合并操作需要规则单元格；请先拆分现有合并单元格。')
  if (edit.action === 'insertRow') {
    const row = create(xml, 'tr')
    for (const source of cells[edit.row]) row.appendChild(emptyCell(xml, source.node))
    table.insertBefore(row, rows[edit.row].nextSibling)
  } else if (edit.action === 'deleteRow') {
    protectRemoval(cells[edit.row].map(cell => cell.node)); if (rows.length === 1) removeTable(body, table); else table.removeChild(rows[edit.row])
  } else if (edit.action === 'insertColumn') {
    for (const row of cells) { const source = row[edit.column]; source.node.parentNode!.insertBefore(emptyCell(xml, source.node), source.node.nextSibling) }
    const grid = gridColumns(table, columns), source = children(grid, NS.word, 'gridCol')[edit.column]
    grid.insertBefore(source.cloneNode(true), source.nextSibling)
  } else if (edit.action === 'deleteColumn') {
    protectRemoval(cells.map(row => row[edit.column].node))
    if (columns === 1) { removeTable(body, table); return }
    for (const row of cells) row[edit.column].node.parentNode!.removeChild(row[edit.column].node)
    const grid = gridColumns(table, columns), column = children(grid, NS.word, 'gridCol')[edit.column]; grid.removeChild(column)
  } else if (edit.action === 'mergeCells') {
    const height = edit.rowCount ?? 1, width = edit.columnCount ?? 1
    if (height * width < 2 || edit.row + height > rows.length || edit.column + width > columns) throw docxEditError('请选择至少两个相邻的矩形单元格。')
    const selected = cells.slice(edit.row, edit.row + height).flatMap(row => row.slice(edit.column, edit.column + width)); protectRemoval(selected.map(cell => cell.node))
    for (const cell of selected.slice(1)) for (const paragraph of children(cell.node, NS.word, 'p')) target.node.appendChild(paragraph)
    for (let row = edit.row; row < edit.row + height; row++) {
      const first = cells[row][edit.column].node, continuation = row === edit.row ? first : emptyCell(xml, first)
      if (continuation !== first) first.parentNode!.replaceChild(continuation, first)
      const properties = ensure(continuation, 'tcPr')
      if (width > 1) ensure(properties, 'gridSpan').setAttributeNS(NS.word, 'w:val', String(width))
      if (height > 1) ensure(properties, 'vMerge').setAttributeNS(NS.word, 'w:val', row === edit.row ? 'restart' : 'continue')
      for (const cell of cells[row].slice(edit.column + 1, edit.column + width)) cell.node.parentNode!.removeChild(cell.node)
    }
  } else {
    const { colspan: width, rowspan: height } = target.properties
    if (width * height === 1) throw docxEditError('此单元格未合并，无需拆分。')
    for (let row = edit.row; row < edit.row + height; row++) {
      const entry = cells[row].find(cell => cell.column === edit.column)
      if (!entry) throw docxEditError('合并单元格网格已变化，请刷新文档。')
      const properties = child(entry.node, 'tcPr')
      if (properties) for (const property of children(properties, NS.word, '*').filter(item => ['gridSpan', 'vMerge'].includes(item.localName))) properties.removeChild(property)
      let previous = entry.node
      for (let column = 1; column < width; column++) { const inserted = emptyCell(xml, entry.node); previous.parentNode!.insertBefore(inserted, previous.nextSibling); previous = inserted }
    }
  }
}

export function styleDocxTableCells(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'tableCellStyle' }>) {
  const { cells, rows, columns } = tableAt(body, edit.table), height = edit.rowCount ?? 1, width = edit.columnCount ?? 1
  if (edit.row + height > rows.length || edit.column + width > columns) throw docxEditError('单元格样式范围不存在。')
  for (const row of cells.slice(edit.row, edit.row + height)) for (const cell of row) {
    if (cell.column >= edit.column + width || cell.column + cell.properties.colspan <= edit.column) continue
    const owner = cell.owner ?? cell
    if (owner.column < edit.column || owner.column + owner.properties.colspan > edit.column + width || owner.row < edit.row || owner.row + owner.properties.rowspan > edit.row + height) throw docxEditError('请选择完整的合并单元格设置样式。')
    const properties = ensure(cell.node, 'tcPr')
    if (edit.fill !== undefined) { const shading = ensure(properties, 'shd'); shading.setAttributeNS(NS.word, 'w:val', 'clear'); shading.setAttributeNS(NS.word, 'w:fill', edit.fill ?? 'auto'); for (const key of ['themeFill', 'themeFillTint', 'themeFillShade']) shading.removeAttributeNS(NS.word, key) }
    if (edit.border) for (const edge of ['top', 'left', 'bottom', 'right']) {
      const border = ensure(ensure(properties, 'tcBorders'), edge); border.setAttributeNS(NS.word, 'w:val', edit.border.style); border.setAttributeNS(NS.word, 'w:sz', String(Math.round(edit.border.width * 8))); border.setAttributeNS(NS.word, 'w:color', edit.border.color)
      for (const key of ['themeColor', 'themeTint', 'themeShade']) border.removeAttributeNS(NS.word, key)
    }
  }
}
