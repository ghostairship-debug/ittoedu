// @vitest-environment node
import { registryDocuments } from '../fixtures/registryDocuments'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
const { JSDOM } = require('jsdom') as { JSDOM: new (source: string) => { window: { document: Document; close(): void } } }
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { readHtmlAuthorField, type HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { htmlElementDetails } from '../../src/shared/html/htmlSourceEdits'
import type { ComponentAuthorRecord } from '../../src/shared/html/preview/contracts'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDocumentReference, ExecutionSendResult, ElementChangeView } from '../../src/shared/workbench/executionDesktop'

function field(source: string, selector: string) {
  const dom = new JSDOM(source)
  try {
    const el = dom.window.document.querySelector<HTMLElement>(selector)!
    return { text: el.textContent, width: el.style.width, translate: el.style.translate, color: el.style.color }
  } finally { dom.window.close() }
}

const roots: string[] = []
const engines: ThinExecutionEngine[] = []
const desktops: ExecutionDesktopService[] = []
afterEach(async () => {
  for (const desktop of desktops.splice(0)) await desktop.shutdown()
  for (const engine of engines.splice(0)) await engine.shutdown()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('Unsafe fixture root')
    // The existing event owner may finish its last rename after engine shutdown on Windows.
    for (let attempt = 0; attempt < 5; attempt++) {
      try { await fs.rm(root, { recursive: true, force: true }); break }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || attempt === 4) throw error
        await new Promise<void>(resolve => setTimeout(resolve, 20))
      }
    }
  }
})

