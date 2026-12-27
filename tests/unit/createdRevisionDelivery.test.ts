// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { executeDocumentDeliveryTool } from '../../src/core/tools/DocumentDeliveryTools'
import { ordinaryTools, standaloneHtmlExport, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import { compileWorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import { creationDestination, creationPlan, creationWriteRequest, revisionCheck, withRevisionDelivery } from '../../src/main/workbench/execution/creationEntry'
import { sourceResourceDigest } from '../../src/main/workbench/documentSourceResources'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { createdPageMembers, createdPageWrites, prepareRevisionDelivery, revisionReceipts, revisionRequest, type RevisionTarget } from '../../src/main/workbench/execution/revisionDelivery'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

const temporary: string[] = []
afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { recursive: true, force: true })
})
const digest = (source: string) => sourceResourceDigest(Buffer.from(source))
const disk = (source: string) => 'sha256:' + digest(source)
const html = '<script src="app.js"></script>'
const js = 'fetch("./data.json")'

it('binds offline delivery only to an authorized explicit creation request', () => {
  const write = ordinaryTools.find(tool => tool.name === 'file.write')!
  const plain = withPageDelivery(write)
  const allowed = withPageDelivery(write, true)
  const input = { mode: 'create', path: 'index.html', content: html, destination: 'reader.html' }
  const root = path.resolve('workspace')
  expect(plain.inputSchema.properties).not.toHaveProperty('destination')
  expect(() => creationDestination(input, plain, root)).toThrow('导出权限')
  expect(creationDestination(input, allowed, root)).toBe('reader.html')
  expect(() => creationDestination({ ...input, mode: 'replace' }, allowed, root)).toThrow()
  expect(() => creationDestination({ ...input, original: true }, allowed, root)).toThrow()
  expect(() => creationDestination({ ...input, destination: 'sub/../index.html' }, allowed, root)).toThrow()
})

const check = { steps: [{ action: 'click', target: { label: '开始' } }] }
const finish = { finish: true, note: '按开始即可操作。' }
const delivery = { ...finish, destination: 'reader.html', check }
const closingFields = { finish: { type: 'boolean' }, note: { type: 'string' },
  check: { properties: { detail: { enum: ['state', 'final'] } } } }

it('carries a new page note and optional reader check separately from the file write', () => {
  const write = ordinaryTools.find(tool => tool.name === 'file.write')!
  const allowed = withPageDelivery(write, true, true)
  const root = path.resolve('workspace')
  const input = { mode: 'create', path: 'index.html', content: html }
  expect(allowed.inputSchema.properties).toMatchObject(closingFields)
  expect(creationWriteRequest({ ...input, ...delivery }, allowed, root)).toEqual({
    write: { ...input, finish: true }, delivery, note: finish.note })
  expect(creationWriteRequest({ ...input, ...finish }, allowed, root)).toEqual({
    write: { ...input, finish: true }, note: finish.note })
  expect(creationWriteRequest({ ...input, destination: delivery.destination }, allowed, root).delivery?.finish).toBeUndefined()
  expect(creationWriteRequest({ ...input, reuseDestination: true, check }, allowed, root)).toEqual({
    write: input, delivery: { reuseDestination: true, check } })
  expect(() => creationWriteRequest({ ...input, ...delivery, reuseDestination: true }, allowed, root)).toThrow('只能选一个')
  expect(() => creationWriteRequest({ ...input, reuseDestination: true }, write, root)).toThrow('导出权限')
  expect(() => creationWriteRequest({ ...input, note: finish.note }, allowed, root)).toThrow('finish:true')
  expect(() => creationWriteRequest({ ...input, check }, allowed, root)).toThrow('destination')
  for (const tool of [withPageDelivery(write, true), withPageDelivery(write, false, true)]) {
    expect(tool.inputSchema.properties).not.toHaveProperty('check')
    expect(() => creationWriteRequest({ ...input, ...delivery }, tool, root)).toThrow('check')
  }
})

it('retains explicit state-only delivery checks and defaults named steps to the final view', () => {
  const path = delivery.destination
  expect(revisionCheck(check, path)).toEqual({ ...check, path, detail: 'final' })
  expect(revisionCheck({ ...check, detail: 'state' }, path)).toEqual({ ...check, path, detail: 'state' })
  expect(revisionCheck({ ...check, detail: 'final' }, path)).toEqual({ ...check, path, detail: 'final' })
  expect(revisionCheck({ ...check, detail: 'all' }, path)).toBeUndefined()
})

