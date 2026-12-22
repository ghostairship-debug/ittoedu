// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../../src/main/workbench/attachments/AttachmentService'
import { ExternalMcpService } from '../../../src/main/workbench/external/ExternalMcpService'
import { GlxWorkingCopyBridge } from '../../../src/main/workbench/external/GlxWorkingCopyBridge'
import { prepareGlxRollback } from '../../../src/main/workbench/execution/GlxChangeTracker'
import { ResidentMcpServer } from '../../../src/main/workbench/external/ResidentMcpServer'
import { AcpAgentHost } from '../../../src/main/workbench/external/acp/AcpAgentHost'
import { emptyAcpHandoff } from '../../../src/main/workbench/external/acp/AcpHandoff'
import { createAcpDomainBinding } from '../../../src/main/workbench/external/externalDesktopService'
import { modelToProjectData } from '../../../src/main/workbench/glx/GlxV2ProjectAdapter'
import type { ExecutionEventInput } from '../../../src/shared/workbench/executionEvents'
import { acpTransportFixture } from '../../fixtures/acpTransportFixture'

// Replace only the desktop shell, the resident listener and the native peer.
// The production binding supplies the session, permissions and callback.
let documents: DocumentHostService, cwd: string
const events: ExecutionEventInput[] = []
vi.mock('electron', () => ({ app: {}, dialog: {}, ipcMain: {} }))
vi.mock('../../../src/main/workbench/documentHost', () => ({ documentHost: () => documents }))
vi.mock('../../../src/main/workbench/execution/ExecutionDesktopService', () => ({
  executionDesktopService: async () => ({
    conversations: { readWorkspace: async () => ({ rootPath: cwd }) },
    events: { getPendingState: () => ({ pendingEvents: 0, pendingTiming: 0 }) },
    appendExternalEvent: async (event: ExecutionEventInput) => { events.push(event) },
  }),
}))
vi.mock('../../../src/main/workbench/workspaceFilesDesktopService', () => ({
  operateWorkspaceFiles: async () => ({ resolvedPath: cwd }),
}))

