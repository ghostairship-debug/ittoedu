// @vitest-environment node
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { summarizeRelMixedRun } from '../e2e/helpers/g20RelMixedEvidence'

const bytes = new Uint8Array([137, 80, 78, 71])
const resourceId = 'image_' + createHash('sha256').update(bytes).digest('hex')
const input = { conversationId: 'lesson' }
const receipt = { status: 'applied', operationId: 'tool-a:image-application', documentId: 'document-a', revision: 2 }
const generated = { job: 'image-tool-a', documentId: 'document-a', status: 'ready',
  resources: [{ resourceId, resource: 'old-handle' }], provenance: { actualImageModels: ['fixture-1', 'fixture-2'] },
  application: { status: 'applied', receipt } }
const parent = (data: unknown = generated) => ({ runId: 'run-a', input, tools: [
  { call: { name: 'image.generate', input: {} }, result: { kind: 'read' as const, data } },
] })
const link = { resource: 'new-handle', sourceRunId: 'run-a', sourceDocumentId: 'document-a', sourceJobId: 'image-tool-a',
  resourceId, documentId: 'document-b', destinationDocumentId: 'document-b' }
const child = (overrides = {}) => ({ runId: 'run-b', continuedFrom: 'run-a', input, hostContinuationImages: [{ ...link, ...overrides }],
  tools: [{ call: { name: 'image.preview', input: { images: ['new-handle'] } }, result: { kind: 'read' as const, data: {
    status: 'prepared', previews: [{ image: 'new-handle', resourceId: 'new-handle' }],
  } } }] })
const page = { documentId: 'document-a', pageId: 'slide', project: { files: { 'photo.png': bytes },
  canvas: { states: [], cameras: [], blocks: [{ id: 'image', pageId: 'slide', path: 'photo.png', shared: true,
    frame: { x: 1, y: 2, z: 1, w: 10, h: 10 } }] } } }

describe('REL mixed-task receipt correlation', () => {
  it('preserves actual image models and correlates only the same applied job with reopened page bytes', () => {
    const result = summarizeRelMixedRun([parent()], page)
    expect(result.images[0]!.actualImageModels).toEqual(['fixture-1', 'fixture-2'])
    expect(result.applied).toMatchObject([{ job: generated.job, path: 'photo.png', resourceId }])
    for (const invalid of [
      { ...generated, job: 'other' }, { ...generated, stopped: true }, { ...generated, status: 'unknown' },
      { ...generated, application: { status: 'not_applied', receipt } },
      { ...generated, application: { status: 'applied', receipt: { ...receipt, documentId: 'other' } } },
    ]) expect(summarizeRelMixedRun([parent(invalid)], page).applied).toEqual([])
    for (const other of [{ ...page, documentId: 'unrelated' }, { ...page, pageId: 'unrelated' },
      { ...page, project: { ...page.project, files: { 'photo.png': new Uint8Array([1, 2]) } } },
      { ...page, project: { ...page.project, files: { 'unreferenced.png': bytes } } }]) {
      expect(summarizeRelMixedRun([parent()], other).applied).toEqual([])
    }
  })
  it('does not mistake a verified re-signed preview for application into the reopened document', () => {
    const result = summarizeRelMixedRun([parent(), child()], { ...page, documentId: link.documentId })
    expect(result.previews).toMatchObject([{ sourceRunId: 'run-a', job: generated.job, resourceId, documentId: 'document-b' }])
    expect(result.applied).toEqual([])
  })
  it.each([
    { resource: 'old-handle' }, { sourceRunId: 'other' }, { sourceJobId: 'other' }, { sourceDocumentId: 'other' },
    { resourceId: 'other' }, { documentId: 'other' }, { destinationDocumentId: 'other' },
  ])('refuses a mismatched continuation link %j', override => {
    expect(summarizeRelMixedRun([parent(), child(override)]).previews).toEqual([])
  })
  it('requires chronological, distinct, same-conversation runs', () => {
    expect(() => summarizeRelMixedRun([child()])).toThrow()
    expect(() => summarizeRelMixedRun([parent(), { ...child(), continuedFrom: 'other' }])).toThrow()
    expect(() => summarizeRelMixedRun([parent(), { ...child(), runId: 'run-a' }])).toThrow()
    expect(() => summarizeRelMixedRun([parent(), { ...child(), input: { conversationId: 'other' } }])).toThrow()
  })
})
