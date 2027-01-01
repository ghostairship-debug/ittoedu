// @vitest-environment node
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatGPTResponsesProvider, OpenAIResponsesProvider, CHATGPT_RESPONSES_BASE_URL, serializeChatGPTResponsesRequest, serializeOpenAIResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { ChatGPTOAuthClient, type ChatGPTOAuthSecurePersistence, type OAuthSecureEntry } from '../../src/main/workbench/providers/ChatGPTOAuthClient'
import { modelToolWireName, serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelEvent, ModelRequest, ModelJsonObject } from '../../src/shared/workbench/modelProvider'
import { connectedOrdinaryTools, ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { usesResponsesHistory } from '../../src/shared/workbench/modelRouting'
import { modelContextBudget } from '../../src/core/execution/modelContextBudget'

const servers: Server[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))) })
async function serve(handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void) {
  const server = createServer((req, res) => { void Promise.resolve(handler(req, res)).catch(() => res.destroy()) }); servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error()
  const origin = `http://127.0.0.1:${address.port}`
  // Exercise actual Node fetch/HTTP/SSE while production URLs remain fixed in the provider.
  const transport: typeof fetch = (input, init) => fetch(`${origin}${new URL(String(input)).pathname}`, init)
  return transport
}
async function body(req: IncomingMessage) { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks).toString('utf8') }
const frame = (value: object) => `data: ${JSON.stringify(value)}\n\n`
function request(): ModelRequest { return { requestId: 'test', selection: { model: 'fixture-model', connection: {
  id: 'connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: CHATGPT_RESPONSES_BASE_URL,
  accountId: 'account', auth: { kind: 'oauth', credentialRef: 'own-ref' }, billing: { kind: 'subscription' },
  capabilities: { stream: 'unknown', tools: 'unknown', reasoning: 'unknown', vision: 'unknown' },
}, parameters: { reasoning: { effort: 'medium' } } }, messages: [{ role: 'user', content: '中文😀' }],
  tools: [{ name: 'text.replace', description: 'replace', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } }
async function collect(provider: ChatGPTResponsesProvider, input: ModelRequest, signal?: AbortSignal) { const events: ModelEvent[] = []; for await (const event of provider.stream(input, { signal })) events.push(event); return events }

function expectOrdinaryCatalog(tools: { name?: string; function?: { name: string } }[],
  protocol: ModelRequest['selection']['connection']['protocol']) {
  // This fixture supplies the whole connected catalog. The desktop chooses tools per node.
  expect(tools.length).toBeLessThanOrEqual(12)
  expect(tools.map(tool => tool.function?.name ?? tool.name)).toEqual(ordinaryTools.map(tool => modelToolWireName(tool.name)))
  expect(tools).toEqual(connectedOrdinaryTools({ web: true, images: true }).map(tool => {
    const name = modelToolWireName(tool.name), description = tool.description, parameters = tool.inputSchema
    if (protocol === 'anthropic-messages') return { name, description, input_schema: parameters }
    if (protocol === 'openai-chat') return { type: 'function', function: { name, description, parameters } }
    return { type: 'function', name, description, parameters, strict: false }
  }))
}

it.each(['openai-chat', 'anthropic-messages'] as const)('keeps the wrapped ordinary catalog static for %s', protocol => {
  const input = request()
  input.selection.connection = { ...input.selection.connection, protocol, baseURL: 'https://provider.invalid/v1',
    auth: { kind: 'api-key', credentialRef: 'fixture' } }
  input.selection.outputLimit = 1024
  input.selection.parameters = {}
  input.tools = connectedOrdinaryTools({ web: true, images: true })
  const first = JSON.parse(serializeModelPayload(input))
  expectOrdinaryCatalog(first.tools, protocol)
  input.messages = [...input.messages, { role: 'assistant', content: '已读取' }, { role: 'user', content: '继续' }]
  const next = JSON.parse(serializeModelPayload(input))
  expect(next.tools).toEqual(first.tools)
  expect(next.messages).toHaveLength(3)
})

it.each([
  ['chatgpt-responses', 'gpt-6.3-astra'], ['openai-responses', 'gpt-6.3-astra'],
  ['chatgpt-responses', 'gpt-6-luna'], ['openai-responses', 'gpt-6-luna'],
] as const)('preserves native history and the static ordinary catalog through %s on %s', async (protocol, model) => {
  const input = request()
  input.selection.model = model
  const luna = model === 'gpt-6-luna'
  if (protocol === 'openai-responses') {
    input.selection.parameters = { tool_choice: 'auto' }
    input.selection.connection.protocol = luna ? 'openai-responses' : 'openai-chat'
    input.selection.connection.baseURL = 'https://api.openai.com/v1'
    input.selection.connection.auth = { kind: 'api-key', credentialRef: 'own-ref' }
  }
  if (luna) input.selection.parameters = { ...input.selection.parameters, service_tier: 'priority' }
  expect(usesResponsesHistory(input.selection)).toBe(true)
  const native: ModelJsonObject[] = [{ type: 'reasoning', encrypted_content: 'opaque' },
    { type: 'function_call', name: modelToolWireName('file.read'), call_id: 'read', arguments: '{}' }]
  input.messages = [{ role: 'system', content: '固定指引' }, ...input.messages]
  input.tools = connectedOrdinaryTools({ web: true, images: true })
  const transport: typeof fetch = async (_, init) => {
    expect(String(init?.body)).toBe(sent.serialized)
    return new Response(frame({ type: 'response.completed', response: { id: 'done', status: 'completed', output: [
      { type: 'function_call', name: modelToolWireName('file.save'), call_id: 'save', arguments: '{}' }] } }),
    { headers: { 'Content-Type': 'text/event-stream' } })
  }
  const provider = protocol === 'chatgpt-responses'
    ? new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }) })
    : new OpenAIResponsesProvider({ fetch: transport, credentialResolver: async () => 'fixture' })
  const prepare = () => provider.prepare(input, { measurePayload: body => JSON.stringify(body).length })
  const first = JSON.parse(prepare().serialized)
  expectOrdinaryCatalog(first.tools, protocol)
  if (luna) {
    expect(first).toMatchObject({ model, instructions: '固定指引', service_tier: 'priority' })
    expect(first.input[0].role).toBe('user')
  } else {
    expect(first).not.toHaveProperty('instructions')
    expect(first.input[0]).toEqual({ role: 'developer', content: [{ type: 'input_text', text: '固定指引' }] })
  }
  input.messages = [...input.messages, { role: 'assistant', content: '', nativeResponses: { protocol, responseId: 'read-id', output: native } },
    { role: 'tool', tool_call_id: 'read', content: '当前稿' }]
  const sent = prepare()
  expect(sent.tokens).toBe(sent.serialized.length)
  const after = JSON.parse(sent.serialized)
  expect(after.instructions).toBe(first.instructions)
  expect(after.tools).toEqual(first.tools)
  expect(after.input).toEqual([...first.input, ...native, { type: 'function_call_output', call_id: 'read', output: '当前稿' }])
  const events = []
  for await (const event of sent.stream(input.requestId)) events.push(event)
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', toolCalls: [{ name: 'file.save' }] })
  input.messages = [...input.messages, { role: 'user', content: '继续' }]
  const next = JSON.parse(prepare().serialized)
  expect(next.tools).toEqual(first.tools)
  expect(next.input).toEqual([...after.input, { role: 'user', content: [{ type: 'input_text', text: '继续' }] }])
  expect(next.input).not.toContainEqual(expect.objectContaining({ type: 'additional_tools' }))
  const forced = JSON.parse(provider.prepare({ ...input,
    selection: { ...input.selection, parameters: { tool_choice: { type: 'function', name: modelToolWireName('file.save') } } } }).serialized)
  expect(forced.tools).toEqual(first.tools)
  expect(forced.input).toEqual(next.input)
})

