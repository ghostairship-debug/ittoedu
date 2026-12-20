// @vitest-environment node
import { expect, it } from 'vitest'
import { z } from 'zod'
import { officeCardMutationSchema, officeContentSchemas } from '../../src/core/tools/OfficeContentTools'
import { officeAgentEditContentSchema } from '../../src/shared/workbench/officeFiles'
import { officeAgentObjectEditSchema } from '../../src/shared/workbench/officeObjectEdit'

for (const format of ['docx', 'xlsx', 'pptx'] as const) it(`describes every existing ${format} edit and native dependency operation in a smaller bound-card schema`, () => {
  const edit: any = officeCardMutationSchema('office.edit', format), deep: any = officeCardMutationSchema('office.deepEdit', format)
  const regular = officeAgentEditContentSchema.options.find(branch => branch.shape.format.safeParse(format).success)!
  const expectedRegular: any = z.toJSONSchema(regular); delete expectedRegular.$schema
  // Every constraint and operation comes from the same formal schema. A card
  // must not lose uncommon edits merely because its manual editor lacks them.
  if (format === 'xlsx') expect(edit.properties.content).toEqual(expectedRegular)
  else {
    const [ordinary, links] = edit.properties.content.anyOf
    expect(ordinary).toEqual(expectedRegular)
    expect(links.properties.format.const).toBe(format)
    expect(links.properties.field.properties.action.enum).toEqual(['bind', 'bindRange', 'relink', 'refresh', 'unlink'])
  }
  const matching = officeAgentObjectEditSchema.options.filter(branch => branch.shape.format.safeParse(format).success)
  expect(deep.properties.content.anyOf).toHaveLength(matching.length)
  for (const [index, branch] of matching.entries()) {
    const expected: any = z.toJSONSchema(branch.extend({ format: z.literal(format) })); delete expected.$schema
    expect(deep.properties.content.anyOf[index]).toEqual(expected)
  }
  const genericEdit: any = z.toJSONSchema(officeContentSchemas['office.edit'])
  const genericDeep: any = z.toJSONSchema(officeContentSchemas['office.deepEdit'])
  for (const field of ['path', 'expectedVersion', 'onlySelection']) {
    expect(edit.properties[field]).toEqual(genericEdit.properties[field]); expect(deep.properties[field]).toEqual(genericDeep.properties[field])
  }
  expect(JSON.stringify(edit).length + JSON.stringify(deep).length).toBeLessThan((JSON.stringify(genericEdit).length + JSON.stringify(genericDeep).length) * 0.6)
  expect(officeCardMutationSchema('office.inspect', format)).toBeUndefined()
  expect(officeCardMutationSchema('office.create', format)).toBeUndefined()
  expect(officeCardMutationSchema('office.acceptCandidate', format)).toBeUndefined()
  edit.properties.content = {}; expect(officeCardMutationSchema('office.edit', format)).not.toEqual(edit)
})
it('keeps ordinary Agent schemas and unknown formats unchanged', () => {
  expect(officeCardMutationSchema('office.edit')).toBeUndefined()
  expect(officeCardMutationSchema('office.edit', 'docm')).toBeUndefined()
  expect(officeAgentEditContentSchema.options.map(branch => branch.shape.format.value)).toEqual(['docx', 'xlsx', 'pptx'])
})
