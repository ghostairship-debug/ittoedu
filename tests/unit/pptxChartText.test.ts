// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { composeChartText } from '../../src/main/workbench/office/officeChartFacts'
import { rememberOfficeTargets, resolveOfficeEdit, type OfficeTargets } from '../../src/main/workbench/office/resolveOfficeEdit'
import { officeAgentEditContentSchema, type OfficeRequest } from '../../src/shared/workbench/officeFiles'

const deck: OfficeRequest<'pptx', 'create'> = { format: 'pptx', operation: 'create', chartText: true, slides: [
  { title: '现场', chart: { type: 'column', categories: ['甲', '乙', '丙', '丁'], series: [{ name: 'A.1', values: [4, 0, 1, 3] }] } },
  { title: '{{A.1.count}} 次', body: ['{{A.1.min}} 到 {{A.1.max}}', '均值 {{A.1.mean}}'],
    notes: '相加为 {{A.1.sum}}，乙 {{A.1[乙]}}，首项 {{A.1[1]}}，变化 {{A.1.delta}}',
    highlights: [{ value: '{{A.1.median}} 秒' }] },
] }

function read(bytes: Uint8Array) {
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw Error('format')
  return inspection
}
it('uses the same observations for every reference and keeps ordinary prose editable', async () => {
  const result = await applyOfficeContent(undefined, deck)
  const inspection = read(result.bytes)
  const { shapes, notes } = inspection.slides[1]
  expect(result.diagnostics).toEqual([])
  expect(shapes.map(item => item.text)).toEqual(expect.arrayContaining(['4 次', '0 到 4\n均值 2', '2 秒']))
  expect(notes).toBe('相加为 8，乙 0，首项 4，变化 -1')
  expect(inspection.slides[0].shapes.find(s => s.chart)!.chart!.series[0].categories).toEqual(['甲', '乙', '丙', '丁'])
  const observed: OfficeTargets = {}
  rememberOfficeTargets(observed, inspection)
  const edits = await resolveOfficeEdit(officeAgentEditContentSchema.parse({ format: 'pptx', chartText: true, edits: [
    { type: 'notes', slide: 1, text: '现在共 {{A.1.sum}}，甲 {{A.1[甲]}}，首项 {{A.1[1]}}，最低 {{A.1.minLabel}}，最高 {{A.1.maxLabel}}，变化 {{A.1.delta}}' },
    { type: 'text', slide: 1, shapeId: shapes.find(s => s.name === 'highlight-1')!.shapeId, text: '{{A.1.median}} 秒' },
    { type: 'chartValue', slide: 0, shapeId: inspection.slides[0].shapes.find(s => s.chart)!.shapeId,
      series: 0, point: 0, value: 0 },
  ] }), observed.slides)
  if (edits.format !== 'pptx') throw Error('format')
  const update = await applyOfficeContent(result.bytes, { operation: 'edit', ...edits })
  const changed = read(update.bytes).slides[1]
  expect(update.diagnostics).toEqual([])
  expect(changed.notes).toBe('现在共 4，甲 0，首项 0，最低 甲、乙，最高 丁，变化 3')
  expect(changed.shapes.find(s => s.name === 'highlight-1')!.text).toBe('0.5 秒')
  expect(changed.shapes.find(s => s.name === 'body')!.text).toBe('0 到 4\n均值 2')
})
it('does not interpret literal braces without opt-in, and reports ambiguous fields without discarding slides', async () => {
  const raw = await applyOfficeContent(undefined, { ...deck, chartText: false })
  expect(read(raw.bytes).slides[1].notes).toBe(deck.slides[1].notes)
  const issue = await applyOfficeContent(undefined, { ...deck, slides: [deck.slides[0], deck.slides[0],
    { title: '{{A.1.mean}} {{未提供.sum}}' }] })
  expect(issue.diagnostics).toHaveLength(2)
  expect(issue.diagnostics[0]).toMatchObject({ code: 'unresolved-chart-text', location: 'slide 2' })
  expect(read(issue.bytes).slides[2].shapes.some(shape => shape.text === '{{A.1.mean}} {{未提供.sum}}')).toBe(true)
})
it('fills a positioned label without changing its layout or the authored input', () => {
  const label = { text: '{{A.1.maxLabel}} {{A.1[甲]}} 秒', x: 40, y: 50, w: 160, h: 60, bold: true }
  const pages = composeChartText({ ...deck, slides: [{ title: '最高', labels: [label] }, deck.slides[0]] }, [])
  expect(pages[0].labels).toEqual([{ ...label, text: '甲 4 秒' }])
  expect(label.text).toContain('{{A.1[甲]}}')
})
it('keeps tied categories in chart order and preserves only the ambiguous or absent references', async () => {
  const result = await applyOfficeContent(undefined, { ...deck, slides: [
    { title: '结论', notes: '{{值.maxLabel}}，{{值[2025]}}，{{值[同名]}}，{{值[2]}}，{{值[0]}}，{{值[5]}}，{{值[缺]}}' },
    { title: '记录', chart: { type: 'line', categories: ['早.班', '同名', '同名', '2025'],
      series: [{ name: '值', values: [7, 1, 2, 7] }] } },
  ] })
  expect(read(result.bytes).slides[0].notes).toBe('早.班、2025，7，{{值[同名]}}，1，{{值[0]}}，{{值[5]}}，{{值[缺]}}')
  expect(result.diagnostics).toHaveLength(4)
  for (const issue of result.diagnostics) expect(issue).toMatchObject({ code: 'unresolved-chart-text', location: 'slide 0' })
})
