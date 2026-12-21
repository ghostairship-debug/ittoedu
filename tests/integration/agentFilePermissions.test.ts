// @vitest-environment node
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ConversationStore } from '../../src/main/workbench/conversations/ConversationStore'
import { ExternalMcpService, type ExternalApproval } from '../../src/main/workbench/external/ExternalMcpService'

it.each([
  { change: 'moved literal', external: '东门集合 17 时。\n西门集合 16 时。', conflict: true },
  { change: 'moved before approval', external: '东门集合 17 时。\n西门集合 16 时。', conflict: true },
  { change: 'moved without a prior read', external: '东门集合 17 时。\n西门集合 16 时。', conflict: true },
  { change: 'unrelated edit', external: '东门集合 16 时。\n西门集合 15 时。', conflict: false },
])('keeps the requested disk occurrence across file.patch approval ($change)', async ({ change, external, conflict }) => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-file-approval-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspace = join(directory, 'workspace'), name = '分场.txt'
  await mkdir(workspace)
  const rootPath = await realpath(workspace), filename = join(rootPath, name)
  const original = '东门集合 16 时。\n西门集合 14 时。'
  await writeFile(filename, original)
  const host = new DocumentHostService(join(directory, 'documents'))
  const conversations = new ConversationStore({ directory: join(directory, 'conversations') })
  await conversations.registerWorkspace({ workspaceId: 'space', rootPath, managed: false, authorization: 'user-selected' })
  const { conversationId } = await conversations.createConversation({ workspaceId: 'space', conversationId: 'managed' })
  const approvals: ExternalApproval[] = []
  const service = new ExternalMcpService({
    settings: { read: async () => ({ enabled: true, port: 0, permission: 'ask', closeAction: 'ask' }),
      update: async () => { throw new Error('Unexpected settings write') } },
    conversations, registry: host.registry, gateway: host.tools, files: host.agentFiles,
    workspaceRoot: path => realpath(path), uiState: async () => ({ workspaceId: 'space' }), appendEvent: async () => {},
    managedConversation: { workspaceId: 'space', conversationId, linkRun: async () => conversationId },
    confirm: async approval => {
      approvals.push(approval)
      await writeFile(filename, external)
      return true
    },
  })
  onTestFinished(async () => { await service.close(); await host.settleSaveObservations() })
  await service.start()
  const { sessionId } = await service.initialize({ name: 'file-approval', version: '1', structuredContent: true })
  await service.prepareManagedTask({ documents: [] })
  const invoke = (id: number, tool: string, input = {}) => service.request(sessionId, {
    requestId: id, method: 'tools/call', params: { name: tool, arguments: { path: name, ...input } },
    delivery: Promise.resolve(true), notify: () => {},
  })
  if (change !== 'moved without a prior read') expect(await invoke(1, 'file.read')).toMatchObject({ structuredContent: { result: { kind: 'read', data: { text: original } } } })
  expect(approvals).toHaveLength(0)
  if (change === 'moved before approval') await writeFile(filename, external)
  const result = await invoke(2, 'file.patch', { oldText: '16 时', newText: '18 时' })
  expect(approvals).toMatchObject([{ reason: 'ask', paths: [filename] }])
  expect(await readFile(filename, 'utf8')).toBe(conflict ? external : '东门集合 18 时。\n西门集合 15 时。')
  expect(result).toMatchObject({ isError: conflict, structuredContent: { result: conflict
    ? { kind: 'error' } : { kind: 'read', data: { status: 'written', saved: true } } } })
})
