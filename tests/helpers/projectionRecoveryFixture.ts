import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DocumentProjection } from '../../src/renderer/documents/DocumentProjection'
import { documentHostAPI } from './documentHostAPI'

export function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

export async function projectionRecoveryFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'projection-recovery-'))
  const projections: DocumentProjection[] = []
  onTestFinished(async () => {
    for (const projection of projections) projection.dispose()
    if (!path.resolve(root).startsWith(path.join(path.resolve(os.tmpdir()), 'projection-recovery-'))) throw new Error('Unexpected fixture root')
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const filename = path.join(root, 'notes.md')
  await fs.writeFile(filename, '旧标题\n正文')
  const journal = path.join(root, 'journal')
  const host = new DocumentHostService(journal), api = documentHostAPI(host)
  const snapshot = await api.open(filename)
  async function attach(id = snapshot.documentId) {
    const projection = await DocumentProjection.attach(api, id)
    projections.push(projection)
    return projection
  }
  return { root, filename, journal, host, api, snapshot, attach, projection: await attach() }
}
