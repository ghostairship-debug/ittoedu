// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { workflowTaskIdentity } from '../../src/core/tools/WorkflowIntent'
import { workflowInputSchema, workflowTool, workflowAdvancedInputSchema } from '../../src/core/tools/WorkflowTools'
import { repairWorkflowChecks } from '../../src/main/workbench/execution/workflowRepair'
import { createWorkflow, reviseWorkflow, validateWorkflowState, workflowNodeComplete, workflowReplacementTarget } from '../../src/main/workbench/execution/workflowGraph'
import { workflowUnfinished, workflowOutputValue } from '../../src/main/workbench/execution/workflowExecution'

const task = '制作雨水页面', worker = workflowTaskIdentity(task), check = `${worker}:check`
const corrected = { name: 'programmatic.execute', input: { code: "return await tools.call('file.read',{path:'page.txt'});" } }
function fixture(children: ExecutionToolRecord[] = []) {
  const workflow = createWorkflow({ schemaVersion: 2, name: 'Repair checks', nodes: [
    { id: worker, label: task, kind: 'worker', task: 'Write the page once' },
    { id: 'saved', kind: 'tool', needs: [worker], call: { name: 'artifact.save', input: {} } },
    { id: check, label: `${task}检查`, kind: 'tool', needs: ['saved'], call: { name: 'programmatic.execute', input: { code: "require('fs')" } } },
    { id: 'next', kind: 'tool', needs: [check], when: { node: check, equals: true }, call: { name: 'file.read', input: {
      from: { $ref: { node: check, path: ['data'] } }, artifact: { $artifact: { node: check } }, literal: check,
    } } },
  ] })
  workflow.nodes[worker] = { status: 'succeeded', runId: 'original', callId: 'worker' }
  workflow.nodes.saved = { status: 'succeeded', runId: 'original', callId: 'saved' }
  workflow.nodes[check] = { status: 'failed', runId: 'original', callId: 'check', error: 'require is not defined', failureKind: 'business' }
  workflow.status = 'paused'
  const original: ExecutionToolRecord = { callId: 'check', providerCallId: 'check', requestId: 'workflow:1', origin: 'host',
    call: workflow.definition.nodes[2].kind === 'tool' ? workflow.definition.nodes[2].call : corrected, state: 'returned',
    result: { kind: 'error', code: 'programmatic-failed', message: 'require is not defined', data: {
      status: children.length ? 'partial' : 'failed', atomic: false, read: { runId: 'original', callId: 'check' },
      children: children.map(child => ({ callId: child.callId, name: child.call.name, status: 'completed', read: { runId: 'original', callId: child.callId } })), failures: [],
    } } }
  const record = { runId: 'original', workflow, tools: [original, ...children] } as ExecutionRunRecord
  const sources = new Map([['original', record]])
  const input = { action: 'revise' as const, revision: 1, reason: 'Use the supported tools.call API', repairs: [{ task, check: corrected }] }
  return { workflow, record, original, sources, input }
}
const child = (name: string, state: ExecutionToolRecord['state'] = 'returned'): ExecutionToolRecord => ({
  callId: 'check:ptc:1', providerCallId: 'check:ptc:1', requestId: 'host', origin: 'host', call: { name, input: {} }, state,
  ...(state === 'returned' ? { result: { kind: 'read' as const, data: { text: 'Original read' } } } : {}),
})

