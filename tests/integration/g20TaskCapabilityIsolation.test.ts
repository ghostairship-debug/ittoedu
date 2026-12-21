// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { agentFileSchemas } from '../../src/core/tools/AgentFileTools'
import { connectedOrdinaryTools, ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { describeTools } from '../../src/core/tools/ToolCatalog'
import { workbenchServiceSchemas } from '../../src/core/tools/WorkbenchServiceTools'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { executionContextCapabilityProfile, executionContextToolProfile } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { coursewarePlanningStage, taskCapabilitySelectionSchema } from '../../src/shared/workbench/taskCapabilities'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import type { ProgrammaticRuntimeInput } from '../../src/main/workbench/execution/ProgrammaticToolRuntime'
import type { ModelJsonObject, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function fixture() {
  const driver = new MarkdownDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { append: async () => {}, save: async () => { throw new Error('Discovery must not save files') } } })
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const calls: string[] = [], unused = async (): Promise<never> => { throw new Error('Unexpected side effect') }
  const services: HostToolServices = {
    skills: new BundledSkillService(bundledSkills),
    projectFiles: { openProject: unused },
    jobs: { status: unused, wait: unused, logs: unused, cancel: unused },
    compute: { start: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    delegation: { availability: () => ({ ready: true, reason: 'isolated catalog fixture' }),
      startManaged: unused, startNative: unused, prepareLocal: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {} },
    web: { search: async () => ({ sources: [] }), open: async () => ({ text: 'source' }) },
    office: { execute: async () => { calls.push('office'); return { kind: 'read', data: { status: 'inspected' } } } },
  }
  gateway.configureHostServices(services)
  const begin = async (runId: string, permission: 'workspace' | 'read-only' = 'workspace') => {
    await gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { permission, workspaceRoot: 'D:/capability-fixture' } })
    gateway.setInitialToolProfile(runId, 'general', { capabilityProfile: 'general' })
  }
  return { gateway, begin, calls, services }
}