async function fixture(includeScript = true) {
  const root = await mkdtemp(path.join(tmpdir(), 'created-delivery-'))
  temporary.push(root)
  const file = (name: string) => path.join(root, name)
  const history: ExecutionToolRecord[] = []
  const record = { input: { workspaceRoot: root }, tools: history } as ExecutionRunRecord
  const texts = new Map<string, string>()
  const documents = new Map<string, DocumentSnapshot>()
  const changes: unknown[] = []
  const registry = { findOpenFile(filename: string) {
    const page = documents.get(filename)
    if (page) return { read: () => page, readIdentity: () => ({ ...page, kind: 'text' }), committedChangesSince: () => changes }
  } } as unknown as DocumentRegistry
  function receipt(name: string, input: unknown, data: object) {
    const callId = String(history.length)
    const tool: ExecutionToolRecord = { callId, providerCallId: callId, requestId: 'request', state: 'returned',
      call: { name, input }, result: { kind: 'read', data } }
    history.push(tool)
    return tool
  }
  async function create(name: string, content: string) {
    await writeFile(file(name), content)
    texts.set(file(name), content)
    receipt('file.write', { mode: 'create', path: name, content }, { path: file(name), saved: true, afterVersion: disk(content) })
  }
  function open(name: string) {
    const source = texts.get(file(name))!
    const page: DocumentSnapshot = { documentId: name, epoch: 'epoch', revision: 0, dirty: false, saving: false,
      recoverable: true, undoDepth: 0, redoDepth: 0, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
      binding: { kind: 'file', path: file(name), version: digest(source), bindingVersion: 1 } }
    documents.set(file(name), page)
    return page
  }
  function patch(page: DocumentSnapshot, handle = false) {
    const { documentId, revision: beforeRevision } = page
    page.revision++
    page.dirty = true
    const documentResult = { documentId, beforeRevision, revision: page.revision, operationId: 'edit',
      status: 'applied', persistence: 'recoverable' } as const
    if (handle) {
      const tool = receipt('file.patch', { target: 'handle' }, {})
      tool.effectTargets = [{ documentId, epoch: page.epoch, target: { kind: 'document' } }]
      tool.result = { kind: 'document-operation', result: documentResult, affected: [] }
      return tool
    }
    return receipt('file.patch', { path: documentId }, { path: file(documentId), saved: false, status: 'applied',
      beforeVersion: sourceDocumentVersion(page, beforeRevision), afterVersion: sourceDocumentVersion(page), documentResult })
  }
  await create('index.html', html)
  const page = open('index.html')
  const target: RevisionTarget = { documentId: page.documentId, epoch: page.epoch, revision: 0,
    path: file('index.html'), html: true, basis: structuredClone(page) }
  if (includeScript) await create('app.js', js)
  const bind = async () => {
    target.createdMembers = await createdPageMembers(target, record, registry, async name => texts.get(name))
  }
  const plan = (...calls: ExecutionToolRecord[]) => revisionReceipts(target, undefined, calls, registry, record)
  const read = async (name: string) => documents.has(name) ? sourceDocumentVersion(documents.get(name)!)
    : texts.has(name) ? disk(texts.get(name)!) : undefined
  return { root, target, create, patch, open, file, bind, plan, receipt, read, page, texts, changes, history, record, registry }
}

async function publishedPage(includeScript: boolean, unsigned?: string) {
  const context = await fixture(includeScript)
  const { record, history, receipt, file, texts } = context
  history.length = 0
  const files = [
    ...includeScript ? [{ path: 'app.js', task: '脚本' }] : [],
    { path: 'index.html', task: '页面', ...(includeScript && { after: ['app.js'] }) },
  ]
  const request = receipt('workflow', { files }, {})
  const workflow = createWorkflow(compileWorkflowPlan(creationPlan(request.call.input, ['写互动网页'], [], record).plan))
  record.workflow = workflow
  for (const node of workflow.definition.nodes) {
    workflow.nodes[node.id]!.status = 'succeeded'
    if (node.kind !== 'tool') continue
    const { destination } = node.call.input as { destination: string }
    const path = file(destination)
    const save = receipt(node.call.name, node.call.input, { status: 'written', path,
      sourceKind: 'delegation', sourceId: 'delegate-job@' + destination,
      ...(destination !== unsigned && { version: disk(texts.get(path)!) }) })
    save.origin = 'host'
    workflow.nodes[node.id]!.callId = save.callId
  }
  workflow.status = 'completed'
  return context
}