describe('explicit failed-check replacements', () => {
  it('generates one bounded identity, preserves original states/receipts and redirects only pending protocol selectors', () => {
    const h = fixture(), before = structuredClone(h.record)
    const next = repairWorkflowChecks(h.workflow, h.input, h.sources), replacement = next.replacements![check]
    expect(replacement).toMatch(/^repair:/); expect(replacement.length).toBeLessThan(80)
    expect(next.revision).toBe(2); expect(next.status).toBe('running')
    expect(next.nodes[check]).toEqual(before.workflow!.nodes[check])
    expect(next.nodes[worker]).toEqual(before.workflow!.nodes[worker])
    expect(next.nodes.saved).toEqual(before.workflow!.nodes.saved)
    expect(h.record).toEqual(before)
    expect(next.definition.nodes.find(node => node.id === replacement)).toMatchObject({ kind: 'tool', needs: ['saved'], call: corrected })
    expect(next.definition.nodes.find(node => node.id === 'next')).toMatchObject({ needs: [replacement], when: { node: replacement }, call: { input: {
      from: { $ref: { node: replacement, path: ['data'] } }, artifact: { $artifact: { node: replacement } }, literal: check,
    } } })
    expect(workflowUnfinished(next)).toEqual(['next', replacement])
    expect(workflowOutputValue(next, check, h.sources)).toBeUndefined()
    expect(workflowNodeComplete(next, check)).toBe(false)
    expect(validateWorkflowState(JSON.parse(JSON.stringify(next)))).toEqual(next)
    expect(repairWorkflowChecks(h.workflow, h.input, h.sources).replacements).toEqual(next.replacements)
  })

  it('completes the replaced obligation only with an actual successful replacement, including cold validation', () => {
    const h = fixture(), next = repairWorkflowChecks(h.workflow, h.input, h.sources), replacement = next.replacements![check]
    next.nodes.next = { status: 'skipped' }
    for (const status of ['pending', 'failed', 'skipped'] as const) {
      next.nodes[replacement] = { status }
      expect(workflowNodeComplete(next, check)).toBe(false)
      expect(workflowUnfinished(next)).toEqual([replacement])
      expect(() => validateWorkflowState({ ...next, status: 'completed' })).toThrow(/unfinished/)
    }
    next.nodes[replacement] = { status: 'succeeded', runId: 'original', callId: 'new-call' }
    expect(workflowUnfinished(next)).toEqual([])
    expect(validateWorkflowState({ ...next, status: 'completed' }).nodes[check].status).toBe('failed')
  })

  it('accepts original known read children and proven never-started children, but does not invent missing receipts', () => {
    const h = fixture([child('file.read')])
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).not.toThrow()
    const data = h.original.result!.kind === 'error' ? h.original.result!.data as any : undefined
    data.children.push({ callId: 'check:ptc:2', name: 'file.write', status: 'cancelled', read: { runId: 'original', callId: 'check:ptc:2' } })
    data.failures.push({ callId: 'check:ptc:2', name: 'file.write', code: 'programmatic-child-not-started', message: 'not dispatched' })
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).not.toThrow()
    data.failures = []
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).toThrow(/missing or ambiguous/)
  })

  it.each(['file.write', 'project.apply', 'artifact.save', 'delegate.agent', 'job.wait', 'programmatic.execute'])('rejects an invoked %s child even after a known return', name => {
    const h = fixture([child(name)])
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).toThrow(/invoked write, job|non-read/)
  })

  it.each(['pending', 'executing'] as const)('rejects a %s original child and preserves all state', status => {
    const h = fixture([child('file.read', status)]), before = structuredClone(h.record)
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).toThrow(/pending or unknown/)
    expect(h.record).toEqual(before)
  })

  it('rejects unknown effects, unaccounted child journals, successful targets and missing original journals', () => {
    for (const damage of [
      (h: ReturnType<typeof fixture>) => { h.original.observationFailure = { message: 'unknown', outcome: 'unknown' } },
      (h: ReturnType<typeof fixture>) => { h.record.tools.push(child('file.write')) },
      (h: ReturnType<typeof fixture>) => { h.workflow.nodes[check].status = 'succeeded' },
      (h: ReturnType<typeof fixture>) => { h.record.tools = [] },
    ]) { const h = fixture(); damage(h); expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).toThrow() }
  })

  it('rejects workers, writes, duplicate repairs, stale versions and non-check business names', () => {
    const h = fixture()
    expect(() => repairWorkflowChecks(h.workflow, { ...h.input, revision: 0 }, h.sources)).toThrow(/revision conflict/)
    expect(() => repairWorkflowChecks(h.workflow, { ...h.input, repairs: [...h.input.repairs, ...h.input.repairs] }, h.sources)).toThrow(/more than once/)
    expect(() => repairWorkflowChecks(h.workflow, { ...h.input, repairs: [{ task: 'unknown', check: corrected }] }, h.sources)).toThrow(/unknown business/)
    expect(() => repairWorkflowChecks(h.workflow, { ...h.input, repairs: [{ node: worker, call: corrected }] }, h.sources)).toThrow(/failed tool check/)
    h.workflow.nodes[check].status = 'skipped'
    delete h.workflow.nodes[check].callId
    expect(() => repairWorkflowChecks(h.workflow, h.input, h.sources)).toThrow(/failed tool check/)
  })

  it('leaves legacy phase retry and completion semantics unchanged', () => {
    const h = fixture()
    const legacy = createWorkflow({ schemaVersion: 1, name: 'Legacy phase', nodes: [
      { id: 'read', kind: 'tool', call: { name: 'file.read', input: { path: 'missing.txt' } } },
    ] })
    legacy.nodes.read = { status: 'failed', runId: 'original', callId: 'check' }
    expect(() => repairWorkflowChecks(legacy, { ...h.input, repairs: [{ node: 'read', call: corrected }] }, h.sources)).toThrow(/schemaVersion 2/)
  })

  it('preserves accepted relations through generic revisions and rejects removed endpoints or stale dependencies', () => {
    const h = fixture(), next = repairWorkflowChecks(h.workflow, h.input, h.sources), replacement = next.replacements![check]
    expect(() => reviseWorkflow(next, { ...next.definition, nodes: next.definition.nodes.filter(node => node.id !== replacement) }, 2, 'drop repair')).toThrow(/unknown dependency|successor/)
    const stale = structuredClone(next.definition); stale.nodes.find(node => node.id === 'next')!.needs = [check]
    expect(() => reviseWorkflow(next, stale, 2, 'fake old dependency')).toThrow()
    expect(workflowReplacementTarget(next, check)).toBe(replacement)
    expect(() => validateWorkflowState({ ...next, replacements: { [check]: check } })).toThrow(/cycle/)
    expect(() => validateWorkflowState({ ...next, replacements: { saved: replacement } })).toThrow(/failed tool receipt/)
  })

  it('keeps repair input compact and folds the repeated plan only in model metadata', () => {
    const h = fixture()
    expect(workflowInputSchema.parse(h.input)).toEqual(h.input)
    expect(workflowInputSchema.parse({ ...h.input, repairs: [{ node: check, call: corrected }] })).toBeDefined()
    expect(() => workflowInputSchema.parse({ ...h.input, replacements: { [check]: 'forged' } })).toThrow()
    const schema = workflowTool.inputSchema as any
    const plans = schema.anyOf.filter((entry: any) => entry.properties?.plan)
    expect(plans).toHaveLength(2)
    expect(plans.map((entry: any) => entry.properties.plan)).toEqual([{ $ref: '#/$defs/workflowPlan' }, { $ref: '#/$defs/workflowPlan' }])
    expect(schema.$defs.workflowPlan.properties.tasks).toBeDefined()
    const repairs = schema.anyOf.find((entry: any) => entry.properties?.repairs).properties.repairs
    expect(repairs.items.properties.task).toBeDefined(); expect(repairs.items.anyOf).toBeUndefined()
    expect(JSON.stringify(workflowAdvancedInputSchema)).toContain('"node"')
  })
})
