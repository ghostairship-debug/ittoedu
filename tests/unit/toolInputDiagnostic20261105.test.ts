import { expect, it } from 'vitest'
import { z } from 'zod'
import { projectFileToolSchemas } from '../../src/core/tools/ProjectFileTools'
import { compactToolInputError } from '../../src/core/tools/ToolInputDiagnostic'

it('reports the missing replacement inside a supplied edit instead of asking for a workspace link', () => {
  const input = { path: 'roots/guide.program/index.html', edits: [{ old: 'room:"大厅"', 'room:"剧场"': '' }] }
  const parsed = projectFileToolSchemas['project.apply'].safeParse(input)
  if (parsed.success) throw new Error('A malformed patch cannot be applied')
  const result = compactToolInputError(parsed.error, { name: 'project.apply', input })
  expect(result.data).toMatchObject({ inputField: 'edits.0.new' })
  expect(result.message).not.toContain('workspaceLink')
})

it.each([false, true])('repairs the mistaken edits intent in place, batched=%s', batched => {
  const patch = { path: 'pages/02/choice.data.json', intent: 'edits', edits: [{ old: '基数不同。', new: '基数不同。先查漏，再节电。' }] }
  const input = batched ? { operations: [patch] } : patch, call = { name: 'project.apply', input }
  const parsed = projectFileToolSchemas['project.apply'].safeParse(input)
  if (parsed.success) throw new Error('Unknown intent remains a contract error')
  const result = compactToolInputError(parsed.error, call)
  expect(result.data).toMatchObject({ inputField: 'intent', ...(batched ? { operationIndex: 0 } : {}),
    repair: { kind: 'input', inputChanges: { intent: 'content' } } })
  expect(result.message).toContain('保留原path和edits')
  expect(result.data).not.toHaveProperty('read')
  const fixed = { ...patch, intent: 'content' }
  expect(projectFileToolSchemas['project.apply'].safeParse(batched ? { operations: [fixed] } : fixed).success).toBe(true)
})

it.each([1, 3, 10])('locates an unsupported intent in %i content operations without inventing a top-level path', count => {
  const call = { name: 'project.apply', input: { operations: Array.from({ length: count }, () => ({ path: 'pages', intent: 'surface.add',
    pages: [{ kind: 'slide', title: 'Observed task' }] })) } }
  const parsed = projectFileToolSchemas['project.apply'].safeParse(call.input)
  expect(parsed.success).toBe(false)
  if (parsed.success) throw new Error('The unsupported batch shape must remain rejected')
  const error = compactToolInputError(parsed.error, call)
  expect(error.data).toMatchObject({ operationIndex: 0, tool: 'project.apply', target: 'pages', path: 'pages', field: 'intent',
    inputField: 'intent', phase: 'admission', repair: { kind: 'input', example: { name: 'project.apply',
      input: { path: 'pages', intent: 'surface.add', pages: [{ kind: 'slide', title: 'Observed task' }] } } } })
  expect(error.data).not.toHaveProperty('read')
  expect(error.message).toContain('operations[0]')
  expect(error.message).toContain('insert')
})

it.each([undefined, 'observed-document'])('relays a rejected batched surface.title to its exact top-level call, project=%s', project => {
  // Real tools[4] shape in independent-native-text-final-86sCMT: a page rename
  // was placed beside an HTML insert in the content-only operations array.
  const title = { path: 'pages', intent: 'surface.title', title: '回收观察看板' }
  const call = { name: 'project.apply', input: { ...(project ? { project } : {}), operations: [title,
    { path: 'pages/01-第 1 页.html', intent: 'insert', content: '<div>保留原内容输入</div>' }] } }
  const original = structuredClone(call)
  const parsed = projectFileToolSchemas['project.apply'].safeParse(call.input)
  if (parsed.success) throw new Error('Structure intent must remain rejected by content batch admission')
  const result = compactToolInputError(parsed.error, call)
  const example = { name: 'project.apply', input: { ...(project ? { project } : {}), ...title } }
  expect(result.data).toMatchObject({ operationIndex: 0, tool: 'project.apply', path: 'pages', inputField: 'intent', phase: 'admission',
    repair: { kind: 'input', example } })
  expect(result.message).toContain('页面改名单独使用顶层 project.apply')
  expect(result.data).not.toHaveProperty('read')
  expect(projectFileToolSchemas['project.apply'].safeParse(example.input).success).toBe(true)
  expect(call).toEqual(original)
})

it('keeps related public fields and child identity through a wrapped batch admission error', () => {
  const schema = z.object({ name: z.literal('batch'), input: z.object({ operations: z.array(z.object({
    name: z.literal('object.update'), input: z.object({ target: z.string(), properties: z.object({ opacity: z.number() }).strict(),
      dependsOn: z.array(z.string()).optional() }).strict(),
  }).strict()) }).strict() }).strict()
  const call = { name: 'batch', input: { operations: [{ name: 'object.update', input: { target: 'table',
    properties: { opacity: 'opaque', fill: '#abc' }, dependsOn: [7] } }] } }
  const parsed = schema.safeParse(call)
  if (parsed.success) throw new Error('Invalid child input must stay rejected')
  const result = compactToolInputError(parsed.error, call)
  expect(result.data).toMatchObject({ operationIndex: 0, tool: 'object.update', target: 'table',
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
  const result = compactToolInputError(parsed.error, { name: 'object.update', input: { path: 'table.data.json',
    properties: { appearance: { headerFill: '#fff', fill: '#000' } } } },
  { phase: 'planning', inputFieldMap: { appearance: 'properties.appearance' } })
  expect(result.data).toMatchObject({ tool: 'object.update', path: 'table.data.json', inputField: 'properties.appearance.headerFill',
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
