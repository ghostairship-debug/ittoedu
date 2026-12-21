// @vitest-environment node
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import sharp from 'sharp'
import { summarizeRelMixedRun } from '../e2e/helpers/g20RelMixedEvidence'
import { expect, it } from 'vitest'
import type { ProjectEditReceipt } from '../../src/core/v2/projectEdit'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { block, page, programSession } from '../helpers/glxProgramSession'

const files = { 'start.html': '<h1>Opening</h1>', 'slide.html': '<p>Images</p>', 'ticket.html': '<b>Ticket</b>' }
const slide = page('illustration', 'slide.html')

it('uses acknowledged GLX page and state IDs for atomic layout and a delegated image application', async () => {
  const h = await glxOfficeSession(files)
  const gateway = h.host.tools
  const png = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#347d68' } }).png().toBuffer()
  const selection: ImageModelSelection = { imageModel: 'fixture-image', connection: {
    id: 'image-fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture-only' }, billing: { kind: 'subscription' },
    capabilities: { tools: 'unknown', stream: 'unknown', vision: 'unknown', reasoning: 'unknown' } } }
  let calls = 0
  const images = new ImageGenerationService({ directory: path.join(h.root, 'images'), provider: {
    async generate(request, references) {
      calls++
      return { status: 'completed', images: [{ bytes: png, mimeType: 'image/png', filename: 'ticket.png' }],
        provenance: imageProvenance(request, references) }
    },
  } })
  gateway.configureHostServices({ images: { selection: () => selection, run: images.run.bind(images),
    read: images.read.bind(images), stop: images.stop.bind(images), readResource: images.readResource.bind(images) } })
  const author = await h.gateway()
  const added = await author.tool('project.edit', { operationId: 'add-page', expectedRevision: h.initial.revision, operations: [
    { op: 'page.add', page: slide },
    { op: 'state.add', state: { id: 'intro', pageId: slide.id, name: '开场', initial: true, visibleBlockIds: [] } },
    { op: 'state.add', state: { id: 'end', pageId: slide.id, name: '结尾', visibleBlockIds: [] } },
  ] })
  if (added.kind !== 'read') throw new Error(JSON.stringify(added))
  const receipt = added.data as ProjectEditReceipt
  expect(receipt).toMatchObject({ operationId: 'add-page', revision: h.initial.revision + 1 })
  const layout = { expectedRevision: receipt.revision, operations: [
    { op: 'block.place', block: block('ticket', 'ticket.html', slide.id) },
    { op: 'block.move', blockId: 'ticket', x: 60, y: 32 },
    { op: 'state.update', stateId: 'end', patch: { visibleBlockIds: ['ticket'] } },
  ] }
  expect(await author.tool('project.edit', { ...layout, operationId: 'invalid', operations: [
    ...layout.operations, { op: 'block.move', blockId: 'missing', x: 30, y: 30 },
  ] })).toMatchObject({ kind: 'error' })
  expect(h.owner.read().revision).toBe(receipt.revision)
  expect(await author.tool('project.edit', { ...layout, operationId: 'layout' }))
    .toMatchObject({ kind: 'read', data: { revision: receipt.revision + 1 } })
  const grant = await gateway.prepareNativeDocument(author.runId, { path: slide.path })
  expect(grant.target).toEqual({ kind: 'course-surface', surfaceId: slide.id })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', delegatedBy: { runId: author.runId, jobId: 'produce' }, delegatedDocument: grant,
    documents: [{ documentId: grant.documentId, writable: [grant.target], selection: [grant.target] }] })
  const tools: Parameters<typeof summarizeRelMixedRun>[0][number]['tools'][number][] = []
  try {
    const target = await gateway.issueTarget(runId, grant.documentId, grant.target)
    const call = { name: 'image.generate', input: { prompt: 'Illustration', application: { target, mode: 'insert' } } }
    const result = await gateway.execute(runId, 'illustrate', call)
    tools.push({ call, result })
    expect(result).toMatchObject({ kind: 'read', data: { status: 'ready', application: {
      status: 'applied', receipt: { revision: receipt.revision + 2 } } } })
    expect(await gateway.execute(runId, 'illustrate', call)).toEqual(result)
    expect(calls).toBe(1)
  } finally { await gateway.stop(runId) }

  const reopened = await h.save()
  expect(reopened.canvas.blocks).toHaveLength(2)
  const [ticket, illustration] = reopened.canvas.blocks
  expect(ticket).toMatchObject({ id: 'ticket', pageId: slide.id, frame: { x: 60, y: 32 } })
  expect(illustration!.pageId).toBe(slide.id)
  const evidence = summarizeRelMixedRun([{ runId, input: { conversationId: 'illustration' }, tools }],
    { documentId: h.documentId, pageId: slide.id, project: reopened })
  expect(evidence.applied, JSON.stringify(tools)).toMatchObject([{ path: illustration!.path, revision: receipt.revision + 2 }])
  expect(reopened.canvas.states).toMatchObject([
    { id: 'intro', visibleBlockIds: [illustration!.id] }, { id: 'end', visibleBlockIds: ['ticket'] },
  ])
  expect(await sharp(reopened.files[illustration!.path] as Uint8Array).metadata()).toMatchObject({ width: 32, height: 24 })
})

it('keeps the original page receipt and refuses to overwrite a human rename after append', async () => {
  const h = await programSession(files)
  const added = await h.project([{ op: 'page.add', page: slide }])
  if (added.kind !== 'read') throw new Error(JSON.stringify(added))
  const receipt = added.data as ProjectEditReceipt
  const project = h.snapshot()
  project.deck.pages.find(item => item.id === slide.id)!.title = 'Human rename'
  await h.session.commit(project, receipt.revision)
  const stale = await h.tool('project.edit', { operationId: 'stale', expectedRevision: receipt.revision, operations: [
    { op: 'page.update', pageId: slide.id, patch: { title: 'Overwritten' } },
  ] })
  expect(stale).toMatchObject({ kind: 'error', message: expect.stringContaining('project-edit-conflict') })
  expect(receipt.revision).toBe(h.initial.revision + 1)
  expect((await h.save()).deck.pages.find(item => item.id === slide.id)?.title).toBe('Human rename')
})
