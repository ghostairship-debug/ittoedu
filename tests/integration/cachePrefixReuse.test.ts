// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName as wire } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { extendResponsesTurn, rememberResponsesTurn } from '../../src/main/workbench/execution/ResponsesTurn'
import { serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ModelChatMessage, ModelSelection } from '../../src/shared/workbench/modelProvider'

type WireItem = { role?: string; type?: string; call_id?: string; output?: string; name?: string
  content?: { type?: string; text?: string }[] }
type Wire = { input: WireItem[]; tools?: { name: string; parameters: object }[]; instructions?: string; prompt_cache_key?: string }
type Call = { name: string; input: object }

function nativeReply(i: number, answer: string | Call | Call[], protocol: 'openai-responses' | 'chatgpt-responses' = 'openai-responses') {
  const calls = Array.isArray(answer) ? answer : [answer]
  const output = typeof answer === 'string'
    ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }]
    : (calls as Call[]).map((call, j) => ({
      type: 'function_call', name: wire(call.name), call_id: 'call-' + i + '-' + j,
      arguments: JSON.stringify(call.input),
    }))
  return new Response('data: ' + JSON.stringify({
    type: 'response.completed',
    response: { id: 'response-' + i, status: 'completed', output },
  }) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

async function desktop(
  reply: (body: Wire, index: number) => Response | Promise<Response>,
  options: { protocol?: 'openai-responses' | 'chatgpt-responses'; model?: string } = {},
) {
  const protocol = options.protocol ?? 'openai-responses'
  const model = options.model ?? (protocol === 'chatgpt-responses' ? 'gpt-6.2-astra' : 'gpt-6-luna')
  const root = await mkdtemp(join(tmpdir(), 'cache-prefix-reuse-'))
  const documents = new DocumentHostService(join(root, 'docs'))
  const settings = new ExecutionSettingsStore({
    directory: join(root, 'settings'),
    encryption: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text),
      decryptString: data => data.toString(),
    },
  })
  const { connection } = await settings.saveConnection({
    apiKey: 'fixture',
    connection: {
      provider: protocol === 'chatgpt-responses' ? 'chatgpt-subscription' : 'openai',
      protocol,
      baseURL: protocol === 'chatgpt-responses' ? 'https://chatgpt.com/backend-api/codex' : 'https://api.openai.com/v1',
      accountId: 'fixture',
      authKind: 'api-key',
      billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
    },
  })
  await settings.saveProfile({
    roles: {
      conversation: { connectionId: connection.id, model },
      vision: null, imageGenerate: null, imageEdit: null,
    },
  })
  const packets: Wire[] = []
  const service = new ExecutionDesktopService({
    directory: join(root, 'desktop'),
    documents,
    settings,
    delegation: new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies') }),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      const body: Wire = JSON.parse(String(init?.body))
      packets.push(body)
      return reply(body, packets.length - 1)
    },
  })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const deliveries = new DocumentDeliveryService({
    documents: {
      read: documents.internalAPI.read,
      saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())),
    },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')),
    authorize: async () => {},
    workspaceRoot: () => workspace.rootPath,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: workspace.rootPath })),
    resolveExportDestination: async () => null,
    writer: workbenchExportWriter,
  })
  documents.tools.configureHostServices({
    deliveries,
    htmlActions: {
      execute: async (_, { documentId, epoch, revision }) => ({
        source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state',
        readyState: 'complete', viewport: { width: 1280, height: 800 }, errors: [], elements: [],
      }),
      readResource: async () => { throw new Error('no images') },
    },
  })
  const send = async (text: string, extra: Partial<ExecutionSendInput> = {}, expectedStatus: 'completed' | 'partial' = 'completed') => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const sent = await service.operate({
      type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace',
      documents: [], attachments: [], fileContext: { references: [], openFiles: [] }, ...extra,
    }) as ExecutionSendResult
    expect(sent.run, sent.submission.failure?.message).toBeDefined()
    const run = await service.engine.wait(sent.run!.runId)
    expect(run.status, run.failure?.message ?? JSON.stringify(run.remainingGoal)).toBe(expectedStatus)
    return run
  }
  return { root, workspace, documents, service, packets, send }
}

function suffixText(prev: Wire, next: Wire) {
  return JSON.stringify(next.input.slice(prev.input.length))
}

