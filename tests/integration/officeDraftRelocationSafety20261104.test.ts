// @vitest-environment node
import { promises as fs } from 'node:fs'
import { createHash } from 'node:crypto'
import { serialize } from 'node:v8'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { FileArtifactHistory } from '../../src/main/workbench/FileArtifactHistory'
import { FileArtifactService } from '../../src/main/workbench/FileArtifactService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

const body = (bytes: Uint8Array) => {
  const content = inspectOfficeContent(bytes, 'docx')
  if (content.format !== 'docx') throw new Error('Expected DOCX')
  return content.paragraphs[0].text
}
async function rename(host: DocumentHostService, workspace: string) {
  const root = await host.files.registerRoot(workspace)
  const list = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const source = list.entries.find(item => item.name === 'source.docx' && item.status === 'accessible')
  if (!source || source.status !== 'accessible') throw new Error('Missing source')
  return host.files.rename({ operationId: 'recovery-safety', workspaceId: root.workspaceId, sourceEntryId: source.entryId, name: 'target.docx' })
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-relocation-safety-'))
  const workspace = path.join(root, 'workspace'), owner = path.join(root, 'owner')
  await fs.mkdir(workspace)
  const source = path.join(workspace, 'source.docx'), target = path.join(workspace, 'target.docx')
  const original = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'original' }] })).bytes
  await fs.writeFile(source, original)
  return { root, workspace, owner, source, target, original }
}
it.runIf(process.platform === 'win32')('keeps two identically seeded Office drafts separate across a rename and a restart', async () => {
  const f = await fixture()
  try {
    const latin = path.join(f.workspace, 'K.docx'), kelvin = path.join(f.workspace, 'K.docx')
    await fs.rename(f.source, latin)
    await fs.copyFile(latin, kelvin)
    const host = new DocumentHostService(f.owner), office = new OfficeFileService(host)
    for (const [filename, text] of [[latin, 'alpha'], [kelvin, 'beta']]) {
      const binding = await office.bindWorking(filename, true)
      expect(binding.path).toBe(filename)
      await office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] })
    }
    await host.artifacts.preserveOfficeDrafts()
    await host.artifacts.releaseOfficeDrafts(false, true)
    const cold = new DocumentHostService(f.owner)
    const { workspaceId, rootEntryId } = await cold.files.registerRoot(f.workspace)
    const list = await cold.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const entry = list.entries.find(item => item.name === 'K.docx')
    if (entry?.status !== 'accessible') throw new Error('missing source')
    expect((await cold.files.rename({ operationId: 'rename', workspaceId, sourceEntryId: entry.entryId, name: 'target.docx' })).status).toBe('success')
    const history = new FileArtifactHistory(path.join(f.owner, 'artifact-history'))
    expect(body((await history.readOfficeDraft(latin))!.bytes)).toBe('alpha')
    expect(body((await history.readOfficeDraft(f.target))!.bytes)).toBe('beta')
    expect(body(await fs.readFile(latin))).toBe('original')
    expect(body(await fs.readFile(f.target))).toBe('original')
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
})

