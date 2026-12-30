// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService, type ExternalMcpServiceOptions } from '../../src/main/workbench/external/ExternalMcpService'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { ResidentMcpCall } from '../../src/main/workbench/external/ResidentMcpServer'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const call = (name: string, args: Record<string, unknown> = {}): ResidentMcpCall => ({ requestId: 1, method: 'tools/call',
  params: { name, arguments: args }, delivery: Promise.resolve(true), notify: () => undefined })
type Reply = { isError: boolean; structuredContent: { ticket?: string; result: any } }

async function fixture(channel: 'managed' | 'external' = 'managed', services?: (host: DocumentHostService) => HostToolServices,
  confirm: ExternalMcpServiceOptions['confirm'] = async () => { throw new Error('No approval expected inside workspace') }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'acp-real-host-catalog-'))
  cleanups.push(async () => { await fs.rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) })
  const workspace = path.join(directory, 'workspace')
  await fs.mkdir(workspace)
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const deliveries = new DocumentDeliveryService({
    documents: { read: id => host.registry.get(id).drain(), saveWithFact: (...args) => host.saveWithFact(...args),
      lookupSave: (...args) => host.lookupSave(...args),
      withFileLease: (id, work) => host.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'deliveries')),
    authorize: async () => {},
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: async () => { throw new Error('No export requested') },
    writer: { writeNew: async () => { throw new Error('No export requested') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries, ...services?.(host) })
  const conversations = new ConversationStore({ directory: path.join(directory, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath: await fs.realpath(workspace), managed: false, authorization: 'user-selected' })
  const conversation = await conversations.createConversation({ workspaceId: 'space', conversationId: 'managed' })
  let permission: 'read-only' | 'workspace' = 'read-only'
  const service = new ExternalMcpService({
    settings: { read: async () => ({ enabled: true, port: 0, permission, closeAction: 'ask' }), update: async () => { throw new Error('No global settings writes') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: value => fs.realpath(value), uiState: async () => ({ workspaceId: 'space' }),
    appendEvent: async () => undefined, confirm,
    transportToken: 'test-private-token', managedConversation: channel === 'managed'
      ? { workspaceId: 'space', conversationId: conversation.conversationId, linkRun: async () => conversation.conversationId,
          readHandoff: async input => ({ section: input.section, instructions: [] }) } : undefined,
  })
  cleanups.push(async () => {
    await service.close()
    await host.settleSaveObservations()
    for (const item of host.registry.listIdentities()) if (host.registry.get(item.documentId).glx)
      await host.registry.close(item.documentId, { discardDirty: true })
  })
  await service.start()
  const { sessionId } = await service.initialize({ name: 'actual-managed-host', version: '1', structuredContent: true })
  const invoke = async (name: string, input: Record<string, unknown> = {}, delivery = Promise.resolve(true)) =>
    await service.request(sessionId, { ...call(name, input), delivery }) as Reply
  return { service, sessionId, invoke, host, workspace, allowWrites: () => { permission = 'workspace' } }
}

it('rejects undeclared web and image variants before local dispatch and keeps artifact path approval', async () => {
  const unused = vi.fn(async (): Promise<never> => { throw new Error('Unexpected external action') })
  const deny = vi.fn(async () => false)
  const { service, sessionId, invoke, host, workspace, allowWrites } = await fixture('managed', owner => ({
    web: { search: unused, open: unused },
    images: { selection: unused, run: unused, read: unused, stop: unused, readResource: unused },
    artifacts: { lookup: unused, save: unused, preflight: ({ grant, destination }) => owner.artifactDeliveries.preflight({
      workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination }) },
  }), deny)
  const list = ListToolsResultSchema.parse(await service.request(sessionId, { ...call(''), method: 'tools/list' })).tools
  const validator = new AjvJsonSchemaValidator()
  const execute = vi.spyOn(host.tools, 'executeOrdinary')
  const preflight = vi.spyOn(host.agentFiles, 'preflightMutation')
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  for (const [name, input] of [
    ['file.grep', { source: 'web', query: 'weather' }],
    ['file.read', { source: 'web', url: 'https://example.org' }],
    ['file.write', { mode: 'create', kind: 'image', prompt: 'sunrise' }],
    ['file.write', { mode: 'create', kind: 'image', prompt: 'sunrise', references: ['r1'] }],
  ] as const) {
    const schema = list.find(tool => tool.name === name)!.inputSchema
    expect(validator.getValidator(schema)(input).valid).toBe(false)
    expect((await invoke(name, input)).structuredContent.result).toMatchObject({ kind: 'error', code: 'unsupported-tool' })
  }
  expect(preflight).not.toHaveBeenCalled()
  expect(deny).not.toHaveBeenCalled()
  const destination = path.resolve(workspace, '..', 'outside.png')
  const result = await invoke('file.save', { source: 'r1', destination })
  expect(result.structuredContent.result).toMatchObject({ kind: 'error', code: 'approval-denied' })
  expect(deny).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'outside-workspace', paths: [destination] }))
  expect(execute).not.toHaveBeenCalled()
  expect(unused).not.toHaveBeenCalled()
})

