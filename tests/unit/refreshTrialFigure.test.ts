// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { XlsxTrialSeries } from '../../src/shared/workbench/xlsxTrialSeries'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure, sourceTables, type ExcelTableSource } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'
import { refreshTrialFigure } from '../../src/renderer/documentFiles/html/refreshTrialFigure'
import { editGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'

const selection = {
  label: '报名.xlsx · 原表!H1:I4', headers: 1,
  coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
  rows: [['班级', '旧标题'], ['甲班', '90.0%'], ['乙班', '12.3%'], ['合计', '12.3%']],
}
const previous: XlsxTrialSeries = {
  input: 'C3', minimum: 22, maximum: 24, original: 23,
  cells: [
    { cell: 'I1', values: ['暂缓', '暂缓', '成行'] },
    { cell: 'I3', values: ['55.0%', '57.5%', '60.0%'] },
    { cell: 'I4', values: ['66.7%', '68.3%', '70.0%'] },
  ],
}
const next: XlsxTrialSeries = {
  input: 'C3', minimum: 23, maximum: 25, original: 24,
  cells: [
    { cell: 'I1', values: ['暂缓', '成行', '成行'] },
    { cell: 'I3', values: ['57.5%', '60.0%', '62.5%'] },
    { cell: 'I4', values: ['68.3%', '70.0%', '71.7%'] },
  ],
}
const base: ExcelTableSource = {
  ...selection, id: 'C:/课程/报名.xlsx', trial: previous,
  options: { category: 0, value: 1, headers: 1, reading: 3, takeaway: true },
}
function insert(origin = base) {
  return insertTableFigure(new HtmlSourceAnalysis('<body><p>原值 23 · 68.3%</p></body>'), selection,
    origin.options, 'chosen', origin.trial)
}
function refresh(source: string, origin = base, incoming = selection, trial = next) {
  const analysis = new HtmlSourceAnalysis(source)
  return refreshTrialFigure(analysis, sourceTables(analysis)[0], origin, incoming, trial)
}

it('refreshes the live table, original value and trial range in place, then trials 23 and restores 24 offline', async () => {
  const source = insert().replace('>甲班<', '>甲组<').replace('<figure ', '<aside>说明</aside><figure class="moved" ')
    .replace('id="chosen-I4" style="', 'id="chosen-I4" style="color:teal;').replace('type="number"', 'class="small" type="number"')
  const update = refresh(source)
  expect(update.conflicts).toEqual([])
  expect(update.rows).toEqual([['班级', '成行'], ['甲班', '90.0%'], ['乙班', '60.0%'], ['合计', '70.0%']])
  expect(update.trial).toEqual(next)
  expect(update.source).toContain('<p>原值 23 · 68.3%</p>')
  expect(update.source).toContain('<aside>说明</aside><figure class="moved"')
  expect(update.source).toContain('id="chosen-I4" style="color:teal;')
  expect(update.source).toContain('>甲组<')
  expect(update.source).toContain('<span>原值 24</span>')
  expect(update.source).toContain('<a download="试算结果.txt" href="#">带走试算结果</a>')
  expect(update.source).not.toMatch(/旧标题|12\.3%|C:\/课程|66\.7%/)
  expect(refresh(update.source, { ...base, rows: update.rows, trial: update.trial })).toMatchObject({ changes: 0, conflicts: [] })
  const page = new JSDOM(update.source, { runScripts: 'dangerously' })
  try {
    const doc = page.window.document
    const input = doc.querySelector<HTMLInputElement>('input.small')!
    const snapshot = () => [input.value, doc.querySelector('strong')?.textContent, doc.querySelector('output')?.textContent,
      doc.querySelector('#chosen-I1')?.textContent, doc.querySelector('#chosen-I4')?.textContent]
    expect([input.min, input.max]).toEqual(['23', '25'])
    expect(snapshot()).toEqual(['24', '成行', '合计  70.0%', '成行', '70.0%'])
    input.value = '23'
    input.dispatchEvent(new page.window.Event('input'))
    await Promise.resolve()
    expect(snapshot()).toEqual(['23', '暂缓', '合计  68.3%', '暂缓', '68.3%'])
    doc.querySelector('button')!.click()
    await Promise.resolve()
    expect(snapshot()).toEqual(['24', '成行', '合计  70.0%', '成行', '70.0%'])
  } finally { page.window.close() }
})

it('retains the entire group if an author changed a linked result, its text override, or the trial data', () => {
  const original = insert()
  const anchor = { 'data-cw-author-key': 'manual' }
  const overridden = patchHtmlAuthoringRecords(original.replace('id="chosen-I3"', 'id="chosen-I3" data-cw-author-key="manual"'), {
    manual: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'td', index: 1, attributes: anchor }], baseline: '57.5%' },
      overrides: { text: '' } },
  })
  for (const source of [original.replace('>57.5%<', '>人工修订<'), overridden, original.replace('"55.0%"', '"人工试算"')]) {
    const result = refresh(source)
    expect(result).toMatchObject({ source, changes: 0, trial: previous, rows: base.rows })
    expect(result.conflicts[0]).toContain('保留整组试算')
  }
})