it('does not send native prefix extensions to a proxy or infer support for a future model variant', () => {
  const input = request()
  input.selection.model = 'gpt-6.3-astra'
  input.selection.connection.protocol = 'openai-responses'
  input.selection.connection.auth = { kind: 'api-key', credentialRef: 'fixture' }
  for (const [baseURL, model] of [['https://proxy.invalid/v1', 'gpt-6.3-astra'], ['https://api.openai.com/v1', 'gpt-6.3-astra-custom']]) {
    input.selection.connection.baseURL = baseURL
    input.selection.model = model
    expect(usesResponsesHistory(input.selection)).toBe(false)
    const body = JSON.parse(serializeOpenAIResponsesRequest(input))
    expect(body.instructions).toBeTruthy()
    expect(body.tools).toHaveLength(1)
    expect(body.input).toHaveLength(1)
  }
})

it.each((['chatgpt-responses', 'openai-responses'] as const).flatMap(protocol =>
  [0, 7, undefined].map(cacheWriteTokens => ({ protocol, cacheWriteTokens }))))(
  'preserves reported cache_write_tokens=$cacheWriteTokens for $protocol without inferring missing usage', async ({ protocol, cacheWriteTokens }) => {
    const input = request()
    input.selection.connection.protocol = protocol
    if (protocol === 'openai-responses') {
      input.selection.connection.baseURL = 'https://api.openai.com/v1'
      input.selection.connection.auth = { kind: 'api-key', credentialRef: 'own-api-ref' }
    }
    const rawUsage = { input_tokens: 20, output_tokens: 5, total_tokens: 25,
      input_tokens_details: { cached_tokens: 3, ...(cacheWriteTokens === undefined ? {} : { cache_write_tokens: cacheWriteTokens }) } }
    const transport = await serve(async (req, res) => {
      await body(req)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(frame({ type: 'response.completed', response: { id: 'usage-response', model: 'fixture-model', status: 'completed',
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }], usage: rawUsage } }))
    })
    const provider = protocol === 'chatgpt-responses'
      ? new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
      : new OpenAIResponsesProvider({ fetch: transport, credentialResolver: async () => 'own-api-token' })
    const events = await collect(provider, input)
    const reported = events.find(event => event.type === 'usage.reported')
    const completed = events.at(-1)
    expect(reported?.type).toBe('usage.reported')
    expect(completed?.type).toBe('response.completed')
    if (reported?.type !== 'usage.reported' || completed?.type !== 'response.completed') throw new Error(JSON.stringify(events))
    for (const usage of [reported.usage, completed.usage]) {
      expect(usage).toMatchObject({ inputTokens: 20, outputTokens: 5, totalTokens: 25, cachedInputTokens: 3, raw: rawUsage })
      if (cacheWriteTokens === undefined) expect(usage).not.toHaveProperty('cacheWriteInputTokens')
      else expect(usage?.cacheWriteInputTokens).toBe(cacheWriteTokens)
    }
  })

it('maps the selected OAuth reasoning strength only through the Responses reasoning object', () => {
  const input = request()
  input.selection.parameters = { reasoning_effort: 'low', max_output_tokens: 512 }
  expect(JSON.parse(serializeChatGPTResponsesRequest(input))).toMatchObject({ reasoning: { effort: 'low' }, max_output_tokens: 512 })
  input.selection.parameters = { reasoning_effort: 'max' }
  expect(JSON.parse(serializeChatGPTResponsesRequest(input))).toMatchObject({ reasoning: { effort: 'max' } })
  input.selection.parameters = { reasoning_effort: 'high', reasoning: { effort: 'low' } }
  expect(() => serializeChatGPTResponsesRequest(input)).toThrow('invalid-reasoning-effort')
  input.selection.parameters = { reasoning_effort: 'imaginary' }
  expect(() => serializeChatGPTResponsesRequest(input)).toThrow('invalid-reasoning-effort')
})

