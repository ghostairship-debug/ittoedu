// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

it.each([true, false])('only an explicit original submission binds a new non-HTML file (%s)', async original => {
  const path = 'demo.js', source = '  \n  export const ONLY_IN_DEMO = 47\n  '
  const { workspaceRoot, send, requests, runs, materials, host } = await creationWorkspace(n => n === 1
    ? { name: 'file.write', input: { mode: 'create', path, ...(original && { original, finish: true }) } }
    : original ? source : '只讨论。')
  const material = '排练时长四十七分钟', supplement = '谢幕不计时'
  const file = join(workspaceRoot, '时间.md')
  const attachment = await materials.receiveBytes({ name: '细则.txt', source: { kind: 'file' }, bytes: Buffer.from(supplement) })
  await host.files.registerRoot(workspaceRoot)
  await writeFile(file, '旧稿时长三十分钟')
  const { documentId, epoch, revision } = await host.internalAPI.open(file)
  await host.internalAPI.dispatch({ actor: 'human', documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: material } } })
  const draft = await host.internalAPI.read(documentId)
  const run = await send('按材料新建一份 demo.js。', [], [
    { documentId, epoch, revision: draft.revision, pinned: true, writable: [] },
  ], [{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }])
  if (!original) {
    expect(requests.every(r => r.tools?.length)).toBe(true)
    expect(await readdir(workspaceRoot)).toEqual(['时间.md'])
    return
  }
  expect(run.status, JSON.stringify(run.failure)).toBe('completed')
  expect(requests, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result.message : t.result?.kind]))).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  expect(requests[1].selection).toEqual(requests[0].selection)
  const message = JSON.stringify(requests[1].messages)
  for (const sourceText of [material, supplement]) expect(message.split(sourceText)).toHaveLength(2)
  expect(message).not.toContain('旧稿时长三十分钟')
  expect(await readFile(file, 'utf8')).toBe('旧稿时长三十分钟')
  expect(await host.internalAPI.read(documentId)).toMatchObject({ dirty: true, model: { source: material } })
  expect(JSON.stringify((await runs.read(run.runId))?.messages)).not.toContain('ONLY_IN_DEMO')
  expect(await readFile(join(workspaceRoot, path), 'utf8')).toBe(source)
})

type Wire = { input: unknown[]; tools?: { name: string; parameters: { properties: Record<string, unknown> } }[]; prompt_cache_key?: string }

