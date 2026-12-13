// @vitest-environment node
import { expect, it } from 'vitest'
import { MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import type { ToolResult } from '../../src/shared/workbench/tools'

const binding = { path: 'D:/表格.xlsx', fileVersion: 'draft-17' }
const preview = { engine: 'print', pageCount: 3, pages: [{ page: 3, width: 990, height: 1400,
  anchors: [{ x: 48, y: 85, sheet: '二月', cell: 'C100' }] }] }
const trial = { status: 'complete', sheet: '二月', read: [{ cell: 'C100', before: 0.123, after: 0 }] }
const source = { sourceId: 'run:office:12' }
const rows = Array.from({ length: 100 }, (_, index) => ({ cell: 'C' + (index + 1),
  value: 0.123, formula: 'A' + (index + 1) + '/B' + (index + 1), display: '12.3%',
  style: { fontFamily: '微软雅黑', fontSize: 12, bold: true, background: '#333333', color: '#ff001d' } }))
const inspection = { format: 'xlsx', sheets: ['一月', '二月'].map(name => ({ name, cells: rows })) }

it('keeps the last sheet, cached value, formula, trial and proof without changing retained data or image delivery', () => {
  const result: ToolResult = { kind: 'read', data: { binding, inspection, writable: false, preview, trial }, images: [
    { kind: 'image', source: 'observation', resourceId: 'office-proof:abc', mimeType: 'image/png' },
  ] }
  expect(modelJsonBytes(result)).toBeGreaterThan(MODEL_DELIVERY_BYTES)
  const sent = modelToolResult('office.inspect', result, source)
  expect(modelJsonBytes(sent)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
  expect(sent).toMatchObject({ modelDelivery: { complete: false, source }, data: { binding, writable: false, trial, preview,
    inspection: { sheets: [{ name: '一月' }, { name: '二月', cells: expect.arrayContaining([
      { cell: 'C100', value: 0.123, formula: 'A100/B100', display: '12.3%' },
    ]) }] } } })
  expect(sent).not.toHaveProperty('images')
  expect(result.images?.[0].resourceId).toBe('office-proof:abc')
  expect(rows.at(-1)?.style.bold).toBe(true)
  expect(modelToolResult('office.inspect', sent)).toBe(sent)
})

it('keeps formulas, displays, diagnostics, charts and settlement when even plain cell records exceed the budget', () => {
  const charts = [{ name: '年报', content: { data: [0, 15] } }]
  const diagnostics = [{ code: 'formula-cache-errors', message: '1 个错误' }]
  const error = { sheet: '四月', cell: 'D99', value: '#VALUE!', error: true }
  const large = { ...inspection, diagnostics, sheets: [...inspection.sheets,
    { name: '三月', cells: rows }, { name: '四月', charts, cells: [...rows,
      { cell: 'D99', formula: 'A99+B99', value: '#VALUE!' }, { cell: 'D100', value: false },
      { cell: 'D101', value: 0, display: '—' }] }] }
  for (const saved of [true, false]) {
    const status = saved ? 'saved' : 'draft'
    const sent = modelToolResult(saved ? 'office.create' : 'office.edit', { kind: 'read', data: {
      status, saved, applied: true, binding, inspection: large, calculation: { engine: 'univer', status: 'partial', values: [error] },
    } }, source)
    expect(modelJsonBytes(sent)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    expect(sent).toMatchObject({ data: { status, saved, applied: true, binding, calculation: { status: 'partial', errors: [error] },
      inspection: { diagnostics, sheets: [{}, {}, {}, { name: '四月', charts, byCell: {
        C100: [0.123, 'A100/B100', '12.3%'], D99: ['#VALUE!', 'A99+B99'], D100: false, D101: [0, null, '—'],
      } }] } } })
  }
})

it('retains Word paragraph and table addresses, inline image metadata and restrictions', () => {
  const images = [{ index: 7, alt: '插图', part: 'word/media/image1.png', width: 280, height: 200, offset: 0 }]
  const paragraph = { index: 56, text: '末段', images, editable: false, notice: '只读' }
  const table = { index: 3, type: 'table', simple: true, rows: [[[56]]], minRowHeightsMm: [12] }
  for (const columnSizing of [undefined, { widths: Array(5000).fill(12345) }]) {
    const sent = modelToolResult('office.inspect', { kind: 'read', data: { preview, inspection: {
      format: 'docx', paragraphs: [paragraph], tables: [[['末段']]], body: [{ ...table, columnSizing, cellProperties: ['格式'.repeat(4100)] }],
    } } })
    expect(sent).toMatchObject({ data: { preview, inspection: { paragraphs: [paragraph], tables: [[['末段']]], body: [table] } } })
  }
})

it('keeps the last row, trial and page order when even repeated proof anchors would push out the content', () => {
  const anchors = Array.from({ length: 600 }, (_, index) => ({ x: 25, y: index + 30, sheet: '二月', cell: 'A' + (index + 1) }))
  const pages = [3, 1, 2].map(page => ({ page, width: 990, height: 1400, anchors }))
  const sent = modelToolResult('office.inspect', { kind: 'read', data: { binding, inspection, trial, preview: { ...preview, pages } } })
  expect(modelJsonBytes(sent)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
  expect(sent).toMatchObject({ data: { binding, trial, preview: { pageCount: 3,
    pages: pages.map(({ page }) => ({ page, anchorCount: 600, anchors: [anchors[0], anchors.at(-1)] })) },
    inspection: { sheets: [{}, { name: '二月', byCell: { C100: [0.123, 'A100/B100', '12.3%'] } }] } } })
})

it('keeps PowerPoint shape, chart point, notes and part versions, and leaves a small receipt unchanged', () => {
  const chart = { part: 'chart1.xml', partVersion: 'c', series: [{ index: 0, values: [{ index: 1, value: 0 }] }] }
  const slide = { index: 5, part: 'slide6.xml', partVersion: 'p', notes: '末页备注', notesPart: 'notes6.xml', notesVersion: 'n' }
  const shape = { shapeId: '33', kind: 'unsupported', chart, text: '末页' }
  const result = (runs: unknown[]) => ({ kind: 'read' as const, data: { inspection: { format: 'pptx',
    slides: [{ ...slide, shapes: [{ ...shape, runs }] }] } } })
  const small = result([])
  expect(modelToolResult('office.inspect', small)).toBe(small)
  expect(modelToolResult('office.inspect', result(['格式'.repeat(4100)]))).toMatchObject({
    data: { inspection: { slides: [{ ...slide, shapes: [shape] }] } } })
})
