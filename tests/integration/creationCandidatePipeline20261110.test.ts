// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { buildCreationWorkflow, captureCreationCandidate, currentCreationScopes, evaluateCreationReview, recoverCreationCandidate,
  validateCreationDelivery, type CreationCandidateInput, type CreationDeliveryGateInput, type CreationReviewGateInput } from '../../src/main/workbench/execution/creationWorkflow'
import { resolveWorkflowInput } from '../../src/main/workbench/execution/workflowGraph'
import { workflowDependencySources } from '../../src/main/workbench/execution/workflowArtifacts'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ReadonlyTaskRunner } from '../../src/main/workbench/delegation/ReadonlyTaskRunner'
import { delegationArtifactSource, resolveJobArtifactSource } from '../../src/core/tools/HostArtifactTools'
import type { CreationCandidate, CreationWorkUnit } from '../../src/shared/workbench/creationWorkflow'
import type { DelegationTarget, PreparedTaskSource } from '../../src/shared/workbench/toolPorts'
import type { ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { ToolResult } from '../../src/shared/workbench/tools'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { glxCandidateCapture } from '../fixtures/glxCandidateCapture'
import { creationReviewGoal, creationReviewSources } from '../../src/main/workbench/execution/creationWorkflow'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const gate = () => { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve }); return { promise, release } }
const data = (result: unknown) => (result as { data: Record<string, any> }).data
const production = (paths: string[], revision: number): ToolResult => ({ kind: 'read', data: { status: 'ready', terminal: true,
  snapshot: { status: 'ready', terminal: true, candidateComplete: true, documentDelivery: { documentId: 'doc', epoch: 'epoch', revision,
    status: 'committed', target: { kind: 'course-surface', surfaceId: paths[0] },
    targets: paths.map(surfaceId => ({ kind: 'course-surface', surfaceId })),
    commits: [{ operationId: `commit:${revision}`, revision, status: 'applied' }] } } } })

