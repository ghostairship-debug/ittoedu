// @vitest-environment node
import { afterEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService } from '../../src/main/workbench/external/ExternalMcpService'
import type { ResidentMcpCall } from '../../src/main/workbench/external/ResidentMcpServer'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { openCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { resolveSaveDestination } from '../../src/main/workbench/workbenchDeliveryAdapters'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const call = (name: string, args: Record<string, unknown> = {}): ResidentMcpCall => ({ requestId: 1, method: 'tools/call',
  params: { name, arguments: args }, delivery: Promise.resolve(true), notify: () => undefined })
type Reply = { isError: boolean; structuredContent: { result: any } }

async function fixture() {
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
    build: { build: async () => { throw new Error('No export requested') } },
    writer: { writeNew: async () => { throw new Error('No export requested') }, inspect: async () => null },
  })
  host.tools.configureHostServices({ deliveries })
  const conversations = new ConversationStore({ directory: path.join(directory, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath: await fs.realpath(workspace), managed: false, authorization: 'user-selected' })
  const conversation = await conversations.createConversation({ workspaceId: 'space', conversationId: 'managed' })
  let permission: 'read-only' | 'workspace' = 'read-only'
  const service = new ExternalMcpService({
    settings: { read: async () => ({ enabled: true, port: 0, permission, closeAction: 'ask' }), update: async () => { throw new Error('No global settings writes') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: value => fs.realpath(value), uiState: async () => ({ workspaceId: 'space' }),
    appendEvent: async () => undefined, confirm: async () => { throw new Error('No approval expected inside workspace') },
    transportToken: 'test-private-token', managedConversation: { workspaceId: 'space', conversationId: conversation.conversationId,
      linkRun: async () => conversation.conversationId, readHandoff: async () => ({ instructions: [] }) },
  })
  cleanups.push(async () => { await service.close(); await host.settleSaveObservations() })
  await service.start()
  const { sessionId } = await service.initialize({ name: 'actual-managed-host', version: '1' })
  const invoke = async (name: string, input: Record<string, unknown> = {}, delivery = Promise.resolve(true)) =>
    await service.request(sessionId, { ...call(name, input), delivery }) as Reply
  return { service, sessionId, invoke, host, workspace, allowWrites: () => { permission = 'workspace' } }
}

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
  expect((await invoke('read', { target: read.pageTarget })).isError).toBe(false)
  expect((await invoke('file.save', { target: read.pageTarget })).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe(original)
  await service.suspendManaged()
  allowWrites()
  const edit = await service.prepareManagedTask({ documents })
  expect(edit.pageTarget).toBeTruthy()
  expect(edit.pageTarget).not.toEqual(read.pageTarget)
  expect(await list()).toEqual(idle)
  expect(edit.capabilityContext).toBe('')
  const loaded = await invoke('tools.load', { names: ['file.grep', 'file.patch', 'file.save'] })
  expect(loaded.structuredContent.result.data.tools.map((item: { name: string }) => item.name))
    .toEqual(expect.arrayContaining(['file.grep', 'file.patch', 'file.save']))
  expect((await invoke('read', { target: read.pageTarget })).isError).toBe(true)
  const change = await invoke('tools.call', { name: 'file.patch',
    input: { path: 'events.html', oldText: 'Morning', newText: 'Evening' } })
  expect(change.isError, JSON.stringify(change.structuredContent)).toBe(false)
  const saved = await invoke('tools.call', { name: 'file.save', input: { target: edit.pageTarget } })
  expect(saved.isError, JSON.stringify(saved.structuredContent)).toBe(false)
  expect(await fs.readFile(file, 'utf8')).toBe(human.replace('Morning', 'Evening'))
  await service.suspendManaged()
  expect((await service.prepareManagedTask({ documents: [] })).pageTarget).toBeUndefined()
})

it.each(['same', 'external', 'dirty'])('opens a just-written page with an exact preview cursor (%s)', async mode => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  await service.prepareManagedTask({ documents: [] })
  const name = 'show.html', file = path.join(workspace, name)
  const content = '<!doctype html><body>Morning</body>', current = content.replace('Morning', 'Evening')
  const run = async (tool: string, input: object) => (await invoke('tools.call', { name: tool, input })).structuredContent.result.data
  expect(await run('file.write', { path: name, mode: 'create', content })).toMatchObject({ saved: true })
  if (mode === 'external') await fs.writeFile(file, current)
  if (mode === 'dirty') {
    const { documentId, epoch, revision } = await host.open(file)
    await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
  }
  const opened = await run('file.open', { path: name })
  if (mode === 'same') {
    expect(opened.text).toMatchObject({ content: '', unchangedSinceWrite: true, truncated: true })
    const page = await invoke('read', { target: opened.target, cursor: opened.text.nextCursor })
    expect(page.structuredContent.result.data.text).toBe(content)
  } else expect(opened.text.content).toBe(current)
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
  await invoke('tools.call', { name: 'file.read', input: { path: name, ...(mode === 'excerpt' && { limit: 12 }) } })
  const result = await invoke('tools.call', { name: 'file.write', input: { path: name, mode: 'replace', content: original.replace('Morning', 'Evening') } })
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
    const read = await invoke('tools.call', { name: 'file.read', input: { path: name, ...(mode === 'excerpt' && { offset: 1, limit: 10 }) } },
      mode === 'late' ? new Promise(resolve => { acknowledge = resolve }) : Promise.resolve(mode !== 'lost'))
    expect(read.isError).toBe(false)
    expect(read.structuredContent.result.data.text === human).toBe(['whole', 'lost', 'late'].includes(mode))
  }
  const desired = original.replace('Morning', 'Evening')
  const pending = invoke('tools.call', { name: 'file.write', input: { path: name, mode: 'replace', content: desired } })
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
    invoke('tools.call', { name: tool, input: { path: name, ...input } }, Promise.resolve(delivered))
  await fs.writeFile(file, original)
  expect((await run('file.read')).structuredContent.result.data.text).toBe(original)
  let external = original.replace('Old', 'New')
  await fs.writeFile(file, external)
  if (mode === 'patch') {
    expect((await run('file.patch', { oldText: 'Morning', newText: 'Afternoon' })).isError).toBe(false)
    external = external.replace('Morning', 'Afternoon')
  }
  if (mode === 'lost') await run('file.read', {}, false)
  if (mode === 'opened') expect((await run('file.open')).isError).toBe(false)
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
    const reply = await invoke('tools.call', { name: tool, input: { path: name, ...input } })
    expect(reply.isError, JSON.stringify(reply.structuredContent)).toBe(false)
    return reply.structuredContent.result.data
  }
  await run('file.write', { mode: 'create', content: original })
  await run('file.patch', { oldText: 'Morning', newText: 'Noon' })
  await run('file.patch', { oldText: 'Noon', newText: 'Evening' })
  await run('file.write', { mode: 'replace', content: original.replace('Morning', 'Night') })
  const { target } = await run('file.open')
  const doc = host.registry.findOpenFile(file)!
  const { documentId, epoch, revision } = doc.readIdentity()
  const human = original.replace('Morning', 'Night').replace('Old', 'New')
  expect((await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })).status).toBe('applied')
  await run('file.patch', { oldText: 'Night', newText: 'Late' })
  await run('file.write', { mode: 'replace', content: original.replace('Morning', 'Midnight') })
  expect(doc.read().model).toMatchObject({ source: human.replace('Night', 'Midnight') })
  expect(await fs.readFile(file, 'utf8')).toBe(original.replace('Morning', 'Night'))
  expect((await invoke('file.save', { target })).isError).toBe(false)
  await run('file.patch', { oldText: 'Midnight', newText: 'Dawn' })
  expect(doc.read().model).toMatchObject({ source: human.replace('Night', 'Dawn') })
  expect(await fs.readFile(file, 'utf8')).toBe(human.replace('Night', 'Midnight'))
})

