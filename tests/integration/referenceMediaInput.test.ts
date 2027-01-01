// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { AuthorSessionStore, ThinExecutionGraph, providerMessages } from '../../src/main/workbench/execution/thin'
import { ReferenceMediaInput } from '../../src/main/workbench/execution/thin/ReferenceMediaInput'
import { CHATGPT_RESPONSES_BASE_URL, OpenAIResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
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
afterEach(async () => { for (const input of inputs.splice(0)) await input.dispose() })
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
  expect(input.tools()).toEqual([])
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
