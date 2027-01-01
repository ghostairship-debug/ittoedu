// @vitest-environment node
import { expect, it } from 'vitest'
import { estimateSerializedTokens, ESTIMATED_IMAGE_TOKENS, PreparedPayloadTokenEstimator } from '../../src/core/execution/modelContextBudget'
import { CHATGPT_RESPONSES_BASE_URL, ChatGPTResponsesProvider, OpenAIResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { modelToolWireName, OpenAIChatProvider } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelEvent, ModelRequest } from '../../src/shared/workbench/modelProvider'

const reference = { type: 'input_video_reference', execution: 'client', video_id: 'clip' }
const reader = { name: 'video_read', description: 'local reader', inputSchema: { type: 'object' } }
const ordinary = { name: 'file.read', description: 'read', inputSchema: { type: 'object' } }
const audio_url = 'data:audio/wav;base64,' + 'A'.repeat(120_000)
const image_url = 'data:image/jpeg;base64,' + 'A'.repeat(120_000)
const meta = { type: 'video_metadata_call', execution: 'client', video_id: 'clip', call_id: 'meta', id: 'i1' }
const read = { type: 'video_read_call', execution: 'client', video_id: 'clip', call_id: 'read', id: 'i3', status: 'completed',
  start_seconds: 0, end_seconds: 1, modalities: ['frames', 'audio'], frames: { fps: 1, size: { width: 512, height: 288 } }, compression: 0.05 }
const file = { type: 'function_call', name: modelToolWireName(ordinary.name), call_id: 'file', id: 'i2', arguments: '{}' }
const output = [{ type: 'reasoning', encrypted_content: 'opaque' }, meta, file, read]

it('keeps an inline OpenRouter MP4 intact on Chat and budgets only typed media as video', () => {
  const provider = new OpenAIChatProvider({ credentialResolver: async () => 'fixture' })
  const url = 'data:video/mp4;base64,' + 'A'.repeat(120_000)
  const video = { type: 'video_url', video_url: { url } }
  const estimator = new PreparedPayloadTokenEstimator()
  estimator.retain(video)
  const result = provider.prepare({ selection: { model: 'fixture', videoInput: true, connection: {
    id: 'connection', revision: 1, provider: 'openrouter', protocol: 'openai-chat', accountId: 'account',
    baseURL: 'https://openrouter.ai/api/v1', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unknown', vision: 'supported' },
  } }, messages: [{ role: 'user', content: [video] }] }, { measurePayload: value => estimator.estimate(value) })
  expect(JSON.parse(result.serialized).messages[0].content).toEqual([video])
  expect(result.tokens).toBe(estimateSerializedTokens(result.serialized))
  expect(result.tokens).toBeGreaterThan(ESTIMATED_IMAGE_TOKENS)
  expect(result.tokens).toBeLessThan(ESTIMATED_IMAGE_TOKENS + 200)
  expect(estimator.estimate({ type: 'text', text: url })).toBeGreaterThan(30_000)
})

