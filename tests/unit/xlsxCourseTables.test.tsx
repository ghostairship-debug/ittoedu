// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure, refreshTableCells, sourceTables } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { XlsxChartSourceTabs, useXlsxChartSources } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { matchXlsxCoordinates, xlsxDataStart } from '../../src/shared/workbench/xlsxTableMatch'

const path = 'C:/备课/报名.xlsx', part = 'xl/worksheets/sheet1.xml'
afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.unstubAllGlobals() })

function workbook(rows: string[][], hiddenColumn = 2): LessonFileTab {
  return { id: 'wb', name: '报名.xlsx', kind: 'spreadsheet', path, dirty: true, lesson: null,
    officeSnapshot: { bytes: new Uint8Array(), draftDirty: true, history: { undoDepth: 1, redoDepth: 0, entries: [] },
      binding: { path, fileVersion: 'draft', bindingVersion: 2 },
      inspection: { format: 'xlsx', sheets: [{ name: '原表', part, hiddenColumns: [{ min: hiddenColumn, max: hiddenColumn }],
        cells: rows.flatMap((row, r) => row.map((value, c) => ({ cell: 'ABCD'[c] + (r + 1), value }))) }] } } }
}

function selection(tab: LessonFileTab, range: string) {
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range })
  let files = [tab]
  const view = renderHook(useXlsxChartSources, {
    wrapper: ({ children }) => <XlsxChartSourceTabs value={files}>{children}</XlsxChartSourceTabs>,
  })
  const id = view.result.current.sources[0].id
  return {
    id, read: () => view.result.current.read(id), trials: () => view.result.current.trials(id),
    update: (next?: LessonFileTab) => { files = next ? [next] : []; view.rerender() },
  }
}

it('offers a visible input and keeps the chart, decision and total in sync in a disconnected page', async () => {
  const tab = workbook([['班级', '旧标题'], ['甲班', '12.3%'], ['乙班', '12.3%'], ['合计', '12.3%']], 4)
  const inspection = tab.officeSnapshot!.inspection
  if (inspection.format !== 'xlsx') throw new Error('Expected a workbook')
  const sheet = inspection.sheets[0]
  sheet.cells.push({ cell: 'C3', value: 23 })
  sheet.dataValidations = [{ id: 'input', message: '', enforce: true, ranges: ['C3'], supported: true,
    rule: { kind: 'number', minimum: 23, maximum: 24, whole: true } }]
  const calculate = vi.fn(async () => ({ input: 'C3', minimum: 23, maximum: 24, original: 23, cells: [
    { cell: 'B1', values: ['暂缓', '成行'] }, { cell: 'B2', values: ['90.0%', '90.0%'] },
    { cell: 'B3', values: ['57.5%', '60.0%'] }, { cell: 'B4', values: ['68.3%', '70.0%'] },
    { cell: 'D4', values: ['隐藏', '保密'] },
  ] }))
  vi.stubGlobal('desktopAPI', { xlsxTrialSeries: calculate })
  const selected = selection(tab, 'A1:B4')
  const [choice] = selected.trials()
  expect(choice.input).toBe('C3')
  const series = await choice.calculate()
  expect(calculate).toHaveBeenCalledExactlyOnceWith({ binding: tab.officeSnapshot!.binding, range: 'A1:B4', sheet: '原表', input: 'C3' })
  const options = { category: 0, value: 1, headers: 1, reading: 3 }
  const html = insertTableFigure(new HtmlSourceAnalysis('<body><h1>报名情况</h1></body>'),
    { ...selected.read(), headers: 1 }, options, 'report', series)
  expect(html).not.toMatch(/报名\.xlsx|隐藏|保密|sheet1\.xml|旧标题|12\.3%/)
  const page = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    const doc = page.window.document, input = doc.querySelector<HTMLInputElement>('input[type=number]')!
    const result = () => [input.value, doc.querySelector('strong')?.textContent,
      doc.querySelector('#report-B3')?.textContent, doc.querySelector('output')?.textContent]
    expect(result()).toEqual(['23', '暂缓', '57.5%', '合计  68.3%'])
    input.value = '24'
    input.dispatchEvent(new page.window.Event('input'))
    await Promise.resolve()
    expect(result()).toEqual(['24', '成行', '60.0%', '合计  70.0%'])
    doc.querySelector('button')!.click()
    await Promise.resolve()
    expect(result()).toEqual(['23', '暂缓', '57.5%', '合计  68.3%'])
  } finally { page.window.close() }
})

