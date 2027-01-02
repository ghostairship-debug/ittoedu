// @vitest-environment node
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { RunAttachments } from '../../src/main/workbench/execution/thin/RunAttachments'
import { diagramPng } from '../fixtures/r19LessonMaterials'
import { TurnJournal } from '../../src/main/workbench/execution/thin/TurnJournal'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { executionMetrics, type ExecutionRunRecord } from '../../src/shared/workbench/execution'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { normalizeContext } from '@earendil-works/pi-ai'
import { wavFixture } from '../helpers/glxMediaResources'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { AnthropicMessagesProvider } from '../../src/main/workbench/providers/AnthropicMessagesProvider'
import { OpenAIChatProvider } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { SpeechMediaJobAdapter } from '../../src/main/workbench/media/SpeechMediaJobAdapter'
import { KokoroSpeechSynthesizer } from '../../src/main/workbench/media/KokoroSpeechSynthesizer'
import { ChatGPTImageProvider } from '../../src/main/workbench/images/ChatGPTImageProvider'
import { ChatGPTResponsesProvider, OpenAIResponsesProvider, CHATGPT_RESPONSES_BASE_URL } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { routeModelProviders, serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { completeSoloAudio, type SoloAudio } from '../../src/main/workbench/execution/soloAudio'
import { MediaCapabilityService, MediaSubmissionError } from '../../src/main/workbench/media/MediaCapabilityService'
import { LocalSoundMediaJobAdapter } from '../../src/main/workbench/media/LocalSoundMediaJobAdapter'
import { AuthorSessionStore, ThinExecutionGraph, HostNodeTools, HostDeliveryCoordinator, createGuolingStreamFn,
  computeMinimalHumanDiff, mediaKey, hasStablePrefix, providerMessages, piModel, type GuolingAssistant, type ThinHost,
  type ThinRuntimeOptions, type ThinRun } from '../../src/main/workbench/execution/thin'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { DeliveryExportReceipt } from '../../src/shared/workbench/documentDelivery'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true, maxRetries: 4 })
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWP4z8AARwgWOgcA9TEL9UV+YsgAAAAASUVORK5CYII='
const dataUrl = 'data:image/png;base64,' + png
const to = 'index.html'
const source = '<!doctype html><html><body>原文</body></html>'
const oauth: ModelSelection = { model: 'gpt-5.4', connection: { id: 'channel', revision: 1, provider: 'openai',
  protocol: 'chatgpt-responses', baseURL: CHATGPT_RESPONSES_BASE_URL, auth: { kind: 'oauth', credentialRef: 'fixture' },
  accountId: 'test-account', billing: { kind: 'subscription' },
  capabilities: { stream: 'supported', tools: 'supported', reasoning: 'supported', vision: 'supported' } } }
const api: ModelSelection = { model: oauth.model, apiProtocol: 'openai-responses', connection: { ...oauth.connection,
  protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1', auth: { kind: 'api-key', credentialRef: 'fixture' } } }
const credentials = async () => ({ accessToken: 'fixture-token', accountId: oauth.connection.accountId })
const call = (name: string, input: object) => ({ id: randomUUID(), name, argumentsText: JSON.stringify(input) })
const start = (overrides: Partial<ThinRun> = {}): ThinRun => ({
  runId: randomUUID(), conversationId: 'c', workKey: 'work', instruction: '制作网页', ...overrides })
const create = { action: 'create' as const, to }
const write = (text = source) => call('write', { to, text })

function script(...answers: (string | ReturnType<typeof call>[])[]) {
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request))
    const answer = answers.shift()
    if (answer === undefined) throw new Error('多余模型请求 ' + requests.length)
    const text = typeof answer === 'string' ? answer : null
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: randomUUID(),
      assistant: { role: 'assistant', content: text }, nativeResponse: {}, finishReason: text ? 'stop' : 'tool_calls',
      toolCalls: typeof answer === 'string' ? [] : answer }
  } }
  return { requests, provider, selection: { ...api, apiProtocol: 'openai-chat' as const } }
}

async function fixture(model = script(), existing?: string,
  buildVideo?: import('../../src/main/workbench/delivery/DocumentDeliveryService').DocumentDeliveryServiceOptions['buildVideo']) {
  const root = existing ?? await fs.mkdtemp(path.join(os.tmpdir(), 'thin-core-'))
  if (!existing) roots.push(root)
  const workspaceRoot = path.join(root, 'work')
  await fs.mkdir(workspaceRoot, { recursive: true })
  const documents = new DocumentHostService(path.join(root, 'journals'))
  const delivery = new DocumentDeliveryService({
    documents: { read: documents.internalAPI.read,
      saveWithFact: documents.saveWithFact.bind(documents),
      withFileLease: (id, work) => documents.registry.get(id).withFileLease(lease => work(lease.read)) },
    operations: new DocumentDeliveryOperationStore(path.join(root, 'operations')),
    workspaceRoot: () => workspaceRoot, authorize: async () => {},
    resolveSaveDestination: async ({ requested }) => requested,
    resolveExportDestination: async ({ requested }) => requested ?? null,
    buildHtml: async (_, snapshot) => ({ bytes: Buffer.from(snapshot.model.source), warnings: [] }),
    buildVideo, writer: workbenchExportWriter,
  })
  const host: ThinHost = { workspaceRoot, documents, delivery, authorize: async () => {} }
  const authors = new AuthorSessionStore(path.join(root, 'authors'))
  const store = new ExecutionRunStore(path.join(root, 'runs'))
  const nodes: string[] = []
  const options: ThinRuntimeOptions = { host, authors, store, model, onNode: node => nodes.push(node) }
  return { root, host, authors, store, nodes, options, file: (name = to) => path.join(workspaceRoot, name),
    graph: () => new ThinExecutionGraph(options) }
}

const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'opaque+/=signature', summary: [{ type: 'summary_text', text: '摘要' }] }
type Wire = { input: Record<string, unknown>[]; tools?: unknown[]; prompt_cache_key?: string; instructions?: string }
function responses(selection: ModelSelection, ...answers: (string | ReturnType<typeof call>[])[]) {
  const payloads: Wire[] = [], headers: Headers[] = [], endpoints: string[] = [], events: ModelEvent[] = []
  const fetch: typeof globalThis.fetch = async (url, init) => {
    endpoints.push(String(url))
    payloads.push(JSON.parse(String(init?.body)))
    headers.push(new Headers(init?.headers))
    const answer = answers.shift()
    if (answer === undefined) throw new Error('多余请求')
    const id = 'resp_' + randomUUID()
    const output = typeof answer === 'string'
      ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] }]
      : [reasoning, ...answer.map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.argumentsText }))]
    const usage = { input_tokens: 101, output_tokens: 41, total_tokens: 142, input_tokens_details: { cached_tokens: 80 },
      output_tokens_details: { reasoning_tokens: 8 } }
    const chunks = [{ type: 'response.created', response: { id } },
      ...(typeof answer === 'string' ? [{ type: 'response.output_text.delta', delta: answer }] : []),
      { type: 'response.completed', response: { id, status: 'completed', output, usage } }]
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const unused = script().provider
  const provider = routeModelProviders({ 'chatgpt-responses': new ChatGPTResponsesProvider({ fetch, credentialResolver: credentials }),
    'openai-responses': new OpenAIResponsesProvider({ fetch, credentialResolver: async () => 'test-api-key' }),
    'openai-chat': unused, 'anthropic-messages': unused })
  return { payloads, headers, endpoints, events, model: { provider, selection, onEvent: (ev: ModelEvent) => events.push(ev) } }
}

it('runs OAuth text, tools, user images and image generation/edit through the real Codex adapters', async () => {
  const f = await fixture()
  const wire = responses(oauth, [call('image', { to: 'red.png', prompt: 'red' })],
    [call('image', { to: 'edited.png', prompt: 'edit', references: ['red.png'] })], [write()], '交稿')
  f.options.model = wire.model
  const images: { url: string; headers: Headers; body: string }[] = []
  f.host.image = { selection: { connection: oauth.connection, imageModel: 'gpt-image-2' },
    provider: new ChatGPTImageProvider({ credentialResolver: credentials, fetch: async (url, init) => {
      images.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) })
      return Response.json({ created: 1, data: [{ b64_json: png }] })
    } }) }
  const run = await f.graph().run(start({ direct: create, images: [{ type: 'image', mimeType: 'image/png', data: png }] }))
  expect(run).toMatchObject({ status: 'completed', reply: '交稿', repairRounds: 0 })
  expect(f.nodes).toEqual(['author', 'host_deliver'])
  expect(wire.endpoints).toEqual(Array(4).fill(CHATGPT_RESPONSES_BASE_URL + '/responses'))
  expect((await f.authors.load('c', 'work')).messages.filter(m => m.role === 'toolResult' && m.isError)).toEqual([])
  expect(images.map(i => i.url)).toEqual(['generations', 'edits'].map(op => CHATGPT_RESPONSES_BASE_URL + '/images/' + op))
  for (const h of [...images.map(i => i.headers), ...wire.headers]) {
    expect(h.get('authorization')).toBe('Bearer fixture-token')
    expect(h.get('chatgpt-account-id')).toBe('test-account')
  }
  expect(wire.headers[0].get('session-id')).toBeTruthy()
  expect(new Set(wire.headers.map(h => h.get('session-id'))).size).toBe(1)
  expect(JSON.parse(images[1].body).images).toEqual([{ image_url: dataUrl }])
  expect((await fs.readFile(f.file('edited.png'))).toString('base64')).toBe(png)
  expect(JSON.stringify(wire.payloads[0].input).split(dataUrl)).toHaveLength(2)
  expect(JSON.stringify(wire.payloads[2].input).split(dataUrl)).toHaveLength(4)
  expect(wire.events.filter(ev => ev.type === 'text.delta')).toMatchObject([{ text: '交稿' }])
  const history = await f.authors.load('c', 'work')
  expect(history.messages.at(-1)).toMatchObject({ usage: { input: 21, output: 41, cacheRead: 80, reasoning: 8, totalTokens: 142 },
    guolingUsage: { inputTokens: 101, cachedInputTokens: 80, outputTokens: 41, reasoningTokens: 8, totalTokens: 142 } })
})

it('shares timed video and audio with the author but omits old clips on the next edit', async () => {
  const f = await fixture()
  const wire = responses(oauth, [call('produce', { ...create, mode: 'html' })], [write()], '完成')
  f.options.model = wire.model
  const audio = 'data:audio/wav;base64,AAAA'
  const run = await f.graph().run(start({ userParts: [{ type: 'text', text: '参考视频中 0.5 秒' },
    { type: 'video_frame', image_url: { url: dataUrl } }, { type: 'input_audio', audio_url: audio }] }))
  expect(run.status).toBe('completed')
  for (const payload of wire.payloads.slice(0, 2)) {
    const parts = payload.input.flatMap(item => item.content ?? [])
    expect(parts).toContainEqual({ type: 'input_image', image_url: dataUrl })
    expect(parts).toContainEqual({ type: 'input_audio', audio_url: audio })
  }
  const history = JSON.stringify((await f.authors.load('c', 'work')).messages)
  expect(history).toContain('参考视频中 0.5 秒')
  expect(history).not.toContain(dataUrl)
  expect(history).not.toContain(audio)
})

it.each([api, oauth])('keeps the exact request prefix after restart and a one-line human edit on $connection.protocol', async selection => {
  const large = '<body>\n' + 'unchanged paragraph\n'.repeat(4300) + '人工改前\n作者改前\n</body>'
  const old = await fixture()
  const first = responses(selection, [write(large)], '首创完成')
  old.options.model = first.model
  expect((await old.graph().run(start({ direct: create }))).status).toBe('completed')
  const prior = await old.authors.load('c', 'work')
  expect(prior.files[to].text).toBe(large)
  await fs.writeFile(old.file(), large.replace('人工改前', '人工改后'))
  const fresh = await fixture(script(), old.root)
  const next = responses(selection, [call('patch', { to, changes: [{ old: '作者改前', text: '作者改后' }] })], '续改完成')
  fresh.options.model = next.model
  const run = await fresh.graph().run(start({ instruction: '改作者行', direct: { action: 'edit', to } }))
  expect(run.status).toBe('completed')
  const previous = first.payloads[1], current = next.payloads[0]
  expect(JSON.stringify(current.input.slice(0, previous.input.length))).toBe(JSON.stringify(previous.input))
  expect(current.input).toContainEqual(reasoning)
  expect(JSON.stringify(current.tools)).toBe(JSON.stringify(previous.tools))
  expect(current.instructions).toBe(previous.instructions)
  if (selection === api) {
    expect(current.prompt_cache_key).toBeTruthy()
    expect(current.prompt_cache_key).toBe(previous.prompt_cache_key)
  } else expect(next.headers[0].get('session-id')).toBe(first.headers[0].get('session-id'))
  const suffix = JSON.stringify(current.input.slice(previous.input.length))
  expect(suffix).not.toContain('工作区根目录')
  expect(suffix).toContain('@@')
  expect(suffix).toContain('-人工改前')
  expect(suffix).toContain('+人工改后')
  expect(suffix).not.toContain('unchanged paragraph')
  expect(suffix.length).toBeLessThan(600)
  const saved = await fresh.authors.load('c', 'work')
  expect(hasStablePrefix(prior.messages, saved.messages)).toBe(true)
  expect(saved.messages.find(m => m.role === 'assistant')).toMatchObject({ guolingNativeResponses: { output: [reasoning, expect.anything()] } })
  expect(await fs.readFile(fresh.file(), 'utf8')).toContain('人工改后\n作者改后')
  expect((await fresh.host.documents.readOpenedSource(fresh.file()))?.dirty).toBe(false)
  expect((await fresh.authors.load('another', 'work')).messages).toHaveLength(0)
  expect(computeMinimalHumanDiff(large.replaceAll('\n', ''), large.replaceAll('\n', '').replace('人工改前', '人工改后')).length).toBeLessThan(400)
})