it.each(['chatgpt-responses', 'openai-responses'] as const)('replays mixed %s calls with their native IDs and media', async protocol => {
  const oauth = protocol === 'chatgpt-responses'
  const request: ModelRequest = { requestId: 'fixture', selection: { model: 'gpt-6.3-astra', connection: {
    id: 'connection', revision: 1, provider: 'openai', protocol, accountId: 'account',
    baseURL: oauth ? CHATGPT_RESPONSES_BASE_URL : 'https://api.openai.com/v1',
    auth: { kind: oauth ? 'oauth' : 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { stream: 'supported', tools: 'supported', reasoning: 'unknown', vision: 'supported' },
  } }, messages: [{ role: 'user', content: [{ type: 'text', text: '分析片段' }, reference] }], tools: [reader, ordinary] }
  const transport: typeof fetch = async () => {
    const chunks = [{ type: 'response.created', response: { id: 'r' } },
      ...output.flatMap<object>((item, output_index) => oauth ? [{ type: 'response.output_item.done', item }] : [
        { type: 'response.output_item.added', output_index, item },
        ...(item === file ? [{ type: 'response.function_call_arguments.delta', output_index, delta: '{}' }] : []),
        { type: 'response.output_item.done', output_index, item },
      ]),
      { type: 'response.completed', response: { id: 'r', output: oauth ? [] : output, usage: { input_tokens: 352 } } }]
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }
  const provider = oauth
    ? new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
    : new OpenAIResponsesProvider({ fetch: transport, credentialResolver: async () => 'fixture' })
  const first = provider.prepare(request)
  const body = JSON.parse(first.serialized)
  expect(body.store).toBe(false)
  expect(body.input.at(-1).content.at(-1)).toEqual(reference)
  expect(body.tools).toEqual([expect.objectContaining({ type: 'function', name: file.name }), { type: 'video_read', execution: 'client' }])
  expect(JSON.parse(provider.prepare({ ...request, messages: [{ role: 'user', content: '无视频' }] }).serialized).tools).toEqual([body.tools[0]])
  const events: ModelEvent[] = []
  for await (const event of first.stream(request.requestId)) events.push(event)
  expect(events.filter(event => event.type === 'tool.delta').map(event => event.index)).toEqual(oauth ? [0, 1, 2] : [0, 1, 1, 2])
  const final = events.at(-1)
  if (final?.type !== 'response.completed') throw new Error(JSON.stringify(final))
  expect(final.usage?.inputTokens).toBe(352)
  expect(final.assistant.nativeResponses?.output).toEqual(output)
  expect(final.toolCalls).toEqual([
    { id: 'meta', name: reader.name, argumentsText: JSON.stringify(meta) },
    { id: 'file', name: ordinary.name, argumentsText: '{}' },
    { id: 'read', name: reader.name, argumentsText: JSON.stringify(read) },
  ])
  const metadata = { duration_seconds: 1, width: 640, height: 360, source_fps: 25, has_audio: true }
  const media = { frames: [{ timestamp_seconds: 0, image_url }], audio: { start_seconds: 0, audio_url } }
  request.messages = [...request.messages, final.assistant,
    { role: 'tool', tool_call_id: 'meta', content: JSON.stringify(metadata) },
    { role: 'tool', tool_call_id: 'file', content: '说明' },
    { role: 'tool', tool_call_id: 'read', content: JSON.stringify(media) },
    { role: 'user', content: [{ type: 'image_url', image_url: { url: image_url } }, { type: 'input_audio', audio_url }] }]
  // A later turn may have exhausted its reader budget. History is still native.
  request.tools = [ordinary]
  const estimator = new PreparedPayloadTokenEstimator()
  estimator.retain(request.messages)
  const next = provider.prepare(request, { measurePayload: value => estimator.estimate(value) })
  const replay = JSON.parse(next.serialized)
  expect(replay.tools).toEqual([body.tools[0]])
  expect(replay.input).toEqual([...body.input, ...output,
    { type: 'video_metadata_call_output', execution: 'client', call_id: 'meta', output: metadata },
    { type: 'function_call_output', call_id: 'file', output: '说明' },
    { type: 'video_read_call_output', execution: 'client', status: 'completed', call_id: 'read', output: media },
    { role: 'user', content: [{ type: 'input_image', image_url }, { type: 'input_audio', audio_url }] }])
  expect(next.tokens).toBe(estimateSerializedTokens(next.serialized))
  expect(next.tokens).toBeGreaterThan(2 * ESTIMATED_IMAGE_TOKENS)
  expect(next.tokens).toBeLessThan(2 * ESTIMATED_IMAGE_TOKENS + 1500)
  const denied = JSON.parse(provider.prepare({ ...request, messages: [...request.messages.slice(0, -2),
    { role: 'tool', tool_call_id: 'read', content: '本次观察额度已用完' }] }).serialized)
  expect(denied.input.at(-1)).toMatchObject({ type: 'video_read_call_output', call_id: 'read', output: '本次观察额度已用完' })
})
