import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useXlsxChartSources, XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'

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
