import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Worksheet } from '../../src/shared/workbench/xlsxProductivity'
import { OfficeSelectionHost } from '../../src/renderer/documentFiles/office/OfficeSelectionTools'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
const hit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => document.querySelector('[data-cell="B2"]') })
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(156)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(34)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.cell === 'B1') return new DOMRect(184, 30, 128, 30)
    return this.dataset.cell === 'B2' ? new DOMRect(184, 60, 128, 30) : new DOMRect(0, 0, 900, 350)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => {
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  if (hit) Object.defineProperty(document, 'elementFromPoint', hit)
  else Reflect.deleteProperty(document, 'elementFromPoint')
})
const frame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())) })
const bar = () => document.querySelector<HTMLElement>('[data-selection-quick-bar]')

async function selectB2(sheet: Partial<Worksheet> = {}, rect?: DOMRect, embedded = false) {
  const binding = { path: 'C:/test.xlsx', fileVersion: 'v1', bindingVersion: 1 }
  const data: Worksheet = { name: 'Data', cells: [{ cell: 'B1', value: 2 }, { cell: 'C1', value: 100 },
    { cell: 'B2', value: 3, formula: 'LOG10(A2)' }], ...sheet }
  render(<OfficeSelectionHost.Provider value={{ path: binding.path, prepare: async () => true }}>
    <XlsxFileEditor name="test.xlsx" onEdit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()}
      embedded={embedded ? { bindingKey: 'sheet', sheet: 'Data', cell: 'B2', onRangeAction: vi.fn() } : undefined}
      snapshot={{ binding, inspection: { format: 'xlsx', sheets: [data] }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] } }} />
  </OfficeSelectionHost.Provider>)
  const cell = document.querySelector('[data-cell="B2"]')!
  if (rect) cell.getBoundingClientRect = () => rect
  const clientX = (rect?.left ?? 184) + 16
  fireEvent.mouseDown(cell, { button: 0, buttons: 1, clientX, clientY: 75 })
  fireEvent.mouseUp(cell, { button: 0, buttons: 0, clientX, clientY: 75 })
  await frame()
  expect(document.querySelector('[aria-label="转到单元格"]')).toHaveValue('B2')
}

it('puts the single-cell toolbar below B2 when the upper row contains values and keeps editing tied to B2', async () => {
  await selectB2()
  expect(bar()?.style.top).toBe('98px')
  expect(bar()?.querySelector('[aria-label="AI 修改"]')).toBeInTheDocument()
  fireEvent.click(bar()!.querySelector('[aria-label="编辑单元格"]')!)
  await frame()
  expect(bar()).toBeNull()
  expect(document.querySelector('[data-cell="B2"]')).toHaveValue('=LOG10(A2)')
})

it('uses adjacent visible rows and their real heights when choosing the empty side', async () => {
  await selectB2({ cells: [{ cell: 'C1', value: 0 }, { cell: 'B3', value: 'hidden' }, { cell: 'C5', value: 'outside' }],
    hiddenRows: [3], rowHeights: [{ row: 4, height: 42 }] })
  expect(bar()?.style.top).toBe('98px')
})

it('keeps both filled rows clickable and edits from the same formula-row toolbar', async () => {
  await selectB2({ cells: [{ cell: 'B1', value: '地点' }, { cell: 'B2', value: '北区' }, { cell: 'B3', value: '南区' }, { cell: 'G2', value: 6 }] })
  const dock = document.querySelector('.office-sheet-formula')
  expect(bar()?.parentElement).toBe(dock)
  expect(document.querySelectorAll('[data-selection-quick-bar]')).toHaveLength(1)
  expect(document.querySelector('[data-cell="B2"] + .office-xlsx-fill-handle')).toBeInTheDocument()
  fireEvent.keyDown(document.querySelector('[data-cell="B2"]')!, { key: 'ArrowUp' })
  await frame(); await frame()
  expect(document.querySelector('[aria-label="转到单元格"]')).toHaveValue('B1')
  expect(bar()?.parentElement).toBe(dock)
  expect(bar()?.querySelector('[title="AI 修改"]')).toBeInTheDocument()
  fireEvent.click(bar()!.querySelector('[aria-label="编辑单元格"]')!)
  await frame()
  expect(bar()).toBeNull()
  expect(document.querySelector('[data-cell="B1"]')).toHaveFocus()
})

