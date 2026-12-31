// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { buildHtmlDocumentDelivery } from '../../src/main/workbench/delivery/htmlDocumentDelivery'
import { resolveExportDestination, resolveSaveDestination, workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { mergeAutomaticReferences, singleHtmlTextReference, splitComposerReferences } from '../../src/renderer/workbench/composerReferences'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import * as generationRetry from '../../src/main/workbench/execution/modelGenerationRetry'
import type { PageReviewWindow } from '../../src/main/workbench/execution/htmlCreation'
import { finishPageDraft, interruptedPageDraft } from '../../src/main/workbench/execution/htmlCreationContinuation'
import { readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { executionAuditWarnings, executionFinalReply } from '../../src/main/workbench/execution/executionOutcome'
import { coldPageDelivery } from '../../src/main/workbench/execution/ordinaryReply'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'
import { HTML_DRAFT_COMMIT_ITEM_ID } from '../../src/shared/workbench/executionEvents'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { legacyHtml } from '../helpers/legacyHtml'
import { htmlDraftDocumentId } from '../../src/shared/workbench/executionTimelineReadModel'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'

type RequestBody = { messages: ModelChatMessage[]; tools?: { function: { name: string } }[] }
type ToolReply = { name: 'produce' | 'write' | 'read' | 'run' | 'agent.explore' | 'tools.load' | 'html.create' | 'text.replace' | 'file.read' | 'file.write' | 'file.list' | 'file.grep' | 'file.patch' | 'file.save' | 'office.inspect' | 'view.check'; input: object; reply?: string }
function respond(reply: string | ToolReply | ToolReply[] | Response, usage?: { prompt_tokens: number; completion_tokens: number }) {
  if (reply instanceof Response) return reply
  const content = typeof reply === 'string' ? { content: reply } : { ...('reply' in reply && { content: reply.reply }),
    tool_calls: (Array.isArray(reply) ? reply : [reply]).map(({ name, input }, index) => ({ index, id: index ? 'call-' + index : 'read', type: 'function',
      function: { name: modelToolWireName(name), arguments: JSON.stringify(input) } })) }
  const chunk = { id: randomUUID(), model: 'fixture', usage, choices: [{ index: 0, delta: { role: 'assistant', ...content },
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
      const turn = requests.push(JSON.parse(String(init?.body)))
      await beforeReply?.(turn)
      return respond(replies[turn - 1] ?? '意外的额外请求')
    } })
  onTestFinished(async () => {
    await service.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const { workspaceId, conversationId } = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const submit = async (text: string, extra: Partial<ExecutionSendInput>) => {
    const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
    const result = await service.operate({ type: 'send', workspaceId, conversationId, submissionId: randomUUID(), text,
      expectedRevision: current.revision, mode: 'queue', permission: 'workspace', documents: [], attachments: [],
      fileContext: { references: [], openFiles: [] }, ...extra }) as ExecutionSendResult
    expect(result.run?.runId, result.submission.failure?.message).toBeTruthy()
    return result.run!.runId
  }
  const send = async (text: string, extra: Partial<ExecutionSendInput> = {}, status: 'completed' | 'partial' | 'failed' = 'completed') => {
    const run = await service.engine.wait(await submit(text, extra))
    expect(run.status, run.failure?.message ?? JSON.stringify([run.remainingGoal, run.tools.map(t => [t.call.name,t.result?.kind === 'error' ? t.result : t.result?.kind])])).toBe(status)
    return run
  }
  return { requests, service, workspace, send, submit, documents, settings, conversationId }
}

// The standalone file author still owns full manuscript, assembly, streaming,
// patch and review operations. Exercise those contracts on that surface.
// Main-session handoffs and admission checks use the regular desktop fixture.
async function authorFixture(...args: Parameters<typeof fixture>) {
  const f = await fixture(...args)
  f.service.engine['options'].creationCoordination = false
  return f
}

function configureTextMaterials(documents: DocumentHostService, service: ExecutionDesktopService) {
  const ids = new Set<string>()
  const unexpected = async (): Promise<never> => { throw new Error('Only text snapshots are expected') }
  documents.tools.configureHostServices({
    beginRun: async grant => { for (const id of grant.materialIds ?? []) ids.add(id) },
    materials: { readResource: unexpected,
      admit: async (_, sources) => { for (const id of sources) { await service.attachments.readSnapshot(id); ids.add(id) } },
      read: (runId, name, raw) => readRunMaterial(service.attachments, ids, runId, name, raw, unexpected) },
  })
}

function load(...names: string[]) {
  return { name: 'tools.load' as const, input: { names } }
}

function createDraft(content: string, kind = 'html') {
  return { name: 'file.write' as const, input: { mode: 'create', content, kind } }
}

function glxDraft(documents: DocumentHostService, title: string, html: string, modules: Record<string, string> = {}) {
  const files = Object.fromEntries(Object.entries({ 'entry.html': html, ...modules }).map(([path, source]) => [path, Buffer.from(source)]))
  return documents.createGlx(createGlxModel({ title, entry: 'entry.html', files }))
}

async function handEdit(documents: DocumentHostService, documentId: string, html: string) {
  const session = documents.registry.get(documentId)
  const { model, epoch, revision } = session.read()
  if (model.kind !== 'text' || !model.resources.glx) throw Error('Expected GLX')
  const resources = { ...model.resources, assets: { ...model.resources.assets, 'entry.html': Buffer.from(html) } }
  const result = await session.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(), baseRevision: revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: model.source, resources } } })
  expect(result.status).toBe('applied')
}

function toolsIn(request: RequestBody) {
  return request.tools?.map(tool => tool.function.name) ?? []
}

const authorMenu = ['write', 'read', 'run', 'tools.load'].map(modelToolWireName)
const productionMenu = ['produce', 'read', 'run', 'write', 'tools.load'].map(modelToolWireName)

it.each(['fits', 'paged'] as const)('delivers picked text against the current manuscript and model window (%s)', async size => {
  const reply = 'const rates={price:17,delivery:4}'
  const { documents, service, send, requests, settings, workspace } = await fixture(size === 'fits' ? [{ name: 'file.patch', input: { path: 'page.html', oldText: 'price:12', newText: 'price:17' } }, reply] : [reply], 'supported', async () => {
    if (size !== 'fits') return
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  })
  configureTextMaterials(documents, service)
  const snapshot = settings.snapshot.bind(settings)
  vi.spyOn(settings, 'snapshot').mockImplementation(async role => ({ ...await snapshot(role), contextWindow: 32_000 }))
  const path = join(workspace.rootPath, 'page.html')
  const source = '<!doctype html><html><body><output></output><script>const rates={price:12,label:"原名",delivery:12}\n'
    + 'document.querySelector("output").textContent=rates.price</script></body></html>'
  const local = source.replace('原名', '手改')
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const text = '当日单价 17 元，配送 4 元。' + (size === 'paged' ? '长说明'.repeat(8000) : '')
  const note = await service.attachments.receiveBytes({ name: '通知.md', bytes: Buffer.from(text), source: { kind: 'workspace' } })
  const run = await send('照附上的通知调整单价。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
    attachments: [{ attachmentId: note.id, representationId: 'original-text', role: 'reference' }],
  })
  expect(requests).toHaveLength(size === 'fits' ? 2 : 1)
  const body = JSON.stringify(requests[0].messages)
  if (size === 'paged') {
    expect(body).not.toContain('长说明')
    expect(run.initialPayload?.explicitAttachments[0]?.delivery).toBe('source')
    expect(requests[0].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
    return
  }
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.patch'))
  expect(body).toContain(text)
  expect(body).toContain('price:12')
  const session = documents.registry.get(documentId)
  expect(session.read().model).toMatchObject({ source: local.replace('price:12', 'price:17') })
  await session.execute({ documentId, epoch, baseRevision: session.read().revision, actor: 'human',
    operationId: randomUUID(), mutation: { type: 'undo' } })
  expect(session.read().model).toMatchObject({ source: local })
  expect(await readFile(path, 'utf8')).toBe(source)
})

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
  return { original, source, session, references, direct, contentOutput: direct.contentOutput }
}

it('keeps job controls out of ordinary project reads when no job was started', async () => {
  const { send, documents, requests } = await fixture([
    { name: 'file.list', input: { source: 'project' } },
    { name: 'file.read', input: { source: 'project', path: 'entry.html' } }, '标题是画展。'])
  const unused = async (): Promise<never> => { throw Error('No job should be run') }
  documents.tools.configureHostServices({ jobs: { status: unused, wait: unused, logs: unused, cancel: unused } })
  const { documentId, epoch, revision } = await glxDraft(documents, '画展', '<h1>画展</h1>')
  const run = await send('看看这份作品。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }],
    glxSelection: { pageId: 'start', blockIds: [] } }] })
  expect(run.tools.map(tool => tool.result?.kind)).toEqual(['read', 'read'])
  expect(requests).toHaveLength(3)
  for (const request of requests) {
    for (const name of ['job.wait', 'job.cancel', 'job.status', 'job.logs']) expect(toolsIn(request)).not.toContain(modelToolWireName(name))
  }
})

it('carries the selected GLX page with unsaved canvas edits without selecting its text', async () => {
  const html = '<h1>周六灯会</h1><button>线路图</button>'
  const { send, documents, requests } = await fixture(['<h1>提议</h1>',
    { name: 'file.patch', input: { source: 'project', path: 'entry.html', oldText: '线路图', newText: '步行路线' } }, '已修改。'])
  const { documentId, epoch } = await glxDraft(documents, '灯会', html.replace('周六', ''))
  await handEdit(documents, documentId, html)
  const session = documents.registry.get(documentId)
  const { revision, undoDepth } = session.read()
  const scope = { documentId, epoch, revision, glxSelection: { pageId: 'start', blockIds: [] } }
  await send('看看这个程序。', { permission: 'read-only', documents: [{ ...scope, writable: [] }] })
  expect(session.read()).toMatchObject({ revision, undoDepth })
  expect(toolsIn(requests[0])).not.toContain(modelToolWireName('project.edit'))
  await send('写清楚是步行路线。', { documents: [{ ...scope, writable: [{ kind: 'document' }] }] })
  for (const request of requests) {
    const brief = request.messages.map(m => String(m.content)).join('\n')
    expect(brief).toContain('entry.html')
    expect(brief).toContain('周六灯会')
    expect(brief).not.toContain('definitionId')
    expect(toolsIn(request)).not.toContain(modelToolWireName('text.replace'))
  }
  expect(session.read().undoDepth).toBe(undoDepth + 1)
  expect(modelToProjectData(session.read().model).files['entry.html']).toBe(html.replace('线路图', '步行路线'))
})

it('binds a GLX block patch to its own source and verifies only the committed revision', async () => {
  const page = '<h1>入口</h1>'
  const block = '<button>入口</button>'
  const { send, requests, documents } = await fixture([
    { name: 'file.patch', input: { source: 'project', path: 'card.html', oldText: '入口', newText: '北门' } }, '已修改。'])
  const { documentId, epoch, revision } = await glxDraft(documents, '看板', page, {
    'card.html': block,
    '.guoling/canvas.json': JSON.stringify({ cameras: [], states: [],
      blocks: [{ id: 'card', pageId: 'start', path: 'card.html', frame: { x: 10, y: 20, w: 100, h: 50, z: 1 } }] }),
  })
  const refs = splitComposerReferences([{ documentId, epoch, revision,
    glxSelection: { pageId: 'start', blockIds: ['card'] }, writable: [{ kind: 'document' }] }])
  const run = await send('把选中的按钮改成北门。', { documents: refs })
  expect(run.input.documents[0].glxSelection).toEqual({ pageId: 'start', blockIds: ['card'] })
  expect(JSON.stringify(requests[0].messages)).toContain(block)
  const current = documents.registry.get(documentId).read()
  expect(modelToProjectData(current.model).files).toMatchObject({ 'entry.html': page, 'card.html': block.replace('入口', '北门') })
  expect(run.tools[0].result).toMatchObject({ kind: 'read', data: { verification: { source: {
    beforeRevision: revision, revision: current.revision, selectedPaths: ['card.html'],
  } } } })
})

it('sends pinned HTML pages and a dynamic element as read context, keeping the draft and grants separate', async () => {
  const { service, send, requests, documents, workspace, conversationId } = await fixture(['已比较。', '已查看。'])
  const file = join(workspace.rootPath, 'walk.html')
  const source = '<html><body><aside>仅整稿包含此段</aside><main></main><script>let page=2</script></body></html>'
  await writeFile(file, source)
  const { documentId, epoch, revision } = await documents.open(file)
  const base = { documentId, epoch, revision, writable: [{ kind: 'document' as const }] }
  const first = { ...base, pinned: true, referenceId: 'first', htmlFocus: {
    page: { index: 0, count: 3, title: '启程', text: '出站口' } } }
  const second = { ...base, pinned: false, referenceId: 'second', htmlFocus: {
    page: { index: 1, count: 3, title: '中途', text: '玻璃平台' },
    element: { label: '按钮「补给」', location: '{"selector":".rest-stop"}' } } }
  const text = '请比较这两处。'
  const identity = { workspaceId: workspace.workspaceId, conversationId }
  const current = await service.operate({ type: 'conversation', ...identity }) as ConversationRecord
  const draft = await service.operate({ type: 'draft', ...identity, expectedRevision: current.revision,
    text, documents: [first, second], attachments: [] }) as ConversationRecord
  expect(draft.inputDraft).toBe(text)
  expect(draft.frozenContextRefs).toMatchObject([{ htmlFocus: first.htmlFocus }, { htmlFocus: second.htmlFocus }])
  const run = await send(text, { permission: 'read-only', documents: [first, second] })
  expect(run.input.instruction).toBe(text)
  expect(run.input.documents).toEqual([expect.objectContaining({ writable: [], htmlReferences: [first.htmlFocus, second.htmlFocus] })])
  const facts = requests[0].messages.map(message => message.content).join('\n')
  expect(facts).toContain('"number":1,"count":3')
  expect(facts).toContain('"number":2,"count":3')
  expect(facts).toContain('出站口')
  expect(facts).toContain('玻璃平台')
  expect(facts).toContain('.rest-stop')
  expect(facts).not.toContain('仅整稿包含此段')
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.read'))
  await send('再看整个文档。', { permission: 'read-only', documents: [base] })
  const whole = JSON.stringify(requests[1].messages)
  expect(whole).toContain('仅整稿包含此段')
  expect(whole).not.toContain('.rest-stop')
})

it('applies a page-focused patch against the unsaved HTML draft without saving or touching another page', async () => {
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.patch', input: { path: 'walk.html', oldText: '人工写的东门', newText: '东门集合' } }, '已改。'])
  const file = join(workspace.rootPath, 'walk.html')
  const original = '<html><body><section>原来的门</section><section>西门</section></body></html>'
  const draft = original.replace('原来的门', '人工写的东门').replace('西门', '西门手改保留')
  await writeFile(file, original)
  const { documentId, epoch, revision } = await documents.open(file)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  const session = documents.registry.get(documentId)
  await send('改成东门集合。', { documents: [{ documentId, epoch, revision: session.read().revision,
    htmlFocus: { page: { index: 0, count: 2, title: '门口', text: '人工写的东门' } }, writable: [{ kind: 'document' }] }] })
  const prompt = JSON.stringify(requests[0].messages)
  expect(prompt).toContain('人工写的东门')
  expect(prompt).not.toContain('西门手改保留')
  expect(session.read()).toMatchObject({ dirty: true, model: { source: draft.replace('人工写的东门', '东门集合') } })
  expect(await readFile(file, 'utf8')).toBe(original)
})

it('keeps the selected originals on two GLX pages when the current page follows a pinned block', async () => {
  const { send, requests, documents } = await fixture(['两份说明。'])
  const { documentId, epoch, revision } = await glxDraft(documents, '看板', '<h1>首页</h1>', {
    'next.html': '<h1>第二页</h1>', 'card.html': '<button>原始位置</button>',
    '.guoling/deck.json': JSON.stringify({ pages: [
      { id: 'start', title: '首页', path: 'entry.html', width: 900, height: 600 },
      { id: 'next', title: '次页', path: 'next.html', width: 900, height: 600 },
    ], toc: [{ pageIds: ['start', 'next'] }] }),
    '.guoling/canvas.json': JSON.stringify({ cameras: [], states: [],
      blocks: [{ id: 'card', pageId: 'start', path: 'card.html', frame: { x: 10, y: 20, w: 100, h: 50, z: 1 } }] }),
  })
  const scope = { documentId, epoch, revision, writable: [] }
  const [, card] = splitComposerReferences([{ ...scope, glxSelection: { pageId: 'start', blockIds: ['card'] } }])
  const current = splitComposerReferences([{ ...scope, glxSelection: { pageId: 'next', blockIds: [] } }])
  const refs = mergeAutomaticReferences([{ ...card!, pinned: true }], current)
  const run = await send('对比固定的按钮和当前页。', { permission: 'read-only', documents: refs })
  expect(run.input.documents[0].writable).toEqual([])
  const request = JSON.stringify(requests[0].messages)
  expect(request).toContain('<button>原始位置</button>')
  expect(request).toContain('<h1>第二页</h1>')
  expect(toolsIn(requests[0])).not.toContain(modelToolWireName('project.edit'))
})

it('keeps a manual GLX change when the requested original no longer matches and retries from the new text', async () => {
  const html = '<h1>南门</h1>'
  const patch = (oldText: string) => ({ name: 'file.patch' as const, input: { source: 'project', path: 'entry.html', oldText, newText: '北门' } })
  const { send, documents } = await fixture([patch('南门'), '原文已变动。', patch('西门'), '已修改。'], 'supported', async turn => {
    if (turn === 1) await handEdit(documents, documentId, html.replace('南门', '西门'))
  })
  const { documentId, epoch } = await glxDraft(documents, '门牌', html)
  const session = documents.registry.get(documentId)
  const input = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  const blocked = await send('把南门改为北门。', input(), 'partial')
  expect(blocked.tools[0].result?.kind).toBe('error')
  expect(modelToProjectData(session.read().model).files['entry.html']).toBe('<h1>西门</h1>')
  expect(session.read().undoDepth).toBe(1)
  await send('确认把西门改为北门。', input())
  expect(modelToProjectData(session.read().model).files['entry.html']).toBe('<h1>北门</h1>')
  expect(session.read().undoDepth).toBe(2)
})

it.each(['inline', 'module', 'review', 'concurrent', 'conflict'])('keeps a GLX function reply separate from an explicit project edit (%s)', async mode => {
  const base = 'function cost(n){return n*7}'
  const next = 'function cost(n){return n*9}'
  const external = mode === 'module'
  const html = '<h1>市集小队</h1><output>7</output>' + (external
    ? '<script type="module" src="src/prices.js"></script>' : '<script>' + base + '</script>')
  const files = { 'entry.html': html, ...(external && { 'src/prices.js': 'export ' + base }) }
  const concurrent = mode === 'concurrent' || mode === 'conflict'
  const local = mode === 'conflict' ? html.replace('*7', '*8') : html.replace('市集', '手改')
  const edits = mode === 'inline' || mode === 'module'
  const patch = { source: 'project', path: external ? 'src/prices.js' : 'entry.html', oldText: base, newText: next }
  const { send, documents, requests } = await fixture(edits ? [{ name: 'file.patch', input: patch }, '已改为九元。']
    : [next], mode === 'review' || edits ? 'supported' : 'unsupported', async () => {
    if (concurrent) await handEdit(documents, documentId, local)
  })
  const { documentId, epoch, revision } = await glxDraft(documents, '小队', html, files)
  const run = await send('按每人九元计费，其他不动。', {
    permission: mode === 'review' ? 'read-only' : 'workspace',
    documents: [{ documentId, epoch, revision, glxSelection: { pageId: 'start', blockIds: [] }, writable: [{ kind: 'document' }] }],
  })
  expect(requests).toHaveLength(edits ? 2 : 1)
  expect(JSON.stringify(requests[0].messages)).toContain(base)
  const session = documents.registry.get(documentId), current = session.read()
  if (edits) {
    expect(toolsIn(requests[0])).toContain(modelToolWireName('file.patch'))
    expect(run.tools).toMatchObject([{ call: { name: 'file.patch' } }])
  } else expect(run.tools).toEqual([])
  const before = concurrent ? local : html
  expect(modelToProjectData(current.model).files).toMatchObject({
    'entry.html': edits ? before.replace(base, next) : before,
    ...(external && { 'src/prices.js': 'export ' + next }),
  })
  if (!edits) return
  await session.execute({ documentId, epoch, baseRevision: current.revision, actor: 'human',
    operationId: randomUUID(), mutation: { type: 'undo' } })
  expect(modelToProjectData(session.read().model).files).toMatchObject(files)
})

it.each(['inline', 'module', 'html', 'ambiguous', 'question', 'conflict', 'reflow', 'reported', 'other', 'paired', 'joint-glx', 'joint-html'])('never applies a text-only reply to the selected program caption (%s)', async mode => {
  const name = '路口'
  const code = `const places=[{id:"n",title:"${mode === 'ambiguous' ? name : '北街'}",note:"路口"},{id:"s",title:"路口",note:"南街"}]
let n=0
function draw(){document.querySelector("h2").textContent=places[n].title}
document.getElementById("next").onclick=()=>{n=(n+1)%places.length;draw()}
draw()`
  const joint = mode === 'joint-glx' || mode === 'joint-html'
  const module = mode === 'module' || mode === 'reported' || mode === 'joint-glx'
  const html = '<!doctype html><html><body><h2></h2><button id="next">走</button>' + (module
    ? '<script type="module" src="places.js"></script>' : '<script>' + code + '</script>') + '</body></html>'
  const binding = { kind: 'dom' as const, baseline: name, textIndex: 0,
    path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0 }] }
  const standalone = mode === 'html' || mode === 'ambiguous' || mode === 'joint-html' || mode === 'other'
  const updatedDraw = 'function draw(){document.querySelector("h2").textContent=places[n].title;document.title=places[n].title}'
  const answer = mode === 'question' ? '可以考虑把地点写得再具体些。'
    : joint ? '~~~html\n<h2>南桥 &amp; 河畔</h2>\n~~~\n\n~~~js\n' + updatedDraw + '\n~~~'
    : mode === 'reported' ? '我已经把这行字换成了「南桥 & 河畔」。'
    : mode === 'other' ? '已将页脚改为“北街”，其余街名不变。'
    : mode === 'paired' ? '「路口」 → 「南桥 & 河畔」'
    : mode === 'html' ? '标题在这里。\n<h2>南桥 &amp; 河畔</h2>\n其余照旧。'
    : mode === 'ambiguous' ? '~~~text\n南桥\n~~~' : '<h2>南桥 &amp; 河畔</h2>'
  const rename = (text: string, value: string) => text.replace('id:"s",title:"路口"', 'id:"s",title:"' + value + '"')
  const local = mode === 'reflow' ? html.replace('},{', '},\n  {') : html
  const { send, documents, requests } = await fixture([answer], 'unsupported', async () => {
    if (mode !== 'conflict' && mode !== 'reflow') return
    await handEdit(documents, documentId, mode === 'conflict' ? rename(html, '手改') : local)
  })
  const resources = { assets: {}, components: {} }
  const { documentId, epoch, revision } = standalone
    ? await documents.internalAPI.create({ kind: 'text', source: html, resources }, '街区.html')
    : await glxDraft(documents, '街区', html, module ? { 'places.js': code } : {})
  await send('这处换个叫法。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }],
    ...(standalone ? { selection: [{ kind: 'html-author-field', field: 'text', authorKey: 'sign', record: { kind: 'text', binding, overrides: {} } }] } : { glxSelection: { pageId: 'start', blockIds: [] } }) }] }, 'completed')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  const current = documents.registry.get(documentId).read()
  const expected = mode === 'conflict' ? rename(html, '手改') : local
  if (standalone) expect(current.model).toMatchObject({ source: expected })
  else expect(modelToProjectData(current.model).files).toMatchObject({ 'entry.html': expected, ...(module && { 'places.js': code }) })
  expect(current.undoDepth).toBe(mode === 'reflow' || mode === 'conflict' ? 1 : 0)
})

it.each(['document', 'field'])('applies an actual edit alongside a before/after pair only to the selected static field with %s permission', async scope => {
  const html = '<html><body><h2>入口</h2><h2>入口</h2></body></html>'
  const start = html.lastIndexOf('入口')
  const { send, requests, documents } = await fixture([{ name: 'text.replace', input: { content: '北门', finish: true }, reply: '“入口” → “北门”' }])
  const { documentId, epoch, revision } = await documents.internalAPI.create({ kind: 'text', source: html,
    resources: { assets: {}, components: {} } }, '看板.html')
  const selected: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'heading',
    record: { kind: 'text', overrides: {},
      binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 1 }], baseline: '入口', textIndex: 0 } },
    source: { from: start, to: start + 2 } }
  const run = await send('改下这个。', { documents: [{ documentId, epoch, revision,
    writable: scope === 'field' ? [selected] : [{ kind: 'document' }], selection: [selected] }],
    contentOutput: { kind: 'content', documentId, target: selected } })
  expect(requests).toHaveLength(1)
  expect(run.tools).toMatchObject([{ call: { name: 'text.replace' } }])
  expect(toolsIn(requests[0])).toContain(modelToolWireName('text.replace'))
  expect(documents.registry.get(documentId).read()).toMatchObject({ undoDepth: 1,
    model: { source: html.slice(0, start) + '北门' + html.slice(start + 2) } })
})

it.each([
  ['已将页脚改为“北街”，其余街名不变。', '街名已改为“北街”，其他内容未改。',
    '已将街名改为“北街”，其他内容未改。', '“别处” → “北街”'],
  ['archive.html\n<h1>新标题</h1>', '~~~text\n“别处” → “北街”\n~~~',
    '~~~\n--- a/b.html\n+++ b/b.html\n@@ -1 +1 @@\n-别处\n+北街\n~~~', '~~~\nfunction go(){return 2}\n~~~'],
  ['~~~text\n已将页脚改为“北街”，其他内容未改。\n~~~', '~~~text\n我已把页脚改为第八组，其他内容保留。\n~~~',
    '~~~text\n社团第七组 → 社团第八组\n~~~', '~~~text\n蓝天\n~~~'],
])('keeps reports in chat and takes an actual component at the same selected location (%s)', async (...reports) => {
  const { send, documents } = await fixture([...reports, { name: 'text.replace', input: { content: '北街', finish: true }, reply: '<h1>北街</h1>' }])
  const { source, session, original, references, contentOutput } = await selectedNotice(documents)
  for (const answer of reports) {
    const run = await send('改这个标题', { documents: references, contentOutput })
    expect(run.tools, answer).toEqual([])
    expect(session.read()).toMatchObject({ undoDepth: 0, model: { source } })
  }
  await send('改这个标题', { documents: references, contentOutput })
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: source.replace(original, '北街') } })
})

it('keeps an embedded proposal and the human revision intact at the same writable selection', async () => {
  const element = '<h1>北街</h1>'
  const proposals = ['示例：\n' + element, '举个例子\n' + element, '仅供演示，勿写入\n' + element,
    '只作演示\n' + element, element + '\n仅供预览，尚未改动', '<p>北街</p>']
  const { send, documents, requests } = await fixture([...proposals, element, { name: 'text.replace', input: { content: '北街', finish: true }, reply: element }])
  const { source, session, original, references, contentOutput } = await selectedNotice(documents)
  const { documentId, epoch, revision } = session.read()
  const local = source.replace('教职工专用入口', '家长接送区')
  await session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  const basis = session.read()
  const input = { contentOutput, documents: references.map(reference => ({ ...reference, revision: basis.revision })) }
  for (const answer of [...proposals, element]) {
    const run = await send('改这个标题', input)
    expect(executionFinalReply(run, 'text')).toBe(answer)
    expect(run.tools, answer).toEqual([])
    expect(session.read()).toMatchObject({ revision: basis.revision, undoDepth: 1, dirty: true, model: { source: local } })
  }
  await send('改这个标题', input)
  expect(requests).toHaveLength(proposals.length + 2)
  expect(requests.every(r => r.tools?.some(t => t.function.name === modelToolWireName('text.replace')))).toBe(true)
  expect(session.read()).toMatchObject({ undoDepth: 2, model: { source: local.replace(original, '北街') } })
  await session.execute({ documentId, epoch, baseRevision: session.read().revision, actor: 'human',
    operationId: randomUUID(), mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ undoDepth: 1, dirty: true, model: { source: local } })
})

it.each(['排版如下\n<h1>北街</h1>\n其余保留。', '新的标题如下。\n~~~html\n<h1>北街</h1>\n~~~\n说明保留。'])(
  'keeps an annotated fragment in chat without an actual operation (%s)', async answer => {
    const { send, documents } = await fixture([answer])
    const { source, session, references } = await selectedNotice(documents)
    const run = await send('改这个标题', { documents: references })
    expect(executionFinalReply(run, 'text')).toBe(answer)
    expect(session.read()).toMatchObject({ undoDepth: 0, model: { source } })
  })

it('applies the edit delivered with an explanation once, even when the text also contains a proposed element', async () => {
  const content = '排版如下\n<h1>北街</h1>\n其余保留。'
  const { send, documents, requests } = await fixture([{ name: 'text.replace', input: { content: '北街', finish: true }, reply: content }])
  const { source, session, original, references, contentOutput } = await selectedNotice(documents)
  const run = await send('改这个标题', { documents: references, contentOutput })
  expect(requests).toHaveLength(1)
  expect(run.tools).toMatchObject([{ call: { name: 'text.replace' }, state: 'returned' }])
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: source.replace(original, '北街') } })
})

it('keeps a complete page in chat for both a whole-document and a field grant', async () => {
  const replies: string[] = []
  const { send, documents } = await fixture(replies)
  const { source, session, original, references } = await selectedNotice(documents)
  replies.push(source.replace('教职工专用入口', '北街'), source.replace(original, '北街 &amp; 南街'))
  await send('只改标题', { documents: references })
  expect(session.read()).toMatchObject({ undoDepth: 0, model: { source } })
  await send('只改标题', { documents: [singleHtmlTextReference(references)!] })
  expect(session.read()).toMatchObject({ undoDepth: 0, model: { source } })
})

it('applies only the explicit field edit even if a reposted page describes additional edits', async () => {
  const source = '<html><title>场次</title><body><h1>入口</h1><p id="am">上午</p><p id="pm">手改下午</p></body></html>'
  const elsewhere = source.replace('入口', '新入口').replace('手改下午', '下午')
  const answer = (page: string) => '如下\n' + page + '\n附说明'
  const { send, documents } = await fixture([answer(elsewhere), { name: 'text.replace', input: { content: '早场', finish: true }, reply: answer(elsewhere.replace('上午', '早场')) }])
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '场次.html')
  const { documentId, epoch, revision } = session.read()
  const from = source.indexOf('上午')
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'opening', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', baseline: '上午', textIndex: 0,
      path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 1, attributes: { id: 'am' } }] }, overrides: {} },
    source: { from, to: from + 2 } }
  const input = { contentOutput: { kind: 'content' as const, documentId, target }, documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' as const }], selection: [target] }] }
  await send('只改这一处', input)
  expect(session.read()).toMatchObject({ undoDepth: 0, model: { source } })
  await send('只改这一处', input)
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: source.replace('上午', '早场') } })
})

