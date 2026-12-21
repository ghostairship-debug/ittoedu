// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionContextToolProfile } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { providerSessionAffinityHeaders } from '../../src/main/workbench/providers/providerSessionAffinity'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { setRootContainers } from '../helpers/glxWorkFixture'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ModelToolCall } from '../../src/shared/workbench/tools'

const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'task-disclosure-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const project = createBlankCourseProjectV10('按需目录')
  setRootContainers(project, [
    { id: 'page-a', kind: 'slide', title: '独立页面', designSize: { width: 1280, height: 720 }, childIds: [] },
    { id: 'page-b', kind: 'slide', title: '范围外页面', designSize: { width: 1280, height: 720 }, childIds: [] },
  ])
  const session = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'fixture.glx')
  const grant = { documentId: session.documentId, writable: [{ kind: 'course-surface' as const, surfaceId: 'page-a' }],
    selection: [{ kind: 'course-surface' as const, surfaceId: 'page-a' }] }
  return { directory, host, session, grant }
}

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

it('derives the page catalog from explicit page grants and preserves focused, general and whole-document profiles', () => {
  const page = { kind: 'course-surface' as const, surfaceId: 'a' }
  const documents = [{ documentId: 'bound', writable: [page], selection: [page] }]
  expect(executionContextToolProfile({ documents })).toBe('glx-page')
  expect(executionContextToolProfile({ documents: [{ documentId: 'bound', writable: [page] }] })).toBe('glx-page')
  expect(executionContextToolProfile({ documents, capabilityProfile: 'general' })).toBe('general')
  expect(executionContextToolProfile({ documents: [{ ...documents[0], writable: [{ kind: 'document' }] }] })).toBe('glx')
  expect(executionContextToolProfile({ documents: [{ ...documents[0], selection: [{ ...page, surfaceId: 'b' }] }] })).toBe('glx')
  const pages = [page, { ...page, surfaceId: 'b' }]
  expect(executionContextToolProfile({ documents: [{ documentId: 'bound', writable: pages, selection: pages }] })).toBe('glx-page')
  expect(executionContextToolProfile({ documents: [{ ...documents[0], writable: pages }] })).toBe('glx-page')
  expect(executionContextToolProfile({ documents: [documents[0], { documentId: 'second', writable: [page] }] })).toBe('glx')
  expect(executionContextToolProfile({ documents: [{ ...documents[0], selection: [{ kind: 'course-instance', surfaceId: 'a', instanceId: 'text' }] }] })).toBe('content-edit')
})

it('distinguishes the companion page of a selected instance from an explicit second state', () => {
  const page = { kind: 'course-surface' as const, surfaceId: 'a' }
  const instance = { kind: 'course-instance' as const, surfaceId: 'a', instanceId: 'item', stateId: 'detail' }
  const profile = (parent: typeof page & { stateId?: string | null }) => executionContextToolProfile({
    documents: [{ documentId: 'bound', writable: [{ kind: 'document' }, parent, instance], selection: [parent, instance] }],
  })
  expect(profile(page)).toBe('content-edit')
  expect(profile({ ...page, stateId: 'detail' })).toBe('content-edit')
  expect(profile({ ...page, stateId: null })).toBe('glx')
  expect(profile({ ...page, stateId: 'question' })).toBe('glx')
  expect(profile({ ...page, surfaceId: 'b' })).toBe('glx')
})

function completed(request: ModelRequest, reply: string | ModelToolCall): ModelEvent {
  const content = typeof reply === 'string' ? reply : ''
  const calls = typeof reply === 'string' ? [] : [{ id: request.requestId + '-call', name: reply.name, argumentsText: JSON.stringify(reply.input) }]
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
    nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
    assistant: { role: 'assistant', content, nativeResponses: {
      protocol: 'chatgpt-responses', responseId: request.requestId, output: calls.length
        ? calls.map(item => ({ type: 'function_call', call_id: item.id, name: modelToolWireName(item.name), arguments: item.argumentsText }))
        : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: content }] }],
    }, ...(calls.length ? { tool_calls: calls.map(item => ({
      id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText } })) } : {}) } }
}

function pageTarget(request: ModelRequest): string {
  const reference = request.messages.find(message => typeof message.content === 'string' && message.content.startsWith('本次固定文档与权限'))
  const text = String(reference?.content)
  return JSON.parse(text.slice(text.indexOf('：') + 1))[0].writable[0].target
}

