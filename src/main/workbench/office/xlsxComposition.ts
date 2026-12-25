import type { Border, Cvfo, Worksheet } from 'exceljs'
import { xlsxBarBound, type XlsxCreationSheet } from '../../../shared/workbench/xlsxCreation'
import { rangeContains } from '../../../shared/workbench/xlsxCoordinates'
import { isXlsxTime, xlsxTimeFormat, xlsxTimeSerial } from '../../../shared/workbench/xlsxTime'

type Region = NonNullable<XlsxCreationSheet['regions']>[number]
type Point = { row: number; column: number }
type LayoutTools = {
  parse: (range: string) => { first: Point; last: Point; ref: string }
  display: (value: number, code: string, date1904: boolean, formula: boolean) => string | undefined
}
type Cell = { row: number; column: number; end: number; role?: Region['role']; numberFormat?: string; region?: Region }
type ResultAt = (row: number, column: number) => string | number | boolean | undefined

const ink = '20394A'
const roles = {
  title:   { size: 16, bold: true, color: 'FFFFFF', fill: '173B4E' },
  section: { size: 12, bold: true, color: '155953', fill: 'DDEFEA' },
  header:  { size: 11, bold: true, color: 'FFFFFF', fill: '365D6A' },
  data:    { size: 11, bold: false, color: ink, fill: '' },
  input:   { size: 12, bold: true, color: '104B9F', fill: 'DFEEFF' },
  output:  { size: 12, bold: true, color: '064D45', fill: 'CBF1E6' },
  total:   { size: 11, bold: true, color: ink, fill: 'EAF0F3' },
  note:    { size: 10, bold: false, color: '465968', fill: 'F3F6F7' },
}

function cellsOf(input: XlsxCreationSheet, parse: LayoutTools['parse']) {
  const rows = new Map<number, Map<number, Cell>>()
  function at(row: number, column: number) {
    let line = rows.get(row)
    if (!line) rows.set(row, line = new Map())
    let cell = line.get(column)
    if (!cell) {
      cell = { row, column, end: column, role: input.header && row === 1 ? 'header' : undefined }
      line.set(column, cell)
    }
    return cell
  }
  let lastColumn = 0
  input.rows.forEach((line, r) => line.forEach((value, c) => {
    if (value == null || value === '') return
    lastColumn = Math.max(lastColumn, c + 1)
    at(r + 1, c + 1)
  }))
  const areas = (input.regions ?? []).map(region => ({ ...region, ...parse(region.range) }))
  const designed = areas.some(area => area.role)
  for (const area of areas) {
    const { first, last, role, numberFormat } = area
    lastColumn = Math.max(lastColumn, last.column)
    for (let row = first.row; row <= last.row; row++) {
      for (let column = first.column; column <= last.column; column++) {
        const cell = at(row, column)
        if (cell.role === 'input' && role === 'note') continue
        if (role) {
          cell.region = area
          cell.role = role
        }
        if (numberFormat) cell.numberFormat = numberFormat
      }
    }
  }
  // A single note, or an otherwise unassigned long line explicitly padded with
  // empty strings across the report, can use the full width. A blank field
  // with a declared role still occupies its cell and blocks this expansion.
  if (designed && lastColumn > 1) for (const [row, cells] of rows) {
    const first = cells.get(1), line = input.rows[row - 1]
    if (!first || cells.size !== 1 || typeof line?.[0] !== 'string') continue
    const padded = !first.role && line.length === lastColumn && line.slice(1).every(value => value === '')
    if ((first.role === 'note' || padded) && lineWidths(line[0], 11, false).some(width => width > (input.columnWidths?.[0] ?? 42) - 2))
      first.end = lastColumn
  }
  // Each note row can start with a label. Expand the final text or formula
  // through its own trailing empty cells, never through another field.
  for (const area of areas) {
    const { first, last, role } = area
    if (!role || first.column === last.column || !['title', 'section', 'note'].includes(role)) continue
    for (let row = first.row; row <= last.row; row++) {
      const cells = rows.get(row)!
      let end = last.column
      for (let column = last.column; column >= first.column; column--) {
        const cell = cells.get(column)
        if (cell?.region !== area) { end = column - 1; continue }
        const value = input.rows[row - 1]?.[column - 1]
        if (value == null || value === '') continue
        if (role !== 'note' && (column !== first.column || end !== last.column)) break
        if (typeof value === 'string' || typeof value === 'object' && 'formula' in value) {
          cell.end = end
          for (let c = column + 1; c <= end; c++) cells.delete(c)
        }
        break
      }
    }
  }
  return { cells: rows, designed }
}

