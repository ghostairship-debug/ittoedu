// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { delegationArtifactSource, resolveJobArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { buildCreationWorkflow, captureCreationCandidate, creationTaskContract, currentCreationScopes, evaluateCreationReview,
  recoverCreationCandidate, validateCreationDelivery, validateCreationTaskContract, type CreationCandidateInput, type CreationDeliveryGateInput,
  type CreationReviewGateInput } from '../../src/main/workbench/execution/creationWorkflow'
import { createWorkflow, resolveWorkflowInput, reviseWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import type { CreationCandidate, CreationCheckKind, CreationRequirements, CreationReviewGate,
  CreationReviewIntent, CreationWorkUnit } from '../../src/shared/workbench/creationWorkflow'
import type { RenderedContentObservation } from '../../src/shared/workbench/renderedContent'
import type { DelegationTarget, ObservationResult, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { WorkflowDefinition } from '../../src/shared/workbench/workflow'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const data = <T>(result: unknown): T => (result as { data: T }).data
const toolNode = (definition: WorkflowDefinition, id: string) => {
  const node = definition.nodes.find(node => node.id === id)
  if (node?.kind !== 'tool') throw new Error(`Missing tool node: ${id}`)
  return node
}
const deliveryInput = (definition: WorkflowDefinition) => toolNode(definition, 'delivery:gate').call.input as unknown as CreationDeliveryGateInput
const rendered = (text: string, clipped = false): RenderedContentObservation => ({
  source: 'rendered-dom', complete: true, texts: [{ text, clipped }],
})
const production = (paths: string[], revision: number): ToolResult => ({ kind: 'read', data: {
  status: 'ready', terminal: true, snapshot: { status: 'ready', terminal: true, candidateComplete: true,
    documentDelivery: { documentId: 'doc', epoch: 'epoch', revision, status: 'committed',
      target: { kind: 'course-surface', surfaceId: paths[0] },
      targets: paths.map(surfaceId => ({ kind: 'course-surface', surfaceId })),
      commits: [{ operationId: `commit:${revision}`, revision, status: 'applied' }] } },
} })

/** Legacy file-source capture supplies deterministic version-bound render facts.
 * This fixture retains the immutable Job/cold-recovery contract; the Engine
 * representative test covers new formal-document capture. No model or network. */
async function fixture(requirements: CreationRequirements | undefined, units: CreationWorkUnit[]) {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-requirement-boundaries-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const jobOptions = { directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies') }
  const jobs = new DelegationJobService(jobOptions), runId = 'requirements-boundary-run'
  const intent = { project: 'project', design: { mode: 'open' as const, summary: '逐页独立使用。' }, requirements, units }
  const request = '按原任务的完整质量约定交付；必要范围未知时保留未验证事实。'
  const definition = buildCreationWorkflow(intent, request), taskContract = creationTaskContract(intent, request)
  validateCreationTaskContract(definition, taskContract)
  const outputs = new Map<string, ToolResult>()
  const evidenceCalls: Array<{ paths: string[]; checks: CreationCheckKind[] }> = []
  const pages = new Map<string, { source: string; render?: RenderedContentObservation }>()
  let revision = 0, serial = 0
  const prepareTarget = async (target: DelegationTarget) => {
    const page = pages.get(target.path)
    if (!page) throw new Error(`No formal fixture page: ${target.path}`)
    const version = `document:doc:epoch:${revision}`
    return { context: { documentId: 'doc', epoch: 'epoch', revision, path: target.path,
      target: { kind: 'container', container: { kind: 'surface', surfaceId: target.path } } },
    sources: [{ source: `project:doc#project:${target.path}`, name: `__task_target/${target.path}`, mimeType: 'application/json', version,
      bytes: new TextEncoder().encode(JSON.stringify({ title: target.path, kind: 'slide', objects: [{ type: 'text', path: target.path + '.html' }] })) },
    { source: `project:doc#project:${target.path}.html`, name: `__task_target/${target.path}.html`, mimeType: 'text/html', version,
      bytes: new TextEncoder().encode(page.source) }] }
  }
  const seal = async (sources: readonly PreparedTaskSource[]) => {
    const jobId = `delegate-requirements-${++serial}`
    await jobs.startSnapshot({ runId, taskId: jobId, jobId, sources })
    const result = await jobs.wait(runId, jobId, 5000)
    expect(result.status).toBe('ready'); expect(result.executionKind).toBe('snapshot'); expect(result.usage).toBeUndefined()
    return result.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) }))
  }
  const capture = async (id: string, paths: string[], currentDefinition = definition) => {
    const node = toolNode(currentDefinition, id)
    const producer = (node.call.input as { producer: string }).producer
    outputs.set(producer, production(paths, revision))
    const input = resolveWorkflowInput(node.call.input, id => outputs.get(id)) as unknown as CreationCandidateInput
    expect(input.paths).toEqual(paths)
    const { storage: _formalStorage, ...legacyInput } = input
    const result = await captureCreationCandidate(legacyInput, { prepareTarget, seal, evidence: async (scopes, checks) => {
      evidenceCalls.push({ paths: scopes.map(scope => scope.path), checks: [...checks] })
      return { sources: [], evidence: [], observations: scopes.flatMap(scope => {
        const render = pages.get(scope.path)?.render
        if (!render) return []
        const observation: ObservationResult = { source: 'isolated-published',
          identity: { documentId: scope.documentId, epoch: scope.epoch, revision: scope.revision, locationId: scope.path },
          coverage: { width: 1280, height: 720 }, structure: [], diagnostics: [], renderedContent: structuredClone(render),
          image: { resourceId: `fixture:${scope.path}:${scope.revision}`, mimeType: 'image/png', width: 1, height: 1, byteLength: 0 } }
        return [{ scope: scope.path, observation }]
      }) }
    } })
    outputs.set(id, result)
    return data<{ candidate: CreationCandidate }>(result).candidate
  }
  const review = (id: string, currentDefinition = definition) => {
    const input = resolveWorkflowInput(toolNode(currentDefinition, id).call.input, id => outputs.get(id)) as unknown as CreationReviewGateInput
    const result = evaluateCreationReview(input)
    outputs.set(id, result)
    return data<CreationReviewGate>(result)
  }
  const deliver = (input = deliveryInput(definition)) => validateCreationDelivery(input, {
    status: id => outputs.has(id) ? 'succeeded' : 'skipped', output: id => outputs.get(id),
    currentScopes: input => currentCreationScopes(input, prepareTarget), taskContract,
  })
  const coldCandidate = async (candidate: CreationCandidate, review?: CreationReviewIntent) => {
    const file = candidate.files.find(file => file.name === '__creation_candidate.json')!
    const reference = resolveJobArtifactSource(file.source)!
    const cold = new DelegationJobService(jobOptions)
    const manifest = await cold.readArtifact(runId, reference.job, reference.name)
    const snapshot = await cold.status(runId, reference.job)
    return data<{ candidate: CreationCandidate }>(recoverCreationCandidate(new Uint8Array(manifest.bytes),
      snapshot.artifacts.map(file => ({ ...file, source: delegationArtifactSource(reference.job, file.name) })), review)).candidate
  }
  return { definition, taskContract, outputs, evidenceCalls, capture, review, deliver, coldCandidate,
    write(values: Record<string, { source: string; render?: RenderedContentObservation }>) {
      revision++; for (const [key, value] of Object.entries(values)) pages.set(key, value)
    } }
}