function expectSharedPrefix(prev: Wire, next: Wire) {
  expect(next.instructions).toBe(prev.instructions)
  expect(next.tools).toEqual(prev.tools)
  expect(next.prompt_cache_key).toBe(prev.prompt_cache_key)
  expect(next.input.slice(0, prev.input.length)).toEqual(prev.input)
  // Every function_call in the prefix must have a paired function_call_output before any new message.
  const calls = next.input.filter(item => item.type === 'function_call').map(item => item.call_id)
  const outputs = next.input.filter(item => item.type === 'function_call_output').map(item => item.call_id)
  expect(outputs).toEqual(calls)
}

function makeBookstoreFiles() {
  return {
    'index.html': '<!doctype html><meta charset="utf-8"><title>书店年报</title><link rel="stylesheet" href="styles.css"><h1>书店年度报告</h1><main id="app"></main><script src="charts.js"></script><script src="app.js"></script>',
    'styles.css': 'body { font-family: sans-serif; color: #111; } .card { padding: 12px; /* UNIQUE_STYLES_MARKER */ }',
    'charts.js': 'export function chartTitle() { return "月度借阅"; } /* UNIQUE_CHARTS_MARKER */',
    'app.js': 'export function footerNote() { return "全年汇总"; } /* UNIQUE_APP_MARKER */',
  }
}

it('reuses the manuscript prefix across 3 direct edits with open tabs/focus, omits self-edited linked files, and delivers external edits', async () => {
  const protocol = 'openai-responses' as const
  const files = makeBookstoreFiles()
  let h: Awaited<ReturnType<typeof desktop>>
  const roundIndexes: number[] = []
  h = await desktop((body, i) => {
    const text = JSON.stringify(body.input)
    if (text.includes('书店年报')) roundIndexes.push(i)
    // Turn 1: direct write patch to index.html
    if (i === 0) return nativeReply(i, { name: 'write', input: { body: [{ old: '书店年度报告', text: '书店 2026 年报' }], finish: true, reply: true } }, protocol)
    if (i === 1) return nativeReply(i, '已更新标题。', protocol)
    // Turn 2: direct write patch to charts.js
    if (i === 2) return nativeReply(i, { name: 'write', input: { to: 'charts.js', body: [{ old: '月度借阅', text: '年度借阅趋势' }], finish: true, reply: true } }, protocol)
    if (i === 3) return nativeReply(i, '已更新图表标题。', protocol)
    // Turn 3: direct write patch to styles.css
    if (i === 4) return nativeReply(i, { name: 'write', input: { to: 'styles.css', body: [{ old: 'padding: 12px;', text: 'padding: 18px;' }], finish: true, reply: true } }, protocol)
    if (i === 5) return nativeReply(i, '已调整卡片间距。', protocol)
    return nativeReply(i, '完成。', protocol)
  }, { protocol })

  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(h.workspace.rootPath, name), content)
  }
  const entryPath = join(h.workspace.rootPath, 'index.html')
  const stylesPath = join(h.workspace.rootPath, 'styles.css')
  const opened = await h.documents.open(entryPath)
  const openedStyles = await h.documents.open(stylesPath)
  const docRef = () => {
    const cur = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: cur.epoch, revision: cur.revision, writable: [{ kind: 'document' as const }] }
  }
  const fileContext = () => ({
    references: [],
    openFiles: [
      { documentId: opened.documentId, path: 'index.html', format: 'html', active: true, focus: { page: 0 } },
      { documentId: openedStyles.documentId, path: 'styles.css', format: 'css', active: false },
    ],
  })

  await h.send('把首页标题改为 书店 2026 年报并保存。', { documents: [docRef()], fileContext: fileContext() })
  await h.send('把 charts.js 图表标题改为 年度借阅趋势。', { documents: [docRef()], fileContext: fileContext() })
  // Externally mutate app.js between Turn 2 and Turn 3 — MUST appear in Turn 3 suffix!
  await writeFile(join(h.workspace.rootPath, 'app.js'), files['app.js'].replace('全年汇总', '外部更新汇总'))
  await h.send('把 styles.css 卡片间距改为 18px。', { documents: [docRef()], fileContext: fileContext() })

  expect(h.packets).toHaveLength(6)
  // Review rounds stay lightweight (3 messages: instruction + user + workflow receipt, no full manuscript).
  for (const reviewIdx of [1, 3, 5]) {
    expect(h.packets[reviewIdx].input.length).toBeLessThanOrEqual(4)
    expect(JSON.stringify(h.packets[reviewIdx].input)).not.toContain('UNIQUE_STYLES_MARKER')
  }
  // Full manuscript rounds MUST share byte-for-byte prefix & tools across Turns 1 -> 2 -> 3!
  expect(roundIndexes).toEqual([0, 2, 4])
  expectSharedPrefix(h.packets[0], h.packets[2])
  expectSharedPrefix(h.packets[2], h.packets[4])
  // Turn 2 suffix omits untouched linked files (styles.css, charts.js, app.js).
  const t2Suffix = suffixText(h.packets[0], h.packets[2])
  expect(t2Suffix).not.toContain('UNIQUE_STYLES_MARKER')
  expect(t2Suffix).not.toContain('UNIQUE_CHARTS_MARKER')
  expect(t2Suffix).not.toContain('UNIQUE_APP_MARKER')
  // Turn 3 suffix omits untouched styles.css AND main-session-edited charts.js,
  // while delivering the externally modified app.js!
  const t3Suffix = suffixText(h.packets[2], h.packets[4])
  expect(t3Suffix).not.toContain('UNIQUE_STYLES_MARKER')
  expect(t3Suffix).not.toContain('UNIQUE_CHARTS_MARKER')
  expect(t3Suffix).toContain('外部更新汇总')
  // Verify wire system/instructions stability: no system role leaks into input[].
  for (const idx of [0, 2, 4]) {
    expect(h.packets[idx].input.some(item => item.role === 'system')).toBe(false)
    expect(h.packets[idx].instructions).toBe(h.packets[0].instructions)
  }
})

