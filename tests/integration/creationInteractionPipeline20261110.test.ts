// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { buildCreationWorkflow, captureCreationCandidate, creationCandidateValue, creationReviewGoal, creationReviewSources,
  evaluateCreationReview, recoverCreationCandidate, validateCreationHostNode,
  type CreationCandidateCapturePort, type CreationReviewHostEvidence } from '../../src/main/workbench/execution/creationWorkflow'
import type { CreationCandidate, CreationReviewGate, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ViewObservationSnapshot } from '../../src/shared/workbench/viewObservation'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

const review: CreationReviewIntent = { criteria: '内容正确，实际选择后显示正确状态。', checks: ['content', 'visual', 'interaction'], maxRepairs: 1 }
const data = (result: ToolResult) => (result as { kind: 'read'; data: Record<string, any> }).data
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
let directory = '', host: DocumentHostService, jobs: DelegationJobService, documentId = '', projectHandle = ''
let paths: string[] = [], candidate: CreationCandidate, captured: ToolResult, production: ToolResult, serial = 0
let originalSnapshots: ViewObservationSnapshot[] = []
const seals = new Map<string, { bytes: Uint8Array; files: Array<{ name: string; source: string; digest: string; byteLength: number; moduleBindings?: any }> }>()
const cleanups: Array<() => Promise<unknown>> = []

const seal: CreationCandidateCapturePort['seal'] = async sources => {
  const jobId = 'delegate-runtime-' + ++serial
  await jobs.startSnapshot({ runId: 'parent', taskId: jobId, jobId, sources })
  const ready = await jobs.wait('parent', jobId, 10000)
  expect(ready, ready.reason).toMatchObject({ status: 'ready', candidateComplete: true, executionKind: 'snapshot' })
  const files = ready.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) }))
  seals.set(jobId, { bytes: new Uint8Array(sources.find(source => source.name === '__creation_candidate.json')!.bytes), files })
  return files
}
async function insert(surfaceId: string, text: string, index = 0) {
  const target = await host.tools.issueTarget('parent', documentId, { kind: 'course-surface', surfaceId })
  const result = await host.tools.execute('parent', 'insert-' + surfaceId + '-' + index, { name: 'object.insert',
    input: { target, kind: 'text', text, width: 600, height: 80, x: 40, y: 50 + index * 100 } })
  expect(result.kind, JSON.stringify(result)).toBe('document-operation')
  return (result as Extract<ToolResult, { kind: 'document-operation' }>).result
}
const input = () => ({ project: projectHandle, paths, producer: 'producer', production,
  review, reviewContext: { task: '为两个真实范围制作独立可用内容。', design: { mode: 'open' as const, summary: '按实际设计使用。' } } })

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(tmpdir(), 'creation-interaction-'))
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 30 }))
  host = new DocumentHostService(path.join(directory, 'documents'))
  const project = createBlankCourseProjectV10('frozen interaction')
  testContainerInstance(project, 0).container.presentation = { states: [
    { id: 'before', title: '操作前', overrides: {} }, { id: 'after', title: '操作后', overrides: {} },
  ] }
  appendRootContainers(project, { id: 'second', kind: 'slide', title: '第二页', childIds: [], designSize: { width: 1280, height: 720 } })
  const opened = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'runtime.glx')
  documentId = opened.documentId
  cleanups.push(async () => { await host.tools.stop('parent'); await host.settleSaveObservations()
    await host.operate({ type: 'close', documentId, discardDirty: true }) })
  await host.tools.beginRun({ runId: 'parent', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  projectHandle = await host.tools.issueTarget('parent', documentId, { kind: 'document' })
  const commits = [await insert(project.rootIds[0]!, '原第一页'), await insert('second', '原第二页')]
  await host.tools.execute('parent', 'list', { name: 'project.list', input: {} })
  const current = host.registry.get(documentId).read()
  if (current.model.kind !== 'course-v10') throw new Error('expected GLX')
  paths = componentProjectFiles(current.model.project, current.model.resources)
    .filter(file => file.kind === 'structure' && !file.editingContext && file.target?.kind === 'container' && file.target.container.kind === 'surface')
    .map(file => file.path)
  expect(paths).toHaveLength(2)
  production = { kind: 'read', data: { status: 'ready', terminal: true, candidateComplete: true,
    documentDelivery: { documentId, epoch: current.epoch, revision: current.revision, status: 'committed',
      target: { kind: 'course-surface', surfaceId: project.rootIds[0] },
      targets: project.rootIds.map(surfaceId => ({ kind: 'course-surface', surfaceId })), commits } } }
  jobs = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') })
  cleanups.push(() => jobs.cancelRun('parent'))
  captured = await captureCreationCandidate(input(), {
    prepareTarget: async target => {
      const prepared = await host.tools.prepareTaskTargetInputs('parent', target, undefined, [], true)
      if (!prepared.snapshot) throw new Error('actual Gateway capture must include its snapshot')
      originalSnapshots.push(structuredClone(prepared.snapshot))
      // The later scope has a genuinely newer snapshot. Reusing the first
      // snapshot for every page would silently discard this actual edit.
      if (target.path === paths[0]) await insert('second', '仅后一个冻结版本包含此内容', 1)
      return prepared
    }, seal,
  })
  candidate = data(captured).candidate
}, 30000)
afterAll(async () => { for (const cleanup of cleanups.reverse()) await cleanup() })

