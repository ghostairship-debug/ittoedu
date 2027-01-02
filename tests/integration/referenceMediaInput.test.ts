// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { AuthorSessionStore, ThinExecutionGraph, providerMessages } from '../../src/main/workbench/execution/thin'
import { ReferenceMediaInput } from '../../src/main/workbench/execution/thin/ReferenceMediaInput'
import { CHATGPT_RESPONSES_BASE_URL, OpenAIResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import * as decoder from '../../src/main/workbench/video/referenceMedia'
import { creationWorkspace } from '../fixtures/ordinaryCreation'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { compileStudioPlan } from '../../src/shared/workbench/studioPlan'
import { referenceMetadata } from '../../src/main/workbench/video/referenceMedia'
import type { AttachmentSnapshot, MediaClip } from '../../src/shared/workbench/attachments'
import type { ModelJsonObject, ModelSelection } from '../../src/shared/workbench/modelProvider'

const api: ModelSelection = { model: 'gpt-6.3-astra', audioInput: true, connection: {
  id: 'test', provider: 'openai', protocol: 'openai-responses', revision: 1, accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'test' }, baseURL: 'https://api.openai.com/v1', billing: { kind: 'metered' },
  capabilities: { vision: 'supported', tools: 'supported', reasoning: 'unknown', stream: 'supported' } } }
const oauth: ModelSelection = { ...api, connection: { ...api.connection, protocol: 'chatgpt-responses',
  baseURL: CHATGPT_RESPONSES_BASE_URL, auth: { kind: 'oauth', credentialRef: 'test' }, billing: { kind: 'subscription' } } }
let dir: string, snapshot: AttachmentSnapshot, compiler: PayloadCompiler, attachments: AttachmentService
const inputs: ReferenceMediaInput[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const input of inputs.splice(0)) await input.dispose() })
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'reference-input-'))
  const file = path.join(dir, 'sample.mp4')
  execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=10:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=400:duration=2', '-af', "volume=0:enable='between(t,0.5,1.2)'",
    '-c:v', 'libx264', '-c:a', 'aac', file], { windowsHide: true })
  attachments = new AttachmentService({ directory: path.join(dir, 'media'), resolveAuthorizedPath: async () => { throw Error('no paths') } })
  snapshot = await attachments.receiveBytes({ name: 'film.mp4', bytes: await readFile(file), source: { kind: 'drop' } })
  compiler = new PayloadCompiler({ attachments, serializePayload: serializeModelPayload })
})
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }) })

async function compile(selection: ModelSelection, mediaClip?: MediaClip, count = 1, delivery: 'source' | 'inline' = 'inline', file = snapshot) {
  const input = new ReferenceMediaInput(selection, new AbortController().signal, true, false, count)
  inputs.push(input)
  const ref = { attachmentId: file.id, representationId: 'original-file', delivery, mediaClip }
  const compiled = await compiler.compile({ selection, tools: [], input: { id: 'media', instruction: '描述', context: [], capturedAt: 1,
    attachments: Array.from({ length: count }, () => ref) } }, { projectMedia: input.project })
  const result = compiler.finalize({ ...compiled, selection })
  return { input, parts: result.messages.at(-1)!.content as ModelJsonObject[], body: JSON.parse(result.serialized) }
}

it('Codex OAuth can refine different instants and only sees authorized intervals', async () => {
  const { parts, input, body } = await compile(oauth, { start: .1, end: 1.9 })
  expect(parts.filter(p => p.type === 'image_url')).toHaveLength(4)
  expect(parts.some(p => String(p.text).includes('明显有声区间'))).toBe(true)
  expect(body.input.at(-1).content.at(-1).audio_url).toMatch(/^data:audio\/wav;base64,/)
  const tool = input.tools()[0]!
  expect(tool.name).toBe('read_reference_media')
  const first = { source: 'm1', times: [.3, .42] }
  expect((await tool.execute('1', first)).details).toMatchObject({ pictures: [{ type: 'text' }, {}, {}] })
  expect((await tool.execute('again', first)).details).toEqual({})
  expect((await tool.execute('2', { source: 'm1', times: [.5] })).details).toHaveProperty('pictures')
  const muted = await compile(oauth, { start: 1, end: 1.9, audio: false }, 5)
  expect(muted.parts.filter(p => p.type === 'image_url')).toHaveLength(15)
  expect(muted.parts.some(p => p.type === 'input_audio')).toBe(false)
  expect((await muted.input.tools()[0]!.execute('outside', { source: 'm1', times: [.8] })).details).toEqual({})
  expect((await muted.input.tools()[0]!.execute('sound', { source: 'm1', count: 0, audio: true })).details).toEqual({})
  const source = await compile(oauth, undefined, 1, 'source')
  expect(source.parts.map(p => p.type)).toEqual(['text', 'text'])
  expect(source.input.tools()).toEqual([])
})

