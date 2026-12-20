import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { HtmlTableChart } from '../../src/renderer/documentFiles/html/HtmlTableChart'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import type { ExcelTableSource } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { useXlsxChartSources, XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { focusPathKey, officeFocus } from '../../src/renderer/workbench/officeFocus'
import { HtmlTableLinks, useTableLinks } from '../../src/renderer/workbench/xlsxTableLinks'

const path = 'C:/课程/统计.xlsx'
const location = { sheet: '一班', part: 'xl/worksheets/sheet1.xml' }
const file = { path, format: 'xlsx' }

function workbook(value: number | null, filename = path, id = 'workbook'): LessonFileTab {
  return {
    id, name: '统计.xlsx', path: filename, kind: 'spreadsheet', dirty: true, lesson: null,
    officeSnapshot: {
      bytes: new Uint8Array(), draftDirty: true, history: { undoDepth: 1, redoDepth: 0, entries: [] },
      binding: { path: filename, fileVersion: 'office-draft:updated', bindingVersion: 2 },
      inspection: { format: 'xlsx', sheets: [{ name: location.sheet, part: location.part, hiddenRows: [3],
        hiddenColumns: [{ min: 2, max: 2 }], cells: [
          { cell: 'A1', value: '项目' }, { cell: 'C1', value: '占比' }, { cell: 'D1', value: '人数' },
          { cell: 'A2', value: '甲' }, { cell: 'B2', value: '隐藏列' },
          { cell: 'C2', formula: 'D2/40', value, display: value === null ? undefined : (value * 100).toFixed(1) + '%' },
          { cell: 'D2', value: 10, display: '10 人' }, { cell: 'A3', value: '筛掉的行' },
          { cell: 'A4', value: '乙' }, { cell: 'D4', value: 0 },
        ] }] },
    },
  }
}

function mount(initial = workbook(0.25)) {
  let tabs = [initial]
  officeFocus.setOpenFiles([file], path)
  const hook = renderHook(useXlsxChartSources, { wrapper: ({ children }) =>
    <XlsxChartSourceTabs value={tabs}>{children}</XlsxChartSourceTabs> })
  return { result: hook.result, unmount: hook.unmount, update(next: LessonFileTab[]) { tabs = next; hook.rerender() } }
}

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null) })

it('imports an explicit visible rectangle, then refreshes the same range from the current workbook draft', () => {
  const { result, update } = mount()
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1' }))
  expect(result.current.sources).toEqual([])
  act(() => officeFocus.updateLocation(path, { ...location, ranges: ['A1:A2', 'D1:D2'] }))
  expect(result.current.sources).toEqual([])
  act(() => {
    officeFocus.updateLocation(path, { ...location, range: 'A1:D4' })
    officeFocus.setOpenFiles([file], null)
  })
  const source = result.current.sources[0]!
  expect(source.label).toBe('统计.xlsx · 一班!A1:D4')
  const first = result.current.read(source.id)
  expect(first).toEqual({ label: source.label, rows: [['项目', '占比', '人数'], ['甲', '25.0%', '10 人'], ['乙', '', '0']],
    coordinates: { rows: [1, 2, 4], columns: [1, 3, 4] } })
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:A2' }))
  update([workbook(0.5)])
  expect(result.current.read(source.id).rows[1][1]).toBe('50.0%')
  expect(first.rows[1][1]).toBe('25.0%')
  update([])
  expect(() => result.current.read(source.id)).toThrow('已关闭')
})

it('reopens the original range after both tabs close, without a new selection or the old tab id', () => {
  const first = mount()
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:D4' }))
  const id = first.result.current.sources[0]!.id
  first.result.current.read(id)
  first.unmount()
  officeFocus.setOpenFiles([], null)

  const reopened = workbook(0.6, 'c:\\课程\\统计.XLSX', 'reopened')
  const inspection = reopened.officeSnapshot!.inspection
  if (inspection.format !== 'xlsx') throw new Error('expected workbook')
  inspection.sheets[0].name = '改名后的班级'
  reopened.officeSnapshot!.history.sheetOrigins = [{ name: '改名后的班级', original: location.sheet }]
  inspection.sheets[0].dataValidations = [{ id: 'count', ranges: ['D2'], supported: true, enforce: true,
    rule: { kind: 'number', whole: true, minimum: 0, maximum: 40 }, message: '' }]
  const { result } = mount(reopened)
  expect(result.current.sources).toEqual([])
  const refreshed = result.current.read(id)
  expect(refreshed.label).toBe('统计.xlsx · 改名后的班级!A1:D4')
  expect(refreshed.rows[1][1]).toBe('60.0%')
  expect(result.current.trials(id)).toMatchObject([{ input: 'D2', original: 10 }])
})

