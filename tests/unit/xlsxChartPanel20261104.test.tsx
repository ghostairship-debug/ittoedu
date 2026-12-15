import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { XlsxChartInspection } from '../../src/shared/workbench/xlsxCharts'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import { XlsxChartPanel } from '../../src/renderer/documentFiles/office/XlsxChartPanel'
import { XlsxFileEditor } from '../../src/renderer/documentFiles/office/XlsxFileEditor'

const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
beforeEach(() => { vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(900); vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(350) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })
afterAll(() => { if (previousScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previousScroll); else delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView })
function chart(value = 10): XlsxChartInspection {
  return { id: 'original-chart', name: '图表 1', sheet: 'Data', sheetPart: 'xl/worksheets/sheet2.xml', drawingPart: 'xl/drawings/drawing1.xml', chartPart: 'xl/charts/chart1.xml', relationshipId: 'rId1', status: 'ready', warnings: [],
    sources: [{ role: 'values', seriesIndex: 0, origin: 'worksheet', formula: 'Data!$B$2:$B$3', sheet: 'Data', range: 'B2:B3' }],
    content: { chartType: 'bar', title: '预算对比', categories: [{ id: 'base', label: 'Base' }, { id: 'result', label: 'Result' }], series: [{ id: 'value', name: 'Value', color: '#4472c4', points: [{ id: 'p1', categoryId: 'base', value }, { id: 'p2', categoryId: 'result', value: value + 5 }] }],
      style: { backgroundColor: '#fff', backgroundOpacity: 1, fontFamily: 'Arial', fontSize: 20, textColor: '#111827', showLegend: true, legendPosition: 'right', showDataLabels: false, showCategoryAxis: true, showValueAxis: true, showGridLines: true } } }
}
function snapshot(value = 10, version = 1): OfficeDocumentSnapshot { return { binding: { path: 'C:/chart.xlsx', fileVersion: 'file', bindingVersion: version }, bytes: new Uint8Array(), history: { undoDepth: version - 1, redoDepth: 0, entries: [] }, inspection: { format: 'xlsx', sheets: [{ name: 'Data', part: 'xl/worksheets/sheet2.xml', charts: [chart(value)], cells: [{ cell: 'B2', value }, { cell: 'B3', value: value + 5, formula: 'SUM(B2,5)' }] }] } } }

