import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
const scroll = vi.fn()
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); scroll.mockClear() })
afterAll(() => {
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})

const snapshot: OfficeDocumentSnapshot = {
  binding: { path: 'C:/项目/进度.xlsx', fileVersion: 'v1', bindingVersion: 1 },
  inspection: { format: 'xlsx', sheets: [
    { name: '概览', cells: [{ cell: 'A1', value: '初稿' }] },
    { name: '报名', hiddenRows: [4], cells: [
      { cell: 'B2', value: 0.7, display: '70%' }, { cell: 'C3', value: 0 }, { cell: 'C4', value: '隐藏' },
    ] },
  ] },
  bytes: new Uint8Array([4, 5, 6]), history: { undoDepth: 0, redoDepth: 0, entries: [] },
}
const request = (cell = 'B2', version = 'v1') => ({ sheet: '报名', cell, version, handled: vi.fn() })
function editor() {
  const props = { name: '进度.xlsx', onEdit: vi.fn(), onSave: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const view = (revealCell?: ReturnType<typeof request>, active = true, source = snapshot) =>
    <StrictMode><XlsxFileEditor {...props} snapshot={source} active={active} revealCell={revealCell} /></StrictMode>
  return { ...props, view }
}

it('reveals and scrolls to the exact visible source only after activation, including repeated visits to an open tab', () => {
  const { view, onEdit, onSave } = editor(), first = request()
  const { rerender } = render(view(first, false))
  expect(first.handled).not.toHaveBeenCalled()
  expect(screen.getByLabelText('转到单元格')).toHaveValue('A1')
  rerender(view(first))
  expect(screen.getByLabelText('转到单元格')).toHaveValue('B2')
  expect(screen.getByLabelText('报名!B2')).toHaveValue('70%')
  expect(screen.getByLabelText('报名!B2').closest('.office-xlsx-cell')).toHaveClass('office-xlsx-cell--selected')
  expect(screen.getByLabelText('单元格内容或公式')).toHaveValue('0.7')
  rerender(view(first))
  expect(first.handled).toHaveBeenCalledTimes(1)
  scroll.mockClear()
  const repeat = request()
  rerender(view(repeat))
  expect(repeat.handled).toHaveBeenCalledTimes(1)
  expect(scroll.mock.contexts).toContain(screen.getByLabelText('报名!B2').closest('.office-xlsx-cell'))
  rerender(view(request('C3')))
  expect(screen.getByLabelText('转到单元格')).toHaveValue('C3')
  expect(screen.getByLabelText('单元格内容或公式')).toHaveValue('0')
  expect(onEdit).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()
})

it('restores the worksheet address and scroll offsets on tab return but prioritizes an explicit reveal', async () => {
  const { view, onEdit, onSave } = editor()
  const { rerender } = render(view(request()))
  const choose = async (name: string) => {
    const tab = screen.getByRole('button', { name, exact: true })
    fireEvent.click(tab)
    await waitFor(() => expect(tab).toHaveAttribute('aria-pressed', 'true'))
  }
  const viewport = () => screen.getByRole('grid')
  expect(screen.getByLabelText('转到单元格')).toHaveValue('B2')
  viewport().scrollLeft = 121
  viewport().scrollTop = 275
  await choose('概览')
  expect(screen.getByLabelText('转到单元格')).toHaveValue('A1')
  await choose('报名')
  expect(screen.getByLabelText('转到单元格')).toHaveValue('B2')
  expect(screen.getByLabelText('单元格内容或公式')).toHaveValue('0.7')
  expect([viewport().scrollLeft, viewport().scrollTop]).toEqual([121, 275])
  await choose('概览')
  rerender(view(request('C3')))
  expect(screen.getByLabelText('转到单元格')).toHaveValue('C3')
  expect(screen.getByLabelText('单元格内容或公式')).toHaveValue('0')
  expect(onEdit).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()
})

it('compares saved bytes for an Office draft token and leaves changed drafts alone', async () => {
  const { view } = editor()
  const draft = { ...snapshot, binding: { ...snapshot.binding, fileVersion: 'office-draft:session:revision' } }
  const first = request('B2', resourceContentSha256(snapshot.bytes))
  const { rerender } = render(view(first, true, draft))
  await waitFor(() => expect(first.handled).toHaveBeenCalledTimes(1))
  expect(screen.getByLabelText('转到单元格')).toHaveValue('B2')
  const stale = request('C3', first.version)
  rerender(view(stale, true, { ...draft, bytes: new Uint8Array([7]) }))
  await waitFor(() => expect(stale.handled).toHaveBeenCalledTimes(1))
  expect(screen.getByRole('alert')).toHaveTextContent('版本已变化')
  const dirty = request('C3', first.version)
  rerender(view(dirty, true, { ...draft, draftDirty: true }))
  expect(dirty.handled).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert')).toHaveTextContent('未保存')
  expect(screen.getByLabelText('转到单元格')).toHaveValue('B2')
})

it('preserves selection for missing or hidden cells and protects uncommitted formula input', () => {
  const { view, onEdit, onSave } = editor()
  const { rerender } = render(view())
  for (const target of [request('C4'), request('C5'), { ...request(), sheet: '已删除' }]) {
    rerender(view(target))
    expect(screen.getByRole('alert')).toHaveTextContent('无法定位')
    expect(target.handled).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('转到单元格')).toHaveValue('A1')
  }
  const formula = screen.getByLabelText('单元格内容或公式')
  formula.focus()
  fireEvent.change(formula, { target: { value: '=1+' } })
  const target = request()
  rerender(view(target))
  expect(target.handled).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alert')).toHaveTextContent('未保存')
  expect(formula).toHaveFocus()
  expect(formula).toHaveValue('=1+')
  expect(onEdit).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()
})
