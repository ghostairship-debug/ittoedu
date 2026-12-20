// @vitest-environment node
import { Document, Header, Packer, Paragraph } from 'docx'
import { strFromU8, strToU8 } from 'fflate'
import { expect, it } from 'vitest'
import { prepareOfficeFileCandidate, validateOfficeFileCandidate } from '../../src/main/workbench/office/officeFileCandidate'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { editXlsx, inspectXlsx, sheets } from '../../src/main/workbench/office/xlsxContent'
import { descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'

async function letter() {
  const base = await Packer.toBuffer(new Document({ sections: [{
    headers: { default: new Header({ children: [new Paragraph('活动通知')] }) },
    children: [new Paragraph('上午场'), new Paragraph('办公室')],
  }] }))
  const pkg = new OfficePackage(base), main = pkg.main()
  const header = Object.keys(pkg.parts).find(part => /^word\/header\d+\.xml$/.test(part))!
  const edit = (part: string, text: string) => {
    descendants(pkg.xml(part), NS.word, 't')[0].textContent = text
    pkg.write(part)
  }
  return { base, pkg, main, header, edit }
}

it('uses actual changed parts when a returned file has no declared ranges and retains the frozen scope', async () => {
  const { base, pkg, main, header, edit } = await letter()
  const selection = { format: 'docx' as const, start: { paragraph: 0, offset: 0 }, end: { paragraph: 0, offset: 3 }, wholeParagraphs: [0] }
  const plan = { format: 'docx' as const }
  pkg.setBinary(header, strToU8(strFromU8(pkg.parts[header]).replace('xmlns:w=', 'xmlns:w2=').replaceAll('w:', 'w2:')))
  expect(validateOfficeFileCandidate(base, pkg.save(), plan).changedParts).toEqual([])
  edit(main, '下午场')
  const single = validateOfficeFileCandidate(base, pkg.save(), plan, selection)
  expect(single.changedParts).toEqual([main])
  expect(textOf(new OfficePackage(single.bytes).xml(main), NS.word)).toBe('下午场办公室')
  edit(header, '开放日')
  const both = pkg.save()
  expect(validateOfficeFileCandidate(base, both, plan).changedParts.sort()).toEqual([header, main].sort())
  expect(() => validateOfficeFileCandidate(base, both, plan, selection)).toThrow('所选段落之外')
  const onlyMain = { part: main, partVersion: new OfficePackage(base).partVersion(main) }
  expect(() => validateOfficeFileCandidate(base, both, { ...plan, changes: [onlyMain] })).toThrow('未声明的部件变化')
  expect(() => validateOfficeFileCandidate(base, single.bytes, { ...plan, changes: [] })).toThrow('未声明')
})

it('still validates relationships for a package without a declared plan', async () => {
  const { base, pkg, header } = await letter()
  const rels = 'word/_rels/document.xml.rels'
  descendants(pkg.xml(rels), NS.relationship, 'Relationship')
    .find(node => node.getAttribute('Type')?.endsWith('/header'))!.setAttribute('Target', header + '.missing')
  pkg.write(rels)
  expect(() => validateOfficeFileCandidate(base, pkg.save(), { format: 'docx' })).toThrow('缺少目标部件')
})

it('takes only identified selected inputs from a reserialized workbook and recalculates the issued formulas', async () => {
  const plan = { format: 'xlsx' as const }, selection = { ...plan, sheet: 'Tickets', range: 'B2' }
  const { bytes } = await applyOfficeContent(undefined, { ...plan, operation: 'create', sheets: [
    { name: selection.sheet, header: true, rows: [['Area', 'Total', 'Available'], ['Upper', 30, { formula: 'B2-4' }], ['Lower', 28, null]] },
  ] })
  const pkg = new OfficePackage(bytes), sheet = sheets(pkg)[0]
  editXlsx(pkg, { ...plan, operation: 'edit', edits: [{ sheet: selection.sheet, cell: 'B2', value: 17 }] })
  // An external writer changes the package metadata and leaves a stale
  // formula cache. Neither belongs to the authorized input.
  const props = 'docProps/core.xml'
  pkg.xml(props).documentElement.setAttribute('revision', '2')
  pkg.write(props)
  const candidate = pkg.save()
  expect(validateOfficeFileCandidate(bytes, candidate, plan, selection).changedParts).toEqual([sheet.part])
  const accepted = await prepareOfficeFileCandidate(bytes, candidate, plan, selection)
  expect(accepted.changedParts).not.toContain(props)
  expect(accepted.diagnostics).toContainEqual({ code: 'xlsx-selected-inputs', message: expect.stringContaining('选区内 1 个单元格的输入值') })
  const grid = inspectXlsx(new OfficePackage(accepted.bytes)).sheets[0].cells
  expect(grid.find(c => c.cell === 'B2')).toMatchObject({ value: 17 })
  expect(grid.find(c => c.cell === 'C2')).toMatchObject({ formula: 'B2-4', value: 13 })
  expect(() => validateOfficeFileCandidate(bytes, candidate, { ...plan, changes: [] }, selection)).toThrow('未声明')

  const change = (cell: string, value: number | { formula: string }) => {
    const other = new OfficePackage(candidate)
    editXlsx(other, { ...plan, operation: 'edit', edits: [{ sheet: selection.sheet, cell, value }] })
    return validateOfficeFileCandidate(bytes, other.save(), plan, selection)
  }
  expect(() => change('B3', 31)).toThrow('所选单元格之外')
  expect(() => change('C2', { formula: 'B2-6' })).toThrow('公式')
  const protection = sheet.xml.createElementNS(NS.sheet, 'sheetProtection')
  protection.setAttribute('sheet', '1')
  sheet.xml.documentElement.appendChild(protection)
  pkg.write(sheet.part)
  expect(() => validateOfficeFileCandidate(bytes, pkg.save(), plan, selection)).toThrow('结构')
})

it('retains legitimate native formatting and formula changes confined to a selected cell', async () => {
  const plan = { format: 'xlsx' as const }, selection = { ...plan, sheet: 'Calc', range: 'B2' }
  const { bytes } = await applyOfficeContent(undefined, { ...plan, operation: 'create', sheets: [
    { name: selection.sheet, header: true, rows: [['Area', 'Total'], ['Upper', 30]] },
  ] })
  const pkg = new OfficePackage(bytes), sheet = sheets(pkg)[0]
  editXlsx(pkg, { ...plan, operation: 'edit', edits: [{ sheet: selection.sheet, cell: 'B2', value: { formula: '10+7' } }] })
  const cell = (address: string) => descendants(sheet.xml, NS.sheet, 'c').find(c => c.getAttribute('r') === address)!
  cell('B2').setAttribute('s', cell('B1').getAttribute('s')!)
  pkg.write(sheet.part)
  const result = validateOfficeFileCandidate(bytes, pkg.save(), plan, selection)
  expect(result.diagnostics).toEqual([])
  expect(inspectXlsx(new OfficePackage(result.bytes)).sheets[0].cells.find(c => c.cell === 'B2'))
    .toMatchObject({ formula: '10+7', style: { bold: true } })
})