async function fixture(units: CreationWorkUnit[], options: { waitSlow?: boolean; permanentBlocker?: boolean; bad?: string; dependencyRoles?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-candidate-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const definition = buildCreationWorkflow({ project: 'project', depth: 'final', design: { mode: 'open', summary: '可独立使用。' }, units })
  // Exercise delivery and cold recovery of sealed author files. Current
  // in-document candidates are exercised by creationWorkflowEngine.
  for (const node of definition.nodes) if (node.kind === 'tool' && node.call.name === 'workflow.candidate')
    delete (node.call.input as CreationCandidateInput).storage
  const record = langGraphHostRecord(directory, definition.nodes), store = new ExecutionRunStore(path.join(directory, 'runs'))
  record.input.instruction = 'PARENT_FULL_HISTORY_MUST_NOT_LEAK'
  const state = record.workflow!, controller = new AbortController(), outputs = new Map<string, ToolResult>()
  const requests: ModelRequest[] = [], events: string[] = [], produced: string[][] = [], sealedJobs: string[] = []
  const consumed: Array<{ unit: string; source: string; text: string }> = []
  const pages = new Map<string, string>(), slow = gate(), both = gate(); let started = 0, revision = 0, serial = 0, saved = false
  const selection = structuredClone(record.input.selection)
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request); events.push('checker:start'); slow.release()
    expect(request.tools).toEqual([])
    expect(request.messages).toHaveLength(2)
    expect(JSON.stringify(request.messages)).not.toContain(record.input.instruction)
    const brief = JSON.parse(request.messages[1]!.content as string) as { goal: string; sources: Array<{ name: string; text?: string }> }
    const goal = JSON.parse(brief.goal.split('\n')[1]!)
    const blocked = options.permanentBlocker || brief.sources.some(source => source.text?.includes('WRONG'))
    const issuePath = options.bad ?? goal.scopes[0].path
    const result = { candidateId: goal.candidateId, assessments: [{ check: 'content', verdict: blocked ? 'blocking' : 'pass',
      issues: blocked ? [{ severity: 'blocking', scope: issuePath, description: '计算结果错误，影响核心结论。' }] : [] }] }
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: `fake:${requests.length}`,
      assistant: { role: 'assistant', content: JSON.stringify(result) }, toolCalls: [], finishReason: 'stop', nativeResponse: {},
      usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20, raw: { fixture: true } } }
  } }
  const jobs = new DelegationJobService({ directory: path.join(directory, 'jobs'), copyRootBase: path.join(directory, 'copies'),
    readonlyRunner: new ReadonlyTaskRunner({ provider, parentSelection: () => selection }) })
  const prepare = await glxCandidateCapture(directory, units.flatMap(unit => unit.paths), path =>
    pages.has(path) ? '<p>' + pages.get(path) + '</p>' : '')
  const prepareTarget = async (target: DelegationTarget) => {
    const captured = prepare(target.path, revision)
    return { ...captured, sources: [...captured.sources, ...(options.dependencyRoles ? [
      { source: 'project:doc#project:runtime/native.js', name: '__task_target/runtime/native.js', mimeType: 'text/javascript',
        modelRole: 'standard-runtime' as const, bytes: new TextEncoder().encode('STANDARD_RUNTIME_IMPLEMENTATION'.repeat(1000)) },
      { source: 'project:doc#project:modules/user.ts', name: '__task_target/modules/user.ts', mimeType: 'text/typescript',
        modelRole: 'author-content' as const, bytes: new TextEncoder().encode('USER_CUSTOM_IMPLEMENTATION') },
      { source: 'project:doc#project:assets/photo.png', name: '__task_target/assets/photo.png', mimeType: 'image/png',
        modelRole: 'asset' as const, bytes: new Uint8Array([1, 2, 3]) },
    ] : [])] }
  }
  const seal = async (sources: readonly PreparedTaskSource[]) => {
    const jobId = `delegate-snapshot-${++serial}`; sealedJobs.push(jobId)
    await jobs.startSnapshot({ runId: record.runId, taskId: jobId, jobId, sources })
    const result = await jobs.wait(record.runId, jobId, 5000)
    expect(result.status).toBe('ready'); expect(result.executionKind).toBe('snapshot'); expect(result.usage).toBeUndefined()
    return result.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) }))
  }
  const persist = async () => { record.version++; await store.save(record) }
  const run = () => new LangGraphWorkflowHost(store).run({ workflow: state, checkpointOwnerRunId: record.runId,
    threadId: state.runtime!.threadId, signal: controller.signal, resolveOutput: id => outputs.get(id),
    skipNode: async (node, reason) => { Object.assign(state.nodes[node.id], { status: 'skipped', reason }); await persist() },
    executeNode: async node => {
      Object.assign(state.nodes[node.id], { status: 'running', runId: record.runId, callId: node.id + ':original' }); await persist()
      try {
        let result: ToolResult
        if (node.kind === 'worker') {
          for (const source of [...new Set((node.needs ?? []).flatMap(id => workflowDependencySources(outputs.get(id))))]) {
            const reference = resolveJobArtifactSource(source)!, read = await jobs.readArtifact(record.runId, reference.job, reference.name)
            consumed.push({ unit: node.label!, source, text: new TextDecoder().decode(read.bytes) })
          }
          const delegated = resolveWorkflowInput(node.delegation, id => outputs.get(id)) as { target: DelegationTarget; role: string }
          const paths = [...new Set([delegated.target.path, ...(delegated.target.paths ?? [])])]
          events.push(`producer:${paths[0]}:start`)
          if (options.waitSlow && delegated.role === 'producer') {
            if (++started === 2) both.release()
            await both.promise
            if (paths[0] === 'slow.html') await slow.promise
          }
          produced.push(paths)
          for (const scope of paths) pages.set(scope, delegated.role === 'producer' && scope === options.bad ? 'WRONG' : 'CORRECT')
          result = production(paths, ++revision); events.push(`producer:${paths[0]}:finish`)
        } else if (node.kind === 'tool') {
          const input = resolveWorkflowInput(node.call.input, id => outputs.get(id)) as any
          if (node.call.name === 'workflow.candidate') result = await captureCreationCandidate(input as CreationCandidateInput, { prepareTarget, seal, signal: controller.signal })
          else if (node.call.name === 'workflow.interaction-review') {
            const intent = { goal: creationReviewGoal(input.candidate, input.review),
              sources: creationReviewSources(input.candidate, input.review) }
            const sources: PreparedTaskSource[] = []
            for (const source of intent.sources) {
              const ref = resolveJobArtifactSource(source)!
              const read = await jobs.readArtifact(record.runId, ref.job, ref.name)
              sources.push({ source, name: ref.name, mimeType: ref.name.endsWith('.html') ? 'text/html' : 'application/json',
                version: read.artifact.digest, bytes: new Uint8Array(read.bytes) })
            }
            const jobId = `delegate-checker-${++serial}`
            await jobs.startReadonly({ runId: record.runId, jobId, taskId: jobId, intent, sources })
            const snapshot = await jobs.wait(record.runId, jobId, 5000)
            result = { kind: 'read', data: { status: snapshot.status, terminal: snapshot.terminal, snapshot } }
          } else if (node.call.name === 'workflow.review-gate') result = input.mode === 'review'
            ? evaluateCreationReview({ ...input, ...(input.replyNode ? { reply: outputs.get(input.replyNode) } : {}) } as CreationReviewGateInput)
            : await validateCreationDelivery(input as CreationDeliveryGateInput, { status: id => state.nodes[id]?.status,
              output: id => outputs.get(id), currentScopes: input => currentCreationScopes(input, prepareTarget), signal: controller.signal })
          else if (node.call.name === 'file.save') {
            expect(input.expected).toEqual({ documentId: 'doc', epoch: 'epoch', revision })
            await writeFile(path.join(directory, 'draft.json'), JSON.stringify(Object.fromEntries(pages)))
            saved = true; events.push('save'); result = { kind: 'read', data: { status: 'saved', savedRevision: revision, dirty: false } }
          } else result = { kind: 'read', data: { experienceFlow: { mode: 'open' } } }
        } else throw new Error('No parent model phase')
        outputs.set(node.id, result)
        record.tools.push({ callId: node.id + ':original', providerCallId: node.id + ':original', requestId: 'host', state: 'returned',
          call: node.kind === 'tool' ? node.call : { name: 'delegate.agent', input: node.delegation }, result })
        Object.assign(state.nodes[node.id], { status: 'succeeded' })
      } catch (error) { Object.assign(state.nodes[node.id], { status: 'failed', error: error instanceof Error ? error.message : String(error) }) }
      await persist()
    } })
  await mkdir(directory, { recursive: true }); await persist()
  return { run, directory, record, state, outputs, requests, events, produced, sealedJobs, pages, jobs, prepareTarget, seal, consumed,
    get saved() { return saved }, stop: () => { both.release(); slow.release(); controller.abort() } }
}