it('rejects all main patches and seals the batch on handoff, including mixed and unknown sibling calls', async () => {
  const model = script(
    [call('patch', { to: 'bad.html', text: source }), call('patch', { to: 'plain.txt', text: '不允许' })],
    [call('produce', { ...create, needReply: true }), call('deliver', { to: 'late.txt' }), call('run', {})],
    '只依据回执简答')
  const f = await fixture(model)
  const author = script([write()], '已交稿')
  f.options.authorModel = author
  const run = await f.graph().run(start())
  expect(f.nodes).toEqual(['main_session', 'author', 'host_deliver', 'final_reply'])
  expect(run.reply).toBe('只依据回执简答')
  expect(model.requests).toHaveLength(3)
  expect(model.requests[0].tools?.map(t => t.name)).toEqual(['read', 'review_visual', 'produce', 'deliver'])
  expect(JSON.stringify(model.requests[1].messages).match(/主会话禁止整写/g)).toHaveLength(2)
  expect(model.requests[2].tools).toEqual([])
  expect(JSON.stringify(model.requests[2].messages)).toContain('delivered')
  expect(author.requests[0].tools?.map(t => t.name)).toEqual(['read', 'write', 'patch', 'speak', 'sound', 'image'])
  await expect(fs.readFile(f.file('plain.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readdir(f.host.workspaceRoot)).toEqual(['index.html'])
})

function stubExports(host: ThinHost, fail: (kind: string) => string | undefined) {
  const kinds: string[] = []
  host.delivery = { save: host.delivery.save.bind(host.delivery), async export(input): Promise<DeliveryExportReceipt> {
    kinds.push(input.format)
    const reason = fail(input.format)
    const destination = input.format === 'html-offline' ? path.join(host.workspaceRoot, '合理另存.html') : input.destination
    return { status: reason ? 'failed' : 'written', path: reason ? undefined : destination, reason, format: input.format,
      documentId: input.documentId, epoch: input.epoch, currentRevision: input.revision, exportedRevision: input.revision, warnings: [] }
  } }
  return kinds
}

it('uses the registered portrait dimensions and fps when exporting without a video plan', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  stubExports(f.host, () => undefined)
  const send = vi.spyOn(f.host.delivery, 'export')
  const stage = { width: 720, height: 1280, fps: 24, duration: 7, renderMode: 'canvas', assetsReady: true }
  f.host.samplePageFrames = async () => ({ stage, frames: [], warnings: [] })
  const receipt = await new HostDeliveryCoordinator(f.host).deliver('r', { action: 'deliver', to, mp4: 'vertical.mp4' })
  expect(receipt.status).toBe('completed')
  expect(send.mock.calls[0][0].options).toMatchObject({ duration: 7, width: 720, height: 1280, fps: 24 })
})

it('rejects aliased paths before accepting handoff and retries exactly one missing output without chasing the old path', async () => {
  const f = await fixture()
  const main = new HostNodeTools(f.host, 'r', 'main_session')
  const invoke = (name: string, input: Record<string, unknown>) => main.brain.execute({ callId: randomUUID(), name, input }, new AbortController().signal)
  for (const key of ['offline', 'playback', 'mp4']) {
    const bad = await invoke('produce', { ...create, [key]: key === 'offline' ? to : './sub/../index.html' })
    expect(bad.isError).toBe(true)
    expect(bad.text).toContain('同一文件')
  }
  expect((await invoke('deliver', { to, offline: to })).isError).toBe(true)
  await fs.writeFile(f.file(), source)
  let broken = true
  const kinds = stubExports(f.host, k => k === 'mp4' && broken ? '编码器不可用' : undefined)
  const coordinator = new HostDeliveryCoordinator(f.host)
  const plan = { action: 'deliver' as const, to, offline: 'original.html', playback: 'play.html', mp4: 'film.mp4', video: { duration: 65 } }
  const first = await coordinator.deliver('r', plan)
  expect(first).toMatchObject({ status: 'partial', missing: ['mp4'] })
  expect(first.targets).toHaveLength(4)
  expect(first.targets.find(t => t.kind === 'html-offline')).toMatchObject({ destination: f.file('合理另存.html'), status: 'delivered' })
  expect(first.targets.find(t => t.kind === 'playback-html')?.status).toBe('delivered')
  broken = false
  const fixed = await coordinator.deliver('r', plan, { previous: first, only: 'mp4' })
  expect(fixed).toMatchObject({ status: 'completed', missing: [] })
  expect(fixed.targets.find(t => t.kind === 'html-offline')).toEqual(first.targets.find(t => t.kind === 'html-offline'))
  expect(kinds).toEqual(['html-offline', 'mp4', 'playback-html', 'mp4'])
})

it('delivers a dirty current document through real save and export with no author or extra main turn', async () => {
  const main = script([call('deliver', { to, offline: 'copy.html' })])
  const f = await fixture(main)
  await fs.writeFile(f.file(), source)
  const doc = await f.host.documents.open(f.file())
  const edited = source.replace('原文', '未保存的手改')
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, actor: 'human', operationId: randomUUID(),
    epoch: doc.epoch, baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: edited } } })
  const author = script()
  f.options.authorModel = author
  const run = await f.graph().run(start())
  expect(run).toMatchObject({ status: 'completed', delivery: { missing: [] } })
  expect(f.nodes).toEqual(['main_session', 'host_deliver'])
  expect(author.requests).toHaveLength(0)
  expect(main.requests).toHaveLength(1)
  expect(await fs.readFile(f.file(), 'utf8')).toBe(edited)
  expect(await fs.readFile(f.file('copy.html'), 'utf8')).toBe(edited)
})

it('sends workspace facts with the first HTML request and repairs a failed done write in the same author node', async () => {
  const broken = '<script type="application/json">{"x":1}</script><script type="module">\nconst x = ;</script>'
  const model = script([call('produce', { ...create, mode: 'html' })],
    [call('write', { to, text: broken, done: true })],
    [call('patch', { to, changes: [{ old: 'x = ;', text: 'x = 7;' }], done: true })])
  const f = await fixture(model)
  expect(await f.graph().run(start())).toMatchObject({ status: 'completed', repairRounds: 0 })
  expect(f.nodes).toEqual(['main_session', 'author', 'host_deliver'])
  expect(model.requests).toHaveLength(3)
  const first = model.requests[1]
  expect(first.messages.at(-1)?.content).toContain('工作区根目录：[]')
  expect(first.messages.at(-1)?.content).toContain('目标文件 "index.html" 新建（尚未存在）')
  expect(first.tools?.map(t => t.name)).toEqual(['read', 'write', 'patch', 'image'])
  expect(model.requests[2].tools).toEqual(first.tools)
  const receipt = JSON.parse(String(model.requests[2].messages.at(-1)?.content))
  expect(receipt.checks.syntaxErrors).toEqual([expect.stringMatching(/script #2: SyntaxError: .*\(2:10\)/)])
  const history = await f.authors.load('c', 'work')
  const results = history.messages.filter(m => m.role === 'toolResult')
  expect(results[0].details).toMatchObject({ done: false })
  expect(results[1].details).toMatchObject({ done: true })
  expect(JSON.stringify(results[1].content)).not.toContain('checks')
  expect(await fs.readFile(f.file(), 'utf8')).toContain('x = 7;')
})

it('checks relative assets against the workspace and only parses executable scripts', async () => {
  const f = await fixture()
  await fs.writeFile(f.file('a b.png'), 'present')
  const tools = new HostNodeTools(f.host, 'assets', 'author', to)
  const writeFile = async (to: string, text: string) => {
    const reply = await tools.brain.execute({ name: 'write', input: { to, text }, callId: randomUUID() }, new AbortController().signal)
    expect(reply.isError, reply.text).toBeFalsy()
    return JSON.parse(reply.text)
  }
  const html = await writeFile('pages/main.htm', `<img src="../a%20b.png?v=1#pic"><audio src="voice.wav">
    <script src="app.js">ignored ?</script><link href="theme.css"><img src="icon.png"><img src="./icon.png">
    <img src="https://example.org/a"><img src="data:,x"><audio src="blob:a"><link href="#"><link href="javascript:x">
    <script src="guoling/film"></script><script type="importmap">{"imports":{}}</script>
    <script>import { film } from 'guoling/film'</script>`)
  expect(html.checks).toEqual({ syntaxErrors: [], missingAssets: ['pages/voice.wav', 'pages/app.js', 'pages/theme.css', 'pages/icon.png'] })
  expect((await writeFile('good.js', 'export const x = 1')).checks).toBeUndefined()
  expect((await writeFile('bad.mjs', 'const x = ;')).checks.syntaxErrors[0]).toContain('bad.mjs: SyntaxError')
})

it.each(['html', 'animation', 'project'] as const)('keeps observe outside %s authoring', async mode => {
  const f = await fixture()
  const main = new HostNodeTools(f.host, 'run', 'main_session')
  expect(main.projection.apiTools.find(t => t.name === 'produce')!.inputSchema.properties).not.toHaveProperty('observe')
  const tools = new HostNodeTools(f.host, 'run', 'author', to, undefined, { mode })
  expect(tools.projection.admittedNames.has('observe')).toBe(false)
  expect(tools.systemPrompt).toContain('write(done: true)')
  expect(tools.systemPrompt).not.toMatch(/THREE|npm|phaser/i)
  const prior = { messages: [], files: { [to]: { text: '<script type="module">import * as THREE from "three"</script>' } } }
  const continued = new HostNodeTools(f.host, 'run', 'author', to, prior, { mode })
  expect(await continued.environmentFacts(true, new AbortController().signal)).toContain('npm 裸模块')
  expect(JSON.stringify([main.systemPrompt, tools.systemPrompt, tools.projection.apiTools]))
    .not.toMatch(/常规单文件|先完成所需素材|尽量一次|切勿在 produce|不必强行|单页可在内联/)
  expect(tools.systemPrompt).toContain('相对工程根目录')
  expect(tools.systemPrompt).toContain('保留当前稿里的手改')
  if (mode === 'animation') for (const contract of ["import { film } from 'guoling/film'; film(duration, (t, progress)", 'audio[src][data-at]', '绝不自写播放控件'])
    expect(tools.systemPrompt).toContain(contract)
  if (mode !== 'html') expect(tools.tools.find(t => t.name === 'speak')?.description).toContain('不要猜测 voice')
})

it('gives a cold author a small live draft as the patch basis without repeating it', async () => {
  const model = script([call('produce', { action: 'edit', to, mode: 'html' })],
    [call('patch', { to, changes: [{ old: '手改', text: '修订' }], done: true })])
  const f = await fixture(model)
  await fs.writeFile(f.file(), source)
  const doc = await f.host.documents.open(f.file())
  const manual = source.replace('原文', '手改').padEnd(32_768)
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: doc.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: manual } } })
  const session = { files: {}, messages: [] }
  const tools = new HostNodeTools(f.host, 'run', 'author', to, session)
  const signal = new AbortController().signal
  expect(await tools.environmentFacts(false, signal)).toContain(manual)
  expect(session.files).toMatchObject({ [to]: { text: manual } })
  expect(await tools.environmentFacts(true, signal)).toBe('')
  expect((await f.graph().run(start())).status).toBe('completed')
  expect(model.requests).toHaveLength(2)
  expect(model.requests[1].messages.at(-1)?.content).toContain(manual)
  expect(await fs.readFile(f.file(), 'utf8')).toBe(manual.replace('手改', '修订'))
  await fs.writeFile(f.file('long.txt'), '大稿'.repeat(16_385))
  for (const name of ['long.txt', 'book.glx', 'photo.png']) {
    const other = new HostNodeTools(f.host, 'run', 'author', name, session)
    expect(await other.environmentFacts(false, signal)).not.toContain('当前稿源码')
    expect(session.files).not.toHaveProperty([name])
  }
})

it.each([undefined, 'create', 'create_refine'])('selects tools by workflow alone and never forces progressive observation (%s)', async workflow => {
  const model = script([call('produce', { ...create, mode: 'animation', workflow, instruction: '反复检查画面', rounds: 3 })],
    [call('write', { to, text: source, done: true })])
  const f = await fixture(model)
  const sample = f.host.samplePageFrames = vi.fn<NonNullable<ThinHost['samplePageFrames']>>()
  const run = await f.graph().run(start({ instruction: '做动画，反复检查画面' }))
  expect(run.status).toBe('completed')
  const produce = model.requests[0]!.tools!.find(t => t.name === 'produce')!.inputSchema.properties
  expect(produce).not.toHaveProperty('visualReview')
  expect(produce).not.toHaveProperty('reviewRequest')
  expect(produce).toHaveProperty('workflow')
  const author = model.requests[1]!.tools!
  expect(author.some(t => t.name === 'observe')).toBe(workflow === 'create_refine')
  for (const name of ['write', 'patch'])
    expect(author.find(t => t.name === name)!.inputSchema.properties).not.toHaveProperty('check')
  expect(sample).not.toHaveBeenCalled()
  expect(f.nodes).toEqual(['main_session', 'author', 'host_deliver'])
})

it.each([true, false])('returns the committed draft to its author for one concentrated repair (save=%s)', async save => {
  const model = script([call('produce', { ...create, mode: 'animation', save, workflow: 'create_review', offline: 'copy.html' })],
    [call('write', { to, text: source, done: true, check: { times: [3, 1, 3] } })],
    [call('patch', { to, changes: [{ old: '原文', text: '修正' }], done: true })])
  const f = await fixture(model)
  const sample = f.host.samplePageFrames = vi.fn<NonNullable<ThinHost['samplePageFrames']>>(async (_, times) => ({
    warnings: [], frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })),
  }))
  const run = await f.graph().run(start({ instruction: '做动画，完成后检查画面并修正。' }))
  expect(run).toMatchObject({ status: 'completed', repairRounds: 0 })
  expect(f.nodes).toEqual(['main_session', 'author', 'author', 'host_deliver'])
  expect(model.requests).toHaveLength(3)
  const draftTools = model.requests[1]!.tools!
  expect(draftTools.map(t => t.name)).not.toContain('observe')
  for (const name of ['write', 'patch'])
    expect(draftTools.find(t => t.name === name)!.inputSchema.properties).toHaveProperty('check')
  expect(model.requests[2]!.tools?.map(t => t.name)).toEqual(['read', 'patch'])
  expect(model.requests[2]!.tools![1]!.inputSchema.properties).not.toHaveProperty('check')
  expect(JSON.stringify(model.requests[2]!.messages)).toContain('data:image/jpeg')
  expect(JSON.stringify(model.requests[2]!.messages)).toContain('原文')
  expect(sample).toHaveBeenCalledTimes(1)
  expect(sample).toHaveBeenCalledWith(expect.objectContaining({ model: expect.objectContaining({ source }) }),
    [1, 3], expect.anything(), undefined, expect.objectContaining({ width: 640, height: 360 }))
  expect(await fs.readFile(f.file('copy.html'), 'utf8')).toBe(source.replace('原文', '修正'))
  if (save) expect(await fs.readFile(f.file(), 'utf8')).toBe(source.replace('原文', '修正'))
  else {
    await expect(fs.stat(f.file())).rejects.toMatchObject({ code: 'ENOENT' })
    const doc = await f.host.documents.internalAPI.read(sample.mock.calls[0]![0].documentId)
    expect(doc.model.source).toBe(source.replace('原文', '修正'))
  }
})

