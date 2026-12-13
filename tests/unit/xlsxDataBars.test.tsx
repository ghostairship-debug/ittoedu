import { cleanup, render, screen } from '@testing-library/react'
import ExcelJS from 'exceljs'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { xlsxDataBarBackgrounds } from '../../src/renderer/documentFiles/office/xlsxDataBars'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

function snapshot(bytes: Uint8Array, version = 1): OfficeDocumentSnapshot {
  return { bytes, binding: { path: 'C:/trial.xlsx', fileVersion: String(version), bindingVersion: version },
    history: { undoDepth: 0, redoDepth: 0, entries: [] }, inspection: inspectOfficeContent(bytes, 'xlsx') }
}

it('keeps numeric cells, one zero-based scale across columns and a fixed scale for proportions', async () => {
  const content = officeCreateContentSchema.parse({ format: 'xlsx', sheets: [{
    name: '对比', rows: [['甲', '乙的较长标题（分钟）', '比例'], [4, 4, 0.25], [2, 8, 0], [null, '待核', 1]],
    dataBars: [{ range: 'b4:a2' }, { range: 'C2:C4', minimum: 0, maximum: 1 }],
  }] })
  if (content.format !== 'xlsx') throw Error('Expected workbook')
  const result = await applyOfficeContent(undefined, { ...content, operation: 'create' })
  const { inspection } = snapshot(result.bytes)
  if (inspection.format !== 'xlsx') throw Error('Expected workbook')
  const sheet = inspection.sheets[0], backgrounds = xlsxDataBarBackgrounds(sheet)
  expect(sheet.conditionalFormats).toMatchObject([
    { supported: true, ranges: ['A2:B4'], dataBar: { color: 'FF70CCBE' } },
    { supported: true, ranges: ['C2:C4'], dataBar: { minimum: 0, maximum: 1 } },
  ])
  const width = (column: number) => sheet.columnWidths?.find(w => w.min <= column && w.max >= column)?.width
  expect(width(1)).toBeGreaterThan(20)
  expect(width(1)).toBe(width(2))
  expect(backgrounds.get('A2')).toContain('50%')
  expect(backgrounds.get('B2')).toBe(backgrounds.get('A2'))
  expect(backgrounds.get('C2')).toContain('25%')
  expect([backgrounds.has('A4'), backgrounds.has('B4'), backgrounds.has('C3')]).toEqual([false, false, false])
  expect(sheet.cells.find(c => c.cell === 'C2')).toMatchObject({ value: 0.25, style: { horizontal: 'right' } })
})

it('shows signed bars in the editor and follows recalculated formulas after a value edit', async () => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
    name: '偏差', rows: [[10], [8, { formula: 'A2-$A$1' }], [10], [12]],
    fillDown: ['B2:B4'], dataBars: [{ range: 'B2:B4' }],
  }] })
  const props = { name: 'trial.xlsx', onEdit: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const grid = render(<XlsxFileEditor {...props} snapshot={snapshot(initial.bytes)} />)
  const field = (row: number) => screen.getByLabelText('偏差!B' + row)
  expect(field(2)).toHaveValue('-2')
  expect(field(2).style.backgroundImage).toContain('50%')
  expect(field(3)).toHaveValue('0')
  expect(field(4)).toHaveValue('2')
  expect(field(2).style.backgroundImage).not.toBe(field(4).style.backgroundImage)
  expect(screen.queryByText(/复杂原件规则/)).toBeNull()
  const edit = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: '偏差', cell: 'A1', value: 4 }] })
  const after = snapshot(edit.bytes, 2)
  grid.rerender(<XlsxFileEditor {...props} snapshot={after} />)
  expect(field(2)).toHaveValue('4')
  expect(field(2)).toHaveAttribute('title', '=A2-$A$1')
  expect(field(2).style.backgroundImage).toContain('50%')
  expect(field(3).style.backgroundImage).toContain('75%')
})

it('reads the shared formula groups Excel writes back and leaves their grouping intact on edit', async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('偏差')
  sheet.addRows([[10], [8], [12]])
  sheet.fillFormula('B2:B3', 'A2-$A$1', [-2, 2])
  const source = new Uint8Array(await book.xlsx.writeBuffer())
  const edited = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: '偏差', cell: 'A1', value: 15 }] })
  expect(edited.calculation?.status).toBe('complete')
  const { inspection } = snapshot(edited.bytes)
  if (inspection.format !== 'xlsx') throw Error('Expected workbook')
  expect(inspection.sheets[0].cells.find(c => c.cell === 'B3')).toMatchObject({ formula: 'A3-$A$1', value: -3 })
  const pkg = new OfficePackage(edited.bytes), part = 'xl/worksheets/sheet1.xml'
  const [master, follower] = descendants(pkg.xml(part), NS.sheet, 'f')
  expect(master.getAttribute('ref')).toBe('B2:B3')
  expect(follower.getAttribute('t')).toBe('shared')
  expect(follower.textContent).toBe('')

  follower.setAttribute('si', '99')
  pkg.write(part)
  const incomplete = await applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: '偏差', cell: 'A1', value: 11 }] })
  expect(incomplete.calculation?.status).toBe('partial')
  expect(incomplete.diagnostics).toContainEqual(expect.objectContaining({ code: 'formula-not-supported', location: '偏差!B3' }))
})
