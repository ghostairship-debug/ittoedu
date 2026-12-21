// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { ImageResultsDesktopService } from '../../src/main/workbench/images/ImageResultsDesktopService'
import { imageProvenance } from '../../src/main/workbench/images/imageRoute'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { documentDigest } from '../../src/core/documents/documentDigest'
import { collectPageFiles, pageImageReader, prepareDirectHtml } from '../../src/main/workbench/execution/directHtml'
import type { ImageModelSelection } from '../../src/shared/workbench/images'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const program = '<!doctype html><html><body><button id="go">保持互动</button><script>document.querySelector("#go").onclick=()=>document.body.dataset.clicked="yes"</script></body></html>'
const selection: ImageModelSelection = { imageModel: 'local-fixture', connection: { id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses',
  baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } }

async function fixture(content?: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-program-image-')), documents = new DocumentHostService(path.join(root, 'documents'))
  const snapshot = content
    ? await documents.internalAPI.create({ kind: 'text', source: content, resources: {
      assets: { 'scene.png': await fs.readFile('tests/fixtures/g20M17/local-media.png') }, components: {},
    } }, 'images.html')
    : await documents.createGlx(createGlxModel({ title: '程序图片', files: { 'index.html': Buffer.from(program) } }))
  const conversations = new ConversationStore({ directory: path.join(root, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'workspace', rootPath: root, managed: false, authorization: 'user-selected' })
  const conversation = await conversations.createConversation({ workspaceId: 'workspace', conversationId: 'conversation' })
  await conversations.updateConversation({ workspaceId: 'workspace', conversationId: 'conversation', expectedRevision: conversation.revision,
    patch: { runIndex: { builtinRunIds: [], externalRunIds: ['images'], externalPortIds: [] } } })
  const runs = new ExecutionRunStore(path.join(root, 'runs')), events = new ExecutionEventStore({ directory: path.join(root, 'events') })
  const bytes = await sharp({ create: { width: 32, height: 24, channels: 4, background: '#3377bb' } }).png().toBuffer()
  const images = new ImageGenerationService({ directory: path.join(root, 'images'), provider: { async generate(request, references) {
    return { status: 'completed', images: [{ bytes, mimeType: 'image/png', filename: 'fixture.png' }], provenance: imageProvenance(request, references) }
  } } })
  const service = new ImageResultsDesktopService({ directory: path.join(root, 'actions'), images, documents,
    execution: { conversations, runs, events, appendExternalEvent: async input => { await events.append(input) } }, selection: async () => selection })
  const owner = { workspaceId: 'workspace', conversationId: 'conversation', runId: 'images', jobId: 'generated' }
  const generated = await images.run({ jobId: owner.jobId, runId: owner.runId, documentId: snapshot.documentId, operation: 'generate', prompt: 'local fixture', selection })
  return { root, documents, snapshot, service, images, bytes, owner, resourceId: generated.resources[0]!.resourceId,
    async reopen(filename: string) {
      const cold = new DocumentHostService(path.join(root, 'cold'))
      try { return await cold.internalAPI.open(filename) } finally { await closeTestDocuments(cold) }
    },
    async cleanup() {
      await service.flush(); service.dispose()
      await closeTestDocuments(documents)
      await fs.rm(root, { recursive: true, force: true })
    } }
}

it('adds a GLX image beside the authored HTML and keeps it in place through subsequent source edits', async () => {
  const h = await fixture()
  try {
    const { documentId, epoch, revision } = h.snapshot
    const initial = modelToProjectData(h.snapshot.model), page = initial.deck.pages[0]!
    const input = { type: 'apply', ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId, frame: { x: 28, y: 41, width: 160, height: 120 },
      target: { documentId, epoch, revision, label: page.title, address: { kind: 'glx-page', pageId: page.id } } }
    const result = await h.service.operate(input)
    expect(result).toMatchObject({ status: 'applied' }); expect(await h.service.operate(input)).toEqual(result)
    const after = await h.documents.internalAPI.read(documentId), project = modelToProjectData(after.model)
    expect(after.undoDepth).toBe(1)
    expect(project.deck).toEqual(initial.deck)
    expect(project.files[page.path]).toBe(program)
    expect(project.canvas.blocks).toMatchObject([{ pageId: page.id, frame: { x: 28, y: 41, w: 160, h: 120 } }])
    expect(Buffer.from(after.model.resources.assets[project.canvas.blocks[0]!.path]!)).toEqual(h.bytes)
    await h.documents.tools.beginRun({ runId: 'program-edit', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { workspaceRoot: h.root, permission: 'workspace' } })
    try {
      const entry = { source: 'project', path: page.path }
      expect(await h.documents.tools.execute('program-edit', 'read-entry', { name: 'file.read', input: entry }))
        .toMatchObject({ kind: 'read', data: { content: program } })
      const edit = await h.documents.tools.execute('program-edit', 'edit-entry', { name: 'file.patch',
        input: { ...entry, oldText: '保持互动', newText: '继续互动' } })
      expect(edit, JSON.stringify(edit)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
      const edited = await h.documents.internalAPI.read(documentId), next = modelToProjectData(edited.model)
      expect(next.canvas).toEqual(project.canvas)
      expect(next.files[page.path]).toBe(program.replace('保持互动', '继续互动'))
      expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: edited.revision,
        actor: 'human', operationId: 'undo-program-text', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    } finally { await h.documents.tools.stop('program-edit') }
    const savedSnapshot = await h.documents.internalAPI.read(documentId)
    expect(savedSnapshot.model).toEqual(after.model)
    const saved = path.join(h.root, 'saved.glx'); await h.documents.internalAPI.save(documentId, saved)
    expect((await h.reopen(saved)).model).toEqual(savedSnapshot.model)
    expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: savedSnapshot.revision,
      actor: 'human', operationId: 'undo-image', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect((await h.documents.internalAPI.read(documentId)).model).toEqual(h.snapshot.model)
  } finally { await h.cleanup() }
})

it.each(['caption', 'image'])('keeps a concurrent human %s change when replacing one of two equal HTML image URLs', async change => {
  const original = 'scene.png'
  const source = `<!doctype html><html><head></head><body><p>今天</p><img id="hero" src="${original}"><img src="${original}"><script>document.body.dataset.ready="yes"</script></body></html>`
  const h = await fixture(source)
  try {
    const { documentId, epoch, revision } = h.snapshot
    const address = (html: string) => {
      const from = html.indexOf(original)
      return { kind: 'html-author-field', authorKey: 'hero', field: 'src', source: { from, to: from + original.length, quote: '"' },
        record: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'img', index: 1, attributes: { id: 'hero' } }], baseline: original }, overrides: {} } }
    }
    const apply = { type: 'apply', ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId,
      target: { documentId, epoch, revision, label: '所选网页图片', address: address(source) } }
    const draft = change === 'caption' ? source.replace('今天', '今天的风景') : source.replace(original, 'human.jpg')
    const read = h.images.readOwnedResultResourceFromJob.bind(h.images)
    vi.spyOn(h.images, 'readOwnedResultResourceFromJob').mockImplementationOnce(async input => {
      expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'manual',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })).toMatchObject({ status: 'applied' })
      return read(input)
    })
    await expect(h.service.operate(apply)).rejects.toThrow('目标文档已改变')
    const current = await h.documents.internalAPI.read(documentId)
    expect(current.undoDepth).toBe(1)
    expect(current.model).toEqual({ ...h.snapshot.model, source: draft })
    const next = { ...apply, actionId: crypto.randomUUID(), target: { ...apply.target, revision: current.revision } }
    if (change === 'image') {
      // Refreshing only the revision must not turn an old capture into a valid replacement.
      await expect(h.service.operate(next)).rejects.toThrow('图片已改变')
      expect((await h.documents.internalAPI.read(documentId)).model).toEqual(current.model)
      return
    }
    next.target.address = address(draft)
    const wrong = structuredClone(next)
    wrong.actionId = crypto.randomUUID()
    const other = draft.lastIndexOf(original)
    wrong.target.address.source = { from: other, to: other + original.length, quote: '"' }
    await expect(h.service.operate(wrong)).rejects.toThrow('图片位置已改变')
    expect(await h.service.operate(next)).toMatchObject({ status: 'applied' })
    const after = await h.documents.internalAPI.read(documentId)
    expect(after.undoDepth).toBe(2)
    const expected = draft.replace(original, 'data:image/png;base64,' + h.bytes.toString('base64'))
    expect(after.model).toMatchObject({ source: expected })
    const file = path.join(h.root, 'page.html')
    await h.documents.internalAPI.save(documentId, file)
    expect((await h.reopen(file)).model).toMatchObject({ kind: 'text', source: expected })
    expect(await h.documents.internalAPI.dispatch({ documentId, epoch, baseRevision: after.revision, actor: 'human',
      operationId: 'undo-replace', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect((await h.documents.internalAPI.read(documentId)).model).toEqual(current.model)
  } finally { await h.cleanup() }
})

