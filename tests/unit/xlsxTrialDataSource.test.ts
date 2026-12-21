import { expect, it } from 'vitest'
import { xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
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

it('publishes trial series for the exact selection and updates the threshold without running the author script', () => {
  const figure = (minimum: number) => createProfessionalTrialFigure(table,
    { headers: 1, category: 0, value: 1, reading: 2 }, 'table-a', data(minimum))
  const author = '<script>throw Error("do not execute")</script>'
  const read = (threshold: number) => {
    const script = xlsxTrialDataScript('<p>达到 70% 即出发</p>' + figure(threshold) + author)!
    expect(script.startsWith('window.trialData=')).toBe(true)
    expect(script).not.toContain('达到 70%')
    expect(script).not.toContain('do not execute')
    return JSON.parse(script.slice('window.trialData='.length, -1))
  }
  expect(read(.7)).toMatchObject({ input: 'C4', threshold: .7, original: 3,
    origin: { id: 'table-a', range: 'H1:I3', cell: 'I1', reading: 'I3' } })
  expect(read(.7).rows[1]).toMatchObject({ value: 4, I1: '出发', I3: '70.0%', achieved: true })
  expect(read(.8).rows[1]).toMatchObject({ value: 4, I1: '待定', I3: '70.0%', achieved: false })
  expect(xlsxTrialDataScript(figure(.7) + figure(.8))).toBeUndefined()
  expect(xlsxTrialDataScript(author + '<script>window.trialData={"rows":[]};</script>')).toBeUndefined()
})
