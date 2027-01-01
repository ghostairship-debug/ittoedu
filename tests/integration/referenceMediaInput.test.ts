// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { path as ffmpeg } from '@seankit/ffmpeg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { AuthorSessionStore, ThinExecutionGraph } from '../../src/main/workbench/execution/thin'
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
let dir: string, snapshot: AttachmentSnapshot, compiler: PayloadCompiler
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'reference-input-'))
  const file = path.join(dir, 'sample.mp4')
  execFileSync(ffmpeg!, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=128x72:r=10:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=400:duration=2', '-af', "volume=0:enable='between(t,0.5,1.2)'",
    '-c:v', 'libx264', '-c:a', 'aac', file], { windowsHide: true })
  const attachments = new AttachmentService({ directory: path.join(dir, 'media'), resolveAuthorizedPath: async () => { throw Error('no paths') } })
  snapshot = await attachments.receiveBytes({ name: 'film.mp4', bytes: await readFile(file), source: { kind: 'drop' } })
  compiler = new PayloadCompiler({ attachments, serializePayload: serializeModelPayload })
})
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }) })

async function compile(selection: ModelSelection, mediaClip?: MediaClip, count = 1, delivery: 'source' | 'inline' = 'inline') {
  const input = new ReferenceMediaInput(selection, new AbortController().signal)
  const ref = { attachmentId: snapshot.id, representationId: 'original-file', delivery, mediaClip }
  const compiled = await compiler.compile({ selection, tools: [], input: { id: 'media', instruction: '描述', context: [], capturedAt: 1,
    attachments: Array.from({ length: count }, () => ref) } }, { projectMedia: input.project })
  const result = compiler.finalize({ ...compiled, selection })
  return { input, parts: result.messages.at(-1)!.content as ModelJsonObject[], body: JSON.parse(result.serialized) }
}

it('Codex OAuth uses timed overview and real audio, with one shared detail batch and no access to other intervals', async () => {
  const { parts, input, body } = await compile(oauth, { start: .1, end: 1.9 })
  expect(parts.filter(p => p.type === 'image_url')).toHaveLength(4)
  expect(parts[1]!.text).toContain('明显有声区间')
  expect(body.input.at(-1).content.at(-1).audio_url).toMatch(/^data:audio\/wav;base64,/)
  const tool = input.tools()[0]!
  expect(tool.name).toBe('read_video_frames')
  const author = input.tools()[0]!
  await expect(tool.execute('7', { video: 'v1', times: Array(7).fill(.5) })).rejects.toThrow()
  expect((await tool.execute('1', { video: 'v1', times: [.3, .42] })).details).toMatchObject({ pictures: [{}, {}] })
  expect((await author.execute('2', { video: 'v1', times: [.5] })).details).toEqual({})
  expect(input.tools()).toEqual([])
  const muted = await compile(oauth, { start: 1, end: 1.9, audio: false }, 5)
  expect(muted.parts.filter(p => p.type === 'image_url')).toHaveLength(12)
  expect(muted.parts.some(p => p.type === 'input_audio')).toBe(false)
  await expect(muted.input.tools()[0]!.execute('outside', { video: 'v1', times: [.8] })).rejects.toThrow('选段')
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
  expect((await reader.execute('big', { ...read, frames: { fps: 23 } })).details).toEqual({})
  expect((await reader.execute('last', read)).details).toHaveProperty('videoOutput')
  expect(input.tools()).toHaveLength(0)
  expect((await reader.execute('excess', read)).details).toEqual({})
})
