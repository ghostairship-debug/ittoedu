// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService, type ExternalApproval } from '../../src/main/workbench/external/ExternalMcpService'
import type { ResidentMcpCall } from '../../src/main/workbench/external/ResidentMcpServer'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ExternalUiState } from '../../src/shared/workbench/external'
import type { ExecutionEventInput } from '../../src/shared/workbench/executionEvents'
import type { ExecutionPermissionMode } from '../../src/shared/workbench/executionPermission'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import sharp from 'sharp'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { AgentFileOutcomeUnknown } from '../../src/core/tools/AgentFileTools'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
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
    const { sessionId, instructions } = await service.initialize({ name: 'frozen-client', version: '1', structuredContent: true, listChanged: true })
    const notifications: string[] = []
    const invoke = async (name: string, input: Record<string, unknown> = {}, ticket?: string, delivered = true) =>
      await service.request(sessionId, { ...call(name, input, ticket, delivered), notify: method => notifications.push(method) }) as Reply
    const list = async () => {
      const reply = await service.request(sessionId, { ...call(''), method: 'tools/list' })
      // Measure the published definitions before SDK validation can strip any wire fields.
      const catalog = ListToolsResultSchema.parse(reply)
      return (reply as typeof catalog).tools
    }
    return { sessionId, instructions, notifications, invoke, list }
  }
  return { directory, workspace, host, service, state, events, approvals, connect }
}

it('offers one short editable-source preference on a managed writer, without extra reads or a repeated turn instruction', async () => {
  const f = await fixture()
  const execute = vi.spyOn(f.host.tools, 'executeOrdinary')
  const prepare = (taskId: string, skills?: string[]) => f.service.prepareManagedTask({ taskId, skills, documents: [] })
  expect((await prepare('import', ['build-courseware-project'])).capabilityContext).not.toContain('效果相当')
  expect((await prepare('create')).capabilityContext).toMatch(/^效果相当.*自由实现。$/)
  expect((await prepare('continue')).capabilityContext).not.toContain('效果相当')
  expect(execute).not.toHaveBeenCalled()
  const fresh = await fixture()
  expect((await fresh.service.prepareManagedTask({ taskId: 'new-segment', documents: [] })).capabilityContext).toContain('效果相当')
  const read = await fixture('read-only')
  expect((await read.service.prepareManagedTask({ taskId: 'readonly', documents: [] })).capabilityContext).not.toContain('效果相当')
})

