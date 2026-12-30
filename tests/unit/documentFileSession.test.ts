// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentFileSession, mergeDocumentSources } from '../../src/renderer/documentFiles/documentFileSession'
import { createLessonDocumentFiles } from '../../src/main/lessonDocumentFiles'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { testDocumentHosts } from '../helpers/closeTestDocuments'

const hosts = testDocumentHosts()
const roots: string[] = [], views: DocumentFileSession[] = []
afterEach(async () => {
  for (const view of views.splice(0)) view.dispose()
  await hosts.close()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unexpected fixture path')
    await fs.rm(root, { recursive: true, force: true })
  }
})
async function fixture(source = 'old\n\nnotes', name = 'notes.md') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'markdown-main-session-')); roots.push(root)
  const filename = path.join(root, name); await fs.writeFile(filename, source)
  const ref = { kind: 'file' as const, path: filename }
  const journal = path.join(root, 'journal'), metadata = path.join(root, 'metadata')
  const { host, documents } = hosts.track(createMarkdownTestHost(journal))
  const files = createLessonDocumentFiles({ recoveryDirectory: metadata, validateTarget: async () => {}, documents })
  const port = { ...files, documents }, session = new DocumentFileSession(ref, port); views.push(session)
  await session.open()
  return { root, filename, ref, journal, metadata, host, documents, files, port, session }
}
async function observeNow(f: Awaited<ReturnType<typeof fixture>>) {
  const observed = await f.documents.observeFile(f.session.documentId!)
  await (f.session as unknown as { observe(observation: typeof observed): Promise<void> }).observe(observed)
}

async function conflictRecoveryFixture() {
  const f = await fixture('A\nkeep\nC')
  f.session.edit('A local\nkeep\nC local'); await f.session.drain()
  await fs.writeFile(f.filename, 'A remote\nkeep\nC remote'); await observeNow(f)
  const hunk = f.session.getSnapshot().conflictHunks[0]!
  f.session.setConflictDraft(hunk.id, 'teacher manual input')
  expect(await f.session.preserveDraft()).toBe(true)
  const recovery = await f.documents.readAuthoringDrafts(f.session.documentId!)
  const record = recovery!.sourceConflicts![0]!
  f.session.dispose()
  return { ...f, recovery: recovery!, record, hunk }
}

describe('Source conflict raw recovery', () => {
  it('restores matching source, disk and hunk baseline and claims only after durable possession', async () => {
    const f = await conflictRecoveryFixture()
    const claim = vi.spyOn(f.documents, 'claimAuthoringDrafts')
    const write = vi.spyOn(f.documents, 'writeAuthoringDrafts')
    const view = new DocumentFileSession(f.ref, f.port); views.push(view); await view.open()
    expect(view.getSnapshot().conflictDrafts).toEqual({ [f.hunk.id]: 'teacher manual input' })
    expect(view.getSnapshot().retainedSourceConflicts).toEqual([])
    expect(claim).toHaveBeenCalledWith(view.documentId, view.committedDocument!.epoch,
      f.recovery.recoveryRecords!.filter(record => record.kind === 'sourceConflict').map(({ id, digest }) => ({ id, digest })))
    expect(write).toHaveBeenCalledWith(view.documentId, { retainedRecords: [], sourceConflicts: [expect.objectContaining({ conflictBaseline: f.record.conflictBaseline })] }, view.committedDocument!.epoch)
    expect(claim.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]!)
    expect(view.committedDocument!.model).toMatchObject({ source: f.record.source })
  })

  it('cold restores matching raw into the new epoch and clears the claimed original when that input is removed', async () => {
    const f = await conflictRecoveryFixture(), restarted = hosts.track(createMarkdownTestHost(f.journal))
    const claim = vi.spyOn(restarted.documents, 'claimAuthoringDrafts')
    const view = new DocumentFileSession(f.ref, { ...f.port, documents: restarted.documents }); views.push(view); await view.open()
    expect(view.committedDocument!.epoch).not.toBe(f.record.epoch)
    expect(view.getSnapshot().conflictDrafts).toEqual({ [f.hunk.id]: 'teacher manual input' })
    expect(claim).toHaveBeenCalledOnce()
    const owned = await restarted.documents.readAuthoringDrafts(view.documentId!)
    expect(owned!.sourceConflicts).toHaveLength(1)
    expect(owned!.sourceConflicts![0]!.epoch).toBe(view.committedDocument!.epoch)
    view.removeConflictDraft(f.hunk.id); expect(await view.preserveDraft()).toBe(true)
    expect(await restarted.documents.readAuthoringDrafts(view.documentId!)).toBeNull()
  })

  it.each(['source', 'diskVersion', 'conflictBaseline', 'legacy'] as const)('retains %s mismatch without restoring offset IDs or claiming it', async field => {
    const f = await conflictRecoveryFixture()
    const record = { ...f.record }
    if (field === 'legacy') delete record.conflictBaseline
    else record[field] = `${record[field]} changed`
    vi.spyOn(f.documents, 'readAuthoringDrafts').mockResolvedValue({ advanced: [], properties: [], sourceConflicts: [record],
      recoveryRecords: [{ id: 'original-id', digest: 'original-digest', ownerDocumentId: record.documentId, kind: 'sourceConflict', value: record }] })
    const claim = vi.spyOn(f.documents, 'claimAuthoringDrafts')
    const view = new DocumentFileSession(f.ref, f.port); views.push(view); await view.open()
    expect(view.getSnapshot().conflictHunks.some(hunk => hunk.id === f.hunk.id)).toBe(true)
    expect(view.getSnapshot().conflictDrafts).toEqual({})
    expect(view.getSnapshot().retainedSourceConflicts).toEqual([record])
    expect(view.getSnapshot().error).toContain('冲突基线')
    expect(claim).not.toHaveBeenCalled()
    view.setConflictDraft(f.hunk.id, 'new current input'); expect(await view.preserveDraft()).toBe(true)
    expect(view.getSnapshot().retainedSourceConflicts).toEqual([record])
  })

  it('keeps distinct matching candidates visible without silently selecting the last input', async () => {
    const f = await conflictRecoveryFixture()
    const other = { ...f.record, hunks: f.record.hunks.map(hunk => ({ ...hunk, text: 'different original input' })) }
    vi.spyOn(f.documents, 'readAuthoringDrafts').mockResolvedValue({ advanced: [], properties: [], sourceConflicts: [f.record, other] })
    const claim = vi.spyOn(f.documents, 'claimAuthoringDrafts')
    const view = new DocumentFileSession(f.ref, f.port); views.push(view); await view.open()
    expect(view.getSnapshot().conflictDrafts).toEqual({})
    expect(view.getSnapshot().retainedSourceConflicts).toEqual([f.record, other])
    expect(view.getSnapshot().error).toContain('多份不同')
    expect(claim).not.toHaveBeenCalled()
  })

  it('retains same-epoch rejected raw durably when a remounted editor writes a new hunk draft', async () => {
    const f = await conflictRecoveryFixture()
    await fs.writeFile(f.filename, 'A other remote\nkeep\nC other remote')
    const view = new DocumentFileSession(f.ref, f.port); views.push(view); await view.open()
    expect(view.committedDocument!.epoch).toBe(f.record.epoch)
    expect(view.getSnapshot().conflictDrafts).toEqual({})
    expect(view.getSnapshot().retainedSourceConflicts).toEqual([f.record])
    view.setConflictDraft(view.getSnapshot().conflictHunks[0]!.id, 'new same-epoch input')
    expect(await view.preserveDraft()).toBe(true)
    const retained = await f.documents.readAuthoringDrafts(view.documentId!)
    expect(retained!.sourceConflicts!.flatMap(candidate => candidate.hunks.map(hunk => hunk.text)))
      .toEqual(expect.arrayContaining(['teacher manual input', 'new same-epoch input']))
    expect(retained!.recoveryRecords!.some(candidate => candidate.id === f.recovery.recoveryRecords![0]!.id)).toBe(true)
  })
})

