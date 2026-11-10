// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { HostToolCoordinator, type HostToolServices } from '../../src/core/tools/HostToolServices'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { workbenchServiceSchemas } from '../../src/core/tools/WorkbenchServiceTools'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner, type NativeExecutionEnginePort } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import type { ExecutionRunRecord, ExecutionStart } from '../../src/shared/workbench/execution'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { FrozenReviewGrant, FrozenReviewIdentity, ObservationResult, ObservationServicePort, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import { setRootContainers } from '../helpers/glxWorkFixture'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })
const sourceJob = 'delegate-original-candidate'
const finalText = JSON.stringify({ verdict: 'pass', assessments: [{ dimension: 'interaction', verdict: 'pass', evidence: ['clicked frozen button'] }] })
const selection: ModelSelection = { model: 'frozen-review-fixture', connection: { id: 'same-authorized-connection', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'same-account',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unknown' } } }
const record = (runId: string, input: ExecutionStart): ExecutionRunRecord => ({ schemaVersion: 1, runId, version: 1, input,
  status: 'running', createdAt: 1, updatedAt: 1, messages: [], initialMessageCount: 0, requests: [], tools: [] })
function frozenGrant(): FrozenReviewGrant {
  const project = createBlankCourseProjectV10('Frozen original')
  setRootContainers(project, [{ id: 'page-one', kind: 'slide', title: 'Original page', childIds: [],
    presentation: { states: [{ id: 'revealed', title: 'Revealed', overrides: {} }] } },
  { id: 'page-two', kind: 'slide', title: 'Navigation destination', childIds: [] }])
  return { candidateId: 'candidate-original', sourceJob, scopes: [{ path: '/pages/page-one', version: 'scope-original', locationId: 'page-one',
    snapshot: { documentId: 'original-doc', epoch: 'original-epoch', revision: 7,
      model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
      binding: { kind: 'untitled', suggestedName: 'original.glx' }, dirty: true, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 } }] }
}
function frozenIdentity(grant: FrozenReviewGrant): FrozenReviewIdentity {
  return { candidateId: grant.candidateId, sourceJob: grant.sourceJob,
    scopes: grant.scopes.map(({ path, version, locationId, stateId, snapshot }) => ({ path, version, locationId,
      documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision, ...(stateId ? { stateId } : {}) })) }
}
function coordinator(services: HostToolServices) {
  const registry = new DocumentRegistry({ drivers: [], createId: () => 'unused', bindingKey: binding => binding.path,
    persistence: { async append() { throw new Error('No formal document writes') }, async save() { throw new Error('No formal document saves') } } })
  return new HostToolCoordinator(services, registry, { resolveImage: async () => { throw new Error('No live document access') },
    active() { throw new Error('No live document access') }, ownsDocument: () => false,
    provideImage: async () => { throw new Error('No live document access') }, readImage: async () => { throw new Error('No live document access') } })
}
async function fixture(outcome: 'completed' | 'partial' | 'unknown' = 'completed') {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'frozen-review-native-'))
  cleanups.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const parent = record('parent', { conversationId: 'parent-conversation', taskId: 'parent-task', selection,
    instruction: 'PRIVATE_PARENT_PRODUCTION_HISTORY', documents: [{ documentId: 'live-doc', writable: [{ kind: 'document' }] }],
    boundReadPaths: [path.join(root, 'parent-secret.txt')], permission: 'workspace', workspaceRoot: root })
  const children = new Map<string, ExecutionRunRecord>()
  let service!: DelegationJobService
  const start = vi.fn<NativeExecutionEnginePort['start']>(async (input, _continuation, onPrepared, options) => {
    const child = record('checker-' + (children.size + 1), input)
    child.delegatedBy = options?.delegatedBy
    if (options?.frozenReview) child.frozenReview = { ...frozenIdentity(options.frozenReview), scopes: [...frozenIdentity(options.frozenReview).scopes],
      limits: { requests: 5, actions: 4, tools: 8 } }
    children.set(child.runId, child)
    await onPrepared?.(child)
    expect((await service.status('parent', options!.delegatedBy!.jobId)).childRunId).toBe(child.runId)
    return child
  })
  const resume = vi.fn<NativeExecutionEnginePort['resume']>(async () => { throw new Error('No frozen preview resume') })
  const stop = vi.fn<NativeExecutionEnginePort['stop']>(async runId => {
    const child = children.get(runId); if (child) child.status = 'stopped'; return child ?? null
  })
  const engine: NativeExecutionEnginePort = { start, resume, stop,
    read: async runId => runId === 'parent' ? parent : children.get(runId) ?? null,
    wait: async runId => {
      const child = children.get(runId)!
      child.status = outcome === 'unknown' ? 'failed' : outcome
      child.messages = [{ role: 'assistant', content: finalText }]
      child.requests = [{ requestId: 'fixture-final', state: 'completed', finishReason: 'stop', assistantMessageIndex: 0 }]
      if (outcome === 'unknown') child.failure = { message: 'Action ACK was lost', outcome: 'unknown' } as ExecutionRunRecord['failure']
      return child
    }, subscribe: () => () => {}, message: async () => parent }
  const runner = new NativeTaskRunner({ engine: () => engine })
  const options = { directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'), nativeRunner: runner }
  service = new DelegationJobService(options); cleanups.push(() => service.cancelRun('parent'))
  const jobServices = (owner: DelegationJobService): HostToolServices => ({
    jobs: new HostJobService({ delegation: owner, images: {} as ImageGenerationService }),
    delegation: { availability: () => ({ ready: true, reason: 'fixture' }), startManaged: input => owner.startManaged(input),
      startNative: input => owner.startNative(input), readArtifact: (...args) => owner.readArtifact(...args),
      cancel: (...args) => owner.cancel(...args), cancelRun: runId => owner.cancelRun(runId) },
  })
  const sources: PreparedTaskSource[] = [
    { source: 'original-html', name: 'page.html', mimeType: 'text/html', version: 'original-source:html',
      bytes: new TextEncoder().encode('<!doctype html><button id="go">AUTHOR_BUTTON_TEXT</button>') },
    { source: 'original-wrapper', name: 'wrapper.js', mimeType: 'text/javascript', version: 'original-source:wrapper',
      bytes: new TextEncoder().encode('export { default } from "./implementation";'),
      moduleBindings: { './implementation': { source: 'original-runtime', version: 'original-source:runtime' } } },
    { source: 'original-runtime', name: 'runtime.js', mimeType: 'text/javascript', version: 'original-source:runtime',
      modelRole: 'standard-runtime', bytes: new TextEncoder().encode('export default () => "STANDARD_RUNTIME_BODY";') },
  ]
  await service.startSnapshot({ runId: 'parent', jobId: sourceJob, taskId: 'original-capture', sources })
  expect(await service.wait('parent', sourceJob, 5000)).toMatchObject({ status: 'ready', executionKind: 'snapshot' })
  const host = coordinator(jobServices(service))
  await host.beginRun({ runId: 'parent', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const request = { goal: 'Design: keyboard-friendly activity. Check the original button and report JSON against these criteria.',
    sources: ['page.html', 'wrapper.js'].map(name => delegationArtifactSource(sourceJob, name)) }
  const grant = frozenGrant()
  const submit = async (operationId = 'interaction-review') => {
    const result = await host.runFrozenReview('parent', operationId, request, grant)
    expect(result).toMatchObject({ kind: 'read', data: { job: expect.any(String) } })
    return (result as { kind: 'read'; data: { job: string } }).data.job
  }
  const reopen = () => { const reopened = new DelegationJobService(options); cleanups.push(() => reopened.cancelRun('parent')); return reopened }
  return { root, parent, service, options, start, resume, runner, children, host, request, grant, submit, reopen, jobServices }
}

it('passes a host-only immutable grant and complete selected author context through Host, Job and Native, then finds the same Job after lost ACK', async () => {
  const h = await fixture(), job = await h.submit(), ready = await h.service.wait('parent', job, 5000)
  expect(ready).toMatchObject({ status: 'ready', candidateComplete: true, summary: finalText, childRunId: 'checker-1',
    frozenReview: frozenIdentity(h.grant), artifacts: [{ name: 'report.md' }] })
  expect(Buffer.from((await h.service.readArtifact('parent', job, 'report.md')).bytes).toString()).toBe(finalText)
  const input = h.start.mock.calls[0]![0], startOptions = h.start.mock.calls[0]![3]!
  expect(input).toMatchObject({ permission: 'read-only', documents: [], capabilityProfile: 'general', skills: [], selection })
  expect(input).not.toHaveProperty('boundReadPaths'); expect(input).not.toHaveProperty('frozenReview')
  expect(input.conversationId).not.toBe(h.parent.input.conversationId)
  expect(input.workspaceRoot).not.toBe(h.parent.input.workspaceRoot)
  expect(startOptions).toMatchObject({ delegatedBy: { runId: 'parent', jobId: job }, frozenReview: h.grant })
  expect(input.instruction).toContain(h.request.goal)
  expect(input.instruction).toContain('AUTHOR_BUTTON_TEXT')
  expect(input.instruction).toContain('export { default }')
  expect(input.instruction).toContain('sourceGroups')
  expect(input.instruction).not.toContain('STANDARD_RUNTIME_BODY')
  expect(input.instruction).not.toContain('PRIVATE_PARENT_PRODUCTION_HISTORY')
  expect(input.instruction).not.toContain('file.read')
  // The selected wrapper still has a frozen alias outside this evidence subset;
  // it is read as author text, never executed or resolved as a new source closure.
  expect(await fs.readFile(path.join(input.workspaceRoot!, 'jobs', sourceJob, 'wrapper.js'), 'utf8')).toContain('./implementation')
  expect(await h.submit()).toBe(job)
  const reopened = h.reopen(), cold = coordinator(h.jobServices(reopened))
  expect(await cold.lookup('parent', 'interaction-review', 'unused-by-owner', 'workflow.interaction-review'))
    .toMatchObject({ kind: 'read', data: { job, status: 'ready', summary: finalText, childRunId: 'checker-1' } })
  expect(h.start).toHaveBeenCalledOnce(); expect(h.resume).not.toHaveBeenCalled()
  const stored = JSON.parse(await fs.readFile(path.join(h.options.directory, createHash('sha256').update(job).digest('hex'), 'state.json'), 'utf8'))
  expect(stored.frozenReview).toEqual(frozenIdentity(h.grant))
  expect(JSON.stringify(stored.frozenReview)).not.toContain('snapshot')
  expect(JSON.stringify(stored.frozenReview)).not.toContain('resources')
})

it.each(['partial', 'unknown'] as const)('keeps an actual %s child outcome instead of treating final JSON as complete review', async outcome => {
  const h = await fixture(outcome), job = await h.submit(), result = await h.service.wait('parent', job, 5000)
  expect(result).toMatchObject({ status: outcome === 'partial' ? 'ready' : 'unknown', candidateComplete: false, childRunId: 'checker-1' })
  if (outcome === 'partial') expect(result.summary).toBe(finalText)
  else { expect(result.artifacts).toEqual([]); expect(result.summary).not.toBe(finalText) }
  expect(h.start).toHaveBeenCalledOnce()
})

it.each(['terminal', 'unfinished', 'changed-identity'] as const)('settles a cold %s child only from the original journal, without recreating preview authority', async mode => {
  const h = await fixture(), job = await h.submit()
  await h.service.wait('parent', job, 5000)
  const filename = path.join(h.options.directory, createHash('sha256').update(job).digest('hex'), 'state.json')
  const stored = JSON.parse(await fs.readFile(filename, 'utf8'))
  stored.status = 'running'; stored.terminal = false; stored.artifacts = []; delete stored.summary
  await fs.writeFile(filename, JSON.stringify(stored))
  const child = h.children.get('checker-1')!
  if (mode === 'unfinished') child.status = 'running'
  if (mode === 'changed-identity') child.frozenReview!.scopes[0]!.version = 'other-version'
  const reopened = h.reopen(), recovered = await reopened.status('parent', job)
  expect(recovered).toMatchObject({ status: mode === 'terminal' ? 'ready' : 'unknown', childRunId: 'checker-1' })
  if (mode === 'terminal') {
    expect(recovered.summary).toBe(finalText)
    expect(Buffer.from((await reopened.readArtifact('parent', job, 'report.md')).bytes).toString()).toBe(finalText)
  } else expect(recovered.artifacts).toEqual([])
  expect(h.start).toHaveBeenCalledOnce(); expect(h.resume).not.toHaveBeenCalled()
})

it('does not expose a frozen grant in public delegate arguments or let an old frozen child resume', async () => {
  const h = await fixture(), job = await h.submit()
  await h.service.wait('parent', job, 5000)
  expect(workbenchServiceSchemas['delegate.agent'].safeParse({ goal: 'fake authority', delivery: 'text', frozenReview: h.grant }).success).toBe(false)
  await expect(h.service.startNative({ runId: 'parent', jobId: 'ordinary-read-only', taskId: 'ordinary-read-only', permission: 'read-only',
    intent: { goal: 'No host grant', delivery: 'text' } })).rejects.toMatchObject({ code: 'native-not-authorized' })
  await expect(h.host.runFrozenReview('parent', 'foreign-source', { ...h.request,
    sources: [delegationArtifactSource('delegate-foreign', 'page.html')] }, h.grant)).rejects.toThrow('同一Job')
  await h.service.resumeNative({ runId: 'parent', jobId: 'resume-frozen', taskId: 'resume-frozen', sourceRunId: 'parent', sourceJobId: job,
    permission: 'workspace', intent: { goal: 'Continue old preview', delivery: 'text' } })
  expect(await h.service.wait('parent', 'resume-frozen', 5000)).toMatchObject({ status: 'failed',
    failure: { phase: 'preparation', code: 'frozen-review-resume-unverified' } })
  expect(h.start).toHaveBeenCalledOnce(); expect(h.resume).not.toHaveBeenCalled()
})

it('allows readonly actions only for the exact frozen identity and preserves changed or unknown action receipts', async () => {
  const grant = frozenGrant(), scope = grant.scopes[0]!
  const binding = { candidateId: grant.candidateId, scope: scope.path, scopeVersion: scope.version }
  const identity = { documentId: scope.snapshot.documentId, epoch: scope.snapshot.epoch, revision: scope.snapshot.revision,
    locationId: scope.locationId, stateId: 'revealed' }
  let current = { ...identity, frozenCandidate: binding }
  const observed: ObservationResult = { frozenCandidate: binding, identity, source: 'isolated-published', structure: ['Button clicked'], diagnostics: [],
    actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'unverified', observation: 'complete' },
    coverage: { width: 1, height: 1 }, image: { resourceId: 'observed', mimeType: 'image/png', width: 1, height: 1, byteLength: 1 } }
  const click = vi.fn(async () => structuredClone(observed)), input = vi.fn(async () => structuredClone(observed))
  const host = coordinator({ observations: { actionIdentity: () => current, click, input } as unknown as ObservationServicePort })
  const begin = (frozenReview?: FrozenReviewGrant) => host.beginRun({ runId: 'checker', actor: 'agent', documents: [],
    fileAccess: { permission: 'read-only' }, ...(frozenReview ? { frozenReview } : {}) })
  await begin()
  expect(await host.executeViewAction('checker', 'ungranted', 'view.click', { handle: 'real-handle' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  await begin(grant)
  current = { ...current, frozenCandidate: { ...binding, scopeVersion: 'wrong' } }
  expect(await host.executeViewAction('checker', 'wrong-scope', 'view.click', { handle: 'real-handle' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(click).not.toHaveBeenCalled()
  current = { ...identity, frozenCandidate: binding }
  // A whole-page grant deliberately permits an original state transition.
  expect(await host.executeViewAction('checker', 'same-page-state', 'view.input', { handle: 'real-handle', value: 'typed' }))
    .toMatchObject({ kind: 'read', data: { frozenCandidate: binding, actionReceipt: observed.actionReceipt } })
  const destination = { ...identity, locationId: 'page-two' }
  click.mockResolvedValueOnce({ ...observed, identity: destination })
  expect(await host.executeViewAction('checker', 'navigate', 'view.click', { handle: 'real-handle' }))
    .toMatchObject({ kind: 'read', data: { identity: destination, frozenCandidate: binding, actionReceipt: observed.actionReceipt } })
  current = { ...destination, frozenCandidate: binding }
  expect(await host.executeViewAction('checker', 'after-navigation', 'view.click', { handle: 'destination-handle' }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(click).toHaveBeenCalledOnce()
  current = { ...identity, frozenCandidate: binding }
  const narrowed = structuredClone(grant); narrowed.scopes = [{ ...scope, stateId: 'initial' }]
  await begin(narrowed)
  expect(await host.executeViewAction('checker', 'wrong-state', 'view.click', { handle: 'real-handle' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  await begin(grant)
  click.mockResolvedValueOnce({ ...observed, frozenCandidate: { ...binding, candidateId: 'other-candidate' } })
  expect(await host.executeViewAction('checker', 'wrong-result', 'view.click', { handle: 'real-handle' }))
    .toMatchObject({ kind: 'error', code: 'frozen-review-scope-mismatch', data: { actionReceipt: observed.actionReceipt,
      frozenCandidate: { candidateId: 'other-candidate' } } })
  const unknown = Object.assign(new Error('lost action acknowledgement'), { frozenCandidate: binding,
    actionReceipt: { dispatch: 'dispatched', application: 'unknown', goal: 'unverified', observation: 'failed' } })
  click.mockRejectedValueOnce(unknown)
  await expect(host.executeViewAction('checker', 'lost-ack', 'view.click', { handle: 'real-handle' })).rejects.toBe(unknown)
  await host.stop('checker')
  await expect(host.executeViewAction('checker', 'after-stop', 'view.click', { handle: 'real-handle' })).rejects.toThrow('已经停止')
})
