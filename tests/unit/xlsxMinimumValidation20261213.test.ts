// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { xlsxValidationFeedback } from '../../src/shared/workbench/xlsxRules'

it('keeps a numeric lower bound without inventing an upper bound or dropping a formula bound', async () => {
  const sheet = '浇灌', cell = 'A1'
  const created = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [[7, 20]] }] })
  const edited = await applyOfficeContent(created.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'dataValidation', sheet, range: cell, rule: { kind: 'number', minimum: 0, whole: true, allowBlank: false } },
  ] })
  const view = inspectOfficeContent(edited.bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  const rule = view.sheets[0].dataValidations![0]
  expect(rule.message).toContain('不小于 0 的整数')
  expect(xlsxValidationFeedback(0, rule).state).toBe('valid')
  expect(xlsxValidationFeedback(1e12, rule).state).toBe('valid')
  for (const value of [-1, 1.5, null])
    await expect(applyOfficeContent(edited.bytes, { format: 'xlsx', operation: 'edit', edits: [{ sheet, cell, value }] }))
      .rejects.toThrow('不小于 0 的整数')

  const pkg = new OfficePackage(edited.bytes), part = 'xl/worksheets/sheet1.xml', xml = pkg.xml(part)
  const node = descendants(xml, NS.sheet, 'dataValidation')[0]
  expect(node.getAttribute('operator')).toBe('greaterThanOrEqual')
  node.setAttribute('operator', 'between')
  const upper = xml.createElementNS(NS.sheet, 'formula2')
  upper.textContent = 'B1'
  node.appendChild(upper)
  pkg.write(part)
  await expect(applyOfficeContent(pkg.save(), { format: 'xlsx', operation: 'edit', edits: [{ sheet, cell, value: 21 }] }))
    .rejects.toThrow('复杂数据验证')
})
