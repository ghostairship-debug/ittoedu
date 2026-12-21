// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { discardPropertiesDrafts, flushPropertiesDrafts, hasPropertiesDrafts, preservePropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'

const owner = 'registration', bindingKey = JSON.stringify([owner, 'epoch', 'workbook', 'table', 'signup'])
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
beforeEach(() => { Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} }) })
afterEach(() => {
  cleanup()
  discardPropertiesDrafts(owner)
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

function workbook() {
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'glx:signup', fileVersion: 'v1', bindingVersion: 1 },
    bytes: new Uint8Array(), history: { entries: [], undoDepth: 0, redoDepth: 0 },
    inspection: { format: 'xlsx', sheets: [
      { name: '原表', part: 'xl/worksheets/sheet1.xml', sheetId: '1', cells: [{ cell: 'B3', value: '原值' }] },
    ] },
  }
  const onEdit = vi.fn(async () => snapshot)
  const editor = (fileVersion = 'v1') => <XlsxFileEditor snapshot={{ ...snapshot, binding: { ...snapshot.binding, fileVersion } }}
    name="报名.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} embedded={{ bindingKey, sheet: '原表', cell: 'B3' }} />
  const input = () => screen.getByLabelText('单元格内容或公式')
  return { snapshot, onEdit, editor, input }
}

it('preserves unblurred workbook input across remount and submits it once to the original sheet and cell', async () => {
  const { snapshot, onEdit, editor, input } = workbook()
  const view = render(editor())
  fireEvent.change(input(), { target: { value: '临时输入' } })
  view.unmount()
  expect(hasPropertiesDrafts(owner)).toBe(true)
  expect(onEdit).not.toHaveBeenCalled()
  render(editor())
  expect(input()).toHaveValue('临时输入')
  fireEvent.change(input(), { target: { value: '确认输入' } })
  await act(async () => { expect(await flushPropertiesDrafts(owner)).toBe(true) })
  expect(onEdit).toHaveBeenCalledExactlyOnceWith(snapshot.binding, { format: 'xlsx', edits: [{ sheet: '原表', cell: 'B3', value: '确认输入' }] })
  expect(hasPropertiesDrafts(owner)).toBe(false)
})

it('keeps the prior raw input separate when the embedded workbook changed before remount', () => {
  const { onEdit, editor, input } = workbook()
  const view = render(editor())
  fireEvent.change(input(), { target: { value: '待确认' } })
  view.unmount()
  render(editor('v2'))
  expect(input()).toHaveValue('原值')
  expect(screen.getByText(/内嵌工作簿已变化/)).toBeVisible()
  expect(preservePropertiesDrafts(owner)).toMatchObject([{ bindingKey, baseline: 'v1', raw: expect.stringContaining('待确认') }])
  expect(onEdit).not.toHaveBeenCalled()
})