it('omits an identical draft echo while the same operation ticket retains its full receipt', async () => {
  const { service, invoke, allowWrites } = await fixture()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  const content = 'One fresh paragraph'
  const created = await invoke('file.write', { mode: 'create', kind: 'text', content })
  expect(created.isError, JSON.stringify(created)).toBe(false)
  expect(JSON.stringify(created)).not.toContain(content)
  expect(created.structuredContent.result.data.text).toMatchObject({ inputPrefixChars: content.length })
  const receipt = await invoke('file.read', { source: 'operation', ticket: created.structuredContent.ticket,
    keys: ['data', 'text', 'content'] })
  expect(receipt.structuredContent.result.data.value).toBe(content)
})

it('reads the pinned unsaved Excel cell through managed read-only file.read without saving the draft', async () => {
  const { service, invoke, host, workspace } = await fixture()
  const filename = path.join(workspace, '报价.xlsx')
  const target = { sheet: '预算', cell: 'B2' }, focus = { sheet: target.sheet, range: target.cell }
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: target.sheet, rows: [['项目', '费用'], ['门票', 80]] }] })
  await fs.writeFile(filename, book.bytes)
  const office = new OfficeFileService(host)
  await office.edit(await office.bindWorking(filename, true), { operation: 'edit', format: 'xlsx',
    edits: [{ ...target, value: 125 }] }, { actor: 'human' })
  const draft = await office.bindWorking(filename)
  await service.prepareManagedTask({ documents: [], fileContext: {
    openFiles: [{ ...draft, name: '报价.xlsx', format: 'xlsx', active: true, focus: { ...focus, range: 'A2' } }],
    references: [{ ...draft, scope: 'range', pinned: true, focus }],
  } })
  const read = await invoke('file.read', { path: filename })
  expect(read.isError, JSON.stringify(read.structuredContent.result)).toBe(false)
  expect((await office.bindWorking(filename)).fileVersion).toBe(draft.fileVersion)
  expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject({
    sheets: [{ cells: expect.arrayContaining([expect.objectContaining({ cell: 'B2', value: 80 })]) }],
  })
  expect(read.structuredContent.result.data).toMatchObject({
    path: filename, focus, writable: false, binding: { fileVersion: draft.fileVersion },
    object: { target, xml: expect.stringContaining('>125<') },
  })
})