it('sends native MP4 only on an advertised video route and never includes the muted track', async () => {
  const selection: ModelSelection = { ...api, model: 'google/gemini-3.1-pro-preview', videoInput: true,
    connection: { ...api.connection, provider: 'openrouter', protocol: 'openai-chat', baseURL: 'https://openrouter.ai/api/v1' } }
  const { body, input } = await compile(selection, { start: .6, end: 1.3, audio: false })
  const url = body.messages.at(-1).content.at(-1).video_url.url
  expect(url).toMatch(/^data:video\/mp4;base64,/)
  expect(input.tools()[0]).toMatchObject({ name: 'read_reference_media', executionMode: 'parallel' })
  const metadata = await referenceMetadata({ bytes: Buffer.from(url.split(',')[1], 'base64'), mimeType: 'video/mp4' })
  expect(metadata.hasAudio).toBe(false)
  expect(metadata.duration).toBeCloseTo(.7, 1)
  const responses = await compile({ ...selection, connection: { ...selection.connection, protocol: 'openai-responses',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, model: 'qwen3-vl-plus' })
  expect(responses.body.input.at(-1).content.at(-1)).toMatchObject({ type: 'input_video', video_url: expect.stringMatching(/^data:video\/mp4;/) })
  expect((await compile({ ...selection, videoInput: undefined })).parts.some(p => p.type === 'video_url')).toBe(false)
})

it('runs native client reads through the graph, with clip-relative time, paired IDs and no out-of-scope audio', async () => {
  const { parts, input } = await compile(api, { start: .5, end: 1.5, audio: false })
  const video_id = parts.at(-1)!.video_id
  const payloads: any[] = []
  const provider = new OpenAIResponsesProvider({ credentialResolver: async () => 'fixture', fetch: async (_, init) => {
    payloads.push(JSON.parse(String(init?.body)))
    const id = randomUUID()
    const output = payloads.length === 1 ? [
      { type: 'video_metadata_call', call_id: 'meta', video_id, execution: 'client' },
      { type: 'video_read_call', call_id: 'read', video_id, execution: 'client', start_seconds: 0, end_seconds: 5,
        modalities: ['frames', 'audio'], frames: { fps: 2, size: { width: 80, height: 45 } }, compression: .05 },
    ] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到' }] }]
    const events = [{ type: 'response.created', response: { id } }, { type: 'response.completed', response: { id, status: 'completed', output } }]
    return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } })
  } })
  const graph = new ThinExecutionGraph({ model: { selection: api, provider }, store: new ExecutionRunStore(path.join(dir, 'runs')),
    authors: new AuthorSessionStore(path.join(dir, 'authors')),
    host: { workspaceRoot: '', readOnly: true, mediaTools: () => input.tools(), documents: {} as never, delivery: {} as never, authorize: async () => {} } })
  const run = await graph.run({ runId: randomUUID(), conversationId: 'test', userParts: parts, instruction: '描述' })
  expect(run.reply).toBe('收到')
  expect(payloads[0].tools).toContainEqual({ type: 'video_read', execution: 'client' })
  const replies = payloads[1].input.filter((p: ModelJsonObject) => p.output)
  expect(replies).toMatchObject([
    { call_id: 'meta', output: { duration_seconds: 1, has_audio: false } },
    { call_id: 'read', output: { frames: [{ timestamp_seconds: 0 }, { timestamp_seconds: .5 }] } },
  ])
  expect(replies[1].output.audio).toBeUndefined()
  const reader = input.tools()[0]!
  const read = { type: 'video_read_call', video_id, start_seconds: 0, end_seconds: 1, modalities: ['frames'] }
  expect((await reader.execute('big', { ...read, frames: { fps: 23 } })).details).toHaveProperty('videoOutput')
  expect((await reader.execute('last', read)).details).toHaveProperty('videoOutput')
  expect((await reader.execute('duplicate', read)).details).toEqual({})
  expect((await reader.execute('more', { ...read, start_seconds: .7 })).details).toHaveProperty('videoOutput')
})

