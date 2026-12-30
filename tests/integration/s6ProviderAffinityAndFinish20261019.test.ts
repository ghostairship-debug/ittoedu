// @vitest-environment node
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { OpenAIChatProvider, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { ChatGPTResponsesProvider, OpenAIResponsesProvider, CHATGPT_RESPONSES_BASE_URL, serializeChatGPTResponsesRequest, serializeOpenAIResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { AnthropicMessagesProvider, serializeAnthropicMessagesRequest } from '../../src/main/workbench/providers/AnthropicMessagesProvider'
import type { ModelEvent, ModelProvider, ModelRequest } from '../../src/shared/workbench/modelProvider'
import { providerSessionAffinityHeaders } from '../../src/main/workbench/providers/providerSessionAffinity'
import { creationWorkspace } from '../fixtures/ordinaryCreation'

function request(protocol: ModelRequest['selection']['connection']['protocol']): ModelRequest {
  return { requestId: 'first-request', sessionAffinity: { key: 'host-chat-session' }, selection: { model: 'gpt-6-luna', outputLimit: 2048,
    connection: { id: 'connection', revision: 1, provider: 'openai', protocol,
      baseURL: protocol === 'chatgpt-responses' ? CHATGPT_RESPONSES_BASE_URL : protocol === 'anthropic-messages' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1',
      accountId: 'account', auth: { kind: protocol === 'chatgpt-responses' ? 'oauth' : 'api-key', credentialRef: 'credential' },
      billing: { kind: 'unknown' }, capabilities: { tools: 'supported', vision: 'unknown', stream: 'supported', reasoning: 'unknown' } } },
    messages: [{ role: 'system', content: 'Stable instructions' }, { role: 'user', content: 'current revision: 1' }] }
}
const frame = (value: object) => `data: ${JSON.stringify(value)}\n\n`
const transport = (events: object[], done = false) => vi.fn(async () => new Response(events.map(frame).join('') + (done ? 'data: [DONE]\n\n' : ''),
  { headers: { 'Content-Type': 'text/event-stream' } }))
async function complete(provider: ModelProvider, input: ModelRequest) {
  const events: ModelEvent[] = []
  for await (const event of provider.stream(input)) events.push(event)
  expect(events.at(-1)?.type).toBe('response.completed')
  return events.at(-1) as Extract<ModelEvent, { type: 'response.completed' }>
}

describe('host session affinity', () => {

  it('uses an OAuth-only opaque transport session without changing any prepared body bytes', async () => {
    const fetch = transport([{ type: 'response.completed', response: { id: 'response', status: 'completed', output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] } }])
    const provider = new ChatGPTResponsesProvider({ fetch, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
    const input = request('chatgpt-responses'), withoutAffinity = structuredClone(input)
    delete withoutAffinity.sessionAffinity
    expect(serializeChatGPTResponsesRequest(input)).toBe(serializeChatGPTResponsesRequest(withoutAffinity))
    const expectedHeader = providerSessionAffinityHeaders(input)['session-id']
    expect(expectedHeader).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    expect(expectedHeader).not.toContain(input.sessionAffinity!.key)
    const prepared = provider.prepare(input), expectedBody = prepared.serialized
    input.sessionAffinity!.key = 'mutated-after-prepare'
    input.selection.connection.revision++
    input.selection.connection.auth.credentialRef = 'mutated-after-prepare'
    for (const id of ['one', 'two']) for await (const _event of prepared.stream(id)) { /* collect transport only */ }
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [, init] of fetch.mock.calls as unknown as [unknown, RequestInit][]) {
      expect(init.body).toBe(expectedBody)
      const headers = new Headers(init.headers)
      expect(headers.get('session-id')).toBe(expectedHeader)
      expect(headers.get('chatgpt-account-id')).toBe('account')
      expect(headers.get('authorization')).toBe('Bearer fixture')
    }
    const body = JSON.parse(expectedBody)
    for (const key of ['sessionAffinity', 'session-id', 'prompt_cache_key', 'prompt_cache_retention', 'previous_response_id', 'conversation'])
      expect(body).not.toHaveProperty(key)
  })

  it('separates OAuth account, exact connection/revision, login generation, model and host conversation scope', () => {
    const input = request('chatgpt-responses'), first = providerSessionAffinityHeaders(input)
    const same = structuredClone(input)
    same.requestId = 'new-request'; same.messages[1]!.content = 'new-current-fact'
    same.selection.parameters = { reasoning: { effort: 'xhigh' } }
    expect(providerSessionAffinityHeaders(same)).toEqual(first)
    for (const change of [
      (next: ModelRequest) => { next.selection.connection.id = 'other-connection' },
      (next: ModelRequest) => { next.selection.connection.revision++ },
      (next: ModelRequest) => { next.selection.connection.accountId = 'other-account' },
      (next: ModelRequest) => { next.selection.connection.auth.credentialRef = 'new-login-generation' },
      (next: ModelRequest) => { next.selection.model = 'gpt-6.1-terra' },
      (next: ModelRequest) => { next.sessionAffinity!.key = 'conversation:child:main' },
      (next: ModelRequest) => { next.sessionAffinity!.key = 'conversation:host:context-summary' },
    ]) {
      const next = structuredClone(input); change(next)
      expect(providerSessionAffinityHeaders(next)).not.toEqual(first)
    }
    for (const change of [
      (next: ModelRequest) => { delete next.sessionAffinity },
      (next: ModelRequest) => { next.selection.connection.baseURL = 'https://relay.invalid/backend-api/codex' },
      (next: ModelRequest) => { next.selection.connection.auth.kind = 'api-key' },
      (next: ModelRequest) => { next.selection.apiProtocol = 'openai-responses' },
    ]) {
      const next = structuredClone(input); change(next)
      expect(providerSessionAffinityHeaders(next)).toEqual({})
    }
    expect(providerSessionAffinityHeaders(request('openai-responses'))).toEqual({})
    expect(providerSessionAffinityHeaders(request('openai-chat'))).toEqual({})
  })

  it('does not let a transport affinity hint bypass unavailable or mismatched OAuth credentials', async () => {
    for (const credentialResolver of [
      async () => { throw new Error('revoked-fixture') },
      async () => ({ accessToken: 'fixture', accountId: 'wrong-account' }),
    ]) {
      const fetch = transport([]), events: ModelEvent[] = []
      const provider = new ChatGPTResponsesProvider({ fetch, credentialResolver })
      for await (const event of provider.stream(request('chatgpt-responses'))) events.push(event)
      expect(fetch).not.toHaveBeenCalled()
      expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'not-sent', kind: 'auth' } })
    }
  })
  it.each(['openai-chat', 'openai-responses'] as const)('scopes %s affinity independently from request identity, current facts and response lineage', protocol => {
    const serialize = protocol === 'openai-chat' ? serializeModelRequest : serializeOpenAIResponsesRequest
    const input = request(protocol)
    const original = JSON.parse(serialize(input))
    expect(original.prompt_cache_key).toMatch(/^[a-f0-9]{64}$/)
    expect(original.prompt_cache_key).not.toContain(input.sessionAffinity!.key)
    input.requestId = 'next-request'
    input.selection.connection.revision++
    input.messages[1]!.content = 'current revision: 2'
    expect(JSON.parse(serialize(input)).prompt_cache_key).toBe(original.prompt_cache_key)
    for (const change of [
      (next: ModelRequest) => { next.selection.connection.accountId = 'other-account' },
      (next: ModelRequest) => { next.selection.connection.auth.credentialRef = 'other-credential' },
      (next: ModelRequest) => { next.selection.model = 'gpt-5.4' },
      (next: ModelRequest) => { next.sessionAffinity!.key = 'other-session' },
    ]) {
      const next = structuredClone(input); change(next)
      expect(JSON.parse(serialize(next)).prompt_cache_key).not.toBe(original.prompt_cache_key)
    }
    input.selection.parameters = { prompt_cache_key: 'explicit-user-option', temperature: 0.4 }
    expect(JSON.parse(serialize(input))).toMatchObject({ prompt_cache_key: 'explicit-user-option', temperature: 0.4 })
    expect(input.selection.parameters).toEqual({ prompt_cache_key: 'explicit-user-option', temperature: 0.4 })
  })

  it('keeps native response lineage separate from session affinity', () => {
    const input = request('openai-responses')
    const first = JSON.parse(serializeOpenAIResponsesRequest(input))
    const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'previous output' }] }]
    input.messages = [...input.messages, { role: 'assistant', content: 'previous output', nativeResponses: { protocol: 'openai-responses',
      responseId: 'provider-response', output } }]
    const next = JSON.parse(serializeOpenAIResponsesRequest(input))
    expect(next.prompt_cache_key).toBe(first.prompt_cache_key)
    expect(next).not.toHaveProperty('previous_response_id')
    expect(next.input.at(-1)).toEqual(output[0])
  })

  it('does not add public API cache fields to OAuth, unknown relays, unknown models or Anthropic', () => {
    const oauth = JSON.parse(serializeChatGPTResponsesRequest(request('chatgpt-responses')))
    const anthropic = request('anthropic-messages')
    anthropic.selection.model = 'claude-sonnet-4-5'
    anthropic.messages[0]!.content = [{ type: 'text', text: 'Stable instructions', cache_control: { type: 'ephemeral' } }]
    const messages = JSON.parse(serializeAnthropicMessagesRequest(anthropic))
    expect(messages.system).toEqual(anthropic.messages[0]!.content)
    for (const body of [oauth, messages]) {
      expect(body).not.toHaveProperty('prompt_cache_key'); expect(body).not.toHaveProperty('prompt_cache_retention')
      expect(body).not.toHaveProperty('prompt_cache_options'); expect(body).not.toHaveProperty('sessionAffinity')
    }
    for (const protocol of ['openai-chat', 'openai-responses'] as const) {
      const serialize = protocol === 'openai-chat' ? serializeModelRequest : serializeOpenAIResponsesRequest
      const relay = request(protocol); relay.selection.connection.baseURL = 'https://relay.invalid/v1'
      expect(JSON.parse(serialize(relay))).not.toHaveProperty('prompt_cache_key')
      const unknown = request(protocol); unknown.selection.model = 'unknown-model'
      expect(JSON.parse(serialize(unknown))).not.toHaveProperty('prompt_cache_key')
    }
  })

  it('sends the same prepared scoped key after the original host session changes', async () => {
    const fetch = transport([{ type: 'response.completed', response: { id: 'response', status: 'completed', output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }] } }])
    const provider = new OpenAIResponsesProvider({ fetch, credentialResolver: async () => 'fixture' })
    const input = request('openai-responses')
    const prepared = provider.prepare(input)
    const key = JSON.parse(prepared.serialized).prompt_cache_key
    input.sessionAffinity!.key = 'changed-after-prepare'
    const events: ModelEvent[] = []
    for await (const event of prepared.stream('second-request')) events.push(event)
    expect(events.at(-1)?.type).toBe('response.completed')
    expect(fetch).toHaveBeenCalledOnce()
    const init = (fetch.mock.calls as unknown as [unknown, RequestInit][])[0]![1]
    expect(init.body).toBe(prepared.serialized)
    expect(JSON.parse(String(init.body)).prompt_cache_key).toBe(key)
  })
})

