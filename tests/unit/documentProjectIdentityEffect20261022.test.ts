// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'

it('retains a reconciled replacement project identity through Undo, Redo and cold recovery', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'project-identity-effect-'))
  const journal = path.join(directory, 'journal'), filename = path.join(directory, 'work.glx')
  let host = new DocumentHostService(journal)
  try {
    const original = createGlxModel({ title: 'Original' }), replacement = createGlxModel({ title: 'Replacement' })
    const identity = (model: Parameters<typeof modelToProjectData>[0]) => modelToProjectData(model).manifest.projectId
    expect(identity(original)).not.toBe(identity(replacement))
    await fs.writeFile(filename, await createGlxBytes(original))
    const { documentId, epoch, revision } = await host.open(filename)
    const session = host.registry.get(documentId)
    // A replacement published under an unrelated key cannot be adopted by this unlocked session.
    const sameSlot = await host.glx(documentId).serialize(replacement)
    await fs.writeFile(filename, await createGlxBytes(replacement))
    await expect(host.observeFile(documentId)).rejects.toThrow(/密钥槽/)
    expect(identity(session.read().model)).toBe(identity(original))
    await fs.writeFile(filename, sameSlot)
    const observed = await host.observeFile(documentId)
    const adopted = await host.reconcileFile({ documentId, epoch, baseRevision: revision,
      bindingVersion: observed.bindingVersion, version: observed.version, choice: 'disk' })
    expect(identity(adopted.model)).toBe(identity(replacement))
    const history = (type: 'undo' | 'redo') => session.execute({ documentId, epoch, baseRevision: session.readIdentity().revision,
      operationId: type, actor: 'human', mutation: { type } })
    expect((await history('undo')).status).toBe('applied')
    expect(identity(session.read().model)).toBe(identity(original))
    expect((await history('redo')).status).toBe('applied')
    expect(identity(session.read().model)).toBe(identity(replacement))
    await host.glx(documentId).close(false)
    host = new DocumentHostService(journal)
    const cold = await host.restoreGlx(documentId)
    expect(identity(cold.model)).toBe(identity(replacement))
    expect(cold.revision).toBe(3)
  } finally {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 4 })
  }
})