it('hands a grouped ordinary draft through real LangGraph, immutable Job snapshots and save without any checker request', async () => {
  const h = await fixture([{ name: '双页实验', paths: ['a.html', 'b.html'], task: '制作两页。' },
    { name: '总结', paths: ['c.html'], task: '制作总结。' }])
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  expect(h.requests).toHaveLength(0); expect(h.sealedJobs).toHaveLength(2); expect(h.produced).toHaveLength(2)
  expect(h.saved).toBe(true)
  expect(JSON.parse(await readFile(path.join(h.directory, 'draft.json'), 'utf8'))).toEqual({ 'a.html': 'CORRECT', 'b.html': 'CORRECT', 'c.html': 'CORRECT' })
  const gate = data(h.outputs.get('delivery:gate'))
  expect(gate.quality).toBe('mechanical-only')
  expect(gate.currentDocument).toEqual({ documentId: 'doc', epoch: 'epoch', revision: 2 })
  const delivery = h.record.workflow!.definition.nodes.find(node => node.id === 'delivery:gate')!
  await expect(validateCreationDelivery((delivery as Extract<typeof delivery, { kind: 'tool' }>).call.input as CreationDeliveryGateInput,
    { status: id => h.state.nodes[id]?.status, output: id => h.outputs.get(id), currentScopes: async input =>
      (await currentCreationScopes(input, h.prepareTarget)).map((scope, index) => ({ ...scope, revision: scope.revision + index })) }))
    .rejects.toMatchObject({ code: 'creation-candidate-stale' })
  const cold = await new ExecutionRunStore(path.join(h.directory, 'runs')).read(h.record.runId)
  expect(cold?.tools.filter(tool => tool.call.name === 'workflow.candidate')).toHaveLength(2)
  for (const jobId of h.sealedJobs) expect((await new DelegationJobService({ directory: path.join(h.directory, 'jobs'), copyRootBase: path.join(h.directory, 'copies') })
    .status(h.record.runId, jobId)).status).toBe('ready')
})

