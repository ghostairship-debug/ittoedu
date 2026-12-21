// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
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
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { setRootContainers } from '../helpers/glxWorkFixture'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ExecutionStart } from '../../src/shared/workbench/execution'

const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'task-disclosure-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const skills = new BundledSkillService(bundledSkills)
  host.tools.configureHostServices({ skills })
  const project = createBlankCourseProjectV10('按需目录')
  setRootContainers(project, [
    { id: 'page-a', kind: 'slide', title: '独立页面', designSize: { width: 1280, height: 720 }, childIds: [] },
    { id: 'page-b', kind: 'slide', title: '范围外页面', designSize: { width: 1280, height: 720 }, childIds: [] },
  ])
  const session = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'fixture.glx')
  const grant = { documentId: session.documentId, writable: [{ kind: 'course-surface' as const, surfaceId: 'page-a' }],
    selection: [{ kind: 'course-surface' as const, surfaceId: 'page-a' }] }
  return { directory, host, skills, session, grant }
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

it.each(['fixture', 'gpt-6.3-astra'])('sends compact Engine/OAuth payloads and appends the canonical loaded tool for %s', async model => {
  const { directory, host, grant, session } = await fixture(), requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length; requests.push(structuredClone(request))
    const references = JSON.parse(String(request.messages[1].content).split('：')[1])
    const target = references[0].writable[0].target
    const call = index === 0 ? { name: 'skills.read', input: { skill: 'orchestrate-courseware', path: 'references/production.md' } }
      : index === 1 || index === 3 ? { name: 'tools.load', input: { names: ['object.insert'] } }
      : index === 2 ? { name: 'object.insert', input: { target, kind: 'text', text: '真正进入正式草稿的标题' } } : undefined
    const calls = call ? [{ id: `disclosure-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `fixture-${index}`,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: call ? '' : '页面标题已提交。', nativeResponses: {
        protocol: 'chatgpt-responses', responseId: `fixture-${index}`, output: calls.length
          ? calls.map(item => ({ type: 'function_call', call_id: item.id, name: modelToolWireName(item.name), arguments: item.argumentsText }))
          : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '页面标题已提交。' }] }],
      }, ...(call ? { tool_calls: calls.map(item => ({
        id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles, diagnoseRequestPrefix: true,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const input: ExecutionStart = { conversationId: 'page-worker', taskId: 'page-worker', instruction: '在已授权页面加入标题。',
    selection: { ...selection, model }, documents: [grant], permission: 'workspace', workspaceRoot: directory, capabilityProfile: 'glx',
    skills: ['orchestrate-courseware#references/production.md'] }
  const started = await engine.start(input), run = await engine.wait(started.runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(requests).toHaveLength(5)
  const initial = requests[0].tools!, expanded = requests[2].tools!
  expect(requests[1].tools).toEqual(initial)
  expect(initial.map(tool => tool.name)).toEqual(expect.arrayContaining(['project.list', 'project.read', 'project.apply', 'tools.load', 'skills.read', 'file.read', 'programmatic.execute', 'workflow']))
  for (const name of ['object.insert', 'object.update', 'object.layout', 'object.structure', 'media.insert', 'media.apply', 'document.export', 'course.createFromHtml', 'office.inspect'])
    expect(initial.map(tool => tool.name), name).not.toContain(name)
  expect(JSON.stringify(requests[0].messages)).toContain('object.insert')
  expect(JSON.stringify(requests[0].messages)).not.toContain('office.inspect')
  expect(JSON.stringify(initial)).not.toContain('office-content')
  expect(expanded.slice(0, initial.length)).toEqual(initial)
  expect(expanded.slice(initial.length).map(tool => tool.name)).toEqual(['object.insert'])
  expect(expanded.at(-1)!.inputSchema).toEqual((await host.tools.describe(['object.insert']))[0].schema)
  expect(requests[3].tools).toEqual(expanded)
  expect(requests[4].tools).toEqual(expanded)
  const wires = requests.map(request => JSON.parse(serializeChatGPTResponsesRequest(request)))
  if (model === 'gpt-6.3-astra') {
    expect(wires[0]).not.toHaveProperty('instructions')
    expect(wires[0].input[0]).toMatchObject({ role: 'developer', content: [{ type: 'input_text', text: requests[0].messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n') }] })
    expect(wires[2].input.at(-1)).toMatchObject({ type: 'additional_tools', role: 'developer',
      tools: [{ name: modelToolWireName('object.insert'), parameters: expanded.at(-1)!.inputSchema }] })
    for (const [i, wire] of wires.slice(1).entries()) {
      expect(wire.tools).toEqual(wires[0].tools)
      expect(wire.input.slice(0, wires[i].input.length)).toEqual(wires[i].input)
    }
  } else {
    expect(wires[0].instructions.split(String(requests[0].messages[0].content)).length - 1).toBe(1)
    expect(wires[2].tools.at(-1).name).toBe(modelToolWireName('object.insert'))
  }
  expect(wires[1].tools).toEqual(wires[0].tools)
  expect(wires[2].tools.slice(0, wires[0].tools.length)).toEqual(wires[0].tools)
  expect(wires.map(wire => wire.instructions)).toEqual(Array(5).fill(wires[0].instructions))
  expect(new Set(requests.map(request => providerSessionAffinityHeaders(request)['session-id'])).size).toBe(1)
  expect(wires.every(wire => !('prompt_cache_key' in wire) && !('previous_response_id' in wire))).toBe(true)
  const after = await host.internalAPI.read(session.documentId)
  expect(after).toMatchObject({ revision: 1, undoDepth: 1, model: { kind: 'course-v10' } })
  if (after.model.kind !== 'course-v10') throw new Error('Missing course')
  expect(after.model.project.instances['page-a'].childIds).toHaveLength(1)
  expect(after.model.project.instances['page-b'].childIds).toEqual([])
  expect(run.input.documents).toEqual([grant])
  console.info('PAGE_DISCLOSURE_WIRE', JSON.stringify({ initialCount: initial.length, expandedCount: expanded.length,
    initialToolBytes: Buffer.byteLength(JSON.stringify(wires[0].tools)), afterSkillToolBytes: Buffer.byteLength(JSON.stringify(wires[1].tools)),
    expandedToolBytes: Buffer.byteLength(JSON.stringify(wires[2].tools)),
    existingToolPrefixUnchanged: true, instructionsUnchanged: true, oauthAffinityStable: true, liveProviderCalls: 0 }))
})

it('keeps sibling page tool definitions equal while independent grants follow the shared host instruction prefix', async () => {
  const { directory, host, session } = await fixture(), requests: ModelRequest[] = []
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), sending = new Promise<void>(resolve => { entered = resolve })
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length; requests.push(structuredClone(request))
    if (index === 0) { entered(); await gate }
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `prefix-${index}`,
      nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '本次范围已说明。',
        nativeResponses: { protocol: 'chatgpt-responses', responseId: `prefix-${index}`, output: [
          { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '本次范围已说明。' }] }] } } }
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
      expect(await host.tools.execute(parent.runId, `read-${surfaceId}`, { name: 'project.read', input: { path: page } })).toMatchObject({ kind: 'read' })
      const documentGrant = await host.tools.prepareNativeDocument(parent.runId, { path: page })
      const copyRoot = path.join(directory, surfaceId); await mkdir(copyRoot)
      const result = await runner.run({ runId: parent.runId, jobId: surfaceId, taskId: surfaceId, permission: 'workspace', copyRoot,
        sources: [], documentGrant, intent: { goal: `只判断本页 ${surfaceId}`, delivery: 'document', target: { path: page },
          capabilityProfile: 'glx', skills: ['orchestrate-courseware#references/production.md'] } })
      expect(result).toMatchObject({ status: 'verified' })
      expect((await engine.read(result.childRunId!))!.input.documents).toEqual([{ documentId: session.documentId,
        epoch: documentGrant.epoch, revision: documentGrant.revision,
        writable: [{ kind: 'course-surface', surfaceId }], selection: [{ kind: 'course-surface', surfaceId }] }])
    }
  } finally { release(); await engine.wait(parent.runId); await engine.shutdown() }
  expect(requests).toHaveLength(3)
  const children = requests.slice(1), wires = children.map(request => JSON.parse(serializeChatGPTResponsesRequest(request)))
  expect(wires[0].tools).toEqual(wires[1].tools)
  const references = children.map(request => JSON.parse(String(request.messages.find(message => typeof message.content === 'string'
    && message.content.startsWith('本次固定文档与权限'))!.content).split('：')[1]))
  expect(references[0][0].writable[0].target).not.toBe(references[1][0].writable[0].target)
  for (const [index, child] of children.entries()) {
    const body = JSON.stringify(child.messages)
    expect(body).not.toContain('PRIVATE_PARENT_CONTEXT')
    expect(body).not.toContain(index === 0 ? '只判断本页 page-b' : '只判断本页 page-a')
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
    expect(text).toContain(references[index][0].writable[0].target)
    expect(text).not.toContain(references[1 - index][0].writable[0].target)
  }
  expect(commonPrefixBytes).toBeGreaterThan(Buffer.byteLength(shared))
  const phase = 'after'
  const evidence = { phase, commonPrefixBytes, instructionsBytes: bytes.map(value => value.length),
    toolBytes: wires.map(wire => Buffer.byteLength(JSON.stringify(wire.tools))), toolsEqual: true,
    independentGrantHandles: true, parentHistoryCopied: false, instructions, liveProviderCalls: 0 }
  await mkdir('output/context-disclosure-20261110', { recursive: true })
  await writeFile(`output/context-disclosure-20261110/prefix-consumption-${phase}.json`, JSON.stringify(evidence, null, 2))
  console.info('SIBLING_INSTRUCTION_PREFIX', JSON.stringify({ ...evidence, instructions: undefined }))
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

it('does not publish a pending named disclosure when its actual Skill catalog read is cancelled', async () => {
  const { directory, host, skills } = await fixture()
  await host.tools.beginRun({ runId: 'cancelled', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: directory } })
  host.tools.setInitialToolProfile('cancelled', 'general', { capabilityProfile: 'general' })
  const before = await host.tools.describeRun('cancelled')
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const catalog = skills.catalog.bind(skills)
  vi.spyOn(skills, 'catalog').mockImplementationOnce(async (runId, selection) => { enter(); await gate; return catalog(runId, selection) })
  const controller = new AbortController()
  const pending = host.tools.loadToolFamilies('cancelled', [], ['object.insert'], controller.signal)
  const rejected = expect(pending).rejects.toThrow()
  await entered
  expect(host.tools.runCapabilitySelection('cancelled').capabilityProfile).toBe('general')
  expect(await host.tools.describeRun('cancelled')).toEqual(before)
  controller.abort(); release(); await rejected
  expect(host.tools.runCapabilitySelection('cancelled').capabilityProfile).toBe('general')
  expect(await host.tools.describeRun('cancelled')).toEqual(before)
})

it('merges concurrent catalog preparation without losing the other committed named disclosure', async () => {
  const { directory, host, skills } = await fixture()
  await host.tools.beginRun({ runId: 'concurrent', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: directory } })
  host.tools.setInitialToolProfile('concurrent', 'general', { capabilityProfile: 'general' })
  await host.tools.describeRun('concurrent')
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { enter = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const catalog = skills.catalog.bind(skills)
  vi.spyOn(skills, 'catalog').mockImplementationOnce(async (runId, selection) => { enter(); await gate; return catalog(runId, selection) })
  const first = host.tools.loadToolFamilies('concurrent', [], ['object.insert'])
  await entered
  await host.tools.loadToolFamilies('concurrent', [], ['object.update'])
  release(); await first
  expect((await host.tools.describeRun('concurrent')).map(tool => tool.name)).toEqual(expect.arrayContaining(['object.insert', 'object.update']))
})