it('keeps skill sources and read-only professional grants separate without changing ordinary definitions', async () => {
  const h = fixture()
  await h.begin('research')
  await h.begin('office', 'read-only')
  const before = structuredClone(await h.gateway.ordinaryTools())
  const grant = structuredClone(h.gateway.runFileAccess('office'))
  h.gateway.setInitialToolProfile('office', 'office', { capabilityProfile: 'office', skills: ['research-and-report'] })
  const list = { name: 'file.list', input: { source: 'skill' } }
  const research = await h.gateway.executeOrdinary('research', 'research-skills', list)
  expect(research).toMatchObject({ kind: 'read', data: { entries: expect.arrayContaining([
    expect.objectContaining({ sourceId: 'research-and-report' }), expect.objectContaining({ sourceId: 'data-and-report' }),
  ]) } })
  const office = await h.gateway.executeOrdinary('office', 'office-skills', list)
  expect(JSON.stringify(office)).toContain('office-content')
  expect(JSON.stringify(office)).not.toContain('orchestrate-courseware')
  expect(await h.gateway.ordinaryTools()).toEqual(before)
  expect(before.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.read', 'file.write', 'local.run', 'compute.run']))
  for (const tool of before) expect(ordinaryTools).toContainEqual(tool)
  expect(await h.gateway.execute('office', 'office-write', { name: 'office.edit', input: {} })).toMatchObject({ kind: 'error' })
  expect(await h.gateway.execute('office', 'native-write', { name: 'delegate.agent', input: { goal: 'forbidden', delivery: 'text' } }))
    .toMatchObject({ kind: 'error' })
  expect(h.gateway.runFileAccess('office')).toEqual(grant)
  expect(h.calls).toEqual([])
})

it('retains native creation and explicit delegate contracts without separate file.create registration', () => {
  expect(workbenchServiceSchemas['delegate.agent'].parse({ goal: 'page', delivery: 'document', target: { path: 'pages/1.json' },
    capabilityProfile: 'glx', skills: ['orchestrate-courseware'] })).toMatchObject({ delivery: 'document', capabilityProfile: 'glx' })
  expect(agentFileSchemas['file.write'].parse({ mode: 'create', name: 'same-parser.glx', kind: 'course-v10', content: '' }))
    .toMatchObject({ mode: 'create', kind: 'course-v10' })
  expect(taskCapabilitySelectionSchema.parse({ capabilityProfile: 'general', skills: [] })).toEqual({ capabilityProfile: 'general', skills: [] })
})

it('uses only explicit task targets and references, never unrelated tabs or task words, to choose initial disclosure', () => {
  const fileContext = { openFiles: [{ path: 'D:/unrelated.glx', format: 'glx', active: true },
    { path: 'D:/report.docx', format: 'docx', active: false }], references: [] }
  const input = { documents: [], fileContext }
  expect(executionContextCapabilityProfile(input)).toBe('general')
  expect(executionContextCapabilityProfile({ ...input, fileContext: { ...fileContext, references: [{ path: 'D:/report.docx', scope: 'file', pinned: true }] } })).toBe('office')
  const glx = { documents: [{ documentId: 'bound', writable: [{ kind: 'document' as const }] }] }
  expect(executionContextCapabilityProfile(glx, ['course-v10'])).toBe('glx')
  expect(executionContextToolProfile(glx, ['course-v10'])).toBe('glx')
  expect(executionContextCapabilityProfile({ ...glx, capabilityProfile: 'general' }, ['course-v10'])).toBe('general')
  expect(executionContextToolProfile({ ...glx, capabilityProfile: 'general' }, ['course-v10'])).toBe('general')
})

it('uses one exact planning reference to focus GLX sources without reclassifying unrelated or conflicting Skill choices', () => {
  const source = { documents: [{ documentId: 'bound', writable: [{ kind: 'document' as const }],
    selection: [{ kind: 'course-instance' as const, surfaceId: 'page', instanceId: 'source-object' }] }],
    capabilityProfile: 'glx' as const }
  const content = 'orchestrate-courseware#references/creation-plan.md'
  const presentation = 'orchestrate-courseware#references/presentation-script.md'
  const production = 'orchestrate-courseware#references/production.md'
  for (const [selector, stage] of [[content, 'content'], [presentation, 'presentation']] as const) {
    const input = { ...source, skills: [selector, selector] }, original = structuredClone(input)
    expect(coursewarePlanningStage(input)).toBe(stage)
    expect(executionContextCapabilityProfile(input, ['course-v10'])).toBe('general')
    expect(executionContextToolProfile(input, ['course-v10'])).toBe('general')
    expect(input).toEqual(original)
  }
  for (const skills of [[content, presentation], [content, production], [presentation, production], ['orchestrate-courseware'],
    [production], [`user/${content}`], [`workspace/${presentation}`],
    ['orchestrate-courseware#references/creation-plan.md#example']]) {
    expect(coursewarePlanningStage({ skills })).toBeUndefined()
    expect(executionContextCapabilityProfile({ ...source, skills }, ['course-v10'])).toBe('glx')
  }
})

it.each(['creation-plan.md', 'presentation-script.md'] as const)(
  'keeps the actual %s request focused with a GLX source and preserves explicit sources and grants', async reference => {
    const directory = await mkdtemp(path.join(tmpdir(), 'planning-capability-wire-')); directories.push(directory)
    const host = new DocumentHostService(path.join(directory, 'documents'))
    host.tools.configureHostServices(fixture().services)
    const project = createBlankCourseProjectV10('Planning source')
    const session = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } },
      path.join(directory, 'planning-source.glx'))
    const source = await host.internalAPI.read(session.documentId)
    const page = { kind: 'course-surface' as const, surfaceId: componentSurfaces(project)[0]!.id }
    const documents = [{ documentId: session.documentId, writable: [page], selection: [page] }]
    const requests: ModelRequest[] = []
    const provider: ModelProvider = { async *stream(request) {
      const index = requests.length; requests.push(structuredClone(request))
      const call = index === 0 ? { name: 'file.read', input: { source: 'skill', sourceId: 'orchestrate-courseware', path: `references/${reference}` } } : undefined
      const toolCalls = call ? [{ id: 'planning-discovery', name: call.name, argumentsText: JSON.stringify(call.input) }] : []
      yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `planning-${index}`,
        nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
        assistant: { role: 'assistant', content: call ? '' : '已核对当前阶段的材料。', ...(call ? { tool_calls: toolCalls.map(item => ({
          id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText },
        })) } : {}) } }
    } }
    const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
      baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
    const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
      runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
    try {
      const start = await engine.start({ conversationId: 'planning', taskId: 'planning', instruction: '完成当前明确选择的阶段，并按需读取已给材料。',
        selection, documents, workspaceRoot: directory, permission: 'workspace', capabilityProfile: 'glx',
        skills: [`orchestrate-courseware#references/${reference}`] })
      const run = await engine.wait(start.runId)
      expect(run.status, JSON.stringify(run.failure)).toBe('completed')
      expect(requests).toHaveLength(2)
      expect(run.input.capabilityProfile).toBe('general')
      expect(run.input.documents[0]!.writable).toEqual(documents[0]!.writable)
      expect(run.input.documents[0]!.selection).toEqual(documents[0]!.selection)
      expect(run.input.permission).toBe('workspace')
      const initial = requests[0]!, initialNames = initial.tools!.map(tool => tool.name)
      expect(initialNames).toEqual(expect.arrayContaining(['file.read', 'file.write']))
      for (const name of ['project.read', 'project.apply', 'object.insert', 'course.configure']) expect(initialNames, name).not.toContain(name)
      const explicitSkills = initial.messages.filter(message => typeof message.content === 'string'
        && message.content.startsWith('本任务明确指定的 Skill（'))
        .map(message => JSON.parse(String(message.content).slice(String(message.content).indexOf('\n') + 1)))
      expect(explicitSkills).toHaveLength(1)
      expect(explicitSkills[0]).toMatchObject({ skill: 'orchestrate-courseware', path: `references/${reference}`,
        result: { kind: 'read', data: { path: `references/${reference}`, truncated: false } } })
      expect(requests[1]!.tools).toEqual(initial.tools)
      expect(run.tools[0]!.result).toMatchObject({ kind: 'read', data: { sourceId: 'orchestrate-courseware', path: `references/${reference}` } })
      for (const request of requests) {
        const system = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n')
        for (const guidance of ['创建完整新作时', 'GLX 创作先按', 'project.apply', 'surface.add', 'course.logic', 'playback.hostNavigation'])
          expect(system, guidance).not.toContain(guidance)
      }
      expect((await host.internalAPI.read(session.documentId)).revision).toBe(source.revision)
    } finally { await engine.shutdown() }
  })

