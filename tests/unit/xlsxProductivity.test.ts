// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { validateOfficePackageChanges } from '../../src/main/workbench/office/officeNativeDependencies'
import { rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import {
  crossSummary, findCells, indexWorksheet, quickFormula, replaceTextCells, selectionStats, summaryEdits, type SheetEdit, type Worksheet,
} from '../../src/renderer/documentFiles/office/xlsxProductivity'

const name = "区域 '甲' & 乙"
const create = async () => (await applyOfficeContent(undefined, {
  operation: 'create', format: 'xlsx', sheets: [
    { name, rows: [['地区', '金额', '订单'], ['上海', 12, 2], ['杭州', 9, 1], ['上海', 6, 1]] },
    { name: '交叉汇总', rows: [['原件']] },
  ],
})).bytes
const edit = (source: Uint8Array, edits: SheetEdit[]) => applyOfficeContent(source, { operation: 'edit', format: 'xlsx', edits })
function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(Uint8Array.from(bytes), 'xlsx')
  if (result.format !== 'xlsx') throw new Error('Expected XLSX')
  return result.sheets
}

describe('worksheet-native analysis and editing', () => {
  it('appends five real drawing charts, preserves existing parts, escapes labels and tracks worksheet changes after reopen', async () => {
    let source = await create()
    const title = '样本 <金额> & 销量'
    for (const kind of ['column', 'bar', 'line', 'pie', 'donut'] as const) {
      const before = unzipSync(source)
      const result = await edit(source, [{ type: 'chartAdd', sheet: name, title, range: ['pie', 'donut'].includes(kind) ? 'A1:B4' : 'A1:C4', kind, dataLabels: true }])
      validateOfficePackageChanges(source, result.bytes, result.changedParts)
      expect(result.calculation).toBeUndefined()
      const after = unzipSync(result.bytes)
      for (const key of Object.keys(before).filter(key => /^xl\/charts\//.test(key) || /sheet2.xml$/.test(key))) expect(after[key]).toEqual(before[key])
      source = result.bytes
    }
    const charts = inspect(source)[0].charts!
    const delivered = new OfficePackage(source), chartNS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
    expect(charts.map(item => item.content?.chartType)).toEqual(['bar', 'bar', 'line', 'pie', 'donut'])
    expect(new Set(charts.map(item => item.id)).size).toBe(5)
    expect(new Set(charts.map(item => item.anchor?.fromCell)).size).toBe(5)
    expect(charts[1].content?.style).toMatchObject({ barDirection: 'horizontal', showDataLabels: true })
    for (const chart of charts) {
      expect(chart.status).toBe('ready')
      expect(chart.content?.title).toBe(title)
      // In Calc, omitted label flags can print the full category and series beside each value.
      const xml = delivered.xml(chart.chartPart!)
      const legend = descendants(xml, chartNS, 'legend')[0]
      expect(children(legend, chartNS, 'overlay')[0]?.getAttribute('val')).toBe('0')
      const axes = ['catAx', 'valAx'].flatMap(tag => descendants(xml, chartNS, tag))
      const round = ['pie', 'donut'].includes(chart.content!.chartType)
      expect(axes.map(axis => children(axis, chartNS, 'delete')[0]?.getAttribute('val'))).toEqual(round ? [] : ['0', '0'])
      const labels = descendants(xml, chartNS, 'dLbls')[0]
      expect(Object.fromEntries(children(labels, chartNS, '*').map(node => [node.localName, node.getAttribute('val')]))).toMatchObject({
        showLegendKey: '0', showVal: '1', showCatName: '0', showSerName: '0', showPercent: '0', showBubbleSize: '0',
      })
      expect(chart.sources).toContainEqual(expect.objectContaining({ role: 'values', formula: "'区域 ''甲'' & 乙'!$B$2:$B$4" }))
    }
    const changed = await edit(source, [{ sheet: name, cell: 'B2', value: 107 }])
    expect(inspect(changed.bytes)[0].charts?.every(item => item.content?.series[0].points[0].value === 107)).toBe(true)
  })

  it('rejects incompatible data, protected drawings and invalid geometry before publishing bytes', async () => {
    const source = await create()
    const chart = { type: 'chartAdd', sheet: name, range: 'A1:B4', kind: 'pie' } as const
    await expect(edit(source, [{ ...chart, range: 'A1:C4' }])).rejects.toThrow('一列数值')
    await expect(edit(source, [{ ...chart, range: 'A1:B202' }])).rejects.toThrow('200')
    await expect(edit(source, [{ sheet: name, cell: 'B2', value: -1 }, chart])).rejects.toThrow('负值')
    await expect(edit(source, [{ sheet: name, cell: 'B3', value: 'bad' }, chart])).rejects.toThrow('非数值')
    const pkg = new OfficePackage(source), part = 'xl/worksheets/sheet1.xml', doc = pkg.xml(part)
    const protection = doc.createElementNS(NS.sheet, 'sheetProtection')
    protection.setAttribute('sheet', '1'); protection.setAttribute('objects', '1')
    doc.documentElement.appendChild(protection); pkg.write(part)
    await expect(edit(pkg.save(), [chart])).rejects.toThrow('受保护')
    expect(inspect(source)[0].charts).toBeUndefined()
  })

  it('writes batches in coordinate order, respects structural boundaries and compiles distinct inherited styles exactly once per variant', async () => {
    const source = await create()
    const result = await edit(source, [
      { sheet: name, cell: 'G18', value: 'tail' }, { sheet: name, cell: 'C9', value: 4 }, { sheet: name, cell: 'A9', value: 3 },
      { sheet: name, cell: 'B9', value: 1 }, { sheet: name, cell: 'B9', value: 7 },
      { type: 'insertRows', sheet: name, index: 9, count: 1 }, { sheet: name, cell: 'A9', value: 'new' },
      { type: 'rangeStyle', sheet: name, range: 'B10', style: { italic: true } },
      { type: 'rangeStyle', sheet: name, range: 'A9:C20', style: { bold: true, border: { preset: 'outside' } } },
    ])
    const pkg = new OfficePackage(result.bytes), sheet = pkg.xml('xl/worksheets/sheet1.xml')
    const row = descendants(sheet, NS.sheet, 'row').find(r => r.getAttribute('r') === '10')!
    expect(children(row, NS.sheet, 'c').map(c => c.getAttribute('r'))).toEqual(['A10', 'B10', 'C10'])
    expect(descendants(sheet, NS.sheet, 'dimension')[0].getAttribute('ref')).toBe('A1:G20')
    const { cells } = indexWorksheet(inspect(result.bytes)[0])
    expect(cells.get('B10')).toMatchObject({ value: 7, style: { italic: true, bold: true } })
    expect(cells.get('B11')?.style?.italic).not.toBe(true)
    expect(cells.get('A9')).toMatchObject({ value: 'new', style: { border: { top: { style: 'thin' }, left: { style: 'thin' } } } })
    expect(cells.get('B19')?.style?.border).toBeUndefined()
    expect(cells.get('G19')?.value).toBe('tail')
    await expect(edit(source, [
      { type: 'mergeCells', sheet: name, range: 'D1:F2' },
      { sheet: name, cell: 'B2', value: 11 }, { sheet: name, cell: 'E1', value: 2 },
    ])).rejects.toThrow('左上角')
    expect(indexWorksheet(inspect(source)[0]).cells.get('B2')?.value).toBe(12)
  })

  it('inserts linked quick formulas only into free targets and summarizes visible groups without overwriting the old report', async () => {
    const source = await create(), sheet = inspect(source)[0], index = indexWorksheet(sheet)
    const formula = quickFormula(sheet, index.cells, rangeBetween('B5'), 'SUM')
    expect(formula).toMatchObject({ cell: 'B5', value: { formula: 'SUM(B2:B4)' } })
    expect(quickFormula(sheet, index.cells, rangeBetween('B2', 'C2'), 'AVERAGE')).toMatchObject({ cell: 'D2', value: { formula: 'AVERAGE(B2:C2)' } })
    expect(() => quickFormula(sheet, index.cells, rangeBetween('B2', 'B3'), 'SUM')).toThrow('已有内容')
    const area = rangeBetween('A1', 'C4')
    const rows = crossSummary({ ...sheet, hiddenRows: [3] }, index.cells, area, 1, 3, 2, 'sum')
    expect(rows).toEqual([['地区', '2', '1'], ['上海', 12, 6]])
    expect(crossSummary(sheet, index.cells, area, 1, 0, 2, 'average')).toEqual([['地区', '平均值 · 金额'], ['上海', 9], ['杭州', 9]])
    const report = summaryEdits(rows, [name, '交叉汇总'])
    const result = await edit(source, [formula, ...report.edits])
    const all = inspect(result.bytes)
    expect(result.calculation?.status).toBe('complete')
    expect(indexWorksheet(all[0]).cells.get('B5')?.value).toBe(27)
    expect(all[1].cells[0].value).toBe('原件')
    expect(all[2].name).toBe('交叉汇总 2')
    expect(all[2].cells.map(cell => cell.value)).toEqual(rows.flat())
    expect(all[2].cells[0].style?.bold).toBe(true)
    expect(selectionStats(index.cells, ['A1:XFD1048576'], new Set([3]))).toContain('求和 21')
  })

  it('finds literal values or formulas, retaining typed values, leading equals signs and the exact union of visible areas', async () => {
    const sheet: Worksheet = { name, hiddenRows: [4], cells: [
      { cell: 'A1', value: 'A.[a' }, { cell: 'B1', value: 'A.[a' }, { cell: 'A2', value: 'a.[A' },
      { cell: 'A3', value: 'A.[a', formula: '"A.[a"' }, { cell: 'A4', value: 'A.[a' }, { cell: 'A5', value: 23 },
    ] }
    const query = { text: 'a.[a', caseSensitive: false, exact: true, formulas: false }
    const hits = findCells([sheet], query, ['A1:A2', 'A3:A5'])
    expect(hits.map(hit => hit.cell)).toEqual(['A1', 'A2', 'A3'])
    const changes = replaceTextCells(hits, query, '=1+$&')
    expect(() => replaceTextCells(hits, { ...query, text: 'a', exact: false }, 'x'.repeat(20000))).toThrow('32,767')
    expect(changes).toEqual([{ sheet: name, cell: 'A1', value: '=1+$&' }, { sheet: name, cell: 'A2', value: '=1+$&' }])
    const formulas = findCells([sheet], { ...query, formulas: true, exact: false })
    expect(formulas).toHaveLength(1)
    expect(formulas[0].replaceable).toBe(false)
    expect(findCells([sheet], { ...query, text: '23' })[0].replaceable).toBe(false)
    const result = await edit(await create(), changes)
    expect(indexWorksheet(inspect(result.bytes)[0]).cells.get('A1')?.value).toBe('=1+$&')
  })
})
