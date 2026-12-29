import { createRef, useState } from 'react'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import userEvent from '@testing-library/user-event'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import type { OfficeLeafEditorProps } from '../../src/renderer/documentFiles/office/officeLeafEditorProps'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XLSX_CLIPBOARD_MIME } from '../../src/renderer/documentFiles/office/xlsxClipboardModel'

const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
beforeEach(() => { vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900); vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => { if (previousScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previousScroll); else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView })
function snapshot(value = 5, version = 1): OfficeDocumentSnapshot {
  return { binding: { path: 'C:/rules.xlsx', fileVersion: `file-${version}`, bindingVersion: version }, bytes: new Uint8Array(), history: { undoDepth: version - 1, redoDepth: 0, entries: [] },
    inspection: { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet1.xml', cells: [{ cell: 'A1', value }, { cell: 'B1', value: value * 2, formula: 'A1*2' }],
      dataValidations: [{ id: 'rule', ranges: ['A1:A3'], supported: true, enforce: true, message: '请输入 0 至 10 之间的数值', rule: { kind: 'number', minimum: 0, maximum: 10, allowBlank: true } }] }] } }
}
function Harness({ onEdit, initial }: { onEdit: OfficeLeafEditorProps['onEdit']; initial?: OfficeDocumentSnapshot }) {
  const [current, setCurrent] = useState(initial ?? snapshot())
  return <XlsxFileEditor snapshot={current} name="rules.xlsx" onEdit={async (...args) => { const result = await onEdit(...args); setCurrent(result); return result }} onUndo={vi.fn()} onRedo={vi.fn()} />
}
function field(ref = 'A1') { return screen.getByRole('textbox', { name: new RegExp(`^Data!${ref}$`) }) as HTMLInputElement }
function input(value: string) { const target = field(); fireEvent.mouseDown(target); target.focus(); fireEvent.change(target, { target: { value } }); return target }
function clipboard() { const values = new Map<string, string>(); return { getData: (type: string) => values.get(type) ?? '', setData: (type: string, value: string) => { values.set(type, value) }, types: [] } }
async function select(ref: string) { const address = screen.getByRole('textbox', { name: '转到单元格' }); fireEvent.change(address, { target: { value: ref } }); fireEvent.keyDown(address, { key: 'Enter' }); await waitFor(() => expect(screen.getByText(/Shift \+ 单击/).parentElement).toHaveTextContent(ref)) }

