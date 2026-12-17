import { expect, it } from 'vitest'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
import { readTrialDataSource, refreshTrialDataSource } from '../../src/core/course/trialDataSource'
import { createProfessionalTrialFigure } from '../../src/renderer/documentFiles/html/professionalTrialFigure'

const table = {
  coordinates: { rows: [1, 2, 3], columns: [8, 9] },
  rows: [['小组', '待定'], ['二组', '75.0%'], ['合计', '60.0%']],
}
function data(threshold: number) {
  const numerator = [6, 7, 8], achieved = numerator.map(n => n / 10 >= threshold)
  return {
    input: 'C4', original: 3, minimum: 3, maximum: 5,
    cells: [
      { cell: 'I1', values: achieved.map(ok => ok ? '出发' : '待定') },
      { cell: 'I3', values: ['60.0%', '70.0%', '80.0%'] },
    ],
    decision: { achieved, numerator, denominator: 10, cell: 'I1', reading: 'I3',
      threshold: { cell: 'F2', value: threshold, label: '达标线' } },
  }
}

it('refreshes only the generated data in a hand-drawn program and flags independent text for review', () => {
  const figure = createProfessionalTrialFigure(table, { headers: 1, category: 0, value: 1, reading: 2 }, 'table-a', data(.7))
  const script = xlsxTrialDataScript(figure)
  const author = '<script>const draw = () => window.trialData.rows[1].I1</script>'
  const source = '<p>达到 70% 即出发</p><script>' + script + '</script>' + author
  const selected = readTrialDataSource(source)!
  expect(selected).toMatchObject({ id: 'table-a', input: 'C4', source: 'Excel 选区 H1:I3' })
  const result = refreshTrialDataSource(source + '<p>教师新写的提示</p>', selected.id, table, data(.8), selected.snapshot)
  expect(result.review).toEqual([{ line: 1, text: '达到 70% 即出发' }])
  expect(result.html.endsWith(author + '<p>教师新写的提示</p>')).toBe(true)
  expect(readTrialDataSource(result.html)?.snapshot).toContain('"value":4,"I1":"待定","I3":"70.0%"')
  expect(() => refreshTrialDataSource(result.html, selected.id, table, data(.7), selected.snapshot)).toThrow('试算数据已变化')
  expect(() => refreshTrialDataSource(source, selected.id, { ...table, coordinates: { rows: [2, 3, 4], columns: [8, 9] } }, data(.8))).toThrow('原选区')
  expect(readTrialDataSource(source + source)).toBeUndefined()
  expect(readTrialDataSource(source.replace(';</script>', ';draw();</script>'))).toBeUndefined()
  expect(readTrialDataSource('<script>window.trialData={"rows":[]};</script>')).toBeUndefined()
})