it('preserves a real root goal and delivers an ordinary draft without default model review or repair', async () => {
  const h = await fixture(undefined, [{ name: '原理', paths: ['a.json'], task: '交付完整原理说明初稿。' }])
  h.write({ 'a.json': { source: '<p>能量在转化中守恒。</p>' } })
  const unit = deliveryInput(h.definition).units[0]!, attempt = unit.attempts[0]!
  expect(unit.attempts).toHaveLength(1)
  expect(attempt.check).toBeUndefined()
  expect(h.definition.nodes.some(node => node.kind === 'tool'
    && ['delegate.readonly', 'workflow.interaction-review'].includes(node.call.name))).toBe(false)
  const candidate = await h.capture(attempt.candidate, ['a.json'])
  expect(candidate.necessary?.requirements).toEqual(h.taskContract.requirements)
  expect(candidate.necessary?.requirements.criteria).toContain('原任务的完整质量约定')
  expect(candidate.necessary?.assessments).toEqual([])
  expect(data<{ status: string; quality: string }>(await h.deliver())).toMatchObject({
    status: 'ready-to-save', quality: 'mechanical-only',
  })
})

it('retains the complete task contract while scoped conditions leave unrelated production units sealable and deliverable', async () => {
  const requirements: CreationRequirements = { criteria: '第一页标题必须完整可见。', checks: [], maxRepairs: 1,
    conditions: [{ id: 'title-a', description: '第一页标题完整。', kind: 'visible-text', text: '能量守恒', paths: ['a.json'] }] }
  const h = await fixture(requirements, [{ name: '第一页', paths: ['a.json'], task: '制作第一页。' },
    { name: '第二页', paths: ['b.json'], task: '制作第二页。' }])
  h.write({ 'a.json': { source: '<p>能量守恒</p>', render: rendered('能量守恒') }, 'b.json': { source: '<p>独立内容</p>' } })
  const units = deliveryInput(h.definition).units
  for (const [index, unit] of units.entries()) {
    const first = unit.attempts[0]!, candidate = await h.capture(first.candidate, [index === 0 ? 'a.json' : 'b.json'])
    expect(candidate.necessary?.requirements).toEqual(requirements)
    expect(candidate.necessary?.assessments).toHaveLength(index === 0 ? 1 : 0)
    expect(candidate.necessary?.verdict).toBe('pass')
    expect((await h.coldCandidate(candidate)).necessary).toEqual(candidate.necessary)
    expect(h.review(first.check!).next).toBe('accept')
  }
  expect(data<{ status: string; quality: string }>(await h.deliver())).toMatchObject({
    status: 'ready-to-save', quality: 'necessary-conditions-passed',
  })
  await expect(h.deliver({ project: 'project', units: [units[1]!] })).rejects.toMatchObject({
    code: 'creation-delivery-incomplete', message: expect.stringContaining('a.json'),
  })
  expect(h.evidenceCalls).toEqual([{ paths: ['a.json'], checks: ['visual'] }, { paths: ['b.json'], checks: [] }])
})