it('preserves a named range when external sheet renumbering makes its source ambiguous', () => {
  const { result, update } = mount()
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:D4' }))
  const id = result.current.sources[0]!.id
  const reordered = workbook(0.7)
  const sheets = reordered.officeSnapshot!.inspection
  if (sheets.format !== 'xlsx') throw new Error('expected workbook')
  sheets.sheets[0].part = 'xl/worksheets/sheet2.xml'
  sheets.sheets.unshift({ ...sheets.sheets[0], part: location.part, name: '二班' })
  update([reordered])
  expect(() => result.current.read(id)).toThrow('两张表')
  expect(() => result.current.trials(id)).toThrow('两张表')
  act(() => officeFocus.updateLocation(path, { ...location, part: sheets.sheets[1].part, range: 'A1:D4' }))
  expect(result.current.read(result.current.sources[0]!.id).rows[1][1]).toBe('70.0%')
})

it('keeps old local links usable but never infers a rename from a recycled address', () => {
  const { result, update } = mount()
  const legacy = JSON.stringify({ path: focusPathKey(path), ...location, range: 'A1:D4' })
  expect(result.current.read(legacy).rows[1][1]).toBe('25.0%')
  const other = workbook(0.9)
  const inspection = other.officeSnapshot!.inspection
  if (inspection.format !== 'xlsx') throw new Error('expected workbook')
  inspection.sheets[0].name = '其他班级'
  update([other])
  expect(() => result.current.read(legacy)).toThrow('重新选择')
  expect(() => result.current.trials(legacy)).toThrow('重新选择')
})

it('follows a selection made after insertion back across undo, ignoring a newly inserted row at the same address', () => {
  const source = workbook(0.25)
  const original = { id: 'added', axis: 'row' as const, index: 2, count: 1, deleting: false }
  source.officeSnapshot!.history.sheetOrigins = [{ name: location.sheet, original: location.sheet, shifts: [original] }]
  const { result, update } = mount(source)
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A2:D3' }))
  const id = result.current.sources[0].id
  expect(result.current.read(id).rows[0][1]).toBe('25.0%')
  update([workbook(0.45)])
  expect(() => result.current.read(id)).toThrow('行列变更')
  const undo = workbook(0.45)
  undo.officeSnapshot!.history.sheetShifts = [{ sheet: location.sheet, type: 'insertRows', index: 2 }]
  update([undo])
  expect(result.current.read(id)).toMatchObject({ rows: [['甲', '45.0%', '10 人']], coordinates: { rows: [3] } })
  const { shifts: _missing, ...legacy } = JSON.parse(id)
  expect(() => result.current.read(JSON.stringify(legacy))).toThrow('旧选区')
  const branch = workbook(0.99)
  const snapshot = branch.officeSnapshot!
  snapshot.history.sheetOrigins = [{ name: location.sheet, original: location.sheet, shifts: [{ ...original, id: 'other' }] }]
  if (snapshot.inspection.format !== 'xlsx') throw new Error('Expected a workbook')
  snapshot.inspection.sheets[0].hiddenRows = []
  update([branch])
  expect(result.current.read(id).rows).toEqual([['筛掉的行', '', '']])
  expect(result.current.read(result.current.sources[0].id).rows[0][1]).toBe('99.0%')
})

it('still refreshes unaffected values but does not run a trial on a replacement input', () => {
  const source = workbook(0.25)
  const snapshot = source.officeSnapshot!
  if (snapshot.inspection.format !== 'xlsx') throw new Error('Expected a workbook')
  snapshot.inspection.sheets[0].dataValidations = [{ id: 'count', ranges: ['D2'], supported: true, enforce: true,
    rule: { kind: 'number', whole: true, minimum: 0, maximum: 40 }, message: '' }]
  const { result, update } = mount(source)
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:C2' }))
  const id = result.current.sources[0].id
  expect(result.current.trials(id)).toMatchObject([{ input: 'D2' }])
  snapshot.history.sheetOrigins = [{ name: location.sheet, original: location.sheet,
    shifts: [{ id: 'insert', axis: 'column', index: 4, count: 1, deleting: false }] }]
  update([source])
  expect(result.current.read(id).rows[1][1]).toBe('25.0%')
  expect(result.current.trials(id)).toEqual([])
  expect(result.current.trials(result.current.sources[0].id)).toMatchObject([{ input: 'D2' }])
})

it('does not carry an older selection through a changed sheet id or an uncertain structural merge', () => {
  const source = workbook(0.25)
  const snapshot = source.officeSnapshot!
  if (snapshot.inspection.format !== 'xlsx') throw new Error('expected workbook')
  snapshot.inspection.sheets[0].sheetId = '1'
  const { result, update } = mount(source)
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:D4' }))
  const id = result.current.sources[0].id
  snapshot.inspection.sheets[0].sheetId = '2'
  update([source])
  expect(() => result.current.read(id)).toThrow('重新选择')
  snapshot.inspection.sheets[0].sheetId = '1'
  snapshot.history.sheetHistoryBreak = 'merged'
  update([source])
  expect(() => result.current.read(id)).toThrow('重新选择')
  expect(result.current.read(result.current.sources[0].id).rows[1][1]).toBe('25.0%')
})

