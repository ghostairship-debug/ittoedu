// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { it, expect } from 'vitest'
import { createGlxModel, createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { compareWorkspaceCourses } from '../../src/main/workbench/workspaceCourseDiff'

it('tracks shared image placements once and never treats an internal GLX path as an ambient workspace source', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-images-'))
  const files = new WorkspaceFiles(), desktop = new WorkspaceFilesDesktopService(files)
  try {
    const { workspaceId, rootEntryId } = await desktop.authorizeRoot(folder)
    const model = createGlxModel({ title: '展厅' })
    const project = modelToProjectData(model)
    const cover = '封面.svg'
    project.files[cover] = '<svg width="100"/>'
    const archive = () => createGlxBytes(projectDataToGlxModel(project, model))
    for (const id of ['cover', 'second']) project.canvas.blocks.push({ id, path: cover, pageId: 'start',
      shared: true, frame: { x: 0, y: 0, w: 80, h: 80, z: project.canvas.blocks.length } })
    const before = await archive()
    await fs.writeFile(path.join(folder, '展厅.glx'), before)
    await fs.writeFile(path.join(folder, cover), '<svg width="80"/>')
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })
    const inspect = (name: string) => {
      const file = entries.find(item => item.name === name)
      if (file?.status !== 'accessible') throw new Error('Missing fixture')
      return desktop.operate({ type: 'workspace-links', workspaceId, request: { action: 'inspect', entryId: file.entryId } })
    }
    const overview = await inspect('展厅.glx')
    expect(overview.internal?.find(item => item.id === cover)?.views.map(item => item.instanceId)).toEqual(['cover', 'second'])
    expect(overview.references).toEqual([])
    expect((await inspect(cover)).references).toEqual([])
    project.files[cover] = '<svg width="200"/>'
    expect((await compareWorkspaceCourses(before, await archive())).changes).toMatchObject([{ change: '图片内容' }])
  } finally {
    desktop.dispose()
    await fs.rm(folder, { recursive: true, force: true })
  }
})