it('uses one OAuth review with a multi-file repair and seals the round at done', async () => {
  const wire = responses(oauth, [call('produce', { ...create, mode: 'animation', workflow: 'create_review' })],
    [call('write', { to, text: source, done: true })],
    [call('patch', { to, changes: [{ old: '原文', text: '初修' }] }),
      call('patch', { to: 'detail.txt', changes: [{ old: 'before', text: 'after' }], done: true }),
      call('patch', { to, changes: [{ old: '初修', text: '多改' }] })])
  const f = await fixture()
  await fs.writeFile(f.file('detail.txt'), 'before')
  f.options.model = wire.model
  f.host.samplePageFrames = async (_, times, _signal, _timing, options) => {
    const selected = options?.selectTimes?.(30) ?? times
    expect(selected.length).toBeGreaterThan(1)
    return { warnings: [], frames: selected.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) }
  }
  const run = await f.graph().run(start({ instruction: '检查画面，修一下' }))
  expect(run.status).toBe('completed')
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source.replace('原文', '初修'))
  expect(await fs.readFile(f.file('detail.txt'), 'utf8')).toBe('after')
  expect(wire.payloads).toHaveLength(3)
  expect(wire.headers[1]!.get('session-id')).toBeTruthy()
  expect(wire.headers[2]!.get('session-id')).toBe(wire.headers[1]!.get('session-id'))
  expect(wire.payloads[2]!.input.flatMap(item => item.content ?? [])).toContainEqual(
    expect.objectContaining({ type: 'input_image', image_url: expect.stringMatching(/^data:image\/jpeg/) }))
})

it('can spend an authorized second look on the draft without manufacturing a repair', async () => {
  const model = script([call('produce', { ...create, mode: 'animation', save: false, workflow: 'create_refine', rounds: 2 })],
    [write()], [call('observe', { times: [1] })],
    [call('observe', { times: [2, 2.5] })], [call('observe', { times: [3] })], '已核实，无需调整')
  const f = await fixture(model)
  const timesSeen: number[][] = []
  f.host.samplePageFrames = async (doc, times) => {
    expect(doc.model.source).toBe(source)
    timesSeen.push(times)
    return { warnings: [], frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) }
  }
  const run = await f.graph().run(start({ instruction: '请仔细看两轮，再按需修正。' }))
  expect(run).toMatchObject({ status: 'completed', reply: '已核实，无需调整' })
  expect(timesSeen).toEqual([[1], [2, 2.5]])
  expect(f.nodes).toEqual(['main_session', 'author', 'host_deliver'])
})

it('lets one author progressively observe successive unsaved revisions without a preset round count', async () => {
  const model = script([call('produce', { ...create, mode: 'animation', save: false, workflow: 'create_refine' })],
    [write()], [call('observe', { times: [1] })],
    [call('patch', { to, changes: [{ old: '原文', text: '第一修' }] })], [call('observe', { times: [2, 4] })],
    [call('patch', { to, changes: [{ old: '第一修', text: '第二修' }] })], [call('observe', { times: [4] })], '已无问题')
  const f = await fixture(model)
  const observed: Array<[string, number[]]> = []
  f.host.samplePageFrames = async (doc, times) => {
    observed.push([doc.model.source, times])
    return { warnings: [], frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) }
  }
  const run = await f.graph().run(start({ instruction: '请反复核查并按需修正' }))
  expect(run).toMatchObject({ status: 'completed', repairRounds: 0, reply: '已无问题' })
  expect(observed).toEqual([[source, [1]], [source.replace('原文', '第一修'), [2, 4]],
    [source.replace('原文', '第二修'), [4]]])
  expect(model.requests[1]!.tools!.map(t => t.name)).toEqual(expect.arrayContaining(['write', 'patch', 'observe']))
  expect(f.nodes).toEqual(['main_session', 'author', 'host_deliver'])
  await expect(fs.stat(f.file())).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([true, false])('finishes a reported draft without unnecessary repairs (reportOnly=%s)', async reportOnly => {
  const report = reportOnly ? '文字超出画布' : '未见遮挡'
  const instruction = reportOnly ? '完成后检查画面，只报告' : '完成后检查画面'
  const model = script([call('produce', { action: 'edit', to, mode: 'html', workflow: 'create_review', reportOnly })],
    [call('patch', { to, changes: [{ old: '原文', text: '新版' }], done: true, check: { views: ['top'] } })], report)
  const f = await fixture(model)
  await fs.writeFile(f.file(), source)
  f.host.samplePageFrames = async () => ({ warnings: [],
    frames: [{ seconds: 0, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' }] })
  const run = await f.graph().run(start({ instruction }))
  expect(run).toMatchObject({ status: 'completed', reply: report })
  expect(f.nodes).toEqual(['main_session', 'author', 'author', 'host_deliver'])
  if (reportOnly) expect(model.requests[2]!.tools?.map(t => t.name)).toEqual(['read'])
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source.replace('原文', '新版'))
})

it('composes multi-round inspection with a read-only report and counts the first sheet', async () => {
  const model = script([call('produce', { ...create, mode: 'animation', workflow: 'create_refine', rounds: 2, reportOnly: true })],
    [call('write', { to, text: source, done: true, check: { times: [1] } })],
    [call('observe', { times: [3] })], [call('observe', { times: [5] })], '第三秒有遮挡')
  const f = await fixture(model)
  const seen: number[][] = []
  f.host.samplePageFrames = async (_, times) => {
    seen.push(times)
    return { warnings: [], frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) }
  }
  const run = await f.graph().run(start({ instruction: '做好后看两轮，只报告' }))
  expect(run).toMatchObject({ status: 'completed', reply: '第三秒有遮挡' })
  expect(model.requests[1]!.tools!.map(t => t.name)).not.toContain('observe')
  expect(model.requests[2]!.tools!.map(t => t.name)).toEqual(['read', 'observe'])
  expect(seen).toEqual([[1], [3]])
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source)
})

it('keeps a draft after a failed review without repeating the render', async () => {
  const model = script([call('produce', { ...create, mode: 'html', workflow: 'create_review' })],
    [call('write', { to, text: source, done: true, check: { views: ['top', 'top', '#quiz'] } })])
  const f = await fixture(model)
  const sample = f.host.samplePageFrames = vi.fn(async () => { throw new Error('renderer unavailable') })
  const run = await f.graph().run(start({ instruction: '完成后检查画面' }))
  expect(run).toMatchObject({ status: 'partial', reply: expect.stringContaining('renderer unavailable') })
  expect(sample).toHaveBeenCalledTimes(1)
  expect(sample).toHaveBeenCalledWith(expect.anything(), [0], expect.anything(), undefined,
    expect.objectContaining({ views: ['top', '#quiz'], width: 1280, height: 720 }))
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source)
})

it('drops progressive observation rights and draft pictures on the next ordinary edit', async () => {
  const model = script([call('produce', { ...create, mode: 'animation', workflow: 'create_refine' })],
    [write()], [call('observe', { times: [2] })], '核查完毕',
    [call('produce', { action: 'edit', mode: 'animation', to })],
    [call('patch', { to, changes: [{ old: '原文', text: '续改' }], done: true })])
  const f = await fixture(model)
  f.host.samplePageFrames = async (_, times) => ({ warnings: [],
    frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) })
  expect((await f.graph().run(start({ instruction: '请多轮核查修正画面' }))).status).toBe('completed')
  expect(JSON.stringify(model.requests[3]!.messages)).toContain('data:image/png')
  expect((await f.graph().run(start({ instruction: '只改文字' }))).status).toBe('completed')
  const next = model.requests.at(-1)!
  expect(next.tools!.map(t => t.name)).not.toContain('observe')
  expect(next.tools!.find(t => t.name === 'patch')!.inputSchema.properties).not.toHaveProperty('check')
  expect(JSON.stringify(next.messages)).not.toContain('data:image/')
})

