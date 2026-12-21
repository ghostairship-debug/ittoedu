// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { buildToc } from '../../src/core/v2/guolingProject'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it('copies an editable original to an empty HTML page only with a writable GLX grant and rejects a block as the destination', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-empty-program-copy-'))
  const host = new DocumentHostService(path.join(directory, 'state'))
  const body = '<p>保留可编辑正文</p>'
  const empty = '<!doctype html><main></main>'
  const model = createGlxModel({ title: 'Copy source', entry: 'source.html', files: {
    'source.html': Buffer.from('<h1>来源</h1>'), 'empty.html': Buffer.from(empty), 'original.html': Buffer.from(body),
  } })
  const project = modelToProjectData(model)
  project.deck.pages.push({ id: 'destination', path: 'empty.html', title: '空白页', width: 1280, height: 720 })
  project.deck.toc = buildToc(project.deck.pages)
  const original = { id: 'original', path: 'original.html', shared: true, pageId: 'start',
    frame: { x: 40, y: 50, w: 260, h: 90, z: 1 } }
  project.canvas.blocks.push(original)
  const copy = (pageId: string, operationId: string, expectedRevision: number) => ({
    name: 'project.edit', input: { operationId, expectedRevision, operations: [
      { op: 'block.place', block: { ...original, id: 'reference', pageId } },
      { op: 'block.duplicate', blockId: 'reference', newBlockId: 'copy', copyPath: 'copy.html' },
      { op: 'block.remove', blockId: 'reference' },
    ] },
  })
  try {
    const { documentId, epoch, revision } = await host.createGlx(projectDataToGlxModel(project, model))
    const session = host.registry.get(documentId)
    await host.tools.beginRun({ runId: 'reader', actor: 'agent', documents: [{ documentId, writable: [] }] })
    try {
      expect(await host.tools.execute('reader', 'copy', copy('destination', 'denied', revision))).toMatchObject({ kind: 'error' })
      expect(session.read()).toMatchObject({ revision, undoDepth: 0 })
    } finally { await host.tools.stop('reader') }
    await host.tools.beginRun({ runId: 'writer', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    try {
      const invalid = await host.tools.execute('writer', 'leaf', copy(original.id, 'invalid-destination', revision))
      expect(invalid).toMatchObject({ kind: 'error' })
      expect(modelToProjectData(session.read().model)).toEqual(project)
      const result = await host.tools.execute('writer', 'copy', copy('destination', 'duplicate', revision))
      expect(result).toMatchObject({ kind: 'read', data: { status: 'applied', revision: revision + 1 } })
      const copied = session.read()
      expect(copied.undoDepth).toBe(1)
      const next = modelToProjectData(copied.model)
      expect(next.deck).toEqual(project.deck)
      expect(next.files).toEqual({ ...project.files, 'copy.html': body })
      expect(next.canvas.blocks).toEqual([original,
        { ...original, pageId: 'destination', id: 'copy', path: 'copy.html', shared: false }])
      const patch = await host.tools.execute('writer', 'edit-copy', { name: 'file.patch', input: {
        source: 'project', project: documentId, path: 'copy.html', oldText: '保留可编辑正文', newText: '仅修改副本',
      } })
      expect(patch).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      expect(modelToProjectData(session.read().model).files).toMatchObject({
        'copy.html': '<p>仅修改副本</p>', 'original.html': body, 'empty.html': empty,
      })
      for (const operationId of ['undo-patch', 'undo-copy']) {
        expect(await session.execute({ documentId, epoch, operationId, actor: 'human',
          baseRevision: session.readIdentity().revision, mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
      }
      expect(modelToProjectData(session.read().model)).toEqual(project)
    } finally { await host.tools.stop('writer') }
  } finally {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
})
