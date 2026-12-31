import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

// Registry-only fixtures own their own sessions and gateway. File integration
// tests construct DocumentHostService directly, including the delivery owner.
export function registryDocuments(registry: DocumentRegistry) {
  const subscribe = () => () => {}
  return { registry, internalAPI: { read: (id: string) => registry.get(id).drain() },
    fileCoordinator: { subscribeRelocations: subscribe }, subscribeEvents: subscribe, subscribeSaves: subscribe,
  } as unknown as DocumentHostService
}
