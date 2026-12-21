import { expect, it } from 'vitest'
import { z } from 'zod'
import { projectFileToolSchemas } from '../../src/core/tools/ProjectFileTools'
import { ordinaryProjectSchemas } from '../../src/core/tools/ordinaryProject'
import { compactToolInputError } from '../../src/core/tools/ToolInputDiagnostic'

it('points to the missing replacement in the public patch input', () => {
  const input = { source: 'project', path: 'pages/index.html', edits: [{ oldText: '大厅', '剧场': '' }] }
  const parsed = ordinaryProjectSchemas['file.patch'].safeParse(input)
  if (parsed.success) throw new Error('A malformed patch cannot be applied')
  const result = compactToolInputError(parsed.error, { name: 'file.patch', input })
  expect(result.data).toMatchObject({ inputField: 'edits.0.newText', repair: { kind: 'input' } })
  expect(result.data).not.toHaveProperty('read')
})

it.each([1, 3, 10])('locates an invalid change in %i project operations and preserves the original', count => {
  const change = { op: 'block.resize', blockId: 'image', w: 120, h: 100 }
  const operations = Array.from({ length: count }, () => ({ ...change }))
  operations[count - 1].w = -1
  const input = { operationId: 'fix-image', expectedRevision: 0, operations }
  const original = structuredClone(input)
  const schema = projectFileToolSchemas['project.edit']
  const parsed = schema.safeParse(input)
  if (parsed.success) throw new Error('A negative width must remain rejected')
  const result = compactToolInputError(parsed.error, { name: 'project.edit', input })
  expect(result.data).toMatchObject({ operationIndex: count - 1, tool: 'project.edit', field: 'w',
    inputField: 'w', phase: 'admission', repair: { kind: 'input' } })
  expect(result.data).not.toHaveProperty('read')
  expect(result.message).toContain('operations[' + (count - 1) + ']')
  expect(input).toEqual(original)
  operations[count - 1].w = 180
  expect(schema.safeParse(input).success).toBe(true)
})

it('keeps related public fields and child identity through a wrapped batch admission error', () => {
  const schema = z.object({ name: z.literal('batch'), input: z.object({ operations: z.array(z.object({
    name: z.literal('example.edit'), input: z.object({ target: z.string(), properties: z.object({ opacity: z.number() }).strict(),
      dependsOn: z.array(z.string()).optional() }).strict(),
  }).strict()) }).strict() }).strict()
  const call = { name: 'batch', input: { operations: [{ name: 'example.edit', input: { target: 'table',
    properties: { opacity: 'opaque', fill: '#abc' }, dependsOn: [7] } }] } }
  const parsed = schema.safeParse(call)
  if (parsed.success) throw new Error('Invalid child input must stay rejected')
  const result = compactToolInputError(parsed.error, call)
  expect(result.data).toMatchObject({ operationIndex: 0, tool: 'example.edit', target: 'table',
    inputField: 'properties.opacity', phase: 'admission', diagnostics: [
      { inputField: 'properties.opacity' }, { inputField: 'properties.fill' }, { inputField: 'dependsOn.0' },
    ] })
  expect(result.data).not.toHaveProperty('read')
})

it('maps domain parser errors back to supplied public fields at planning', () => {
  const parsed = z.object({ appearance: z.object({ headerFill: z.number(), fill: z.number() }).strict() }).safeParse({
    appearance: { headerFill: '#fff', fill: '#000' },
  })
  if (parsed.success) throw new Error('Invalid professional appearance must stay rejected')
  const result = compactToolInputError(parsed.error, { name: 'example.edit', input: { path: 'table.data.json',
    properties: { appearance: { headerFill: '#fff', fill: '#000' } } } },
  { phase: 'planning', inputFieldMap: { appearance: 'properties.appearance' } })
  expect(result.data).toMatchObject({ tool: 'example.edit', path: 'table.data.json', inputField: 'properties.appearance.headerFill',
    phase: 'planning', diagnostics: [{ inputField: 'properties.appearance.headerFill' }, { inputField: 'properties.appearance.fill' }] })
  expect(result.data).not.toHaveProperty('read')
})

it('continues to use a matching discriminator when locating an invalid value', () => {
  const schema = z.union([z.object({ kind: z.literal('text'), value: z.string() }).strict(),
    z.object({ kind: z.literal('number'), value: z.number() }).strict()])
  const call = { name: 'example', input: { kind: 'number', value: 'wrong type' } }, parsed = schema.safeParse(call.input)
  expect(parsed.success).toBe(false)
  if (parsed.success) throw new Error('The invalid value must remain rejected')
  expect(compactToolInputError(parsed.error, call).data).toMatchObject({ field: 'value', expected: expect.stringContaining('number') })
})