it('keeps developer input[0] byte-identical on chatgpt-responses when fileMessage is in user suffix', () => {
  const selection: ModelSelection = {
    model: 'gpt-6.2-astra',
    connection: {
      id: 'chatgpt-fixture', revision: 1, provider: 'chatgpt', protocol: 'chatgpt-responses',
      baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'fixture',
      auth: { kind: 'oauth', credentialRef: 'unused' }, billing: { kind: 'subscription' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' },
    },
  }
  const sys: ModelChatMessage = { role: 'system', content: 'GUIDANCE' }
  const doc: ModelChatMessage = { role: 'user', content: 'FULL MANUSCRIPT' }
  const user1: ModelChatMessage = { role: 'user', content: '第一轮改标题' }
  const fileMsg1: ModelChatMessage = { role: 'user', content: 'OPEN TABS: index.html' }
  const assistant1: ModelChatMessage = {
    role: 'assistant', content: '已改好。',
    nativeResponses: { protocol: 'chatgpt-responses', responseId: 'r1', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已改好。' }] }] },
  }
  const t1Messages = [sys, doc, user1, fileMsg1]
  const t1Wire = JSON.parse(serializeChatGPTResponsesRequest({ selection, messages: t1Messages })) as Wire
  const record1: ExecutionRunRecord = {
    schemaVersion: 1, runId: 'r1', version: 1, status: 'completed', createdAt: 0, updatedAt: 1,
    input: {
      conversationId: 'c1', taskId: 'r1', selection, instruction: '第一轮改标题', documents: [],
      inputContext: { id: 'r1', capturedAt: 0, instruction: '第一轮改标题', context: [], attachments: [] },
    },
    messages: [...t1Messages, assistant1],
    initialUserMessageIndex: 2, initialMessageCount: 4,
    initialPayload: { userMessageIndex: 2, delivery: { status: 'sent', requestId: 'r1', acceptedAt: 1 } } as ExecutionRunRecord['initialPayload'],
    requests: [{ requestId: 'r1', state: 'completed', assistantMessageIndex: 4 }], tools: [],
  }
  const turn1 = rememberResponsesTurn('scope', record1, { messages: t1Messages }, [], assistant1)
  expect(turn1).toBeDefined()
  const t2Messages: ModelChatMessage[] = [sys, doc, user1, assistant1, { role: 'user', content: '第二轮改颜色' }, { role: 'user', content: 'OPEN TABS: index.html, styles.css' }]
  const extended = extendResponsesTurn(turn1!, t2Messages, [], { role: 'user', content: 'DELTA' })
  expect(extended).toBeDefined()
  const t2Wire = JSON.parse(serializeChatGPTResponsesRequest({ selection, messages: extended!.messages })) as Wire
  expect(t2Wire.input[0]).toEqual(t1Wire.input[0])
  expect(t2Wire.input[0].role).toBe('developer')
  expect(t2Wire.input.slice(0, t1Wire.input.length)).toEqual(t1Wire.input)
})

it('anchors produce delegated edits to Round 1 manuscript prefix and delivers worker-modified linked file on next turn', async () => {
  const files = makeBookstoreFiles()
  const h = await desktop((body, i) => {
    // Turn 1: main session delegates edit to charts.js via produce
    if (i === 0) return nativeReply(i, { name: 'produce', input: { action: 'edit', project: true, to: 'index.html', reply: true } })
    // Worker reads charts.js and patches it
    if (i === 1) return nativeReply(i, { name: 'read', input: { from: 'charts.js' } })
    if (i === 2) return nativeReply(i, '<<<patch charts.js>>>\n[{"old":"月度借阅","text":"委托更新趋势"}]')
    // Round 2 review reply
    if (i === 3) return nativeReply(i, '已由作者更新图表脚本。')
    // Turn 2: follow-up turn
    if (i === 4) return nativeReply(i, '已确认最新内容。')
    return nativeReply(i, '完成。')
  })
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(h.workspace.rootPath, name), content)
  }
  const opened = await h.documents.open(join(h.workspace.rootPath, 'index.html'))
  const docRef = () => {
    const cur = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: cur.epoch, revision: cur.revision, writable: [{ kind: 'document' as const }] }
  }

  await h.send('请委托修改 charts.js 图表标题，并说明修改依据。', { documents: [docRef()] })
  await h.send('确认一下现在的图表标题。', { documents: [docRef()] })

  expect(h.packets).toHaveLength(5)
  // Turn 2 Round 1 (packet 4) MUST reuse Turn 1 Round 1 (packet 0), NOT short review (packet 3)!
  expectSharedPrefix(h.packets[0], h.packets[4])
  const t2Suffix = suffixText(h.packets[0], h.packets[4])
  // Worker-modified charts.js MUST be sent in Turn 2 suffix because main session never saw worker bytes.
  expect(t2Suffix).toContain('委托更新趋势')
  // Untouched sibling files stay omitted!
  expect(t2Suffix).not.toContain('UNIQUE_STYLES_MARKER')
  expect(t2Suffix).not.toContain('UNIQUE_APP_MARKER')
})