describe('worksheet chart panel consumes the common draft', () => {
  it('formats fractional ticks before rounding and shares the displayed values with labels, description and table', () => {
    const current = chart(0.0025)
    current.content!.series[0].points[1].value = 0.0075
    Object.assign(current.content!.style, { valueMin: 0, valueMax: 0.01, showDataLabels: true })
    current.valueAxisFormat = '0.00%'
    current.pointLabels = { p1: '0.250%', p2: '0.750%' }
    render(<XlsxChartPanel sheetName="Data" charts={[current]} pendingInput={false} onClose={vi.fn()} />)
    const svg = screen.getByRole('img').querySelector('svg')!
    const values = (attr: string) => Array.from(svg.querySelectorAll(attr), node => node.textContent)
    expect(values('[data-chart-value-tick]')).toEqual(['0.00%', '0.25%', '0.50%', '0.75%', '1.00%'])
    expect(values('[data-chart-data-label]')).toEqual(['0.250%', '0.750%'])
    expect(svg.querySelector('desc')).toHaveTextContent('Base 0.250%，Result 0.750%')
    expect(screen.getByRole('table')).toHaveTextContent('Base0.250%Result0.750%')
    expect(screen.getByRole('cell', { name: '0.250%' })).toHaveAttribute('title', '0.0025')
    const bars = svg.querySelector('svg')!.querySelectorAll('rect')
    expect(Number(bars[1].getAttribute('height'))).toBeCloseTo(Number(bars[0].getAttribute('height')) * 3)
  })

  it('shows native SVG, full labels and values, then changes with new snapshots and History without writing', () => {
    const onEdit = vi.fn(), props = { name: 'chart.xlsx', onEdit, onUndo: vi.fn(), onRedo: vi.fn() }
    const { rerender } = render(<XlsxFileEditor {...props} snapshot={snapshot()} />)
    const grid = screen.getByRole('grid', { name: 'Data' }); expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '插入' }))
    fireEvent.click(screen.getByRole('button', { name: /^工作表图表/ }))
    const panel = screen.getByRole('complementary', { name: 'Data 工作表图表' }), table = within(panel).getByRole('table', { name: '图表 1 数据' })
    expect(screen.getByRole('grid', { name: 'Data' })).toBe(grid)
    expect(table).toHaveTextContent('Base10Result15'); expect(panel.querySelector('[data-chart-text="title"]')).toHaveTextContent('预算对比')
    expect(panel.querySelector('[data-chart-legend="right"]')).toHaveTextContent('Value')
    const initialSvg = panel.querySelector('svg')!.outerHTML
    rerender(<XlsxFileEditor {...props} snapshot={snapshot(21, 2)} />)
    expect(table).toHaveTextContent('Base21Result26'); expect(panel.querySelector('svg')!.outerHTML).not.toBe(initialSvg)
    rerender(<XlsxFileEditor {...props} snapshot={snapshot(10, 3)} />)
    expect(table).toHaveTextContent('Base10Result15'); expect(panel.querySelector('svg')!.outerHTML).toBe(initialSvg)
    fireEvent.click(within(panel).getByRole('button', { name: '关闭工作表图表' })); expect(screen.queryByRole('complementary')).toBeNull(); expect(screen.getByRole('grid', { name: 'Data' })).toBe(grid)
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('labels pending inputs and follows the current acknowledged snapshot while the grid preserves a local input baseline', () => {
    const props = { name: 'chart.xlsx', onEdit: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }, { rerender } = render(<XlsxFileEditor {...props} snapshot={snapshot()} />)
    fireEvent.click(screen.getByRole('tab', { name: '插入' }))
    fireEvent.click(screen.getByRole('button', { name: /^工作表图表/ }))
    const input = screen.getByRole('textbox', { name: /^Data!B2$/ }); fireEvent.mouseDown(input); fireEvent.change(input, { target: { value: '99' } })
    const panel = screen.getByRole('complementary'), table = within(panel).getByRole('table')
    expect(panel).toHaveTextContent('尚未确认的输入'); expect(table).toHaveTextContent('Base10Result15')
    rerender(<XlsxFileEditor {...props} snapshot={snapshot(21, 2)} />)
    expect(input).toHaveValue('99'); expect(table).toHaveTextContent('Base21Result26'); expect(props.onEdit).not.toHaveBeenCalled()
  })

  it('removes a previous SVG when current referenced results become unavailable', () => {
    const current = chart(), { rerender } = render(<XlsxChartPanel sheetName="Data" charts={[current]} pendingInput={false} onClose={vi.fn()} />)
    expect(screen.getByRole('img')).toBeInTheDocument()
    rerender(<XlsxChartPanel sheetName="Data" charts={[{ ...current, status: 'unsupported', message: 'Data!B3 的公式结果尚不可用；未使用旧图表缓存。' }]} pendingInput={false} onClose={vi.fn()} />)
    expect(screen.queryByRole('img')).toBeNull(); expect(screen.queryByRole('table')).toBeNull(); expect(screen.getByRole('status')).toHaveTextContent('公式结果尚不可用')
  })

  it('identifies fixed values even when category labels still come from a worksheet', () => {
    const current = chart(); current.sources = [{ role: 'values', seriesIndex: 0, origin: 'literal' }, { role: 'categories', seriesIndex: 0, origin: 'worksheet', formula: 'Data!A2:A3', sheet: 'Data', range: 'A2:A3' }]
    render(<XlsxChartPanel sheetName="Data" charts={[current]} pendingInput={false} onClose={vi.fn()} />)
    expect(screen.getByText(/数据来源：/)).toHaveTextContent('Data!A2:A3；数值来自图表内固定数据。')
  })
})
