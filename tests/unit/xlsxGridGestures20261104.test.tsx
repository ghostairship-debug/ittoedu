import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XlsxCellGrid, type XlsxCellGridHandle } from '../../src/renderer/documentFiles/office/XlsxCellGrid'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { cellName, fillRange, position, rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { OfficeLeafEditorProps } from '../../src/renderer/documentFiles/office/officeLeafEditorProps'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { OfficeCellValue } from '../../src/shared/workbench/officeFiles'

const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'), oldHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
function cell(ref: string) { return screen.getByRole('textbox', { name: new RegExp(`^Data!${ref}$`) }) as HTMLInputElement }
function status() { return document.querySelector('.office-xlsx-selection-status')! }
function coordinates(ref: string) { const point = position(ref)!; return { clientX: 56 + (point.column - 1) * 100 + 50, clientY: 30 + (point.row - 1) * 30 + 15 } }
function down(ref: string) { fireEvent.mouseDown(cell(ref), { ...coordinates(ref), button: 0, buttons: 1 }) }
function move(ref: string) { fireEvent.mouseMove(document, { ...coordinates(ref), buttons: 1 }) }
function up(ref: string) { fireEvent.mouseUp(document, { ...coordinates(ref), button: 0, buttons: 0 }) }
function clickSequence(ref: string, detail = 1) {
  down(ref); up(ref); fireEvent.click(cell(ref), { ...coordinates(ref), button: 0, detail })
}
function doubleClickSequence(ref: string) {
  clickSequence(ref); clickSequence(ref, 2)
  fireEvent.doubleClick(cell(ref), { ...coordinates(ref), button: 0, detail: 2 })
}
async function nextFrame() { await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) }) }
function handle() { return screen.getByRole('button', { name: '拖拽填充内容与公式' }) }
function startFill(ref: string) { fireEvent.mouseDown(handle(), { ...coordinates(ref), button: 0, buttons: 1 }) }
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900); vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const input = this instanceof HTMLInputElement ? this : this.querySelector<HTMLInputElement>('[data-cell]')
    if (this.classList.contains('office-xlsx-grid')) return new DOMRect(0, 0, 900, 350)
    if (input?.dataset.cell) { const point = position(input.dataset.cell)!; return new DOMRect(56 + (point.column - 1) * 100, 30 + (point.row - 1) * 30, 100, 30) }
    return new DOMRect(0, 0, 0, 0)
  })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
    const ref = cellName({ row: Math.floor((y - 30) / 30) + 1, column: Math.floor((x - 56) / 100) + 1 })
    return document.querySelector(`[data-cell="${ref}"]`)
  } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => {
  if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', oldScroll); else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  if (oldHit) Object.defineProperty(document, 'elementFromPoint', oldHit); else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint
})
function gridProps() {
  return { sheetName: 'Data', rowCount: 20, columnCount: 10, busy: false, selectedCell: 'A1', gestureVersion: 'binding-1',
    cell: () => ({ display: '', editor: '', formula: false }), columnWidth: () => 100,
    onFocus: vi.fn(), onSelection: vi.fn(), onDraft: vi.fn(), onColumnWidth: vi.fn(), onPaste: vi.fn(), onCopy: vi.fn(), onCancelCut: vi.fn(), onComposition: vi.fn(),
    onCommit: vi.fn(async () => true), onFill: vi.fn(async () => true), onNotice: vi.fn() }
}
function snapshot(version = 1): OfficeDocumentSnapshot {
  return { binding: { path: 'C:/gestures.xlsx', fileVersion: `file-${version}`, bindingVersion: version }, bytes: new Uint8Array(), history: { undoDepth: version - 1, redoDepth: 0, entries: [] },
    inspection: { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet1.xml', cells: [
      { cell: 'A1', value: 5 }, { cell: 'B1', value: 10, formula: 'A1*2' }, { cell: 'A2', value: 7 }, { cell: 'B2', value: 14, formula: 'A2*2' },
    ] }] } }
}
function Harness({ onEdit, initial = snapshot() }: { onEdit: OfficeLeafEditorProps['onEdit']; initial?: OfficeDocumentSnapshot }) {
  const [current, setCurrent] = useState(initial)
  return <XlsxFileEditor snapshot={current} name="gestures.xlsx" onEdit={async (...args) => { const result = await onEdit(...args); setCurrent(result); return result }} onUndo={vi.fn()} onRedo={vi.fn()} />
}

