// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { singleHtmlTextReference, splitComposerReferences } from '../../src/renderer/workbench/composerReferences'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'
import { isOrdinaryReply } from '../../src/main/workbench/execution/ordinaryReply'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../src/shared/workbench/executionEvents'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'

type RequestBody = { messages: ModelChatMessage[]; tools?: { function: { name: string } }[] }
function respond(reply: string | { name: 'file.read' | 'file.write' | 'file.list' | 'context.read' | 'file.patch' | 'tools.load' | 'skills.list' | 'skills.read' | 'material.read' | 'office.inspect'; input: object }) {
  const content = typeof reply === 'string' ? { content: reply } : { tool_calls: [{ index: 0, id: 'read', type: 'function',
    function: { name: modelToolWireName(reply.name), arguments: JSON.stringify(reply.input) } }] }
  const chunk = { id: randomUUID(), model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', ...content },
    finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

async function fixture(replies: Parameters<typeof respond>[0][], tools: 'supported' | 'unsupported' = 'supported',
  beforeReply?: (turn: number) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-reply-'))
  const documents = new DocumentHostService(join(root, 'documents'))
  const settings = new ExecutionSettingsStore({ directory: join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value).toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' }, capabilities: { tools, stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'fixture' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const requests: RequestBody[] = []
  const service = new ExecutionDesktopService({ directory: join(root, 'desktop'), documents, settings,
    delegation: new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies') }),
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)))
      await beforeReply?.(requests.length)
      return respond(replies[requests.length - 1] ?? '意外的额外请求')
    } })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const send = async (text: string, extra: Partial<ExecutionSendInput> = {}) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const result = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    expect(result.run?.runId, result.submission.failure?.message).toBeTruthy()
    const run = await service.engine.wait(result.run!.runId)
    expect(run.status, run.failure?.message).toBe('completed')
    return run
  }
  return { requests, service, workspace, send, documents }
}

async function selectedNotice(documents: DocumentHostService) {
  const original = '请按原定时间到校。'
  const source = `<!doctype html><html><body><h1>${original}</h1><p>教职工专用入口</p></body></html>`
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '通知.html')
  const { documentId, epoch, revision } = session.read()
  const from = source.indexOf(original)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'title', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', baseline: original, textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0 }] }, overrides: {} },
    source: { from, to: from + original.length } }
  const page = { documentId, epoch, revision, pinned: false, writable: [{ kind: 'document' as const }] }
  const references = splitComposerReferences([{ ...page, selection: [target] }])
  const direct: Partial<ExecutionSendInput> = { documents: [singleHtmlTextReference(references)!], directOutput: 'text',
    contentOutput: { kind: 'content', documentId, target }, fileContext: undefined }
  return { original, source, session, references, direct }
}

it('sends just the ordinary first message to a tool-capable API', async () => {
  const text = '请给我做一个《雨天的十分钟》的互动网页，读者能选择不同结局。'
  const { send, requests } = await fixture(['<!doctype html><html><body><h1>雨天的十分钟</h1><button onclick="this.hidden=true">读便签</button></body></html>'])
  const run = await send(text)
  expect(run.input.directOutput).toBeUndefined()
  expect(requests).toHaveLength(1)
  const [{ tools, messages }] = requests
  process.stdout.write('ORDINARY_API ' + JSON.stringify({ text, requests: requests.length, tools: tools?.map(t => t.function.name) ?? [],
    toolBytes: tools ? Buffer.byteLength(JSON.stringify(tools)) : 0, wireKeys: Object.keys(requests[0]!),
    messageRoles: messages.map(m => m.role), automatic: run.initialPayload?.automaticContext.map(m => [m.provenance.id, m.serializedBytes]),
    serializedBytes: run.requests[0]?.payload?.serializedBytes }) + '\n')
  expect(tools).toBeUndefined()
  expect(messages).toEqual([{ role: 'user', content: [{ type: 'text', text }] }])
  expect(run.initialPayload).toMatchObject({ automaticContext: [], tools: [], userMessageIndex: 0 })
  expect(isOrdinaryReply(run.input, run)).toBe(true)
})