it('rejects hidden tools and the old bridge before approval, including when a delegate service is installed', async () => {
  const unused = vi.fn(async () => { throw new Error('unexpected dispatch') })
  const f = await fixture('ask', undefined, 'codex', { supportsTaskDelegation: false, delegation: {
    availability: () => ({ ready: true, reason: '' }), startNative: unused, startAcp: unused,
    startManaged: unused, readArtifact: unused, cancel: unused, cancelRun: async () => {},
  } })
  const client = await f.connect()
  await f.service.prepareManagedTask({ documents: [] })
  const listed = (await client.list()).map(tool => tool.name)
  const input = { mode: 'create', path: 'hidden.txt', content: 'forbidden' }
  const execute = vi.spyOn(f.host.agentFiles, 'execute')
  for (const [name, args] of [
    ['tools.load', { names: ['file.write'] }],
    ['tools.call', { name: 'file.write', input }],
    ['file.open', { path: 'hidden.txt' }],
    ['file.observe', { path: 'hidden.txt' }],
    ['file.reconcile', { path: 'hidden.txt', choice: 'disk' }],
    ['file.create', { name: 'hidden.txt', kind: 'text' }],
    ['delegate.agent', { goal: '核对', delivery: 'text' }],
    ['delegate.acp', { executor: { kind: 'acp', agentId: 'codex' }, goal: '核对', delivery: 'text' }],
    ['ask_user', {}],
  ] as const) {
    expect(listed).not.toContain(name)
    const rejected = await client.invoke(name, args)
    expect(rejected.isError, name).toBe(true)
    expect(rejected.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-tool' })
  }
  expect(f.approvals).toEqual([])
  expect(unused).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  await expect(fs.stat(path.join(f.workspace, 'hidden.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('prepares the actual run and selected skill before initialize without adding professional tools', async () => {
  const f = await fixture(), begin = vi.spyOn(f.host.tools, 'beginRun')
  const prepared = await f.service.prepareManagedTask({ documents: [], capabilityProfile: 'glx',
    skills: ['orchestrate-courseware#references/creation-plan.md'] })
  expect(begin).toHaveBeenCalledTimes(1)
  expect(prepared.taskSkills).toMatchObject([{ skill: 'orchestrate-courseware', path: 'references/creation-plan.md', result: { kind: 'read' } }])
  const client = await f.connect()
  expect(begin).toHaveBeenCalledTimes(1) // Initialize attaches to the already-prepared owner.
  const frozen = await client.list()
  const names = frozen.map(tool => tool.name)
  for (const name of ['project.read', 'project.apply', 'course.createFromHtml', 'skills.read', 'file.create'])
    expect(names).not.toContain(name)
  const create = { name: 'new-lesson.glx', kind: 'glx-v2' }
  expect((await client.invoke('file.create', create)).isError).toBe(true)
  await expect(fs.stat(path.join(f.workspace, create.name))).rejects.toMatchObject({ code: 'ENOENT' })
  await f.service.suspendManaged()
  await f.service.prepareManagedTask({ documents: [] })
  expect(await client.list()).toEqual(frozen)
  expect(client.notifications).not.toContain('notifications/tools/list_changed')
})

it('uses the same bounded MCP definitions from idle through direct calls, suspension and a read-only turn', async () => {
  const f = await fixture('workspace', undefined, 'codex')
  const businessCatalog = vi.spyOn(f.host.tools, 'describeRun')
  const client = await f.connect()
  const frozen = await client.list(), wire = JSON.stringify(frozen)
  const allowed = ['file.list', 'file.read', 'file.grep', 'file.write', 'file.patch', 'file.save',
    'document.export', 'view.observe', 'view.check', 'compute.run', 'local.run']
  const names = frozen.map(tool => tool.name)
  expect(names.length).toBeLessThanOrEqual(11)
  expect(new Set(names).size).toBe(names.length)
  expect(names.filter(name => !allowed.includes(name))).toEqual([])
  expect(names).toEqual(expect.arrayContaining(['file.list', 'file.read', 'file.grep', 'file.write', 'file.patch']))
  expect(frozen).toEqual(ordinaryTools.filter(tool => names.includes(tool.name)))
  expect(Buffer.byteLength(wire, 'utf8')).toBeLessThanOrEqual(15_000)
  expect(client.instructions).not.toMatch(/tools\.(load|call)/)
  const validator = new AjvJsonSchemaValidator()
  const validators = new Map(frozen.map(tool => {
    expect(tool.inputSchema).toMatchObject({ type: 'object', properties: expect.any(Object) })
    return [tool.name, validator.getValidator(tool.inputSchema)] as const
  }))
  const direct = async (name: string, input: Record<string, unknown>) => {
    expect(validators.get(name)?.(input).valid, name).toBe(true)
    return client.invoke(name, input)
  }
  const prepared = await f.service.prepareManagedTask({ documents: [] })
  expect(prepared.capabilityContext).toBe('')
  const source = { path: 'ordinary.txt' }, create = { ...source, mode: 'create', content: 'Morning' }
  expect((await direct('file.write', create)).isError).toBe(false)
  expect((await direct('file.write', { ...create, content: 'must not overwrite' })).isError).toBe(true)
  expect((await direct('file.read', source)).structuredContent.result.data.text).toBe('Morning')
  expect((await direct('file.patch', { ...source, oldText: 'Morning', newText: 'Evening' })).isError).toBe(false)
  expect(await fs.readFile(path.join(f.workspace, source.path), 'utf8')).toBe('Evening')
  expect(JSON.stringify(await client.list())).toBe(wire)
  await f.service.suspendManaged()
  await expect(direct('file.read', source)).rejects.toThrow('没有活动任务')
  expect(JSON.stringify(await client.list())).toBe(wire)
  f.state.permission = 'read-only'
  await f.service.prepareManagedTask({ documents: [] })
  expect((await direct('file.write', { ...create, mode: 'replace' })).isError).toBe(true)
  expect((await direct('file.read', source)).structuredContent.result.data.text).toBe('Evening')
  expect(JSON.stringify(await client.list())).toBe(wire)
  expect(client.notifications).not.toContain('notifications/tools/list_changed')
  expect(businessCatalog).not.toHaveBeenCalled()
})

it('returns original receipts for native retries and never repeats a write with an unknown outcome', async () => {
  const f = await fixture()
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect(), execute = vi.spyOn(f.host.agentFiles, 'execute')
  const firstInput = { mode: 'create', path: 'direct.txt', content: 'one write' }
  const first = await client.invoke('file.write', firstInput, 'direct-first', false)
  await f.service.settleManaged()
  const replay = await client.invoke('file.write', firstInput, 'direct-first')
  expect(first.isError).toBe(false)
  expect(replay.structuredContent).toMatchObject({ ticket: first.structuredContent.ticket, replayed: true, result: first.structuredContent.result })
  expect((await client.invoke('file.write', { ...firstInput, content: 'different' }, 'direct-first')).structuredContent.result.code).toBe('operation-payload-mismatch')
  expect(execute).toHaveBeenCalledTimes(1)
  execute.mockRejectedValueOnce(new AgentFileOutcomeUnknown('The original write outcome is unknown'))
  const unknownInput = { mode: 'create', path: 'unknown.txt', content: 'do not rerun' }
  const unknown = await client.invoke('file.write', unknownInput, 'unknown-operation')
  expect(unknown.isError).toBe(true)
  const recovered = await client.invoke('file.write', unknownInput, 'unknown-operation')
  expect(recovered.structuredContent).toMatchObject({ replayed: true, result: unknown.structuredContent.result })
  expect(execute).toHaveBeenCalledTimes(2)
  expect(f.service.managedOperations().map(operation => operation.tool)).toEqual(['file.write', 'file.write'])
  expect(f.events.some(event => (event.data as { toolName?: string }).toolName === 'tools.call')).toBe(false)
  expect(await fs.readFile(path.join(f.workspace, 'direct.txt'), 'utf8')).toBe('one write')
  await expect(fs.stat(path.join(f.workspace, 'unknown.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each(['workspace', 'read-only'] as const)('keeps the %s selection across a foreground switch, including undo and unsaved edits', async permission => {
  const f = await fixture(permission), filename = path.join(f.workspace, 'selected.md')
  const source = 'Morning and Morning', current = source + ' by hand'
  await fs.writeFile(filename, source)
  const { documentId, epoch, revision } = await f.host.open(filename)
  expect(await f.host.internalAPI.dispatch({ documentId, epoch, actor: 'human', operationId: 'signature',
    baseRevision: revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })).toMatchObject({ status: 'applied' })
  const other = await f.host.createGlx(createGlxModel({ title: 'Unrelated' }))
  await f.host.saveGlx(other.documentId, path.join(f.workspace, 'other.glx'))
  const begin = vi.spyOn(f.host.tools, 'beginRun')
  const selected = { from: source.lastIndexOf('Morning'), to: source.length }
  const range = { kind: 'markdown-range' as const, ...selected }
  const reference = { documentId, epoch, revision: revision + 1, writable: [range], selection: [range] }
  await f.service.prepareManagedTask({ documents: [reference] })
  expect(begin.mock.calls[0]![0].documents).toEqual([{ ...reference, writable: permission === 'read-only' ? [] : [range] }])
  f.state.ui = { workspaceId: 'space', activeDocumentId: other.documentId,
    selection: { documentId: other.documentId, targets: [{ kind: 'course-surface', surfaceId: 'start' }] } }
  const client = await f.connect()
  const pathInput = { path: 'selected.md' }
  expect((await client.invoke('file.read', pathInput)).structuredContent.result.data.text).toBe(current)
  expect((await client.invoke('file.write', { ...pathInput, mode: 'replace', content: 'not allowed' })).isError).toBe(true)
  const patch = (position: typeof selected) => client.invoke('file.patch', { ...pathInput, oldText: 'Morning', newText: 'Evening', range: position })
  expect((await patch({ from: 0, to: 7 })).isError).toBe(true)
  const changed = await patch(selected)
  expect(changed.isError, JSON.stringify(changed.structuredContent)).toBe(permission === 'read-only')
  if (permission === 'workspace') {
    const after = await f.host.internalAPI.read(documentId)
    expect(after).toMatchObject({ dirty: true, model: { source: 'Morning and Evening by hand' } })
    expect(await f.host.internalAPI.dispatch({ documentId, epoch, actor: 'human', operationId: 'undo',
      baseRevision: after.revision, mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  }
  expect(await f.host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: current } })
  expect(await fs.readFile(filename, 'utf8')).toBe(source)
  expect((await f.host.internalAPI.read(other.documentId)).dirty).toBe(false)
  await f.host.registry.close(other.documentId)
})

it.each(['inside', 'outside'] as const)('checks the current workspace boundary for a rebound %s target after dropping full access', async location => {
  const f = await fixture('full', undefined, 'codex')
  const filename = path.join(location === 'inside' ? f.workspace : f.directory, 'agenda.html')
  const source = '<!doctype html><h1>Morning</h1>'
  await fs.writeFile(filename, source)
  const { documentId, epoch, revision } = await f.host.open(filename)
  const documents = [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }] }]
  const client = await f.connect()
  const previous = await f.service.prepareManagedTask({ documents })
  await f.service.suspendManaged()
  f.state.permission = 'workspace'
  const current = await f.service.prepareManagedTask({ documents })
  expect(previous.pageTarget).toEqual(expect.any(String))
  expect(current.pageTarget).toEqual(expect.any(String))
  const patch = (target?: string) => client.invoke('file.patch', { target, oldText: 'Morning', newText: 'Evening' })
  expect((await patch(previous.pageTarget)).isError).toBe(true)
  expect((await client.invoke('file.read', { path: filename })).structuredContent.result.data.text).toBe(source)
  expect(f.approvals).toEqual([])

  const result = await patch(current.pageTarget)
  if (location === 'outside') {
    expect.soft(f.approvals).toEqual([expect.objectContaining({ reason: 'outside-workspace', paths: [await fs.realpath(filename)] })])
    expect.soft(result).toMatchObject({ isError: true, structuredContent: { result: { code: 'approval-denied' } } })
    expect.soft(await f.host.internalAPI.read(documentId)).toMatchObject({ revision, dirty: false, undoDepth: 0, model: { source } })
  } else {
    expect(result.isError).toBe(false)
    expect(f.approvals).toEqual([])
    expect(await f.host.internalAPI.read(documentId)).toMatchObject({ revision: revision + 1, dirty: true, undoDepth: 1,
      model: { source: source.replace('Morning', 'Evening') } })
  }
  expect(await fs.readFile(filename, 'utf8')).toBe(source)
})

it('keeps one original confirmation for outside writes and cancels preparation before a late run can be used', async () => {
  const f = await fixture()
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect(), outside = path.join(f.directory, 'outside.txt')
  const denied = await client.invoke('file.write', { mode: 'create', path: outside, content: 'outside' })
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
  await expect(client.invoke('file.write', { mode: 'create', path: 'late.txt', content: 'forbidden' })).rejects.toThrow('没有活动任务')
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

it('locates the current author source precisely while keeping hand edits, continuation cursors and raw reads', async () => {
  const f = await fixture(), name = 'coast.html', filename = path.join(f.workspace, name)
  const source = '<!doctype html><html><body>\n<a id="label">Rural Harbour</a>\n'
    + '<script>/*' + 'In a distant harbour. '.repeat(1500) + '*/\nfunction depart(){return "4 pm"}</script>\n</body></html>'
  const disk = patchHtmlAuthoringRecords(source, {
    label: { kind: 'text', binding: { kind: 'dom', textIndex: 0, baseline: 'Rural Harbour',
      path: [{ tag: 'body', index: 0 }, { tag: 'a', index: 0, attributes: { id: 'label' } }] },
    overrides: { text: 'Green Quay', style: { color: 'red' }, geometry: { translateX: 11 } } },
  })
  await fs.writeFile(filename, disk)
  const { documentId, epoch, revision } = await f.host.open(filename)
  await f.service.prepareManagedTask({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const client = await f.connect()
  const call = (tool: string, input: Record<string, unknown> = {}) => client.invoke(tool, { path: name, ...input })
  const first = await call('file.read', { limit: 100 })
  expect(first.isError).toBe(false)
  const read = first.structuredContent.result.data
  expect(first.content).toEqual([])
  // A direct edit now changes the actual HTML and offsets. No hidden replay
  // layer should be needed to search for the author's rendered wording.
  expect(disk).toContain('Green Quay')
  expect(disk).toMatch(/color:\s*red/)
  expect(disk).toMatch(/translate:\s*11px/)
  expect(disk).not.toContain('Rural Harbour')
  expect(read).toMatchObject({ text: disk.slice(0, 100), offset: 0, view: 'author', truncated: true })
  expect((await call('file.grep', { query: 'Rural Harbour' })).structuredContent.result.data.matches).toHaveLength(0)
  expect((await call('file.grep', { query: 'Green Quay' })).structuredContent.result.data.matches).toMatchObject([
    { offset: disk.indexOf('Green Quay') }])
  expect(read.nextCursor).toEqual(expect.any(String))
  const page = await call('file.read', { cursor: read.nextCursor, limit: 100 })
  expect(page.structuredContent.result.data).toMatchObject({ offset: 100, version: read.version, text: disk.slice(100, 200) })
  const lookup = await call('file.grep', { query: 'function depart' })
  const [hit] = lookup.structuredContent.result.data.matches
  expect(hit).toMatchObject({ version: read.version, view: 'author', offset: disk.indexOf('function depart') })
  const { offset } = hit
  const segment = (await call('file.read', { offset, limit: 31 })).structuredContent.result.data
  expect(segment).toMatchObject({ view: 'author', version: read.version, text: disk.slice(offset, offset + 31) })
  const rawOffset = disk.lastIndexOf('function depart')
  expect((await call('file.read', { view: 'raw', offset: rawOffset, limit: 31 })).structuredContent.result.data)
    .toMatchObject({ view: 'raw', version: read.version, text: disk.slice(rawOffset, rawOffset + 31) })
  expect((await call('file.patch', { oldText: '4 pm', newText: '5 pm' })).structuredContent.result.data.status).toBe('applied')
  expect((await call('file.read', { offset, limit: 31 })).structuredContent.result.data.text).toContain('5 pm')
  expect((await f.host.internalAPI.read(documentId)).model).toMatchObject({ source: disk.replace('4 pm', '5 pm') })
  expect(await fs.readFile(filename, 'utf8')).toBe(disk)
  expect(Buffer.byteLength(JSON.stringify([first, lookup]))).toBeLessThan(Buffer.byteLength(source.slice(0, 4000)))
})

it('returns two saved-page views, step changes and the actual missing target in one managed check', async () => {
  const path = 'trip.html', pictures: number[] = [], hits: string[] = []
  const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: 'green' } })
    .png({ compressionLevel: 0 }).toBuffer()
  const originals = [await png(1280, 800), await png(390, 844)]
  const viewport = { width: 390, height: 1500 }
  let current = { width: 0, height: 0 }
  const f = await fixture('workspace', {
    async execute(_, doc, action) {
      const input = action.input as { viewport?: typeof viewport; detail?: string; handle?: string }
      if (input.viewport) current = input.viewport
      const capture = input.viewport && input.detail !== 'state'
      if (capture) pictures.push(current.width)
      if (action.name === 'html.click') hits.push(input.handle!)
      const text = ['出发', '到达了第 2 站', '旅程结束'][hits.length]!
      const label = ['出发', '下一站 →', '重来'][hits.length]!
      return { identity: doc, readyState: 'complete', errors: [], structure: [text],
        viewport: current,
        elements: current.height < 1500 ? [] : [{ handle: label, tag: 'button', role: '', label, text: label }],
        ...(capture && { image: { resourceId: 'view-' + current.width, mimeType: 'image/png' } }),
        ...(action.name === 'html.click' && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
    },
    async readResource(_, id) { return { bytes: originals[id === 'view-1280' ? 0 : 1]!, mimeType: 'image/png' } },
  }, 'codex')
  await f.service.prepareManagedTask({ documents: [] })
  const client = await f.connect()
  await client.invoke('file.write', { path, mode: 'create', content: '<!doctype html><title>Trip</title>' })
  const click = (label: string) => ({ action: 'click', target: { label } })
  const input = { path, detail: 'review', viewport, steps: [click('出发'), click('下一站')] }
  const schema = (await client.list()).find(tool => tool.name === 'view.check')!.inputSchema
  expect(new AjvJsonSchemaValidator().getValidator(schema)(input).valid).toBe(true)
  const result = await client.invoke('view.check', input, 'trip')
  expect(result.content.map(item => item.type)).toEqual(['text', 'image', 'image'])
  const data = JSON.parse(result.content[0]!.text!).result.data
  for (const [i, block] of result.content.slice(1).entries()) {
    expect(block.mimeType).toBe('image/webp')
    const bytes = Buffer.from(block.data!, 'base64')
    const { width, height, format } = await sharp(bytes).metadata()
    expect(format).toBe('webp')
    expect(Math.max(width!, height!)).toBe(768)
    const frame = data.modelImages[i]
    expect(frame).toMatchObject({ width, height, byteLength: bytes.length, mimeType: 'image/webp' })
    const original = await client.invoke(frame.originalRead.tool, frame.originalRead.input)
    expect(original.content.find(item => item.type === 'image')).toMatchObject({
      mimeType: 'image/png', data: originals[i]!.toString('base64'),
    })
  }
  expect(data).toMatchObject({
    desktop: { viewport: { width: 1280, height: 800 } }, mobile: { viewport: { width: 390, height: 844 } },
    interaction: { observationStep: 0, steps: [{ viewport, changes: { appeared: ['到达了第 2 站', '下一站 →'] } },
      { code: 'view-check-target-missing' }] }, availableTargets: [{ label: '下一站 →', role: 'button' }],
  })
  await client.invoke('view.check', input, 'trip')
  expect(pictures).toEqual([1280, 390])
  expect(hits).toEqual(['出发'])
  const follow = await client.invoke('view.check', { path, detail: 'state', steps: [
    { ...click('下一站 →'), expect: { text: '结束' } }, click('重来')] })
  expect(follow.structuredContent.result.data.check.steps).toMatchObject([{
    expectation: { status: 'unverified' }, changes: { appeared: ['旅程结束', '重来'] },
  }])
  expect(hits).toEqual(['出发', '下一站 →'])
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
  const initial = await f.service.prepareManagedTask({ documents: [] })
  if (agentId === 'codex') {
    expect(initial.capabilityContext).toContain('view.observe({path,viewport})')
    expect(initial.capabilityContext).toContain('view.check({path,steps,detail:"review"})')
    expect(initial.capabilityContext).toContain('text(block.text)')
    expect(initial.capabilityContext).toContain('image(block)')
  } else expect(initial.capabilityContext).toBe('')
  const client = await f.connect()
  const frozenTools = await client.list()
  expect(frozenTools.map(tool => tool.name)).toEqual(expect.arrayContaining(['view.observe', 'view.check', 'file.read']))
  const created = await client.invoke('file.write', { path: name, mode: 'create', content: '<!doctype html><title>Coast</title>' })
  expect(created.isError).toBe(false)
  expect(captures).toBe(0)
  const observe = (input = {}) => client.invoke('view.observe', { path: name, ...input })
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
  expect(frame).not.toHaveProperty('_meta')
  expect(await sharp(Buffer.from(frame.data!, 'base64')).metadata()).toMatchObject(viewport)
  if (!agentId) expect(reply.content.map(item => item.type)).toEqual(['image'])
  else expect(reply.content.filter(item => item.type === 'text')).toHaveLength(1)
  expect(result.data).toMatchObject({ diagnostics: ['possible overlap'], generation: 1, image: { resourceId: 'frame-1' },
    modelImage: { ...viewport, mimeType: 'image/webp', originalRead: {
      tool: 'file.read', input: { source: 'operation', ticket: expect.any(String), keys: ['images', 0] },
    } } })
  expect(result.data.elements.at(-1)).toMatchObject({ handle: '1-19', tag: 'button', text: 'Depart 19' })
  const { tool, input } = result.data.modelImage.originalRead
  const original = await client.invoke(tool, input)
  expect(original.content.find(c => c.type === 'image')).toMatchObject({ mimeType: 'image/png', data: bytes.toString('base64') })
  expect(original.content.find(c => c.type === 'image')).not.toHaveProperty('_meta')
  expect(captures).toBe(1)
  const high = await observe({ detail: 'high' })
  expect(high.content.find(c => c.type === 'image')?.mimeType).toBe('image/png')
  expect(high.content.find(c => c.type === 'image')).not.toHaveProperty('_meta')
  expect(wireResult(high).data.elements[0]).toMatchObject({ label: 'Depart 0', handle: '2-0', editable: false })
  const state = await observe({ detail: 'state' })
  expect(state.content.some(c => c.type === 'image')).toBe(false)
  expect(state.structuredContent.result.data.generation).toBe(3)
  const reread = state.structuredContent.result.data.fullObservationSource.read
  expect(reread).toMatchObject({ tool: 'file.read', input: { source: 'operation', ticket: state.structuredContent.ticket, keys: ['data'] } })
  const low = await observe({ detail: 'low' })
  const lowFrame = CallToolResultSchema.parse(low).content.find(c => c.type === 'image')
  expect(lowFrame?.mimeType).toBe('image/png')
  if (agentId === 'codex') expect(lowFrame?._meta).toEqual({ 'codex/imageDetail': 'low' })
  else expect(lowFrame).not.toHaveProperty('_meta')
  const frozen = await client.invoke(reread.tool, reread.input)
  expect(frozen.structuredContent.result.data.value.elements.at(-1)).toMatchObject({
    handle: '3-19', label: 'Depart 19', editable: false, rect: { x: 1.25, y: 760, width: 120, height: 32 },
  })
  expect(frozen.content.some(c => c.type === 'image')).toBe(false)
  const prior = await client.invoke(tool, input)
  expect(wireResult(prior).data.value.resourceId).toBe('frame-1')
  await f.service.suspendManaged()
  const { documentId, epoch, revision } = await f.host.open(path.join(f.workspace, name))
  const next = await f.service.prepareManagedTask({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(next.capabilityContext).toBe('')
  const expired = await client.invoke(tool, input)
  expect(expired.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-operation' })
  expect(expired.content.some(c => c.type === 'image')).toBe(false)
  const expiredState = await client.invoke(reread.tool, reread.input)
  expect(expiredState.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-operation' })
  expect(captures).toBe(4)
  expect(await client.list()).toEqual(frozenTools)
  expect(client.notifications).not.toContain('notifications/tools/list_changed')
})