// Excel widths count digits in the default font. Reserve room for CJK glyphs,
// the heavier face of labels, and the cell padding in both the grid and print.
function lineWidths(text: string, size: number, bold: boolean) {
  return text.split(/\r\n?|\n/).map(line => {
    let units = 0
    for (const char of line) units += char.charCodeAt(0) > 255 ? 2.2 : /[MW@]/.test(char) ? 1.6 : 1.08
    return units * size / 11 * (bold ? 1.07 : 1)
  })
}

export function sizeXlsxSheet(input: XlsxCreationSheet, { parse, display }: LayoutTools, resultAt?: ResultAt) {
  const { cells, designed } = cellsOf(input, parse)
  const filter = typeof input.autoFilter === 'string' ? parse(input.autoFilter) : undefined
  const bars = (input.dataBars ?? []).map(bar => ({ ...bar, ...parse(bar.range) }))
  const widths = new Map<number, number>(), heights = new Map<number, number>()
  const wrap = new Set<Cell>()
  input.columnWidths?.forEach((width, index) => widths.set(index + 1, width))
  const textCells: { cell: Cell; sizes: number[]; size: number }[] = []
  let lastColumn = 0, hasFormulas = false
  for (const line of cells.values()) for (const cell of line.values()) {
    if (!cell.role && designed) cell.role = 'data'
    const { row, column, end, role } = cell
    lastColumn = Math.max(end, lastColumn)
    const raw = input.rows[row - 1]?.[column - 1]
    const formula = raw !== null && typeof raw === 'object' && 'formula' in raw
    if (formula) { hasFormulas = true; if (role) wrap.add(cell) }
    if (isXlsxTime(raw)) cell.numberFormat ??= xlsxTimeFormat
    const value = formula ? resultAt?.(row, column) : isXlsxTime(raw) ? xlsxTimeSerial(raw.time) : raw
    const { size, bold } = roles[role ?? 'data']
    const numeric = typeof value === 'number'
    const formatted = numeric && cell.numberFormat ? display(value, cell.numberFormat, false, formula) : undefined
    const sizes = lineWidths(formatted ?? String(value ?? ''), size, bold)
    let required = 0
    const filtered = filter ? row === filter.first.row && rangeContains(filter, cell) : input.autoFilter && row === 1
    const padding = filtered ? 6 : 3
    for (const width of sizes) required = Math.max(required, Math.ceil(width + padding))
    if (!input.columnWidths?.[column - 1] && end === column) {
      const minimum = role === 'input' ? 17 : role === 'output' ? 21 : role && formula ? 18 : role ? 10 : 0
      const width = Math.max(minimum, Math.min(numeric ? 255 : 42, required))
      if (width > 8.43) widths.set(column, Math.max(widths.get(column) ?? 0, width))
    }
    if (role) heights.set(row, Math.max(heights.get(row) ?? 0, Math.ceil(size * 1.55) + (role === 'title' ? 14 : 8)))
    if (typeof value === 'string') textCells.push({ cell, sizes, size })
  }
  // Equal values on one scale need the same physical length across columns.
  for (const { first, last } of bars) {
    let width = 21
    for (let c = first.column; c <= last.column; c++) width = Math.max(width, widths.get(c) ?? 0)
    for (let c = first.column; c <= last.column; c++) if (!input.columnWidths?.[c - 1]) widths.set(c, width)
    lastColumn = Math.max(lastColumn, last.column)
  }
  const widthAt = (column: number) => widths.get(column) ?? 8.43
  for (const { cell, sizes, size } of textCells) {
    let available = 0
    for (let c = cell.column; c <= cell.end; c++) available += widthAt(c)
    const lines = sizes.reduce((sum, line) => sum + Math.max(1, Math.ceil(line / Math.max(1, available - 2))), 0)
    if (lines > 1) {
      wrap.add(cell)
      heights.set(cell.row, Math.max(heights.get(cell.row) ?? 0, Math.min(409, Math.ceil(lines * size * 1.65) + 8)))
    }
  }
  let totalWidth = 0
  for (let column = 1; column <= lastColumn; column++) totalWidth += widthAt(column)
  const orientation = totalWidth > 95 ? 'landscape' : 'portrait'
  return { cells, widths, heights, wrap, orientation, hasFormulas, bars, designed, filter } as const
}