it('answers a question about the selected HTML sentence without editing the notice or sending the rest of the page', async () => {
  const text = '这句话对家长来说清楚吗？'
  const answer = '“原定时间”不够明确，建议写出具体的到校时间。'
  const { send, requests, documents } = await fixture([answer])
  const { original, source, session, references } = await selectedNotice(documents)
  const run = await send(text, { documents: references })
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  const messages = JSON.stringify(requests[0].messages)
  expect(messages).toContain(text)
  expect(messages).toContain(original)
  expect(messages).not.toMatch(/教职工专用入口|html-author-field|authorKey|documentId/)
  expect(executionFinalReply(run)).toBe(answer)
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
})

it.each(['请只将选中场次的实际容量改到 19，保留其他内容。', '选中场次的实际容量改为19，其他不动。', '能把选中场次的容量改为19吗？', '只读，检查当前网页'])(
  'keeps the sending control behind a repeated script-generated label and reads its current source (%s)', async instruction => {
  const { send, requests, workspace, documents } = await fixture([{ name: 'file.read', input: { path: 'map.html' } },
    { name: 'file.patch', input: { path: 'map.html', oldText: 'a:20', newText: 'a:19' } }, '已改。'])
  const path = join(workspace.rootPath, 'map.html')
  const source = '<body><button data-location="a"></button><button data-location="b"></button>'
    + '<script>const limits={a:20,b:20};for(const el of document.querySelectorAll("button"))el.textContent="工坊"</script></body>'
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'local',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '工坊', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'button', index: 0, attributes: { 'data-location': 'a' } }] } } }
  const run = await send(instruction, {
    documents: splitComposerReferences([{ documentId, epoch, revision, writable: [{ kind: 'document' }], selection: [target] }]),
  })
  expect(String(requests[0].messages[1].content)).toContain('"data-location":"a"')
  if (instruction === '只读，检查当前网页') {
    expect(run.tools[0]?.result).toMatchObject({ kind: 'read', data: { text: source } })
    expect(requests[0].tools?.map(t => t.function.name)).not.toContain(modelToolWireName('file.patch'))
    expect(documents.registry.get(documentId).read()).toMatchObject({ revision, dirty: false, model: { source } })
    return
  }
  expect(requests[0].tools?.map(t => t.function.name)).toContain(modelToolWireName('file.patch'))
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: source.replace('a:20', 'a:19') } })
})

it('offers the selected record from the current script for a direct edit without sending the whole page', async () => {
  const oldText = 'alto: {title:"导览",duration:45}'
  const newText = oldText.replace('45', '35')
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.patch', input: { path: 'audio.html', oldText, newText } }, '已改。'])
  const path = join(workspace.rootPath, 'audio.html')
  const source = '<body><button data-channel="alto"><span>导览</span></button>'
    + '<script>const audio = {bass: {title:"导览",duration:45},' + oldText + '}; play(audio)</script></body>'
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'local',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '导览', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'button', index: 0, attributes: { 'data-channel': 'alto' } }, { tag: 'span', index: 0 }] } } }
  await send('这条音轨改成35秒', {
    documents: splitComposerReferences([{ documentId, epoch, revision, writable: [{ kind: 'document' }], selection: [target] }]),
  })
  const first = String(requests[0].messages[1].content)
  expect(first).toContain(JSON.stringify(oldText))
  expect(first).not.toMatch(/bass|play\(audio\)/)
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: source.replace(oldText, newText) } })
})

