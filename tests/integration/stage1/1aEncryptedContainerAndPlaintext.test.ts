// @vitest-environment node
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { createGlxKey, GlxError, glxChunkAAD, glxFileVersion, openGlx, unsealGlx, writeGlx } from '../../../src/core/glx/container'
import { GlxWorkspace } from '../../../src/core/glx/workspace'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { createDocumentJournal } from '../../../src/main/workbench/documentJournal'
import { ExecutionRunStore } from '../../../src/main/workbench/execution/ExecutionRunStore'
import { ChangeReviewStore } from '../../../src/main/workbench/review/ChangeReviewStore'
import { GlxMediaRangeProtocol } from '../../../src/main/workbench/media/GlxMediaRangeProtocol'
import type { DocumentOperation, DocumentSnapshot } from '../../../src/shared/workbench/document'
import type { ExecutionRunRecord } from '../../../src/shared/workbench/execution'

const roots: string[] = []
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-1a-'))
  roots.push(root)
  const directory = path.join(root, 'private')
  return { root, directory, filename: path.join(root, '工程.glx'), host: new DocumentHostService(directory) }
}
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith('glx-1a-')) throw new Error('Unexpected test directory')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

const manifestId = '.guoling/manifest.json'
function manifest(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'text' || !snapshot.model.resources.glx) throw new Error('missing GLX model')
  return JSON.parse(snapshot.model.source)
}
function edit(host: DocumentHostService, snapshot: DocumentSnapshot, change: string | DocumentOperation['mutation']) {
  const { documentId, epoch, revision } = snapshot
  return host.registry.get(documentId).execute({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: randomUUID(), mutation: typeof change === 'string'
      ? { type: 'command', command: { type: 'markdown.replace', source: JSON.stringify({ ...manifest(snapshot), title: change }) } }
      : change })
}
async function diskTitle(file: string, password?: string) {
  const opened = await openGlx(file, password)
  try { return JSON.parse((await opened.readEntry(manifestId)).toString()).title }
  finally { await opened.close() }
}

it('reuses the canonical session, publishes the captured revision and preserves later edits, undo and conflicts', async () => {
  const { host, directory, filename } = await setup()
  const draft = await host.createGlx(createGlxModel({ title: '初稿', files: { 'pages/p.html': Buffer.from('<p>正文</p>') } }))
  const saved = await host.saveGlx(draft.documentId, filename)
  expect(saved.dirty).toBe(false)
  const work = host.glx(draft.documentId).workspace
  await fs.stat(work)
  const initial = await openGlx(filename)
  try {
    expect(initial.header.keySlots.map(slot => slot.type)).toEqual(['app-wrap'])
    expect((await initial.readEntry('pages/p.html')).toString()).toBe('<p>正文</p>')
    expect([...initial.entries.keys()].some(name => name.includes('source-guoling.'))).toBe(false)
  } finally { await initial.close() }
  expect((await fs.readFile(filename)).includes('source-guoling.')).toBe(false)
  await host.operate({ type: 'close', documentId: draft.documentId })
  await expect(fs.stat(work)).rejects.toMatchObject({ code: 'ENOENT' })
  const cold = new DocumentHostService(directory)
  const [first, second] = await Promise.all([cold.open(filename), cold.open(filename)])
  const id = first.documentId
  expect(second.documentId).toBe(id)
  expect(cold.registry.size).toBe(1)
  expect(manifest(first).title).toBe('初稿')
  const session = cold.registry.get(id)
  expect((await edit(cold, first, '已捕获')).status).toBe('applied')
  expect((await edit(cold, second, '过时写入')).status).toBe('conflict')
  const frozen = session.read()
  let next: ReturnType<typeof edit> | undefined
  const saving = cold.registry.save(id, undefined, event => {
    if (event.status === 'saving') next = edit(cold, frozen, '后续手改')
  })
  await saving
  expect(await next).toMatchObject({ status: 'applied' })
  expect(await diskTitle(filename)).toBe('已捕获')
  expect(session.read()).toMatchObject({ revision: frozen.revision + 1, dirty: true })
  await expect(cold.registry.save(id, undefined, undefined, {
    runId: randomUUID(), operationId: randomUUID(), requestDigest: 'fixed', expectedDocument: {
      documentId: id, epoch: frozen.epoch, revision: frozen.revision,
    },
  })).rejects.toMatchObject({ code: 'save-version-changed' })
  expect((await edit(cold, session.read(), { type: 'undo' })).status).toBe('applied')
  expect(manifest(session.read()).title).toBe('已捕获')
  expect((await edit(cold, session.read(), { type: 'redo' })).status).toBe('applied')
  expect(manifest(session.read()).title).toBe('后续手改')
  const latest = await cold.saveToPath(id)
  await cold.registry.close(id)
  const reopened = await cold.open(filename)
  expect(reopened.revision).toBe(latest.revision)
  expect(manifest(reopened).title).toBe('后续手改')
  await fs.appendFile(filename, 'external')
  await expect(cold.saveGlx(reopened.documentId)).rejects.toThrow()
  expect((await fs.readFile(filename)).subarray(-8).toString()).toBe('external')
  await cold.registry.close(reopened.documentId, { discardDirty: true })
})