it('starts an independent bound checker while a slow sibling still produces and ignores unrelated global revisions', async () => {
  const h = await fixture([{ name: '快', paths: ['fast.html'], task: '制作快页。', review: { criteria: '内容正确。', maxRepairs: 0 } },
    { name: '慢', paths: ['slow.html'], task: '制作慢页。' }], { waitSlow: true })
  const timeout = setTimeout(h.stop, 10000)
  try { expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' }) } finally { clearTimeout(timeout) }
  expect(h.events.indexOf('checker:start')).toBeLessThan(h.events.indexOf('producer:slow.html:finish'))
  expect(h.requests).toHaveLength(1); expect(h.saved).toBe(true)
  const brief = JSON.parse(h.requests[0]!.messages[1]!.content as string)
  expect(brief.goal).toContain('制作快页。')
  expect(brief.goal).toContain('可独立使用。')
  expect(brief.goal).toContain('内容正确。')
}, 15000)

it('repairs only the blocked scope, rechecks only its new candidate, and preserves the original failure verdict', async () => {
  const h = await fixture([{ name: '组合', paths: ['a.html', 'b.html'], task: '制作两个页面。', review: { criteria: '计算正确。', maxRepairs: 2 } }], { bad: 'b.html' })
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  expect(h.produced).toEqual([['a.html', 'b.html'], ['b.html']]); expect(h.requests).toHaveLength(2)
  const verdicts = [...h.outputs].filter(([id]) => id.endsWith(':check')).map(([, value]) => data(value))
  expect(verdicts.map(value => value.next)).toEqual(['repair', 'accept'])
  expect(verdicts[0]!.verdict).toBe('blocking'); expect(verdicts[0]!.candidateId).not.toBe(verdicts[1]!.candidateId)
  expect(JSON.stringify(h.requests[1]!.messages)).not.toContain('"path":"a.html"')
  expect(h.saved).toBe(true)
})

it('stops a repair with no progress instead of moving an unlimited loop into checkers or saving a blocked candidate', async () => {
  const h = await fixture([{ name: '有限检查', paths: ['bad.html'], task: '制作页面。', review: { criteria: '计算正确。', maxRepairs: 3 } }],
    { permanentBlocker: true, bad: 'bad.html' })
  expect((await h.run()).status).toBe('paused')
  expect(h.requests).toHaveLength(2); expect(h.produced).toHaveLength(2); expect(h.saved).toBe(false)
  expect(h.state.nodes['delivery:gate']!.status).toBe('failed')
  expect(h.state.nodes['delivery:gate']!.error).toContain('没有取得进展')
})

it('does not issue a textual checker or claim visual completion when the frozen candidate has no actual image evidence', async () => {
  const h = await fixture([{ name: '需要画面', paths: ['visual.html'], task: '制作页面。', review: { criteria: '投屏可读。', checks: ['visual'] } }])
  expect((await h.run()).status).toBe('paused')
  expect(h.requests).toHaveLength(0); expect(h.saved).toBe(false)
  expect(h.state.nodes['delivery:gate']!.error).toContain('必要条件仍缺少证据')
})

it('rejects empty/uncommitted production, stale local bytes and mismatched reviewer identities without replaying effects', async () => {
  const h = await fixture([{ name: '候选', paths: ['a.html'], task: '制作页面。' }])
  await expect(captureCreationCandidate({ project: 'project', paths: ['a.html'], producer: 'producer',
    production: { kind: 'read', data: { status: 'ready', candidateComplete: true,
      documentDelivery: { status: 'no-change', commits: [] } } } }, { prepareTarget: h.prepareTarget, seal: h.seal }))
    .rejects.toMatchObject({ code: 'creation-production-incomplete' })
  await expect(captureCreationCandidate({ project: 'project', paths: ['a.html'], producer: 'producer', production: production(['a.html'], 1) },
    { prepareTarget: h.prepareTarget, seal: h.seal })).rejects.toMatchObject({ code: 'creation-candidate-empty' })
  h.pages.set('a.html', 'ACTUAL CONTENT')
  await expect(captureCreationCandidate({ project: 'project', paths: ['a.html'], producer: 'producer', production: production(['a.html'], 1) },
    { prepareTarget: async () => { const prepared = await h.prepareTarget({ path: 'a.html' })
      prepared.sources[0]!.bytes = Buffer.from('not the current page')
      return prepared }, seal: h.seal })).rejects.toMatchObject({ code: 'creation-production-scope' })
  expect(h.sealedJobs).toHaveLength(0)
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  const original = [...h.outputs.values()].map(value => data(value).candidate as CreationCandidate | undefined).find(Boolean)!
  const changedReply: ToolResult = { kind: 'read', data: { snapshot: { status: 'ready', terminal: true, candidateComplete: true,
    summary: JSON.stringify({ candidateId: 'someone-else', verdict: 'pass', checked: ['content'], issues: [] }) } } }
  expect(evaluateCreationReview({ candidate: original, reply: changedReply, review: { criteria: '内容正确。' }, attempt: 0 }))
    .toMatchObject({ data: { next: 'stop', verdict: 'unverified' } })
  h.pages.set('a.html', 'NEW HUMAN CONTENT')
  const delivery = h.record.workflow!.definition.nodes.find(node => node.id === 'delivery:gate')!
  await expect(validateCreationDelivery((delivery as Extract<typeof delivery, { kind: 'tool' }>).call.input as CreationDeliveryGateInput,
    { status: id => h.state.nodes[id]?.status, output: id => h.outputs.get(id), currentScopes: input => currentCreationScopes(input, h.prepareTarget) }))
    .rejects.toMatchObject({ code: 'creation-candidate-stale' })
  expect(h.produced).toHaveLength(1)
})

it('accepts a new opaque continuation project handle only when its canonical scope identity and bytes still match', async () => {
  const h = await fixture([{ name: '接续候选', paths: ['a.html'], task: '制作页面。' }])
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  const node = h.record.workflow!.definition.nodes.find(node => node.id === 'delivery:gate')!
  const input = { ...(node as Extract<typeof node, { kind: 'tool' }>).call.input as CreationDeliveryGateInput,
    project: 'new-run-authorized-project-handle' }
  const port = { status: (id: string) => h.state.nodes[id]?.status, output: (id: string) => h.outputs.get(id),
    currentScopes: (input: { project: string; paths: string[] }) => currentCreationScopes(input, h.prepareTarget) }
  expect(await validateCreationDelivery(input, port)).toMatchObject({ kind: 'read', data: { status: 'ready-to-save' } })
  const candidate = data([...h.outputs.values()].find(value => data(value).candidate)!).candidate as CreationCandidate
  expect(evaluateCreationReview({ project: input.project, candidate, attempt: 0, review: { criteria: '内容正确。' },
    reply: { kind: 'read', data: { status: 'ready', candidateComplete: true,
      summary: JSON.stringify({ candidateId: candidate.id, verdict: 'blocking', checked: ['content'],
        issues: [{ severity: 'blocking', scope: 'a.html', description: '一处核心结果错误。' }] }) } } }))
    .toMatchObject({ kind: 'read', data: { next: 'repair', repairTarget: { project: input.project } } })
  expect(candidate.project).toBe('project')
  await expect(validateCreationDelivery(input, { ...port, currentScopes: async input =>
    (await port.currentScopes(input)).map(scope => ({ ...scope, documentId: 'different-document' })) }))
    .rejects.toMatchObject({ code: 'creation-candidate-stale' })
})

it('recovers the exact original candidate from a cold sealed Job without resealing, recapturing or issuing model requests', async () => {
  const h = await fixture([{ name: '可恢复组合', paths: ['a.html', 'b.html'], task: '制作两个完整页面。' }])
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  const original = [...h.outputs.values()].find(value => data(value).candidate)!
  expect(workflowDependencySources(original)).toEqual((data(original).candidate as CreationCandidate).files.map(file => file.source))
  const cold = new DelegationJobService({ directory: path.join(h.directory, 'jobs'), copyRootBase: path.join(h.directory, 'copies') })
  const jobId = h.sealedJobs[0]!, snapshot = await cold.status(h.record.runId, jobId)
  const manifest = await cold.readArtifact(h.record.runId, jobId, '__creation_candidate.json')
  const files = snapshot.artifacts.map(file => ({ ...file, source: delegationArtifactSource(jobId, file.name) }))
  expect(recoverCreationCandidate(new Uint8Array(manifest.bytes), files)).toEqual(original)
  h.pages.set('a.html', 'NEW HUMAN CONTENT AFTER CRASH')
  expect(recoverCreationCandidate(new Uint8Array(manifest.bytes), files)).toEqual(original)
  expect(h.sealedJobs).toHaveLength(1); expect(h.requests).toHaveLength(0); expect(h.produced).toHaveLength(1)
  expect(() => recoverCreationCandidate(new Uint8Array(manifest.bytes), files.slice(1)))
    .toThrow('完整且唯一')
  expect(() => recoverCreationCandidate(new Uint8Array(manifest.bytes), files.map((file, index) => index ? file : { ...file, digest: '0'.repeat(64) })))
    .toThrow('摘要不一致')
  expect(() => recoverCreationCandidate(new Uint8Array(manifest.bytes), files.map((file, index) => index ? file : { ...file, byteLength: file.byteLength + 1 })))
    .toThrow('摘要不一致')
  expect(() => recoverCreationCandidate(new Uint8Array(manifest.bytes), files.map((file, index) => index ? file :
    { ...file, source: delegationArtifactSource('delegate-different-job', file.name) })))
    .toThrow('不同Job')
  expect(() => recoverCreationCandidate(new Uint8Array(manifest.bytes).slice(0, -1), files)).toThrow('完整JSON')
})

it('keeps builtin runtime and assets in the sealed closure while the independent checker sees author content and its actual goal', async () => {
  const h = await fixture([{ name: '精确检查材料', paths: ['a.html'], task: '验证自定义算法的内容。',
    review: { criteria: '结果符合题意。', checks: ['content'], maxRepairs: 0 } }], { dependencyRoles: true })
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  expect(h.requests).toHaveLength(1)
  const requestText = JSON.stringify(h.requests[0]!.messages)
  expect(requestText).toContain('USER_CUSTOM_IMPLEMENTATION')
  expect(requestText).not.toContain('STANDARD_RUNTIME_IMPLEMENTATION')
  expect(requestText).not.toContain('data:image/png')
  expect(requestText).not.toContain('__creation_candidate.json')
  const candidate = data([...h.outputs.values()].find(value => data(value).candidate)!).candidate as CreationCandidate
  expect(candidate.files.some(file => file.modelRole === 'standard-runtime')).toBe(true)
  const source = candidate.files.find(file => file.modelRole === 'standard-runtime')!, ref = resolveJobArtifactSource(source.source)!
  const original = await h.jobs.readArtifact(h.record.runId, ref.job, ref.name)
  expect(new TextDecoder().decode(original.bytes)).toBe('STANDARD_RUNTIME_IMPLEMENTATION'.repeat(1000))
  const manifest = await h.jobs.readArtifact(h.record.runId, ref.job, '__creation_candidate.json')
  const recovered = data(recoverCreationCandidate(new Uint8Array(manifest.bytes), candidate.files,
    { criteria: '结果符合题意。', checks: ['content'], maxRepairs: 0 }))
  expect(recovered.reviewRequest.sources).not.toContain(source.source)
  expect(recovered.reviewRequest.sources).toContain(candidate.files.find(file => file.name.endsWith('modules/user.ts'))!.source)
  expect(recovered.candidate.reviewContext).toEqual({ task: '验证自定义算法的内容。', design: { mode: 'open', summary: '可独立使用。' } })
  const goal = JSON.parse(recovered.reviewRequest.goal.split('\n')[1]!)
  expect(goal.criteria).toBe('结果符合题意。')
  expect(goal.context).toEqual(recovered.candidate.reviewContext)
})

it('does not clear a previously blocked scope using a different scope’s later passing check', async () => {
  const h = await fixture([{ name: '原组合', paths: ['a.html', 'b.html'], task: '两页内容。',
    review: { criteria: '结果正确。', maxRepairs: 1 } }], { bad: 'b.html' })
  expect(await h.run(), JSON.stringify(h.state.nodes)).toEqual({ status: 'completed' })
  const originalCandidate = [...h.outputs].find(([id]) => id.endsWith(':candidate'))![1]
  const originalGate = [...h.outputs].find(([id]) => id.endsWith(':check'))![1]
  h.pages.set('b.html', 'WRONG')
  const wrongRepair = await captureCreationCandidate({ project: 'project', paths: ['a.html'], producer: 'wrong-repair',
    production: production(['a.html'], 3) }, { prepareTarget: h.prepareTarget, seal: h.seal })
  const candidate = data(wrongRepair).candidate as CreationCandidate
  const wrongGate = evaluateCreationReview({ candidate, review: { criteria: '结果正确。' }, attempt: 0,
    reply: { kind: 'read', data: { status: 'ready', candidateComplete: true,
      summary: JSON.stringify({ candidateId: candidate.id, verdict: 'pass', checked: ['content'], issues: [] }) } } })
  const outputs = new Map([['original', originalCandidate], ['original-check', originalGate], ['other-scope', wrongRepair], ['other-check', wrongGate]])
  await expect(validateCreationDelivery({ project: 'project', units: [{ name: '原组合', attempts: [
    { candidate: 'original', check: 'original-check' }, { candidate: 'other-scope', check: 'other-check' },
  ] }] }, { status: () => 'succeeded', output: id => outputs.get(id), currentScopes: input => currentCreationScopes(input, h.prepareTarget) }))
    .rejects.toMatchObject({ code: 'creation-delivery-blocked' })
})

it.each([false, true])('checks downstream frozen input versions without rerunning independent units (upstream repaired=%s)', async repaired => {
  const h = await fixture([
    { name: '上游实验', paths: ['a.html'], task: '提供实验结果。', review: { criteria: '结果正确。', maxRepairs: 1 } },
    { name: '依赖结论', paths: ['b.html'], task: '依据上游结果制作结论。', after: ['上游实验'] },
    { name: '独立说明', paths: ['c.html'], task: '制作独立说明。' },
  ], repaired ? { bad: 'a.html' } : {})
  expect((await h.run()).status).toBe(repaired ? 'paused' : 'completed')
  expect(h.saved).toBe(!repaired)
  expect(h.produced.filter(paths => paths.includes('b.html'))).toHaveLength(1)
  expect(h.produced.filter(paths => paths.includes('c.html'))).toHaveLength(1)
  expect(h.consumed.some(value => value.unit === '依赖结论' && value.text.includes(repaired ? 'WRONG' : 'CORRECT'))).toBe(true)
  if (repaired) {
    expect(h.state.nodes['delivery:gate']!.error).toContain('依赖结论')
    expect(h.state.nodes['delivery:gate']!.error).toContain('上游实验')
    expect(h.state.nodes['delivery:gate']!.error).toContain('a.html')
    expect(h.requests).toHaveLength(2)
  }
})
