// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { sheets, xlsxStylePart } from '../../src/main/workbench/office/xlsxContent'

async function fixture() { return (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[1, 2], [3, 4]] }] })).bytes }
function view(bytes: Uint8Array) { const value = inspectOfficeContent(bytes, 'xlsx'); if (value.format !== 'xlsx') throw new Error('Expected XLSX'); return value.sheets[0] }
const serialize = (node: Node) => new XMLSerializer().serializeToString(node)
function fontAt(pkg: OfficePackage, ref: string) {
  const sheet = sheets(pkg)[0], part = xlsxStylePart(pkg)!, root = pkg.xml(part).documentElement
  const cell = descendants(sheet.xml, NS.sheet, 'c').find(node => node.getAttribute('r') === ref)!
  const xf = children(children(root, NS.sheet, 'cellXfs')[0], NS.sheet, 'xf')[Number(cell.getAttribute('s') || 0)]
  const fonts = children(children(root, NS.sheet, 'fonts')[0], NS.sheet, 'font'), font = fonts[Number(xf.getAttribute('fontId') || 0)]
  return { cell, font, fonts, part, sheetPart: sheet.part }
}
async function themeFontFixture(scheme: 'minor' | 'major') {
  const pkg = new OfficePackage(await fixture()), { font, part } = fontAt(pkg, 'A1')
  font.textContent = ''
  for (const [name, attribute, value] of [['name', 'val', '等线'], ['charset', 'val', '134'], ['family', 'val', '2'], ['color', 'theme', '1'], ['sz', 'val', '11'], ['scheme', 'val', scheme]]) {
    const child = font.ownerDocument.createElementNS(NS.sheet, name); child.setAttribute(attribute, value); font.appendChild(child)
  }
  pkg.write(part); return pkg.save()
}
function expectFontEditPreservation(before: OfficePackage, after: OfficePackage) {
  const original = fontAt(before, 'A1'), current = fontAt(after, 'A1')
  expect(current.fonts.slice(0, original.fonts.length).map(serialize)).toEqual(original.fonts.map(serialize))
  for (const ref of ['B1', 'A2']) {
    expect(serialize(fontAt(after, ref).cell), ref).toBe(serialize(fontAt(before, ref).cell))
    expect(serialize(fontAt(after, ref).font), ref).toBe(serialize(fontAt(before, ref).font))
  }
  expect(Object.keys(after.parts).sort()).toEqual(Object.keys(before.parts).sort())
  for (const name of Object.keys(before.parts).filter(name => name !== original.part && name !== original.sheetPart)) expect(after.parts[name], name).toEqual(before.parts[name])
}
async function configured(attribute: string, value: string) {
  const pkg = new OfficePackage(await fixture()), workbook = pkg.xml(pkg.main()), sheet = pkg.xml('xl/worksheets/sheet1.xml')
  const settings = children(workbook.documentElement, NS.sheet, 'calcPr')[0]; settings.setAttribute(attribute, value); pkg.write(pkg.main())
  const row = children(children(sheet.documentElement, NS.sheet, 'sheetData')[0], NS.sheet, 'row')[0], cell = children(row, NS.sheet, 'c')[1]
  const formula = sheet.createElementNS(NS.sheet, 'f'); formula.textContent = 'A1*2'; cell.insertBefore(formula, cell.firstChild); pkg.write('xl/worksheets/sheet1.xml')
  return pkg.save()
}

