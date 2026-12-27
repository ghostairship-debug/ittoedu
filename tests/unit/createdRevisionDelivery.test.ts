// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { ordinaryTools, withPageDelivery } from '../../src/core/tools/ordinaryTools'
import { creationDestination } from '../../src/main/workbench/execution/creationEntry'
import { sourceResourceDigest } from '../../src/main/workbench/documentSourceResources'
import { createdPageMembers, createdPageWrites, prepareRevisionDelivery, revisionReceipts, revisionRequest, type RevisionTarget } from '../../src/main/workbench/execution/revisionDelivery'
import { sourceDocumentVersion, type DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'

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

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'created-delivery-'))
  temporary.push(root)
  const file = (name: string) => path.join(root, name)
  const history: ExecutionToolRecord[] = []
  const texts = new Map<string, string>()
  const documents = new Map<string, DocumentSnapshot>()
  const changes: unknown[] = []
  const registry = { findOpenFile(filename: string) {
    const page = documents.get(filename)
    if (page) return { read: () => page, readIdentity: () => ({ ...page, kind: 'text' }), committedChangesSince: () => changes }
  } } as unknown as DocumentRegistry
  function receipt(name: string, input: object, data: object) {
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
  await create('app.js', js)
  const bind = async () => {
    target.createdMembers = await createdPageMembers(target, history, registry, async name => texts.get(name))
  }
  const plan = (...calls: ExecutionToolRecord[]) => revisionReceipts(target, undefined, calls, registry, history)
  const read = async (name: string) => documents.has(name) ? sourceDocumentVersion(documents.get(name)!)
    : texts.has(name) ? disk(texts.get(name)!) : undefined
  return { root, target, create, patch, open, file, bind, plan, receipt, read, page, texts, changes, history, registry }
}

it('admits only newly written members reached through the actual page and its script', async () => {
  const { target, create, bind, file } = await fixture()
  await create('data.json', '[12]')
  await create('other.js', js)
  await bind()
  expect(target.createdMembers).toEqual(new Map([[file('app.js'), disk(js)], [file('data.json'), disk('[12]')]]))
})

it.each(['entry', 'script-first', 'later-script', 'unrelated', 'binding-changed', 'disk-changed'] as const)(
  'uses only a clean entry create receipt for a requested reader export (%s)', async mode => {
    const { root, target, registry, history, texts, read, create } = await fixture()
    const [entry, script] = history
    if (mode === 'script-first') history.reverse()
    if (mode === 'unrelated') await create('notes.js', 'document.title="旁注"')
    const request = mode === 'unrelated' ? history.at(-1)! : mode === 'script-first' || mode === 'later-script' ? script! : entry!
    request.revisionDelivery = { path: target.path, documentId: target.documentId, destination: 'reader.html' }
    if (mode === 'binding-changed' && target.basis.binding.kind === 'file') target.basis.binding.version = 'changed'
    target.createdMembers = createdPageWrites(target, history)
    const result = await prepareRevisionDelivery(target, undefined, mode === 'later-script' ? [request] : history, registry,
      history, root, async filename => texts.get(filename))
    if (mode === 'unrelated' || mode === 'binding-changed') return expect(result).toBeUndefined()
    expect(result).toMatchObject({ entryCreated: true, opened: [] })
    if (mode === 'disk-changed') await writeFile(target.path, '手改正文')
    expect(await result!.membersCurrent(read, () => read(target.path))).toBe(mode !== 'disk-changed')
  })

it.each([true, false])('checks links after the batch that may attach a sibling (attached=%s)', async attached => {
  const { root, target, create, bind, history, file, patch, page, receipt, plan } = await fixture()
  await create('extra.js', 'let n = 0')
  target.createdMembers = createdPageWrites(target, history)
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
    const { root, target, patch, page, receipt, history, file, texts, registry } = await fixture()
    if (mode !== 'missing-before') target.basis.model.source = '<h1>标题</h1>'
    if (mode !== 'missing-after') page.model.source = '<h1>改题</h1>'
    const edit = patch(page)
    edit.revisionDelivery = { documentId: page.documentId, path: target.path, destination: 'reader.html' }
    const name = mode === 'destination' ? 'reader.html' : 'extra.js'
    const denied = receipt('file.write', { path: name, mode: 'create' }, {})
    if (mode !== 'unscoped') denied.effectPaths = [file(name)]
    denied.result = { kind: 'error', code: mode === 'unknown' ? 'tool-outcome-unknown' : 'user-denied', message: '未创建' }
    const result = await prepareRevisionDelivery(target, undefined, [edit, denied], registry, history, root,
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
    const { target, history, root, registry, page, open, texts, file, read, changes } = await fixture()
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
    target.createdMembers = createdPageWrites(target, history)
    const delivery = await prepareRevisionDelivery(target, undefined, [script], registry, history, root,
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