it.each([
  ['chatgpt-responses', undefined, 1200, 'max_tokens'],
  ['chatgpt-responses', 4096, 4096, 'max_tokens'],
  ['openai-responses', undefined, 1200, 'max_tokens'],
  ['openai-responses', 4096, 4096, 'max_tokens'],
  ['chatgpt-responses', undefined, 1200, 'max_completion_tokens'],
  ['openai-responses', 4096, 4096, 'max_completion_tokens'],
  ['chatgpt-responses', undefined, undefined, null],
  ['openai-responses', undefined, undefined, null],
] as const)('canonicalizes legacy output caps for %s without changing the frozen selection (canonical=%s, expected=%s, key=%s)', async (protocol, canonical, expectedCap, legacyKey) => {
  const input = request()
  input.selection.model = 'gpt-6.1-sol'
  input.selection.connection.protocol = protocol
  if (protocol === 'openai-responses') {
    input.selection.connection.baseURL = 'https://api.openai.com/v1'
    input.selection.connection.auth = { kind: 'api-key', credentialRef: 'own-api-ref' }
  }
  input.selection.parameters = { ...(legacyKey ? { [legacyKey]: 1200 } : {}), reasoning: { effort: 'xhigh' }, metadata: { source: 'local-cap-regression' },
    ...(canonical !== undefined ? { max_output_tokens: canonical } : {}) }
  const original = structuredClone(input), sent: string[] = []
  const serialize = protocol === 'chatgpt-responses' ? serializeChatGPTResponsesRequest : serializeOpenAIResponsesRequest
  const serialized = serialize(input), wire = JSON.parse(serialized)
  expect(wire).not.toHaveProperty('max_tokens')
  expect(wire).not.toHaveProperty('max_completion_tokens')
  expect(wire.max_output_tokens).toBe(expectedCap)
  if (expectedCap !== undefined) expect(modelContextBudget(input.selection).outputReserve).toBe(wire.max_output_tokens)
  expect(wire).toMatchObject({ model: 'gpt-6.1-sol',
    reasoning: { effort: 'xhigh' }, metadata: { source: 'local-cap-regression' } })
  expect(input).toEqual(original)
  const transport = await serve(async (req, res) => {
    sent.push(await body(req))
    expect(req.url).toBe(protocol === 'chatgpt-responses' ? '/backend-api/codex/responses' : '/v1/responses')
    expect(JSON.parse(sent.at(-1)!)).not.toHaveProperty('max_tokens')
    expect(JSON.parse(sent.at(-1)!).max_output_tokens).toBe(expectedCap)
    expect(JSON.parse(sent.at(-1)!)).toMatchObject({ reasoning: { effort: 'xhigh' } })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(frame({ type: 'response.completed', response: { id: 'cap-response', model: 'gpt-6.1-sol', status: 'completed', output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] },
    ] } }))
  })
  const provider = protocol === 'chatgpt-responses'
    ? new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
    : new OpenAIResponsesProvider({ fetch: transport, credentialResolver: async () => 'own-api-token' })
  const events: ModelEvent[] = []
  for await (const event of provider.stream(input)) events.push(event)
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', actualModel: 'gpt-6.1-sol', assistant: { content: 'OK' } })
  expect(sent).toEqual([serialized])
  expect(input).toEqual(original)
})

it('classifies a successful HTTP response without SSE using only safe, fixed error codes', async () => {
  let status = 200, mediaType = 'application/json', payload = '{"private":"do not expose"}'
  const transport = await serve(async (req, res) => {
    await body(req)
    res.writeHead(status, { 'Content-Type': mediaType })
    res.end(payload)
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  for (const [type, code] of [
    ['application/json', 'chatgpt-unexpected-json'], ['text/html', 'chatgpt-unexpected-html'],
    ['text/plain', 'chatgpt-unexpected-media-type'],
  ] as const) {
    mediaType = type
    const events = await collect(provider, request())
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', outcome: 'unknown', code } })
    expect(JSON.stringify(events)).not.toContain('private')
  }
  mediaType = 'text/plain'
  payload = frame({ type: 'response.created', response: { id: 'mislabeled' } })
    + frame({ type: 'response.output_item.done', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '有效事件' }] } })
    + frame({ type: 'response.completed', response: { id: 'mislabeled' } })
  const framed = await collect(provider, request())
  expect(framed.at(-1)).toMatchObject({ type: 'response.completed', assistant: { content: '有效事件' } })
  status = 204
  const noBody = await collect(provider, request())
  expect(noBody.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', outcome: 'unknown', code: 'chatgpt-response-body-missing' } })
})

it('direct Responses HTTP preserves every native continuation item, wire tools, account and final serialized budget', async () => {
  const bodies: string[] = [], nativeOutput: ModelJsonObject[] = []
  const transport = await serve(async (req, res) => {
    expect(req.url).toBe('/backend-api/codex/responses')
    expect(req.headers.authorization).toBe('Bearer own-token'); expect(req.headers['chatgpt-account-id']).toBe('account')
    bodies.push(await body(req)); const wire = JSON.parse(bodies.at(-1)!)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (bodies.length === 1) {
      const name = wire.tools[0].name
      expect(name).toBe(modelToolWireName('text.replace')); expect(wire.tools[0].parameters).toEqual(request().tools![0]!.inputSchema)
      expect(wire.tools[0].strict).toBe(false); expect(wire.instructions).toBe('保留系统指令😀')
      nativeOutput.push({ id: 'reason', type: 'reasoning', encrypted_content: 'opaque-ciphertext', signature: { opaque: '签名' }, summary: [{ type: 'summary_text', text: '思考摘要' }] },
        { id: 'call-item', type: 'function_call', call_id: 'native-call', name, arguments: '{"text":"你好😀"}', status: 'completed', opaque_extension: { keep: true } },
        { id: 'message', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: '开始😀', annotations: [] }] })
      const packets = frame({ type: 'response.created', response: { id: 'response-one' } })
        + frame({ type: 'response.reasoning_summary_text.delta', delta: '思考摘要' })
        + frame({ type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'call-item', call_id: 'native-call', name } })
        + frame({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"text":"你好😀"}' })
        + frame({ type: 'response.output_text.delta', delta: '开始😀' })
        + frame({ type: 'response.completed', response: { id: 'response-one', status: 'completed', output: nativeOutput,
          usage: { input_tokens: 20, output_tokens: 10, output_tokens_details: { reasoning_tokens: 3 } } } })
      for (const byte of Buffer.from(packets)) res.write(Buffer.from([byte]))
      res.end()
    } else res.end(frame({ type: 'response.completed', response: { id: 'response-two', model: 'actual-model', status: 'completed', output: [
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] },
    ] } }))
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const input = request(); input.messages = [{ role: 'system', content: '保留系统指令😀' }, ...input.messages]
  input.selection.parameters = { reasoning_effort: 'high', metadata: { source: 'local-test' } }
  const first = await collect(provider, input), completed = first.at(-1)
  expect(completed?.type).toBe('response.completed'); if (completed?.type !== 'response.completed') throw new Error()
  expect(completed).not.toHaveProperty('actualModel')
  expect(completed.toolCalls).toEqual([{ id: 'native-call', name: 'text.replace', argumentsText: '{"text":"你好😀"}' }])
  expect(completed.assistant.nativeResponses?.output).toEqual(nativeOutput)
  expect(completed.usage).toMatchObject({ inputTokens: 20, outputTokens: 10, reasoningTokens: 3 })
  expect(first.find(event => event.type === 'reasoning.delta')).toMatchObject({ text: '思考摘要' })
  expect(bodies[0]).toBe(serializeChatGPTResponsesRequest(input))
  expect(JSON.parse(bodies[0]!)).toMatchObject({ reasoning: { effort: 'high' }, metadata: { source: 'local-test' } })
  expect(JSON.parse(bodies[0]!)).not.toHaveProperty('reasoning_effort')
  input.messages = [...input.messages, completed.assistant, { role: 'tool', tool_call_id: 'native-call', content: '{"committed":true}' }]
  const second = await collect(provider, input)
  expect(second.at(-1)).toMatchObject({ type: 'response.completed', actualModel: 'actual-model', finishReason: 'stop' })
  expect(JSON.parse(bodies[1]!).input.slice(1, 4)).toEqual(nativeOutput)
  expect(JSON.parse(bodies[1]!).input.at(-1)).toEqual({ type: 'function_call_output', call_id: 'native-call', output: '{"committed":true}' })
  expect(bodies[1]).not.toContain('nativeResponses'); expect(bodies[1]).not.toContain('own-token')
  expect(JSON.parse(bodies[1]!)).toMatchObject({ reasoning: { effort: 'high' } })
  expect(() => serializeModelRequest({ ...input, selection: { ...input.selection, connection: { ...input.selection.connection, protocol: 'openai-chat', auth: { kind: 'api-key', credentialRef: 'ref' } } } })).toThrow()
})

