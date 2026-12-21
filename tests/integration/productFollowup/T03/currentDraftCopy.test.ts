// @vitest-environment node
import { promises as fs } from 'node:fs'
import { teacherEdit } from '../glxFixture'
import { modelToProjectData } from '../../../../src/core/v2/glxDocumentModel'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'
import { importGlxMedia } from '../../../../src/main/workbench/glx/GlxInsert'
import { openGlx } from '../../../../src/core/glx/container'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { WorkspaceFilesDesktopService } from '../../../../src/main/workbench/workspaceFilesDesktopService'

it('public workspaceFiles defaults to disk and explicitly copies current GLX draft without saving or clearing the source dirty history', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T03-copy-version-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  let desktop: WorkspaceFilesDesktopService | undefined
  try {
    const workspace = path.join(directory, 'workspace'); await fs.mkdir(workspace)
    const initial = await host.createGlx(createGlxModel({ title: 'Disk teacher title' }))
    const source = path.join(workspace, 'lesson.glx')
    const saved = await host.saveToPath(initial.documentId, source)
    await teacherEdit(host, saved, project => { project.manifest.title = 'Current unsaved teacher title' })
    const before = await host.internalAPI.read(saved.documentId)
    expect(before).toMatchObject({ dirty: true, undoDepth: 1 })
    desktop = new WorkspaceFilesDesktopService(host.files)
    const root = await desktop.authorizeRoot(workspace)
    const listing = await desktop.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
    const sourceEntry = listing.entries.find(entry => entry.name === 'lesson.glx')
    if (!sourceEntry || sourceEntry.status !== 'accessible') throw new Error('Expected accessible course file')
    const sourceEntryId = sourceEntry.entryId
    const diskFolder = await desktop.operate({ type: 'mkdir', operationId: 'disk-folder', workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: 'disk' })
    const currentFolder = await desktop.operate({ type: 'mkdir', operationId: 'current-folder', workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: 'current' })
    const disk = await desktop.operate({ type: 'copy', operationId: 'default-disk', workspaceId: root.workspaceId,
      sourceEntryIds: [sourceEntryId], targetDirectoryId: diskFolder.items[0].entryId! })
    expect(disk).toMatchObject({ status: 'success', items: [{ copied: 'disk-version' }] })
    const currentRequest = { type: 'copy' as const, operationId: 'explicit-current', workspaceId: root.workspaceId,
      sourceEntryIds: [sourceEntryId], targetDirectoryId: currentFolder.items[0].entryId!, sourceVersion: 'current' as const }
    const current = await desktop.operate(currentRequest)
    expect(current).toMatchObject({ status: 'success', items: [{ copied: 'current-draft' }] })
    expect(await desktop.operate(currentRequest)).toEqual(current)
    const diskCopy = await cold.open(path.join(workspace, 'disk', 'lesson.glx'))
    const currentCopy = await cold.open(path.join(workspace, 'current', 'lesson.glx'))
    const sourceDisk = await cold.open(source)
    expect(modelToProjectData(diskCopy.model).manifest.title).toBe('Disk teacher title')
    expect(modelToProjectData(currentCopy.model).manifest.title).toBe('Current unsaved teacher title')
    expect(modelToProjectData(sourceDisk.model).manifest.title).toBe('Disk teacher title')
    expect(await host.internalAPI.read(saved.documentId)).toMatchObject({ documentId: before.documentId, epoch: before.epoch,
      revision: before.revision, binding: before.binding, saving: before.saving, saveError: before.saveError,
      dirty: true, undoDepth: before.undoDepth, redoDepth: before.redoDepth })
    await host.internalAPI.dispatch({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      operationId: 'teacher-undo', actor: 'human', mutation: { type: 'undo' } })
    expect(modelToProjectData((await host.internalAPI.read(before.documentId)).model).manifest.title).toBe('Disk teacher title')
  } finally {
    desktop?.dispose()
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
})

