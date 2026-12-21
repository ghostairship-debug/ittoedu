// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../../../src/main/workbench/conversations/ConversationStore'
import { ExecutionRunStore } from '../../../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../../../src/main/workbench/execution/ExecutionEventStore'
import { ImageGenerationService } from '../../../../src/main/workbench/images/ImageGenerationService'
import { ImageResultsDesktopService } from '../../../../src/main/workbench/images/ImageResultsDesktopService'
import { imageProvenance } from '../../../../src/main/workbench/images/imageRoute'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../../../src/core/v2/glxDocumentModel'
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'
import type { ImageModelSelection } from '../../../../src/shared/workbench/images'
import { teacherEdit } from '../glxFixture'

it('continues a classroom chart revision by inserting the already generated image once after a rejected placement', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T09-continue-'))
  const documents = new DocumentHostService(path.join(directory, 'documents'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  let service: ImageResultsDesktopService | undefined
  try {
    const ready = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#0000ff' } }).png().toBuffer()
    const original = '<table><tr><td>2</td><td>5</td></tr></table>'
    const initial = await documents.createGlx(createGlxModel({ title: '课堂', files: { 'index.html': Buffer.from(original) } }))
    const { documentId, epoch } = initial
    await documents.tools.beginRun({ runId: 'revision', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const chart = '<meter max="5" value="2">2</meter><meter max="5" value="5">5</meter><p>第二组高 3</p>'
    const revised = await documents.tools.executeOrdinary('revision', 'chart', { name: 'file.patch', input: {
      source: 'project', path: 'index.html', oldText: original, newText: original + chart } })
    expect(revised).toMatchObject({ kind: 'read', data: { status: 'applied' } })
    await documents.tools.stop('revision')
    const conversations = new ConversationStore({ directory: path.join(directory, 'conversations') })
    await conversations.registerWorkspace({ workspaceId: 'space', rootPath: directory, managed: false, authorization: 'user-selected' })
    const conversation = await conversations.createConversation({ workspaceId: 'space', conversationId: 'conversation' })
    await conversations.updateConversation({ workspaceId: 'space', conversationId: 'conversation', expectedRevision: conversation.revision,
      patch: { runIndex: { builtinRunIds: [], externalRunIds: ['local-run'], externalPortIds: [] } } })
    const runs = new ExecutionRunStore(path.join(directory, 'runs')), events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
    const selection: ImageModelSelection = { imageModel: 'local-fixture', connection: { id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
      baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } }
    let providerCalls = 0
    // A controlled provider returns a local PNG. No external image requests are made.
    const images = new ImageGenerationService({ directory: path.join(directory, 'images'), provider: { generate: async (request, references) => {
      providerCalls++
      return { status: 'completed', images: [{ bytes: ready, mimeType: 'image/png', filename: 'ready.png' }], provenance: imageProvenance(request, references) }
    } } })
    const job = await images.run({ jobId: 'ready-job', runId: 'local-run', documentId: initial.documentId, operation: 'generate', prompt: 'local fixture', selection })
    expect(job.status).toBe('ready')
    const results = service = new ImageResultsDesktopService({ directory: path.join(directory, 'actions'), images, documents,
      execution: { conversations, runs, events, appendExternalEvent: async event => { await events.append(event) } }, selection: () => selection })
    const owner = { workspaceId: 'space', conversationId: 'conversation', runId: 'local-run', jobId: job.jobId }
    const draft = await documents.internalAPI.read(documentId)
    const human = await teacherEdit(documents, draft, project => { project.deck.pages[0].title = '教师手改' })
    const apply = (revision: number) => results.operate({ type: 'apply', ...owner, resourceId: job.resources[0]!.resourceId, actionId: randomUUID(),
      target: { documentId, epoch, revision, label: '首页', address: { kind: 'glx-page', pageId: 'start' } } })
    await expect(apply(draft.revision)).rejects.toThrow()
    expect(await documents.internalAPI.read(documentId)).toEqual(human)
    expect(await apply(human.revision)).toMatchObject({ status: 'applied' })
    const filename = path.join(directory, 'saved.glx')
    await documents.saveToPath(documentId, filename)
    const saved = modelToProjectData((await cold.open(filename)).model)
    expect(saved.files['index.html']).toBe(original + chart)
    expect(saved.deck.pages[0].title).toBe('教师手改')
    expect(saved.canvas.blocks).toHaveLength(1)
    expect(Buffer.from(saved.files[saved.canvas.blocks[0].path])).toEqual(ready)
    expect(providerCalls).toBe(1)
  } finally {
    await service?.flush(); service?.dispose()
    await closeTestDocuments(cold); await closeTestDocuments(documents)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
})
