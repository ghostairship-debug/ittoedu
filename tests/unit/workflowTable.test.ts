import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { prepareWorkflowTable, savedTableValues } from '../../src/main/workbench/office/workflowTable'

it('keeps empty records, distinguishes errors from text and preserves zero and false in the handoff', () => {
  const data = savedTableValues({ format: 'xlsx', sheets: [{ name: '明细', autoFilter: { range: '$A$1:$C$5', columns: [] },
    cells: [{ cell: 'A1', value: '原文' }, { cell: 'B1', value: '计算' }, { cell: 'C1', value: '核对' },
      { cell: 'A2', value: '#DIV/0!' }, { cell: 'B2', value: '#DIV/0!', formula: '1/0' },
      { cell: 'B4', value: 0, formula: '2-2' }, { cell: 'C4', value: false }] }] },
  { engine: 'univer', status: 'complete', values: [{ sheet: '明细', cell: 'B2', value: '#DIV/0!', error: true }] })
  expect(data).toEqual([{ sheet: '明细', rows: [['原文', '计算', '核对'], ['#DIV/0!', { error: '#DIV/0!' }, null],
    [null, null, null], [null, 0, false], [null, null, null]] }])
})

function reopen(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'xlsx')
  if (result.format !== 'xlsx') throw new Error('Expected a workbook')
  return result.sheets
}

it('offers a single named dataset to page authors without guessing between sheets', () => {
  const 目录 = [{ 编号: '001', 数量: 0 }, { 编号: '002', 数量: 2 }]
  const single = prepareWorkflowTable(JSON.stringify({ 目录 }))
  expect(single.rows).toEqual(目录)
  expect(single.create({}).sheets[0].name).toBe('目录')
  expect(prepareWorkflowTable(JSON.stringify({ 目录, 另一表: 目录 })).rows).toBeUndefined()
})

it('exposes only column layout, writes an editable workbook and preserves relative and fixed references on recalculation', async () => {
  const table = prepareWorkflowTable(JSON.stringify({
    目录: [{ 系数: 1.5 }],
    清单: [{ 编号: '0072', 数量: 4, 存档: true }, { 数量: 8, 编号: '=文字', 存档: false, 备注: '次行才有的字段' }],
  }))
  expect(table.schema).toContain('A "编号"，B "数量"，C "存档"，D "备注"')
  expect(table.schema).not.toMatch(/0072|次行才有的字段/)
  const plan = { 清单: { add: { 换算: '=B2*目录!$A$2', 累计: '=SUM(E$2:E2)' }, format: { 换算: '0.00' }, filter: true } }
  expect(() => table.create(JSON.stringify({ 清单: { filter: { 存档: true } } }))).toThrow(/filter/)
  const request = table.create('```json\n' + JSON.stringify(plan) + '\n```')
  const created = await applyOfficeContent(undefined, request)
  expect(created.diagnostics).toEqual([])
  const [base, sheet] = reopen(created.bytes)
  expect(base.autoFilter?.range).toBe('A1:A2')
  expect(sheet.autoFilter).toEqual({ range: 'A1:F3', columns: [] })
  const at = (ref: string) => sheet.cells.find(cell => cell.cell === ref)
  expect(at('A2')?.value).toBe('0072')
  expect(at('A3')?.value).toBe('=文字')
  expect(at('A3')?.formula).toBeUndefined()
  expect(at('C3')?.value).toBe(false)
  expect(at('D3')?.value).toBe('次行才有的字段')
  expect(at('E3')).toMatchObject({ value: 12, display: '12.00', formula: 'B3*目录!$A$2' })
  expect(at('F3')).toMatchObject({ value: 18, formula: 'SUM(E$2:E3)' })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: '目录', cell: 'A2', value: 2 }] })
  const revised = reopen(edited.bytes)[1]
  expect(revised.cells.find(cell => cell.cell === 'F3')?.value).toBe(24)
  expect(revised.autoFilter?.range).toBe('A1:F3')
})

