import { describe, expect, it } from 'vitest'
import { resolveWorkflowDefinition, workflowInputSchema, workflowPresetIds, workflowPresets, workflowTool } from '../../src/core/tools/WorkflowTools'

const definition = {
  schemaVersion: 1 as const,
  name: '核对并处理',
  nodes: [
    { id: 'inspect', kind: 'agent' as const, task: '读取当前内容并确定修改范围。' },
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
    expect(workflowTool.description).toContain('正常回复默认完成该阶段')
    expect(workflowTool.description).toContain('简单任务默认直接完成')
  })

  it('accepts exactly one preset or custom graph for start and retains branch/output references', () => {
    expect(workflowInputSchema.parse({ action: 'start', preset: 'create' })).toEqual({ action: 'start', preset: 'create' })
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

  it('lets the host identify the current node and keeps stage output separate from host state', () => {
    expect(workflowInputSchema.parse({ action: 'complete' })).toEqual({ action: 'complete', outcome: 'succeeded' })
    for (const outcome of ['succeeded', 'failed', 'skipped']) {
      expect(workflowInputSchema.safeParse({ action: 'complete', outcome, output: { observed: false, rows: [1, null, 'a'] }, reason: '实际结果' }).success).toBe(true)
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
      [{ id: 'one', kind: 'agent', task: ' ' }],
      [{ id: '__proto__', kind: 'agent', task: '执行' }],
      [{ id: 'one', kind: 'tool', call: { name: 'read' } }],
      [{ id: 'one', kind: 'agent', task: '执行', when: { node: 'prior', path: ['constructor'], equals: true } }],
      [{ id: 'one', kind: 'agent', task: '执行', state: 'succeeded' }],
    ]) expect(workflowInputSchema.safeParse({ action: 'start', definition: { ...definition, nodes } }).success).toBe(false)
  })
})

describe('short reusable workflow presets', () => {
  it('allows the creation preset to finish without mandatory intermediate manuscripts', () => {
    const creation = resolveWorkflowDefinition({ action: 'start', preset: 'create' })!
    expect(creation.nodes).toEqual([expect.objectContaining({ kind: 'agent', task: expect.stringContaining('实际使用动作') })])
  })

  it.each(workflowPresetIds.filter(id => id !== 'create'))('%s preserves dependencies and preset data on model revision', preset => {
    const first = resolveWorkflowDefinition({ action: 'start', preset })!
    expect(first.nodes).toHaveLength(3)
    expect(first.nodes.every(node => node.kind === 'agent')).toBe(true)
    expect(first.nodes[1].needs).toEqual([first.nodes[0].id])
    expect(first.nodes[2].needs).toEqual([first.nodes[0].id, first.nodes[1].id])
    first.name = '本轮已调整'
    first.nodes[1].needs!.push('changed')
    const second = resolveWorkflowDefinition({ action: 'start', preset })!
    expect(second).toEqual(workflowPresets[preset])
    expect(second.name).not.toBe(first.name)
    expect(second.nodes[1].needs).not.toContain('changed')
  })

  it('does not mutate the caller custom graph during resolution', () => {
    const resolved = resolveWorkflowDefinition({ action: 'start', definition })!
    resolved.nodes[1].needs!.push('changed')
    expect(definition.nodes[1].needs).toEqual(['inspect'])
  })
})