it('removes app-wrap, requires the password on cold open and rotates the DEK on Save As and mode changes', async () => {
  const { root, host, filename, directory } = await setup()
  const pass = '离线🔑-' + randomUUID()
  const { documentId } = await host.createGlx(createGlxModel({ title: '加密前' }))
  await host.saveGlx(documentId, filename)
  const firstId = host.glx(documentId).container!.header.fileId
  await host.saveGlx(documentId, undefined, pass)
  const secured = host.glx(documentId).container!
  expect(secured.header.fileId).not.toBe(firstId)
  expect(secured.header.keySlots.map(slot => slot.type)).toEqual(['passphrase'])
  const raw = await fs.readFile(filename)
  expect(raw.includes('app-wrap')).toBe(false)
  expect(raw.includes(pass)).toBe(false)
  await host.registry.close(documentId)
  const cold = new DocumentHostService(directory)
  await expect(cold.open(filename)).rejects.toBeInstanceOf(GlxError)
  await expect(cold.open(filename, 'wrong')).rejects.toBeInstanceOf(GlxError)
  expect(cold.registry.size).toBe(0)
  const unlocked = await cold.open(filename, pass)
  expect(manifest(unlocked).title).toBe('加密前')
  expect((await edit(cold, unlocked, '另存内容')).status).toBe('applied')
  const copy = path.join(root, '另一份.glx')
  await cold.saveGlx(unlocked.documentId, copy)
  const second = cold.glx(unlocked.documentId).container!
  expect(second.key.dek.equals(secured.key.dek)).toBe(false)
  expect(await diskTitle(copy, pass)).toBe('另存内容')
  expect(await diskTitle(filename, pass)).toBe('加密前')
  await cold.saveGlx(unlocked.documentId, undefined, null)
  expect(cold.glx(unlocked.documentId).encryption).toBe('app-wrap')
  await cold.registry.close(unlocked.documentId)
  expect(await diskTitle(copy)).toBe('另存内容')
}, 20000)

it.each(['original', 'recovery'])('keeps the other protected draft writable after closing the %s', async closeFirst => {
  const { root, host, filename } = await setup()
  const passphrase = randomUUID()
  const original = await host.createGlx(createGlxModel({ title: '原稿' }), passphrase)
  const recovery = await host.createGlxRecovery(original.documentId, createGlxModel({ title: '恢复稿',
    files: { 'proposal/index.html': Buffer.from('<h1>外接提议</h1>') } }))
  const recoveredPath = path.join(root, '外接修改恢复.glx')
  const drafts = [{ snapshot: original, filename, title: '原稿' }, { snapshot: recovery, filename: recoveredPath, title: '恢复稿' }]
  if (closeFirst === 'recovery') drafts.reverse()
  for (const [i, item] of drafts.entries()) {
    const { snapshot } = item
    expect(host.glx(snapshot.documentId).encryption).toBe('passphrase')
    if (i === 1) {
      item.title += '续编'
      expect((await edit(host, snapshot, item.title)).status).toBe('applied')
    }
    const saved = await host.saveGlx(snapshot.documentId, item.filename)
    expect(saved.dirty).toBe(false)
    await host.operate({ type: 'close', documentId: snapshot.documentId })
  }
  for (const item of drafts) {
    await expect(host.open(item.filename)).rejects.toBeInstanceOf(GlxError)
    const reopened = await host.open(item.filename, passphrase)
    expect(manifest(reopened).title).toBe(item.title)
    if (item.filename === recoveredPath)
      expect(Buffer.from(reopened.model.resources.assets['proposal/index.html']).toString()).toBe('<h1>外接提议</h1>')
    await host.operate({ type: 'close', documentId: reopened.documentId })
  }
}, 15_000)

