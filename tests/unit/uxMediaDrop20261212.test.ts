// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { readWorkspaceMediaDrag } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('identifies the damaged image in a workspace drop without inserting part of the batch', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ux-media-drop-'))
  const service = new WorkspaceFilesDesktopService(new WorkspaceFiles())
  try {
    await fs.writeFile(path.join(directory, '插图.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iKisAAAAASUVORK5CYII=', 'base64'))
    await fs.writeFile(path.join(directory, '封面.png'), 'invalid image')
    const { workspaceId, rootEntryId } = await service.authorizeRoot(directory)
    const { entries } = await service.operate({ type: 'list', workspaceId, directoryEntryId: rootEntryId })
    const entryIds = entries.flatMap(entry => entry.status === 'accessible' ? [entry.entryId] : [])
    expect(entryIds).toHaveLength(2)
    const commit = vi.fn()
    const raw = JSON.stringify({ version: 1, workspaceId, entryIds })
    const drop = readWorkspaceMediaDrag(raw, directory, service.operate).then(commit)
    await expect(drop).rejects.toThrow(/封面\.png.*损坏/)
    await expect(drop).rejects.not.toThrow(directory)
    expect(commit).not.toHaveBeenCalled()
  } finally {
    service.dispose()
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw Error('Unexpected workspace')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