it.each([
  { suffix: '给我一个未保存的草稿。', permission: 'workspace' as const, receive: true, followUp: true },
  { suffix: '只在回复中给我源码。', permission: 'workspace' as const, receive: false },
  { suffix: '先给我方案，等我确认后再生成网页。', permission: 'workspace' as const, receive: false },
  { suffix: '等我确认后\n再改。', permission: 'workspace' as const, receive: false },
  { suffix: '先只给我方案，暂时不要创建草稿。', permission: 'workspace' as const, receive: false },
  { suffix: '等我确认后再保存。', permission: 'workspace' as const, receive: true },
  { suffix: '给我一个未保存的草稿。', permission: 'read-only' as const, receive: false },
])('receives a page from a referenced Office sheet within the requested destination and permission ($permission $suffix)',
  async ({ suffix, permission, receive, followUp }) => {
  const page = '<!doctype html><html><body><input value="475" type="number" oninput="total.value=this.value"><output id="total">475</output></body></html>'
  const name = '清单.xlsx'
  const patch = { target: '', oldText: 'value="475"', newText: 'value="500"' }
  const { send, requests, documents, workspace } = await fixture([
    { name: 'office.inspect', input: { path: name } }, '可以在页面里直接修改。\n```html\n' + page + '\n```',
    { name: 'file.patch', input: patch }, '已改网页。'
  ], 'supported', async turn => {
    if (turn !== 3) return
    const message = String(requests[2].messages[1].content)
    const [doc] = JSON.parse(message.slice(message.indexOf('[')))
    patch.target = doc.target
  })
  const path = join(workspace.rootPath, name), office = new OfficeFileService(documents)
  documents.tools.configureHostServices({ office: { execute: async ({ grant, name, input, operationId, assertActive }) => {
    const access = grant.fileAccess!
    const result = await documents.agentFiles.executeOffice({ runId: grant.runId, workspaceRoot: access.workspaceRoot!,
      permission: access.permission, assertActive }, name, input, operationId)
    return { kind: 'read', data: result.data }
  } } })
  const book = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '费用', rows: [[375]] }] })
  await writeFile(path, book.bytes)
  await office.edit(await office.bindWorking(path, true), { operation: 'edit', format: 'xlsx',
    edits: [{ sheet: '费用', cell: 'A1', value: 475 }] }, { actor: 'human' })
  const draft = await office.bindWorking(path), focus = { sheet: '费用', range: 'A1' }
  const fileContext = { openFiles: [{ ...draft, format: 'xlsx', active: true, focus }],
    references: [{ ...draft, scope: 'range' as const, focus, pinned: true }] }
  await send('请根据这份表格做一页能修改费用、自动计算合计的互动网页，' + suffix, { permission, fileContext })
  expect(requests).toHaveLength(2)
  expect(String(requests[1].messages.find(m => m.role === 'tool')?.content)).toContain('475')
  expect(await office.bindWorking(path)).toEqual(draft)
  expect(documents.registry.list()).toMatchObject(receive ? [{ dirty: true, model: { source: page } }] : [])
  if (!followUp) return
  const [{ documentId, epoch, revision }] = documents.registry.list()
  await send('只把网页里的默认金额改为500元，原表不动。', { fileContext,
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests[2].tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(
    ['office.inspect', 'file.patch'].map(name => modelToolWireName(name))))
  expect(documents.registry.get(documentId).read().model).toMatchObject({ source: page.replace(patch.oldText, patch.newText) })
  expect(await office.bindWorking(path)).toEqual(draft)
})

it('keeps the full current page and its history available without a workflow during local changes', async () => {
  const page = '<!doctype html><html><body><button>溪边线 9 席</button></body></html>'
  const { send, requests, workspace, documents } = await fixture(['可以。', { name: 'file.read', input: { path: 'index.html' } },
    { name: 'file.patch', input: { path: 'index.html', oldText: '9 席', newText: '4 席' } }, '已改。'])
  await send('记住溪边线保留报名按钮。')
  const path = join(workspace.rootPath, 'index.html')
  await writeFile(path, page)
  const { documentId, epoch, revision } = await documents.open(path)
  await send('将名额改成四席。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(1)) {
    const names = request.tools!.map(tool => tool.function.name)
    expect(names).toEqual(expect.arrayContaining(['file.read', 'file.patch', 'tools.load', 'context.read'].map(modelToolWireName)))
    expect(names).not.toContain('workflow')
    expect(JSON.stringify(request.messages)).toContain('溪边线保留报名按钮')
  }
  expect(JSON.stringify(requests[2].messages)).toContain('溪边线 9 席')
  expect(documents.registry.get(documentId).read().model).toMatchObject({ source: page.replace('9 席', '4 席') })
})

