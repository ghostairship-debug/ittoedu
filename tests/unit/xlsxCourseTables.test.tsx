import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { bindTableTrial, setTableTrial } from '../../src/core/course/tableTrial'
import { editTableData } from '../../src/components/table/edit'
import { chartDataSchema } from '../../src/components/chart/data'
import { createTableContentData } from '../../src/components/table/content'
import { parseTableData } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { planXlsxTableRefresh, refreshTableTrial } from '../../src/renderer/composition/xlsxTableRefresh'
import { XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ElementsTab } from '../../src/renderer/ui/ElementsTab'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { plainDocumentText } from '../../src/shared/document/content'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const path = 'C:/备课/报名.xlsx', part = 'xl/worksheets/sheet1.xml'
const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().courseBridge.dispose(); officeFocus.setOpenFiles([], null) })

function workbook(rows: string[][], hiddenColumn = 2): LessonFileTab {
  return { id: 'wb', name: '报名.xlsx', kind: 'spreadsheet', path, dirty: true, lesson: null,
    officeSnapshot: { bytes: new Uint8Array(), draftDirty: true, history: { undoDepth: 1, redoDepth: 0, entries: [] },
      binding: { path, fileVersion: 'draft', bindingVersion: 2 },
      inspection: { format: 'xlsx', sheets: [{ name: '原表', part, hiddenColumns: [{ min: hiddenColumn, max: hiddenColumn }],
        cells: rows.flatMap((row, r) => row.map((value, c) => ({ cell: 'ABCD'[c] + (r + 1), value }))) }] } } }
}
function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}
function panels(tabs: LessonFileTab[]) {
  return <XlsxChartSourceTabs value={tabs}><XlsxCourseTables>
    <ElementsTab onAddImage={() => {}} /><Inspector />
  </XlsxCourseTables></XlsxChartSourceTabs>
}
const click = (name: string) => act(async () => {
  fireEvent.click(screen.getByRole('button', { name }))
  await store().courseBridge.drain()
})
const input = (r: number, c: number) => screen.getByLabelText(`单元格 第 ${r} 行，第 ${c} 列`)

it('binds an explicit workbook input in GLX, follows it in one undoable operation and publishes only the selected values', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await store().connectCourseDocuments(host.api)
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'A1:B4' })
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
  try {
    const view = render(panels([tab]))
    const option = screen.getByLabelText('工程试算')
    expect(option).toHaveValue('')
    fireEvent.change(option, { target: { value: 'C3' } })
    await click('从 Excel 选区插入表格')
    expect(calculate).toHaveBeenCalledOnce()
    const id = store().courseView.selectedInstanceId!
    const project = () => host.model().project
    expect(input(1, 2)).toHaveValue('暂缓')
    await click('从原选区刷新')
    expect(calculate).toHaveBeenCalledTimes(2)
    await click('生成柱图')
    const chart = store().courseView.selectedInstanceId!
    const select = () => act(() => store().selectNode(id))
    select()
    fireEvent.focus(input(4, 2))
    fireEvent.blur(input(4, 2))
    await click('生成读数')
    const readout = store().courseView.selectedInstanceId!
    select()
    view.rerender(panels([]))
    const verify = (next: boolean) => {
      expect(input(1, 2)).toHaveValue(next ? '成行' : '暂缓')
      const data = chartDataSchema.parse(project().instances[chart].data)
      expect(data.title).not.toContain('暂缓')
      expect(data.series[0].points.map(point => point.value)).toEqual(next ? [90, 60, 70] : [90, 57.5, 68.3])
      expect(plainDocumentText(textComponentDataSchema.parse(project().instances[readout].data).content)).toBe(next ? '70.0%' : '68.3%')
    }
    const depth = host.first.read().undoDepth
    await act(async () => {
      fireEvent.change(screen.getByLabelText('试算输入 C3'), { target: { value: '24' } })
      await store().courseBridge.drain()
    })
    expect(host.first.read().undoDepth).toBe(depth + 1)
    verify(true)
    await act(async () => { await store().courseBridge.undo() })
    verify(false)
    await act(async () => { await store().courseBridge.redo() })
    verify(true)
    await act(async () => { await host.api.save(host.first.documentId, 'trial.glx') })
    const saved = await host.driver.load(host.disk.get('trial.glx')!)
    if (saved.kind !== 'course-v10') throw new Error('Expected a course')
    expect(JSON.stringify(saved.project)).not.toMatch(/报名\.xlsx|隐藏|保密|sheet1\.xml/)
    const table = parseTableData(saved.project.instances[id].data)
    expect(table.trial?.value).toBe(24)
    expect(setTableTrial(table, 23).rows[3].cells[1].text).toBe('68.3%')
    const { payload } = await buildPublishedCourseV3({ project: saved.project, assetBytes: {}, componentFiles: {} })
    expect(payload.instances[id].data).not.toHaveProperty('trial')
    expect(parseTableData(payload.instances[id].data).rows[3].cells[1].text).toBe('70.0%')
    await click('恢复原值 23')
    verify(false)
    await click('解除试算')
    expect(screen.queryByLabelText('试算输入 C3')).toBeNull()
    verify(false)
  } finally { vi.unstubAllGlobals() }
}, 20000)