function enableDialog() {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    onTestFinished(() => { Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal') })
  }
}

it('offers a page range for one graduated scale but never chooses between a grid and a ruler', () => {
  enableDialog()
  const ruler = `<script>
    const topValue = 40
    bar.style.width = 22 / topValue * 100 + '%'
    line.style.left = 30 / topValue * 100 + '%'
    for (let k = 0; k <= topValue; k += 10) {
      const tick = document.createElement('i')
      tick.textContent = k
      ticks.append(tick)
    }
  </script>`
  const grid = `<style>#slots::after{width:calc(100% / var(--n))}</style>
    <div id="slots"><b id="a"></b><b id="b"></b></div><script>
    document.querySelector('#slots').style.setProperty('--n', capacity)
    document.querySelector('#a').style.width = percent(a / capacity)
    document.querySelector('#b').style.width = percent(b / capacity)
  </script>`
  for (const source of [ruler, ruler + grid, ruler + ruler.replaceAll('topValue', 'otherLimit')]) {
    const { unmount } = render(<HtmlTableChart analysis={new HtmlSourceAnalysis(source)}
      committed={{ documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
        binding: { kind: 'file', path: 'C:/example.html', bindingVersion: 1, version: '1' }, saving: false, dirty: false,
        undoDepth: 0, redoDepth: 0, recoverable: true }} />)
    fireEvent.click(screen.getByRole('button', { name: '表格作图' }))
    const range = screen.queryByRole('textbox', { name: '数值轴最大值' })
    if (source === ruler) expect(range).toHaveValue('40')
    else expect(range).toBeNull()
    unmount()
  }
})

it('reconnects a saved HTML table only on explicit choice, even when its displayed values do not change', async () => {
  enableDialog()
  const page: LessonFileTab = { id: 'tab', documentId: 'doc', path: 'C:/课程/简报.html', name: '简报.html',
    kind: 'document', dirty: false, lesson: null }
  const links = renderHook((tabs: LessonFileTab[]) => useTableLinks<ExcelTableSource>(tabs), { initialProps: [page] })
  const original = JSON.stringify({ path: focusPathKey(path), sheet: '旧表', part: location.part, range: 'A1:C2' })
  act(() => links.result.current.remember('doc', 'epoch', 'table', { label: '旧表', id: original,
    options: { headers: 1, reading: 1, category: 0, value: 1 }, rows: [['项目', '占比'], ['甲', '25.0%']] }))
  const source = '<table id="table"><tr><th>项目</th><th>占比</th></tr><tr><td>甲</td><td>25.0%</td></tr></table>'
  officeFocus.setOpenFiles([file], path)
  officeFocus.updateLocation(path, { ...location, range: 'A1:C2' })
  render(<XlsxChartSourceTabs value={[workbook(0.25)]}><HtmlTableLinks.Provider value={links.result.current}>
    <HtmlTableChart analysis={new HtmlSourceAnalysis(source)} committed={{ documentId: 'doc', epoch: 'epoch', revision: 1,
      model: { kind: 'text', source, resources: { assets: {}, components: {} } },
      binding: { kind: 'file', path: page.path, bindingVersion: 1, version: '1' }, saving: false, dirty: false,
      undoDepth: 0, redoDepth: 0, recoverable: true }} />
  </HtmlTableLinks.Provider></XlsxChartSourceTabs>)
  fireEvent.click(screen.getByRole('button', { name: '表格作图' }))
  expect(links.result.current.get('doc', 'epoch', 'table')?.id).toBe(original)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '改用「统计.xlsx · 一班!A1:C2」刷新' })) })
  expect(screen.getByRole('status')).toHaveTextContent('已更换关联选区')
  links.rerender([])
  links.rerender([{ ...page, documentId: 'reopened' }])
  expect(links.result.current.get('reopened', 'new', 'table')?.label).toBe('统计.xlsx · 一班!A1:C2')
})

it('does not follow Save As to a same-name copy even when it retains the original tab id', () => {
  const { result, update } = mount()
  act(() => officeFocus.updateLocation(path, { sheet: location.sheet, range: 'A1:D4' }))
  const id = result.current.sources[0]!.id
  result.current.read(id)
  const copy = workbook(0.1, 'C:/另存/统计.xlsx')
  update([copy])
  expect(() => result.current.read(id)).toThrow('原工作簿已关闭')
  expect(() => result.current.trials(id)).toThrow('原工作簿已关闭')
  update([copy, workbook(0.75, path, 'original-reopened')])
  expect(result.current.read(id).rows[1][1]).toBe('75.0%')
})

it('reports pending input, stale snapshots and uncalculated formulas without copying formula text', () => {
  const { result, update } = mount()
  act(() => officeFocus.updateLocation(path, { ...location, range: 'A1:D4' }))
  const id = result.current.sources[0]!.id
  update([{ ...workbook(0.25), officeInputDirty: true }])
  expect(result.current.sources[0]!.disabledReason).toContain('确认当前输入')
  expect(() => result.current.read(id)).toThrow('确认当前输入')
  update([{ ...workbook(0.25), officeStale: true }])
  expect(() => result.current.read(id)).toThrow('重新载入')
  update([workbook(null)])
  expect(() => result.current.read(id)).toThrow('一班!C2')
})