it.each([[], ['content'], ['visual']].map(checks => ({ checks: checks as CreationCheckKind[] })))('adds evidence only to applicable scopes while preserving $checks', async ({ checks }) => {
  const requirements: CreationRequirements = { criteria: '第一页标题完整可见。', checks, maxRepairs: 0,
    conditions: [{ id: 'title-a', description: '第一页标题完整。', kind: 'visible-text', text: '能量守恒', paths: ['a.json'] }] }
  const h = await fixture(requirements, [{ name: '两页', paths: ['a.json', 'b.json'], task: '制作两页。' }])
  h.write({ 'a.json': { source: '<p>能量守恒</p>', render: rendered('能量守恒') }, 'b.json': { source: '<p>独立内容</p>' } })
  const first = deliveryInput(h.definition).units[0]!.attempts[0]!
  await h.capture(first.candidate, ['a.json', 'b.json'])
  expect(h.evidenceCalls).toEqual(checks.includes('visual')
    ? [{ paths: ['a.json', 'b.json'], checks: ['visual'] }]
    : [{ paths: ['a.json'], checks: [...checks, 'visual'] }, { paths: ['b.json'], checks }])
})

it('keeps an untouched unverified scope blocking delivery after repairing another scope from a mixed blocking candidate', async () => {
  const requirements: CreationRequirements = { criteria: '两页必需标题都必须完整可见。', checks: [], maxRepairs: 1,
    conditions: [{ id: 'title-a', description: '第一页标题完整。', kind: 'visible-text', text: '能量守恒', paths: ['a.json'] },
      { id: 'title-b', description: '第二页结论完整。', kind: 'visible-text', text: '实验结论', paths: ['b.json'] }] }
  const h = await fixture(requirements, [{ name: '两页实验', paths: ['a.json', 'b.json'], task: '制作两页实验。' }])
  h.write({ 'a.json': { source: '<p class="clipped">能量守恒</p>', render: rendered('能量守恒', true) },
    'b.json': { source: '<p>实验结论</p>' } })
  const [first, repair] = deliveryInput(h.definition).units[0]!.attempts
  const initial = await h.capture(first!.candidate, ['a.json', 'b.json'])
  expect(initial.necessary?.assessments.map(item => [item.scope, item.verdict])).toEqual([
    ['a.json', 'blocking'], ['b.json', 'unverified'],
  ])
  const initialGate = h.review(first!.check!)
  expect(initialGate).toMatchObject({ verdict: 'blocking', next: 'repair', repairTarget: { paths: ['a.json'] } })
  h.write({ 'a.json': { source: '<p>能量守恒</p>', render: rendered('能量守恒') } })
  const repaired = await h.capture(repair!.candidate, ['a.json'])
  expect(repaired.scopes[0]!.version).not.toBe(initial.scopes[0]!.version)
  expect(repaired.necessary?.requirements).toEqual(requirements)
  expect(h.review(repair!.check!)).toMatchObject({ verdict: 'pass', next: 'accept' })
  await expect(h.deliver()).rejects.toMatchObject({ code: 'creation-review-unverified', message: expect.stringContaining('b.json') })
  expect((await h.coldCandidate(initial)).necessary?.assessments[1]?.verdict).toBe('unverified')
})