it.runIf(process.platform === 'win32')('reuses the same live and retained Word draft after an external case change', async () => {
  const f = await fixture()
  try {
    const host = new DocumentHostService(f.owner), office = new OfficeFileService(host)
    const { binding } = await office.edit(await office.bindWorking(f.source, true), { format: 'docx', operation: 'edit',
      edits: [{ type: 'paragraph', index: 0, text: 'unsaved' }] })
    await host.artifacts.preserveOfficeDrafts()
    const renamed = path.join(f.workspace, 'Source.docx')
    await fs.rename(f.source, renamed)
    expect(await office.bindWorking(renamed, true)).toEqual(binding)
    await host.artifacts.releaseOfficeDrafts(false, true)
    const cold = new OfficeFileService(new DocumentHostService(f.owner))
    expect(body(await cold.readWorking(await cold.bindWorking(renamed, true)))).toBe('unsaved')
    expect(body(await fs.readFile(renamed))).toBe('original')
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
})

it.runIf(process.platform === 'win32')('keeps a pre-upgrade recovery draft with its recorded owner when a folded neighbor is edited', async () => {
  const f = await fixture()
  try {
    const latin = path.join(f.workspace, 'K.docx'), kelvin = path.join(f.workspace, 'K.docx')
    const draft = { baseVersion: 'legacy', original: f.original, bytes: f.original, offset: 0, branchOffset: 0, past: [], future: [] }
    const name = createHash('sha256').update(latin.toLowerCase()).digest('hex') + '.json.office-draft'
    await fs.mkdir(f.owner)
    await fs.writeFile(path.join(f.owner, name), serialize({ version: 1, path: latin, ...draft }))
    const history = new FileArtifactHistory(f.owner)
    expect(await history.readOfficeDraft(kelvin)).toBeUndefined()
    await history.persistOfficeDraft(kelvin, { ...draft, baseVersion: 'new' })
    expect((await history.readOfficeDraft(kelvin))?.baseVersion).toBe('new')
    await history.removeOfficeDraft(kelvin)
    expect((await history.readOfficeDraft(latin))?.baseVersion).toBe('legacy')
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
})

it.runIf(process.platform === 'win32')('recovers a pre-upgrade history and draft recorded with different spellings of the same file', async () => {
  const f = await fixture()
  try {
    const directory = path.join(f.owner, 'artifact-history')
    await fs.mkdir(directory, { recursive: true })
    const prior = path.join(f.workspace, 'Source.docx')
    const name = path.join(directory, createHash('sha256').update(prior.toLowerCase()).digest('hex') + '.json')
    const head = createHash('sha256').update(f.original).digest('hex')
    const edited = (await applyOfficeContent(f.original, { format: 'docx', operation: 'edit',
      edits: [{ type: 'paragraph', index: 0, text: 'unsaved' }] })).bytes
    await fs.writeFile(name, JSON.stringify({ version: 1, path: prior, head, future: [], past: [
      { id: 'saved', label: 'Saved', actor: 'human', at: 'then', before: head, after: head }] }))
    await fs.writeFile(name + '.office-draft', serialize({ version: 1, path: f.source, baseVersion: head,
      original: f.original, bytes: edited, offset: 0, branchOffset: 0, past: [], future: [] }))
    const host = new DocumentHostService(f.owner), office = new OfficeFileService(host)
    const binding = await office.bindWorking(f.source, true)
    expect(body(await office.readWorking(binding))).toBe('unsaved')
    expect((await host.artifacts.history(office.baseBinding(binding))).undoDepth).toBe(1)
    expect((await rename(host, f.workspace)).status).toBe('success')
    const history = new FileArtifactHistory(directory)
    expect(body((await history.readOfficeDraft(f.target))!.bytes)).toBe('unsaved')
    expect((await history.snapshot(f.target, f.original)).undoDepth).toBe(1)
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
})

it('blocks a move to a vacant path with another file’s recovery draft', async () => {
  const f = await fixture()
  try {
    const history = new FileArtifactHistory(path.join(f.owner, 'artifact-history'))
    await history.persistOfficeDraft(f.target, { baseVersion: 'prior', original: f.original, bytes: f.original, offset: 0, branchOffset: 0, past: [], future: [] })
    const host = new DocumentHostService(f.owner)
    const result = await rename(host, f.workspace).catch(error => ({ status: 'failed', error }))
    expect(result.status).not.toBe('success')
    expect(await fs.readFile(f.source)).toEqual(Buffer.from(f.original))
    expect(await history.readOfficeDraft(f.target)).toBeDefined()
    await expect(fs.stat(f.target)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
}, 20_000)

it('repairs a cold draft relocation after callback failures without moving the file again', async () => {
  const f = await fixture()
  try {
    const warmHost = new DocumentHostService(f.owner), office = new OfficeFileService(warmHost)
    const open = await office.bindWorking(f.source, true)
    await office.edit(open, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'unsaved' }] })
    await warmHost.artifacts.preserveOfficeDrafts()
    await warmHost.artifacts.releaseOfficeDrafts(false, true)
    const original = FileArtifactHistory.prototype.relocateMatching
    let failures = 2
    const spy = vi.spyOn(FileArtifactHistory.prototype, 'relocateMatching').mockImplementation(function (this: FileArtifactHistory, ...args) {
      if (failures-- > 0) return Promise.reject(new Error('injected history failure'))
      return original.apply(this, args)
    })
    try {
      const host = new DocumentHostService(f.owner)
      const result = await rename(host, f.workspace)
      expect(result.status).toBe('partial')
      expect(await fs.readFile(f.target)).toEqual(Buffer.from(f.original))
      await expect(fs.stat(f.source)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { spy.mockRestore() }
    const host = new DocumentHostService(f.owner), cold = new OfficeFileService(host)
    const binding = await cold.bindWorking(f.target, true)
    expect(body(await cold.readWorking(binding))).toBe('unsaved')
    expect(await fs.readFile(f.target)).toEqual(Buffer.from(f.original))
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
}, 20_000)

it('does not overwrite a newer target draft when a partially completed relocation is retried', async () => {
  const f = await fixture()
  try {
    const history = new FileArtifactHistory(path.join(f.owner, 'artifact-history'))
    const first = { baseVersion: 'first', original: f.original, bytes: f.original, offset: 0, branchOffset: 0, past: [], future: [] }
    await history.persistOfficeDraft(f.source, first)
    const failure = vi.spyOn(history, 'removeOfficeDraft').mockRejectedValueOnce(new Error('injected cleanup failure'))
    await expect(history.relocate(f.source, f.target)).rejects.toThrow('injected cleanup failure')
    failure.mockRestore()
    await history.persistOfficeDraft(f.target, { ...first, baseVersion: 'newer' })
    await expect(history.relocate(f.source, f.target)).rejects.toThrow('两份恢复稿均已保留')
    expect((await history.readOfficeDraft(f.source))?.baseVersion).toBe('first')
    expect((await history.readOfficeDraft(f.target))?.baseVersion).toBe('newer')
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
}, 20_000)

it('finishes cleanup when a retry finds the identical already-published recovery draft', async () => {
  const f = await fixture()
  try {
    const history = new FileArtifactHistory(path.join(f.owner, 'artifact-history'))
    await history.persistOfficeDraft(f.source, { baseVersion: 'first', original: f.original, bytes: f.original,
      offset: 0, branchOffset: 0, past: [], future: [] })
    const failure = vi.spyOn(history, 'removeOfficeDraft').mockRejectedValueOnce(new Error('injected cleanup failure'))
    await expect(history.relocate(f.source, f.target)).rejects.toThrow('injected cleanup failure')
    failure.mockRestore()
    await history.relocate(f.source, f.target)
    expect(await history.readOfficeDraft(f.source)).toBeUndefined()
    expect((await history.readOfficeDraft(f.target))?.baseVersion).toBe('first')
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
}, 20_000)

it('repairs a verified cross-volume copy after the relocation listener fails', async () => {
  const f = await fixture()
  try {
    const destination = path.join(f.workspace, 'folder'), target = path.join(destination, 'source.docx')
    await fs.mkdir(destination)
    const warm = new DocumentHostService(f.owner), office = new OfficeFileService(warm)
    const binding = await office.bindWorking(f.source, true)
    await office.edit(binding, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'cross-volume draft' }] })
    await warm.artifacts.preserveOfficeDrafts()
    await warm.artifacts.releaseOfficeDrafts(false, true)
    const original = FileArtifactHistory.prototype.relocateMatching
    let failures = 2
    const spy = vi.spyOn(FileArtifactHistory.prototype, 'relocateMatching').mockImplementation(function (this: FileArtifactHistory, ...args) {
      if (failures-- > 0) return Promise.reject(new Error('injected callback failure'))
      return original.apply(this, args)
    })
    try {
      const host = new DocumentHostService(f.owner, { fileOperations: { async rename(from, _to, perform) {
        if (from === f.source) throw Object.assign(new Error('cross-volume'), { code: 'EXDEV' })
        await perform()
      } } })
      const root = await host.files.registerRoot(f.workspace)
      const list = await host.files.listChildren({ workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
      const source = list.entries.find(entry => entry.name === 'source.docx' && entry.status === 'accessible')
      const folder = list.entries.find(entry => entry.name === 'folder' && entry.status === 'accessible')
      if (!source || source.status !== 'accessible' || !folder || folder.status !== 'accessible') throw new Error('Missing entries')
      const moved = await host.files.move({ operationId: 'exdev-recovery', workspaceId: root.workspaceId,
        sourceEntryIds: [source.entryId], targetDirectoryId: folder.entryId })
      expect(moved.status).toBe('partial')
      await expect(fs.stat(f.source)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readFile(target)).toEqual(Buffer.from(f.original))
    } finally { spy.mockRestore() }
    const cold = new OfficeFileService(new DocumentHostService(f.owner))
    expect(body(await cold.readWorking(await cold.bindWorking(target, true)))).toBe('cross-volume draft')
    expect(await fs.readFile(target)).toEqual(Buffer.from(f.original))
  } finally { await fs.rm(f.root, { recursive: true, force: true }) }
}, 20_000)

it('constructs with an older host stub without relocation preflight support', () => {
  const host = { fileCoordinator: { subscribeRelocations: () => () => {} } } as unknown as DocumentHostService
  expect(() => new FileArtifactService(host)).not.toThrow()
})