describe('direct spreadsheet font and border controls', () => {
  it('roundtrips font, size and underline while outside borders retain existing inside edges', async () => {
    const source = await fixture()
    const first = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: {
      fontFamily: 'Arial', fontSize: 18, underline: true, border: { preset: 'all', line: 'thin', color: '4472C4' },
    } }] })
    expect(first.calculation).toBeUndefined()
    for (const cell of view(first.bytes).cells) expect(cell.style).toMatchObject({ fontFamily: 'Arial', fontSize: 18, underline: true,
      border: { left: { style: 'thin', color: '#4472C4' }, right: { style: 'thin', color: '#4472C4' }, top: { style: 'thin', color: '#4472C4' }, bottom: { style: 'thin', color: '#4472C4' } } })
    const outside = await applyOfficeContent(first.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { border: { preset: 'outside', line: 'medium', color: 'C00000' } } }] })
    const a1 = view(outside.bytes).cells.find(cell => cell.cell === 'A1')!
    expect(a1.style?.border).toEqual({ left: { style: 'medium', color: '#C00000' }, top: { style: 'medium', color: '#C00000' }, right: { style: 'thin', color: '#4472C4' }, bottom: { style: 'thin', color: '#4472C4' } })
    const clear = await applyOfficeContent(outside.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:B2', style: { underline: false, border: { preset: 'none' } } }] })
    for (const cell of view(clear.bytes).cells) { expect(cell.style?.border).toBeUndefined(); expect(cell.style).toMatchObject({ fontFamily: 'Arial', fontSize: 18, underline: false }) }
  })

  it('escapes font names and rejects characters that would corrupt OOXML', async () => {
    const source = await fixture()
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { fontFamily: 'Example "Name" & Serif' } }] })
    expect(view(result.bytes).cells.find(cell => cell.cell === 'A1')?.style?.fontFamily).toBe('Example "Name" & Serif')
    await expect(applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { fontFamily: 'Bad\u0000Font' } }] })).rejects.toThrow('XML')
  })

  it.each(['minor', 'major'] as const)('explicit spreadsheet font family overrides the %s theme only in selected cells', async scheme => {
    const source = await themeFontFixture(scheme), before = new OfficePackage(source)
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [
      { type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { fontFamily: 'Arial' } },
      { type: 'rangeStyle', sheet: 'Data', range: 'B2', style: { fontFamily: 'Arial' } },
    ] })
    expect(result.calculation).toBeUndefined()
    const after = new OfficePackage(result.bytes)
    for (const ref of ['A1', 'B2']) {
      const font = fontAt(after, ref).font, prior = fontAt(before, ref).font
      expect(children(font, NS.sheet, 'name').map(node => node.getAttribute('val')), ref).toEqual(['Arial'])
      expect(children(font, NS.sheet, 'scheme').map(node => node.getAttribute('val')), ref).toEqual(['none'])
      const preserved = (node: Element) => children(node, NS.sheet, '*').filter(child => !['name', 'scheme'].includes(child.localName)).map(serialize)
      expect(preserved(font), ref).toEqual(preserved(prior))
    }
    expectFontEditPreservation(before, after)
  })

  it.each(['minor', 'major'] as const)('bold and fill retain the %s theme font and all unselected cells', async scheme => {
    const source = await themeFontFixture(scheme), before = new OfficePackage(source)
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [
      { type: 'rangeStyle', sheet: 'Data', range: 'A1', style: { bold: true } },
      { type: 'rangeStyle', sheet: 'Data', range: 'B2', style: { fillColor: 'FFF2CC' } },
    ] })
    expect(result.calculation).toBeUndefined()
    const after = new OfficePackage(result.bytes), font = fontAt(after, 'A1').font
    expect(children(font, NS.sheet, 'name').map(node => node.getAttribute('val'))).toEqual(['等线'])
    expect(children(font, NS.sheet, 'scheme').map(node => node.getAttribute('val'))).toEqual([scheme])
    expect(children(font, NS.sheet, '*').filter(child => child.localName !== 'b').map(serialize)).toEqual(children(fontAt(before, 'A1').font, NS.sheet, '*').map(serialize))
    expect(serialize(fontAt(after, 'B2').font)).toBe(serialize(fontAt(before, 'B2').font))
    expect(view(result.bytes).cells.find(cell => cell.cell === 'A1')?.style?.bold).toBe(true)
    expect(view(result.bytes).cells.find(cell => cell.cell === 'B2')?.style?.background).toBe('#FFF2CC')
    expectFontEditPreservation(before, after)
  })
})

describe('calculation settings are preserved and not silently approximated', () => {
  it.each([{ attribute: 'fullPrecision', value: '0', code: 'formula-precision-not-supported' }, { attribute: 'iterate', value: 'true', code: 'formula-iteration-not-supported' }])('reports partial for $attribute=$value', async ({ attribute, value, code }) => {
    const source = await configured(attribute, value)
    const result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ sheet: 'Data', cell: 'A1', value: 3 }] })
    expect(result.calculation?.status).toBe('partial'); expect(result.calculation?.values).toEqual([])
    expect(result.diagnostics.some(issue => issue.code === code)).toBe(true)
    expect(view(result.bytes).cells.find(cell => cell.cell === 'B1')).toMatchObject({ formula: 'A1*2', value: null })
    const pkg = new OfficePackage(result.bytes)
    expect(children(pkg.xml(pkg.main()).documentElement, NS.sheet, 'calcPr')[0].getAttribute(attribute)).toBe(value)
  })
})