it('receives saved edits on the first ordinary HTML read and keeps explicit raw reads available', async () => {
  const page = '<!doctype html><html><head></head><body><p>出发</p><script>const n=3</script></body></html>'
  const image = { alt: '插画', width: 80, side: 'left' as const, src: 'data:image/png;base64,AA==' }
  const raw = patchHtmlAuthoringRecords(page, {
    heading: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], baseline: '出发' },
      overrides: { text: '启程', inlineImage: image } },
  })
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.read', input: { path: 'guide.html', limit: 64000 } },
    { name: 'file.read', input: { path: 'guide.html', view: 'raw', limit: 900 } }, '已读。'])
  const path = join(workspace.rootPath, 'guide.html')
  await writeFile(path, raw)
  const { documentId, epoch, revision } = await documents.open(path)
  await send('核对这个网页的出发条件。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const latest = (index: number) => JSON.parse(String(requests[index].messages.filter(m => m.role === 'tool').at(-1)?.content)).data
  const author = latest(1)
  expect(author).toMatchObject({ text: page, truncated: false, view: 'author',
    authoring: { edits: [{ text: '启程', inlineImage: { alt: '插画', width: 80, side: 'left' } }] } })
  expect(JSON.stringify(requests[1].messages)).not.toContain(image.src)
  expect(latest(2)).toMatchObject({ version: author.version, view: 'raw', text: raw.slice(0, 900), truncated: true })
})

it('delivers the requested author page once while keeping default file reads and history compact', async () => {
  const page = '<!doctype html><html><body>' + '道具'.repeat(12500) + '<script>const limits=[6,4]</script></body></html>'
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.read', input: { path: 'show.html', view: 'author', limit: 64000 } },
    { name: 'file.read', input: { path: 'notes.txt' } }, '已读。'])
  const path = join(workspace.rootPath, 'show.html')
  await writeFile(path, page)
  await writeFile(join(workspace.rootPath, 'notes.txt'), '甲'.repeat(9000))
  const { documentId, epoch, revision } = await documents.open(path)
  await send('对照当前网页和 notes.txt 查看装箱限制。', { documents: [{ documentId, epoch, revision, writable: [] }] })
  const output = (index: number) => requests[index].messages.filter(message => message.role === 'tool')
    .map(message => JSON.parse(String(message.content)))
  expect(output(1)).toMatchObject([{ kind: 'read', data: { text: page, view: 'author', truncated: false } }])
  const [prior, current] = output(2)
  expect(prior.modelDelivery).toMatchObject({ complete: false, source: { sourceId: expect.stringContaining(':tool:') } })
  expect(current.modelDelivery).toMatchObject({ complete: false })
  expect(current.data.nextCursor).toBeTruthy()
})

it.each(['x'.repeat(9500), '落叶'.repeat(11000)])('keeps one requested author source across consecutive local edits (%#)', async filler => {
  const page = '<!doctype html><html><body>安静区' + filler
    + '<script>const closingHour = 20; const lastEntry = 19</script></body></html>'
  const file = 'garden.html'
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.read', input: { path: file, limit: 64000 } },
    { name: 'file.patch', input: { path: file, oldText: '安静区', newText: '静园' } },
    { name: 'file.patch', input: { path: file, oldText: 'closingHour = 20', newText: 'closingHour = 21' } },
    { name: 'file.read', input: { path: 'notes.txt' } }, '已改。'])
  const path = join(workspace.rootPath, file)
  await writeFile(path, page)
  await writeFile(join(workspace.rootPath, 'notes.txt'), '最后入园时间待定')
  const { documentId, epoch, revision } = await documents.open(path)
  await send('把安静区改名为静园，闭园推迟一小时，再读 notes.txt。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const outputs = (turn: number) => requests[turn].messages.filter(m => m.role === 'tool')
    .map(m => JSON.parse(String(m.content)))
  const [base] = outputs(1)
  expect(base.data.text).toBe(page)
  expect(outputs(2)[0]).toEqual(base)
  const [original, title, rule] = outputs(3)
  expect(original).toEqual(base)
  expect(title.data.beforeVersion).toBe(base.data.version)
  expect(rule.data.beforeVersion).toBe(title.data.afterVersion)
  // The smaller page uses the normal history excerpt, which includes its tail.
  const [retired] = outputs(4)
  expect(retired.archivedContext).toBeTruthy()
  expect(retired.data?.text).toBeUndefined()
  expect(JSON.stringify(requests[4].messages)).not.toContain(filler)
})