it('receives a revised page with its notes and keeps a different file off the same manuscript', async () => {
  const source = '<html><title>票务</title><body><h1>手改</h1><p id="fee">10</p><button id="count">2</button></body></html>'
  const next = source.replace('10', '8').replace('2', '3')
  const other = next.replace('8', '9').replace('3', '4')
  const manual = '使用帮助\r\n两人一张票。'
  const { send, documents, service, workspace } = await fixture([
    { name: 'file.patch', input: { oldText: source, newText: next } }, '说明\n~~~html\n' + next + '\n~~~\n自查表',
    createDraft(other), createDraft(manual, 'text'),
    '## 另一份 `夜间.html`\n~~~html\n' + other + '\n~~~\n## 配套文件 `读我.txt`\n保留日间版。\n~~~text\n'
      + manual + '\n~~~\n~~~text\n多个文件的示意图\n~~~'])
  const prior = join(workspace.rootPath, '读我.txt')
  await writeFile(prior, '原说明')
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, '日间.html')
  const { documentId, epoch } = session.read()
  const input = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  await send('换一下日间的票数和价格', input())
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: next } })
  const run = await send('另做一份夜间版', input())
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: next } })
  const results = documents.registry.list().filter(item => item.documentId !== documentId)
  expect(results).toHaveLength(2)
  expect(results).toEqual(expect.arrayContaining([expect.objectContaining({
    binding: { kind: 'untitled', suggestedName: '未命名.html' }, model: expect.objectContaining({ source: other }), dirty: true,
  }), expect.objectContaining({
    binding: { kind: 'untitled', suggestedName: '未命名.txt' }, model: expect.objectContaining({ source: manual }), dirty: true,
  })]))
  await service.runs.save({ ...run, status: 'running', version: run.version + 1 })
  expect((await service.engine.recover(run.runId))[0].status).toBe('completed')
  expect(documents.registry.list()).toHaveLength(3)
  expect(await readFile(prior, 'utf8')).toBe('原说明')
})

it.each(['\n', ' '])('keeps option labels inside a complete page as authored content (%j)', async gap => {
  const html = ['<!doctype html><html><body><pre>', 'Option 1: tea', 'Option 2: coffee', '</pre></body></html>'].join(gap)
  const { send, documents } = await authorFixture([load('file.write'), createDraft(html), html])
  await send('做一页菜单。')
  expect(documents.registry.list()).toMatchObject([{ model: { source: html }, dirty: true }])
})

it.each(['html', 'text', 'markdown'])('creates a real untitled %s work once and retains a repeated body as chat', async kind => {
  const page = kind === 'html' ? '<!doctype html><html><body><h1>雨天</h1><button onclick="this.hidden=true">读便签</button></body></html>' : '雨天的十分钟'
  const { send, requests, documents, service, workspace } = await authorFixture([page, load('file.write'), createDraft(page, kind), page])
  const first = await send('这份示例有什么问题？')
  expect(first.input.directOutput).toBeUndefined()
  expect(documents.registry.list()).toEqual([])
  const run = await send('做一份可以接着改的。')
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(0, 2)) {
    expect(toolsIn(request)).toContain(modelToolWireName('write'))
    expect(toolsIn(request)).not.toContain(modelToolWireName('file.patch'))
  }
  expect(toolsIn(requests[2])).toContain(modelToolWireName('file.write'))
  expect(toolsIn(requests[3])).toContain(modelToolWireName('write'))
  expect(run.tools).toMatchObject([{ call: { name: 'tools.load' } }, { call: { name: 'file.write', input: { mode: 'create', kind } }, result: { kind: 'read', data: { saved: false, dirty: true } } }])
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ binding: { kind: 'untitled' }, dirty: true, undoDepth: 1, model: { source: page } })
  const event = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID + ':' + run.tools[1].callId)
  expect(event && htmlDraftDocumentId(event)).toBe(draft.documentId)
  expect(executionFinalReply(run)).toBe(page)
  if (kind === 'html') {
    const current = page.replace('雨天', '手改')
    await documents.internalAPI.dispatch({ documentId: draft.documentId, epoch: draft.epoch, baseRevision: draft.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: current } } })
    await service.operate({ type: 'open-reply-html', workspaceId: workspace.workspaceId, conversationId: run.input.conversationId, runId: run.runId, source: page })
    expect(documents.registry.get(draft.documentId).read()).toMatchObject({ undoDepth: 2, model: { source: current } })
  }
  expect(documents.registry.list()).toHaveLength(1)
})

it('answers a question about the selected HTML sentence with the same writable draft and tools', async () => {
  const text = '这句话对家长来说清楚吗？'
  const answer = '“原定时间”不够明确，建议写出具体的到校时间。'
  const { send, requests, documents } = await fixture([answer])
  const { original, source, session, references } = await selectedNotice(documents)
  const run = await send(text, { documents: references })
  expect(requests).toHaveLength(1)
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.patch'))
  expect(toolsIn(requests[0])).not.toContain(modelToolWireName('text.replace'))
  const messages = JSON.stringify(requests[0].messages)
  expect(messages).toContain(text)
  expect(messages).toContain(original)
  expect(messages).toContain(source)
  expect(run.tools).toEqual([])
  expect(executionFinalReply(run)).toBe(answer)
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
})

it.each([
  ['请只将选中场次的实际容量改到 19，保留其他内容。', 'workspace'],
  ['选中场次的实际容量改为19，其他不动。', 'workspace'],
  ['能把选中场次的容量改为19吗？', 'workspace'],
  ['只读，检查当前网页', 'read-only'],
] as const)('sends the actual control behind a repeated script-generated label and respects the submitted grant (%s)', async (instruction, permission) => {
  const script = '<script>const limits={a:20,b:20};for(const el of document.querySelectorAll("button"))el.textContent="工坊"</script>'
  const source = '<body><button data-location="a"></button><button data-location="b"></button>\n' + script + '\n</body>'
  const diff = '--- a/map.html\n+++ b/map.html\n@@ -2 +2 @@\n-' + script + '\n+' + script.replace('a:20', 'a:19')
  const { send, requests, workspace, documents } = await fixture(permission === 'read-only' ? [diff] : [
    { name: 'file.patch', input: { path: 'map.html', oldText: 'a:20', newText: 'a:19' } }, diff])
  const path = join(workspace.rootPath, 'map.html')
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'local',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '工坊', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'button', index: 0, attributes: { 'data-location': 'a' } }] } } }
  const run = await send(instruction, { permission,
    documents: splitComposerReferences([{ documentId, epoch, revision, writable: [{ kind: 'document' }], selection: [target] }]),
  })
  expect(requests).toHaveLength(permission === 'read-only' ? 1 : 2)
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.patch'))
  if (permission === 'read-only') expect(run.input.documents[0].writable).toEqual([])
  const material = requests[0].messages.map(m => m.content).join('\n')
  expect(material).toContain('"data-location":"a"')
  expect(material).toContain(source)
  expect(await readFile(path, 'utf8')).toBe(source)
  if (permission === 'read-only') {
    expect(run.tools).toEqual([])
    expect(executionFinalReply(run)).toBe(diff)
    expect(documents.registry.get(documentId).read()).toMatchObject({ revision, dirty: false, model: { source } })
    return
  }
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, undoDepth: 1, model: { source: source.replace('a:20', 'a:19') } })
})

it.each(['display', 'data', 'forwarded', 'ambiguous'] as const)('shows what replacing the picked number changes before the edit (%s)', async mode => {
  const write = 'document.getElementById("count").textContent='
  const editable = mode === 'data' || mode === 'forwarded'
  const source = '<body><output id="count"></output><script>const config={n:12};'
    + (mode === 'display' ? 'let output=id=>document.getElementById(id);output("count").textContent='
      : mode === 'forwarded' ? 'const output=id=>document.getElementById(id);output("count").textContent=' : write)
    + 'config.n;' + (mode === 'ambiguous' ? write + '12;' : '') + '</script></body>'
  const { send, requests, workspace, documents } = await fixture(!editable ? ['先保留。'] : [
    { name: 'text.replace', input: { content: '15', finish: true } }])
  const path = join(workspace.rootPath, 'count.html')
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'count',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '12', textIndex: 0,
      path: [{ tag: 'body', index: 1 }, { tag: 'output', index: 0, attributes: { id: 'count' } }] } } }
  await send('这里换成 15。', {
    contentOutput: { kind: 'content', documentId, target },
    documents: splitComposerReferences([{ documentId, epoch, revision, writable: [{ kind: 'document' }], selection: [target] }]),
  })
  const material = requests[0].messages.map(m => m.content).join('\n')
  expect(material).not.toContain('仅覆盖画面文字')
  expect(material.includes('未确认对应的程序数据')).toBe(mode === 'display')
  expect(material.includes('无法唯一定位')).toBe(mode === 'ambiguous')
  expect(material.includes('"field":"n"')).toBe(editable)
  const current = documents.registry.get(documentId).read()
  expect(current.undoDepth).toBe(editable ? 1 : 0)
  if (current.model.kind !== 'text') throw Error()
  expect(current.model.source).toContain(editable ? 'config={n:15}' : 'config={n:12}')
  if (!editable) expect(current.model.source).toBe(source)
  expect(await readFile(path, 'utf8')).toBe(source)
})

it('keeps an untraceable computed caption intact and retains the proposed replacement', async () => {
  const html = '<body><output></output><script>const n=12;document.querySelector("output").textContent=n*2</script></body>'
  const { send, documents, requests } = await fixture([{ name: 'text.replace', input: { content: '30', finish: true } }, '未能唯一定位。'])
  const { documentId, epoch, revision } = await documents.internalAPI.create({ kind: 'text', source: html,
    resources: { assets: {}, components: {} } }, '清单.html')
  const selected: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'total',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '24', textIndex: 0,
      path: [{ tag: 'body', index: 1 }, { tag: 'output', index: 0 }] } } }
  const run = await send('把显示的文字改成 30。', { documents: [{ documentId, epoch, revision,
    writable: [selected], selection: [selected] }], contentOutput: { kind: 'content', documentId, target: selected } }, 'partial')
  const current = documents.registry.get(documentId).read()
  expect(current).toMatchObject({ revision, undoDepth: 0, model: { source: html } })
  expect(run.tools).toMatchObject([{ call: { input: { content: '30' } },
    result: { kind: 'error', message: expect.stringContaining('无法唯一定位') } }])
  expect(requests[0].messages.map(m => m.content).join('\n')).toContain('无法唯一定位')
})

it('sends the selected track with its current script and applies only its duration change through a file patch', async () => {
  const oldText = 'alto: {title:"导览",duration:45}'
  const newText = oldText.replace('45', '35')
  const source = '<body><button data-channel="alto"><span>导览</span></button>'
    + '<script>const audio = {bass: {title:"导览",duration:45},\n' + oldText + '\n}; play(audio)</script></body>'
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.patch', input: { path: 'audio.html', oldText, newText } }, '--- a/audio.html\n+++ b/audio.html\n@@ -2 +2 @@\n-' + oldText + '\n+' + newText])
  const path = join(workspace.rootPath, 'audio.html')
  await writeFile(path, source)
  const { documentId, epoch, revision } = await documents.open(path)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', field: 'text', authorKey: 'local',
    record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '导览', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'button', index: 0, attributes: { 'data-channel': 'alto' } }, { tag: 'span', index: 0 }] } } }
  const run = await send('这条音轨改成35秒', {
    documents: splitComposerReferences([{ documentId, epoch, revision, writable: [{ kind: 'document' }], selection: [target] }]),
  })
  expect(requests).toHaveLength(2)
  expect(run.tools).toMatchObject([{ call: { name: 'file.patch' } }])
  const first = requests[0].messages.map(m => m.content).join('\n')
  expect(first).toContain('"data-channel":"alto"')
  expect(first).toContain(source)
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: source.replace(oldText, newText) } })
})

it.each([
  { suffix: '给我一个未保存的草稿。', permission: 'workspace' as const, receive: true, followUp: true },
  { suffix: '只在回复中给我源码。', permission: 'read-only' as const, receive: false },
  { suffix: '先给我方案，等我确认后再生成网页。', permission: 'workspace' as const, receive: false, plan: true },
  { suffix: '等我确认后\n再改。', permission: 'read-only' as const, receive: false },
  { suffix: '先只给我方案，暂时不要创建草稿。', permission: 'workspace' as const, receive: false, plan: true },
  { suffix: '等我确认后再保存。', permission: 'workspace' as const, receive: true },
  { suffix: '给我一个未保存的草稿。', permission: 'read-only' as const, receive: false },
])('receives a page from a referenced Office sheet within the requested destination and permission ($permission $suffix)',
  async ({ suffix, permission, receive, followUp, plan }) => {
  const page = '<!doctype html><html><body><input value="475" type="number" oninput="total.value=this.value"><output id="total">475</output></body></html>'
  const name = '清单.xlsx'
  const patch = { target: '', oldText: 'value="475"', newText: 'value="500"' }
  const reply = plan ? '建议使用可编辑的金额框，初值为 475 元，下方实时显示总额。' : '可以在页面里直接修改。\n```html\n' + page + '\n```'
  const { send, requests, documents, workspace } = await fixture([
    { name: 'office.inspect', input: { path: name } }, ...(receive ? [createDraft(page)] : []), reply,
    { name: 'file.patch', input: patch }, '已改网页。'
  ], 'supported', async turn => {
    if (turn !== 4) return
    const message = String(requests[3].messages[1].content)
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
  const run = await send('请根据这份表格做一页能修改费用、自动计算合计的互动网页，' + suffix, { permission, fileContext })
  expect(requests).toHaveLength(receive ? 3 : 2)
  expect(requests[0].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('office.inspect'))
  expect(String(requests[1].messages.find(m => m.role === 'tool')?.content)).toContain('475')
  if (!receive) expect(executionFinalReply(run)).toBe(reply)
  expect(await office.bindWorking(path)).toEqual(draft)
  expect(documents.registry.list()).toMatchObject(receive ? [{ dirty: true, model: { source: page } }] : [])
  if (!followUp) return
  const [{ documentId, epoch, revision }] = documents.registry.list()
  await send('只把网页里的默认金额改为500元，原表不动。', { fileContext,
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests[3].tools?.map(t => t.function.name)).toEqual(expect.arrayContaining(
    ['office.inspect', 'file.patch'].map(name => modelToolWireName(name))))
  expect(documents.registry.get(documentId).read().model).toMatchObject({ source: page.replace(patch.oldText, patch.newText) })
  expect(await office.bindWorking(path)).toEqual(draft)
})

it('takes stylesheet and imported modules from the selected originals when an answer links them', async () => {
  const html = '<!doctype html><html><head><link rel="stylesheet" href="base.css"></head><body>'
    + '<button>两张票</button><output></output><script type="module" src="./app.js"></script></body></html>'
  const files = {
    'app.js': 'import {price} from "./rate.js";document.querySelector("button").onclick=()=>document.querySelector("output").textContent=price*2',
    'rate.js': 'export const price = 12',
    'base.css': 'button{color:darkcyan}',
  }
  const { send, requests, service, workspace, documents } = await authorFixture([load('file.write'), createDraft(html), '已建稿。', 'const price = 18', '原来十二元。'])
  const attachments = await Promise.all(Object.entries({ ...files, 'other.js': 'throw Error()' }).map(async ([name, data]) => {
    const snapshot = await service.attachments.receiveBytes({ name, bytes: Buffer.from(data), source: { kind: 'workspace' } })
    return { attachmentId: snapshot.id, representationId: 'original-text', role: 'reference' as const }
  }))
  await writeFile(join(workspace.rootPath, 'rate.js'), 'export const price = 987')
  const instruction = '沿用附件的样式和双人计价，写一个可以点的演示网页。'
  const first = await send(instruction, { attachments })
  expect(toolsIn(requests[0])).toContain(modelToolWireName('write'))
  const [draft] = documents.registry.list()
  const { documentId, epoch, revision } = draft
  const sources = () => Object.fromEntries(Object.entries(documents.registry.get(documentId).read().model.resources.assets)
    .map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]))
  expect(sources()).toEqual(files)
  await send('单价改为十八。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(4)
  expect(sources()).toEqual(files)
  const review = await send('原附件写的单价和现在分别是多少？', { permission: 'read-only',
    documents: [{ documentId, epoch, revision, writable: [] }] })
  expect(review.input.documents[0].writable).toEqual([])
  expect(review.tools).toEqual([])
  expect(JSON.stringify(requests[4].messages)).toContain('export const price = 12')
  expect(first.initialPayload?.explicitAttachments).toHaveLength(4)
  expect(JSON.stringify(first.messages)).toContain('附件正文开始')
  expect(await readFile(join(workspace.rootPath, 'rate.js'), 'utf8')).toBe('export const price = 987')
})

it('keeps linked on-demand scripts and styles in the draft without collecting unreferenced attachments', async () => {
  const html = '<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head>'
    + '<body><output></output><script type="module" src="app.js"></script></body></html>'
  const files = {
    'app.js': 'import {price} from "./rate.js";document.querySelector("output").textContent=price*2',
    'rate.js': 'export const price = 18',
    'theme.css': 'output{color:teal}',
  }
  const replies: Parameters<typeof respond>[0][] = []
  const { send, service, documents, workspace, requests } = await fixture(replies)
  configureTextMaterials(documents, service)
  const attachments = await Promise.all(Object.entries({ ...files, 'unused.js': 'throw Error()' }).map(async ([name, text]) => {
    const snapshot = await service.attachments.receiveBytes({ name, bytes: Buffer.from(text), source: { kind: 'file' } })
    return { attachmentId: snapshot.id, representationId: 'original-text', delivery: 'source' as const, role: 'reference' as const }
  }))
  await writeFile(join(workspace.rootPath, 'rate.js'), 'export const price = 987')
  replies.push({ name: 'read', input: { from: attachments[0]!.attachmentId } }, load('file.write'), createDraft(html), '已建稿。')
  await send('用附件里的双人票价脚本和样式做页面。', { attachments })
  expect(JSON.stringify(requests[0].messages)).not.toContain('price*2')
  expect(JSON.stringify(requests[1].messages.at(-1))).toContain('price*2')
  const [draft] = documents.registry.list()
  const assets = Object.entries(draft.model.resources.assets).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)])
  expect(Object.fromEntries(assets)).toEqual(files)
})

it.each([{ prices: [18] }, { prices: [18, 24] }])('uses new attachments before the old page for a new draft ($prices)', async ({ prices }) => {
  const old = '<!doctype html><html><body><h1>同城寄件</h1><output></output><script src="rate.js"></script></body></html>'
  const page = '<!doctype html><html><head><title>渡船</title></head><body><h1>往返船票</h1>'
    + '<section><output></output></section><script src="rate.js"></script></body></html>'
  const { send, service, documents } = await authorFixture([load('file.write'), createDraft(old), old, createDraft(page), page])
  const script = (n: number) => 'document.querySelector("output").textContent=' + n
  const attachment = async (n: number) => {
    const snapshot = await service.attachments.receiveBytes({ name: 'rate.js', bytes: Buffer.from(script(n)), source: { kind: 'paste' } })
    return { attachmentId: snapshot.id, representationId: 'original-text', role: 'reference' as const }
  }
  await send('按计价文件做寄件价目页。', { attachments: [await attachment(12)] })
  const [{ documentId, epoch, revision }] = documents.registry.list()
  await send('另做一页渡船票价，用新附的计价文件。', {
    attachments: await Promise.all(prices.map(attachment)), documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  }, prices.length === 1 ? 'completed' : 'partial')
  const all = documents.registry.list()
  expect(all).toHaveLength(2)
  const previous = all.find(d => d.documentId === documentId)!
  expect(previous.revision).toBe(revision)
  expect(new TextDecoder().decode(previous.model.resources.assets['rate.js'])).toBe(script(12))
  const assets = all.find(d => d.documentId !== documentId)!.model.resources.assets
  if (prices.length === 1) expect(new TextDecoder().decode(assets['rate.js'])).toBe(script(18))
  else expect(assets).toEqual({})
})

it('collects real script and stylesheet blocks only on explicit import', async () => {
  const page = '<!doctype html><html><head><link rel="stylesheet" href="./site.css"></head>'
    + '<body><button>开始</button><script type="module" src="src/app.js"></script></body></html>'
  const js = 'import {score} from "./math.js"; document.querySelector("button").onclick=()=>score(7)'
  const math = 'export function score(n){document.querySelector("button").textContent=n*2}'
  const css = 'button{color:teal}'
  const reply = ['~~~html', page, '~~~', '', '~~~css', css, '~~~', '', '### `src/math.js`', '~~~js', math, '~~~',
    '', '### src/app.js', '~~~javascript', js, '~~~', '', '### unused.js', '~~~js', 'throw Error()', '~~~'].join('\n')
  const { send, requests, documents, service, workspace } = await fixture([reply], 'unsupported')
  const run = await send('做一个按钮，点一下就显示十四。')
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(run.tools).toEqual([])
  expect(documents.registry.list()).toHaveLength(0)
  const end = await service.events.findEvent(run.input.conversationId, run.runId + ':terminal')
  expect(end?.data.text).toContain('仅支持文字回复，本轮未执行编辑')
  await service.operate({ type: 'open-reply-html', workspaceId: workspace.workspaceId, conversationId: run.input.conversationId,
    runId: run.runId, source: page })
  const [result] = documents.registry.list()
  expect(result.model).toMatchObject({ source: page })
  const files = Object.entries(result.model.resources.assets).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)])
  expect(Object.fromEntries(files)).toEqual({ 'site.css': css, 'src/app.js': js, 'src/math.js': math })
  expect(requests).toHaveLength(1)
})

it.each([false, true])('preserves an unrelated active manuscript when the answer is another page (selected=%s)', async picked => {
  const source = '<html><body><h1>放学时间</h1><p>接送地点在西门。</p><button id="back">返回</button></body></html>'
  const answer = picked ? '<html><body><button onclick="play()">播放</button></body></html>'
    : '<html><body><h1>访客版</h1><p>开放时间见日历。</p><button id="back">返回</button></body></html>'
  const { send, documents } = await authorFixture([load('file.write'), createDraft(source), source, ...(picked ? [] : [createDraft(answer)]), answer])
  await send('写个放学通知。')
  const [{ documentId, epoch, revision }] = documents.registry.list()
  const from = source.indexOf('放学时间')
  const result = await send(picked ? '按钮有哪些写法？' : '再给访客做一页。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }],
      selection: picked ? [{ kind: 'markdown-range', from, to: from + 4 }] : undefined }],
  })
  expect(result.tools).toHaveLength(picked ? 0 : 1)
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision, model: { source } })
  expect(documents.registry.list().some(item => item.model.kind === 'text' && item.model.source === answer)).toBe(!picked)
})

it.each(['project', 'classic', 'draft', 'files', 'alternatives', 'conflict', 'unrelated'])('keeps related source fragments together in chat in one ordinary answer (%s)', async mode => {
  const concurrent = mode === 'conflict' || mode === 'unrelated'
  const glx = mode === 'project' || mode === 'classic' || concurrent
  const html = '<html><body><h1 id="label">按次</h1><p>手改说明</p><script '
    + (mode === 'project' || concurrent ? 'type="module" ' : '') + 'src="cost.js"></script></body></html>'
  const code = 'const rate=15; function total(n){return n*rate}'
  const fn = 'function total(n){return (n-1)*rate}'
  const block = '~~~js\n' + fn + '\n~~~'
  const answer = (mode === 'alternatives' ? '~~~js\nfunction total(n){return n*10}\n~~~'
    : '~~~html\n<h1 id="label">首次免费</h1>\n~~~') + '\n\n' + block
  const local = mode === 'conflict' ? html.replace('按次', '手改价目') : html.replace('手改说明', '再改说明')
  const { send, requests, workspace, documents } = await fixture([answer], 'unsupported', async () => {
    if (!concurrent) return
    await handEdit(documents, documentId, local)
  })
  const path = join(workspace.rootPath, 'order.html'), module = join(workspace.rootPath, 'cost.js')
  if (mode === 'files') {
    await writeFile(path, html)
    await writeFile(module, code)
  }
  const doc = mode === 'files' ? await documents.open(path) : glx
    ? await glxDraft(documents, '活动', html, { 'cost.js': code })
    : await documents.internalAPI.create({ kind: 'text', source: html,
      resources: { assets: { 'cost.js': new TextEncoder().encode(code) }, components: {} } }, '活动.html')
  const { documentId, epoch, revision } = doc
  const session = documents.registry.get(documentId)
  const run = await send('第一回免费，修改标题和实际收费。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
  })
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  const current = session.read()
  expect(run.tools).toEqual([])
  expect(current.undoDepth).toBe(concurrent ? 1 : 0)
  if (glx) expect(modelToProjectData(current.model).files).toMatchObject({
    'entry.html': concurrent ? local : html, 'cost.js': code,
  })
  else expect(current.model).toMatchObject({ source: html })
  if (mode === 'files') {
    expect(await readFile(path, 'utf8')).toBe(html)
    expect(await readFile(module, 'utf8')).toBe(code)
  }
})

it('applies an explicit file patch to the open script of a saved page, retaining uncommitted data', async () => {
  const html = '<html><body><output></output><script src="cost.js"></script></body></html>'
  const code = 'const rate=12; function total(n){return n*rate}'
  const human = code.replace('12', '15')
  const reply = 'function total(n){return Math.ceil(n*rate)}'
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.patch', input: { path: 'cost.js', oldText: 'function total(n){return n*rate}', newText: reply } }, reply])
  const entry = join(workspace.rootPath, 'app.html'), module = join(workspace.rootPath, 'cost.js')
  await writeFile(entry, html)
  await writeFile(module, code)
  const { documentId, epoch, revision } = await documents.open(entry)
  const owner = await documents.open(module)
  const session = documents.registry.get(owner.documentId)
  await session.execute({ documentId: owner.documentId, epoch: owner.epoch, baseRevision: owner.revision,
    actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  const run = await send('计价结果改成向上取整。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(2)
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.patch'))
  expect(requests[0].messages.at(-2)?.content).toContain(human)
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal, run.tools.map(tool => tool.result)])).toBe('completed')
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 2, model: { source: 'const rate=15; ' + reply } })
  expect(await readFile(module, 'utf8')).toBe(code)
  expect(documents.registry.get(documentId).read()).toMatchObject({ revision, model: { source: html } })
})

it('keeps the full current page and its history available for a local change on the bound file', async () => {
  const page = '<!doctype html><html><body><button>溪边线 9 席</button></body></html>'
  const { send, requests, workspace, documents } = await fixture(['可以。',
    { name: 'file.patch', input: { path: 'index.html', oldText: '9 席', newText: '4 席' } }, page.replace('9 席', '4 席')])
  await send('记住溪边线保留报名按钮。')
  const path = join(workspace.rootPath, 'index.html')
  await writeFile(path, page)
  const { documentId, epoch, revision } = await documents.open(path)
  await send('将名额改成四席。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(3)
  expect(toolsIn(requests[1])).toContain(modelToolWireName('file.patch'))
  expect(requests[1].messages).toContainEqual({ role: 'user', content: '记住溪边线保留报名按钮。' })
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: '可以。' })
  expect(JSON.stringify(requests[1].messages)).toContain(page)
  expect(documents.registry.get(documentId).read().model).toMatchObject({ source: page.replace('9 席', '4 席') })
})

it('uses the last supplied full source when refining an already merged draft', async () => {
  const source = '<html><body><h1>集市</h1><p>南门入场</p></body></html>'
  const local = source.replace('南门', '西门')
  const { workspace, documents, send } = await fixture([
    ...['春日集市', '花园集市'].map(title => ({ name: 'file.write' as const, input: {
      path: 'market.html', mode: 'replace', content: source.replace('集市', title) } })), '已改标题。'
  ], 'supported', async turn => {
    if (turn === 1) await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
      actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  })
  const filename = join(workspace.rootPath, 'market.html')
  await writeFile(filename, source)
  const { documentId, epoch, revision } = await documents.open(filename)
  const run = await send('换个标题', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(run.tools.map(tool => tool.result?.kind)).toEqual(['read', 'read'])
  expect(documents.registry.get(documentId).read()).toMatchObject({ undoDepth: 3, model: { source: local.replace('集市', '花园集市') } })
  expect(await readFile(filename, 'utf8')).toBe(source)
})

it.each(['map.js', 'map.html'])('protects one script value during a concurrent whole-file write to %s', async path => {
  const code = 'const color="#42627c";document.body.style.background=color'
  const source = path.endsWith('.js') ? code : '<body><script>' + code + '</script></body>'
  const local = source.replace('#42627c', '#82627c')
  const { workspace, documents, send } = await fixture([
    { name: 'file.write', input: { path, mode: 'replace', content: source.replace('#42627c', '#42627d') } },
    '已更换色值。'
  ], 'supported', async turn => {
    if (turn === 1) await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
      actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  })
  const filename = join(workspace.rootPath, path)
  await writeFile(filename, source)
  const { documentId, epoch, revision } = await documents.open(filename)
  const run = await send('调一下背景色', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] }, 'partial')
  expect(run.tools[0].result).toMatchObject({ kind: 'error', message: expect.stringContaining('同处') })
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, undoDepth: 1, model: { source: local } })
  expect(await readFile(filename, 'utf8')).toBe(source)
})

it('keeps an unsaved manual coordinate with its key through a file reorder and another write', async () => {
  const code = 'const stops=[{code:"a",x:15},{code:"b",x:30}];const ink="green"'
  const source = '<body><canvas></canvas><script>' + code + '</script></body>'
  const local = source.replace('x:15', 'x:61')
  const reordered = source.replace(/\[(\{.*?\}),(\{.*?\})\]/, '[$2,$1]')
  const { workspace, documents, send } = await fixture([
    ...['purple', 'violet'].map(ink => ({ name: 'file.write' as const,
      input: { path: 'map.html', mode: 'replace', content: reordered.replace('green', ink) } })), '已调序和改色。'
  ], 'supported', async turn => {
    if (turn === 1) await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
      actor: 'human', operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  })
  const filename = join(workspace.rootPath, 'map.html')
  await writeFile(filename, source)
  const { documentId, epoch, revision } = await documents.open(filename)
  const run = await send('交换两个站点的顺序，把绿色改成紫色。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(run.tools.map(t => t.result?.kind)).toEqual(['read', 'read'])
  const session = documents.registry.get(documentId)
  const moved = reordered.replace('x:15', 'x:61')
  expect(session.read()).toMatchObject({ dirty: true, undoDepth: 3, model: { source: moved.replace('green', 'violet') } })
  for (const text of [moved.replace('green', 'purple'), local]) {
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type: 'undo' } })
    expect(session.read().model).toMatchObject({ source: text })
  }
  expect(await readFile(filename, 'utf8')).toBe(source)
})