it('keeps all six embedded workbook actions together outside the formula row', async () => {
  await selectB2({ cells: [{ cell: 'B1', value: '地点' }, { cell: 'B2', value: '北区' }, { cell: 'B3', value: '南区' }, { cell: 'G2', value: 6 }] }, undefined, true)
  expect(bar()?.parentElement).toBe(document.body)
  expect(Array.from(bar()!.querySelectorAll('button'), button => button.title)).toEqual([
    'AI 修改', '编辑单元格', '放置所选表区', '用选区生成原生图表', '选区联动与使用处', '使用原格试算',
  ])
})

it('avoids both the header and a formula at the lower edge', async () => {
  await selectB2({ cells: [{ cell: 'B1', value: 'data' }, { cell: 'C4', value: null, formula: 'A1' }] })
  expect(bar()?.dataset.placement).toBe('inline')
})

it('checks the full measured width across narrow columns, even past a hidden column', async () => {
  await selectB2({ columnWidths: [{ min: 2, max: 6, width: 5 }], hiddenColumns: [{ min: 3, max: 3 }],
    cells: [{ cell: 'F1', value: 'header' }, { cell: 'C3', value: 'hidden' }, { cell: 'G3', value: 'outside' }] },
  new DOMRect(184, 60, 39, 29))
  expect(bar()?.style.top).toBe('97px')
})

it('does not move down onto another value near the far end of the toolbar', async () => {
  await selectB2({ columnWidths: [{ min: 2, max: 5, width: 5 }],
    cells: [{ cell: 'B1', value: 'header' }, { cell: 'E3', value: 0 }] }, new DOMRect(184, 60, 39, 29))
  expect(bar()?.dataset.placement).toBe('inline')
})

it('checks left of the selected cell when the right edge shifts the toolbar', async () => {
  await selectB2({ columnWidths: [{ min: 1, max: 1, width: 113 }, { min: 2, max: 2, width: 5 }],
    cells: [{ cell: 'A1', value: 100, style: { horizontal: 'right' } }] }, new DOMRect(852, 60, 39, 29))
  expect(bar()?.style.left).toBe('736px')
  expect(bar()?.style.top).toBe('97px')
})

it('keeps a narrower toolbar above when the only value is outside its measured width', async () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100)
  await selectB2({ columnWidths: [{ min: 2, max: 5, width: 5 }],
    cells: [{ cell: 'E1', value: 'outside' }] }, new DOMRect(184, 60, 39, 29))
  expect(bar()?.style.top).toBe('18px')
})

it('hides the toolbar behind the frozen headings and restores it when the anchor reappears', async () => {
  await selectB2()
  const cell = document.querySelector('[data-cell="B2"]')!, grid = document.querySelector('[role="grid"]')!
  for (const rect of [new DOMRect(184, 0, 39, 29), new DOMRect(12, 60, 39, 29)]) {
    cell.getBoundingClientRect = () => rect
    fireEvent.scroll(grid)
    await frame()
    expect(bar()).toBeNull()
  }
  cell.getBoundingClientRect = () => new DOMRect(184, 60, 39, 29)
  fireEvent.scroll(grid)
  await frame()
  expect(bar()?.style.top).toBe('97px')
})

it('keeps the occupied upper row accessible after the viewport becomes too short', async () => {
  await selectB2()
  expect(bar()?.style.top).toBe('98px')
  document.querySelector<HTMLElement>('[role="grid"]')!.getBoundingClientRect = () => new DOMRect(0, 0, 900, 125)
  fireEvent.resize(window)
  await frame()
  expect(bar()?.dataset.placement).toBe('inline')
})

it('leaves a multi-cell selection at its normal anchor after a single-cell selection', async () => {
  await selectB2()
  expect(bar()?.style.top).toBe('98px')
  const address = document.querySelector('[aria-label="转到单元格"]')!
  fireEvent.change(address, { target: { value: 'A1:B2' } })
  fireEvent.keyDown(address, { key: 'Enter' })
  await frame(); await frame()
  expect(bar()?.style.top).toBe('18px')
  expect(bar()?.querySelector('[aria-label="编辑单元格"]')).toBeNull()
})
