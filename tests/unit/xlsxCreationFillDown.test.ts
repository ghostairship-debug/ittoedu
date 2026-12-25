import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { officeCreateContentSchema } from '../../src/shared/workbench/officeFiles'

function sheet(bytes: Uint8Array) {
  const view = inspectOfficeContent(bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  return view.sheets[0]
}

it('applies cell and range formats without replacing formulas, design roles or partial filters', async () => {
  const content = officeCreateContentSchema.parse({ format: 'xlsx', sheets: [{
    name: '金额', autoFilter: 'B2:C3', numberFormats: { 'B3:C3': '0.0' },
    regions: [{ range: 'C3', role: 'output' }],
    rows: [['备注'], ['序号', '原价', '合计'], [1, { value: 1.2, numberFormat: '0.00' },
      { formula: '=B3*2', value: 99, numberFormat: '0.00' }]],
  }] })
  if (content.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(content.sheets[0]).not.toHaveProperty('numberFormats')
  expect(content.sheets[0].rows[2]).toEqual([1, 1.2, { formula: '=B3*2' }])
  const created = sheet((await applyOfficeContent(undefined, { ...content, operation: 'create' })).bytes)
  expect(created.autoFilter?.range).toBe('B2:C3')
  expect(created.cells.find(c => c.cell === 'B3')).toMatchObject({ value: 1.2, display: '1.20' })
  expect(created.cells.find(c => c.cell === 'C3')).toMatchObject({
    formula: 'B3*2', value: 2.4, display: '2.40', style: { background: '#CBF1E6' },
  })
})

it('expands the first formula row before sizing, recalculates on edit and leaves the caller’s rows intact', async () => {
  const content = officeCreateContentSchema.parse({ format: 'xlsx', sheets: [{
    name: '账单', fillDown: ['C2:D3', 'E2:E4'],
    rows: [
      ['费率', 0.1],
      [5, 1, { formula: '=($A2-B2)*$B$1' }, { formula: 'IF(C2>0,"A2","")' }, { formula: 'SUM(C$2:C2)' }],
      [100, 10, null],
    ],
    regions: [{ range: 'C2:C3', role: 'output', numberFormat: '0.00' }],
  }] })
  if (content.format !== 'xlsx') throw new Error('Expected XLSX')
  const created = await applyOfficeContent(undefined, { ...content, operation: 'create' })
  expect(content.sheets[0].rows).toHaveLength(3)
  expect(content.sheets[0].rows[2]).toEqual([100, 10, null])
  expect(created.diagnostics).toEqual([])
  expect(created.calculation?.status).toBe('complete')
  const original = sheet(created.bytes)
  const at = (ref: string) => original.cells.find(cell => cell.cell === ref)
  expect(at('C3')).toMatchObject({ formula: '($A3-B3)*$B$1', display: '9.00', style: { background: '#CBF1E6' } })
  expect(at('D3')).toMatchObject({ formula: 'IF(C3>0,"A2","")', value: 'A2' })
  expect(at('E4')).toMatchObject({ formula: 'SUM(C$2:C4)', value: 9.4 })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { sheet: '账单', cell: 'B1', value: 0.2 },
  ] })
  expect(sheet(edited.bytes).cells.find(cell => cell.cell === 'C3')).toMatchObject({ value: 18, display: '18.00' })
})

it('keeps explicit values, reports their addresses and fills the remaining cells even after a missing seed', async () => {
  const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
    name: '表', rows: [[1, { formula: 'A1+1' }], [2, 0], [3, false], [4, { formula: '77' }], [5]],
    fillDown: ['A1:B5', 'C2:C3:C4'],
  }] })
  expect(result.calculation?.status).toBe('complete')
  expect(result.diagnostics.map(item => item.location)).toEqual(['表!A1', '表!B2', '表!B3', '表!B4', '表!C2:C3:C4'])
  expect(sheet(result.bytes).cells.filter(cell => cell.cell.startsWith('B')).map(cell => cell.value)).toEqual([2, 0, false, 77, 6])
})

it('identifies an unsupported source and keeps both the source and independent fill instructions', async () => {
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{
    name: '表', rows: [[{ formula: 'SUM(Table1[Amount])' }, { formula: '1+1' }]], fillDown: ['A1:B2'],
  }] })
  expect(created.diagnostics).toContainEqual(expect.objectContaining({
    location: '表!A1', code: 'xlsx-fill-skipped', message: expect.stringMatching(/A2.*结构化/),
  }))
  expect(sheet(created.bytes).cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(['SUM(Table1[Amount])', '1+1', '1+1'])
})
