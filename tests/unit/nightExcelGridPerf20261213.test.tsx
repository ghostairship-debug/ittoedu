import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { DataGridProps } from 'react-data-grid'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { XlsxCellGrid, type XlsxCellGridHandle } from '../../src/renderer/documentFiles/office/XlsxCellGrid'
import { columnName } from '../../src/renderer/documentFiles/office/xlsxGridModel'

const metrics = vi.hoisted(() => ({ rows: new Set<readonly number[]>(), countSpans: false, calls: 0 }))
// Observe the rows passed to RDG and actual span calls without replacing its viewport.
vi.mock('react-data-grid', async importOriginal => {
  const real = await importOriginal<typeof import('react-data-grid')>()
  function DataGrid(props: DataGridProps<number>) {
    metrics.rows.add(props.rows)
    if (!metrics.countSpans) return <real.DataGrid {...props} />
    const columns = props.columns.map(column => {
      if (!('colSpan' in column) || !column.colSpan) return column
      const span = column.colSpan
      return { ...column, colSpan: (...args: Parameters<typeof span>) => { metrics.calls++; return span(...args) } }
    })
    return <real.DataGrid {...props} columns={columns} />
  }
  return { ...real, DataGrid }
})

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350)
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks()
  metrics.rows.clear(); metrics.countSpans = false; metrics.calls = 0
})
afterAll(() => {
  vi.doUnmock('react-data-grid')
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
})
function gridProps(version = '1') {
  return { sheetName: 'Data', rowCount: 100030, columnCount: 26, selectedCell: 'A1', gestureVersion: version, busy: false,
    hiddenRows: [], hiddenColumns: [], mergedRanges: [], columnWidth: () => 100,
    cell: (cell: string) => ({ display: cell === 'A1' || cell === 'A100000' ? version : '', editor: '', formula: false }),
    onSelection: vi.fn(), onFocus: vi.fn(), onCommit: vi.fn(async () => true), onFill: vi.fn(async () => true),
    onDraft: vi.fn(), onColumnWidth: vi.fn(), onPaste: vi.fn(), onCopy: vi.fn(), onCancelCut: vi.fn(), onComposition: vi.fn(), onNotice: vi.fn() }
}

it('reuses unfiltered row numbers across fresh inspections of a sparse sheet', () => {
  const view = render(<XlsxCellGrid {...gridProps()} />)
  view.rerender(<XlsxCellGrid {...gridProps('2')} />)
  expect(view.container.querySelector('[data-cell="A1"]')).toHaveValue('2')
  expect([...metrics.rows].map(rows => rows.length)).toEqual([100030])
})

it('does not check spans on unmerged columns when scrolled right', () => {
  metrics.countSpans = true
  const view = render(<XlsxCellGrid {...gridProps()} rowCount={100} columnCount={240} />)
  metrics.calls = 0
  fireEvent.scroll(view.container.querySelector('[role="grid"]')!, { target: { scrollLeft: 20000 } })
  const scrollCalls = metrics.calls
  metrics.calls = 0
  view.rerender(<XlsxCellGrid {...gridProps('2')} rowCount={100} columnCount={240} />)
  expect(view.container.querySelector('[data-cell="' + columnName(202) + '1"]')).toBeInTheDocument()
  expect(scrollCalls + metrics.calls).toBe(0)
})

it('follows filtering changes, skips hidden cells, and spans only visible merged columns', () => {
  const ref = createRef<XlsxCellGridHandle>(), props = gridProps()
  const grid = (hiddenRows: number[]) => <XlsxCellGrid {...props} ref={ref} rowCount={100} hiddenRows={hiddenRows}
    hiddenColumns={[{ min: 2, max: 2 }]} mergedRanges={['A1:C1']} />
  const view = render(grid([]))
  expect(view.container.querySelector('[data-cell="A1"]')?.closest('[role="gridcell"]')).toHaveAttribute('aria-colspan', '2')
  view.rerender(grid([2, 4]))
  act(() => ref.current!.jump('B2'))
  expect(props.onFocus).toHaveBeenLastCalledWith('C3')
  expect(view.container.querySelector('[data-cell="A2"]')).toBeNull()
  view.rerender(grid([]))
  act(() => ref.current!.jump('B2'))
  expect(props.onFocus).toHaveBeenLastCalledWith('C2')
  expect(view.container.querySelector('[data-cell="C2"]')).toBeInTheDocument()
})