it('accepts Codex Responses without model while preserving provider-only actual model and rejecting conflicting stream models', async () => {
  const secret = 'own-token private prompt /internal/path'
  let packet = '', serverModel: string | undefined
  const transport = await serve(async (req, res) => {
    await body(req)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', ...(serverModel ? { 'OpenAI-Model': serverModel } : {}) })
    res.end(packet)
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const completed = (model?: string) => frame({ type: 'response.completed', response: { id: 'one', ...(model ? { model } : {}), status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] }] } })

  packet = frame({ type: 'response.created', response: { id: 'one' } }) + completed()
  let events = await collect(provider, request())
  expect(events.find(event => event.type === 'response.started')).toMatchObject({ type: 'response.started', responseId: 'one' })
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', responseId: 'one', assistant: { content: '完成' } })
  expect(events.find(event => event.type === 'response.started')).not.toHaveProperty('actualModel')
  expect(events.at(-1)).not.toHaveProperty('actualModel')
  expect(JSON.stringify(events)).not.toContain('fixture-model')

  packet = frame({ type: 'response.created', response: { id: 'one' } }) + completed('late-provider-model')
  events = await collect(provider, request())
  expect(events.find(event => event.type === 'response.started')).not.toHaveProperty('actualModel')
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', actualModel: 'late-provider-model' })

  serverModel = 'routed-server-model'
  packet = frame({ type: 'response.created', response: { id: 'one', model: 'body-model' } }) + completed('body-model')
  events = await collect(provider, request())
  expect(events.find(event => event.type === 'response.started')).toMatchObject({ actualModel: 'routed-server-model' })
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', actualModel: 'routed-server-model' })

  serverModel = undefined
  packet = frame({ type: 'response.created', response: { id: 'one', model: 'first-model' } })
    + frame({ type: 'response.completed', response: { id: 'one', model: 'conflicting-model', status: 'completed', error: { message: secret }, output: [] } })
  events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', outcome: 'unknown', code: 'chatgpt-protocol-mismatch' } })
  expect(events.some(event => event.type === 'response.completed')).toBe(false)
  expect(JSON.stringify(events)).not.toContain(secret)
})

it('reconstructs official sparse Codex output_item.done responses and replays exact native items on the next turn', async () => {
  const bodies: ModelJsonObject[] = [], nativeOutput: ModelJsonObject[] = []
  const transport = await serve(async (req, res) => {
    const wire = JSON.parse(await body(req)) as ModelJsonObject
    bodies.push(wire)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (bodies.length === 1) {
      const name = (wire.tools as ModelJsonObject[])[0]!.name as string
      nativeOutput.push({ id: 'reason', type: 'reasoning', encrypted_content: 'opaque-ciphertext', signature: { opaque: '签名' } },
        { id: 'call-item', type: 'function_call', call_id: 'native-call', name, arguments: '{"text":"你好😀"}' },
        { id: 'message', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '开始😀' }] })
      res.end(frame({ type: 'response.created', response: { id: 'sparse-one' } })
        + nativeOutput.map(item => frame({ type: 'response.output_item.done', item })).join('')
        + frame({ type: 'response.completed', response: { id: 'sparse-one', output: [], usage: { input_tokens: 8, output_tokens: 5 } } }))
    } else {
      res.end(frame({ type: 'response.created', response: { id: 'sparse-two' } })
        + frame({ type: 'response.output_item.done', item: { id: 'reply', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] } })
        + frame({ type: 'response.completed', response: { id: 'sparse-two' } }))
    }
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const input = request()
  const first = await collect(provider, input), completed = first.at(-1)
  expect(completed).toMatchObject({ type: 'response.completed', responseId: 'sparse-one', finishReason: 'tool_calls',
    toolCalls: [{ id: 'native-call', name: 'text.replace', argumentsText: '{"text":"你好😀"}' }] })
  if (completed?.type !== 'response.completed') throw new Error()
  expect(completed.assistant.nativeResponses?.output).toEqual(nativeOutput)
  expect(completed.nativeResponse.output).toEqual(nativeOutput)
  expect(completed.assistant.content).toBe('开始😀')
  input.messages = [...input.messages, completed.assistant, { role: 'tool', tool_call_id: 'native-call', content: '{"committed":true}' }]
  const second = await collect(provider, input)
  expect(second.at(-1)).toMatchObject({ type: 'response.completed', assistant: { content: '完成' }, finishReason: 'stop' })
  expect((bodies[1]!.input as ModelJsonObject[]).slice(1, 4)).toEqual(nativeOutput)
  expect((bodies[1]!.input as ModelJsonObject[]).at(-1)).toEqual({ type: 'function_call_output', call_id: 'native-call', output: '{"committed":true}' })
})

