import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { readRunMaterial, readMaterialImageSource } from '../../src/main/workbench/execution/MaterialReadTools'
import type { ToolRunGrant } from '../../src/shared/workbench/tools'

/** Main's material ports with the real attachment owner and task-frozen grants. */
export function attachmentHostToolServices(attachments: AttachmentService, host: DocumentHostService): HostToolServices {
  const grants = new Map<string, ToolRunGrant>(), admitted = new Map<string, Set<string>>()
  const controllers = new Map<string, AbortController>()
  const sources = (runId: string) => {
    const ids = admitted.get(runId)
    if (!ids) throw new Error('Material task has stopped')
    return ids
  }
  return {
    beginRun: async grant => {
      grants.set(grant.runId, structuredClone(grant))
      admitted.set(grant.runId, new Set(grant.materialIds))
      controllers.set(grant.runId, new AbortController())
    },
    stopRun: runId => { controllers.get(runId)?.abort(); controllers.delete(runId); grants.delete(runId); admitted.delete(runId) },
    materials: {
      admit: async (runId, ids) => {
        for (const id of ids) { await attachments.readSnapshot(id); sources(runId).add(id) }
      },
      read: async (runId, name, raw) => {
        return readRunMaterial(attachments, sources(runId), runId, name, raw, source => {
          const access = grants.get(runId)?.fileAccess
          if (!access?.workspaceRoot) throw Object.assign(new Error('Task has no workspace file grant'), { code: 'not-authorized' })
          return host.agentFiles.readCurrentMaterial({ runId, workspaceRoot: access.workspaceRoot,
            permission: access.permission, conversationHome: access.conversationHome,
            conversationHomeRoot: access.conversationHomeRoot, boundPaths: Object.values(access.boundPaths ?? {}) }, source)
        }, controllers.get(runId)?.signal)
      },
      readResource: async ({ runId, resourceId }) => readMaterialImageSource(attachments, sources(runId), resourceId, controllers.get(runId)?.signal),
    },
  }
}
