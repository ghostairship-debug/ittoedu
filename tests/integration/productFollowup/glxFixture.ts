import type { DocumentSnapshot } from '../../../src/shared/workbench/document'
import { createGlxProjectSession } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { ProjectData } from '../../../src/core/v2/guolingProject'

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeTestDocuments } from '../../helpers/closeTestDocuments'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { modelToProjectData } from '../../../src/core/v2/glxDocumentModel'

/** Public gateway with real history, storage and a separate owner for cold reads. */
export async function withProject(files: Record<string, string | Uint8Array>, check: (fixture: {
  host: DocumentHostService
  initial: DocumentSnapshot
  current(): Promise<DocumentSnapshot>
  inspect(): Promise<ProjectData>
  run(name: string, input: unknown): Promise<import('../../../src/shared/workbench/tools').ToolResult>
  history(type: 'undo' | 'redo'): Promise<void>
  reopen(): Promise<ProjectData>
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'glx-followup-'))
  const host = new DocumentHostService(join(directory, 'recovery')), cold = new DocumentHostService(join(directory, 'cold'))
  try {
    const initial = await host.createGlx(createGlxModel({ title: '课堂', entry: 'index.html',
      files: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, typeof value === 'string' ? Buffer.from(value) : value])) }))
    const { documentId, epoch } = initial
    await host.tools.beginRun({ runId: 'edit', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: directory } })
    let serial = 0
    const current = () => host.internalAPI.read(documentId)
    await check({
      host, initial, current, inspect: async () => modelToProjectData((await current()).model),
      run: (name, input) => host.tools.executeOrdinary('edit', 'call-' + ++serial, { name, input }),
      history: async type => {
        const result = await host.internalAPI.dispatch({ documentId, epoch, baseRevision: (await current()).revision, operationId: 'history-' + ++serial, actor: 'human', mutation: { type } })
        if (result.status !== 'applied') throw new Error(JSON.stringify(result))
      },
      reopen: async () => {
        const filename = join(directory, '课堂.glx')
        await host.saveToPath(documentId, filename)
        return modelToProjectData((await cold.open(filename)).model)
      },
    })
  } finally {
    await host.tools.stop('edit')
    await closeTestDocuments(cold)
    await closeTestDocuments(host)
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
}

export function htmlBlock(path: string) {
  return { id: 'exercise', pageId: 'start', path, shared: true, frame: { x: 20, y: 30, w: 270, h: 125, z: 1 } }
}

/** Exercise the same revision checks and history path as a teacher changing the open project. */
export async function teacherEdit(host: DocumentHostService, prior: DocumentSnapshot, edit: (project: ProjectData) => void) {
  const session = createGlxProjectSession(host.registry.get(prior.documentId), { actor: 'human' })
  const project = session.snapshot()
  edit(project)
  await session.commit(project, prior.revision)
  return host.internalAPI.read(prior.documentId)
}