it('keeps same-name attachment reads directly available while comparing with the current HTML page', async () => {
  const replies: Parameters<typeof respond>[0][] = [{ name: 'file.read', input: { path: 'night.html' } }]
  const { send, requests, workspace, documents, service } = await fixture(replies)
  const ids = new Set<string>()
  const unexpected = async (): Promise<never> => { throw new Error('Only text snapshots are expected') }
  documents.tools.configureHostServices({
    beginRun: async grant => { for (const id of grant.materialIds ?? []) ids.add(id) },
    materials: { readResource: unexpected,
      admit: async (_, sources) => { for (const id of sources) { await service.attachments.readSnapshot(id); ids.add(id) } },
      read: (runId, name, raw) => readRunMaterial(service.attachments, ids, runId, name, raw, unexpected) },
  })
  const path = join(workspace.rootPath, 'night.html')
  const disk = '<!doctype html><html><body><button>出发</button><button>候补</button></body></html>'
  const source = disk.replace('候补', '夜游预约确认')
  await writeFile(path, disk)
  const opened = await documents.open(path)
  await documents.internalAPI.dispatch({ documentId: opened.documentId, epoch: opened.epoch, baseRevision: opened.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const { documentId, epoch, revision } = documents.registry.get(opened.documentId).read()
  const attachments = await Promise.all(['名额23', '名额42'].map(async text => {
    const file = await service.attachments.receiveBytes({ name: '夜场人数.txt', bytes: Buffer.from(text), source: { kind: 'file' } })
    return { attachmentId: file.id, representationId: 'original-text', delivery: 'source' as const, role: 'reference' as const }
  }))
  for (const { attachmentId } of attachments) replies.push({ name: 'material.read', input: { attachmentId } })
  replies.push({ name: 'tools.load', input: { names: ['material.find'] } }, '比对完成。')
  await send('对照我附上的两份人数资料，第一份、第二份各是多少？再读当前网页，告诉我第二个按钮现在写的是什么。只读。', {
    attachments, documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const first = JSON.stringify(requests[0].messages)
  expect(first).toContain(attachments[0].attachmentId)
  expect(first.indexOf(attachments[1].attachmentId)).toBeGreaterThan(first.indexOf(attachments[0].attachmentId))
  expect(first).not.toMatch(/名额23|名额42/)
  for (const request of requests.slice(0, 4)) {
    const names = request.tools!.map(tool => tool.function.name)
    expect(names).toEqual(expect.arrayContaining(['file.read', 'material.read', 'tools.load'].map(modelToolWireName)))
    expect(names).not.toContain(modelToolWireName('material.find'))
    expect(names).not.toContain(modelToolWireName('workflow'))
  }
  expect(JSON.stringify(requests[1].messages.at(-1))).toContain('夜游预约确认')
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, revision, model: { source } })
  expect(await readFile(path, 'utf8')).toBe(disk)
  expect(JSON.stringify(requests[2].messages.at(-1))).toContain('名额23')
  expect(JSON.stringify(requests[3].messages.at(-1))).toContain('名额42')
  expect(requests[4].tools!.map(tool => tool.function.name)).toContain(modelToolWireName('material.find'))
})

it.each([{}, { families: [], names: [] }])('discovers and runs a professional catalog lookup without adding file write authority (%j)', async input => {
  const { send, requests, workspace, documents } = await fixture([{ name: 'tools.load', input },
    { name: 'tools.load', input: { names: ['skills.list', 'skills.read'] } }, { name: 'skills.list', input: {} },
    { name: 'skills.read', input: { skill: 'data-and-report', limit: 400 } }, '已查。'])
  documents.tools.configureHostServices({ skills: new BundledSkillService(bundledSkills) })
  const path = join(workspace.rootPath, 'notice.html')
  await writeFile(path, '<!doctype html><html><body>通知</body></html>')
  const { documentId, epoch, revision } = await documents.open(path)
  const run = await send('查一下本地有哪些数据分析方法，读开头即可。', { permission: 'read-only',
    documents: [{ documentId, epoch, revision, writable: [] }] })
  const names = requests.map(request => request.tools!.map(tool => tool.function.name))
  expect(names[0]).not.toContain(modelToolWireName('skills.list'))
  expect(JSON.stringify(requests[1].messages.at(-1))).toMatch(/skills/)
  expect(names[2]).toContain(modelToolWireName('skills.list'))
  expect(names[3]).toContain(modelToolWireName('skills.read'))
  expect(names.flat()).not.toContain(modelToolWireName('file.patch'))
  expect(run.tools.at(-1)?.result?.kind).toBe('read')
  expect(JSON.stringify(requests[3].messages.at(-1))).toContain('data-and-report')
  expect(JSON.stringify(requests[4].messages.at(-1))).toContain('SKILL.md')
})

it('can still read a requested workspace file when the same HTML sentence is selected', async () => {
  const { send, requests, documents, workspace } = await fixture([
    { name: 'file.read', input: { path: '排期.txt' } }, '应写明周六上午九点到校。'])
  const { references } = await selectedNotice(documents)
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六 09:00 到校。')
  const run = await send('请读取工作区的排期.txt，告诉我这句话里应该写几点到校？', { documents: references })
  expect(requests[0].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六 09:00 到校。' } } }])
  expect(JSON.stringify(requests[1].messages)).toContain('09:00')
})

it('continues selected HTML discussion in plain text and applies an authorized follow-up once across duplicate receipts', async () => {
  const advice = '请把到校时间写具体。', suggestion = '可以改成“周六上午九点”。', replacement = '请家长周六上午九点送孩子到校。'
  const { send, requests, documents } = await fixture([advice, suggestion, replacement])
  const { original, source, session, references, direct } = await selectedNotice(documents)
  await send('给这句话提点建议。', { documents: references })
  await send('帮我润色一下。', { documents: references })
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: advice })
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
  const text = '请按上一条建议改写，不要改变原意。', submissionId = randomUUID()
  const run = await send(text, { ...direct, submissionId })
  expect(requests[2].messages).toContainEqual({ role: 'assistant', content: suggestion })
  expect(requests[2].messages).not.toContainEqual({ role: 'assistant', content: advice })
  expect((await send(text, { ...direct, submissionId })).runId).toBe(run.runId)
  expect(requests).toHaveLength(3)
  for (const request of requests) {
    expect(request.tools).toBeUndefined()
    expect(JSON.stringify(request.messages)).not.toMatch(/教职工专用入口|html-author-field|文档权限|context\.read/)
  }
  expect(run.tools.map(tool => tool.call.name)).toEqual(['text.replace'])
  expect(session.read()).toMatchObject({ model: { source: source.replace(original, replacement) }, undoDepth: 1 })
})

it.each([['只举例，不要改原文。', '请家长送孩子到校。'], ['请改写。', '版本一：按时到校。\n版本二：请准时。']])(
  'retains a non-replacement selected HTML response without applying it (%s)', async (text, answer) => {
    const { send, requests, documents } = await fixture([answer])
    const { source, session, direct } = await selectedNotice(documents)
    const run = await send(text, direct)
    expect(requests[0].tools).toBeUndefined()
    expect(run.tools).toHaveLength(0)
    expect(executionFinalReply(run)).toBe(answer)
    expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
  })

it('keeps inline materials on a tool-free connection despite a namesake on disk and unrelated open tabs', async () => {
  const { service, send, requests, workspace } = await fixture(['报名人数是 23。'], 'unsupported')
  const text = '按附件 人数.txt 回答人数。'
  await writeFile(join(workspace.rootPath, '人数.txt'), '另一份材料')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  await send(text, { attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
    fileContext: { references: [], openFiles: [{ active: false, path: 'other.txt', format: 'txt' }] } })
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(requests[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text },
    { type: 'text', text: expect.stringContaining('报名人数为23') }] }])
  expect(JSON.stringify(requests)).not.toMatch(/other\.txt|attachmentId|material\.read|workspaceRoot/)
})