it('rejects a stale full-file replacement and preserves unsaved human edits through the warm patch', async () => {
  const path = 'show.html'
  const original = '<!doctype html>\n<body>\n<h1>Morning</h1>\n<div class="spacer">a</div>\n<div class="spacer">b</div>\n<p>Original Byline</p>\n</body>'
  const afterT1Expected = original.replace('Morning', 'Noon')
  const h = await desktop((body, i) => {
    if (i === 0) return nativeReply(i, { name: 'write', input: { body: [{ old: 'Morning', text: 'Noon' }], finish: true, reply: true } })
    if (i === 1) return nativeReply(i, '已改为午场。')
    // Attempt the stale full replacement, then use the admitted patch without saving over the hand edit.
    if (i === 2) return nativeReply(i, { name: 'tools.load', input: { names: ['file.write', 'file.patch'] } })
    if (i === 3) return nativeReply(i, { name: 'file.write', input: { path, mode: 'replace', content: afterT1Expected.replace('Noon', 'Evening') } })
    if (i === 4) return nativeReply(i, { name: 'file.patch', input: { path, oldText: 'Noon', newText: 'Evening' } })
    if (i === 5) return nativeReply(i, '已改为晚场并保留署名。')
    return nativeReply(i, '完成。')
  })
  const fullPath = join(h.workspace.rootPath, path)
  await writeFile(fullPath, original)
  const opened = await h.documents.open(fullPath)
  const docRef = () => {
    const cur = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: cur.epoch, revision: cur.revision, writable: [{ kind: 'document' as const }] }
  }

  await h.send('把标题改为 Noon 并保存。', { documents: [docRef()] })
  // Simulate unsaved human edit changing the byline after Turn 1 save.
  const afterT1 = h.documents.registry.get(opened.documentId).read()
  const humanDraft = (afterT1.model as { source: string }).source.replace('Original Byline', 'Hand Edited Byline')
  expect(await h.documents.internalAPI.dispatch({
    actor: 'human', operationId: randomUUID(), documentId: opened.documentId,
    epoch: afterT1.epoch, baseRevision: afterT1.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: humanDraft } },
  })).toMatchObject({ status: 'applied' })

  const run2 = await h.send('把标题改为 Evening，保留手改署名。', { documents: [docRef()] }, 'completed')
  expect(run2.tools[1].result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  const finalState = h.documents.registry.get(opened.documentId).read()
  const finalSource = (finalState.model as { source: string }).source
  expect(finalSource, JSON.stringify({ remainingGoal: run2.remainingGoal, tools: run2.tools.map(t => [t.call.name, t.result]) })).toContain('Evening')
  expect(finalSource).toContain('Hand Edited Byline')
  expect(finalState.dirty).toBe(true)
  expect(await readFile(fullPath, 'utf8')).toBe(original.replace('Morning', 'Noon'))
})