it.each(['fixture', 'gpt-6.3-astra'])('keeps the connected ordinary definitions through a GLX read for %s', async model => {
  const { directory, host, grant, session } = await fixture(), requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    yield completed(request, requests.length === 1 ? { name: 'file.read', input: { target: pageTarget(request) } } : '已读取所选页面。')
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const started = await engine.start({ conversationId: 'page-read', taskId: 'page-read', instruction: '读取当前所选页面。',
    selection: { ...selection, model }, documents: [grant], permission: 'workspace', workspaceRoot: directory })
  const run = await engine.wait(started.runId)
  await engine.shutdown()
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read' } }])
  expect(requests).toHaveLength(2)
  const definitions = [...host.tools.ordinaryTools(), ordinaryTools.find(tool => tool.name === 'ask_user')!]
  expect(definitions.length).toBeLessThanOrEqual(12)
  const expected = definitions.map(({ name, description, inputSchema }) => ({
    type: 'function', name: modelToolWireName(name), description, parameters: inputSchema, strict: false,
  }))
  const wires = requests.map(request => JSON.parse(serializeChatGPTResponsesRequest(request)))
  for (const [i, wire] of wires.entries()) {
    expect(requests[i].tools).toEqual(definitions)
    expect(wire.tools).toEqual(expected)
    expect(Buffer.byteLength(JSON.stringify(wire.tools), 'utf8')).toBeLessThanOrEqual(15_000)
  }
  expect(new Set(requests.map(request => providerSessionAffinityHeaders(request)['session-id'])).size).toBe(1)
  expect(wires.every(wire => !('prompt_cache_key' in wire) && !('previous_response_id' in wire))).toBe(true)
  expect(await host.internalAPI.read(session.documentId)).toMatchObject({ revision: 0, undoDepth: 0 })
})

it('starts sibling professional workers with independent grants and inserts only on the requested page', async () => {
  const { directory, host, session } = await fixture(), requests: ModelRequest[] = []
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), sending = new Promise<void>(resolve => { entered = resolve })
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length; requests.push(structuredClone(request))
    if (index === 0) { entered(); await gate }
    if (index === 2) yield completed(request, { name: 'tools.load', input: { names: ['object.insert'] } })
    else if (index === 3) yield completed(request, { name: 'object.insert',
      input: { target: pageTarget(request), kind: 'text', text: '真正进入正式草稿的标题' } })
    else yield completed(request, index === 4 ? '页面标题已提交。' : '本次范围已说明。')
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const runner = new NativeTaskRunner({ engine: () => engine })
  const parent = await engine.start({ conversationId: 'prefix-parent', taskId: 'prefix-parent', instruction: '协调两个页面范围。',
    selection, documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }], permission: 'workspace',
    workspaceRoot: directory, capabilityProfile: 'glx', context: [{ role: 'assistant', content: 'PRIVATE_PARENT_CONTEXT' }] })
  await sending
  try {
    const snapshot = await host.internalAPI.read(session.documentId)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Missing formal project')
    const files = componentProjectFiles(snapshot.model.project, snapshot.model.resources)
    for (const surfaceId of ['page-a', 'page-b']) {
      const page = files.find(file => file.kind === 'structure' && file.target?.kind === 'container'
        && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)!.path
      expect(await host.tools.executeOrdinary(parent.runId, `read-${surfaceId}`,
        { name: 'file.read', input: { source: 'project', path: page } })).toMatchObject({ kind: 'read' })
      const documentGrant = await host.tools.prepareNativeDocument(parent.runId, { path: page })
      const copyRoot = path.join(directory, surfaceId); await mkdir(copyRoot)
      const result = await runner.run({ runId: parent.runId, jobId: surfaceId, taskId: surfaceId, permission: 'workspace', copyRoot,
        sources: [], documentGrant, intent: { goal: surfaceId === 'page-a' ? '只判断本页 page-a' : '仅在 page-b 加入标题',
          delivery: 'document', target: { path: page }, capabilityProfile: 'glx' } })
      expect(result).toMatchObject({ status: 'verified', documentDelivery: { status: surfaceId === 'page-a' ? 'no-change' : 'committed' } })
      expect((await engine.read(result.childRunId!))!.input.documents).toEqual([{ documentId: session.documentId,
        epoch: documentGrant.epoch, revision: documentGrant.revision,
        writable: [{ kind: 'course-surface', surfaceId }], selection: [{ kind: 'course-surface', surfaceId }] }])
    }
  } finally { release(); await engine.wait(parent.runId); await engine.shutdown() }
  const after = await host.internalAPI.read(session.documentId)
  expect(after).toMatchObject({ revision: 1, undoDepth: 1 })
  if (after.model.kind !== 'course-v10') throw new Error('Missing course')
  expect(after.model.project.instances['page-a'].childIds).toEqual([])
  expect(after.model.project.instances['page-b'].childIds).toHaveLength(1)
  expect(requests).toHaveLength(5)
  expect(requests[3].tools?.find(tool => tool.name === 'object.insert')?.inputSchema).toEqual((await host.tools.describe(['object.insert']))[0].schema)
  const children = requests.slice(1, 3), wires = children.map(request => JSON.parse(serializeChatGPTResponsesRequest(request)))
  expect(wires[0].tools).toEqual(wires[1].tools)
  const targets = children.map(pageTarget)
  expect(targets[0]).not.toBe(targets[1])
  for (const [index, child] of children.entries()) {
    const body = JSON.stringify(child.messages)
    expect(body).not.toContain('PRIVATE_PARENT_CONTEXT')
    expect(body).not.toContain(index === 0 ? '仅在 page-b 加入标题' : '只判断本页 page-a')
  }
  const instructions = wires.map(wire => String(wire.instructions)), bytes = instructions.map(value => Buffer.from(value))
  let commonPrefixBytes = 0
  while (commonPrefixBytes < Math.min(bytes[0].length, bytes[1].length) && bytes[0][commonPrefixBytes] === bytes[1][commonPrefixBytes]) commonPrefixBytes++
  const shared = String(children[0].messages[0].content)
  expect(shared.length).toBeGreaterThan(0)
  expect(children[1].messages[0].content).toBe(shared)
  for (const [index, text] of instructions.entries()) {
    expect(text.startsWith(shared)).toBe(true)
    expect(text.indexOf('本次固定文档与权限')).toBeGreaterThanOrEqual(shared.length)
    expect(text).toContain(targets[index])
    expect(text).not.toContain(targets[1 - index])
  }
  expect(commonPrefixBytes).toBeGreaterThan(Buffer.byteLength(shared))
}, 30_000)