it.each(['查一下工作区里的排期，告诉我哪天开场。', '请读 ./排期.txt 再回答。'])('reads an identified root file at first submission (%s)', async text => {
  const { send, workspace, requests } = await fixture([{ name: 'file.read', input: { path: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '无关文件.txt'), '私人说明')
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  const run = await send(text, { permission: 'read-only' })
  expect(requests).toHaveLength(2)
  const names = requests[0].tools!.map(tool => tool.function.name)
  expect(names).toContain(modelToolWireName('file.read'))
  expect(names).not.toContain(modelToolWireName('file.write'))
  expect(names).not.toContain(modelToolWireName('workflow'))
  expect(JSON.stringify(requests[0].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[0].messages)).not.toMatch(/无关文件|私人说明|15:30/)
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
  expect(JSON.stringify(requests[1].messages)).toContain('15:30')
  expect(isOrdinaryReply(run.input, run)).toBe(false)
})

it.each(['对比 ./人数.txt 和附件 人数.txt。', '对比附件与工作区的人数.txt，说明人数区别。'])('distinguishes a workspace namesake (%s)', async text => {
  const { service, send, requests, workspace } = await fixture([
    { name: 'file.read', input: { path: '人数.txt' } }, '附件比磁盘多两人。'])
  await writeFile(join(workspace.rootPath, '人数.txt'), '原人数为21')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  await send(text, { permission: 'read-only',
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }] })
  expect(requests[0].tools?.map(tool => tool.function.name)).not.toContain(modelToolWireName('file.write'))
  const delivered = JSON.stringify(requests[1].messages)
  expect(delivered).toContain('原人数为21')
  expect(delivered).toContain('报名人数为23')
})