it.each(['none', 'applied', 'conflict', 'denied'])('desktop ACP preserves the merge and recovery receipts with cleanup blocked after %s', async blocked => {
  events.length = 0
  cwd = await realpath(await mkdtemp(join(tmpdir(), 'glx-acp-')))
  documents = new DocumentHostService(join(cwd, 'host'))
  vi.spyOn(ResidentMcpServer.prototype, 'start').mockResolvedValue({ state: 'running', port: 1 })
  const start = vi.spyOn(ExternalMcpService.prototype, 'start')
  let native: (root: string) => Promise<string>
  let root = ''
  const peer = acpTransportFixture({ onPrompt: async () => {
    const prompt = peer.calls.findLast(call => call.method === 'session/prompt')!.params!.prompt as { text: string }[]
    const description = prompt.find(block => block.text.includes('本轮工程工作副本'))!.text
    const info = JSON.parse(description.split('\n')[1]!)
    expect(info.project.pages[0].path).toBe('index.html')
    expect(info.project).toMatchObject({ pageId: 'start', selection: ['card'], blocks: [{ id: 'card', path: 'card.html' }] })
    root = info.root
    expect(existsSync(join(root, '.guoling'))).toBe(false)
    peer.finish(await native(root))
  } })
  const host = new AcpAgentHost({ cwd, beforeSwitch: async () => undefined,
    discover: async () => ({ agents: [], launches: [{ id: 'codex', command: 'fixture-only', args: [] }] }),
    createTransport: () => peer.transport,
    createBinding: identity => createAcpDomainBinding({ ...identity, workspaceId: 'space', conversationId: 'chat',
      handoff: emptyAcpHandoff(), permission: () => 'workspace', pending() {}, linkRun: async () => 'chat' }),
  })
  try {
    const { documentId } = await documents.createGlx(createGlxModel({ title: '测试', entry: 'index.html', files: {
      'card.html': Buffer.from('<p>选中块</p>'),
      '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [],
        blocks: [{ id: 'card', pageId: 'start', path: 'card.html', frame: { x: 0, y: 0, w: 100, h: 50, z: 1 } }] })),
    } }))
    const owner = documents.registry.get(documentId)
    const driver = documents.glx(documentId)
    const clip = join(cwd, 'clip.mp4')
    await writeFile(clip, Buffer.alloc(65537, 7))
    const media = await AttachmentService.importSelectedMedia(clip, { directory: driver.mediaDirectory, key: driver.key })
    driver.registerMedia(media.ref, media.stream, media.previous)
    const human = async (text: string) => {
      const { model, epoch, revision } = owner.read()
      if (model.kind !== 'text') throw new Error('Expected a GLX manifest')
      model.resources.assets['index.html'] = Buffer.from(text)
      model.resources.glx!.media['clips/clip.mp4'] = media.ref
      const applied = await owner.execute({ documentId, epoch, baseRevision: revision, actor: 'human',
        operationId: 'human-' + revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: model.source, resources: model.resources } } })
      expect(applied.status).toBe('applied')
    }
    const initial = '<h1 id="title">未保存</h1><p id="body">原文</p>'
    const local = initial.replace('未保存', '人改标题')
    await human(initial)
    await host.selectAgent('codex')
    const service = start.mock.instances[0]!
    if (!(service instanceof ExternalMcpService)) throw new Error('未启动桌面 ACP 领域服务')
    const { sessionId } = await service.initialize({ name: 'fixture', version: '1', structuredContent: true })
    const tools = async () => {
      const response = await service.request(sessionId, { requestId: 1, method: 'tools/list',
        params: {}, delivery: Promise.resolve(true), notify() {} }) as { tools: { name: string }[] }
      return response.tools.map(item => item.name)
    }
    const tool = async (name: string, input: object) => {
      const response = await service.request(sessionId, { requestId: name, method: 'tools/call',
        params: { name, arguments: input }, delivery: Promise.resolve(true), notify() {} }) as { isError: boolean }
      expect(response.isError, JSON.stringify(response)).toBe(false)
      return response
    }
    const notices: ExecutionEventInput['data'][] = []
    let committed: { from: number; runId: string } | undefined
    const run = async (work: typeof native, writable = true, outcome?: string) => {
      const { epoch, revision } = owner.readIdentity()
      native = work
      const warning = blocked === outcome ? vi.spyOn(console, 'warn').mockImplementation(() => {}) : undefined
      const release = blocked === outcome ? vi.spyOn(GlxWorkingCopyBridge.prototype, 'release')
        .mockRejectedValueOnce(Object.assign(new Error('locked: private-project-path'), { code: 'EBUSY' })) : undefined
      await host.prompt('修改工程', { documents: [{ documentId, revision, epoch, glxSelection: { pageId: 'start', blockIds: ['card'] },
        writable: writable ? [{ kind: 'document' }] : [] }] },
        (receipt, runId) => {
          notices.push(receipt)
          committed = runId && receipt.status === 'applied' ? { from: revision, runId } : undefined
        })
      expect(await tools()).not.toContain('project.edit')
      if (release) {
        // Only the final cleanup is faulted. Main has already settled its
        // real operation and revoked the task regardless of this disk error.
        expect(release).toHaveBeenCalledOnce()
        const copy = release.mock.instances[0]
        release.mockRestore()
        if (!(copy instanceof GlxWorkingCopyBridge)) throw new Error('未捕获本轮工作副本')
        expect(existsSync(root)).toBe(true)
        await copy.release()
        expect(warning).toHaveBeenCalledWith('ACP 临时工作副本清理未完成', { runId: expect.any(String), code: 'EBUSY' })
        expect(JSON.stringify(warning!.mock.calls)).not.toContain('private-project-path')
        warning!.mockRestore()
        expect(JSON.stringify(notices)).not.toContain('private-project-path')
      }
      expect(existsSync(root)).toBe(false)
    }
    await run(async dir => {
      expect(await tools()).toContain('project.edit')
      expect(await readFile(join(dir, 'index.html'), 'utf8')).toBe(initial)
      expect((await readFile(join(dir, 'clips/clip.mp4'))).length).toBe(media.ref.size)
      expect(JSON.stringify(await tool('file.read', { source: 'project', section: 'deck' }))).toContain('index.html')
      await tool('project.edit', { operationId: 'acp-title', expectedRevision: owner.readIdentity().revision,
        operations: [{ op: 'page.update', pageId: 'start', patch: { title: '新页名' } }] })
      await human(local)
      await writeFile(join(dir, 'index.html'), initial.replace('原文', '外接正文'))
      return 'end_turn'
    }, true, 'applied')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ status: 'applied', applicationStatus: 'applied', documentId,
      revision: owner.readIdentity().revision, label: expect.stringContaining('可撤销，未自动保存') })
    if (blocked === 'applied') expect(notices[0]!.text).toContain('临时工作副本')
    expect(events.some(event => event.data.toolName === 'project.edit')).toBe(true)
    expect(JSON.stringify(events)).not.toContain('新页名')
    const latest = owner.read()
    expect(committed).toBeDefined()
    const inverse = prepareGlxRollback(owner, latest, { ...committed!, through: latest.revision })
    expect(inverse.fields).toEqual(expect.arrayContaining(['原件源码', '新页名 标题']))
    expect(modelToProjectData(latest.model).files['index.html']).toBe(local.replace('原文', '外接正文'))
    expect(latest.dirty).toBe(true)
    expect(latest.model.resources.assets['clips/clip.mp4']).toBeUndefined()
    expect(latest.model.resources.glx!.media['clips/clip.mp4']).toEqual(media.ref)
    await owner.execute({ documentId, epoch: latest.epoch, baseRevision: latest.revision, actor: 'human',
      operationId: 'undo-copy', mutation: { type: 'undo' } })
    expect(modelToProjectData(owner.read().model).files['index.html']).toBe(local)
    expect(modelToProjectData(owner.read().model).deck.pages[0].title).toBe('新页名')

    const external = local.replace('原文', '冲突提议')
    const current = local.replace('原文', '手改正文')
    await run(async dir => {
      await human(current)
      await writeFile(join(dir, 'index.html'), external)
      await writeFile(join(dir, 'notes.txt'), '伴随修改')
      return 'end_turn'
    }, true, 'conflict')
    expect(notices).toHaveLength(2)
    expect(notices[1]).toMatchObject({ status: 'conflict', applicationStatus: 'conflict',
      documentId: expect.any(String), text: expect.stringContaining('恢复稿') })
    if (blocked === 'conflict') expect(notices[1]!.text).toContain('临时工作副本')
    expect(JSON.stringify(notices)).not.toContain('冲突提议')
    const recoveryId = notices[1]!.documentId!
    const saved = join(cwd, 'recovered.glx')
    await documents.saveGlx(recoveryId, saved)
    await documents.registry.close(recoveryId)
    const recovered = await documents.open(saved)
    expect(modelToProjectData(recovered.model).files['index.html']).toContain('<h3>保留的手改</h3>')
    expect(modelToProjectData(recovered.model).files['index.html']).toContain('<h3>外接提议</h3>')
    expect(modelToProjectData(recovered.model).files).toMatchObject({
      'base/index.html': local, 'current/index.html': current, 'proposal/index.html': external, 'proposal/notes.txt': '伴随修改',
    })
    await run(async dir => {
      await writeFile(join(dir, 'index.html'), '本轮取消')
      return 'cancelled'
    })
    expect(notices).toHaveLength(2)
    expect(modelToProjectData(owner.read().model).files['index.html']).toBe(current)
    await run(async dir => {
      expect(await tools()).not.toContain('project.edit')
      await writeFile(join(dir, 'index.html'), '只读工作副本不回流')
      return 'end_turn'
    }, false, 'denied')
    expect(notices.at(-1)).toMatchObject({ status: 'failed', applicationStatus: 'denied' })
    expect(modelToProjectData(owner.read().model).files['index.html']).toBe(current)

    // Withdraw after enqueue but before the session starts committing.
    const execute = owner.executeGlx.bind(owner)
    const queued = vi.spyOn(owner, 'executeGlx').mockImplementationOnce((...args) => {
      const pending = execute(...args)
      void service.revokeManaged()
      return pending
    })
    await run(async dir => {
      await writeFile(join(dir, 'index.html'), '提交前已撤权')
      return 'end_turn'
    })
    expect(queued).toHaveBeenCalledOnce()
    expect(notices.at(-1)).toMatchObject({ status: 'failed', applicationStatus: 'failed' })
    expect(modelToProjectData(owner.read().model).files['index.html']).toBe(current)
  } finally {
    await host.dispose()
    for (const item of documents.registry.listIdentities()) await documents.registry.close(item.documentId, { discardDirty: true })
    vi.restoreAllMocks()
    await rm(cwd, { recursive: true, force: true, maxRetries: 4 })
  }
})
