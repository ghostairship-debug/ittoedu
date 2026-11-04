import type { DocxAdvancedEdit, DocxTableColumnSizing } from '../../../shared/workbench/docxAdvancedEditing'
import { children, descendants, NS } from './officePackage'
import { readDocxTableLayout } from './docxTableEditing'
import { docxEditError } from './docxEditErrors'

const child = (element: Element, name: string) => children(element, NS.word, name)[0]
const minimumColumnTwips = Math.ceil(5 * 1440 / 25.4), maximumTableTwips = Math.round(558.8 * 1440 / 25.4)
const elements = (element: Element) => Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1)
function attributes(element: Element, names: string[]) {
  return Array.from(element.attributes).every(attribute => attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/' || attribute.namespaceURI === NS.word && names.includes(attribute.localName))
}
function ordinaryProperties(element: Element | undefined, names: string[]) {
  if (!element) return true
  const found = new Set<string>()
  return elements(element).every(value => value.namespaceURI === NS.word && names.includes(value.localName) && !found.has(value.localName) && !!found.add(value.localName))
}
const tableProperties = ['tblStyle', 'tblW', 'jc', 'tblInd', 'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption', 'tblDescription', 'tblCellSpacing', 'tblStyleRowBandSize', 'tblStyleColBandSize']
const rowProperties = ['cnfStyle', 'divId', 'trHeight', 'tblHeader', 'cantSplit', 'hidden', 'jc', 'tblCellSpacing']
const cellProperties = ['cnfStyle', 'tcW', 'tcBorders', 'shd', 'noWrap', 'tcMar', 'textDirection', 'vAlign', 'hideMark']
function zeroSpacing(properties: Element | undefined) {
  const spacing = properties && child(properties, 'tblCellSpacing')
  return !spacing || attributes(spacing, ['w', 'type']) && spacing.getAttributeNS(NS.word, 'type') === 'dxa' && Number(spacing.getAttributeNS(NS.word, 'w')) === 0
}

/** Read the existing grid without repairing, normalizing or rewriting any node. */
export function readDocxTableColumnSizing(table: Element): DocxTableColumnSizing {
  const layout = readDocxTableLayout(table), grids = children(table, NS.word, 'tblGrid'), grid = grids[0]
  const columns = grid ? children(grid, NS.word, 'gridCol') : []
  const twips = columns.map(column => Number(column.getAttributeNS(NS.word, 'w')))
  const validGrid = grids.length === 1 && attributes(grid, []) && elements(grid).length === columns.length && columns.length === layout.columns &&
    columns.every((column, index) => attributes(column, ['w']) && !elements(column).length && Number.isInteger(twips[index]) && twips[index] > 0)
  const widths = validGrid ? twips.map(width => Math.round(width * 25.4 / 1440 * 100) / 100) : []
  const unsupported = (message: string): DocxTableColumnSizing => ({ widths, editable: false, convertible: false, message })
  if (!layout.simple || layout.rows.length > 1000 || layout.columns > 20 || layout.cells.some(row => row.some(cell => cell.properties.colspan !== 1 || cell.properties.rowspan !== 1 || cell.properties.skip))) return unsupported('合并、嵌套或不规则表格的原尺寸保留；普通规则表格可调整列宽。')
  // Eligibility uses the original integer units. Independently rounded display
  // millimeters can exceed the total by 0.01 even for a legal 31680-twip grid.
  if (!validGrid || twips.some(width => width < minimumColumnTwips) || twips.reduce((total, width) => total + width, 0) > maximumTableTwips) return unsupported('原件网格尺寸不完整或超出当前列宽范围，已保留原尺寸。')
  const properties = child(table, 'tblPr')
  if (children(table, NS.word, 'tblPr').length > 1 || !ordinaryProperties(properties, tableProperties) || !zeroSpacing(properties)) return unsupported('此表格含特殊布局或未知表属性，原尺寸已保留。')
  const layoutElement = properties && child(properties, 'tblLayout'), mode = layoutElement?.getAttributeNS(NS.word, 'type') ?? 'autofit'
  if (layoutElement && (!attributes(layoutElement, ['type']) || !['fixed', 'autofit'].includes(mode) || elements(layoutElement).length)) return unsupported('此表格布局类型尚不可安全调整，原尺寸已保留。')
  const widthElement = properties && child(properties, 'tblW'), widthType = widthElement?.getAttributeNS(NS.word, 'type') ?? 'auto', preferredWidth = Number(widthElement?.getAttributeNS(NS.word, 'w') ?? 0)
  if (widthElement && (!attributes(widthElement, ['w', 'type']) || elements(widthElement).length || !['auto', 'dxa', 'pct'].includes(widthType) || !Number.isInteger(preferredWidth) || preferredWidth < 0 || widthType === 'dxa' && preferredWidth === 0 || widthType === 'pct' && (preferredWidth === 0 || preferredWidth > 5000))) return unsupported('原件首选表宽使用特殊设置，已保留原尺寸。')
  for (const [rowIndex, row] of layout.rows.entries()) {
    const rowProps = child(row, 'trPr'), overrides = children(row, NS.word, 'tblPrEx')
    // Native Word commonly writes row-specific cell margins. These remain
    // untouched; row-specific widths/layout/spacing or unknown overrides refuse.
    if (children(row, NS.word, 'trPr').length > 1 || overrides.length > 1 || !ordinaryProperties(overrides[0], ['tblBorders', 'shd', 'tblCellMar', 'tblLook']) || !ordinaryProperties(rowProps, rowProperties) || !zeroSpacing(rowProps)) return unsupported('此表格含行级布局覆盖或未知行属性，原尺寸已保留。')
    for (const [column, cell] of layout.cells[rowIndex].entries()) {
      const props = child(cell.node, 'tcPr'), cellWidth = props && child(props, 'tcW')
      if (!props || children(cell.node, NS.word, 'tcPr').length !== 1 || !ordinaryProperties(props, cellProperties) || !cellWidth || !attributes(cellWidth, ['w', 'type']) || elements(cellWidth).length || cellWidth.getAttributeNS(NS.word, 'type') !== 'dxa' || Number(cellWidth.getAttributeNS(NS.word, 'w')) !== twips[column]) return unsupported('单元格宽度与原件网格不一致，已保留原尺寸。')
      const direction = child(props, 'textDirection')
      if (direction && direction.getAttributeNS(NS.word, 'val') !== 'lrTb') return unsupported('竖排单元格的原尺寸保留；普通横排表格可调整列宽。')
    }
  }
  const editable = mode === 'fixed' && widthType === 'dxa' && Math.abs(preferredWidth - twips.reduce((total, width) => total + width, 0)) <= 1
  return { widths, editable, convertible: !editable,
    message: editable ? '拖动表格列边界调整宽度；Esc 取消。' : '原件采用自动、百分比或不同首选宽度；可显式固定为原网格列宽后调整。' }
}

function ensureProperty(parent: Element, name: string) {
  let element = child(parent, name)
  if (!element) {
    element = parent.ownerDocument.createElementNS(NS.word, `w:${name}`)
    const order = 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription tblPrChange'.split(' ')
    const rank = order.indexOf(name), before = elements(parent).find(node => order.indexOf(node.localName) > rank) ?? null
    parent.insertBefore(element, before)
  }
  return element
}
export function resizeDocxTableColumns(body: Element, edit: Extract<DocxAdvancedEdit, { type: 'tableColumnWidths' }>) {
  const table = descendants(body, NS.word, 'tbl')[edit.table]
  if (!table || table.parentNode !== body) throw docxEditError('请在普通正文表格中调整列宽；嵌套表格继续保留原结构。')
  const sizing = readDocxTableColumnSizing(table)
  if (!sizing.editable && !(sizing.convertible && edit.fixed === true)) throw docxEditError(sizing.message ?? '此表格的列宽尚不可安全调整。')
  if (edit.widths.length !== sizing.widths.length || edit.widths.some(width => !Number.isFinite(width) || width < 5 || width > 558.8) || edit.widths.reduce((total, width) => total + width, 0) > 558.8) throw docxEditError('列宽须与原网格列数一致，每列至少 5 毫米且总宽不超过 558.8 毫米。')
  // Five millimeters rounds down to 283 twips (4.99 mm on inspection). Round
  // that lower boundary upward, then reject a rounded total overflow before
  // changing any node; never compensate by shrinking an unrelated column.
  const twips = edit.widths.map(width => Math.max(minimumColumnTwips, Math.round(width * 1440 / 25.4))), grid = child(table, 'tblGrid')!
  if (twips.reduce((total, width) => total + width, 0) > maximumTableTwips) throw docxEditError('列宽换算为原件单位后的总宽超过 558.8 毫米，请略缩小正在调整的列后重试。')
  let properties = child(table, 'tblPr')
  if (!properties) { properties = table.ownerDocument.createElementNS(NS.word, 'w:tblPr'); table.insertBefore(properties, table.firstChild) }
  const width = ensureProperty(properties, 'tblW'), layout = ensureProperty(properties, 'tblLayout')
  width.setAttributeNS(NS.word, 'w:type', 'dxa'); width.setAttributeNS(NS.word, 'w:w', String(twips.reduce((total, value) => total + value, 0)))
  layout.setAttributeNS(NS.word, 'w:type', 'fixed')
  children(grid, NS.word, 'gridCol').forEach((column, index) => column.setAttributeNS(NS.word, 'w:w', String(twips[index])))
  for (const row of children(table, NS.word, 'tr')) children(row, NS.word, 'tc').forEach((cell, index) => {
    const cellWidth = child(child(cell, 'tcPr')!, 'tcW')!
    cellWidth.setAttributeNS(NS.word, 'w:type', 'dxa'); cellWidth.setAttributeNS(NS.word, 'w:w', String(twips[index]))
  })
}
