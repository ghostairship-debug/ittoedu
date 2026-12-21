// @vitest-environment node
import { JSDOM } from 'jsdom'
import { cleanup, renderHook } from '@testing-library/react/pure'
import { afterEach, expect, it, vi } from 'vitest'
import { XlsxChartSourceTabs, useXlsxChartSources } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import type { LessonFileTab } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
import { editGlxTrialFigure, readGlxTrialFigure, refreshGlxTrialFigure } from '../../src/shared/html/trialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { createProfessionalTrialFigure } from '../../src/renderer/documentFiles/html/professionalTrialFigure'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); globalThis.window?.close(); vi.unstubAllGlobals() })

async function report(html: string) {
  const scope = await glxOfficeSession({ 'index.html': html })
  const current = () => scope.snapshot().files['index.html'] as string
  const commit = async (value: string, revision = scope.session.revision) => {
    const next = scope.snapshot()
    next.files['index.html'] = value
    return scope.session.commit(next, revision)
  }
  return { ...scope, current, commit }
}

it('edits the selected embedded trial, preserves neighbouring content and records each change once', async () => {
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
  const { current, commit, owner, history, save } = await report(html)
  expect(readGlxTrialFigure(current(), 'pending:0:note')).toBeUndefined()
  const selected = readGlxTrialFigure(current(), 'pending:1:report')!
  expect(selected).toMatchObject({ id: 'rates', input: 'C3', source: 'Excel 选区 H1:I4', value: 23 })
  await commit(editGlxTrialFigure(current(), 'pending:1:report', selected.id, { value: 24 }))
  const moved = current()
  expect(moved.startsWith(outer)).toBe(true)
  expect(readGlxTrialFigure(moved, 'key:report')).toMatchObject({ value: 24, original: 23 })
  await commit(editGlxTrialFigure(moved, '', selected.id, { accent: '#305eaf' }))
  expect(readGlxTrialFigure(current(), '')).toMatchObject({ value: 24, accent: '#305eaf' })
  expect(owner.read().undoDepth).toBe(2)
  await history('undo')
  expect(current()).toBe(moved)
  await commit(editGlxTrialFigure(moved, '', selected.id, { value: selected.original }))
  const reopened = await save()
  expect(readGlxTrialFigure(reopened.files['index.html'] as string, '')?.value).toBe(23)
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
  const { current, commit, owner, history, save, session } = await report(html)
  const calculate = vi.fn(async () => series(75))
  const dom = new JSDOM()
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  Reflect.set(dom.window, 'desktopAPI', { xlsxTrialSeries: calculate })
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], null)
  officeFocus.updateLocation(path, { sheet: '原表', part, range: 'H1:I4' })
  const hook = renderHook(useXlsxChartSources, { wrapper: ({ children }) =>
    <XlsxChartSourceTabs value={[tab]}>{children}</XlsxChartSourceTabs> })
  const selection = hook.result.current, id = selection.sources[0].id
  const incoming = selection.read(id)
  expect(incoming).toMatchObject({ rows, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] } })
  const updated = await selection.trials(id)[0].calculate()
  expect(calculate).toHaveBeenCalledExactlyOnceWith({ binding: tab.officeSnapshot!.binding, sheet: '原表', input: 'C3', range: 'H1:I4' })
  if (mode === 'data') {
    // Refresh only the detached reader assignment and preserve the author's drawing script.
    const next = createProfessionalTrialFigure(incoming,
      { category: 0, value: 1, headers: 1, reading: 3, readerInputLabel: '乙班人数' }, 'rates', updated)
    const beforeScript = xlsxTrialDataScript(source)!, nextScript = xlsxTrialDataScript(next)!
    await commit(current().replace(beforeScript, nextScript))
    expect(current()).toContain('"threshold":0.75')
    expect(current()).toContain(drawing)
    expect(current()).toContain('<h1>达到 70% 就成行</h1>')
    expect(current()).not.toContain(path)
    expect(owner.read().undoDepth).toBe(1)
    await history('undo')
    expect(current()).toBe(html)
    return
  }
  const figure = () => readGlxTrialFigure(current(), '')!
  const original = figure().chart!
  const invalid = structuredClone(original)
  invalid.series[0].points[1].value = 85
  expect(() => editGlxTrialFigure(current(), '', 'rates', { chart: invalid })).toThrow('工作簿')
  const chart = structuredClone(original)
  if (chart.chartType !== 'bar') throw new Error('Expected a bar chart')
  const before = session.revision
  const next = chart.style.barDirection === 'vertical' ? 'horizontal' : 'vertical'
  const show = !chart.style.showLegend
  chart.style.barDirection = next
  chart.style.showLegend = show
  chart.categories[1].label = '乙班家长'
  chart.title = '另一位作者的标题'
  chart.series[0].color = '#1299aa'
  await commit(editGlxTrialFigure(current(), '', 'rates', {
    value: 24, chart, feedback: { result: '暂缓', text: '请再问问其他家长。' },
  }))
  const edited = current()
  await expect(commit(editGlxTrialFigure(html, '', 'rates', { chart: original }), before)).rejects.toThrow('工程已改变')
  expect(current()).toBe(edited)
  const depth = owner.read().undoDepth
  const refreshed = refreshGlxTrialFigure(edited, '', 'rates', incoming, updated)
  expect(refreshed.review).toContainEqual(expect.objectContaining({ text: '达到 70% 就成行' }))
  await commit(refreshed.html)
  expect(owner.read().undoDepth).toBe(depth + 1)
  const live = figure()
  expect(live).toMatchObject({ value: 24, original: 23, threshold: { value: 0.75 },
    chart: { title: '另一位作者的标题', style: { barDirection: next, showLegend: show } } })
  expect(live.chart!.categories[1].label).toBe('乙班家长')
  expect(live.chart!.series[0].color).toBe('#1299aa')
  expect(live.chart!.series[0].points[1].value).toBe(60)
  expect(live.feedback).toContainEqual(expect.objectContaining({ result: '暂缓', values: [23, 24, 25, 26], text: '请再问问其他家长。' }))
  expect(current()).toContain('<h1>达到 70% 就成行</h1>')
  expect(current()).not.toContain(path)
  const reopened = await save()
  expect(readGlxTrialFigure(reopened.files['index.html'] as string, '')).toEqual(live)
  await history('undo')
  expect(current()).toBe(edited)
  expect(figure()).toMatchObject({ value: 24, threshold: { value: 0.7 } })
}, 20000)