it('uses final argument events without duplicate previews and rejects sparse output conflicts, missing items and truncation', async () => {
  const secret = 'own-token prompt /private/path stack'
  let packet = ''
  const transport = await serve(async (req, res) => {
    const wire = JSON.parse(await body(req))
    packet = packet.replaceAll('__TOOL_NAME__', wire.tools[0].name)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(packet)
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const created = frame({ type: 'response.created', response: { id: 'one' } })
  const added = frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'call', name: '__TOOL_NAME__' } })
  const argsDone = frame({ type: 'response.function_call_arguments.done', output_index: 0, arguments: '{"text":"完成"}' })
  const callDone = frame({ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', call_id: 'call', name: '__TOOL_NAME__', arguments: '{"text":"完成"}' } })
  const complete = frame({ type: 'response.completed', response: { id: 'one' } })
  packet = created + added + argsDone + callDone + complete
  let events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', toolCalls: [{ id: 'call', name: 'text.replace', argumentsText: '{"text":"完成"}' }] })
  expect(events.filter(event => event.type === 'tool.delta' && event.argumentsDelta)).toHaveLength(1)

  const message = { id: 'message', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '正确' }] }
  packet = created + frame({ type: 'response.output_item.done', output_index: 0, item: message })
    + frame({ type: 'response.completed', response: { id: 'one', status: 'completed', output: [message] } })
  events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.completed', assistant: { content: '正确' } })
  const failures = [
    created + frame({ type: 'response.output_item.done', output_index: 0, item: message })
      + frame({ type: 'response.completed', response: { id: 'one', output: [{ ...message, content: [{ type: 'output_text', text: '冲突' }] }] } }),
    created + frame({ type: 'response.output_item.done', output_index: 0, item: message })
      + frame({ type: 'response.output_item.done', output_index: 0, item: message }) + complete,
    created + frame({ type: 'response.output_item.done', output_index: 1, item: message }) + complete,
    created + frame({ type: 'response.output_item.done', output_index: 0, item: message })
      + frame({ type: 'response.completed', response: { id: 'one', output: [message, { ...message, id: 'missing-done' }] } }),
    created + added + frame({ type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"text":' })
      + argsDone + callDone + complete,
    created + added + argsDone + argsDone + callDone + complete,
    created + frame({ type: 'response.output_item.done', item: message })
      + frame({ type: 'response.completed', response: { id: 'one', status: 'failed', error: { message: secret } } }),
  ]
  for (const invalid of failures) {
    packet = invalid
    events = await collect(provider, request())
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', code: 'chatgpt-protocol-mismatch' } })
    expect(JSON.stringify(events)).not.toContain(secret)
  }
  packet = created + frame({ type: 'response.output_item.done', item: message })
  events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'protocol', code: 'chatgpt-stream-truncated' } })
})

it('reports abort and truncated Responses as unknown once sent; HTTP rejection and preflight never retry or switch billing', async () => {
  let mode = 'truncated', requests = 0
  const transport = await serve(async (req, res) => {
    await body(req); requests++
    if (mode === '429') { res.writeHead(429, { 'Retry-After': '3' }); res.end('own-token private raw failure'); return }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(frame({ type: 'response.created', response: { id: 'one', model: 'actual' } }))
    if (mode === 'truncated') res.end(frame({ type: 'response.output_text.delta', delta: '部分' }))
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  expect((await collect(provider, request())).at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'unknown', kind: 'protocol', code: 'chatgpt-stream-truncated' } })
  mode = 'abort'; const controller = new AbortController(), events: ModelEvent[] = []
  for await (const event of provider.stream(request(), { signal: controller.signal })) { events.push(event); if (event.type === 'response.started') controller.abort() }
  expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'unknown', kind: 'aborted' } })
  mode = '429'; const rejected = await collect(provider, request())
  expect(rejected.at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'rejected', retryAfterMs: 3000 } })
  expect(JSON.stringify(rejected)).not.toContain('own-token'); expect(requests).toBe(3)
  const wrong = request(); wrong.selection.connection.baseURL = 'https://example.invalid'
  expect((await collect(provider, wrong)).at(-1)).toMatchObject({ failure: { outcome: 'not-sent', kind: 'configuration' } })
  const accountMismatch = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'different' }) })
  expect((await collect(accountMismatch, request())).at(-1)).toMatchObject({ failure: { outcome: 'not-sent', kind: 'auth' } })
  expect(requests).toBe(3)
})

it('distinguishes active-stop aborts from real transport failures with a dedicated code and message', async () => {
  let mode: 'abort' | 'refuse' = 'abort', sawRequest = false
  const transport = await serve(async (req, res) => {
    sawRequest = true
    if (mode === 'refuse') { res.destroy(new Error('simulated network failure')); return }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(frame({ type: 'response.created', response: { id: 'one', model: 'actual' } }))
    // Keep the connection open; the test aborts the request below.
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })

  const controller = new AbortController(), events: ModelEvent[] = []
  for await (const event of provider.stream(request(), { signal: controller.signal })) {
    events.push(event)
    if (event.type === 'response.started') controller.abort()
  }
  const stopped = events.at(-1)
  expect(stopped).toMatchObject({ type: 'response.failed', failure: { outcome: 'unknown', kind: 'aborted', code: 'chatgpt-aborted' } })
  if (stopped?.type !== 'response.failed') throw new Error()
  expect(stopped.failure.message).toContain('任务已停止')
  expect(stopped.failure.message).toContain('模型请求被撤销')

  mode = 'refuse'; sawRequest = false
  const failed = await collect(provider, request())
  expect(sawRequest).toBe(true)
  const terminal = failed.at(-1)
  expect(terminal).toMatchObject({ type: 'response.failed', failure: { kind: 'transport', code: 'chatgpt-transport' } })
  if (terminal?.type !== 'response.failed') throw new Error()
  expect(terminal.failure.message).not.toContain('任务已停止')
})

it.each(['refresh-failed', 'same-token', 'other-account', 'second-401', 'cancelled'])(
  'stops Codex HTTP 401 recovery after %s', async mode => {
    const controller = new AbortController()
    let sends = 0, refreshes = 0
    const provider = new ChatGPTResponsesProvider({ fetch: async () => { sends++; return new Response(null, { status: 401 }) },
      credentialResolver: async (_connection, options) => {
        if (!options?.rejectedAccessToken) return { accessToken: 'fixture-before', accountId: 'account' }
        refreshes++
        if (mode === 'refresh-failed') throw new Error('fixture-refresh-private')
        if (mode === 'cancelled') controller.abort()
        return { accessToken: mode === 'same-token' ? 'fixture-before' : 'fixture-after',
          accountId: mode === 'other-account' ? 'another' : 'account' }
      } })
    const events = await collect(provider, request(), controller.signal)
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: mode === 'cancelled'
      ? { kind: 'aborted' } : { kind: 'auth', outcome: 'rejected', httpStatus: 401 } })
    expect(JSON.stringify(events)).not.toMatch(/fixture-/)
    expect(refreshes).toBe(1)
    expect(sends).toBe(mode === 'second-401' ? 2 : 1)
  })

