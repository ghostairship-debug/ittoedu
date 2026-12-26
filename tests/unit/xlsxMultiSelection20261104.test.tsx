import { createRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XlsxCellGrid, type XlsxCellGridHandle } from '../../src/renderer/documentFiles/office/XlsxCellGrid'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'
import { OfficeSelectionHost, OfficeSelectionTools } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import { addXlsxGridSelection, extendXlsxGridSelection, singleXlsxGridSelection } from '../../src/renderer/documentFiles/office/xlsxGridSelection'
import { cellName, position } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import { OfficeFocusController, officeFocus } from '../../src/renderer/workbench/officeFocus'
import { captureFileContext, fileFocusReference, fileReferenceLabel, fileReferenceLocation, refreshFileContextVersions } from '../../src/renderer/workbench/composerFileReferences'
import { executionFileContextSchema, type ExecutionFileContext } from '../../src/shared/workbench/fileContext'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { OfficeLeafEditorProps } from '../../src/renderer/documentFiles/office/officeLeafEditorProps'

const card = vi.hoisted(() => ({ prepare: undefined as undefined | ((restricted: boolean) => Promise<{ fileContext: ExecutionFileContext }>) }))
vi.mock('../../src/renderer/workbench/elementCards/elementCardController', () => ({
  elementCards: { detachOffice: vi.fn(), openOffice: vi.fn((_label: string, prepare: typeof card.prepare) => { card.prepare = prepare; return 'multi-selection-card' }), closeTransient: vi.fn(async () => undefined) },
  useElementCard: () => null,
}))
vi.mock('../../src/renderer/workbench/elementCards/ElementAiCard', () => ({ ElementAiCard: () => null }))

const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'), oldHit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
const input = (cell: string) => screen.getByRole('textbox', { name: new RegExp('^Data!' + cell + '$') }) as HTMLInputElement
const status = () => document.querySelector('.office-xlsx-selection-status')!
const coordinates = (cell: string) => { const point = position(cell)!; return { clientX: 56 + (point.column - 1) * 100 + 50, clientY: 30 + (point.row - 1) * 30 + 15 } }
function down(cell: string, ctrlKey = false) { fireEvent.mouseDown(input(cell), { ...coordinates(cell), button: 0, buttons: 1, ctrlKey }) }
function move(cell: string) { fireEvent.mouseMove(document, { ...coordinates(cell), buttons: 1 }) }
function up(cell: string) { fireEvent.mouseUp(document, { ...coordinates(cell), button: 0, buttons: 0 }) }
function select(first: string, last = first, ctrl = false) { down(first, ctrl); if (first !== last) move(last); up(last) }
beforeEach(() => {
  card.prepare = undefined
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900); vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('office-xlsx-grid') || this.id === 'multi-card-viewport') return new DOMRect(0, 0, 900, 350)
    const cell = this instanceof HTMLInputElement ? this.dataset.cell : this.querySelector<HTMLInputElement>('[data-cell]')?.dataset.cell
    if (cell) { const point = position(cell)!; return new DOMRect(56 + (point.column - 1) * 100, 30 + (point.row - 1) * 30, 100, 30) }
    return new DOMRect(100, 100, 150, 40)
  })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => document.querySelector('[data-cell="' + cellName({ row: Math.floor((y - 30) / 30) + 1, column: Math.floor((x - 56) / 100) + 1 }) + '"]') })
})
afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.restoreAllMocks() })
afterAll(() => {
  if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', oldScroll); else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  if (oldHit) Object.defineProperty(document, 'elementFromPoint', oldHit); else delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint
})
function gridProps() {
  return { sheetName: 'Data', rowCount: 12, columnCount: 8, busy: false, selectedCell: 'A1', gestureVersion: 'version-1', cell: () => ({ display: '', editor: '', formula: false }), columnWidth: () => 100,
    onFocus: vi.fn(), onSelection: vi.fn(), onDraft: vi.fn(), onColumnWidth: vi.fn(), onPaste: vi.fn(), onCopy: vi.fn(), onCancelCut: vi.fn(), onComposition: vi.fn(), onCommit: vi.fn(async () => true), onFill: vi.fn(async () => true), onNotice: vi.fn() }
}
function snapshot(): OfficeDocumentSnapshot {
  return { binding: { path: 'D:/multi.xlsx', fileVersion: 'office-draft:one', bindingVersion: 1 }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] },
    inspection: { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet1.xml', cells: [{ cell: 'A1', value: 1 }, { cell: 'A2', value: 2 }, { cell: 'B1', value: 'gap' }, { cell: 'C1', value: 3 }, { cell: 'C2', value: 4 }] }] } }
}
function Harness({ onEdit, onFocusChange }: { onEdit: OfficeLeafEditorProps['onEdit']; onFocusChange?: OfficeLeafEditorProps['onFocusChange'] }) {
  const [current, setCurrent] = useState(snapshot())
  return <XlsxFileEditor snapshot={current} name="multi.xlsx" onEdit={async (binding, edits) => { const next = await onEdit(binding, edits); setCurrent(next); return next }} onUndo={async () => {}} onRedo={async () => {}} onFocusChange={onFocusChange} />
}

