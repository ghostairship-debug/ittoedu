// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { sheets, xlsxStylePart } from '../../src/main/workbench/office/xlsxContent'

const rule = { operator: 'greaterThan', value: 40, fillColor: 'FFF2CC' } as const
const inspect = (bytes: Uint8Array) => { const value = inspectOfficeContent(bytes, 'xlsx'); if (value.format !== 'xlsx') throw new Error('Expected XLSX'); return value.sheets[0] }
const serialize = (node: Node) => new XMLSerializer().serializeToString(node)
async function fixture() {
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[42], [0], ['42']] }, { name: 'Keep', rows: [['original']] }] })
  const styled = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:A3', style: { fillColor: 'DDEEFF', fontColor: '123456', bold: true, numberFormat: '0.00' } }] })
  const original = new OfficePackage(styled.bytes); original.setBinary('customXml/unmapped.bin', Uint8Array.of(4, 1, 255))
  const source = original.save(), result = await applyOfficeContent(source, { format: 'xlsx', operation: 'edit', edits: [{ type: 'conditionalFormat', sheet: 'Data', range: 'A1:A3', rule }] })
  return { source, bytes: result.bytes }
}
function differential(bytes: Uint8Array) {
  const pkg = new OfficePackage(bytes), part = xlsxStylePart(pkg)!
  const dxf = descendants(pkg.xml(part), NS.sheet, 'dxf')[0], pattern = descendants(dxf, NS.sheet, 'patternFill')[0]
  return { pkg, part, dxf, pattern }
}

describe('XLSX differential fill agrees with native Excel background semantics', () => {
  it('writes the intended color to bgColor and preserves native cell styles and every non-target part', async () => {
    const { source, bytes } = await fixture(), before = new OfficePackage(source), { pkg, part, dxf, pattern } = differential(bytes)
    expect(pattern.getAttribute('patternType')).toBe('solid')
    expect(children(pattern, NS.sheet, 'bgColor').map(node => node.getAttribute('rgb'))).toEqual(['FFFFF2CC'])
    expect(children(pattern, NS.sheet, 'fgColor').map(node => node.getAttribute('rgb'))).toEqual(['FFFFF2CC'])
    expect(children(dxf, NS.sheet, 'font')).toHaveLength(0)
    const sheetPart = sheets(pkg).find(sheet => sheet.name === 'Data')!.part
    for (const name of Object.keys(before.parts).filter(name => name !== part && name !== sheetPart)) expect(pkg.parts[name], name).toEqual(before.parts[name])
    for (const name of ['fonts', 'fills', 'borders', 'cellXfs', 'cellStyleXfs', 'numFmts']) {
      expect(children(pkg.xml(part).documentElement, NS.sheet, name).map(serialize), name).toEqual(children(before.xml(part).documentElement, NS.sheet, name).map(serialize))
    }
    const sheet = inspect(bytes), cells = sheet.cells
    expect(sheet.conditionalFormats).toMatchObject([{ supported: true, rule: { fillColor: 'FFFFF2CC' } }])
    expect(cells.find(cell => cell.cell === 'A1')).toMatchObject({ value: 42, conditionalStyle: { background: '#FFF2CC' }, style: { background: '#DDEEFF', color: '#123456', bold: true } })
    expect(cells.find(cell => cell.cell === 'A2')?.conditionalStyle).toBeUndefined()
    expect(cells.find(cell => cell.cell === 'A3')?.conditionalStyle).toBeUndefined()
  })

  it.each(['solid', 'omitted'] as const)('reads native background-only differential fills with %s patternType', async kind => {
    const { bytes } = await fixture(), { pkg, part, pattern } = differential(bytes)
    pattern.removeChild(children(pattern, NS.sheet, 'fgColor')[0])
    if (kind === 'omitted') pattern.removeAttribute('patternType')
    pkg.write(part); const native = pkg.save(), before = Uint8Array.from(native), sheet = inspect(native)
    expect(sheet.conditionalFormats).toMatchObject([{ supported: true, rule: { fillColor: 'FFFFF2CC' } }])
    expect(sheet.cells.find(cell => cell.cell === 'A1')?.conditionalStyle?.background).toBe('#FFF2CC')
    expect(native).toEqual(before)
  })

  it('uses differential background rather than a distinct pattern foreground', async () => {
    const { bytes } = await fixture(), { pkg, part, pattern } = differential(bytes)
    children(pattern, NS.sheet, 'fgColor')[0].setAttribute('rgb', 'FFFF0000'); pkg.write(part)
    expect(inspect(pkg.save()).cells.find(cell => cell.cell === 'A1')?.conditionalStyle?.background).toBe('#FFF2CC')
  })

  it('does not advertise an effective background or overwrite the preserved foreground-only legacy rule', async () => {
    const { bytes } = await fixture(), { pkg, part, pattern } = differential(bytes)
    pattern.removeChild(children(pattern, NS.sheet, 'bgColor')[0]); pkg.write(part)
    const legacy = pkg.save(), before = Uint8Array.from(legacy), sheet = inspect(legacy)
    expect(sheet.conditionalFormats).toMatchObject([{ supported: false }])
    expect(sheet.cells.find(cell => cell.cell === 'A1')?.conditionalStyle).toBeUndefined()
    await expect(applyOfficeContent(legacy, { format: 'xlsx', operation: 'edit', edits: [{ type: 'conditionalFormat', sheet: 'Data', range: 'A1:A3', rule }] })).rejects.toMatchObject({ name: 'UserFacingError', title: '无法覆盖复杂原件规则' })
    expect(legacy).toEqual(before)
  })
})