async function change(cell: HTMLElement, value: string) {
  fireEvent.focus(cell)
  fireEvent.change(cell, { target: { value } })
  await act(async () => { fireEvent.blur(cell); await store().drainCourseDocument() })
}

it('keeps the other assumptions consistent with the chosen input and refreshes them with newly calculated outputs', () => {
  const rows = [['班级', '人数', '已报名', '报名率'], ['乙', '40', '23', '57.5%']]
  const coordinates = { rows: [1, 3], columns: [1, 2, 3, 9] }
  const series = { input: 'C3', original: 23, minimum: 23, maximum: 24, cells: [
    { cell: 'C3', values: ['23', '24'] }, { cell: 'I3', values: ['57.5%', '60.0%'] },
  ] }
  const plain = createTableContentData({ rows, headerRowCount: 1 })
  const table = bindTableTrial(plain, { coordinates, series })
  const cellId = table.rows[1].cells[1].id
  const edit = { kind: 'cell-text' as const, cellId, text: '50' }
  expect(() => editTableData(table, edit)).toThrow('固定')
  expect(() => editTableData(plain, edit)).not.toThrow()
  expect(() => editTableData(setTableTrial(table, null), edit)).not.toThrow()
  const chosen = setTableTrial(table, 24)
  const base = { id: 'wb', label: '原表', rows, coordinates, header: true, cellIds: table.rows.map(row => row.cells.map(cell => cell.id)) }
  const incoming = { coordinates, rows: [rows[0], ['乙', '50', '23', '46.0%']] }
  const refreshed = refreshTableTrial(chosen, base, incoming, {
    ...series, cells: [series.cells[0], { cell: 'I3', values: ['46.0%', '48.0%'] }],
  })
  expect(refreshed.rows[1].cells.map(cell => cell.text)).toEqual(['乙', '50', '24', '48.0%'])
  expect(chosen.rows[1].cells.map(cell => cell.text)).toEqual(['乙', '40', '24', '60.0%'])
  expect(() => refreshTableTrial(chosen, base, { ...incoming, rows: [rows[0], ['甲', '50', '23', '46.0%']] }, series)).toThrow('冲突')
})

