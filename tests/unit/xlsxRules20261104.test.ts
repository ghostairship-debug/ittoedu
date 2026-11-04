// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { unzipSync, zipSync } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { xlsxConditionalStyle, xlsxValidationFeedback } from '../../src/shared/workbench/xlsxRules'
import type { OfficeCellValue, OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import { UserFacingError } from '../../src/shared/errors'

const edit = (bytes: Uint8Array, edits: Extract<OfficeEditContent, { format: 'xlsx' }>['edits']) => applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits })
const inspect = (bytes: Uint8Array) => { const result = inspectOfficeContent(bytes, 'xlsx'); if (result.format !== 'xlsx') throw new Error('Expected xlsx'); return result.sheets[0] }
async function fixture(rows: OfficeCellValue[][]) {
  const result = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows }, { name: 'Keep', rows: [['untouched']] }] })
  const parts = unzipSync(result.bytes); parts['customXml/opaque.bin'] = Uint8Array.of(3, 2, 1, 255); return zipSync(parts)
}
const cell = (bytes: Uint8Array, ref: string) => inspect(bytes).cells.find(value => value.cell === ref)
function nativeRule(bytes: Uint8Array, kind: 'validation' | 'condition', ref: string): Uint8Array {
  const pkg = new OfficePackage(bytes), xml = pkg.xml('xl/worksheets/sheet1.xml'), node = xml.createElementNS(NS.sheet, kind === 'validation' ? 'dataValidation' : 'conditionalFormatting')
  node.setAttribute('sqref', ref)
  if (kind === 'validation') {
    node.setAttribute('type', 'custom'); node.setAttribute('showErrorMessage', '1'); node.setAttribute('errorStyle', 'stop')
    const formula = xml.createElementNS(NS.sheet, 'formula1'); formula.textContent = 'MOD(E1,2)=0'; node.appendChild(formula)
    let container = children(xml.documentElement, NS.sheet, 'dataValidations')[0]
    if (!container) { container = xml.createElementNS(NS.sheet, 'dataValidations'); xml.documentElement.appendChild(container) }
    container.appendChild(node); container.setAttribute('count', String(children(container, NS.sheet, 'dataValidation').length))
  } else {
    const styleXml = pkg.xml('xl/styles.xml'); let dxfs = children(styleXml.documentElement, NS.sheet, 'dxfs')[0]
    if (!dxfs) { dxfs = styleXml.createElementNS(NS.sheet, 'dxfs'); styleXml.documentElement.appendChild(dxfs) }
    const dxf = styleXml.createElementNS(NS.sheet, 'dxf'), fill = styleXml.createElementNS(NS.sheet, 'fill'), pattern = styleXml.createElementNS(NS.sheet, 'patternFill'), color = styleXml.createElementNS(NS.sheet, 'fgColor')
    pattern.setAttribute('patternType', 'solid'); color.setAttribute('rgb', 'FFC6EFCE'); pattern.appendChild(color)
    const background = styleXml.createElementNS(NS.sheet, 'bgColor'); background.setAttribute('rgb', 'FFC6EFCE'); pattern.appendChild(background)
    fill.appendChild(pattern); dxf.appendChild(fill); dxfs.appendChild(dxf); dxfs.setAttribute('count', '1'); pkg.write('xl/styles.xml')
    const rule = xml.createElementNS(NS.sheet, 'cfRule'); rule.setAttribute('type', 'expression'); rule.setAttribute('priority', '1'); rule.setAttribute('dxfId', '0')
    const formula = xml.createElementNS(NS.sheet, 'formula'); formula.textContent = 'MOD(E1,2)=0'; rule.appendChild(formula); node.appendChild(rule); xml.documentElement.appendChild(node)
  }
  pkg.write('xl/worksheets/sheet1.xml'); return pkg.save()
}
const numberRule = { kind: 'number', minimum: 0, maximum: 100, allowBlank: false } as const
async function timed<T>(label: string, task: () => Promise<T>): Promise<T> { const started = performance.now(); try { return await task() } finally { console.info(`[xlsx-rules-timing] ${label}: ${Math.round(performance.now() - started)} ms`) } }