it.each(['other', 'same', 'after-read'] as const)('rebases a whole file write on the source the author saw (%s)', async mode => {
  const path = 'market.html'
  const source = '<html><body><h1>晨光</h1><p>9:00 开门</p><footer>西门</footer></body></html>'
  const seen = mode === 'after-read' ? source.replace('西门', '北门') : source
  const local = mode === 'same' ? seen.replace('晨光', '原野') : seen.replace('9:00', '8:00')
  const { workspace, documents, send } = await fixture([
    ...(mode === 'after-read' ? [{ name: 'file.read' as const, input: { path } }] : []),
    { name: 'file.write', input: { path, mode: 'replace', content: seen.replace('晨光', '河畔') } }, '已处理。'
  ], 'supported', async turn => {
    if (turn > (mode === 'after-read' ? 2 : 1)) return
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision,
      actor: 'human', operationId: randomUUID(), mutation: { type: 'command',
        command: { type: 'markdown.replace', source: mode === 'after-read' && turn === 1 ? seen : local } } })
  })
  const filename = join(workspace.rootPath, path)
  await writeFile(filename, source)
  const { documentId, epoch, revision } = await documents.open(filename)
  const session = documents.registry.get(documentId)
  const run = await send('把标题改成河畔', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] },
    mode === 'same' ? 'partial' : 'completed')
  expect(await readFile(filename, 'utf8')).toBe(source)
  expect(session.read()).toMatchObject({ undoDepth: mode === 'same' ? 1 : mode === 'after-read' ? 3 : 2, dirty: true,
    model: { source: local.replace('晨光', '河畔') } })
  if (mode === 'same') {
    expect(run.tools[0].result).toMatchObject({ kind: 'error' })
    return
  }
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
    actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ model: { source: local } })
})

it.each(['source', 'legacy'])('keeps saved edits visible and raw reads available (%s)', async mode => {
  const page = '<!doctype html><html><head></head><body><p>出发</p><script>const n=3</script></body></html>'
  const image = { alt: '插画', width: 80, side: 'left' as const, src: 'data:image/png;base64,AA==' }
  const raw = (mode === 'legacy' ? legacyHtml : patchHtmlAuthoringRecords)(page, {
    heading: { kind: 'text', binding: { kind: 'dom', textIndex: 0, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0 }], baseline: '出发' },
      overrides: { text: '启程', inlineImage: image } },
  })
  const { send, requests, workspace, documents } = await fixture([
    '已经改为启程。',
    { name: 'file.read', input: { path: 'guide.html', limit: 64000 } },
    { name: 'file.read', input: { path: 'guide.html', view: 'raw', limit: 900 } }, '已读。'])
  const path = join(workspace.rootPath, 'guide.html')
  await writeFile(path, raw)
  const { documentId, epoch, revision } = await documents.open(path)
  await send('核对这个网页的出发条件。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(1)
  expect(toolsIn(requests[0])).toContain(modelToolWireName('file.read'))
  const material = requests[0].messages.map(m => m.content).join('\n')
  expect(material).toContain('启程')
  if (mode === 'legacy') {
    expect(material).toContain(page)
    expect(material).toContain(JSON.stringify({ alt: '插画', width: 80, side: 'left' }))
    expect(material).not.toContain(image.src)
  } else {
    expect(material).toContain(raw)
    expect(raw).toContain('alt="插画"')
    expect(raw).toContain('width="80"')
    expect(raw).toContain('float:left')
    expect(raw).toContain(image.src)
  }
  await send('对照这份文件的源码与完整原文。', { permission: 'read-only',
    fileContext: { references: [{ path, scope: 'file', pinned: true }], openFiles: [] } })
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('file.read'))
  const latest = (index: number) => JSON.parse(String(requests[index].messages.filter(m => m.role === 'tool').at(-1)?.content)).data
  const author = latest(2)
  expect(author).toMatchObject({ text: mode === 'legacy' ? page : raw, truncated: false, view: 'author' })
  if (mode === 'legacy') {
    expect(author.authoring).toMatchObject({ edits: [{ text: '启程', inlineImage: { alt: '插画', width: 80, side: 'left' } }] })
    expect(JSON.stringify(requests[2].messages)).not.toContain(image.src)
  } else expect(author.authoring).toBeUndefined()
  expect(latest(3)).toMatchObject({ version: author.version, view: 'raw', text: raw.slice(0, 900), truncated: raw.length > 900 })
})

it.each(['source', 'legacy'])('opens HTML in author view without changing raw reads (%s)', async mode => {
  const page = '<!doctype html><h1>午场</h1><button>查看</button>'
  const raw = (mode === 'legacy' ? legacyHtml : patchHtmlAuthoringRecords)(page, {
    button: { kind: 'text', binding: { kind: 'dom', textIndex: 0, path: [{ tag: 'body', index: 1 }, { tag: 'button', index: 1 }], baseline: '查看' },
      overrides: { text: '入场' } },
  })
  const path = '场次.html'
  const { send, requests, workspace } = await fixture([load('file.read'),
    { name: 'file.read', input: { path, detail: 'object' } },
    { name: 'file.read', input: { path, limit: 64000 } },
    { name: 'file.read', input: { path, view: 'raw', limit: 900 } }, '已核对。'])
  await writeFile(join(workspace.rootPath, path), raw)
  await send('打开场次网页，通读作者稿，再核对交件开头。')
  const latest = (index: number) => JSON.parse(String(requests[index].messages.filter(m => m.role === 'tool').at(-1)?.content)).data
  const { version } = latest(2)
  if (mode === 'legacy') {
    expect(latest(3)).toMatchObject({ version, text: page, view: 'author', truncated: false,
      authoring: { edits: [{ text: '入场' }] } })
  } else {
    expect(raw).toBe(page.replace('查看', '入场'))
    expect(latest(3)).toMatchObject({ version, text: raw, view: 'author', truncated: false })
  }
  expect(latest(4)).toMatchObject({ version, text: raw, view: 'raw', truncated: false })
})

it('keeps the requested author page unchanged while paging default file reads', async () => {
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
  expect(prior).toEqual(output(1)[0])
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
  const run = await send('把安静区改名为静园，闭园推迟一小时，再读 notes.txt。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const outputs = (turn: number) => requests[turn].messages.filter(m => m.role === 'tool')
    .map(m => JSON.parse(String(m.content)))
  const [base] = outputs(1)
  expect(base.data.text).toBe(page)
  expect(outputs(2)[0]).toEqual(base)
  const [original, title, rule] = outputs(3)
  expect(original).toEqual(base)
  // The durable journal proves the full chain. The next model request
  // receives the new version once, without repeating its predecessor.
  expect(run.tools[1].result).toMatchObject({ data: { beforeVersion: base.data.version, afterVersion: title.data.afterVersion } })
  expect(run.tools[2].result).toMatchObject({ data: { beforeVersion: title.data.afterVersion, afterVersion: rule.data.afterVersion } })
  expect(title.data).not.toHaveProperty('beforeVersion')
  expect(rule.data).not.toHaveProperty('operationId')
  const session = documents.registry.get(documentId)
  const changed = page.replace('安静区', '静园').replace('closingHour = 20', 'closingHour = 21')
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: changed } })
  for (const type of ['undo', 'redo'] as const) {
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision, operationId: randomUUID(),
      actor: 'human', mutation: { type } })
    expect(session.read()).toMatchObject({ model: { source: type === 'undo' ? page : changed } })
  }
  expect(outputs(4)[0]).toEqual(base)
  expect(requests[4].messages.slice(0, requests[3].messages.length)).toEqual(requests[3].messages)
})

it('keeps same-name attachment reads directly available while comparing with the current HTML page', async () => {
  const replies: Parameters<typeof respond>[0][] = [{ name: 'file.read', input: { path: 'night.html' } }]
  const { send, requests, workspace, documents, service } = await fixture(replies)
  configureTextMaterials(documents, service)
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
  for (const { attachmentId } of attachments) replies.push({ name: 'file.read', input: { source: 'material', sourceId: attachmentId } })
  replies.push({ name: 'file.grep', input: { source: 'material', sourceId: attachments[1].attachmentId, query: '名额' } }, '比对完成。')
  await send('对照我附上的两份人数资料，第一份、第二份各是多少？再读当前网页，告诉我第二个按钮现在写的是什么。只读。', { permission: 'read-only',
    attachments, documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  const first = JSON.stringify(requests[0].messages)
  expect(first).toContain(attachments[0].attachmentId)
  expect(first.indexOf(attachments[1].attachmentId)).toBeGreaterThan(first.indexOf(attachments[0].attachmentId))
  expect(first).not.toMatch(/名额23|名额42/)
  for (const request of requests.slice(0, 4)) {
    const names = request.tools!.map(tool => tool.function.name)
    expect(names).toEqual(expect.arrayContaining(['file.read', 'file.grep'].map(modelToolWireName)))
    expect(names).not.toContain(modelToolWireName('material.find'))
    expect(names).not.toContain(modelToolWireName('workflow'))
  }
  expect(JSON.stringify(requests[1].messages.at(-1))).toContain('夜游预约确认')
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, revision, model: { source } })
  expect(await readFile(path, 'utf8')).toBe(disk)
  expect(JSON.stringify(requests[2].messages.at(-1))).toContain('名额23')
  expect(JSON.stringify(requests[3].messages.at(-1))).toContain('名额42')
  expect(JSON.stringify(requests[4].messages.at(-1))).toContain('名额42')
})

it.each([{}, { query: 'data' }])('discovers and reads local skills without adding write authority (%j)', async input => {
  const { send, requests, workspace, documents } = await fixture([
    { name: 'file.list', input: { source: 'skill', ...input } },
    { name: 'file.read', input: { source: 'skill', sourceId: 'data-and-report', limit: 400 } }, '已查。'])
  documents.tools.configureHostServices({ skills: new BundledSkillService(bundledSkills) })
  const path = join(workspace.rootPath, 'notice.html')
  await writeFile(path, '<!doctype html><html><body>通知<script src="report.js"></script></body></html>')
  await writeFile(join(workspace.rootPath, 'report.js'), 'const counts = [2, 3, 4]')
  const { documentId, epoch, revision } = await documents.open(path)
  const run = await send('结合 ./ 的资料为这份统计网页查一下本地有哪些数据分析方法，读开头即可。', { permission: 'read-only',
    documents: [{ documentId, epoch, revision, writable: [] }] })
  expect(toolsIn(requests[0])).toEqual(expect.arrayContaining(['file.list', 'file.read'].map(modelToolWireName)))
  expect(toolsIn(requests[1])).toEqual(toolsIn(requests[0]))
  expect(run.input.documents[0].writable).toEqual([])
  expect(run.tools.map(tool => tool.result?.kind)).toEqual(['read', 'read'])
  expect(JSON.stringify(requests[1].messages.at(-1))).toContain('data-and-report')
  expect(JSON.stringify(requests[2].messages.at(-1))).toContain('SKILL.md')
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

it.each(['第二处呢？', '「集合说明.txt」里的第二处呢？'])('retains the submitted text attachment when the same selected field is discussed again (%s)', async question => {
  const { send, requests, service, documents, workspace } = await fixture(['第一处是西门。', '第二处在二号楼。'])
  const { references } = await selectedNotice(documents)
  const file = await service.attachments.receiveBytes({ name: '集合说明.txt', bytes: Buffer.from('第一处西门，第二处二号楼。'), source: { kind: 'paste' } })
  await send('参考附件，说说第一处。', { documents: references,
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }] })
  await writeFile(join(workspace.rootPath, '集合说明.txt'), '集合地点已换成三号楼。')
  const run = await send(question, { documents: references })
  expect(requests).toHaveLength(2)
  expect(run.tools).toEqual([])
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: '第一处是西门。' })
  expect(JSON.stringify(requests[1].messages)).toContain('第一处西门，第二处二号楼。')
  expect(JSON.stringify(requests[1].messages)).not.toContain('三号楼')
})

it('continues selected HTML discussion in plain text and applies an authorized follow-up once across duplicate receipts', async () => {
  const advice = '请把到校时间写具体。', suggestion = '可以改成“周六上午九点”。', replacement = '请家长周六上午九点送孩子到校。'
  const { send, requests, documents } = await fixture([advice, suggestion, replacement])
  const { original, source, session, references, direct } = await selectedNotice(documents)
  expect((await send('给这句话提点建议。', { documents: references })).tools).toEqual([])
  expect((await send('帮我润色一下。', { documents: references })).tools).toEqual([])
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: advice })
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
  const text = '请按上一条建议改写，不要改变原意。', submissionId = randomUUID()
  const run = await send(text, { ...direct, submissionId })
  expect(requests[2].messages).toContainEqual({ role: 'assistant', content: suggestion })
  expect(requests[2].messages).not.toContainEqual({ role: 'assistant', content: advice })
  expect((await send(text, { ...direct, submissionId })).runId).toBe(run.runId)
  expect(requests).toHaveLength(3)
  expect(requests[2].tools).toBeUndefined()
  for (const request of requests.slice(0, 2)) expect(JSON.stringify(request.messages)).toContain(source)
  expect(JSON.stringify(requests[2].messages)).not.toContain('教职工专用入口')
  expect(run.tools.map(tool => tool.call.name)).toEqual(['text.replace'])
  expect(session.read()).toMatchObject({ model: { source: source.replace(original, replacement) }, undoDepth: 1 })
})

it.each([['只举例，不要改原文。', '示例：请家长送孩子到校。'], ['请改写。', '版本一：按时到校。\n版本二：请准时。']])(
  'retains a non-replacement selected HTML response without applying it (%s)', async (text, answer) => {
    const { send, requests, documents } = await fixture([answer])
    const { source, session, direct } = await selectedNotice(documents)
    const run = await send(text, direct)
    expect(requests[0].tools).toBeUndefined()
    expect(run.tools).toHaveLength(0)
    expect(executionFinalReply(run)).toBe(answer)
    expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
  })

it.each(['unsupported', 'supported'] as const)('keeps inline materials on the submitted request despite a namesake on disk and unrelated open tabs (%s)', async tools => {
  const { service, send, requests, workspace } = await fixture(['报名人数是 23。'], tools)
  const text = '按附件 人数.txt 回答人数。'
  await writeFile(join(workspace.rootPath, '人数.txt'), '另一份材料')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  const run = await send(text, { permission: 'read-only', attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
    fileContext: { references: [], openFiles: [{ active: false, path: 'other.txt', format: 'txt' }] } })
  expect(requests).toHaveLength(1)
  expect(run.input.permission).toBe('read-only')
  expect(run.tools).toEqual([])
  expect(await readFile(join(workspace.rootPath, '人数.txt'), 'utf8')).toBe('另一份材料')
  expect(JSON.stringify(requests[0].messages)).toContain('报名人数为23')
  expect(JSON.stringify(requests[0].messages)).not.toContain('另一份材料')
})

it.each(['workspace', 'read-only'] as const)('does not bind a path inside submitted code to a workspace file (%s)', async permission => {
  const { send, requests, workspace } = await fixture(['这是一个选项。'])
  await writeFile(join(workspace.rootPath, '次序.csv'), '无关数据')
  const text = '解释下方的效果。\n~~~html\n<option value="次序.csv">今天</option>\n~~~'
  await send(text, { permission })
  expect(toolsIn(requests[0])).toContain(modelToolWireName(permission === 'read-only' ? 'file.read' : 'read'))
  expect(JSON.stringify(requests[0].messages)).not.toContain('无关数据')
})

it('keeps an earlier write receipt across a tool-free discussion', async () => {
  const { send, requests } = await fixture([
    { name: 'write', input: { to: '通知.txt', body: '周日' } },
    '已保存。', '可以。', '已写过。'])
  const first = await send('请把周日写进通知.txt。')
  await send('我们先聊聊颜色。')
  await send('前面做过哪些操作？')
  const last = requests.at(-1)!
  const history = JSON.stringify(last.messages)
  expect(history).toContain(first.runId)
  expect(history).toContain('file.write')
})

it('leaves a tool-free history usable after an unused workspace lookup was offered', async () => {
  const { send, workspace, requests } = await fixture(['春天的第一片叶子', 'The First Leaf of Spring'])
  await writeFile(join(workspace.rootPath, '标题.txt'), '未读取')
  await send('我会另给你 标题.txt。先给这个故事起名。')
  expect(requests[0].tools).toBeDefined()
  await send('把你给的题目译成英语。')
  expect(toolsIn(requests[1])).toContain(modelToolWireName('read'))
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: '春天的第一片叶子' })
})

it.each(['查一下工作区里的排期，告诉我哪天开场。', '请读 ./排期.txt 再回答。'])('reads an identified root file at first submission (%s)', async text => {
  const explicit = text.includes('./排期.txt')
  const { send, workspace, requests } = await fixture([...(explicit ? [] : [{ name: 'file.list' as const, input: {} }]),
    { name: 'file.read', input: { path: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '无关文件.txt'), '私人说明')
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  const run = await send(text, { permission: 'read-only' })
  expect(requests).toHaveLength(explicit ? 2 : 3)
  const names = requests[0].tools!.map(tool => tool.function.name)
  expect(names).toContain(modelToolWireName(explicit ? 'file.read' : 'file.list'))
  expect(run.input.permission).toBe('read-only')
  expect(run.tools.every(tool => tool.result?.kind === 'read')).toBe(true)
  expect(names).not.toContain(modelToolWireName('workflow'))
  expect(JSON.stringify(requests[explicit ? 0 : 1].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[0].messages)).not.toMatch(/无关文件|私人说明|15:30/)
  expect(run.tools.at(-1)).toMatchObject({ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } })
  expect(JSON.stringify(requests.at(-1)!.messages)).toContain('15:30')
})

it.each(['对比 ./人数.txt 和附件 人数.txt。', '对比附件与工作区的人数.txt，说明人数区别。'])('distinguishes a workspace namesake (%s)', async text => {
  const { service, send, requests, workspace } = await fixture([
    { name: 'file.read', input: { path: '人数.txt' } }, '附件比磁盘多两人。'])
  await writeFile(join(workspace.rootPath, '人数.txt'), '原人数为21')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  const run = await send(text, { permission: 'read-only',
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }] })
  expect(run.input.permission).toBe('read-only')
  expect(await readFile(join(workspace.rootPath, '人数.txt'), 'utf8')).toBe('原人数为21')
  const delivered = JSON.stringify(requests[1].messages)
  expect(delivered).toContain('原人数为21')
  expect(delivered).toContain('报名人数为23')
})

it.each(['./排期.txt', '工作区的排期.txt', '排期.txt'])('uses %s alongside inline material and receives one editable page', async path => {
  const page = '<!doctype html><html><body><h1>周六 15:30 开场</h1><p>报名人数为23</p></body></html>'
  const { service, send, requests, workspace, documents } = await authorFixture([
    { name: 'read', input: { from: '排期.txt' } }, load('file.write'), createDraft(page), page])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  await writeFile(join(workspace.rootPath, '人数.txt'), '另一份材料')
  const file = await service.attachments.receiveBytes({ name: '人数.txt', bytes: Buffer.from('报名人数为23'), source: { kind: 'paste' } })
  const run = await send(`请读${path} 并结合附件 人数.txt 做一页含开场时间和报名人数的 HTML 通知。`, {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
  })
  expect(requests).toHaveLength(4)
  expect(requests[0].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('read'))
  expect(run.tools.slice(0, 1)).toMatchObject([{ call: { name: 'file.read' }, result: { kind: 'read', data: { text: '周六开场，15:30。' } } }])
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

const finishPage = { name: 'file.write' as const, input: { path: 'index.html', mode: 'create', finish: true,
  content: '<!doctype html><html><body><button onclick="this.textContent=1">计数</button></body></html>' } }
const checkPage = { name: 'view.check' as const, input: { path: 'index.html', detail: 'state',
  steps: [{ action: 'click', target: { label: '计数' }, expect: { text: '1' } }] } }
const writePage = { name: 'write' as const, input: { to: 'index.html', body: finishPage.input.content, finish: true } }
const runCounter = { name: 'run' as const, input: { page: 'index.html', detail: 'state', input: [{ target: '计数', expect: '1' }] } }
// A named control value can be contradicted directly. A missing page label cannot.
const meterPage = finishPage.input.content.replace('this.textContent', 'this.nextElementSibling.value=this.textContent')
  .replace('</button>', '</button><input aria-label="读数" readonly>')
const meterSteps = [{ action: 'click', target: { label: '计数' }, expect: { label: '读数', value: '1' } }]

function previewPage(documents: DocumentHostService,
  mode: 'ok' | 'meter' | 'warning' | 'error' | 'initial-error' | 'missing-counter' | 'state-error' | 'unverified' | 'broken-image' | ((revision: number, width: number, id: string) => boolean) = 'ok',
  root?: string, onClick?: (documentId: string) => Promise<string>) {
  let viewport = { width: 390, height: 844 }
  documents.tools.configureHostServices({ ...(root && { deliveries: new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read, saveWithFact: documents.saveWithFact.bind(documents),
      lookupSave: documents.lookupSave.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(() => lease.read())) },
    operations: new DocumentDeliveryOperationStore(join(root, 'delivery')), authorize: async () => {},
    workspaceRoot: runId => documents.tools.runFileAccess(runId)?.workspaceRoot,
    resolveSaveDestination: ({ runId, snapshot, requested }) => resolveSaveDestination(runId, snapshot, requested,
      () => ({ permission: 'workspace', workspaceRoot: root })),
    resolveExportDestination: ({ runId, snapshot, requested, suggestedName, format }) =>
      resolveExportDestination(runId, snapshot, requested, suggestedName, format, () => ({ permission: 'workspace', workspaceRoot: root })),
    buildHtml: (runId, snapshot, options) => buildHtmlDocumentDelivery(documents, snapshot,
      { runId, permission: 'workspace', workspaceRoot: root }, options),
    writer: workbenchExportWriter,
  }) }), htmlActions: {
    execute: async (_, { documentId, epoch, revision }, action) => {
      const clicked = action.name === 'html.click'
      if (typeof mode === 'function' && !clicked)
        viewport = (action.input as { viewport?: typeof viewport }).viewport ?? viewport
      const broken = typeof mode === 'function' ? mode(revision, viewport.width, documentId) : mode === 'broken-image'
      const level = mode === 'initial-error' && revision === 0 ? 'error' : mode
      const error = (mode === 'missing-counter' || mode === 'state-error') && revision === 0 ? 'Uncaught ReferenceError: counter is not defined' : undefined
      const text = !clicked ? '计数' : onClick ? await onClick(documentId) : mode === 'unverified' ? '计数' : '1'
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail: 'state', readyState: 'complete',
        viewport,
        ...(broken && { observationIssues: [{ kind: 'image-load-failed' as const, target: 'cover' }] }),
        ...(error && { currentUrl: 'index.html' }),
        ...(error && mode !== 'state-error' && { observationIssues: [{ kind: 'runtime-error' as const, message: error }] }),
        errors: error ? [{ level: 'error' as const, message: error, source: 'index.html', line: 1 }] : level === 'error' || level === 'warning'
          ? [{ level, message: level === 'error' ? 'counter is undefined' : 'legacy API', source: 'index.html', line: 1 }] : [],
        elements: [{ handle: 'counter', label: text, text, role: 'button' },
          ...(mode === 'meter' ? [{ handle: 'meter', label: '读数', text: '', role: 'textbox', value: clicked ? text : '' }] : [])],
        ...(clicked && { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' } }) }
    },
    readResource: async () => { throw Error('State checks need no images') },
  } })
  return vi.spyOn(documents.tools, 'executeOrdinary')
}

const loadPage = load('html.create')
const submitPage = { name: 'html.create' as const, input: { content: finishPage.input.content, steps: checkPage.input.steps } }
const continuePage = { ...submitPage, input: { ...submitPage.input, finish: false } }