// Capture exactly what the Responses adapter would send. No provider usage
// or cache hits are simulated. The workspace, edit and original write paths are real.
it.each(['original', 'inline'])('hands the saved page and human edit to the next Responses turn (%s)', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'light-handoff-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'openai', protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'gpt-6.3-astra' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const path = 'meeting.html', source = '<!doctype html><title>原署名</title><p>南厅 47 席</p><script>\n'
    + '/* intact artwork */\n'.repeat(1500) + 'function greet(){return "hello"}</script>'
  const packets: Wire[] = [], raw: string[] = []
  const firstEdit = mode === 'original' ? 2 : 1
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      raw.push(String(init?.body))
      const i = packets.push(JSON.parse(raw.at(-1)!)) - 1
      const call = (name: string, input: object) => ({ type: 'function_call', name: modelToolWireName(name), call_id: 'call-' + i, arguments: JSON.stringify(input) })
      const text = (value: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] })
      const item = i === 0 ? call('html.create', { path, ...(mode === 'inline' && { content: source }) })
        : i < firstEdit ? text(source)
        : i === firstEdit ? call('file.patch', { path, oldText: '南厅 47 席', newText: '南厅 48 席' })
        : text('已按要求处理。')
      return new Response('data: ' + JSON.stringify({ type: 'response.completed',
        response: { id: 'response-' + i, status: 'completed', output: [item] } }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  documents.tools.configureHostServices({ htmlActions: {
    execute: async (_, { documentId, epoch, revision }) => ({
      source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
      readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
    }),
    readResource: async () => { throw Error('No frame requested') },
  } })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (text: string, extra: Partial<ExecutionSendInput>) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const sent = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    const run = await service.engine.wait(sent.run!.runId)
    expect(run.status, JSON.stringify(run.failure ?? run.remainingGoal)).toBe('completed')
    return run
  }
  await writeFile(join(workspace.rootPath, 'brief.txt'), '南厅有四十七个座位。')
  const first = await send('新建独立网页 meeting.html。', { fileContext: { openFiles: [],
    references: [{ pinned: true, path: 'brief.txt', scope: 'file' }] } })
  expect(packets).toHaveLength(firstEdit)
  const menu = packets[0].tools!
  expect(menu.map(tool => tool.name)).toEqual(['html.create', 'file.write', 'tools.load'].map(modelToolWireName))
  expect(first.tools.filter(tool => !tool.origin).map(tool => tool.call.name)).toEqual(['html.create'])
  const write = menu[1].parameters.properties
  expect(write).toMatchObject({ original: { type: 'boolean' }, finish: { type: 'boolean' }, note: { type: 'string' } })
  expect(write).not.toHaveProperty('destination')
  expect(write).not.toHaveProperty('check')
  expect(raw[0]).toContain('南厅有四十七个座位')
  const filename = join(workspace.rootPath, path)
  expect(await readFile(filename, 'utf8')).toBe(source)
  const session = documents.registry.findOpenFile(filename)!
  const { documentId, epoch, revision } = session.read()
  const hand = source.replace('原署名', '手改保留')
  await documents.internalAPI.dispatch({ actor: 'human', documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: hand } } })
  const input = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  await send('增加一个名额。', input())
  await send('确认现有名额，不改。', input())
  const evidence = packets.map((packet, index) => {
    const prior = packets[index - 1]
    const previousBytes = Buffer.from(raw[index - 1] ?? ''), currentBytes = Buffer.from(raw[index])
    let common = 0
    while (common < previousBytes.length && currentBytes[common] === previousBytes[common]) common++
    return { index, tools: packet.tools?.length ?? 0, toolBytes: Buffer.byteLength(JSON.stringify(packet.tools ?? [])),
      bytes: currentBytes.length, common,
      keyMatch: !!prior?.prompt_cache_key && prior.prompt_cache_key === packet.prompt_cache_key,
      inputPrefix: !!prior && JSON.stringify(packet.input.slice(0, prior.input.length)) === JSON.stringify(prior.input),
      rows: packet.input.length, artwork: raw[index].split('intact artwork').length - 1 }
  })
  if (process.env.HANDOFF_CAPTURE) await writeFile(join(process.env.HANDOFF_CAPTURE, mode + '.json'), JSON.stringify(evidence, null, 2))
  if (mode === 'original') {
    expect(evidence[1]).toMatchObject({ tools: 0, keyMatch: true, inputPrefix: true })
    expect(evidence[firstEdit].keyMatch).toBe(true)
  }
  expect(raw[firstEdit]).toContain('手改保留')
  expect(raw[firstEdit]).toContain('南厅 47 席')
  expect(raw[firstEdit]).toContain('greet')
  expect(raw[firstEdit]).not.toContain('intact artwork')
  expect(await readFile(filename, 'utf8')).toBe(source)
  expect(session.read()).toMatchObject({ dirty: true, model: { source: hand.replace('南厅 47 席', '南厅 48 席') } })
  expect(packets).toHaveLength(firstEdit + 3)
  expect(evidence[firstEdit + 1]).toMatchObject({ keyMatch: true, inputPrefix: true })
  expect(evidence[firstEdit + 2]).toMatchObject({ keyMatch: true, inputPrefix: true })
  if (mode === 'original') expect(JSON.stringify(first.messages)).not.toContain('intact artwork')
})
