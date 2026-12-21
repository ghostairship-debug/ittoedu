import { createHash } from 'node:crypto'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import type { ExecutionRunRecord } from '../../../src/shared/workbench/execution'
import type { ModelToolCall, ToolResult } from '../../../src/shared/workbench/tools'

type Run = Pick<ExecutionRunRecord, 'runId' | 'continuedFrom' | 'hostContinuationImages'> & {
  input: Pick<ExecutionRunRecord['input'], 'conversationId'>
  tools: readonly { call: ModelToolCall; result?: ToolResult }[]
}
type Image = {
  job: string; documentId: string; status: string; stopped?: boolean
  resources: { resource: string; resourceId: string }[]
  provenance?: { actualImageModels?: string[] }
  application?: { status: string; receipt?: { documentId: string; operationId: string; status: string; revision: number } }
}
type Reopened = { documentId: string; pageId: string; project: Pick<ProjectData, 'canvas' | 'files'> }

/** A restored preview proves the old bytes are available, never that a page changed.
 * Only the same job's application receipt and the reopened target page together prove insertion. */
export function summarizeRelMixedRun(runs: readonly Run[], reopened?: Reopened) {
  if (!runs.length || runs[0]!.continuedFrom || new Set(runs.map(run => run.runId)).size !== runs.length)
    throw new Error('REL evidence requires separate durable runs from the root')
  for (const [index, run] of runs.entries()) {
    if (!run.runId || !run.input.conversationId || run.input.conversationId !== runs[0]!.input.conversationId
      || index > 0 && run.continuedFrom !== runs[index - 1]!.runId)
      throw new Error('REL evidence continuation lineage is unverified')
  }
  const images = runs.flatMap((run, index) => run.tools.flatMap(tool => {
    if ((tool.call.name !== 'image.generate' && tool.call.name !== 'image.edit') || tool.result?.kind !== 'read') return []
    const image = tool.result.data as Image
    if (image?.status !== 'ready' || image.stopped || !image.job || !image.documentId || !image.resources?.[0]?.resourceId) return []
    return [{ run, index, image }]
  }))
  const previews = runs.flatMap((run, index) => (run.hostContinuationImages ?? []).flatMap(link => {
    if (link.destinationDocumentId !== link.documentId || !link.documentId || !link.resource) return []
    const source = images.find(entry => entry.index < index && entry.run.runId === link.sourceRunId
      && entry.image.job === link.sourceJobId && entry.image.documentId === link.sourceDocumentId
      && entry.image.resources.some(item => item.resourceId === link.resourceId && item.resource !== link.resource))
    if (!source) return []
    const seen = run.tools.some(({ call, result }) => {
      if (call.name !== 'image.preview' || result?.kind !== 'read') return false
      const input = call.input as { images: string[] }
      const data = result.data as { status: string; previews?: { image: string; resourceId: string }[] }
      return input.images.includes(link.resource) && data.status === 'prepared'
        && data.previews?.some(preview => preview.image === link.resource && preview.resourceId === link.resource)
    })
    return seen ? [{ sourceRunId: link.sourceRunId, job: link.sourceJobId, resourceId: link.resourceId, documentId: link.documentId }] : []
  }))
  const applied = images.flatMap(({ image }) => {
    const receipt = image.application?.receipt
    if (!reopened || image.documentId !== reopened.documentId || image.application?.status !== 'applied'
      || receipt?.status !== 'applied' || receipt.documentId !== image.documentId
      || image.job !== 'image-' + receipt.operationId.replace(/:image-application$/, '')
      || !receipt.operationId.endsWith(':image-application')) return []
    const resourceId = image.resources[0]!.resourceId
    return reopened.project.canvas.blocks.flatMap(block => {
      if (block.pageId !== reopened.pageId) return []
      const bytes = reopened.project.files[block.path]
      if (!(bytes instanceof Uint8Array) || !bytes.length
        || 'image_' + createHash('sha256').update(bytes).digest('hex') !== resourceId) return []
      return [{ job: image.job, resourceId, pageId: block.pageId, path: block.path, revision: receipt.revision }]
    })
  })
  return { images: images.map(({ image }) => ({ job: image.job, actualImageModels: image.provenance?.actualImageModels ?? null })),
    previews, applied }
}
