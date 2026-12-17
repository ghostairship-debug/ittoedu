import type { OfficeFieldParagraph, OfficeRangeCell, OfficeRangeReading, OfficeTableTarget } from '../../../shared/workbench/officeFields'
import { wordBody } from './docxContent'
import { readDocxTableLayout } from './docxTableEditing'
import { children, descendants, NS, type OfficePackage, textOf } from './officePackage'
import { objects, slideParts } from './pptxContent'
import { paragraphText } from './pptxParagraphs'
import { pptxFieldExtension } from './workspaceFieldsMarker'

type GridCell = { node: Element; merged: boolean }
type TableGrid = { part: string; rows: GridCell[][] }
type RangeEdit = { target: OfficeTableTarget; rows: OfficeRangeReading[][] }

// DrawingML has an actual a:tc at every grid coordinate, including the
// continuations of a merged cell. Do not expand a:gridSpan a second time.
function pptxGrid(table: Element) {
  return children(table, NS.drawing, 'tr').map(row => children(row, NS.drawing, 'tc').map(node => {
    const continuation = ['hMerge', 'vMerge'].some(key => ['1', 'true', 'on'].includes(node.getAttribute(key) ?? ''))
    const merged = continuation || ['gridSpan', 'rowSpan'].some(key => Number(node.getAttribute(key)) > 1)
    return { node, merged, continuation }
  }))
}

export function pptxParagraphCells(shape: Element) {
  const positions = new Map<Element, NonNullable<OfficeFieldParagraph['tableCell']>>()
  const tables = descendants(shape, NS.drawing, 'tbl')
  if (tables.length !== 1) return positions
  pptxGrid(tables[0]).forEach((cells, row) => cells.forEach(({ node, continuation }, column) => {
    const body = children(node, NS.drawing, 'txBody')[0]
    if (body) for (const line of children(body, NS.drawing, 'p')) positions.set(line, { row, column, ...(continuation && { continuation }) })
  }))
  return positions
}

function leadingColumns(row: Element) {
  const props = children(row, NS.word, 'trPr')[0]
  const before = props && children(props, NS.word, 'gridBefore')[0]
  return Number(before?.getAttributeNS(NS.word, 'val') ?? 0)
}

export function wordTableLabels(body: Element) {
  const labels = new Map<Element, string>()
  descendants(body, NS.word, 'tbl').forEach((table, index) => {
    const layout = readDocxTableLayout(table)
    layout.cells.forEach((cells, row) => {
      const offset = leadingColumns(layout.rows[row])
      for (const { node, column } of cells) for (const p of children(node, NS.word, 'p')) {
        labels.set(p, `表 ${index + 1} · 第 ${row + 1} 行第 ${column + offset + 1} 列`)
      }
    })
  })
  return labels
}

/** The Word editor selects logical grid columns, not the ordinal of a physical
 * w:tc. A spanning cell must occupy all its columns even though it is skipped. */
function tableGrid(pkg: OfficePackage, target: OfficeTableTarget, readings: RangeEdit['rows']): TableGrid {
  if (target.format === 'docx') {
    const { main, body } = wordBody(pkg)
    const table = descendants(body, NS.word, 'tbl')[target.table]
    if (!table) throw new Error('所选 Word 表格已不存在，请重新选择。')
    const layout = readDocxTableLayout(table)
    const rows = layout.cells.map((cells, row) => {
      const grid: GridCell[] = []
      const width = readings[row - target.row]?.length
      if (!width) return grid
      const offset = leadingColumns(layout.rows[row])
      for (const { node, column, properties } of cells) {
        const props = children(node, NS.word, 'tcPr')[0]
        const merged = properties.colspan > 1 || !!props && children(props, NS.word, '*').some(p => ['hMerge', 'vMerge'].includes(p.localName))
        const first = column + offset, end = Math.min(first + properties.colspan, target.column + width)
        for (let c = Math.max(target.column, first); c < end; c++) grid[c] = { node, merged }
      }
      return grid
    })
    return { part: main, rows }
  }
  const tables = slideParts(pkg).includes(target.part) ? objects(pkg, target.part)
    .filter(object => object.shapeId === target.shapeId && object.kind === 'table') : []
  if (tables.length !== 1) throw new Error('所选幻灯片表格已不存在或无法唯一定位，请重新选择。')
  const table = descendants(tables[0].node, NS.drawing, 'tbl')[0]
  return { part: target.part, rows: pptxGrid(table) }
}

function onlyChildren(node: Element, names: string[]) {
  return Array.from(node.childNodes).every(child => child.nodeType !== 1 ||
    (child as Element).namespaceURI === node.namespaceURI && names.includes((child as Element).localName))
}

/** A whole-cell replacement can preserve arbitrary text styling. Do not move
 * bookmarks, controls or embedded objects into a newly bound text field. */
function targetCell(slot: GridCell | undefined, links: Map<Element, string>) {
  if (!slot) return { before: '', reason: '超出目标表格范围' }
  const { node, merged } = slot, ns = node.namespaceURI!, word = ns === NS.word
  const lines = descendants(node, ns, 'p')
  const before = lines.map(p => word ? textOf(p, ns) : paragraphText(p)).join('\n')
  if (merged) return { before, reason: '目标是合并单元格' }
  const linked = lines.find(p => links.has(p))
  if (linked) return { before, reason: links.get(linked)! }
  if (lines.length > 1) return { before, reason: '目标格包含多个段落' }
  const paragraph = lines[0]
  if (!paragraph || (word ? !onlyChildren(node, ['tcPr', 'p']) : paragraph.parentNode !== children(node, ns, 'txBody')[0]))
    return { before, reason: '目标格含嵌套表格或特殊内容' }
  if (!onlyChildren(paragraph, ['pPr', 'r', 'endParaRPr']) || descendants(paragraph, pptxFieldExtension, 'cell').length ||
    children(paragraph, ns, 'r').some(run => !onlyChildren(run, ['rPr', 't'])) ||
    descendants(paragraph, NS.drawing, 'hlinkClick').length || descendants(paragraph, NS.drawing, 'hlinkMouseOver').length ||
    descendants(paragraph, 'urn:guoling:pptx:chart-text', 'chartText').length || /[\r\n\t]/.test(before))
    return { before, reason: '目标格含换行、链接、自动域或其他特殊内容' }
  return { before, paragraph }
}

export function officeTableRange(pkg: OfficePackage, { target, rows }: RangeEdit, links: Map<Element, string>) {
  const grid = tableGrid(pkg, target, rows)
  const cells = rows.flatMap((readings, r) => readings.map((reading, c) => {
    const row = target.row + r, column = target.column + c
    const { before, reason, paragraph } = targetCell(grid.rows[row]?.[column], links)
    const item: OfficeRangeCell = { ...reading, before, row, column }
    if (!item.reason) {
      if (reason) item.reason = reason
      else if (!reading.value) item.reason = '来源单元格没有可用读数'
      else if (/[\u0000-\u001f]/.test(reading.value)) item.reason = '来源读数含换行或控制字符'
    }
    return { item, paragraph }
  }))
  return { part: grid.part, cells }
}