it('isolates controlled Codex visual review and limits it to a single observation batch', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const video = await import('../../src/main/workbench/video/exportVideo')
  const sample = vi.spyOn(video, 'samplePageFrames').mockResolvedValue({ duration: 90, warnings: [], errors: [],
    frames: [{ seconds: 62, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' }] })
  const apiTools = new HostNodeTools(f.host, 'api', 'visual_review', to)
  expect(apiTools.projection.mcpAllowList).toEqual(['read', 'observe'])
  expect(apiTools.systemPrompt).toContain('只调用一次 observe')
  const graph = f.graph()
  let reviewed = false
  let finishing = false
  f.options.onTool = async event => {
    if (event.type === 'tool_execution_end' && event.toolName === 'observe') {
      finishing = true
      expect(graph.steer('记录回执期间的插话')).toBe(false)
    }
  }
  f.options.codex = { async runTurn(req) {
    expect(req.mode).toBe('controlled')
    const invoke = (name: string, input: Record<string, unknown>) =>
      req.toolExecutor!.execute({ name, input, callId: randomUUID() }, req.signal)
    if (req.toolProjection.profile === 'main-session') {
      if (reviewed) {
        expect(JSON.stringify(req.messages)).toContain('画面正常')
        expect((await invoke('read', { from: to })).isError).toBeFalsy()
        return { text: '已核查', outcome: 'completed' }
      }
      await invoke('review_visual', { from: to, question: '是否遮挡' })
      return { text: '', outcome: 'completed' }
    }
    expect(req.toolProjection.codexDynamicTools).toEqual(apiTools.projection.apiTools)
    await expect(invoke('write', { to, text: source })).rejects.toThrow('未准入')
    for (const input of [{ width: 1281 }, { height: 721 },
      { width: 159 }, { height: 89 }, { times: [-1] }, { count: 0 }])
      expect((await invoke('observe', input)).isError).toBe(true)
    expect(sample).not.toHaveBeenCalled()
    const times = Array.from({ length: 19 }, (_, i) => 44 + i)
    const pending = invoke('observe', { times, includeAudio: true })
    expect(graph.steer('检查第 62 秒')).toBe(true)
    const frame = await pending
    expect(frame.images).toEqual([{ imageUrl: dataUrl }])
    expect(frame.text).toContain('检查第 62 秒')
    expect(sample.mock.calls[0][2]).toEqual(times)
    expect(JSON.parse(frame.text.split('\n用户补充：')[0]!)).not.toHaveProperty('observeRemaining')
    expect(sample.mock.calls[0][5]).toMatchObject({ includeAudio: true, width: 640, height: 360, region: undefined })
    const last = await invoke('observe', { range: [62, 63], count: 1 })
    expect(last.images).toEqual([])
    expect(last.text).toContain('已完成获准的观察轮次')
    expect(sample).toHaveBeenCalledTimes(1)
    await expect(invoke('run', {})).rejects.toThrow('未准入')
    reviewed = true
    return { text: '画面正常', outcome: 'completed' }
  } }
  const run = await graph.run(start({ controlled: { kind: 'codex-cli' } }))
  expect(run).toMatchObject({ status: 'completed', reply: '已核查' })
  expect(finishing).toBe(true)
  expect(f.nodes).toEqual(['main_session', 'visual_review', 'main_session'])
  expect((await f.authors.load('c', 'work')).messages).toEqual([])
})

it('allows targeted read-only observations up to the user-requested number of batches', async () => {
  const model = script([call('review_visual', { from: to, rounds: 2 })], [call('observe', { times: [2] })],
    [call('observe', { times: [3, 5] })], [call('observe', { times: [8] })], '只看了两批', '核查完成')
  const f = await fixture(model)
  await fs.writeFile(f.file(), source)
  const observed: number[][] = []
  f.host.samplePageFrames = async (_, times) => {
    observed.push(times)
    return { warnings: [], frames: times.map(seconds => ({ seconds, width: 4, height: 3, url: dataUrl, pixelHash: 'fixture' })) }
  }
  const run = await f.graph().run(start({ instruction: '分两批看画面，不修改' }))
  expect(run.status).toBe('completed')
  expect(observed).toEqual([[2], [3, 5]])
  expect(f.nodes).toEqual(['main_session', 'visual_review', 'main_session'])
})

it('keeps a controlled author partial when its only edit failed', async () => {
  const f = await fixture()
  f.options.codex = { async runTurn(req) {
    const edit = await req.toolExecutor!.execute({ callId: randomUUID(), name: 'patch',
      input: { to, changes: [{ old: '原文', text: '修订' }], done: true } }, req.signal)
    expect(edit.isError).toBe(true)
    return { text: '已完成', outcome: 'completed' }
  } }
  const run = await f.graph().run(start({ direct: create, controlled: { kind: 'codex-cli' } }))
  expect(run).toMatchObject({ status: 'partial', unresolved: [expect.stringContaining('未找到待改文件'), expect.stringContaining('未创建目标入口')] })
  expect(f.nodes).toEqual(['author'])
})

it('does not route a localized diagnostic back to the author without a structured cause', async () => {
  const author = script([write()], '首稿')
  const f = await fixture(author)
  const exports = stubExports(f.host, () => '导出画面采样结果为全程静止，写入冲突')
  const run = await f.graph().run(start({ direct: { ...create, mp4: 'test.mp4', video: { duration: 70 } } }))
  expect(run).toMatchObject({ status: 'partial', repairRounds: 0, delivery: { missing: ['mp4'] } })
  expect(f.nodes).toEqual(['author', 'host_deliver'])
  expect(exports).toEqual(['mp4'])
  expect(author.requests).toHaveLength(2)
})

it('resumes a native pause before delivery from disk and never replays the author or a completed graph', async () => {
  const f = await fixture(script([write()], '准备交付'))
  const input = start({ direct: create, pauseBefore: 'host_deliver' })
  expect(await f.graph().run(input)).toMatchObject({ status: 'paused', pausedAt: 'host_deliver' })
  const next = await fixture(script(), f.root)
  expect((await next.graph().run({ ...input, resume: true })).status).toBe('completed')
  expect((await next.graph().run(input)).status).toBe('completed')
  expect(next.nodes).toEqual(['host_deliver'])
})

it('preserves native Anthropic signatures, tool input and vision blocks after JSON persistence', async () => {
  const selection: ModelSelection = { ...api, model: 'claude', outputLimit: 512, apiProtocol: 'anthropic-messages',
    connection: { ...api.connection, protocol: 'anthropic-messages', provider: 'anthropic', baseURL: 'https://api.anthropic.com/v1' } }
  const chunks = [
    { type: 'message_start', message: { id: 'msg', role: 'assistant', content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '思考', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'opaque-signature' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: 'observe', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"times":[45]}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
  ]
  const provider = new AnthropicMessagesProvider({ credentialResolver: async () => 'test',
    fetch: async () => new Response(chunks.map(c => 'data: ' + JSON.stringify(c) + '\n\n').join(''),
      { headers: { 'Content-Type': 'text/event-stream' } }) })
  const context = normalizeContext({ messages: [{ role: 'user', content: '观察', timestamp: 0 }] })
  const stream = await createGuolingStreamFn({ provider, selection })(piModel(selection), context)
  const deltas = []
  for await (const ev of stream) if ('delta' in ev) deltas.push(ev.delta)
  expect(deltas).toContain('{"times":[45]}')
  const answer: GuolingAssistant = JSON.parse(JSON.stringify(await stream.result()))
  expect(answer.stopReason).toBe('toolUse')
  expect(answer.guolingNativeAnthropic?.content[0].signature).toBe('opaque-signature')
  const messages = providerMessages([...context.messages, answer, { role: 'toolResult', toolCallId: 't', toolName: 'observe',
    content: [{ type: 'image', mimeType: 'image/png', data: png }], isError: false, timestamp: 0 }], selection)
  const payload = JSON.parse(serializeModelPayload({ messages, selection }))
  expect(payload.messages[1].content).toEqual(answer.guolingNativeAnthropic?.content)
  expect(payload.messages[2].content[0]).toMatchObject({ type: 'tool_result', content: [{ type: 'image', source: { data: png } }] })
})

it('steers an active Pi turn through the real Chat adapter and ends without a second tool loop', async () => {
  const f = await fixture()
  const graph = f.graph()
  const bodies: string[] = []
  const selection: ModelSelection = { ...api, apiProtocol: 'openai-chat', connection: { ...api.connection, protocol: 'openai-chat' } }
  const provider = new OpenAIChatProvider({ credentialResolver: async () => 'test', fetch: async (_, init) => {
    bodies.push(String(init?.body))
    const chunk = { id: 'chat', model: selection.model, choices: [{ index: 0, finish_reason: 'stop',
      delta: { role: 'assistant', content: bodies.length === 1 ? '收到' : '已更正' } }] }
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  } })
  f.options.model = { selection, provider, onEvent: ev => {
    if (ev.type === 'text.delta' && ev.text === '收到') expect(graph.steer('新要求')).toBe(true)
  } }
  expect((await graph.run(start())).reply).toBe('已更正')
  expect(f.nodes).toEqual(['main_session'])
  expect(bodies).toHaveLength(2)
  expect(JSON.parse(bodies[1]).messages.at(-1)).toMatchObject({ role: 'user', content: '新要求' })
  expect(graph.steer('晚到')).toBe(false)
})

it('keeps steering attached to the remaining worker and never broadcasts a run-level note', async () => {
  const model = script('first', 'second', 'updated')
  const f = await fixture(model)
  const graph = f.graph()
  const signal = new AbortController().signal
  const gates: (() => void)[] = []
  const stream = model.provider.stream
  model.provider.stream = async function* (request, options) {
    if (gates.length < 2) await new Promise<void>(resolve => gates.push(resolve))
    yield* stream(request, options)
  }
  const one = graph.worker('one', 'first input', 'worker', [], signal)
  await vi.waitFor(() => expect(gates).toHaveLength(1))
  const two = graph.worker('two', 'second input', 'worker', [], signal)
  await vi.waitFor(() => expect(gates).toHaveLength(2))
  expect(graph.steer('ambiguous')).toBe(false)
  gates[0]()
  expect(await one).toBe('first')
  expect(graph.steer('remaining worker only')).toBe(true)
  gates[1]()
  expect(await two).toBe('updated')
  expect(JSON.stringify(model.requests)).not.toContain('ambiguous')
  expect(JSON.stringify(model.requests[2].messages.at(-1))).toContain('remaining worker only')
  expect(graph.steer('late')).toBe(false)
})

it('ends truncated, failed and cancelled streams once and never replays an unknown outcome', async () => {
  for (const mode of ['truncated', 'failed', 'cancelled']) {
    const controller = new AbortController()
    let calls = 0
    const provider: ModelProvider = { async *stream(request, options) {
      calls++
      expect(options?.signal).toBe(controller.signal)
      yield { type: 'text.delta', requestId: request.requestId, sequence: 1, text: 'partial' }
      if (mode === 'cancelled') controller.abort()
      if (mode === 'failed') yield { type: 'response.failed', requestId: request.requestId, sequence: 2,
        failure: { kind: 'transport', outcome: 'unknown', code: 'lost', message: '结果未知' } }
    } }
    const stream = await createGuolingStreamFn({ provider, selection: api })(piModel(api),
      normalizeContext({ messages: [{ role: 'user', content: '测试', timestamp: 1 }] }), { signal: controller.signal })
    const events = []
    for await (const ev of stream) events.push(ev.type)
    expect(events).toEqual(['start', 'text_start', 'text_delta', 'error'])
    expect((await stream.result()).stopReason).toBe(mode === 'cancelled' ? 'aborted' : 'error')
    expect(calls).toBe(1)
  }
})

it('offers Sound direction only to an enabled author and forwards the performance separately from the spoken line', async () => {
  const f = await fixture()
  const bytes = wavFixture()
  const wav = { filename: 'speech.wav', mimeType: 'audio/wav' }
  const submit = vi.fn(async () => ({ jobId: 'speech_take', status: 'ready' as const, configuredModel: 'OpenAI Sound',
    resources: [{ resourceId: 'speech_take', source: 'media:speech_take', ...wav, byteLength: bytes.length, durationSeconds: 1 }] }))
  const media = new MediaCapabilityService([{ kind: 'speech', submit, cancelRun: async () => {},
    readResource: async () => ({ ...wav, bytes }) }])
  media.beginRun('enabled', { writable: true, capabilities: [{ kind: 'speech', route: 'codex-sound', model: 'OpenAI Sound',
    verified: true, billing: 'subscription', speech: { defaultVoice: '女1', voices: ['女1'], instructions: true, formats: ['wav'], defaultFormat: 'wav' } }] })
  media.beginRun('local', { writable: true })
  f.host.media = media
  const author = new HostNodeTools(f.host, 'enabled', 'author', to)
  const guide = (tools: HostNodeTools) => tools.tools.find(t => t.name === 'speak')?.description
  expect(guide(author)).toContain('Codex Sound')
  expect(guide(new HostNodeTools(f.host, 'local', 'author', to))).not.toContain('Codex Sound')
  const line = { text: '真的？', language: 'zh-CN', role: '狐狸', instructions: '先压低声音，尾音扬起', durationSeconds: 1.4, to: 'line.wav' }
  const reply = await author.brain.execute({ callId: randomUUID(), name: 'speak', input: { lines: [line] } }, new AbortController().signal)
  expect(reply.isError, reply.text).toBeFalsy()
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ engine: 'codex', prompt: line.text, instructions: line.instructions,
    role: line.role, language: line.language, durationSeconds: 1.4, format: 'wav' }))
  expect(JSON.parse(reply.text)).toMatchObject([{ path: 'line.wav', durationSeconds: 1, model: 'OpenAI Sound' }])
  const invalid = await author.brain.execute({ callId: randomUUID(), name: 'speak',
    input: { lines: [{ ...line, to: 'long.wav', durationSeconds: 181 }] } }, new AbortController().signal)
  expect(invalid.isError).toBe(true)
  expect(submit).toHaveBeenCalledTimes(1)
})

it('uses real media jobs and measured WAV durations for a local effect and the Kokoro cast with a fixture synthesizer', async () => {
  const f = await fixture()
  const speech = new SpeechMediaJobAdapter({ directory: path.join(f.root, 'speech'), kokoro: f.root })
  const media = new MediaCapabilityService([speech, new LocalSoundMediaJobAdapter('sfx', path.join(f.root, 'fx'))])
  media.beginRun('audio', { writable: true, ...speech.localRoute({ engine: 'kokoro', role: '女1', speed: 1 }, 'workspace') })
  f.host.media = media
  const tools = new HostNodeTools(f.host, 'audio', 'author', to)
  const invoke = async (name: string, input: Record<string, unknown>) => {
    const reply = await tools.brain.execute({ callId: randomUUID(), name, input }, new AbortController().signal)
    expect(reply.isError, reply.text).toBeFalsy()
    return JSON.parse(reply.text)
  }
  const clip = await invoke('sound', { to: 'fx/click.wav', kind: 'sfx', prompt: 'click', durationSeconds: 0.3 })
  const wav = await fs.readFile(f.file(clip.path))
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF')
  expect(clip.durationSeconds).toBeCloseTo(0.3)
  vi.spyOn(KokoroSpeechSynthesizer.prototype, 'voices').mockResolvedValue([
    { culture: 'en-US', name: 'af_heart' }, { culture: 'en-US', name: 'am_michael' }])
  vi.spyOn(KokoroSpeechSynthesizer.prototype, 'synthesize').mockResolvedValue(wav)
  const lines = await invoke('speak', { lines: ['女1', '男1', '女1'].map((role, i) =>
    ({ role, text: 'hello', language: 'en', to: 'voices/' + i + '.wav' })) })
  expect(lines.map((line: { voice: string }) => line.voice)).toEqual(['af_heart', 'am_michael', 'af_heart'])
  for (const line of lines) {
    // A sharp click SFX reused as mock speech has trailing silence trimmed by the host speech pipeline.
    expect(line.durationSeconds).toBeGreaterThan(0.05)
    expect(line.durationSeconds).toBeLessThanOrEqual(0.3)
    expect(Array.isArray(line.speechSpans) && line.speechSpans.length).toBeGreaterThanOrEqual(1)
    expect((await fs.stat(f.file(line.path))).size).toBeGreaterThan(44)
  }
  const html = '<base href="../"><audio data-at="0" src="voices/0.wav"></audio>'
    + '<audio src="voices/1.wav" data-at="1" data-duration="0.2" data-video-track="other"></audio>'
    + '<audio src="voices/2.wav"></audio><template><audio data-at="2" src="voices/2.wav"></audio></template>'
  const entry = 'pages/film.html'
  await invoke('write', { to: entry, text: html })
  const written = await fs.readFile(f.file(entry), 'utf8')
  expect(written).toContain(`data-video-track="speech" data-duration="${lines[0].durationSeconds}" data-recorded-duration="${lines[0].durationSeconds}"`)
  expect(written).toContain('data-duration="0.2" data-video-track="other"')
  expect(written).not.toMatch(/data-duration="0.2"[^>]*data-recorded-duration/)
  expect(written).toContain('<audio src="voices/2.wav"></audio><template><audio data-at="2" src="voices/2.wav"></audio></template>')
  await invoke('patch', { to: entry, changes: [
    { old: '<audio src="voices/2.wav">', text: '<audio data-at="2" src="fx/click.wav?take=2">' }] })
  const patched = await f.host.documents.readOpenedSource(f.file(entry))
  expect(patched?.model.source).toContain(`data-video-track="sfx" data-duration="${clip.durationSeconds}" data-recorded-duration="${clip.durationSeconds}"`)
  expect(patched?.model.source).toContain('data-duration="0.2" data-video-track="other"')
  media.endRun('audio')
})

it('delivers a captured dynamic image directory and still reports a missing individual image', async () => {
  const f = await fixture()
  await fs.mkdir(f.file('paint'))
  await fs.writeFile(f.file('paint/color.png'), Buffer.from(png, 'base64'))
  const html = '<script>function show(name){ const brush = new Image(); brush.src = "./paint/" + name + ".png" }</script>'
  await fs.writeFile(f.file(), html)
  const doc = await f.host.documents.open(f.file())
  expect(doc.model.resources.assets['paint/color.png']).toBeDefined()
  const deliver = () => new HostDeliveryCoordinator(f.host).deliver(randomUUID(), { action: 'deliver', to })
  expect(await deliver()).toMatchObject({ status: 'completed', targets: [{ fact: { missing: [] } }] })
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
    actor: 'human', operationId: randomUUID(), baseRevision: doc.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: html + '<img src="paint/missing.png">' } } })
  expect(await deliver()).toMatchObject({ status: 'partial', targets: [
    { failureCode: 'missing-resource', fact: { missing: ['paint/missing.png'] } },
  ] })
})

it('feeds actual saved script syntax errors back once, then saves the repaired revision', async () => {
  const model = script([write('<html><script>const x = ;</script></html>')], '初稿',
    [call('patch', { to, changes: [{ old: 'const x = ;', text: 'const x = 7;' }] })], '修复')
  const f = await fixture(model)
  const run = await f.graph().run(start({ direct: create }))
  expect(run).toMatchObject({ status: 'completed', repairRounds: 1 })
  expect(f.nodes).toEqual(['author', 'host_deliver', 'author', 'host_deliver'])
  expect(model.requests[2].messages.at(-1)?.content).toContain('error')
  expect(await fs.readFile(f.file(), 'utf8')).toContain('const x = 7;')
})

