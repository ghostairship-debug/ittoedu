import { describe, expect, it } from 'vitest'
import { batchInputSchema, batchInputSchemaFor } from '../../src/core/tools/ToolCatalog'

describe('canonical batch shared context', () => {
  it('inherits scalar targets and unions supported dependencies while retaining item paths', () => {
    const parsed = batchInputSchema.parse({ target: 'page', dependsOn: ['source', 'source'], operations: [
      { name: 'object.insert', input: { kind: 'text', text: '标题' } },
      { name: 'object.update', input: { path: 'pages/one/chart.json', properties: { label: '图表' }, dependsOn: [] } },
      { name: 'text.replace', input: { target: 'title', content: '', dependsOn: ['source', 'other'] } },
      { name: 'object.layout', input: { targets: ['a', 'b'], intent: { kind: 'align', alignment: 'left' } } },
    ] })
    expect(parsed.operations[0].input).toMatchObject({ target: 'page' })
    expect(parsed.operations[0].input).not.toHaveProperty('dependsOn')
    expect(parsed.operations[1].input).toMatchObject({ path: 'pages/one/chart.json', dependsOn: ['source'] })
    expect(parsed.operations[1].input).not.toHaveProperty('target')
    expect(parsed.operations[2].input).toMatchObject({ target: 'title', content: '', dependsOn: ['source', 'other'] })
    expect(parsed.operations[3].input).not.toHaveProperty('target')
  })
  it('retains strict canonical and run-specific admission', () => {
    const schema = batchInputSchemaFor(['object.update'])
    expect(schema.safeParse({ target: 'x', operations: [{ name: 'object.update', input: { properties: { label: 'ok' } } }] }).success).toBe(true)
    expect(schema.safeParse({ target: 'x', operations: [{ name: 'text.replace', input: { content: 'no' } }] }).success).toBe(false)
    expect(batchInputSchema.safeParse({ target: 'x', dependsOn: 'no', operations: [{ name: 'text.replace', input: { content: 'no' } }] }).success).toBe(false)
    expect(batchInputSchema.safeParse({ target: 'x', operations: [{ name: 'text.replace', input: { content: 'no', dependsOn: false } }] }).success).toBe(false)
  })
})