it('uses the already bound page directly through MCP, renewing handles and protecting unsaved edits', async () => {
  const { service, sessionId, invoke, host, workspace, allowWrites } = await fixture()
  const list = async () => ListToolsResultSchema.parse(await service.request(sessionId, { ...call(''), method: 'tools/list' })).tools
  const idle = await list()
  const file = path.join(workspace, 'events.html'), original = '<!doctype html><title>Morning</title><p>Original</p>'
  await fs.writeFile(file, original)
  const { documentId, epoch, revision } = await host.open(file)
  const human = original.replace('Original', 'Hand edit')
  await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const documents = [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' as const }] }]
  const read = await service.prepareManagedTask({ documents })
  expect(read.pageTarget).toBeTruthy()
  const opened = (await invoke('file.read', { path: 'events.html', detail: 'object', limit: 12 })).structuredContent.result.data
  expect(opened).toMatchObject({ offset: 0, text: human.slice(0, 12), target: expect.any(String), nextCursor: expect.any(String) })
  const rest = (await invoke('file.read', { path: 'events.html', cursor: opened.nextCursor })).structuredContent.result.data
  expect(rest).toMatchObject({ version: opened.version, offset: 12, text: human.slice(12) })
  expect((await invoke('file.save', { target: read.pageTarget })).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe(original)
  await service.suspendManaged()
  allowWrites()
  const edit = await service.prepareManagedTask({ documents })
  expect(edit.pageTarget).toBeTruthy()
  expect(edit.pageTarget).not.toEqual(read.pageTarget)
  expect(await list()).toEqual(idle)
  expect(edit.capabilityContext).toBe('')
  expect(idle.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.grep', 'file.patch', 'file.save']))
  expect((await invoke('file.save', { target: read.pageTarget })).isError).toBe(true)
  const change = await invoke('file.patch', { path: 'events.html', oldText: 'Morning', newText: 'Evening' })
  expect(change.isError, JSON.stringify(change.structuredContent)).toBe(false)
  const saved = await invoke('file.save', { target: edit.pageTarget })
  expect(saved.isError, JSON.stringify(saved.structuredContent)).toBe(false)
  expect(await fs.readFile(file, 'utf8')).toBe(human.replace('Morning', 'Evening'))
  await service.suspendManaged()
  expect((await service.prepareManagedTask({ documents: [] })).pageTarget).toBeUndefined()
})

it.each(['same', 'external', 'dirty'])('reads the effective version of a just-written page through the same cursor (%s)', async mode => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  const name = 'show.html', file = path.join(workspace, name)
  const content = '<!doctype html><body>Morning</body>', current = content.replace('Morning', 'Evening')
  const run = async (tool: string, input: Record<string, unknown>) => (await invoke(tool, input)).structuredContent.result.data
  expect(await run('file.write', { path: name, mode: 'create', content })).toMatchObject({ saved: true })
  if (mode === 'external') await fs.writeFile(file, current)
  if (mode === 'dirty') {
    const { documentId, epoch, revision } = await host.open(file)
    await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  }
  const first = await run('file.read', { path: name, limit: 15 })
  expect(first).toMatchObject({ offset: 0, text: content.slice(0, 15), truncated: true, nextCursor: expect.any(String) })
  const rest = await run('file.read', { path: name, cursor: first.nextCursor })
  expect(rest).toMatchObject({ offset: 15, version: first.version, truncated: false })
  expect(first.text + rest.text).toBe(mode === 'same' ? content : current)
  expect(await fs.readFile(file, 'utf8')).toBe(mode === 'external' ? current : content)
})

it.each(['excerpt', 'whole'])('protects between-turn changes on rewrite after a managed %s read', async mode => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  const name = 'show.html', file = path.join(workspace, name)
  const original = '<!doctype html><body><h1>Morning</h1><p>Old</p></body>'
  await fs.writeFile(file, original)
  const { documentId, epoch, revision } = await host.open(file)
  const human = original.replace('Old', 'By hand')
  await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const task = await service.prepareManagedTask({ pageBeforeChanges: original,
    documents: [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }] })
  expect(JSON.stringify(task)).not.toContain('Morning')
  // A consultation in between must not acknowledge a whole-file read.
  await service.suspendManaged()
  await service.prepareManagedTask({ documents: [{ documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' }] }] })
  const read = await invoke('file.read', { path: name, ...(mode === 'excerpt' && { limit: 12 }) })
  expect(read.structuredContent.result.data.text).toBe(mode === 'excerpt' ? human.slice(0, 12) : human)
  const result = await invoke('file.write', { path: name, mode: 'replace', content: original.replace('Morning', 'Evening') })
  expect(result.isError, JSON.stringify(result.structuredContent)).toBe(false)
  expect(host.registry.get(documentId).read().model).toMatchObject({
    source: (mode === 'excerpt' ? human : original).replace('Morning', 'Evening'),
  })
})

it.each(['unseen', 'excerpt', 'bounded', 'lost', 'late', 'whole'])('preserves a concurrent edit unless the author received the new source (%s)', async mode => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  const name = 'meeting.html', file = path.join(workspace, name)
  const original = '<!doctype html><body><h1>Morning</h1>' + (mode === 'bounded' ? '展'.repeat(7930) : '') + '<p>Old</p></body>'
  await fs.writeFile(file, original)
  const { documentId, epoch, revision } = await host.open(file)
  await service.prepareManagedTask({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const human = original.replace('Old', 'New')
  const edited = await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect(edited.status).toBe('applied')
  let acknowledge: ((delivered: boolean) => void) | undefined
  if (mode !== 'unseen') {
    const read = await invoke('file.read', { path: name, ...(mode === 'excerpt' && { offset: 1, limit: 10 }) },
      mode === 'late' ? new Promise(resolve => { acknowledge = resolve }) : Promise.resolve(mode !== 'lost'))
    expect(read.isError).toBe(false)
    expect(read.structuredContent.result.data.text === human).toBe(['whole', 'lost', 'late'].includes(mode))
  }
  const desired = original.replace('Morning', 'Evening')
  const pending = invoke('file.write', { path: name, mode: 'replace', content: desired })
  acknowledge?.(true)
  const written = await pending
  expect(written.isError, JSON.stringify(written.structuredContent)).toBe(false)
  const current = await host.internalAPI.read(documentId)
  expect(current.model.kind === 'text' && current.model.source.slice(-30)).toBe((mode === 'whole' ? desired : desired.replace('Old', 'New')).slice(-30))
  expect(current.dirty).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe(original)
})

it.each(['closed', 'opened', 'patch', 'lost'])('protects an external disk edit until the revised source is received (%s)', async mode => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  const name = 'notices.js', file = path.join(workspace, name)
  const original = 'const time = "Morning";\nconst title = "Old";'
  const run = (tool: string, input = {}, delivered = true) =>
    invoke(tool, { path: name, ...input }, Promise.resolve(delivered))
  await fs.writeFile(file, original)
  expect((await run('file.read')).structuredContent.result.data.text).toBe(original)
  let external = original.replace('Old', 'New')
  await fs.writeFile(file, external)
  if (mode === 'patch') {
    expect((await run('file.patch', { oldText: 'Morning', newText: 'Afternoon' })).isError).toBe(false)
    external = external.replace('Morning', 'Afternoon')
  }
  if (mode === 'lost') await run('file.read', {}, false)
  if (mode === 'opened') await host.open(file)
  expect((await run('file.read', { offset: external.indexOf('New') })).structuredContent.result.data.text).toBe('New";')
  const write = (content: string) => run('file.write', { mode: 'replace', content })
  expect((await write(original.replace('Morning', 'Evening'))).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe(external)
  if (mode === 'opened') expect(host.registry.findOpenFile(file)!.read().dirty).toBe(false)
  expect((await run('file.read')).structuredContent.result.data.text).toBe(external)
  const next = external.replace(/Morning|Afternoon/, 'Evening')
  expect((await write(next)).isError).toBe(false)
  if (mode === 'opened') expect(host.registry.findOpenFile(file)!.read().model).toMatchObject({ source: next })
  else expect(await fs.readFile(file, 'utf8')).toBe(next)
})

it('continues consecutive disk writes and patches on opening, preserving later unsaved edits', async () => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  const name = 'draft.html', file = path.join(workspace, name)
  const original = '<!doctype html><h1>Morning</h1><p>Old</p>'
  const run = async (tool: string, input = {}) => {
    const reply = await invoke(tool, { path: name, ...input })
    expect(reply.isError, JSON.stringify(reply.structuredContent)).toBe(false)
    return reply.structuredContent.result.data
  }
  await run('file.write', { mode: 'create', content: original })
  await run('file.patch', { oldText: 'Morning', newText: 'Noon' })
  await run('file.patch', { oldText: 'Noon', newText: 'Evening' })
  await run('file.write', { mode: 'replace', content: original.replace('Morning', 'Night') })
  await host.open(file)
  expect((await run('file.read', { limit: 12 })).text).toBe(original.slice(0, 12))
  const doc = host.registry.findOpenFile(file)!
  const { documentId, epoch, revision } = doc.readIdentity()
  const human = original.replace('Morning', 'Night').replace('Old', 'New')
  expect((await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })).status).toBe('applied')
  await run('file.patch', { oldText: 'Night', newText: 'Late' })
  await run('file.write', { mode: 'replace', content: original.replace('Morning', 'Midnight') })
  expect(doc.read().model).toMatchObject({ source: human.replace('Night', 'Midnight') })
  expect(await fs.readFile(file, 'utf8')).toBe(original.replace('Morning', 'Night'))
  await service.suspendManaged()
  const task = await service.prepareManagedTask({ documents: [{ documentId, epoch, revision: doc.readIdentity().revision,
    writable: [{ kind: 'document' }] }] })
  expect(task.pageTarget).toBeTruthy()
  expect((await invoke('file.save', { target: task.pageTarget })).isError).toBe(false)
  await run('file.patch', { oldText: 'Midnight', newText: 'Dawn' })
  expect(doc.read().model).toMatchObject({ source: human.replace('Night', 'Dawn') })
  expect(await fs.readFile(file, 'utf8')).toBe(human.replace('Night', 'Midnight'))
})

it.each([
  ['theme.css', '.card{color:#fababc;left:10px}', '#fababc', '#00babc', '#faba55'],
  ['quiz.ts', 'const left: number = -20; const top = 10', '-20', '-80', '20'],
])('does not invent a third value in %s after an unsaved edit to one value', async (name, original, before, mine, theirs) => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  const file = path.join(workspace, name)
  await fs.writeFile(file, original)
  await service.prepareManagedTask({ documents: [] })
  await host.open(file)
  expect((await invoke('file.read', { path: name })).isError).toBe(false)
  const doc = host.registry.findOpenFile(file)!
  const { documentId, epoch, revision } = doc.readIdentity()
  const human = original.replace(before, mine)
  const edited = await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect(edited.status).toBe('applied')
  const write = (content: string) => invoke('file.write', { path: name, mode: 'replace', content })
  expect((await write(original.replace(before, theirs))).isError).toBe(true)
  expect(doc.read().model).toMatchObject({ source: human })
  expect((await write(original.replace('10', '16'))).isError).toBe(false)
  expect(doc.read().model).toMatchObject({ source: human.replace('10', '16') })
  expect(await fs.readFile(file, 'utf8')).toBe(original)
})

it('keeps edits made after the first read across later patches and rewrites without adopting another author’s changes', async () => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  const name = 'notice.html', file = path.join(workspace, name)
  const original = '<!doctype html><h1>Morning</h1><p>Old</p>'
  await fs.writeFile(file, original)
  await service.prepareManagedTask({ documents: [] })
  await host.open(file)
  const preview = () => invoke('file.read', { path: name, limit: 12 })
  expect((await preview()).structuredContent.result.data.text).toBe(original.slice(0, 12))
  const doc = host.registry.findOpenFile(file)!
  const { documentId, epoch, revision } = doc.readIdentity()
  const human = original.replace('Old', 'New')
  const edited = await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect(edited.status).toBe('applied')
  expect((await preview()).structuredContent.result.data.text).toBe(human.slice(0, 12))
  const change = await invoke('file.patch', { path: name, oldText: 'Morning', newText: 'Evening' })
  expect(change.isError).toBe(false)
  const write = (content: string) => invoke('file.write', { path: name, mode: 'replace', content })
  const next = original.replace('Morning', 'Night')
  expect((await write(next)).isError).toBe(false)
  expect((await write(next.replace('Night', 'Noon'))).isError).toBe(false)
  expect((await write(next.replace('Old', 'Gone'))).isError).toBe(true)
  expect(doc.read().model).toMatchObject({ source: human.replace('Morning', 'Noon') })
  expect(await fs.readFile(file, 'utf8')).toBe(original)
})