it.each(['published', 'changed', 'unversioned'])('uses the original workflow script receipt for patch delivery (%s)', async mode => {
  const { target, root, record, receipt, registry, file, texts, read } = await publishedPage(true,
    mode === 'unversioned' ? 'app.js' : undefined)
  target.createdMembers = createdPageWrites(target, record)
  const request = () => revisionRequest({ path: 'app.js', deliver: true }, target, [], root, undefined, true, false)
  if (mode === 'unversioned') return expect(request).toThrow('关联文件')
  const next = 'document.title = "晚场"', path = file('app.js')
  const patch = receipt('file.patch', request().edit, { path, saved: true,
    beforeVersion: disk(mode === 'changed' ? '手改脚本' : js), afterVersion: disk(next) })
  patch.revisionDelivery = { documentId: target.documentId, path: target.path }
  texts.set(path, next)
  await writeFile(path, next)
  const plan = await prepareRevisionDelivery(target, undefined, [patch], registry, record, root, async name => texts.get(name))
  if (mode === 'changed') return expect(plan).toBeUndefined()
  expect(await plan?.membersCurrent(read, () => read(target.path))).toBe(true)
})

it.each([true, false])('checks the workflow entry receipt before exporting a late script (versioned=%s)', async versioned => {
  const { target, root, record, registry, texts, create, read } = await publishedPage(false, versioned ? undefined : 'index.html')
  await create('app.js', js)
  const script = record.tools.at(-1)!
  script.revisionDelivery = { documentId: target.documentId, path: target.path, destination: 'reader.html' }
  target.createdMembers = createdPageWrites(target, record)
  const plan = await prepareRevisionDelivery(target, undefined, [script], registry, record, root, async name => texts.get(name))
  if (!versioned) return expect(plan).toBeUndefined()
  expect(plan?.entryCreated).toBe(true)
  expect(await plan?.membersCurrent(read, () => read(target.path))).toBe(true)
})

it('does not adopt a host write without its own author submission in the same request', async () => {
  const { target, history, record, registry, receipt, root, texts } = await fixture()
  const [entry, script] = history
  entry!.origin = 'host'
  entry!.callId = 'page:write'
  script!.revisionDelivery = { documentId: target.documentId, path: target.path, destination: 'reader.html' }
  target.createdMembers = createdPageWrites(target, record)
  const plan = () => prepareRevisionDelivery(target, undefined, [script!], registry, record, root, async name => texts.get(name))
  expect(await plan()).toBeUndefined()
  const author = receipt('html.create', { path: 'index.html', content: html }, { savedPage: target.path })
  author.callId = 'page'
  author.requestId = 'other'
  expect(await plan()).toBeUndefined()
})

it('keeps patch closure opt-in and distinct from ordinary edits and delivery permission', async () => {
  const { root, target } = await fixture()
  const patch = ordinaryTools.find(tool => tool.name === 'file.patch')!
  expect(withRevisionDelivery(patch, true, true).inputSchema.properties).toMatchObject(closingFields)
  const request = (input: object, canDeliver = true) =>
    revisionRequest(input, target, [...ordinaryTools, standaloneHtmlExport], root, undefined, canDeliver, true)
  const edit = { path: 'index.html', edits: [{ oldText: 'app.js', newText: 'new.js' }] }
  expect(request({ ...edit, deliver: true, ...delivery })).toEqual({ edit, delivery })
  expect(request({ ...edit, deliver: true, reuseDestination: true, finish: true })).toEqual({
    edit, delivery: { reuseDestination: true, finish: true } })
  expect(() => request({ ...edit, deliver: false, reuseDestination: true })).toThrow('deliver:true')
  expect(() => request({ ...edit, ...delivery, deliver: true, reuseDestination: true })).toThrow('只能选一个')
  expect(request({ ...edit, deliver: true }).delivery?.finish).toBeUndefined()
  expect(request({ ...edit, deliver: false, finish: false })).toEqual({ edit })
  expect(() => request({ ...edit, deliver: false, ...finish })).toThrow('deliver:true')
  expect(() => request({ ...edit, deliver: true, note: finish.note })).toThrow('finish:true')
  expect(() => request({ ...edit, deliver: true, ...finish }, false)).toThrow('仅能')
})

