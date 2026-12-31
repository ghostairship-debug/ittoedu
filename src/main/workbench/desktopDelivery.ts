import path from 'node:path'
import type { DocumentHostService } from './DocumentHostService'
import type { AgentFileContext } from '../../core/tools/AgentFileTools'
import { ExecutionRunStore } from './execution/ExecutionRunStore'
import { DocumentDeliveryService } from './delivery/DocumentDeliveryService'
import { buildHtmlDocumentDelivery } from './delivery/htmlDocumentDelivery'
import { DocumentDeliveryOperationStore } from './delivery/DocumentDeliveryOperationStore'
import { resolveExportDestination, resolveSaveDestination, videoDeliveryBuilder, workbenchExportWriter } from './workbenchDeliveryAdapters'

export function desktopDelivery(host: DocumentHostService, directory: string,
  signalForRun: (runId: string) => AbortSignal | undefined,
  fileContext: (runId: string) => AgentFileContext | undefined) {
  return new DocumentDeliveryService({
    documents: { read: documentId => host.registry.get(documentId).drain(),
      glxSession: documentId => host.registry.get(documentId),
      renderGlxOffice: (path, bytes, view) => host.renderGlxOffice(path, bytes, view),
      readRevision: (documentId, revision) => host.registry.get(documentId).readRevision(revision),
      saveWithFact: (documentId, filename, identity) => host.saveWithFact(documentId, filename, identity),
      lookupSave: (documentId, identity) => host.lookupSave(documentId, identity),
      withFileLease: (documentId, work) => host.registry.get(documentId).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(path.join(directory, 'document-delivery-operations')),
    workspaceRoot: runId => host.tools.runFileAccess(runId)?.workspaceRoot,
    taskRunIds: runId => new ExecutionRunStore(path.join(directory, 'runs')).taskLineage(runId),
    authorize: async ({ runId }) => {
      if (host.tools.runFileAccess(runId)?.permission === 'read-only') throw new Error('只读任务不能保存或导出文件')
    },
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested, id => host.tools.runFileAccess(id)),
    resolveExportDestination: ({ runId, snapshot, requested, format, suggestedName }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, id => host.tools.runFileAccess(id)),
    buildVideo: videoDeliveryBuilder(host),
    buildHtml: (runId, snapshot, options) => buildHtmlDocumentDelivery(host, snapshot,
        fileContext(runId), options),
    writer: workbenchExportWriter,
    withFileOperation: work => host.fileCoordinator.withFileOperation(work),
    assertExportTarget: async filename => {
      await host.assertFileAvailable(filename)
      const key = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
      for (const snapshot of host.registry.listIdentities()) if (snapshot.binding.kind === 'file' && key(snapshot.binding.path) === key(filename)
        && (await host.registry.get(snapshot.documentId).drain()).dirty) throw new Error('导出目标存在尚未保存的修改；请选择新文件名')
    },
    signalForRun,
  })
}