it.each(['clean', 'refreshed', 'late-refresh', 'dirty', 'human', 'saved-draft', 'disk-entry', 'other', 'open-other', 'wrong-refresh',
  'image', 'during-export', 'during-export-member', 'during-export-draft'] as const)(
  'delivers only the submitted entry and receipted dependency versions (%s)', async mode => {
    const html = '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>小记</h1>' +
      '<button>计数</button><script src="data.js"></script><script src="app.js"></script></body></html>'
    const draft = html.replace('小记', '手改小记' + (mode === 'image' ? '<img src="mark.svg">' : ''))
    const dirty = mode === 'dirty' || mode === 'saved-draft' || mode === 'image'
    const duringExport = mode.startsWith('during-export')
    const { send, documents, workspace, requests } = await fixture([
      load('file.patch'),
      { name: 'file.patch', input: { path: 'style.css', oldText: 'red', newText: 'blue' } },
      { name: 'file.patch', input: { path: 'app.js', oldText: 'limit+1', newText: 'limit+2',
        deliver: true, destination: 'alone.html', check: { steps: checkPage.input.steps } } },
      '已核对回执',
    ], 'supported', async turn => {
      if (turn !== 3) return
      if (mode === 'wrong-refresh') await writeFile(file('data.js'), 'const limit=99')
      if (mode !== 'clean') await documents.refreshHtmlFile(session.read(), () => {})
      if (mode === 'refreshed' || mode === 'late-refresh')
        expect(session.read()).toMatchObject({ revision: 1, dirty: false, model: { source: html } })
      if (mode === 'human') await edit()
      if (mode === 'saved-draft') await documents.saveToPath(documentId)
      if (mode === 'disk-entry') await writeFile(entry, draft)
      if (mode === 'other' || mode === 'open-other') await writeFile(file('data.js'), 'const limit=42')
      if (mode === 'wrong-refresh') await writeFile(file('data.js'), 'const limit=6')
      if (mode === 'image') await writeFile(file('mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>')
      if (duringExport) {
        const capture = documents.captureHtmlExport.bind(documents)
        documents.captureHtmlExport = async (...args) => {
          if (mode === 'during-export-draft') {
            const data = documents.registry.findOpenFile(file('data.js'))!
            const { documentId, epoch, revision } = data.readIdentity()
            await data.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
              mutation: { type: 'command', command: { type: 'markdown.replace', source: 'const limit=77' } } })
            return capture(...args)
          }
          const result = await capture(...args)
          if (mode === 'during-export') await edit()
          else await writeFile(file('data.js'), 'const limit=42')
          return result
        }
      }
    })
    const file = (name: string) => join(workspace.rootPath, name)
    const entry = file('index.html')
    await writeFile(entry, html)
    await writeFile(file('style.css'), 'h1{color:red}')
    await writeFile(file('data.js'), 'const limit=6')
    await writeFile(file('app.js'), 'document.title=limit+1')
    if (mode === 'image') await writeFile(file('mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const { documentId, epoch, revision } = await documents.open(entry)
    expect(revision).toBe(0)
    const session = documents.registry.get(documentId)
    const edit = () => session.execute({ documentId, epoch, baseRevision: session.read().revision, actor: 'human',
      operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
    if (dirty) await edit()
    if (mode === 'open-other' || mode === 'during-export-draft') await documents.open(file('data.js'))
    if (mode === 'late-refresh') {
      // The desktop watcher can observe the second write after the gateway
      // resolved its target but before the delivery service takes its lease.
      const read = documents.internalAPI.read
      documents.internalAPI.read = async id => documents.refreshHtmlFile(await read(id), () => {})
    }
    previewPage(documents, 'ok', workspace.rootPath, async () => '1')
    const run = await send('只改样式和配套脚本，保留手改，导出 alone.html 并实测计数。',
      { documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }] },
      ['clean', 'refreshed', 'late-refresh', 'dirty'].includes(mode) ? 'completed' : 'partial')
    expect(run.tools.filter(t => t.call.name === 'file.patch').map(t => t.result?.kind)).toEqual(['read', 'read'])
    if (mode === 'clean' || mode === 'refreshed' || mode === 'late-refresh' || mode === 'dirty') {
      expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'file.patch', 'file.patch', 'file.save', 'document.export', 'view.check'])
      expect(JSON.stringify(requests[3].messages)).toContain('已内嵌 3 个本地依赖')
      if (mode === 'late-refresh') {
        expect(run.tools[3]?.result).toMatchObject({ kind: 'read', data: { savedRevision: 2 } })
        expect(run.tools[4]?.result).toMatchObject({ kind: 'read', data: { exportedRevision: 2 } })
      }
      expect(await readFile(entry, 'utf8')).toBe(dirty ? draft : html)
      const exported = await readFile(file('alone.html'), 'utf8')
      expect(exported).toMatch(/color:(?:blue|#00f)/)
      for (const text of [dirty ? '手改小记' : '小记', 'limit+2', 'limit=6']) expect(exported).toContain(text)
      return
    }
    expect(JSON.stringify(requests[3].messages)).toContain('skipped')
    expect(run.tools.filter(t => t.origin === 'host').map(t => t.call.name)).toEqual(duringExport ? ['file.save', 'document.export'] : [])
    if (duringExport) expect(run.tools.at(-1)?.result).toMatchObject({ kind: 'error', code: 'delivery-rejected' })
    await expect(readFile(file('alone.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(entry, 'utf8')).toBe(mode === 'disk-entry' || mode === 'saved-draft' ? draft : html)
    if (mode === 'human' || mode === 'during-export' || mode === 'image')
      expect(session.read()).toMatchObject({ dirty: true, model: { source: draft } })
    if (mode === 'other' || mode === 'open-other' || mode === 'during-export-member')
      expect(await readFile(file('data.js'), 'utf8')).toBe('const limit=42')
    if (mode === 'during-export-draft') {
      expect(documents.registry.findOpenFile(file('data.js'))?.read()).toMatchObject({ dirty: true, model: { source: 'const limit=77' } })
      expect(await readFile(file('data.js'), 'utf8')).toBe('const limit=6')
    }
  })

it.each(['open-patched-clean', 'open-patched-watcher', 'open-patched-dirty',
  'member-edited', 'member-replaced', 'entry-edited', 'entry-pending-input', 'entry-after-save'] as const)(
  'delivers an open patched dependency only with its original entry (%s)', async mode => {
    const html = '<!doctype html><html><body><h1>清单</h1><button>计数</button><script src="data.js"></script></body></html>'
    const draft = html.replace('清单', '手改清单')
    const { send, documents, workspace, requests } = await fixture([
      load('file.patch'),
      { name: 'file.patch', input: { path: 'data.js', oldText: 'limit=6', newText: 'limit=7',
        deliver: true, destination: 'alone.html', check: { steps: checkPage.input.steps } } },
      '已核对交付回执',
    ])
    const file = (name: string) => join(workspace.rootPath, name)
    const entry = file('index.html'), data = file('data.js')
    await writeFile(entry, html)
    await writeFile(data, 'const limit=6')
    const { documentId, epoch } = await documents.open(entry)
    const member = await documents.open(data)
    const session = documents.registry.get(documentId)
    const edit = async (id: string, source: string) => {
      const doc = documents.registry.get(id)
      const { epoch, revision } = doc.readIdentity()
      await doc.execute({ documentId: id, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
        mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    }
    const dirty = mode === 'open-patched-dirty'
    if (dirty) await edit(documentId, draft)
    const execute = documents.agentFiles.execute.bind(documents.agentFiles)
    vi.spyOn(documents.agentFiles, 'execute').mockImplementation(async (...args) => {
      const result = await execute(...args)
      if (args[1] === 'file.patch') {
        if (mode === 'member-edited') await edit(member.documentId, 'const limit=44')
        if (mode === 'member-replaced') await writeFile(data, 'const limit=88')
        if (mode === 'entry-edited') await edit(documentId, draft)
        if (mode === 'entry-pending-input') documents.setDocumentInputPreparer(async id => {
          if (id !== documentId) return
          documents.setDocumentInputPreparer(undefined)
          await edit(documentId, draft)
        })
      }
      return result
    })
    const save = documents.saveWithFact.bind(documents)
    vi.spyOn(documents, 'saveWithFact').mockImplementation(async (...args) => {
      const result = await save(...args)
      if (args[0] === member.documentId) {
        if (mode === 'entry-after-save') await edit(documentId, draft)
        // Model the watcher winning the race immediately after the member save.
        if (mode === 'open-patched-watcher') await documents.refreshHtmlFile(session.read(), () => {})
      }
      return result
    })
    previewPage(documents, 'ok', workspace.rootPath, async () => '1')
    const run = await send('只改配套数据，保留手改，保存原件并导出 alone.html，实测计数。',
      { documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }] },
      mode.startsWith('open-patched-') ? 'completed' : 'partial')
    expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { saved: false, documentResult: { documentId: member.documentId } } })
    const host = run.tools.filter(t => t.origin === 'host')
    if (mode.startsWith('open-patched-')) {
      expect(host.map(t => t.call.name)).toEqual(['file.save', 'file.save', 'document.export', 'view.check'])
      expect(host[0].result).toMatchObject({ data: { documentId: member.documentId, savedRevision: 1, fileVersion: expect.any(String) } })
      expect(host[1].result).toMatchObject({ data: { documentId, savedRevision: 1, dirty: false } })
      expect(host[2].result).toMatchObject({ data: { exportedRevision: 1, status: 'written' } })
      expect(host[3].result).toMatchObject({ data: { check: { status: 'passed', matchedSteps: [0] } } })
      expect(await readFile(data, 'utf8')).toBe('const limit=7')
      expect(await readFile(entry, 'utf8')).toBe(dirty ? draft : html)
      const page = await readFile(file('alone.html'), 'utf8')
      expect(page).toContain('limit=7')
      expect(page).toContain(dirty ? '手改清单' : '清单')
      return
    }
    expect(JSON.stringify(requests[2].messages)).toContain('skipped')
    expect(run.remainingGoal?.join(' ')).toContain('导出 alone.html')
    expect(host.map(t => t.call.name)).toEqual(mode === 'entry-after-save' ? ['file.save'] : [])
    await expect(readFile(file('alone.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(entry, 'utf8')).toBe(html)
    expect(await readFile(data, 'utf8')).toBe(mode === 'entry-after-save' ? 'const limit=7'
      : mode === 'member-replaced' ? 'const limit=88' : 'const limit=6')
    if (mode === 'member-edited')
      expect(documents.registry.get(member.documentId).read()).toMatchObject({ dirty: true, model: { source: 'const limit=44' } })
    if (mode.startsWith('entry-'))
      expect(session.read()).toMatchObject({ dirty: true, model: { source: draft } })
  })

it.each(['stop', 'recover', 'during-preview', 'after-style'] as const)('checks the pinned source throughout direct creation (%s)', async mode => {
  const create = (minutes: number): ToolReply => ({ name: 'write', input: {
    to: 'index.html', body: '<!doctype html><html><body>剧目 ' + minutes + ' 分钟</body></html>',
  } })
  const prior: ToolReply[] = mode === 'after-style'
    ? [{ name: 'write', input: { to: 'style.css', body: 'body{color:red}' } }] : []
  const { send, documents, workspace, requests } = await authorFixture([...prior, create(47), mode === 'recover' ? create(59) : '已收到回执。'],
    'supported', async turn => {
      if (turn === prior.length + 1 && mode !== 'during-preview') await edit()
    })
  const note = join(workspace.rootPath, '剧目.md'), page = join(workspace.rootPath, 'index.html')
  await writeFile(note, '剧目 47 分钟')
  const { documentId, epoch, revision } = await documents.open(note)
  const session = documents.registry.get(documentId)
  const edit = () => session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '剧目 59 分钟' } } })
  previewPage(documents, 'ok', workspace.rootPath)
  if (mode === 'during-preview') {
    const execute = documents.agentFiles.execute.bind(documents.agentFiles)
    vi.spyOn(documents.agentFiles, 'execute').mockImplementation(async (...args) => {
      const result = await execute(...args)
      if (args[1] === 'file.write') await edit()
      return result
    })
  }
  const run = await send('根据固定剧目新建 index.html 展示时长。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [] }],
  }, mode === 'recover' ? 'completed' : 'partial')
  expect(JSON.stringify(requests[0].messages)).toContain('剧目 47 分钟')
  expect(session.read()).toMatchObject({ dirty: true, model: { source: '剧目 59 分钟' } })
  expect(await readFile(note, 'utf8')).toBe('剧目 47 分钟')
  if (mode === 'during-preview') {
    expect(run.remainingGoal?.join(' ')).toContain('剧目.md')
    expect(await readFile(page, 'utf8')).toContain('47 分钟')
    return
  }
  expect(run.tools[prior.length].result).toMatchObject({ kind: 'error', code: 'pinned-source-changed' })
  expect(JSON.stringify(requests[prior.length + 1].messages)).toContain('剧目 59 分钟')
  if (mode === 'recover') expect(await readFile(page, 'utf8')).toContain('59 分钟')
  else {
    if (prior.length) expect(await readFile(join(workspace.rootPath, 'style.css'), 'utf8')).toContain('color:red')
    expect(run.remainingGoal?.join(' ')).toContain('index.html')
    await expect(readFile(page)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each(['closed', 'open', 'dirty', 'edit-between'] as const)('settles successive dependency deliveries (%s)', async mode => {
  const { send, documents, workspace } = await fixture([
    load('file.patch'),
    { name: 'file.patch', input: { path: 'data.js', oldText: 'limit=6', newText: 'limit=7',
      deliver: true, check: { steps: checkPage.input.steps } } },
    { name: 'file.patch', input: { path: 'app.js', oldText: 'limit+1', newText: 'limit+2',
      deliver: true, destination: 'alone.html', check: { steps: checkPage.input.steps } } },
    '已核对回执',
  ], 'supported', async turn => {
    if (turn === 3 && mode === 'edit-between') await edit()
  })
  const file = (name: string) => join(workspace.rootPath, name)
  const source = '<!doctype html><html><body><h1>清单</h1><button>计数</button><script src="data.js"></script><script src="app.js"></script></body></html>'
  await writeFile(file('index.html'), source)
  await writeFile(file('data.js'), 'const limit=6')
  await writeFile(file('app.js'), 'window.value=limit+1')
  const { documentId, epoch } = await documents.open(file('index.html'))
  if (mode !== 'closed') await documents.open(file('data.js'))
  const session = documents.registry.get(documentId)
  const edit = () => session.execute({ documentId, epoch, baseRevision: session.readIdentity().revision,
    actor: 'human', operationId: randomUUID(), mutation: { type: 'command',
      command: { type: 'markdown.replace', source: source.replace('清单', '手改清单') } } })
  if (mode === 'dirty') await edit()
  previewPage(documents, 'ok', workspace.rootPath, async () => '1')
  const run = await send('改数据后保存检查，然后再改逻辑并导出 alone.html，实测计数。',
    { documents: [{ documentId, epoch, revision: session.readIdentity().revision, writable: [{ kind: 'document' }] }] },
    mode === 'edit-between' ? 'partial' : 'completed')
  expect(await readFile(file('data.js'), 'utf8')).toBe('const limit=7')
  expect(await readFile(file('app.js'), 'utf8')).toBe('window.value=limit+2')
  if (mode === 'edit-between') {
    expect(run.remainingGoal?.join(' ')).toContain('导出 alone.html')
    expect(session.read()).toMatchObject({ dirty: true, model: { source: expect.stringContaining('手改清单') } })
    await expect(readFile(file('alone.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  const out = await readFile(file('alone.html'), 'utf8')
  for (const value of ['limit=7','limit+2',mode === 'dirty' ? '手改清单' : '清单']) expect(out).toContain(value)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(2)
  expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(1)
})

it.each(['deliver', 'conflict', 'draft', 'open', 'other-dirty', 'prior'] as const)('patches linked sources and preserves the editable entry (%s)', async mode => {
  const html = '<!doctype html><html><body><h1>馆藏</h1><button>计数</button><script src="data.js"></script><script src="app.js"></script></body></html>'
  const patches: ToolReply[] = [
    { name: 'file.patch', input: { path: 'data.js', oldText: 'limit=6', newText: 'limit=7' } },
    { name: 'file.patch', input: { path: 'app.js', oldText: 'limit+1', newText: 'limit+2',
      ...(mode === 'draft' ? {} : { deliver: true, destination: 'reader.html', check: { steps: checkPage.input.steps } }) } },
  ]
  if (mode === 'other-dirty') patches.shift()
  const { send, documents, workspace, requests } = await fixture([load('file.patch'), ...(mode === 'prior' ? patches : [patches]),
    mode === 'conflict' || mode === 'other-dirty' ? '保留已有修改' : '已处理'], 'supported',
    async turn => {
      if (turn === 2 && mode === 'conflict') await writeFile(data, 'const limit=12')
    })
  const file = (name: string) => join(workspace.rootPath, name)
  const data = file('data.js'), script = file('app.js'), entry = file('index.html')
  await writeFile(entry, html)
  await writeFile(data, 'const limit=6')
  await writeFile(script, 'document.title=limit+1')
  const { documentId, epoch, revision } = await documents.open(entry)
  const session = documents.registry.get(documentId)
  const local = html.replace('馆藏', '我的馆藏')
  await session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  if (mode === 'open') await documents.open(data)
  if (mode === 'other-dirty') {
    const doc = await documents.open(data)
    await documents.registry.get(doc.documentId).execute({ documentId: doc.documentId, epoch: doc.epoch,
      baseRevision: doc.revision, actor: 'human', operationId: randomUUID(),
      mutation: { type: 'command', command: { type: 'markdown.replace', source: 'const limit=13' } } })
  }
  previewPage(documents, 'ok', workspace.rootPath, async () => '1')
  const run = await send('改数据规则和显示。' + (mode === 'draft' ? '不要交付。' : '保存并导出 reader.html，实测计数。'),
    { documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }] },
    mode === 'conflict' || mode === 'other-dirty' ? 'partial' : 'completed')
  if (mode === 'conflict') {
    expect(run.tools[1].result).toMatchObject({ kind: 'error', message: expect.stringContaining('已改变') })
    expect(JSON.stringify(requests[2].messages)).toContain('未追加保存')
  }
  const material = requests[0].messages.map(m => m.content).join(' ')
  for (const name of ['index.html', 'data.js', 'app.js']) expect(material).toContain('"path":"' + name + '","version":"')
  expect(requests).toHaveLength(mode === 'prior' ? 4 : 3)
  expect(await readFile(data, 'utf8')).toBe(mode === 'conflict' ? 'const limit=12' : mode === 'other-dirty' ? 'const limit=6' : 'const limit=7')
  if (mode === 'other-dirty')
    expect(documents.registry.findOpenFile(data)?.read()).toMatchObject({ dirty: true, model: { source: 'const limit=13' } })
  if (mode === 'conflict' || mode === 'draft' || mode === 'other-dirty') {
    expect(run.tools.some(t => t.origin === 'host')).toBe(false)
    expect(session.read()).toMatchObject({ dirty: true, model: { source: local } })
    await expect(readFile(file('reader.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  expect(await readFile(script, 'utf8')).toContain('limit+2')
  expect(await readFile(entry, 'utf8')).toBe(local)
  expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'file.patch', 'file.patch', ...(mode === 'open' ? ['file.save'] : []),
    'file.save', 'document.export', 'view.check'])
  const reader = await readFile(file('reader.html'), 'utf8')
  for (const value of ['我的馆藏', 'limit=7', 'limit+2']) expect(reader).toContain(value)
  if (mode === 'deliver') {
    // A later edit in any text editor must reach both the reopened page and
    // the next offline build. Do not modify the original entry to force it.
    await writeFile(data, 'const limit=9')
    expect(await documents.registry.close(documentId)).toBe(true)
    const reopened = await documents.open(entry)
    expect(reopened).toMatchObject({ dirty: false, model: { source: local } })
    const rebuilt = await buildHtmlDocumentDelivery(documents, reopened,
      { runId: run.runId, permission: 'workspace', workspaceRoot: workspace.rootPath })
    const updated = new TextDecoder().decode(rebuilt.bytes)
    expect(updated).toContain('limit=9')
    expect(updated).not.toContain('limit=7')
  }
})

it.each(['1', '2'])('settles skipped revision checks only after the requested outcome (%s)', async expected => {
  const { send, documents, workspace } = await fixture([load('file.patch', 'view.check'),
    { name: 'file.patch', input: { path: 'index.html', oldText: '旧名', newText: '新名', deliver: true,
      check: { steps: [{ action: 'click', target: { handle: 'spent' }, expect: { text: expected } }] } } },
    { name: 'view.check', input: { steps: checkPage.input.steps } }, '已核对回执。',
  ])
  const path = join(workspace.rootPath, 'index.html')
  await writeFile(path, '<!doctype html><html><body><h1>旧名</h1><button>计数</button></body></html>')
  const { documentId, epoch, revision } = await documents.open(path)
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('改名，保存后实测计数。', { documents: [
    { documentId, epoch, revision, writable: [{ kind: 'document' }] },
  ] }, expected === '1' ? 'completed' : 'partial')
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(1)
  expect(run.tools.at(-1)?.result).toMatchObject({ data: { check: { status: 'passed' } } })
  if (expected !== '1') expect(run.remainingGoal?.join(' ')).toContain('实测')
})

it.each(['save', 'stale', 'draft', 'check', 'old-handle'] as const)('ordinary HTML patch delivery preserves the open manuscript (%s)', async mode => {
  const disk = finishPage.input.content.replace('<body>', '<body><h1>晨跑</h1><p>12 席</p>')
  const local = disk.replace('<body>', '<body style="padding:28px">').replace('晨跑', '湖畔晨跑').replace('12 席', '20 席')
  const updated = local.replace('20 席', '24 席')
  const saveRequested = mode !== 'draft' && mode !== 'stale'
  const check = mode === 'check' ? { steps: checkPage.input.steps }
    : mode === 'old-handle' ? { steps: [{ action: 'click', target: { handle: 'spent' } }] } : undefined
  const input = { path: 'signup.html', oldText: mode === 'stale' ? '12 席' : '20 席', newText: '24 席',
    ...(mode !== 'draft' && { deliver: true }), ...(check && { check }) }
  const { send, requests, documents, workspace } = await fixture([
    load('file.patch'), { name: 'file.patch', input },
    saveRequested ? '已保存并回看。' : mode === 'stale' ? '原文已变动。' : '已修改当前稿。'])
  const path = join(workspace.rootPath, input.path)
  await writeFile(path, disk)
  const { documentId, epoch, revision } = await documents.open(path)
  const session = documents.registry.get(documentId)
  await session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
  const before = session.read().revision
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send(mode === 'draft' ? '将名额改为 24 席，先不保存。' : '将名额改为 24 席，保存并回看。',
    { documents: [{ documentId, epoch, revision: before, writable: [{ kind: 'document' }] }] },
    mode === 'stale' || mode === 'old-handle' ? 'partial' : 'completed')
  expect(requests).toHaveLength(3)
  expect(requests[0].tools?.map(t => t.function.name)).toContain(modelToolWireName('produce'))
  expect(requests[1].tools?.find(t => t.function.name === modelToolWireName('file.patch'))?.function)
    .toMatchObject({ parameters: { properties: { deliver: { type: 'boolean' } } } })
  expect(requests[0].messages.map(m => m.content).join('\n')).toContain(local)
  expect(session.read()).toMatchObject({ dirty: !saveRequested, undoDepth: mode === 'stale' ? 1 : 2,
    model: { source: mode === 'stale' ? local : updated } })
  expect(await readFile(path, 'utf8')).toBe(saveRequested ? updated : disk)
  if (!saveRequested) {
    expect(run.tools).toMatchObject([{ call: { name: 'tools.load' } }, { call: { name: 'file.patch' }, result: mode === 'stale'
      ? { kind: 'error', message: expect.stringContaining('补丁原文不存在') } : { data: { dirty: true, saved: false } } }])
    return
  }
  const identity = { documentId, epoch, revision: before + 1 }
  const save = { data: { status: 'saved', documentId, savedRevision: identity.revision, dirty: false } }
  const observation = { data: { identity, detail: 'state', ...(mode === 'check' && { check: { status: 'passed' } }) } }
  expect(run.tools).toMatchObject([
    { call: { name: 'tools.load' } },
    { call: { name: 'file.patch' } },
    { origin: 'host', call: { name: 'file.save' }, hostExpectedDocument: identity, result: save },
    { origin: 'host', call: { name: mode === 'check' ? 'view.check' : 'view.observe', input: { path, detail: mode === 'check' ? 'final' : 'state' } }, result: observation }])
  const receipt = requests[2].messages.findLast(m => m.role === 'user' && String(m.content).includes('"observation"'))
  expect(JSON.parse(String(receipt?.content).split('\n').at(-1)!)).toMatchObject({ save, observation,
    ...(mode === 'old-handle' && { skippedCheck: expect.stringContaining('未执行') }) })
})

it('offers supported file sources and switches from offline HTML to GLX reader exports when the project opens', async () => {
  const { send, workspace, documents, requests } = await authorFixture([load('file.read', 'file.grep', 'file.list', 'file.write', 'document.export'),
    { name: 'file.read', input: { path: 'index.html', detail: 'object' } },
    { name: 'file.write', input: { mode: 'create', name: '作品.glx', kind: 'glx-v2' } }, '已打开。'])
  previewPage(documents, 'ok', workspace.rootPath)
  await writeFile(join(workspace.rootPath, 'index.html'), finishPage.input.content)
  await send('先打开网页，再建一个空白 GLX。')
  const menu = (round: number, tool: string) => requests[round].tools!.filter(t => t.function.name === modelToolWireName(tool))
    .map(t => (t.function as { name: string; parameters: { properties: Record<string, { enum?: string[] }> } }).parameters.properties)
  expect(menu(1, 'file.list')[0].source.enum).toContain('jobs')
  expect(menu(1, 'file.list')[0].source.enum).not.toContain('artifact')
  expect(menu(1, 'file.grep')[0].source.enum).not.toContain('jobs')
  const sources = menu(1, 'file.read')[0].source.enum
  expect(sources).toEqual(expect.arrayContaining(['workspace', 'history', 'jobs', 'artifact']))
  expect(sources).not.toContain('operation')
  expect(sources).not.toContain('handoff')
  expect(menu(2, 'document.export')).toMatchObject([{ format: { enum: ['html-offline', 'mp4', 'playback-html', 'gif'] } }])
  expect(menu(2, 'document.export')[0]).not.toHaveProperty('options.properties.scope')
  expect(menu(3, 'document.export')).toMatchObject([{ format: { enum: ['html-offline', 'html-online', 'web-package', 'mp4', 'gif'] } }])
  expect(menu(3, 'document.export')[0]).toHaveProperty('options.properties.scope')
})

it('copies named current files in one ordinary batch without rebinding or saving the original', async () => {
  const copy = (from: string, path: string) => ({ name: 'file.write' as const, input: { mode: 'create', from, path, prepareParent: true } })
  const { send, requests, documents, workspace } = await authorFixture([load('file.write'), [
    copy('实测.csv', '原稿/数据/实测.csv'), copy('说明.txt', '原稿/数据/备课.txt'), copy('index.html', '原稿/index.html')
  ], '已复制。'])
  const root = workspace.rootPath, original = join(root, 'index.html')
  const data = '\uFEFF组,值\r\n甲,7\r\n', note = '早场改为九时。', changed = finishPage.input.content.replace('计数', '手改标题')
  await writeFile(join(root, '实测.csv'), data)
  await writeFile(join(root, '说明.txt'), note)
  await writeFile(original, finishPage.input.content)
  const { documentId, epoch, revision } = await documents.open(original)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
  const run = await send('保留当前稿，另存源网页、数据和备课说明。')
  expect(requests).toHaveLength(3)
  expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'file.copy', 'file.copy', 'file.copy'])
  for (const tool of run.tools.slice(1)) expect(tool.result).toMatchObject({ kind: 'read', data: { operation: { status: 'success' } } })
  expect(await readFile(join(root, '原稿/数据/实测.csv'), 'utf8')).toBe(data)
  expect(await readFile(join(root, '原稿/数据/备课.txt'), 'utf8')).toBe(note)
  expect(await readFile(join(root, '原稿/index.html'), 'utf8')).toContain('手改标题')
  expect(await readFile(original, 'utf8')).toBe(finishPage.input.content)
  expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, binding: { path: original }, model: { source: changed } })
})

it.each(['existing', 'directory', 'read-only', 'outside', 'missing'] as const)('keeps the single-file copy within its grant (%s)', async mode => {
  const from = mode === 'directory' ? '目录' : '已有.txt'
  const path = mode === 'existing' ? '已保留.txt' : mode === 'outside' ? '../超出.txt' : '副本/新建.txt'
  const { send, workspace } = await authorFixture([...(mode === 'read-only' ? [] : [load('file.write')]), { name: 'file.write', input: { mode: 'create', from, path,
    prepareParent: mode !== 'missing' } }, '没有完成。'])
  const root = workspace.rootPath, kept = join(root, '已保留.txt')
  await writeFile(kept, '手改保留')
  await writeFile(join(root, '已有.txt'), '原文')
  if (mode === 'directory') await mkdir(join(root, '目录'))
  const run = await send('复制文件。', mode === 'read-only' ? { permission: 'read-only' } : {}, 'partial')
  expect(run.tools.at(-1)?.result).not.toMatchObject({ data: { operation: { status: 'success' } } })
  expect(await readFile(kept, 'utf8')).toBe('手改保留')
  if (mode !== 'existing') await expect(readFile(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('keeps page continuation out of creation and patch operations', async () => {
  const { send, documents, workspace, requests } = await authorFixture([loadPage, continuePage,
    { name: 'file.patch', input: { oldText: '<body>', newText: '<body style="color:navy">', finish: false } },
    '说明已提交。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('先试用计数器，再改成蓝色，最后另给操作说明。')
  expect(requests).toHaveLength(4)
  expect(pageEvidence(requests[2]).data.editing).not.toHaveProperty('sourceWrite')
  expect(pageEvidence(requests[2]).draft).toEqual({ source: finishPage.input.content })
  expect(run.tools.find(t => t.call.name === 'file.patch')?.call.input).toMatchObject({
    path: join(workspace.rootPath, 'index.html'), expectedVersion: expect.stringMatching(/^document:.*:0$/) })
  expect(pageEvidence(requests[3]).draft.source).toContain('color:navy')
  expect(pageEvidence(requests[3]).data.editing).toMatchObject({ directEdit: 'untested',
    sourceWrite: { operation: 'file.patch', revision: expect.any(Number), afterRender: 'unverified' } })
  for (const [i, name] of ['html.create', 'file.patch'].entries()) {
    const tool = requests[i + 1].tools?.find(t => t.function.name === modelToolWireName(name))
    expect(tool?.function).toMatchObject({ parameters: { properties: { finish: { type: 'boolean' } } } })
    if (name === 'file.patch') expect(tool?.function).not.toHaveProperty('parameters.properties.expectedVersion')
    expect(run.tools.find(t => t.call.name === name)!.call.input).not.toHaveProperty('finish')
  }
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toContain('color:navy')
})

it('preserves a complete continue signal on either side of a streamed page', () => {
  for (const input of [{ finish: false, content: 'page' }, { content: 'page', finish: false }]) {
    const { draft } = interruptedPageDraft(JSON.stringify(input).slice(0, -1) + ',"steps":[{"action":"cl')!
    expect(finishPageDraft(draft, { content: draft.overlap })).toEqual(input)
  }
  expect(interruptedPageDraft('{"content":"page","finish":fal')!.draft.fields).not.toHaveProperty('finish')
  expect(interruptedPageDraft('{"finish":"false","content":"page')!.draft.fields).not.toHaveProperty('finish')
})

function pageEvidence(request: RequestBody) {
  expect(request.messages.some(m => m.role === 'assistant' || m.role === 'tool')).toBe(false)
  return JSON.parse(String(request.messages.find(m => m.role === 'user' && String(m.content).includes('"savedPage"'))?.content))
}

it('retains completed html.create fields but never adopts partial interaction steps', () => {
  const page = { illustration: '海岸灯塔', content: '<body>\n<img src="cw-result:artwork">', path: '灯塔.html' }
  const { draft } = interruptedPageDraft(JSON.stringify(page).slice(0, -1) + ',"steps":[{"action":"cl')!
  expect(finishPageDraft(draft, { content: draft.overlap, steps: [] })).toEqual({ ...page, steps: [] })
})

it('restarts a cut SVG path at the line boundary without guessing which coordinates repeat', () => {
  const previous = '        <path d="M54 274c29-15 54-8 69 5v30H54z" fill="#f1c09a"/>\n'
  const partial = '          <path d="M76 115c15-16 30-12 38 0 13-13 29-8 33 3-18-5-27 6-38 10-11-6-18'
  const cut = (content: string) => interruptedPageDraft(JSON.stringify({ content }).slice(0, -2))!
  const { draft, message } = cut(previous + partial)
  expect(JSON.parse(message.split('\n').at(-1)!)).toEqual({ content: previous, overlap: previous.slice(-32), unfinishedLine: partial })
  const rewritten = partial + ' 6-38 10" fill="#f5c7a4" opacity=".78"/>'
  expect(finishPageDraft(draft, { content: previous.slice(-32) + rewritten }).content).toBe(previous + rewritten)
  const long = previous + partial.repeat(10)
  expect(cut(long).draft.source).toBe(long)
})

function cutPage(raw: string) {
  const delta = { tool_calls: [{ index: 0, id: 'cut', type: 'function',
    function: { name: modelToolWireName('html.create'), arguments: raw } }] }
  const chunk = { id: randomUUID(), model: 'fixture', choices: [{ index: 0, delta }] }
  return new Response('data: ' + JSON.stringify(chunk) + '\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

it('does not silently retarget a continuation with a matching overlap', () => {
  const { draft } = interruptedPageDraft('{"path":"original.html","content":"<body>')!
  const content = draft.overlap + '正文</body>'
  expect(() => finishPageDraft(draft, { path: 'other.html', content })).toThrow(/original\.html.*path/)
  expect(finishPageDraft(draft, { path: './original.html', content })).toMatchObject({ path: 'original.html', content })
})

it('keeps an unknown HTML response without replay and honors a new user instruction', async () => {
  const wait = vi.spyOn(generationRetry, 'waitForGenerationRetry').mockResolvedValue(undefined)
  onTestFinished(() => { wait.mockRestore() })
  // A common HTML prefix matches the old overlap even though this is a new document.
  const prefix = finishPage.input.content.slice(0, 24)
  const raw = JSON.stringify({ path: 'old.html', content: prefix }).slice(0, -2)
  const input = { ...writePage.input, to: 'new.html' }
  const { requests, documents, send, workspace } = await authorFixture([
    loadPage, cutPage(raw),
    load('run'), { name: 'write', input: { ...input, finish: 'false' } },
    [{ name: 'write', input }, { name: 'run', input: { ...runCounter.input, page: input.to } }],
    '新计数页已保存。',
  ])
  previewPage(documents)
  const failed = await send('创建旧稿 old.html。', {}, 'failed')
  expect(requests).toHaveLength(2)
  expect(wait).not.toHaveBeenCalled()
  expect(failed.requests.slice(1)).toMatchObject([{ state: 'failed', failure: { outcome: 'unknown', code: 'incomplete-stream' },
    argumentDrafts: [{ state: 'incomplete-prefix', providerCallId: 'cut', toolName: 'html.create', argumentsText: raw }] }])
  expect(failed.tools.map(t => t.call.name)).toEqual(['tools.load'])
  await expect(readFile(join(workspace.rootPath, 'old.html'))).rejects.toMatchObject({ code: 'ENOENT' })

  const run = await send('不再做旧稿，改成创建计数网页 new.html。')
  expect(requests, JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result : 'ok']))).toHaveLength(6)
  expect(JSON.stringify(requests[5].messages)).toContain('new.html')
  expect(run.tools[1].result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments', message: expect.stringContaining('finish') })
  expect(run.tools.slice(2).map(t => t.call.name)).toEqual(['file.write', 'view.check'])
  expect(run.tools.at(-1)?.result).toMatchObject({ data: { check: { status: 'passed' } } })
  await expect(readFile(join(workspace.rootPath, 'old.html'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(workspace.rootPath, 'new.html'), 'utf8')).toBe(finishPage.input.content)
})

it('assembles interrupted html.create fragments only at an exact overlap', () => {
  const first = '<!doctype html><html><head><!--' + 'A'.repeat(23000) + '--><title>计数</title></head>\n'
  const middle = '<body><button onclick="this.textContent=1">计数'
  const tail = '</button></body></html>'
  const path = 'counter.html'
  expect(interruptedPageDraft('{"path":"cou')).toBeUndefined()
  const start = interruptedPageDraft(JSON.stringify({ path, content: first + '<bo' }).slice(0, -2) + '\\uD8')!
  expect(start.message).toContain(JSON.stringify(first))
  const next = interruptedPageDraft(JSON.stringify({ content: first.slice(-32) + middle }).slice(0, -2), start.draft)!
  expect(next.message).toContain(JSON.stringify(middle))
  expect(() => finishPageDraft(next.draft, { content: tail })).toThrow(/原样保留开头/)
  expect(finishPageDraft(next.draft, { content: middle.slice(-32) + tail, steps: checkPage.input.steps }))
    .toEqual({ path, content: first + middle + tail, steps: checkPage.input.steps })
})

it.each([{}, { names: [] }])('keeps the ordinary author menu after an empty extension request (%j)', async input => {
  const { send, requests, documents, workspace } = await fixture([{ name: 'tools.load', input }, { name: 'produce', input: { action: 'create', to: 'index.html' } }, finishPage.input.content])
  previewPage(documents)
  const run = await send('创建计数网页 index.html。')
  expect(requests).toHaveLength(3)
  expect(toolsIn(requests[0])).toEqual(productionMenu)
  expect(requests[1].tools).toEqual(requests[0].tools)
  expect(run.tools[0].result).toMatchObject({ kind: 'error', code: 'invalid-tool-arguments' })
  expect(run.tools.some(t => t.call.name === 'file.list')).toBe(false)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it('keeps free-form HTML with an independent author after an extension request', async () => {
  const { send, requests, documents, workspace } = await fixture([
    load('html.create', 'file.write'), { name: 'produce', input: { action: 'create', to: 'index.html' } }, submitPage.input.content,
  ])
  previewPage(documents)
  await send('新建单屏回合游戏，点击计数落子。')
  expect(requests).toHaveLength(3)
  const extension = requests[0].tools?.find(t => t.function.name === modelToolWireName('tools.load'))
  expect(extension?.function).toMatchObject({
    description: expect.not.stringContaining('html.create'),
    parameters: { required: ['names'], properties: { names: { type: 'array', minItems: 1 } } },
  })
  for (const [index, request] of requests.entries()) {
    expect(toolsIn(request)).not.toContain(modelToolWireName('game.create'))
    expect(toolsIn(request)).not.toContain(modelToolWireName('file.list'))
    expect(toolsIn(request)).not.toContain(modelToolWireName('html.create'))
    expect(toolsIn(request)).not.toContain(modelToolWireName('file.write'))
    if (index < 2) expect(toolsIn(request)).toContain(modelToolWireName('produce'))
  }
  expect(toolsIn(requests[2])).toEqual([])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(submitPage.input.content)
})

it('returns a delegated author note to the main conversation, never embedding it in the file', async () => {
  const note = '轻点按钮即可累加。'
  const { send, documents, workspace, requests, service, conversationId } = await fixture([{ name: 'produce', input: { action: 'create', to: 'index.html' } },
    '<delivery-note>' + note + '</delivery-note>\n' + finishPage.input.content])
  previewPage(documents)
  const run = await send('创建计数网页 index.html 并附一句说明。')
  expect(requests).toHaveLength(2)
  expect(run.messages[run.deliveryReplyIndex!].content).toContain(note)
  expect(run.tools.map(t => t.call.name)).toEqual(['file.write', 'view.observe'])
  const receipts = (await service.events.readPage({ conversationId })).events.filter(e => e.itemId.endsWith(':delivered'))
  expect(receipts).toHaveLength(0)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it('hands off the checked page with both viewports and mapping evidence in one review', async () => {
  const { send, documents, workspace, requests, service } = await authorFixture([loadPage, submitPage, '计数已通过实测。'])
  previewPage(documents)
  const run = await send('创建计数网页 index.html。')
  expect(requests).toHaveLength(3)
  expect(toolsIn(requests[0])).toEqual(authorMenu)
  expect(toolsIn(requests[1])).toContain(modelToolWireName('html.create'))
  expect(run.tools.map(t => [t.origin ?? 'model', t.call.name])).toEqual([
    ['model','tools.load'], ['model','html.create'], ['host','file.write'], ['host','view.observe'], ['host','view.observe'], ['host','view.check']])
  expect(run.tools[1].result).toMatchObject({ kind: 'read', data: {
    desktop: { viewport: { width: 1280 } }, mobile: { viewport: { width: 390 } },
    editing: { scope: 'source-sample', directEdit: 'untested' }, interaction: { status: 'passed' } } })
  expect(executionFinalReply(run)).toBe('计数已通过实测。')
  expect(JSON.stringify(requests[2].messages)).toContain('工作流回执')
  expect(JSON.stringify(requests[2].messages)).not.toContain('this.textContent')
  const draft = await service.events.findEvent(run.input.conversationId, run.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  expect(draft).toMatchObject({ type: 'document.commit', data: { applicationStatus: 'applied' } })
  expect(draft && htmlDraftDocumentId(draft)).toBe(documents.registry.list()[0].documentId)
  expect(await service.events.findEvent(run.input.conversationId, run.runId + ':terminal'))
    .toMatchObject({ type: 'run.end', data: { status: 'completed' } })
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it.each(['unverified', 'verified', 'bound', 'disabled'] as const)('cold page handoff carries only missing receipt facts (%s)', async mode => {
  const verified = mode === 'verified'
  const { send, requests, service, documents, workspace } = await authorFixture([loadPage, { name: 'html.create',
    input: { ...submitPage.input, path: 'notebook.html', ...(!verified && {
      steps: [{ action: 'click', target: { label: '计数一' }, expect: { text: '1' } }] }) } }, '已保存。', '可以接着讨论。'])
  previewPage(documents)
  const prior = await send('请做一个可点击的计数网页。', {}, verified ? 'completed' : 'partial')
  const id = documents.registry.list()[0]!.documentId
  if (mode !== 'bound') await documents.registry.close(id)
  if (mode === 'unverified') {
    expect(coldPageDelivery(prior, { ...prior.input, workspaceId: 'other' }, id)).toBeUndefined()
    expect(coldPageDelivery(prior, { ...prior.input, workspaceRoot: join(workspace.rootPath, 'other') }, id)).toBeUndefined()
    expect(coldPageDelivery({ ...prior, tools: [] }, prior.input, id)).toBeUndefined()
  }
  service.engine['options'].creationCoordination = mode !== 'disabled'
  const follow = await send('介绍一下上次做的网页。')
  expect(requests).toHaveLength(4)
  expect(follow.tools).toEqual([])
  expect(follow.input.documents).toEqual([])
  const facts = requests[3].messages.filter(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('仅为历史回执'))
  if (mode === 'bound' || mode === 'disabled') expect(facts).toEqual([])
  else {
    expect(facts).toHaveLength(1)
    expect(facts[0].content).toBe('上轮已保存 "notebook.html"' + (verified ? '' : '，交互首步未找到目标，结果未核实') + '（仅为历史回执）')
  }
  if (mode === 'bound') expect(JSON.stringify(requests[3].messages)).toContain('上轮交付文件')
})

it.each(['html.create', 'file.write'] as const)('reports a confirmed mismatch without dispatching a repair (%s)', async method => {
  const content = meterPage.replace('textContent=1', 'textContent=0')
  const { send, documents, requests, workspace } = await authorFixture(method === 'html.create'
    ? [loadPage, { name: method, input: { content, steps: meterSteps } }, '计数结果不符。']
    : [load('run'), [{ ...writePage, input: { ...writePage.input, body: content } }, { ...runCounter, input: { ...runCounter.input,
      input: [{ target: '计数', expect: { label: '读数', value: '1' } }] } }], '计数结果不符。'])
  previewPage(documents, 'meter', undefined, async () => '0')
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(1)
  expect(run.tools.some(t => t.call.name === 'file.patch')).toBe(false)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(content)
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({
    kind: 'read', data: { check: { status: 'failed', steps: [{ expectation: { status: 'mismatch' } }] } } })
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({
    data: { check: { fault: 'confirmed_defect', steps: [{ expectation: { actual: '0' } }] } } })
})

it('keeps an unchanged counter label unverified without requesting a repair', async () => {
  const { send, documents, requests } = await authorFixture([loadPage, { name: 'html.create', input: { content: finishPage.input.content,
    steps: [{ action: 'click', target: { label: '计数' }, expect: { label: '1' } }] } }, '已完成。'])
  previewPage(documents, 'unverified')
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({
    kind: 'read', data: { check: { status: 'unverified', fault: 'dispatched_unverified',
      steps: [{ expectation: { status: 'unverified', reason: 'label-not-observed' } }] } } })
  expect(requests).toHaveLength(3)
})

it('hands over an unverified step with observed labels without guessing a click or asking the author', async () => {
  const { send, documents, requests } = await authorFixture([loadPage, { name: 'html.create', input: { content: finishPage.input.content,
    steps: [{ action: 'click', target: { label: '计数一' }, expect: { text: '1' } }] } }, '尚未找到按钮。'])
  previewPage(documents)
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(run.remainingGoal?.join(' ')).toMatch(/第\s*1\s*步|计数一/)
  expect(run.tools[1].result).toMatchObject({ data: { interaction: { steps: [{ code: 'view-check-target-missing' }] },
    availableTargets: [{ label: '计数', role: 'button' }] } })
})

it('delivers a page with an empty interaction list without claiming an action', async () => {
  const { send, documents, requests } = await fixture([loadPage, { ...submitPage, input: { ...submitPage.input, steps: [] } }, '已保存。'])
  previewPage(documents)
  const run = await send('创建一个网页。')
  expect(requests).toHaveLength(3)
  expect(run.tools.some(t => t.call.name === 'view.check')).toBe(false)
})

it('settles a same-page patch and explicit save in one batch after expanding tools', async () => {
  const { send, documents, workspace, requests } = await authorFixture([loadPage, continuePage, { name: 'tools.load', input: {} },
    [{ name: 'file.patch', input: { path: 'index.html', oldText: '<body>', newText: '<body style="color:navy">' } },
     { name: 'file.save', input: {} }], '已改成蓝色。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('实测后改成蓝色，并保存。')
  expect(requests).toHaveLength(5)
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(2)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toContain('color:navy')
})

it('expands general tools without replaying the draft or losing the current save and review', async () => {
  const marker = 'draft-only-'.repeat(1200)
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    { ...continuePage, input: { ...continuePage.input, content: finishPage.input.content.replace('<body>', '<body><!--' + marker + '-->') } },
    { name: 'tools.load', input: {} },
    { name: 'file.patch', input: { path: 'index.html', oldText: '<body>', newText: '<body style="color:navy">' } }, '已修正颜色。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('制作计数器，实测后修正颜色。')
  expect(requests).toHaveLength(5)
  expect(pageEvidence(requests[2]).data.interaction.status).toBe('passed')
  expect(JSON.stringify(requests.slice(2))).not.toContain('draft-only-')
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(2)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toContain('color:navy')
})

it('keeps the bound revision after a rejected sibling write and an explicitly selected lookup', async () => {
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    continuePage,
    { name: 'tools.load', input: { names: ['file.read', 'file.patch'] } },
    { name: 'file.write', input: { mode: 'create', path: 'data.js', content: 'const n=1', destination: 'show.html' } },
    { name: 'file.patch', input: { oldText: '<body>', newText: '<body lang="zh">' } }, '已补充语言，独立页未导出。',
  ])
  const sibling = join(workspace.rootPath, 'data.js')
  await writeFile(sibling, 'const n=10')
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('制作网页并新建数据文件后交独立页，保留原稿并补充语言。', {}, 'partial')
  expect(requests).toHaveLength(6)
  expect(requests[3].tools).toEqual(requests[2].tools)
  expect(run.tools.find(t => !t.origin && t.call.name === 'file.write')?.result).toMatchObject({ data: { saved: false } })
  expect(run.remainingGoal?.join(' ')).toContain('show.html')
  expect(run.tools.some(t => t.call.name === 'document.export')).toBe(false)
  expect(run.tools.find(t => t.call.name === 'file.patch')?.call.input).toMatchObject({
    path: join(workspace.rootPath, 'index.html'), expectedVersion: expect.stringMatching(/^document:.*:0$/) })
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  expect(await readFile(sibling, 'utf8')).toBe('const n=10')
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content.replace('<body>', '<body lang="zh">'))
})

it('keeps a draft unsaved when a new instruction arrives after the author expanded tools', async () => {
  const { send, documents, service, workspace } = await authorFixture([loadPage, continuePage, { name: 'tools.load', input: {} }, '继续',
    { name: 'file.patch', input: { path: 'index.html', oldText: '<body>', newText: '<body style="color:red">' } }, '仅留在当前稿。'],
    'supported', async turn => {
      if (turn === 4) await service.engine.steer(wait.mock.calls[0][0], randomUUID(), '只留草稿，先别保存。')
    })
  const wait = vi.spyOn(service.engine, 'wait')
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('编写并调整颜色。')
  expect(run.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: expect.stringContaining('color:red') } }])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it.each(['same', 'disk', 'hand', 'partial', 'other'] as const)('binds a disk read to the preview document only for the same delivered source (%s)', async mode => {
  const input = { target: '', expectedVersion: '', oldText: '计数', newText: '加一' }
  const { send, requests, documents, workspace } = await fixture([load('file.read', 'file.patch', 'view.check'),
    { name: 'file.read', input: { path: mode === 'other' ? 'other.html' : 'index.html', limit: mode === 'partial' ? 16 : 8000 } },
    checkPage, { name: 'file.patch', input }, '已核对。'
  ], 'supported', async turn => {
    if (turn !== 4) return
    input.expectedVersion = JSON.parse(String(requests[2].messages.findLast(m => m.role === 'tool')?.content)).data.version
    const facts = requests[3].messages.map(m => String(m.content)).join('\n')
    input.target = /"target":"(t[\w-]+)"/.exec(facts)?.[1] ?? ''
    if (mode === 'disk') await writeFile(path, changed)
    if (mode === 'hand') {
      const { documentId, epoch, revision } = documents.registry.list()[0]!
      await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: changed } } })
    }
  })
  const path = join(workspace.rootPath, 'index.html')
  const source = finishPage.input.content, changed = source.replace('<body>', '<body class="manual">')
  await writeFile(path, source)
  if (mode === 'other') await writeFile(join(workspace.rootPath, 'other.html'), source)
  previewPage(documents)
  const run = await send('检查 index.html 的计数按钮，把按钮文字改为加一。', {}, mode === 'same' ? 'completed' : 'partial')
  expect(input.expectedVersion).toMatch(/^sha256:/)
  expect(input.target).toBeTruthy()
  expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'file.read', 'view.check', 'file.patch'])
  expect(run.tools[3].result).toMatchObject(mode === 'same' ? { kind: 'document-operation' } : { kind: 'error', code: 'target-conflict' })
  expect(documents.registry.list()[0]!.model).toMatchObject({ source: mode === 'hand' ? changed : mode === 'same' ? source.replace('计数', '加一') : source })
  expect(await readFile(path, 'utf8')).toBe(mode === 'disk' ? changed : source)
})

it('preserves the observed target handle without adding a conflicting page path', async () => {
  const { send, documents } = await authorFixture([loadPage, continuePage,
    { name: 'view.check', input: { steps: [{ action: 'click', target: { handle: 'counter' } }] } }, '完成'])
  previewPage(documents)
  const run = await send('制作计数器并复测按钮。')
  expect(run.tools.findLast(t => t.call.name === 'view.check')?.call.input).not.toHaveProperty('path')
})

it.each(['html.create', 'file.write', 'cosmetic'] as const)('rechecks one author repair and stops even if it failed (%s)', async mode => {
  const ordinary = mode === 'file.write', fixed = mode !== 'cosmetic'
  const broken = meterPage.replace('textContent=1', 'textContent=0')
  const content = mode === 'html.create' ? broken.replace('<body>', '<body><!--' + 'art-only-'.repeat(600) + '-->') : broken
  const steps = meterSteps
  const patch = fixed ? { oldText: 'textContent=0', newText: 'textContent=1' }
    : { oldText: '<body>', newText: '<body style="color:navy">' }
  const { send, documents, workspace, requests } = await authorFixture([...(ordinary ? [load('file.write', 'view.check', 'file.patch')] : [loadPage]),
    ordinary ? [{ ...finishPage, input: { ...finishPage.input, content, finish: false } }, { ...checkPage, input: { ...checkPage.input, steps } }]
      : { name: 'html.create', input: { content, steps, finish: false } },
    { name: 'file.patch', input: { ...patch, ...(ordinary && { path: 'index.html', deliver: true, check: { steps, detail: 'state' }, finish: true }) } },
    fixed ? '已修复。' : '计数仍不符。'])
  if (ordinary) await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const path = join(workspace.rootPath, 'index.html')
  previewPage(documents, 'meter', workspace.rootPath, async () => (await readFile(path, 'utf8')).includes('textContent=1') ? '1' : '0')
  const run = await send('创建能点击加一的计数网页。', {}, fixed ? 'completed' : 'partial')
  expect(requests).toHaveLength(4)
  expect(JSON.stringify(requests[2].messages)).toMatch(/mismatch|failed|未取得预期/)
  if (mode === 'html.create') {
    expect(pageEvidence(requests[2]).draft.scriptPreview).toContain('this.textContent=0')
    expect(JSON.stringify(requests[2].messages)).not.toContain('art-only-')
  }
  if (!ordinary) expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'html.create', 'file.write', 'view.observe', 'view.observe', 'view.check',
    'file.patch', 'file.save', 'view.observe', 'view.observe', 'view.check'])
  expect(run.tools.filter(t => t.call.name === 'view.check')).toMatchObject([
    { result: { data: { check: { status: 'failed' } } } }, { result: { data: { check: { status: fixed ? 'passed' : 'failed' } } } }])
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  expect(await readFile(path, 'utf8')).toBe(content.replace(patch.oldText, patch.newText))
  if (!fixed) expect(run.remainingGoal?.join(' ')).toMatch(/第\s*1\s*步|计数/)
})

it.each(['fixed', 'still unmatched', 'hand edited'])('honors an explicit request to correct an uncommitted page repair (%s)', async mode => {
  const content = meterPage.replace('textContent=1', 'textContent=0')
  const steps = meterSteps
  const keep = { oldText: '<body>', newText: '<body lang="zh">' }
  const mistake = { oldText: 'textContent=-1', newText: 'textContent=1' }
  const correction = { retry: '', omit: [2], edits: [{ ...mistake, oldText: mode === 'still unmatched' ? 'textContent=2' : 'textContent=0' }] }
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    { name: 'html.create', input: { content, steps, finish: false } },
    { name: 'file.patch', input: { edits: [keep, mistake], finish: false } },
    { name: 'file.patch', input: correction }, mode === 'fixed' ? '已修复。' : '修复未保存。',
  ], 'supported', async turn => {
    if (turn !== 4) return
    const receipt = JSON.parse(String(requests[3].messages.findLast(m => m.role === 'tool')?.content))
    expect(receipt).toMatchObject({ code: 'patch-mismatch', data: { retry: expect.any(String) } })
    correction.retry = receipt.data.retry
    expect(await readFile(path, 'utf8')).toBe(content)
    if (mode === 'hand edited') {
      const { documentId, epoch, revision } = await documents.open(path)
      await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: content.replace('计数', '我的计数器') } } })
    }
  })
  const path = join(workspace.rootPath, 'index.html')
  previewPage(documents, 'meter', workspace.rootPath, async () => (await readFile(path, 'utf8')).includes('textContent=1') ? '1' : '0')
  const fixed = mode === 'fixed'
  const run = await send('创建能点击加一的计数网页。', {}, fixed ? 'completed' : 'partial')
  expect(requests).toHaveLength(fixed ? 5 : 4)
  expect(requests[3].tools?.find(t => t.function.name === modelToolWireName('file.patch'))?.function)
    .toMatchObject({ parameters: { properties: { retry: { type: 'string' }, omit: { type: 'array' } } } })
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(fixed ? 1 : 0)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toHaveLength(fixed ? 2 : 1)
  expect(await readFile(path, 'utf8')).toBe(fixed ? meterPage.replace(keep.oldText, keep.newText) : content)
  if (mode === 'hand edited')
    expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: content.replace('计数', '我的计数器') } }])
})