describe('Markdown projection on the main document owner', () => {
  it('keeps the save ACK source as merge base when a later disk version arrives before observation', async () => {
    const f = await fixture('A base\nB base\nC base')
    f.session.edit('A base\nB saved\nC base'); await f.session.drain()
    const save = f.documents.save.bind(f.documents)
    let saved = false
    vi.spyOn(f.documents, 'save').mockImplementation(async id => {
      const snapshot = await save(id)
      await fs.writeFile(f.filename, 'A base\nB saved\nC external')
      saved = true
      return snapshot
    })
    const observe = f.documents.observeFile.bind(f.documents)
    vi.spyOn(f.documents, 'observeFile').mockImplementation(async id => {
      const observation = await observe(id)
      if (saved) { saved = false; f.session.edit('A teacher\nB saved\nC base'); await f.session.drain() }
      return observation
    })
    expect(await f.session.flush()).toBe(true)
    expect(f.session.getSnapshot().source).toBe('A teacher\nB saved\nC external')
    expect(f.session.getSnapshot().conflictHunks).toHaveLength(0)
  })

  it('uses the actual Main save capture when the ACK already contains a newer teacher edit', async () => {
    const f = await fixture('A base\nB base\nC base')
    f.session.edit('A base\nB saved\nC base'); await f.session.drain()
    let edited = false
    const stop = f.documents.subscribe(event => {
      const saving = event.type === 'changed' ? event.snapshot.saving : event.type === 'state' ? event.head.saving : false
      if (saving && !edited) {
        edited = true; f.session.edit('A teacher\nB saved\nC base')
      }
    })
    const save = f.documents.save.bind(f.documents)
    vi.spyOn(f.documents, 'save').mockImplementation(async id => {
      const snapshot = await save(id)
      expect(snapshot.dirty).toBe(true)
      await fs.writeFile(f.filename, 'A base\nB saved\nC external')
      return snapshot
    })
    try {
      expect(await f.session.flush()).toBe(true)
      expect(f.session.getSnapshot().source).toBe('A teacher\nB saved\nC external')
    } finally { stop() }
  })

  it.each([true, false])('saves the next edit to the copy only after Save As succeeds (%s)', async confirmed => {
    const f = await fixture('原稿')
    const target = path.join(f.root, 'copy.md')
    f.session.edit('第一稿')
    let start!: () => void, finish!: () => void
    const started = new Promise<void>(resolve => { start = resolve })
    const waiting = new Promise<void>(resolve => { finish = resolve })
    const dialog = vi.spyOn(f.documents, 'saveWithDialog').mockImplementation(async id => {
      const snapshot = confirmed ? await f.documents.save(id, target) : null
      start()
      await waiting
      return snapshot
    })
    const copy = f.session.saveAs()
    await started
    f.session.edit('第二稿')
    const save = f.session.flush()
    finish()
    expect(await copy).toBe(confirmed)
    expect(await save).toBe(confirmed)
    expect(dialog).toHaveBeenCalledOnce()
    expect(await fs.readFile(f.filename, 'utf8')).toBe('原稿')
    if (confirmed) expect(await fs.readFile(target, 'utf8')).toBe('第二稿')
    expect(f.session.getSnapshot()).toMatchObject({ source: '第二稿', dirty: !confirmed })
  })

  it.runIf(process.platform === 'win32')('follows the confirmed Save As binding from K.md to K.md without changing an earlier task ref', async () => {
    const f = await fixture('原稿', 'K.md')
    const original = f.session.ref
    const target = path.join(f.root, 'K.md')
    await fs.writeFile(target, '副本', { flag: 'wx' })
    f.session.edit('另存稿')
    vi.spyOn(f.documents, 'saveWithDialog').mockImplementation(id => f.host.saveToPath(id, target, true))
    expect(await f.session.saveAs()).toBe(true)
    expect(f.session.ref).toEqual({ kind: 'file', path: target })
    expect(f.session.getSnapshot().disk?.ref).toEqual(f.session.ref)
    expect(original).toEqual({ kind: 'file', path: f.filename })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('原稿')
    expect(await fs.readFile(target, 'utf8')).toBe('另存稿')
  })

  it('keeps the Save As ACK source as base when the new location is externally edited before its observation', async () => {
    const f = await fixture('A\nB\nC')
    f.session.edit('A\nB saved\nC'); await f.session.drain()
    const target = path.join(f.root, 'copy.md')
    vi.spyOn(f.documents, 'saveWithDialog').mockImplementation(async id => {
      const saved = await f.documents.save(id, target)
      await fs.writeFile(target, 'A\nB saved\nC external')
      return saved
    })
    const observe = f.documents.observeFile.bind(f.documents)
    let edited = false
    vi.spyOn(f.documents, 'observeFile').mockImplementation(async id => {
      const observation = await observe(id)
      if (!edited) { edited = true; f.session.edit('A teacher\nB saved\nC'); await f.session.drain() }
      return observation
    })
    expect(await f.session.saveAs()).toBe(true)
    expect(f.session.ref).toEqual({ kind: 'file', path: target })
    await observeNow(f)
    expect(f.session.getSnapshot().source).toBe('A teacher\nB saved\nC external')
  })

  it('rebases a merge on the teacher input acknowledged while its second drain is waiting', async () => {
    const f = await fixture('A base\nB base\nC base')
    f.session.edit('A teacher\nB base\nC base'); await f.session.drain()
    await fs.writeFile(f.filename, 'A base\nB base\nC external')
    const read = f.documents.read.bind(f.documents)
    let reads = 0, release!: () => void, entered!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    const waiting = new Promise<void>(resolve => { entered = resolve })
    vi.spyOn(f.documents, 'read').mockImplementation(async id => {
      if (++reads === 2) { entered(); await paused }
      return read(id)
    })
    const coordination = observeNow(f)
    await waiting
    f.session.edit('A teacher\nB teacher\nC base')
    await vi.waitFor(async () => expect((await read(f.session.documentId!)).model).toMatchObject({ source: 'A teacher\nB teacher\nC base' }))
    release(); await coordination
    expect(f.session.getSnapshot().source).toBe('A teacher\nB teacher\nC external')
    expect(await f.session.flush()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('A teacher\nB teacher\nC external')
  })

  it('recomputes each disk version from the real local source instead of its previous remote preview', async () => {
    const f = await fixture('A\nB\nC')
    f.session.edit('A local\nB\nC'); await f.session.drain()
    await fs.writeFile(f.filename, 'A remote1\nB\nC remote1'); await observeNow(f)
    expect(f.session.getSnapshot().source).toContain('C remote1')
    expect(f.session.getSnapshot().conflictHunks).toHaveLength(1)
    await fs.writeFile(f.filename, 'A remote2\nB\nC'); await observeNow(f)
    expect(f.session.getSnapshot().conflictHunks).toHaveLength(1)
    expect(f.session.getSnapshot().source).toBe('A local\nB\nC')
    await f.session.resolveConflictHunk(f.session.getSnapshot().conflictHunks[0]!.id, 'remote')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('A remote2\nB\nC')
  })
  it('saves manual choices after polling the same disk version', async () => {
    const f = await fixture('北门\n观察\n白鹭\n行程\n铅笔', '计划.txt')
    f.session.edit('东门\n观察\n野鸭\n行程\n彩笔'); await f.session.drain()
    await fs.writeFile(f.filename, '西门\n观察\n灰雁\n行程\n铅笔'); await observeNow(f)
    const [gate, bird] = f.session.getSnapshot().conflictHunks
    await f.session.resolveConflictHunk(gate!.id, 'local')
    f.session.setConflictDraft(bird!.id, '灰雁和野鸭')
    await observeNow(f)
    await f.session.resolveConflictHunk(bird!.id, 'local', '灰雁和野鸭')
    expect(f.session.getSnapshot()).toMatchObject({ conflict: null, dirty: false })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('东门\n观察\n灰雁和野鸭\n行程\n彩笔')
  })
  it.each(['another line', 'the same answer', 'while typing the next answer'])(
    'rechecks a manually restored original when the disk changes %s', async change => {
      const f = await fixture('N Gate\nDate\nRobin\nVisit\nPen', 'route.txt')
      f.session.edit('E Gate\nDate\nDuck\nVisit\nPen')
      await f.session.drain()
      await fs.writeFile(f.filename, 'W Gate\nDate\nCrow\nVisit\nPen')
      await observeNow(f)
      const [gate, bird] = f.session.getSnapshot().conflictHunks
      f.session.setConflictDraft(gate!.id, 'N')
      await f.session.resolveConflictHunk(gate!.id, 'local', 'N')
      const changedGate = change === 'the same answer'
      const manual = change === 'while typing the next answer' ? 'Duck and Owl' : undefined
      if (manual) f.session.setConflictDraft(bird!.id, manual)
      const newer = (changedGate ? 'S' : 'W') + ' Gate\nDate\nCrow\nVisit\nPencil'
      await fs.writeFile(f.filename, newer)
      await observeNow(f)
      expect(f.session.getSnapshot().source).toMatch(/^N Gate/)
      await f.session.resolveConflictHunk(bird!.id, 'local', manual)
      if (changedGate) {
        expect(await fs.readFile(f.filename, 'utf8')).toBe(newer)
        expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: 'N', remote: 'S' }])
        await f.session.resolveConflictHunk(gate!.id, 'remote')
      }
      expect(f.session.getSnapshot().conflict).toBeNull()
      if (manual) expect(await f.session.flush()).toBe(true)
      expect(await fs.readFile(f.filename, 'utf8')).toBe((changedGate ? 'S' : 'N') + ' Gate\nDate\n' + (manual ?? 'Duck') + '\nVisit\nPencil')
    })
  it.each(['one poll agrees', 'another line changes', 'the file temporarily moves', 'the draft reopens', 'the draft reopens after a failed write'])('keeps a restored answer when %s', async change => {
    const f = await fixture('北门\n观察\n白鹭\n行程\n铅笔', '计划.txt')
    f.session.edit('东门\n观察\n野鸭\n行程\n铅笔')
    await f.session.drain()
    await fs.writeFile(f.filename, '西门\n观察\n灰雁\n行程\n铅笔')
    await observeNow(f)
    const [gate, bird] = f.session.getSnapshot().conflictHunks
    f.session.setConflictDraft(gate!.id, '北')
    const failRecovery = change === 'the draft reopens after a failed write'
    if (failRecovery) {
      expect(await f.session.preserveDraft()).toBe(true)
      vi.spyOn(f.documents, 'writeAuthoringDrafts')
        .mockRejectedValueOnce(new Error('合并选择未保存'))
        .mockRejectedValueOnce(new Error('关闭时仍未保存'))
    }
    await f.session.resolveConflictHunk(gate!.id, 'local', '北')
    if (change === 'the draft reopens' || failRecovery) {
      const epoch = f.session.committedDocument!.epoch
      if (failRecovery) expect(await f.session.preserveAndClose()).toBe(false)
      expect(await f.session.preserveAndClose()).toBe(true)
      const restarted = hosts.track(createMarkdownTestHost(f.journal))
      const view = new DocumentFileSession(f.ref, { ...f.port, documents: restarted.documents })
      views.push(view); await view.open()
      expect(view.committedDocument!.epoch).not.toBe(epoch)
      expect(view.getSnapshot()).toMatchObject({ recovery: true, conflictHunks: [{ id: bird!.id }] })
      await view.resolveConflictHunk(bird!.id, 'local')
      expect(await fs.readFile(f.filename, 'utf8')).toBe('北门\n观察\n野鸭\n行程\n铅笔')
      expect(await restarted.documents.readAuthoringDrafts(view.documentId!)).toBeNull()
      return
    }
    const latest = '南门\n观察\n灰雁\n行程\n彩笔'
    if (change === 'the file temporarily moves') {
      const moved = path.join(f.root, '移走.txt')
      await fs.rename(f.filename, moved)
      await observeNow(f)
      expect(f.session.getSnapshot().conflict).toBe('deleted')
      await fs.writeFile(moved, latest)
      await fs.rename(moved, f.filename)
    } else {
      const agrees = change === 'one poll agrees'
      await fs.writeFile(f.filename, (agrees ? '北' : '南') + '门\n观察\n灰雁\n行程\n铅笔')
      await observeNow(f)
      expect(f.session.getSnapshot().conflictHunks.map(hunk => hunk.id)).toEqual(agrees ? [bird!.id] : [gate!.id, bird!.id])
      await fs.writeFile(f.filename, latest)
    }
    await observeNow(f)
    expect.soft(f.session.getSnapshot().conflictHunks.map(hunk => hunk.id)).toEqual([gate!.id, bird!.id])
    await f.session.resolveConflictHunk(bird!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe(latest)
    expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: '北', remote: '南' }])
    await f.session.resolveConflictHunk(gate!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('北门\n观察\n野鸭\n行程\n彩笔')
  })
  it.each(['南', '西'])('retires a restored answer when disk reverts before reopening and later changes to %s', async gate => {
    const original = '北门\n观察\n白鹭'
    const f = await fixture(original, '计划.txt')
    f.session.edit('东门\n观察\n野鸭')
    await f.session.drain()
    await fs.writeFile(f.filename, '西门\n观察\n灰雁')
    await observeNow(f)
    const [entrance, bird] = f.session.getSnapshot().conflictHunks
    await f.session.resolveConflictHunk(entrance!.id, 'local', '北')
    expect(await f.session.preserveAndClose()).toBe(true)
    await fs.writeFile(f.filename, original)
    const restarted = hosts.track(createMarkdownTestHost(f.journal))
    const view = new DocumentFileSession(f.ref, { ...f.port, documents: restarted.documents })
    views.push(view); await view.open()
    expect(view.getSnapshot()).toMatchObject({ recovery: true, conflict: null })
    await fs.writeFile(f.filename, gate + '门\n观察\n灰雁')
    await observeNow({ ...f, session: view, documents: restarted.documents })
    expect.soft(view.getSnapshot().conflictHunks.map(hunk => hunk.id)).toEqual([bird!.id])
    await view.resolveConflictHunk(bird!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe(gate + '门\n观察\n野鸭')
    expect(await restarted.documents.readAuthoringDrafts(view.documentId!)).toBeNull()
  })
  it.each([false, true])('keeps a partly restored answer intact after the disk briefly agrees with the original (reopen %s)', async reopen => {
    const f = await fixture('白鹭\n观察\n北门', '计划.txt')
    f.session.edit('野鸭\n观察\n东门'); await f.session.drain()
    await fs.writeFile(f.filename, '灰雁\n观察\n西门'); await observeNow(f)
    const [bird, gate] = f.session.getSnapshot().conflictHunks
    f.session.setConflictDraft(bird!.id, '白鸭')
    await f.session.resolveConflictHunk(bird!.id, 'local', '白鸭')
    await fs.writeFile(f.filename, '白鹭\n观察\n西门'); await observeNow(f)
    expect(f.session.getSnapshot().conflictHunks.map(h => h.id)).toEqual([gate!.id])
    if (reopen) {
      expect(await f.session.preserveAndClose()).toBe(true)
      const restarted = hosts.track(createMarkdownTestHost(f.journal))
      f.documents = restarted.documents
      f.session = new DocumentFileSession(f.ref, { ...f.port, documents: f.documents })
      views.push(f.session); await f.session.open()
    }
    const latest = '黑鹭\n观察\n西门'
    await fs.writeFile(f.filename, latest); await observeNow(f)
    await f.session.resolveConflictHunk(gate!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe(latest)
    expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: '白鸭', remote: '黑鹭' }])
    await f.session.resolveConflictHunk(bird!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('白鸭\n观察\n东门')
  })
  it.each(['Ant', 'Fox'])('checks a queued answer against its visible conflict when disk now says %s', async latestBird => {
    const f = await fixture('North\nSecond\nBird\nBudget: 100', 'trip.txt')
    f.session.edit('East\nSecond\nCat\nBudget: 100'); await f.session.drain()
    await fs.writeFile(f.filename, 'West\nSecond\nFox\nBudget: 100'); await observeNow(f)
    const [gate, bird] = f.session.getSnapshot().conflictHunks
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const dispatch = f.documents.dispatch
    vi.spyOn(f.documents, 'dispatch').mockImplementationOnce(async (...args) => { await pending; return dispatch(...args) })
    const first = f.session.resolveConflictHunk(gate!.id, 'local')
    const latest = ['West', 'Second', latestBird, 'Budget: 500'].join('\n')
    await fs.writeFile(f.filename, latest)
    const observed = await f.documents.observeFile(f.session.documentId!)
    const incoming = (f.session as unknown as { observe(input: typeof observed): Promise<void> }).observe(observed)
    expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: 'Cat', remote: 'Fox' }])
    const second = f.session.resolveConflictHunk(bird!.id, 'remote')
    release()
    await Promise.all([first, second, incoming])
    if (latestBird !== 'Fox') {
      expect(await fs.readFile(f.filename, 'utf8')).toBe(latest)
      expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ id: bird!.id, local: 'Cat', remote: 'Ant' }])
      await f.session.resolveConflictHunk(bird!.id, 'remote')
    }
    expect(await fs.readFile(f.filename, 'utf8')).toBe(['East', 'Second', latestBird, 'Budget: 500'].join('\n'))
    expect(f.session.getSnapshot()).toMatchObject({ conflictHunks: [], error: null })
  })
  it('keeps a newer manual answer through restart when the previous choice was queued', async () => {
    const f = await fixture('North\nSecond\nBird\nBudget: 100', 'trip.txt')
    f.session.edit('East\nSecond\nCat\nBudget: 100'); await f.session.drain()
    await fs.writeFile(f.filename, 'West\nSecond\nFox\nBudget: 500'); await observeNow(f)
    const [gate, bird] = f.session.getSnapshot().conflictHunks
    f.session.setConflictDraft(bird!.id, 'Wren')
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const dispatch = f.documents.dispatch
    vi.spyOn(f.documents, 'dispatch').mockImplementationOnce(async (...args) => { await pending; return dispatch(...args) })
    const first = f.session.resolveConflictHunk(gate!.id, 'local')
    const queued = f.session.resolveConflictHunk(bird!.id, 'local', 'Wren')
    f.session.setConflictDraft(bird!.id, 'Owl')
    release()
    await Promise.all([first, queued])
    expect(f.session.getSnapshot().conflictDrafts[bird!.id]).toBe('Owl')
    expect(await f.session.preserveAndClose()).toBe(true)
    const restarted = hosts.track(createMarkdownTestHost(f.journal))
    const view = new DocumentFileSession(f.ref, { ...f.port, documents: restarted.documents })
    views.push(view); await view.open()
    expect(view.getSnapshot().conflictDrafts[bird!.id]).toBe('Owl')
    await view.resolveConflictHunk(bird!.id, 'local', 'Owl')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('East\nSecond\nOwl\nBudget: 500')
  })
  it.each([false, true])('waits for the latest hand-picked answer before closing (queued %s)', async queued => {
    const f = await fixture('北门\n观察\n白鹭\n行程\n铅笔', '计划.txt')
    f.session.edit('东门\n观察\n野鸭\n行程\n钢笔'); await f.session.drain()
    await fs.writeFile(f.filename, '西门\n观察\n灰雁\n行程\n彩笔'); await observeNow(f)
    const [gate, bird, pen] = f.session.getSnapshot().conflictHunks
    f.session.setConflictDraft(gate!.id, '北')
    expect(await f.session.preserveDraft()).toBe(true)
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const dispatch = f.documents.dispatch
    vi.spyOn(f.documents, 'dispatch').mockImplementationOnce(async (...args) => { await pending; return dispatch(...args) })
    const persist = f.documents.writeAuthoringDrafts
    const writes = vi.spyOn(f.documents, 'writeAuthoringDrafts')
    if (queued) writes.mockImplementationOnce(persist)
    writes.mockRejectedValue(new Error('答案还未保留'))
    const previous = queued && f.session.resolveConflictHunk(pen!.id, 'local', '毛')
    const resolving = f.session.resolveConflictHunk(gate!.id, 'local', '北')
    const closing = f.session.preserveAndClose()
    release()
    expect(await closing).toBe(false)
    await previous; await resolving
    writes.mockRestore()
    expect(await f.session.preserveAndClose()).toBe(true)
    const restarted = hosts.track(createMarkdownTestHost(f.journal))
    const view = new DocumentFileSession(f.ref, { ...f.port, documents: restarted.documents })
    views.push(view); await view.open()
    expect(view.getSnapshot().conflictHunks.map(h => h.id)).toEqual(queued ? [bird!.id] : [bird!.id, pen!.id])
    if (!queued) await view.resolveConflictHunk(pen!.id, 'local', '毛')
    await view.resolveConflictHunk(bird!.id, 'local')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('北门\n观察\n野鸭\n行程\n毛笔')
  })
  it('compares the manual choice against an actual subsequent edit before writing', async () => {
    const f = await fixture('白鹭', '鸟.txt')
    f.session.edit('野鸭'); await f.session.drain()
    await fs.writeFile(f.filename, '灰雁'); await observeNow(f)
    const hunk = f.session.getSnapshot().conflictHunks[0]!
    f.session.setConflictDraft(hunk.id, '灰雁和野鸭')
    await fs.writeFile(f.filename, '天鹅'); await observeNow(f)
    await f.session.resolveConflictHunk(hunk.id, 'local', '灰雁和野鸭')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('天鹅')
    expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: '灰雁和野鸭', remote: '天鹅' }])
  })
  it('does not write a withdrawn disk change together with a manual merge', async () => {
    const base = '白鹭\n观察\n铅笔'
    const f = await fixture(base, '鸟.txt')
    f.session.edit('野鸭\n观察\n铅笔'); await f.session.drain()
    await fs.writeFile(f.filename, '灰雁\n观察\n钢笔'); await observeNow(f)
    const hunk = f.session.getSnapshot().conflictHunks[0]!
    f.session.setConflictDraft(hunk.id, '灰雁和野鸭')
    await fs.writeFile(f.filename, base); await observeNow(f)
    expect(f.session.getSnapshot().conflictOrigin).toBe('earlier-disk')
    await f.session.resolveConflictHunk(hunk.id, 'local', '灰雁和野鸭')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('灰雁和野鸭\n观察\n铅笔')
  })
  it('does not accept a withdrawn preview if the disk changes just before the final choice', async () => {
    const base = '白鹭\n观察\n铅笔'
    const f = await fixture(base, '鸟.txt')
    f.session.edit('野鸭\n观察\n铅笔'); await f.session.drain()
    await fs.writeFile(f.filename, '灰雁\n观察\n钢笔'); await observeNow(f)
    const hunk = f.session.getSnapshot().conflictHunks[0]!
    f.session.setConflictDraft(hunk.id, '灰雁和野鸭')
    await fs.writeFile(f.filename, base)
    await f.session.resolveConflictHunk(hunk.id, 'local', '灰雁和野鸭')
    expect(f.session.committedDocument?.model).toMatchObject({ source: '野鸭\n观察\n铅笔' })
    expect(f.session.getSnapshot().conflictDrafts[hunk.id]).toBe('灰雁和野鸭')
    await observeNow(f)
    expect(f.session.getSnapshot().conflictOrigin).toBe('earlier-disk')
    await f.session.resolveConflictHunk(hunk.id, 'local', '灰雁和野鸭')
    expect(f.session.getSnapshot().source).toBe('灰雁和野鸭\n观察\n铅笔')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('灰雁和野鸭\n观察\n铅笔')
  })
  it('keeps a confirmed choice but drops the withdrawn preview before the next choice', async () => {
    const base = '北门\n观察\n白鹭\n行程\n铅笔'
    const f = await fixture(base, '鸟.txt')
    f.session.edit('东门\n观察\n野鸭\n行程\n铅笔'); await f.session.drain()
    await fs.writeFile(f.filename, '西门\n观察\n灰雁\n行程\n钢笔'); await observeNow(f)
    const [gate] = f.session.getSnapshot().conflictHunks
    await f.session.resolveConflictHunk(gate!.id, 'remote')
    expect(f.session.getSnapshot().source).toContain('钢笔')
    // Closing can preserve drafts and then return to the same view on Cancel.
    expect(await f.session.preserveDraft()).toBe(true)
    await fs.writeFile(f.filename, base); await observeNow(f)
    expect(f.session.getSnapshot()).toMatchObject({ source: '西门\n观察\n野鸭\n行程\n铅笔', conflict: null, dirty: true })
    expect(await f.session.flush()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('西门\n观察\n野鸭\n行程\n铅笔')
  })
  it('compares only confirmed choices with the newest disk, including changes outside the conflict', async () => {
    const f = await fixture('白鹭\n观察\n铅笔', '鸟.txt')
    f.session.edit('野鸭\n观察\n铅笔'); await f.session.drain()
    await fs.writeFile(f.filename, '灰雁\n观察\n钢笔'); await observeNow(f)
    const hunk = f.session.getSnapshot().conflictHunks[0]!
    f.session.setConflictDraft(hunk.id, '灰雁和野鸭')
    await fs.writeFile(f.filename, '天鹅\n观察\n毛笔'); await observeNow(f)
    f.session.setComposing(true); f.session.setComposing(false)
    await f.session.drain()
    expect(f.session.getSnapshot().conflictOrigin).toBe('earlier-disk')
    await f.session.resolveConflictHunk(hunk.id, 'local', '灰雁和野鸭')
    expect(f.session.getSnapshot().conflictHunks).toMatchObject([{ local: '灰雁和野鸭', remote: '天鹅' }])
    expect(f.session.getSnapshot().source).toBe('灰雁和野鸭\n观察\n毛笔')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('天鹅\n观察\n毛笔')
  })
  it('allows a repaired Undo draft to mention the removed filename as ordinary text', async () => {
    const f = await fixture('base')
    f.session.prepareAttachments([{ relativePath: 'assets/image.png', bytes: new Uint8Array([1, 2]) }])
    f.session.edit('![图](assets/image.png)'); await f.session.drain()
    const dispatch = f.documents.dispatch.bind(f.documents)
    let release!: () => void, entered!: () => void
    const paused = new Promise<void>(resolve => { release = resolve })
    const waiting = new Promise<void>(resolve => { entered = resolve })
    vi.spyOn(f.documents, 'dispatch').mockImplementation(async operation => {
      const result = await dispatch(operation)
      if (operation.mutation.type === 'undo') { entered(); await paused }
      return result
    })
    const undo = f.session.undo()
    await waiting
    f.session.edit('![教师](assets/image.png)')
    release(); await undo
    expect(f.session.getSnapshot().error).toContain('重叠')
    f.session.edit('assets/image.png 已被撤销')
    expect(await f.session.drain()).toBe(true)
    expect(await f.session.flush()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('assets/image.png 已被撤销')
    await expect(f.session.readResource('assets/image.png')).rejects.toThrow('未包含')
  })
  it('follows a renamed main binding without mutating an already frozen task reference or losing History', async () => {
    const f = await fixture()
    const originalRef = f.session.ref
    f.session.edit('教师未保存稿'); await f.session.drain()
    const id = f.session.documentId!
    const root = await f.host.files.registerRoot(f.root)
    const entries = (await f.host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })).entries
    const file = entries.find(entry => entry.status === 'accessible' && entry.name === 'notes.md')!
    if (file.status !== 'accessible') throw new Error('fixture')
    expect(await f.host.files.rename({ operationId: 'rename', workspaceId: root.workspaceId, sourceEntryId: file.entryId, name: '新名字.md' })).toMatchObject({ status: 'success' })
    expect(f.session.documentId).toBe(id)
    expect(f.session.ref).toEqual({ kind: 'file', path: path.join(f.root, '新名字.md') })
    expect(originalRef).toEqual(f.ref)
    await f.session.undo(); expect(f.session.getSnapshot().source).toBe('old\n\nnotes')
    await f.session.redo(); expect(await f.session.flush()).toBe(true)
    expect(await fs.readFile(path.join(f.root, '新名字.md'), 'utf8')).toBe('教师未保存稿')
    await expect(fs.stat(f.filename)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('keeps IME local until complete and restores one host history with resources after renderer reconstruction', async () => {
    const f = await fixture()
    f.session.setComposing(true); f.session.edit('中文输入', 'typing')
    expect((await f.documents.list())[0]!.model).toMatchObject({ source: 'old\n\nnotes' })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('old\n\nnotes')
    f.session.setComposing(false); expect(await f.session.drain()).toBe(true)
    expect((await f.documents.list())[0]).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '中文输入' } })
    f.session.prepareAttachments([{ relativePath: 'assets/image.png', bytes: new Uint8Array([0, 255, 1]) }])
    f.session.edit('中文输入\n![图](assets/image.png)')
    await f.session.drain()
    const committed = (await f.documents.list())[0]!
    expect(committed.undoDepth).toBe(2)
    f.session.dispose()
    const rebuilt = new DocumentFileSession(f.ref, f.port); views.push(rebuilt); await rebuilt.open()
    expect((await f.documents.list())[0]!.documentId).toBe(committed.documentId)
    expect(await rebuilt.readResource('assets/image.png')).toMatchObject({ bytes: new Uint8Array([0, 255, 1]) })
    await rebuilt.undo()
    expect(rebuilt.getSnapshot().source).toBe('中文输入')
    await expect(rebuilt.readResource('assets/image.png')).rejects.toThrow('未包含')
    await rebuilt.redo(); expect(await rebuilt.flush()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('中文输入\n![图](assets/image.png)')
    expect(await fs.readFile(path.join(f.root, 'assets/image.png'))).toEqual(Buffer.from([0, 255, 1]))
    expect(await rebuilt.close()).toBe(true)
    expect(await f.documents.list()).toEqual([])
  })

  it('keeps external overlapping edits explicit and adopts the selected merge through main without resetting history', async () => {
    const f = await fixture('第一段\n第二段\n第三段')
    f.session.edit('第一段本地\n第二段教师\n第三段'); await f.session.drain()
    await fs.writeFile(f.filename, '第一段磁盘\n第二段\n第三段磁盘')
    await vi.waitFor(() => expect(f.session.getSnapshot().conflictHunks).toHaveLength(1), { timeout: 3000 })
    expect(f.session.getSnapshot().source).toContain('第二段教师')
    expect(f.session.getSnapshot().source).toContain('第三段磁盘')
    expect(await f.session.flush()).toBe(false)
    await f.session.resolveConflictHunk(f.session.getSnapshot().conflictHunks[0]!.id, 'remote')
    expect(f.session.getSnapshot()).toMatchObject({ source: '第一段磁盘\n第二段教师\n第三段磁盘', conflict: null, dirty: false })
    expect((await f.documents.list())[0]!.undoDepth).toBe(2)
    await f.session.undo(); expect(f.session.getSnapshot().source).toBe('第一段本地\n第二段教师\n第三段')
    expect(mergeDocumentSources('A\nB', 'Ax\nB', 'A\nBy')).toBe('Ax\nBy')
  })

  it('preserves unsaved content and resources in the host journal without renderer recovery files', async () => {
    const f = await fixture('base')
    f.session.prepareAttachments([{ relativePath: 'images/a.png', bytes: new Uint8Array([1, 2, 3]) }])
    f.session.edit('![保留](images/a.png)')
    expect(await f.session.preserveAndClose()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('base')
    const restarted = hosts.track(createMarkdownTestHost(f.journal))
    const files = createLessonDocumentFiles({ recoveryDirectory: f.metadata, validateTarget: async () => {}, documents: restarted.documents })
    const view = new DocumentFileSession(f.ref, { ...files, documents: restarted.documents }); views.push(view)
    await view.open()
    expect(view.getSnapshot()).toMatchObject({ source: '![保留](images/a.png)', recovery: true, dirty: true })
    expect(await view.readResource('images/a.png')).toMatchObject({ bytes: new Uint8Array([1, 2, 3]) })
    await view.resolveConflict('recovery')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('![保留](images/a.png)')
    expect(view.getSnapshot().dirty).toBe(false)
  })

  it.each(['notes.txt', 'notes.md', 'page.html'])('keeps %s dirty past 800 ms with History intact until explicit save', async name => {
    const f = await fixture('before', name)
    expect(f.session.getSnapshot().autoSave).toBe(false)
    f.session.edit('after')
    expect(await f.session.drain()).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 950))
    expect(f.session.getSnapshot().dirty).toBe(true)
    expect(f.session.committedDocument).toMatchObject({ dirty: true, undoDepth: 1, model: { source: 'after' } })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('before')
    await f.session.undo(); expect(f.session.getSnapshot().source).toBe('before')
    await f.session.redo(); expect(f.session.getSnapshot().source).toBe('after')
    expect(await f.session.flush()).toBe(true)
    expect(await fs.readFile(f.filename, 'utf8')).toBe('after')
  })

  it('saves after the user explicitly enables autosave, including an HTML file', async () => {
    const f = await fixture('<p>before</p>', 'page.html')
    f.session.edit('<p>after</p>'); await f.session.drain()
    f.session.setAutoSave(true)
    await vi.waitFor(async () => {
      expect(await fs.readFile(f.filename, 'utf8')).toBe('<p>after</p>')
      expect(f.session.getSnapshot().dirty).toBe(false)
    }, { timeout: 2000 })
  })

  it('suspends close input without draining IME, then resumes the same draft when close is cancelled', async () => {
    const f = await fixture('original', 'notes.txt')
    f.session.setComposing(true); f.session.edit('IME draft')
    const dispatch = vi.spyOn(f.documents, 'dispatch')
    f.session.suspendForClose()
    f.session.edit('late edit'); f.session.setComposing(false)
    expect(await f.session.drain()).toBe(false)
    expect(await f.session.flush()).toBe(false)
    expect(dispatch).not.toHaveBeenCalled()
    expect(f.session.getSnapshot().source).toBe('IME draft')
    expect(await fs.readFile(f.filename, 'utf8')).toBe('original')
    f.session.resumeAfterCloseCancelled()
    expect(await f.session.drain()).toBe(true)
    expect(f.session.committedDocument).toMatchObject({ dirty: true, undoDepth: 1, model: { source: 'IME draft' } })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('original')
  })
})