it('adopts Agent and generated results in chat and direct pages without hauling bytes or retaining the producing task', async () => {
  const h = await fixture()
  vi.doMock('../../src/main/workbench/workbenchToolServices.js', () => ({ workbenchImageService: () => h.images }))
  try {
    const bytes = await fs.readFile('tests/fixtures/g20M17/local-media.png')
    const scope = `workspace:${documentDigest({ root: h.root })}`
    const local = await h.images.registerWorkspaceResource(scope, { bytes, filename: '山谷.png', mimeType: 'image/png' },
      { kind: 'agent-result', title: '山谷.png' })
    const generated = `${h.owner.jobId}@${h.resourceId}`
    const source = `<!doctype html><style>main{background:url("cw-result:${encodeURIComponent(local)}")}</style>`
      + `<main><picture><source srcset="${local} 1x, ${generated} 2x"><img src="${local}"></picture><img src="${generated}"></main>`
      + `<script>document.querySelector('main').onclick=()=>document.title='点击成功'</script>`
    const read = vi.fn(pageImageReader({ workspaceRoot: h.root, documents: [{ documentId: h.snapshot.documentId, writable: [] }] }))
    const direct = await prepareDirectHtml(source, [], undefined, read)
    expect(read).toHaveBeenCalledTimes(2)
    expect(direct.missing).toEqual([])
    expect(direct.source).not.toMatch(/cw-result:|workspace-image:|@image_|base64/)
    expect(direct.source).toContain("onclick=()=>document.title='点击成功'")
    expect(direct.source.match(/assets\/result-1.png/g)).toHaveLength(3)
    expect(direct.source).toContain('srcset="assets/result-1.png 1x, assets/result-2.png 2x"')
    expect(await collectPageFiles(source, [], undefined, true, read)).toEqual(direct)
    const blocked = await collectPageFiles(source, [], undefined, true, pageImageReader({ workspaceRoot: h.root + '-other', documents: [] }))
    expect(blocked.resources.assets).toEqual({})
    expect(blocked.missing).toEqual([local, generated])
    const draft = await h.documents.createHtmlDraft(direct.source, direct.resources, undefined, () => true)
    await h.images.releaseRunJobs([h.owner.runId])
    const filename = path.join(h.root, 'page.html')
    await h.documents.internalAPI.save(draft.documentId, filename)
    expect(await fs.readFile(path.join(h.root, 'assets/result-1.png'))).toEqual(bytes)
    expect((await sharp(path.join(h.root, 'assets/result-2.png')).metadata()).width).toBe(32)
    const cold = await h.reopen(filename)
    expect(cold.model).toMatchObject({ kind: 'text', source: direct.source })
  } finally { vi.doUnmock('../../src/main/workbench/workbenchToolServices.js'); await h.cleanup() }
})

