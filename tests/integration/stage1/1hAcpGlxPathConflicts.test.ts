// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../../src/main/workbench/attachments/AttachmentService'
import { ConversationStore } from '../../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService } from '../../../src/main/workbench/external/ExternalMcpService'
import { acpGlxWorkingCopy } from '../../../src/main/workbench/external/acp/AcpGlxWorkingCopy'
import { createGlxProjectSession, modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'

// Use the desktop provider, real grant, checkout and recovery service without a peer or listener.
async function fixture() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'acp-merge-')))
  const host = new DocumentHostService(join(dir, 'documents'))
  const conversations = new ConversationStore({ directory: join(dir, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath: dir, managed: false, authorization: 'user-selected' })
  const { conversationId } = await conversations.createConversation({ workspaceId: 'space', conversationId: 'chat' })
  const service = new ExternalMcpService({
    settings: { read: async () => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask' }),
      update: async () => { throw new Error('Unexpected settings write') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: path => realpath(path), uiState: async () => null, appendEvent: async () => {}, confirm: async () => false,
    managedConversation: { workspaceId: 'space', conversationId, agentId: 'codex',
      linkRun: async () => conversationId, workingCopySession: acpGlxWorkingCopy(host) },
  })
  onTestFinished(async () => {
    await service.close()
    for (const item of host.registry.listIdentities()) await host.registry.close(item.documentId, { discardDirty: true })
    await host.settleSaveObservations()
    await rm(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const { documentId } = await host.createGlx(createGlxModel({ title: '剧场', entry: 'index.html',
    files: { 'index.html': Buffer.from('首页'), 'card.html': Buffer.from('原件') } }))
  const owner = host.registry.get(documentId)
  const current = createGlxProjectSession(owner, { actor: 'human' })
  async function checkout() {
    const { epoch, revision } = owner.readIdentity()
    const task = await service.prepareManagedTask({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
    expect(task.workingCopyRunId).toBeTruthy()
    const root: string = JSON.parse(task.capabilityContext.split('\n')[1]).root
    return { root, finish: () => service.completeManagedWorkingCopy(task.workingCopyRunId!) }
  }
  return { dir, host, owner, current, checkout, service }
}

it('checks out the live GLX when the first native client connects between turns', async () => {
  const { service, owner, current, checkout } = await fixture()
  vi.spyOn(service.server, 'start').mockResolvedValue({ state: 'running', port: 12345 })
  await service.start()
  await service.prepareManagedTask({ documents: [] })
  await service.suspendManaged()
  const { sessionId } = await service.initialize({ name: 'first-client', version: '1' })
  const { root, finish } = await checkout()
  expect((await service.status()).sessions).toHaveLength(1)
  const list = await service.request(sessionId, { requestId: 1, method: 'tools/list', params: {},
    delivery: Promise.resolve(true), notify: () => {} })
  expect(list).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ name: 'project.edit' })]) })
  const { undoDepth } = owner.read()
  await writeFile(join(root, 'card.html'), '外接改稿')
  expect((await finish()).status).toBe('applied')
  expect(current.snapshot().files['card.html']).toBe('外接改稿')
  expect(owner.read()).toMatchObject({ dirty: true, undoDepth: undoDepth + 1 })
})

it.each([
  ['alias', 'pages/Note.html', 'pages/note.html'],
  ['Unicode alias', 'pages/Café.html', 'pages/Cafe\u0301.html'],
  ['file as folder', 'pages', 'Pages/a.html'],
  ['folder as file', 'Pages/b.html', 'pages'],
  ['different directory spelling', 'Pages/b.html', 'pages/a.html'],
  ['media', 'media/clip.mp4', 'media/clip.mp4'],
  ['media alias', 'media/Clip.mp4', 'media/clip.mp4'],
  ['removed new block source', 'card.html', 'card.html'],
])('managed GLX keeps the live draft and the entire recoverable proposal for %s', async (kind, humanPath, proposedPath) => {
  const { dir, host, owner, current, checkout } = await fixture()
  const { root, finish } = await checkout()
  const media = kind.startsWith('media'), deletion = kind === 'removed new block source'
  if (media) {
    const { model, documentId, epoch, revision } = owner.read()
    if (model.kind !== 'text') throw new Error('Expected a GLX manifest')
    const driver = host.glx(documentId)
    const clip = join(dir, 'clip.mp4')
    await writeFile(clip, Buffer.alloc(65537, 7))
    const added = await AttachmentService.importSelectedMedia(clip, { directory: driver.mediaDirectory, key: driver.key })
    driver.registerMedia(added.ref, added.stream, added.previous)
    model.resources.glx!.media[humanPath] = added.ref
    const result = await owner.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: 'media',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: model.source, resources: model.resources } } })
    expect(result.status).toBe('applied')
  } else {
    const human = current.snapshot()
    if (deletion) human.canvas.blocks.push({ id: 'card', pageId: 'start', path: humanPath, shared: true,
      frame: { x: 1, y: 2, w: 300, h: 100, z: 1 } })
    else human.files[humanPath] = '人工新增'
    await current.commit(human, current.revision)
  }
  const live = owner.read()
  expect(live.dirty).toBe(true)
  if (deletion) await unlink(join(root, proposedPath))
  else {
    await mkdir(dirname(join(root, proposedPath)), { recursive: true })
    await writeFile(join(root, proposedPath), '外接新增')
  }
  await writeFile(join(root, 'index.html'), '外接伴随')
  const result = await finish()
  if (result.status !== 'conflict' || !result.recoveryDocumentId) throw new Error('Expected an independent conflict draft')
  expect(result.conflicts).toMatchObject([{ path: proposedPath, humanPath, reason: deletion ? 'missing-source' : 'source-exists' }])
  expect(existsSync(root)).toBe(false)
  const after = owner.read()
  expect(after.model).toEqual(live.model)
  expect(after).toMatchObject({ revision: live.revision, undoDepth: live.undoDepth, dirty: true })
  const saved = join(dir, 'recovery.glx')
  await host.saveGlx(result.recoveryDocumentId, saved)
  await host.registry.close(result.recoveryDocumentId)
  const recovery = await host.open(saved), files = modelToProjectData(recovery.model).files
  expect(files['proposal/index.html']).toBe('外接伴随')
  expect(files['index.html']).toContain(humanPath)
  if (deletion) {
    expect(files['index.html']).toContain('提议删除　card.html')
    expect(files['base/card.html']).toBe('原件')
  } else {
    const proposal = files['proposal/' + proposedPath]
    expect(typeof proposal === 'string' ? proposal : Buffer.from(proposal).toString()).toBe('外接新增')
  }
  if (media) {
    expect(files['current/' + humanPath]).toBeUndefined()
    expect(recovery.model.resources.glx!.media).toEqual({})
  } else expect(files['current/' + humanPath]).toBe(deletion ? '原件' : '人工新增')
  const again = await checkout()
  expect(await readFile(join(again.root, humanPath))).toEqual(media ? Buffer.alloc(65537, 7) : Buffer.from(deletion ? '原件' : '人工新增'))
  expect((await again.finish()).status).toBe('unchanged')
})

it('allows separate new siblings and deletion of an unused source in one undoable merge', async () => {
  const { owner, current, checkout } = await fixture()
  const { root, finish } = await checkout()
  const human = current.snapshot()
  human.files['pages/title.html'] = '人工标题'
  await current.commit(human, current.revision)
  const { undoDepth } = owner.read()
  await mkdir(join(root, 'pages'))
  await writeFile(join(root, 'pages/note.html'), '外接题注')
  await unlink(join(root, 'card.html'))
  expect((await finish()).status).toBe('applied')
  expect(current.snapshot().files).toEqual({ 'pages/title.html': '人工标题', 'pages/note.html': '外接题注', 'index.html': '首页' })
  expect(owner.read()).toMatchObject({ dirty: true, undoDepth: undoDepth + 1 })
})
