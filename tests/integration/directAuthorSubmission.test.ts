// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Page } from 'playwright'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { HtmlAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { PreviewNetworkPolicy } from '../../src/main/previewNetworkPolicy'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionDesktopService } from '../../src/main/workbench/execution/ExecutionDesktopService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { htmlReplyCandidates } from '../../src/shared/html/htmlReplyCandidates'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { HtmlPreviewService } from '../../src/main/workbench/htmlPreview/HtmlPreviewService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import type { ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionSendInput, ExecutionSendResult, ExecutionWorkspace } from '../../src/shared/workbench/executionDesktop'
import type { ModelChatMessage } from '../../src/shared/workbench/modelProvider'

const source = '<!doctype html><html><body><img src="assets/山谷.png"><button onclick="this.hidden=true">探索</button></body></html>'

function response(content: string, finish: 'stop' | 'length' | null = 'stop') {
  const chunk = { id: 'answer', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }] }
  return new Response(`data: ${JSON.stringify(chunk)}\n\n${finish ? 'data: [DONE]\n\n' : ''}`, { headers: { 'Content-Type': 'text/event-stream' } })
}

async function fixture(reply: Response, tools: 'supported' | 'unsupported' = 'unsupported') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'direct-author-'))
  const documents = new DocumentHostService(path.join(root, 'documents'))
  const settings = new ExecutionSettingsStore({ directory: path.join(root, 'settings'), encryption: {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: bytes => Buffer.from(bytes).toString(),
  } })
  const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: {
    provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid/v1', accountId: 'fixture',
    authKind: 'api-key', billing: { kind: 'unknown' },
    capabilities: { tools, stream: 'supported', vision: 'supported', reasoning: 'unknown' },
  } })
  await settings.saveProfile({ roles: { conversation: { connectionId: connection.id, model: 'fixture' },
    vision: null, imageGenerate: null, imageEdit: null } })
  const requests: Array<{ messages: ModelChatMessage[] }> = []
  const service = new ExecutionDesktopService({ directory: path.join(root, 'desktop'), documents, settings,
    delegation: tools === 'supported' ? new DelegationJobService({ directory: path.join(root, 'jobs'),
      copyRootBase: path.join(root, 'copies'), runner: { run: async () => { throw new Error('Unexpected child task') } } }) : undefined,
    authorizeWorkspaceRoot: async resolvedPath => ({ resolvedPath }),
    fetch: async (_, init) => {
      requests.push(JSON.parse(String(init?.body)))
      return requests.length === 1 ? reply : response('<html><body>不应自动续写</body></html>')
    } })
  onTestFinished(async () => {
    await service.shutdown()
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const { workspace } = await service.operate({ type: 'workspace', root: null }) as ExecutionWorkspace
  const conversation = await service.operate({ type: 'create-conversation', workspaceId: workspace.workspaceId }) as ConversationRecord
  const input: ExecutionSendInput = { workspaceId: workspace.workspaceId, conversationId: conversation.conversationId,
    submissionId: randomUUID(), expectedRevision: conversation.revision, permission: 'workspace', directOutput: 'html',
    text: '请做一张可以点击探索的山谷地图。', documents: [] }
  const send = () => service.operate({ type: 'send', ...input }) as Promise<ExecutionSendResult>
  const commits = async () => (await service.events.readPage({ conversationId: input.conversationId })).events
    .filter(event => event.type === 'document.commit')
  return { root, documents, service, input, send, requests, commits }
}

it('sends ordinary instructions and the image without tools, then commits one untitled HTML draft even after a lost acknowledgement', async () => {
  const { documents, service, input, send, requests, commits } = await fixture(response(source))
  const png = await sharp({ create: { width: 3, height: 2, channels: 4, background: '#215680' } }).png().toBuffer()
  const image = await service.attachments.receiveBytes({ name: '山谷.png', bytes: png, source: { kind: 'paste' } })
  input.attachments = [{ attachmentId: image.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }]
  const sent = await send()
  expect(sent.submission).toMatchObject({ state: 'accepted', directOutput: 'html' })
  const run = await service.engine.wait(sent.run!.runId)
  expect(run.status, run.failure?.message).toBe('completed')
  expect(run.input).toMatchObject({ directOutput: 'html', instruction: input.text, permission: 'workspace' })
  expect(run.tools).toEqual([])
  expect((await send()).run?.runId).toBe(run.runId)
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toHaveProperty('tools')
  const messages = JSON.stringify(requests[0]!.messages)
  expect(messages).toContain(input.text)
  expect(messages).toContain('assets/山谷.png')
  expect(messages).toContain(`data:image/png;base64,${png.toString('base64')}`)
  expect(messages).not.toContain(image.id)
  expect(messages).not.toMatch(/directOutput|attachmentId|representationId|documentId|load_tools|task\.note/)

  const drafts = documents.registry.list()
  expect(drafts).toHaveLength(1)
  const draft = drafts[0]!
  expect(draft).toMatchObject({ binding: { kind: 'untitled', suggestedName: expect.stringMatching(/\.html$/i) }, dirty: true, undoDepth: 1 })
  expect(draft.model).toEqual({ kind: 'text', source, resources: { assets: { 'assets/山谷.png': new Uint8Array(png) }, components: {} } })
  expect(await commits()).toMatchObject([{ runId: run.runId, source: 'builtin', itemId: 'html-draft:commit',
    data: { documentId: draft.documentId, revision: draft.revision } }])
})

it('rewrites one standalone program field through Main, retaining its unsaved placement and the running source', async () => {
  const { documents, service, input, send, requests } = await fixture(response('月'))
  const html = '<!doctype html><html><body><h2 id="mark" style="translate:32px 17px"></h2><button id="next">切换</button>'
    + '<script>const signs=[{id:"first",title:"星星"},{id:"other",title:"太阳"}];let n=0;'
    + 'function draw(){document.querySelector("h2").textContent=signs[n].title}'
    + 'document.getElementById("next").onclick=()=>{n=(n+1)%signs.length;draw()};draw()</script></body></html>'
  const target: HtmlAuthorFieldTarget = { kind: 'html-author-field', authorKey: 'mark', field: 'text',
    record: { kind: 'text', binding: { kind: 'dom', baseline: '星星', textIndex: 0,
      path: [{ tag: 'body', index: 1 }, { tag: 'h2', index: 0, attributes: { id: 'mark' } }] }, overrides: {} } }
  const session = await documents.registry.create({ kind: 'text', source: html, resources: { assets: {}, components: {} } }, '标记.html')
  const { documentId, epoch, revision } = session.read()
  const value = html.indexOf('星星')
  input.documents = [{ documentId, epoch, revision, selection: [target],
    writable: [target, { kind: 'markdown-range', from: value - 1, to: value + 3 }] }]
  input.contentOutput = { kind: 'content', documentId, target }
  input.directOutput = 'text'
  input.text = '改成一个月字'
  const sent = await send()
  expect(sent.run, sent.submission.failure?.message).toBeDefined()
  const run = await service.engine.wait(sent.run!.runId)
  expect(run.status, JSON.stringify(run.tools.map(tool => tool.result))).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toHaveProperty('tools')
  const messages = JSON.stringify(requests[0]!.messages)
  expect(messages).toContain('星星')
  expect(messages).not.toMatch(/querySelector|authorKey|translateX|✦/)
  const { model, undoDepth } = session.read()
  expect(undoDepth).toBe(1)
  if (model.kind !== 'text') throw new Error('Expected HTML')
  expect(model.source).toBe(html.replace('星星', '月'))
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(model.source)
    expect(await page.locator('#mark').innerText()).toBe('月')
    expect(await page.locator('#mark').evaluate(node => getComputedStyle(node).translate)).toBe('32px 17px')
    await page.locator('#next').click()
    expect(await page.locator('#mark').innerText()).toBe('太阳')
    await page.locator('#next').click()
    expect(await page.locator('#mark').innerText()).toBe('月')
  } finally { await browser.close() }
})