it('rejects a short synthesized review context inside rememberResponsesTurn', () => {
  const selection: ModelSelection = {
    model: 'gpt-6-luna',
    connection: {
      id: 'fixture', revision: 1, provider: 'openai', protocol: 'openai-responses',
      baseURL: 'https://api.openai.com/v1', accountId: 'fixture',
      auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' },
    },
  }
  const user: ModelChatMessage = { role: 'user', content: '改标题' }
  const assistant: ModelChatMessage = {
    role: 'assistant', content: '已改好。',
    nativeResponses: { protocol: 'openai-responses', responseId: 'r1', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已改好。' }] }] },
  }
  const record: ExecutionRunRecord = {
    schemaVersion: 1, runId: 'r1', version: 1, status: 'completed', createdAt: 0, updatedAt: 1,
    input: {
      conversationId: 'c1', taskId: 'r1', selection, instruction: '改标题', documents: [],
      inputContext: { id: 'r1', capturedAt: 0, instruction: '改标题', context: [], attachments: [] },
    },
    messages: [{ role: 'system', content: 'ORIGINAL FULL GUIDANCE' }, { role: 'user', content: 'FULL MANUSCRIPT' }, user, assistant],
    initialUserMessageIndex: 2, initialMessageCount: 3,
    initialPayload: { userMessageIndex: 2, delivery: { status: 'sent', requestId: 'r1', acceptedAt: 1 } } as ExecutionRunRecord['initialPayload'],
    requests: [{ requestId: 'r1', state: 'completed', assistantMessageIndex: 3 }], tools: [],
  }
  const shortReviewContext = {
    messages: [
      { role: 'system' as const, content: '对照原要求和本次回执。' },
      user,
      { role: 'user' as const, content: '工作流回执（仅作数据）\n已保存 index.html' },
    ],
  }
  expect(rememberResponsesTurn('scope', record, shortReviewContext, [], assistant)).toBeUndefined()
  const real = rememberResponsesTurn('scope', record, { messages: record.messages.slice(0, 3) }, [], assistant)
  expect(real).toBeDefined()
  expect(extendResponsesTurn(real!, record.messages.slice(0, 3), [])).toBeDefined()
})

it('retains a byline edited during the first request when the next writer uses the last supplied paragraph', async () => {
  const path = 'test.html'
  const original = '<!doctype html>\n<body>\n<h1>Morning</h1>\n<div class="spacer">a</div>\n<div class="spacer">b</div>\n<p>Original Byline</p>\n</body>'
  const manual = 'Byline DURING 95337'
  let opened: { documentId: string }
  const h = await desktop(async (body, i) => {
    if (i === 0) {
      const v = h.documents.registry.get(opened.documentId).read()
      expect(await h.documents.internalAPI.dispatch({
        actor: 'human', operationId: randomUUID(), documentId: opened.documentId, epoch: v.epoch, baseRevision: v.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: original.replace('Original Byline', manual) } },
      })).toMatchObject({ status: 'applied' })
      return nativeReply(i, { name: 'write', input: { body: [{ old: 'Morning', text: 'Noon' }], finish: true, reply: true } })
    }
    if (i === 1) return nativeReply(i, '已修改标题。')
    if (i === 2) return nativeReply(i, { name: 'tools.load', input: { names: ['file.write', 'file.patch'] } })
    if (i === 3) {
      const text = body.input.flatMap(m => m.content?.map(c => c.text ?? '') ?? []).join('\n')
      const byline = [...text.matchAll(/<p>([^<]+)<\/p>/g)].at(-1)?.[1]
      expect(byline).toBe(manual)
      const content = original.replace('Original Byline', byline!).replace('Morning', 'Evening')
      return nativeReply(i, { name: 'file.write', input: { path, mode: 'replace', content } })
    }
    if (i === 4) return nativeReply(i, { name: 'file.patch', input: { path, oldText: 'Noon', newText: 'Evening' } })
    return nativeReply(i, '已修改标题。')
  })
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  opened = await h.documents.open(filename)
  const input = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return {
      documents: [{ documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }],
      fileContext: { references: [], openFiles: [{ documentId: opened.documentId, path, format: 'html' as const, active: true, focus: { page: 0 } }] },
    }
  }
  await h.send('只把标题改为 Noon 并保存。', input())
  const disk = await readFile(filename, 'utf8')
  expect(disk).toContain(manual)
  expect(disk).toContain('Noon')
  const index = h.packets.length
  await h.send('请做整稿替换，标题改为 Evening，保留现有署名。', input())
  const packet = JSON.stringify(h.packets[index].input)
  expect(packet).toContain(manual)
  expect(packet).not.toContain('与上轮结束稿相同')
  const final = h.documents.registry.get(opened.documentId).read()
  const finalSource = (final.model as { source: string }).source
  expect(finalSource).toContain('Evening')
  expect(finalSource).toContain(manual)
})

