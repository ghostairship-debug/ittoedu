// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { createProfessionalTrialFigure } from '../../src/renderer/documentFiles/html/professionalTrialFigure'
import { editGlxTrialFigure, readGlxTrialFigure, refreshGlxTrialFigure, trialFeedbackForField } from '../../src/shared/html/trialFigure'
import { editTrialText, trialTextFields } from '../../src/shared/html/trialFigureText'
import { xlsxTrialDecision } from '../../src/shared/workbench/xlsxTrialDecision'
import { parseXlsxSelectionRange } from '../../src/shared/workbench/xlsxSelection'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'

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

it('uses declared units on the referenced input, without treating a caption or a drawn tick as data', () => {
  const decision = (heading: string) => xlsxTrialDecision({ name: '物资', part: 'sheet1.xml', cells: [
    { cell: 'B4', value: '总数' }, { cell: 'C4', value: heading }, { cell: 'D4', value: '袋（单位：箱）' },
    { cell: 'B5', value: 20 }, { cell: 'C5', value: 18 }, { cell: 'B6', value: 40 }, { cell: 'C6', value: 23 },
    { cell: 'J4', value: '等待', formula: 'IF(J7>=F4,"已达标","等待")' }, { cell: 'F4', value: .7 },
    { cell: 'J7', value: 41 / 60, formula: 'SUM(C5:C6)/SUM(B5:B6)', numberFormat: '0.0%' },
  ] }, parseXlsxSelectionRange('I4:J7'), results())?.facts
  expect(decision('发放量（暂估）')?.unit).toBeUndefined()
  expect(decision('已报名人数')?.unit).toBe('人')
  const facts = decision('发放量（单位：份）')!
  expect(facts).toMatchObject({ unit: '份', unitCell: 'C4', numerator: [41, 42, 43, 44, 45] })
  const updated = refreshGlxTrialFigure(original, '', 'chart-x', table,
    { ...results(), decision: { ...facts, achieved: results().decision.achieved } }).html
  const dom = new JSDOM(updated, { runScripts: 'dangerously' })
  try { expect(dom.window.document.getElementById('trial-gap')?.textContent).toBe('比分界值 42 少 1份') }
  finally { dom.window.close() }
  const trial = readGlxTrialFigure(updated, '')!
  expect(trialFeedbackForField(trial, 'trial-chart-value-tick')).toBeUndefined()
  expect(() => editGlxTrialFigure(updated, '', 'chart-x', { feedback: { result: '50%', text: '42%' } })).toThrow()
})

it('distinguishes a changed condition from a new color while an embedded explanation is being rewritten', () => {
  const path = 'key:selected', source = frame(original), id = 'chart-x'
  const feedback = (html: string) => trialFeedbackForField(readGlxTrialFigure(html, path)!, 'trial-feedback-0')
  const baseline = feedback(source)!
  expect(feedback(editGlxTrialFigure(source, path, id, { color: '#123456' }))).toEqual(baseline)
  const revised = feedback(refreshGlxTrialFigure(source, path, id, table, results(.75)).html)!
  expect(revised.result).toBe(baseline.result)
  expect(revised.values).not.toEqual(baseline.values)
})