it('does not duplicate an explicitly requested page or overwrite edits on a repeated acknowledgement or open', async () => {
  const page = '<h1>草稿</h1><button onclick="this.remove()">继续</button>'
  const { documents, service, input, send, requests, commits } = await fixture(response(page))
  const run = await service.engine.wait((await send()).run!.runId)
  expect(run.status, run.failure?.message).toBe('completed')
  const [draft] = documents.registry.list()
  expect(draft).toMatchObject({ undoDepth: 1, model: { source: page } })
  const edited = page.replace('草稿', '手改')
  await documents.internalAPI.dispatch({ actor: 'human', operationId: randomUUID(), documentId: draft.documentId,
    epoch: draft.epoch, baseRevision: draft.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
  expect((await send()).run?.runId).toBe(run.runId)
  expect(await service.operate({ type: 'open-reply-html', workspaceId: input.workspaceId, conversationId: input.conversationId,
    runId: run.runId, source: page })).toMatchObject({ documentId: draft.documentId })
  expect(documents.registry.list()).toMatchObject([{ documentId: draft.documentId, undoDepth: 2, model: { source: edited } }])
  expect(requests).toHaveLength(1)
  expect(await commits()).toHaveLength(1)
})

it.each(['read-only', 'truncated', 'explanation only'] as const)('keeps the original ordinary response inert when %s', async kind => {
  const { documents, service, input, send, requests } = await fixture(response('<html><h1>标题</h1></html>', kind === 'truncated' ? 'length' : 'stop'))
  delete input.directOutput
  if (kind === 'read-only') input.permission = 'read-only'
  if (kind === 'explanation only') input.text = '请只解释这个标签怎样显示标题。'
  const run = await service.engine.wait((await send()).run!.runId)
  expect(run.status).toBe(kind === 'truncated' ? 'failed' : 'completed')
  expect(documents.registry.list()).toEqual([])
  expect(requests).toHaveLength(1)
})

it('opens just the chosen chat page as a human draft with its own photo, without sending again', async () => {
  const chosen = source.replace('assets/', '')
  const reply = '二选一。\n\n' + chosen + '\n\n或者用下面这一版。\n<html><body><button>返回</button></body></html>'
  const { documents, service, input, send, requests, commits } = await fixture(response(reply), 'supported')
  delete input.directOutput
  const png = await sharp({ create: { width: 3, height: 2, channels: 4, background: '#215680' } }).png().toBuffer()
  const image = await service.attachments.receiveBytes({ name: '山谷.png', bytes: png, source: { kind: 'paste' } })
  input.attachments = [{ attachmentId: image.id, representationId: 'original-image', delivery: 'inline', role: 'reference' }]
  const accepted = await send()
  expect(accepted.run, accepted.submission.failure?.message).toBeDefined()
  const run = await service.engine.wait(accepted.run!.runId)
  expect(run.status, run.failure?.message).toBe('completed')
  expect(documents.registry.list()).toEqual([])
  const { workspaceId, conversationId } = input
  const pages = htmlReplyCandidates(reply)
  expect(pages).toHaveLength(2)
  const open = { type: 'open-reply-html', workspaceId, conversationId, runId: run.runId, source: pages[0].source }
  const other = await service.operate({ type: 'create-conversation', workspaceId }) as ConversationRecord
  await expect(service.operate({ ...open, conversationId: other.conversationId })).rejects.toThrow()
  expect(documents.registry.list()).toEqual([])
  const result = await service.operate(open)
  const [draft] = documents.registry.list()
  expect(result).toEqual({ documentId: draft.documentId, missing: [] })
  expect(draft).toMatchObject({ binding: { kind: 'untitled' }, dirty: true, undoDepth: 1, undoHead: { actor: 'human' } })
  expect(draft.model).toEqual({ kind: 'text', source: chosen, resources: { assets: { '山谷.png': new Uint8Array(png) }, components: {} } })
  expect(await commits()).toHaveLength(0)
  expect(requests).toHaveLength(1)
})

async function checkTrialCard(page: Page) {
  const frame = page.frameLocator('iframe[title="报名率"]')
  expect(await frame.locator('output').textContent({ timeout: 4000 })).toBe('68.3%')
  await frame.getByRole('button', { name: '再报一人' }).click({ timeout: 4000 })
  expect(await frame.locator('output').textContent()).toBe('70.0%')
}

it('reports an omitted interactive attachment without rejecting the usable page or asking for another answer', async () => {
  const { service, input, send, requests, commits } = await fixture(response('<h1>这次报名还差一人</h1>'))
  const attachment = await service.attachments.receiveBytes({ name: '试算.html', bytes: Buffer.from('<p>试算</p>'), source: { kind: 'drop' } })
  input.attachments = [{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'source', role: 'reference' }]
  const run = await service.engine.wait((await send()).run!.runId)
  expect(run.status, run.failure?.message).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(await commits()).toMatchObject([{ data: { text: expect.stringContaining('草稿未收录网页附件 试算.html') } }])
})

it('reuses an HTML trial card by its relative path in one answer and keeps it interactive in both the draft and offline delivery', async () => {
  const card = `<!doctype html><meta charset="utf-8"><output>68.3%</output><button>再报一人</button>
<script>const computeLocalRate = n => (100 * n / 60).toFixed(1) + '%'
document.querySelector('button').onclick = () => { document.querySelector('output').textContent = computeLocalRate(42) }</script>`
  const page = '<!doctype html><meta charset="utf-8"><h1>能成行吗？</h1><iframe title="报名率" src="assets/试算.html"></iframe>'
  const { root, documents, service, input, send, requests, commits } = await fixture(response(page))
  const attachment = await service.attachments.receiveBytes({ name: '试算.html', bytes: Buffer.from(card, 'utf8'), source: { kind: 'drop' } })
  input.text = '请做一页报名说明，用附带的试算卡片让家长试着改变人数。'
  input.attachments = [{ attachmentId: attachment.id, representationId: 'original-text', delivery: 'source', role: 'reference' }]
  const run = await service.engine.wait((await send()).run!.runId)
  expect(run.status, run.failure?.message).toBe('completed')
  expect(run.tools).toEqual([])
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toHaveProperty('tools')
  const messages = JSON.stringify(requests[0]!.messages)
  expect(messages).toContain(input.text)
  expect(messages).toContain('assets/试算.html')
  expect(messages).not.toMatch(/computeLocalRate|再报一人|68\.3%|attachmentId|representationId/)
  expect(messages).not.toContain(attachment.id)
  expect(messages).not.toContain(Buffer.from(card).toString('base64'))
  expect(await commits()).toMatchObject([{ data: { text: expect.stringContaining('草稿已收录网页附件 试算.html') } }])
  const drafts = documents.registry.list()
  expect(drafts).toHaveLength(1)
  const draft = drafts[0]!
  expect(draft).toMatchObject({ binding: { kind: 'untitled' }, dirty: true, undoDepth: 1 })
  expect(draft.model).toEqual({ kind: 'text', source: page,
    resources: { assets: { 'assets/试算.html': new TextEncoder().encode(card) }, components: {} } })

  // The document must own the actual child page once its conversation is gone.
  const { workspaceId, conversationId } = input
  const current = await service.operate({ type: 'conversation', workspaceId, conversationId }) as ConversationRecord
  await service.operate({ type: 'delete-conversation', workspaceId, conversationId, expectedRevision: current.revision })
  await expect(service.attachments.readSnapshot(attachment.id)).rejects.toMatchObject({ code: 'ENOENT' })

  const owner = { processId: 1, frameToken: 'main', documentToken: 'active' }
  const policy = new PreviewNetworkPolicy()
  policy.activateDocument(owner)
  const preview = new HtmlPreviewService({
    readDocument: id => documents.registry.get(id).drain(),
    readDocumentIdentity: id => documents.registry.get(id).drainIdentity(),
    networkPolicy: policy, networkOwner: () => owner, currentMainFrame: () => ({ ...owner, webContentsId: 1 }),
    registerFrameEntry: () => () => {},
  })
  onTestFinished(() => preview.dispose())
  const lease = await preview.open({ type: 'html-preview.open', documentId: draft.documentId, epoch: draft.epoch, expectedBindingVersion: 0, tabId: 'tab' })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const live = await browser.newPage()
  // Chromium lacks Electron's custom scheme. Keep its own path resolution and use the actual preview responses.
  const previewUrl = lease.url.replace(/^courseware-preview:/, 'https:')
  await live.route('**/*', async route => {
    const address = route.request().url()
    if (new URL(address).origin !== new URL(previewUrl).origin) return route.abort()
    const resource = await preview.handleProtocolRequest(new Request(address.replace(/^https:/, 'courseware-preview:')))
    await route.fulfill({ status: resource.status, headers: Object.fromEntries(resource.headers), body: Buffer.from(await resource.arrayBuffer()) })
  })
  await live.goto(previewUrl)
  await checkTrialCard(live)
  await live.close()

  const site = path.join(root, 'site'), delivery = path.join(root, 'delivery')
  await Promise.all([fs.mkdir(site), fs.mkdir(delivery)])
  const entry = path.join(site, 'index.html')
  await documents.internalAPI.save(draft.documentId, entry)
  await documents.operate({ type: 'close', documentId: draft.documentId })
  expect(await fs.readFile(path.join(site, 'assets', '试算.html'), 'utf8')).toBe(card)
  const { documentId, epoch, revision, binding } = await documents.open(entry)
  if (binding.kind !== 'file') throw new Error('Expected the saved webpage')
  const captured = await documents.captureHtmlExport({ type: 'html-document', documentId, epoch, revision, bindingVersion: binding.bindingVersion })
  const file = path.join(delivery, 'offline.html')
  await fs.writeFile(file, await preparePortableHtml(captured))
  const offline = await browser.newPage({ offline: true })
  const url = pathToFileURL(file).href, unexpected: string[] = []
  offline.on('pageerror', error => unexpected.push(error.message))
  offline.on('request', request => {
    if (request.url() !== url && /^(file|https?):/.test(request.url())) unexpected.push(request.url())
  })
  await offline.goto(url)
  await checkTrialCard(offline)
  expect(unexpected).toEqual([])
}, 30_000)

it('keeps a usable page with one missing image and never orders a replacement', async () => {
  const { documents, service, send, requests, commits } = await fixture(response(source))
  const sent = await send()
  const run = await service.engine.wait(sent.run!.runId)
  expect(run.status).toBe('partial')
  expect(requests).toHaveLength(1)
  expect(documents.registry.list()[0]?.model).toMatchObject({ source, resources: { assets: {} } })
  expect((await commits())[0]?.data.text).toContain('山谷.png')
})

it.each(['allow', 'deny'] as const)('honors %s before creating a new draft under ask permission', async decision => {
  const { documents, service, input, send, requests, commits } = await fixture(response('<p>到站了</p>'))
  input.permission = 'ask'
  const runId = (await send()).run!.runId
  const callId = await vi.waitFor(async () => {
    const { events } = await service.events.readPage({ conversationId: input.conversationId })
    const pending = events.find(event => event.runId === runId && event.data.status === 'approval' && event.data.approval)
    expect(pending).toBeDefined()
    return pending!.itemId
  }, { timeout: 5000 })
  expect(documents.registry.list()).toHaveLength(0)
  const pending = await service.runs.read(runId)
  expect(pending?.requests.at(-1)?.state).toBe('completed')
  expect(pending?.messages.at(-1)?.content).toBe('<p>到站了</p>')
  await service.operate({ type: 'approve', runId, callId, decision })
  await service.engine.wait(runId)
  expect(requests).toHaveLength(1)
  expect(await commits()).toHaveLength(decision === 'allow' ? 1 : 0)
  expect(documents.registry.list()).toHaveLength(decision === 'allow' ? 1 : 0)
})

it.each([false, true])('recovers an interrupted HTML answer without a second request or duplicate draft (committed=%s)', async committed => {
  const { documents, service, send, requests } = await fixture(response('<p>完整原稿</p>'))
  const result = await service.engine.wait((await send()).run!.runId)
  const runId = randomUUID()
  await service.runs.save({ ...result, runId, status: 'running', version: 1 })
  if (committed) await documents.createHtmlDraft('<p>完整原稿</p>', { assets: {}, components: {} }, runId, () => true)
  const count = documents.registry.list().length
  const [restored] = await service.engine.recover(runId)
  expect(restored?.status).toBe(committed ? 'completed' : 'partial')
  expect(documents.registry.list()).toHaveLength(count)
  expect(requests).toHaveLength(1)
  const events = (await service.events.readPage({ conversationId: result.input.conversationId })).events.filter(e => e.runId === runId)
  if (committed) expect(events.find(e => e.type === 'document.commit')?.data.documentId).toBe(documents.registry.list()[1]!.documentId)
  else expect(events.find(e => e.type === 'text')?.data.text).toBe('<p>完整原稿</p>')
})

it('keeps a structured refusal out of the draft even if its visible message contains HTML', async () => {
  const chunk = { id: 'reply', model: 'fixture', choices: [{ index: 0,
    delta: { role: 'assistant', refusal: '<p>不能制作</p>' }, finish_reason: 'stop' }] }
  const { service, documents, send, requests } = await fixture(new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } }))
  const result = await service.engine.wait((await send()).run!.runId)
  expect(result.failure?.code).toBe('direct-output-incomplete')
  expect(documents.registry.list()).toEqual([])
  expect(requests).toHaveLength(1)
})

it('rejects a read-only direct submission before sending or writing', async () => {
  const { documents, input, send, requests } = await fixture(response(source))
  input.permission = 'read-only'
  await expect(send()).rejects.toThrow(/只读/)
  expect(requests).toHaveLength(0)
  expect(documents.registry.list()).toEqual([])
})

it.each([
  ['empty', '', 'stop'],
  ['token-limited', '<html><body>片段</body></html>', 'length'],
  ['disconnected', '<html><body>片段</body></html>', null],
] as const)('preserves the existing draft without retrying when the response is %s', async (_, content, finish) => {
  const { documents, service, send, requests, commits } = await fixture(response(content, finish))
  const original = await documents.internalAPI.create({ kind: 'text', source: '<p>人工草稿</p>', resources: { assets: {}, components: {} } }, '未命名.html')
  const sent = await send()
  const run = await service.engine.wait(sent.run!.runId)
  expect(requests).toHaveLength(1)
  expect(run.status).not.toBe('completed')
  expect(await commits()).toEqual([])
  expect(documents.registry.list()).toEqual([original])
})