it('discovers an unindexed password-protected checkpoint without exposing its title or losing the real owner', async () => {
  const { root, directory, host } = await setup()
  const passphrase = randomUUID(), title = '未落索引-' + randomUUID()
  const draft = await host.createGlx(createGlxModel({ title }), passphrase)
  const journal = (await fs.readdir(directory)).find(name => name.endsWith('.journal'))!
  const interrupted = path.join(root, 'crash-before-index')
  await fs.mkdir(interrupted)
  await fs.copyFile(path.join(directory, journal), path.join(interrupted, journal))
  await host.glx(draft.documentId).close(false)
  const cold = new DocumentHostService(interrupted)
  const [item] = await cold.internalAPI.recoverySummaries!()
  expect(item).toMatchObject({ glx: true, locked: true, dirty: true, recoverable: true })
  expect(JSON.stringify(item)).not.toContain(title)
  await expect(cold.restoreGlx(item!.documentId, 'wrong')).rejects.toThrow()
  const restored = await cold.restoreGlx(item!.documentId, passphrase)
  expect(restored.documentId).toBe(draft.documentId)
  expect(manifest(restored).title).toBe(title)
  await cold.glx(restored.documentId).close(false)
})

it('restores a password-only untitled checkpoint after losing the in-memory key, without replaying its edit', async () => {
  const { directory, host, filename } = await setup()
  const pass = randomUUID(), title = '未保存-' + randomUUID()
  const draft = await host.createGlx(createGlxModel({ title: '原稿' }), pass)
  expect(await edit(host, draft, title)).toMatchObject({ status: 'applied' })
  // Drop key and handles without Session.finalize or a successful file save.
  await host.glx(draft.documentId).close(false)
  const next = new DocumentHostService(directory)
  await expect(next.restoreGlx(draft.documentId, pass + '!')).rejects.toThrow()
  await expect(next.restoreGlx(draft.documentId)).rejects.toThrow()
  const recovered = await next.restoreGlx(draft.documentId, pass)
  expect(recovered).toMatchObject({ dirty: true, revision: draft.revision + 1, undoDepth: 1 })
  expect(recovered.epoch).not.toBe(draft.epoch)
  expect(manifest(recovered).title).toBe(title)
  await next.saveGlx(recovered.documentId, filename)
  await next.registry.close(recovered.documentId)
  expect(await diskTitle(filename, pass)).toBe(title)
}, 15000)

it('rebinds new disk media, retains it through unbound recovery and saves an independent file', async () => {
  const { host, root, directory, filename } = await setup()
  const { documentId } = await host.createGlx(createGlxModel({ title: 'original' }))
  const saved = await host.saveGlx(documentId, filename)
  const driver = host.glx(documentId), old = driver.container!
  const id = 'media/' + randomUUID(), data = randomBytes(256)
  const ref = { digest: createHash('sha256').update(data).digest('hex'), size: data.length, chunkSize: 65536 as const,
    mime: 'video/mp4', storageRef: id }
  const external = path.join(root, 'external.glx')
  await writeGlx(external, old.key, [
    ...Array.from(old.entries.values(), ({ id, size, digest }) => ({ id, size, digest })), { id, data },
  ], old, { revision: 1, media: { [id]: ref } })
  await fs.writeFile(filename, await fs.readFile(external))
  const observed = await host.observeFile(documentId)
  const current = await host.reconcileFile({ documentId, epoch: saved.epoch, baseRevision: saved.revision,
    bindingVersion: observed.bindingVersion, version: observed.version, choice: 'disk' })
  expect(current.dirty).toBe(false)
  const protocol = new GlxMediaRangeProtocol()
  const { url } = protocol.authorize(host.registry.get(documentId), id)
  expect(Buffer.from(await (await protocol.handle(new Request(url))).arrayBuffer()).equals(data)).toBe(true)
  protocol.close()
  expect(await edit(host, current, 'unbound')).toMatchObject({ status: 'applied' })
  await fs.writeFile(path.join(driver.mediaDirectory, 'interrupted.glx.part'), randomBytes(33))
  await driver.close(false)
  const next = new DocumentHostService(directory)
  await next.operate({ type: 'restore', mode: 'unbound', documentId })
  expect(next.registry.get(documentId).read().binding.kind).toBe('untitled')
  const copy = path.join(root, 'new.glx')
  await next.saveGlx(documentId, copy)
  const published = next.glx(documentId).container!
  expect(published.key.dek.equals(old.key.dek)).toBe(false)
  expect((await published.readChunk(id, 0)).equals(data)).toBe(true)
  await next.registry.close(documentId)
})