it.each(['separate', 'overlap', 'boundary', 'write', 'limit'])('merges only disjoint patches when a human wins the dispatch race (%s)', async kind => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const doc = await f.host.documents.open(f.file())
  const tools = new HostNodeTools(f.host, 'author-run', 'author', to)
  const invoke = (name: string, input: Record<string, unknown>) => tools.brain.execute(
    { name, input, callId: randomUUID() }, new AbortController().signal)
  await invoke('read', { from: to })
  tools.commitReadBaselines()
  const api = f.host.documents.internalAPI
  const dispatch = api.dispatch.bind(api)
  let human = source, attempts = 0
  vi.spyOn(api, 'dispatch').mockImplementation(async op => {
    attempts++
    if (attempts === 1 || kind === 'limit') {
      human = kind === 'overlap' ? human.replace('原文', '人改') :
        kind === 'boundary' ? human.replace('<body>', '<body>手改。') : human.replace('<body', '<body data-hand-' + attempts + '="手改"')
      const result = await dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
        operationId: randomUUID(), baseRevision: op.baseRevision, mutation: { type: 'command',
          command: { type: 'markdown.replace', source: human } } })
      expect(result.status).toBe('applied')
    }
    return dispatch(op)
  })
  const result = kind === 'write' ? await invoke('write', { to, text: source.replace('原文', '作者') })
    : await invoke('patch', { to, changes: [{ old: '原文', text: '作者' }] })
  const current = await api.read(doc.documentId)
  expect(attempts, result.text).toBe(kind === 'separate' ? 2 : kind === 'limit' ? 3 : 1)
  if (kind === 'separate') {
    expect(result.isError, result.text).toBeFalsy()
    expect(current.model.source).toBe(human.replace('原文', '作者'))
    expect(current.undoDepth).toBe(2)
  } else {
    expect(result.isError).toBe(true)
    expect(result.text).toContain('未覆盖')
    expect(current.model.source).toBe(human)
  }
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source)
})

it('preserves edits made during authoring, rejects overlapping hunks atomically and resumes the dirty draft', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const tools = new HostNodeTools(f.host, 'r', 'author', to)
  const invoke = (name: string, input: Record<string, unknown>) => tools.brain.execute(
    { name, input, callId: randomUUID() }, new AbortController().signal)
  await invoke('read', { from: to })
  tools.commitReadBaselines()
  const doc = (await f.host.documents.readOpenedSource(f.file()))!
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command',
      command: { type: 'markdown.replace', source: source.replace('<body>', '<body class="manual">') } } })
  const bad = await invoke('patch', { to, changes: [{ old: '原文', text: '禁止' }, { old: '<body>', text: '<body id="other">' }] })
  expect(bad.isError).toBe(true)
  expect(bad.text).toContain('第 2')
  const good = await invoke('patch', { to, changes: [{ old: '原文', text: '新文' }] })
  expect(good.isError, good.text).toBeFalsy()
  const current = await f.host.documents.internalAPI.read(doc.documentId)
  expect(current.model.source).toContain('<body class="manual">新文')
  expect(current.dirty).toBe(true)
  const restart = await fixture(script(), f.root)
  const run = await new HostDeliveryCoordinator(restart.host).deliver('r', { to }, { commits: [...tools.commits.values()] })
  expect(run, JSON.stringify(run)).toMatchObject({ status: 'completed' })
  expect(await fs.readFile(f.file(), 'utf8')).toBe(current.model.source)
})

it('routes only explicitly enabled open tasks to the native executor and blocks trailing mutations', async () => {
  const model = script([call('open_task', { instruction: '在授权范围探索' }), call('patch', { to: 'late.txt', text: 'late' })])
  const f = await fixture(model)
  f.options.allowOpenAgent = true
  f.options.codex = { async runTurn(req) {
    expect(req).toMatchObject({ mode: 'open', cwd: f.host.workspaceRoot, toolProjection: { profile: 'open-agent', apiTools: [] } })
    return { outcome: 'completed', text: '已结束' }
  } }
  expect((await f.graph().run(start())).reply).toBe('已结束')
  expect(f.nodes).toEqual(['main_session', 'open_agent'])
  expect(await fs.readdir(f.host.workspaceRoot)).toEqual([])
})

it('does not reissue an export of unknown outcome when another target fails a hard check', async () => {
  const f = await fixture(script([write()], '交稿'))
  const operations: string[] = []
  f.host.delivery = { save: f.host.delivery.save.bind(f.host.delivery), async export(input) {
    operations.push(input.operationId)
    if (input.format === 'html-offline') throw Object.assign(new Error('落盘结果未知'), { code: 'tool-outcome-unknown' })
    return { status: 'failed', format: input.format, reason: 'MP4 要求有声，但未捕获到任何音轨（0 条）。',
      documentId: input.documentId, epoch: input.epoch, currentRevision: input.revision, warnings: [] }
  } }
  const input = start({ direct: { ...create, offline: 'copy.html', mp4: 'out.mp4', video: { duration: 61 } } })
  const run = await f.graph().run(input)
  expect(run).toMatchObject({ status: 'partial', repairRounds: 0, delivery: { missing: ['html-offline', 'mp4'] } })
  expect(run.delivery?.targets[1]).toMatchObject({ unknown: true, operationId: operations[0] })
  expect((await f.graph().run(input)).delivery).toEqual(run.delivery)
  expect(operations).toHaveLength(2)
})

it.each(['pi', 'codex'] as const)('never treats a same-batch %s read as the model baseline for a full rewrite', async authorEngine => {
  const old = 'title A\nfooter A', human = 'title A\nfooter B'
  const name = 'notes.txt'
  const model = script([call('read', { from: name }), call('write', { to: name, text: 'title C\nfooter A', done: true })])
  const f = await fixture(model)
  await fs.writeFile(f.file(name), old)
  const doc = await f.host.documents.open(f.file(name))
  const change = async () => {
    await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
      operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: human } } })
  }
  const stream = model.provider.stream
  model.provider.stream = async function* (request, options) {
    expect(JSON.stringify(request.messages)).toContain('footer A')
    await change()
    yield* stream(request, options)
  }
  f.options.codex = { async runTurn(req) {
    await change()
    const invoke = (name: string, input: Record<string, unknown>) =>
      req.toolExecutor!.execute({ callId: randomUUID(), name, input }, req.signal)
    const read = invoke('read', { from: name })
    f.host.authorize = async (_, access) => { if (access === 'write') await read }
    const edit = invoke('write', { to: name, text: 'title C\nfooter A' })
    expect((await read).text).toContain('footer B')
    expect((await edit).isError).toBeFalsy()
    return { text: '完成', outcome: 'completed' }
  } }
  const run = await f.graph().run(start({ controlled: authorEngine === 'codex' ? { kind: 'codex-cli' } : undefined,
    direct: { action: 'edit', to: name } }))
  expect(run.status).toBe('completed')
  expect(await fs.readFile(f.file(name), 'utf8')).toBe('title C\nfooter B')
  expect((await f.authors.load('c', 'work')).files[name].text).toBe('title C\nfooter A')
})

it('stops missing-image repair after an unknown submission', async () => {
  const model = script([call('image', { to: 'cover.png', prompt: 'cover' }),
    call('write', { to, text: '<img src="cover.png">', done: true })])
  const f = await fixture(model)
  const generate = vi.fn(async () => { throw new MediaSubmissionError('unknown', '图片请求超时') })
  f.host.image = { selection: { connection: oauth.connection, imageModel: 'gpt-image-2' }, provider: { generate } }
  const run = await f.graph().run(start({ direct: create }))
  expect(run).toMatchObject({ status: 'partial', repairRounds: 0,
    unresolved: [expect.stringContaining('tool-outcome-unknown')], delivery: { missing: ['source'] } })
  expect(generate).toHaveBeenCalledTimes(1)
  expect(f.nodes).toEqual(['author', 'host_deliver'])
})

it.each(['throw', 'return'])('never retries speech with unknown submission outcome (%s)', async mode => {
  const speech = call('speak', { lines: [{ to: 'voice.wav', text: 'start' }] })
  const model = script([speech, call('write', { to, text: '<audio src="voice.wav" data-at="0"></audio>', done: true })])
  const f = await fixture(model)
  const submit = vi.fn(async () => {
    if (mode === 'throw') throw new MediaSubmissionError('unknown', '请求超时')
    return { status: 'unknown' as const, kind: 'speech' as const, reason: '请求超时' }
  })
  f.host.media = { start: submit, readResource: vi.fn() }
  const run = await f.graph().run(start({ direct: { ...create, mode: 'animation' } }))
  expect(run).toMatchObject({ status: 'partial', repairRounds: 0,
    unresolved: [expect.stringContaining('tool-outcome-unknown')], delivery: { missing: ['source'] } })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(f.nodes).toEqual(['author', 'host_deliver'])
})

it('retains manual timing even when it equals the first recording length', () => {
  const clips = (duration: number) => new Map<string, SoloAudio>([['a.wav', { kind: 'speech', duration }]])
  const first = completeSoloAudio('<audio src="a.wav" data-at="0" data-duration="1.5"></audio>', to, clips(1.5)).source
  expect(first).not.toContain('data-recorded-duration')
  expect(completeSoloAudio(first, to, clips(5)).source).toContain('data-duration="1.5"')
})

it.each(['full', 'partial'])('anchors an author %s read to its original object when the old quote moves', async basis => {
  const f = await fixture()
  const original = '<body><p id="title">初稿</p><p id="a">红花</p><p id="b">绿叶</p></body>'
  const live = original.replace('初稿', '用户署名').replace('红花', '荷花').replace('绿叶', '红花')
  await fs.writeFile(f.file(), original)
  const doc = await f.host.documents.open(f.file())
  const session = { messages: [], files: {} }
  const tools = new HostNodeTools(f.host, 'r', 'author', to, session)
  const act = (name: string, input: object) => tools.tools.find(t => t.name === name)!.execute(randomUUID(), input)
  await act('read', { start: 0, end: basis === 'full' ? original.length : original.indexOf('绿叶') })
  tools.commitReadBaselines()
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: live } } })
  await act('read', { start: 0, end: 24 })
  tools.commitReadBaselines()
  const patch = (old: string, text: string) => act('patch', { to, changes: [{ old, text }] })
  await expect(patch('红花', '玫瑰')).rejects.toThrow()
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(live)
  await patch('用户署名', '新署名')
  if (basis === 'partial') await expect(patch('id="b">红花', 'id="b">错改')).rejects.toThrow()
  const start = live.indexOf('荷花') - 1
  await act('read', { start, end: start + 2 })
  tools.commitReadBaselines()
  await patch('荷花', '玫瑰')
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(live.replace('用户署名', '新署名').replace('荷花', '玫瑰'))
})

it('maps a persisted fragment across unrelated changes without granting other locations', async () => {
  const f = await fixture()
  const original = '<main><p id="a">红花</p><p id="b">红花</p></main>'
  await fs.writeFile(f.file(), original)
  const doc = await f.host.documents.open(f.file())
  const session = { messages: [], files: {} }
  const first = new HostNodeTools(f.host, 'r', 'author', to, session)
  const start = original.indexOf('红花')
  await first.tools.find(t => t.name === 'read')!.execute('read', { start, end: start + 2 })
  first.commitReadBaselines()
  await f.authors.save('c', 'work', session)
  const next = new HostNodeTools(f.host, 's', 'author', to, await f.authors.load('c', 'work'))
  const live = '<header>署名</header>' + original
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: live } } })
  await next.tools.find(t => t.name === 'patch')!.execute('patch', { to, changes: [{ old: '红花', text: '玫瑰' }] })
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(live.replace('红花', '玫瑰'))
})

it('rejects a stale ambiguous quote after a partial read exposes a human edit (A/B -> B/B)', async () => {
  const f = await fixture(script([]))
  const file = path.join(f.host.workspaceRoot, 'notes.txt')
  await fs.writeFile(file, 'A\nB')
  const doc = await f.host.documents.open(file)
  const session = { messages: [], files: {} }
  const tools = new HostNodeTools(f.host, 'run-ab', 'author', 'notes.txt', session)
  await tools.brain.execute({ callId: 'c1', name: 'read', input: { from: 'notes.txt' } }, new AbortController().signal)
  tools.commitReadBaselines()
  await f.host.documents.internalAPI.dispatch({
    documentId: doc.documentId, epoch: doc.epoch, actor: 'human', operationId: 'human-ab', baseRevision: doc.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'B\nB' } },
  })
  // Partial read of line 1 exposes that line 1 changed from A to B; must not silently edit line 2 using stale A\nB baseline.
  const partial = await tools.brain.execute({ callId: 'c2', name: 'read', input: { from: 'notes.txt', start: 0, end: 1 } }, new AbortController().signal)
  expect(partial.isError).toBeFalsy()
  const patched = await tools.brain.execute({ callId: 'c3', name: 'patch', input: { to: 'notes.txt', changes: [{ old: 'B', text: 'C' }] } }, new AbortController().signal)
  expect(patched.isError).toBe(true)
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe('B\nB')
})

it('keeps repeated unsaved edits on the same live draft, including its undo history', async () => {
  const model = script([call('produce', { ...create, save: false })], [write()],
    [call('patch', { to, changes: [{ old: '原文', text: '第二版' }] })], [call('read', {})],
    [call('write', { to, text: source.replace('原文', '第三版'), done: true })])
  const f = await fixture(model)
  const ids: string[] = []
  f.host.onCommit = async commit => { ids.push(commit.documentId) }
  expect(await f.graph().run(start())).toMatchObject({ status: 'completed', delivery: { targets: [{ status: 'skipped' }] } })
  expect(ids).toHaveLength(3)
  expect(new Set(ids).size).toBe(1)
  expect(JSON.stringify(model.requests.at(-1)!.messages.at(-1))).toContain('第二版')
  expect(await f.host.documents.internalAPI.read(ids[0])).toMatchObject({ dirty: true, undoDepth: 3,
    binding: { kind: 'untitled' }, model: { source: source.replace('原文', '第三版') } })
  expect(await fs.readdir(f.host.workspaceRoot)).toEqual([])
})

