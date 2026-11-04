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