it('covers long video and standalone audio through the tail, then follows the requested source range in batches', async () => {
  const video = path.join(dir, 'long.mp4'), sound = path.join(dir, 'long.wav')
  execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=80x48:r=2:d=183',
    '-f', 'lavfi', '-i', 'sine=frequency=600:duration=183:sample_rate=16000',
    '-c:v', 'libx264', '-g', '10', '-c:a', 'aac', video, '-map', '1:a', sound], { windowsHide: true })
  for (const file of [video, sound]) {
    const media = await attachments.receiveBytes({ name: path.basename(file), bytes: await readFile(file), source: { kind: 'drop' } })
    const { input, parts } = await compile(oauth, undefined, 1, 'inline', media)
    expect(parts.filter(p => p.type === 'input_audio').length).toBeGreaterThan(1)
    expect(parts.some(p => String(p.text).includes('–183 秒'))).toBe(true)
    expect(parts.map(p => p.text).join('')).toContain('未听区间：20–32.6 秒、52.6–65.2 秒')
    if (file === video) expect(parts.filter(p => p.type === 'image_url').length).toBeGreaterThan(12)
    const reader = input.tools()[0]!
    for (const start of [0, 60, 120, 180]) {
      const batch = await reader.execute('window', { source: 'm1', start, end: 183, count: 0 })
      expect(batch.content[0]).toMatchObject({ text: expect.stringContaining('"end":' + Math.min(183, start + 60)) })
      const messages = providerMessages([{ role: 'toolResult', toolCallId: 'window', toolName: reader.name, timestamp: 1,
        content: batch.content, details: batch.details as ModelJsonObject, isError: false }], oauth)
      expect(messages.at(-1)?.content).toContainEqual(expect.objectContaining({ type: 'input_audio', audio_url: expect.stringMatching(/^data:audio/) }))
    }
    if (file === video) {
      const tail = await reader.execute('tail', { source: 'm1', start: 173, end: 183, count: 18, audio: false })
      expect((tail.details as { pictures: unknown[] }).pictures.length).toBe(19)
    }
  }
}, 20000)

it('rolls older media out of the model request while keeping prior observations and the whole newest batch', () => {
  const window = (id: string) => ({
    role: 'toolResult' as const, toolCallId: id, toolName: 'read_reference_media', timestamp: 1, isError: false,
    content: [{ type: 'text' as const, text: 'notes ' + id }], details: {
      mediaCost: { tokens: 2000, bytes: 6 * 1024 * 1024 },
      pictures: [{ type: 'input_audio', audio_url: 'clip-' + id }] },
  })
  const input = providerMessages([window('1'), { role: 'assistant', content: [{ type: 'text', text: '继续' }],
    stopReason: 'stop', timestamp: 1, api: 'openai-responses', provider: 'openai', model: api.model,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }, window('2'), window('3')], oauth)
  expect(input[0]!.content).toContain('notes 1')
  expect(JSON.stringify(input)).not.toContain('clip-1')
  expect(input.at(-1)?.content).toEqual([{ type: 'input_audio', audio_url: 'clip-2' }, { type: 'input_audio', audio_url: 'clip-3' }])
})

const mp4Model: ModelSelection = { ...api, model: 'google/gemini-3.1-pro-preview', videoInput: true,
  connection: { ...api.connection, provider: 'openrouter', protocol: 'openai-chat', baseURL: 'https://openrouter.ai/api/v1' } }

it('keeps full MP4 detail reads and shares pending and completed decodes across model projections', async () => {
  const read = vi.spyOn(decoder, 'readReferenceMedia')
  const encode = vi.spyOn(decoder, 'referenceMp4')
  const { input, parts } = await compile(mp4Model)
  expect(parts.at(-1)?.type).toBe('video_url')
  expect(parts.map(part => part.text).join('')).toContain('read_reference_media')
  const bytes = await readFile(path.join(dir, 'sample.mp4'))
  const sampled = input.forConsumer({ ...oauth, audioInput: undefined })
  const ref = { attachmentId: snapshot.id, representationId: 'original-file', delivery: 'inline' as const }
  const overview = await sampled.project(ref, snapshot, bytes)
  expect(overview.map(part => part.type)).toEqual(['text', 'image_url', 'image_url', 'image_url', 'image_url'])
  const detail = { source: 'm1', times: [.5] }
  const requests = await Promise.all([sampled, input].map(reader => reader.tools()[0].execute('same', detail)))
  for (const request of requests) expect(request.details).toHaveProperty('pictures')
  expect(read).toHaveBeenCalledTimes(2)
  const segment = { source: 'm1', start: .4, end: 1, audio: false }
  for (const id of ['main', 'author']) expect((await input.tools()[0].execute(id, segment)).details).toHaveProperty('pictures')
  expect(encode).toHaveBeenCalledOnce()
  await input.dispose()
  await input.project(ref, snapshot, bytes)
  await input.tools()[0].execute('again', detail)
  expect(read).toHaveBeenCalledTimes(3)
})