it('reports missing creation and export targets without a repair request', async () => {
  const f = await fixture(script([call('produce', { ...create, offline: 'lesson.html' })], '已完成'))
  const run = await f.graph().run(start())
  expect(run).toMatchObject({ status: 'partial', unresolved: [expect.stringMatching(/index.html.*lesson.html/)] })
  expect(f.nodes).toEqual(['main_session', 'author'])
  expect(await fs.readdir(f.host.workspaceRoot)).toEqual([])
})

it('retains the complete delivery when final reply streaming breaks', async () => {
  const f = await fixture(script([call('produce', { ...create, offline: 'copy.html', needReply: true })],
    [call('write', { to, text: source, done: true })]))
  const run = await f.graph().run(start())
  expect(run).toMatchObject({ status: 'partial', unresolved: [expect.stringContaining('交付已完成，但最终说明生成失败')],
    delivery: { status: 'completed', missing: [], targets: [{ kind: 'source', status: 'delivered' },
      { kind: 'html-offline', status: 'delivered', fact: { path: f.file('copy.html'), fileVersion: expect.any(String) } }] } })
  expect(await fs.readFile(f.file('copy.html'), 'utf8')).toBe(source)
})

it('recovers only the recorded export version and leaves a replacement intact', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const doc = await f.host.documents.open(f.file())
  const coordinator = new HostDeliveryCoordinator(f.host)
  const prior: NonNullable<ThinHost['priorDeliveries']> = []
  f.host.onDeliveryStart = async operation => { prior.push(operation) }
  const plan = { action: 'deliver' as const, to, offline: 'copy.html' }
  const first = await coordinator.deliver('r', plan)
  expect(first.status).toBe('completed')
  f.host.priorDeliveries = prior
  const recover = () => coordinator.recover('html-offline', f.file('copy.html'), doc)
  expect(await recover()).toMatchObject({ status: 'delivered', reusedFrom: 'r' })
  await fs.writeFile(f.file('copy.html'), '手改替换')
  expect(await recover()).toMatchObject({ status: 'failed', error: expect.stringContaining('保留现文件') })
  expect((await coordinator.deliver('s', plan)).status).toBe('partial')
  expect(await fs.readFile(f.file('copy.html'), 'utf8')).toBe('手改替换')
  expect(prior).toHaveLength(1)
})

it('marks submitted movies independently of pairing and never promotes dirty drafts', async () => {
  const flags: unknown[] = []
  const f = await fixture(script(), undefined, async (_, request, __, render) => {
    if (request.format === 'mp4') flags.push({ paired: render?.paired, submitted: render?.submitted })
    throw new Error('stop at renderer')
  })
  await fs.writeFile(f.file(), source)
  const doc = await f.host.documents.open(f.file())
  const coordinator = new HostDeliveryCoordinator(f.host)
  const plan = { action: 'deliver' as const, to, mp4: 'cut.mp4', video: { duration: 2 } }
  await coordinator.deliver('single', plan)
  await coordinator.deliver('pair', { ...plan, playback: 'play.html' })
  await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: source + ' ' } } })
  await coordinator.deliver('draft', { ...plan, save: false, playback: 'play.html' })
  expect(flags).toEqual([{ paired: false, submitted: true }, { paired: true, submitted: true }, { paired: true, submitted: false }])
})

it('does not export on pure text reply and blocks export if human edits after an unchanged write', async () => {
  const f1 = await fixture(script('需要确认配色后再交稿。'))
  await fs.writeFile(path.join(f1.host.workspaceRoot, to), '<main>OLD</main>')
  const replyOnly = await f1.graph().run(start({ direct: { action: 'edit', to, offline: 'copy.html' } }))
  expect(replyOnly).toMatchObject({ status: 'partial', delivery: undefined, reply: '需要确认配色后再交稿。',
    unresolved: [expect.stringContaining('copy.html')] })
  expect(f1.nodes).toEqual(['author'])

  let edited = false
  const f2 = await fixture(script([call('write', { to, text: '<main>SAME</main>', done: true })]))
  const file = path.join(f2.host.workspaceRoot, to)
  await fs.writeFile(file, '<main>SAME</main>')
  await f2.host.documents.open(file)
  const run = await f2.graph().run(start({ direct: { action: 'edit', to, offline: 'copy.html' } }))
  expect(run.status).toBe('completed')
  expect(run.delivery?.targets.find(t => t.kind === 'html-offline')?.status).toBe('delivered')

  // Same-text write followed by human edit before host_deliver must fail with write-conflict, never export PRIVATE_DRAFT.
  const model3 = script([call('write', { to, text: '<main>SAME</main>' })], '确认无改动')
  const f3 = await fixture(model3)
  const file3 = path.join(f3.host.workspaceRoot, to)
  await fs.writeFile(file3, '<main>SAME</main>')
  const doc3 = await f3.host.documents.open(file3)
  const origStream = model3.provider.stream.bind(model3.provider)
  let calls = 0
  model3.provider.stream = async function* (req, opts) {
    calls++
    if (calls === 2 && !edited) {
      edited = true
      await f3.host.documents.internalAPI.dispatch({
        documentId: doc3.documentId, epoch: doc3.epoch, actor: 'human', operationId: 'human-priv', baseRevision: doc3.revision,
        mutation: { type: 'command', command: { type: 'markdown.replace', source: '<main>PRIVATE_DRAFT</main>' } },
      })
    }
    yield* origStream(req, opts)
  }
  const conflictRun = await f3.graph().run(start({ direct: { action: 'edit', to, offline: 'copy.html' } }))
  expect(conflictRun.status).toBe('partial')
  expect(conflictRun.delivery?.targets.some(t => t.failureCode === 'write-conflict')).toBe(true)
  expect(await fs.access(path.join(f3.host.workspaceRoot, 'copy.html')).then(() => true, () => false)).toBe(false)
})

it('does not save an unrelated delegated markdown draft when delivering another file', async () => {
  const model = script([call('produce', { action: 'edit', to: 'note.md', save: false })],
    [call('patch', { to: 'note.md', changes: [{ old: 'title A', text: 'title B' }], done: true })],
    [call('deliver', { to, offline: 'copy.html' })])
  const f = await fixture(model)
  const mdFile = path.join(f.host.workspaceRoot, 'note.md')
  const htmlFile = path.join(f.host.workspaceRoot, to)
  await fs.writeFile(mdFile, 'title A\nfooter A')
  await fs.writeFile(htmlFile, '<main>HTML</main>')
  const mdDoc = await f.host.documents.open(mdFile)
  await f.host.documents.internalAPI.dispatch({
    documentId: mdDoc.documentId, epoch: mdDoc.epoch, actor: 'human', operationId: 'human-md', baseRevision: mdDoc.revision,
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'title A\nfooter manual' } },
  })
  expect((await f.graph().run(start({ workKey: undefined }))).status).toBe('completed')
  const run = await f.graph().run(start({ workKey: undefined, activeFile: mdFile }))
  expect(run.status).toBe('completed')
  expect(JSON.stringify(model.requests[2].messages)).toContain('已有作者上下文：note.md')
  expect(await fs.readFile(f.file('copy.html'), 'utf8')).toBe('<main>HTML</main>')
  expect(await fs.readFile(mdFile, 'utf8')).toBe('title A\nfooter A')
  expect(await f.host.documents.internalAPI.read(mdDoc.documentId)).toMatchObject({ dirty: true, model: { source: 'title B\nfooter manual' } })
})

it('preserves a real save when followed by a case-variant unchanged patch on Windows', async () => {
  const f = await fixture(script([
    call('patch', { to: 'index.html', changes: [{ old: 'OLD', text: 'NEW' }] }),
    call('patch', { to: 'Index.html', changes: [{ old: 'NEW', text: 'NEW' }], done: true }),
  ]))
  const file = path.join(f.host.workspaceRoot, to)
  await fs.writeFile(file, '<main>OLD</main>')
  const run = await f.graph().run(start({ direct: { action: 'edit', to } }))
  expect(run.status).toBe('completed')
  expect(await fs.readFile(file, 'utf8')).toBe('<main>NEW</main>')
})

it('rejects a stale partial-read quote after human reorders objects onto another item', async () => {
  for (const [before, after, sliceOnly] of [
    ['a: 红花\nb: 绿叶', 'b: 红花\na: 荷花', false],
    ['a:\n  红花\nb:\n  绿叶', 'b:\n  红花\na:\n  荷花', false],
    ['{a:"红花",b:"绿叶"}', '{b:"红花",a:"荷花"}', false],
    ['{a:"红花",b:"绿叶"}', '{b:"红花",a:"荷花"}', true],
  ] as const) {
    const f = await fixture()
    const file = path.join(f.host.workspaceRoot, 'items.txt')
    await fs.writeFile(file, before)
    const doc = await f.host.documents.open(file)
    const tools = new HostNodeTools(f.host, 'run-order', 'author', 'items.txt', { messages: [], files: {} })
    const exec = (name: string, args: object) => tools.tools.find(t => t.name === name)!.execute(randomUUID(), args, new AbortController().signal)
    const start = sliceOnly ? before.indexOf('红花') : 0
    const end = sliceOnly ? start + '红花'.length : before.indexOf('绿叶')
    await exec('read', { from: 'items.txt', start, end })
    tools.commitReadBaselines()
    await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch, actor: 'human',
      operationId: randomUUID(), baseRevision: doc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: after } } })
    await exec('read', { from: 'items.txt', start: after.indexOf('荷花'), end: after.length })
    tools.commitReadBaselines()
    await expect(exec('patch', { to: 'items.txt', changes: [{ old: '红花', text: '玫瑰' }] })).rejects.toThrow(/重叠或存在歧义/)
    expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(after)
  }

  // Unique HTML id-anchored sibling on the same line must still allow patching the untouched element.
  const fHtml = await fixture()
  const htmlFile = path.join(fHtml.host.workspaceRoot, 'pair.html')
  const origHtml = '<p id="a">红花</p><p id="b">绿叶</p>'
  const editedHtml = '<p id="a">红花</p><p id="b">新叶</p>'
  await fs.writeFile(htmlFile, origHtml)
  const htmlDoc = await fHtml.host.documents.open(htmlFile)
  const htmlTools = new HostNodeTools(fHtml.host, 'run-id-pair', 'author', 'pair.html', { messages: [], files: {} })
  const execHtml = (name: string, args: object) => htmlTools.tools.find(t => t.name === name)!.execute(randomUUID(), args, new AbortController().signal)
  await execHtml('read', { from: 'pair.html', start: 0, end: origHtml.length - 1 })
  htmlTools.commitReadBaselines()
  await fHtml.host.documents.internalAPI.dispatch({ documentId: htmlDoc.documentId, epoch: htmlDoc.epoch, actor: 'human',
    operationId: randomUUID(), baseRevision: htmlDoc.revision, mutation: { type: 'command', command: { type: 'markdown.replace', source: editedHtml } } })
  await execHtml('patch', { to: 'pair.html', changes: [{ old: '红花', text: '玫瑰' }] })
  expect((await fHtml.host.documents.internalAPI.read(htmlDoc.documentId)).model.source).toBe('<p id="a">玫瑰</p><p id="b">新叶</p>')
})

it('lets the author patch the actual audio, dialogue and voice excerpts returned for one time window', async () => {
  const f = await fixture()
  const original = '<!doctype html><body>' + 'a'.repeat(33000) +
    '<audio data-at="42" data-duration="2" data-video-track="speech"></audio>\n' +
    '<script type="module">import {voice as sample} from "guoling/voice";\n' +
    'const lines=[[42,"对白"],[78,"未展示"]];\nconst mouth = sample(t);</script></body>'
  await fs.writeFile(f.file(), original)
  const doc = await f.host.documents.open(f.file())
  const tools = new HostNodeTools(f.host, 'run', 'author', to, { messages: [], files: {} }, { mode: 'animation' })
  const exec = (name: string, args: object) => tools.tools.find(t => t.name === name)!.execute(randomUUID(), args, new AbortController().signal)
  await exec('read', { start: 0, end: 12 })
  tools.commitReadBaselines()
  const view = await exec('read', { audio: [42, 43] })
  tools.commitReadBaselines()
  expect(JSON.stringify(view.content)).toContain('对白')
  expect(JSON.stringify(view.content)).not.toContain('未展示')
  await expect(exec('patch', { to, changes: [{ old: '未展示', text: '误改' }] })).rejects.toThrow(/重读目标/)
  const changes = [{ old: 'data-at="42"', text: 'data-at="42.1"' }, { old: '对白', text: '新对白' },
    { old: 'sample(t)', text: 'sample(t - .1)' }]
  await exec('patch', { to, changes })
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source)
    .toBe(changes.reduce((s, c) => s.replace(c.old, c.text), original))
})

it('marks empty-handed create as partial even when the entry file already exists', async () => {
  const f = await fixture(script('未执行写入'))
  await fs.writeFile(path.join(f.host.workspaceRoot, to), '<main>OLD</main>')
  const run = await f.graph().run(start({ direct: { action: 'create', to, offline: 'out.html' } }))
  expect(run).toMatchObject({ status: 'partial', delivery: undefined, reply: '未执行写入',
    unresolved: [expect.stringContaining('未创建目标入口或成品')] })
  expect(await fs.readFile(path.join(f.host.workspaceRoot, to), 'utf8')).toBe('<main>OLD</main>')
  expect(await fs.access(path.join(f.host.workspaceRoot, 'out.html')).then(() => true, () => false)).toBe(false)
})

const generatedImage = () => ({ status: 'completed' as const, provenance: {} as never,
  images: [{ bytes: Buffer.from(png, 'base64'), mimeType: 'image/png' as const, filename: 'img.png' }] })

