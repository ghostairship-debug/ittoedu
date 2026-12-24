// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { estimateSerializedTokens } from '../../src/core/execution/modelContextBudget'
import { agentFileSchemas } from '../../src/core/tools/AgentFileTools'
import { describeInput } from '../../src/core/tools/ToolCatalog'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { NativeTaskRunner, type NativeTaskRequest } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { createNativeTaskRequirementsSource } from '../../src/main/workbench/delegation/nativeTaskRequirements'
import { executionContextToolProfile } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'
import { langGraphHostRecord } from '../fixtures/langGraphHostFixture20261110'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { glxObservationFixture } from '../helpers/glxObservationFixture'

const intent = { goal: '制作网页', outputs: ['page.html'] }
const initial = ['file.list', 'file.patch', 'file.read', 'file.write', 'tools.load', 'view.check', 'view.observe']
const names = (request: ModelRequest) => request.tools?.map(tool => tool.name).sort()
function base(request: ModelRequest) {
  const messages = request.messages.filter(message => message.role === 'system')
  const wire = serializeModelPayload({ ...request, messages })
  return { wire, bytes: Buffer.byteLength(wire), tokens: estimateSerializedTokens(wire) }
}

it('projects the verified HTML worker on the real first request and expands connected tools on demand', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cw-html-'))
  const host = new DocumentHostService(join(root, 'documents'))
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const parent = langGraphHostRecord(root, [{ id: 'page', kind: 'worker', task: intent.goal, delegation: { outputs: intent.outputs } }])
  const { runId } = parent
  const call = { callId: 'ordinary', requestId: 'prompt', providerCallId: 'ordinary', state: 'executing' as const,
    call: { name: 'delegate.agent', input: intent } }
  parent.requests.push({ requestId: call.requestId, state: 'completed' })
  parent.tools.push(call, { ...call, origin: 'host', callId: 'worker', requestId: 'workflow:1' })
  parent.workflow!.nodes.page = { status: 'running', runId, callId: 'worker' }
  parent.workflow!.reviewedInput = { runId, steeringCount: 0 }
  const unused = async (): Promise<never> => { throw new Error('Unexpected service invocation') }
  let native = true
  host.tools.configureHostServices({
    htmlActions: { execute: unused, readResource: unused }, office: { execute: unused },
    web: { search: unused, open: unused },
    jobs: { status: unused, wait: unused, logs: unused, cancel: unused },
    compute: { start: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    delegation: { availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => native,
      startNative: unused, startManaged: unused, startAcp: unused, prepareLocal: unused, message: unused,
      readArtifact: unused, cancel: unused, cancelRun: async () => {} },
  })
  const requests: ModelRequest[] = [], pending: ModelToolCall[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    const next = pending.shift()
    const toolCalls = next ? [{ id: request.requestId, name: next.name, argumentsText: JSON.stringify(next.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
      actualModel: request.selection.model, nativeResponse: {}, finishReason: next ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: next ? '' : '完成', ...(next && { tool_calls: toolCalls.map(tool => ({
        id: tool.id, type: 'function' as const, function: { name: tool.name, arguments: tool.argumentsText } })) }) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, runs,
    events: new ExecutionEventStore({ directory: join(root, 'events') }) })
  const runner = new NativeTaskRunner({ engine: () => engine })
  async function run(jobId: string, callId: string, ...actions: ModelToolCall[]) {
    const requirements = await runner.requirements(runId, { callId, intent })
    const copyRoot = join(root, jobId)
    await mkdir(copyRoot)
    pending.push(...actions)
    const result = await runner.run({ runId, jobId, taskId: jobId, copyRoot, permission: 'workspace',
      intent, requirements, sources: [requirements] })
    expect(result.status, result.reason).toBe('verified')
    const child = await runs.read(result.childRunId!)
    expect(child?.tools).toHaveLength(actions.length)
    for (const tool of child!.tools) expect(tool.result, JSON.stringify(tool.result)).toMatchObject({ kind: 'read' })
    expect(requests).toHaveLength(actions.length + 1)
    return requests.splice(0)
  }
  try {
    await runs.save(parent)
    const [general] = await run('direct', 'ordinary')
    const [worker, afterWrite, afterRead, compute, expanded] = await run('author', 'worker',
      { name: 'file.write', input: { mode: 'create', path: 'page.html', content: '<main>作品</main>' } },
      { name: 'file.read', input: { source: 'workspace', path: 'page.html', offset: 0, limit: 100 } },
      { name: 'tools.load', input: { names: ['compute.run'] } },
      { name: 'tools.load', input: { names: ['workflow', 'file.grep', 'office.inspect'], families: ['external'] } })
    const before = base(general), after = base(worker)
    console.log(`general ${before.bytes} B / ~${before.tokens} tokens, workflow-html ${after.bytes} B / ~${after.tokens} tokens`)
    expect(after.bytes).toBeLessThanOrEqual(before.bytes * 0.25)
    expect(after.tokens).toBeLessThanOrEqual(before.tokens * 0.25)
    expect(names(general)).toEqual(expect.arrayContaining(['compute.run', 'local.run', 'delegate.agent', 'task.note', 'task.setMode', 'workflow']))
    expect(before.wire).toContain('selection.target')
    expect(after.wire).not.toMatch(/selection\.target|text\.format|delegate\.agent|task\.note|office\.inspect/)
    expect(names(worker)).toEqual(initial)
    expect(names(afterWrite)).toEqual(initial)
    expect(names(afterRead)).toEqual(initial)
    expect(JSON.stringify(afterRead.messages.at(-1)?.content)).toContain('作品')
    expect(await readFile(join(root, 'author', 'page.html'), 'utf8')).toBe('<main>作品</main>')
    expect(names(expanded)).toEqual(expect.arrayContaining([...initial, 'compute.run', 'workflow', 'file.grep', 'web.search', 'office.inspect']))
    expect(names(expanded)).not.toContain('delegate.agent')

    const read = (wire: string) => JSON.parse(wire).tools.find((t: { function: { name: string } }) =>
      t.function.name === modelToolWireName('file.read')).function
    const fullRead = read(before.wire)
    expect(fullRead.description).toMatch(/full、refresh.*source=project/)
    expect(fullRead.parameters.properties.source.enum).toEqual(expect.arrayContaining(['jobs', 'artifact', 'project']))
    expect(read(after.wire).parameters).toEqual(describeInput(agentFileSchemas['file.read']))
    for (const key of ['full', 'refresh']) {
      expect(fullRead.parameters.properties).toHaveProperty(key)
      expect(read(after.wire).parameters.properties).not.toHaveProperty(key)
      await expect(host.agentFiles.execute({ runId, workspaceRoot: join(root, 'author'), permission: 'workspace' },
        'file.read', { path: 'page.html', [key]: true }, key)).rejects.toMatchObject({
        issues: [{ code: 'unrecognized_keys', keys: [key] }],
      })
    }
    const [, directory, external] = await run('external', 'worker',
      { name: 'tools.load', input: {} },
      { name: 'tools.load', input: { families: ['external'] } })
    expect(read(base(directory).wire)).toEqual(read(after.wire))
    const [, explicit] = await run('read', 'worker', { name: 'tools.load', input: { names: ['file.read'] } })
    native = false
    const [restricted, loaded] = await run('message', 'worker', { name: 'tools.load', input: { names: ['delegate.agent'] } })
    expect(names(restricted)).toEqual(initial)
    expect(loaded.tools?.find(tool => tool.name === 'delegate.agent')?.inputSchema.required).toEqual(['job', 'text'])
    for (const request of [compute, expanded, external, explicit, loaded]) {
      expect(read(base(request).wire)).toEqual(fullRead)
    }
    expect(await runs.read(runId)).toEqual(parent)
  } finally {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('keeps the existing focus for non-HTML, single-pass, Office, formal page, review, resume and legacy inputs', async () => {
  const parent = langGraphHostRecord(tmpdir(), [{ id: 'a', kind: 'worker', task: intent.goal }])
  const runner = new NativeTaskRunner({ engine: () => undefined })
  const request: NativeTaskRequest = { runId: parent.runId, jobId: 'job', taskId: 'task', permission: 'workspace',
    intent, copyRoot: tmpdir(), sources: [] }
  function source(capabilityProfile = 'general', current = {}) {
    return createNativeTaskRequirementsSource(parent, { current: { id: 'a', task: intent.goal, ...current },
      context: { mode: 'isolated', capabilityProfile } })
  }
  async function profile(change: Partial<NativeTaskRequest>) {
    const { input } = await runner['input'](parent, { ...request, requirements: source(), ...change },
      change.resumeRunId ? parent : undefined)
    expect(input.initialToolProfile).toBeUndefined()
    return executionContextToolProfile(input)
  }
  expect(executionContextToolProfile(parent.input)).toBe('general')
  expect(await profile({ requirements: undefined })).toBe('general')
  expect(await profile({ intent: { goal: intent.goal, outputs: ['notes.md'] } })).toBe('general')
  expect(await profile({ intent: { goal: intent.goal, outputs: ['page.html', 'notes.md'] } })).toBe('general')
  expect(await profile({ requirements: source('office') })).toBe('office')
  expect(await profile({ resumeRunId: 'previous' })).toBe('general')
  const text = { goal: intent.goal, delivery: 'text' as const }
  expect(await profile({ intent: text, requirements: source('general', { textProduct: 'page.html' }) })).toBe('general')
  expect(await profile({ intent: text, requirements: source('general', { singlePass: true, textProduct: 'page.html' }) })).toBe('general')
  const { snapshot } = glxObservationFixture('候选')
  expect(await profile({ intent: text, permission: 'read-only', requirements: source('general', { textProduct: 'page.html' }),
    frozenReview: { candidateId: 'review', sourceJob: 'original', scopes: [{ path: 'page.html', version: 'v1', locationId: 'start', snapshot }] } })).toBe('general')
  expect(await profile({ intent: { goal: intent.goal, delivery: 'document', target: { path: 'start.html' } }, requirements: source('glx'),
    documentGrant: { documentId: 'document', revision: 0, epoch: 'epoch', parentLease: 'lease',
      target: { kind: 'course-surface', surfaceId: 'start' } } })).toBe('glx-page')
})