it('projects the actual workflow author and scoped workers without leaking references to unrelated nodes', async () => {
  const read = vi.spyOn(decoder, 'readReferenceMedia')
  const f = await creationWorkspace(n => {
    if (n === 1 || n === 3) return { name: 'read_reference_media', input: { source: 'm1', times: [.4] } }
    if (n === 2) return '已读片段'
    if (n === 4) return { name: 'write', input: { to: 'work.html', text: '<main>已交稿</main>', done: true } }
    return '无引用'
  })
  const video = await f.materials.receiveBytes({ name: 'film.mp4', bytes: await readFile(path.join(dir, 'sample.mp4')), source: { kind: 'drop' } })
  const hidden = await f.materials.receiveBytes({ name: '另一份.mp4', bytes: await readFile(path.join(dir, 'sample.mp4')), source: { kind: 'drop' } })
  const workflow = compileStudioPlan({ name: '媒体', brief: '参考视频', delivery: { key: 'a'.repeat(12), nodes: ['na'] },
    nodes: [{ id: 'na', label: '作者', task: '制作', kind: 'html', needs: [], targetFile: 'work.html',
      author: { observation: 'none', memory: 'work', action: 'create', mode: 'html' } }] })
  workflow.nodes[0].needs = ['select']
  workflow.nodes.unshift({ id: 'select', kind: 'worker', task: '读取指定视频', delegation: { sources: [video.id], delivery: 'text' } })
  workflow.nodes.push({ id: 'isolated', kind: 'worker', task: '单独回复', needs: ['na:save'], inputNeeds: [] })
  const run = await f.send('制作', [], [], [video, hidden].map(file => ({ attachmentId: file.id,
    representationId: 'original-file', delivery: 'inline' })), [], undefined, workflow, { vision: 'supported' })
  expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
  for (const index of [0, 2]) {
    expect(f.requests[index].tools?.map(t => t.name)).toContain('read_reference_media')
    expect(JSON.stringify(f.requests[index].messages)).toContain('data:image/jpeg')
    expect(JSON.stringify(f.requests[index + 1].messages)).toContain('参考片 m1')
  }
  expect(JSON.stringify(f.requests[0].messages)).not.toContain('另一份.mp4')
  expect(JSON.stringify(f.requests[2].messages)).toContain('另一份.mp4')
  expect(JSON.stringify(f.requests[4].messages)).not.toContain('film.mp4')
  expect(f.requests[4].tools).toEqual([])
  expect(read).toHaveBeenCalledTimes(2)
})

it('reprojects chat MP4 to the actual author protocol and reuses the same detail decode', async () => {
  const read = vi.spyOn(decoder, 'readReferenceMedia')
  const f = await creationWorkspace(n => n === 2 ? { name: 'produce', input: { action: 'create', mode: 'html', to: 'a.html' } }
    : n === 4 ? { name: 'write', input: { to: 'a.html', text: '<main>完成</main>', done: true } }
    : { name: 'read_reference_media', input: { source: 'm1', times: [.5] } })
  const engine = new ThinExecutionEngine({ documents: f.host, gateway: f.host.tools, provider: f.provider, runs: f.runs,
    events: f.events, materials: attachments, initialCompiler: compiler, authorModel: { provider: f.provider, selection: oauth } })
  try {
    const start = await engine.start({ conversationId: 'different', taskId: 'create', instruction: '制作', selection: mp4Model,
      workspaceId: 'local', workspaceRoot: f.workspaceRoot, permission: 'workspace', documents: [],
      selectionSource: { role: 'conversation', reason: 'fixture' }, inputContext: { id: 'media', capturedAt: 1,
        instruction: '制作', context: [], attachments: [{ attachmentId: snapshot.id, representationId: 'original-file', delivery: 'inline' }] } })
    const run = await engine.wait(start.runId)
    expect(run.status, JSON.stringify([run.failure, run.remainingGoal])).toBe('completed')
    expect(JSON.stringify(f.requests[0].messages)).toContain('data:video/mp4')
    const author = JSON.stringify(f.requests[2].messages)
    expect(author).not.toContain('data:video/mp4')
    expect(author).toContain('data:image/jpeg')
    expect(author).toContain('data:audio/wav')
    expect(f.requests[2].tools?.map(t => t.name)).toContain('read_reference_media')
    expect(read).toHaveBeenCalledTimes(2)
  } finally { await engine.shutdown() }
})