it.each([undefined, 'general'] as const)('keeps the ordinary wire definition unchanged for profile %s across workspace and skill reads', async capabilityProfile => {
  const directory = await mkdtemp(path.join(tmpdir(), 'task-capability-wire-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const services = fixture().services
  host.tools.configureHostServices(services)
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length
    requests.push(structuredClone(request))
    const call = index === 0 ? { name: 'file.list', input: { source: 'workspace' } }
      : index === 1 ? { name: 'file.list', input: { source: 'skill', query: 'research' } }
      : index === 2 ? { name: 'file.read', input: { source: 'skill', sourceId: 'research-and-report', path: 'SKILL.md' } } : undefined
    const toolCalls = call ? [{ id: `capabilities-${index}`, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `capabilities-${index}`,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: call ? '' : '已核对任务能力目录。', ...(call ? { tool_calls: toolCalls.map(item => ({
        id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText } })) } : {}) } }
  } }
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const fileContext = { openFiles: [{ path: path.join(directory, 'unrelated.glx'), format: 'glx', active: true },
    { path: path.join(directory, 'unrelated.docx'), format: 'docx', active: false }], references: [] }
  const started = await engine.start({ conversationId: 'capabilities', taskId: 'capabilities', instruction: '核对工作区并查看研究方法，不写入文件。',
    selection, documents: [], workspaceRoot: directory, permission: 'workspace', fileContext,
    ...(capabilityProfile ? { capabilityProfile } : {}) })
  const run = await engine.wait(started.runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(requests).toHaveLength(4)
  expect(run.tools.map(tool => tool.result?.kind)).toEqual(['read', 'read', 'read'])
  expect(run.tools[1]!.result).toMatchObject({ kind: 'read', data: { entries: [expect.objectContaining({ sourceId: 'research-and-report' })] } })
  expect(run.tools[2]!.result).toMatchObject({ kind: 'read', data: { sourceId: 'research-and-report', path: 'SKILL.md' } })
  const initial = requests[0], serialized = serializeModelRequest(initial)
  const available = ['file.list', 'file.read', 'file.grep', 'file.write', 'file.patch', 'compute.run', 'local.run', 'ask_user']
  const connected = connectedOrdinaryTools({ web: true }).filter(tool => available.includes(tool.name))
  for (const request of requests) expect(request.tools).toEqual(connected)
  expect(JSON.stringify(initial.tools)).not.toContain('orchestrate-courseware')
  for (const hidden of ['build-courseware-project', 'workbench-usage', 'office-content', 'project.apply',
    'office.inspect', 'asset.search', 'media.apply', 'media.insert', 'course.media', 'hostNavigation', 'experienceFlow', '新建正式作品', '正式页面生产']) expect(serialized, hidden).not.toContain(hidden)
  expect(run.input.documents).toEqual([])
  expect(run.input.fileContext).toEqual(fileContext)
  expect(run.input.permission).toBe('workspace')
  expect(run.input.capabilityProfile).toBe(capabilityProfile ?? 'general')
})