it('keeps a static reading ID and an authored caption, without opting in to a download', () => {
  const origin = { ...base, options: { ...base.options, reading: 1, takeaway: false } }
  const original = insert(origin).replace('<strong>暂缓</strong>', '<strong>报名分析</strong>')
  const readingId = original.match(/<output for="([^"]+)"/)![1]
  const result = refresh(original, origin)
  expect(result.conflicts).toEqual([])
  expect(result.source).toContain(`<output for="${readingId}"`)
  expect(result.source).toContain('<strong>报名分析</strong>')
  expect(result.source).toContain('>70.0%<')
  expect(result.source).not.toContain('<a download=')
})

it('links a formerly constant cell when the workbook starts calculating it', async () => {
  const trial = { ...next, cells: [...next.cells, { cell: 'I2', values: ['80.0%', '85.0%', '90.0%'] }] }
  const result = refresh(insert(), base, selection, trial)
  expect(result.conflicts).toEqual([])
  const page = new JSDOM(result.source, { runScripts: 'dangerously' })
  try {
    const doc = page.window.document
    expect(doc.querySelector('#chosen-I2')?.textContent).toBe('85.0%')
    const input = doc.querySelector('input')!
    input.value = '23'
    input.dispatchEvent(new page.window.Event('input'))
    await Promise.resolve()
    expect(doc.querySelector('#chosen-I2')?.textContent).toBe('80.0%')
    expect(doc.querySelector('[role="meter"][aria-label="甲班"]')?.getAttribute('aria-valuetext')).toBe('80.0%')
    expect(doc.querySelector('#chosen-I1')?.textContent).toBe('暂缓')
  } finally { page.window.close() }
})

it('reconnects a formula restored after a constant refresh, retaining the existing table cell and its style', async () => {
  const source = insert().replace('id="chosen-I3" style="', 'id="chosen-I3" style="color:teal;')
  const fixed = refresh(source, base, selection, { ...next, cells: next.cells.filter(item => item.cell !== 'I3') })
  expect(fixed.conflicts).toEqual([])
  expect(fixed.rows[2][1]).toBe('12.3%')
  const restored = refresh(fixed.source, { ...base, rows: fixed.rows, trial: fixed.trial })
  expect(restored.conflicts).toEqual([])
  const page = new JSDOM(restored.source, { runScripts: 'dangerously' })
  try {
    const doc = page.window.document
    const cell = doc.getElementById('chosen-I3')!
    expect(cell.style.color).toBe('teal')
    expect(cell.textContent).toBe('60.0%')
    const input = doc.querySelector('input')!
    input.value = '25'
    input.dispatchEvent(new page.window.Event('input'))
    await Promise.resolve()
    expect(cell.textContent).toBe('62.5%')
    expect(doc.querySelector('[role="meter"][aria-label="乙班"]')?.getAttribute('aria-valuetext')).toBe('62.5%')
  } finally { page.window.close() }
})

it('refreshes the labelled attachment header without overwriting the author example or the reader range', async () => {
  const origin = { ...base, options: { ...base.options, readerInputLabel: '试算人数' } }
  const source = editGlxTrialFigure(insert(origin), '', 'chosen', { value: 24 })
  const updated = refresh(source, origin, selection, { ...next, original: 23 })
  expect(updated.conflicts).toEqual([])
  const page = new JSDOM(updated.source, { runScripts: 'dangerously' })
  try {
    const doc = page.window.document
    const slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
    expect([slider.min, slider.max, slider.value]).toEqual(['23', '25', '24'])
    expect(doc.getElementById('chosen-I1')?.textContent).toBe('成行')
    expect(doc.querySelector('th span[hidden]')?.parentElement?.textContent).toContain('百分比')
    doc.querySelector('button')!.click()
    await Promise.resolve()
    expect(slider.value).toBe('23')
    expect(doc.getElementById('chosen-I1')?.textContent).toBe('暂缓')
    expect(doc.querySelector('output')?.textContent).toBe('合计  68.3%')
  } finally { page.window.close() }
})