it('maps the frozen source field at Main send, follows its first drag, and resumes only the same field', async () => {
  const source = '<!doctype html><html><body><p id="b">B</p><p id="a">A &amp; B</p></body></html>'
  const address: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'static-a', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 0 },
      { tag: 'p', index: 1, attributes: { id: 'a' } }], textIndex: 0, baseline: 'A & B' }, overrides: {} },
    source: { from: source.indexOf('A &amp; B'), to: source.indexOf('A &amp; B') + 'A &amp; B'.length } }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-author-ai-main-')); roots.push(root)
  const workspace = path.join(root, 'workspace'), filename = path.join(workspace, 'selected.html')
  await fs.mkdir(workspace); await fs.writeFile(filename, source)
  const documents = new DocumentHostService(path.join(root, 'journals')), snapshot = await documents.open(filename)
  const session = documents.registry.get(snapshot.documentId), key = randomBytes(32)
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true,
    encryptString(text) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]); return Buffer.concat([iv, cipher.getAuthTag(), data]) },
    decryptString(value) { const bytes = Buffer.from(value), cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      cipher.setAuthTag(bytes.subarray(12, 28)); return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8') },
  } })
  const saved = await settings.saveConnection({ apiKey: 'fixture-only', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', authKind: 'api-key',
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'supported' } } })
  await settings.saveProfile({ expectedRevision: 0, roles: { conversation: { connectionId: saved.connection.id, model: 'fixture' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const ready = deferred(), release = deferred(), literal = 'AI <img src=x> & 😀'
  let observed: string | undefined
  const service = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents, settings,
    delegation: new DelegationJobService({ directory: path.join(root, 'jobs'), copyRootBase: path.join(root, 'copies'),
      runner: { run: async () => { throw new Error('No external runner is permitted in this fixture') } } }),
    authorizeWorkspaceRoot: async input => ({ resolvedPath: await fs.realpath(input) }), fetch: async (_url, init) => {
      const payload = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> }
      if (payload.messages.some(message => message.role === 'tool')) {
        return new Response(`data: ${JSON.stringify({ id: 'final', model: 'fixture', choices: [{ index: 0, finish_reason: 'stop', delta: { role: 'assistant', content: '已改 A 正文。' } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
      }
      observed = payload.messages.find(message => typeof message.content === 'string'
        && message.content.startsWith('当前默认语义目标 target='))?.content?.split('的内容与属性（数据）：\n')[1]
      ready.resolve(); await release.promise
      const chunk = { id: 'fixture', model: 'fixture', choices: [{ index: 0, finish_reason: 'tool_calls', delta: { role: 'assistant', tool_calls: [
        { index: 0, id: 'replace', type: 'function', function: { name: modelToolWireName('text.replace'), arguments: JSON.stringify({ content: literal }) } },
      ] } }] }
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    } })
  desktops.push(service)
  const { workspace: space } = await service.operate({ type: 'workspace', root: workspace }) as { workspace: { workspaceId: string } }
  const conversation = await service.operate({ type: 'create-conversation', workspaceId: space.workspaceId,
    element: { kind: 'element', documentId: snapshot.documentId, label: 'A' } }) as ConversationRecord
  const frozen: ExecutionDocumentReference = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    writable: [address], selection: [address] }
  const sourceNow = () => { const model = session.read().model; if (model.kind !== 'text') throw new Error('text required'); return model.source }
  const human = async (sourceValue: string) => { const current = await session.drain(); expect(await session.execute({
    documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: sourceValue } } })).toMatchObject({ status: 'applied' }) }
  await human(sourceNow().replace('>B<', '>教师的更长 B 正文<'))
  const submissionId = randomUUID()
  const sent = await service.operate({ type: 'send', workspaceId: space.workspaceId, conversationId: conversation.conversationId,
    submissionId, expectedRevision: conversation.revision, text: '只改 A 正文', documents: [frozen],
    contentOutput: { kind: 'content', documentId: snapshot.documentId, target: address } }) as ExecutionSendResult
  if (!sent.run) throw new Error('fixture run required')
  await Promise.race([ready.promise, service.engine.wait(sent.run.runId).then(result => {
    throw new Error('Fixture ended before observing the selected field ' + JSON.stringify(result.failure))
  })])
  const anchored = { ...address.record, binding: { ...address.record.binding, path: [{ tag: 'body', index: 0 },
    { tag: 'p', index: 1, attributes: { id: 'a', 'data-cw-author-key': 'static-a' } }] }, overrides: { geometry: { translateX: 42 } } }
  await human(patchHtmlAuthoringRecords(sourceNow().replace('<p id="a">', '<p id="a" data-cw-author-key="static-a">'), { 'static-a': anchored }))
  release.resolve()
  const result = await service.engine.wait(sent.run.runId)
  // Desktop appends the current page and selection context after the field.
  expect(observed?.split('\n')[0]).toBe('A & B')
  expect(result.status, JSON.stringify({ failure: result.failure, tools: result.tools })).toBe('completed')
  await expect.poll(async () => (await service.operate({ type: 'element-change', submissionId }) as ElementChangeView).state).not.toBe('pending')
  const view = await service.operate({ type: 'element-change', submissionId }) as ElementChangeView
  expect(view).toMatchObject({ state: 'applied', content: literal, target: { kind: 'html-author-field', authorKey: 'static-a' } })
  expect(readHtmlAuthoringRecords(sourceNow())).toEqual({})
  expect(field(sourceNow(), '#a')).toMatchObject({ text: literal, translate: '42px 0px' })
  const ownRuns = new Set([sent.run.runId]), continued = await continueDocumentTargets(session, frozen, ownRuns)
  expect(continued.writable).toHaveLength(1)
  expect(readHtmlAuthorField(session.read().model, continued.writable[0] as HtmlAuthorFieldTarget).value).toBe(literal)
  expect((await continueDocumentTargets(session, { ...frozen, writable: [] }, ownRuns)).writable).toEqual([])
  expect(await service.operate({ type: 'element-revert', submissionId, direction: 'undo' })).toMatchObject({ status: 'applied' })
  const restored = await service.operate({ type: 'element-change', submissionId }) as ElementChangeView
  expect(restored.content).toBe('A & B')
  expect(field(sourceNow(), '#a')).toMatchObject({ text: 'A & B', translate: '42px 0px' })
  expect(sourceNow()).toContain('<p id="b">教师的更长 B 正文</p>')
  const dom = new JSDOM(sourceNow()); expect(dom.window.document.querySelectorAll('img')).toHaveLength(0); dom.window.close()
  await expect(continueDocumentTargets(session, continued, new Set())).rejects.toThrow(/原 HTML 正文字段已被其他操作改动|正文目标已发生重叠修改/)
})
const selection: ModelSelection = { model: 'controlled-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'supported' } } }
const baseSource = '<!doctype html><html><body><div id="app"><p id="a">A base</p></div><p id="b">STATIC-B</p><script>document.querySelector("#app").onclick=()=>document.title="live"</script></body></html>'
const record: ComponentAuthorRecord = { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 },
  { tag: 'div', index: 0, attributes: { id: 'app' } }, { tag: 'p', index: 0, attributes: { id: 'a' } }], textIndex: 0, baseline: 'A base' }, overrides: {} }
function addressFor(source: string): HtmlAuthorFieldTarget {
  const from = source.indexOf('>', source.indexOf('<p id="a"')) + 1
  return { kind: 'html-author-field', authorKey: 'a', field: 'text',
    record: { ...record, binding: { ...record.binding, baseline: field(source, '#a').text! } },
    source: { from, to: source.indexOf('</p>', from) } }
}
const target = addressFor(baseSource)
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
function completed(request: ModelRequest, content: string, update?: object): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = [{ id: 'replace', name: update ? 'html.update' : 'text.replace', argumentsText: JSON.stringify(update ?? { content }) }]
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: 'fixture-response',
    actualModel: 'controlled-fixture', nativeResponse: {}, finishReason: 'tool_calls', toolCalls: calls,
    assistant: { role: 'assistant', content: null, tool_calls: calls.map(call => ({ id: call.id, type: 'function',
      function: { name: call.name, arguments: call.argumentsText } })) } }
}
async function fixture(source: string, provider: ModelProvider, address: HtmlAuthorFieldTarget = target) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'html-author-ai-')); roots.push(root)
  const driver = new TextDriver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { append: async () => {}, save: async () => { throw new Error('No file save in this fixture') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode(source)), 'selected.html')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const engine = new ThinExecutionEngine({ documents: registryDocuments(registry), gateway, provider, runs: new ExecutionRunStore(path.join(root, 'runs')), events: new ExecutionEventStore({ directory: path.join(root, 'events') }) })
  engines.push(engine)
  const input = (taskId: string, captured: HtmlAuthorFieldTarget = address) => ({ conversationId: 'card', taskId, instruction: '只改写当前选中的文字', selection,
    documents: [{ documentId: session.documentId, writable: [captured], selection: [captured] }],
    contentOutput: { kind: 'content' as const, documentId: session.documentId, target: captured } })
  const sourceNow = () => {
    const model = session.read().model
    if (model.kind !== 'text') throw new Error('HTML text fixture required')
    return model.source
  }
  const human = async (sourceValue: string) => {
    const snapshot = await session.drain()
    expect(await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: sourceValue } } }))
      .toMatchObject({ status: 'applied' })
  }
  return { driver, session, gateway, engine, input, sourceNow, human }
}

it('edits an inspected HTML element with the default target and no tag or subtree in either model input or output', async () => {
  const child = '<span data-key="unchanged">nested label</span>'
  const link = '<a class="cta" href="#manual" style="padding:7px;color:red">Start &amp; go' + child + '</a>'
  const source = '<main>' + link + link + '</main><script>window.ready=true</script>'
  const from = source.lastIndexOf(link), range = { kind: 'markdown-range' as const, from, to: from + link.length }
  const update = { attributes: { href: '#a&b', title: 'the "next" step' }, style: { color: 'blue', 'border-radius': '12px' }, text: 'A < B & C' }
  let first: ModelRequest | undefined
  const provider: ModelProvider = { async *stream(request) {
    if (!first) { first = request; yield completed(request, '', update); return }
    yield { ...completed(request, ''), finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '完成' } }
  } }
  const f = await fixture(source, provider), documentId = f.session.documentId
  const tracker = new ElementChangeTracker('card', documentId, range, f.session, f.session.read())
  const started = await f.engine.start({ ...f.input('element'), instruction: '修改第二个链接的样式、地址、提示和文字',
    documents: [{ documentId, writable: [{ kind: 'document' }], selection: [range] }],
    contentOutput: { kind: 'content', documentId, target: range, htmlElement: true } })
  tracker.bindRun(started.runId)
  const result = await f.engine.wait(started.runId)
  tracker.finish()
  expect(first?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['html.update', 'text.replace', 'read']))
  const content = first?.messages.find(message => typeof message.content === 'string' && message.content.startsWith('当前默认语义目标'))?.content
  expect(JSON.parse(String(content).split('的内容与属性（数据）：\n')[1]!)).toMatchObject({
    tag: 'a', attributes: { href: '#manual' }, text: 'Start & go', childElements: 1,
  })
  expect(JSON.stringify(first?.messages)).not.toContain('nested label')
  expect(result.tools[0]?.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(f.session.read().undoDepth).toBe(1)
  const current = f.sourceNow()
  expect(current.startsWith('<main>' + link)).toBe(true)
  expect(current.endsWith('A &lt; B &amp; C' + child + '</a></main><script>window.ready=true</script>')).toBe(true)
  const dom = new JSDOM(current), selected = dom.window.document.querySelectorAll('a')[1]!
  expect(selected.getAttribute('href')).toBe('#a&b')
  expect(selected.title).toBe('the "next" step')
  expect(selected.style.padding).toBe('7px')
  expect(selected.style.color).toBe('blue')
  expect(selected.style.borderRadius).toBe('12px')
  dom.window.close()
  const changed = current.slice(from, current.indexOf('</main>'))
  expect(tracker.view('element')).toMatchObject({ state: 'applied', content: changed, target: { ...range, to: from + changed.length } })
  expect((await tracker.revert('element', 'undo')).status).toBe('applied')
  expect(f.sourceNow()).toBe(source)
  expect((await tracker.revert('element', 'redo')).status).toBe('applied')
  expect(f.sourceNow()).toBe(current)
  tracker.dispose()
})

it('retains mixed HTML, allows explicit structural source edits, and rejects stale element writes', async () => {
  const link = '<a href="#keep">first<b>nested</b>last</a>'
  const f = await fixture(link, { async *stream() { throw new Error('No model required') } })
  const runId = randomUUID(), documentId = f.session.documentId
  const range = { kind: 'markdown-range' as const, from: 0, to: link.length }
  await f.gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [range] }],
    contentOutput: { kind: 'content', documentId, target: range, htmlElement: true } })
  const edit = (input: object) => f.gateway.execute(runId, randomUUID(), { name: 'html.update', input })
  expect(await edit({ text: 'flatten', style: { color: 'red' } })).toMatchObject({ kind: 'error', message: expect.stringContaining('唯一') })
  expect(await edit({ attributes: { href: 'javascript:void(0)' } })).toMatchObject({ kind: 'error', message: expect.stringContaining('链接') })
  expect(await edit({ style: { color: null } })).toMatchObject({ kind: 'document-operation', result: { status: 'unchanged' } })
  expect(f.sourceNow()).toBe(link)
  expect(await edit({ attributes: { href: null } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  const content = '<a><em>changed</em></a>'
  expect(await f.gateway.execute(runId, randomUUID(), { name: 'text.replace', input: { content } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(f.sourceNow()).toBe(content)
  const manual = '<a class="manual"><em>changed</em></a>'
  await f.human(manual)
  expect(await edit({ style: { color: 'blue' } })).toMatchObject({ kind: 'error' })
  expect(f.sourceNow()).toBe(manual)
  await f.gateway.stop(runId)
})

it('keeps a picked element bound through a change to its author record and a card undo', async () => {
  const link = '<a id="label" style="padding:7px; color: blue;">Start</a>'
  const original = patchHtmlAuthoringRecords('<!doctype html><html><body>' + link + '</body></html>', {
    label: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 0 }, { tag: 'a', index: 0, attributes: { id: 'label' } }],
      textIndex: 0, baseline: 'Start' }, overrides: { text: 'Already edited', style: { color: 'red' }, geometry: { translateX: 11 } } },
  })
  const f = await fixture(original, { async *stream() { throw new Error('No model required') } })
  const runId = randomUUID(), documentId = f.session.documentId
  const from = original.indexOf('<a id='), range = { kind: 'markdown-range' as const, from, to: original.indexOf('</a>', from) + 4 }
  expect(htmlElementDetails(original, range)).toMatchObject({ text: 'Already edited',
    style: expect.stringContaining('11px') })
  expect(field(original, 'a')).toMatchObject({ text: 'Already edited', color: 'red', translate: '11px 0px' })
  await f.gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [range] }],
    contentOutput: { kind: 'content', documentId, target: range, htmlElement: true } })
  const tracker = new ElementChangeTracker('card', documentId, range, f.session, f.session.read())
  tracker.bindRun(runId)
  expect(await f.gateway.execute(runId, randomUUID(), { name: 'html.update', input: { style: { color: 'blue' } } }))
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(readHtmlAuthoringRecords(f.sourceNow())).toEqual({})
  expect(field(f.sourceNow(), 'a')).toMatchObject({ text: 'Already edited', color: 'blue', translate: '11px 0px' })
  expect(await f.gateway.execute(runId, randomUUID(), { name: 'html.update', input: { text: 'Now' } }))
    .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  tracker.finish()
  await f.gateway.stop(runId)
  expect(readHtmlAuthoringRecords(f.sourceNow())).toEqual({})
  expect(field(f.sourceNow(), 'a')).toMatchObject({ text: 'Now', color: 'blue', translate: '11px 0px' })
  expect(tracker.view('bound')).toMatchObject({ state: 'applied', content: expect.stringContaining('>Now</a>') })
  expect((await tracker.revert('bound', 'undo')).status).toBe('applied')
  expect(f.sourceNow()).toBe(original)
  expect(tracker.view('bound')).toMatchObject({ state: 'undone', content: original.slice(range.from, range.to) })
  tracker.dispose()
})

it('reads the effective HTML author value, preserves concurrent geometry and static B, then follows and reverses only the same field', async () => {
  const ready = deferred(), release = deferred(), finalText = 'AI <正文> & "引号" 😀'
  let turns = 0
  const provider: ModelProvider = { async *stream(request) {
    if (request.messages.some(message => message.role === 'tool')) {
      yield { ...completed(request, ''), finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '已处理当前正文。' } }; return
    }
    if (++turns === 1) {
      const current = request.messages.find(message => typeof message.content === 'string'
        && message.content.startsWith('当前默认语义目标 target='))
      expect(String(current?.content).split('的内容与属性（数据）：\n')[1]).toBe('教师已改 A')
      ready.resolve(); await release.promise
    }
    yield completed(request, turns === 1 ? finalText : '下一轮 AI 正文')
  } }
  const initial = patchHtmlAuthoringRecords(baseSource, { a: { ...record, overrides: { text: '教师已改 A', geometry: { translateX: 5 } } } })
  const target = addressFor(initial)
  const f = await fixture(initial, provider, target), first = new ElementChangeTracker('card', f.session.documentId, target, f.session, f.session.read())
  const started = await f.engine.start(f.input('first')); first.bindRun(started.runId)
  await ready.promise
  await f.human(f.sourceNow().replace('STATIC-B', '教师的 B 正文').replace('5px 0px', '73px 11px'))
  release.resolve()
  const result = await f.engine.wait(started.runId); first.finish()
  expect(result.status).toBe('completed')
  expect(readHtmlAuthoringRecords(f.sourceNow())).toEqual({})
  expect(field(f.sourceNow(), '#a')).toMatchObject({ text: finalText, translate: '73px 11px' })
  expect(f.sourceNow()).toContain('<p id="b">教师的 B 正文</p>')
  expect(f.session.read().undoDepth).toBe(2)
  expect(first.view('first')).toMatchObject({ state: 'applied', target: { authorKey: 'a' }, content: finalText })
  expect(first.view('first').target).not.toHaveProperty('from')

  const latest = first.view('first').target as HtmlAuthorFieldTarget
  const next = new ElementChangeTracker('card', f.session.documentId, latest, f.session, f.session.read())
  const second = await f.engine.start(f.input('second', latest)); next.bindRun(second.runId)
  expect((await f.engine.wait(second.runId)).status).toBe('completed'); next.finish()
  expect(next.view('second')).toMatchObject({ content: '下一轮 AI 正文', target: { authorKey: 'a' } })
  expect((await next.revert('second', 'undo')).status).toBe('applied')
  expect(readHtmlAuthorField(f.session.read().model, first.view('first').target as HtmlAuthorFieldTarget).value).toBe(finalText)
  expect((await first.revert('first', 'undo')).status).toBe('applied')
  expect(readHtmlAuthorField(f.session.read().model, first.view('first').target as HtmlAuthorFieldTarget).value).toBe('教师已改 A')
  expect((await first.revert('first', 'redo')).status).toBe('applied')
  expect(readHtmlAuthorField(f.session.read().model, first.view('first').target as HtmlAuthorFieldTarget).value).toBe(finalText)
  expect(field(f.sourceNow(), '#a')).toMatchObject({ text: finalText, translate: '73px 11px' })
  expect(f.sourceNow()).toContain('<p id="b">教师的 B 正文</p>')
  const reopened = f.driver.load(f.driver.serialize(f.session.read().model))
  expect(readHtmlAuthorField(reopened, first.view('first').target as HtmlAuthorFieldTarget).value).toBe(finalText)
  first.dispose(); next.dispose()
})

it('keeps the generated draft and reports a same-field conflict instead of overwriting a newer teacher value', async () => {
  const ready = deferred(), release = deferred(), proposed = '应当保留的 AI 稿'
  let turns = 0
  const provider: ModelProvider = { async *stream(request) {
    if (request.messages.some(message => message.role === 'tool')) {
      yield { ...completed(request, ''), finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '已处理当前正文。' } }; return
    }
    if (++turns === 1) { ready.resolve(); await release.promise; yield completed(request, proposed) }
    else yield { ...completed(request, proposed), finishReason: 'stop', toolCalls: [],
      assistant: { role: 'assistant', content: '所选正文已改动，生成稿保留，未覆盖教师的新值。' } }
  } }
  const f = await fixture(baseSource, provider), tracker = new ElementChangeTracker('card', f.session.documentId, target, f.session, f.session.read())
  const started = await f.engine.start(f.input('conflict')); tracker.bindRun(started.runId)
  await ready.promise
  await f.human(patchHtmlAuthoringRecords(f.sourceNow(), { a: { ...record, overrides: { text: '教师的新正文', geometry: { width: 240 } } } }))
  release.resolve()
  const result = await f.engine.wait(started.runId); tracker.finish()
  expect(result.status).toBe('partial')
  expect(result.tools.find(tool => tool.call.name === 'text.replace')?.result).toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(result.tools.find(tool => tool.call.name === 'text.replace')?.call.input).toMatchObject({ content: proposed })
  expect(field(f.sourceNow(), '#a')).toMatchObject({ text: '教师的新正文', width: '240px' })
  expect(f.session.read().undoDepth).toBe(1)
  expect(tracker.view('conflict')).toMatchObject({ state: 'none', target: { authorKey: 'a' }, content: '教师的新正文' })
  tracker.dispose()
})

it('follows the encoded extent of an exact static HTML field while preserving longer preceding teacher text', async () => {
  const original = 'A &amp; B', source = `<!doctype html><html><body><p id="b">STATIC-B</p><p id="a">${original}</p></body></html>`
  const address: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'static-a', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 0 },
      { tag: 'p', index: 1, attributes: { id: 'a' } }], textIndex: 0, baseline: 'A & B' }, overrides: {} },
    source: { from: source.indexOf(original), to: source.indexOf(original) + original.length } }
  const ready = deferred(), release = deferred(), literal = 'show <img src=x> & "fun" 😀'
  let turns = 0
  const provider: ModelProvider = { async *stream(request) {
    if (request.messages.some(message => message.role === 'tool')) {
      yield { ...completed(request, ''), finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '已处理当前正文。' } }; return
    }
    if (++turns === 1) {
      expect(String(request.messages.find(message => typeof message.content === 'string'
        && message.content.startsWith('当前默认语义目标 target='))?.content).split('的内容与属性（数据）：\n')[1])
        .toBe('A & B')
      ready.resolve(); await release.promise
    }
    yield completed(request, turns === 1 ? literal : '第二轮 <literal> & 😀')
  } }
  const f = await fixture(source, provider, address)
  const first = new ElementChangeTracker('card', f.session.documentId, address, f.session, f.session.read())
  const started = await f.engine.start(f.input('static-first')); first.bindRun(started.runId)
  await ready.promise
  await f.human(f.sourceNow().replace('STATIC-B', '教师的更长 B 正文'))
  release.resolve()
  expect((await f.engine.wait(started.runId)).status).toBe('completed'); first.finish()
  expect(first.view('first')).toMatchObject({ content: literal, target: { kind: 'html-author-field', authorKey: 'static-a' } })
  const dom = new JSDOM(f.sourceNow())
  expect(dom.window.document.getElementById('a')?.textContent).toBe(literal)
  expect(dom.window.document.querySelectorAll('img')).toHaveLength(0)
  expect(dom.window.document.getElementById('b')?.textContent).toBe('教师的更长 B 正文'); dom.window.close()
  expect(readHtmlAuthoringRecords(f.sourceNow())).toEqual({})

  const current = first.view('first').target as HtmlAuthorFieldTarget
  const next = new ElementChangeTracker('card', f.session.documentId, current, f.session, f.session.read())
  const second = await f.engine.start(f.input('static-second', current)); next.bindRun(second.runId)
  expect((await f.engine.wait(second.runId)).status).toBe('completed'); next.finish()
  expect(next.view('second')).toMatchObject({ content: '第二轮 <literal> & 😀' })
  expect((await next.revert('second', 'undo')).status).toBe('applied')
  expect(readHtmlAuthorField(f.session.read().model, first.view('first').target as HtmlAuthorFieldTarget).value).toBe(literal)
  expect((await first.revert('first', 'undo')).status).toBe('applied')
  expect(readHtmlAuthorField(f.session.read().model, first.view('first').target as HtmlAuthorFieldTarget).value).toBe('A & B')
  expect(f.sourceNow()).toContain('<p id="b">教师的更长 B 正文</p>')
  first.dispose(); next.dispose()
})