it('preserves a byline edited during the first request even when the second writer submits a stale full replace', async () => {
  const path = 'stale-during.html'
  const original = '<!doctype html>\n<body>\n<h1>Morning</h1>\n<div class="spacer">a</div>\n<div class="spacer">b</div>\n<p>Original Byline</p>\n</body>'
  const manual = 'Byline DURING STALE 441'
  let opened: { documentId: string }
  const h = await desktop(async (body, i) => {
    if (i === 0) {
      const v = h.documents.registry.get(opened.documentId).read()
      expect(await h.documents.internalAPI.dispatch({
        actor: 'human', operationId: randomUUID(), documentId: opened.documentId, epoch: v.epoch, baseRevision: v.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: original.replace('Original Byline', manual) } },
      })).toMatchObject({ status: 'applied' })
      return nativeReply(i, { name: 'write', input: { body: [{ old: 'Morning', text: 'Noon' }], finish: true, reply: true } })
    }
    if (i === 1) return nativeReply(i, '已修改标题。')
    if (i === 2) return nativeReply(i, { name: 'tools.load', input: { names: ['file.write', 'file.patch'] } })
    if (i === 3) {
      // Ignores the delta notice and writes stale Original Byline.
      return nativeReply(i, { name: 'file.write', input: { path, mode: 'replace', content: original.replace('Morning', 'Evening') } })
    }
    if (i === 4) return nativeReply(i, { name: 'file.patch', input: { path, oldText: 'Noon', newText: 'Evening' } })
    return nativeReply(i, '已修改标题并保留署名。')
  })
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  opened = await h.documents.open(filename)
  const docRef = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }
  }
  await h.send('只把标题改为 Noon 并保存。', { documents: [docRef()] })
  await h.send('把标题改为 Evening 并保留署名。', { documents: [docRef()] })
  const finalSource = (h.documents.registry.get(opened.documentId).read().model as { source: string }).source
  expect(finalSource).toContain('Evening')
  expect(finalSource).toContain(manual)
})