it('classifies ChatGPT structured 429 insufficient_quota without leaking its response', async () => {
  const transport = await serve(async (req, res) => {
    await body(req)
    res.writeHead(429, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'insufficient_quota', message: 'private own-token' } }))
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'quota', outcome: 'rejected', code: 'http-429' } })
  expect(JSON.stringify(events)).not.toContain('own-token')
})

it('retains bounded transport stage, cause code and last event without exception or stream secrets', async () => {
  const secret = 'private-token https://private.example/path prompt stack'
  let calls = 0
  const beforeHeaders = new ChatGPTResponsesProvider({ fetch: async () => {
    calls++; throw new TypeError(secret, { cause: Object.assign(new Error(secret), { code: 'ECONNRESET' }) })
  }, credentialResolver: async () => ({ accessToken: secret, accountId: 'account' }) })
  const before = await collect(beforeHeaders, request())
  expect(before.at(-1)).toMatchObject({ type: 'response.failed', failure: { code: 'chatgpt-transport', kind: 'transport', outcome: 'unknown',
    transport: { phase: 'fetch-before-headers', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpResponseReceived: false } } })
  for (const eventType of ['response.output_text.delta', secret]) {
    let read = 0
    const provider = new ChatGPTResponsesProvider({ fetch: async () => {
      calls++
      return new Response(new ReadableStream({ pull(controller) {
        if (read++ === 0) controller.enqueue(new TextEncoder().encode(frame({ type: 'response.created', response: { id: 'one' } })))
        else if (read === 2) controller.enqueue(new TextEncoder().encode(frame({ type: eventType, delta: 'visible' })))
        else controller.error(new TypeError(secret, { cause: Object.assign(new Error(secret),
          { code: eventType === secret ? secret : 'UND_ERR_SOCKET', socket: { remoteAddress: '::ffff:127.0.0.1' } }) }))
      } }), { headers: { 'content-type': 'text/event-stream' } })
    }, credentialResolver: async () => ({ accessToken: secret, accountId: 'account' }) })
    const events = await collect(provider, request()), terminal = events.at(-1)
    expect(terminal).toMatchObject({ type: 'response.failed', failure: { code: 'chatgpt-transport', outcome: 'unknown',
      transport: { phase: 'body-read', httpResponseReceived: true, httpStatus: 200,
        peer: 'loopback', bodyIdleMs: expect.any(Number),
        lastEventType: eventType === secret ? 'other' : eventType } } })
    expect(JSON.stringify(events)).not.toContain('127.0.0.1')
    expect(JSON.stringify(events)).not.toContain(secret)
    if (terminal?.type !== 'response.failed') throw new Error('missing failure')
    expect(terminal.failure.transport?.errorCode).toBe(eventType === secret ? undefined : 'UND_ERR_SOCKET')
  }
  expect(JSON.stringify(before)).not.toContain(secret)
  expect(calls).toBe(3)
})

it.each(['h2-reset', 'invalid-utf8', 'incomplete-utf8'])('distinguishes SSE body failures after text output: %s', async failure => {
  const secret = 'private response bytes'
  const provider = new ChatGPTResponsesProvider({
    fetch: async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame({ type: 'response.created', response: { id: 'one' } })
          + frame({ type: 'response.output_text.delta', delta: 'visible' })))
      },
      pull(controller) {
        if (failure === 'h2-reset') {
          controller.error(new TypeError(secret, { cause: Object.assign(new Error(secret), { code: 'ERR_HTTP2_STREAM_ERROR' }) }))
          return
        }
        controller.enqueue(new Uint8Array([failure === 'invalid-utf8' ? 0xff : 0xe2]))
        controller.close()
      },
    }), { headers: { 'content-type': 'text/event-stream' } }),
    credentialResolver: async () => ({ accessToken: secret, accountId: 'account' }),
  })
  const events = await collect(provider, request())
  expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'transport', outcome: 'unknown',
    transport: { phase: 'body-read', httpStatus: 200, lastEventType: 'response.output_text.delta',
      errorCode: failure === 'h2-reset' ? 'ERR_HTTP2_STREAM_ERROR' : 'ERR_ENCODING_INVALID_ENCODED_DATA' } } })
  expect(JSON.stringify(events.at(-1))).not.toMatch(/private response bytes|visible/)
})

it('separates commentary from a body prefix still streaming past 900 seconds before a disconnect', async () => {
  const packets = [
    frame({ type: 'response.created', response: { id: 'one' } }),
    frame({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', phase: 'commentary' } })
      + frame({ type: 'response.output_text.delta', output_index: 0, delta: '正在整理' })
      + frame({ type: 'response.output_text.done', output_index: 0, text: '正在整理' })
      + frame({ type: 'response.output_item.done', output_index: 0, item: { type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: '正在整理' }] } }),
    frame({ type: 'response.output_item.added', output_index: 1, item: { type: 'message', phase: 'final_answer' } })
      + frame({ type: 'response.output_text.delta', output_index: 1, delta: '<main>' }),
    ...Array<string>(13).fill(': heartbeat\n\n'),
    frame({ type: 'response.output_text.delta', output_index: 1, delta: '正文' }),
  ]
  vi.useFakeTimers({ now: 0, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    let index = 0
    const provider = new ChatGPTResponsesProvider({
      fetch: async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index === packets.length) {
            controller.error(Object.assign(new TypeError(), { code: 'ECONNRESET' }))
            return
          }
          if (index) vi.advanceTimersByTime(60_000)
          controller.enqueue(new TextEncoder().encode(packets[index++]))
        },
      }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/event-stream' } }),
      credentialResolver: async () => ({ accessToken: 'fixture', accountId: 'account' }),
    })
    const events = await collect(provider, request())
    expect(events.filter(event => event.type === 'response.activity').at(-1)).toMatchObject({ receivedAt: 960_000 })
    const text = events.filter(event => event.type === 'text.delta')
    expect(text[0]).toMatchObject({ text: '正在整理', nonDelivery: 'commentary' })
    expect(text.filter(event => !('nonDelivery' in event)).map(event => event.text).join('')).toBe('<main>正文')
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: 'transport', outcome: 'unknown',
      transport: { phase: 'body-read', errorCode: 'ECONNRESET', bodyIdleMs: 0, lastEventType: 'response.output_text.delta' } } })
    expect(events.at(-1)).not.toHaveProperty('outputEnded', true)
  } finally {
    vi.useRealTimers()
  }
})

