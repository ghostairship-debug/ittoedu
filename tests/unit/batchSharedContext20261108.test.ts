import { describe, expect, it } from 'vitest'
import { batchInputSchema } from '../../src/core/tools/ToolCatalog'

describe('canonical batch shared context', () => {
  it('inherits scalar targets and unions supported dependencies without changing explicit targets', () => {
    const parsed = batchInputSchema.parse({ target: 'page', dependsOn: ['source', 'source'], operations: [
      { name: 'html.update', input: { text: '标题' } },
      { name: 'text.replace', input: { content: '图表', dependsOn: [] } },
      { name: 'text.replace', input: { target: 'title', content: '', dependsOn: ['source', 'other'] } },
      { name: 'text.format', input: { target: 'bold', style: { bold: true } } },
    ] })
    expect(parsed.operations[0].input).toMatchObject({ target: 'page' })
    expect(parsed.operations[0].input).not.toHaveProperty('dependsOn')
    expect(parsed.operations[1].input).toMatchObject({ target: 'page', dependsOn: ['source'] })
    expect(parsed.operations[2].input).toMatchObject({ target: 'title', content: '', dependsOn: ['source', 'other'] })
    expect(parsed.operations[3].input).toMatchObject({ target: 'bold' })
    expect(parsed.operations[3].input).not.toHaveProperty('dependsOn')
  })
  it('rejects invalid shared and item dependencies', () => {
    expect(batchInputSchema.safeParse({ target: 'x', dependsOn: 'no', operations: [{ name: 'text.replace', input: { content: 'no' } }] }).success).toBe(false)
    expect(batchInputSchema.safeParse({ target: 'x', operations: [{ name: 'text.replace', input: { content: 'no', dependsOn: false } }] }).success).toBe(false)
  })
})