it('keeps the original failure and saved edit in an explicitly continued repair', async () => {
  const content = meterPage.replace('textContent=1', 'textContent=0')
  const steps = meterSteps
  const edit = { oldText: 'textContent=0', newText: 'textContent=1' }
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    { name: 'html.create', input: { content, steps, finish: false } },
    { name: 'file.patch', input: { ...edit, finish: false } }, '已修复计数，实点通过。'])
  previewPage(documents, 'meter', workspace.rootPath, async () =>
    (await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).includes(edit.newText) ? '1' : '0')
  await send('修好计数后，再告诉我修改内容。')
  expect(requests).toHaveLength(4)
  expect(pageEvidence(requests[3])).toMatchObject({
    savedPatch: { ...edit, beforeRevision: 0, revision: 1, priorFailure: expect.stringMatching(/第 1 步/) },
    data: { interaction: { status: 'passed' } },
  })
})

it('keeps an intervening human edit unsaved when the author repairs the reviewed page', async () => {
  const { send, documents, workspace, requests } = await authorFixture([loadPage, continuePage,
    { name: 'file.patch', input: { path: 'index.html', oldText: '<body>', newText: '<body style="color:navy">' } }], 'supported', async turn => {
    if (turn !== 3) return
    const { documentId, epoch, revision } = await documents.open(join(workspace.rootPath, 'index.html'))
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: finishPage.input.content.replace('计数', '我的计数器') } } })
  })
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('创作网页并调整颜色。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(run.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: finishPage.input.content.replace('计数', '我的计数器') } }])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it('hands off a human revision made during the check and continues from the unsaved version', async () => {
  const { send, documents, workspace, requests, service } = await authorFixture([loadPage, submitPage, '当前稿有手改，尚未核实。', load('file.patch'),
    { name: 'file.patch', input: { path: 'index.html', oldText: '<body>', newText: '<body style="color:navy">' } }, '留在当前稿。'])
  const source = finishPage.input.content.replace('计数', '我的计数器')
  previewPage(documents, 'ok', workspace.rootPath, async documentId => {
    const { epoch, revision } = documents.registry.get(documentId).read()
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    return '1'
  })
  const first = await send('创建一个计数网页。', {}, 'partial')
  expect(requests).toHaveLength(3)
  const draft = await service.events.findEvent(first.input.conversationId, first.runId + ':' + HTML_DRAFT_COMMIT_ITEM_ID)
  const documentId = draft && htmlDraftDocumentId(draft)
  expect(documentId).toBeTruthy()
  const session = documents.registry.get(documentId!)
  expect(session.read()).toMatchObject({ dirty: true, model: { source } })
  const { epoch, revision } = session.read()
  await send('保留我的文字，把正文改成藏青色，不要保存。', {
    documents: [{ documentId: documentId!, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(JSON.stringify(requests[3].messages)).toContain('我的计数器')
  expect(session.read()).toMatchObject({ dirty: true, model: { source: source.replace('<body>', '<body style="color:navy">') } })
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it.each(['observe', 'check', 'warning', 'directory'] as const)('submits once and reviews ordinary writes without another observation (%s)', async mode => {
  const write = mode === 'directory' ? { ...finishPage, input: { ...finishPage.input, path: '.', name: 'index.html' } } : writePage
  const replies = mode === 'directory' ? [load('file.write'), write] : mode === 'check' ? [load('run'), [write, runCounter]] : [write]
  const { send, documents, workspace, requests } = await authorFixture([...replies, '计数页已保存。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const preview = previewPage(documents, mode === 'warning' ? 'warning' : 'ok')
  const path = join(workspace.rootPath, 'index.html')
  const run = await send('创建计数网页 index.html。')
  expect(requests).toHaveLength(replies.length + 1)
  expect(JSON.stringify(requests.at(-1)!.messages)).toContain('工作流回执')
  expect(executionFinalReply(run)).toBe('计数页已保存。')
  expect(preview.mock.calls.map(call => call[2])).toEqual([mode === 'check' ? checkPage : { name: 'view.observe', input: { path, detail: 'state' } }])
  if (mode === 'check') expect(run.tools[2]?.result).toMatchObject({ kind: 'read', data: { check: { status: 'passed' } } })
  expect(await readFile(path, 'utf8')).toBe(finishPage.input.content)
})

it('returns a direct text submission without requesting a page preview or repeating the draft', async () => {
  const body = '入口处请出示纸质票。'
  const { send, workspace, requests } = await fixture([
    { name: 'write', input: { to: 'notice.txt', body, finish: true } },
  ])
  const run = await send('写一份简短入场须知，存到 notice.txt。')
  expect(requests).toHaveLength(1)
  expect(run.tools.map(t => t.call.name)).toEqual(['file.write'])
  const review = String(run.messages[run.deliveryReplyIndex!].content)
  expect(review).toContain('已保存')
  expect(review).toContain('notice.txt')
  expect(review).not.toContain(body)
  expect(await readFile(join(workspace.rootPath, 'notice.txt'), 'utf8')).toBe(body)
})

it.each(['read', 'continue', 'finish'] as const)('settles one mixed batch with an attached check (%s)', async mode => {
  const { send, documents, workspace, requests } = await authorFixture([load('run'), [
    { name: 'write', input: { to: '说明.txt', body: '已附说明', ...(mode === 'continue' && { finish: false }) } },
    writePage, runCounter,
    ...(mode === 'read' ? [{ name: 'read' as const, input: { from: '参考.txt' } }] : []),
  ], '已收到。'])
  await writeFile(join(workspace.rootPath, '参考.txt'), '还需补充另一页说明')
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('写计数页和说明，试一次按钮。')
  expect(requests).toHaveLength(3)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toMatchObject([
    { result: { kind: 'read', data: { check: { status: 'passed' } } } }])
  if (mode === 'read') expect(JSON.stringify(requests[2].messages)).toContain('还需补充另一页说明')
  expect(await readFile(join(workspace.rootPath, '说明.txt'), 'utf8')).toBe('已附说明')
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

it('clears a startup failure after an unmarked draft is repaired in the editor, without saving the patch', async () => {
  const { send, workspace, documents } = await authorFixture([load('file.patch'),
    { name: 'write', input: { to: 'index.html', body: finishPage.input.content.replace('=1', '=bad') } },
    { name: 'file.patch', input: { path: 'index.html', oldText: '=bad', newText: '=1' } }, '已修正预览。'])
  previewPage(documents, 'initial-error', workspace.rootPath)
  const run = await send('写一份计数器原件，修正预览。')
  const views = run.tools.filter(t => t.call.name === 'view.observe')
  expect(views[0].observationFailure?.message).toContain('counter is undefined')
  expect(views[1].result).toMatchObject({ data: { dirty: true, identity: { revision: 1 }, errors: [] } })
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toContain('=bad')
})

it.each(['entry', 'late module'] as const)('sends both assembled page images in the next model turn when requested on the %s', async mode => {
  const page = { name: 'file.write' as const, input: { path: 'index.html', mode: 'create',
    content: '<!doctype html><button>计数</button><script src="app.js"></script>', ...(mode === 'entry' && { preview: 'both' }) } }
  const script = { name: 'file.write' as const, input: { path: 'app.js', mode: 'create',
    content: 'document.title="计数"', ...(mode === 'late module' && { preview: 'both' }) } }
  const batches = mode === 'entry' ? [[page, script]] : [page, script]
  const { send, documents, workspace, requests } = await authorFixture([load('file.write'), ...batches, '已看过两种画面。'])
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
  const captures: { documentId: string; epoch: string; revision: number; script: string }[] = []
  documents.tools.configureHostServices({ htmlActions: {
    execute: async (_, { documentId, epoch, revision }, action) => {
      const { detail, viewport } = action.input as { detail: string; viewport?: { width: number; height: number } }
      if (detail === 'overview') captures.push({ documentId, epoch, revision, script: await readFile(join(workspace.rootPath, 'app.js'), 'utf8') })
      return { source: 'isolated-html-preview', identity: { documentId, epoch, revision }, detail,
        viewport, readyState: 'complete', errors: [], elements: [], ...(detail === 'overview' && {
          image: { resourceId: 'preview-' + viewport?.width, mimeType: 'image/png', byteLength: png.length, width: 1, height: 1 },
        }) }
    },
    readResource: async () => ({ mimeType: 'image/png', bytes: png }),
  } })
  const run = await send('分文件做一页计数器，看看桌面和手机画面。')
  expect(requests).toHaveLength(batches.length + 2)
  expect(captures).toHaveLength(2)
  expect(captures[0].script).toBe(script.input.content)
  expect(captures[1]).toEqual(captures[0])
  const lastWrite = run.tools.findLast(t => t.call.name === 'file.write')!
  const views = run.tools.filter(t => t.requestId === lastWrite.requestId && t.call.name === 'view.observe')
  const path = join(workspace.rootPath, 'index.html')
  expect(views.map(t => [t.origin, t.call.input])).toEqual([
    ['host', { path, detail: 'low', viewport: { width: 1280, height: 800 } }],
    ['host', { path, detail: 'low', viewport: { width: 390, height: 844 } }],
  ])
  const images = requests.at(-1)!.messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
    .filter(part => (part as { type?: string })?.type === 'image_url')
  expect(images).toHaveLength(2)
  for (const image of images) expect(image).toMatchObject({ image_url: { detail: 'low', url: expect.stringMatching(/^data:image\/png;base64,./) } })
})

it('previews a staged page on receipt and as its siblings arrive, without workflow or interactive package', async () => {
  const create = (to: string, body: string) => ({ name: 'write' as const, input: { to, body } })
  const { send, documents, workspace, service, requests } = await authorFixture([
    [create('data.js', 'const n=7'), create('index.html',
      '<!doctype html><link rel="stylesheet" href="a.css"><button>计数</button><script src="data.js"></script><script src="app.js"></script>')],
    create('a.css', 'body { color: orange }'), create('app.js', 'document.title=String(n)'), '已写好。'])
  const options = service.engine['options']
  options.interactiveCreation = false
  options.workflowLibrary = undefined
  vi.spyOn(documents.tools, 'supportsPlanAuthors').mockReturnValue(false)
  previewPage(documents, 'ok', workspace.rootPath)
  const note = join(workspace.rootPath, 'brief.txt')
  await writeFile(note, '七次计数')
  const run = await send('按资料完成原件。', { fileContext: { openFiles: [], references: [{ path: note, scope: 'file', pinned: true }] } })
  expect(run.tools.map(t => t.call.name)).toEqual(['file.write', 'file.write', 'view.observe', 'file.write', 'view.observe', 'file.write', 'view.observe'])
  expect(JSON.stringify(requests[1].messages)).toContain('本批原件装配后的预览')
  expect(run.tools.at(-1)).toMatchObject({ origin: 'host', result: { kind: 'read', data: { readyState: 'complete' } } })
  expect(requests).toHaveLength(4)
  expect(JSON.stringify(requests[3].messages)).toContain('本批原件装配后的预览')
  expect(toolsIn(requests[0])).toEqual(authorMenu)
  const writes = requests.map(r => r.tools?.find(t => t.function.name === modelToolWireName('write')))
  expect(JSON.stringify(writes[0])).toContain('"body"')
  expect(JSON.stringify(writes[0])).toContain('"offline"')
  for (const write of writes.slice(1)) expect(write).toEqual(writes[0])
})

it('keeps the delivery contract stable across a pinned multi-file creation without authorizing a premature save', async () => {
  const early = { name: 'write' as const, input: { to: 'notes.txt', body: [{ old: '原文', text: '改写' }], offline: 'out.html' } }
  const { send, documents, workspace, requests } = await authorFixture([early,
    { name: 'write', input: { to: 'data.js', body: 'const n = 7' } },
    { name: 'write', input: { to: 'index.html',
      body: '<!doctype html><script src="data.js"></script><button>计数</button>' } },
    { name: 'write', input: { to: 'index.html', body: [{ old: '计数', text: '新计数' }], offline: 'out.html' } },
    '已检查。'])
  const note = join(workspace.rootPath, 'notes.txt')
  await writeFile(note, '原文')
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('按固定资料制作互动作品。', { fileContext: { references: [{ path: note, scope: 'file', pinned: true }], openFiles: [] } })
  const writes = requests.map(r => r.tools?.find(t => t.function.name === modelToolWireName('write')))
  expect(JSON.stringify(writes[0])).toContain('"offline"')
  for (const write of writes.slice(1)) expect(write).toEqual(writes[0])
  expect(run.tools[0].call.name).toBe('file.patch')
  expect(run.tools[0].result?.kind).toBe('error')
  expect(await readFile(note, 'utf8')).toBe('原文')
  expect(await readFile(join(workspace.rootPath, 'out.html'), 'utf8')).toContain('新计数')
})

it.each(['ok', 'error', 'repair'] as const)('offers observation and checks after writing a page from two pins without discovery (%s)', async mode => {
  const title = '滨江灯塔参观记录'
  const row = '三班,37'
  const instruction = '根据两份固定资料做一页到场记录，保存为 index.html。'
  const patch = { oldText: 'counter.value', newText: '37' }
  const source = '<!doctype html><html><body><h1>' + title + '</h1><p>三班到场 <span id="count"></span> 人</p>'
    + '<script>document.getElementById("count").textContent=' + (mode === 'ok' ? patch.newText : patch.oldText) + ';</script></body></html>'
  const { send, documents, workspace, requests } = await authorFixture([
    { name: 'write', input: { to: 'index.html', body: source, ...(mode === 'repair' && { finish: false }) } },
    ...mode === 'repair' ? [{ name: 'write' as const, input: { to: 'index.html', body: [{ old: patch.oldText, text: patch.newText }], finish: true } }] : [],
    '已完成。'])
  const path = join(workspace.rootPath, 'index.html')
  const note = join(workspace.rootPath, '题头.txt'), table = join(workspace.rootPath, '到场.csv')
  await writeFile(note, title)
  await writeFile(table, '班级,人数\n' + row)
  previewPage(documents, mode === 'repair' ? 'initial-error' : mode, workspace.rootPath)
  const run = await send(instruction, {
    fileContext: { openFiles: [], references: [note, table].map(path => ({ path, scope: 'file' as const, pinned: true })) },
  }, mode === 'error' ? 'partial' : 'completed')
  expect(toolsIn(requests[0])).toEqual(authorMenu)
  expect(run.tools.some(t => t.call.name === 'tools.load' || t.call.name === 'file.list')).toBe(false)
  expect(requests[1].tools).toEqual(requests[0].tools)
  const author = JSON.stringify(requests[0].messages)
  expect(author).toContain(instruction)
  expect(author).toContain(title)
  expect(author).toContain(row)
  expect(author).toContain('index.html')
  expect(run.requests).toHaveLength(requests.length)
  expect(run.tools.slice(0, 2).map(t => [t.origin ?? 'model', t.call.name])).toEqual([
    ['model', 'file.write'], ['host', 'view.observe']])
  expect(run.tools[1]?.call.input).toMatchObject({ path, detail: 'state' })
  expect(await readFile(path, 'utf8')).toBe(mode === 'repair' ? source.replace(patch.oldText, patch.newText) : source)
  if (mode === 'repair') {
    expect(run.tools.slice(2).map(t => t.call.name)).toEqual(['file.patch', 'file.save', 'view.observe'])
    expect(run.tools.at(-1)).toMatchObject({ origin: 'host', result: { data: { identity: { revision: 1 }, errors: [] } } })
  } else expect(run.tools).toHaveLength(2)
  expect(requests).toHaveLength(mode === 'repair' ? 3 : 2)
  if (mode !== 'ok') expect(JSON.stringify(requests[1].messages)).toContain('counter is undefined')
})

it('routes a two-pin creation fault straight back to the author with only the targeted fix', async () => {
  const issue = 'counter is undefined'
  const source = '<!doctype html><html><body>三班<script>document.title=counter.value</script></body></html>'
  const { send, documents, workspace, requests } = await fixture([
    { name: 'produce', input: { action: 'create', to: 'index.html' } }, source,
    JSON.stringify([{ old: 'counter.value', text: '37' }]),
  ])
  const note = join(workspace.rootPath, '题头.txt'), table = join(workspace.rootPath, '到场.csv')
  await writeFile(note, '三班')
  await writeFile(table, '班级,人数\n三班,37')
  previewPage(documents, 'initial-error', workspace.rootPath)
  const run = await send('用两份资料创建到场记录网页，标题用人数。', {
    fileContext: { openFiles: [], references: [note, table].map(path => ({ path, scope: 'file' as const, pinned: true })) },
  })
  expect(requests).toHaveLength(3)
  expect(toolsIn(requests[0])).toEqual(productionMenu)
  for (const i of [1, 2]) {
    expect(toolsIn(requests[i])).toEqual([])
    expect(JSON.stringify(requests[i].messages)).toContain('三班,37')
  }
  const receipt = String(run.messages[run.deliveryReplyIndex!].content)
  expect(receipt).toContain('已保存')
  expect(receipt).not.toContain('counter.value')
  expect(receipt).not.toContain('三班,37')
  expect(receipt).not.toContain(issue)
  expect(JSON.stringify(requests[2].messages)).toContain(issue)
  expect(JSON.stringify(requests[2].messages)).toContain('counter.value')
  expect(run.tools.map(t => t.call.name)).toEqual(['file.write', 'view.observe', 'view.observe', 'file.patch', 'file.save', 'view.observe'])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(source.replace('counter.value', '37'))
})
it.each(['html.create', 'file.write'] as const)('hands over a text fragment match as unverified without replaying the click (%s)', async mode => {
  const { send, documents, requests, workspace, service } = await authorFixture(mode === 'file.write'
    ? [load('run'), [writePage, runCounter], '第一步未核实。'] : [loadPage, submitPage, '第一步未核实。'])
  if (mode === 'file.write') await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const clicked = vi.fn(async () => '1，请继续。')
  previewPage(documents, 'ok', workspace.rootPath, clicked)
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(executionFinalReply(run)).toBe('第一步未核实。')
  expect(clicked).toHaveBeenCalledTimes(1)
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({ data: {
    check: { status: 'unverified', steps: [{ expectation: { status: 'unverified', reason: 'text-not-observed' } }] } } })
  expect(run.remainingGoal?.join(' ')).toMatch(/第\s*1\s*步未核实/)
  expect(await service.events.findEvent(run.input.conversationId, run.runId + ':terminal'))
    .toMatchObject({ type: 'run.end', data: { status: 'partial', remainingGoal: run.remainingGoal } })
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})

const scriptFailure = { ...continuePage, input: { ...continuePage.input, content:
  submitPage.input.content.replace('</body>', '<p>不要回传整页</p><script>counter++;</script></body>') } }
const fixScript = { name: 'file.patch' as const, input: { oldText: 'counter++;', newText: 'let counter = 1;' } }

it.each(['file.write', 'html.create'])('uses a normal version-bound patch and rechecks a load error (%s)', async method => {
  const write = method === 'file.write'
    ? { ...writePage, input: { ...writePage.input, body: scriptFailure.input.content, finish: false } } : scriptFailure
  const edit = method === 'file.write'
    ? { name: 'write' as const, input: { to: 'index.html', body: [{ old: fixScript.input.oldText, text: fixScript.input.newText }], finish: true } } : fixScript
  const { send, documents, workspace, requests } = await authorFixture([...(method === 'html.create' ? [loadPage] : []), write, edit, '已修复脚本。'])
  const clicked = vi.fn(async () => '1')
  previewPage(documents, method === 'file.write' ? 'state-error' : 'missing-counter', workspace.rootPath, clicked)
  const run = await send('创建能点击加一的计数网页。')
  expect(requests).toHaveLength(method === 'html.create' ? 4 : 3)
  const repair = requests[method === 'html.create' ? 2 : 1]
  expect(toolsIn(repair)).toContain(modelToolWireName(method === 'file.write' ? 'write' : 'file.patch'))
  expect(JSON.stringify(repair.messages)).toContain('counter++;')
  const page = documents.registry.findOpenFile(join(workspace.rootPath, 'index.html'))!.readIdentity()
  const version = 'document:' + page.documentId + ':' + page.epoch + ':'
  expect(run.tools.filter(t => ['file.patch', 'file.save'].includes(t.call.name))).toMatchObject([
    { call: { name: 'file.patch', ...(method === 'html.create' && { input: { expectedVersion: version + '0' } }) },
      result: { data: { beforeVersion: version + '0', afterVersion: version + '1' } } },
    { origin: 'host', call: { name: 'file.save' }, result: { data: { savedRevision: 1, dirty: false } } },
  ])
  if (method === 'html.create') expect(clicked).toHaveBeenCalledTimes(1)
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(scriptFailure.input.content.replace('counter++;', 'let counter = 1;'))
})

it('keeps a human revision made during a located script repair', async () => {
  const { send, documents, workspace, requests } = await authorFixture([loadPage, scriptFailure, fixScript], 'supported', async turn => {
    if (turn !== 3) return
    const { documentId, epoch, revision } = await documents.open(join(workspace.rootPath, 'index.html'))
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: '<p>我的新稿</p>' } } })
  })
  previewPage(documents, 'missing-counter', workspace.rootPath)
  const run = await send('创建计数网页。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(run.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(run.tools.find(t => t.call.name === 'file.patch')).toMatchObject({ notInvokedReason: 'kept-current' })
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source: '<p>我的新稿</p>' } }])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(scriptFailure.input.content)
})

it('repairs a load failure before dispatching the original steps once', async () => {
  const bad = '<script>counter()</script>'
  const content = submitPage.input.content.replace('</body>', bad + '</body>')
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    { ...continuePage, input: { ...continuePage.input, content } },
    { name: 'file.patch', input: { path: 'index.html', oldText: bad, newText: '' } }, '脚本已修复。'])
  const clicked = vi.fn(async () => (await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).includes(bad) ? '计数' : '1')
  previewPage(documents, 'initial-error', workspace.rootPath, clicked)
  const run = await send('创建能点击加一的计数网页。')
  expect(requests).toHaveLength(4)
  expect(JSON.stringify(requests[2].messages)).toContain('counter is undefined')
  expect(clicked).toHaveBeenCalledTimes(1)
  expect(run.tools.filter(t => t.call.name === 'view.check')).toMatchObject([
    { result: { data: { check: { status: 'passed' } } } }])
})

