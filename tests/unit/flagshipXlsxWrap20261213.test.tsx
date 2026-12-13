import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { officeContentSchemas } from '../../src/core/tools/OfficeContentTools'
import { XlsxCellGrid } from '../../src/renderer/documentFiles/office/XlsxCellGrid'
import { indexWorksheet } from '../../src/renderer/documentFiles/office/xlsxProductivity'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('round-trips an explicit wrap and auto height without dropping alignment or rewriting neighbours', async () => {
  const sheet = '值班算台', text = '核对全港与分线变化。\n先按开行班次加权。'
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: sheet, columnWidths: [12, 20, 16], rows: [['说明', text, ''], ['核对', '短说明', { formula: '1+1' }]] },
  ] })
  const edit = async (bytes: Uint8Array, edits: unknown[]) => {
    const { content } = officeContentSchemas['office.edit'].parse({ path: 'data.xlsx', content: { format: 'xlsx', edits } })
    if (content.format !== 'xlsx') throw new Error('Expected XLSX')
    const result = await applyOfficeContent(bytes, { ...content, operation: 'edit' })
    const view = inspectOfficeContent(result.bytes, 'xlsx')
    if (view.format !== 'xlsx') throw new Error('Expected XLSX')
    return { bytes: result.bytes, page: view.sheets[0], cells: indexWorksheet(view.sheets[0]).cells }
  }
  const wrapped = await edit(book.bytes, [
    { type: 'rowHeight', sheet, row: 1, height: 16 },
    { type: 'rangeStyle', sheet, range: 'B1:B2', style: { horizontal: 'right', bold: true } },
    { type: 'rangeStyle', sheet, range: 'B1:B2', style: { wrapText: true } },
  ])
  expect(wrapped.page.rowHeights).toEqual([{ row: 1, height: 16 }])
  expect(wrapped.cells.get('B1')).toMatchObject({ value: text, style: { horizontal: 'right', bold: true, wrapText: true } })
  const updated = await edit(wrapped.bytes, [
    { type: 'rowHeight', sheet, row: 1, height: 'auto' },
    { type: 'rangeStyle', sheet, range: 'B2', style: { wrapText: false, horizontal: 'center' } },
  ])
  const row = descendants(new OfficePackage(updated.bytes).xml(updated.page.part!), NS.sheet, 'row')[0]
  expect(row.hasAttribute('ht') || row.hasAttribute('customHeight')).toBe(false)
  expect(children(row, NS.sheet, 'c')).toHaveLength(3)
  expect(updated.cells.get('B1')?.style?.wrapText).toBe(true)
  expect(updated.cells.get('B2')?.style).toMatchObject({ wrapText: false, horizontal: 'center', bold: true })
  expect(updated.cells.get('C1')?.value).toBe('')
  expect(updated.cells.get('C2')).toMatchObject({ formula: '1+1', value: 2 })
})

it('uses a multiline field only for wrapped cells and keeps explicit line breaks visible', () => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(680)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
  const { getByLabelText } = render(<XlsxCellGrid sheetName="Data" rowCount={3} columnCount={2}
    selectedCell="A1" gestureVersion="1" busy={false} columnWidth={() => 110}
    cell={ref => ({ editor: '', formula: false, display: '原数\n口径', style: { wrapText: ref === 'A1' } })}
    onDraft={vi.fn()} onColumnWidth={vi.fn()} onPaste={vi.fn()} onNotice={vi.fn()} onSelection={vi.fn()}
    onFocus={vi.fn()} onComposition={vi.fn()} onCommit={vi.fn()} onFill={vi.fn()} onCancelCut={vi.fn()} onCopy={vi.fn()} />)
  expect(getByLabelText('Data!A1')).toHaveValue('原数\n口径')
  expect(getByLabelText('Data!B1').tagName).toBe('INPUT')
})