describe('XLSX data validation and conditional formats preserve original rules', () => {
  it('keeps existing invalid values visible and publishes a native list rule plus direct options', async () => {
    const source = await fixture([['未分类'], ['进行中'], [null]]), original = unzipSync(source)
    const result = await edit(source, [{ type: 'dataValidation', sheet: 'Data', range: 'A3:A1', rule: { kind: 'list', values: ['待处理', '进行中', '已完成'], allowBlank: true } }])
    const sheet = inspect(result.bytes)
    expect(sheet.dataValidations).toMatchObject([{ supported: true, enforce: true, ranges: ['A1:A3'], rule: { kind: 'list', values: ['待处理', '进行中', '已完成'], allowBlank: true } }])
    expect(cell(result.bytes, 'A1')).toMatchObject({ value: '未分类', validation: { state: 'invalid', options: ['待处理', '进行中', '已完成'] } })
    expect(cell(result.bytes, 'A2')?.validation?.state).toBe('valid')
    const after = unzipSync(result.bytes)
    expect(after['xl/worksheets/sheet2.xml']).toEqual(original['xl/worksheets/sheet2.xml']); expect(after['customXml/opaque.bin']).toEqual(original['customXml/opaque.bin'])
    const chosen = await edit(result.bytes, [{ sheet: 'Data', cell: 'A1', value: '已完成' }]); expect(cell(chosen.bytes, 'A1')?.validation?.state).toBe('valid')
  })

  it('rejects invalid pasted values atomically and checks the final value of a multi-edit transaction', async () => {
    const base = await fixture([['outside', 50], [null, 90]])
    const original = (await edit(base, [{ type: 'dataValidation', sheet: 'Data', range: 'B1:B3', rule: numberRule }])).bytes, copy = Uint8Array.from(original)
    const rejected = edit(original, [{ sheet: 'Data', cell: 'A1', value: 'changed' }, { sheet: 'Data', cell: 'B2', value: 101 }])
    await expect(rejected).rejects.toBeInstanceOf(UserFacingError)
    await expect(rejected).rejects.toMatchObject({ title: '输入不符合数据验证', message: expect.stringContaining('Data!B2：请输入 0 至 100'), suggestion: '请按所示规则修正输入后重试。' })
    expect(original).toEqual(copy); expect(cell(original, 'A1')?.value).toBe('outside'); expect(cell(original, 'B2')?.value).toBe(90)
    for (const value of ['50', true, null]) await expect(edit(original, [{ sheet: 'Data', cell: 'B2', value }])).rejects.toThrow('当前修改未应用')
    const finalValue = await edit(original, [{ sheet: 'Data', cell: 'B2', value: 101 }, { sheet: 'Data', cell: 'B2', value: 75 }])
    expect(cell(finalValue.bytes, 'B2')).toMatchObject({ value: 75, validation: { state: 'valid' } })
    const removed = await edit(original, [{ sheet: 'Data', cell: 'B2', value: 101 }, { type: 'dataValidation', sheet: 'Data', range: 'B1:B3', rule: null }])
    expect(cell(removed.bytes, 'B2')?.value).toBe(101); expect(inspect(removed.bytes).dataValidations).toBeUndefined()
  })

  it('validates this candidate formula result after calculation and refuses unresolved formulas', async () => {
    const original = (await timed('formula-fixture', async () => edit(await fixture([[50]]), [{ type: 'dataValidation', sheet: 'Data', range: 'A1', rule: numberRule }]))).bytes
    const valid = await timed('formula-valid', () => edit(original, [{ sheet: 'Data', cell: 'A1', value: { formula: '10+5' } }]))
    expect(valid.calculation?.status).toBe('complete'); expect(cell(valid.bytes, 'A1')).toMatchObject({ formula: '10+5', value: 15, validation: { state: 'valid' } })
    await expect(timed('formula-outside', () => edit(original, [{ sheet: 'Data', cell: 'A1', value: { formula: '100+1' } }]))).rejects.toThrow('0 至 100')
    await expect(timed('formula-unresolved', () => edit(original, [{ sheet: 'Data', cell: 'A1', value: { formula: 'IFERROR(UNKNOWN_RULE_FUNCTION(1),0)' } }]))).rejects.toThrow('尚未得到可靠计算结果')
    expect(cell(original, 'A1')?.value).toBe(50)
  })

  it('preserves unrelated complex validation and refuses overlap or removal outside the requested range', async () => {
    const source = nativeRule(await fixture([[1, null, null, null, 2]]), 'validation', 'E1:E3'), serializer = new XMLSerializer()
    const previous = serializer.serializeToString(descendants(new OfficePackage(source).xml('xl/worksheets/sheet1.xml'), NS.sheet, 'dataValidation')[0])
    const result = await edit(source, [{ type: 'dataValidation', sheet: 'Data', range: 'A1:A3', rule: { ...numberRule, allowBlank: true } }])
    const current = descendants(new OfficePackage(result.bytes).xml('xl/worksheets/sheet1.xml'), NS.sheet, 'dataValidation').find(node => node.getAttribute('sqref') === 'E1:E3')!
    expect(serializer.serializeToString(current)).toBe(previous)
    expect(inspect(result.bytes).dataValidations?.find(rule => rule.ranges[0] === 'E1:E3')?.supported).toBe(false)
    const partial = edit(result.bytes, [{ type: 'dataValidation', sheet: 'Data', range: 'A2', rule: null }])
    await expect(partial).rejects.toBeInstanceOf(UserFacingError)
    await expect(partial).rejects.toMatchObject({ title: '请选中完整规则范围', message: expect.stringContaining('完整范围') })
    await expect(edit(result.bytes, [{ type: 'dataValidation', sheet: 'Data', range: 'E1:E3', rule: numberRule }])).rejects.toThrow('复杂规则')
    await expect(edit(result.bytes, [{ sheet: 'Data', cell: 'E1', value: 4 }])).rejects.toThrow('复杂数据验证')
  })

  it('renders numeric threshold colors and preserves original cell formats without coloring text lookalikes', async () => {
    const source = await fixture([[1], [10], ['10'], [{ formula: '5+5' }]])
    const styled = await edit(source, [{ type: 'rangeStyle', sheet: 'Data', range: 'A1:A4', style: { bold: true, fontColor: '0000FF', numberFormat: '0.00' } }])
    const result = await edit(styled.bytes, [{ type: 'conditionalFormat', sheet: 'Data', range: 'A4:A1', rule: { operator: 'greaterThan', value: 5, fillColor: 'FFF2CC', fontColor: '9C0006' } }])
    expect(cell(result.bytes, 'A2')).toMatchObject({ value: 10, display: '10.00', style: { bold: true, color: '#0000FF' }, conditionalStyle: { background: '#FFF2CC', color: '#9C0006' } })
    expect(cell(result.bytes, 'A1')?.conditionalStyle).toBeUndefined(); expect(cell(result.bytes, 'A3')?.conditionalStyle).toBeUndefined()
    expect(cell(result.bytes, 'A4')?.conditionalStyle?.background).toBe('#FFF2CC')
    const pkg = new OfficePackage(result.bytes), rule = descendants(pkg.xml('xl/worksheets/sheet1.xml'), NS.sheet, 'cfRule')[0]
    expect(children(rule, NS.sheet, 'formula')[0].textContent).toBe('AND(ISNUMBER(A1),A1>5)')
    const reopened = inspect(Uint8Array.from(result.bytes)); expect(reopened.conditionalFormats?.[0]).toMatchObject({ supported: true, ranges: ['A1:A4'] })
    const changed = await edit(result.bytes, [{ sheet: 'Data', cell: 'A2', value: 3 }]); expect(cell(changed.bytes, 'A2')?.conditionalStyle).toBeUndefined()
  })

  it('reuses differential styles, keeps complex rules unchanged and rejects partial replacement', async () => {
    const source = nativeRule(await fixture([[2, 4, 6]]), 'condition', 'E1:E3'), serializer = new XMLSerializer()
    const originalRule = serializer.serializeToString(descendants(new OfficePackage(source).xml('xl/worksheets/sheet1.xml'), NS.sheet, 'conditionalFormatting')[0])
    const result = await edit(source, [
      { type: 'conditionalFormat', sheet: 'Data', range: 'A1:A3', rule: { operator: 'between', value: 0, maximum: 5, fillColor: 'C6EFCE' } },
      { type: 'conditionalFormat', sheet: 'Data', range: 'C1:C3', rule: { operator: 'equal', value: 6, fillColor: 'C6EFCE' } },
    ])
    const pkg = new OfficePackage(result.bytes), rules = descendants(pkg.xml('xl/worksheets/sheet1.xml'), NS.sheet, 'conditionalFormatting')
    expect(serializer.serializeToString(rules.find(node => node.getAttribute('sqref') === 'E1:E3')!)).toBe(originalRule)
    expect(descendants(pkg.xml('xl/styles.xml'), NS.sheet, 'dxf')).toHaveLength(1)
    expect(cell(result.bytes, 'A1')?.conditionalStyle?.background).toBe('#C6EFCE'); expect(cell(result.bytes, 'C1')?.conditionalStyle?.background).toBe('#C6EFCE')
    await expect(edit(result.bytes, [{ type: 'conditionalFormat', sheet: 'Data', range: 'A2:A3', rule: null }])).rejects.toThrow('完整范围')
    await expect(edit(result.bytes, [{ type: 'conditionalFormat', sheet: 'Data', range: 'E1:E3', rule: null }])).rejects.toThrow('复杂规则')
    const cleared = await edit(result.bytes, [{ type: 'conditionalFormat', sheet: 'Data', range: 'A1:A3', rule: null }]); expect(cell(cleared.bytes, 'A1')?.conditionalStyle).toBeUndefined(); expect(cell(cleared.bytes, 'C1')?.conditionalStyle?.background).toBe('#C6EFCE')
  })

  it('refuses overlapping extended rules and shows unrecognized rules without crashing inspection', async () => {
    const pkg = new OfficePackage(await fixture([[1]])), xml = pkg.xml('xl/worksheets/sheet1.xml'), extNs = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main'
    const ext = xml.createElementNS(NS.sheet, 'extLst'), wrapper = xml.createElementNS(NS.sheet, 'ext'); wrapper.setAttribute('uri', '{rule-test}')
    const validation = xml.createElementNS(extNs, 'x14:dataValidation'); validation.setAttribute('showErrorMessage', '1'); validation.setAttribute('type', 'custom')
    const range = xml.createElementNS('http://schemas.microsoft.com/office/excel/2006/main', 'xm:sqref'); range.textContent = 'A1:A3'; validation.appendChild(range); wrapper.appendChild(validation); ext.appendChild(wrapper); xml.documentElement.appendChild(ext); pkg.write('xl/worksheets/sheet1.xml')
    const source = pkg.save(); expect(inspect(source).dataValidations).toMatchObject([{ supported: false, ranges: ['A1:A3'] }])
    await expect(edit(source, [{ type: 'dataValidation', sheet: 'Data', range: 'A1:A3', rule: numberRule }])).rejects.toThrow('扩展规则')
    await expect(edit(source, [{ sheet: 'Data', cell: 'A1', value: 2 }])).rejects.toThrow('扩展数据验证')
  })

  it('uses inclusive numeric bounds and integer rules and suppresses unreliable mixed conditional previews', () => {
    const rule = { id: 'v', ranges: ['A1'], supported: true, enforce: true, message: '', rule: { ...numberRule, whole: true } }
    expect(xlsxValidationFeedback(0, rule).state).toBe('valid'); expect(xlsxValidationFeedback(100, rule).state).toBe('valid')
    expect(xlsxValidationFeedback(0.5, rule).state).toBe('invalid'); expect(xlsxValidationFeedback('1', rule).state).toBe('invalid')
    expect(xlsxConditionalStyle(10, [
      { id: 'unknown', ranges: ['A1'], supported: false, priority: 1, message: 'unknown' },
      { id: 'simple', ranges: ['A1'], supported: true, priority: 2, message: '', rule: { operator: 'greaterThan', value: 5, fillColor: 'FFFFFF' } },
    ], 'A1')).toBeUndefined()
    expect(xlsxConditionalStyle(10, [{ id: 'bad', ranges: ['unrecognized'], supported: false, priority: 1, message: '' }, { id: 'known', ranges: ['A1'], supported: true, priority: 2, message: '', rule: { operator: 'greaterThan', value: 0, fontColor: 'FF0000' } }], 'A1')).toBeUndefined()
  })

  it('refuses replacing rules with unrecognized metadata and retains foreign validation-container content', async () => {
    const initial = await edit(await fixture([[5]]), [
      { type: 'dataValidation', sheet: 'Data', range: 'A1:A3', rule: numberRule },
      { type: 'conditionalFormat', sheet: 'Data', range: 'B1:B3', rule: { operator: 'greaterThan', value: 0, fillColor: 'FFF2CC' } },
    ])
    const pkg = new OfficePackage(initial.bytes), xml = pkg.xml('xl/worksheets/sheet1.xml')
    descendants(xml, NS.sheet, 'dataValidation')[0].setAttributeNS('urn:original-metadata', 'original:keep', 'retained')
    descendants(xml, NS.sheet, 'conditionalFormatting')[0].setAttribute('pivot', '1'); pkg.write('xl/worksheets/sheet1.xml')
    const source = pkg.save(), original = Uint8Array.from(source)
    expect(inspect(source).dataValidations?.[0].supported).toBe(false); expect(inspect(source).conditionalFormats?.[0].supported).toBe(false)
    await expect(edit(source, [{ type: 'dataValidation', sheet: 'Data', range: 'A1:A3', rule: numberRule }])).rejects.toThrow('复杂规则')
    await expect(edit(source, [{ type: 'conditionalFormat', sheet: 'Data', range: 'B1:B3', rule: null }])).rejects.toThrow('复杂规则')
    expect(source).toEqual(original)
    const containerPackage = new OfficePackage(initial.bytes), containerXml = containerPackage.xml('xl/worksheets/sheet1.xml'), container = descendants(containerXml, NS.sheet, 'dataValidations')[0]
    const foreign = containerXml.createElementNS('urn:original-metadata', 'original:keep'); foreign.textContent = 'original metadata'; container.appendChild(foreign); containerPackage.write('xl/worksheets/sheet1.xml')
    await expect(edit(containerPackage.save(), [{ type: 'dataValidation', sheet: 'Data', range: 'A1:A3', rule: null }])).rejects.toThrow('容器')
  })
})