it.each([false, true])('reports a runtime error to the requested recipient (finish=%s)', async finish => {
  const { send, documents, requests, workspace } = await authorFixture([
    { ...writePage, input: { ...writePage.input, finish } }, '网页已保存，预览未通过。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  previewPage(documents, 'error')
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[1].messages)).toContain('counter is undefined')
  if (finish) expect(run.remainingGoal?.join(' ')).toContain('counter is undefined')
})

it('reports a missing script to the model even if the page loaded without errors', async () => {
  const content = finishPage.input.content.replace('</body>', '<script src="counter.js"></script></body>')
  const { send, documents, requests } = await authorFixture([loadPage, { ...submitPage, input: { content, finish: false } }, '还缺少脚本。'])
  previewPage(documents)
  await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(JSON.stringify(requests[2].messages.filter(message => message.role !== 'assistant'))).toContain('counter.js')
})

it.each([true, false])('checks the saved resource references again after a patch (fixed=%s)', async fixed => {
  const tag = '<script src="counter.js"></script>'
  const content = finishPage.input.content.replace('</body>', tag + '</body>')
  const { send, documents, requests, workspace } = await authorFixture([loadPage, { ...submitPage, input: { content, finish: false } },
    { name: 'file.patch', input: { path: 'index.html', oldText: tag, newText: fixed ? '<!-- inline -->' : tag + '<!-- still missing -->' } },
    fixed ? '已修复。' : '仍缺 counter.js。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('创建计数网页 index.html。', {}, fixed ? 'completed' : 'partial')
  expect(requests).toHaveLength(4)
  if (!fixed) expect(run.remainingGoal?.join(' ')).toContain('counter.js')
})

it('exports only the new entry after expanding tools from a continued html.create draft', async () => {
  const first = finishPage.input.content.replace('计数', '首稿计数')
  const second = finishPage.input.content.replace('计数', '新稿计数')
  const { send, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { path: 'a.html', content: first, finish: false } },
    { name: 'tools.load', input: {} },
    { name: 'file.write', input: { mode: 'create', path: 'b.html', content: second, destination: 'show.html', finish: true } }, '已导出新稿。',
  ])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('保留 a.html 首稿，另做 b.html，仅把新稿导出为 show.html。')
  expect(requests).toHaveLength(5)
  const patch = (turn: number) => requests[turn].tools?.find(t => t.function.name === modelToolWireName('file.patch'))
  expect(patch(2)).toBeDefined()
  expect(JSON.stringify(patch(2))).not.toMatch(/"(path|target|deliver)"/)
  expect(patch(3)).toBeDefined()
  expect(JSON.stringify(patch(3))).not.toContain('"deliver"')
  expect(run.tools.filter(t => ['file.patch', 'file.save'].includes(t.call.name))).toEqual([])
  const writes = run.tools.filter(t => t.call.name === 'file.write')
  expect(writes).toHaveLength(2)
  expect(writes[1].revisionDelivery).toMatchObject({ path: join(workspace.rootPath, 'b.html'), destination: 'show.html' })
  expect(run.tools.filter(t => t.call.name === 'document.export')).toMatchObject([
    { origin: 'host', call: { input: { format: 'html-offline', destination: 'show.html' } } },
  ])
  const source = (name: string) => readFile(join(workspace.rootPath, name), 'utf8')
  expect(await source('a.html')).toBe(first)
  expect(await source('b.html')).toBe(second)
  const show = await source('show.html')
  expect(show).toContain('新稿计数')
  expect(show).not.toContain('首稿计数')
})

it.each(['all', 'named', 'direct'] as const)('exports a continued html.create entry when its last linked script arrives (%s)', async choice => {
  const page = '<!doctype html><h1>展板</h1><script src="data.js"></script>'
  const script = 'document.title="海岬观测站"'
  const { send, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { content: page, finish: false } },
    ...choice === 'direct' ? [] : [{ name: 'tools.load' as const, input: choice === 'named' ? { names: ['file.write'] } : {} }],
    { name: 'file.write', input: { mode: 'create', path: 'data.js', content: script, destination: 'show.html', finish: true } }, '已导出独立页。',
  ])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('保留展板的 index.html 和 data.js，另交一份独立的 show.html。')
  expect(requests).toHaveLength(choice === 'direct' ? 4 : 5)
  expect(requests.at(-2)!.tools?.map(t => t.function.name)).toContain(modelToolWireName('file.write'))
  expect(run.tools.filter(t => t.call.name === 'file.write')).toMatchObject([
    { origin: 'host' }, { revisionDelivery: { path: join(workspace.rootPath, 'index.html'), destination: 'show.html' } },
  ])
  expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(1)
  const source = (name: string) => readFile(join(workspace.rootPath, name), 'utf8')
  expect(await source('index.html')).toBe(page)
  expect(await source('data.js')).toBe(script)
  const show = await source('show.html')
  expect(show).toContain('展板')
  expect(show).toContain('海岬观测站')
  expect(show).not.toMatch(/<script\b[^>]*\bsrc=["']data\.js["']/i)
})

it('delivers the current entry on a later patch to a script added directly after html.create', async () => {
  const content = '<!doctype html><h1>步数记录</h1><script src="step.js"></script>'
  const { send, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { content, finish: false } },
    { name: 'file.write', input: { mode: 'create', path: 'step.js', content: 'document.title="初始步数"' } },
    { name: 'write', input: { to: 'step.js', body: [{ old: '初始步数', text: '实际步数' }],
      offline: 'show.html', finish: true } },
    '已导出独立网页。',
  ])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('先写步数记录页面和脚本，修改脚本标题后再交独立网页。')
  const patch = run.tools.find(t => t.call.name === 'file.patch')!
  expect(requests, JSON.stringify(patch?.result)).toHaveLength(5)
  expect(JSON.stringify(requests[4].messages)).toContain('show.html')
  expect(run.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['tools.load', 'html.create', 'file.write', 'file.patch'])
  expect(requests[3].tools?.find(t => t.function.name === modelToolWireName('write'))?.function)
    .toHaveProperty('parameters.properties.offline')
  expect(patch.revisionDelivery).toMatchObject({ path: join(workspace.rootPath, 'index.html'), destination: 'show.html' })
  expect(run.tools.filter(t => t.call.name === 'document.export')).toMatchObject([{ origin: 'host', requestId: patch.requestId }])
  const source = (name: string) => readFile(join(workspace.rootPath, name), 'utf8')
  expect(await source('index.html')).toBe(content)
  expect(await source('step.js')).toBe('document.title="实际步数"')
  const show = await source('show.html')
  expect(show).toContain('步数记录')
  expect(show).toContain('实际步数')
  expect(show).not.toContain('初始步数')
})

it('R2 B01 leaves the single-page window and reports the actual second revision on a new file.write', async () => {
  const first = finishPage.input.content.replace('<body>', '<body><p>第一页</p>')
  const second = finishPage.input.content.replace('<body>', '<body><img src="second.png">')
  let reviewWindow: PageReviewWindow | undefined
  const { send, service, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { path: 'a.html', content: first, finish: false } },
    { name: 'tools.load', input: {} },
    { name: 'file.write', input: { path: 'b.html', mode: 'create', content: second, finish: false } },
    '第二页仍缺插图。'],
    'supported', async turn => {
      if (turn === 5) reviewWindow = structuredClone(service.engine['active'].values().next().value?.pageWindow)
    })
  previewPage(documents)
  const run = await send('制作 a.html 和 b.html 两页计数器，第二页带插图。', {}, 'partial')
  expect(requests).toHaveLength(5)
  expect(pageEvidence(requests[2])).toMatchObject({ data: { savedPage: join(workspace.rootPath, 'a.html') }, draft: { source: first } })
  expect(toolsIn(requests[3])).toContain(modelToolWireName('file.write'))
  const writes = run.tools.filter(t => t.call.name === 'file.write')
  expect(writes).toHaveLength(2)
  const path = join(workspace.rootPath, 'b.html')
  expect(reviewWindow).toBeUndefined()
  const receipt = requests[4].messages.findLast(m => m.role === 'tool' && m.tool_call_id === writes[1].providerCallId)
  expect(JSON.parse(String(receipt?.content))).toMatchObject({ data: { path, missing: ['second.png'],
    afterVersion: (writes[1].result as { data: { afterVersion: string } }).data.afterVersion } })
  expect(run.remainingGoal?.join(' ')).toContain('b.html（second.png）')
  expect(await readFile(path, 'utf8')).toBe(second)
})

it.each(['b.html', 'a.html'])('R2 B02 clears an unsaved illustration only when the same page is delivered (%s)', async path => {
  const samePage = path === 'a.html'
  const { send, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { path: 'a.html', content: '<img src="cw-result:artwork">', illustration: '云朵', finish: false } },
    { ...submitPage, input: { ...submitPage.input, path } }, samePage ? '已改用无图版。' : '插图仍缺失。'])
  previewPage(documents)
  const run = await send(samePage ? '制作 a.html，无法生成插画时改用无图版。' : '制作带插图的 a.html 和计数页 b.html。',
    {}, samePage ? 'completed' : 'partial')
  expect(requests).toHaveLength(4)
  expect(run.tools.filter(t => t.call.name === 'html.create').map(t => t.result)).toMatchObject([
    { data: { savedPage: null, missing: ['cw-result:artwork'] } },
    { data: { savedPage: join(workspace.rootPath, path), interaction: { status: 'passed' } } }])
  expect(await readFile(join(workspace.rootPath, path), 'utf8')).toBe(finishPage.input.content)
  if (!samePage) {
    await expect(readFile(join(workspace.rootPath, 'a.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(run.remainingGoal?.join(' ')).toContain('a.html')
    expect(run.remainingGoal?.join(' ')).toContain('cw-result:artwork')
  }
})

it.each([true, false])('R2 B02 settles a text reply from the latest saved references (remove script=%s)', async remove => {
  const tag = '<script src="counter.js"></script>'
  const content = remove ? finishPage.input.content.replace('</body>', tag + '</body>') : finishPage.input.content
  const oldText = remove ? tag : '</body>'
  const newText = remove ? '<!-- inline -->' : '<img src="new.png"></body>'
  const { send, documents, requests, workspace } = await authorFixture([loadPage,
    { name: 'html.create', input: { content, finish: false } },
    { name: 'file.patch', input: { path: 'index.html', oldText, newText, finish: false } },
    '计数页已保存。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('制作计数页，调整资源引用后再说明。', {}, remove ? 'completed' : 'partial')
  expect(requests).toHaveLength(4)
  expect(pageEvidence(requests[2]).data.missing).toEqual(remove ? ['counter.js'] : [])
  expect(pageEvidence(requests[3])).toMatchObject({ savedPatch: { oldText, newText }, data: { missing: remove ? [] : ['new.png'] } })
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(content.replace(oldText, newText))
  expect((run.remainingGoal ?? []).join(' ')).not.toContain('counter.js')
  if (!remove) expect(run.remainingGoal?.join(' ')).toContain('new.png')
})

it.each(['together', 'later', 'opened', 'same-batch', 'manual', 'refreshed', 'new-link'] as const)('delivers the newly written entry after its last script patch (%s)', async mode => {
  const page = { name: 'write' as const, input: { to: 'index.html',
    body: '<!doctype html><html><body><button>计数</button><script src="app.js"></script></body></html>' } }
  const script = { name: 'write' as const, input: { to: 'app.js', body: 'document.title="v1"' } }
  const link = '<script src="app.js"></script>'
  if (mode === 'new-link') page.input.body = page.input.body.replace(link, '')
  const edit = { name: 'write' as const, input: { to: 'app.js', body: [{ old: 'v1', text: 'v2' }] } }
  const delivery = { offline: 'out.html' }
  const entry = { name: 'write' as const, input: { to: 'index.html', body: [{ old: '计数', text: '开始计数' }], ...delivery } }
  const { send, documents, workspace, requests } = await authorFixture([
    ...(mode === 'later' || mode === 'refreshed' ? [page, script] : [[script, page]]),
    mode === 'manual' || mode === 'refreshed' ? entry : mode === 'same-batch' ? [edit, entry] :
      [...(mode === 'new-link' ? [{ name: 'write' as const, input: { to: 'index.html', body: [{ old: '</body>', text: link + '</body>' }] } }] : []),
        { ...edit, input: { ...edit.input, ...delivery } }],
    '已交件。'], 'supported', async turn => {
      if (mode === 'opened' && turn === 2) await documents.open(join(workspace.rootPath, 'app.js'))
      if (mode === 'refreshed' && turn === 3) {
        const session = documents.registry.findOpenFile(join(workspace.rootPath, 'index.html'))!
        await documents.refreshHtmlFile(session.read(), () => {})
        expect(session.read().revision).toBeGreaterThan(0)
      }
      if (mode === 'manual' && turn === 2) {
        const { documentId, epoch, revision } = await documents.open(join(workspace.rootPath, 'app.js'))
        await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
          mutation: { type: 'command', command: { type: 'markdown.replace', source: 'document.title="手改"' } } })
      }
    })
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('把网页和配套脚本写好，改好第二版再交独立页。', {}, mode === 'manual' ? 'partial' : 'completed')
  if (mode === 'manual') {
    expect(run.tools.filter(t => t.call.name === 'document.export')).toHaveLength(0)
    const js = join(workspace.rootPath, 'app.js')
    expect(documents.registry.findOpenFile(js)?.read()).toMatchObject({ dirty: true, model: { source: 'document.title="手改"' } })
    expect(await readFile(js, 'utf8')).toBe(script.input.body)
    return
  }
  const detail = JSON.stringify(run.tools.map(t => [t.call.name, t.result?.kind === 'error' ? t.result : t.result?.kind]))
  expect(run.tools.filter(t => t.call.name === 'document.export'), detail).toHaveLength(1)
  const version = mode === 'refreshed' ? 'v1' : 'v2'
  expect(await readFile(join(workspace.rootPath, 'app.js'), 'utf8')).toContain(version)
  expect(await readFile(join(workspace.rootPath, 'out.html'), 'utf8')).toContain(version)
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain('局改后的交付回执')
})

it.each(['deliver', 'open-note', 'draft', 'failed-later', 'competing'] as const)('settles the selected revision after a mixed batch (%s)', async mode => {
  const script = { name: 'file.write' as const, input: { mode: 'create', path: 'app.js', content: 'document.title="初稿"' } }
  const page = { name: 'file.write' as const, input: { mode: 'create', path: 'index.html',
    content: '<!doctype html><html><body><button>计数</button><script src="app.js"></script></body></html>' } }
  const note = { name: 'file.write' as const, input: { mode: 'create', path: 'notes.txt', content: '编辑说明' } }
  const initial = mode === 'open-note' ? [script, note, page] : [script, page]
  const { send, workspace, documents, requests } = await authorFixture([load('file.write', 'file.patch'), initial, [
    { name: 'file.patch', input: { path: 'app.js', oldText: '初稿', newText: '新版',
      ...(mode !== 'draft' && { deliver: true, destination: 'reader.html' }) } },
    { name: 'file.patch', input: { path: 'index.html', oldText: mode === 'failed-later' ? '不存在' : '</body>',
      newText: '<script src="help.js"></script></body>', deliver: mode === 'competing' } },
    { name: 'file.write', input: { mode: 'create', path: 'help.js', content: 'document.title+="附录"' } },
    mode === 'open-note' ? { name: 'file.patch', input: { path: 'notes.txt', oldText: '编辑说明', newText: '另存草稿' } } : note,
  ], '已处理。'], 'supported', async turn => {
    if (turn === 3 && mode === 'open-note') await documents.open(file('notes.txt'))
  })
  previewPage(documents, 'ok', workspace.rootPath)
  const blocked = mode === 'failed-later' || mode === 'competing'
  const file = (name: string) => join(workspace.rootPath, name)
  const run = await send('改好关联文件并另写编辑说明。', {}, blocked ? 'partial' : 'completed')
  expect(requests).toHaveLength(4)
  expect(await readFile(file('notes.txt'), 'utf8')).toBe('编辑说明')
  if (mode === 'open-note') expect(documents.registry.findOpenFile(file('notes.txt'))?.read())
    .toMatchObject({ dirty: true, model: { source: '另存草稿' } })
  const patch = run.tools.find(t => t.call.name === 'file.patch')!
  expect(patch.revisionDelivery?.destination).toBe(mode === 'draft' ? undefined : 'reader.html')
  expect(await readFile(file('app.js'), 'utf8')).toContain('新版')
  if (mode === 'draft' || blocked) {
    expect(run.tools.some(t => t.call.name === 'document.export' || t.call.name === 'file.save')).toBe(false)
    if (blocked) expect(run.remainingGoal?.join(' ')).toContain('reader.html')
    await expect(readFile(file('reader.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  expect(run.tools.filter(t => t.call.name === 'document.export').map(t => t.callId)).toEqual([patch.callId + ':export'])
  expect(await readFile(file('index.html'), 'utf8')).toContain('help.js')
  const out = await readFile(file('reader.html'), 'utf8')
  expect(out).toContain('新版')
  expect(out).toContain('附录')
  expect(out).not.toContain('编辑说明')
})

it.each(['independent', 'removed-link', 'new-link'] as const)('scopes a refused sibling creation to the affected delivery (%s)', async mode => {
  const link = '<script src="extra.js"></script>'
  const name = mode === 'independent' ? 'notes.txt' : 'extra.js'
  const before = '<button>计数</button>' + (mode === 'removed-link' ? link : '')
  const after = '<button>新计数</button>' + (mode === 'new-link' ? link : '')
  const { send, workspace, documents } = await fixture([
    { name: 'produce', input: { action: 'edit', to: 'index.html', project: true, offline: 'reader.html' } },
    '<<<patch index.html>>>\n' + JSON.stringify([{ old: before, text: after }]) + '\n<<<file ' + name + '>>>\n新说明',
    '已处理。'])
  const file = (name: string) => join(workspace.rootPath, name)
  await writeFile(file(name), 'const note="原内容"')
  await writeFile(file('app.js'), 'document.title="规则"')
  await writeFile(file('index.html'), '<!doctype html><html><body>' + before + '<script src="app.js"></script></body></html>')
  const { documentId, epoch, revision } = await documents.open(file('index.html'))
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('修改并交独立网页，同时新建说明。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] }, 'partial')
  expect(await readFile(file(name), 'utf8')).toBe('const note="原内容"')
  const detail = JSON.stringify(run.tools.map(t => [t.call.name, t.effectPaths, t.result?.kind === 'error' ? t.result : t.result?.kind]))
  if (mode !== 'independent') {
    expect(run.remainingGoal?.join(' '), detail).toContain('reader.html')
    await expect(readFile(file('reader.html'))).rejects.toMatchObject({ code: 'ENOENT' })
    return
  }
  expect(run.remainingGoal?.join(' '), detail).toContain(name)
  expect(run.remainingGoal?.join(' ')).not.toContain('reader.html')
  const out = await readFile(file('reader.html'), 'utf8')
  expect(out).toContain('新计数')
  expect(out).toContain('规则')
})

it('adds a new linked file during delivery of an existing hand-edited manuscript', async () => {
  const { send, workspace, documents, requests } = await fixture([
    { name: 'produce', input: { action: 'edit', to: 'index.html', project: true, offline: 'reader.html' } },
    '<<<patch index.html>>>\n' + JSON.stringify([{ old: '</body>', text: '<script src="rules.js"></script></body>' }])
      + '\n<<<file notes.txt>>>\n独立说明\n<<<file rules.js>>>\ndocument.title="新规则"',
  ])
  const file = (name: string) => join(workspace.rootPath, name)
  const source = '<!doctype html><html><body><button>计数</button></body></html>'
  await writeFile(file('index.html'), source)
  const { documentId, epoch, revision } = await documents.open(file('index.html'))
  const session = documents.registry.get(documentId)
  await session.execute({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
    mutation: { type: 'command', command: { type: 'markdown.replace', source: source.replace('计数', '手改计数') } } })
  previewPage(documents, 'ok', workspace.rootPath)
  await send('增加规则后交件与说明。', { documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }] })
  expect(requests).toHaveLength(2)
  expect(session.read().dirty).toBe(false)
  expect(await readFile(file('index.html'), 'utf8')).toContain('rules.js')
  const out = await readFile(file('reader.html'), 'utf8')
  expect(out).toContain('手改计数')
  expect(out).toContain('新规则')
  expect(out).not.toContain('独立说明')
})

it.each(['ordinary', 'direct', 'reply', 'repair', 'write', 'retry-write', 'review-write'] as const)('returns each saved live page to the main conversation once, keeping the pin as source material (%s)', async mode => {
  const repair = mode === 'repair', direct = mode === 'direct' || repair, explain = mode === 'reply'
  const correct = mode === 'review-write', write = mode === 'write' || mode === 'retry-write' || correct
  const patch = (old: string, text = '累计') => ({ name: 'write' as const, input: { body: [{ old, text }], finish: true, reply: correct } })
  const instruction = '只把网页标题改为累计，保存原件。' + (explain ? '请解释原因。' : '')
  const answer = explain ? '已改为累计，更能体现总量。' : correct ? '已保存 card.html，标题改为累计。' : '已保存 card.html'
  const { send, workspace, documents, requests, service, conversationId } = await fixture(write ? [
    ...mode === 'retry-write' ? [patch('不存在的标题')] : [],
    ...correct ? [patch('计数', '合计'), patch('合计'), answer] : [patch('计数')], '上一条说标题已改为累计。',
  ] : [
    ...mode === 'ordinary' ? ['可以修改。'] : [],
    ...direct ? [] : [{ name: 'produce' as const, input: { action: 'edit', to: 'card.html', ...explain && { reply: true } } }],
    ...repair ? [JSON.stringify([{ old: '并不存在的标题', text: '累计' }])] : [],
    JSON.stringify([{ old: '计数', text: '累计' }]), ...explain ? [answer] : [], '上一条说标题已改为累计。',
  ])
  const path = join(workspace.rootPath, 'card.html'), note = join(workspace.rootPath, 'note.txt')
  const initial = '<!doctype html><body><h1>计数</h1><p>原署名</p></body>'
  const draft = initial.replace('原署名', '手改署名')
  await writeFile(path, initial)
  await writeFile(note, '固定材料 计数')
  const pin = await documents.open(note)
  const { documentId, epoch, revision } = await documents.open(path)
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human',
    operationId: randomUUID(), mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  previewPage(documents, 'ok', workspace.rootPath)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'title', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', baseline: '计数', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0 }] }, overrides: {} } }
  const page = { documentId, epoch, revision: revision + 1, writable: [{ kind: 'document' as const }, target],
    selection: [target], htmlFocus: { element: { label: '标题', location: 'h1' } } }
  const input: Partial<ExecutionSendInput> = {
    documents: [{ documentId: pin.documentId, epoch: pin.epoch, revision: pin.revision, pinned: true,
      writable: [{ kind: 'document' }] }, page],
    fileContext: { references: [], openFiles: [{ path, documentId, active: true, format: 'html' }] },
  }
  if (mode === 'ordinary') {
    const chat = await send('这个标题可以修改吗？', input)
    expect(chat.tools).toHaveLength(0)
    expect(requests).toHaveLength(1)
    expect(await readFile(path, 'utf8')).toBe(initial)
  }
  if (direct) {
    await expect(send('改为累计', { ...input, editPageId: pin.documentId })).rejects.toThrow('重新点选')
    expect(requests).toHaveLength(0)
    input.editPageId = documentId
  }
  const start = requests.length
  const run = await send(instruction, input)
  const turns = requests.slice(start)
  expect(turns).toHaveLength(explain || correct ? 3 : mode === 'direct' || mode === 'write' ? 1 : 2)
  if (write) {
    expect(toolsIn(turns[0])).toContain(modelToolWireName('write'))
    expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(correct ? 2 : 1)
    expect(run.tools[0].call.name).toBe('file.patch')
    if (mode === 'retry-write') expect(run.tools[0].result?.kind).toBe('error')
    if (correct) {
      expect(toolsIn(turns[1])).toContain(modelToolWireName('write'))
      const first = turns[1].messages.find(m => typeof m.content === 'string' && m.content.startsWith('工作流回执'))
      expect(first?.content).toContain('已保存')
      expect(first?.content).toContain('已应用的替换内容节选 ["合计"]')
      expect(run.tools.filter(t => t.call.name === 'file.patch')).toHaveLength(2)
    }
  }
  if (!direct) expect(toolsIn(turns[0])).toContain(modelToolWireName('produce'))
  const author = JSON.stringify(turns[direct || write ? 0 : 1].messages)
  expect(author).toContain('固定材料 计数')
  expect(author).toContain('手改署名')
  expect(author).toContain('html-author-field')
  const last = run.messages.findLast(m => typeof m.content === 'string' && m.content.startsWith('工作流回执'))
  const review = explain || correct ? JSON.stringify(turns.at(-1)!.messages) : String(last?.content)
  expect(author).toContain(instruction)
  expect(review).toContain('工作流回执')
  expect(review).toContain('已保存')
  expect(review).toContain('card.html')
  expect(review).not.toContain('固定材料 计数')
  expect(review).not.toContain('<h1>')
  expect(review).toContain('局改 1 处')
  if (write) {
    expect(last?.content).toContain('已应用的替换内容节选 ["累计"]')
  }
  if (repair) {
    expect(JSON.stringify(turns[1].messages)).toContain('上次补丁未写入')
    expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(1)
  }
  expect(correct || explain ? executionFinalReply(run) : run.messages[run.deliveryReplyIndex!].content).toBe(answer)
  if (mode === 'write' || mode === 'ordinary') {
    const history = await service.operate({ type: 'conversation', workspaceId: workspace.workspaceId, conversationId }) as ConversationRecord
    expect(history.messages.filter(m => m.runId === run.runId && m.role === 'assistant').map(m => m.text)).toEqual([answer])
    await send('上一条回执里说了什么？')
    const replayed = requests.at(-1)!.messages.filter(m => m.role === 'assistant' && String(m.content).includes(answer))
    expect(replayed).toHaveLength(1)
  }
  expect(await readFile(path, 'utf8')).toBe(draft.replace('计数', '累计'))
  expect(documents.registry.get(documentId).read().dirty).toBe(false)
  expect(await readFile(note, 'utf8')).toBe('固定材料 计数')
  expect(documents.registry.get(pin.documentId).read().revision).toBe(pin.revision)
})

it.each(['save', 'stop', 'conflict'])('generates a queued page edit during review without writing ahead of it (%s)', async mode => {
  const stop = mode === 'stop', conflict = mode === 'conflict'
  let release!: () => void
  const reviewing = new Promise<void>(resolve => { release = resolve })
  const edit = (old: string, text: string) => ({ name: 'write' as const, input: { body: [{ old, text }], finish: true, reply: true } })
  const { submit, workspace, documents, requests, service, conversationId } = await fixture([
    edit('海风', '晚风'), conflict ? edit('color:blue', 'color:green') : '标题已保存。',
    respond(edit('color:blue', 'color:red'), { prompt_tokens: 200, completion_tokens: 30 }),
    ...conflict ? ['已补上绿色。', '底稿颜色已变，未按旧稿执行。'] : ['颜色已保存。'],
  ], 'supported', async turn => { if (turn === 2) await reviewing })
  const path = join(workspace.rootPath, 'card.html')
  const initial = '<!doctype html><h1 style="color:blue">海风</h1><p>手改署名</p>'
  await writeFile(path, initial)
  const { documentId, epoch } = await documents.open(path)
  previewPage(documents, 'ok', workspace.rootPath)
  const send = (text: string) => submit(text, {
    documents: [{ documentId, epoch, revision: documents.registry.get(documentId).read().revision, writable: [{ kind: 'document' }] }],
    fileContext: { references: [], openFiles: [{ path, documentId, active: true, format: 'html' }] },
  })
  const title = conflict ? '标题改为绿色的晚风，保存。' : '标题改为晚风，保存。'
  const first = await send(title)
  const updated = initial.replace('海风', '晚风')
  let next: string
  try {
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(JSON.stringify(requests[1].messages)).toContain('工作流回执')
    expect(await readFile(path, 'utf8')).toBe(updated)
    next = await send(conflict ? '标题若仍是蓝色，改成红色。' : '把标题改成红色，保存。')
    await vi.waitFor(async () => expect((await service.engine.read(next))?.requests[0]?.timing?.completedAt).toBeDefined())
    expect(toolsIn(requests[2])).toContain(modelToolWireName('write'))
    expect(JSON.stringify(requests[2].messages)).toContain('晚风')
    expect((await service.engine.read(first))?.status).toBe('running')
    expect(await readFile(path, 'utf8')).toBe(updated)
    expect(documents.registry.get(documentId).read().model).toMatchObject({ source: updated })
    if (stop) {
      const stopped = service.operate({ type: 'stop', runId: next })
      await vi.waitFor(async () => expect((await service.engine.read(next))?.status).toBe('stopped'))
      await stopped
    }
  } finally { release() }
  const [a, b] = await Promise.all([service.engine.wait(first), service.engine.wait(next)])
  expect(a.status).toBe('completed')
  expect(b.continuedFrom).toBe(first)
  expect(b.taskContinuedFrom).toBeUndefined()
  expect(b.requests[0]).toMatchObject({ state: 'completed', inputTokens: 200, outputTokens: 30 })
  if (conflict) {
    expect(await readFile(path, 'utf8')).toBe(updated.replace('color:blue', 'color:green'))
    expect(documents.registry.get(documentId).read().dirty).toBe(false)
    expect(b.tools).toHaveLength(0)
    expect(JSON.stringify(requests[4].messages)).toContain('先前生成的操作未执行')
    expect(executionFinalReply(b)).toBe('底稿颜色已变，未按旧稿执行。')
    return
  }
  expect(b.status).toBe(stop ? 'stopped' : 'completed')
  expect(requests).toHaveLength(stop ? 3 : 4)
  if (!stop) expect(JSON.stringify(requests[3].messages)).toContain('工作流回执')
  expect(await readFile(path, 'utf8')).toBe(stop ? updated : updated.replace('color:blue', 'color:red'))
  const history = await service.operate({ type: 'conversation', workspaceId: workspace.workspaceId, conversationId }) as ConversationRecord
  expect(history.messages.map(m => [m.runId, m.text])).toEqual([
    [first, title], [first, '标题已保存。'], [next, '把标题改成红色，保存。'], ...stop ? [] : [[next, '颜色已保存。']],
  ])
})

it('keeps the nested page path and selection when omitting redundant write handles', async () => {
  const { send, workspace, documents, requests } = await fixture([
    { name: 'write' as const, input: { body: [{ old: '计数', text: '累计' }], finish: true } },
    '标题已保存。',
  ])
  const root = workspace.rootPath, path = join(root, 'sub', 'card.html'), sibling = join(root, 'card.html')
  const initial = '<!doctype html><body><h1>计数</h1><p>原署名</p></body>'
  await mkdir(join(root, 'sub'))
  await writeFile(path, initial)
  await writeFile(sibling, initial)
  const { documentId, epoch, revision } = await documents.open(path)
  previewPage(documents, 'ok', root)
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'title', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', baseline: '计数', textIndex: 0,
      path: [{ tag: 'body', index: 0 }, { tag: 'h1', index: 0 }] }, overrides: {} } }
  await send('修改选中的标题为累计，保存原件。', {
    documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }, target], selection: [target],
      htmlFocus: { element: { label: '标题', location: 'h1' } } }],
    fileContext: { references: [], openFiles: [{ path, documentId, active: true, format: 'html' }] },
  })
  expect(requests).toHaveLength(1)
  const context = JSON.stringify(requests[0].messages)
  expect(context).toContain('sub/card.html')
  expect(context).toContain('计数')
  expect(context).not.toContain('writableTarget')
  expect(await readFile(path, 'utf8')).toBe(initial.replace('计数', '累计'))
  expect(await readFile(sibling, 'utf8')).toBe(initial)
})

