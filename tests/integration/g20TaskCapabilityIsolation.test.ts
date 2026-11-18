// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import { agentFileSchemas, agentFileTools } from '../../src/core/tools/AgentFileTools'
import { describeTools, projectTaskToolDefinition } from '../../src/core/tools/ToolCatalog'
import { workbenchServiceSchemas } from '../../src/core/tools/WorkbenchServiceTools'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { executionContextCapabilityProfile, executionContextToolProfile } from '../../src/main/workbench/execution/ExecutionContextProjection'
import { taskCapabilitySelectionSchema } from '../../src/shared/workbench/taskCapabilities'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { modelToolWireName, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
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

it('discloses general collaboration, scripts, compute and search without initial authoring tools or method Skills', async () => {
  const h = fixture()
  await h.begin('general')
  const definitions = await h.gateway.describeRun('general'), names = definitions.map(tool => tool.name)
  expect(names).toEqual(expect.arrayContaining(['delegate.agent', 'delegate.readonly', 'delegate.read', 'delegate.resume',
    'delegate.models', 'job.status', 'job.wait', 'job.logs', 'job.cancel', 'local.run', 'compute.run', 'web.search', 'web.open', 'skills.read', 'skills.list']))
  for (const name of ['project.list', 'project.read', 'project.apply', 'asset.search', 'asset.use', 'course.configure', 'object.insert', 'office.inspect'])
    expect(names, name).not.toContain(name)
  const text = JSON.stringify(definitions)
  for (const hidden of ['orchestrate-courseware', 'build-courseware-project', 'workbench-usage', 'office-content', 'project.apply', '正式页面生产'])
    expect(text, hidden).not.toContain(hidden)
  const skills = await h.gateway.execute('general', 'list-skills', { name: 'skills.list', input: {} })
  expect(skills).toMatchObject({ kind: 'read', data: { entries: [
    expect.objectContaining({ name: 'orchestrate-workflow' }), expect.objectContaining({ name: 'research-and-report' }),
    expect.objectContaining({ name: 'data-and-report' }),
  ] } })
  expect(h.calls).toEqual([])
})

it('expands registered professional tools and Skills in the same task without changing its original read-only grant', async () => {
  const h = fixture()
  await h.begin('mixed', 'read-only')
  const before = structuredClone(h.gateway.runFileAccess('mixed'))
  const directory = await h.gateway.loadToolFamilies('mixed', ['content', 'office'])
  expect(directory.map(item => item.family)).toEqual(expect.arrayContaining(['content', 'office']))
  const names = (await h.gateway.describeRun('mixed')).map(tool => tool.name)
  expect(names).toEqual(expect.arrayContaining(['course.recipes', 'object.insert', 'office.inspect']))
  // This fixture has no component-content service. Disclosure cannot manufacture it.
  expect(names).not.toContain('project.read')
  expect(names).not.toContain('office.edit')
  expect((await h.gateway.execute('mixed', 'skills', { name: 'skills.list', input: {} }))).toMatchObject({ kind: 'read', data: {
    entries: expect.arrayContaining([expect.objectContaining({ name: 'orchestrate-courseware' }), expect.objectContaining({ name: 'office-content' })]),
  } })
  expect(await h.gateway.execute('mixed', 'office-write', { name: 'office.edit', input: {} })).toMatchObject({ kind: 'error' })
  expect(await h.gateway.execute('mixed', 'native-write', { name: 'delegate.agent', input: { goal: 'forbidden', delivery: 'text' } }))
    .toMatchObject({ kind: 'error' })
  expect(h.gateway.runFileAccess('mixed')).toEqual(before)
  expect(h.calls).toEqual([])
})

it('a requested GLX family expands native page delivery alongside its methods without changing the frozen general selection', async () => {
  const h = fixture()
  await h.begin('page-worker')
  expect(JSON.stringify((await h.gateway.describeRun('page-worker')).find(tool => tool.name === 'delegate.agent')!.schema))
    .not.toContain('"const":"document"')
  await h.gateway.loadToolFamilies('page-worker', ['content'])
  const native = (await h.gateway.describeRun('page-worker')).find(tool => tool.name === 'delegate.agent')!
  expect(JSON.stringify(native.schema)).toContain('"const":"document"')
  expect(h.gateway.runCapabilitySelection('page-worker').capabilityProfile).toBe('glx')
  expect(h.gateway.runFileAccess('page-worker')?.permission).toBe('workspace')
  expect(h.calls).toEqual([])
})

it('keeps independent task profile and explicit Skill selections separate while preserving canonical parsers', async () => {
  const h = fixture()
  await h.begin('research')
  await h.begin('office')
  h.gateway.setInitialToolProfile('office', 'office', { capabilityProfile: 'office', skills: ['research-and-report'] })
  expect((await h.gateway.describeRun('office')).map(tool => tool.name)).toContain('office.inspect')
  expect((await h.gateway.describeRun('research')).map(tool => tool.name)).not.toContain('office.inspect')
  const officeSkills = await h.gateway.execute('office', 'office-skills', { name: 'skills.list', input: {} })
  expect(JSON.stringify(officeSkills)).toContain('office-content')
  expect(JSON.stringify(officeSkills)).not.toContain('orchestrate-courseware')
  const native = projectTaskToolDefinition(describeTools(['delegate.agent'])[0], 'general')
  expect(JSON.stringify(native.schema)).not.toContain('正式页面生产')
  expect(JSON.stringify(native.schema)).not.toContain('"const":"document"')
  expect(workbenchServiceSchemas['delegate.agent'].parse({ goal: 'page', delivery: 'document', target: { path: 'pages/1.json' },
    capabilityProfile: 'glx', skills: ['orchestrate-courseware'] })).toMatchObject({ delivery: 'document', capabilityProfile: 'glx' })
  const file = projectTaskToolDefinition(agentFileTools.find(tool => tool.name === 'file.create')!, 'general')
  expect(JSON.stringify(file.inputSchema)).not.toContain('course-v10')
  expect(agentFileSchemas['file.create'].parse({ name: 'same-parser.glx', kind: 'course-v10' }).kind).toBe('course-v10')
  expect(projectTaskToolDefinition(describeTools(['delegate.agent'])[0], 'general', true)).toEqual(describeTools(['delegate.agent'])[0])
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

it.each([undefined, 'general'] as const)('sends a clean actual Engine model request for profile %s and expands professional tools through the existing loader', async capabilityProfile => {
  const directory = await mkdtemp(path.join(tmpdir(), 'task-capability-wire-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const services = fixture().services
  host.tools.configureHostServices(services)
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length
    requests.push(structuredClone(request))
    const call = index === 0 ? { name: 'tools.load', input: {} }
      : index === 1 ? { name: 'tools.load', input: { families: ['content', 'office'] } }
      : index === 2 ? { name: 'skills.list', input: {} } : undefined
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
  const started = await engine.start({ conversationId: 'capabilities', taskId: 'capabilities', instruction: '核对代码与研究任务需要的能力，随后按目录展开专业能力；不写入文件。',
    selection, documents: [], workspaceRoot: directory, permission: 'workspace', fileContext,
    ...(capabilityProfile ? { capabilityProfile } : {}) })
  const run = await engine.wait(started.runId)
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(requests).toHaveLength(4)
  expect(run.tools.find(tool => tool.call.name === 'tools.load')?.result).toMatchObject({ kind: 'read', data: {
    loaded: [], available: expect.arrayContaining([expect.objectContaining({ family: 'office' }), expect.objectContaining({ family: 'content' })]),
  } })
  expect(requests[1].tools).toEqual(requests[0].tools)
  const initial = requests[0], initialNames = initial.tools!.map(tool => tool.name), serialized = serializeModelRequest(initial)
  expect(initialNames).toEqual(expect.arrayContaining(['file.list', 'file.read', 'file.write', 'local.run', 'compute.run', 'delegate.agent',
    'job.wait', 'web.search', 'web.open', 'programmatic.execute', 'programmatic.read', 'workflow', 'tools.load']))
  expect(JSON.stringify(initial.tools)).not.toContain('orchestrate-courseware')
  for (const hidden of ['build-courseware-project', 'workbench-usage', 'office-content', 'project.apply',
    'office.inspect', 'asset.search', 'media.apply', 'media.insert', 'course.media', 'hostNavigation', 'experienceFlow', '新建正式作品', '正式页面生产']) expect(serialized, hidden).not.toContain(hidden)
  const expanded = requests[2], expandedNames = expanded.tools!.map(tool => tool.name)
  expect(expandedNames).toEqual(expect.arrayContaining(['office.inspect', 'project.read', 'project.apply', 'asset.search', 'delegate.agent']))
  expect(JSON.stringify(expanded.tools!.find(tool => tool.name === 'delegate.agent')!.inputSchema)).toContain('"const":"document"')
  expect(JSON.stringify(expanded.messages)).toContain('hostNavigation')
  expect(JSON.stringify(requests[3].messages)).toContain('office-content')
  expect(run.input.documents).toEqual([])
  expect(run.input.fileContext).toEqual(fileContext)
  expect(run.input.permission).toBe('workspace')
  expect(run.input.capabilityProfile).toBe(capabilityProfile ?? 'general')
  console.info('CAPABILITY_DISCLOSURE', JSON.stringify({ profile: capabilityProfile ?? 'derived-general', initialNames,
    initialBytes: Buffer.byteLength(serialized), expandedNames: expandedNames.filter(name => !initialNames.includes(name)),
    nativeDocumentDeliveryAfterLoad: true, frozenPermission: run.input.permission }))
})

it.each([
  { instruction: '创作一个关于灯塔的互动叙事。', filename: '灯塔.glx', native: true },
  { instruction: '创作一个灯塔互动叙事网页，交付独立 HTML 文件。', filename: '灯塔.html', native: false },
])('keeps the requested artifact route available from an empty Workflow workspace: $filename', async ({ instruction, filename, native }) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'native-creation-entry-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  host.tools.configureHostServices(fixture().services)
  const html = '<!doctype html><title>灯塔</title><button>点亮灯塔</button>'
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    const workflow = request.tools!.find(tool => tool.name === 'workflow')!
    const create = request.tools!.find(tool => tool.name === 'file.create')!
    let call: { name: string; input: Record<string, unknown> } | undefined
    if (turn === 0) {
      const system = String(request.messages[0]!.content)
      expect(system).toContain('默认交付原生 .glx 工程')
      expect(system).toContain('用户明确要求独立 HTML、网站或其他格式时按指定格式交付')
      expect(system).not.toContain('新作品的完整 UTF-8 内容')
      expect(JSON.stringify(workflow.inputSchema)).not.toContain('"const":"creation"')
      expect(JSON.stringify(create.inputSchema)).not.toContain('course-v10')
      call = native ? { name: 'skills.read', input: { skill: 'orchestrate-courseware', path: 'SKILL.md' } }
        : { name: 'file.write', input: { mode: 'create', path: filename, content: html } }
    } else if (native && turn === 1) {
      const messages = request.messages.map(message => message.content).join('\n')
      expect(messages).toContain('用户已验过当前版本的范围直接采用其结论')
      expect(messages).toContain('只修影响当前要求的具体缺陷')
      expect(JSON.stringify(workflow.inputSchema)).toContain('"const":"creation"')
      expect(JSON.stringify(create.inputSchema)).toContain('course-v10')
      call = { name: 'file.create', input: { name: filename, kind: 'course-v10' } }
    }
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
      selection, documents: [], workspaceRoot, permission: 'workspace', orchestration: 'workflow' })
    const run = await engine.wait(start.runId)
    expect(run.input.capabilityProfile).toBe('general')
    expect(run.tools.map(tool => [tool.call.name, tool.result?.kind]), JSON.stringify(run.failure)).toEqual(native
      ? [['skills.read', 'read'], ['file.create', 'read']] : [['file.write', 'read']])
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

it('keeps programmatic default discovery task-scoped while exact names, aliases, explicit loading and legal hidden calls remain usable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'programmatic-capability-')); directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const h = fixture(); host.tools.configureHostServices(h.services)
  const officePath = path.join(directory, 'inspection.docx'), forbiddenPath = path.join(directory, 'forbidden.txt')
  await writeFile(officePath, 'Only the real file preflight reads this fixture; the Office owner is injected.')
  const requests: ModelRequest[] = []
  let inspected = false
  const programmatic = new ProgrammaticToolRunner({ execute: async runtime => {
    const initial = await runtime.describe!(), initialNames = initial.map(tool => tool.name)
    expect(runtime.definitions).toEqual(initial)
    for (const name of ['file.read', 'delegate.readonly', 'programmatic.execute', 'workflow', 'tools.load']) expect(initialNames, name).toContain(name)
    for (const hidden of ['office.inspect', 'project.read', 'project.apply', 'asset.search', 'orchestrate-courseware', 'office-content', '正式页面生产'])
      expect(JSON.stringify(initial), hidden).not.toContain(hidden)
    expect((await runtime.describe!([modelToolWireName('file.read')])).map(tool => tool.name)).toEqual(['file.read'])
    expect(await runtime.describe!(['file_read_c978089', 'not-a-tool'])).toEqual([])
    const directory = await runtime.call('tools.load', {})
    expect(directory).toMatchObject({ kind: 'read', data: { loaded: [], available: expect.arrayContaining([
      expect.objectContaining({ family: 'office' }), expect.objectContaining({ family: 'content' }),
    ]) } })
    expect(JSON.stringify(directory)).not.toContain('inputSchema')
    expect(await runtime.describe!()).toEqual(initial)
    // A canonical call is valid before disclosure; the existing Gateway owns authorization and loading.
    expect(await runtime.call('office.inspect', { path: officePath })).toMatchObject({ kind: 'read', data: { status: 'inspected' } })
    expect((await runtime.describe!()).map(tool => tool.name)).toContain('office.inspect')
    expect((await runtime.describe!(['project.read'])).map(tool => tool.name)).toEqual(['project.read'])
    await runtime.call('tools.load', { families: ['content'] })
    expect((await runtime.describe!()).map(tool => tool.name)).toContain('object.insert')
    // Named discovery does not reveal a write service that the frozen grant excludes.
    expect(await runtime.describe!(['file.write', 'office.edit'])).toEqual([])
    await expect(runtime.call('file.write', { mode: 'create', path: forbiddenPath, content: 'must not write' })).rejects.toThrow()
    inspected = true
    return { status: 'completed', value: { inspected: true } }
  } })
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length; requests.push(structuredClone(request))
    const calls = index === 0 ? [{ id: 'programmatic-catalog', name: 'programmatic.execute', argumentsText: JSON.stringify({ code: 'catalog fixture' }) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: `catalog-${index}`,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '目录与权限已核对。', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles, programmatic,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  const start = await engine.start({ conversationId: 'catalog', taskId: 'catalog', instruction: '检查当前任务目录。', selection,
    documents: [], workspaceRoot: directory, permission: 'read-only', capabilityProfile: 'general' })
  const run = await engine.wait(start.runId)
  expect(inspected, JSON.stringify(run.tools.map(tool => tool.result))).toBe(true)
  expect(requests).toHaveLength(2)
  expect(h.calls).toEqual(['office'])
  expect(run.input.permission).toBe('read-only')
  expect(run.input.documents).toEqual([])
  expect(run.tools.find(tool => tool.call.name === 'file.write')?.result).toMatchObject({ kind: 'error' })
  await expect(access(forbiddenPath)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['closed', 'cancelled'] as const)('does not disclose or load tools after a programmatic script is %s', async ending => {
  const h = fixture(); await h.begin(`discovery-${ending}`)
  const runId = `discovery-${ending}`, before = await h.gateway.describeRun(runId)
  let entered!: () => void, release!: () => void, finish!: () => void
  const entering = new Promise<void>(resolve => { entered = resolve }), gate = new Promise<void>(resolve => { release = resolve })
  const completed = new Promise<void>(resolve => { finish = resolve })
  const available = h.gateway.availableToolFamilies.bind(h.gateway)
  const directoryRead = vi.spyOn(h.gateway, 'availableToolFamilies').mockImplementation(async id => { entered(); await gate; return available(id) })
  let runtime!: ProgrammaticRuntimeInput, pending!: Promise<unknown>
  const controller = new AbortController()
  const runner = new ProgrammaticToolRunner({ execute: async input => {
    runtime = input
    pending = input.describe!(['office.inspect']).then(() => 'unexpected disclosure', error => error)
    await completed
    return ending === 'cancelled' ? { status: 'cancelled', error: 'closed by fixture' } : { status: 'completed', value: null }
  } })
  const result = runner.execute({ runId, callId: 'catalog-lifetime', code: '', definitions: [], signal: controller.signal,
    executeTool: async () => { throw new Error('Catalog discovery cannot execute a tool') },
    describe: async (names, signal) => {
      await h.gateway.loadToolFamilies(runId, [], names, signal)
      return (await h.gateway.describeRun(runId)).map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.schema as ModelJsonObject }))
    } })
  await entering
  if (ending === 'cancelled') controller.abort()
  finish(); await result
  await expect(runtime.describe!(['office.inspect'])).rejects.toThrow('代码编排已结束')
  expect(directoryRead).toHaveBeenCalledTimes(1)
  release()
  expect(await pending).not.toBe('unexpected disclosure')
  expect(await h.gateway.describeRun(runId)).toEqual(before)
  expect(h.gateway.runCapabilitySelection(runId).capabilityProfile).toBe('general')
  directoryRead.mockRestore()
})
