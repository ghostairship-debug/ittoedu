// @vitest-environment node
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'
import { promises as fs } from 'node:fs'
import { teacherEdit } from '../glxFixture'
import { modelToProjectData } from '../../../../src/core/v2/glxDocumentModel'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import type { DocumentSnapshot } from '../../../../src/shared/workbench/document'

it('GLX source history isolates the original from caller mutations and preserves asset replace undo redo through restart save reopen', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T10-resource-'))
  const fresh = new DocumentHostService(path.join(directory, 'fresh'))
  const recovery = path.join(directory, 'recovery'), host = new DocumentHostService(recovery)
  let restarted: DocumentHostService | undefined
  try {
    const input = new Uint8Array(128 * 1024).fill(7)
    let current = await host.createGlx(createGlxModel({ title: 'Resource ownership',
      files: { 'index.html': Buffer.from('Original'), 'original.bin': input } }))
    const originalRevision = current.revision
    input.fill(99)
    const formalBytes = new Uint8Array(128 * 1024).fill(7)
    expect((await host.internalAPI.read(current.documentId)).model.resources.assets['original.bin']).toEqual(formalBytes)
    for (let n = 0; n < 3; n++) current = await teacherEdit(host, current, project => { project.files['index.html'] = `Edit ${n}` })
    expect(current.undoDepth).toBe(3)
    current.model.resources.assets['original.bin'].fill(23)
    expect((await host.internalAPI.read(current.documentId)).model.resources.assets['original.bin']).toEqual(formalBytes)
    const replaced = await teacherEdit(host, current, project => { project.files['original.bin'] = new Uint8Array([5, 4, 3]) })
    const history = async (owner: DocumentHostService, snapshot: DocumentSnapshot, kind: 'undo' | 'redo') => {
      expect(await owner.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        operationId: `${kind}-${snapshot.revision}`, actor: 'human', mutation: { type: kind } })).toMatchObject({ status: 'applied' })
      return owner.internalAPI.read(snapshot.documentId)
    }
    current = await history(host, replaced, 'undo')
    expect(current.model.resources.assets['original.bin']).toEqual(formalBytes)
    restarted = new DocumentHostService(recovery)
    current = await restarted.internalAPI.restore(current.documentId)
    current = await history(restarted, current, 'redo')
    expect(current.model.resources.assets['original.bin']).toEqual(new Uint8Array([5, 4, 3]))
    const filename = path.join(directory, 'lesson.glx'); await restarted.saveToPath(current.documentId, filename)
    const cold = await fresh.open(filename)
    expect(cold.model.resources.assets['original.bin']).toEqual(new Uint8Array([5, 4, 3]))
    expect(modelToProjectData(cold.model).files['index.html']).toBe('Edit 2')
    expect(current.revision).toBeGreaterThan(originalRevision)
  } finally {
    await closeTestDocuments(fresh)
    // The restarted session now owns the recovered revision of the same journal.
    await closeTestDocuments(restarted ?? host)
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
