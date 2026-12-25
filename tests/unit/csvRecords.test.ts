// @vitest-environment node
import { expect, it } from 'vitest'
import { csvRecords } from '../../src/main/workbench/office/csvRecords'
import { selectRecords } from '../../src/main/workbench/office/workflowData'
import { prepareWorkflowTable } from '../../src/main/workbench/office/workflowTable'

const encode = (text: string) => new TextEncoder().encode(text)

it('keeps CSV fields as literal strings for both spreadsheets and filtered data pages', async () => {
  const source = await csvRecords(encode('\uFEFF编号,"名,称", 备注 ,__proto__,可选\r\n'
    + '001,"甲, ""乙""","首行\r\n次行",公开,\r\n'
    + '002,=A1,  原值  ,内部,false\r\n'
    + ',,,,\r\n'))
  const table = prepareWorkflowTable(source)
  expect(table.create({}).sheets[0].rows).toEqual([
    ['编号', '名,称', ' 备注 ', '__proto__', '可选'],
    ['001', '甲, "乙"', '首行\r\n次行', '公开', ''],
    ['002', '=A1', '  原值  ', '内部', 'false'],
    ['', '', '', '', ''],
  ])
  expect(selectRecords(table.rows!, { where: { ['__proto__']: '公开' }, fields: ['编号'] })).toEqual([{ 编号: '001' }])
})

it('preserves a whitespace-only first cell separately from an empty one', async () => {
  expect(prepareWorkflowTable(await csvRecords(encode('原值,编号\r\n  ,01\r\n,02'))).rows).toEqual([
    { 原值: '  ', 编号: '01' }, { 原值: '', 编号: '02' },
  ])
})

it('keeps year headings in their original columns when building a formula', async () => {
  const table = prepareWorkflowTable(await csvRecords(encode('品名,2024,2025\n甲,2,6')))
  expect(table.schema).toContain('A "品名"，B "2024"，C "2025"')
  expect(table.create({ 数据: { add: { 增量: '=C2-B2' } } }).sheets[0].rows).toEqual([
    ['品名', '2024', '2025', '增量'], ['甲', '2', '6', { formula: '=C2-B2' }],
  ])
})

it.each([
  ['列,列\n1,2', /重复列名/],
  ['列,  \n1,2', /空列名/],
  ['甲,乙\n1', /1 列.*2 列/],
  ['甲,乙\n1,2,3', /3 列.*2 列/],
  ['甲,乙\n1,"未闭合', /引号/],
  ['甲,乙\n', /缺少数据/],
])('reports unusable CSV input without returning partial records: %s', async (text, reason) => {
  await expect(csvRecords(encode(text))).rejects.toThrow(reason)
})

it('refuses invalid UTF-8 instead of silently replacing bytes', async () => {
  await expect(csvRecords(Uint8Array.of(65, 10, 0xff))).rejects.toThrow(/UTF-8/)
})
