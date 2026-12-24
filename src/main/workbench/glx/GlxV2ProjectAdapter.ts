import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { documentDigest, documentOperationDigest } from '../../../core/documents/documentDigest'
import type { DocumentSession } from '../../../core/documents/DocumentSession'
import { isGlxV2Model } from '../../../core/drivers/GlxV2Driver'
import { parseProject, type ProjectData, type ProjectSessionPort } from '../../../core/v2/guolingProject'
import { bindSchedule, type ScheduleBinding } from '../../../core/v2/guolingLinkage'
import type { ScheduleKey } from '../../../core/v2/tableDrivenUpdate'
import { projectEmbeddedWorkbookOffThread } from '../office/officeContentWorker'
import { prepareProjectEdit, projectEditInputSchema, type ProjectEditInput, type ProjectEditReceipt } from '../../../core/v2/projectEdit'
import type { DocumentModel, DocumentOperation, DocumentOperationResult } from '../../../shared/workbench/document'

import { modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'
export { isBinaryAsset, modelToProjectData, projectDataToGlxModel } from '../../../core/v2/glxDocumentModel'

export interface SessionAccess {
  actor?: DocumentOperation['actor']
  runId?: string
  runLeaseId?: string
  operationId?: string
  historyGroup?: string
  assertActive?(): void
  requestDigest?: string
  expectedRevision?: number
  allowPageMerge?: boolean
  workflowFiles?: ProjectData['files']
}

function accepted(result: DocumentOperationResult) {
  if ('code' in result) throw Object.assign(new Error(result.message), { code: result.code, status: result.status })
  return result
}

/** Office and ACP use this view of the live document, including unsaved changes. */
export function createGlxProjectSession(session: DocumentSession, access: SessionAccess = {}): ProjectSessionPort {
  const { documentId, epoch } = session.readIdentity()
  const check = () => {
    access.assertActive?.()
    if (session.readIdentity().epoch !== epoch || !session.glx) throw new Error('工程会话已改变')
  }
  return {
    get revision() { check(); return session.readIdentity().revision },
    snapshot() { check(); return modelToProjectData(session.read().model) },
    async commit(data, expectedRevision, projectSource) {
      check()
      const proposed = structuredClone(parseProject(data))
      // Old caller-owned IDs may be retried against a persisted receipt.
      // New local commits use the Session's compact representation for files.
      const digest = access.operationId === undefined ? documentOperationDigest : documentDigest
      const result = await session.executeGlx({ documentId, epoch,
        actor: access.actor ?? 'agent', runId: access.runId, runLeaseId: access.runLeaseId, historyGroup: access.historyGroup,
        operationId: access.operationId ?? randomUUID(), requestDigest: access.requestDigest ?? digest({ expectedRevision, next: proposed }),
      }, current => {
        check()
        const stale = () => Object.assign(new Error('工程已改变，未覆盖当前稿'), { code: 'stale-revision' })
        if (!isGlxV2Model(current.model) || access.expectedRevision !== undefined && current.revision !== access.expectedRevision)
          throw stale()
        const live = modelToProjectData(current.model)
        if (proposed.manifest.projectId !== live.manifest.projectId) throw stale()
        let next = proposed
        if (current.revision !== expectedRevision) {
          // Only a single unchanged page may cross another page's queued commit.
          // Never carry a stale manifest, other files or layout into the new revision.
          if (!access.allowPageMerge || !projectSource || access.expectedRevision !== undefined) throw stale()
          const { path } = projectSource
          const earlier = session.readRevision(expectedRevision)
          if (!earlier) throw stale()
          const base = modelToProjectData(earlier.model)
          const pages = base.deck.pages.filter(page => page.path === path)
          if (pages.length !== 1 || !isDeepStrictEqual(pages, live.deck.pages.filter(page => page.path === path))
            || typeof base.files[path] !== 'string' || base.files[path] !== live.files[path]
            || typeof proposed.files[path] !== 'string') throw stale()
          next = { ...live, files: { ...live.files, [path]: proposed.files[path] } }
        }
        const updated = isDeepStrictEqual(live, next)
          ? current.model : projectDataToGlxModel(next, current.model)
        return { source: updated.source, resources: updated.resources, projectSource }
      })
      return accepted(result).revision
    },
  }
}

/** Install the approved original and its keyed links in the live project history. Saving is separate. */
export async function bindScheduleToProject(owner: DocumentSession, input: {
  expectedRevision: number; path: string; bytes: Uint8Array; source: ScheduleKey; targets: ScheduleBinding[]
}, access: SessionAccess = {}) {
  const { expectedRevision, path, bytes, source, targets } = input
  const session = createGlxProjectSession(owner, access)
  if (session.revision !== expectedRevision) throw new Error('工程版本已变化。')
  const project = session.snapshot()
  const book = await projectEmbeddedWorkbookOffThread({ id: path, bytes })
  const notices = bindSchedule(project, path, book, source, targets)
  const revision = await session.commit(project, expectedRevision)
  return { revision, notices }
}

export async function applyProjectEditToSession(
  session: DocumentSession,
  request: ProjectEditInput,
  access: SessionAccess = {},
): Promise<ProjectEditReceipt & { status: 'applied' | 'unchanged'; documentId: string; epoch: string; persistence: 'recoverable'; pageCount?: number }> {
  const { documentId, epoch } = session.readIdentity()
  const input = projectEditInputSchema.parse(request)
  access.assertActive?.()
  const result = accepted(await session.executeGlx({
    documentId, epoch, actor: access.actor ?? 'agent', runId: access.runId, runLeaseId: access.runLeaseId,
    operationId: access.operationId ?? input.operationId, requestDigest: access.requestDigest ?? documentDigest(input),
  }, snapshot => {
    access.assertActive?.()
    if (access.expectedRevision !== undefined && snapshot.revision !== access.expectedRevision)
      throw Object.assign(new Error('核对后工程版本已变化，本次修改未提交。'), { code: 'stale-revision' })
    const current = modelToProjectData(snapshot.model)
    const base = access.workflowFiles ? { ...current, files: { ...current.files, ...access.workflowFiles } } : current
    const { next, receipt } = prepareProjectEdit(base, snapshot.revision, input, version => {
      const old = session.readRevision(version)
      return old && modelToProjectData(old.model)
    })
    const model = isGlxV2Model(snapshot.model) && isDeepStrictEqual(current, next)
      ? snapshot.model : projectDataToGlxModel(next, snapshot.model)
    return { source: model.source, resources: model.resources,
      layout: { pageCount: next.deck.pages.length, overlaps: receipt.overlaps, outOfBounds: receipt.outOfBounds } }
  }))
  const { status, beforeRevision, revision, persistence } = result
  return { documentId, epoch, status, operationId: input.operationId, beforeRevision, revision, persistence, pageCount: result.projectLayout?.pageCount,
    overlaps: result.projectLayout?.overlaps ?? [], outOfBounds: result.projectLayout?.outOfBounds ?? [] }
}