it('M25 a failed local draft has a confirmed discard path without retrying drain or save; cancel retains the draft', async () => {
  const f = await fixture('original', 'failed.html')
  f.session.setComposing(true)
  f.session.edit('uncommitted input')
  const drain = vi.spyOn(f.session, 'drain').mockResolvedValue(false)
  const close = vi.spyOn(f.documents, 'closeWithDialog').mockResolvedValueOnce(false).mockImplementationOnce(async id => {
    await f.documents.close(id, true); return true
  })
  expect(await f.session.discardAndClose()).toBe(false)
  expect(f.session.getSnapshot().source).toBe('uncommitted input')
  expect(await f.session.discardAndClose()).toBe(true)
  expect(close).toHaveBeenCalledWith(f.session.documentId, undefined, true)
  expect(drain).not.toHaveBeenCalled()
  f.session.setComposing(false) // A late IME completion cannot recreate the disposed writer.
  expect(await f.documents.list()).toEqual([])
  expect(await fs.readFile(f.filename, 'utf8')).toBe('original')
})

it('confirms close input without rereading the full source and keeps cancelled input editable', async () => {
  const f = await fixture('<p>original</p>', 'close.html')
  const read = vi.spyOn(f.documents, 'read')
  f.session.edit('<p>teacher input</p>')
  vi.spyOn(f.documents, 'closeWithDialog').mockImplementation(async () => {
    // Main requests input confirmation before and after its write-task barrier.
    expect(await f.session.preserveDraft()).toBe(true)
    expect(await f.session.preserveDraft()).toBe(true)
    return false
  })
  expect(await f.session.close()).toBe(false)
  expect(read).not.toHaveBeenCalled()
  expect(await f.host.internalAPI.read(f.session.documentId!)).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '<p>teacher input</p>' } })
  expect(await fs.readFile(f.filename, 'utf8')).toBe('<p>original</p>')
  f.session.edit('<p>after cancellation</p>')
  expect(await f.session.drain()).toBe(true)
  expect(f.session.committedDocument).toMatchObject({ dirty: true, model: { source: '<p>after cancellation</p>' } })
  read.mockRestore()
})

