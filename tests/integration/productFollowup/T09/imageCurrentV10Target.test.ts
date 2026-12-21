// @vitest-environment node
import { JSDOM } from 'jsdom'
import { createElement, useState } from 'react'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../../../src/main/workbench/conversations/ConversationStore'
import { ExecutionRunStore } from '../../../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../../../src/main/workbench/execution/ExecutionEventStore'
import { ImageGenerationService } from '../../../../src/main/workbench/images/ImageGenerationService'
import { ImageResultsDesktopService } from '../../../../src/main/workbench/images/ImageResultsDesktopService'
import { imageProvenance } from '../../../../src/main/workbench/images/imageRoute'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../../../src/core/v2/glxDocumentModel'
import { buildToc, type ProjectData } from '../../../../src/core/v2/guolingProject'
import { GlxSurface } from '../../../../src/renderer/glx/GlxSurface'
import { ImageResultCard } from '../../../../src/renderer/workbench/ImageResultCard'
import { workbenchSelection } from '../../../../src/renderer/workbench/SelectionContextController'
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'
import type { DocumentHostAPI } from '../../../../src/shared/workbench/desktop'
import type { DocumentOperationResult } from '../../../../src/shared/workbench/document'
import type { ImageResultsDesktopAPI } from '../../../../src/shared/workbench/imageResultsDesktop'
import type { ImageModelSelection } from '../../../../src/shared/workbench/images'

function Canvas({ project }: { project: ProjectData }) {
  const [selected, onSelect] = useState<string[]>([])
  return createElement(GlxSurface, {
    project, pageId: project.deck.pages[0]!.id, selected, onSelect, preview: false,
    onEdit: async () => { throw new Error('Unexpected geometry change') },
    onError: message => { throw new Error(message) }, onOpen: () => {}, renderFile: name => name,
  })
}