describe('Excel grid validation and commit navigation', () => {
  it('keeps text undo and redo local to auxiliary inputs while the grid owns workbook history', async () => {
    const onUndo = vi.fn(), onRedo = vi.fn(), onEdit = vi.fn()
    render(<XlsxFileEditor snapshot={snapshot(5, 2)} name="rules.xlsx" onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />)
    const nativeHistory = (target: HTMLElement) => {
      target.focus()
      expect(fireEvent.keyDown(target, { key: 'z', ctrlKey: true })).toBe(true)
      expect(fireEvent.keyDown(target, { key: 'y', ctrlKey: true })).toBe(true)
      expect(fireEvent.keyDown(target, { key: 'Z', metaKey: true, shiftKey: true })).toBe(true)
    }
    nativeHistory(screen.getByLabelText('字号'))
    nativeHistory(screen.getByLabelText('转到单元格'))
    fireEvent.change(screen.getByLabelText('工作表操作'), { target: { value: 'rename' } })
    const name = screen.getByLabelText('工作表名称')
    fireEvent.change(name, { target: { value: '草稿' } })
    nativeHistory(name)
    expect(name).toHaveValue('草稿')
    await act(async () => { expect(fireEvent.keyDown(field(), { key: 'z', ctrlKey: true })).toBe(false) })
    expect(onUndo).toHaveBeenCalledOnce()
    expect(onRedo).not.toHaveBeenCalled()
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('holds commands through the disk write, explains blocked shortcuts and keeps accepting cell input', async () => {
    const ref = createRef<OfficeEditorHandle>(), onEdit = vi.fn(async () => snapshot(7, 2))
    let finish!: (ok: boolean) => void
    const disk = new Promise<boolean>(resolve => { finish = resolve })
    render(<XlsxFileEditor ref={ref} snapshot={snapshot()} name="rules.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    input('7')
    const publish = vi.fn(() => disk)
    let saving!: Promise<boolean>
    await act(async () => { saving = ref.current!.flushForSave!(publish) })
    expect(publish).toHaveBeenCalledOnce()
    const bold = screen.getByRole('button', { name: '加粗' })
    expect(bold).toBeDisabled()
    expect(screen.getByRole('button', { name: '清空内容' })).toBeDisabled()
    expect(screen.getByLabelText('工作表操作')).toBeDisabled()
    expect(field()).toBeEnabled()
    fireEvent.change(field(), { target: { value: '78' } })
    fireEvent.keyDown(field(), { key: 'b', ctrlKey: true })
    expect(screen.getByRole('alert')).toHaveTextContent('工作簿正在提交修改或保存')
    expect(onEdit).toHaveBeenCalledOnce()
    await act(async () => { finish(true); expect(await saving).toBe(true) })
    expect(field()).toHaveValue('78')
    expect(bold).toBeEnabled()
    expect(screen.getByLabelText('工作表操作')).toBeEnabled()
  })

  it('finishes the disk write before an Enter confirming the next value', async () => {
    const user = userEvent.setup(), ref = createRef<OfficeEditorHandle>()
    const order: string[] = []
    let finish!: () => void, release!: () => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => {
      order.push('edit')
      if (order.length === 1) await new Promise<void>(done => { finish = done })
      return snapshot(7, order.length + 1)
    })
    render(<XlsxFileEditor ref={ref} snapshot={snapshot()} name="rules.xlsx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    input('7')
    act(() => { void ref.current!.flushForSave!(async () => {
      order.push('save')
      await new Promise<void>(done => { release = done })
      return true
    }) })
    await user.keyboard('5{Enter}')
    await act(async () => finish())
    expect(order).toEqual(['edit', 'save'])
    await act(async () => release())
    expect(order).toEqual(['edit', 'save', 'edit'])
    expect(onEdit.mock.calls[1][1]).toEqual({ format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A1', value: 75 }] })
  })

  it('saves the confirmed prefix and retains a suffix typed before earlier cells finish', async () => {
    const user = userEvent.setup(), ref = createRef<OfficeEditorHandle>()
    let accept!: (result: OfficeDocumentSnapshot) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise(done => { accept = done }))
    const dirty = vi.fn()
    render(<XlsxFileEditor ref={ref} snapshot={snapshot()} name="rules.xlsx" onEdit={onEdit} onDirtyChange={dirty} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const start = input('7')
    fireEvent.keyDown(start, { key: 'Enter' })
    await user.keyboard('8')
    let saving!: Promise<boolean>
    const publish = vi.fn(async () => true)
    act(() => { saving = ref.current!.flushForSave!(publish) })
    await user.keyboard('9')
    expect(field('A2')).toHaveValue('89')
    await act(async () => { accept(snapshot(7, 2)) })
    expect(onEdit.mock.calls[1]).toEqual([snapshot(7, 2).binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A2', value: 8 }] }])
    const accepted = snapshot(7, 3)
    if (accepted.inspection.format !== 'xlsx') throw new Error('Expected workbook')
    accepted.inspection.sheets[0].cells.push({ cell: 'A2', value: 8 })
    await act(async () => { accept(accepted); expect(await saving).toBe(true) })
    expect(publish).toHaveBeenCalledTimes(1)
    expect(field('A2')).toHaveValue('89')
    expect(field('A2')).toHaveFocus()
    expect(dirty).toHaveBeenLastCalledWith(true)
    act(() => { void ref.current!.flush() })
    expect(onEdit.mock.calls[2]).toEqual([accepted.binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A2', value: 89 }] }])
    await act(async () => { accept(snapshot(7, 4)) })
    expect(dirty).toHaveBeenLastCalledWith(false)
  })

  it('keeps typing into the next cell and sends only confirmed edits against the returned binding', async () => {
    const user = userEvent.setup()
    let accept!: (next: OfficeDocumentSnapshot) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise(done => { accept = done }))
    render(<Harness onEdit={onEdit} />)
    const start = input('7')
    fireEvent.keyDown(start, { key: 'Enter' })
    await user.keyboard('8{Enter}')
    expect(field('A2')).toHaveValue('8')
    fireEvent.compositionStart(field('A3'))
    expect(onEdit).toHaveBeenCalledTimes(1)
    await act(async () => { accept(snapshot(7, 2)) })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2))
    expect(onEdit.mock.calls[1]).toEqual([snapshot(7, 2).binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A2', value: 8 }] }])
    fireEvent.compositionEnd(field('A3'))
    await user.keyboard('9')
    await act(async () => { accept(snapshot(7, 3)) })
    expect(field('A3')).toHaveValue('9')
    expect(field('A3')).toHaveFocus()
    expect(onEdit).toHaveBeenCalledTimes(2)
  })

  it('retains both cells when the first edit fails without resubmitting or stealing focus', async () => {
    const user = userEvent.setup()
    let reject!: (error: Error) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise((_, fail) => { reject = fail }))
    render(<><Harness onEdit={onEdit} /><button>另一个标签</button></>)
    const start = input('15')
    fireEvent.keyDown(start, { key: 'Enter' })
    await user.keyboard('8{Enter}')
    const other = screen.getByRole('button', { name: '另一个标签' })
    act(() => other.focus())
    await act(async () => { reject(new Error('A1 超出范围')) })
    expect(screen.getByRole('alert')).toHaveTextContent('A1 超出范围')
    expect(field()).toHaveValue('15')
    expect(field('A2')).toHaveValue('8')
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(other).toHaveFocus()
    // Clicking the earlier rejected value must allow correction without
    // resubmitting that same error or cancelling the second cell.
    await user.click(field())
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(field()).toHaveFocus()
    await user.keyboard('{Control>}a{/Control}6{Enter}')
    expect(onEdit.mock.calls[1][1]).toEqual({ format: 'xlsx', edits: [
      { sheet: 'Data', cell: 'A1', value: 6 }, { sheet: 'Data', cell: 'A2', value: 8 },
    ] })
  })

  it('keeps the original basis when a concurrent edit changed the next unconfirmed cell', async () => {
    const user = userEvent.setup()
    let accept!: (result: OfficeDocumentSnapshot) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise(done => { accept = done }))
    render(<Harness onEdit={onEdit} />)
    const start = input('7')
    fireEvent.keyDown(start, { key: 'Enter' })
    await user.keyboard('8{Enter}')
    const merged = snapshot(7, 2)
    if (merged.inspection.format !== 'xlsx') throw new Error('Expected workbook')
    merged.inspection.sheets[0].cells.push({ cell: 'A2', value: 6 })
    await act(async () => { accept(merged) })
    expect(onEdit.mock.calls[1]).toEqual([snapshot().binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A2', value: 8 }] }])
  })

  it('waits for the owner before Enter navigation, ignores duplicate Enter and displays the acknowledged dependent value', async () => {
    let resolve!: (value: OfficeDocumentSnapshot) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise(done => { resolve = done }))
    render(<Harness onEdit={onEdit} />)
    const target = input('7'); fireEvent.keyDown(target, { key: 'Enter' }); fireEvent.keyDown(target, { key: 'Enter' })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0][1]).toEqual({ format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A1', value: 7 }] })
    expect(screen.getByText(/Shift \+ 单击/).parentElement).toHaveTextContent('A1')
    await act(async () => { resolve(snapshot(7, 2)); await Promise.resolve() })
    await waitFor(() => expect(screen.getByText(/Shift \+ 单击/).parentElement).toHaveTextContent('A2'))
    expect(field('B1')).toHaveValue('14')
  })

  it('keeps invalid text and focus on rejection and clears the old error when corrected back to the source', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => { throw new Error('Data!A1：请输入 0 至 10 之间的数值。当前修改未应用。') })
    render(<Harness onEdit={onEdit} />)
    const target = input('150'); expect(target).toHaveAttribute('aria-invalid', 'true'); fireEvent.keyDown(target, { key: 'Tab' })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('0 至 10'))
    await waitFor(() => expect(field()).toHaveFocus()); expect(field()).toHaveValue('150')
    fireEvent.change(field(), { target: { value: '5' } }); fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(onEdit).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText(/Shift \+ 单击/).parentElement).toHaveTextContent('A2'))
  })

  it('does not commit IME confirmation and submits one transaction before Tab navigation', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(8, 2))
    render(<Harness onEdit={onEdit} />)
    const target = input('8'); fireEvent.compositionStart(target); fireEvent.keyDown(target, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(onEdit).not.toHaveBeenCalled(); fireEvent.compositionEnd(target)
    fireEvent.keyDown(target, { key: 'Tab' })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText(/Shift \+ 单击/).parentElement).toHaveTextContent('B1'))
  })
})

