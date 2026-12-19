import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { strFromU8, unzipSync } from 'fflate'
import PptxGenJS from 'pptxgenjs'
import { afterEach, expect, it, vi } from 'vitest'
import { chartSeriesValues, type ChartData } from '../../src/components/chart/data'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import { wordChartParts } from '../../src/renderer/export/componentPlatform/document/wordProfessional'
import { addPptxChartNode } from '../../src/renderer/export/pptxTableAndChart'
import { ChartProperties } from '../../src/renderer/ui/properties/ChartProperties'
import { createChartPropertiesCommands } from '../../src/renderer/ui/properties/chartPropertiesCommands'
import { alignFlowBlocks, blockHtml, parseFlowHtml } from '../../src/shared/document/html'
import { emptyDocumentResources } from '../../src/shared/document/resources'
import { buildNativeChartView } from '../../src/shared/nativeChartView'

afterEach(cleanup)

const values = [[38], [38, null], [38, 0], [38, 74, 19]]
function source(rows = values, categories = ['甲', '乙'], chartType = 'bar') {
  return `<guoling-chart><script type="application/json">${JSON.stringify({ chartType, categories,
    series: rows.map((values, i) => ({ name: `系列${i}`, values })) })}</script></guoling-chart>`
}

it('pastes the live chart between two paragraphs, edits a number and preserves gaps, zeroes and unassigned data', () => {
  const host = document.createElement('div'), diagnostic = vi.fn()
  document.body.append(host)
  const editor = createLayoutEditor(host, { document: { content: { blocks: [{ id: 'p', type: 'paragraph', content: { inlines: [] } }] },
    resources: emptyDocumentResources() }, revision: '0', presentation: 'flow', change() {}, undo() {}, redo() {}, diagnostic })
  try {
    editor.setInputActive(true)
    editor.view.setProps({ handleScrollToSelection: () => true })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) =>
      type === 'text/html' ? `<p>之前</p>${source()}<p>之后</p>` : '' } })
    editor.view.dom.dispatchEvent(event)
    const blocks = fromEditorDocument(editor.view.state.doc).blocks
    expect(blocks.map(block => block.type), JSON.stringify(diagnostic.mock.calls)).toEqual(['paragraph', 'chart', 'paragraph'])
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('没有对应分类'))
    const block = blocks[1]
    if (block.type !== 'chart') throw Error('Expected editable chart')
    expect(block.chart.series.map(chartSeriesValues)).toEqual(values)
    const view = buildNativeChartView(block.chart)
    expect(view.cartesianSeries?.map(s => s.points.map(p => p.value))).toEqual([[38], [38], [38, 0], [38, 74]])
    expect(view.accessibleDescription).toContain('乙 缺值')
    const commit = vi.fn((_next: ChartData) => null)
    render(<ChartProperties node={{ ...block.chart, type: 'chart', id: block.id }} bindingKey={block.id}
      commands={createChartPropertiesCommands(block.chart, commit, vi.fn())} />)
    expect(screen.getByLabelText('系列1 在 乙 的值')).toHaveValue('')
    expect(screen.getByLabelText('系列2 在 乙 的值')).toHaveValue('0')
    expect(screen.getByText(/19 .*没有对应分类/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('系列0 在 甲 的值'), { target: { value: '41' } })
    fireEvent.click(screen.getByRole('button', { name: '应用数据' }))
    const updated = commit.mock.calls[0][0]
    const html = blockHtml({ ...block, chart: updated }, { assets: {}, packageName: () => '' })
    const payload = JSON.parse(html.match(/<script[^>]*>([\s\S]+?)<\/script>/)![1])
    expect(payload.series.map((s: { values: unknown[] }) => s.values)).toEqual([[41], ...values.slice(1)])
    expect(updated.series[0].points[1].id).toBe(block.chart.series[0].points[1].id)
  } finally { editor.destroy(); host.remove() }
})