it.each(['path', 'handle', 'other', 'ambiguous', 'no-focus', 'two-pages'] as const)('keeps a current page separate from writable pins during delivery (%s)', async mode => {
  const input = { oldText: '计数', newText: '累计', deliver: true, destination: 'out.html',
    ...(mode === 'path' ? { path: 'card.html' } : mode === 'ambiguous' || mode === 'two-pages' ? {} : { target: '' }) }
  const expand = mode !== 'no-focus' && mode !== 'two-pages'
  const { send, workspace, documents, requests } = await fixture([...(expand ? [load('file.patch')] : []),
    { name: 'file.patch', input }, '已核对回执。'],
    'supported', async turn => {
      if (turn !== 1 || !('target' in input)) return
      const id = mode === 'other' ? pins[0].documentId : page.documentId
      const source = requests[0].messages.map(m => String(m.content)).find(text => text.includes(id))!
      input.target = source.slice(source.indexOf(id)).match(/"target":"([^"]+)"/)?.[1] ?? ''
      expect(input.target).toBeTruthy()
    })
  const bind = async (name: string, text: string) => {
    const file = join(workspace.rootPath, name)
    await writeFile(file, text)
    const { documentId, epoch, revision } = await documents.open(file)
    return { documentId, epoch, revision, writable: [{ kind: 'document' as const }] }
  }
  const pins = await Promise.all([bind('note.txt', '固定材料甲 计数'), bind('list.csv', '数量\n22')])
  if (mode === 'two-pages') pins.push(await bind('other.html', finishPage.input.content))
  const html = mode === 'path' ? finishPage.input.content.replace('</body>', '<script src="large.js"></script></body>') : finishPage.input.content
  if (mode === 'path') await writeFile(join(workspace.rootPath, 'large.js'), 'function paint(){/*' + 'canvas'.repeat(5000) + '*/}')
  const page = await bind('card.html', html)
  const updated = html.replace('<body>', '<body>手改留在这里')
  await documents.internalAPI.dispatch({ documentId: page.documentId, epoch: page.epoch, baseRevision: page.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: updated } } })
  page.revision++
  previewPage(documents, 'ok', workspace.rootPath)
  const file = join(workspace.rootPath, 'card.html')
  const run = await send('保留当前手改，改标签并交一份独立网页。', {
    documents: [...pins.map(p => ({ ...p, pinned: true })), page],
    fileContext: { references: [], openFiles: [{ documentId: page.documentId, active: mode !== 'no-focus', path: file, format: 'html' }] },
  }, mode === 'path' || mode === 'handle' ? 'completed' : 'partial')
  expect(toolsIn(requests[0]).includes(modelToolWireName('produce'))).toBe(expand)
  const menu = JSON.stringify(requests[expand ? 1 : 0].tools?.find(t => t.function.name === modelToolWireName('file.patch')))
  expect(menu.includes('"deliver"')).toBe(mode !== 'no-focus')
  if (mode !== 'no-focus') {
    const first = JSON.stringify(requests[0].messages)
    expect(first).toContain('手改留在这里')
    expect(first).toContain('固定材料甲')
    if (mode === 'path') {
      expect(first).toContain('源码节选')
      expect(first).not.toContain('canvas'.repeat(5000))
    }
  }
  expect(documents.registry.get(pins[0].documentId).read().model.source).toBe('固定材料甲 计数')
  if (mode === 'path' || mode === 'handle') {
    expect(run.tools.map(t => t.call.name), JSON.stringify(run.tools[1].result)).toEqual(['tools.load', 'file.patch', 'file.save', 'document.export', 'view.observe'])
    expect(await readFile(file, 'utf8')).toBe(updated.replace('计数', '累计'))
    expect(await readFile(join(workspace.rootPath, 'out.html'), 'utf8')).toContain('手改留在这里')
  } else {
    expect(run.tools[expand ? 1 : 0].result).toMatchObject({ kind: 'error' })
    expect(await readFile(file, 'utf8')).toBe(finishPage.input.content)
  }
})

it.each(['named', 'unspecified'])('does not use a writable source as the implicit recipient of a new page edit (%s)', async mode => {
  const named = mode === 'named'
  const { send, documents, workspace } = await fixture([
    { name: 'file.write', input: { mode: 'create', path: 'copy.html', content: finishPage.input.content } },
    { name: 'file.patch', input: { ...(named && { path: 'copy.html' }), oldText: '计数', newText: '开始', deliver: true } },
    '已处理。'])
  const source = join(workspace.rootPath, 'notes.md')
  await writeFile(source, '计数')
  const { documentId, epoch, revision } = await documents.open(source)
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('用这份笔记另写一个新网页。', { documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }] })
  expect(await readFile(source, 'utf8')).toBe('计数')
  expect(documents.registry.get(documentId).read().model.source).toBe('计数')
  expect(run.tools.find(t => t.call.name === 'file.patch')?.result?.kind).toBe(named ? 'read' : 'error')
  expect(await readFile(join(workspace.rootPath, 'copy.html'), 'utf8')).toBe(named ? finishPage.input.content.replace('计数', '开始') : finishPage.input.content)
})

it.each(['explicit', 'ambiguous', 'multi-edit'])('continues an unmarked first page and resolves a later delivery by its actual target (%s)', async mode => {
  const page = (path: string) => ({ name: 'file.write' as const, input: { path, mode: 'create', content: finishPage.input.content } })
  const explicit = mode !== 'ambiguous'
  const extra = mode === 'multi-edit'
  const { send, documents, workspace, requests } = await authorFixture([load('file.write', 'file.patch'), page('a.html'), page('b.html'),
    ...(extra ? [{ name: 'file.patch' as const, input: { path: 'b.html', oldText: '计数', newText: '初稿' } }] : []),
    { name: 'file.patch', input: { ...(explicit && { path: 'b.html' }), oldText: extra ? '初稿' : '计数', newText: '第二页', deliver: true } },
    '已完成。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('先做两页相同的计数器，再改第二页。')
  expect(requests).toHaveLength(extra ? 6 : 5)
  const result = run.tools.findLast(t => t.call.name === 'file.patch')?.result
  expect(run.tools.filter(t => t.call.name === 'file.save'), JSON.stringify(result)).toHaveLength(explicit ? 1 : 0)
  expect(result?.kind).toBe(explicit ? 'read' : 'error')
  expect(await readFile(join(workspace.rootPath, 'a.html'), 'utf8')).toBe(finishPage.input.content)
  expect(await readFile(join(workspace.rootPath, 'b.html'), 'utf8')).toBe(explicit ? finishPage.input.content.replace('计数', '第二页') : finishPage.input.content)
})

it.each(['save', 'draft', 'manual'])('keeps a newly created page writable after automatic preview (%s)', async mode => {
  const deliver = mode === 'save'
  const path = 'index.html'
  const content = finishPage.input.content.replace('计数', '初稿')
  const { service, workspace, send, documents, conversationId, requests } = await authorFixture([
    load('file.write', 'file.patch'),
    { name: 'file.write', input: { mode: 'create', path, content, finish: false } },
    { name: 'file.patch', input: { path, oldText: '初稿', newText: '计数', ...(mode !== 'draft' && { deliver: true }) } },
    '已修改。',
  ], 'supported', async turn => {
    if (turn !== 3 || mode !== 'manual') return
    const { documentId, epoch, revision } = await documents.open(join(workspace.rootPath, path))
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: content.replace('<body>', '<body>手改') } } })
  })
  previewPage(documents, 'ok', workspace.rootPath)
  const client = { id: randomUUID(), isCurrent: () => true }
  await service.operate({ type: 'timeline', conversationId, consumerId: 'visible' }, client)
  const run = await send(mode !== 'draft' ? '写好计数页并保存。' : '做完初稿，接着改字先别保存。', {}, mode === 'manual' ? 'partial' : 'completed')
  const file = join(workspace.rootPath, path)
  const draft = documents.registry.findOpenFile(file)?.read()
  if (mode === 'manual') expect(draft?.model.source).toContain('手改')
  else expect(draft?.model.source).toBe(finishPage.input.content)
  expect(draft?.dirty).toBe(!deliver)
  expect(await readFile(file, 'utf8')).toBe(deliver ? finishPage.input.content : content)
  expect(run.tools.filter(t => t.call.name === 'file.save')).toHaveLength(deliver ? 1 : 0)
  expect(JSON.stringify(requests[2].tools?.find(t => t.function.name === modelToolWireName('file.patch')))).toContain('"deliver"')
})

