// @vitest-environment node
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { compareOfficeFields, officeFieldRecoveryChoiceSchema } from '../../src/shared/workbench/officeFieldRecovery'
import type { OfficeFieldSource } from '../../src/shared/workbench/officeFields'

async function pptx(shapes: [string, string][]) {
  const doc = new PptxGenJS(), slide = doc.addSlide()
  for (const [i, [objectName, text]] of shapes.entries())
    slide.addText(text, { objectName, x: 1, y: i + .2, w: 8, h: .8, bold: true })
  const bytes = await doc.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Missing presentation')
  return bytes
}
const sheet = { mode: 'live', path: '数据/报名.xlsx', sheet: '报名', cell: 'F1' } as const
const title = { kind: 'docx', mode: 'pinned', path: '通知.docx', commit: 'c'.repeat(40), target: { kind: 'title' } } as const
function bind(bytes: Uint8Array, name: string, text: string, source: OfficeFieldSource) {
  const paragraph = inspectOfficeFields(bytes).paragraphs.find(p => p.shapeName === name)!
  return applyOfficeFields(bytes, { type: 'bind', paragraphId: paragraph.id, start: paragraph.text.indexOf(text),
    text, value: text, source, adoptedVersion: 'earlier' }).bytes
}

it('recovers only approved links into a reordered, edited slide without overwriting any text', async () => {
  const original = await pptx([['标题', '周五春游'], ['门槛', '两班须满 70% 人报名']])
  const baseline = bind(bind(original, '标题', '周五春游', title), '门槛', '70%', sheet)
  const prior = inspectOfficeFields(baseline)
  const current = await pptx([['去年举例', '两班须满 70% 人报名'], ['标题', '家长会'], ['门槛', '两班须满 75% 人报名']])
  const before = inspectOfficeFields(current)
  const { missing } = compareOfficeFields(prior, before)
  expect(missing.map(item => item.candidates.map(c => [c.text, c.conflict]))).toEqual([[['家长会', true]], [['75%', true]]])
  const choice = officeFieldRecoveryChoiceSchema.parse(missing[1].candidates[0])
  const result = applyOfficeFields(current, { type: 'recover', baseline, choices: [choice] })
  const recovered = inspectOfficeFields(result.bytes)
  expect(recovered.paragraphs).toEqual(before.paragraphs)
  expect(recovered.fields).toMatchObject([
    { id: prior.fields[1].id, adoptedVersion: 'earlier', source: sheet, value: '75%', lastValue: '70%', conflict: true },
  ])
  expect(compareOfficeFields(prior, recovered)).toMatchObject({ retained: 1, missing: [{ field: { source: title } }] })
  const attempted = applyOfficeFields(result.bytes, { type: 'refresh', values: { [choice.id]: '60%' } })
  expect(attempted).toMatchObject({ changed: false, conflicts: [choice.id] })
  const both = applyOfficeFields(result.bytes, { type: 'recover', baseline, choices: [missing[0].candidates[0]] })
  expect(inspectOfficeFields(both.bytes).fields[0]).toMatchObject({ id: prior.fields[0].id, source: title, value: '家长会' })
  expect(() => applyOfficeFields(result.bytes, { type: 'recover', baseline, choices: [choice] })).toThrow(/重新比对/)
})

it('distinguishes duplicate candidates, rejects stale targets and never falls back to matching numbers alone', async () => {
  const baseline = bind(await pptx([['当年门槛', '70%']]), '当年门槛', '70%', sheet)
  const prior = inspectOfficeFields(baseline)
  const current = await pptx([['往年门槛', '70%'], ['当年门槛', '70%'], ['当年门槛', '70%']])
  const before = inspectOfficeFields(current)
  const row = compareOfficeFields(prior, before).missing[0]
  expect(row.issue).toContain('多个')
  expect(row.candidates.map(c => c.paragraphId)).toEqual(before.paragraphs.slice(1).map(p => p.id))
  const chosen = row.candidates[1]
  const rebound = applyOfficeFields(current, { type: 'recover', baseline, choices: [chosen] })
  const next = applyOfficeFields(rebound.bytes, { type: 'refresh', values: { [chosen.id]: '65%' } })
  expect(next.inspection.paragraphs.map(p => p.text)).toEqual(['70%', '70%', '65%'])
  expect(() => applyOfficeFields(current, { type: 'recover', baseline, choices: [chosen, chosen] })).toThrow(/重新比对/)
  const changed = await pptx([['往年门槛', '70%']])
  expect(compareOfficeFields(prior, inspectOfficeFields(changed)).missing[0].candidates).toEqual([])
  expect(() => applyOfficeFields(changed, { type: 'recover', baseline, choices: [chosen] })).toThrow(/重新比对/)
})