it('breaks paths at a gap and keeps both the editable Office chart caches and embedded worksheets sparse', async () => {
  const [block] = parseFlowHtml(source([[38, null, 0, 74, 19]], ['甲', '乙', '丙', '丁'], 'area'), { assets: {} }).blocks
  if (block.type !== 'chart') throw Error('Expected editable chart')
  const series = buildNativeChartView(block.chart).cartesianSeries![0]
  expect(series.linePathD?.match(/M /g)).toHaveLength(2)
  expect(series.areaPathD?.match(/Z/g)).toHaveLength(2)
  const word = wordChartParts(block.chart)
  const ppt = new PptxGenJS()
  const warnings = addPptxChartNode(ppt.addSlide(), { ...block.chart, id: 'chart', name: '数据', type: 'chart',
    opacity: 1, rotation: 0, visible: true, locked: false, playbackInitialVisibility: 'inherit',
    x: 0, y: 0, width: 640, height: 400 }, { x: 1 / 96, y: 1 / 96 })
  expect(warnings.join('')).toContain('没有对应分类')
  const files = unzipSync(new Uint8Array(await ppt.write({ outputType: 'arraybuffer' }) as ArrayBuffer))
  const slides = { chart: strFromU8(files['ppt/charts/chart1.xml']),
    workbook: files[Object.keys(files).find(path => path.endsWith('.xlsx'))!] }
  for (const { chart, workbook } of [word, slides]) {
    const cache = chart.match(/<c:numCache>([\s\S]*?)<\/c:numCache>/)![1]
    expect(cache).not.toContain('idx="1"')
    expect(cache).toContain('<c:pt idx="2"><c:v>0</c:v>')
    expect(cache).toContain('<c:pt idx="3"><c:v>74</c:v>')
    const sheet = strFromU8(unzipSync(workbook)['xl/worksheets/sheet1.xml'])
    expect(sheet).not.toMatch(/r="B3"[^>]*><v>[^<]+/)
    expect(sheet).toMatch(/r="B4"[^>]*><v>0<\/v>/)
  }
  expect(strFromU8(unzipSync(word.workbook)['xl/worksheets/sheet1.xml'])).toContain('<c r="B6"><v>19</v>')
})

it('retains both axes through a reorder, respects declared identities and does not guess between duplicate labels', () => {
  const read = (data: unknown) => parseFlowHtml(`<guoling-chart>${JSON.stringify(data)}</guoling-chart>`, { assets: {} }).blocks
  const previous = read({ categories: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }],
    series: [{ id: 'x', name: '本期', values: [41] }, { id: 'y', name: '上期', values: [38, 0, 19] }] })
  const first = previous[0]
  if (first.type !== 'chart') throw Error('Expected editable chart')
  const apply = (categories: unknown[], series: unknown[]) => {
    const [block] = alignFlowBlocks(read({ categories, series }), previous, { assets: {}, packageName: () => '' }).blocks
    if (block.type !== 'chart') throw Error('Expected editable chart')
    return block.chart
  }
  const reversed = [{ name: '上期', values: [0, 38, 19] }, { name: '本期', values: [null, 41] }]
  const moved = apply(['乙', '甲'], reversed)
  expect(moved.categories.map(c => c.id)).toEqual(['b', 'a'])
  expect(moved.series.map(s => s.id)).toEqual(['y', 'x'])
  expect(moved.series.map(s => s.points.map(p => p.id))).toEqual(first.chart.series.map(s => s.points.map(p => p.id).reverse()).reverse())
  expect(moved.series.map(chartSeriesValues)).toEqual(reversed.map(s => s.values))
  const renamed = apply([{ id: 'a', label: '乙' }, { id: 'b', label: '甲' }], [{ ...reversed[0], id: 'x' }, { ...reversed[1], id: 'y' }])
  expect(renamed.categories.map(c => c.id)).toEqual(['a', 'b'])
  expect(renamed.series.map(s => s.id)).toEqual(['x', 'y'])
  const duplicate = apply(['乙', '乙'], reversed)
  expect(duplicate.categories.map(c => c.id)).not.toContain('b')
})
