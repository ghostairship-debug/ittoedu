// @vitest-environment node
import { existsSync, promises as fs, renameSync, watch, type BigIntStats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import {
  WorkspaceFiles,
  WorkspaceOperationCancelledError,
  type WorkspaceListItem,
  type WorkspaceMutationAction,
} from '../../src/main/workbench/WorkspaceFiles'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import * as publisher from '../../src/main/workbench/publishNewFile'

const hosts = testDocumentHosts()
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await hosts.close()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  roots.push(root)
  return root
}

function accessible(entries: WorkspaceListItem[], name: string) {
  const entry = entries.find(item => item.name === name)
  if (!entry || entry.status !== 'accessible') throw new Error(`missing accessible entry ${name}`)
  return entry
}

function systemError(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

/** Deterministic filesystem collision: a new file reuses the old device/inode but has a new birth generation. */
function simulateReusedInode(filename: string, previous: BigIntStats) {
  const lstat = fs.lstat.bind(fs)
  return vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
    const stat = await lstat(...args)
    if (args[0] === filename && typeof stat.ino === 'bigint') {
      Object.assign(stat, { dev: previous.dev, ino: previous.ino, birthtimeNs: previous.birthtimeNs + 1n })
    }
    return stat
  })
}

describe('G20 S09 controlled workspace files', () => {
  it('keeps a file handle through the document writer atomic save but rejects a later external replacement', async () => {
    const root = await temporaryRoot('g20-files-save-identity-')
    const filename = path.join(root, 'note.md')
    await fs.writeFile(filename, '# Before\n')
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
    const opened = await host.open(filename)
    const workspace = await host.files.registerRoot(root)
    const page = await host.files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const entryId = accessible(page.entries, 'note.md').entryId
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'edit-before-save', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: '# Saved\n' } } })
    await host.saveToPath(opened.documentId)
    expect(await fs.readFile(filename, 'utf8')).toBe('# Saved\n')
    expect((await host.files.resolveEntry(workspace.workspaceId, entryId)).resolvedPath).toBe(filename)
    expect(accessible((await host.files.listChildren({ workspaceId: workspace.workspaceId,
      directoryEntryId: workspace.rootEntryId })).entries, 'note.md').entryId).toBe(entryId)

    const acknowledged = await fs.lstat(filename, { bigint: true })
    await fs.rm(filename)
    await fs.writeFile(filename, '# External\n')
    simulateReusedInode(filename, acknowledged)
    await expect(host.files.resolveEntry(workspace.workspaceId, entryId)).rejects.toMatchObject({ code: 'entry-changed' })
  })

  it('moves an open Markdown directory with its relative resources and keeps the document binding', async () => {
    const root = await temporaryRoot('g20-files-directory-binding-')
    const workspace = path.join(root, 'workspace')
    const folder = path.join(workspace, 'lesson'), target = path.join(workspace, 'target')
    await fs.mkdir(path.join(folder, 'assets'), { recursive: true })
    await fs.mkdir(target)
    await fs.writeFile(path.join(folder, 'assets', 'diagram.png'), new Uint8Array([1, 2, 3]))
    const original = path.join(folder, 'plan.md'), moved = path.join(target, 'lesson', 'plan.md')
    await fs.writeFile(original, '# Plan\n\n![diagram](assets/diagram.png)\n')
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
    const opened = await host.open(original)
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'edit-before-directory-move', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: '# Updated\n\n![diagram](assets/diagram.png)\n' } } })
    const registered = await host.files.registerRoot(workspace)
    const page = await host.files.listChildren({ workspaceId: registered.workspaceId, directoryEntryId: registered.rootEntryId })
    const folderId = accessible(page.entries, 'lesson').entryId
    const targetId = accessible(page.entries, 'target').entryId
    const children = await host.files.listChildren({ workspaceId: registered.workspaceId, directoryEntryId: folderId })
    const documentEntryId = accessible(children.entries, 'plan.md').entryId

    const result = await host.files.move({ operationId: 'move-open-directory', workspaceId: registered.workspaceId,
      sourceEntryIds: [folderId], targetDirectoryId: targetId })
    expect(result.status).toBe('success')
    expect((await host.internalAPI.read(opened.documentId)).binding).toMatchObject({ kind: 'file', path: moved, bindingVersion: 2 })
    expect((await host.files.resolveEntry(registered.workspaceId, documentEntryId)).resolvedPath).toBe(moved)
    await host.saveToPath(opened.documentId)
    expect(await fs.readFile(moved, 'utf8')).toBe('# Updated\n\n![diagram](assets/diagram.png)\n')
    expect(await fs.readFile(path.join(target, 'lesson', 'assets', 'diagram.png'))).toEqual(Buffer.from([1, 2, 3]))
    await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
    const reopened = await hosts.track(new DocumentHostService(path.join(root, 'reopen'))).open(moved)
    expect(reopened.model.resources.assets['assets/diagram.png']).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('does not retarget an issued handle when an external program replaces its path', async () => {
    // Identical bytes are still a new external file; content hashes cannot be physical identity.
    for (const replacement of ['replacement', 'original']) {
      const root = await temporaryRoot('g20-files-external-replace-')
      const filename = path.join(root, 'note.md')
      await fs.writeFile(filename, 'original')
      const files = new WorkspaceFiles()
      const workspace = await files.registerRoot(root)
      const initial = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
      const oldId = accessible(initial.entries, 'note.md').entryId
      const original = await fs.lstat(filename, { bigint: true })
      // Ordinary in-place edits and metadata changes are the same file, not a replacement.
      await fs.writeFile(filename, 'in-place edit')
      await fs.chmod(filename, 0o600)
      expect(await files.resolveEntry(workspace.workspaceId, oldId)).toMatchObject({ entryId: oldId })
      await fs.writeFile(filename, 'original')
      expect(accessible((await files.listChildren({ workspaceId: workspace.workspaceId,
        directoryEntryId: workspace.rootEntryId })).entries, 'note.md').entryId).toBe(oldId)

      await fs.rm(filename)
      await fs.writeFile(filename, replacement)
      const collision = simulateReusedInode(filename, original)
      try {
        await expect(files.resolveEntry(workspace.workspaceId, oldId)).rejects.toMatchObject({ code: 'entry-changed' })
        const after = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
        expect(accessible(after.entries, 'note.md').entryId).not.toBe(oldId)
        await expect(files.rename({ operationId: 'stale-rename', workspaceId: workspace.workspaceId,
          sourceEntryId: oldId, name: 'renamed.md' })).resolves.toMatchObject({ status: 'failed' })
        expect(await fs.readFile(filename, 'utf8')).toBe(replacement)
      } finally { collision.mockRestore() }
    }
  })

  it('keeps issued handles for externally renamed files and directories without merging a hard link', async () => {
    const root = await temporaryRoot('g20-files-external-rename-')
    await fs.mkdir(path.join(root, 'folder'))
    await fs.writeFile(path.join(root, 'folder', 'note.md'), 'keep')
    const files = new WorkspaceFiles()
    const workspace = await files.registerRoot(root)
    const before = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const folderId = accessible(before.entries, 'folder').entryId
    const children = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: folderId })
    const noteId = accessible(children.entries, 'note.md').entryId

    // Consecutive external changes can share a directory timestamp. As in the
    // workspace tree, let the watch invalidate the listing before checking IDs.
    const unwatch = files.watch(workspace.workspaceId, () => {})
    const listed = (name: string, directoryEntryId = folderId) => vi.waitFor(async () =>
      accessible((await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId })).entries, name))
    try {
      await fs.rename(path.join(root, 'folder'), path.join(root, 'renamed'))
      expect((await listed('renamed', workspace.rootEntryId)).entryId).toBe(folderId)
      expect((await files.resolveEntry(workspace.workspaceId, noteId)).resolvedPath).toBe(path.join(root, 'renamed', 'note.md'))

      await fs.rename(path.join(root, 'renamed', 'note.md'), path.join(root, 'renamed', 'next.md'))
      expect((await listed('next.md')).entryId).toBe(noteId)
      await fs.link(path.join(root, 'renamed', 'next.md'), path.join(root, 'renamed', 'linked.md'))
      expect((await listed('linked.md')).entryId).not.toBe(noteId)

      await fs.writeFile(path.join(root, 'renamed', 'occupied.md'), 'old')
      const occupiedId = (await listed('occupied.md')).entryId
      await fs.rm(path.join(root, 'renamed', 'occupied.md'))
      await fs.rename(path.join(root, 'renamed', 'next.md'), path.join(root, 'renamed', 'occupied.md'))
      expect((await listed('occupied.md')).entryId).toBe(noteId)
      await expect(files.resolveEntry(workspace.workspaceId, occupiedId)).rejects.toMatchObject({ code: 'unknown-entry' })
    } finally { unwatch() }
  })

  it('treats selected descendants as part of their selected folder for copy, move and trash', async () => {
    const root = await temporaryRoot('g20-files-overlap-')
    await fs.mkdir(path.join(root, 'folder'))
    await fs.mkdir(path.join(root, 'destination'))
    await fs.mkdir(path.join(root, 'second'))
    await fs.writeFile(path.join(root, 'folder', 'nested.md'), 'one')
    const recycled = path.join(root, 'recycled')
    const files = new WorkspaceFiles({ trashItem: async source => { await fs.rename(source, recycled) } })
    const workspace = await files.registerRoot(root)
    const top = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const folderId = accessible(top.entries, 'folder').entryId
    const destinationId = accessible(top.entries, 'destination').entryId
    const secondId = accessible(top.entries, 'second').entryId
    const child = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: folderId })
    const childId = accessible(child.entries, 'nested.md').entryId

    const copied = await files.copy({ operationId: 'copy-overlap', workspaceId: workspace.workspaceId,
      sourceEntryIds: [childId, folderId], targetDirectoryId: destinationId })
    expect(copied).toMatchObject({ status: 'success', items: [{ sourceEntryId: folderId, status: 'success' }] })
    expect(copied.items).toHaveLength(1)
    expect(await fs.readFile(path.join(root, 'destination', 'folder', 'nested.md'), 'utf8')).toBe('one')
    await expect(fs.access(path.join(root, 'destination', 'nested.md'))).rejects.toMatchObject({ code: 'ENOENT' })

    const moved = await files.move({ operationId: 'move-overlap', workspaceId: workspace.workspaceId,
      sourceEntryIds: [childId, folderId], targetDirectoryId: secondId })
    expect(moved).toMatchObject({ status: 'success', items: [{ sourceEntryId: folderId, status: 'success' }] })
    expect((await files.resolveEntry(workspace.workspaceId, childId)).resolvedPath).toBe(path.join(root, 'second', 'folder', 'nested.md'))
    await expect(fs.access(path.join(root, 'folder'))).rejects.toMatchObject({ code: 'ENOENT' })

    const trashed = await files.trash({ operationId: 'trash-overlap', workspaceId: workspace.workspaceId,
      entryIds: [childId, folderId] })
    expect(trashed).toMatchObject({ status: 'success', items: [{ sourceEntryId: folderId, status: 'success' }] })
    expect(await fs.readFile(path.join(recycled, 'nested.md'), 'utf8')).toBe('one')
  })

  it('keeps a late same-name file during ordinary desktop creation without extra flags', async () => {
    const root = await temporaryRoot('g20-files-late-')
    const files = new WorkspaceFiles()
    const workspace = await files.registerRoot(root)
    const target = path.join(root, 'note.md')
    const write = fs.writeFile.bind(fs)
    vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
      await write(...args)
      if (path.basename(String(args[0])).startsWith('.note.md.g20-')) await write(target, 'Other editor', { flag: 'wx' })
    })
    const created = await files.createFile({ operationId: 'create-note', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: 'note.md', format: 'markdown', bytes: Buffer.from('New note') })
    expect(created.items[0]?.error?.code).toBe('same-name-conflict')
    expect(await fs.readFile(target, 'utf8')).toBe('Other editor')
  })

  it.each(['copy', 'current', 'move', 'rename'] as const)('keeps both files when a new target appears during %s', async action => {
    const root = await temporaryRoot('g20-files-late-')
    const original = path.join(root, 'note.txt'), folder = path.join(root, 'target')
    const target = action === 'rename' ? path.join(root, 'new.txt') : path.join(folder, 'note.txt')
    await fs.mkdir(folder)
    await fs.writeFile(original, 'Disk')
    const files = new WorkspaceFiles({ captureCopyContent: async sourcePath =>
      [{ sourcePath, relativePath: '', bytes: Buffer.from('Draft') }] })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible(entries, 'note.txt').entryId
    const targetDirectoryId = accessible(entries, 'target').entryId
    // Observe the last source check after target validation without substituting the publisher.
    const lstat = fs.lstat.bind(fs)
    let checkedTarget = false, appeared = false
    vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
      if (args[0] === target) checkedTarget = true
      if (args[0] === original && checkedTarget && !appeared) {
        appeared = true
        await fs.writeFile(target, 'Other editor', { flag: 'wx' })
      }
      return lstat(...args)
    })
    const input = { operationId: 'late-' + action, workspaceId, sourceEntryIds: [sourceEntryId], targetDirectoryId }
    const result = action === 'rename' ? await files.rename({ ...input, sourceEntryId, name: 'new.txt' })
      : action === 'move' ? await files.move(input)
      : await files.copy({ ...input, sourceVersion: action === 'current' ? 'current' : 'disk' })
    expect(appeared).toBe(true)
    expect(await fs.readFile(target, 'utf8')).toBe('Other editor')
    expect(await fs.readFile(original, 'utf8')).toBe('Disk')
    expect(result.items[0]?.error?.code).toBe('same-name-conflict')
    expect(await fs.readdir(folder)).toEqual(action === 'rename' ? [] : ['note.txt'])
  })

  it.each(['source', 'target'] as const)('keeps both files if the %s changes during cross-volume verification', async side => {
    const root = await temporaryRoot('g20-files-source-'), destination = await temporaryRoot('g20-files-target-')
    const original = path.join(root, 'note.txt'), target = path.join(destination, 'note.txt')
    await fs.writeFile(original, 'Disk')
    const files = new WorkspaceFiles({ fileOperations: { rename: async (from, _to, perform) => {
      if (from === original) throw systemError('EXDEV')
      await perform()
    } } })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const other = await files.registerRoot(destination)
    const lstat = fs.lstat.bind(fs)
    let changed = false, checkedSource = false
    vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
      if (args[0] === original && await lstat(target).then(() => true, () => false)) checkedSource = true
      if (!changed && checkedSource && args[0] === (side === 'source' ? target : original)) {
        changed = true
        await fs.writeFile(side === 'source' ? original : target, 'Edit')
      }
      return lstat(...args)
    })
    const moved = await files.move({ operationId: 'target-edited', workspaceId,
      sourceEntryIds: [accessible(entries, 'note.txt').entryId],
      targetWorkspaceId: other.workspaceId, targetDirectoryId: other.rootEntryId })
    expect(changed).toBe(true)
    expect(await fs.readFile(original, 'utf8')).toBe(side === 'source' ? 'Edit' : 'Disk')
    expect(await fs.readFile(target, 'utf8')).toBe(side === 'source' ? 'Disk' : 'Edit')
    expect(moved).toMatchObject({ status: 'partial', items: [{ error: { code: side + '-changed-after-copy' } }] })
  })

  it.each(['move', 'replacement', 'copy', 'create'] as const)('preserves external work during %s rollback', async action => {
    const root = await temporaryRoot('g20-files-rollback-')
    const original = path.join(root, 'note.txt'), folder = path.join(root, 'target')
    const target = path.join(folder, 'note.txt')
    await fs.mkdir(folder)
    await fs.writeFile(original, 'Disk')
    const files = new WorkspaceFiles({ aroundMutation: async (_action, perform) => {
      await perform()
      if (action === 'move') await fs.writeFile(original, 'New file', { flag: 'wx' })
      else if (action === 'replacement') {
        await fs.rename(target, path.join(root, 'previous.txt'))
        await fs.writeFile(target, 'Edited', { flag: 'wx' })
      }
      else await fs.writeFile(target, 'Edited')
      throw new Error('binding journal unavailable')
    } })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const input = { operationId: 'rollback-' + action, workspaceId, sourceEntryIds: [accessible(entries, 'note.txt').entryId],
      targetDirectoryId: accessible(entries, 'target').entryId }
    const result = action === 'create' ? await files.createFile({ ...input, name: 'note.txt', format: 'file', bytes: Buffer.from('Draft') })
      : action === 'copy' ? await files.copy(input) : await files.move(input)
    if (action === 'replacement') {
      await expect(fs.access(original)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fs.readFile(path.join(root, 'previous.txt'), 'utf8')).toBe('Disk')
    } else expect(await fs.readFile(original, 'utf8')).toBe(action === 'move' ? 'New file' : 'Disk')
    expect(await fs.readFile(target, 'utf8')).toBe(action === 'move' ? 'Disk' : 'Edited')
    expect(result).toMatchObject({ status: 'partial', items: [{ error: { code: 'rollback-failed' } }] })
  })

  it.runIf(process.platform === 'win32').each([false, true])('keeps a new save at the old name as soon as the destination appears (rollback: %s)', async rollback => {
    const root = await temporaryRoot('g20-rename-save-')
    const a = path.join(root, 'old.txt'), b = path.join(root, 'new.txt'), incoming = path.join(root, 'editor.tmp')
    await fs.writeFile(a, 'first')
    await fs.writeFile(incoming, 'saved again')
    const files = new WorkspaceFiles({ aroundMutation: async (_action, perform) => {
      const result = await perform()
      if (rollback) throw new Error('binding commit failed')
      return result
    } })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible(entries, 'old.txt').entryId
    const [from, to] = rollback ? [b, a] : [a, b]
    let stillPresent: boolean | undefined, saveError: unknown
    const watcher = watch(root, (event, name) => {
      if (event !== 'rename' || name !== path.basename(to) || stillPresent !== undefined || !existsSync(to)) return
      stillPresent = existsSync(from)
      try { renameSync(incoming, from) } catch (error) { saveError = error }
    })
    try {
      const result = await files.rename({ operationId: 'rename-save', workspaceId, sourceEntryId, name: 'new.txt' })
      await vi.waitFor(() => expect(stillPresent).toBeDefined())
      expect(saveError).toBeUndefined()
      expect(await fs.readFile(from, 'utf8')).toBe('saved again')
      expect(await fs.readFile(to, 'utf8')).toBe('first')
      expect(stillPresent).toBe(false)
      expect(result.status).toBe(rollback ? 'failed' : 'success')
      if (rollback) expect(result.items[0]?.error?.code).toBe('coordination-rolled-back')
      expect((await files.resolveEntry(workspaceId, sourceEntryId)).resolvedPath).toBe(to)
    } finally { watcher.close() }
  })

  it.each([false, true])('keeps both handles when the vacated name is saved and listed before the rename returns (rollback: %s)', async rollback => {
    const root = await temporaryRoot('g20-rename-refresh-')
    const a = path.join(root, 'old.txt'), b = path.join(root, 'new.txt')
    const [vacated, selected] = rollback ? [b, a] : [a, b]
    await fs.writeFile(a, 'first')
    await fs.writeFile(b, 'previous occupant')
    let during: WorkspaceListItem[] = []
    const files = new WorkspaceFiles({
      fileOperations: { async rename(from, _to, perform) {
        await perform()
        if (from !== vacated) return
        await fs.writeFile(from, 'second', { flag: 'wx' })
        during = await list()
      } },
      aroundMutation: async (_action, perform) => {
        const result = await perform()
        if (!rollback) return result
        await list()
        throw new Error('binding commit failed')
      },
    })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    async function list() { return (await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })).entries }
    const before = await list()
    const sourceEntryId = accessible(before, 'old.txt').entryId
    const staleId = accessible(before, 'new.txt').entryId
    await fs.unlink(b)
    const result = await files.rename({ operationId: 'refresh', workspaceId, sourceEntryId, name: 'new.txt' })
    if (rollback) expect(result.items[0]?.error?.code).toBe('coordination-rolled-back')
    else expect(result).toMatchObject({ status: 'success', items: [{ entryId: sourceEntryId }] })
    const otherId = accessible(during, path.basename(vacated)).entryId
    expect(otherId).not.toBe(sourceEntryId)
    expect(accessible(during, path.basename(selected)).entryId).toBe(sourceEntryId)
    await expect(files.resolveEntry(workspaceId, staleId)).rejects.toMatchObject({ code: 'unknown-entry' })
    expect((await files.resolveEntry(workspaceId, sourceEntryId)).resolvedPath).toBe(selected)
    expect((await files.resolveEntry(workspaceId, otherId)).resolvedPath).toBe(vacated)
    expect(await list()).toEqual(during)
    expect(await fs.readFile(vacated, 'utf8')).toBe('second')
    expect(await fs.readFile(selected, 'utf8')).toBe('first')
  })

  it('does not let a delayed listing discard the handle for a new save at the vacated name', async () => {
    const root = await temporaryRoot('g20-rename-delayed-')
    const a = path.join(root, 'old.txt'), b = path.join(root, 'new.txt')
    await fs.writeFile(a, 'first')
    const files = new WorkspaceFiles()
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const list = () => files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible((await list()).entries, 'old.txt').entryId
    let resume!: () => void, ready!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    const inspected = new Promise<void>(resolve => { ready = resolve })
    const lstat = fs.lstat.bind(fs)
    const pending = vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
      const stat = await lstat(...args)
      if (args[0] === a) {
        pending.mockRestore()
        ready()
        await gate
      }
      return stat
    })
    const delayed = list()
    await inspected
    const result = await files.rename({ operationId: 'rename-delayed', workspaceId, sourceEntryId, name: 'new.txt' })
    expect(result.status).toBe('success')
    await fs.writeFile(a, 'second', { flag: 'wx' })
    const otherId = accessible((await list()).entries, 'old.txt').entryId
    resume()
    await delayed
    expect((await files.resolveEntry(workspaceId, otherId)).resolvedPath).toBe(a)
    expect((await files.resolveEntry(workspaceId, sourceEntryId)).resolvedPath).toBe(b)
  })

  it.runIf(process.platform === 'win32').each(['native reply', 'original lookup'])('keeps a newly listed hard link independent across a delayed %s', async delay => {
    const root = await temporaryRoot('g20-rename-neighbor-')
    const old = path.join(root, 'old.txt'), other = path.join(root, 'other')
    await fs.mkdir(other)
    await fs.writeFile(old, 'selected')
    await fs.link(old, path.join(other, 'alias.txt'))
    const files = new WorkspaceFiles()
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible(entries, 'old.txt').entryId
    const directoryEntryId = accessible(entries, 'other').entryId
    const readAlias = async () => accessible((await files.listChildren({ workspaceId, directoryEntryId })).entries, 'alias.txt').entryId
    const rename = () => files.rename({ workspaceId, operationId: 'rename', sourceEntryId, name: 'new.txt' })
    let aliasId = ''
    if (delay === 'native reply') {
      const native = publisher.renameOriginalFile
      vi.spyOn(publisher, 'renameOriginalFile').mockImplementationOnce(async (...args) => {
        await native(...args)
        aliasId = await readAlias()
      })
      expect((await rename()).status).toBe('success')
    } else {
      const lstat = fs.lstat.bind(fs)
      const lookup = vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
        if (args[0] === old && !args[1]) {
          lookup.mockRestore()
          await rename()
        }
        return lstat(...args)
      })
      aliasId = await readAlias()
    }
    expect(aliasId).not.toBe(sourceEntryId)
    expect((await files.resolveEntry(workspaceId, sourceEntryId)).resolvedPath).toBe(path.join(root, 'new.txt'))
    expect((await files.resolveEntry(workspaceId, aliasId)).resolvedPath).toBe(path.join(other, 'alias.txt'))
    expect((await files.rename({ workspaceId, operationId: 'alias', sourceEntryId: aliasId, name: 'again.txt' })).status).toBe('success')
    expect(await fs.readdir(other)).toEqual(['again.txt'])
    expect(await fs.readFile(path.join(root, 'new.txt'), 'utf8')).toBe('selected')
  })

  it.runIf(process.platform === 'win32')('rejects a substituted original without blocking a new selection after refresh', async () => {
    const root = await temporaryRoot('g20-rename-substitute-')
    const source = path.join(root, 'note.md'), prior = path.join(root, 'prior.md'), target = path.join(root, 'next.md')
    await fs.writeFile(source, 'selected')
    let swap = true
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal'), { fileOperations: {
      async rename(from, _to, perform) {
        if (swap) {
          swap = false
          await fs.rename(from, prior)
          await fs.writeFile(from, 'external')
        }
        await perform()
      },
    } }))
    const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
    async function rename(operationId: string) {
      const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
      return host.files.rename({ operationId, workspaceId, sourceEntryId: accessible(entries, 'note.md').entryId, name: 'next.md' })
    }
    expect((await rename('stale')).items[0]?.error?.code).toBe('entry-changed')
    expect(await fs.readFile(source, 'utf8')).toBe('external')
    expect(existsSync(target)).toBe(false)
    expect(await rename('reselected')).toMatchObject({ status: 'success' })
    expect(await fs.readFile(prior, 'utf8')).toBe('selected')
    expect(await fs.readFile(target, 'utf8')).toBe('external')
  })

  it.runIf(process.platform === 'win32')('does not collapse a late hard link or block a spelling change of the selected link', async () => {
    const root = await temporaryRoot('g20-rename-link-')
    await fs.writeFile(path.join(root, 'Note.txt'), 'selected')
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal'), { fileOperations: {
      async rename(from, to, perform) {
        if (path.basename(to) === 'other.txt') await fs.link(from, to)
        await perform()
      },
    } }))
    const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
    const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible(entries, 'Note.txt').entryId
    const result = await host.files.rename({ operationId: 'late-link', workspaceId, sourceEntryId, name: 'other.txt' })
    expect(result.items[0]?.error?.code).toBe('same-name-conflict')
    expect(await fs.readdir(root)).toEqual(expect.arrayContaining(['Note.txt', 'other.txt']))
    const renamed = await host.files.rename({ operationId: 'case-link', workspaceId, sourceEntryId, name: 'note.txt' })
    expect(renamed).toMatchObject({ status: 'success', items: [{ entryId: sourceEntryId }] })
    expect(await fs.readdir(root)).toEqual(expect.arrayContaining(['note.txt', 'other.txt']))
    expect(await fs.readFile(path.join(root, 'other.txt'), 'utf8')).toBe('selected')
  })

  it.runIf(process.platform === 'win32')('keeps the handle and draft when a second rename follows an external change of case', async () => {
    const root = await temporaryRoot('g20-rename-spelling-')
    const original = path.join(root, 'note.md')
    await fs.writeFile(original, 'before')
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
    const opened = await host.open(original)
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'edit-case', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'draft' } } })
    const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
    const selected = async (name: string) =>
      accessible((await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })).entries, name).entryId
    const originalId = await selected('note.md')
    await fs.rename(original, path.join(root, 'Note.md'))
    host.files.releaseDirectoryListings(workspaceId)
    const sourceEntryId = await selected('Note.md')
    expect(sourceEntryId).toBe(originalId)
    const result = await host.files.rename({ operationId: 'rename-case', workspaceId, sourceEntryId, name: 'final.md' })
    expect(result.status).toBe('success')
    await host.saveToPath(opened.documentId)
    expect(await fs.readFile(path.join(root, 'final.md'), 'utf8')).toBe('draft')
    expect(existsSync(original)).toBe(false)
    expect((await host.files.resolveEntry(workspaceId, originalId)).resolvedPath).toBe(path.join(root, 'final.md'))
  })

  it.runIf(process.platform === 'win32')('keeps both resolved names and the unrelated open draft when K and K coexist', async () => {
    const root = await temporaryRoot('g20-spelling-')
    const a = path.join(root, 'K.md'), b = path.join(root, 'K.md')
    await fs.writeFile(a, 'A')
    await fs.writeFile(b, 'B', { flag: 'wx' })
    const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
    const opened = await host.open(a)
    await host.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: 'edit-k', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'A edited' } } })
    const { workspaceId, rootEntryId } = await host.files.registerRoot(root)
    const { entries } = await host.files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const original = accessible(entries, 'K.md').entryId, sourceEntryId = accessible(entries, 'K.md').entryId
    expect((await host.files.resolveEntry(workspaceId, original)).resolvedPath).toBe(a)
    const conflict = await host.files.rename({ operationId: 'collision', workspaceId, sourceEntryId, name: 'K.md' })
    expect(conflict.items[0]?.error?.code).toBe('same-name-conflict')
    expect(await fs.readFile(a, 'utf8')).toBe('A')
    expect(await fs.readFile(b, 'utf8')).toBe('B')
    const renamed = await host.files.rename({ operationId: 'to-free-name', workspaceId, sourceEntryId, name: 'free.md' })
    expect(renamed.status).toBe('success')
    expect((await host.internalAPI.read(opened.documentId)).binding).toMatchObject({ path: a })
    await host.saveToPath(opened.documentId)
    expect(await fs.readFile(a, 'utf8')).toBe('A edited')
    expect(await fs.readFile(path.join(root, 'free.md'), 'utf8')).toBe('B')
    expect((await host.files.resolveEntry(workspaceId, original)).resolvedPath).toBe(a)
  })

  it('keeps a case-only rename on the same handle and leaves a busy original in place', async () => {
    const root = await temporaryRoot('g20-files-case-')
    await fs.writeFile(path.join(root, 'Note.txt'), 'Original')
    const files = new WorkspaceFiles({ fileOperations: { rename: async (_source, target, perform) => {
      if (path.basename(target) === 'next.txt') throw systemError('EBUSY')
      await perform()
    } } })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const sourceEntryId = accessible(entries, 'Note.txt').entryId
    const renamed = await files.rename({ operationId: 'case', workspaceId, sourceEntryId, name: 'note.txt' })
    expect(renamed).toMatchObject({ status: 'success', items: [{ entryId: sourceEntryId }] })
    const original = path.join(root, 'note.txt')
    const busy = await files.rename({ operationId: 'busy', workspaceId, sourceEntryId, name: 'next.txt' })
    expect(busy.items[0]?.error?.code).toBe('EBUSY')
    expect(await fs.readdir(root)).toEqual(['note.txt'])
    expect(await fs.readFile(original, 'utf8')).toBe('Original')
    expect((await files.resolveEntry(workspaceId, sourceEntryId)).resolvedPath).toBe(original)
  })

  it('uses main-issued handles for paged create/rename/copy and replays operation IDs without overwriting', async () => {
    const root = await temporaryRoot('g20-files-basic-')
    const actions: WorkspaceMutationAction[] = []
    let ids = 0
    const files = new WorkspaceFiles({
      createId: () => `id-${++ids}`,
      aroundMutation: async (action, perform) => { actions.push(action); return perform() },
    })
    const workspace = await files.registerRoot(root)
    expect(files.registeredRoot(workspace.workspaceId)).toEqual(workspace)

    const folder = await files.mkdir({ operationId: 'mkdir-1', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: '资料' })
    const folderId = folder.items[0]!.entryId!
    const created = await files.createFile({ operationId: 'create-1', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: '草稿.md', format: 'markdown', bytes: new TextEncoder().encode('# 中文\r\n') })
    expect(created).toMatchObject({ status: 'success', items: [{ status: 'success' }] })
    expect(await fs.readFile(path.join(root, '草稿.md'), 'utf8')).toBe('# 中文\r\n')
    expect(await files.createFile({ operationId: 'create-1', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: '草稿.md', format: 'markdown', bytes: new TextEncoder().encode('# 中文\r\n') })).toEqual(created)
    await expect(files.createFile({ operationId: 'create-1', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: '另一个.md', format: 'markdown', bytes: new Uint8Array() }))
      .rejects.toMatchObject({ code: 'operation-payload-mismatch' })

    const invalid = await files.createFile({ operationId: 'bad-name', workspaceId: workspace.workspaceId,
      targetDirectoryId: workspace.rootEntryId, name: 'CON.md', format: 'markdown', bytes: new Uint8Array() })
    expect(invalid.items[0]?.error?.code).toBe('invalid-entry-name')
    const pageOne = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId, limit: 1 })
    const pageTwo = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId,
      cursor: pageOne.nextCursor, limit: 10 })
    const all = [...pageOne.entries, ...pageTwo.entries]
    const draftId = accessible(all, '草稿.md').entryId

    const renamed = await files.rename({ operationId: 'rename-1', workspaceId: workspace.workspaceId,
      sourceEntryId: draftId, name: '定稿.md' })
    expect(renamed).toMatchObject({ status: 'success', items: [{ entryId: draftId }] })
    expect((await files.resolveEntry(workspace.workspaceId, draftId)).resolvedPath).toBe(path.join(root, '定稿.md'))
    await expect(fs.access(path.join(root, '草稿.md'))).rejects.toMatchObject({ code: 'ENOENT' })

    const copied = await files.copy({ operationId: 'copy-1', workspaceId: workspace.workspaceId,
      sourceEntryIds: [draftId], targetDirectoryId: folderId })
    expect(copied.status).toBe('success')
    expect(await fs.readFile(path.join(root, '资料', '定稿.md'), 'utf8')).toBe('# 中文\r\n')
    const conflict = await files.copy({ operationId: 'copy-conflict', workspaceId: workspace.workspaceId,
      sourceEntryIds: [draftId], targetDirectoryId: folderId })
    expect(conflict).toMatchObject({ status: 'failed', items: [{ error: { code: 'same-name-conflict' } }] })
    const explicitOverwrite = await files.copy({ operationId: 'copy-overwrite', workspaceId: workspace.workspaceId,
      sourceEntryIds: [draftId], targetDirectoryId: folderId, overwrite: true })
    expect(explicitOverwrite.items[0]?.error?.code).toBe('overwrite-not-supported')

    expect(actions.map(action => action.kind)).toEqual(['mkdir', 'create-file', 'rename', 'copy', 'copy', 'copy'])
    expect(actions.find(action => action.kind === 'rename')).toMatchObject({
      sources: [{ entryId: draftId, resolvedPath: path.join(root, '草稿.md') }],
      target: { resolvedPath: path.join(root, '定稿.md') },
      affectedPaths: [path.join(root, '草稿.md'), path.join(root, '定稿.md')],
    })
  })

  it('moves a directory across roots on one volume without a second exposed copy or a delete', async () => {
    const root = await temporaryRoot('g20-root-move-'), destination = await temporaryRoot('g20-root-target-')
    const source = path.join(root, 'course'), target = path.join(destination, 'course')
    await fs.mkdir(source)
    await fs.writeFile(path.join(source, 'lesson.md'), 'Original')
    const files = new WorkspaceFiles({ fileOperations: {
      rename: async (_from, to, perform) => {
        await perform()
        if (to !== target) return
        // A second editor can immediately save a different lesson at the old location.
        await fs.mkdir(source)
        await fs.writeFile(path.join(source, 'lesson.md'), 'New')
      },
    } })
    const original = await fs.stat(source, { bigint: true })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const other = await files.registerRoot(destination)
    const folder = accessible((await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })).entries, 'course')
    const lesson = accessible((await files.listChildren({ workspaceId, directoryEntryId: folder.entryId })).entries, 'lesson.md')
    const result = await files.move({ operationId: 'move-course', workspaceId, sourceEntryIds: [folder.entryId],
      targetWorkspaceId: other.workspaceId, targetDirectoryId: other.rootEntryId })
    expect(result.status).toBe('success')
    expect((await fs.stat(target, { bigint: true })).ino).toBe(original.ino)
    expect(await fs.readFile(path.join(source, 'lesson.md'), 'utf8')).toBe('New')
    const moved = await files.resolveEntry(other.workspaceId, lesson.entryId)
    expect(moved.resolvedPath).toBe(path.join(target, 'lesson.md'))
    expect(await fs.readFile(moved.resolvedPath, 'utf8')).toBe('Original')
  })

  it('leaves both folders and reports a partial move when a cross-volume source cannot be recycled', async () => {
    const root = await temporaryRoot('g20-safe-copy-'), source = path.join(root, 'course')
    await fs.mkdir(source)
    await fs.mkdir(path.join(root, 'dest'))
    await fs.writeFile(path.join(source, 'lesson.md'), 'Original')
    const files = new WorkspaceFiles({ fileOperations: { rename: async (from, _to, perform) => {
      if (from === source) throw systemError('EXDEV')
      await perform()
    } } })
    const { workspaceId, rootEntryId } = await files.registerRoot(root)
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const folder = accessible(entries, 'course')
    expect(await files.move({ operationId: 'no-recycle', workspaceId, sourceEntryIds: [folder.entryId],
      targetDirectoryId: accessible(entries, 'dest').entryId })).toMatchObject({
      status: 'partial', items: [{ error: { code: 'source-delete-failed' } }],
    })
    expect((await files.resolveEntry(workspaceId, folder.entryId)).resolvedPath).toBe(source)
    for (const location of [source, path.join(root, 'dest', 'course')])
      expect(await fs.readFile(path.join(location, 'lesson.md'), 'utf8')).toBe('Original')
  })

  it('verifies cross-volume directory copies before recycling, reports partial deletion, and rolls back coordination failure', async () => {
    const root = await temporaryRoot('g20-files-move-')
    await fs.mkdir(path.join(root, 'target'))
    await fs.mkdir(path.join(root, 'course', 'nested'), { recursive: true })
    await fs.writeFile(path.join(root, 'course', 'nested', '内容.md'), '完整内容')
    const exdevSource = path.join(root, 'course')
    const files = new WorkspaceFiles({
      trashItem: source => fs.rename(source, path.join(root, 'recycled')),
      fileOperations: {
        rename: async (source, _target, perform) => {
          if (source === exdevSource) throw systemError('EXDEV')
          await perform()
        },
      },
    })
    const workspace = await files.registerRoot(root)
    const top = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const courseId = accessible(top.entries, 'course').entryId
    const targetId = accessible(top.entries, 'target').entryId
    const courseChildren = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: courseId })
    const nestedId = accessible(courseChildren.entries, 'nested').entryId
    const nestedChildren = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: nestedId })
    const contentId = accessible(nestedChildren.entries, '内容.md').entryId
    const moved = await files.move({ operationId: 'move-exdev', workspaceId: workspace.workspaceId,
      sourceEntryIds: [courseId], targetDirectoryId: targetId })
    expect(moved.status).toBe('success')
    await expect(fs.access(exdevSource)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(path.join(root, 'recycled', 'nested', '内容.md'), 'utf8')).toBe('完整内容')
    expect(await fs.readFile(path.join(root, 'target', 'course', 'nested', '内容.md'), 'utf8')).toBe('完整内容')
    const movedContent = path.join(root, 'target', 'course', 'nested', '内容.md')
    await fs.rm(movedContent)
    await fs.writeFile(movedContent, 'external replacement')
    await expect(files.resolveEntry(workspace.workspaceId, contentId)).rejects.toMatchObject({ code: 'entry-changed' })

    await fs.mkdir(path.join(root, 'corrupt', 'nested'), { recursive: true })
    await fs.writeFile(path.join(root, 'corrupt', 'nested', 'data.bin'), new Uint8Array([1, 2, 3]))
    const corruptService = new WorkspaceFiles({
      fileOperations: {
        rename: async (source, _target, perform) => {
          if (source === path.join(root, 'corrupt')) throw systemError('EXDEV')
          await perform()
        },
        copy: async (source, target, kind) => {
          if (kind === 'directory') await fs.cp(source, target, { recursive: true, errorOnExist: true, force: false })
          else await fs.copyFile(source, target)
          await fs.writeFile(path.join(target, 'nested', 'data.bin'), new Uint8Array([9]))
        },
      },
    })
    const corruptWorkspace = await corruptService.registerRoot(root)
    const corruptTop = await corruptService.listChildren({ workspaceId: corruptWorkspace.workspaceId, directoryEntryId: corruptWorkspace.rootEntryId })
    const corruptId = accessible(corruptTop.entries, 'corrupt').entryId
    const corruptTargetId = accessible(corruptTop.entries, 'target').entryId
    const corruptMove = await corruptService.move({ operationId: 'move-corrupt', workspaceId: corruptWorkspace.workspaceId,
      sourceEntryIds: [corruptId], targetDirectoryId: corruptTargetId })
    expect(corruptMove.items[0]?.error?.code).toBe('copy-verification-failed')
    expect(await fs.readFile(path.join(root, 'corrupt', 'nested', 'data.bin'))).toEqual(Buffer.from([1, 2, 3]))
    await expect(fs.access(path.join(root, 'target', 'corrupt'))).rejects.toMatchObject({ code: 'ENOENT' })

    await fs.writeFile(path.join(root, 'busy.md'), 'source remains')
    const busyPath = path.join(root, 'busy.md')
    const partialService = new WorkspaceFiles({
      fileOperations: {
        rename: async (source, _target, perform) => { if (source === busyPath) throw systemError('EXDEV'); await perform() },
        remove: async target => { if (target === busyPath) throw systemError('EBUSY', 'file occupied'); await fs.rm(target, { recursive: true }) },
      },
    })
    const partialWorkspace = await partialService.registerRoot(root)
    const partialTop = await partialService.listChildren({ workspaceId: partialWorkspace.workspaceId, directoryEntryId: partialWorkspace.rootEntryId })
    const busyId = accessible(partialTop.entries, 'busy.md').entryId
    const partialTargetId = accessible(partialTop.entries, 'target').entryId
    const partial = await partialService.move({ operationId: 'move-partial', workspaceId: partialWorkspace.workspaceId,
      sourceEntryIds: [busyId], targetDirectoryId: partialTargetId })
    expect(partial).toMatchObject({ status: 'partial', items: [{ status: 'partial', sourcePath: busyPath,
      targetPath: path.join(root, 'target', 'busy.md'), error: { code: 'source-delete-failed' } }] })
    expect(await fs.readFile(busyPath, 'utf8')).toBe('source remains')
    expect(await fs.readFile(path.join(root, 'target', 'busy.md'), 'utf8')).toBe('source remains')

    await fs.writeFile(path.join(root, 'rollback.md'), 'binding protected')
    const rollbackService = new WorkspaceFiles({
      aroundMutation: async (action, perform) => {
        const result = await perform()
        if (action.kind === 'move') throw new Error('binding journal unavailable')
        return result
      },
    })
    const rollbackWorkspace = await rollbackService.registerRoot(root)
    const rollbackTop = await rollbackService.listChildren({ workspaceId: rollbackWorkspace.workspaceId, directoryEntryId: rollbackWorkspace.rootEntryId })
    const rollbackId = accessible(rollbackTop.entries, 'rollback.md').entryId
    const rollbackTargetId = accessible(rollbackTop.entries, 'target').entryId
    const rolledBack = await rollbackService.move({ operationId: 'move-rollback', workspaceId: rollbackWorkspace.workspaceId,
      sourceEntryIds: [rollbackId], targetDirectoryId: rollbackTargetId })
    expect(rolledBack.items[0]?.error?.code).toBe('coordination-rolled-back')
    expect(await fs.readFile(path.join(root, 'rollback.md'), 'utf8')).toBe('binding protected')
    await expect(fs.access(path.join(root, 'target', 'rollback.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('reports each result in a mixed cross-volume batch and keeps an occupied source', async () => {
    const root = await temporaryRoot('g20-files-batch-exdev-')
    const destination = path.join(root, 'destination')
    await fs.mkdir(destination)
    const free = path.join(root, 'free.md'), occupied = path.join(root, 'occupied.md')
    await fs.writeFile(free, 'free')
    await fs.writeFile(occupied, 'occupied')
    const files = new WorkspaceFiles({ fileOperations: {
      rename: async (source, _target, perform) => {
        if (source === free || source === occupied) throw systemError('EXDEV')
        await perform()
      },
      remove: async target => {
        if (target === occupied) throw systemError('EBUSY', 'occupied source')
        await fs.rm(target, { recursive: true })
      },
    } })
    const workspace = await files.registerRoot(root)
    const page = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const freeId = accessible(page.entries, 'free.md').entryId
    const occupiedId = accessible(page.entries, 'occupied.md').entryId
    const targetId = accessible(page.entries, 'destination').entryId
    const result = await files.move({ operationId: 'mixed-exdev', workspaceId: workspace.workspaceId,
      sourceEntryIds: [freeId, occupiedId], targetDirectoryId: targetId })
    expect(result).toMatchObject({ status: 'partial', items: [
      { sourceEntryId: freeId, status: 'success' },
      { sourceEntryId: occupiedId, status: 'partial', error: { code: 'source-delete-failed' } },
    ] })
    await expect(fs.access(free)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(path.join(destination, 'free.md'), 'utf8')).toBe('free')
    expect(await fs.readFile(occupied, 'utf8')).toBe('occupied')
    expect(await fs.readFile(path.join(destination, 'occupied.md'), 'utf8')).toBe('occupied')
  })

  it('keeps issued handles valid when a verified cross-volume move rolls back', async () => {
    const root = await temporaryRoot('g20-files-exdev-rollback-')
    await fs.mkdir(path.join(root, 'target'))
    const original = path.join(root, 'note.md')
    await fs.writeFile(original, 'original')
    const files = new WorkspaceFiles({
      fileOperations: { rename: async (source, _target, perform) => {
        if (source === original) throw systemError('EXDEV')
        await perform()
      } },
      aroundMutation: async (_action, perform) => { await perform(); throw new Error('binding update failed') },
    })
    const workspace = await files.registerRoot(root)
    const page = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    const entryId = accessible(page.entries, 'note.md').entryId
    const targetId = accessible(page.entries, 'target').entryId
    const result = await files.move({ operationId: 'rollback-exdev', workspaceId: workspace.workspaceId,
      sourceEntryIds: [entryId], targetDirectoryId: targetId })
    expect(result.items[0]?.error?.code).toBe('coordination-rolled-back')
    expect(await fs.readFile(original, 'utf8')).toBe('original')
    await expect(fs.access(path.join(root, 'target', 'note.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await files.resolveEntry(workspace.workspaceId, entryId)).resolvedPath).toBe(original)
  })

  it('blocks junction escapes and self-descendant moves while trash/reveal preserve truthful system outcomes', async () => {
    const root = await temporaryRoot('g20-files-boundary-')
    const outside = await temporaryRoot('g20-files-outside-')
    await fs.writeFile(path.join(outside, 'secret.md'), 'outside')
    await fs.symlink(outside, path.join(root, 'escape'), 'junction')
    await fs.mkdir(path.join(root, 'parent', 'child'), { recursive: true })
    await fs.writeFile(path.join(root, 'keep.md'), 'keep')
    const revealed: string[] = []
    let trashMode: 'failed' | 'cancelled' = 'failed'
    const files = new WorkspaceFiles({
      trashItem: async () => {
        if (trashMode === 'cancelled') throw new WorkspaceOperationCancelledError('user cancelled recycle bin')
        throw systemError('EACCES', 'recycle bin unavailable')
      },
      showItemInFolder: target => { revealed.push(target) },
    })
    const workspace = await files.registerRoot(root)
    const top = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: workspace.rootEntryId })
    expect(top.entries).toContainEqual({ status: 'blocked', name: 'escape', reason: 'outside-workspace' })
    const keepId = accessible(top.entries, 'keep.md').entryId
    const parentId = accessible(top.entries, 'parent').entryId
    const parentChildren = await files.listChildren({ workspaceId: workspace.workspaceId, directoryEntryId: parentId })
    const childId = accessible(parentChildren.entries, 'child').entryId

    const descendant = await files.move({ operationId: 'move-descendant', workspaceId: workspace.workspaceId,
      sourceEntryIds: [parentId], targetDirectoryId: childId })
    expect(descendant.items[0]?.error?.code).toBe('target-inside-source')
    expect((await fs.stat(path.join(root, 'parent', 'child'))).isDirectory()).toBe(true)

    const failedTrash = await files.trash({ operationId: 'trash-failed', workspaceId: workspace.workspaceId, entryIds: [keepId] })
    expect(failedTrash).toMatchObject({ status: 'failed', items: [{ error: { code: 'EACCES' } }] })
    expect(await fs.readFile(path.join(root, 'keep.md'), 'utf8')).toBe('keep')
    trashMode = 'cancelled'
    const cancelledTrash = await files.trash({ operationId: 'trash-cancelled', workspaceId: workspace.workspaceId, entryIds: [keepId] })
    expect(cancelledTrash.status).toBe('cancelled')
    expect(await fs.readFile(path.join(root, 'keep.md'), 'utf8')).toBe('keep')

    const reveal = await files.reveal({ operationId: 'reveal-1', workspaceId: workspace.workspaceId, entryId: keepId })
    expect(reveal.status).toBe('success')
    expect(await files.reveal({ operationId: 'reveal-1', workspaceId: workspace.workspaceId, entryId: keepId })).toEqual(reveal)
    expect(revealed).toEqual([path.join(root, 'keep.md')])
  })
})