it('accepts an array without hidden field loss and leaves the old create operation free of filters', async () => {
  const table = prepareWorkflowTable('[{"constructor":"名称","数量":0},{"__proto__":false,"数量":2}]')
  const sheet = table.create({ 数据: { add: { 新数: 'B2+1' } } }).sheets[0]
  expect(sheet.rows).toEqual([['constructor', '数量', '__proto__', '新数'], ['名称', 0, null, { formula: 'B2+1' }], [null, 2, false]])
  const legacy = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: '原表', header: true, rows: [['字段'], ['内容']] }] })
  expect(reopen(legacy.bytes)[0].autoFilter).toBeUndefined()
})

it('accepts an unambiguous column address in format and preserves literal header names', () => {
  const t = prepareWorkflowTable('[{"项目":"灯架","单价":10,"A":0.5}]')
  const sheet = t.create({ 数据: { format: { B: '0.00', A: '0%' } } }).sheets[0]
  expect(sheet.regions).toMatchObject([{ range: 'B2:B2', numberFormat: '0.00' }, { range: 'C2:C2', numberFormat: '0%' }])
  expect(() => t.create({ 数据: { format: { B: '0.00', 单价: '0%' } } })).toThrow('不同的数字格式')
})

it('diagnoses unsupported records or conflicting intent before writing the file', () => {
  expect(() => prepareWorkflowTable('[{"数组":[0]}]')).toThrow(/嵌套/)
  expect(() => prepareWorkflowTable(JSON.stringify({ ['表'.repeat(32)]: [{ a: 1 }] }))).toThrow(/工作表名/)
  const table = prepareWorkflowTable('[{"a":1}]')
  expect(() => table.create('alert(1)')).toThrow(/JSON/)
  expect(() => table.create({ 其他: { add: { b: 'A2+1' } } })).toThrow(/没有/)
  expect(() => table.create({ 数据: { add: { a: 'A2+1' } } })).toThrow(/覆盖/)
  expect(() => table.create({ 数据: { format: { b: '0' } } })).toThrow(/格式/)
})

it('reports the original location before ExcelJS can silently drop characters or turn an empty formula into text', () => {
  expect(() => prepareWorkflowTable(JSON.stringify([{ 备注: '好' }, { 备注: '甲\u0001乙' }]))).toThrow(/数据.*第 2 条记录.*备注.*U\+0001/)
  expect(() => prepareWorkflowTable(JSON.stringify([{ ['前\u007F后']: 1 }]))).toThrow(/字段名.*U\+007F/)
  const table = prepareWorkflowTable('[{"a":1}]')
  expect(() => table.create({ 数据: { add: { 总计: ' =  ' } } })).toThrow(/总计.*缺少公式内容/)
  expect(() => table.create({ 数据: { add: { 总计: 'A2\u000B+1' } } })).toThrow(/总计.*U\+000B/)
  expect(() => table.create({ 数据: { format: { a: '0\u0000.00' } } })).toThrow(/数字格式.*U\+0000/)
})

it('retains multiline Unicode text and distinguishes rounding from display formatting', async () => {
  const text = '编号\t🪴\n次行'
  const table = prepareWorkflowTable(JSON.stringify({ 记录: [{ 说明: text, 读数: 1.234 }] }))
  const created = await applyOfficeContent(undefined, table.create({
    记录: { add: { 修约: '=ROUND(B2,2)' }, format: { 读数: '0.00', 修约: '0.00' } },
  }))
  const [sheet] = reopen(created.bytes)
  const at = (ref: string) => sheet.cells.find(cell => cell.cell === ref)
  expect(at('A2')?.value).toBe(text)
  expect(at('B2')).toMatchObject({ value: 1.234, display: '1.23' })
  expect(at('C2')).toMatchObject({ value: 1.23, display: '1.23', formula: 'ROUND(B2,2)' })
})

it('identifies the exact text of a condition without showing unrelated cell values', () => {
  const source = JSON.stringify({ 回款: [
    { 审核: '通过', 金额: 112.5, 经办人: '李澄' }, { 审核: '通过', 金额: 211 }, { 审核: '未提交', 金额: 42 },
  ] })
  const result = prepareWorkflowTable(source, '审核通过的记录才计入金额')
  expect(result.schema).toContain('{"审核":["通过"]}')
  expect(result.schema).not.toMatch(/李澄|112\.5|未提交/)
  expect(prepareWorkflowTable(source, '只导入全部记录').schema).toEqual(prepareWorkflowTable(source).schema)
})