it('places an image on the chosen GLX page, including its initial state, and rejects replacement across pages', async () => {
  const h = await fixture()
  try {
    const { documentId, epoch, revision } = h.snapshot
    const page = modelToProjectData(h.snapshot.model).deck.pages[0]!, pageId = 'second'
    const session = h.documents.registry.get(documentId)
    const before = await applyProjectEditToSession(session, { operationId: 'add-page', expectedRevision: revision, operations: [
      { op: 'page.duplicate', pageId: page.id, newPageId: pageId, path: 'second.html' },
      { op: 'state.add', state: { id: 'initial', name: '开场', pageId, initial: true, visibleBlockIds: [] } },
    ] }, { actor: 'human' })
    const input = { type: 'apply', ...h.owner, actionId: crypto.randomUUID(), resourceId: h.resourceId,
      target: { documentId, epoch, revision: before.revision, label: '第二页', address: { kind: 'glx-page', pageId } } }
    expect(await h.service.operate({ ...input, frame: { x: 80, y: 60, width: 320, height: 240 } })).toMatchObject({ status: 'applied' })
    const after = session.read(), { canvas } = modelToProjectData(after.model)
    expect(canvas.blocks).toMatchObject([{ pageId, frame: { x: 80, y: 60, w: 320, h: 240 } }])
    const blockId = canvas.blocks[0]!.id
    expect(canvas.states).toMatchObject([{ id: 'initial', visibleBlockIds: [blockId] }])
    expect(after.undoDepth).toBe(2)
    await expect(h.service.operate({ ...input, actionId: crypto.randomUUID(), target: { ...input.target, revision: after.revision,
      address: { kind: 'glx-block', pageId: page.id, blockId } } })).rejects.toThrow('目标页')
    expect(session.read().model).toEqual(after.model)
  } finally { await h.cleanup() }
})