it.each([
  { instruction: '创作一个关于灯塔的互动叙事。', filename: '灯塔.glx', native: true },
  { instruction: '创作一个灯塔互动叙事网页，交付独立 HTML 文件。', filename: '灯塔.html', native: false },
])('keeps the requested artifact route available from an empty ordinary workspace: $filename', async ({ instruction, filename, native }) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'native-creation-entry-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  host.tools.configureHostServices(fixture().services)
  const html = '<!doctype html><title>灯塔</title><button>点亮灯塔</button>'
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    expect(request.tools!.some(tool => tool.name === 'file.write')).toBe(true)
    const call = turn === 0 ? { name: 'file.write', input: native
      ? { mode: 'create', name: filename, kind: 'course-v10', content: '' }
      : { mode: 'create', path: filename, content: html } } : undefined
    const id = `entry-${turn++}`
    const toolCalls = call ? [{ id, name: call.name, argumentsText: JSON.stringify(call.input) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: id,
      nativeResponse: {}, finishReason: call ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: call ? '' : '入口验证完成。', ...(call ? { tool_calls: toolCalls.map(item => ({
        id: item.id, type: 'function' as const, function: { name: item.name, arguments: item.argumentsText },
      })) } : {}) } }
  } }
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const workspaceRoot = await mkdtemp(path.join(directory, 'workspace-'))
  try {
    const start = await engine.start({ conversationId: 'creation-entry', taskId: 'creation-entry', instruction,
      selection, documents: [], workspaceRoot, permission: 'workspace' })
    const run = await engine.wait(start.runId)
    expect(run.input.capabilityProfile).toBe('general')
    expect(run.tools.map(tool => [tool.call.name, tool.result?.kind]), JSON.stringify(run.failure)).toEqual([['file.write', 'read']])
    expect(await readdir(workspaceRoot)).toEqual([filename])
    const saved = path.join(workspaceRoot, filename)
    if (native) {
      const reopened = await new DocumentHostService(path.join(directory, 'reopen')).open(saved)
      expect(reopened).toMatchObject({ dirty: false, model: { kind: 'course-v10' } })
    } else {
      expect(await readFile(saved, 'utf8')).toBe(html)
    }
  } finally {
    await engine.shutdown()
  }
})

it('allows the selected professional operation through the same read-only host without ambient discovery', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'programmatic-capability-')); directories.push(directory)
  const h = fixture(), runId = 'scoped-office'
  const officePath = path.join(directory, 'inspection.docx'), forbiddenPath = path.join(directory, 'forbidden.txt')
  await writeFile(officePath, 'Only the real file preflight reads this fixture; the Office owner is injected.')
  await h.gateway.beginRun({ runId, actor: 'agent', documents: [], fileAccess: { permission: 'read-only', workspaceRoot: directory } })
  const definitions = describeTools(['office.inspect']).map(tool => ({
    name: tool.name, description: tool.description, inputSchema: tool.schema as ModelJsonObject,
  }))
  const runner = new ProgrammaticToolRunner({ execute: async runtime => {
    expect(runtime.definitions.map(tool => tool.name)).toEqual(['office.inspect'])
    await expect(runtime.call('tools.load', { families: ['content'] })).rejects.toThrow('未获授权')
    await expect(runtime.call('file.write', { mode: 'create', path: forbiddenPath, content: 'must not write' })).rejects.toThrow('未获授权')
    const receipt = await runtime.call('office.inspect', { path: officePath })
    expect(receipt).toMatchObject({ kind: 'read', data: { status: 'inspected' } })
    return { status: 'completed', value: { inspected: true } }
  } })
  const result = await runner.execute({ runId, callId: 'scoped', code: '', definitions,
    executeTool: (callId, call) => h.gateway.execute(runId, callId, call) })
  expect(result).toMatchObject({ kind: 'read', data: { children: [{ name: 'office.inspect' }], value: { inspected: true } } })
  expect(h.calls).toEqual(['office'])
  expect(h.gateway.runFileAccess(runId)?.permission).toBe('read-only')
  await expect(access(forbiddenPath)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['closed', 'cancelled'] as const)('retires the original child-call bridge when a programmatic script is %s', async ending => {
  let runtime!: ProgrammaticRuntimeInput
  const controller = new AbortController()
  const executeTool = vi.fn(async (): Promise<never> => { throw new Error('Must never execute a late operation') })
  const runner = new ProgrammaticToolRunner({ execute: async input => {
    runtime = input
    if (ending === 'cancelled') controller.abort()
    return { status: 'completed', value: null }
  } })
  await runner.execute({ runId: 'retired', callId: 'catalog-lifetime', code: '', signal: controller.signal,
    definitions: [{ name: 'office.inspect', description: 'inspect', inputSchema: {} }], executeTool })
  await expect(runtime.call('office.inspect', {})).rejects.toThrow('运行已停止')
  expect(executeTool).not.toHaveBeenCalled()
})
