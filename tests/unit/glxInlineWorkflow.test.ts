import { expect, it } from 'vitest'
import { workflowTaskIdentity } from '../../src/core/tools/WorkflowIntent'
import { inlineProgramStart, resolveWorkflowDefinition, workflowAdvancedInputSchema, workflowInputSchema, workflowTool } from '../../src/core/tools/WorkflowTools'
import { createWorkflow, resolveWorkflowInput } from '../../src/main/workbench/execution/workflowGraph'
import { plannedWorkflowCreates } from '../../src/main/workbench/execution/workflowExecution'
import { inlineExportSubmission } from '../../src/main/workbench/execution/existingDelivery'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'

const create = '互动/展品.glx'
const html = '\n<html><img src="原图.png"><button>查看</button><script>const state = { "$ref": 1 }</script></html>\n'
const start = { action: 'start', program: { create, html, finish: true } }

it.each([{ html }, { html: [html, html] }])('binds the planned save and export retry to the original creation (%#)', source => {
  const input = { ...start, program: { create, ...source, offline: '展品.html' } }
  const state = createWorkflow(resolveWorkflowDefinition(input)!)
  const [creation, , save, reader] = state.definition.nodes
  state.nodes[creation.id].callId = 'original'
  expect(plannedWorkflowCreates(state)).toEqual(['original'])
  const owner = { tools: [{ call: { name: 'workflow', input }, result: { kind: 'read' } }] } as ExecutionRunRecord
  expect(inlineExportSubmission(owner, reader.id)?.data.program).toEqual(input.program)
  expect(inlineExportSubmission(owner, save.id)).toBeUndefined()
  expect(inlineExportSubmission(owner, reader.id.replace(workflowTaskIdentity(create), workflowTaskIdentity('other.glx')))).toBeUndefined()
  if (save.kind !== 'tool') throw new Error('Expected planned save')
  save.call.input = { target: 'another-project' }
  expect(plannedWorkflowCreates(state)).toEqual([])
})

it('turns a single author submission into the same guarded GLX operations without a worker or workspace HTML', () => {
  const id = workflowTaskIdentity(create)
  const state = createWorkflow(resolveWorkflowDefinition(start)!)
  const [creation, assembly, save] = state.definition.nodes
  expect(state.definition.nodes.map(node => node.id)).toEqual([id + ':create-program', id + ':program', id + ':save-program'])
  const applied = { operationId: 'host-created', revision: 0,
    operations: [{ op: 'page.update', pageId: 'start', patch: { title: '展品' } }] }
  const output = (node: string) => node === creation!.id ? { kind: 'read', data: { target: 'new-project', ...applied } } : undefined
  expect(state.definition.nodes.filter(n => state.nodes[n.id]!.status === 'pending' && n.needs?.every(key => state.nodes[key]!.status === 'succeeded') !== false)).toEqual([creation])
  expect(creation).toMatchObject({ kind: 'tool', call: { name: 'file.write',
    input: { mode: 'create', kind: 'glx-v2', destination: create, manuscript: { content: html } } } })
  if (assembly?.kind !== 'tool' || save?.kind !== 'tool') throw Error('Expected host operations')
  state.nodes[creation!.id]!.status = 'succeeded'
  expect(state.definition.nodes.filter(n => state.nodes[n.id]!.status === 'pending' && n.needs?.every(key => state.nodes[key]!.status === 'succeeded') !== false)).toEqual([assembly])
  expect(assembly.call.name).toBe('project.edit')
  expect(resolveWorkflowInput(assembly.call.input, output)).toEqual({
    operationId: applied.operationId, expectedRevision: applied.revision, operations: applied.operations,
  })
  state.nodes[assembly.id]!.status = 'succeeded'
  expect(state.definition.nodes.filter(n => state.nodes[n.id]!.status === 'pending' && n.needs?.every(key => state.nodes[key]!.status === 'succeeded') !== false)).toEqual([save])
  expect(save.call.name).toBe('file.save')
  expect(resolveWorkflowInput(save.call.input, output)).toEqual({ target: 'new-project' })
  expect(resolveWorkflowDefinition({ action: 'start', program: { create, html } })).toEqual(state.definition)
})

it('preserves sealed program sources and waits for the original worker', () => {
  const id = workflowTaskIdentity('作者')
  const plan = { tasks: [{ name: '作者', task: '制作交互', output: { path: 'entry.html', program: { create, save: true } } }] }
  const graph = createWorkflow(resolveWorkflowDefinition({ action: 'start', plan })!)
  expect(graph.definition.nodes.map(node => node.id)).toEqual([id, id + ':create-program', id + ':program', id + ':save-program'])
  expect(graph.definition.nodes[1]?.needs).toEqual([id])
  expect(graph.definition.nodes[1]).toMatchObject({ call: { input: { manuscript: {
    from: { $artifact: { node: id, name: 'entry.html' } },
  } } } })
})

it('exposes the same new-project contract in the small and full schemas without accepting an existing target', () => {
  expect(inlineProgramStart.parse(start)).toEqual(workflowInputSchema.parse(start))
  expect(workflowInputSchema.parse({ action: 'describe', detail: 'graph' })).toEqual({ action: 'describe', detail: 'graph' })
  for (const schema of [workflowTool.inputSchema, workflowAdvancedInputSchema]) {
    expect(schema).toMatchObject({ anyOf: expect.arrayContaining([expect.objectContaining({
      properties: expect.objectContaining({ program: expect.objectContaining({ required: ['create'],
        properties: expect.objectContaining({ html: expect.anything(), from: expect.anything() }) }) }),
    })]) })
  }
  expect(inlineProgramStart.safeParse({ action: 'start', program: { create, from: 'web/index.html' } }).success).toBe(true)
  for (const program of [{ create }, { create, from: '../index.html' }, { create, from: 'index.html', html }])
    expect(workflowInputSchema.safeParse({ action: 'start', program }).success).toBe(false)
  for (const invalid of [{ create: '../原件.glx' }, { create: '展品.html' }, { html: '  ' }, { target: 'prior' }, { finish: false }]) {
    expect(workflowInputSchema.safeParse({ action: 'start', program: { ...start.program, ...invalid } }).success).toBe(false)
  }
})