it('rejects weaker repair requirements even when a low-level revision tries to omit the original candidate from delivery', async () => {
  const requirements: CreationRequirements = { criteria: '必须交付完整的实验结论。', checks: [], maxRepairs: 1,
    conditions: [{ id: 'conclusion', description: '实验结论完整。', kind: 'visible-text', text: '实验结论', paths: ['a.json'] }] }
  const h = await fixture(requirements, [{ name: '实验', paths: ['a.json'], task: '制作完整的实验结论页。' }])
  h.write({ 'a.json': { source: '<p>占位</p>', render: rendered('占位') } })
  const [first, repair] = deliveryInput(h.definition).units[0]!.attempts
  const initial = await h.capture(first!.candidate, ['a.json'])
  expect(h.review(first!.check!)).toMatchObject({ verdict: 'blocking', next: 'repair' })
  const originalState = createWorkflow(h.definition)
  originalState.nodes.design!.status = 'succeeded'
  for (const id of h.outputs.keys()) originalState.nodes[id]!.status = 'succeeded'
  const firstChecker = (toolNode(h.definition, first!.check!).call.input as { replyNode: string }).replyNode
  originalState.nodes[firstChecker]!.status = 'skipped'
  const weakened = structuredClone(h.definition)
  const weakRequirements: CreationRequirements = { ...requirements, criteria: '有占位文字即可。',
    conditions: [{ id: 'conclusion', description: '实验结论完整。', kind: 'visible-text', text: '占位', paths: ['a.json'] }] }
  const weakReview = { criteria: weakRequirements.criteria, checks: [], maxRepairs: 1 }
  Object.assign(toolNode(weakened, repair!.candidate).call.input as object, { requirements: weakRequirements, review: weakReview })
  Object.assign(toolNode(weakened, repair!.check!).call.input as object, { review: weakReview })
  expect(() => validateCreationTaskContract(weakened, h.taskContract)).toThrow('完整必要条件')
  for (const review of [{ ...weakReview, criteria: requirements.criteria, maxRepairs: 2 }, weakReview]) {
    const reducedReview = structuredClone(h.definition)
    Object.assign(toolNode(reducedReview, repair!.candidate).call.input as object, { review })
    expect(() => validateCreationTaskContract(reducedReview, h.taskContract)).toThrow()
  }
  const semanticIntent = { project: 'project', design: { mode: 'open' as const, summary: '完整实验。' },
    requirements: { criteria: '原理必须正确。', checks: ['content'] as CreationCheckKind[] },
    units: [{ name: '实验', paths: ['a.json'], task: '说明原理。' }] }
  const semantic = buildCreationWorkflow(semanticIntent, '原理必须正确。')
  const semanticContract = creationTaskContract(semanticIntent, '原理必须正确。')
  expect(semanticContract.requirements).toEqual({ criteria: '原理必须正确。', checks: ['content'] })
  const semanticFirst = deliveryInput(semantic).units[0]!.attempts[0]!
  const semanticCandidate = toolNode(semantic, semanticFirst.candidate).call.input as unknown as CreationCandidateInput
  semanticCandidate.review!.checks = []
  expect(() => validateCreationTaskContract(semantic, semanticContract)).toThrow('必要判断条件或维度')
  h.write({ 'a.json': { source: '<p data-repair="1">占位</p>', render: rendered('占位') } })
  const candidate = await h.capture(repair!.candidate, ['a.json'], weakened)
  expect(candidate.id).not.toBe(initial.id)
  expect(h.review(repair!.check!, weakened)).toMatchObject({ verdict: 'pass', next: 'accept' })
  await expect(h.deliver()).rejects.toMatchObject({ code: 'creation-review-protocol' })
  expect((await h.coldCandidate(initial)).necessary?.requirements).toEqual(requirements)

  // Settled nodes remain in the original graph. Only pending repair parameters
  // and the delivery attempt list change, using the actual public revise path.
  const shortened = structuredClone(weakened)
  deliveryInput(shortened).units[0]!.attempts = [repair!]
  await expect((async () => {
    const revised = reviseWorkflow(originalState, shortened, originalState.revision, '仅收取局部返修候选')
    return h.deliver(deliveryInput(revised.definition))
  })()).rejects.toThrow()
})