it('streams an unsaved media import into a password-protected workspace copy without overwriting a conflicting file', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T03-copy-protected-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const desktop = new WorkspaceFilesDesktopService(host.files)
  try {
    const workspace = path.join(directory, 'workspace')
    await fs.mkdir(workspace)
    const password = 'local-fixture'
    const draft = await host.createGlx(createGlxModel({ title: '受保护的课堂' }), password)
    const source = path.join(workspace, 'original.glx')
    await host.saveToPath(draft.documentId, source)
    const media = path.join(directory, 'clip.webm')
    const size = 150 * 1024 * 1024 + 1
    await fs.writeFile(media, Buffer.from([27, 61, 71]))
    await fs.truncate(media, size)
    await importGlxMedia(host.registry.get(draft.documentId), media, { epoch: draft.epoch, baseRevision: draft.revision, pageId: 'start' })
    await fs.unlink(media)
    const before = await host.internalAPI.read(draft.documentId)
    const root = await desktop.authorizeRoot(workspace)
    const listing = await desktop.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
    const entry = listing.entries.find(item => item.name === 'original.glx')
    if (entry?.status !== 'accessible') throw new Error('Missing workspace entry')
    const folder = await desktop.operate({ type: 'mkdir', operationId: 'protected-folder', workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: 'copy' })
    const request = { type: 'copy' as const, operationId: 'media-copy', workspaceId: root.workspaceId, sourceEntryIds: [entry.entryId],
      targetDirectoryId: folder.items[0].entryId!, sourceVersion: 'current' as const }
    expect(await desktop.operate(request)).toMatchObject({ status: 'success', items: [{ copied: 'current-draft' }] })
    expect(await desktop.operate({ ...request, operationId: 'existing-target' })).toMatchObject({ status: 'failed' })
    const target = path.join(workspace, 'copy', 'original.glx')
    await expect(openGlx(target)).rejects.toThrow()
    const copy = await openGlx(target, password)
    try {
      const ref = Object.values(copy.meta!.media)[0]
      expect(ref.size).toBe(size)
      let length = 0
      for await (const chunk of copy.stream(ref.storageRef)) {
        if (!length) expect([...chunk.subarray(0, 3)]).toEqual([27, 61, 71])
        length += chunk.byteLength
      }
      expect(length).toBe(size)
    } finally { await copy.close() }
    const original = await openGlx(source, password)
    try { expect(original.meta!.media).toEqual({}) } finally { await original.close() }
    expect(await host.internalAPI.read(draft.documentId)).toEqual(before)
  } finally {
    desktop.dispose()
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}, 30_000)

it('copies a folder containing a dirty project while preserving ordinary neighboring files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T03-copy-folder-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const desktop = new WorkspaceFilesDesktopService(host.files)
  try {
    const workspace = path.join(directory, 'workspace')
    const from = path.join(workspace, 'group')
    await fs.mkdir(from, { recursive: true })
    await fs.writeFile(path.join(from, 'notes.txt'), 'Teacher notes')
    const project = await host.createGlx(createGlxModel({ title: 'Disk' }))
    const saved = await host.saveToPath(project.documentId, path.join(from, 'course.glx'))
    await teacherEdit(host, saved, data => { data.manifest.title = 'Current' })
    const root = await desktop.authorizeRoot(workspace)
    const listing = await desktop.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
    const entry = listing.entries.find(item => item.name === 'group')
    if (entry?.status !== 'accessible') throw new Error('Missing folder')
    const folder = await desktop.operate({ type: 'mkdir', operationId: 'folder', workspaceId: root.workspaceId, targetDirectoryId: root.rootEntryId, name: 'copy' })
    const result = await desktop.operate({ type: 'copy', operationId: 'group-copy', workspaceId: root.workspaceId, sourceEntryIds: [entry.entryId],
      targetDirectoryId: folder.items[0].entryId!, sourceVersion: 'current' })
    expect(result).toMatchObject({ status: 'success', items: [{ copied: 'current-draft' }] })
    const target = path.join(workspace, 'copy', 'group')
    expect(await fs.readFile(path.join(target, 'notes.txt'), 'utf8')).toBe('Teacher notes')
    expect(modelToProjectData((await host.open(path.join(target, 'course.glx'))).model).manifest.title).toBe('Current')
  } finally {
    desktop.dispose()
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
})
