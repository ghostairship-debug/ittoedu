import { expect, it } from 'vitest'
import { xlsxTrialAttachmentBrief, xlsxTrialBrief } from '../../src/renderer/documentFiles/html/xlsxTrialBrief'
import { xlsxTrialDataName, xlsxTrialDataScript } from '../../src/shared/workbench/xlsxTrialData'
import type { XlsxTrialSeries } from '../../src/shared/workbench/xlsxTrialSeries'

it('offers the original and boundary without shipping the script or entire series to the author', () => {
  const selection = {
    label: 'C:\\课程\\报名.xlsx · 统计!H1:I4', coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '旧标题'], ['甲班', '12.3%'], ['乙班', '12.3%'], ['合计', '12.3%']],
  }
  const series: XlsxTrialSeries = {
    input: 'C3', original: 23, minimum: 23, maximum: 27,
    decision: { cell: 'I1', reading: 'I4', threshold: { cell: 'F1', label: '成行线', value: .75 },
      achieved: [false, false, false, false, true], inputLabel: '乙班已报名人数',
      numerator: [41, 42, 43, 44, 45], denominator: 60, unit: '人' },
    cells: [
      { cell: 'I1', values: ['暂缓', '</script>', '暂缓', '暂缓', '成行'] },
      { cell: 'I4', values: ['68.3%', '70.0%', '71.7%', '73.3%', '75.0%'] },
    ],
  }
  const brief = xlsxTrialBrief(selection, series)
  expect(brief).toContain('成行线 75%，分子比分界值 45 少 4 人')
  expect(brief).toContain('23\t暂缓\t41/60\t68.3%')
  expect(brief).toContain('27\t成行\t45/60\t75.0%')
  expect(brief).not.toMatch(/旧标题|课程|71\.7%/)
  const name = '试算-C3-2.html'
  expect(xlsxTrialDataName(name)).toBe('试算-C3-2.js')
  expect(xlsxTrialAttachmentBrief(name, series, true)).toContain('试算-C3-2.js')
  expect(xlsxTrialAttachmentBrief(name, series, false)).not.toContain('trialData')
  const source = '<script type="application/json" data-trial-data>' + JSON.stringify(series).replaceAll('<', '\\u003c') + '</script>'
  const script = xlsxTrialDataScript('<script>throw Error()</script>' + source)
  expect(script).not.toContain('</script>')
  const target: { trialData?: unknown } = {}
  new Function('window', script!)(target)
  expect(target.trialData).toMatchObject({ threshold: .75, original: 23, rows: expect.arrayContaining([
    { value: 24, numerator: 42, denominator: 60, achieved: false, I1: '</script>', I4: '70.0%' },
    { value: 27, numerator: 45, denominator: 60, achieved: true, I1: '成行', I4: '75.0%' },
  ]) })
  expect(xlsxTrialDataScript(source + source)).toBeUndefined()
  expect(xlsxTrialDataScript('<script type="application/json" data-trial-data>bad</script>')).toBeUndefined()
})

it('replaces stale displays and shows the actual adjacent workbook results across a decision change', () => {
  const selection = {
    label: 'C:\\课程\\报名.xlsx · 报名!H1:I4',
    coordinates: { rows: [1, 2, 3, 4], columns: [8, 9] },
    rows: [['班级', '旧标题'], ['甲班', '12.3%'], ['乙班', '12.3%'], ['合计', '12.3%']],
  }
  const series: XlsxTrialSeries = {
    input: 'C3', original: 23, minimum: 22, maximum: 25,
    cells: [
      { cell: 'I1', values: ['暂缓', '暂缓', '成行', '成行'] },
      { cell: 'I2', values: ['90.0%', '90.0%', '90.0%', '90.0%'] },
      { cell: 'I3', values: ['55.0%', '57.5%', '60.0%', '62.5%'] },
      { cell: 'I4', values: ['66.7%', '68.3%', '70.0%', '71.7%'] },
    ],
  }
  expect(xlsxTrialBrief(selection, series).replaceAll('\r\n', '\n')).toEqual([
    '报名.xlsx · 报名!H1:I4',
    '试算输入 C3，原值 23，允许整数 22 到 25。',
    '按原值重算',
    '班级\t暂缓', '甲班\t90.0%', '乙班\t57.5%', '合计\t68.3%',
    '',
    '相邻输入的文字变化',
    'C3\tI1\tI3\tI4',
    '23\t暂缓\t57.5%\t68.3%',
    '24\t成行\t60.0%\t70.0%',
  ].join('\n'))
  expect(selection.rows[0][1]).toBe('旧标题')
})

it('matches discontinuous visible coordinates and never treats changing quantities as a text decision', () => {
  const brief = xlsxTrialBrief({
    label: '统计.xlsx · 表!A1:C3', coordinates: { rows: [1, 3], columns: [1, 3] },
    rows: [['人数', '人数合计'], ['旧输入', '旧合计']],
  }, {
    input: 'A3', minimum: 1, original: 2, maximum: 3,
    cells: [
      { cell: 'A3', values: ['1', '2', '3'] },
      { cell: 'B3', values: ['隐藏列', '隐藏列', '机密'] },
      { cell: 'C2', values: ['隐藏行', '机密', '机密'] },
      { cell: 'C3', values: ['21 人', '22 人', '23 人'] },
    ],
  })
  expect(brief).toContain('2\t22 人')
  expect(brief).toContain('1\t21 人')
  expect(brief).toContain('3\t23 人')
  expect(brief).not.toMatch(/隐藏|机密|旧|文字变化|B3|C2|A3\tA3/)
})

it('keeps nearby reversals in a short comparison without asserting a single threshold', () => {
  const brief = xlsxTrialBrief({
    label: '统计.xlsx · 表!B2:C2', coordinates: { rows: [2], columns: [2, 3] }, rows: [['结果', '旧值']],
  }, {
    input: 'A1', minimum: -50, original: 0, maximum: 50,
    cells: [{ cell: 'C2', values: Array.from({ length: 101 }, (_, i) => i % 2 ? '甲' : '乙') }],
  })
  expect(brief).toContain('共 100 处')
  expect(brief.replaceAll('\r\n', '\n')).toContain('-2\t乙\n-1\t甲\n0\t乙\n1\t甲\n2\t乙')
  expect(brief.split('\n').length).toBeLessThan(16)
})
