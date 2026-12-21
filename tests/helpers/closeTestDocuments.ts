import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

// Closing through Main also drains the deferred journal binding index.
// Use only for disposable fixtures, after their recovery checks have run.
export async function closeTestDocuments(host: DocumentHostService) {
  for (const { documentId } of host.registry.listIdentities())
    await host.operate({ type: 'close', documentId, discardDirty: true })
}