it('keeps a hidden canonical call usable under the same page grant and rejects an outside-page mutation', async () => {
  const { directory, host, grant, session } = await fixture()
  await host.tools.beginRun({ runId: 'hidden', actor: 'agent', documents: [grant], fileAccess: { permission: 'workspace', workspaceRoot: directory } })
  host.tools.setInitialToolProfile('hidden', 'glx-page', { capabilityProfile: 'glx' })
  expect((await host.tools.describeRun('hidden')).map(tool => tool.name)).not.toContain('object.insert')
  const target = await host.tools.issueTarget('hidden', session.documentId, grant.writable[0])
  const outside = await host.tools.issueTarget('hidden', session.documentId, { kind: 'course-surface', surfaceId: 'page-b' })
  expect(await host.tools.execute('hidden', 'inside', { name: 'object.insert', input: { target, kind: 'text', text: '合法直接调用' } }))
    .not.toMatchObject({ kind: 'error' })
  expect((await host.tools.describeRun('hidden')).map(tool => tool.name)).toContain('object.insert')
  expect(await host.tools.execute('hidden', 'outside', { name: 'object.insert', input: { target: outside, kind: 'text', text: '禁止写入' } }))
    .toMatchObject({ kind: 'error' })
  const after = await host.internalAPI.read(session.documentId)
  expect(after).toMatchObject({ revision: 1, undoDepth: 1 })
  if (after.model.kind !== 'course-v10') throw new Error('Missing course')
  expect(after.model.project.instances['page-b'].childIds).toEqual([])
})

async function pendingPageDisclosure(runId: string) {
  const { directory, host, session, grant } = await fixture()
  await host.tools.beginRun({ runId, actor: 'agent', documents: [grant], fileAccess: { permission: 'workspace', workspaceRoot: directory } })
  host.tools.setInitialToolProfile(runId, 'glx-page', { capabilityProfile: 'glx' })
  const describe = () => host.tools.describeRun(runId)
  const before = await describe()
  expect(before.map(tool => tool.name)).not.toContain('object.insert')
  const doc = host.registry.get(session.documentId)
  const drain = doc.drain.bind(doc)
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  // The candidate reads the live grant's document before publishing its new definitions.
  vi.spyOn(doc, 'drain').mockImplementationOnce(async () => { enter(); await gate; return drain() })
  const controller = new AbortController()
  const first = host.tools.loadToolFamilies(runId, [], ['object.insert'], controller.signal)
  await Promise.race([entered, first.then(() => { throw new Error('专业能力未核对授权文档') })])
  return { host, describe, before, controller, first, release }
}

it('does not publish a professional disclosure cancelled while reading its document', async () => {
  const { before, describe, first, controller, release } = await pendingPageDisclosure('cancelled')
  expect(await describe()).toEqual(before)
  controller.abort(new Error('取消读取'))
  release()
  await expect(first).rejects.toThrow('取消读取')
  expect(await describe()).toEqual(before)
})

it('merges concurrent professional disclosures without losing the first committed name', async () => {
  const { host, describe, first, release } = await pendingPageDisclosure('concurrent')
  try {
    await host.tools.loadToolFamilies('concurrent', [], ['object.update'])
    const interim = (await describe()).map(tool => tool.name)
    expect(interim).toContain('object.update')
    expect(interim).not.toContain('object.insert')
  } finally { release() }
  await first
  expect((await describe()).map(tool => tool.name)).toEqual(expect.arrayContaining(['object.insert', 'object.update']))
})
