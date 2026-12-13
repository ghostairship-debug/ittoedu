import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import type { OfficeLeafEditorProps } from '../../src/renderer/documentFiles/office/officeLeafEditorProps'
import { createXlsxClipboard, XLSX_CLIPBOARD_MIME } from '../../src/renderer/documentFiles/office/xlsxClipboardModel'
import { parseTsv } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
afterEach(cleanup)
afterAll(() => {
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const binding = { path: 'C:/paste.xlsx', fileVersion: 'v1', bindingVersion: 1 }
function editor(inspection: OfficeDocumentSnapshot['inspection'], bytes: Uint8Array = new Uint8Array()) {
  const ref = createRef<OfficeEditorHandle>()
  const snapshot = { inspection, binding, bytes, history: { undoDepth: 0, redoDepth: 0, entries: [] } }
  const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot)
  const { container } = render(<XlsxFileEditor ref={ref} snapshot={snapshot} name="paste.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  return {
    onEdit, container,
    paste: (text: string, data = '') => fireEvent.paste(container.querySelector('[role="grid"]')!, {
      clipboardData: { types: ['text/plain'], getData: (type: string) => type === 'text/plain' ? text : type === XLSX_CLIPBOARD_MIME ? data : '' },
    }),
    flush: () => act(async () => { await ref.current!.flush() }),
  }
}

it('isolates stray quotes to one field so a multiline cell does not overwrite a formula below it', async () => {
  const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [['原值'], [{ formula: '1+1' }]] },
  ] })
  const view = editor(inspectOfficeContent(original.bytes, 'xlsx'), original.bytes)
  view.paste('"第一行\r\n第二行"\t"备注"补充\t"项目\t""甲"""\r\n')
  await view.flush()
  const edit = view.onEdit.mock.calls[0][1]
  if (edit.format !== 'xlsx') throw new Error('Expected XLSX edit')
  const result = await applyOfficeContent(original.bytes, { ...edit, operation: 'edit' })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[0].cells).toMatchObject([
    { cell: 'A1', value: '第一行\n第二行' }, { cell: 'B1', value: '"备注"补充' },
    { cell: 'C1', value: '项目\t"甲"' }, { cell: 'A2', formula: '1+1', value: 2 },
  ])
  expect(parseTsv('"未闭合\t"后续\n字段"\t\r\n')).toEqual([['"未闭合', '后续\n字段', '']])
})

it.each(['rows', 'columns'])('keeps hidden %s intact on external paste without staging a partial change', async axis => {
  const hidden = axis === 'rows' ? { hiddenRows: [2] } : { hiddenColumns: [{ min: 2, max: 2 }] }
  const view = editor({ format: 'xlsx', sheets: [{ name: 'Data', cells: [{ cell: 'B2', formula: '1+1', value: 2 }], ...hidden }] })
  view.paste('a\tb\r\nc\td\r\n')
  expect(view.container.querySelector('[role="alert"]')).toHaveTextContent('隐藏行或列')
  await view.flush()
  expect(view.onEdit).not.toHaveBeenCalled()
})

it('points to clear filter only on overlapping hidden rows and accepts a visible single cell', async () => {
  const view = editor({ format: 'xlsx', sheets: [{ name: 'Data', hiddenRows: [2], cells: [{ cell: 'A1', value: '原值' }],
    autoFilter: { range: 'A1:C4', columns: [{ column: 1, values: ['当前'] }] } }] })
  view.paste('新值\n另一行')
  expect(view.container.querySelector('[role="alert"]')).toHaveTextContent('请先清除筛选')
  expect(view.onEdit).not.toHaveBeenCalled()
  view.paste('新值')
  await view.flush()
  expect(view.onEdit).toHaveBeenCalledOnce()
})

it('does not submit an internal copy covering a hidden row', async () => {
  const view = editor({ format: 'xlsx', sheets: [{ name: 'Data', hiddenRows: [2], cells: [
    { cell: 'A2', formula: '1+1', value: 2 }, { cell: 'E4', value: 11 }, { cell: 'E5', value: 12 },
  ] }] })
  const copied = createXlsxClipboard({ binding, sheet: 'Data', anchor: 'E4', cells: [[{ value: 11, display: '11' }], [{ value: 12, display: '12' }]] })
  await act(async () => { view.paste(copied.text, copied.data) })
  expect(view.onEdit).not.toHaveBeenCalled()
  expect(view.container.querySelector('[role="alert"]')).toHaveTextContent('隐藏行或列')
})

it('keeps ordinary copy available but prevents a cut from clearing a hidden source row', async () => {
  const view = editor({ format: 'xlsx', sheets: [{ name: 'Data', hiddenRows: [2], cells: [
    { cell: 'A1', value: 3 }, { cell: 'A2', value: 4 }, { cell: 'A3', value: 5 },
  ] }] })
  const address = view.container.querySelector('[aria-label="转到单元格"]')!
  fireEvent.change(address, { target: { value: 'A1:A3' } })
  fireEvent.keyDown(address, { key: 'Enter' })
  await act(async () => { await new Promise(requestAnimationFrame) })
  const grid = view.container.querySelector('[role="grid"]')!
  const clipboardData = { setData: vi.fn() }
  fireEvent.copy(grid, { clipboardData })
  expect(clipboardData.setData).toHaveBeenCalledWith(XLSX_CLIPBOARD_MIME, expect.any(String))
  clipboardData.setData.mockClear()
  fireEvent.cut(grid, { clipboardData })
  expect(clipboardData.setData).not.toHaveBeenCalled()
  expect(view.container.querySelector('[role="alert"]')).toHaveTextContent('剪切范围包含隐藏行或列')
})