describe('provider stop details', () => {
  it.each(['openai-chat', 'anthropic-messages', 'chatgpt-responses'] as const)('only continues %s on an actual disconnect without a terminal marker', async protocol => {
    const input = request(protocol)
    if (protocol === 'anthropic-messages') input.selection.model = 'claude-sonnet-4-5'
    const frames = protocol === 'openai-chat' ? [
      { id: 'one', model: input.selection.model, choices: [{ index: 0, delta: { content: '正文' } }] },
    ] : protocol === 'anthropic-messages' ? [
      { type: 'message_start', message: { id: 'one', role: 'assistant', model: input.selection.model, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '正文' } },
      { type: 'content_block_stop', index: 0 },
    ] : [
      { type: 'response.created', response: { id: 'one' } },
      { type: 'response.output_text.delta', output_index: 0, delta: '正文' },
    ]
    for (const ended of [true, false]) {
      const tail = protocol === 'anthropic-messages' ? frame({ type: 'message_stop' }) : 'data: [DONE]\n\n'
      const fetch = async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(Buffer.from(frames.map(frame).join('') + (ended ? tail : ''))) },
        pull(controller) { controller.error(Object.assign(new TypeError(), { code: 'ECONNRESET' })) },
      }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } })
      const provider = protocol === 'openai-chat' ? new OpenAIChatProvider({ fetch, credentialResolver: async () => 'fixture' })
        : protocol === 'anthropic-messages' ? new AnthropicMessagesProvider({ fetch, credentialResolver: async () => 'fixture' })
          : new ChatGPTResponsesProvider({ fetch, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
      const events: ModelEvent[] = []
      for await (const event of provider.stream(input)) events.push(event)
      const last = events.at(-1)
      expect(events).toContainEqual(expect.objectContaining({ type: 'text.delta', text: '正文' }))
      expect(last).toMatchObject({ type: 'response.failed', failure: { kind: ended ? 'protocol' : 'transport', outcome: 'unknown' } })
      expect(last?.type === 'response.failed' && !!last.outputEnded).toBe(ended)
      const work = await creationWorkspace((turn, req) => {
        if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'article.txt' } }
        if (turn === 2) return { events: events.map(event => ({ ...event, requestId: req.requestId })) }
        return '正文续稿'
      }, undefined, true)
      Object.assign(work.provider, { retrySafety: 'pure-generation' })
      const run = await work.send('写一篇文章。')
      const author = run.requests.filter(r => r.kind === 'file-author')
      expect(author).toHaveLength(ended ? 1 : 2)
      expect(author[0].authorDraft).toBe(ended ? undefined : '正文')
      if (ended) expect(run.tools.some(t => t.call.name === 'file.write')).toBe(false)
    }
  })

  it.each([
    ['openai-chat', 'finish_reason'],
    ['anthropic-messages', 'stop_reason'],
    ['chatgpt-responses', 'response.output_text.done'],
    ['chatgpt-responses', 'response.output_item.done'],
  ] as const)('marks output ended if %s disconnects after %s but before the final envelope', async (protocol, signal) => {
    const input = request(protocol)
    if (protocol === 'anthropic-messages') input.selection.model = 'claude-sonnet-4-5'
    const frames = protocol === 'openai-chat' ? [
      { id: 'one', model: input.selection.model, choices: [{ index: 0, delta: { content: '正文' }, finish_reason: null }] },
      { id: 'one', model: input.selection.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ] : protocol === 'anthropic-messages' ? [
      { type: 'message_start', message: { id: 'one', role: 'assistant', model: input.selection.model, content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '正文' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'refusal' } },
    ] : [
      { type: 'response.created', response: { id: 'one' } },
      { type: 'response.output_item.added', output_index: 0, item: { type: 'message', phase: 'final_answer' } },
      { type: 'response.output_text.delta', output_index: 0, delta: '正文' },
      signal === 'response.output_text.done' ? { type: signal, output_index: 0, text: '正文' }
        : { type: signal, output_index: 0, item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '正文' }] } },
    ]
    const fetch = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(frames.map(frame).join(''))) },
      pull(controller) { controller.error(Object.assign(new TypeError(), { code: 'ECONNRESET' })) },
    }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } })
    const provider = protocol === 'openai-chat' ? new OpenAIChatProvider({ fetch, credentialResolver: async () => 'fixture' })
      : protocol === 'anthropic-messages' ? new AnthropicMessagesProvider({ fetch, credentialResolver: async () => 'fixture' })
        : new ChatGPTResponsesProvider({ fetch, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
    const events: ModelEvent[] = []
    for await (const event of provider.stream(input)) events.push(event)
    expect(events).toContainEqual(expect.objectContaining({ type: 'text.delta', text: '正文' }))
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', outputEnded: true, failure: { kind: 'transport', outcome: 'unknown' } })
  })

  it.each([false, true])('continues only the body when output_item.done identifies commentary late (body=%s)', async body => {
    const prefix = '<!doctype html><meta charset=utf-8><h1>正文很长，足够保留四十八个字符。'
    const suffix = '交稿结束。</h1>'
    const fetch = transport([
      { type: 'response.created', response: { id: 'one' } },
      ...(body ? [{ type: 'response.output_item.added', output_index: 0, item: { type: 'message' } }] : []),
      { type: 'response.output_text.delta', output_index: 0, delta: '说明' },
      { type: 'response.output_text.done', output_index: 0, text: '说明' },
      { type: 'response.output_item.done', output_index: 0, item: { type: 'message', phase: 'commentary', role: 'assistant',
        content: [{ type: 'output_text', text: '说明' }] } },
      ...(body ? [{ type: 'response.output_text.delta', output_index: 1, delta: prefix }] : []),
    ])
    const events: ModelEvent[] = []
    const provider = new OpenAIResponsesProvider({ fetch, credentialResolver: async () => 'fixture' })
    for await (const event of provider.stream(request('openai-responses'))) events.push(event)
    const last = events.at(-1)
    expect(last).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', code: 'responses-stream-truncated' } })
    expect(last?.type === 'response.failed' && !!last.outputEnded).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ type: 'text.delta', text: '说明' }))
    const work = await creationWorkspace((turn, req) => {
      if (turn === 1) return { name: 'produce', input: { action: 'create', to: 'index.html' } }
      if (turn === 2) return { events: events.map(event => ({ ...event, requestId: req.requestId })) }
      return turn === 3 ? prefix.slice(-48) + suffix : '已交稿'
    }, undefined, true)
    Object.assign(work.provider, { retrySafety: 'pure-generation' })
    const run = await work.send('生成网页 index.html')
    const author = run.requests.filter(r => r.kind === 'file-author')
    expect(author).toHaveLength(body ? 2 : 1)
    expect(author[0].authorDraft).toBe(body ? prefix : undefined)
    if (body) expect(await readFile(join(work.workspaceRoot, 'index.html'), 'utf8')).toBe(prefix + suffix)
    else expect(await readdir(work.workspaceRoot)).toEqual([])
  })

  it.each([false, true])('preserves streamed refusal before output text in one message (length=%s)', async length => {
    const output = [{ type: 'message', role: 'assistant', content: [
      { type: 'refusal', refusal: '拒绝部分' }, { type: 'output_text', text: '正文' },
    ] }]
    const fetch = transport([
      { type: 'response.created', response: { id: 'one' } },
      { type: 'response.refusal.delta', output_index: 0, delta: '拒绝部分' },
      { type: 'response.output_text.delta', output_index: 0, delta: '正文' },
      length ? { type: 'response.incomplete', response: { id: 'one', output: [], incomplete_details: { reason: 'max_output_tokens' } } }
        : { type: 'response.completed', response: { id: 'one', output } },
    ])
    const provider = new OpenAIResponsesProvider({ fetch, credentialResolver: async () => 'fixture' })
    expect(await complete(provider, request('openai-responses'))).toMatchObject({
      finishReason: length ? 'length' : 'stop', assistant: { content: '拒绝部分正文' },
    })
  })

  it('retains the ambiguous Chat Completions length reason without inventing a context/output classification', async () => {
    const fetch = transport([{ id: 'completion', model: 'gpt-6-luna', choices: [{ index: 0, delta: { role: 'assistant', content: 'partial' }, finish_reason: 'length' }] }], true)
    const result = await complete(new OpenAIChatProvider({ fetch, credentialResolver: async () => 'fixture' }), request('openai-chat'))
    expect(result).toMatchObject({ finishReason: 'length', finishDetails: { reason: 'length' } })
    expect(result.finishDetails).not.toHaveProperty('limit')
  })

  it.each(['openai-responses', 'chatgpt-responses'] as const)('preserves %s max_output_tokens as output exhaustion', async protocol => {
    const fetch = transport([{ type: 'response.incomplete', response: { id: 'response', status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' } } }])
    const provider = protocol === 'openai-responses' ? new OpenAIResponsesProvider({ fetch, credentialResolver: async () => 'fixture' })
      : new ChatGPTResponsesProvider({ fetch, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
    expect(await complete(provider, request(protocol))).toMatchObject({ finishReason: 'length', finishDetails: { reason: 'max_output_tokens', limit: 'output' } })
  })

  it('ignores __proto__ in Anthropic usage deltas and retains the reported counters', async () => {
    const input = request('anthropic-messages')
    input.selection.model = 'claude-sonnet-4-5'
    const fetch = transport([
      { type: 'message_start', message: { id: 'one', role: 'assistant', content: [], usage: { input_tokens: 4 } } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' },
        usage: { ['__proto__']: { cache_read_input_tokens: 50 }, input_tokens: null, output_tokens: 3 } },
      { type: 'message_stop' },
    ])
    const result = await complete(new AnthropicMessagesProvider({ fetch, credentialResolver: async () => 'fixture' }), input)
    expect(result.usage).toEqual({ inputTokens: 4, outputTokens: 3, totalTokens: 7, raw: { input_tokens: 4, output_tokens: 3 } })
  })

  it.each(['', '{"key":', ' '])('falls back to native Anthropic input only for empty partial_json (%j)', async partial_json => {
    const input = request('anthropic-messages')
    input.selection.model = 'claude-sonnet-4-5'
    const fetch = transport([
      { type: 'message_start', message: { id: 'one', role: 'assistant', content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'call', name: 'lookup', input: { key: '原值' } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
    ])
    const result = await complete(new AnthropicMessagesProvider({ fetch, credentialResolver: async () => 'fixture' }), input)
    const expected = partial_json === '' ? '{"key":"原值"}' : partial_json
    expect(result.toolCalls[0].argumentsText).toBe(expected)
    expect(result.assistant.tool_calls?.[0].function.arguments).toBe(expected)
  })

  it.each([['max_tokens', 'output'], ['model_context_window_exceeded', 'context']] as const)('preserves Anthropic %s as %s exhaustion', async (reason, limit) => {
    const fetch = transport([
      { type: 'message_start', message: { id: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [] } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'partial' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: reason } }, { type: 'message_stop' },
    ])
    const input = request('anthropic-messages'); input.selection.model = 'claude-sonnet-4-5'
    expect(await complete(new AnthropicMessagesProvider({ fetch, credentialResolver: async () => 'fixture' }), input))
      .toMatchObject({ finishReason: 'length', finishDetails: { reason, limit } })
  })
})