it('pauses the target disk poll during a single close request and resumes it after cancellation', async () => {
  const f = await fixture('original', 'close.txt')
  vi.useFakeTimers()
  try {
    const observe = vi.spyOn(f.documents, 'observeFile')
    let enter!: () => void, cancel!: (result: boolean) => void
    const entered = new Promise<void>(resolve => { enter = resolve })
    const response = new Promise<boolean>(resolve => { cancel = resolve })
    const dialog = vi.spyOn(f.documents, 'closeWithDialog').mockImplementation(() => { enter(); return response })
    const closing = f.session.close()
    expect(f.session.close()).toBe(closing)
    await entered
    await vi.advanceTimersByTimeAsync(1500)
    expect(observe).not.toHaveBeenCalled()
    expect(dialog).toHaveBeenCalledTimes(1)
    cancel(false)
    expect(await closing).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(observe).toHaveBeenCalledTimes(1)
  } finally { f.session.dispose(); vi.useRealTimers(); vi.restoreAllMocks() }
})

it('waits for close IME completion before confirming the committed input', async () => {
  const f = await fixture('original', 'close-ime.txt')
  const dialog = vi.spyOn(f.documents, 'closeWithDialog').mockResolvedValue(false)
  try {
    f.session.setComposing(true)
    f.session.edit('中文输入')
    const closing = f.session.close()
    await Promise.resolve()
    expect(dialog).not.toHaveBeenCalled()
    expect(await f.host.internalAPI.read(f.session.documentId!)).toMatchObject({ dirty: false, model: { source: 'original' } })
    f.session.setComposing(false)
    expect(await closing).toBe(false)
    expect(dialog).toHaveBeenCalledTimes(1)
    expect(await f.host.internalAPI.read(f.session.documentId!)).toMatchObject({ dirty: true, undoDepth: 1, model: { source: '中文输入' } })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('original')
  } finally { dialog.mockRestore() }
})

