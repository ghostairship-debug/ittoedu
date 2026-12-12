// @vitest-environment node
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { WorkflowNode } from '../../src/shared/workbench/workflow'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { isolatedWorkflowHandoff, workflowOutputValue } from '../../src/main/workbench/execution/workflowExecution'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'

const input = (instruction: string): ExecutionStart => ({ conversationId: 'fixture', taskId: 'fixture', instruction,
  selection: {} as ExecutionStart['selection'], documents: [], workspaceRoot: path.resolve('fixture-only-copy') })
const record = (runId: string, instruction: string): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1,
  input: input(instruction), status: 'completed', createdAt: 1, updatedAt: 2, messages: [], initialMessageCount: 0, requests: [], tools: [] })

describe('isolated dependency projection', () => {
  it('also limits explicit search selectors to evidence without altering the parent receipt', () => {
    const parent = record('parent', 'PRIVATE_PARENT')
    const worker: Extract<WorkflowNode, { kind: 'worker' }> = { id: 'join', kind: 'worker', task: 'Read search results',
      needs: ['search'], inputs: { $ref: { node: 'search' } } }
    parent.workflow = createWorkflow({ schemaVersion: 2, name: 'Research', nodes: [
      { id: 'search', kind: 'tool', call: { name: 'web.search', input: { query: 'sample' } } }, worker,
    ] })
    const data = { status: 'results', query: 'sample', searchedAt: '2026-01-01', results: [] }
    const output = { kind: 'read', data: { ...data, execution: { connectionId: 'PRIVATE_CONNECTION' } } }
    parent.workflow.nodes.search = { status: 'succeeded', output }
    const sources = new Map([[parent.runId, parent]])
    expect(isolatedWorkflowHandoff(parent, worker, sources).current.inputs.provided).toEqual({ kind: 'read', data })
    worker.inputs = { $ref: { node: 'search', path: ['data', 'execution', 'connectionId'] } }
    expect(() => isolatedWorkflowHandoff(parent, worker, sources)).toThrow('output path unavailable')
    expect(workflowOutputValue(parent.workflow, 'search', sources)).toEqual(output)
  })

  it.each(['task.note', 'file.read'])('keeps source facts and explicit selectors while only dropping the ambient %s parent goal', name => {
    const parent = record('parent', 'COMPLETE_PARENT_REQUIREMENT')
    const worker: Extract<WorkflowNode, { kind: 'worker' }> = { id: 'worker', kind: 'worker', needs: ['design'], task: 'LOCAL_GOAL',
      inputs: { deliberatelySelected: { $ref: { node: 'design', path: ['data', 'workingNote', 'goal'] } } } }
    parent.workflow = createWorkflow({ schemaVersion: 2, name: 'Projection', nodes: [
      { id: 'design', kind: 'tool', call: { name, input: {} } }, worker,
    ] })
    parent.workflow.nodes.design = { status: 'succeeded', runId: parent.runId, callId: 'original-note', finishedAt: 1 }
    parent.workflow.nodes.worker = { status: 'running', runId: parent.runId, callId: 'worker-call' }
    const result = { kind: 'read' as const, data: { workingNote: { goal: parent.input.instruction,
      userConstraints: ['REQUIRED_CONSTRAINT'], decisions: [{ text: 'REQUIRED_DESIGN' }],
      experienceFlows: [{ documentId: 'original-document', mode: 'designed', summary: 'REQUIRED_FLOW' }] },
      authority: 'advisory-run-note', instructionSource: 'run.input.instruction', persistedBy: 'next-run-checkpoint' } }
    parent.tools = [{ callId: 'original-note', providerCallId: 'original-note', requestId: 'workflow:1',
      state: 'returned', call: { name, input: {} }, result }]
    const before = structuredClone(parent), sources = new Map([[parent.runId, parent]])
    const handoff = isolatedWorkflowHandoff(parent, worker, sources)
    const dependency = handoff.current.inputs.dependencies.design
    expect(dependency.sourceId).toContain('original-note')
    expect(dependency.output).toMatchObject({ kind: 'read', data: { workingNote: {
      userConstraints: ['REQUIRED_CONSTRAINT'], decisions: [{ text: 'REQUIRED_DESIGN' }],
      experienceFlows: [{ documentId: 'original-document', summary: 'REQUIRED_FLOW' }],
    }, authority: 'advisory-run-note' } })
    if (name === 'task.note') expect(dependency.output).not.toHaveProperty('data.workingNote.goal')
    else expect(dependency.output).toEqual(result)
    expect(handoff.current.inputs.provided).toEqual({ deliberatelySelected: parent.input.instruction })
    expect(workflowOutputValue(parent.workflow, 'design', sources)).toEqual(result)
    expect(parent).toEqual(before)
  })
})

describe('host requirements reference compatibility', () => {
  const marker = '共享约定、目标、来源版本和成果如下：\n'
  const prefix = '完成父任务委派的这一个独立工作单元。'
  function fixture(legacy: boolean) {
    const parent = record('parent', 'PRIVATE_PARENT_REQUIREMENT')
    const source = createNativeTaskRequirementsSource(parent, { current: { id: 'worker', task: 'LOCAL_TASK' },
      context: { mode: 'isolated', shared: 'SHARED' } })
    const reference = { source: source.source, path: source.name, version: source.version, byteLength: source.bytes.byteLength,
      mode: 'isolated', ...(legacy ? { text: 'LOCAL_TASK' } : { textSource: 'goal' }) }
    const brief = { goal: 'LOCAL_TASK', sharedBrief: 'SHARED', requirements: [reference],
      sources: [{ source: source.source, path: source.name, version: source.version, byteLength: source.bytes.byteLength, mimeType: 'application/json' }] }
    const child = record('child', prefix + marker + JSON.stringify(brief))
    child.delegatedBy = { runId: parent.runId, jobId: 'original-job' }
    const runner = new NativeTaskRunner({ engine: () => ({ read: async (id: string) => id === parent.runId ? parent : id === child.runId ? child : null }) as NativeExecutionEnginePort })
    const query = { runId: parent.runId, jobId: 'original-job', childRunId: child.runId, copyRoot: child.input.workspaceRoot! }
    const publish = () => { child.input.instruction = prefix + marker + JSON.stringify(brief) }
    return { runner, child, reference, brief, query, publish }
  }
  it.each([true, false])('locates the same original file from old/new host wrappers (legacy=%s)', async legacy => {
    const h = fixture(legacy)
    expect(await h.runner.requirementsReference(h.query)).toEqual({ source: h.reference.source, path: h.reference.path,
      version: h.reference.version, byteLength: h.reference.byteLength, mode: 'isolated' })
  })
  it.each(['alias', 'legacy-text', 'source-version', 'model-message', 'foreign-job'] as const)(
    'rejects a forged or incomplete %s reference instead of adopting another context', async mode => {
      const h = fixture(mode === 'legacy-text')
      if (mode === 'alias') Reflect.deleteProperty(h.reference, 'textSource')
      if (mode === 'legacy-text') Object.assign(h.reference, { text: 'DIFFERENT_GOAL', textSource: 'goal' })
      if (mode === 'source-version') h.brief.sources[0].version = 'sha256:' + 'f'.repeat(64)
      h.publish()
      if (mode === 'model-message') {
        h.child.messages = [{ role: 'assistant', content: h.child.input.instruction }]
        h.child.input.instruction = 'No host wrapper'
      }
      if (mode === 'foreign-job') h.child.delegatedBy!.jobId = 'other-job'
      await expect(h.runner.requirementsReference(h.query)).rejects.toThrow()
    })
})
