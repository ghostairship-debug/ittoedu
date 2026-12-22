import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

// Closing through Main also drains the deferred journal binding index.
// Use only for disposable fixtures, after their recovery checks have run.
export async function closeTestDocuments(host: DocumentHostService) {
  for (const { documentId } of host.registry.listIdentities())
    await host.operate({ type: 'close', documentId, discardDirty: true })
}

/** Keep cold-open hosts alive until assertions finish, then drain before removing the fixture. */
export function testDocumentHosts() {
  const hosts: DocumentHostService[] = []
  return {
    track<T extends DocumentHostService | { host: DocumentHostService }>(fixture: T): T {
      hosts.push('host' in fixture ? fixture.host : fixture)
      return fixture
    },
    async close() {
      for (const host of hosts.splice(0).reverse()) await closeTestDocuments(host)
    },
  }
}