it('seals each actual Gateway capture as its own original Job runtime and recovers it cold without recapture', async () => {
  expect(data(captured)).toMatchObject({ reviewReady: true })
  expect(candidate.evidence).toEqual([])
  expect(candidate.runtimes).toHaveLength(2)
  expect(candidate.scopes.every(scope => scope.moduleBindingsVersion === 1)).toBe(true)
  expect(candidate.runtimes![1]!.revision).toBeGreaterThan(candidate.runtimes![0]!.revision)
  const cold = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') })
  for (const [index, runtime] of candidate.runtimes!.entries()) {
    const actual = await cold.readArtifact('parent', 'delegate-runtime-1', runtime.file)
    expect(actual.artifact.digest).toBe(candidate.files.find(file => file.name === runtime.file)!.digest)
    expect(hash(actual.bytes)).toBe(actual.artifact.digest)
    expect(new CourseV10Driver().load(actual.bytes)).toEqual(originalSnapshots[index]!.model)
    expect(creationReviewSources(candidate, review)).not.toContain(delegationArtifactSource('delegate-runtime-1', runtime.file))
  }
  const serialized = originalSnapshots.map(snapshot => JSON.stringify(snapshot.model))
  expect(serialized[0]).not.toContain('仅后一个冻结版本包含此内容')
  expect(serialized[1]).toContain('仅后一个冻结版本包含此内容')
  const original = seals.get('delegate-runtime-1')!
  expect(recoverCreationCandidate(original.bytes, original.files, review)).toEqual(captured)
  expect(creationReviewGoal(candidate, review)).toContain('view.observe')
  expect(creationReviewGoal(candidate, review)).toContain(review.criteria)
})

it('keeps ordinary candidates free of runtime packages and leaves legacy interaction explicitly unready', async () => {
  const ordinary = await captureCreationCandidate({ ...input(), review: undefined }, {
    prepareTarget: target => host.tools.prepareTaskTargetInputs('parent', target, undefined, [], true), seal,
  })
  expect(data(ordinary).candidate).not.toHaveProperty('runtimes')
  expect(data(ordinary).candidate.files.some((file: { name: string }) => file.name.startsWith('__review_runtime/'))).toBe(false)
  const original = seals.get('delegate-runtime-2')!
  const recovered = data(recoverCreationCandidate(original.bytes, original.files, review))
  expect(recovered).toMatchObject({ reviewReady: false, reviewMissing: ['visual', 'interaction'] })
  expect(recovered.candidate).not.toHaveProperty('runtimes')
}, 20000)

it('does not substitute another scope snapshot when one runtime is missing or stale', async () => {
  const incomplete = await captureCreationCandidate(input(), {
    prepareTarget: async target => {
      const actual = await host.tools.prepareTaskTargetInputs('parent', target, undefined, [], true)
      return target.path === paths[1] ? { ...actual, snapshot: undefined } : actual
    }, seal,
  })
  expect(data(incomplete)).toMatchObject({ reviewReady: false, reviewMissing: ['visual', 'interaction'] })
  expect(data(incomplete).candidate.runtimes).toHaveLength(1)
  await expect(captureCreationCandidate(input(), {
    prepareTarget: async target => ({ ...await host.tools.prepareTaskTargetInputs('parent', target, undefined, [], true),
      snapshot: originalSnapshots[0] }), seal,
  })).rejects.toMatchObject({ code: 'creation-candidate-protocol' })
}, 20000)

