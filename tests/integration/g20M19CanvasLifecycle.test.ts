// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { insertGlxFile } from '../../src/main/workbench/glx/GlxInsert'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it('M19-T01 opens existing GLX v2 originals and preserves the selected canvas across create, placement, save, reopen and resize', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-m19-canvas-'))
  const workspace = path.join(root, 'workspace')
  await fs.mkdir(workspace)
  const host = new DocumentHostService(path.join(root, 'journal'))
  const tree = new WorkspaceFilesDesktopService(host.files)
  try {
    const { workspaceId, rootEntryId: targetDirectoryId } = await tree.authorizeRoot(workspace)
    const type = 'create-course' as const
    const existing = createGlxModel({ title: '既有尺寸', files: { 'index.html': Buffer.from('<h1>已有内容</h1>') } })
    const archive = Uint8Array.from(await createGlxBytes(existing))
    await tree.operate({ type, workspaceId, targetDirectoryId, operationId: 'existing', name: '既有.glx', archive })
    const source = await host.open(path.join(workspace, '既有.glx'))
    expect(source.dirty).toBe(false)
    expect(modelToProjectData(source.model).deck.pages[0]).toMatchObject({ width: 1280, height: 720 })
    expect(modelToProjectData(source.model).files['index.html']).toBe('<h1>已有内容</h1>')

    const canvas = { width: 1024, height: 768 }
    const request = { type, workspaceId, targetDirectoryId, operationId: 'm19-create-4-3', name: '标准.glx', canvas }
    const [first, retry] = await Promise.all([tree.operate(request), tree.operate(request)])
    expect(first.status).toBe('success')
    expect(retry).toEqual(first)
    const filename = path.join(workspace, request.name)
    const { documentId, epoch, revision } = await host.open(filename)
    const session = host.registry.get(documentId)
    const placed = await insertGlxFile(session, path.resolve('tests/fixtures/r18CommonTasks/materials/parabola-blue.svg'),
      { pageId: 'start', epoch, baseRevision: revision })
    const original = modelToProjectData(placed.model)
    expect(original.deck.pages[0]).toMatchObject(canvas)
    const { x, y, w, h } = original.canvas.blocks[0].frame
    expect([x + w / 2, y + h / 2]).toEqual([512, 384])
    const portrait = { width: 720, height: 1280 }
    await applyProjectEditToSession(session, { operationId: 'resize', expectedRevision: placed.revision,
      operations: [{ op: 'page.update', pageId: 'start', patch: portrait }] }, { actor: 'human' })
    await host.saveGlx(documentId)
    await host.operate({ type: 'close', documentId })
    const cold = modelToProjectData((await host.open(filename)).model)
    expect(cold.deck.pages[0]).toMatchObject(portrait)
    expect(cold.canvas.blocks).toEqual(original.canvas.blocks)
    expect(cold.files[original.canvas.blocks[0].path]).toContain('<svg')
  } finally {
    tree.dispose()
    await closeTestDocuments(host)
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
