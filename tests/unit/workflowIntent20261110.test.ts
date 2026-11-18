import { describe, expect, it } from 'vitest'
import { compileWorkflowPlan, validateWorkflowProduct, workflowProductSchema, workflowTaskIdentity } from '../../src/core/tools/WorkflowIntent'
import { resolveWorkflowDefinition, workflowTool, workflowAdvancedInputSchema } from '../../src/core/tools/WorkflowTools'
import { createWorkflow, reviseWorkflow, validateWorkflowDefinition, resolveWorkflowInput } from '../../src/main/workbench/execution/workflowGraph'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { projectTaskToolDefinition } from '../../src/core/tools/ToolCatalog'

describe('intent compilation using the existing workflow graph', () => {
  const plan = { name: '业务报告', shared: '保留负数和最新版本', materials: ['orders.csv', 'stock.csv'], tasks: [
    { name: '收入', task: '按SKU汇总净收入', output: { path: 'reports/revenue.json', requiredKeys: ['rows', 'total'] } },
    { name: '库存', task: '计算可用库存', output: { path: 'stock.json' } },
    { name: '解释', task: '解释两个结果的关系', after: ['收入', '库存'], materials: [] },
  ] }
  it('supplies identities, sources, expected files, original artifact selection and delivery without model protocol', () => {
    const compiled = compileWorkflowPlan(plan)
    expect(validateWorkflowDefinition(compiled)).toEqual(compiled)
    const income = compiled.nodes.find(node => node.id === workflowTaskIdentity('收入'))!
    expect(income).toMatchObject({ kind: 'worker', label: '收入', product: { file: 'reports/revenue.json', format: 'json', requiredKeys: ['rows', 'total'] },
      delegation: { delivery: 'files', outputs: ['reports/revenue.json'], sources: ['orders.csv', 'stock.csv'] } })
    const save = compiled.nodes.find(node => node.id === income.id + ':save')!
    expect(save).toMatchObject({ kind: 'tool', needs: [income.id], call: { name: 'artifact.save',
      input: { source: { $artifact: { node: income.id, name: 'reports/revenue.json' } }, destination: 'reports/revenue.json' } } })
    const explain = compiled.nodes.find(node => node.id === workflowTaskIdentity('解释'))!
    expect(explain).toMatchObject({ delegation: { delivery: 'text', sources: [] } })
    expect(explain.needs).toContain(income.id)
    expect(explain.needs).toContain(income.id + ':save')
    expect(JSON.stringify(compiled)).not.toContain('job.wait')
    expect(resolveWorkflowDefinition({ action: 'start', plan })).toEqual(compiled)
  })
  it('keeps identity independent of task order and title length without duplicating parent history', () => {
    const old = compileWorkflowPlan(plan), reordered = compileWorkflowPlan({ ...plan, tasks: [...plan.tasks].reverse() })
    expect(reordered.nodes.map(node => node.id).sort()).toEqual(old.nodes.map(node => node.id).sort())
    expect(workflowTaskIdentity('页面标题'.repeat(500)).length).toBeLessThan(100)
    expect(plan.tasks[0].task).toBe('按SKU汇总净收入')
  })
  it('resolves a remaining-task plan against preserved named outputs without asking the model to repeat executed nodes', () => {
    const previous = compileWorkflowPlan(plan)
    const revised = resolveWorkflowDefinition({ action: 'revise', revision: 1, reason: '增加说明',
      plan: { tasks: [{ name: '新增说明', task: '使用已完成收入解释', after: ['收入'] }] } }, previous)!
    expect(revised.nodes).toHaveLength(1)
    expect(revised.nodes[0].needs).toEqual([workflowTaskIdentity('收入'), workflowTaskIdentity('收入') + ':save'])
  })
  it('keeps the pending publication barrier after deferring a started worker product check to it', () => {
    const original = compileWorkflowPlan({ tasks: [plan.tasks[0]] }), state = createWorkflow(original)
    const [worker, save] = original.nodes
    state.nodes[worker!.id].status = 'succeeded'
    const next = { id: 'new-consumer', kind: 'worker' as const, task: 'use revenue', needs: [worker!.id] }
    expect(() => reviseWorkflow(state, { ...original, nodes: [worker!, save!, next] }, state.revision, 'new consumer')).toThrow(/cannot bypass/)
    expect(() => reviseWorkflow(state, { ...original, nodes: [worker!, save!, { ...next, needs: [save!.id] }] },
      state.revision, 'new consumer after save')).not.toThrow()
  })
  it('rejects invalid dependencies and conflicting output paths before any worker can be launched', () => {
    for (const tasks of [
      [{ name: 'a', task: 'A', after: ['missing'] }],
      [{ name: 'a', task: 'A', after: ['b'] }, { name: 'b', task: 'B', after: ['a'] }],
      [{ name: 'a', task: 'A' }, { name: 'a', task: 'B' }],
      [{ name: 'a', task: 'A', output: { path: 'RESULT.JSON' } }, { name: 'b', task: 'B', output: { path: 'result.json' } }],
      [{ name: 'a', task: 'A', output: { path: '../outside.json' } }],
      [{ name: 'a', task: 'A', output: { path: 'summary.txt', requiredKeys: ['x'] } }],
    ]) expect(() => compileWorkflowPlan({ tasks })).toThrow()
  })
  it('resolves a named sealed file from its receipt regardless of array position and refuses mismatched output', () => {
    const receipt = { kind: 'read', data: { status: 'ready', job: 'delegate-one', terminal: true, snapshot: {
      status: 'ready', jobId: 'delegate-one', candidateComplete: true, outputNames: ['result.json'],
      artifacts: [{ name: 'dependency.csv', source: delegationArtifactSource('delegate-one', 'dependency.csv') },
        { name: 'result.json', source: delegationArtifactSource('delegate-one', 'result.json') }],
    } } }
    expect(resolveWorkflowInput({ source: { $artifact: { node: 'a', name: 'result.json' } } }, () => receipt))
      .toEqual({ source: delegationArtifactSource('delegate-one', 'result.json') })
    expect(() => resolveWorkflowInput({ $artifact: { node: 'a', name: 'guessed.json' } }, () => receipt)).toThrow()
    expect(() => validateWorkflowDefinition({ schemaVersion: 2, name: 'bad', nodes: [
      { id: 'a', kind: 'worker', task: 'A' }, { id: 'b', kind: 'tool', call: { name: 'artifact.save', input: { source: { $artifact: { node: 'a' } } } } },
    ] })).toThrow('outside its transitive dependencies')
  })
  it('checks actual JSON shape instead of treating any produced file as a successful business result', () => {
    const contract = { file: 'result.json', format: 'json' as const, requiredKeys: ['rows', 'total'] }
    for (const content of ['not JSON', '[]', '{"items":[]}', '```json\n{}\n```']) {
      expect(() => validateWorkflowProduct(contract, content)).toThrow()
    }
    expect(() => validateWorkflowProduct(contract, '{"rows":[],"total":-50}')).not.toThrow()
  })
  it('rejects advanced required-key contracts without an explicit JSON format before execution', () => {
    for (const product of [
      { file: 'report.json', requiredKeys: ['required'] },
      { file: 'report.json', format: 'text' as const, requiredKeys: ['required'] },
    ]) {
      expect(workflowProductSchema.safeParse(product).success).toBe(false)
      const definition = { schemaVersion: 2, name: 'invalid contract', nodes: [
        { id: 'worker', kind: 'worker', task: 'Produce the candidate', product,
          delegation: { delivery: 'files', outputs: ['report.json'] } },
      ] }
      expect(() => resolveWorkflowDefinition({ action: 'start', definition })).toThrow(/requiredKeys/)
      expect(() => validateWorkflowDefinition(definition)).toThrow(/requiredKeys/)
      expect(() => validateWorkflowProduct(product, '{}')).toThrow(/requiredKeys/)
    }
    // A formatless binary product remains a valid original-byte delivery.
    expect(() => validateWorkflowDefinition({ schemaVersion: 2, name: 'binary', nodes: [
      { id: 'binary', kind: 'worker', task: 'Produce the archive', product: { file: 'result.zip' },
        delegation: { delivery: 'files', outputs: ['result.zip'] } },
    ] })).not.toThrow()
    expect(() => validateWorkflowProduct({ file: 'notes.txt', format: 'text' }, 'ordinary text')).not.toThrow()
    expect(() => validateWorkflowProduct({ file: 'result.zip', requiredKeys: [] }, '')).not.toThrow()
  })
  it('keeps full graph details opt-in while retaining the validated advanced input contract', () => {
    const disclosed = JSON.stringify(workflowTool.inputSchema)
    expect(disclosed).toContain('requiredKeys')
    expect(disclosed).not.toContain('outputs 和 sources')
    expect(JSON.stringify(workflowAdvancedInputSchema)).toContain('outputs 和 sources')
    expect(disclosed.length).toBeLessThan(JSON.stringify(workflowAdvancedInputSchema).length)
    const general = projectTaskToolDefinition(workflowTool, 'general')
    expect(JSON.stringify(general)).not.toContain('"const":"creation"')
    expect(general.description).not.toContain('正式页面')
    expect(JSON.stringify(projectTaskToolDefinition(workflowTool, 'glx'))).toContain('"const":"creation"')
    expect(projectTaskToolDefinition(workflowTool, 'general', true)).toEqual(workflowTool)
  })
})
