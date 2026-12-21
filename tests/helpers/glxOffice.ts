import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'

export async function editGlxWorkbook(host: DocumentHostService, documentId: string, path: string, edits: object[]) {
  const owner = host.registry.get(documentId)
  const session = createGlxProjectSession(owner, { actor: 'human' })
  await executeGlxOffice(session, 'office.edit', { path, content: { format: 'xlsx', edits } },
    { expectedRevision: session.revision })
  return owner.read().model
}
