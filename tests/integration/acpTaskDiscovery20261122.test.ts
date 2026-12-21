// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService, type ExternalApproval } from '../../src/main/workbench/external/ExternalMcpService'
import type { ResidentMcpCall } from '../../src/main/workbench/external/ResidentMcpServer'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ExternalUiState } from '../../src/shared/workbench/external'
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents'
import type { ExecutionPermissionMode } from '../../src/shared/workbench/executionPermission'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import sharp from 'sharp'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
type Reply = { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError: boolean; structuredContent: { result: any; ticket?: string; replayed?: boolean; operationScope?: unknown } }
const call = (name: string, input: Record<string, unknown> = {}, ticket?: string, delivery = true): ResidentMcpCall => ({ requestId: 1,
  method: 'tools/call', params: { name, arguments: input, ...(ticket ? { _meta: { 'guoling/ticket': ticket } } : {}) },
  delivery: Promise.resolve(delivery), notify: () => undefined })
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes }); return { promise, resolve } }

async function fixture(permission: ExecutionPermissionMode = 'workspace',
  htmlActions?: HostToolServices['htmlActions'], agentId?: 'codex',
  jobs?: { delegation: HostToolServices['delegation']; supportsTaskDelegation: boolean }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-task-discovery-')), workspace = path.join(directory, 'workspace')
  cleanups.push(async () => { await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) })
  await fs.mkdir(workspace)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  host.tools.configureHostServices({ htmlActions, delegation: jobs?.delegation, skills: new BundledSkillService(bundledSkills) })
  const conversations = new ConversationStore({ directory: path.join(directory, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath: await fs.realpath(workspace), managed: false, authorization: 'user-selected' })
  const conversation = await conversations.createConversation({ workspaceId: 'space', conversationId: 'managed' })
  const state = { ui: { workspaceId: 'space' } as ExternalUiState, permission, allow: false }
  const events: ExecutionEventInput[] = [], approvals: ExternalApproval[] = []
  const service = new ExternalMcpService({
    supportsTaskDelegation: jobs?.supportsTaskDelegation,
    settings: { read: async () => ({ enabled: true, port: 0, permission: state.permission, closeAction: 'ask' }), update: async () => { throw new Error('No settings write') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: value => fs.realpath(value), uiState: async () => state.ui,
    appendEvent: async event => { events.push(event) }, confirm: async approval => { approvals.push(approval); return state.allow },
    managedConversation: { agentId, workspaceId: 'space', conversationId: conversation.conversationId, linkRun: async () => conversation.conversationId },
  })
  cleanups.push(async () => { await service.close(); await host.settleSaveObservations() })
  await service.start()
  const connect = async () => {
    const { sessionId } = await service.initialize({ name: 'frozen-client', version: '1' })
    const invoke = async (name: string, input: Record<string, unknown> = {}, ticket?: string, delivered = true) =>
      await service.request(sessionId, call(name, input, ticket, delivered)) as Reply
    const list = async () => ListToolsResultSchema.parse(await service.request(sessionId, { ...call(''), method: 'tools/list' })).tools
    return { sessionId, invoke, list }
  }
  return { directory, workspace, host, service, state, events, approvals, connect }
}

it('omits desktop delegation without an Engine parent and explains direct calls before asking for permission', async () => {
  const unused = vi.fn(async () => { throw new Error('unexpected dispatch') })
  const f = await fixture('ask', undefined, 'codex', { supportsTaskDelegation: false, delegation: {
    availability: () => ({ ready: true, reason: '' }), startNative: unused, startAcp: unused,
    startManaged: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {},
  } })
  const client = await f.connect()
  await f.service.prepareManagedTask({ documents: [] })
  const names = ['delegate.agent', 'delegate.acp', 'delegate.start', 'delegate.resume', 'delegate.readonly']
  const hints = (await client.invoke('tools.load')).structuredContent.result.data.available
  const jobs = hints.find((item: { family: string }) => item.family === 'jobs')
  const loaded = (await client.invoke('tools.load', { families: ['jobs'], names })).structuredContent.result.data
  const listed = (await client.list()).map(tool => tool.name)
  expect(listed).toContain('delegate.read')
  expect(jobs.count).toBe(loaded.tools.length)
  for (const name of names) {
    expect(jobs.description).not.toContain(name)
    expect(listed).not.toContain(name)
    expect(loaded.unavailable).toContainEqual({ name, code: 'service-unavailable', message: expect.stringContaining('内置父任务') })
  }
  const direct = await client.invoke('delegate.agent', { goal: '核对', delivery: 'text' })
  const bridged = await client.invoke('tools.call', { name: 'delegate.acp', input: { executor: { kind: 'acp', agentId: 'codex' }, goal: '核对', delivery: 'text' } })
  for (const reply of [direct, bridged])
    expect(reply.structuredContent.result).toMatchObject({ kind: 'error', code: 'service-unavailable', message: expect.stringContaining('内置父任务') })
  expect(f.approvals).toEqual([])
  expect(unused).not.toHaveBeenCalled()
})

it('prepares the real run before initialize and a frozen catalog can use new names and expanded same-name schemas', async () => {
  const f = await fixture(), begin = vi.spyOn(f.host.tools, 'beginRun')
  const prepared = await f.service.prepareManagedTask({ documents: [], capabilityProfile: 'glx',
    skills: ['orchestrate-courseware#references/creation-plan.md'] })
  expect(begin).toHaveBeenCalledTimes(1)
  expect(prepared.taskSkills).toMatchObject([{ skill: 'orchestrate-courseware', path: 'references/creation-plan.md', result: { kind: 'read' } }])
  expect(prepared.capabilityContext).toContain('general')
  const client = await f.connect()
  expect(begin).toHaveBeenCalledTimes(1) // Initialize attaches to the already-prepared owner.
  const frozen = new Map((await client.list()).map(tool => [tool.name, tool]))
  const validator = new AjvJsonSchemaValidator()
  const valid = (name: string, input: Record<string, unknown>) => {
    const tool = frozen.get(name)
    return !!tool && validator.getValidator(tool.inputSchema)(input).valid
  }
  const frozenCall = async (name: string, input: Record<string, unknown> = {}) => {
    expect(valid(name, input), `Frozen schema rejected ${name}`).toBe(true)
    return client.invoke(name, input)
  }
  expect(frozen.has('project.read')).toBe(false)
  expect(frozen.has('course.createFromHtml')).toBe(false)
  expect(frozen.get('tools.call')?.annotations?.readOnlyHint).not.toBe(true)
  const create = { name: 'new-lesson.glx', kind: 'course-v10' }
  expect(valid('file.create', create)).toBe(false)
  const empty = await frozenCall('tools.load')
  expect(empty.structuredContent.result.data).toMatchObject({ loaded: [], available: expect.any(Array) })
  const loaded = await frozenCall('tools.load', { names: ['file.create', 'unknown.capability'] })
  expect(loaded.isError).toBe(false)
  const discovered = loaded.structuredContent.result.data.tools as any[]
  const file = discovered.find(tool => tool.name === 'file.create')
  // The published object schema retains the named-file and draft variants.
  const expanded = validator.getValidator(file.inputSchema)
  expect(expanded(create).valid).toBe(true)
  expect(expanded({ ...create, kind: 'unknown' }).valid).toBe(false)
  expect(file.invocation).toEqual({ name: 'tools.call', arguments: { name: 'file.create', input: {} } })
  expect(loaded.structuredContent.result.data.unavailable).toMatchObject([{ name: 'unknown.capability', code: 'unknown-tool' }])
  expect(valid('file.create', create)).toBe(false) // No tools/list refresh or notification is consumed.
  const created = await frozenCall('tools.call', { name: 'file.create', input: create })
  expect(created.isError, JSON.stringify(created.structuredContent.result)).toBe(false)
  const project = await frozenCall('tools.load', { names: ['project.read'] })
  const projectTool = project.structuredContent.result.data.tools[0]
  expect(projectTool.name).toBe('project.read')
  const read = await frozenCall('tools.call', { name: projectTool.name, input: { project: created.structuredContent.result.data.target, path: 'project.json' } })
  expect(read.isError, JSON.stringify(read.structuredContent.result)).toBe(false)
  expect((await frozenCall('tools.call', { name: 'tools.call', input: { name: 'file.create', input: create } })).structuredContent.result.code).toBe('invalid-tool-call')
})

it('discovers ordinary file names and definitions from an idle frozen catalog without guessing or refreshing it', async () => {
  const f = await fixture(), client = await f.connect()
  const frozen = new Map((await client.list()).map(tool => [tool.name, tool]))
  expect([...frozen.keys()].some(name => name.startsWith('file.'))).toBe(false)
  const validator = new AjvJsonSchemaValidator()
  const frozenCall = async (name: string, input: Record<string, unknown> = {}) => {
    expect(frozen.has(name)).toBe(true)
    expect(validator.getValidator(frozen.get(name)!.inputSchema)(input).valid).toBe(true)
    return client.invoke(name, input)
  }
  await f.service.prepareManagedTask({ documents: [] })
  const discovered = (await frozenCall('tools.load')).structuredContent.result.data
  expect(discovered.loaded).toEqual([])
  const hints = discovered.tools as Array<{ name: string; description: string; inputSchema?: unknown }>
  const readHint = hints.find(tool => tool.name === 'file.read')!, createHint = hints.find(tool => tool.name === 'file.create')!
  expect(readHint.description).toBeTruthy()
  expect(createHint.description).toBeTruthy()
  expect(hints.every(tool => !tool.inputSchema)).toBe(true)
  const definitions = (await frozenCall('tools.load', { names: [readHint.name, createHint.name] })).structuredContent.result.data.tools as any[]
  expect(definitions.every(tool => tool.inputSchema.type === 'object')).toBe(true)
  await fs.writeFile(path.join(f.workspace, 'source.txt'), 'Discovered without a refreshed catalog')
  const read = await frozenCall('tools.call', { name: definitions.find(tool => tool.name === readHint.name)!.name, input: { path: 'source.txt' } })
  expect(read.isError).toBe(false)
  expect(JSON.stringify(read.structuredContent.result)).toContain('Discovered without a refreshed catalog')
  const created = await frozenCall('tools.call', { name: definitions.find(tool => tool.name === createHint.name)!.name, input: { name: 'ordinary.txt', kind: 'text' } })
  expect(created.isError, JSON.stringify(created.structuredContent.result)).toBe(false)
  expect(created.structuredContent.result.data.target).toEqual(expect.any(String))
})

it('refreshes just requested definitions and resets disclosure with each native task', async () => {
  const f = await fixture(), client = await f.connect()
  const prepared = await f.service.prepareManagedTask({ documents: [] })
  expect(prepared.capabilityContext).toBe('')
  expect((await client.list()).map(tool => tool.name)).toEqual(['tools.load', 'tools.call'])
  const hints = (await client.invoke('tools.load')).structuredContent.result.data.tools as { name: string }[]
  const state = hints.find(tool => tool.name === 'workbench.state')!
  await client.invoke('tools.load', { names: [state.name] })
  const visible = await client.list()
  expect(visible.map(tool => tool.name).sort()).toEqual(['tools.call', 'tools.load', state.name])
  expect((await client.invoke(state.name)).isError).toBe(false)
  await f.service.suspendManaged()
  await expect(client.invoke(state.name)).rejects.toThrow('没有活动任务')
  await f.service.prepareManagedTask({ documents: [] })
  expect((await client.list()).map(tool => tool.name)).toEqual(['tools.load', 'tools.call'])
})

it('shares canonical tickets, digests, receipts and unknown outcomes across direct and bridged retries', async () => {
  const f = await fixture()
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect(), execute = vi.spyOn(f.host.agentFiles, 'execute')
  const firstInput = { mode: 'create', path: 'direct.txt', content: 'one write' }
  const first = await client.invoke('file.write', firstInput, 'direct-first', false)
  await f.service.settleManaged()
  const bridgedReplay = await client.invoke('tools.call', { name: 'file.write', input: firstInput }, 'direct-first')
  expect(first.isError).toBe(false)
  expect(bridgedReplay.structuredContent).toMatchObject({ ticket: first.structuredContent.ticket, replayed: true, result: first.structuredContent.result })
  expect(execute).toHaveBeenCalledTimes(1)
  const secondInput = { mode: 'create', path: 'bridge.txt', content: 'second write' }
  const second = await client.invoke('tools.call', { name: 'file.write', input: secondInput }, 'bridge-first', false)
  await f.service.settleManaged()
  expect((await client.invoke('file.write', secondInput, 'bridge-first')).structuredContent).toMatchObject({ ticket: second.structuredContent.ticket, replayed: true, result: second.structuredContent.result })
  expect((await client.invoke('file.write', { ...secondInput, content: 'different' }, 'bridge-first')).structuredContent.result.code).toBe('operation-payload-mismatch')
  expect(execute).toHaveBeenCalledTimes(2)
  execute.mockRejectedValueOnce(new AgentFileOutcomeUnknown('The original write outcome is unknown'))
  const unknownInput = { mode: 'create', path: 'unknown.txt', content: 'do not rerun' }
  const unknown = await client.invoke('tools.call', { name: 'file.write', input: unknownInput }, 'unknown-operation')
  expect(unknown.isError).toBe(true)
  const recovered = await client.invoke('file.write', unknownInput, 'unknown-operation')
  expect(recovered.structuredContent).toMatchObject({ replayed: true, result: unknown.structuredContent.result })
  expect(execute).toHaveBeenCalledTimes(3)
  expect(f.service.managedOperations().map(operation => operation.tool)).toEqual(['file.write', 'file.write', 'file.write'])
  expect(f.events.some(event => (event.data as { toolName?: string }).toolName === 'tools.call')).toBe(false)
  expect(await fs.readFile(path.join(f.workspace, 'direct.txt'), 'utf8')).toBe('one write')
  expect(await fs.readFile(path.join(f.workspace, 'bridge.txt'), 'utf8')).toBe('second write')
})

it.each(['workspace', 'read-only'] as const)('freezes accepted documents and their exact %s grants independently of the foreground', async permission => {
  const f = await fixture(permission)
  const intended = await f.host.internalAPI.create({ kind: 'markdown', source: 'Selected text', resources: { assets: {}, components: {} } }, 'selected.md')
  const project = createBlankCourseProjectV10('Unrelated')
  const other = await f.host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'other.glx')
  await f.host.internalAPI.save(other.documentId, path.join(f.workspace, 'other.glx'))
  const begin = vi.spyOn(f.host.tools, 'beginRun')
  const range = { kind: 'markdown-range' as const, from: 0, to: 8 }
  await f.service.prepareManagedTask({ documents: [{ documentId: intended.documentId, writable: [range], selection: [range] }] })
  const grant = begin.mock.calls[0]![0]
  expect(grant.documents).toEqual([{ documentId: intended.documentId, writable: permission === 'read-only' ? [] : [range], selection: [range] }])
  f.state.ui = { workspaceId: 'space', activeDocumentId: other.documentId,
    selection: { documentId: other.documentId, targets: [{ kind: 'course-surface', surfaceId: project.rootIds[0]! }] } }
  const client = await f.connect()
  const state = (await client.invoke('workbench.state')).structuredContent.result.data
  expect(state.documents.map((document: { documentId: string }) => document.documentId)).toContain(intended.documentId)
  // Current workspace files remain readable, while the unsaved original task
  // reference and its grant survive the foreground change.
  expect(state.activeDocument).toMatchObject({ documentId: other.documentId })
  expect(state.selection.targets).toMatchObject([{ kind: 'course-surface' }])
  expect(f.host.tools.runCapabilitySelection(grant.runId).capabilityProfile).toBe('general')
  expect((await client.list()).find(tool => tool.name === 'course.createFromHtml')).toBeUndefined()
  const target = await f.host.tools.issueTarget(grant.runId, intended.documentId, { kind: 'document' })
  expect((await client.invoke('tools.call', { name: 'text.replace', input: { target, content: 'Must not replace the whole document' } })).isError).toBe(true)
  expect((await f.host.internalAPI.read(intended.documentId)).model).toMatchObject({ source: 'Selected text' })
})

it('keeps one original confirmation for bridged outside writes and cancels preparation before a late run can be used', async () => {
  const f = await fixture()
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect(), outside = path.join(f.directory, 'outside.txt')
  const denied = await client.invoke('tools.call', { name: 'file.write', input: { mode: 'create', path: outside, content: 'outside' } })
  expect(denied.structuredContent.result.code).toBe('approval-denied')
  expect(f.approvals).toHaveLength(1)
  expect(f.approvals[0]).toMatchObject({ label: '写入文件', reason: 'outside-workspace' })
  await expect(fs.stat(outside)).rejects.toMatchObject({ code: 'ENOENT' })
  await f.service.suspendManaged()
  const entered = deferred(), release = deferred(), original = f.host.tools.prepareTaskSkills.bind(f.host.tools)
  vi.spyOn(f.host.tools, 'prepareTaskSkills').mockImplementationOnce(async runId => { entered.resolve(); await release.promise; return original(runId) })
  const begin = vi.spyOn(f.host.tools, 'beginRun')
  const pending = f.service.prepareManagedTask({ documents: [], skills: ['orchestrate-courseware#references/creation-plan.md'] })
  const rejected = expect(pending).rejects.toThrow(/停止/)
  await entered.promise
  await f.service.revokeManaged()
  release.resolve()
  await rejected
  await f.service.settleManaged()
  await expect(f.host.tools.describeRun(begin.mock.calls[0]![0].runId)).rejects.toThrow(/停止/)
  await expect(client.invoke('tools.call', { name: 'file.write', input: { mode: 'create', path: 'late.txt', content: 'forbidden' } })).rejects.toThrow('没有活动任务')
  await expect(fs.stat(path.join(f.workspace, 'late.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('revokes a late initializing client before publishing its new run', async () => {
  const f = await fixture()
  await f.service.prepareManagedTask({ documents: [] })
  await f.connect() // Consume the prepared session; this next client needs a new real run.
  const entered = deferred(), release = deferred(), original = f.host.tools.beginRun.bind(f.host.tools)
  let lateRun = ''
  vi.spyOn(f.host.tools, 'beginRun').mockImplementationOnce(async grant => {
    lateRun = grant.runId; entered.resolve(); await release.promise; return original(grant)
  })
  const pending = f.service.initialize({ name: 'late-client', version: '1' })
  const rejected = expect(pending).rejects.toThrow(/停止|更新/)
  await entered.promise
  await f.service.revokeManaged()
  release.resolve()
  await rejected
  await f.service.settleManaged()
  await expect(f.host.tools.describeRun(lateRun)).rejects.toThrow(/停止/)
  expect((await f.service.status()).sessions).toHaveLength(1)
})

it('gives managed ACP the author index, consistent source offsets and hand edits, with original cursors and raw reads intact', async () => {
  const f = await fixture(), name = 'coast.html', filename = path.join(f.workspace, name)
  const source = '<!doctype html><html><body>\n<a id="label">Rural Harbour</a>\n'
    + '<script>/*' + 'In a distant harbour. '.repeat(1500) + '*/\nfunction depart(){return "4 pm"}</script>\n</body></html>'
  const disk = patchHtmlAuthoringRecords(source, {
    label: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'Rural Harbour',
      path: [{ tag: 'body', index: 0 }, { tag: 'a', index: 0, attributes: { id: 'label' } }] },
    overrides: { text: 'Green Quay', style: { color: 'red' }, geometry: { translateX: 11 } } },
  })
  await fs.writeFile(filename, disk)
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect()
  const call = (tool: string, input: Record<string, unknown> = {}) => client.invoke('tools.call', { name: tool, input: { path: name, ...input } })
  const open = await call('file.open')
  expect(open.isError).toBe(false)
  const { result } = open.structuredContent
  const read = (await call('file.read', { limit: 100 })).structuredContent.result.data
  expect(read).toMatchObject({ text: source.slice(0, 100), offset: 0, view: 'author', truncated: true,
    authoring: { edits: [{ key: 'label', text: 'Green Quay' }] } })
  expect((await call('file.grep', { query: 'Rural Harbour' })).structuredContent.result.data.matches).toHaveLength(1)
  expect((await call('file.grep', { query: 'Green Quay' })).structuredContent.result.data).toMatchObject({
    matches: [], handEdits: [{ key: 'label', text: 'Green Quay' }] })
  expect(result.data.target).toBeTruthy()
  expect(result.data.text.authoring.edits).toMatchObject([{ key: 'label', text: 'Green Quay' }])
  expect(result.data.authorIndex).toContain('depart@' + source.indexOf('function depart'))
  expect(JSON.parse(open.content[0].text!)).toEqual(result)
  const page = await client.invoke('read', { target: result.data.target, cursor: result.data.text.nextCursor, limit: 1 })
  expect(page.structuredContent.result.data.text).toBe(source.slice(result.data.text.content.length, result.data.text.content.length + 100))
  const offset = Number(result.data.authorIndex.match(/depart@(\d+)/)[1])
  const segment = (await call('file.read', { offset, limit: 31 })).structuredContent.result.data
  expect(segment).toMatchObject({ view: 'author', version: read.version, text: source.slice(offset, offset + 31) })
  const rawOffset = disk.lastIndexOf('function depart')
  expect((await call('file.read', { view: 'raw', offset: rawOffset, limit: 31 })).structuredContent.result.data)
    .toMatchObject({ view: 'raw', version: read.version, text: disk.slice(rawOffset, rawOffset + 31) })
  expect((await call('file.patch', { oldText: '4 pm', newText: '5 pm' })).structuredContent.result.data.status).toBe('applied')
  expect((await call('file.read', { offset, limit: 31 })).structuredContent.result.data.text).toContain('5 pm')
  expect(await fs.readFile(filename, 'utf8')).toBe(disk)
  const { authorIndex: _index, version: _version, ...facts } = result.data
  const original = modelToolResult('file.open', { kind: 'read', data: { ...facts, text: { ...facts.text, content: source.slice(0, 4000) } } })
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(Buffer.byteLength(JSON.stringify(original)))
})

it.each([undefined, 'codex'] as const)('delivers a CSS-sized managed overview and original pixels to %s', async agentId => {
  const name = 'coast.html', viewport = { width: 390, height: 844 }
  const bytes = await sharp(Buffer.from('<svg width="780" height="1688" xmlns="http://www.w3.org/2000/svg">'
    + '<rect width="780" height="1688" fill="white"/><text x="24" y="100" font-size="30">Coast</text></svg>'))
    .png({ compressionLevel: 0 }).toBuffer()
  const url = 'courseware-editor://app/_observation/abc/content/index.html'
  let captures = 0
  const f = await fixture('workspace', {
    async execute(runId, doc, action) {
      const generation = ++captures
      const detail = (action.input as { detail?: string }).detail
      return { source: 'isolated-html-preview', identity: { ...doc, runId, url, loadId: 'abc', bindingVersion: 0, leaseId: 'l' },
        viewport, generation, title: 'Coast', currentUrl: url, readyState: 'complete', pageIndex: 1, pageCount: 1,
        structure: ['Coast'], diagnostics: ['possible overlap'], errors: [], elementsPage: { generation, offset: 0, limit: 20, total: 20, detail },
        elements: Array.from({ length: 20 }, (_, n) => ({ handle: generation + '-' + n, tag: 'button', role: '', text: 'Depart ' + n,
          label: 'Depart ' + n, editable: false, rect: { x: 1.25, y: 40 * n, width: 120, height: 32 } })),
        ...(detail !== 'state' && { image: { mimeType: 'image/png', width: 780, height: 1688, resourceId: 'frame-' + generation, byteLength: bytes.length } }) }
    },
    async readResource() { return { bytes, mimeType: 'image/png' } },
  }, agentId)
  await fs.writeFile(path.join(f.workspace, name), '<!doctype html><title>Coast</title>')
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect()
  const open = await client.invoke('file.open', { path: name })
  const { target, text } = open.structuredContent.result.data
  expect(text.content).toContain('<title>Coast</title>')
  const observe = (input = {}) => client.invoke('tools.call', { name: 'view.observe', input: { target, ...input } })
  const reply = await observe()
  const wireResult = (response: Reply) => {
    if (agentId !== 'codex') return response.structuredContent.result
    expect(response).not.toHaveProperty('structuredContent')
    return JSON.parse(response.content[0].text!).result
  }
  expect(reply.isError).toBe(false)
  const result = wireResult(reply)
  const frame = reply.content.find(item => item.type === 'image')!
  expect(frame.mimeType).toBe('image/webp')
  expect(await sharp(Buffer.from(frame.data!, 'base64')).metadata()).toMatchObject(viewport)
  if (!agentId) expect(JSON.parse(reply.content[0].text!)).toEqual(result)
  expect(result.data).toMatchObject({ diagnostics: ['possible overlap'], generation: 1, image: { resourceId: 'frame-1' },
    modelImage: { ...viewport, mimeType: 'image/webp', originalRead: { tool: 'operation.read' } } })
  expect(result.data.elements.at(-1)).toEqual(['1-19', 'button', 'Depart 19', 1.25, 760, 120, 32])
  const { tool, input } = result.data.modelImage.originalRead
  const original = await client.invoke(tool, input)
  expect(original.content.find(c => c.type === 'image')).toMatchObject({ mimeType: 'image/png', data: bytes.toString('base64') })
  expect(captures).toBe(1)
  const high = await observe({ detail: 'high' })
  expect(high.content.find(c => c.type === 'image')?.mimeType).toBe('image/png')
  expect(wireResult(high).data.elements[0]).toMatchObject({ label: 'Depart 0', handle: '2-0', editable: false })
  const state = await observe({ detail: 'state' })
  expect(state.content.some(c => c.type === 'image')).toBe(false)
  expect(state.structuredContent.result.data.generation).toBe(3)
  const reread = state.structuredContent.result.data.originalRead
  expect(reread).toMatchObject({ tool: 'operation.read', input: { ticket: state.structuredContent.ticket, path: ['data'] } })
  const low = await observe({ detail: 'low' })
  expect(low.content.find(c => c.type === 'image')?.mimeType).toBe('image/png')
  const frozen = await client.invoke(reread.tool, reread.input)
  expect(frozen.structuredContent.result.data.value.elements.at(-1)).toMatchObject({
    handle: '3-19', label: 'Depart 19', editable: false, rect: { x: 1.25, y: 760, width: 120, height: 32 },
  })
  expect(frozen.content.some(c => c.type === 'image')).toBe(false)
  const prior = await client.invoke(tool, input)
  expect(wireResult(prior).data.value.resourceId).toBe('frame-1')
  await f.service.suspendManaged()
  await f.service.prepareManagedTask({ documents: [] })
  const expired = await client.invoke(tool, input)
  expect(expired.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-operation' })
  expect(expired.content.some(c => c.type === 'image')).toBe(false)
  const expiredState = await client.invoke(reread.tool, reread.input)
  expect(expiredState.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-operation' })
  expect(captures).toBe(4)
})