it('distinguishes provider terminal SSE events from local protocol mismatch and stream truncation without leaking payloads', async () => {
  const secret = 'own-token prompt /private/internal/path stack trace'
  let packet = '', requests = 0
  const transport = await serve(async (req, res) => {
    await body(req); requests++
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(packet)
  })
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
  const started = frame({ type: 'response.created', response: { id: 'one', model: 'actual' } })
  const cases = [
    { packet: frame({ type: 'error', error: { message: secret, code: secret } }), kind: 'server', outcome: 'unknown', code: 'provider-unknown-sse' },
    { packet: started + frame({ type: 'response.failed', response: { id: 'one', model: 'actual', status: 'failed', error: { message: secret } } }), kind: 'server', outcome: 'unknown', code: 'provider-unknown-sse' },
    { packet: started + frame({ type: 'response.incomplete', response: { id: 'one', model: 'actual', status: 'incomplete', incomplete_details: { reason: secret } } }), kind: 'server', outcome: 'unknown', code: 'chatgpt-provider-response-incomplete' },
    { packet: started + `data: {"type":"response.completed","secret":"${secret}"\n\n`, kind: 'protocol', outcome: 'unknown', code: 'chatgpt-protocol-mismatch' },
    { packet: started + 'data: [DONE]\n\n', kind: 'protocol', outcome: 'unknown', code: 'chatgpt-stream-truncated' },
  ] as const
  for (const scenario of cases) {
    packet = scenario.packet
    const events = await collect(provider, request())
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { kind: scenario.kind, outcome: scenario.outcome, code: scenario.code } })
    expect(JSON.stringify(events)).not.toContain(secret)
  }
  expect(requests).toBe(cases.length)
})

it('retains length termination and content filtering without publishing unfinished calls or retrying the request', async () => {
  for (const reason of ['max_output_tokens', 'content_filter']) {
    let requests = 0
    const transport = await serve(async (req, res) => {
      await body(req); requests++
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(frame({ type: 'response.created', response: { id: 'one', model: 'actual' } })
        + frame({ type: 'response.incomplete', response: { id: 'one', model: 'actual', status: 'incomplete', incomplete_details: { reason } } }))
    })
    const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: async () => ({ accessToken: 'own-token', accountId: 'account' }) })
    const events = await collect(provider, request())
    if (reason === 'max_output_tokens') {
      expect(events.at(-1)).toMatchObject({ type: 'response.completed', finishReason: 'length', toolCalls: [], assistant: { content: null } })
      expect(events.some(event => event.type === 'response.failed')).toBe(false)
    } else {
      expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'unknown', kind: 'server', code: 'chatgpt-provider-response-incomplete', providerCode: reason, message: expect.stringContaining('内容过滤') } })
      expect(events.some(event => event.type === 'response.completed')).toBe(false)
    }
    expect(requests).toBe(1)
  }
})

function securePort(): ChatGPTOAuthSecurePersistence {
  const entries = new Map<string, OAuthSecureEntry>(), leases = new Map<string, Promise<unknown>>()
  return { read: async ref => structuredClone(entries.get(ref) ?? { version: 0, credential: null }),
    compareAndSet: async (ref, version, credential) => { if ((entries.get(ref)?.version ?? 0) !== version) return false
      entries.set(ref, structuredClone({ version: version + 1, credential })); return true },
    withLease: async (ref, operation) => { const previous = leases.get(ref) ?? Promise.resolve(); const next = previous.catch(() => undefined).then(operation); leases.set(ref, next); return await next },
  }
}
const jwt = (account = 'account', generation = 1) => `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account }, generation })).toString('base64url')}.test-signature`
const target = { credentialRef: 'own-ref', connectionId: 'connection', revision: 1, expectedAccountId: 'account' }
const callback = (url: string, state?: string) => `http://localhost:1455/auth/callback?state=${state ?? new URL(url).searchParams.get('state')}&code=own-code`

it('OAuth local HTTP keeps human login pending beyond fifteen minutes and proves PKCE/state, refresh and revocation', async () => {
  let now = 1_000_000, exchanges = 0, refreshes = 0
  let challenge = '', hold = false, entered!: () => void, release: (() => void) | undefined
  const transport = await serve(async (req, res) => {
    expect(req.url).toBe('/oauth/token'); const fields = new URLSearchParams(await body(req))
    expect(fields.get('client_id')).toBe('explicit-fixture-client')
    if (fields.get('grant_type') === 'authorization_code') { exchanges++; expect(createHash('sha256').update(fields.get('code_verifier')!).digest('base64url')).toBe(challenge) }
    else { refreshes++; expect(fields.get('refresh_token')).toBe('own-refresh') }
    if (hold) { entered(); await new Promise<void>(resolve => { release = resolve }) }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ access_token: jwt('account', exchanges + refreshes), refresh_token: 'own-refresh', expires_in: 120 }))
  })
  const port = securePort(), client = new ChatGPTOAuthClient({ clientId: 'explicit-fixture-client', redirectURI: 'http://localhost:1455/auth/callback', originator: 'fixture', persistence: port, fetch: transport, now: () => now })
  const flow = await client.beginAuthorization(target), url = new URL(flow.authorizationURL); challenge = url.searchParams.get('code_challenge')!
  expect(url.origin).toBe('https://auth.openai.com'); expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  await expect(client.completeAuthorization(flow.loginId, callback(flow.authorizationURL, 'wrong-state'))).rejects.toMatchObject({ code: 'state-or-callback-mismatch' }); expect(exchanges).toBe(0)
  now += 20 * 60_000
  const account = await client.completeAuthorization(flow.loginId, callback(flow.authorizationURL))
  expect(account).toMatchObject({ accountId: 'account', credentialRef: 'own-ref' }); expect(JSON.stringify(account)).not.toContain('own-refresh')
  await expect(client.completeAuthorization(flow.loginId, callback(flow.authorizationURL))).rejects.toMatchObject({ code: 'login-expired-or-cancelled' })
  now += 70_000
  const tokens = await Promise.all([client.resolveCredential(request().selection.connection), client.resolveCredential(request().selection.connection)])
  expect(tokens[0]).toEqual(tokens[1]); expect(refreshes).toBe(1)
  now += 70_000; hold = true
  const reached = new Promise<void>(resolve => { entered = resolve })
  const refreshing = client.resolveCredential(request().selection.connection)
  await reached; await client.revoke('own-ref'); release!()
  await expect(refreshing).rejects.toMatchObject({ code: 'credential-changed-during-refresh' })
  expect((await port.read('own-ref')).credential).toBeNull()
  await expect(client.resolveCredential(request().selection.connection)).rejects.toMatchObject({ code: 'credential-revoked-or-mismatched' })
})

