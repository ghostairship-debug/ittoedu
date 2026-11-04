import { expect, it } from 'vitest'
import { z } from 'zod'
import { projectFileToolSchemas } from '../../src/core/tools/ProjectFileTools'
import { compactToolInputError } from '../../src/core/tools/ToolInputDiagnostic'

it('locates an unsupported content-batch intent at its supplied operation rather than inventing a missing top-level path', () => {
  const call = { name: 'project.apply', input: { operations: [{ path: 'pages', intent: 'surface.add',
    pages: [{ kind: 'slide', title: 'Observed task' }] }] } }
  const parsed = projectFileToolSchemas['project.apply'].safeParse(call.input)
  expect(parsed.success).toBe(false)
  if (parsed.success) throw new Error('The unsupported batch shape must remain rejected')
  const error = compactToolInputError(parsed.error, call)
  expect(error.data).toMatchObject({ operationIndex: 0, tool: 'project.apply', target: 'pages', field: 'intent',
    read: { name: 'project.read', input: { path: 'pages' } } })
  expect(error.message).toContain('operations[0]')
  expect(error.message).toContain('insert')
})

it('continues to use a matching discriminator when locating an invalid value', () => {
  const schema = z.union([z.object({ kind: z.literal('text'), value: z.string() }).strict(),
    z.object({ kind: z.literal('number'), value: z.number() }).strict()])
  const call = { name: 'example', input: { kind: 'number', value: 'wrong type' } }, parsed = schema.safeParse(call.input)
  expect(parsed.success).toBe(false)
  if (parsed.success) throw new Error('The invalid value must remain rejected')
  expect(compactToolInputError(parsed.error, call).data).toMatchObject({ field: 'value', expected: expect.stringContaining('number') })
})