it('does not acknowledge a published password change with a stale app reader', async () => {
  const { host, filename } = await setup()
  const { documentId } = await host.createGlx(createGlxModel({ title: 'protected' }))
  await host.saveGlx(documentId, filename)
  const rename = fs.rename.bind(fs)
  const fault = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to)
    if (to === filename) throw new Error('interrupted publication ACK')
  })
  const pass = randomUUID()
  try { await expect(host.saveGlx(documentId, undefined, pass)).rejects.toMatchObject({ publication: 'unknown' }) }
  finally { fault.mockRestore() }
  await expect(host.saveGlx(documentId)).rejects.toThrow()
  await expect(openGlx(filename)).rejects.toBeInstanceOf(GlxError)
  expect(await diskTitle(filename, pass)).toBe('protected')
  await host.registry.close(documentId)
}, 15000)

it('reads a staged version from offset zero without moving or closing the publishing handle', async () => {
  const { filename } = await setup()
  const writer = await fs.open(filename, 'wx+')
  try {
    const data = randomBytes(65536 * 17 + 3)
    await writer.writeFile(data)
    expect(await glxFileVersion(filename, writer)).toBe(createHash('sha256').update(data).digest('hex'))
    await writer.writeFile('suffix')
    expect(await glxFileVersion(filename, writer)).toBe(createHash('sha256').update(data).update('suffix').digest('hex'))
  } finally { await writer.close() }
})

it('reuses multiple batches of untouched assets at new offsets and keeps the final partial block', async () => {
  const { root, filename } = await setup()
  const key = await createGlxKey(), large = randomBytes(65536 * 34 + 11)
  const next = path.join(root, 'revised.glx')
  const inputs = (title: string) => [
    { id: 'note.html', data: Buffer.from(title) }, { id: 'image.png', data: large },
    { id: 'end.txt', data: Buffer.from('tail') },
  ]
  await writeGlx(filename, key, inputs('start'))
  const original = await openGlx(filename)
  try {
    const written = await writeGlx(next, key, inputs('longer heading'), original)
    expect(written.reusedByEntry['image.png']).toBe(35)
    const opened = await openGlx(next)
    try {
      expect(opened.version).toBe(written.version)
      expect((await opened.readEntry('image.png')).equals(large)).toBe(true)
      expect((await opened.readEntry('end.txt')).toString()).toBe('tail')
    } finally { await opened.close() }
  } finally { await original.close() }
})

it('authenticates the header, index and each chunk including its file, entry, position and count', async () => {
  const { root, filename } = await setup()
  const key = await createGlxKey(), id = 'pages/main.html'
  const data = randomBytes(65536 * 2 + 13)
  await writeGlx(filename, key, [{ id, data }])
  const opened = await openGlx(filename)
  const [a, b] = opened.entries.get(id)!.chunks
  try {
    expect((await opened.readChunk(id, 1)).equals(data.subarray(65536, 131072))).toBe(true)
    const changed = Buffer.from(data)
    changed[65540] ^= 1
    const next = await writeGlx(path.join(root, 'partial.glx'), key, [{ id, data: changed }], opened)
    expect(next).toMatchObject({ reusedChunks: 2, encryptedChunks: 1 })
  }
  finally { await opened.close() }
  const raw = await fs.readFile(filename)
  const block = raw.subarray(a.offset, a.offset + a.length)
  const aad = (entry = id, index = 0, count = 3, file = key.header.fileId) => glxChunkAAD(file, entry, index, count)
  expect(unsealGlx(key.dek, aad(), block).equals(data.subarray(0, 65536))).toBe(true)
  for (const invalid of [aad('other'), aad(id, 1), aad(id, 0, 4), aad(id, 0, 3, 'other')])
    expect(() => unsealGlx(key.dek, invalid, block)).toThrow(GlxError)
  const flipped = Buffer.from(raw)
  flipped[a.offset + 30] ^= 1
  const reordered = Buffer.from(raw)
  raw.copy(reordered, a.offset, b.offset, b.offset + b.length)
  block.copy(reordered, b.offset)
  const missing = Buffer.from(raw)
  const slots = raw.indexOf('"keySlots"')
  expect(slots).toBeGreaterThan(0)
  missing[slots + 1] ^= 1
  const index = Buffer.from(raw)
  index[index.length - 7] ^= 1
  for (const damaged of [flipped, reordered, missing, index, raw.subarray(0, -1)]) {
    const target = path.join(root, randomUUID() + '.glx')
    await fs.writeFile(target, damaged)
    await expect(openGlx(target)).rejects.toBeInstanceOf(GlxError)
  }
})