it('device OAuth polls only on interval; cancelled in-flight login cannot save late tokens; errors omit raw auth', async () => {
  let now = 1_000_000, polls = 0, cancelled = false, entered!: () => void, release: (() => void) | undefined
  const transport = await serve(async (req, res) => {
    const raw = await body(req)
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/usercode')) { res.end(JSON.stringify({ device_auth_id: 'device-id', user_code: 'CODE', interval: 1 })); return }
    if (req.url?.endsWith('/deviceauth/token')) { polls++; expect(JSON.parse(raw)).toMatchObject({ device_auth_id: 'device-id', user_code: 'CODE' }); res.end(JSON.stringify({ authorization_code: 'device-code', code_verifier: 'device-verifier' })); return }
    const fields = new URLSearchParams(raw); expect(fields.get('redirect_uri')).toBe('https://auth.openai.com/deviceauth/callback')
    if (cancelled) { res.writeHead(400); res.end('secret-own-refresh'); return }
    entered(); await new Promise<void>(resolve => { release = resolve })
    res.end(JSON.stringify({ access_token: jwt(), refresh_token: 'own-refresh', expires_in: 120 }))
  })
  const port = securePort(), client = new ChatGPTOAuthClient({ clientId: 'fixture', redirectURI: 'http://localhost:1455/auth/callback', originator: 'fixture', persistence: port, fetch: transport, now: () => now })
  const flow = await client.beginDeviceAuthorization(target)
  expect(flow.verificationURL).toBe('https://auth.openai.com/codex/device')
  expect(flow).not.toHaveProperty('expiresAt')
  expect(await client.pollDeviceAuthorization(flow.loginId)).toEqual({ status: 'pending', retryAfterMs: 1000 }); expect(polls).toBe(0)
  now += 20 * 60_000; const reached = new Promise<void>(resolve => { entered = resolve }), completing = client.pollDeviceAuthorization(flow.loginId)
  await reached; client.cancel(flow.loginId); release!()
  await expect(completing).rejects.toMatchObject({ code: 'login-expired-or-cancelled' }); expect((await port.read('own-ref')).credential).toBeNull()
  cancelled = true; const second = await client.beginDeviceAuthorization(target); now += 1000
  let error: unknown; try { await client.pollDeviceAuthorization(second.loginId) } catch (caught) { error = caught }
  expect(error).toMatchObject({ code: 'http-400' }); expect(String(error)).not.toContain('secret-own-refresh')
})

it('device OAuth honors the provider polling interval and actual device-code expiry', async () => {
  let now = 1_000_000, polls = 0
  const transport = await serve(async (req, res) => {
    await body(req); res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/usercode')) { res.end(JSON.stringify({ device_auth_id: 'device-id', user_code: 'CODE', interval: 90, expires_in: 1200 })); return }
    polls++; res.writeHead(403); res.end('{}')
  })
  const client = new ChatGPTOAuthClient({ clientId: 'fixture', redirectURI: 'http://localhost:1455/auth/callback', originator: 'fixture', persistence: securePort(), fetch: transport, now: () => now })
  const flow = await client.beginDeviceAuthorization(target)
  expect(flow).toMatchObject({ retryAfterMs: 90_000, expiresAt: now + 20 * 60_000 })
  now += 60_000
  expect(await client.pollDeviceAuthorization(flow.loginId)).toEqual({ status: 'pending', retryAfterMs: 30_000 }); expect(polls).toBe(0)
  now += 30_000
  expect(await client.pollDeviceAuthorization(flow.loginId)).toEqual({ status: 'pending', retryAfterMs: 90_000 }); expect(polls).toBe(1)
  now = flow.expiresAt!
  await expect(client.pollDeviceAuthorization(flow.loginId)).rejects.toMatchObject({ code: 'login-expired-or-cancelled' }); expect(polls).toBe(1)
})

it('device OAuth accepts valid tokens after provider authorization even if the former device code expires during exchange', async () => {
  let now = 1_000_000, entered!: () => void, release!: () => void
  const reached = new Promise<void>(resolve => { entered = resolve })
  const transport = await serve(async (req, res) => {
    await body(req); res.setHeader('Content-Type', 'application/json')
    if (req.url?.endsWith('/usercode')) { res.end(JSON.stringify({ device_auth_id: 'device-id', user_code: 'CODE', interval: 1, expires_in: 60 })); return }
    if (req.url?.endsWith('/deviceauth/token')) { res.end(JSON.stringify({ authorization_code: 'device-code', code_verifier: 'device-verifier' })); return }
    entered(); await new Promise<void>(resolve => { release = resolve })
    res.end(JSON.stringify({ access_token: jwt(), refresh_token: 'own-refresh', expires_in: 120 }))
  })
  const client = new ChatGPTOAuthClient({ clientId: 'fixture', redirectURI: 'http://localhost:1455/auth/callback', originator: 'fixture', persistence: securePort(), fetch: transport, now: () => now })
  const flow = await client.beginDeviceAuthorization(target)
  now += 1000
  const completing = client.pollDeviceAuthorization(flow.loginId)
  await reached; now += 60_000; release()
  expect(await completing).toMatchObject({ status: 'complete', account: { accountId: 'account', expiresAt: now + 120_000 } })
})


it('OAuth streams remain live while upstream data continues beyond the former fixed cutoff', async () => {
  let requests = 0
  const transport = await serve(async (req, res) => {
    await body(req); requests++
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write(frame({ type: 'response.created', response: { id: 'live-turn' } }))
    for (let i = 0; i < 7 && !res.destroyed; i++) {
      await delay(25)
      res.write(frame({ type: 'response.reasoning_summary_text.delta', delta: `推理${i}` }))
    }
    if (!res.destroyed) res.end(frame({ type: 'response.completed', response: { id: 'live-turn', status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] }] } }))
  })
  const credentialResolver = async () => ({ accessToken: 'purpose-token', accountId: 'account' })
  const completed = await collect(new ChatGPTResponsesProvider({ fetch: transport, credentialResolver }), request())
  expect(completed.at(-1)?.type).toBe('response.completed')
  expect(completed.filter(event => event.type === 'reasoning.delta')).toHaveLength(7)
  expect(requests).toBe(1) // The provider itself never retries.
})