it('keeps edits made after file.open across later patches and rewrites without adopting another author’s changes', async () => {
  const { service, invoke, host, workspace, allowWrites } = await fixture()
  allowWrites()
  const name = 'notice.html', file = path.join(workspace, name)
  const original = '<!doctype html><h1>Morning</h1><p>Old</p>'
  await fs.writeFile(file, original)
  await service.prepareManagedTask({ documents: [] })
  const open = () => invoke('tools.call', { name: 'file.open', input: { path: name } })
  expect((await open()).isError).toBe(false)
  const doc = host.registry.findOpenFile(file)!
  const { documentId, epoch, revision } = doc.readIdentity()
  const human = original.replace('Old', 'New')
  const edited = await host.internalAPI.dispatch({ actor: 'human', operationId: crypto.randomUUID(), documentId, epoch, baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  expect(edited.status).toBe('applied')
  expect((await open()).isError).toBe(false)
  const change = await invoke('tools.call', { name: 'file.patch', input: { path: name, oldText: 'Morning', newText: 'Evening' } })
  expect(change.isError).toBe(false)
  const write = (content: string) => invoke('tools.call', { name: 'file.write', input: { path: name, mode: 'replace', content } })
  const next = original.replace('Morning', 'Night')
  expect((await write(next)).isError).toBe(false)
  expect((await write(next.replace('Night', 'Noon'))).isError).toBe(false)
  expect((await write(next.replace('Old', 'Gone'))).isError).toBe(true)
  expect(doc.read().model).toMatchObject({ source: human.replace('Morning', 'Noon') })
  expect(await fs.readFile(file, 'utf8')).toBe(original)
})

it('keeps idle managed discovery small and canonical calls retain read-only, stopped and revoked boundaries', async () => {
  const { service, sessionId, invoke, host, workspace, allowWrites } = await fixture()
  const initial = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10('Before'),
    resources: { assets: {}, components: {} } }, 'lesson.glx')
  const filename = path.join(workspace, 'lesson.glx')
  await host.internalAPI.save(initial.documentId, filename)
  const before = await fs.readFile(filename)
  const catalog = await service.request(sessionId, { ...call(''), method: 'tools/list' }) as { tools: Array<{ name: string; inputSchema: unknown }> }
  expect(() => ListToolsResultSchema.parse(catalog)).not.toThrow()
  const withoutRootFields = catalog.tools.filter(tool => !(tool.inputSchema as Record<string, unknown>).properties).map(tool => tool.name)
  expect(withoutRootFields).toEqual([])
  const names = catalog.tools.map(tool => tool.name)
  expect(names).toEqual(['tools.load', 'tools.call'])
  for (const name of ['file.open', 'file.write', 'project.read', 'project.apply', 'file.save', 'course.createFromHtml']) expect(names).not.toContain(name)
  expect(catalog.tools.find(tool => tool.name === 'tools.call')).not.toHaveProperty('annotations.readOnlyHint', true)
  await expect(invoke('file.write', { mode: 'create', path: 'idle.txt', content: 'forbidden' })).rejects.toThrow('没有活动任务')
  await expect(fs.stat(path.join(workspace, 'idle.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

  await service.prepareManagedTask({ documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }], capabilityProfile: 'general' })
  const hints = (await invoke('tools.load')).structuredContent.result.data.tools.map((tool: { name: string }) => tool.name)
  expect(hints).toEqual(expect.arrayContaining(['workbench.state', 'operation.read', 'handoff.read']))
  const loaded = (await invoke('tools.load', { names: ['handoff.read'] })).structuredContent.result.data.tools
  // Even a frozen client's dynamically retrieved union needs an object root.
  const handoff = ListToolsResultSchema.parse({ tools: loaded }).tools[0]!
  expect(handoff.inputSchema.properties).toBeDefined()
  const facts = await invoke('tools.call', { name: handoff.name, input: { section: 'instructions' } })
  expect(facts.structuredContent.result.data).toEqual({ instructions: [] })
  const readOnlyOpen = await invoke('file.open', { path: 'lesson.glx' })
  expect(readOnlyOpen.isError).toBe(false)
  expect(readOnlyOpen.structuredContent.result.data.writable).toBe(false)
  const readTarget = readOnlyOpen.structuredContent.result.data.target
  expect((await invoke('project.read', { project: readTarget, path: 'project.json' })).isError).toBe(false)
  const readOnlyBefore = await host.internalAPI.read(initial.documentId)
  const content = JSON.stringify({ title: 'Workspace edit' })
  expect((await invoke('project.apply', { project: readTarget, path: 'project.json', content })).isError).toBe(true)
  expect((await invoke('tools.call', { name: 'project.apply', input: { project: readTarget, path: 'project.json', content } })).isError).toBe(true)
  expect((await invoke('file.save', { target: readTarget })).isError).toBe(true)
  expect((await invoke('file.write', { mode: 'create', path: 'readonly.txt', content: 'forbidden' })).isError).toBe(true)
  expect(await host.internalAPI.read(initial.documentId)).toEqual(readOnlyBefore)
  expect(await fs.readFile(filename)).toEqual(before)
  await expect(fs.stat(path.join(workspace, 'readonly.txt'))).rejects.toMatchObject({ code: 'ENOENT' })

  await service.suspendManaged()
  allowWrites()
  await service.prepareManagedTask({ documents: [], capabilityProfile: 'general' })
  const activeCatalog = await service.request(sessionId, { ...call(''), method: 'tools/list' }) as { tools: Array<{ name: string; inputSchema: any }> }
  expect(activeCatalog.tools.some(tool => tool.name === 'project.apply' || tool.name === 'course.createFromHtml')).toBe(false)
  const create = new AjvJsonSchemaValidator().getValidator(activeCatalog.tools.find(tool => tool.name === 'file.create')!.inputSchema)
  for (const kind of ['markdown', 'text', 'html']) expect(create({ name: 'draft', kind }).valid).toBe(true)
  expect(create({ name: 'draft', kind: 'course-v10' }).valid).toBe(false)
  const discovery = await invoke('tools.load')
  expect(discovery.isError).toBe(false)
  expect(discovery.structuredContent.result.data).toMatchObject({ loaded: [], available: expect.any(Array) })
  const opened = await invoke('file.open', { path: 'lesson.glx' })
  expect(opened.isError).toBe(false)
  expect(opened.structuredContent.result.data.writable).toBe(true)
  const target = opened.structuredContent.result.data.target
  expect((await invoke('read', { target: readTarget })).isError).toBe(true) // Old read-only run did not acquire a new grant.
  expect((await invoke('project.read', { project: target, path: 'project.json' })).isError).toBe(false)
  const change = { project: target, path: 'project.json', content }
  const applied = await invoke('project.apply', change)
  expect(applied.isError, JSON.stringify(applied.structuredContent.result)).toBe(false)
  expect(applied.structuredContent.result).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  expect((await host.internalAPI.read(initial.documentId)).dirty).toBe(true)
  const saved = await invoke('file.save', { target })
  expect(saved.isError, JSON.stringify(saved.structuredContent.result)).toBe(false)
  expect(saved.structuredContent.result).toMatchObject({ kind: 'read', data: { status: 'saved', dirty: false } })
  expect((await host.internalAPI.read(initial.documentId)).dirty).toBe(false)
  expect(await fs.readFile(filename)).not.toEqual(before)
  const savedBytes = await fs.readFile(filename)
  expect((await openCourseProjectV10Archive(savedBytes)).project.title).toBe('Workspace edit')
  await service.revokeManaged()
  await expect(invoke('project.apply', change)).rejects.toThrow('没有活动任务')
  await service.settleManaged()
  // A native client can refresh its fixed map between turns, after stop clears
  // the old Gateway run's scoped catalog. Discovery is not a new grant.
  const idleAgain = await service.request(sessionId, { ...call(''), method: 'tools/list' }) as { tools: Array<{ name: string }> }
  expect(idleAgain.tools.map(tool => tool.name)).toEqual(names)
  await expect(invoke('file.write', { mode: 'create', path: 'revoked.txt', content: 'forbidden' })).rejects.toThrow('没有活动任务')
  await expect(fs.stat(path.join(workspace, 'revoked.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(filename)).toEqual(savedBytes)
})

