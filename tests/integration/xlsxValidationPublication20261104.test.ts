// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeObjectEdit } from '../../src/main/workbench/office/officeObjectCompiler'
import { prepareOfficeFileCandidate } from '../../src/main/workbench/office/officeFileCandidate'
import { mergeOfficeContent } from '../../src/main/workbench/office/officeDraftMerge'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'

async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[10, 'Keep']] }] })
  return (await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'dataValidation', sheet: 'Data', range: 'A1', rule: { kind: 'number', minimum: 0, maximum: 100, allowBlank: false } },
  ] })).bytes
}
const value = (bytes: Uint8Array) => { const inspection = inspectOfficeContent(bytes, 'xlsx'); if (inspection.format !== 'xlsx') throw new Error('Expected workbook'); return inspection.sheets[0].cells.find(cell => cell.cell === 'A1')?.value }

it('refuses invalid values from native object editing before returning publishable bytes', async () => {
  const original = await fixture(), copy = Uint8Array.from(original)
  await expect(applyOfficeObjectEdit(original, { format: 'xlsx', target: { sheet: 'Data', cell: 'A1' },
    native: { path: [], xml: `<c xmlns="${NS.sheet}" r="A1"><v>150</v></c>` } })).rejects.toThrow('Data!A1')
  expect(original).toEqual(copy); expect(value(original)).toBe(10)
})

it('does not let a complete candidate bypass an existing stopping validation rule', async () => {
  const original = await fixture(), before = new OfficePackage(original), candidate = new OfficePackage(original), part = 'xl/worksheets/sheet1.xml'
  const cell = descendants(candidate.xml(part), NS.sheet, 'c').find(node => node.getAttribute('r') === 'A1')!
  children(cell, NS.sheet, 'v')[0].textContent = '150'; candidate.write(part)
  await expect(prepareOfficeFileCandidate(original, candidate.save(), { format: 'xlsx', changes: [{ part, partVersion: before.partVersion(part) }] })).rejects.toThrow('0 至 100')
  expect(value(original)).toBe(10)
})

it('validates a delayed input against the human rule that survived three-way merging', async () => {
  const original = await fixture()
  const proposed = await applyOfficeContent(original, { format: 'xlsx', operation: 'edit', edits: [{ sheet: 'Data', cell: 'A1', value: 42 }] })
  const human = await applyOfficeContent(original, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'dataValidation', sheet: 'Data', range: 'A1', rule: { kind: 'number', minimum: 0, maximum: 40, allowBlank: false } },
  ] })
  await expect(mergeOfficeContent(original, proposed, human.bytes)).rejects.toThrow('0 至 40')
  expect(value(human.bytes)).toBe(10)
  const current = inspectOfficeContent(human.bytes, 'xlsx')
  expect(current.format === 'xlsx' && current.sheets[0].dataValidations?.[0].rule).toMatchObject({ maximum: 40 })
})

it('moves validation and dependent formulas with their cells even when a new value matches the previous occupant', async () => {
  const sheet = 'Data', edit = { format: 'xlsx', operation: 'edit' } as const
  const source = await applyOfficeContent(await fixture(), { ...edit, edits: [
    { sheet, cell: 'A2', value: 150 }, { sheet, cell: 'C1', value: { formula: 'A1+1' } },
    { type: 'dataValidation', sheet, range: 'B1:B3', rule: { kind: 'list', values: ['Keep', 'Next'] } },
  ] })
  const insert = { type: 'insertRows', sheet, index: 1, count: 1 } as const
  await expect(applyOfficeContent(source.bytes, { ...edit, edits: [insert, { sheet, cell: 'A2', value: 150 }] }))
    .rejects.toThrow('Data!A2')
  const shifted = await applyOfficeContent(source.bytes, { ...edit, edits: [
    insert, { type: 'insertColumns', sheet, index: 1, count: 1 }, { sheet, cell: 'B2', value: 27 },
  ] })
  const result = inspectOfficeContent(shifted.bytes, 'xlsx')
  if (result.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(result.sheets[0].dataValidations).toMatchObject([
    { ranges: ['B2'], enforce: true, rule: { maximum: 100, allowBlank: false } },
    { ranges: ['C2:C4'], rule: { values: ['Keep', 'Next'] } },
  ])
  expect(result.sheets[0].cells.find(c => c.cell === 'D2')).toMatchObject({ formula: 'B2+1', value: 28 })
  const removed = await applyOfficeContent(shifted.bytes, { ...edit, edits: [{ type: 'deleteRows', sheet, index: 2, count: 1 }] })
  expect(inspectOfficeContent(removed.bytes, 'xlsx')).toMatchObject({ sheets: [{ dataValidations: [{ ranges: ['C2:C3'] }] }] })
})

it('keeps a formula-driven validation out of unsupported axis changes', async () => {
  const pkg = new OfficePackage(await fixture()), part = 'xl/worksheets/sheet1.xml'
  descendants(pkg.xml(part), NS.sheet, 'formula2')[0].textContent = '$D$1'
  pkg.write(part)
  await expect(applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit',
    edits: [{ type: 'insertRows', sheet: 'Data', index: 1, count: 1 }] })).rejects.toThrow('复杂数据验证')
})

it('keeps validation inside alternate XML markup protected during structural edits', async () => {
  const pkg = new OfficePackage(await fixture()), part = 'xl/worksheets/sheet1.xml', xml = pkg.xml(part)
  const rules = descendants(xml, NS.sheet, 'dataValidations')[0]
  const ns = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
  const alternate = xml.createElementNS(ns, 'mc:AlternateContent')
  const fallback = xml.createElementNS(ns, 'mc:Fallback')
  xml.documentElement.replaceChild(alternate, rules)
  alternate.appendChild(fallback)
  fallback.appendChild(rules)
  pkg.write(part)
  await expect(applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit',
    edits: [{ type: 'insertRows', sheet: 'Data', index: 1, count: 1 }] })).rejects.toThrow('扩展数据验证')
})