it('refreshes only the original visible cells after an Excel sort and preserves a hand-edited percentage', () => {
  const selected = selection(workbook([['班级', '隐藏列', '达成', '人数'], ['甲', '隐私', '40%', '20'], ['乙', '', '70%', '30']]), 'A1:D3')
  const options = { category: 0, value: 1, headers: 1, reading: 1 }
  const base = { id: selected.id, ...selected.read(), options }
  expect(base.label).toBe('报名.xlsx · 原表!A1:D3')
  expect(base.coordinates.columns).toEqual([1, 3, 4])
  const source = insertTableFigure(new HtmlSourceAnalysis(''), { ...base, headers: 1 }, options, 'chosen')
  expect(source).not.toMatch(/隐私|隐藏列|报名\.xlsx|sheet1\.xml/)
  const manual = new HtmlSourceAnalysis(source.replace('>70%</td>', '>42%</td>'))
  selected.update(workbook([['班级', '隐藏列', '达成', '人数'], ['乙', '', '90%', '99'], ['甲', '', '60%', '20']]))
  const incoming = selected.read()
  const next = refreshTableCells(manual, sourceTables(manual)[0], base, incoming.rows, incoming.coordinates)
  expect(next.conflicts).toEqual(['第 3 行第 2 列'])
  expect(sourceTables(new HtmlSourceAnalysis(next.source))[0].rows).toEqual([
    ['班级', '达成', '人数'], ['甲', '60%', '20'], ['乙', '42%', '99'],
  ])
  const repeated = refreshTableCells(manual, sourceTables(manual)[0], base,
    [...incoming.rows, ['乙', '55%', '100']], { ...incoming.coordinates, rows: [1, 2, 3, 4] })
  expect(repeated.conflicts).toContain('分类“乙”重复')
  expect(repeated.rows[2]).toEqual(base.rows[2])
  expect(repeated.rows[1][1]).toBe('60%')
  selected.update()
  expect(selected.read).toThrow('原工作簿已关闭')
})

it('never substitutes a different visible column for an original headerless selection', () => {
  const rows = [['甲', '18', '88'], ['乙', '20', '90']]
  const selected = selection(workbook(rows, 2), 'A1:C2')
  const options = { category: 0, value: 1, headers: 0, reading: 1 }
  const base = { id: selected.id, ...selected.read(), options }
  expect(base.rows).toEqual([['甲', '88'], ['乙', '90']])
  const original = insertTableFigure(new HtmlSourceAnalysis(''), { ...base, headers: 0 }, options, 'chosen')
  selected.update(workbook(rows, 3))
  const next = selected.read(), source = new HtmlSourceAnalysis(original)
  const after = refreshTableCells(source, sourceTables(source)[0], base, next.rows, next.coordinates)
  expect(after.conflicts).toEqual([expect.stringContaining('C 列已隐藏')])
  expect(after.source).toBe(original)
})

it('retains the original worksheet rows across filters and rejects a hidden header', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ['', '', ['','','','成绩','18','88','90'][i]])
  const hidden = (row: number) => {
    const tab = workbook(rows)
    const inspection = tab.officeSnapshot!.inspection
    if (inspection.format !== 'xlsx') throw new Error('缺少工作簿')
    inspection.sheets[0].hiddenRows = [row]
    return tab
  }
  const selected = selection(hidden(5), 'C4:C7')
  const base = selected.read()
  expect(base.rows).toEqual([['成绩'], ['88'], ['90']])
  selected.update(hidden(6))
  const next = selected.read(), conflicts = new Set<string>()
  expect(matchXlsxCoordinates('行', base.coordinates.rows, next.coordinates.rows, conflicts)).toEqual([
    { target: 0, source: 0 }, undefined, { target: 2, source: 2 },
  ])
  expect([...conflicts]).toEqual([expect.stringContaining('6 行已隐藏')])
  selected.update(hidden(4))
  expect(() => xlsxDataStart(1, base.coordinates, selected.read().coordinates)).toThrow('原表头第 4 行')
})