it('only reuses an unchanged publication of this run and binding, never a standalone model call', async () => {
  const { root, file, page, target } = await fixture()
  const destination = file('reader.html')
  let source = '<p>初版</p>'
  const service = new DocumentDeliveryService({
    documents: { read: async () => page, saveWithFact: async () => { throw new Error('not used') },
      withFileLease: async (_id, work) => work(() => page) },
    operations: new DocumentDeliveryOperationStore(file('delivery')), authorize: async () => {},
    resolveSaveDestination: async () => undefined, resolveExportDestination: async ({ requested }) => requested ?? file('fallback.html'),
    buildHtml: async () => ({ bytes: Buffer.from(source), warnings: [] }), writer: workbenchExportWriter,
    taskRunIds: async () => ['task'],
  })
  const send = (operationId: string, runId = 'task', host = true, path: string | undefined = destination) => {
    const { documentId, epoch, revision } = page
    return executeDocumentDeliveryTool(service, { runId, operationId, requestDigest: operationId,
      expectedDocument: host ? { documentId, epoch, revision } : undefined,
      resolveHandle: async () => ({ documentId, epoch, revision }) }, 'document.export',
    { format: 'html-offline', destination: path, ...(operationId !== 'first' && { reuseDestination: true }) })
  }
  expect(await send('first')).toMatchObject({ data: { status: 'written' } })
  source = '<p>再交</p>'
  expect(await send('ordinary', 'task', false)).toMatchObject({ kind: 'error', code: 'invalid-input' })
  expect(await send('other-task', 'next')).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  page.epoch = 'reopened'
  expect(await send('cold')).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  page.epoch = target.epoch
  expect(await readFile(destination, 'utf8')).toBe('<p>初版</p>')
  expect(await send('reuse')).toMatchObject({ data: { status: 'written', path: destination } })
  expect(await readFile(destination, 'utf8')).toBe(source)
  await writeFile(destination, '手改')
  expect(await send('manual')).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  expect(await readFile(destination, 'utf8')).toBe('手改')
  await rm(destination)
  expect(await send('deleted')).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
  await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(path.join(root, 'fallback.html'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('saves an entry patched alongside the new dependency carrying the reuse request', async () => {
  const { target, page, file, receipt, create, patch, history, root, registry, record, texts } = await fixture()
  const exported = { documentId: page.documentId, epoch: page.epoch, status: 'written', format: 'html-offline',
    exportedRevision: 0, currentRevision: 0, path: file('reader.html') }
  receipt('document.export', {}, exported)
  receipt('document.export', {}, { ...exported, epoch: 'older', path: file('old.html') })
  const edit = patch(page)
  page.model.source += '<script src="extra.js"></script>'
  await create('extra.js', 'document.title="第二版"')
  const extra = history.at(-1)!
  extra.revisionDelivery = { path: target.path, documentId: target.documentId, reuseDestination: true }
  target.createdMembers = createdPageWrites(target, record)
  const plan = () => prepareRevisionDelivery(target, undefined, [edit, extra], registry, record, root, async name => texts.get(name))
  expect(await plan()).toMatchObject({ destination: file('reader.html'), entryCreated: false, entry: { revision: 1 } })
  expect(extra.revisionDelivery.members).toEqual([page.documentId])
  receipt('document.export', {}, { ...exported, path: file('other.html') })
  expect((await plan())?.destination).toBeUndefined()
})

it('admits only newly written members reached through the actual page and its script', async () => {
  const { target, create, bind, file } = await fixture()
  await create('data.json', '[12]')
  await create('other.js', js)
  await bind()
  expect(target.createdMembers).toEqual(new Map([[file('app.js'), disk(js)], [file('data.json'), disk('[12]')]]))
})

it.each(['entry', 'script-first', 'later-script', 'unrelated', 'binding-changed', 'disk-changed'] as const)(
  'uses only a clean entry create receipt for a requested reader export (%s)', async mode => {
    const { root, target, registry, history, record, texts, read, create } = await fixture()
    const [entry, script] = history
    if (mode === 'script-first') history.reverse()
    if (mode === 'unrelated') await create('notes.js', 'document.title="旁注"')
    const request = mode === 'unrelated' ? history.at(-1)! : mode === 'script-first' || mode === 'later-script' ? script! : entry!
    request.revisionDelivery = { path: target.path, documentId: target.documentId, destination: 'reader.html' }
    if (mode === 'binding-changed' && target.basis.binding.kind === 'file') target.basis.binding.version = 'changed'
    target.createdMembers = createdPageWrites(target, record)
    const result = await prepareRevisionDelivery(target, undefined, mode === 'later-script' ? [request] : history, registry,
      record, root, async filename => texts.get(filename))
    if (mode === 'unrelated' || mode === 'binding-changed') return expect(result).toBeUndefined()
    expect(result).toMatchObject({ entryCreated: true, opened: [] })
    if (mode === 'disk-changed') await writeFile(target.path, '手改正文')
    expect(await result!.membersCurrent(read, () => read(target.path))).toBe(mode !== 'disk-changed')
  })

it.each([true, false])('checks links after the batch that may attach a sibling (attached=%s)', async attached => {
  const { root, target, create, bind, record, file, patch, page, receipt, plan } = await fixture()
  await create('extra.js', 'let n = 0')
  target.createdMembers = createdPageWrites(target, record)
  const request = revisionRequest({ path: 'extra.js', deliver: true }, target, [], root, undefined, true, false)
  expect(request.delivery).toBeDefined()
  const entry = patch(page)
  if (attached) page.model.source += '<script src="extra.js"></script>'
  const script = receipt('file.patch', request.edit, { path: file('extra.js'), saved: true,
    beforeVersion: disk('let n = 0'), afterVersion: disk('let n = 1') })
  await bind()
  expect(!!plan(entry, script)).toBe(attached)
})

it('scopes a mixed delivery to the actual requesting patch and linked open members', async () => {
  const { create, open, patch, page, target, bind, plan } = await fixture()
  await create('notes.txt', '独立说明')
  const script = open('app.js'), note = open('notes.txt')
  const first = patch(page), second = patch(script), extra = patch(note)
  await bind()
  first.revisionDelivery = { documentId: target.documentId, path: target.path }
  expect(plan(first, second, extra)?.opened).toEqual([{ documentId: script.documentId, epoch: script.epoch, revision: 1 }])
  expect(first.revisionDelivery.members).toEqual([script.documentId])
  // The note cannot request delivery of an unrelated page.
  extra.revisionDelivery = first.revisionDelivery
  delete first.revisionDelivery
  expect(plan(first, second, extra)).toBeUndefined()
})

it.each(['independent', 'unknown', 'unscoped', 'destination', 'missing-before', 'missing-after'] as const)(
  'only separates a refused create when the scopes are known (%s)', async mode => {
    const { root, target, patch, page, receipt, record, file, texts, registry } = await fixture()
    if (mode !== 'missing-before') target.basis.model.source = '<h1>标题</h1>'
    if (mode !== 'missing-after') page.model.source = '<h1>改题</h1>'
    const edit = patch(page)
    edit.revisionDelivery = { documentId: page.documentId, path: target.path, destination: 'reader.html' }
    const name = mode === 'destination' ? 'reader.html' : 'extra.js'
    const denied = receipt('file.write', { path: name, mode: 'create' }, {})
    if (mode !== 'unscoped') denied.effectPaths = [file(name)]
    denied.result = { kind: 'error', code: mode === 'unknown' ? 'tool-outcome-unknown' : 'user-denied', message: '未创建' }
    const result = await prepareRevisionDelivery(target, undefined, [edit, denied], registry, record, root,
      async name => texts.get(name))
    expect(!!result).toBe(mode === 'independent')
  })

it.each(['external', 'human', 'wrong script'])('checks the entry refresh before the first author patch (%s)', async mode => {
  const { target, bind, page, patch, changes, plan } = await fixture()
  page.model.resources.assets['app.js'] = Buffer.from(mode === 'wrong script' ? 'unexpected' : js)
  page.revision++
  changes.push({ actor: mode === 'human' ? 'human' : 'external', before: target.basis.model,
    after: structuredClone(page.model), result: { revision: 1 } })
  const title = patch(page)
  changes.push({ actor: 'ai', result: { revision: 2 } })
  await bind()
  const result = plan(title)
  if (mode === 'external') expect(result).toMatchObject({ entry: { revision: 2 }, before: 1 })
  else expect(result).toBeUndefined()
})

it('allows a later script to arrive and advance from its own disk receipt, without adopting an outside write', async () => {
  const { target, bind, plan, receipt, file, read, page, changes, texts } = await fixture()
  await bind()
  const updated = 'document.title = "ready"'
  const patch = receipt('file.patch', { path: 'app.js' }, { path: file('app.js'), saved: true,
    beforeVersion: disk(js), afterVersion: disk(updated) })
  texts.set(file('app.js'), updated)
  await writeFile(file('app.js'), updated)
  const delivery = plan(patch)!
  page.model.resources.assets['app.js'] = Buffer.from(updated)
  page.revision++
  changes.push({ actor: 'external', before: target.basis.model, after: page.model })
  expect(await delivery.membersCurrent(read, () => read(target.path))).toBe(true)
  expect(delivery.entry.revision).toBe(1)
  texts.set(file('app.js'), 'unexpected')
  expect(await delivery.membersCurrent(read)).toBe(false)
})

it.each(['opened', 'disk', 'changed', 'other-bytes', 'unbound', 'replaced'] as const)(
  'accepts only the supplied original pulled in by a late script (%s)', async mode => {
    const { target, history, record, root, registry, page, open, texts, file, read, changes } = await fixture()
    const data = file('data.json'), rows = '[11,7]'
    await writeFile(data, rows)
    texts.set(data, rows)
    const original = mode === 'disk' ? undefined : open('data.json')
    const version = original ? sourceDocumentVersion(original) : disk(rows)
    const sources = new Map([[data, { version, sampled: false }]])
    if (mode === 'unbound') sources.clear()
    if (mode === 'changed') original!.revision++
    if (mode === 'replaced') target.basis.model.resources.assets['data.json'] = Buffer.from('[99]')
    const script = history.at(-1)!
    script.revisionDelivery = { documentId: target.documentId, path: target.path, destination: 'reader.html' }
    target.createdMembers = createdPageWrites(target, record)
    const delivery = await prepareRevisionDelivery(target, undefined, [script], registry, record, root,
      async name => texts.get(name), sources)
    expect(delivery?.opened).toEqual([])
    page.model.resources.assets['app.js'] = Buffer.from(js)
    page.model.resources.assets['data.json'] = Buffer.from(mode === 'other-bytes' ? '[42]' : rows)
    page.revision++
    changes.push({ actor: 'external', before: target.basis.model, after: page.model, result: { revision: 1 } })
    const accepted = mode === 'opened' || mode === 'disk'
    expect(await delivery!.membersCurrent(read, () => read(target.path))).toBe(accepted)
    if (!accepted) return
    expect(delivery?.entry.revision).toBe(1)
    expect(await delivery!.membersCurrent(read)).toBe(true)
    if (original) original.revision++
    else texts.set(data, '[42]')
    expect(await delivery!.membersCurrent(read)).toBe(false)
  })

it('does not treat opening an unchanged member as a new version or a save grant', async () => {
  const { open, bind, plan, patch, page, read } = await fixture()
  const member = open('app.js')
  await bind()
  const delivery = plan(patch(page))!
  expect(delivery.opened).toEqual([])
  expect(await delivery.membersCurrent(read)).toBe(true)
  member.dirty = true
  member.revision++
  expect(await delivery.membersCurrent(read)).toBe(false)
})

it.each(['same batch', 'earlier patch', 'human edit'])('saves only author changes in an opened script (%s)', async mode => {
  const { open, bind, patch, page, plan, read } = await fixture()
  const script = open('app.js')
  if (mode === 'human edit') { script.revision++; script.dirty = true }
  if (mode === 'earlier patch') patch(script)
  await bind()
  const result = mode === 'earlier patch' ? plan(patch(page)) : plan(patch(script), patch(page))
  if (mode === 'human edit') return expect(result).toBeUndefined()
  expect(result?.opened).toEqual([{ documentId: 'app.js', epoch: 'epoch', revision: 1 }])
  expect(await result?.membersCurrent(read)).toBe(true)
})

it('follows whole-document patch receipts from earlier turns through the last mixed batch', async () => {
  const { page, patch, plan } = await fixture()
  patch(page, true)
  const delivery = plan(patch(page), patch(page, true))
  expect(delivery).toMatchObject({ entry: { documentId: page.documentId, epoch: page.epoch, revision: 3 },
    before: 2, opened: [] })
})

it.each(['selection', 'other document', 'reopened', 'manual edit', 'denied'])('does not widen a handle delivery (%s)', async mode => {
  const { page, open, patch, plan } = await fixture()
  if (mode === 'manual edit') page.revision++
  const handle = patch(mode === 'other document' ? open('app.js') : page, true)
  const scope = handle.effectTargets![0]!
  if (mode === 'selection') scope.target = { kind: 'markdown-range', from: 0, to: 1 }
  if (mode === 'reopened') scope.epoch = 'other'
  if (mode === 'denied') handle.result = { kind: 'document-operation', affected: [], result: {
    status: 'denied', documentId: page.documentId, operationId: 'edit', applied: false, code: 'denied', message: 'denied' } }
  expect(plan(handle)).toBeUndefined()
})
