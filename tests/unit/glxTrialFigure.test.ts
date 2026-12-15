// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { editGlxTrialFigure, readGlxTrialFigure } from '../../src/renderer/documentFiles/html/glxTrialFigure'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import { insertTableFigure } from '../../src/renderer/documentFiles/html/htmlTableFigureSource'

const trial = insertTableFigure(new HtmlSourceAnalysis('<body></body>'), {
  label: '私密表.xlsx · 原表!H1:I4', headers: 1, coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
  rows: [['班级', '暂缓'], ['甲班', '90.0%'], ['乙班', '57.5%'], ['合计', '68.3%']],
}, { category: 0, value: 1, reading: 3, headers: 1, readerInputLabel: '乙班人数' }, 'rates', {
  input: 'C3', minimum: 23, maximum: 24, original: 23,
  cells: [
    { cell: 'I1', values: ['暂缓', '成行'] },
    { cell: 'I3', values: ['57.5%', '60.0%'] },
    { cell: 'I4', values: ['68.3%', '70.0%'] },
  ],
})
const frame = '<iframe srcdoc="' + trial.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></iframe>'

it('edits one saved example and the figure colors without replacing original worksheet values or reader state', async () => {
  const html = '<p>外部原文</p>' + frame
  expect(html).not.toMatch(/私密表|原表!/)
  expect(readGlxTrialFigure(html, '')).toMatchObject({ id: 'rates', source: 'Excel 选区 H1:I4',
    input: 'C3', label: '乙班人数', minimum: 23, maximum: 24, original: 23, value: 23 })
  const patch = { value: 24, color: '#123456', accent: '#654321' }
  const edit = editGlxTrialFigure(html, '', 'rates', patch)
  expect(edit).toContain('<p>外部原文</p>')
  expect(readGlxTrialFigure(edit, '')).toMatchObject({ ...patch, original: 23 })
  const child = JSDOM.fragment(edit).querySelector('iframe')!.getAttribute('srcdoc')!
  const page = new JSDOM(child, { runScripts: 'dangerously' })
  try {
    await Promise.resolve()
    const doc = page.window.document
    const slider = doc.querySelector<HTMLInputElement>('input[type=range]')!
    const snapshot = () => [slider.value, slider.getAttribute('aria-valuetext'), doc.querySelector('strong')!.textContent,
      doc.querySelector('output')!.textContent, doc.querySelector('#rates-I3')!.textContent]
    expect(snapshot()).toEqual(['24', '假设 24', '成行', '合计  70.0%', '60.0%'])
    expect(doc.querySelector('[role=status]')!.textContent).toContain('假设 24')
    doc.querySelector('button')!.click()
    await Promise.resolve()
    expect(snapshot()).toEqual(['23', '原值 23', '暂缓', '合计  68.3%', '57.5%'])
    expect(readGlxTrialFigure(edit, '')?.value).toBe(24)
  } finally { page.window.close() }
})

it('scopes edits to a selected inline document and rejects stale targets or unsupported input ranges', () => {
  const html = frame + frame
  expect(readGlxTrialFigure(html, '')).toBeUndefined()
  const edit = editGlxTrialFigure(html, 'pending:1:sample', 'rates', { value: 24 })
  expect(edit.startsWith(frame)).toBe(true)
  expect(readGlxTrialFigure(edit, 'key:sample')?.value).toBe(24)
  expect(() => editGlxTrialFigure(edit, 'key:sample', 'other', { value: 23 })).toThrow('重新选择')
  expect(() => editGlxTrialFigure(edit, 'key:sample', 'rates', { value: 25 })).toThrow('整数')
  expect(readGlxTrialFigure(trial.replace('})(23,24,23,', '})(23,9999,23,'), '')).toBeUndefined()
})
