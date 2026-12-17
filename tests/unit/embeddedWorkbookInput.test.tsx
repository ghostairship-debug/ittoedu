// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { discardPropertiesDrafts, flushPropertiesDrafts, hasPropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'

const owner = 'spring-trip'
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
afterEach(() => {
  cleanup(); discardPropertiesDrafts(owner)
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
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