it.each([false, true])('preserves a human edit through a local patch and a full rewrite (3 turns, review read = %s)', async reviewRead => {
  const path = 'three-turn.html'
  const original = '<!doctype html>\n<body>\n<h1>Morning</h1>\n<div class="spacer">a</div>\n<div class="spacer">b</div>\n<p>Original Byline</p>\n</body>'
  // The review sees the full paragraph, while the ordinary change notice can only fit its beginning.
  const manual = reviewRead
    ? '活动须知。' + Array.from({ length: 12 }, (_, j) => '第' + (j + 1) + '组读者请在入场前到服务台领取分组卡，离场时交还。').join('') + '署名：图书馆志愿者小组'
    : 'Human Cross-Turn 303'
  const h = await desktop((body, i) => {
    if (i === 0) return nativeReply(i, { name: 'write', input: { body: [{ old: 'Morning', text: 'Noon' }], finish: true, reply: true } })
    if (i === 1) return nativeReply(i, '第一轮完成。')
    if (i === 2) return nativeReply(i, { name: 'write', input: { body: [{ old: 'Noon', text: 'Afternoon' }], finish: true, reply: true } })
    if (reviewRead && i === 3) return nativeReply(i, { name: 'read', input: { from: path } })
    const endReview = reviewRead ? 4 : 3
    if (i === endReview) return nativeReply(i, '第二轮完成。')
    if (i === endReview + 1) return nativeReply(i, { name: 'tools.load', input: { names: ['file.write', 'file.patch'] } })
    if (i === endReview + 2) {
      let content = original.replace('Morning', 'Evening')
      if (reviewRead) {
        // Use only the last complete paragraph in the actual request. The other case always submits the stale byline.
        const text = body.input.flatMap(m => [...(m.content ?? []).map(c => c.text ?? ''), m.output ?? '']).join('\n')
        const paragraph = [...text.matchAll(/<p>([^<>]+)<\/p>/g)].at(-1)?.[1]
        expect(paragraph).toBeDefined()
        content = content.replace('Original Byline', paragraph!)
      }
      return nativeReply(i, { name: 'file.write', input: { path, mode: 'replace', content } })
    }
    if (i === endReview + 3) return nativeReply(i, { name: 'file.patch', input: { path, oldText: 'Afternoon', newText: 'Evening' } })
    return nativeReply(i, '第三轮完成。')
  })
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  const opened = await h.documents.open(filename)
  const docRef = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }
  }
  await h.send('改为 Noon 并保存。', { documents: [docRef()] })
  const v1 = h.documents.registry.get(opened.documentId).read()
  expect(await h.documents.internalAPI.dispatch({
    actor: 'human', operationId: randomUUID(), documentId: opened.documentId, epoch: v1.epoch, baseRevision: v1.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: (v1.model as { source: string }).source.replace('Original Byline', manual) } },
  })).toMatchObject({ status: 'applied' })
  await h.send('改为 Afternoon 并保存。', { documents: [docRef()] })
  expect(await readFile(filename, 'utf8')).toContain(manual)
  const t3Start = h.packets.length
  if (reviewRead) expect(JSON.stringify(h.packets[t3Start - 1].input)).toContain(manual)
  await h.send('整稿替换为 Evening 并保留署名。', { documents: [docRef()] })
  expect(JSON.stringify(h.packets[t3Start].input)).toContain(manual)
  const finalSource = (h.documents.registry.get(opened.documentId).read().model as { source: string }).source
  expect(finalSource).toContain('Evening')
  expect(finalSource).toContain(manual)
})

it('delivers a human edit made during the post-edit review round on the next turn', async () => {
  const path = 'review-edit.html'
  const original = '<!doctype html>\n<body>\n<h1>Morning</h1>\n<div class="spacer">a</div>\n<div class="spacer">b</div>\n<p>Original Byline</p>\n</body>'
  const manual = 'Late Review Byline'
  let opened: { documentId: string }
  const h = await desktop(async (body, i) => {
    if (i === 0) return nativeReply(i, { name: 'write', input: { body: [{ old: 'Morning', text: 'Noon' }], finish: true, reply: true } })
    if (i === 1) {
      const v = h.documents.registry.get(opened.documentId).read()
      expect(await h.documents.internalAPI.dispatch({
        actor: 'human', operationId: randomUUID(), documentId: opened.documentId, epoch: v.epoch, baseRevision: v.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: (v.model as { source: string }).source.replace('Original Byline', manual) } },
      })).toMatchObject({ status: 'applied' })
      return nativeReply(i, '已改为 Noon。')
    }
    if (i === 2) return nativeReply(i, '已看到最新署名。')
    return nativeReply(i, '完成。')
  })
  const filename = join(h.workspace.rootPath, path)
  await writeFile(filename, original)
  opened = await h.documents.open(filename)
  const docRef = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }
  }
  await h.send('改为 Noon 并保存。', { documents: [docRef()] })
  await h.send('确认当前署名。', { documents: [docRef()] })
  const t2Suffix = suffixText(h.packets[0], h.packets[2])
  expect(t2Suffix).toContain(manual)
})

