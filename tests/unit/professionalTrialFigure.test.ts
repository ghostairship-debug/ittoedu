// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { createProfessionalTrialFigure } from '../../src/renderer/documentFiles/html/professionalTrialFigure'
import { editGlxTrialFigure, readGlxTrialFigure, refreshGlxTrialFigure, trialFeedbackForField } from '../../src/core/course/trialFigure'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { courseAuthorFieldTarget, targetFootprint } from '../../src/core/tools/ToolTargets'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const table = {
  rows: [['分区', '等待'], ['西', '90.0%'], ['东', '57.5%'], ['全区', '68.3%']],
  coordinates: { rows: [4, 5, 6, 7], columns: [9, 10] },
}
function results(threshold = 0.7) {
  const numerator = [41, 42, 43, 44, 45], achieved = numerator.map(n => n / 60 >= threshold)
  return {
    input: 'C6', minimum: 23, maximum: 27, original: 23,
    cells: [
      { cell: 'J4', values: achieved.map(ok => ok ? '已达标' : '等待') },
      { cell: 'J6', values: ['57.5%', '60.0%', '62.5%', '65.0%', '67.5%'] },
      { cell: 'J7', values: ['68.3%', '70.0%', '71.7%', '73.3%', '75.0%'] },
    ], decision: { cell: 'J4', reading: 'J7', threshold: { cell: 'F4', value: threshold, label: '参考线' },
      achieved, denominator: 60, numerator, unit: '人' },
  }
}
const original = createProfessionalTrialFigure(table, {
  headers: 1, category: 0, value: 1, reading: 3, readerInputLabel: '东区人数',
}, 'chart-x', results())
const frame = (html: string) => '<iframe data-cw-author-key="selected" srcdoc="' +
  html.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'
const unwrap = (html: string) => JSDOM.fragment(html).querySelector('iframe')!.getAttribute('srcdoc')!

