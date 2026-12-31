import { describe, expect, it } from 'vitest'
import { resolveWorkflowDefinition, workflowInputSchema, workflowTool } from '../../src/core/tools/WorkflowTools'

const definition = {
  schemaVersion: 2 as const,
  name: '核对并处理',
  nodes: [
    { id: 'inspect', kind: 'worker' as const, task: '读取当前内容并确定修改范围。' },
    { id: 'apply', kind: 'tool' as const, needs: ['inspect'], when: { node: 'inspect', path: ['approved'], equals: true },
      call: { name: 'file.patch', input: { path: { $ref: { node: 'inspect', path: ['path'] } }, edits: [] } } },
  ],
}

describe('single workflow tool input boundary', () => {
  it('expands parallel tasks into isolated workers and immediate checks while retaining original results for integration', () => {
    const result = resolveWorkflowDefinition({ action: 'start', preset: 'parallel', tasks: [
      { id: 'first', task: '独立处理第一份资料', capabilityProfile: 'general', check: { name: 'file.read', input: { path: 'first.json' } } },
      { id: 'second', task: '独立处理第二份资料', skills: ['analysis'] },
    ], finish: { task: '按两份原始成果和检查结果整合' } })!
    expect(result.schemaVersion).toBe(2)
    expect(result.nodes.map(node => node.kind)).toEqual(['worker', 'tool', 'worker', 'worker'])
    expect(result.nodes[1]).toMatchObject({ id: 'first:check', needs: ['first'] })
    expect(result.nodes[3]).toMatchObject({ id: 'integrate', needs: ['first:check', 'second'],
      inputs: { results: { first: { $ref: { node: 'first' } }, second: { $ref: { node: 'second' } } } } })
    expect(JSON.stringify(result)).not.toContain('job.wait')
  })
  it('exposes one tool with a JSON-serializable input contract and no separate finish tool', () => {
    expect(workflowTool.name).toBe('workflow')
    expect(workflowTool.inputSchema.type).toBe('object')
    expect(() => JSON.stringify(workflowTool.inputSchema)).not.toThrow()
    expect(workflowTool.description).toContain('软件生成身份、图、冻结来源、交接、等待')
    expect(workflowTool.description).toContain('简单任务默认直接完成')
  })

  it('accepts exactly one preset or custom graph for start and retains branch/output references', () => {
    expect(workflowInputSchema.safeParse({ action: 'start', preset: 'create' }).success).toBe(false)
    expect(resolveWorkflowDefinition({ action: 'start', definition })).toEqual(definition)
    for (const input of [
      { action: 'start' },
      { action: 'start', preset: 'missing' },
      { action: 'start', preset: 'create', definition },
      { action: 'start', definition, permission: 'full' },
    ]) expect(workflowInputSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
  })

  it('requires the observed revision and reason when replacing pending graph structure', () => {
    const input = { action: 'revise', definition, revision: 3, reason: '现有模板已提供展示结构。' }
    expect(resolveWorkflowDefinition(input)).toEqual(definition)
    for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      expect(workflowInputSchema.safeParse({ ...input, revision }).success).toBe(false)
    }
    expect(workflowInputSchema.safeParse({ ...input, reason: '   ' }).success).toBe(false)
    expect(workflowInputSchema.safeParse({ action: 'revise', preset: 'change', revision: 3, reason: '调整' }).success).toBe(false)
  })

  it('rejects attempts to forge completion without an execution receipt', () => {
    expect(workflowInputSchema.safeParse({ action: 'complete' }).success).toBe(false)
    for (const outcome of ['succeeded', 'failed', 'skipped']) {
      expect(workflowInputSchema.safeParse({ action: 'complete', outcome, output: { observed: false, rows: [1, null, 'a'] }, reason: '实际结果' }).success).toBe(false)
    }
    for (const extra of [{ nodeId: 'other' }, { status: 'completed' }, { permission: 'workspace' }]) {
      expect(workflowInputSchema.safeParse({ action: 'complete', ...extra }).success).toBe(false)
    }
    expect(workflowInputSchema.safeParse({ action: 'complete', output: { bad: undefined } }).success).toBe(false)
    expect(workflowInputSchema.safeParse({ action: 'complete', output: Number.NaN }).success).toBe(false)
  })

  it('keeps status/resume parameterless and requires a pause reason without accepting executable changes', () => {
    for (const action of ['status', 'resume']) {
      expect(workflowInputSchema.parse({ action })).toEqual({ action })
      expect(resolveWorkflowDefinition({ action })).toBeUndefined()
      expect(workflowInputSchema.safeParse({ action, definition }).success).toBe(false)
    }
    expect(workflowInputSchema.parse({ action: 'pause', reason: '等待必要资料。' })).toEqual({ action: 'pause', reason: '等待必要资料。' })
    expect(workflowInputSchema.safeParse({ action: 'pause' }).success).toBe(false)
    expect(workflowInputSchema.safeParse({ action: 'pause', reason: ' ' }).success).toBe(false)
  })

  it('rejects malformed nodes and prototype traversal before the execution owner validates graph semantics', () => {
    for (const nodes of [
      [],
      [{ id: 'one', kind: 'worker', task: ' ' }],
      [{ id: '__proto__', kind: 'worker', task: '执行' }],
      [{ id: 'one', kind: 'tool', call: { name: 'read' } }],
      [{ id: 'one', kind: 'worker', task: '执行', when: { node: 'prior', path: ['constructor'], equals: true } }],
      [{ id: 'one', kind: 'worker', task: '执行', state: 'succeeded' }],
    ]) expect(workflowInputSchema.safeParse({ action: 'start', definition: { ...definition, nodes } }).success).toBe(false)
  })
})

it.each(['create', 'change', 'research'])('rejects the retired %s shortcut and schema v1', preset => {
  expect(() => resolveWorkflowDefinition({ action: 'start', preset })).toThrow()
  expect(() => resolveWorkflowDefinition({ action: 'start', definition: { ...definition, schemaVersion: 1 } })).toThrow()
})

it('isolates revisions of reusable plans and preserves dependencies', () => {
  const first = resolveWorkflowDefinition({ action: 'start', definition })!
  first.nodes[1]!.needs!.push('extra')
  expect(resolveWorkflowDefinition({ action: 'start', definition })!.nodes[1]!.needs).toEqual(['inspect'])
})