it('starts a mixed Pi batch concurrently and reads a normalized sibling only after its write', async () => {
  const model = script([write(), call('image', { to: 'b.png', prompt: 'b' }),
    call('speak', { lines: [{ to: 'c.wav', text: 'c' }] }), call('read', { from: 'd.txt' }),
    call('read', { from: './index.html' })], '完成')
  const f = await fixture(model)
  await fs.writeFile(f.file('d.txt'), '独立读取')
  const started = new Set<string>()
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  const enter = (name: string) => {
    started.add(name)
    if (started.size === 4) release()
    return ready
  }
  f.host.authorize = async (file, access) => {
    if (file === f.file() && access === 'write') await enter('write')
    if (file === f.file('d.txt') && access === 'read') await enter('read')
  }
  f.host.image = { selection: {} as never, provider: { generate: async () => {
    await enter('image')
    return generatedImage()
  } } }
  const bytes = wavFixture()
  f.host.media = { start: async () => {
    await enter('speak')
    return { status: 'started', kind: 'speech', job: { jobId: 'c', status: 'ready',
      resources: [{ resourceId: 'c', source: 'local', filename: 'c.wav', mimeType: 'audio/wav', byteLength: bytes.length }] } }
  }, readResource: async () => ({ bytes, filename: 'c.wav', mimeType: 'audio/wav' }) }
  const run = await f.graph().run(start({ direct: create }))
  expect(run.status, JSON.stringify(run.unresolved)).toBe('completed')
  expect([...started].sort()).toEqual(['image', 'read', 'speak', 'write'])
  const replies = model.requests[1].messages.filter(m => m.role === 'tool')
  expect(String(replies.at(-2)?.content)).toContain('独立读取')
  expect(String(replies.at(-1)?.content)).toContain('原文')
})

it('unblocks a reversed image chain before an unrelated generation finishes', async () => {
  const image = (name: string, ref?: string) => call('image', { to: name + '.png', prompt: name,
    references: ref ? ['./' + ref + '.png'] : undefined })
  const model = script([image('C', 'A'), image('A'), image('D'), image('E', 'C'), write()], '完成')
  const f = await fixture(model)
  const calls: string[] = []
  let startedD!: () => void, finishedChain!: () => void
  const d = new Promise<void>(resolve => { startedD = resolve })
  const chain = new Promise<void>(resolve => { finishedChain = resolve })
  f.host.image = { selection: {} as never, provider: { generate: async ({ prompt }, references) => {
    calls.push(prompt)
    if (prompt === 'A') await d
    if (prompt === 'D') { startedD(); await chain }
    if (prompt === 'E') finishedChain()
    expect(references).toHaveLength(['C', 'E'].includes(prompt) ? 1 : 0)
    return generatedImage()
  } } }
  const run = await f.graph().run(start({ direct: create }))
  expect(run.status, JSON.stringify(run.unresolved)).toBe('completed')
  expect(calls.slice(0, 2).sort()).toEqual(['A', 'D'])
  expect(calls.slice(2)).toEqual(['C', 'E'])
})

it.each(['failed', 'unknown', 'cycle'])('never submits a dependent image on %s', async failure => {
  const f = await fixture()
  const generate = vi.fn(async (_request: { prompt: string }) => {
    if (failure === 'unknown') throw new MediaSubmissionError('unknown', '上游状态未知')
    throw new Error('上游失败')
  })
  f.host.image = { selection: {} as never, provider: { generate } }
  const tools = new HostNodeTools(f.host, 'failed', 'author', to)
  const make = (to: string, references?: string[]) => authorCall(tools, 'image', { to, prompt: to, references })
  const [c, a] = await Promise.all([make('c.png', ['./a.png']), make('a.png', failure === 'cycle' ? ['c.png'] : [])])
  expect([c.isError, a.isError]).toEqual([true, true])
  expect(c.text).toContain(failure === 'cycle' ? '循环依赖' : '未提交改图')
  expect(generate).toHaveBeenCalledTimes(failure === 'cycle' ? 0 : 1)
  if (failure !== 'cycle') expect(generate.mock.calls[0][0]).toMatchObject({ prompt: 'a.png' })
})

it('runs independent image calls and online speak lines concurrently while waiting for referenced images', async () => {
  const f = await fixture()
  let activeImages = 0, maxImages = 0
  let activeSpeak = 0, maxSpeak = 0
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const tinyWav = Buffer.concat([Buffer.from('RIFF$\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x44\xac\0\0\x88\x58\x01\0\x02\0\x10\0data\x04\0\0\0\0\0\0\0', 'binary')])
  f.host.image = {
    selection: {} as never,
    provider: {
      generate: async () => {
        activeImages++; maxImages = Math.max(maxImages, activeImages)
        await new Promise(r => setTimeout(r, 60))
        activeImages--
        return { status: 'completed', images: [{ bytes: new Uint8Array(tinyPng), mimeType: 'image/png' }] }
      },
    } as never,
  }
  f.host.media = {
    authorSpeechEngine: () => 'codex',
    start: async (_runId, input) => {
      activeSpeak++; maxSpeak = Math.max(maxSpeak, activeSpeak)
      await new Promise(r => setTimeout(r, 60))
      activeSpeak--
      return { status: 'started', kind: 'speech', job: { jobId: randomUUID(), status: 'ready', configuredModel: 'OpenAI Sound',
        resources: [{ resourceId: input.prompt, source: 'local', mimeType: 'audio/wav', filename: 'a.wav', byteLength: tinyWav.length, durationSeconds: 1.5 }] } }
    },
    readResource: async () => ({ bytes: new Uint8Array(tinyWav), mimeType: 'audio/wav', filename: 'a.wav' }),
  }
  const tools = new HostNodeTools(f.host, 'run-par', 'author', to)
  const imgTool = tools.tools.find(t => t.name === 'image')!
  const speakTool = tools.tools.find(t => t.name === 'speak')!
  expect(imgTool.executionMode).toBe('parallel')
  const signal = new AbortController().signal
  const [r1, r2, r3, rEdit] = await Promise.all([
    imgTool.execute('c1', { to: 'a.png', prompt: 'a' }, signal),
    imgTool.execute('c2', { to: 'b.png', prompt: 'b' }, signal),
    imgTool.execute('c3', { to: 'c.png', prompt: 'c' }, signal),
    imgTool.execute('c4', { to: 'edit.png', prompt: 'edit a', references: ['a.png'] }, signal),
  ])
  expect([r1.isError, r2.isError, r3.isError, rEdit.isError]).toEqual([undefined, undefined, undefined, undefined])
  expect(maxImages).toBeGreaterThanOrEqual(3)

  const sp = await speakTool.execute('s1', { lines: [
    { to: 'l1.wav', text: 'one', role: 'a' },
    { to: 'l2.wav', text: 'two', role: 'b' },
    { to: 'l3.wav', text: 'three', role: 'a' },
    { to: 'l4.wav', text: 'four', role: 'b' },
  ] }, signal)
  expect(sp.isError).toBeUndefined()
  expect(maxSpeak).toBeGreaterThanOrEqual(3)
  expect(JSON.parse((sp.content[0] as { text: string }).text).map((c: { path: string }) => c.path)).toEqual(['l1.wav', 'l2.wav', 'l3.wav', 'l4.wav'])
})

it.each([true, false])('finishes only after delivering a pending observe image (observe=%s)', async observe => {
  const patch = call('patch', { to, changes: [{ old: '原文', text: '新稿' }], done: true })
  const model = script([call('produce', { ...create, action: 'edit', workflow: 'create_refine' })],
    observe ? [patch, call('observe', { times: [1] })] : [patch], '已收到画面')
  const f = await fixture(model)
  await fs.writeFile(f.file(), source)
  const sample = vi.fn(async () => ({ warnings: [], frames: [{ seconds: 1, width: 4, height: 3, url: dataUrl, pixelHash: 'frame' }] }))
  f.host.samplePageFrames = sample
  expect((await f.graph().run(start())).status).toBe('completed')
  expect(sample).toHaveBeenCalledTimes(observe ? 1 : 0)
  expect(model.requests).toHaveLength(observe ? 3 : 2)
  if (observe) expect(JSON.stringify(model.requests[2]?.messages)).toContain(png)
})

const authorCall = (tools: HostNodeTools, name: string, input: Record<string, unknown>) =>
  tools.brain.execute({ name, input, callId: randomUUID() }, new AbortController().signal)

it.each(['same', 'independent', 'overlap', 'missing'])('corrects item 18 atomically against the rejected revision (%s)', async scenario => {
  const f = await fixture()
  const changes = Array.from({ length: 18 }, (_, i) => ({ old: '<p>原' + i + '</p>', text: '<p>改' + i + '</p>' }))
  const original = '署名\n' + changes.map(c => c.old).join('\n')
  await fs.writeFile(f.file(), original)
  const tools = new HostNodeTools(f.host, 'patch', 'author', to)
  await authorCall(tools, 'read', {})
  tools.commitReadBaselines()
  const doc = (await f.host.documents.readOpenedSource(f.file()))!
  const read = () => f.host.documents.internalAPI.read(doc.documentId)
  const patch = (input: object) => authorCall(tools, 'patch', { to, ...input, done: true })
  const bad = await patch({ changes: [...changes.slice(0, 17), { old: '不存在', text: '改' }] })
  const { data } = JSON.parse(bad.text)
  expect(bad.details).toMatchObject({ receipt: { code: 'patch-mismatch', data: {
    failed: [18], retry: expect.any(String), version: String(doc.revision) } } })
  expect((await read()).model.source).toBe(original)
  const live = scenario === 'overlap' ? original.replace('原0', '人工') : original.replace('署名', '用户手写署名')
  if (scenario !== 'same') await f.host.documents.internalAPI.dispatch({ documentId: doc.documentId, epoch: doc.epoch,
    baseRevision: doc.revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: live } } })
  if (scenario === 'missing') vi.spyOn(f.host.documents.registry.get(doc.documentId), 'readRevision').mockReturnValue(undefined)
  const fixed = await patch({ retry: data.retry, omit: [18], changes: [changes[17]] })
  if (scenario === 'overlap' || scenario === 'missing') {
    expect(fixed.isError).toBe(true)
    expect(fixed.text).toMatch(/未覆盖|基稿/)
    expect((await read()).model.source).toBe(live)
  } else {
    expect(fixed.isError, fixed.text).toBeFalsy()
    expect((await read()).model.source).toBe((scenario === 'same' ? '署名' : '用户手写署名') + '\n' + changes.map(c => c.text).join('\n'))
    expect((await read()).revision).toBe(doc.revision + (scenario === 'same' ? 1 : 2))
  }
})

it('reports every failed local quote, chains corrections and refuses an empty group', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), '<main>甲乙丙</main><aside>未读</aside>')
  const tools = new HostNodeTools(f.host, 'partial', 'author', to)
  await authorCall(tools, 'read', { end: 16 })
  const patch = (input: object) => authorCall(tools, 'patch', { to, ...input })
  const change = (old: string) => ({ old, text: old + '!' })
  const first = JSON.parse((await patch({ changes: ['甲', '未读', '错'].map(change) })).text).data
  expect(first.failed).toEqual([2, 3])
  expect((await patch({ retry: first.retry, omit: [1, 2, 3] })).text).toContain('为空')
  const second = JSON.parse((await patch({ retry: first.retry, omit: [2], changes: [change('乙')] })).text).data
  expect(second.failed).toEqual([3])
  expect(second.retry).not.toBe(first.retry)
  expect((await patch({ retry: second.retry, omit: [3], changes: [change('丙')] })).isError).toBeFalsy()
  expect((await f.host.documents.readOpenedSource(f.file()))?.model.source).toBe('<main>甲!乙!丙!</main><aside>未读</aside>')
})

it('keeps identical structured patch failures in Pi and the journal and accepts a retry-only followup', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const record: ExecutionRunRecord = { schemaVersion: 1, version: 0, createdAt: 1, updatedAt: 1, status: 'running',
    input: { conversationId: 'c', taskId: 'task', instruction: '更正', documents: [], selection: api },
    runId: 'run', messages: [], initialMessageCount: 0, tools: [], requests: [] }
  const log = new TurnJournal(record, new ExecutionEventStore({ directory: path.join(f.root, 'events') }), async () => {})
  f.options.journal = log
  f.options.model.provider = log.provider({ async *stream({ requestId, messages }) {
    if (record.requests.length > 2) throw new Error('Unexpected correction request')
    const last = messages.at(-1)
    const failure = last?.role === 'tool' && JSON.parse(String(last.content))
    const changes = [{ old: failure ? '原文' : '误写', text: '新稿' }]
    const input = { to, changes, done: true, ...(failure && { retry: failure.data.retry, omit: failure.data.failed }) }
    yield { type: 'response.completed', requestId, sequence: 1, responseId: requestId, nativeResponse: {},
      toolCalls: [call('patch', input)], finishReason: 'tool_calls', assistant: { role: 'assistant', content: null } }
  } })
  expect((await f.graph().run(start({ direct: { action: 'edit', to } }))).status).toBe('completed')
  expect(record.tools.filter(t => t.call.name === 'patch')).toHaveLength(2)
  const receipt = record.tools[0].result
  expect(receipt).toMatchObject({ kind: 'error', code: 'patch-mismatch', data: { retry: expect.any(String), failed: [1] } })
  const saved = await f.authors.load('c', 'work')
  expect(saved.messages.find(m => m.role === 'toolResult')).toMatchObject({ isError: true, details: { receipt } })
  expect(await fs.readFile(f.file(), 'utf8')).toContain('新稿')
})

it('limits a repair to reanchoring failed edits without new observations or a second creative pass', async () => {
  const f = await fixture()
  await fs.writeFile(f.file(), source)
  const tools = new HostNodeTools(f.host, 'repair', 'author', to, undefined, { step: { kind: 'repair' } })
  expect(tools.tools.map(tool => tool.name)).toEqual(['read', 'patch'])
  const patch = (input: object) => authorCall(tools, 'patch', { to, ...input })
  const first = { old: '原文', text: '修正' }, fixed = { old: '<body>', text: '<body class="ok">' }
  const { retry } = JSON.parse((await patch({ changes: [first, { ...fixed, old: '错误' }] })).text).data
  for (const attempt of [{ changes: [first] }, { retry, omit: [1], changes: [first] },
    { retry, omit: [2], changes: [fixed, first] }, { retry, omit: [2], changes: [{ ...fixed, text: '夹带' }] }])
    expect((await patch(attempt)).isError).toBe(true)
  expect((await patch({ retry, omit: [2], changes: [fixed] })).isError).toBeFalsy()
  expect((await f.host.documents.readOpenedSource(f.file()))?.model.source).toBe(source.replace(first.old, first.text).replace(fixed.old, fixed.text))
})