it.each(['remove', 'add', 'replace'] as const)('R3 B01 settles the actual disk HTML after %s', async edit => {
  const path = edit === 'add' ? 'page.htm' : 'page.html'
  const image = '<img src="absent.png">'
  const source = '<html><body>初稿' + (edit === 'add' ? '' : image) + '</body></html>'
  const oldText = edit === 'remove' ? image : '初稿'
  const newText = edit === 'add' ? '修订' + image : '修订'
  const revised = source.replace(oldText, newText)
  const { send, workspace } = await authorFixture([load('file.write', 'file.patch'),
    { name: 'file.write', input: { mode: 'create', path, content: source, finish: false } },
    edit === 'replace' ? { name: 'file.write', input: { mode: 'replace', path, content: revised } }
      : { name: 'file.patch', input: { path, oldText, newText } },
    '已保存修订。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const run = await send('写网页并修订后说明。', {}, edit === 'remove' ? 'completed' : 'partial')
  expect(await readFile(join(workspace.rootPath, path), 'utf8')).toBe(revised)
  expect(run.tools[2].result).toMatchObject({ kind: 'read', data: { saved: true, status: 'written',
    missing: edit === 'remove' ? [] : ['absent.png'] } })
  const remaining = (run.remainingGoal ?? []).join(' ')
  if (edit === 'remove') expect(remaining).not.toContain('absent.png')
  else expect(remaining).toContain('absent.png')
})

it('R3 B02 keeps a broken image from a passed paired check through a text reply', async () => {
  const content = finishPage.input.content.replace('<body>', '<body><img src="data:image/png;base64,AAAA" alt="cover">')
  const { send, workspace, documents, requests } = await authorFixture([load('run'), [
    { ...writePage, input: { ...writePage.input, body: content, finish: false } }, runCounter], '已检查。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const preview = previewPage(documents, 'broken-image')
  const run = await send('创建计数网页，试用后说明。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(preview.mock.calls.map(call => call[2])).toEqual([checkPage])
  expect(run.tools[2].result).toMatchObject({ kind: 'read', data: { check: { status: 'passed' },
    observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] } })
  expect(run.remainingGoal?.join(' ')).toContain('cover')
})

it('R3 B02 keeps an explicitly targeted check separate from a different new page', async () => {
  const content = finishPage.input.content.replace('<body>', '<body><img src="data:image/png;base64,AAAA" alt="cover">')
  const { send, workspace, documents } = await authorFixture([load('run'),
    { ...writePage, input: { ...writePage.input, body: content, finish: false } },
    [{ ...writePage, input: { ...writePage.input, to: 'other.html' } }, runCounter],
    '已检查首页。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  previewPage(documents, (_, __, id) => id === documents.registry.findOpenFile(join(workspace.rootPath, 'index.html'))?.readIdentity().documentId)
  const run = await send('写首页和第二页，检查首页。', {}, 'partial')
  expect(run.remainingGoal?.join(' ')).toContain('index.html（cover）')
  expect(run.remainingGoal?.join(' ')).not.toContain('other.html')
  expect(run.tools.filter(t => t.call.name === 'view.check').map(t => t.call.input)).toEqual([checkPage.input])
  expect(run.tools.at(-1)).toMatchObject({ origin: 'host', call: { name: 'view.observe', input: { path: join(workspace.rootPath, 'other.html') } } })
})

const brokenCover = '<img src="data:image/png;base64,AAAA" alt="cover">'
const openPage = { name: 'file.read' as const, input: { path: 'index.html', detail: 'object' } }
function writeAndContinue(body: string) {
  const content = finishPage.input.content.replace('<body>', '<body>' + body)
  return { ...finishPage, input: { ...finishPage.input, content, finish: false } }
}

it.each(['add', 'remove'])('R4 B01 settles the explicitly saved HTML after %s', async edit => {
  const remove = edit === 'remove'
  const write = writeAndContinue(remove ? brokenCover : '')
  const oldText = remove ? brokenCover : '<body>'
  const newText = remove ? '' : '<body><img src="absent.png">'
  const { send, workspace, documents } = await authorFixture([load('file.write', 'file.read', 'file.patch', 'file.save', 'view.check'),
    write, openPage, ...remove ? [checkPage] : [],
    { name: 'file.patch', input: { path: 'index.html', oldText, newText } },
    { name: 'file.save', input: {} }, ...remove ? [checkPage] : [], '已保存修订。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  previewPage(documents, revision => remove && revision === 0, workspace.rootPath)
  const run = await send('创建网页，打开并修改图片，保存后说明。', {}, remove ? 'completed' : 'partial')
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(write.input.content.replace(oldText, newText))
  expect(run.tools.find(t => t.call.name === 'file.patch')?.result).toMatchObject({ data: { saved: false, dirty: true } })
  const saves = run.tools.filter(t => t.call.name === 'file.save')
  expect(saves.map(t => t.origin ?? 'model')).toEqual(['model'])
  expect(saves[0].result).toMatchObject({ data: { status: 'saved', savedRevision: 1, currentRevision: 1,
    dirty: false, missing: remove ? [] : ['absent.png'] } })
  if (remove) {
    const checks = run.tools.filter(t => t.call.name === 'view.check').map(t => t.result)
    expect(checks).toMatchObject([
      { data: { identity: { revision: 0 }, observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] } },
      { data: { identity: { revision: 1 }, check: { status: 'passed' } } }])
    expect(checks[1]).not.toHaveProperty('data.observationIssues')
    expect((run.remainingGoal ?? []).join(' ')).not.toContain('cover')
  } else expect(run.remainingGoal?.join(' ')).toContain('index.html（absent.png）')
})

it('searches the live document by its advertised target without saving a draft or reading stale disk', async () => {
  const grep = { target: '', query: '本组观测', limit: 1 }
  const { send, requests, workspace, documents } = await fixture([load('file.read', 'file.patch', 'file.grep'),
    openPage, { name: 'file.patch', input: { path: 'index.html', oldText: '雨量', newText: '本组观测' } },
    { name: 'file.grep', input: grep }, '已在当前稿定位。'],
  'supported', async turn => {
    if (turn === 3) grep.target = JSON.parse(String(requests[2].messages.findLast(m => m.role === 'tool')!.content)).data.target
  })
  const path = join(workspace.rootPath, 'index.html')
  const source = '<!doctype html><title>分析</title><main>雨量</main>'
  await writeFile(path, source)
  const run = await send('打开 index.html，将雨量改为本组观测，不保存。用文档句柄搜索本组观测。')
  expect(run.tools[3]?.result).toMatchObject({ kind: 'read', data: { view: 'author',
    matches: [{ offset: source.indexOf('雨量'), matchLength: 4 }], truncated: false } })
  expect(documents.registry.list()).toMatchObject([{ dirty: true }])
  expect(await readFile(path, 'utf8')).toBe(source)
})

it('R4 B02 associates a pathless check with the saved page opened by handle', async () => {
  const input = { target: '', detail: 'state', steps: checkPage.input.steps }
  const { send, requests, workspace, documents } = await authorFixture([load('file.write', 'file.read', 'view.check'),
    writeAndContinue(brokenCover), openPage, { name: 'view.check', input }, '已检查。'],
  'supported', async turn => {
    if (turn === 4) input.target = JSON.parse(String(requests[3].messages.findLast(m => m.role === 'tool')!.content)).data.target
  })
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  previewPage(documents, 'broken-image')
  const run = await send('创建网页，用打开的文档句柄检查后说明。', {}, 'partial')
  expect(input.target).toBeTruthy()
  const author = run.tools.filter(t => t.origin !== 'host')
  expect(author[2].result).toMatchObject({ data: { target: input.target } })
  expect(author[3].call.input).toEqual(input)
  expect(author[3].result).not.toHaveProperty('data.path')
  expect(author[3].result).toMatchObject({ data: { check: { status: 'passed' }, identity: { revision: 0 },
    observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] } })
  expect(run.remainingGoal?.join(' ')).toContain('index.html（cover）')
})

it('R4 B03 keeps a mobile image failure after a clean desktop check of the same revision', async () => {
  const mobile = { width: 390, height: 844 }, desktop = { width: 1280, height: 800 }
  const check = ({ width, height }: typeof mobile) => ({ ...runCounter, input: { ...runCounter.input, size: [width, height] } })
  const { send, workspace, documents } = await authorFixture([load('run'),
    { ...writePage, input: { to: 'index.html', body: writeAndContinue('<style>@media(min-width:600px){img{display:none}}</style>' + brokenCover).input.content } },
    check(mobile), check(desktop), '已检查。'])
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  previewPage(documents, (_, width) => width < 600)
  const run = await send('创建网页，依次检查手机和桌面后说明。', {}, 'partial')
  const checks = run.tools.filter(t => t.call.name === 'view.check').map(t => t.result)
  expect(checks).toMatchObject([
    { data: { viewport: mobile, check: { status: 'passed' }, observationIssues: [{ kind: 'image-load-failed', target: 'cover' }] } },
    { data: { viewport: desktop, check: { status: 'passed' } } }])
  expect(checks[1]).not.toHaveProperty('data.observationIssues')
  const [first, second] = checks.map(t => t?.kind === 'read' && (t.data as { identity: object }).identity)
  expect(first).toMatchObject({ documentId: expect.any(String), epoch: expect.any(String), revision: 0 })
  expect(second).toEqual(first)
  expect(run.remainingGoal?.join(' ')).toContain('index.html（cover）')
})

it('R3 B03 preserves the actual B write receipt alongside the automatic A repair review', async () => {
  const first = finishPage.input.content.replace('<body>', '<body><p>甲页初稿</p>')
  const second = '<html><body>乙页独有正文</body></html>'
  const { send, documents, workspace, requests } = await authorFixture([loadPage,
    { name: 'html.create', input: { path: 'a.html', content: first, finish: false } },
    { name: 'tools.load', input: {} },
    [{ name: 'file.patch', input: { path: 'a.html', oldText: '甲页初稿', newText: '甲页修订' } },
      { name: 'file.write', input: { path: 'b.html', mode: 'create', content: second } }],
    '两页已保存。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('制作甲乙两页并修订甲页。')
  expect(requests).toHaveLength(5)
  const a = join(workspace.rootPath, 'a.html'), b = join(workspace.rootPath, 'b.html')
  expect(await readFile(a, 'utf8')).toBe(first.replace('甲页初稿', '甲页修订'))
  expect(await readFile(b, 'utf8')).toBe(second)
  const save = run.tools.find(t => t.call.name === 'file.save')!
  expect(save.result).toMatchObject({ data: { status: 'saved' } })
  const messages = requests[4].messages
  const review = messages.findLast(m => m.role === 'user' && String(m.content).includes('"savedPage"'))!
  expect(JSON.parse(String(review.content))).toMatchObject({ data: { savedPage: a,
    effectiveDraft: { callId: save.callId, path: a } } })
  expect(String(review.content)).not.toContain('乙页独有正文')
  const write = run.tools.find(t => t.call.name === 'file.write' && t.origin !== 'host')!
  expect(write.result).toMatchObject({ data: { saved: true, path: b, afterVersion: expect.any(String) } })
  const receipt = messages.find(m => m.role === 'tool' && m.tool_call_id === write.providerCallId)
  expect(receipt).toBeDefined()
  expect(JSON.parse(String(receipt!.content))).toMatchObject({ data: { saved: true, path: b,
    afterVersion: (write.result as { data: { afterVersion: string } }).data.afterVersion } })
  expect(String(receipt!.content)).not.toContain('甲页')
})

it('skips the paired check when creating a page would overwrite an existing file', async () => {
  const { send, documents, workspace, requests } = await authorFixture([load('run'), [writePage, runCounter], '文件已存在，原稿保留。'])
  const preview = previewPage(documents)
  const path = join(workspace.rootPath, 'index.html')
  await writeFile(path, '<h1>原稿</h1>')
  const run = await send('创建计数网页 index.html。', {}, 'partial')
  expect(requests).toHaveLength(3)
  expect(executionFinalReply(run)).toBe('文件已存在，原稿保留。')
  expect(run.tools.find(t => t.call.name === 'view.check')?.result).toMatchObject({ kind: 'error', code: 'page-not-created' })
  expect(preview).not.toHaveBeenCalled()
  expect(await readFile(path, 'utf8')).toBe('<h1>原稿</h1>')
})

it('does not make a second draft when the file writer repeats the page', async () => {
  const page = '<!doctype html><html><body><h1>周六开场</h1></body></html>'
  const { send, documents, workspace } = await authorFixture([
    { name: 'write', input: { to: 'index.html', body: page } }, page])
  await send('把通知写到 index.html。')
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(page)
  expect(documents.registry.list()).toMatchObject([{ binding: { kind: 'file', path: join(workspace.rootPath, 'index.html') } }])
})

it('locates the already edited file when the writer returns its original source', async () => {
  const page = '<!doctype html><html><body><h1>周六开场</h1></body></html>'
  const source = page.replace('周六', '周日')
  let edited = ''
  const { send, documents, workspace, service, requests } = await authorFixture([
    { name: 'write', input: { to: 'index.html', body: page, finish: false } }, page], 'supported', async turn => {
    if (turn !== 2) return
    const opened = await documents.open(join(workspace.rootPath, 'index.html'))
    edited = opened.documentId
    await documents.internalAPI.dispatch({ documentId: edited, epoch: opened.epoch, baseRevision: opened.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  })
  const preview = previewPage(documents)
  await writeFile(join(workspace.rootPath, 'notes.txt'), 'Existing workspace')
  const run = await send('把通知写到 index.html，再回复原始源码。')
  expect(requests).toHaveLength(2)
  expect(preview.mock.calls.map(call => call[2].name)).toEqual(['view.observe'])
  const receipt = await service.events.findEvent(run.input.conversationId, `${run.runId}:${HTML_DRAFT_COMMIT_ITEM_ID}`)
  expect(receipt && htmlDraftDocumentId(receipt)).toBe(edited)
  expect(documents.registry.list()).toMatchObject([{ documentId: edited, dirty: true, model: { source } }])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(page)
})

it('keeps both alternatives in conversation and receives only the chosen page', async () => {
  const page = '<!doctype html><html><body><h1>日场</h1></body></html>'
  const choices = [page, page.replace('日场', '晚场')].map(source => '~~~html\n' + source + '\n~~~').join('\n')
  const { send, documents, requests } = await authorFixture([choices, load('file.write'), createDraft(page), page])
  await send('请给我日场和晚场两套不同的报名网页供我二选一。')
  expect(documents.registry.list()).toHaveLength(0)
  await send('选日场版，请交付完整网页。')
  expect(toolsIn(requests[1])).toContain(modelToolWireName('write'))
  expect(requests[1].messages).toContainEqual({ role: 'assistant', content: choices })
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('can recover the original attachment and read a newly supplied file before receiving a page', async () => {
  const page = '<!doctype html><html><body><h1>日场免费，晚场收费</h1></body></html>'
  const replies: Parameters<typeof respond>[0][] = ['请提供排期。']
  const { service, send, documents, requests, workspace } = await authorFixture(replies)
  const file = await service.attachments.receiveBytes({ name: '票价.txt', bytes: Buffer.from('日场免费'), source: { kind: 'paste' } })
  const first = await send('结合附件和 ./排期.txt 做报名网页。', {
    attachments: [{ attachmentId: file.id, representationId: 'original-text', delivery: 'inline', role: 'reference' }],
  })
  await writeFile(join(workspace.rootPath, '排期.txt'), '晚场收费')
  replies.push(load('file.read', 'file.write'), { name: 'file.read', input: { source: 'history', sourceId: `run:${first.runId}:${first.initialUserMessageIndex}` } },
    { name: 'read', input: { from: '排期.txt' } }, createDraft(page), page)
  await send('已经放到 ./排期.txt 了，请继续。')
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('read'))
  const delivered = JSON.stringify(requests[4].messages)
  expect(delivered).toContain('日场免费')
  expect(delivered).toContain('晚场收费')
  expect(documents.registry.list()).toMatchObject([{ model: { source: page } }])
})

it('offers a new file destination and writes only on an actual model tool call', async () => {
  const { send, workspace, requests } = await fixture([{ name: 'write', input: { to: '通知.txt', body: '周日' } }, '已保存。'])
  const run = await send('请将“周日”保存到通知.txt。')
  expect(requests[0].tools!.map(t => t.function.name)).toContain(modelToolWireName('write'))
  expect(run.tools).toMatchObject([{ call: { name: 'file.write' }, result: { kind: 'read', data: { saved: true } } }])
  expect(await readFile(join(workspace.rootPath, '通知.txt'), 'utf8')).toBe('周日')
})

it('lets the model find the source without disclosing partial name matches up front', async () => {
  const { send, workspace, requests } = await fixture([
    { name: 'read', input: { from: '.' } },
    { name: 'read', input: { from: '排期.txt' } },
    { name: 'write', input: { to: '新版.txt', body: '周六开场' } }, '已另存。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场')
  await send('把排期内容另存为新版.txt。')
  expect(JSON.stringify(requests[0].messages)).not.toContain('排期.txt')
  expect(JSON.stringify(requests[1].messages)).toContain('排期.txt')
  expect(JSON.stringify(requests[2].messages)).toContain('周六开场')
  expect(await readFile(join(workspace.rootPath, '新版.txt'), 'utf8')).toBe('周六开场')
})

it('keeps a discussion direct even when the topic matches a filename and a different path contains that name', async () => {
  const { send, workspace, requests } = await fixture(['可以使用周历。', { name: 'read', input: { from: '排期.txt' } }, '周六开场。'])
  await writeFile(join(workspace.rootPath, '排期.txt'), '周六开场，15:30。')
  await writeFile(join(workspace.rootPath, 'sales.csv'), '本地文件')
  const first = await send('排期怎么设计？例子来自 https://example.org/sales.csv，另一份叫 presales.csv。')
  expect(requests).toHaveLength(1)
  expect(toolsIn(requests[0])).toContain(modelToolWireName('read'))
  expect(first.tools).toEqual([])
  const next = await send('请直接读排期.txt 再回答。')
  expect(requests).toHaveLength(3)
  expect(requests[1].tools?.map(tool => tool.function.name)).toContain(modelToolWireName('read'))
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
  expect(toolsIn(requests[0])).toContain(modelToolWireName('read'))
  expect(requests[0].messages.at(-1)).toEqual({ role: 'user', content: [{ type: 'text', text }] })
})

it('accepts actual edits while keeping repeated functions, diffs and whole pages in chat', async () => {
  const source = '<!doctype html>\n<html><body>\n<h1>练习</h1>\n<button onclick="inc()">+1</button>\n'
    + '<script>let n=0; function inc(){n++} function reset(){n=0}</script>\n</body></html>\n'
  const human = source.replace('练习', '人改标题').replace('<button ', '<button style="left:85px" ')
  const increment = 'function inc(){n+=2}'
  const edited = human.replace('function inc(){n++}', increment)
  const patch = '--- a/count.html\n+++ b/count.html\n@@ -4 +4 @@\n-' + edited.split('\n')[3]
    + '\n+' + edited.split('\n')[3].replace('+1', '+2')
  const revised = edited.replace('+1', '+2')
  const whole = revised.replace('人改标题', '蓝天白云')
  const { send, requests, documents } = await fixture([
    { name: 'file.patch', input: { oldText: 'function inc(){n++}', newText: increment } }, increment,
    { name: 'file.patch', input: { oldText: '+1', newText: '+2' } }, '~~~diff\n' + patch + '\n~~~',
    { name: 'file.patch', input: { oldText: revised, newText: whole } }, whole])
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, 'count.html')
  const { documentId, epoch, revision } = session.read()
  const humanEdit = (next: string) => documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: next } } })
  await humanEdit(human)
  for (const [i, [instruction, before, after]] of [
    ['每下两分，重置不变。', human, edited], ['按钮同步一下。', edited, revised], ['把标题改成蓝天白云', revised, whole],
  ].entries()) {
    const run = await send(instruction, { documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' }] }] })
    expect(requests).toHaveLength(2 * i + 2)
    expect(toolsIn(requests[2 * i])).toContain(modelToolWireName('file.patch'))
    expect(requests[2 * i].messages.some(m => String(m.content).includes(before))).toBe(true)
    expect(run.tools).toMatchObject([{ call: { name: 'file.patch' }, result: { result: { status: 'applied' } } }])
    expect(session.read()).toMatchObject({ dirty: true, model: { source: after }, undoDepth: i + 2 })
    expect(documents.registry.list()).toHaveLength(1)
  }
  await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: session.read().revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'undo' } })
  expect(session.read()).toMatchObject({ model: { source: revised } })
})

it.each([['把这句换成蓝天', '<h1>蓝天</h1>'], ['“蓝天”更好，能直接用上吗？', '```text\n请按原定时间到校。 → 蓝天\n```']])(
  'keeps HTML and arrows in the conversation on a text-only connection (%s)', async (text, answer) => {
  const { send, requests, documents } = await fixture([answer], 'unsupported')
  const { original, source, session, references } = await selectedNotice(documents)
  const run = await send(text, { documents: references })
  expect(requests).toHaveLength(1)
  expect(requests[0].tools).toBeUndefined()
  expect(requests[0].messages.every(message => message.role === 'user')).toBe(true)
  expect(run.tools).toEqual([])
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
})

it('applies a style only with an actual operation and element write access', async () => {
  const answer = '<h1 style="font-size:36px">请按原定时间到校。</h1>'
  const patch = { target: '', oldText: '<h1>请按原定时间到校。</h1>', newText: answer }
  const { send, requests, documents } = await fixture([answer, { name: 'file.patch', input: patch }, answer], 'supported', async turn => {
    if (turn !== 2) return
    const header = String(requests[1].messages.find(m => String(m.content).startsWith('本次固定文档'))?.content)
    patch.target = JSON.parse(header.slice(header.indexOf('[')).split('\n')[0])[0].target
  })
  const { original, source, session, references } = await selectedNotice(documents)
  await send('把所选标题字号调大。', { documents: [singleHtmlTextReference(references)!] })
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
  await send('把所选标题字号调大。', { documents: references })
  expect(toolsIn(requests[0])).toContain(modelToolWireName('text.replace'))
  expect(toolsIn(requests[1])).not.toContain(modelToolWireName('text.replace'))
  expect(toolsIn(requests[1])).toContain(modelToolWireName('file.patch'))
  expect(session.read()).toMatchObject({ model: { source: source.replace('<h1>' + original + '</h1>', answer) }, undoDepth: 1 })
})

it('keeps a field-only grant, explicit read-only mode, and a teaching sample out of whole-page writes', async () => {
  const changed = '<!doctype html><html><body><h1>例子</h1></body></html>'
  const { send, requests, documents } = await fixture([changed, changed, '示例：\n```html\n' + changed + '\n```'])
  const { source, session, references } = await selectedNotice(documents)
  await send('标题', { documents: [singleHtmlTextReference(references)!] })
  await send('标题', { documents: references, permission: 'read-only' })
  await send('标题', { documents: references })
  expect(toolsIn(requests[1])).not.toContain(modelToolWireName('text.replace'))
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
})

it('leaves concurrent edits intact when a function is returned in chat', async () => {
  const source = '<html><body><h1>分数</h1><script>function add(){return 1}</script></body></html>'
  const { send, requests, documents } = await fixture(['function add(){return 2}', 'function add(){return 3}'], 'unsupported', async turn => {
    const snapshot = session.read()
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: snapshot.revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: turn === 1 ? source.replace('分数', '人改后的分数') : concurrent } } })
  })
  const session = await documents.registry.create({ kind: 'text', source, resources: { assets: {}, components: {} } }, 'points.html')
  const { documentId, epoch } = session.read()
  const target = () => ({ documents: [{ documentId, epoch, revision: session.read().revision, writable: [{ kind: 'document' as const }] }] })
  const concurrent = source.replace('分数', '人改后的分数').replace('return 1', 'return 7')
  await send('每次两分', target())
  expect(session.read().model).toMatchObject({ source: source.replace('分数', '人改后的分数') })
  const conflict = await send('每次三分', target())
  expect(requests).toHaveLength(2)
  expect(conflict.tools).toEqual([])
  expect(session.read().model).toMatchObject({ source: concurrent })
})

it('does not treat a short answer or a quote in a question as permission to replace a selected title', async () => {
  const { send, requests, documents } = await fixture(['能', '“周日”'])
  const { source, session, references } = await selectedNotice(documents)
  expect((await send('这样能吗？', { documents: references })).tools).toEqual([])
  expect((await send('“周日”和“周天”哪个更正式？', { documents: references })).tools).toEqual([])
  expect(requests).toHaveLength(2)
  expect(session.read()).toMatchObject({ model: { source }, undoDepth: 0 })
})

it.each(['single', 'linked', 'continue', 'unverified', 'failed'] as const)(
  'reviews the delivered patch once and reports the check instead of a misleading note (%s)', async mode => {
    const linked = mode === 'linked'
    const incomplete = mode === 'unverified' || mode === 'failed'
    const note = incomplete ? '已全部验证通过。' : '现场请打开 reader.html。'
    const answer = incomplete ? '已导出，计数实测未通过。' : mode === 'continue' ? '还要继续编辑。' : note
    const check = { steps: mode === 'failed' ? meterSteps : checkPage.input.steps }
    const patch: ToolReply = { name: 'file.patch', input: { path: 'index.html', oldText: '旧场次', newText: '晚场',
      deliver: true, destination: 'reader.html', check, ...(mode !== 'continue' && { finish: true, note }) } }
    const script: ToolReply = { name: 'file.patch', input: { path: 'color.js', oldText: '浅蓝', newText: '深海蓝' } }
    const { send, workspace, documents, requests, service, conversationId } = await fixture([
      load('file.patch'), linked ? [patch, script] : patch, answer,
    ])
    const file = (name: string) => join(workspace.rootPath, name)
    const source = mode === 'failed' ? meterPage.replace('textContent=1', 'textContent=0') : finishPage.input.content
    await writeFile(file('index.html'), source.replace('<body>', '<body><h1>旧场次</h1>')
      .replace('</body>', linked ? '<script src="color.js"></script></body>' : '</body>'))
    if (linked) await writeFile(file('color.js'), 'document.title="浅蓝"')
    const { documentId, epoch, revision } = await documents.open(file('index.html'))
    previewPage(documents, mode === 'failed' ? 'meter' : mode === 'unverified' ? 'unverified' : 'ok',
      workspace.rootPath, mode === 'failed' ? async () => '0' : undefined)
    const run = await send('改场次和配色，保存后导出离线页并实测计数。', {
      documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
    }, incomplete ? 'partial' : 'completed')
    expect(requests).toHaveLength(3)
    expect(executionFinalReply(run)).toBe(answer)
    expect(run.tools.filter(t => t.origin === 'host').map(t => t.call.name)).toEqual(['file.save', 'document.export', 'view.check'])
    const revisit = run.tools.at(-1)!
    expect(revisit.call.input).toMatchObject({ path: 'reader.html', steps: check.steps })
    expect(revisit.result).toMatchObject({ kind: 'read', data: { check: { status: incomplete ? mode : 'passed' } } })
    expect(await readFile(file('index.html'), 'utf8')).toContain('晚场')
    const reader = await readFile(file('reader.html'), 'utf8')
    expect(reader).toContain('晚场')
    if (linked) expect(reader).toContain('深海蓝')
    expect(reader).not.toContain(note)
    const receipts = (await service.events.readPage({ conversationId })).events.filter(e => e.itemId.endsWith(':delivered'))
    expect(receipts).toHaveLength(0)
    const review = JSON.stringify(requests.at(-1)!.messages)
    expect(review).toContain('reader.html')
    if (incomplete) {
      expect(run.remainingGoal?.join(' ')).toContain('实测 reader.html')
      expect(review).toContain('实测 reader.html')
      expect(review).not.toContain(note)
    } else if (mode !== 'continue') expect(review).toContain(note)
  })

it('reviews the author note alongside the actual delivery without a second click', async () => {
  const note = '按下计数按钮即可开始。'
  const { send, workspace, documents, requests, service, conversationId } = await authorFixture([load('run'), [{
    name: 'write', input: { ...writePage.input, offline: 'reader.html', note },
  }, { ...runCounter, input: { ...runCounter.input, page: 'reader.html' } }], '离线页已保存。' + note])
  previewPage(documents, 'ok', workspace.rootPath, async () => {
    expect(await readFile(join(workspace.rootPath, 'reader.html'), 'utf8')).toContain('计数')
    return '1'
  })
  const run = await send('做计数网页，另交离线页，实测一次并留使用说明。')
  expect(requests).toHaveLength(3)
  // Model actions are recorded together. The checked export must exist before the click.
  expect(run.tools.map(t => t.call.name)).toEqual(['tools.load', 'file.write', 'view.check', 'document.export'])
  const [, , check, output] = run.tools
  expect(check.startedAt).toBeGreaterThanOrEqual(output.receiptTime!)
  expect(check).toMatchObject({ call: { input: { path: 'reader.html' } },
    result: { kind: 'read', data: { check: { status: 'passed', matchedSteps: [0] } } } })
  const receipts = (await service.events.readPage({ conversationId })).events.filter(e => e.itemId.endsWith(':delivered'))
  expect(receipts).toHaveLength(0)
  const review = JSON.stringify(requests[2].messages)
  expect(review).toContain(note)
  expect(review).toContain('reader.html')
  expect(executionFinalReply(run)).toContain(note)
  expect(await readFile(join(workspace.rootPath, 'reader.html'), 'utf8')).not.toContain(note)
})

it.each(['entry-first', 'entry-last', 'script-first', 'late-script', 'late-page', 'continue'] as const)(
  'exports a newly created project without an extra author round (%s)', async mode => {
    const deliver = { offline: 'reader.html', ...(mode !== 'continue' && { finish: true }) }
    const viaScript = mode === 'late-script' || mode === 'script-first'
    const page = { name: 'write' as const, input: { to: 'index.html',
      body: '<!doctype html><p>展板</p><script src="color.js"></script>', ...(!viaScript && deliver) } }
    const script = { name: 'write' as const, input: { to: 'color.js',
      body: 'document.title="深海蓝"', ...(viaScript && deliver) } }
    const replies = mode === 'late-script' ? [page, script] : mode === 'late-page' ? [script, page]
      : [mode === 'entry-first' ? [page, script] : [script, page]]
    const { send, workspace, documents, requests } = await authorFixture([...replies, '离线页已导出。'])
    previewPage(documents, 'ok', workspace.rootPath)
    const run = await send('请做展板，交可编辑工程和一份离线网页。')
    expect(requests).toHaveLength(replies.length + 1)
    if (mode === 'late-page' || mode === 'late-script') expect(requests[1].tools).toEqual(requests[0].tools)
    const outputs = run.tools.filter(t => t.call.name === 'document.export')
    expect(outputs).toHaveLength(1)
    expect(outputs[0]).toMatchObject({ origin: 'host', call: { input: { format: 'html-offline', destination: 'reader.html' } } })
    expect(run.tools.filter(t => t.call.name === 'file.write')).toHaveLength(2)
    expect(run.tools.filter(t => ['file.patch', 'file.save', 'tools.load', 'file.list'].includes(t.call.name))).toEqual([])
    const content = (name: string) => readFile(join(workspace.rootPath, name), 'utf8')
    expect(await content('index.html')).toContain('src="color.js"')
    expect(await content('color.js')).toBe(script.input.body)
    expect(await content('reader.html')).toContain('深海蓝')
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain('reader.html')
  })

it('keeps a known missing script visible on an explicitly finished batch without export', async () => {
  const { send, requests, workspace, documents } = await authorFixture([[
    { name: 'write', input: { to: 'index.html',
      body: '<!doctype html><p>展板</p><script src="color.js"></script>' } },
    { name: 'write', input: { to: 'info.txt', body: '说明', finish: true } },
  ], '缺少脚本。'])
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('交可编辑工程和说明。', {}, 'partial')
  expect(requests).toHaveLength(2)
  expect(JSON.stringify(requests[1].messages)).toContain('color.js')
  expect(run.remainingGoal?.join(' ')).toContain('color.js')
})

it.each(['missing', 'occupied', 'ambiguous', 'unrelated'] as const)(
  'keeps the original files on an unresolved create-and-export request (%s)', async mode => {
    const deliver = { offline: 'reader.html', finish: true }
    const viaSibling = mode === 'ambiguous' || mode === 'unrelated'
    const page = { name: 'write' as const, input: { to: 'index.html',
      body: '<!doctype html><p>展板</p><script src="color.js"></script>', ...(!viaSibling && deliver) } }
    const batch = [page]
    if (mode === 'ambiguous') batch.push({ ...page, input: { ...page.input, to: 'other.html' } })
    if (mode !== 'missing') batch.push({ name: 'write', input: { to: 'color.js',
      body: 'document.title="深海蓝"', ...(mode === 'ambiguous' && deliver) } })
    if (mode === 'unrelated') batch.push({ name: 'write', input: { to: 'info.txt', body: '说明', ...deliver } })
    const { send, workspace, documents } = await authorFixture([batch, '保留原件。'])
    previewPage(documents, 'ok', workspace.rootPath)
    const output = join(workspace.rootPath, 'reader.html')
    if (mode === 'occupied') await writeFile(output, '已有成品')
    const run = await send('做一份可编辑工程并交离线网页。', {}, 'partial')
    const exports = run.tools.filter(t => t.call.name === 'document.export')
    if (viaSibling) expect(exports).toHaveLength(0)
    else {
      expect(exports).toHaveLength(1)
      const failure = exports[0].result
      expect(failure).toMatchObject({ kind: 'error' })
      if (failure?.kind === 'error') expect(failure.message).toContain(mode === 'missing' ? 'color.js' : '保留原文件')
    }
    expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toContain('src="color.js"')
    if (mode === 'occupied') expect(await readFile(output, 'utf8')).toBe('已有成品')
    else await expect(readFile(output, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

it('honors the pinned page patch delivery fields without requiring separate export and check calls', async () => {
  const { workspace, documents, requests, send } = await fixture([load('file.patch'), { name: 'file.patch', input: {
    path: 'index.html', oldText: '旧场次', newText: '晚场', deliver: true, destination: 'reader.html',
    check: { steps: checkPage.input.steps }, finish: true,
  } }, '晚场已保存并导出。'])
  const file = (name: string) => join(workspace.rootPath, name)
  await writeFile(file('index.html'), finishPage.input.content.replace('<body>', '<body><h1>旧场次</h1>'))
  await writeFile(file('brief.txt'), '使用晚场')
  const { documentId, epoch, revision } = await documents.open(file('index.html'))
  previewPage(documents, 'ok', workspace.rootPath)
  const run = await send('据说明改场次，保存并导出离线页，实测计数。', {
    documents: [{ documentId, epoch, revision, pinned: true, writable: [{ kind: 'document' }] }],
    fileContext: { references: [{ path: file('brief.txt'), scope: 'file', pinned: true }], openFiles: [] },
  })
  const patch = requests[1].tools?.find(t => t.function.name === modelToolWireName('file.patch'))
  expect(patch?.function).toHaveProperty('parameters.properties.destination')
  expect(patch?.function).toHaveProperty('parameters.properties.check')
  expect(toolsIn(requests[1])).not.toContain(modelToolWireName('document.export'))
  expect(run.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['tools.load', 'file.patch'])
  expect(run.tools.map(t => t.call.name), JSON.stringify(run.tools[0]?.result))
    .toEqual(['tools.load', 'file.patch', 'file.save', 'document.export', 'view.check'])
  expect(requests).toHaveLength(3)
  expect(await readFile(file('reader.html'), 'utf8')).toContain('晚场')
})

it.each(['merged', 'conflict', 'whole-task'] as const)(
  'returns an explicit exploration by its caller, preserving live edits (%s)', async mode => {
    const wholeTask = mode === 'whole-task'
    const source = '<!doctype html><html><body><h1>旧标题</h1><p>北门</p><output>未定</output></body></html>'
    const local = mode === 'conflict' ? source.replace('未定', '手改时间') : source.replace('北门', '手改入口')
    const answer = '查到原始排期。'
    const replies: Parameters<typeof respond>[0][] = [
      load('agent.explore', 'file.patch', 'file.save'),
      { name: 'agent.explore', input: { question: '查明排期以哪份记录为准' + (wholeTask ? '' : '，补到页面'),
        ...(wholeTask && { wholeTask }) } },
      { name: 'file.read', input: { path: 'schedule.txt' } },
      { name: 'file.read', input: { path: 'index.html' } },
    ]
    if (!wholeTask) replies.push({ name: 'file.patch', input: { path: 'index.html', oldText: '未定', newText: '晚场' } })
    replies.push(answer)
    if (mode === 'merged') replies.push([
      { name: 'file.patch', input: { path: 'index.html', oldText: '旧标题', newText: '最新排期' } },
      { name: 'file.save', input: {} },
    ])
    if (!wholeTask) replies.push(mode === 'merged' ? '已改标题并保存。' : '保留原处手改。')
    const { send, documents, requests, workspace } = await fixture(replies, 'supported', async turn => {
      if (turn !== 5 || wholeTask) return
      await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
        mutation: { type: 'command', command: { type: 'markdown.replace', source: local } } })
    })
    const file = join(workspace.rootPath, 'index.html')
    await writeFile(file, source)
    await writeFile(join(workspace.rootPath, 'schedule.txt'), '内部排期记录 0851，晚场。')
    const { documentId, epoch, revision } = await documents.open(file)
    previewPage(documents, 'ok', workspace.rootPath)
    const run = await send(wholeTask ? '找出排期的出处。' : '查明排期再填入，改标题并保存。', {
      documents: [{ documentId, epoch, revision, writable: [{ kind: 'document' }] }],
    }, mode === 'conflict' ? 'partial' : 'completed')
    expect(requests).toHaveLength(replies.length)
    const explore = modelToolWireName('agent.explore')
    expect(toolsIn(requests[0])).not.toContain(explore)
    expect(toolsIn(requests[1])).toContain(explore)
    for (const request of requests.slice(2, wholeTask ? 5 : 6)) expect(toolsIn(request)).not.toContain(explore)
    expect(JSON.stringify(requests[3].messages)).toContain('内部排期记录 0851')
    expect(run.tools[1].result).toMatchObject({ kind: 'read', data: { returnTo: wholeTask ? 'user' : 'author' } })
    if (wholeTask) {
      expect(executionFinalReply(run)).toBe(answer)
      return
    }
    const resumed = JSON.stringify(requests[6].messages)
    expect(toolsIn(requests[6])).toEqual(toolsIn(requests[1]))
    expect(resumed).toContain(answer)
    expect(resumed).not.toContain('内部排期记录 0851')
    expect(resumed).toContain(mode === 'conflict' ? '手改时间' : '手改入口')
    expect(resumed).toContain('晚场')
    expect(run.tools[1].exploration?.returnMessage).toBeGreaterThan(run.tools[1].exploration!.fromMessage)
    expect(executionFinalReply({ ...run, status: 'partial', requests: run.requests.slice(0, 6) })).toBeNull()
    if (mode === 'conflict') {
      expect(run.tools[4].result).toMatchObject({ kind: 'error', code: 'target-conflict' })
      expect(resumed).toContain('target-conflict')
      expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: true, model: { source: local } })
      expect(await readFile(file, 'utf8')).toBe(source)
      return
    }
    const expected = local.replace('未定', '晚场').replace('旧标题', '最新排期')
    expect(documents.registry.get(documentId).read()).toMatchObject({ dirty: false, model: { source: expected } })
    expect(await readFile(file, 'utf8')).toBe(expected)
  })

it('returns a changed single-page draft to the author after an explicit exploration conflict', async () => {
  const source = finishPage.input.content.replace('计数', '手改标题')
  const { send, documents, requests, workspace } = await authorFixture([
    loadPage, continuePage, { name: 'agent.explore', input: { question: '查清标题来源并调整标题。' } },
    { name: 'file.patch', input: { path: 'index.html', oldText: '计数', newText: '计数器' } },
    '原位已有修改。', { name: 'read', input: { from: 'index.html' } }, '保留手改标题。',
  ], 'supported', async turn => {
    if (turn !== 4) return
    const { documentId, epoch, revision } = await documents.open(file)
    await documents.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  })
  const file = join(workspace.rootPath, 'index.html')
  previewPage(documents, 'ok', workspace.rootPath)
  // The original page was delivered. The rejected update is a warning,
  // not an unknown operation and never a successful patch or new save.
  const run = await send('创建网页，查清标题来源再修改。')
  expect(executionAuditWarnings(run).some(issue => issue.name === 'file.patch')).toBe(true)
  expect(executionFinalReply(run)).toBe('保留手改标题。')
  expect(JSON.stringify(requests[5].messages)).toContain('target-conflict')
  expect(requests).toHaveLength(7)
  expect(JSON.stringify(requests[5].messages)).toContain('原位已有修改。')
  expect(JSON.stringify(requests[6].messages)).toContain('手改标题')
  expect(run.tools.some(t => t.call.name === 'file.save')).toBe(false)
  expect(await readFile(file, 'utf8')).toBe(finishPage.input.content)
  expect(documents.registry.list()).toMatchObject([{ dirty: true, model: { source } }])
})

it('runs one experiment with its question, then returns the finding to the original author', async () => {
  const answer = '计数按钮与原记录相符。'
  const { send, requests, documents, workspace } = await fixture([load('run'),
    { ...runCounter, input: { ...runCounter.input, question: '这次实测和原记录是否相符？' } },
    { name: 'file.read', input: { path: 'origin.txt' } }, answer,
    { name: 'write', input: { to: '说明.txt', body: answer } }, '已附说明。',
  ])
  await writeFile(join(workspace.rootPath, 'index.html'), finishPage.input.content)
  await writeFile(join(workspace.rootPath, 'origin.txt'), '内部原始记录，单击一次为 1。')
  const clicked = vi.fn(async () => '1')
  previewPage(documents, 'ok', workspace.rootPath, clicked)
  const run = await send('检查计数按钮，对照原记录，另写一份说明。')
  expect(clicked).toHaveBeenCalledTimes(1)
  const checks = run.tools.filter(t => t.call.name === 'view.check')
  expect(checks).toHaveLength(1)
  expect(checks[0].result).toMatchObject({ kind: 'read', data: { check: { status: 'passed' } } })
  expect(checks[0].exploration?.returnMessage).toBeDefined()
  expect(JSON.stringify(requests[2].messages)).toContain('这次实测和原记录是否相符？')
  expect(JSON.stringify(requests[2].messages)).toContain('passed')
  expect(JSON.stringify(requests[3].messages)).toContain('内部原始记录')
  expect(requests[4].tools).toEqual(requests[1].tools)
  expect(JSON.stringify(requests[4].messages)).toContain(answer)
  expect(JSON.stringify(requests[4].messages)).not.toContain('内部原始记录')
  expect(await readFile(join(workspace.rootPath, '说明.txt'), 'utf8')).toBe(answer)
})

it('resumes the author after an explicit exploration without replaying the returned node', async () => {
  const answer = '旧项目的数字来自统计小组。'
  const { send, requests, documents, workspace } = await fixture([load('run'),
    { name: 'run', input: { question: '查明数字出处。' } },
    { name: 'file.read', input: { path: 'origin.txt' } }, answer,
    new Response(JSON.stringify({ error: { message: 'fixture refusal' } }), { status: 401 }),
    finishPage, '已按来源制作计数器。',
  ])
  await writeFile(join(workspace.rootPath, 'origin.txt'), '过程材料片段，统计小组。')
  previewPage(documents)
  const task = '查清数字来源，做一个计数器。'
  const first = await send(task, {}, 'failed')
  expect(requests).toHaveLength(5)
  expect(first.tools[1].exploration?.returnMessage).toBeDefined()
  const resumed = await send(task, { retryOfRunId: first.runId })
  expect(resumed.taskContinuedFrom).toBe(first.runId)
  expect(requests).toHaveLength(7)
  expect(JSON.stringify(requests[5].messages)).toContain(answer)
  expect(JSON.stringify(requests[5].messages)).not.toContain('过程材料片段')
  expect(resumed.tools.filter(t => !t.origin).map(t => t.call.name)).toEqual(['file.write'])
  expect(await readFile(join(workspace.rootPath, 'index.html'), 'utf8')).toBe(finishPage.input.content)
})