it('distinguishes a changed condition from a new color while an embedded explanation is being rewritten', () => {
  const project = createBlankCourseProjectV10('判断')
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  const root = testContainerInstance(project, 0)
  root.childIds = ['figure']
  const path = 'key:selected', source = frame(original), id = 'chart-x'
  const binding = courseAuthorFieldTarget(project.rootIds[0], { instanceId: 'figure', kind: 'text',
    initialValue: readGlxTrialFigure(source, path)!.feedback![0].text, authorKey: 'feedback',
    binding: { kind: 'dom', path: [{ tag: 'span', index: 0, attributes: { id: 'trial-feedback-0' } }], baseline: '' },
    scope: { 'document:path': path, 'dom:2:data-id': id } })
  function key(html: string) {
    project.instances.figure = { id: 'figure', definitionId: WEB_DEFINITION.id, data: { html },
      frame: { width: 320, height: 500, transform: [1,0,0,1,0,0] } }
    return targetFootprint({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, binding)
  }
  const baseline = key(source)
  expect(key(editGlxTrialFigure(source, path, id, { color: '#123456' }))).toBe(baseline)
  expect(key(refreshGlxTrialFigure(source, path, id, table, results(.75)).html)).not.toBe(baseline)
})

it('uses native SVG point identities and one worksheet result series offline, including a reader-only reset', () => {
  const dom = new JSDOM(original, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document
    expect(doc.getElementById('trial-point-J7')?.textContent).toBe('68.3%')
    expect(doc.getElementById('trial-gap')?.textContent).toBe('还差 1人')
    const slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
    slider.value = '24'
    slider.dispatchEvent(new dom.window.Event('input'))
    expect(doc.getElementById('trial-result')?.textContent).toBe('已达标')
    expect(doc.getElementById('trial-point-J7')?.textContent).toBe('70.0%')
    expect(doc.querySelector('[data-chart-reference]')?.getAttribute('data-chart-reference')).toBe('70')
    expect(doc.querySelector('input[type=number]')?.closest('label')?.textContent).toBe('东区人数')
    expect(doc.querySelector('#trial-facts')?.textContent).toContain('41 / 60')
    doc.querySelector('button')!.click()
    expect(slider.value).toBe('23')
    expect(doc.getElementById('trial-result')?.textContent).toBe('等待')
    expect(xlsxTrialDataScript(original)).toContain('"J7":"70.0%"')
  } finally { dom.window.close() }
})

it('refreshes the selected source only, preserving the authored label, chart, opening and conditional feedback', () => {
  const path = 'key:selected'
  const outer = '<p>达到 <b>70%</b> 即可</p>\n<h3>还差 1 人</h3>\n'
  const html = outer + frame(original)
  const chart = readGlxTrialFigure(html, path)!.chart!
  if (chart.chartType !== 'bar') throw Error('expected bar')
  chart.style.barDirection = 'vertical'
  chart.style.showLegend = true
  chart.categories[0].label = '西部'
  chart.series[0].name = '进度'
  const next = editGlxTrialFigure(html, path, 'chart-x', { value: 24, label: '东区 & 人数', chart,
    feedback: { result: '等待', text: '仍有名额 </script> 请核对' } })
  const refreshed = refreshGlxTrialFigure(next, path, 'chart-x', table, results(0.75))
  expect(refreshed.review).toEqual([{ line: 1, text: '达到 70% 即可' }, { line: 2, text: '还差 1 人' }])
  expect(refreshed.html.startsWith(outer)).toBe(true)
  const trial = readGlxTrialFigure(refreshed.html, path)!
  expect(trial).toMatchObject({ original: 23, value: 24, threshold: { value: 0.75 }, label: '东区 & 人数' })
  expect(trialFeedbackForField(trial, 'trial-feedback-0')).toEqual({
    result: '等待', values: [23, 24, 25, 26], text: '仍有名额 </script> 请核对',
  })
  const changed = unwrap(refreshed.html)
  const dom = new JSDOM(changed, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document, text = (id: string) => doc.getElementById('trial-' + id)?.textContent
    expect(text('result')).toBe('等待')
    expect(text('ratio')).toBe('42 / 60')
    expect(text('point-J7')).toBe('70.0%')
    expect(text('facts')).toContain('还差 4人')
    expect(text('category-I5')).toBe('西部')
    expect(text('series-J4')).toBe('进度')
    expect(text('feedback-0')).toBe('仍有名额 </script> 请核对')
    expect(doc.querySelector('input[type=range]')?.getAttribute('aria-label')).toBe('调整东区 & 人数')
    const line = doc.querySelector('[data-chart-reference]')!
    expect(line.getAttribute('y1')).toBe(line.getAttribute('y2'))
    const input = doc.querySelector<HTMLInputElement>('input[type=number]')!
    input.value = '27'
    input.dispatchEvent(new dom.window.Event('input'))
    expect(text('ratio')).toBe('45 / 60')
    expect(text('result')).toBe('已达标')
    expect(doc.getElementById('trial-feedback-0')?.hidden).toBe(true)
  } finally { dom.window.close() }
  const invalid = structuredClone(trial.chart!)
  invalid.series[0].points[0].value = 99
  expect(() => editGlxTrialFigure(changed, '', trial.id, { chart: invalid })).toThrow('原表')
  const moved = { ...table, rows: [table.rows[0], table.rows[2], table.rows[1], table.rows[3]] }
  expect(() => refreshGlxTrialFigure(next, path, trial.id, moved, results(0.75))).toThrow('分类')
})

it('flags stale authored feedback even when the opening state hides that outcome, without editing its wording', () => {
  const text = '还差 1 人，再问问。'
  const html = editGlxTrialFigure(frame(original), 'key:selected', 'chart-x', {
    value: 27, feedback: { result: '等待', text },
  })
  const refreshed = refreshGlxTrialFigure(html, 'key:selected', 'chart-x', table, results(0.75))
  expect(refreshed.review).toEqual([{ line: expect.any(Number), branch: '等待', text }])
  const trial = readGlxTrialFigure(refreshed.html, 'key:selected')!
  expect(trial.value).toBe(27)
  expect(trial.feedback?.find(f => f.result === '等待')?.text).toBe(text)
  expect(refreshGlxTrialFigure(refreshed.html, 'key:selected', 'chart-x', table, results(0.75)).review).toEqual([])
})