it('returns only changed audio tags and retains both partial patch spans through one undo', async () => {
  const f = await fixture()
  await fs.writeFile(f.file('a.wav'), wavFixture())
  f.host.priorAudio = new Map([[mediaKey(f.host.workspaceRoot, 'speak', 'a.wav'),
    { kind: 'speech', path: 'a.wav', durationSeconds: 1, requestDigest: 'fixture', version: 'recorded' }]])
  const tag = '<audio data-at="0" src="a.wav">', timed = tag.slice(0, -1) + ' data-video-track="speech" data-duration="1" data-recorded-duration="1">'
  const content = '正文'.repeat(3000)
  const original = '<audio data-at="0" src="b.wav"></audio>甲' + content + timed + '</audio>' + tag + '</audio>'
  await fs.writeFile(f.file(), original)
  const tools = new HostNodeTools(f.host, 'audio', 'author', to, undefined, { step: { kind: 'refine', observations: 1 } })
  const write = await authorCall(tools, 'write', { to: 'new.html', text: tag + '</audio>' + content })
  expect(JSON.parse(write.text).audioTags).toEqual([timed])
  expect(write.text).not.toContain('正文')
  await authorCall(tools, 'read', { start: original.indexOf('b.wav'), end: original.indexOf('甲') + 1 })
  const patch = (changes: object[]) => authorCall(tools, 'patch', { to, changes })
  const reply = await patch([{ old: 'b.wav', text: 'a.wav' }, { old: '甲', text: '改后' }])
  expect(JSON.parse(reply.text).audioTags).toEqual([timed])
  f.host.samplePageFrames = async () => ({ warnings: [], frames: [{ seconds: 0, width: 4, height: 3, url: dataUrl, pixelHash: 'audio' }] })
  expect(JSON.parse((await authorCall(tools, 'observe', { times: [0] })).text).audioTags).toEqual([timed])
  expect(reply.text).not.toContain('正文')
  const doc = (await f.host.documents.readOpenedSource(f.file()))!
  expect(doc.undoDepth).toBe(1)
  const volume = timed.replace('data-at', 'data-volume="0.5" data-at')
  const follow = await patch([{ old: timed, text: volume }, { old: '改后', text: '再改' }])
  expect(follow.isError, follow.text).toBeFalsy()
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(volume + '</audio>再改' + content + timed + '</audio>' + tag + '</audio>')
  for (const baseRevision of [doc.revision + 1, doc.revision + 2]) await f.host.documents.internalAPI.dispatch({
    documentId: doc.documentId, epoch: doc.epoch, actor: 'human', operationId: randomUUID(), baseRevision,
    mutation: { type: 'undo' } })
  expect((await f.host.documents.internalAPI.read(doc.documentId)).model.source).toBe(original)
})

it.each([false, true])('serializes normalized siblings and checks references at batch end (observe=%s)', async observe => {
  const model = script([write('<script src="app.js"></script>'),
    call('write', { to: 'app.js', text: 'let a=1' }),
    call('patch', { to: './app.js', changes: [{ old: 'a=1', text: 'a=2' }] }),
    ...(observe ? [call('observe', { times: [0] })] : [])], '完成')
  const f = await fixture(model)
  f.host.samplePageFrames = async () => ({ warnings: [], frames: [{ seconds: 0, width: 4, height: 3, url: dataUrl, pixelHash: 'first' }] })
  const direct = observe ? { ...create, workflow: 'create_refine' as const } : create
  const run = await f.graph().run(start({ direct }))
  expect(run.status).toBe('completed')
  expect(await fs.readFile(f.file('app.js'), 'utf8')).toBe('let a=2')
  const receipt = model.requests[1].messages.find(m => m.role === 'tool')
  expect(JSON.parse(String(receipt?.content)).checks).toBeUndefined()
})

it('keeps complete author edits on length, drops the incomplete preview and stops before delivery', async () => {
  const f = await fixture()
  const calls = [write(), call('patch', { to, changes: [{ old: '原文', text: '保留' }], done: true }),
    call('image', { to: 'skip.png', prompt: 'skip' }), { ...write(), argumentsText: '{"to":"lost.html","text":"半截' }]
  const stream = vi.fn<ModelProvider['stream']>(async function* ({ requestId }) {
    yield { type: 'tool.delta', index: 3, id: calls[3].id, name: 'write', argumentsDelta: calls[3].argumentsText, sequence: 1, requestId }
    yield { type: 'response.completed', requestId, responseId: requestId, nativeResponse: {}, sequence: 2, finishReason: 'length',
      assistant: { role: 'assistant', content: null, tool_calls: calls.map(c =>
        ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.argumentsText } })) }, toolCalls: calls }
  })
  f.options.model.provider = { stream }
  const run = await f.graph().run(start({ direct: { ...create, offline: 'out.html' } }))
  expect(run.status).toBe('partial')
  expect(run.unresolved?.join()).toContain('截断')
  expect(stream).toHaveBeenCalledOnce()
  expect(f.nodes).toEqual(['author'])
  expect((await f.host.documents.readOpenedSource(f.file()))?.model.source).toContain('保留')
  expect(await fs.readdir(f.host.workspaceRoot)).toEqual([to])
  const session = await f.authors.load('c', 'work')
  expect(session.messages.filter(m => m.role === 'toolResult').map(m => m.toolName)).toEqual(['write', 'patch'])
  expect(JSON.stringify(providerMessages(session.messages, f.options.model.selection))).not.toMatch(/半截|lost.html|skip.png/)
  f.options.model = script([call('patch', { to, changes: [{ old: '保留', text: '已接续' }], done: true })])
  const resumed = await f.graph().run(start({ direct: { action: 'edit', to } }))
  expect(resumed.status).toBe('completed')
  expect(await fs.readFile(f.file(), 'utf8')).toBe(source.replace('原文', '已接续'))
  expect(stream).toHaveBeenCalledOnce()
})

it('keeps overlapping workers, repeated provider IDs and sibling commits on their own calls', async () => {
  const f = await fixture()
  const events = new ExecutionEventStore({ directory: path.join(f.root, 'events') })
  const record: ExecutionRunRecord = { schemaVersion: 1, version: 0, createdAt: 1, updatedAt: 1, status: 'running',
    input: { conversationId: 'chat', taskId: 'task', instruction: '并发', documents: [], selection: oauth },
    runId: 'run', messages: [], initialMessageCount: 0, tools: [], requests: [] }
  const log = new TurnJournal(record, events, async () => {})
  const seen = new Set<string>()
  let release!: () => void
  const all = new Promise<void>(resolve => { release = resolve })
  f.options.journal = log
  f.options.model.provider = log.provider({ async *stream({ requestId, sessionAffinity }) {
    const worker = sessionAffinity!.key
    const initial = !seen.has(worker)
    seen.add(worker)
    const toolCalls = initial ? ['a', 'b'].map(id => ({ id, name: 'write', argumentsText: '{}' })) : []
    yield { type: 'response.completed', requestId, sequence: 1, responseId: requestId, nativeResponse: {},
      toolCalls, finishReason: initial ? 'tool_calls' : 'stop', assistant: { role: 'assistant', content: initial ? null : worker },
      usage: { inputTokens: worker === 'left' ? 20 : 40, cachedInputTokens: 10, outputTokens: 1, raw: {} } }
  } })
  const graph = f.graph()
  let waiting = 0
  const run = (worker: string) => graph.worker(worker, 'test', 'worker', [{
    name: 'write', label: 'write', description: 'write', parameters: { type: 'object', properties: {} },
    executionMode: 'parallel', async execute(id) {
      if (++waiting === 4) release()
      await all
      const documentId = worker + id
      await log.commit({ path: '', documentId, revision: 1, usableAt: id === 'a' ? 20 : 10 })
      return { content: [{ type: 'text', text: documentId }], details: {} }
    },
  }], new AbortController().signal)
  expect(await Promise.all([run('left'), run('right')])).toEqual(['left', 'right'])
  expect(record.tools).toHaveLength(4)
  const { events: rows } = await events.readPage({ conversationId: 'chat' })
  for (const t of record.tools) {
    const request = record.requests.find(r => r.requestId === t.requestId)!
    expect(request).toMatchObject({ role: 'worker', nodeId: t.nodeId, finishReason: 'tool_calls' })
    const documentId = t.nodeId! + t.providerCallId
    expect(t.effectTargets).toEqual([{ documentId, target: { kind: 'document' } }])
    expect(rows.find(e => e.type === 'document.commit' && e.data.documentId === documentId)?.data)
      .toMatchObject({ callId: t.callId, requestId: t.requestId, role: 'worker', nodeId: t.nodeId })
    expect(rows.find(e => e.type === 'usage' && e.data.requestId === t.requestId)?.data)
      .toMatchObject({ nodeId: t.nodeId, usage: { inputTokens: t.nodeId === 'left' ? 20 : 40 } })
  }
  expect(record.firstUsableDraftAt).toBe(10)
  expect(executionMetrics(record.requests).au).toBe(102)
})

it('counts the union of overlapping requests and meters every role without pricing unknown usage', () => {
  const roles = ['author', 'worker', 'visual_review', 'final_reply', 'main_session'] as const
  const ranges = [[20, 40], [5, 30], [15, 20], [70, 80], [0, 10]]
  const requests = roles.map((role, i) => ({ role, requestId: role, state: 'completed' as const,
    usage: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 2, raw: {} },
    timing: { preparationStartedAt: ranges[i]![0]!, preparationFinishedAt: ranges[i]![0]!, completedAt: ranges[i]![1]! } }))
  expect(executionMetrics([...requests, { requestId: 'old', state: 'failed' }], { localCost: 2, mediaCost: 3 }))
    .toEqual({ au: 455, elapsedMs: 50, missingUsage: 1, localCost: 2, mediaCost: 3,
      byRole: { author: 91, worker: 91, visual_review: 91, final_reply: 91, main_session: 91 } })
})

it('binds a tool before the first save settles and removes a failed start', async () => {
  const f = await fixture()
  const events = new ExecutionEventStore({ directory: path.join(f.root, 'events') })
  const record: ExecutionRunRecord = { schemaVersion: 1, version: 0, createdAt: 1, updatedAt: 1, status: 'running',
    input: { conversationId: 'chat', taskId: 'task', instruction: '登记', documents: [], selection: oauth },
    runId: 'run', messages: [], initialMessageCount: 0, tools: [], requests: [] }
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const save = vi.fn(async () => {}).mockReturnValueOnce(slow)
  const log = new TurnJournal(record, events, save)
  await log.scope('author', 'write', async () => {
    const start = (toolCallId: string) => log.onTool({ type: 'tool_execution_start', toolCallId, toolName: 'write', args: {} })
    const pending = start('early')
    expect(log.bindTool('early', () => log.currentTool)).toBe(record.tools[0])
    release()
    await pending
    save.mockRejectedValueOnce(new Error('disk'))
    await expect(start('failed')).rejects.toThrow('disk')
    expect(() => log.bindTool('failed', () => {})).toThrow('未登记')
    expect(log.bindTool('early', () => log.currentTool.requestId)).toBe('req')
    await log.onTool({ type: 'tool_execution_end', toolCallId: 'early', toolName: 'write', isError: false,
      result: { content: [], details: {} } })
    expect(() => log.bindTool('early', () => {})).toThrow('未登记')
  }, 'req')
})

it('binds bare attachment names only and preserves explicit paths through a source round trip', async () => {
  const f = await fixture()
  const service = new AttachmentService({ directory: path.join(f.root, 'materials') })
  const { id, name, mediaType, representations } = await service.receiveBytes({
    name: 'photo.png', bytes: diagramPng(), source: { kind: 'drop' },
  })
  const files = new RunAttachments(service, [{ attachmentId: id, representationId: representations[0]!.id, name, mediaType }], async () => [])
  const paths = ['./photo.png', '../photo.png', '/photo.png', 'folder/../photo.png']
  const explicit = paths.map(src => '<img src="' + src + '">').join('')
  const source = '<img src="photo.png">' + explicit
  expect((await files.resolve('photo.png'))?.attachmentId).toBe(id)
  for (const src of paths) expect(await files.resolve(src)).toBeUndefined()
  const aliases = {}
  const saved = await files.bind(source, new AbortController().signal, { aliases })
  expect(saved).toBe('<img src="data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64') + '">' + explicit)
  expect(files.view(saved, aliases).source).toBe(source)
  const fresh = files.view(saved, {})
  expect(fresh.source).not.toContain(';base64,')
  expect(await files.bind(fresh.source, new AbortController().signal, fresh)).toBe(saved)
})

it('never adds media tools or a CLI executor to empty native menus', async () => {
  const f = await fixture()
  const media = f.host.mediaTools = vi.fn(() => { throw new Error('零工具不应获取媒体菜单') })
  const worker = new HostNodeTools(f.host, 'id', 'worker', undefined, undefined, { native: { systemPrompt: '正文', tools: [] } })
  expect(worker.tools).toEqual([])
  f.options.codex = { async runTurn(request) {
    expect(request.toolExecutor).toBeUndefined()
    expect(request.toolProjection.codexDynamicTools).toEqual([])
    expect(request.messages).toContainEqual({ role: 'system', content: '正文' })
    return { outcome: 'completed', text: '直接交稿' }
  } }
  f.options.controlled = { kind: 'codex-cli' }
  expect(await f.graph().worker('id', '写作', '正文', [], new AbortController().signal)).toBe('直接交稿')
  expect(media).not.toHaveBeenCalled()
})

it('keeps controlled Codex media synchronous even without an explicit wait flag', async () => {
  const f = await fixture()
  f.host.image = { selection: {} as never, provider: { generate: async () => generatedImage() } }
  f.options.codex = { async runTurn(req) {
    const invoke = (name: string, input: Record<string, unknown>) =>
      req.toolExecutor!.execute({ callId: randomUUID(), name, input }, req.signal)
    const image = await invoke('image', { to: 'photo.png', prompt: 'test', wait: false })
    expect(image.text).not.toContain('in_progress')
    expect(image.images).toHaveLength(1)
    expect((await fs.stat(f.file('photo.png'))).size).toBeGreaterThan(0)
    await invoke('write', { to, text: source, done: true })
    return { text: '完成', outcome: 'completed' }
  } }
  const run = await f.graph().run(start({ controlled: { kind: 'codex-cli' }, direct: create }))
  expect(run.status).toBe('completed')
})