it.each(['./排期.txt', '工作区的排期.txt', '排期.txt'])('uses %s alongside inline material and receives one editable page', async path => {
  const page = '<!doctype html><html><body><h1>周六 15:30 开场</h1><p>报名人数为23</p></body></html>'
  const { service, send, requests, workspace, documents } = await fixture([
    { name: 'file.read', input: { path: '排期.txt' } }, page])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  await writeFile(join(workspace.rootPath, '人数.txt'), '另一份材料')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  const run = await send(`请读${path} 并结合附件 人数.txt 做一页含开场时间和报名人数的 HTML 通知。`, {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
  })
  expect(requests).toHaveLength(2)
  expect(requests[0].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
  expect(run.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
  const delivered = JSON.stringify(requests[1].messages)
  expect(delivered).toContain('报名人数为23')
  expect(delivered).toContain('周六开场，15:30。')
  expect(delivered).not.toContain('另一份材料')
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it.each(['请你在当前文件夹里自行试用计数页。', '请试用当前文件夹里的计数页。', '列出工作区中的全部文件。', '当前目录里有哪些文件？', '当前目录里有啥文件？',
  '你看下当前目录里都有哪些文件，列个清单。', '把工作区的文件列出来。', 'What files are in the current directory?'])(
  'lists a workspace only through the authorized file operation (%s)', async instruction => {
  const { send, workspace, requests } = await fixture([{ name: 'file.list', input: {} }, '有一份记录。'])
  await writeFile(join(workspace.rootPath, '记录.txt'), '不应被读取')
  const run = await send(instruction, { permission: 'read-only' })
  expect(requests[0].tools!.map(t => t.function.name)).toContain(modelToolWireName('file.list'))
  expect(JSON.stringify(requests[0])).not.toContain('记录.txt')
  expect(run.tools).toMatchObject([{ call: { name: 'file.list' }, result: { kind: 'read', data: { entries: [{ name: '记录.txt' }] } } }])
  expect(JSON.stringify(requests[1])).not.toContain('不应被读取')
})

it('does not make a second draft when the file writer repeats the page', async () => {
  const page = '<!doctype html><html><body><h1>周六开场</h1></body></html>'
  const { send, documents, workspace } = await fixture([
    { name: 'file.write', input: { path: 'index.html', content: page, mode: 'create' } }, page])
  await send('把通知写到 index.html。')
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(page)
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'file', path: join(workspace.rootPath, 'index.html') } }])
})

