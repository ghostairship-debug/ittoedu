// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { discardPropertiesDrafts, flushPropertiesDrafts, hasPropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'

const owner = 'spring-trip'
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
afterEach(() => {
  cleanup(); discardPropertiesDrafts(owner); vi.restoreAllMocks(); vi.unstubAllGlobals()
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

it.each(['enter', 'continue', 'finish', 'document', 'hidden'])('hands early input to the selected visible cell on %s', async action => {
  const user = userEvent.setup()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  const sheet = '记录', cell = 'B3'
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'glx:signup', fileVersion: 'v1', bindingVersion: 1 },
    bytes: new Uint8Array(), history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [{ name: sheet, part: 'xl/worksheets/sheet1.xml', sheetId: '1',
      ...(action === 'hidden' && { hiddenColumns: [{ min: 2, max: 2 }] }),
      cells: [{ cell: 'A1', value: '原文' }, { cell, value: 9 }] }] },
  }
  const bindingKey = JSON.stringify([owner, 'epoch', 'workbook', 'table', 'signup'])
  const onEdit = vi.fn(async () => snapshot)
  const ui = render(<textarea aria-label="正文编辑"/>)
  const body = screen.getByLabelText('正文编辑')
  if (action === 'document') body.focus()
  ui.rerender(<><textarea aria-label="正文编辑"/><XlsxFileEditor snapshot={snapshot} name="报名.xlsx" onEdit={onEdit}
    onUndo={vi.fn()} onRedo={vi.fn()} embedded={{ bindingKey, sheet, cell,
      openingInput: { text: '8', submit: action === 'enter' || action === 'hidden' } }} /></>)
  if (action === 'hidden') {
    expect(onEdit).not.toHaveBeenCalled()
    expect(hasPropertiesDrafts(owner)).toBe(false)
    return
  }
  if (action === 'document') expect(body).toHaveFocus()
  if (action === 'continue') {
    const input = screen.getByLabelText('记录!B3')
    expect(input).toHaveFocus()
    await user.keyboard('2')
    expect(input).toHaveValue('82')
  }
  if (action !== 'enter') {
    expect(onEdit).not.toHaveBeenCalled()
    await act(async () => { expect(await flushPropertiesDrafts(owner)).toBe(true) })
  }
  await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
  expect(onEdit).toHaveBeenCalledWith(snapshot.binding, { format: 'xlsx', edits: [{
    sheet, cell, value: action === 'continue' ? 82 : 8,
  }] })
})

it('drains the focused embedded cell once for GLX save and AI, retaining an unfinished composition', async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} })
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'glx:signup', fileVersion: 'v1', bindingVersion: 1 },
    bytes: new Uint8Array(), history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [
      { name: '其他', part: 'xl/worksheets/sheet1.xml', sheetId: '1', cells: [] },
      { name: '原表', part: 'xl/worksheets/sheet2.xml', sheetId: '2', cells: [{ cell: 'F1', value: 0.7 }] },
    ] },
  }
  let acknowledge!: (result: OfficeDocumentSnapshot) => void
  const onEdit = vi.fn(() => new Promise<OfficeDocumentSnapshot>(resolve => { acknowledge = resolve }))
  render(<XlsxFileEditor snapshot={snapshot} name="报名.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()}
    embedded={{ bindingKey: JSON.stringify([owner, 'epoch', 'workbook', 'table', 'signup']), sheet: '原表', cell: 'F1' }} />)
  const input = screen.getByLabelText('单元格内容或公式')
  expect(input).toHaveValue('0.7')
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: '0.65' } })
  expect(hasPropertiesDrafts(owner)).toBe(true)
  await act(async () => { expect(await flushPropertiesDrafts(owner)).toBe(false) })
  expect(onEdit).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input)
  await act(async () => {
    const save = flushPropertiesDrafts(owner), read = flushPropertiesDrafts(owner)
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledWith(snapshot.binding, { format: 'xlsx', edits: [{ sheet: '原表', cell: 'F1', value: 0.65 }] })
    acknowledge(snapshot)
    expect(await Promise.all([save, read])).toEqual([true, true])
  })
  expect(hasPropertiesDrafts(owner)).toBe(false)
})
