// @vitest-environment node
import { expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { acpHandoffContent } from '../../src/main/workbench/external/acp/AcpHandoff'
import { ExternalMcpService } from '../../src/main/workbench/external/ExternalMcpService'

it('projects the live undo head across conversations, recovery, undo and save', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'l2-handoff-'))
  const workspace = path.join(root, 'space'), file = path.join(workspace, 'open.html')
  const original = '<!doctype html>\n<h1>开放日</h1>\n<p>余位 20</p>'
  const human = original.replace('开放日', '周六开放日')
  await fs.mkdir(workspace)
  await fs.writeFile(file, original)
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString(),
  } })
  const make = () => {
    const documents = new DocumentHostService(path.join(root, 'docs'))
    const service = new ExecutionDesktopService({ documents, settings, directory: path.join(root, 'execution'),
      authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }) })
    return { documents, service }
  }
  let host = make()
  try {
    const { workspace: { workspaceId } } = await host.service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
    const create = async () => (await host.service.operate({ type: 'create-conversation', workspaceId }) as { conversationId: string }).conversationId
    // Exercise the desktop binding and actual projection without starting a provider.
    const project = async (conversationId: string) => {
      const controller = await host.service['acpController']({ workspaceId, conversationId })
      return controller['handoffFacts'].project()
    }
    const doc = await host.documents.internalAPI.open(file)
    const session = () => host.documents.registry.get(doc.documentId)
    const apply = async (operationId: string, source?: string) => {
      const { documentId, epoch, revision } = session().readIdentity()
      expect(await session().execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId, mutation: source
        ? { type: 'command', command: { type: 'markdown.replace', source } } : { type: 'undo' } })).toMatchObject({ status: 'applied' })
    }
    const a = await create()
    expect((await project(a)).humanChanges).toEqual([])
    await apply('saturday', human)
    const b = await create()
    const next = await project(b)
    const undoHead = { actor: 'human', operationId: 'saturday' }
    expect(next.artifacts[0]).toMatchObject({ dirty: true, revision: doc.epoch + ':1', undoHead })
    expect(next.humanChanges[0]).toContain('未保存')
    expect(await fs.readFile(file, 'utf8')).toBe(original)

    await host.service.shutdown()
    host = make()
    await host.documents.internalAPI.restore(doc.documentId)
    expect(session().read()).toMatchObject({ model: { source: human }, dirty: true, undoHead })
    // A reconnected native peer can still have the old disk source. Its
    // managed write must preserve the unsaved heading in the restored session.
    const bridge = new ExternalMcpService({
      settings: { read: async () => ({ enabled: true, port: 0, permission: 'workspace', closeAction: 'ask' }),
        update: async () => { throw new Error('No settings change expected') } },
      conversations: host.service.conversations, registry: host.documents.registry,
      gateway: host.documents.tools, files: host.documents.agentFiles,
      workspaceRoot: value => fs.realpath(value), uiState: async () => ({ workspaceId }),
      appendEvent: async () => undefined, confirm: async () => false, transportToken: 'test-private-token',
      managedConversation: { workspaceId, conversationId: b, linkRun: async () => b },
    })
    try {
      await bridge.start()
      const { sessionId } = await bridge.initialize({ name: 'reconnected', version: '1', structuredContent: true })
      const { documentId, epoch, revision } = session().readIdentity()
      await bridge.prepareManagedTask({ documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
      const reply = await bridge.request(sessionId, { requestId: 1, method: 'tools/call',
        params: { name: 'file.write', arguments: { path: 'open.html', mode: 'replace', content: original.replace('20', '19') } },
        delivery: Promise.resolve(true), notify: () => undefined })
      expect(reply).toMatchObject({ isError: false })
    } finally { await bridge.close() }
    expect(session().read()).toMatchObject({ model: { source: human.replace('20', '19') }, dirty: true, undoDepth: 2 })
    expect(await fs.readFile(file, 'utf8')).toBe(original)
    const changed = await project(b)
    expect(changed.artifacts[0]?.undoHead).toEqual({ actor: 'agent', operationId: expect.any(String) })
    expect(acpHandoffContent(changed)!.text).not.toContain('当前撤销头是人工修改')
    await apply('undo-capacity')
    expect(session().read()).toMatchObject({ model: { source: human }, undoHead })
    await host.documents.internalAPI.save(doc.documentId)
    expect(await fs.readFile(file, 'utf8')).toBe(human)
    const saved = await project(a)
    expect(saved.artifacts[0]).toMatchObject({ dirty: false, revision: session().readIdentity().epoch + ':3', undoHead })
    expect(acpHandoffContent(saved)!.text).toContain('当前撤销头是人工修改 saturday')
  } finally {
    await host.service.shutdown()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
