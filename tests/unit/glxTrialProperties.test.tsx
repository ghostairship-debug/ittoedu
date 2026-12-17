// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { applyTrialFieldEdit, readTrialAuthorField, rebaseTrialPatch } from '../../src/core/course/trialAuthorField'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { XlsxChartSourceTabs } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { ComponentAuthorField } from '../../src/shared/contracts/component-platform/runtime'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { readGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { createProfessionalTrialFigure } from '../../src/renderer/documentFiles/html/professionalTrialFigure'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); officeFocus.setOpenFiles([], null); vi.unstubAllGlobals() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('edits one embedded trial from the selected field or program, preserving other content and history', async () => {
  const source = insertTableFigure(new HtmlSourceAnalysis('<!doctype html><body></body>'), {
    label: '报名.xlsx · 原表!H1:I4', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
  }, { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', {
    input: 'C3', minimum: 23, maximum: 24, original: 23, cells: [
      { cell: 'I1', values: ['暂缓', '成行'] }, { cell: 'I2', values: ['90.0%', '90.0%'] },
      { cell: 'I3', values: ['57.5%', '60.0%'] }, { cell: 'I4', values: ['68.3%', '70.0%'] },
    ],
  })
  const outer = '<h1>手改标题</h1><iframe srcdoc="其他说明"></iframe>'
  const html = outer + '<iframe srcdoc="' + source.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'
  const project = createBlankCourseProjectV10('图表试算')
  project.definitions = { program: { id: 'program', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' } } }
  project.instances = { program: { id: 'program', definitionId: 'program', data: { html } } }
  project.rootIds = ['program']; project.entry = { rootInstanceId: 'program' }
  const host = await createV10StoreHost(project, undefined, false)
  const current = () => (host.model().project.instances.program!.data as { html: string }).html
  await state().connectCourseDocuments(host.api)
  const bridge = state().courseBridge
  const select = (path: string) => bridge.selectAuthorSpot(host.first.documentId, {
    id: 'live', authorKey: 'title', kind: 'text', instanceId: 'program', mountGeneration: 1,
    initialValue: '乙班', scope: { 'document:path': path },
    binding: { kind: 'dom', path: [{ tag: 'td', index: 0 }], baseline: '乙班', textIndex: 0 },
    localBounds: { width: 48, height: 20, transform: [1, 0, 0, 1, 0, 0] },
  })
  select('pending:0:note')
  render(<Inspector />)
  expect(screen.queryByTestId('glx-trial-properties')).toBeNull()
  act(() => select('pending:1:report'))
  expect(screen.getByTestId('glx-trial-source')).toHaveTextContent('H1:I4')
  await act(async () => {
    fireEvent.change(screen.getByRole('combobox', { name: '试算输入 C3' }), { target: { value: '24' } })
    await state().drainCourseDocument()
  })
  const moved = current()
  expect(moved.startsWith(outer)).toBe(true)
  expect(readGlxTrialFigure(moved, 'key:report')).toMatchObject({ value: 24, original: 23 })
  act(() => bridge.selectInstance(host.first.documentId, 'program'))
  const color = screen.getByLabelText('强调颜色')
  fireEvent.change(color, { target: { value: '#305eaf' } })
  await act(async () => { fireEvent.blur(color); await state().drainCourseDocument() })
  expect(readGlxTrialFigure(current(), '')).toMatchObject({ value: 24, accent: '#305eaf' })
  expect(host.first.read().undoDepth).toBe(2)
  await act(async () => { await state().undo(); await state().drainCourseDocument() })
  expect(current()).toBe(moved)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '恢复原值 23' }))
    await state().drainCourseDocument()
  })
  expect(readGlxTrialFigure(current(), '')?.value).toBe(23)
})