it('keeps an unknown input acknowledgement from reaching the close decision', async () => {
  const f = await fixture('original', 'close-unknown.txt')
  const dispatch = vi.spyOn(f.documents, 'dispatch').mockRejectedValueOnce(new Error('transport lost'))
  const dialog = vi.spyOn(f.documents, 'closeWithDialog').mockResolvedValue(true)
  try {
    f.session.edit('input awaiting acknowledgement')
    expect(await f.session.close()).toBe(false)
    expect(await f.session.preserveDraft('save')).toBe(false)
    expect(await f.session.preserveDraft()).toBe(true)
    const raw = await f.documents.readAuthoringDrafts(f.session.documentId!)
    expect(raw?.sourceConflicts).toEqual(expect.arrayContaining([expect.objectContaining({
      conflictBaseline: expect.stringContaining(dispatch.mock.calls[0]![0].operationId),
      hunks: [{ id: 'source-input-v1', text: 'input awaiting acknowledgement' }],
    })]))
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dialog).not.toHaveBeenCalled()
    expect(f.session.getSnapshot()).toMatchObject({ source: 'input awaiting acknowledgement' })
    expect(await f.host.internalAPI.read(f.session.documentId!)).toMatchObject({ dirty: false, model: { source: 'original' } })
    expect(await fs.readFile(f.filename, 'utf8')).toBe('original')
  } finally { dispatch.mockRestore(); dialog.mockRestore() }
})

it('resumes polling when a pre-close observation finishes after cancellation', async () => {
  vi.useFakeTimers()
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    f = await fixture('original', 'close-poll.txt')
    const observation = await f.documents.observeFile(f.session.documentId!)
    let finishObservation!: (value: typeof observation) => void
    const pending = new Promise<typeof observation>(resolve => { finishObservation = resolve })
    const observe = vi.spyOn(f.documents, 'observeFile').mockReturnValueOnce(pending)
    vi.spyOn(f.documents, 'closeWithDialog').mockResolvedValue(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(await f.session.close()).toBe(false)
    finishObservation(observation)
    await vi.advanceTimersByTimeAsync(1000)
    expect(observe).toHaveBeenCalledTimes(2)
  } finally { f?.session.dispose(); vi.useRealTimers(); vi.restoreAllMocks() }
})
