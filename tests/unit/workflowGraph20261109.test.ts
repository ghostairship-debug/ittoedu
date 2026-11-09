// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { WorkflowDefinition, WorkflowNode, WorkflowNodeState } from '../../src/shared/workbench/workflow'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { createWorkflow, readyWorkflowNodes, resolveWorkflowInput, reviseWorkflow, validateWorkflowDefinition, validateWorkflowState } from '../../src/main/workbench/execution/workflowGraph'
import { settleWorkflowTool } from '../../src/main/workbench/execution/workflowExecution'

const agent = (id: string, needs?: string[]): Extract<WorkflowNode, { kind: 'agent' }> => ({ id, kind: 'agent', task: `Complete ${id}`, ...(needs ? { needs } : {}) })
const definition = (nodes: WorkflowNode[]): WorkflowDefinition => ({ schemaVersion: 1, name: 'general task', nodes })
const reference = (node: string, path?: string[]) => ({ $ref: { node, ...(path ? { path } : {}) } })

describe('workflow graph contract', () => {
  it('makes serial/parallel frontiers from dependencies without dispatch or state mutation', () => {
    const state = createWorkflow(definition([agent('merge', ['left', 'right']), agent('left', ['inspect']), agent('right', ['inspect']), agent('inspect')]))
    expect(readyWorkflowNodes(state, () => undefined).ready.map(node => node.id)).toEqual(['inspect'])
    state.nodes.inspect = { status: 'succeeded', messageIndex: 2 }
    const before = structuredClone(state)
    expect(readyWorkflowNodes(state, () => undefined).ready.map(node => node.id)).toEqual(['left', 'right'])
    expect(state).toEqual(before)
    state.nodes.left = { status: 'succeeded' }
    state.nodes.right = { status: 'failed', error: 'Conflict' }
    expect(readyWorkflowNodes(state, () => undefined)).toEqual({ ready: [], skipped: [] })
  })

  it('joins conditional branches and cascades unavailable branch references without calling the resolver', () => {
    const state = createWorkflow(definition([
      { id: 'consume', kind: 'tool', needs: ['unused'], call: { name: 'file.inspect', input: { source: reference('unused') } } },
      agent('join', ['selected', 'consume']),
      { ...agent('unused', ['plan']), when: { node: 'plan', path: ['mode'], equals: 'other' } },
      { ...agent('selected', ['plan']), when: { node: 'plan', path: ['mode'], equals: 'open' } },
      agent('plan'),
    ]))
    state.nodes.plan = { status: 'succeeded' }
    state.nodes.selected = { status: 'succeeded' }
    const resolve = vi.fn((id: string) => { if (id !== 'plan') throw new Error('unavailable'); return { mode: 'open' } })
    const frontier = readyWorkflowNodes(state, resolve)
    expect(frontier.skipped).toEqual(['unused', 'consume'])
    expect(frontier.ready.map(node => node.id)).toEqual(['join'])
    expect(state.nodes.unused.status).toBe('pending')
    expect(resolve.mock.calls.every(([id]) => id === 'plan')).toBe(true)
  })

  it('compares JSON conditions structurally, not by property insertion order', () => {
    const state = createWorkflow(definition([agent('inspect'), { ...agent('apply', ['inspect']), when: { node: 'inspect', equals: { safe: true, parts: ['a', 'b'] } } }]))
    state.nodes.inspect = { status: 'succeeded' }
    expect(readyWorkflowNodes(state, () => ({ parts: ['a', 'b'], safe: true })).ready.map(node => node.id)).toEqual(['apply'])
    expect(readyWorkflowNodes(state, () => ({ safe: true, parts: ['b', 'a'] })).skipped).toEqual(['apply'])
  })

  it('rejects duplicate/dangling/cyclic graph dependencies and references outside transitive dependencies', () => {
    expect(() => validateWorkflowDefinition(definition([agent('same'), agent('same')]))).toThrow(/duplicate node/)
    expect(() => validateWorkflowDefinition(definition([agent('a', ['missing'])]))).toThrow(/unknown dependency/)
    expect(() => validateWorkflowDefinition(definition([agent('a', ['b']), agent('b', ['a'])]))).toThrow(/cycle/)
    expect(() => validateWorkflowDefinition(definition([agent('a', ['a'])]))).toThrow(/itself/)
    expect(() => validateWorkflowDefinition(definition([agent('a'), { id: 'b', kind: 'tool', call: { name: 'read', input: reference('a') } }]))).toThrow(/transitive dependencies/)
    expect(() => validateWorkflowDefinition(definition([agent('a'), { ...agent('b'), when: { node: 'a', equals: true } }]))).toThrow(/transitive dependencies/)
  })

  it('resolves only own JSON output data from transitive dependencies and detaches returned inputs', () => {
    const graph = definition([agent('source'), agent('middle', ['source']), { id: 'end', kind: 'tool', needs: ['middle'], call: { name: 'write', input: { rows: [reference('source', ['rows'])] } } }])
    expect(validateWorkflowDefinition(graph)).toEqual(graph)
    const output = { rows: [{ id: 1 }], nullable: null }
    const resolved = resolveWorkflowInput({ values: reference('source', ['rows']), nullable: reference('source', ['nullable']) }, () => output) as { values: { id: number }[]; nullable: null }
    expect(resolved).toEqual({ values: [{ id: 1 }], nullable: null })
    resolved.values[0].id = 2
    expect(output.rows[0].id).toBe(1)
    expect(() => resolveWorkflowInput(reference('source', ['absent']), () => output)).toThrow(/path unavailable/)
    expect(() => resolveWorkflowInput(reference('skipped'), () => undefined)).toThrow(/output unavailable/)
    expect(() => resolveWorkflowInput(reference('source', ['inherited']), () => Object.create({ inherited: true }))).toThrow(/path unavailable/)
  })

  it.each(['__proto__', 'constructor', 'prototype'])('rejects prototype path %s in conditions and input references', key => {
    expect(() => validateWorkflowDefinition(definition([agent('a'), { ...agent('b', ['a']), when: { node: 'a', path: [key], equals: true } }]))).toThrow(/safe own-property/)
    expect(() => resolveWorkflowInput(reference('a', [key]), () => ({ safe: true }))).toThrow(/safe own-property/)
  })

  it('rejects executable/non-JSON input without invoking accessors', () => {
    const getter = vi.fn(() => 'secret'), input = Object.defineProperty({}, 'value', { enumerable: true, get: getter })
    expect(() => resolveWorkflowInput(input, () => undefined)).toThrow(/accessor/)
    expect(getter).not.toHaveBeenCalled()
    for (const invalid of [undefined, NaN, Infinity, () => 1, new Date(), 1n]) expect(() => resolveWorkflowInput(invalid, () => undefined)).toThrow(/JSON data/)
    const circular: Record<string, unknown> = {}; circular.self = circular
    expect(() => resolveWorkflowInput(circular, () => undefined)).toThrow(/circular/)
    expect(() => validateWorkflowDefinition({ ...definition([agent('a')]), permission: 'admin' })).toThrow(/unsupported field/)
  })

  it('revises only pending work under CAS and retains completed/failed receipts', () => {
    const state = createWorkflow(definition([agent('done'), agent('failed', ['done']), agent('pending', ['failed'])]))
    state.nodes.done = { status: 'succeeded', callId: 'original-receipt' }
    state.nodes.failed = { status: 'failed', error: 'stale version' }
    const next = definition([agent('done'), agent('failed', ['done']), agent('replacement', ['done'])])
    const revised = reviseWorkflow(state, next, 1, 'recover with an independent candidate')
    expect(revised.revision).toBe(2)
    expect(revised.nodes.done).toEqual(state.nodes.done)
    expect(revised.nodes.failed).toEqual(state.nodes.failed)
    expect(revised.nodes.replacement.status).toBe('pending')
    expect(state.nodes.pending.status).toBe('pending')
    expect(() => reviseWorkflow(state, next, 0, 'stale')).toThrow(/revision conflict/)
    expect(() => reviseWorkflow(state, definition([agent('done'), agent('replacement')]), 1, 'erase failure')).toThrow(/already settled\/started/)
    expect(() => reviseWorkflow(state, definition([{ ...agent('done'), task: 'replay' }, agent('failed', ['done'])]), 1, 'change past')).toThrow(/already settled\/started/)
  })

  it('allows explicit follow-up after completion, preserves pauses, and does not replay succeeded nodes', () => {
    const state = createWorkflow(definition([agent('done')]))
    state.nodes.done = { status: 'succeeded', runId: 'run-a', messageIndex: 4 }
    state.status = 'completed'
    const revised = reviseWorkflow(state, definition([agent('done'), agent('repair', ['done'])]), 1, 'explicit repair')
    expect(revised.status).toBe('running')
    expect(readyWorkflowNodes(revised, () => undefined).ready.map(node => node.id)).toEqual(['repair'])
    revised.status = 'paused'
    expect(readyWorkflowNodes(revised, () => undefined)).toEqual({ ready: [], skipped: [] })
    expect(reviseWorkflow(revised, revised.definition, 2, 'keep paused').status).toBe('paused')
  })

  it('validates persisted graph state and stable admission without creating a second receipt store', () => {
    const state = createWorkflow(definition([agent('inspect'), { id: 'apply', kind: 'tool', needs: ['inspect'], call: { name: 'apply', input: {} } }]))
    state.nodes.inspect = { status: 'running', runId: 'run-1', startedMessageIndex: 4, requestId: 'request-1', startedAt: 10 }
    state.activeNodeId = 'inspect'
    expect(validateWorkflowState(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(validateWorkflowState({ ...state, reviewedInput: { runId: 'run-1', steeringCount: 0 } }).reviewedInput)
      .toEqual({ runId: 'run-1', steeringCount: 0 })
    for (const runId of ['', 7])
      expect(() => validateWorkflowState({ ...state, reviewedInput: { runId, steeringCount: 0 } })).toThrow(/reviewedInput.runId/)
    for (const steeringCount of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
      expect(() => validateWorkflowState({ ...state, reviewedInput: { runId: 'run-1', steeringCount } })).toThrow(/reviewedInput.steeringCount/)
    expect(() => validateWorkflowState({ ...state, revision: -1 })).toThrow(/revision/)
    expect(() => validateWorkflowState({ ...state, status: 'completed' })).toThrow(/unfinished/)
    expect(() => validateWorkflowState({ ...state, activeNodeId: 'apply' })).toThrow(/running agent/)
    expect(() => validateWorkflowState({ ...state, nodes: { ...state.nodes, rogue: { status: 'pending' } } })).toThrow(/unsupported field/)
    expect(() => validateWorkflowState({ ...state, nodes: { ...state.nodes, apply: { status: 'pending', callId: 'fake-receipt' } } })).toThrow(/cannot carry execution/)
    expect(() => validateWorkflowState({ ...state, nodes: { apply: { status: 'pending' } } })).toThrow(/must be an object/)
    delete state.activeNodeId
    state.nodes.inspect = { ...state.nodes.inspect, status: 'skipped', reason: 'User chose an open work', finishedAt: 12 }
    expect(validateWorkflowState(state)).toEqual(state)
    expect(() => validateWorkflowState({ ...state, nodes: { ...state.nodes, inspect: { ...state.nodes.inspect, output: 'not executed' } } })).toThrow(/skipped node/)
  })
})

describe('workflow receipt settlement', () => {
  const receipt = (name: string, data: unknown): ExecutionToolRecord => ({
    origin: 'host', callId: 'original-call', providerCallId: 'original-call', requestId: 'workflow:1',
    call: { name, input: {} }, state: 'returned', result: { kind: 'read', data },
  })

  it.each(['delegate.agent', 'compute.run'])('accepts a %s job handle without mistaking launch for job completion', name => {
    const launch: WorkflowNodeState = { status: 'running', callId: 'original-call', runId: 'run-1' }
    settleWorkflowTool(launch, receipt(name, { job: 'job-1', status: 'running', terminal: false }), 10)
    expect(launch).toMatchObject({ status: 'succeeded', callId: 'original-call', finishedAt: 10 })
    expect(launch.output).toBeUndefined()
    const wait: WorkflowNodeState = { status: 'running', callId: 'wait-call', runId: 'run-1', startedAt: 11 }
    const before = structuredClone(wait)
    settleWorkflowTool(wait, receipt('job.wait', { job: 'job-1', kind: name === 'compute.run' ? 'compute' : 'delegation', status: 'running', terminal: false }), 20)
    expect(wait).toEqual(before)
    settleWorkflowTool(wait, receipt('job.wait', { job: 'job-1', kind: name === 'compute.run' ? 'compute' : 'delegation', status: 'ready', terminal: true }), 30)
    expect(wait).toMatchObject({ status: 'succeeded', finishedAt: 30 })
  })

  it('rejects missing job handles and preserves unknown outcomes as failures', () => {
    for (const [name, data] of [
      ['delegate.agent', { status: 'running' }],
      ['compute.run', { job: 'job-unknown', status: 'unknown' }],
      ['job.wait', { job: 'job-unknown', status: 'unknown', terminal: true }],
    ] as const) {
      const node: WorkflowNodeState = { status: 'running', callId: 'original-call' }
      settleWorkflowTool(node, receipt(name, data), 15)
      expect(node).toMatchObject({ status: 'failed', callId: 'original-call', finishedAt: 15 })
      expect(node.error).toEqual(expect.any(String))
    }
  })

  it('returns proven unstarted calls to pending with a fresh attempt retained across a pending revision', () => {
    const original: WorkflowNode = { id: 'write', kind: 'tool', call: { name: 'file.write', input: { path: 'old.txt', mode: 'create', content: 'old payload' } } }
    const state = createWorkflow(definition([original]))
    state.nodes.write = { status: 'running', attempt: 0, callId: 'old-call', runId: 'run-1', startedAt: 5 }
    const cancelled = { ...receipt('file.write', { status: 'not-started' }), notInvokedReason: 'steering' as const }
    settleWorkflowTool(state.nodes.write, cancelled, 10)
    expect(state.nodes.write).toEqual({ status: 'pending', attempt: 1, reason: expect.any(String) })
    expect(validateWorkflowState(state)).toEqual(state)
    const replacement: WorkflowNode = { ...original, call: { name: 'file.write', input: { path: 'new.txt', mode: 'create', content: 'new payload' } } }
    const revised = reviseWorkflow(state, definition([replacement]), 1, 'use the newly requested target')
    expect(revised.nodes.write).toEqual(state.nodes.write)
    expect(readyWorkflowNodes(revised, () => undefined).ready).toEqual([replacement])
    expect(resolveWorkflowInput(replacement.call.input, () => undefined)).toEqual({ path: 'new.txt', mode: 'create', content: 'new payload' })
    for (const attempt of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '1'])
      expect(() => validateWorkflowState({ ...state, nodes: { write: { status: 'pending', attempt } } })).toThrow(/attempt/)
    expect(() => validateWorkflowState({ ...state, nodes: { write: { ...state.nodes.write, callId: 'old-call' } } })).toThrow(/cannot carry execution/)
  })
})