it.each(['chart', 'data'])('refreshes the linked %s from the open worksheet and retains independent author edits', async mode => {
  const path = 'C:/备课/报名.xlsx', part = 'xl/worksheets/sheet1.xml'
  const rows = [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']]
  const tab: LessonFileTab = { id: 'wb', name: '报名.xlsx', kind: 'spreadsheet', path, dirty: true, lesson: null,
    officeSnapshot: { bytes: new Uint8Array(), draftDirty: true, history: { undoDepth: 1, redoDepth: 0, entries: [] },
      binding: { path, fileVersion: 'draft', bindingVersion: 2 },
      inspection: { format: 'xlsx', sheets: [{ name: '原表', part,
        cells: [...rows.flatMap((row, r) => row.map((value, c) => ({ cell: 'HI'[c] + (r + 1), value }))), { cell: 'C3', value: 23 }],
        dataValidations: [{ id: 'input', message: '', enforce: true, ranges: ['C3'], supported: true,
          rule: { kind: 'number', minimum: 23, maximum: 27, whole: true } }] }] } } }
  const series = (percent: number) => {
    const numerator = [41, 42, 43, 44, 45]
    const achieved = numerator.map(n => n / 60 >= percent / 100)
    return { input: 'C3', minimum: 23, maximum: 27, original: 23, cells: [
      { cell: 'I1', values: achieved.map(pass => pass ? '成行' : '暂缓') },
      { cell: 'I2', values: numerator.map(() => '90.0%') },
      { cell: 'I3', values: ['57.5%', '60.0%', '62.5%', '65.0%', '67.5%'] },
      { cell: 'I4', values: ['68.3%', '70.0%', '71.7%', '73.3%', '75.0%'] },
    ], decision: { cell: 'I1', reading: 'I4', threshold: { cell: 'F1', label: '成行线', value: percent / 100 },
      achieved, numerator, denominator: 60, unit: '人', inputLabel: '乙班人数' } }
  }
  const source = createProfessionalTrialFigure({
    coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] }, rows,
  }, { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', series(70))
  const drawing = '<script>draw(window.trialData)</script>'
  const html = '<h1>达到 70% 就成行</h1>\n' + (mode === 'data'
    ? '<script>' + xlsxTrialDataScript(source) + '</script>' + drawing
    : '<iframe srcdoc="' + source.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>')
  const project = createBlankCourseProjectV10('更新门槛')
  project.definitions = { program: { id: 'program', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' } } }
  project.instances = { program: { id: 'program', definitionId: 'program', data: { html } } }
  project.rootIds = ['program']; project.entry = { rootInstanceId: 'program' }
  const host = await createV10StoreHost(project, undefined, false)
  const current = () => (host.model().project.instances.program!.data as { html: string }).html
  const calculate = vi.fn(async () => series(75))
  vi.stubGlobal('desktopAPI', { xlsxTrialSeries: calculate })
  await state().connectCourseDocuments(host.api)
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'H1:I4' })
  const panel = <XlsxChartSourceTabs value={[tab]}><XlsxCourseTables><Inspector /></XlsxCourseTables></XlsxChartSourceTabs>
  const change = (action: () => void) => act(async () => {
    action()
    await Promise.resolve()
    await state().drainCourseDocument()
  })
  if (mode === 'data') {
    state().courseBridge.selectInstance(host.first.documentId, 'program')
    render(panel)
    expect(screen.queryByTestId('chart-properties')).toBeNull()
    await change(() => fireEvent.click(screen.getByRole('button', { name: '从所选范围刷新' })))
    expect(await screen.findByTestId('glx-trial-refresh')).toHaveTextContent('达到 70% 就成行')
    expect(current()).toContain('"threshold":0.75')
    expect(current()).toContain(drawing)
    await act(async () => { await state().undo(); await state().drainCourseDocument() })
    expect(current()).toBe(html)
    return
  }
  const figure = () => readGlxTrialFigure(current(), '')!
  const baseline = figure()
  const pending = structuredClone(baseline.chart!)
  pending.style.showLegend = !pending.style.showLegend
  const field = (id: string, initialValue: string): ComponentAuthorField => ({
    kind: 'text', initialValue, authorKey: 'selected', scope: { 'document:path': 'pending:0:rates', 'dom:1:data-id': 'rates' },
    binding: { kind: 'dom', path: [{ tag: 'text', attributes: { id }, index: 0 }], baseline: initialValue, textIndex: 0 },
  })
  const point = figure().chart!.series[0].points[1]
  const selected = field('trial-point-' + point.id, '57.5%')
  expect(() => applyTrialFieldEdit(html, selected, '85%')).toThrow('工作簿')
  const category = field('trial-category-' + point.categoryId, '乙班')
  const renamed = applyTrialFieldEdit(html, category, '乙班家长')!
  expect(readTrialAuthorField(renamed, category)?.value).toBe('乙班家长')
  expect(() => applyTrialFieldEdit(renamed, category, '覆盖别人')).toThrow('已变化')
  state().courseBridge.selectAuthorSpot(host.first.documentId, { ...selected, id: 'live', instanceId: 'program',
    mountGeneration: 1, localBounds: { width: 48, height: 20, transform: [1, 0, 0, 1, 0, 0] } })
  render(panel)
  expect(screen.getByText('读数 · 乙班')).toBeVisible()
  const direction = screen.getByLabelText('条形方向')
  const next = (direction as HTMLSelectElement).value === 'vertical' ? 'horizontal' : 'vertical'
  await change(() => fireEvent.change(direction, { target: { value: next } }))
  const show = !figure().chart!.style.showLegend
  await change(() => fireEvent.click(screen.getByLabelText('显示图例')))
  await change(() => fireEvent.change(screen.getByLabelText('试算输入 C3'), { target: { value: '24' } }))
  const live = figure()
  live.chart!.title = '另一位作者的标题'
  live.chart!.categories[1].label = '第二班'
  live.chart!.series[0].color = '#1299aa'
  const merged = rebaseTrialPatch(baseline, live, { chart: pending }).chart!
  expect(merged.title).toBe('另一位作者的标题')
  expect(merged.style).toMatchObject({ barDirection: next, showLegend: show })
  expect(merged.categories[1].label).toBe('第二班')
  expect(merged.series[0].color).toBe('#1299aa')
  expect(merged.series[0].points[1].value).toBe(60)
  pending.title = '冲突的修改'
  expect(() => rebaseTrialPatch(baseline, live, { chart: pending })).toThrow('同一处')
  const explanation = screen.getByLabelText('暂缓时的说明')
  fireEvent.change(explanation, { target: { value: '请再问问其他家长。' } })
  await change(() => fireEvent.blur(explanation))
  const before = host.first.read().undoDepth
  await change(() => fireEvent.click(screen.getByRole('button', { name: '从所选范围刷新' })))
  expect(await screen.findByTestId('glx-trial-refresh')).toHaveTextContent('达到 70% 就成行')
  expect(calculate).toHaveBeenCalledWith(expect.objectContaining({ binding: tab.officeSnapshot!.binding }))
  expect(host.first.read().undoDepth).toBe(before + 1)
  expect(figure()).toMatchObject({ value: 24, original: 23, threshold: { value: 0.75 },
    chart: { style: { barDirection: next, showLegend: show } } })
  expect(figure().feedback).toContainEqual(expect.objectContaining({ result: '暂缓', values: [23, 24, 25, 26], text: '请再问问其他家长。' }))
  expect(current()).toContain('<h1>达到 70% 就成行</h1>')
  expect(current()).not.toContain(path)
  await act(async () => { await state().undo(); await state().drainCourseDocument() })
  expect(figure()).toMatchObject({ value: 24, threshold: { value: 0.7 } })
}, 20000)