it('uses native SVG point identities and one worksheet result series offline, including a reader-only reset', () => {
  const dom = new JSDOM(original, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document
    expect(doc.getElementById('trial-point-J7')?.textContent).toBe('68.3%')
    expect(doc.getElementById('trial-gap')?.textContent).toBe('比分界值 42 少 1人')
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
  const changedRule = results(0.75)
  changedRule.cells[0].values[4] = 'ALARM'
  const refreshed = refreshGlxTrialFigure(next, path, 'chart-x', table, changedRule)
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
    expect(text('facts')).toContain('比分界值 45 少 4人')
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
    expect(text('result')).toBe('ALARM')
    expect(text('feedback-2')).toBe('')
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

it('binds explicit page values to actuals once and protects independent edits, formatting and detached cells', () => {
  const path = 'key:selected', id = 'chart-x'
  const header = '<header><span>等待</span><b>41</b> 人，尚未达标</header>'
  const row = '<table><tr><th>东</th><td>23<span>/</span>40</td><td>57.5%</td><td>68.3%</td></tr></table>'
  const note = '<p>去年按 70%，41 人。</p>'
  const source = editGlxTrialFigure(header + row + note + frame(original), path, id, { value: 24 })
  const refresh = (source: string, original = 23, threshold = .7) =>
    refreshGlxTrialFigure(source, path, id, table, { ...results(threshold), original })
  const flip = refresh(source, 23, .65)
  expect(flip.review.map(item => item.text)).toEqual(['等待41 人，尚未达标', '去年按 70%，41 人。'])
  expect(flip.html).toContain(header + row + note)
  const independent = refresh(source, 27)
  expect(independent.review.map(item => item.text)).toEqual(expect.arrayContaining(['23/40', '57.5%', '68.3%']))
  const bind = (html: string, edits: Record<string, string>) =>
    editTrialText(html, id, readGlxTrialFigure(html, path)!.readings!, trialTextFields(html, id)
      .filter(field => Object.hasOwn(edits, field.text))
      .map(({ from, text }) => ({ from, text: text === ' 人，尚未达标' ? ' 人' : text, key: edits[text] })))
  const linked = bind(flip.html, { '等待': 'result', '41': 'numerator', '23': 'original',
    '57.5%': 'J6', '68.3%': 'J7', ' 人，尚未达标': '' })
  const rendered = (html: string) => JSDOM.fragment(html)
  expect(rendered(linked).querySelector('header')?.textContent).toBe('已达标41 人')
  const restored = refresh(linked).html
  expect(rendered(restored).querySelector('header')?.textContent).toBe('等待41 人')
  // The new total rate equals the old threshold. Only unbound uses should be flagged.
  const overlap = refresh('<svg><text>旧线 70%</text></svg>' + restored, 24, .75)
  expect(overlap.review.map(item => item.text)).toEqual(['旧线 70%', '去年按 70%，41 人。'])
  const changed = refresh(restored, 27)
  expect(rendered(changed.html).querySelector('header')?.textContent).toBe('已达标45 人')
  expect(rendered(changed.html).querySelector('table')?.textContent).toBe('东27/4067.5%75.0%')
  expect(changed.html).toContain(note)
  expect(readGlxTrialFigure(changed.html, path)).toMatchObject({ original: 27, value: 24 })
  const formatted = results()
  formatted.cells[1].values[0] = '57.50%'
  const decimals = refreshGlxTrialFigure(restored, path, id, table, formatted)
  expect(rendered(decimals.html).querySelector('header')?.textContent).toBe('等待41 人')
  expect(rendered(decimals.html).querySelector('table')?.textContent).toContain('57.50%')
  const detached = bind(restored, { '23': '' }).replace('>41<', '>暂不公布<')
  const later = refresh(detached, 27)
  expect(rendered(later.html).querySelector('header')?.textContent).toBe('已达标暂不公布 人')
  expect(rendered(later.html).querySelector('table')?.textContent).toContain('23/40')
  expect(later.review).toContainEqual(expect.objectContaining({ text: '暂不公布（保留手改）' }))
})

it('keeps equality below a strict minimum after refreshing a professional chart', () => {
  const shifted = results(.71)
  const series = { ...shifted, decision: { ...shifted.decision, strict: true,
    threshold: { ...shifted.decision.threshold, value: .7 } } }
  const updated = refreshGlxTrialFigure(original, '', 'chart-x', table, series).html
  expect(readGlxTrialFigure(updated, '')?.readings).toContainEqual(expect.objectContaining({ key: 'required', value: '43' }))
  const dom = new JSDOM(updated, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document, slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
    for (const [n, outcome, gap] of [['24', '等待', '比分界值 43 少 1人'], ['25', '已达标', '等于分界值 43人']]) {
      slider.value = n
      slider.dispatchEvent(new dom.window.Event('input'))
      expect(doc.getElementById('trial-result')?.textContent).toBe(outcome)
      expect(doc.getElementById('trial-gap')?.textContent).toBe(gap)
    }
  } finally { dom.window.close() }
})