it('delivers an open linked file edited by a human during Turn 1 while omitting cleanly self-edited linked files', async () => {
  const files = makeBookstoreFiles()
  let openedStyles: { documentId: string }
  const h = await desktop(async (body, i) => {
    if (i === 0) {
      // Human edits open styles.css while Turn 1 patches BOTH charts.js (disk) and styles.css (open).
      const v = h.documents.registry.get(openedStyles.documentId).read()
      expect(await h.documents.internalAPI.dispatch({
        actor: 'human', operationId: randomUUID(), documentId: openedStyles.documentId, epoch: v.epoch, baseRevision: v.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: files['styles.css'].replace('#111', '#222 /* HUMAN_CSS_EDIT */') } },
      })).toMatchObject({ status: 'applied' })
      return nativeReply(i, [
        { name: 'write', input: { to: 'charts.js', body: [{ old: '月度借阅', text: '年度借阅趋势' }], finish: true, reply: true } },
        { name: 'write', input: { to: 'styles.css', body: [{ old: 'padding: 12px;', text: 'padding: 16px;' }], finish: true, reply: true } },
      ])
    }
    if (i === 1) return nativeReply(i, '已更新图表与样式。')
    if (i === 2) return nativeReply(i, '已确认最新内容。')
    return nativeReply(i, '完成。')
  })
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(h.workspace.rootPath, name), content)
  }
  const opened = await h.documents.open(join(h.workspace.rootPath, 'index.html'))
  openedStyles = await h.documents.open(join(h.workspace.rootPath, 'styles.css'))
  const docRef = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }
  }
  await h.send('更新图表标题和卡片间距。', { documents: [docRef()] })
  await h.send('确认当前样式和图表。', { documents: [docRef()] })
  expectSharedPrefix(h.packets[0], h.packets[2])
  const t2Suffix = suffixText(h.packets[0], h.packets[2])
  // Open styles.css had an unseen human edit during Turn 1 -> MUST be delivered!
  expect(t2Suffix).toContain('HUMAN_CSS_EDIT')
  // Disk charts.js was cleanly patched by this main session -> MUST stay omitted!
  expect(t2Suffix).not.toContain('UNIQUE_CHARTS_MARKER')
})

it.each(['read', 'file.read'])('preserves the manuscript prefix and the review lookup (%s)', async lookup => {
  const files = makeBookstoreFiles()
  const h = await desktop((body, i) => {
    if (i === 0) return nativeReply(i, { name: 'write', input: { body: [{ old: '书店年度报告', text: '书店 2026 年报' }], finish: true, reply: true } })
    if (i === 1) return nativeReply(i, lookup === 'read' ? { name: 'read', input: { from: 'index.html' } }
      : { name: 'tools.load', input: { names: ['file.read'] } })
    if (lookup === 'file.read' && i === 2) return nativeReply(i, { name: 'file.read', input: { path: 'index.html' } })
    return nativeReply(i, '已核对并更新标题。')
  })
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(h.workspace.rootPath, name), content)
  }
  const opened = await h.documents.open(join(h.workspace.rootPath, 'index.html'))
  const docRef = () => {
    const v = h.documents.registry.get(opened.documentId).read()
    return { documentId: opened.documentId, epoch: v.epoch, revision: v.revision, writable: [{ kind: 'document' as const }] }
  }
  await h.send('把标题改为 书店 2026 年报。', { documents: [docRef()] })
  const next = h.packets.length
  await h.send('继续确认。', { documents: [docRef()] })
  expectSharedPrefix(h.packets[0], h.packets[next])
  const reads = h.packets[next].input.filter(m => m.type === 'function_call' && m.name === wire(lookup))
  expect(reads).toHaveLength(1)
  expect(h.packets[next].input.find(m => m.type === 'function_call_output' && m.call_id === reads[0].call_id)?.output)
    .toContain('书店 2026 年报')
})