// ExcelJS emits each threshold in both legacy and x14 markup. autoMin/autoMax
// are invalid in the former. Excel accepts absolute formulas in both, though
// the library's Cvfo declaration only types numeric thresholds.
function threshold(ref: string, bound: 'MIN' | 'MAX', value?: number): Cvfo {
  if (value !== undefined) return { type: 'num', value }
  return { type: 'formula', value: xlsxBarBound(ref, bound) } as unknown as Cvfo
}

export function composeXlsxSheet(sheet: Worksheet, input: XlsxCreationSheet, tools: LayoutTools) {
  const { cells, widths, heights, wrap, orientation, bars, designed, filter } = sizeXlsxSheet(input, tools)
  for (const [column, width] of widths) sheet.getColumn(column).width = width
  for (const [row, height] of heights) sheet.getRow(row).height = height
  const frozen = input.freezeRows ?? (input.header ? 1 : 0)
  if (frozen && input.rows.length) sheet.views = [{ state: 'frozen', ySplit: frozen, showGridLines: !designed }]
  else if (designed) sheet.views = [{ state: 'normal', showGridLines: false }]
  if (input.autoFilter && sheet.columnCount && input.rows.length) {
    sheet.autoFilter = filter?.ref ?? { from: 'A1', to: { row: input.rows.length, column: sheet.columnCount } }
  }
  for (const line of cells.values()) for (const cell of line.values()) {
    const { row, column, end, role } = cell
    const target = sheet.getCell(row, column)
    if (cell.numberFormat) target.numFmt = cell.numberFormat
    if (role) {
      const style = roles[role], fill = designed ? style.fill : '2F5EA8'
      target.font = { size: style.size, bold: style.bold, color: { argb: 'FF' + style.color } }
      if (fill) target.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + fill } }
      if (role === 'input') {
        const edge: Border = { style: 'medium', color: { argb: 'FF236AB9' } }
        target.border = { top: edge, left: edge, right: edge, bottom: edge }
      } else if (role === 'total') target.border = { top: { style: 'medium', color: { argb: 'FF537682' } } }
      else if (role === 'data') target.border = { bottom: { style: 'thin', color: { argb: 'FFE0E7EB' } } }
    }
    // A centred value would sit directly on the zero axis of a signed bar.
    const bar = bars.some(area => rangeContains(area, cell))
    if (bar || role || wrap.has(cell)) {
      const center = role === 'input' || role === 'output' || (designed && role === 'header')
      target.alignment = { vertical: 'middle', horizontal: bar ? 'right' : center ? 'center' : undefined, wrapText: wrap.has(cell) }
    }
    if (end > column) sheet.mergeCells(row, column, row, end)
  }
  bars.forEach(({ ref, minimum, maximum }, i) => {
    const rule = {
      type: 'dataBar' as const, priority: i + 1, gradient: false, showValue: true,
      cfvo: [threshold(ref, 'MIN', minimum), threshold(ref, 'MAX', maximum)],
      color: { argb: 'FF70CCBE' }, negativeBarColorSameAsPositive: false,
      negativeFillColor: { argb: 'FFFFAB93' }, axisColor: { argb: 'FF486676' },
    }
    sheet.addConditionalFormatting({ ref, rules: [rule] })
  })
  Object.assign(sheet.pageSetup, {
    paperSize: 9, orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
    margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
  })
}