it('imports a visible workbook selection, refreshes the original range once and preserves local edits and linked outputs', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await store().connectCourseDocuments(host.api)
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'A1:D3' })
  const view = render(panels([workbook([['班级', '隐藏列', '达成', '人数'], ['甲', '隐私', '40%', '20'], ['乙', '', '70%', '30']])]))
  expect(screen.getByLabelText('Excel 选区')).toHaveTextContent('报名.xlsx · 原表!A1:D3')
  await click('从 Excel 选区插入表格')
  const tableId = store().courseView.selectedInstanceId!
  const selectTable = () => act(() => store().selectNode(tableId))
  const initial = parseTableData(host.model().project.instances[tableId].data)
  expect(initial.headerRowCount).toBe(1)
  expect(initial.columns).toHaveLength(3)
  expect(input(2, 2)).toHaveValue('40%')
  await click('生成柱图')
  const chart = store().courseView.selectedInstanceId!
  selectTable()
  fireEvent.focus(input(2, 2))
  fireEvent.blur(input(2, 2))
  await click('生成读数')
  const readout = store().courseView.selectedInstanceId!
  selectTable()
  await change(input(2, 1), '甲班')
  await change(input(3, 2), '42%')
  act(() => officeFocus.updateLocation(path, { sheet: '原表', part, range: 'C3' }))
  view.rerender(panels([workbook([['班级', '', '人数', '达成'], ['乙', '', '99', '55%'], ['甲', '', '29', '60%']])]))
  const depth = host.first.read().undoDepth
  await click('从原选区刷新')
  expect(await screen.findByText(/第 3 行第 2 列已手改/)).toBeVisible()
  expect(host.first.read().undoDepth).toBe(depth + 1)
  expect(input(2, 1)).toHaveValue('甲班')
  expect(input(2, 2)).toHaveValue('60%')
  expect(input(3, 2)).toHaveValue('42%')
  expect(input(3, 3)).toHaveValue('99')
  const points = () => chartDataSchema.parse(host.model().project.instances[chart].data).series[0].points.map(p => p.value)
  const value = () => plainDocumentText(textComponentDataSchema.parse(host.model().project.instances[readout].data).content)
  expect(points()).toEqual([60, 42])
  expect(value()).toBe('60%')
  await act(async () => { await host.api.save(host.first.documentId, 'result.glx') })
  const saved = await host.driver.load(host.disk.get('result.glx')!)
  if (saved.kind !== 'course-v10') throw new Error('缺少课程')
  expect(JSON.stringify(saved.project)).not.toMatch(/报名\.xlsx|隐私|隐藏列|sheet1\.xml/)
  const retained = parseTableData(saved.project.instances[tableId].data).rows[1].cells[1]
  expect(retained).toMatchObject({ id: initial.rows[1].cells[1].id, text: '60%' })
  view.rerender(panels([]))
  await click('从原选区刷新')
  expect(await screen.findByText(/原工作簿已关闭/)).toBeVisible()
  await act(async () => { await store().courseBridge.undo() })
  expect(points()).toEqual([40, 42])
  expect(value()).toBe('40%')
})

it('does not substitute another visible column after importing a headerless selection', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await store().connectCourseDocuments(host.api)
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'A1:C2' })
  const data = [['甲', '18', '88'], ['乙', '20', '90']]
  const view = render(panels([workbook(data, 2)]))
  fireEvent.click(screen.getByLabelText('首行是表头'))
  await click('从 Excel 选区插入表格')
  expect(input(1, 2)).toHaveValue('88')
  const depth = host.first.read().undoDepth
  view.rerender(panels([workbook(data, 3)]))
  await click('从原选区刷新')
  expect(await screen.findByText(/C 列已隐藏/)).toBeVisible()
  expect(input(1, 2)).toHaveValue('88')
  expect(input(2, 2)).toHaveValue('90')
  expect(host.first.read().undoDepth).toBe(depth)
})

it('only refreshes the original worksheet rows for a single column with different filtered rows', () => {
  const rows = [['成绩'], ['88'], ['90']]
  const table = createTableContentData({ rows, headerRowCount: 1 })
  const origin = { id: 'original', label: '选区', rows, header: true, cellIds: table.rows.map(row => row.cells.map(c => c.id)),
    coordinates: { rows: [4, 6, 7], columns: [3] } }
  const result = planXlsxTableRefresh('table', table, origin, [['成绩'], ['18'], ['91']], { rows: [4, 5, 7], columns: [3] })
  expect(result.rows).toEqual([['成绩'], ['88'], ['91']])
  expect(result.conflicts).toEqual([expect.stringContaining('6 行已隐藏')])
  expect(result.edits).toEqual([{ type: 'data.set', instanceId: 'table', path: ['rows', '2', 'cells', '0', 'text'], value: '91' }])
  expect(() => planXlsxTableRefresh('table', table, origin, [['18'], ['91']], { rows: [5, 7], columns: [3] })).toThrow('原表头第 4 行')
})

it('targets retained cell IDs after native sorting, skipping ambiguous records instead of guessing their position', () => {
  const rows = [['名称', '数量'], ['甲', '1'], ['乙', '2']]
  const table = createTableContentData({ rows, headerRowCount: 1 })
  const origin = { id: 'original', label: '选区', rows, header: true, cellIds: table.rows.map(row => row.cells.map(c => c.id)) }
  table.rows = [table.rows[0], table.rows[2], table.rows[1]]
  const result = planXlsxTableRefresh('table', table, origin, [['名称', '数量'], ['甲', '3'], ['乙', '4'], ['乙', '5']])
  expect(result.edits).toEqual([{ type: 'data.set', instanceId: 'table', path: ['rows', '2', 'cells', '1', 'text'], value: '3' }])
  expect(result.conflicts).toContain('分类“乙”重复')
})