describe('Excel internal clipboard bridge', () => {
  it('copies formula identity and sends one native range transfer instead of pasting its displayed cached value', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(5, 2))
    render(<Harness onEdit={onEdit} />)
    await select('B1'); const data = clipboard(); fireEvent.copy(screen.getByRole('grid'), { clipboardData: data })
    expect(JSON.parse(data.getData(XLSX_CLIPBOARD_MIME)).cells[0][0]).toEqual({ value: { formula: 'A1*2' }, display: '10' })
    await select('C2'); fireEvent.paste(screen.getByRole('grid'), { clipboardData: data })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([snapshot().binding, { format: 'xlsx', edits: [{ type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'B1', targetSheet: 'Data', targetCell: 'C2', sourceVersion: 'file-1' }] }])
    await waitFor(() => expect(screen.getByText(/已粘贴到/)).toBeInTheDocument())
    fireEvent.paste(screen.getByRole('grid'), { clipboardData: data }); await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('复制后已变化'))
    expect(onEdit).toHaveBeenCalledTimes(1)
  })

  it('does not silently capture an uncommitted display under an older source binding', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>()
    render(<Harness onEdit={onEdit} />); input('9')
    const data = clipboard(); fireEvent.copy(screen.getByRole('grid'), { clipboardData: data })
    expect(data.getData(XLSX_CLIPBOARD_MIME)).toBe(''); expect(data.getData('text/plain')).toBe('')
    expect(screen.getByRole('alert')).toHaveTextContent('先按 Enter'); expect(onEdit).not.toHaveBeenCalled()
  })

  it('keeps a cut pending after rejection and consumes it only after the shared owner accepts the move', async () => {
    const initial = snapshot(); initial.inspection = { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet1.xml', cells: [{ cell: 'A1', value: 5 }] }] }
    const moved = snapshot(5, 2); moved.inspection = { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet1.xml', cells: [{ cell: 'C1', value: 5 }] }] }
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>().mockRejectedValueOnce(new Error('本次未移动，请重试。')).mockResolvedValueOnce(moved)
    render(<Harness initial={initial} onEdit={onEdit} />)
    const data = clipboard(); fireEvent.cut(screen.getByRole('grid'), { clipboardData: data })
    expect(onEdit).not.toHaveBeenCalled(); expect(field()).toHaveValue('5'); expect(document.querySelectorAll('.office-xlsx-cell--cut')).toHaveLength(1)
    await select('C1'); fireEvent.paste(screen.getByRole('grid'), { clipboardData: data })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('未移动')); expect(field()).toHaveValue('5'); expect(document.querySelectorAll('.office-xlsx-cell--cut')).toHaveLength(1)
    fireEvent.paste(screen.getByRole('grid'), { clipboardData: data }); await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.querySelectorAll('.office-xlsx-cell--cut')).toHaveLength(0)); expect(field()).toHaveValue(''); expect(field('C1')).toHaveValue('5')
  })

  it('uses the plain text path only when Ctrl+Shift+V is explicitly selected', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(5, 2)); render(<Harness onEdit={onEdit} />)
    const data = clipboard(); await select('B1'); fireEvent.copy(screen.getByRole('grid'), { clipboardData: data }); await select('C2')
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'v', ctrlKey: true, shiftKey: true }); fireEvent.paste(screen.getByRole('grid'), { clipboardData: data })
    expect(onEdit).not.toHaveBeenCalled(); expect(field('C2')).toHaveValue('10')
    fireEvent.keyDown(field('C2'), { key: 'Enter' }); await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0][1]).toEqual({ format: 'xlsx', edits: [{ sheet: 'Data', cell: 'C2', value: 10 }] })
  })
})