it('reads authorized handoff facts through the frozen file schema and loses access on revocation', async () => {
  const { service, sessionId, invoke, workspace, allowWrites } = await fixture()
  const list = async () => ListToolsResultSchema.parse(await service.request(sessionId, { ...call(''), method: 'tools/list' })).tools
  const frozen = await list()
  const file = frozen.find(tool => tool.name === 'file.read')!
  const request = { source: 'handoff', section: 'instructions' }
  expect(new AjvJsonSchemaValidator().getValidator(file.inputSchema)(request).valid).toBe(true)
  expect(frozen.map(tool => tool.name)).not.toContain('handoff.read')
  const write = () => invoke('file.write', { mode: 'create', path: 'revoked.txt', content: 'forbidden' })
  await expect(write()).rejects.toThrow('没有活动任务')
  await service.prepareManagedTask({ documents: [] })
  const facts = await invoke(file.name, request)
  expect(facts.structuredContent.result.data).toEqual({ section: 'instructions', instructions: [] })
  expect((await invoke('handoff.read', { section: 'instructions' })).isError).toBe(true)
  await service.suspendManaged()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  await service.revokeManaged()
  await expect(invoke(file.name, request)).rejects.toThrow('没有活动任务')
  await service.settleManaged()
  expect(await list()).toEqual(frozen)
  await expect(write()).rejects.toThrow('没有活动任务')
  await expect(fs.stat(path.join(workspace, 'revoked.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('retains professional GLX discovery, editing and delivery on the independent MCP connection', async () => {
  const { service, sessionId, invoke, host, workspace } = await fixture('external')
  const initial = await host.createGlx(createGlxModel({ title: 'Before' }))
  const filename = path.join(workspace, 'lesson.glx')
  await host.saveGlx(initial.documentId, filename)
  const before = await fs.readFile(filename)
  const catalog = ListToolsResultSchema.parse(await service.request(sessionId, { ...call(''), method: 'tools/list' }))
  expect(catalog.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['tools.load', 'tools.call']))
  expect(catalog.tools.find(tool => tool.name === 'tools.call')!.annotations?.readOnlyHint).not.toBe(true)
  const readOnlyOpen = await invoke('file.open', { path: 'lesson.glx' })
  expect(readOnlyOpen.isError).toBe(false)
  expect(readOnlyOpen.structuredContent.result.data.writable).toBe(false)
  const readTarget = readOnlyOpen.structuredContent.result.data.target
  const readProject = (project: string) => invoke('file.read', { source: 'project', project, section: 'deck' })
  const first = await readProject(readTarget)
  expect(first.isError, JSON.stringify(first.structuredContent.result)).toBe(false)
  expect(JSON.stringify(first.structuredContent.result.data)).toContain('Before')
  const readOnlyBefore = await host.internalAPI.read(initial.documentId)
  const change = { operationId: 'rename-page', expectedRevision: readOnlyBefore.revision,
    operations: [{ op: 'page.update', pageId: 'start', patch: { title: 'Workspace edit' } }] }
  expect((await invoke('project.edit', change)).isError).toBe(true)
  expect((await invoke('tools.call', { name: 'project.edit', input: change })).isError).toBe(true)
  expect((await invoke('file.save', { target: readTarget })).isError).toBe(true)
  expect((await invoke('file.write', { mode: 'create', path: 'readonly.txt', content: 'forbidden' })).isError).toBe(true)
  expect(await host.internalAPI.read(initial.documentId)).toEqual(readOnlyBefore)
  expect(await fs.readFile(filename)).toEqual(before)
  await expect(fs.stat(path.join(workspace, 'readonly.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

  await service.configureSession(sessionId, 'workspace')
  const discovery = await invoke('tools.load', { names: ['file.write'] })
  const definitions = ListToolsResultSchema.parse({ tools: discovery.structuredContent.result.data.tools })
  const create = new AjvJsonSchemaValidator().getValidator(definitions.tools.find(tool => tool.name === 'file.write')!.inputSchema)
  const draft = { mode: 'create', path: 'new-lesson.glx', kind: 'glx-v2', content: '' }
  expect(create(draft).valid).toBe(true)
  expect(create({ ...draft, kind: 'unknown' }).valid).toBe(false)
  const made = await invoke('tools.call', { name: 'file.write', input: draft })
  expect(made.isError, JSON.stringify(made.structuredContent.result)).toBe(false)
  const sibling = made.structuredContent.result.data.target
  const siblingDeck = await readProject(sibling)
  expect(siblingDeck.isError).toBe(false)
  const opened = await invoke('file.open', { path: 'lesson.glx' })
  expect(opened.isError).toBe(false)
  expect(opened.structuredContent.result.data.writable).toBe(true)
  const target = opened.structuredContent.result.data.target
  expect((await readProject(readTarget)).isError).toBe(true) // Old read-only run did not acquire a new grant.
  expect((await readProject(target)).isError).toBe(false)
  const loaded = await invoke('tools.load', { names: ['project.edit'] })
  const edit = { ...change, project: target }
  const { tools } = ListToolsResultSchema.parse({ tools: loaded.structuredContent.result.data.tools })
  expect(tools).toMatchObject([{ name: 'project.edit', inputSchema: { properties: { project: expect.any(Object) } } }])
  expect(new AjvJsonSchemaValidator().getValidator(tools[0].inputSchema)(edit).valid).toBe(true)
  expect((await invoke('project.edit', change)).structuredContent.result).toMatchObject({ kind: 'error', code: 'target-required' })
  const applied = await invoke('project.edit', edit)
  expect(applied.isError, JSON.stringify(applied.structuredContent.result)).toBe(false)
  expect(applied.structuredContent.result).toMatchObject({ kind: 'read', data: { status: 'applied', documentId: initial.documentId } })
  expect((await host.internalAPI.read(initial.documentId)).dirty).toBe(true)
  expect((await readProject(sibling)).structuredContent.result.data).toMatchObject({
    revision: siblingDeck.structuredContent.result.data.revision, content: siblingDeck.structuredContent.result.data.content,
  })
  const saved = await invoke('file.save', { target })
  expect(saved.isError, JSON.stringify(saved.structuredContent.result)).toBe(false)
  expect(saved.structuredContent.result).toMatchObject({ kind: 'read', data: { status: 'saved', dirty: false } })
  expect((await host.internalAPI.read(initial.documentId)).dirty).toBe(false)
  expect(await fs.readFile(filename)).not.toEqual(before)
  const savedBytes = await fs.readFile(filename)
  await service.stopSession(sessionId)
  await expect(invoke('project.edit', change)).rejects.toThrow('停止')
  expect(await fs.readFile(filename)).toEqual(savedBytes)
  await host.registry.close(initial.documentId)
  expect(modelToProjectData((await host.open(filename)).model).deck.pages[0].title).toBe('Workspace edit')
})