it('keeps the GLX picture chosen in the result card when canvas focus moves and preserves the shared neighbor through undo, redo and reopen', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T09-image-glx-'))
  const documents = new DocumentHostService(path.join(directory, 'documents'))
  const cold = new DocumentHostService(path.join(directory, 'cold'))
  let service: ImageResultsDesktopService | undefined
  const unregister = workbenchSelection.setFallback(documents.internalAPI.read)
  // Keep the real Node typed arrays for the GLX host and use a DOM for the renderer.
  const dom = new JSDOM('<!doctype html><body></body>')
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  const { cleanup, fireEvent, render, within } = await import('@testing-library/react/pure')
  const screen = within(dom.window.document.body)
  try {
    const original = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#ff0000' } }).png().toBuffer()
    const ready = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#0000ff' } }).png().toBuffer()
    const imagePath = 'assets/original.png'
    const model = createGlxModel({ title: 'Current image target', files: { [imagePath]: original, 'second.html': Buffer.from('<h1>Next</h1>') }, entry: 'index.html' })
    const project = modelToProjectData(model), first = project.deck.pages[0]!
    const second = { ...first, id: 'insert-page', title: 'Insert here', path: 'second.html' }
    project.deck.pages.push(second)
    project.deck.toc = buildToc(project.deck.pages)
    const picture = { id: 'picture', pageId: first.id, path: imagePath, shared: true, frame: { x: 70, y: 45, w: 160, h: 110, z: 1 } }
    const neighbor = { ...picture, id: 'neighbor', frame: { ...picture.frame, x: 270, z: 2 } }
    project.canvas.blocks.push(picture, neighbor)
    const initial = await documents.createGlx(projectDataToGlxModel(project, model))
    const { documentId, epoch } = initial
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
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected dialog or image request') }
    const api: DocumentHostAPI = { ...documents.internalAPI, saveWithDialog: unavailable, closeWithDialog: unavailable, discardRecovery: unavailable,
      close: unavailable, subscribe: listener => documents.subscribeEvents(listener) }
    const owner = { workspaceId: 'space', conversationId: 'conversation', runId: 'local-run', jobId: job.jobId }
    const apply = vi.fn<ImageResultsDesktopAPI['apply']>(async input => await results.operate({ type: 'apply', ...input }) as DocumentOperationResult)
    const imageApi: ImageResultsDesktopAPI = { apply, edit: unavailable, stop: unavailable, preview: input => results.preview(input),
      list: input => results.list(input), read: input => results.read(input),
      subscribe(listener) { results.setEventSink(listener); return () => results.setEventSink() } }
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const surface = render(createElement(Canvas, { project }))
    const viewport = screen.getByRole('region', { name: '自由画布' })
    viewport.setPointerCapture = () => {}
    const block = (id: string) => surface.container.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!
    function select(id: string) {
      fireEvent(block(id), new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      fireEvent(block(id), new dom.window.MouseEvent('pointerup', { bubbles: true, button: 0 }))
      expect(block(id).dataset.selected).toBe('true')
    }
    select(picture.id)
    const card = render(createElement(ImageResultCard, { api: imageApi, owner, documents: api }))
    fireEvent.change(await screen.findByLabelText('应用到文档'), { target: { value: documentId } })
    fireEvent.change(screen.getByLabelText('目标页面'), { target: { value: first.id } })
    fireEvent.change(screen.getByLabelText('替换目标'), { target: { value: picture.id } })
    fireEvent.click(screen.getByRole('button', { name: '替换选中图片' }))
    select(neighbor.id)
    await screen.findByText(/已应用 1 次/)
    const replace = apply.mock.calls[0]![0]
    expect(replace.target.address).toEqual({ kind: 'glx-block', pageId: first.id, blockId: picture.id })
    let current = await documents.internalAPI.read(documentId)
    const changed = modelToProjectData(current.model)
    surface.rerender(createElement(Canvas, { project: changed }))
    expect(block(neighbor.id).dataset.selected).toBe('true')
    expect(block(picture.id).dataset.selected).toBe('false')
    const replaced = changed.canvas.blocks.find(b => b.id === picture.id)!
    expect({ ...replaced, path: imagePath }).toEqual(picture)
    expect(changed.canvas.blocks.find(b => b.id === neighbor.id)).toEqual(neighbor)
    expect(Buffer.from(current.model.resources.assets[imagePath]!)).toEqual(original)
    expect(Buffer.from(current.model.resources.assets[replaced.path]!)).toEqual(ready)
    expect(current.undoDepth).toBe(1)
    expect(await results.operate({ type: 'apply', ...replace })).toMatchObject({ status: 'applied', revision: current.revision })
    expect((await documents.internalAPI.read(documentId)).revision).toBe(current.revision)
    card.unmount()
    const history = async (type: 'undo' | 'redo', baseRevision: number) => {
      expect(await documents.internalAPI.dispatch({ documentId, epoch, baseRevision, actor: 'human', operationId: randomUUID(),
        mutation: { type } })).toMatchObject({ status: 'applied' })
      return documents.internalAPI.read(documentId)
    }
    const undone = await history('undo', current.revision)
    expect(undone.model).toEqual(initial.model)
    const redone = await history('redo', undone.revision)
    expect(redone.model).toEqual(current.model)
    const insert = { type: 'apply', ...owner, resourceId: job.resources[0]!.resourceId, actionId: randomUUID(),
      target: { documentId, epoch, revision: redone.revision, label: second.title, address: { kind: 'glx-page', pageId: second.id } } }
    expect(await results.operate(insert)).toMatchObject({ status: 'applied' })
    current = await documents.internalAPI.read(documentId)
    const blocks = modelToProjectData(current.model).canvas.blocks
    expect(blocks.filter(b => b.pageId === first.id)).toEqual(changed.canvas.blocks)
    const inserted = blocks.filter(b => b.pageId === second.id)
    expect(inserted).toHaveLength(1)
    expect(inserted[0]!.frame.w).toBeGreaterThan(0); expect(inserted[0]!.frame.h).toBeGreaterThan(0)
    expect(Buffer.from(current.model.resources.assets[inserted[0]!.path]!)).toEqual(ready)
    const filename = path.join(directory, 'images.glx')
    await documents.saveToPath(documentId, filename)
    expect((await cold.open(filename)).model).toEqual(current.model)
    expect(providerCalls).toBe(1)
  } finally {
    cleanup(); dom.window.close(); vi.unstubAllGlobals(); unregister()
    await service?.flush(); service?.dispose()
    await closeTestDocuments(cold); await closeTestDocuments(documents)
    if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture cleanup')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