it('locates the already edited file when the writer returns its original source', async () => {
  const page = '<!doctype html><html><body><h1>周六开场</h1></body></html>'
  const source = page.replace('周六', '周日')
  let edited = ''
  const { send, documents, workspace, service } = await fixture([
    { name: 'file.write', input: { path: 'index.html', content: page, mode: 'create' } }, page], 'supported', async turn => {
    if (turn !== 2) return
    const opened = await documents.open(join(workspace.rootPath, 'index.html'))
    edited = opened.documentId
    await documents.internalAPI.dispatch({ documentId: edited, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  })
  const run = await send('把通知写到 index.html。')
  const receipt = await service.events.findEvent(run.input.conversationId, `${run.runId}:${HTML_DRAFT_COMMIT_ITEM_ID}`)
  expect(receipt && htmlDraftDocumentId(receipt)).toBe(edited)
  expect(documents.registry.list()).toMatchObject([{ documentId: edited, dirty: true, model: { source } }])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(page)
})

it('keeps both alternatives in conversation and receives only the chosen page', async () => {
  const page = '<!doctype html><html><body><h1>日场</h1></body></html>'
  const choices = [page, page.replace('日场', '晚场')].map(source => '~~~html\n' + source + '\n~~~').join('\n')
  const { send, documents, requests } = await fixture([choices, page])
  await send('请给我日场和晚场两套不同的报名网页供我二选一。')
  expect(documents.registry.list()).toHaveLength(0)
  await send('选日场版，请交付完整网页。')
  expect(requests[1].tools).toBeUndefined()
  expect(requests[1].messages[1]).toEqual({ role: 'assistant', content: choices })
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('can recover the original attachment and read a newly supplied file before receiving a page', async () => {
  const page = '<!doctype html><html><body><h1>日场免费，晚场收费</h1></body></html>'
  const replies: Parameters<typeof respond>[0][] = ['请提供排期。']
  const { service, send, documents, requests, workspace } = await fixture(replies)
  const file = await service.attachments.receiveBytes({ name: '票价.txt', bytes: Buffer.from('日场免费'), source: { kind: 'paste' } })
  const first = await send('结合附件和 ./排期.txt 做报名网页。', {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
  })
  await writeFile(join(workspace.rootPath, '排期.txt'), '晚场收费')
  replies.push({ name: 'context.read', input: { sourceId: `run:${first.runId}:${first.initialUserMessageIndex}` } },
    { name: 'file.read', input: { path: '排期.txt' } }, page)
  await send('已经放到 ./排期.txt 了，请继续。')
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('context.read'))
  const delivered = JSON.stringify(requests[3].messages)
  expect(delivered).toContain('日场免费')
  expect(delivered).toContain('晚场收费')
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('offers a new file destination and writes only on an actual model tool call', async () => {
  const { send, workspace, requests } = await fixture([{ name: 'file.write', input: { path: '通知.txt', content: '周日', mode: 'create' } }, '已保存。'])
  const run = await send('请将“周日”保存到通知.txt。')
  expect(requests[0].tools!.map(t => t.function.name)).toContain(modelToolWireName('file.write'))
  expect(run.tools).toMatchObject([{ call: { name: 'file.write' }, result: { kind: 'read', data: { saved: true } } }])
  expect(await readFile(join(workspace.rootPath, '通知.txt'), 'utf8')).toBe('周日')
})

it('resolves a source stem paired with a new local destination', async () => {
  const { send, workspace, requests } = await fixture([
    { name: 'file.read', input: { path: '排期.txt' } },
    { name: 'file.write', input: { path: '新版.txt', content: '周六开场', mode: 'create' } }, '已另存。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场')
  await send('把排期内容另存为新版.txt。')
  expect(JSON.stringify(requests[0].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[1].messages)).toContain('周六开场')
  expect(await readFile(join(workspace.rootPath, '新版.txt'), 'utf8')).toBe('周六开场')
})

it('keeps a discussion direct even when the topic matches a filename and a different path contains that name', async () => {
  const { send, workspace, requests } = await fixture(['可以使用周历。', { name: 'file.read', input: { path: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  await writeFile(join(workspace.rootPath, 'sales.csv'), '本地文件')
  const first = await send('排期怎么设计？例子来自 https://example.org/sales.csv，另一份叫 presales.csv。')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(first.tools).toEqual([])
  const next = await send('请直接读排期.txt 再回答。')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
  expect(JSON.stringify(requests[1].messages)).toContain(first.input.instruction)
  expect(next.tools).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
  expect(JSON.stringify(requests[2].messages)).toContain('15:30')
})

it.each([
  '只讨论“列出工作区中的全部文件”是什么意思。', '网页里放一行“保存为index.html”的教程。', '请写一段教程，介绍“列出工作区文件”这句提示语。',
  '帮我写一行教程，举例用「列出工作区文件」这句话。', '把下面这句翻成英文：列出工作区文件。',
])('leaves a quoted example as an ordinary reply (%s)', async text => {
  const { send, requests, workspace } = await fixture(['说明。'])
  await writeFile(join(workspace.rootPath, 'index.html'), '<h1>已有文件</h1>')
  await send(text)
  expect(requests[0].tools).toBeUndefined()
  expect(requests[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text }] }])
})