it('reaps dead process workspaces without deleting live workspaces, recovery media or unrelated directories', async () => {
  const { directory } = await setup()
  const workspace = new GlxWorkspace(directory)
  const live = await workspace.create('active')
  const media = await workspace.mediaDirectory('active')
  const orphan = path.join(path.dirname(live), 'session-2147483647-' + randomUUID())
  const unrelated = path.join(path.dirname(live), 'not-a-session')
  await fs.mkdir(unrelated)
  await fs.mkdir(orphan)
  await fs.writeFile(path.join(orphan, 'orphan.cache'), 'disposable')
  await new GlxWorkspace(directory).ready
  await expect(fs.stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const item of [live, media, unrelated]) expect((await fs.stat(item)).isDirectory()).toBe(true)
  await workspace.close('active')
  for (const item of [live, media]) await expect(fs.stat(item)).rejects.toMatchObject({ code: 'ENOENT' })
})

async function scan(root: string, ...secrets: string[]): Promise<string[]> {
  // The rebuildable index publishes by rename. If it moved during traversal,
  // enumerate again so we check its published contents too.
  for (let attempt = 0; ; attempt++) {
    try { return await scanOnce(root, secrets) }
    catch (error) {
      if (attempt >= 3 || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
async function scanOnce(root: string, secrets: string[]) {
  const files = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const found: string[] = []
  for (const item of files) {
    if (!item.isFile()) continue
    const filename = path.join(item.parentPath, item.name)
    found.push(path.relative(root, filename))
    const raw = await fs.readFile(filename)
    for (const secret of secrets) {
      expect(raw.includes(secret), filename).toBe(false)
      expect(raw.includes(Buffer.from(secret, 'utf16le')), filename).toBe(false)
    }
  }
  return found
}

it('keeps offline run and review records encrypted when a restarted store republishes without a document session', async () => {
  const { root, host } = await setup()
  const { documentId } = await host.createGlx(createGlxModel({ title: 'offline' }))
  const secret = 'GLX_OFFLINE_' + randomUUID(), runId = randomUUID(), callId = randomUUID()
  const runs = path.join(root, 'runs'), reviews = path.join(root, 'reviews')
  const record = { schemaVersion: 1, runId, version: 1, status: 'running', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'offline', documents: [{ documentId, writable: [] }] },
    messages: [{ role: 'user', content: secret }], tools: [], requests: [] } as unknown as ExecutionRunRecord
  await new ExecutionRunStore(runs).save(record)
  const reviewId = randomUUID()
  await new ChangeReviewStore(reviews, documentId).save({ schemaVersion: 1, runId: reviewId, callId, name: 'edit',
    path: 'untitled', before: { kind: 'unavailable', reason: secret } })
  await host.registry.close(documentId, { discardDirty: true })
  vi.resetModules()
  const { ExecutionRunStore: ColdRuns } = await import('../../../src/main/workbench/execution/ExecutionRunStore')
  const { ChangeReviewStore: ColdReviews } = await import('../../../src/main/workbench/review/ChangeReviewStore')
  const restarted = new ColdRuns(runs), reopened = new ColdReviews(reviews)
  const read = await restarted.read(runId), capture = await reopened.read(reviewId, callId)
  expect(read?.messages).toEqual(record.messages)
  expect(capture?.before).toMatchObject({ reason: secret })
  await restarted.save({ ...read!, version: 2 }, { checkpoint: true })
  await reopened.save(capture!)
  await scan(root, secret)
})

it('protects real journals, unsubmitted inputs, run checkpoints and deltas, review metadata and before blobs', async () => {
  const { root, directory, filename, host } = await setup()
  const secret = 'GLX_SECRET_' + randomUUID()
  const pass = 'GLX_PASSWORD_' + randomUUID()
  const created = await host.createGlx(createGlxModel({ title: secret, files: {
    'pages/one.html': Buffer.from('<p>' + secret + '</p>'),
  } }), pass)
  const { documentId, epoch } = created
  const saved = await host.saveGlx(documentId, filename)
  const conflict = { documentId, epoch, source: secret, diskVersion: 'test', conflictBaseline: secret,
    hunks: [{ id: 'conflict-1-2', text: secret + ' input' }] }
  await host.writeAuthoringDrafts(documentId, { sourceConflicts: [conflict] })
  expect((await host.readAuthoringDrafts(documentId))?.sourceConflicts).toEqual([conflict])
  // A clean file with only raw input must appear in recovery without ever
  // offering the protected input as a standalone text document.
  vi.resetModules()
  const { DocumentHostService: RestartedHost } = await import('../../../src/main/workbench/DocumentHostService')
  const picker = new RestartedHost(directory)
  await vi.waitFor(async () => {
    expect(await picker.operate({ type: 'recovery-summaries' })).toContainEqual(expect.objectContaining({ documentId, glx: true, locked: true, recoverable: true }))
  })
  expect(await picker.operate({ type: 'recoverable' })).toEqual([])
  expect((await edit(host, saved, secret + ' unsaved')).status).toBe('applied')
  const journal = createDocumentJournal({ directory })
  const recovered = await journal.recover(documentId)
  expect(recovered?.model).toMatchObject({ source: expect.stringContaining(secret + ' unsaved'), resources: { glx: { media: {} } } })

  const runId = randomUUID(), runDir = path.join(root, 'runs')
  const runs = new ExecutionRunStore(runDir)
  const record = { schemaVersion: 1, runId, version: 1, status: 'running', createdAt: 1, updatedAt: 1,
    input: { conversationId: 'glx', documents: [{ documentId, writable: [] }] },
    messages: [{ role: 'user', content: secret + 'x'.repeat(4096) }], tools: [], requests: [] } as unknown as ExecutionRunRecord
  await runs.save(record)
  const updated = { ...record, version: 2, messages: [...record.messages, { role: 'user' as const, content: secret + ' change' }] } as ExecutionRunRecord
  await runs.save(updated)
  expect((await new ExecutionRunStore(runDir).read(runId))?.messages).toEqual(updated.messages)
  // Author-supplied original and explicit rollback output are outside app storage.
  const original = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-1a-author-'))
  roots.push(original)
  const external = path.join(original, 'author.txt')
  await fs.writeFile(external, secret)
  const reviewDir = path.join(root, 'review')
  const store = new ChangeReviewStore(reviewDir, documentId)
  const before = await store.captureFile(external)
  const callId = randomUUID()
  const capture = { schemaVersion: 1 as const, runId, callId, name: 'edit', path: external, before }
  await store.save(capture)
  expect(await new ChangeReviewStore(reviewDir).read(runId, callId)).toEqual(capture)
  const restored = path.join(original, 'restored.txt')
  await store.writeBefore(before, restored)
  expect(await fs.readFile(restored, 'utf8')).toBe(secret)

  const files = await scan(root, secret, pass)
  for (const suffix of ['.glx', '.journal', '.inputs-v2.json', '.changes', '.utf8'])
    expect(files.some(file => file.endsWith(suffix)), suffix).toBe(true)
  for (const folder of ['runs', 'review']) expect(files.some(file => file.startsWith(folder + path.sep) && file.endsWith('.json'))).toBe(true)
  await host.clearAuthoringDrafts(documentId)
  await host.registry.close(documentId, { discardDirty: true })
  await expect(store.read(runId, callId)).rejects.toThrow()
  const reopened = await host.open(filename, pass)
  expect(await store.read(runId, callId)).toEqual(capture)
  await host.registry.close(reopened.documentId)
  await scan(root, secret, pass)

  const legacy = path.join(root, 'legacy.txt')
  await fs.writeFile(legacy, 'ordinary')
  const source = await host.open(legacy)
  const session = host.registry.get(source.documentId)
  expect(await session.execute({ documentId: source.documentId, epoch: source.epoch, baseRevision: source.revision,
    actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: 'still ordinary' } } }))
    .toMatchObject({ status: 'applied' })
  await host.saveToPath(source.documentId)
  await host.registry.close(source.documentId)
  expect(await fs.readFile(legacy, 'utf8')).toBe('still ordinary')
}, 15000)