it('rejects runtime metadata from another scope, revision, file or owner', () => {
  for (const edit of [
    (value: CreationCandidate) => { value.runtimes![0]!.scopeVersion = value.runtimes![1]!.scopeVersion },
    (value: CreationCandidate) => { value.runtimes![0]!.revision++ },
    (value: CreationCandidate) => { value.runtimes![0]!.locationId = value.runtimes![1]!.locationId },
    (value: CreationCandidate) => { value.runtimes![0]!.file = value.runtimes![1]!.file },
  ]) {
    const changed = structuredClone(candidate); edit(changed)
    expect(() => creationCandidateValue(changed)).toThrow()
  }
  const original = seals.get('delegate-runtime-1')!, changed = structuredClone(original.files)
  changed.find(file => file.name === candidate.runtimes![0]!.file)!.digest = '0'.repeat(64)
  expect(() => recoverCreationCandidate(original.bytes, changed, review)).toThrow()
})

it('compiles an explicit interaction review into one original host checker and rejects forged graph proof', () => {
  const definition = buildCreationWorkflow({ project: projectHandle, design: input().reviewContext.design,
    units: [{ name: '两页', paths, task: input().reviewContext.task, review }] })
  const nodes = new Map(definition.nodes.map(node => [node.id, node]))
  expect(definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')).toHaveLength(2)
  expect(definition.nodes.filter(node => node.kind === 'tool' && node.call.name === 'delegate.readonly')).toHaveLength(0)
  for (const node of definition.nodes) validateCreationHostNode(node, nodes)
  const gate = structuredClone(definition.nodes.find(node => node.kind === 'tool'
    && node.call.name === 'workflow.review-gate' && (node.call.input as any).mode === 'review')!)
  ;(gate as any).call.input.hostEvidence = { candidateId: candidate.id, receipts: [] }
  expect(() => validateCreationHostNode(gate, nodes)).toThrow('不能从图参数')
  const content = buildCreationWorkflow({ project: projectHandle, design: input().reviewContext.design,
    units: [{ name: '内容', paths, task: '正文检查', review: { criteria: '正文正确', checks: ['content'], maxRepairs: 0 } }] })
  expect(content.nodes.filter(node => node.kind === 'tool' && node.call.name === 'workflow.interaction-review')).toHaveLength(1)
})

const report = (interaction: 'pass' | 'blocking' | 'unverified' = 'pass') => ({
  candidateId: candidate.id, assessments: ['content', 'visual', 'interaction'].map(check => ({
    check, verdict: check === 'interaction' ? interaction : 'pass',
    issues: check === 'interaction' && interaction === 'blocking'
      ? [{ severity: 'blocking', scope: paths[0], description: '输入动作完成后控件不保留请求值。' }] : [],
  })),
})
const reply = (interaction: 'pass' | 'blocking' | 'unverified' = 'pass'): ToolResult => ({ kind: 'read', data: {
  job: 'delegate-interaction', snapshot: { jobId: 'delegate-interaction', executionKind: 'native', childRunId: 'child',
    status: 'ready', terminal: true, candidateComplete: true, summary: JSON.stringify(report(interaction)) },
} })
function observed(index: number, action = false, destination?: number): CreationReviewHostEvidence['receipts'][number] {
  const runtime = candidate.runtimes![index]!
  return { callId: 'call-' + index + '-' + (action ? 'action' : 'observe'), tool: action ? 'view.click' : 'view.observe',
    result: { kind: 'read', data: { source: 'isolated-published',
      frozenCandidate: { candidateId: candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion },
      identity: { documentId: runtime.documentId, epoch: runtime.epoch, revision: runtime.revision,
        locationId: destination === undefined ? runtime.locationId : candidate.runtimes![destination]!.locationId,
        ...(index === 0 ? { stateId: 'after' } : {}) },
      image: { resourceId: 'image-' + index, mimeType: 'image/png' },
      ...(action ? { actionReceipt: { dispatch: 'dispatched', application: 'applied', goal: 'achieved', observation: 'complete' } } : {}) } } }
}
const proof = (): CreationReviewHostEvidence => ({ candidateId: candidate.id, jobId: 'delegate-interaction', childRunId: 'child',
  childStatus: 'completed', receipts: [observed(0), observed(1), observed(0, true)] })
const evaluate = (result = reply(), evidence?: CreationReviewHostEvidence, attempt = 0) =>
  data(evaluateCreationReview({ candidate, reply: result, review, attempt }, evidence)) as unknown as CreationReviewGate

it('binds native assessments to the verified child without a model copy of the candidate ID', () => {
  const contract = JSON.parse(creationReviewGoal(candidate, review).split('\n')[1]!)
  expect(contract.output).not.toHaveProperty('candidateId')
  const result = reply()
  data(result).snapshot.summary = JSON.stringify({ assessments: report('pass').assessments })
  expect(evaluate(result, proof())).toMatchObject({ candidateId: candidate.id, verdict: 'pass', next: 'accept' })
  expect(evaluate(result)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  expect(evaluate(result, { ...proof(), childRunId: 'unrelated' })).toMatchObject({ verdict: 'unverified', next: 'stop' })
  data(result).snapshot.summary = JSON.stringify({ ...report('pass'), candidateId: 'candidate:other' })
  expect(evaluate(result, proof())).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('requires host journal proof rather than model self-reported actions or native summary alone', () => {
  const result = reply(), before = JSON.stringify(result)
  expect(evaluate(result)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  ;(data(result).snapshot as any).hostEvidence = proof()
  expect(evaluate(result)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  delete data(result).snapshot.hostEvidence
  expect(JSON.stringify(result)).toBe(before)
  const accepted = evaluate(result, proof())
  expect(accepted).toMatchObject({ verdict: 'pass', next: 'accept',
    hostReview: { candidateId: candidate.id, jobId: 'delegate-interaction', childRunId: 'child' } })
  expect(candidate.evidence).toEqual([])
})

it('rejects another child/job/candidate or incomplete native execution before issuing hostReview', () => {
  for (const extra of [{ childRunId: 'other' }, { jobId: 'other' }, { candidateId: 'candidate:other' }, { childStatus: 'partial' }]) {
    const actual = evaluate(reply(), { ...proof(), ...extra } as CreationReviewHostEvidence)
    expect(actual).toMatchObject({ verdict: 'unverified', next: 'stop' })
    expect(actual).not.toHaveProperty('hostReview')
  }
  const incomplete = reply(); data(incomplete).snapshot.candidateComplete = false
  expect(evaluate(incomplete, proof())).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('keeps original scope provenance across navigation without claiming the destination version was observed', () => {
  const navigation = { ...proof(), receipts: [observed(0), observed(0, true, 1)] }
  expect(evaluate(reply(), navigation)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  navigation.receipts.push(observed(1))
  expect(evaluate(reply(), navigation)).toMatchObject({ verdict: 'pass', next: 'accept' })
  const stale = proof(); data(stale.receipts[2]!.result).frozenCandidate.scopeVersion = 'sha256:' + '0'.repeat(64)
  expect(evaluate(reply(), stale)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  const wrongSnapshot = proof(); data(wrongSnapshot.receipts[2]!.result).identity.revision++
  expect(evaluate(reply(), wrongSnapshot)).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('retains a legal action state transition without treating its destination as observation of the declared state', () => {
  // Both states exist in the real sealed runtime above. The runtime service
  // establishes their legality; this case checks consumption of its raw facts.
  const scoped = structuredClone(candidate); scoped.runtimes![0]!.stateId = 'before'
  const evidence = proof(); data(evidence.receipts[0]!.result).identity.stateId = 'before'
  const check = (proof: CreationReviewHostEvidence) => data(evaluateCreationReview({ candidate: scoped, reply: reply(), review, attempt: 0 }, proof))
  expect(data(evidence.receipts[2]!.result).identity.stateId).toBe('after')
  expect(check(evidence)).toMatchObject({ verdict: 'pass', next: 'accept' })
  const missingOriginal = structuredClone(evidence); missingOriginal.receipts.shift()
  expect(check(missingOriginal)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  const wrongObserve = structuredClone(evidence); data(wrongObserve.receipts[0]!.result).identity.stateId = 'after'
  expect(check(wrongObserve)).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

function failedAction(unknown = false): CreationReviewHostEvidence['receipts'][number] {
  const runtime = candidate.runtimes![0]!
  return { callId: 'failed-action', tool: 'view.input', result: { kind: 'error',
    code: unknown ? 'view-action-outcome-unknown' : 'view-input-value-mismatch', message: 'original failure',
    data: { frozenCandidate: { candidateId: candidate.id, scope: runtime.scope, scopeVersion: runtime.scopeVersion },
      actionReceipt: { dispatch: 'dispatched', application: unknown ? 'unknown' : 'applied',
        goal: unknown ? 'unverified' : 'mismatch', observation: 'not_requested' } } } }
}
it('uses an actual known action failure as blocking evidence with the same finite local repair contract', () => {
  const failed = { ...proof(), receipts: [observed(0), failedAction(), observed(1)] }
  const result = reply('blocking'), before = JSON.stringify(result)
  expect(evaluate(result, failed)).toMatchObject({ verdict: 'blocking', next: 'repair', repairTarget: { paths: [paths[0]] } })
  expect(evaluate(result, failed, 1)).toMatchObject({ verdict: 'blocking', next: 'stop' })
  expect(evaluate(reply(), failed)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  expect(JSON.stringify(result)).toBe(before)
})

it('keeps unknown actions and genuinely unverified required assessments stopped', () => {
  const unknown = proof(); unknown.receipts.push(failedAction(true))
  for (const result of [reply(), reply('blocking')]) expect(evaluate(result, unknown)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  expect(evaluate(reply('unverified'), proof())).toMatchObject({ verdict: 'unverified', next: 'stop' })
  const noAction = { ...proof(), receipts: [observed(0), observed(1)] }
  expect(evaluate(reply(), noAction)).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('reuses the original sequential observations and distinguishes a matched result from a dispatched mismatch', () => {
  const batchProof = (status: 'matched' | 'mismatch'): CreationReviewHostEvidence => {
    const action = observed(0, true)
    data(action.result).actionReceipt.operationId = 'sequence-step'
    return { ...proof(), receipts: [
      { tool: 'view.check', callId: 'sequence', result: { kind: 'read', data: { check: {
        initial: observed(0).result, steps: [{ index: 0, tool: 'view.click', result: action.result, expectation: { status } }],
      } } } },
      observed(1),
    ] }
  }
  expect(evaluate(reply(), batchProof('matched'))).toMatchObject({ verdict: 'pass', next: 'accept' })
  expect(evaluate(reply(), batchProof('mismatch'))).toMatchObject({ verdict: 'unverified', next: 'stop' })
  const exploratory = batchProof('mismatch')
  exploratory.receipts[0]!.purpose = 'diagnostic'
  exploratory.receipts.push(observed(0, true))
  expect(evaluate(reply(), exploratory)).toMatchObject({ verdict: 'pass', next: 'accept' })
  const draft: CreationCandidate = { ...candidate, reviewContext: { draft: true, task: '验用关键操作',
    design: { mode: 'designed', summary: '选择后推进' } } }
  const blocker = { severity: 'blocking', scope: paths[0], description: '没有推进',
    defect: { kind: 'interaction', target: '选择', expected: '进入下一段', evidence: 'sequence-step' } }
  const blockedReply = reply('blocking')
  const blockedReport = report('blocking')
  const interaction = blockedReport.assessments.find(value => value.check === 'interaction')!
  interaction.issues = [blocker]
  const result = data(blockedReply).snapshot
  result.summary = JSON.stringify(blockedReport)
  const draftReview = (attempt = 0, previous?: CreationReviewGate) => data(evaluateCreationReview({
    candidate: draft, reply: blockedReply, review: { ...review, maxRepairs: 2 }, attempt, previous,
  }, batchProof('mismatch'))) as unknown as CreationReviewGate
  const initial = draftReview()
  expect(initial).toMatchObject({ verdict: 'blocking', next: 'repair', repairTarget: { paths: [paths[0]] } })
  const previous: CreationReviewGate = { ...initial, scopeVersions: initial.scopeVersions.map(scope => ({ ...scope, version: 'prior-version' })),
    issues: [...initial.issues, { severity: 'blocking', scope: paths[0], description: '此前已解决的另一个问题' }] }
  blocker.description = '选择之后仍留在原段落'
  result.summary = JSON.stringify(blockedReport)
  expect(draftReview(1, previous)).toMatchObject({ verdict: 'blocking', next: 'stop', reason: expect.stringContaining('没有取得进展') })
  blocker.defect.evidence = 'image-1'
  result.summary = JSON.stringify(blockedReport)
  expect(draftReview()).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

