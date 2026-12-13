import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { deliverWorkspaceMediaDrop } from '../../src/renderer/lessonWorkspace/workspaceMediaDrop'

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
    const project = createBlankCourseProjectV10('拖入图片')
    const surfaceId = project.rootIds[0]
    const commit = vi.fn(async () => ({ ok: true }))
    const result = await deliverWorkspaceMediaDrop(
      JSON.stringify({ version: 1, workspaceId, entryIds }), { directory, files: service.operate },
      { surface: 'slide', x: 100, y: 100 }, {
        documentId: 'doc', projectId: project.id, revision: project.revision, locationId: surfaceId,
        surfaceId, sessionGeneration: 1, captured: {
          documentId: 'doc', epoch: 'epoch', project, editingProject: project, surfaceId,
          resources: { assets: {}, components: {} }, activeStateId: null, instanceIds: [], instanceId: null,
        },
      }, commit)
    expect(commit).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('封面.png')
    expect(result.reason).toContain('损坏')
    expect(result.reason).not.toContain(directory)
  } finally {
    service.dispose()
    await fs.rm(directory, { recursive: true, force: true })
  }
})