describe('Excel mouse selection and fill gestures', () => {
  it('replaces a selected cell on first composition, and restores it when Chromium cancels the replacement', async () => {
    const initial = snapshot(), onEdit = vi.fn(async () => snapshot(2))
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected a spreadsheet')
    initial.inspection.sheets[0].cells.push({ cell: 'G2', value: '北区' })
    render(<Harness initial={initial} onEdit={onEdit} />)
    await nextFrame()
    clickSequence('G2')
    const field = cell('G2'), bar = screen.getByLabelText('单元格内容或公式')
    field.setSelectionRange(2, 2)
    fireEvent.keyDown(field, { key: 'Process', keyCode: 229 })
    fireEvent.compositionStart(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 2])
    fireEvent.input(field, { target: { value: 'shi' }, isComposing: true })
    // Cancelling a candidate deletes the composing text before compositionend.
    fireEvent.input(field, { target: { value: '' }, isComposing: true })
    fireEvent.compositionEnd(field, { data: '' })
    expect(field).toHaveValue('北区')
    expect(bar).toHaveValue('北区')
    expect(onEdit).not.toHaveBeenCalled()
    fireEvent.compositionStart(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 2])
    fireEvent.input(field, { target: { value: '湿地' }, isComposing: true })
    fireEvent.compositionEnd(field, { data: '湿地' })
    expect(bar).toHaveValue('湿地')
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(onEdit).toHaveBeenCalledWith(initial.binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'G2', value: '湿地' }] }))
  })

  it('keeps the in-cell caret and earlier typing when a later composition is cancelled in F2 editing', async () => {
    const initial = snapshot(), onEdit = vi.fn()
    render(<Harness initial={initial} onEdit={onEdit} />)
    await nextFrame()
    clickSequence('B1')
    const field = cell('B1')
    fireEvent.keyDown(field, { key: 'F2' })
    await nextFrame()
    field.setSelectionRange(2, 2)
    fireEvent.compositionStart(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([2, 2])
    fireEvent.input(field, { target: { value: '=A湿地1*2' }, isComposing: true })
    fireEvent.compositionEnd(field, { data: '湿地' })
    field.setSelectionRange(4, 4)
    fireEvent.compositionStart(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 4])
    fireEvent.input(field, { target: { value: '=A湿地s1*2' }, isComposing: true })
    fireEvent.input(field, { target: { value: '=A湿地1*2' }, isComposing: true })
    fireEvent.compositionEnd(field, { data: '' })
    expect(field).toHaveValue('=A湿地1*2')
    expect(screen.getByLabelText('单元格内容或公式')).toHaveValue('=A湿地1*2')
    expect(onEdit).not.toHaveBeenCalled()
  })

  it.each([[1, '12', 12], ['湖', '湖岸', '湖岸']] as const)('starts editing when the first character matches the selected value %s', async (value, text, expected) => {
    const user = userEvent.setup(), initial = snapshot(), onEdit = vi.fn(async () => snapshot(2))
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected a spreadsheet')
    initial.inspection.sheets[0].cells.push({ cell: 'G2', value })
    render(<Harness initial={initial} onEdit={onEdit} />)
    await nextFrame()
    clickSequence('G2')
    expect(cell('G2')).toHaveFocus()
    await user.keyboard(text)
    expect(cell('G2')).toHaveValue(text)
    expect(screen.getByLabelText('单元格内容或公式')).toHaveValue(text)
    await user.keyboard('{Enter}')
    expect(onEdit).toHaveBeenCalledWith(initial.binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'G2', value: expected }] })
  })

  it('keeps the caret after replacing a displayed formula result with itself and cancels the pasted draft', async () => {
    const user = userEvent.setup(), initial = snapshot(), onEdit = vi.fn()
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected a spreadsheet')
    initial.inspection.sheets[0].cells.push({ cell: 'G2', value: 1, formula: 'A1-4' })
    render(<Harness initial={initial} onEdit={onEdit} />)
    await nextFrame()
    clickSequence('G2')
    const bar = screen.getByLabelText('单元格内容或公式')
    expect(bar).toHaveValue('=A1-4')
    await user.keyboard('1')
    expect(bar).toHaveValue('1')
    await user.paste('2')
    expect(cell('G2')).toHaveValue('12')
    await user.keyboard('{Escape}')
    expect(bar).toHaveValue('=A1-4')
    expect(cell('G2')).toHaveFocus()
    expect(cell('G2')).toHaveValue('1')
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('replaces a selected percentage on first typing but preserves the subsequent decimal digits', async () => {
    const user = userEvent.setup(), initial = snapshot(), onEdit = vi.fn(async () => snapshot(2))
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected a spreadsheet')
    initial.inspection.sheets[0].cells.push({ cell: 'F1', value: 0.75, display: '75%' })
    render(<XlsxFileEditor name="报名.xlsx" snapshot={initial} onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()}
      embedded={{ bindingKey: 'signup', sheet: 'Data', cell: 'F1' }} />)
    await nextFrame()
    expect(cell('F1')).toHaveFocus()
    expect(cell('F1')).toHaveValue('75%')
    await user.keyboard('0.8{Enter}')
    expect(onEdit).toHaveBeenCalledWith(initial.binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'F1', value: 0.8 }] })
  })

  it('starts a blank workbook at A1 without stealing a live input or immediately saving', async () => {
    const initial = snapshot(), onEdit = vi.fn()
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected workbook')
    initial.inspection.sheets[0].cells = []
    const first = render(<Harness onEdit={onEdit} initial={initial} />)
    await nextFrame()
    expect(cell('A1')).toHaveFocus()
    expect(onEdit).not.toHaveBeenCalled()
    first.unmount()
    const other = render(<textarea aria-label="对话输入" />).getByLabelText('对话输入')
    other.focus()
    render(<Harness onEdit={onEdit} initial={initial} />)
    await nextFrame()
    expect(other).toHaveFocus()
  })

  it('retains a formula draft focused before the embedded grid opens and continues editing in the cell', async () => {
    const user = userEvent.setup(), onEdit = vi.fn()
    render(<XlsxFileEditor name="报名.xlsx" snapshot={snapshot()} onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()}
      embedded={{ bindingKey: 'signup', sheet: 'Data', cell: 'B1' }} />)
    const bar = screen.getByLabelText('单元格内容或公式')
    bar.focus()
    fireEvent.change(bar, { target: { value: '=A1*3' } })
    await nextFrame()
    expect(bar).toHaveFocus()
    clickSequence('B1')
    cell('B1').setSelectionRange(5, 5)
    await user.keyboard('0')
    expect(bar).toHaveValue('=A1*30')
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('cancels only the current formula or F2 entry and preserves other pending values on commit', async () => {
    const user = userEvent.setup(), onEdit = vi.fn().mockResolvedValue(snapshot(2))
    render(<Harness onEdit={onEdit} />)
    const bar = screen.getByLabelText('单元格内容或公式')
    clickSequence('A1')
    bar.focus()
    fireEvent.change(bar, { target: { value: '42' } })
    clickSequence('B1')
    bar.focus()
    fireEvent.change(bar, { target: { value: '=A1*7' } })
    await user.keyboard('{Escape}')
    expect(bar).toHaveValue('=A1*2')
    expect(cell('B1')).toHaveFocus()
    await user.keyboard('{F2}'); await nextFrame()
    await user.keyboard('80{Escape}')
    expect(cell('B1')).toHaveValue('10')
    expect(bar).toHaveValue('=A1*2')
    clickSequence('A1')
    expect(bar).toHaveValue('42')
    bar.focus()
    fireEvent.change(bar, { target: { value: '99' } })
    await user.keyboard('{Escape}')
    expect(bar).toHaveValue('42')
    expect(onEdit).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(onEdit).toHaveBeenCalledWith(snapshot().binding, { format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A1', value: 42 }] })
  })

  it('keeps standalone formula history in the workbook after confirming an edit', async () => {
    const user = userEvent.setup(), onEdit = vi.fn().mockResolvedValue(snapshot(2)), onUndo = vi.fn(), onRedo = vi.fn()
    render(<XlsxFileEditor name="记录.xlsx" snapshot={snapshot()} onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />)
    clickSequence('B1')
    const bar = screen.getByLabelText('单元格内容或公式')
    bar.focus()
    fireEvent.change(bar, { target: { value: '=A1*3' } })
    await user.keyboard('{Enter}')
    expect(bar).toHaveFocus()
    await user.keyboard('{Control>}z{/Control}{Control>}y{/Control}')
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(onRedo).toHaveBeenCalledTimes(1)
  })

  it('keeps a partial F2 selection in a standalone formula instead of overwriting the whole cell', async () => {
    const user = userEvent.setup(), onEdit = vi.fn()
    render(<Harness onEdit={onEdit} />)
    clickSequence('B1')
    await user.keyboard('{F2}'); await nextFrame()
    expect(cell('B1')).toHaveValue('=A1*2')
    cell('B1').setSelectionRange(4, 5)
    await user.keyboard('30')
    expect(cell('B1')).toHaveValue('=A1*30')
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('ignores a screenshot paste without clearing the cell and still accepts explicit empty text', () => {
    const props = gridProps(); render(<XlsxCellGrid {...props} />)
    const paste = (types: string[]) => fireEvent.paste(screen.getByRole('grid'), { clipboardData: { types, getData: () => '' } })
    paste(['Files', 'image/png'])
    expect(props.onPaste).not.toHaveBeenCalled()
    expect(props.onNotice).toHaveBeenCalledWith(expect.stringContaining('文本'))
    paste(['text/plain'])
    expect(props.onPaste).toHaveBeenCalledWith('', 'A1', '')
  })

  it.each([['d', 'A3'], ['r', 'C1']] as const)('keeps hidden cells intact on Ctrl+%s', (key, end) => {
    const initial = snapshot(), onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>()
    if (initial.inspection.format !== 'xlsx') throw new Error('Expected a spreadsheet')
    const sheet = initial.inspection.sheets[0]
    if (key === 'd') sheet.hiddenRows = [2]
    else sheet.hiddenColumns = [{ min: 2, max: 2 }]
    render(<Harness initial={initial} onEdit={onEdit} />)
    down('A1'); move(end); up(end)
    expect(status()).toHaveTextContent('A1:' + end)
    fireEvent.keyDown(cell(end), { key, ctrlKey: true })
    expect(onEdit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('隐藏行或列')
  })

  it('previews a rectangular selection without writing and publishes the release endpoint once', () => {
    const props = gridProps(); render(<XlsxCellGrid {...props} />)
    down('A1'); move('C3')
    expect(status()).toHaveTextContent('A1:C3 · 选择预览'); expect(props.onSelection).toHaveBeenLastCalledWith(null); expect(props.onFill).not.toHaveBeenCalled(); expect(props.onCommit).not.toHaveBeenCalled()
    up('D3')
    expect(status()).toHaveTextContent('A1:D3'); expect(status()).not.toHaveTextContent('预览'); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:D3'])
  })

  it('waits for the owner after release, ignores a duplicate release and retains the original selection on rejection', async () => {
    const props = gridProps(), ref = createRef<XlsxCellGridHandle>(); let settle!: (value: boolean) => void
    props.onFill = vi.fn(() => new Promise<boolean>(resolve => { settle = resolve }))
    render(<XlsxCellGrid {...props} ref={ref} />); act(() => ref.current!.selectRange('A1:B2'))
    startFill('B2'); move('B4'); expect(props.onFill).not.toHaveBeenCalled(); expect(status()).toHaveTextContent('A1:B4 · 填充预览')
    up('B4'); up('B4'); expect(props.onFill).toHaveBeenCalledTimes(1)
    expect(props.onFill).toHaveBeenCalledWith(rangeBetween('A1', 'B2'), rangeBetween('A1', 'B4'), 'down')
    await act(async () => { settle(false); await Promise.resolve() }); expect(status()).toHaveTextContent('A1:B2'); expect(status()).not.toHaveTextContent('A1:B4')
  })

  it('cancels on Escape, leaving the visible grid, scrolling, blur and a changed workbook version', () => {
    const props = gridProps(), ref = createRef<XlsxCellGridHandle>(), mounted = render(<XlsxCellGrid {...props} ref={ref} />)
    act(() => ref.current!.selectRange('A1:B1'))
    startFill('B1'); move('B3'); fireEvent.keyDown(document, { key: 'Escape' }); up('B3'); expect(status()).toHaveTextContent('A1:B1')
    startFill('B1'); move('B3'); fireEvent.mouseMove(document, { clientX: 950, clientY: 150, buttons: 1 }); up('B3'); expect(props.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('超出当前可见网格'))
    startFill('B1'); move('B3'); fireEvent.scroll(screen.getByRole('grid')); up('B3')
    startFill('B1'); move('B3'); fireEvent.blur(window); up('B3')
    startFill('B1'); move('B3'); mounted.rerender(<XlsxCellGrid {...props} gestureVersion="binding-2" ref={ref} />); up('B3')
    expect(props.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('工作簿已变化')); expect(props.onFill).not.toHaveBeenCalled(); expect(props.onCommit).not.toHaveBeenCalled()
  })

  it('adds Ctrl multi-regions without writing and leaves text drag selection to the active input', () => {
    const props = gridProps(), ref = createRef<XlsxCellGridHandle>(); render(<XlsxCellGrid {...props} ref={ref} />)
    act(() => ref.current!.selectRange('A1:B1'))
    fireEvent.mouseDown(cell('C3'), { ...coordinates('C3'), button: 0, buttons: 1, ctrlKey: true }); up('C3')
    expect(status()).toHaveTextContent('2 个区域'); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:B1', 'C3']); expect(props.onCommit).not.toHaveBeenCalled()
    act(() => ref.current!.jump('A1')); fireEvent.doubleClick(cell('A1')); down('A1'); move('C3'); up('C3')
    expect(status()).toHaveTextContent('A1'); expect(status()).not.toHaveTextContent('A1:C3'); expect(props.onFill).not.toHaveBeenCalled(); expect(props.onCommit).not.toHaveBeenCalled()
  })

  it('keeps ordinary and same-cell double clicks able to enter raw editing', async () => {
    const props = gridProps(); props.cell = () => ({ display: '10', editor: '=5+5', formula: true })
    render(<XlsxCellGrid {...props} />)
    expect(cell('A1')).toHaveValue('10')
    doubleClickSequence('A1'); await nextFrame()
    expect(cell('A1')).toHaveValue('=5+5'); expect(cell('A1')).toHaveFocus()
    doubleClickSequence('A1'); await nextFrame()
    expect(cell('A1')).toHaveValue('=5+5'); expect(cell('A1')).toHaveFocus()
    expect(props.onCommit).not.toHaveBeenCalled(); expect(props.onFill).not.toHaveBeenCalled()
  })

  it('keeps Shift plus arrows inside raw input without changing the grid selection or committing', async () => {
    const props = gridProps(); props.cell = () => ({ display: '10', editor: '=5+5', formula: true })
    render(<XlsxCellGrid {...props} />)
    doubleClickSequence('A1'); await nextFrame(); props.onFocus.mockClear()
    cell('A1').setSelectionRange(1, 3)
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      expect(fireEvent.keyDown(cell('A1'), { key, shiftKey: true })).toBe(true)
      expect(cell('A1')).toHaveValue('=5+5'); expect(cell('A1')).toHaveFocus()
      expect(status()).toHaveTextContent('A1'); expect(status()).not.toHaveTextContent('A1:')
    }
    expect(props.onFocus).not.toHaveBeenCalled(); expect(props.onCommit).not.toHaveBeenCalled(); expect(props.onFill).not.toHaveBeenCalled()
  })

  it('does not let the later double-click event bypass an active input composition', async () => {
    const props = gridProps(); props.cell = () => ({ display: '10', editor: '=5+5', formula: true })
    render(<XlsxCellGrid {...props} />)
    doubleClickSequence('A1'); await nextFrame(); props.onFocus.mockClear()
    fireEvent.compositionStart(cell('A1'))
    doubleClickSequence('B2'); await nextFrame()
    expect(cell('A1')).toHaveValue('=5+5'); expect(cell('A1')).toHaveFocus(); expect(cell('B2')).toHaveValue('10')
    expect(props.onFocus).not.toHaveBeenCalledWith('B2'); expect(props.onCommit).not.toHaveBeenCalled()
    expect(props.onFill).not.toHaveBeenCalled(); expect(props.onComposition).toHaveBeenLastCalledWith(true)
    fireEvent.compositionEnd(cell('A1')); doubleClickSequence('A1'); await nextFrame()
    expect(props.onComposition).toHaveBeenLastCalledWith(false); expect(cell('A1')).toHaveFocus()
  })

  it('blocks cross-cell double clicks during submission and after both clicks have been rejected', async () => {
    const props = gridProps(); props.cell = () => ({ display: '10', editor: '=5+5', formula: true })
    let settle!: (accepted: boolean) => void
    props.onCommit = vi.fn(() => new Promise<boolean>(resolve => { settle = resolve }))
    render(<XlsxCellGrid {...props} />)
    doubleClickSequence('A1'); await nextFrame()
    doubleClickSequence('B2'); await nextFrame()
    expect(props.onCommit).toHaveBeenCalledTimes(1); expect(cell('A1')).toHaveFocus()
    expect(cell('A1')).toHaveValue('=5+5'); expect(cell('B2')).toHaveValue('10')
    await act(async () => { settle(false); await Promise.resolve() }); await nextFrame()
    props.onCommit.mockResolvedValue(false)
    // Both mousedown paths finish rejecting before the independent dblclick.
    clickSequence('B2'); await nextFrame(); clickSequence('B2', 2); await nextFrame()
    fireEvent.doubleClick(cell('B2'), { ...coordinates('B2'), button: 0, detail: 2 }); await nextFrame()
    expect(props.onCommit).toHaveBeenCalledTimes(3); expect(cell('A1')).toHaveFocus()
    expect(cell('A1')).toHaveValue('=5+5'); expect(cell('B2')).toHaveValue('10'); expect(status()).toHaveTextContent('A1')
    expect(props.onFill).not.toHaveBeenCalled()
  })

  it('does not start history while a style-only transaction is pending', async () => {
    let settle!: (value: OfficeDocumentSnapshot) => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(() => new Promise(resolve => { settle = resolve }))
    const onUndo = vi.fn(async () => {}), onRedo = vi.fn(async () => {})
    render(<XlsxFileEditor snapshot={snapshot(2)} name="gestures.xlsx" onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />)
    const editor = screen.getByRole('region', { name: 'gestures.xlsx Excel 编辑器' })
    fireEvent.click(screen.getByRole('button', { name: /^加粗$/ }))
    expect(onEdit).toHaveBeenCalledTimes(1); expect(editor).toHaveAttribute('aria-busy', 'true')
    await act(async () => { fireEvent.keyDown(editor, { key: 'z', ctrlKey: true }); fireEvent.keyDown(editor, { key: 'y', ctrlKey: true }); await Promise.resolve() })
    expect(onUndo).not.toHaveBeenCalled(); expect(onRedo).not.toHaveBeenCalled(); expect(editor).toHaveAttribute('aria-busy', 'true')
    await act(async () => { settle(snapshot(3)); await Promise.resolve() })
    expect(editor).toHaveAttribute('aria-busy', 'false')
  })

  it('serializes repeated history shortcuts before and during the pending owner acknowledgement', async () => {
    let settle!: () => void
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(2))
    const onUndo = vi.fn(() => new Promise<void>(resolve => { settle = resolve })), onRedo = vi.fn(async () => {})
    render(<XlsxFileEditor snapshot={snapshot(2)} name="gestures.xlsx" onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} />)
    const editor = screen.getByRole('region', { name: 'gestures.xlsx Excel 编辑器' })
    await act(async () => { fireEvent.keyDown(editor, { key: 'z', ctrlKey: true }); fireEvent.keyDown(editor, { key: 'z', ctrlKey: true }); await Promise.resolve() })
    expect(onUndo).toHaveBeenCalledTimes(1); expect(editor).toHaveAttribute('aria-busy', 'true')
    await act(async () => { fireEvent.keyDown(editor, { key: 'y', ctrlKey: true }); await Promise.resolve() })
    expect(onRedo).not.toHaveBeenCalled(); expect(onEdit).not.toHaveBeenCalled()
    await act(async () => { settle(); await Promise.resolve() })
    expect(editor).toHaveAttribute('aria-busy', 'false')
  })

  it('keeps keys in the embedded workbook through history and refresh unless focus moved to the document', async () => {
    const user = userEvent.setup(), initial = snapshot(2)
    let settle!: () => void
    const history = vi.fn(() => new Promise<void>(resolve => { settle = resolve }))
    const view = (active: boolean) => <>
      <textarea aria-label="正文编辑" />
      <div className="embedded-workbook" tabIndex={-1}>
        <XlsxFileEditor name="报名.xlsx" snapshot={initial} active={active} onEdit={vi.fn()} onUndo={history} onRedo={history}
          embedded={{ bindingKey: 'signup', sheet: 'Data', cell: 'B2' }} />
      </div>
    </>
    const { rerender } = render(view(true))
    await nextFrame()
    const frame = cell('B2').closest('.embedded-workbook')
    expect(cell('B2')).toHaveFocus()
    await user.keyboard('{Control>}z{/Control}')
    expect(frame).toHaveFocus()
    await act(async () => settle())
    expect(cell('B2')).toHaveFocus()
    await user.keyboard('{Control>}y{/Control}')
    rerender(view(false))
    await act(async () => settle())
    expect(frame).toHaveFocus()
    rerender(view(true))
    expect(cell('B2')).toHaveFocus()
    await user.keyboard('{Delete}')
    expect(cell('B2')).toHaveValue('')
    await user.keyboard('8')
    expect(cell('B2')).toHaveValue('8')
    await user.keyboard('{Control>}z{/Control}')
    const body = screen.getByLabelText('正文编辑')
    body.focus()
    await act(async () => settle())
    expect(body).toHaveFocus()
    expect(history).toHaveBeenCalledTimes(3)
  })

  it('allows the shared History owner to drain an already committed editor while keeping its command locked', async () => {
    const ref = createRef<OfficeEditorHandle>(), onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(2))
    const onUndo = vi.fn(async () => {
      expect(await ref.current!.flush()).toBe(true)
      expect(screen.getByRole('region', { name: 'gestures.xlsx Excel 编辑器' })).toHaveAttribute('aria-busy', 'true')
    })
    render(<XlsxFileEditor ref={ref} snapshot={snapshot(2)} name="gestures.xlsx" onEdit={onEdit} onUndo={onUndo} onRedo={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^撤销$/ }))
    await waitFor(() => expect(onUndo).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('region', { name: 'gestures.xlsx Excel 编辑器' })).toHaveAttribute('aria-busy', 'false'))
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('submits a repeated rectangle as one shared-owner transaction with relative formulas and no format writes', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => snapshot(2)); render(<Harness onEdit={onEdit} />)
    down('A1'); move('B2'); up('B2'); startFill('B2'); move('B4'); expect(onEdit).not.toHaveBeenCalled(); up('B4')
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0][1]).toEqual({ format: 'xlsx', edits: [
      { sheet: 'Data', cell: 'A3', value: 5 }, { sheet: 'Data', cell: 'B3', value: { formula: 'A3*2' } },
      { sheet: 'Data', cell: 'A4', value: 7 }, { sheet: 'Data', cell: 'B4', value: { formula: 'A4*2' } },
    ] })
    await waitFor(() => expect(status()).toHaveTextContent('A1:B4')); expect(screen.getByText(/已填充.*保留目标格式/)).toBeInTheDocument()
  })

  it('refuses hidden-row fill and keeps a rejected owner edit focused on its original selection', async () => {
    const initial = snapshot(); if (initial.inspection.format === 'xlsx') initial.inspection.sheets[0].hiddenRows = [2]
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>(async () => { throw new Error('Data!A3：请输入允许范围内的值。当前修改未应用。') })
    const mounted = render(<Harness initial={initial} onEdit={onEdit} />)
    down('A1'); up('A1'); startFill('A1'); move('A3'); up('A3')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('隐藏行或列')); expect(onEdit).not.toHaveBeenCalled(); expect(cell('A3')).toHaveValue('')
    mounted.unmount(); render(<Harness onEdit={onEdit} />)
    down('A1'); up('A1'); startFill('A1'); move('A3'); up('A3')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('当前修改未应用')); expect(onEdit).toHaveBeenCalledTimes(1); expect(status()).toHaveTextContent('A1'); expect(status()).not.toHaveTextContent('A1:A3'); expect(cell('A3')).toHaveValue('')
  })
})

describe('Excel repeated fill projection', () => {
  it('tiles an immutable source rectangle and adjusts only relative formula axes', () => {
    const values = new Map<string, OfficeCellValue>([['B2', { formula: 'A2+$A$1+A$2+$B2' }], ['C2', 9], ['B3', 'second'], ['C3', true]])
    expect(fillRange(rangeBetween('B2', 'C5'), 'down', ref => values.get(ref) ?? null, rangeBetween('B2', 'C3'))).toEqual([
      { cell: 'B4', value: { formula: 'A4+$A$1+A$2+$B4' } }, { cell: 'C4', value: 9 }, { cell: 'B5', value: 'second' }, { cell: 'C5', value: true },
    ])
    expect(fillRange(rangeBetween('B2', 'F3'), 'right', ref => values.get(ref) ?? null, rangeBetween('B2', 'C3'))).toEqual([
      { cell: 'D2', value: { formula: 'C2+$A$1+C$2+$B2' } }, { cell: 'E2', value: 9 }, { cell: 'F2', value: { formula: 'E2+$A$1+E$2+$B2' } },
      { cell: 'D3', value: 'second' }, { cell: 'E3', value: true }, { cell: 'F3', value: 'second' },
    ])
  })
})