describe('Excel same-sheet non-contiguous selection', () => {
  it('normalizes areas immutably, toggles a region, refuses overlap and enforces 32 areas', () => {
    const first = singleXlsxGridSelection('A2', 'A1'), added = addXlsxGridSelection(first, 'C1', 'C2').selection
    expect(first.areas).toEqual(['A1:A2']); expect(added.areas).toEqual(['A1:A2', 'C1:C2'])
    expect(addXlsxGridSelection(added, 'B1', 'C2')).toMatchObject({ selection: added, message: expect.stringContaining('重叠') })
    expect(extendXlsxGridSelection(added, 'A2').selection).toBe(added)
    expect(addXlsxGridSelection(added, 'C1').selection.areas).toEqual(['A1:A2'])
    expect(addXlsxGridSelection(first, 'A1').selection).toBe(first)
    let many = singleXlsxGridSelection('A1')
    for (let index = 1; index < 32; index++) many = addXlsxGridSelection(many, 'A' + (index * 2 + 1)).selection
    expect(many.areas).toHaveLength(32); expect(addXlsxGridSelection(many, 'C1')).toMatchObject({ selection: many, message: expect.stringContaining('32') })
  })

  it('adds and removes real grid rectangles without selecting the gap or writing', () => {
    const props = gridProps(); render(<XlsxCellGrid {...props} />)
    select('A1', 'A2'); select('C1', 'C2', true)
    expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2']); expect(status()).toHaveTextContent('2 个区域')
    for (const cell of ['A1', 'A2', 'C1', 'C2']) expect(input(cell).closest('.office-xlsx-cell')).toHaveClass('office-xlsx-cell--selected')
    expect(input('B1').closest('.office-xlsx-cell')).not.toHaveClass('office-xlsx-cell--selected')
    select('B1', 'C1', true); expect(props.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('重叠')); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2'])
    select('C1', 'C1', true); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2'])
    select('D1'); expect(props.onSelection).toHaveBeenLastCalledWith(['D1']); expect(props.onCommit).not.toHaveBeenCalled(); expect(props.onFill).not.toHaveBeenCalled()
  })

  it('restores all prior regions after Escape, blur or a version change during an additive drag', () => {
    const props = gridProps(), mounted = render(<XlsxCellGrid {...props} />)
    select('A1', 'A2'); select('C1', 'C2', true)
    down('E1', true); move('E2'); fireEvent.keyDown(document, { key: 'Escape' }); up('E2')
    expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2'])
    down('E1', true); move('E2'); fireEvent.blur(window); up('E2'); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2'])
    down('E1', true); move('E2'); mounted.rerender(<XlsxCellGrid {...props} gestureVersion="version-2" />); up('E2')
    expect(props.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('工作簿已变化')); expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2'])
    expect(props.onCommit).not.toHaveBeenCalled(); expect(props.onFill).not.toHaveBeenCalled()
  })

  it('blocks clipboard, fill, raw input and resize while multiple areas remain selected', () => {
    const props = gridProps(); render(<XlsxCellGrid {...props} />); select('A1', 'A2'); select('C1', 'C2', true)
    const data = { setData: vi.fn(), getData: vi.fn(() => '123') }
    fireEvent.copy(input('C2'), { clipboardData: data }); fireEvent.cut(input('C2'), { clipboardData: data }); fireEvent.paste(input('C2'), { clipboardData: data })
    fireEvent.keyDown(input('C2'), { key: 'Delete' }); fireEvent.change(input('C2'), { target: { value: 'new' } })
    expect(props.onCopy).not.toHaveBeenCalled(); expect(props.onPaste).not.toHaveBeenCalled(); expect(props.onDraft).not.toHaveBeenCalled(); expect(data.setData).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: '拖拽填充内容与公式' })).toBeNull(); expect(input('C2')).toHaveAttribute('readonly')
    expect(props.onSelection).toHaveBeenLastCalledWith(['A1:A2', 'C1:C2'])
  })

  it('keeps Ctrl selection from bypassing an unconfirmed input or IME composition', () => {
    const props = gridProps(), ref = createRef<XlsxCellGridHandle>(); render(<XlsxCellGrid {...props} ref={ref} />)
    select('A1'); act(() => ref.current!.editCell()); fireEvent.change(input('A1'), { target: { value: 'pending' } })
    select('C1', 'C2', true); expect(props.onNotice).toHaveBeenLastCalledWith(expect.stringContaining('确认当前输入')); expect(status()).not.toHaveTextContent('2 个区域')
    fireEvent.compositionStart(input('A1')); select('C1', 'C2', true); expect(props.onCommit).not.toHaveBeenCalled(); expect(props.onFocus).not.toHaveBeenCalledWith('C2')
  })

  it('commits all area styles once, preserves the collection after acknowledgement and blocks single-range commands', async () => {
    const onFocus = vi.fn(), next = snapshot(); next.binding = { ...next.binding, fileVersion: 'office-draft:two', bindingVersion: 2 }; next.history.undoDepth = 1
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>().mockResolvedValue(next)
    render(<Harness onEdit={onEdit} onFocusChange={onFocus} />); select('A1', 'A2'); select('C1', 'C2', true)
    expect(onFocus).toHaveBeenLastCalledWith({ sheet: 'Data', part: 'xl/worksheets/sheet1.xml', ranges: ['A1:A2', 'C1:C2'] })
    fireEvent.click(screen.getByRole('button', { name: /^加粗$/ }))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([snapshot().binding, { format: 'xlsx', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:A2', style: { bold: true } }, { type: 'rangeStyle', sheet: 'Data', range: 'C1:C2', style: { bold: true } }] }])
    await waitFor(() => expect(screen.getByRole('region', { name: 'multi.xlsx Excel 编辑器' })).toHaveAttribute('aria-busy', 'false'))
    expect(status()).toHaveTextContent('2 个区域'); expect(input('B1').closest('.office-xlsx-cell')).not.toHaveClass('office-xlsx-cell--selected')
    for (const label of ['向下填充', '向右填充', '合并', '取消合并', '清空内容']) expect(screen.getByRole('button', { name: new RegExp('^' + label + '$') })).toBeDisabled()
    fireEvent.keyDown(input('C2'), { key: 'd', ctrlKey: true }); expect(screen.getByRole('alert')).toHaveTextContent('多区域选择暂不支持'); expect(onEdit).toHaveBeenCalledTimes(1)
  })

  it('keeps the complete area set after an owner rejection', async () => {
    const onEdit = vi.fn<OfficeLeafEditorProps['onEdit']>().mockRejectedValue(new Error('原件版本已变化；当前修改未应用。'))
    render(<Harness onEdit={onEdit} />); select('A1', 'A2'); select('C1', 'C2', true); fireEvent.click(screen.getByRole('button', { name: /^加粗$/ }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('当前修改未应用'))
    expect(status()).toHaveTextContent('2 个区域'); expect(onEdit).toHaveBeenCalledTimes(1); expect(input('B1')).toHaveValue('gap')
  })
})

describe('Multi-area AI references and frozen card context', () => {
  it('distinguishes a pinned cell from the same address on the active sheet', () => {
    const path = 'D:/点名簿.xlsx'
    const active = { path, active: true, format: 'xlsx', focus: { sheet: '下午 班', range: 'B2' } }
    const pin = fileFocusReference({ ...active, focus: { sheet: '上午 班', range: 'B2' } }, 'focus', true)!
    const { references } = captureFileContext([active], [pin], new Set())
    expect(references.map(fileReferenceLabel)).toEqual(['上午 班!B2', '下午 班!B2'])
    expect(references.map(ref => ref.pinned)).toEqual([true, false])
  })

  it('captures every area and refreshes versions without replacing the captured union with the latest focus', () => {
    const focus = new OfficeFocusController(), path = 'D:/multi.xlsx'
    focus.setOpenFiles([{ path, format: 'xlsx', fileVersion: 'office-draft:one', bindingVersion: 1 }], path)
    const areas = ['A1:A2', 'C1:C2']; focus.updateLocation(path, { sheet: 'Data', part: 'xl/worksheets/sheet1.xml', ranges: areas }); areas.push('F9')
    const reference = fileFocusReference(focus.current())!
    expect(reference.scope).toBe('range'); expect(reference.focus?.ranges).toEqual(['A1:A2', 'C1:C2']); expect(reference.focus?.range).toBeUndefined()
    expect(fileReferenceLabel(reference)).toBe('Data!A1:A2、C1:C2'); expect(fileReferenceLocation(reference)).toBe('Data!A1:A2、C1:C2')
    const captured = captureFileContext(focus.capture(), [], new Set())
    focus.updateLocation(path, { sheet: 'Data', range: 'F9' }); focus.updateBinding(path, { path, fileVersion: 'office-draft:two', bindingVersion: 2 })
    const refreshed = refreshFileContextVersions(captured, focus.capture()); executionFileContextSchema.parse(refreshed)
    expect(refreshed.references[0]).toMatchObject({ fileVersion: 'office-draft:two', bindingVersion: 2, focus: { ranges: ['A1:A2', 'C1:C2'] } })
    expect(captured.references[0]).toMatchObject({ fileVersion: 'office-draft:one', bindingVersion: 1, focus: { ranges: ['A1:A2', 'C1:C2'] } })
  })

  it('freezes the opening union across selection changes, prepares its binding once and rejects a later stale strict selection', async () => {
    const path = 'D:/multi.xlsx', areas = ['A1:A2', 'C1:C2']
    officeFocus.setOpenFiles([{ path, format: 'xlsx', fileVersion: 'office-draft:one', bindingVersion: 1 }], path)
    const prepare = vi.fn(async () => { officeFocus.updateBinding(path, { path, fileVersion: 'office-draft:two', bindingVersion: 2 }); return true })
    const renderCard = (ranges: string[]) => <OfficeSelectionHost.Provider value={{ path, prepare, inputPending: true }}>
      <div id="multi-card-viewport" /><OfficeSelectionTools active selectionKey={ranges.join(';')} viewport={() => document.getElementById('multi-card-viewport')} measure={() => new DOMRect(100, 100, 120, 30)}
        selection={{ scope: 'range', focus: { sheet: 'Data', ranges: [...ranges] }, label: 'Data!' + ranges.join('、'), editScope: { format: 'xlsx', sheet: 'Data', ranges: [...ranges] }, readEditVersion: () => 7 }} />
    </OfficeSelectionHost.Provider>
    const mounted = render(renderCard(areas)); fireEvent.click(await screen.findByRole('button', { name: 'AI 修改' }))
    mounted.rerender(renderCard(['F9'])); officeFocus.updateLocation(path, { sheet: 'Data', range: 'F9' })
    const result = await card.prepare!(false); executionFileContextSchema.parse(result.fileContext)
    expect(result.fileContext.references[0]).toMatchObject({ scope: 'range', focus: { sheet: 'Data', ranges: areas }, fileVersion: 'office-draft:two', bindingVersion: 2 })
    expect(result.fileContext.officeCard).toEqual({ path, fileVersion: 'office-draft:two', bindingVersion: 2, restrictToSelection: false, selection: { format: 'xlsx', sheet: 'Data', ranges: areas } })
    officeFocus.updateBinding(path, { path, fileVersion: 'office-draft:three', bindingVersion: 3 })
    await expect(card.prepare!(true)).rejects.toThrow('精确选区已变化'); expect(prepare).toHaveBeenCalledTimes(1)
  })
})
