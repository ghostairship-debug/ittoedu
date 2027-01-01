import { isDeepStrictEqual } from 'node:util'
import type { ModelAssistantMessage, ModelConnectionSnapshot, ModelEvent, ModelFailure, ModelJsonObject, ModelProvider, ModelRequest, ModelUsage, PreparedModelRequest, ModelPreparationOptions, ModelTransportDiagnostic, ModelProviderTiming, ModelStreamOptions } from '../../../shared/workbench/modelProvider'
import { modelAcceptsImages } from '../../../shared/workbench/modelProvider'
import { videoInputRoute } from '../../../shared/workbench/executionSettings'
import { effectiveModelProtocol, isOpenAIPlanConnection, usesResponsesInputPrefix } from '../../../shared/workbench/modelRouting'
import { normalizeModelOutputParameters } from '../../../shared/workbench/modelOutputParameters'
import { modelToolWireName, waitForModelOperation } from './OpenAIChatProvider'
import { serverSentEvents } from './serverSentEvents'
import { modelFetch, responseIdleTimeoutCode, transportDiagnostic } from './modelFetch'
import { httpFailure, providerStreamFailure } from './providerHttpFailure'
import { providerSessionCacheParameters, providerSessionAffinityHeaders } from './providerSessionAffinity'
import type { OAuthResolveOptions } from './ChatGPTOAuthClient'

export const CHATGPT_RESPONSES_BASE_URL = 'https://chatgpt.com/backend-api/codex'
interface ResponsesTransportOptions {
  fetch?: typeof fetch
  now?: () => number
  /** Local, privacy-filtered diagnostics only. Never receives response bytes or credentials. */
  onProtocolError?: (error: Error) => Promise<void> | void
}
export interface ChatGPTResponsesProviderOptions extends ResponsesTransportOptions {
  /** Resolver must honor the exact frozen connection/revision and reject revoked credentials. */
  credentialResolver(connection: Readonly<ModelConnectionSnapshot>, options?: OAuthResolveOptions): Promise<{ accessToken: string; accountId: string }>
}
export interface OpenAIResponsesProviderOptions extends ResponsesTransportOptions {
  /** Main-owned resolver receives the original connection, including its exact credential identity. */
  credentialResolver(connection: Readonly<ModelConnectionSnapshot>): Promise<string>
  oauthCredentialResolver?: ChatGPTResponsesProviderOptions['credentialResolver']
}
type ResponsesProtocol = 'chatgpt-responses' | 'openai-responses'
const object = (v: unknown): v is ModelJsonObject => v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0
type Credential = string | { accessToken: string; accountId: string }

// Pi runs both kinds of client calls through one local reader. Keep the original
// Responses items for stateless replay, including call IDs and frame compression.
const videoTool = 'video_read'
function clientVideoCall(item: ModelJsonObject) {
  return item.execution === 'client' && (item.type === 'video_metadata_call' || item.type === 'video_read_call')
}

function videoResult(call: ModelJsonObject, content: string): ModelJsonObject {
  let output: ModelJsonObject | string = content
  try {
    const value: unknown = JSON.parse(content)
    if (object(value) && ('duration_seconds' in value || 'frames' in value || 'audio' in value) || text(value)) output = value
  } catch { /* A decoder or budget error is a plain diagnostic on this same call. */ }
  return { type: call.type + '_output', execution: 'client', call_id: call.call_id, output,
    ...(call.type === 'video_read_call' && { status: 'completed' }) }
}

/** Only an HTTP rejection before streaming permits resending with a fresh Codex grant. */
export async function refreshRejectedCodexToken(response: Response, connection: Readonly<ModelConnectionSnapshot>,
  credential: Credential, resolve: (options: OAuthResolveOptions) => Promise<Credential>, signal: AbortSignal): Promise<string | undefined> {
  if (response.status !== 401 || connection.protocol !== 'chatgpt-responses' || typeof credential === 'string') return
  await response.body?.cancel().catch(() => undefined)
  const next = await waitForModelOperation(() => resolve({ rejectedAccessToken: credential.accessToken, signal }), signal)
  signal.throwIfAborted()
  if (typeof next !== 'string' && next.accountId === connection.accountId && text(next.accessToken)
    && next.accessToken !== credential.accessToken && !/[\r\n]/.test(next.accessToken)) return next.accessToken
}
class ProtocolError extends Error {
  constructor(readonly code: 'chatgpt-protocol-mismatch' | 'chatgpt-response-body-missing' | 'chatgpt-unexpected-json' | 'chatgpt-unexpected-html' | 'chatgpt-unexpected-media-type' = 'chatgpt-protocol-mismatch') { super(code) }
}
class TruncatedStreamError extends Error {}
class ProviderResponseError extends Error {
  constructor(readonly code: 'chatgpt-provider-sse-error' | 'chatgpt-provider-response-failed' | 'chatgpt-provider-response-incomplete',
    readonly incompleteReason?: 'max_output_tokens' | 'content_filter', readonly failure?: ReturnType<typeof providerStreamFailure>) { super(code) }
}
type Payload = Pick<ModelRequest, 'selection' | 'messages' | 'tools' | 'nativeSearch' | 'sessionAffinity'>
const diagnosticEventTypes = new Set<NonNullable<ModelTransportDiagnostic['lastEventType']>>([
  'response.created', 'response.in_progress', 'response.output_item.added', 'response.output_item.done',
  'response.content_part.added', 'response.content_part.done', 'response.output_text.delta', 'response.output_text.done',
  'response.function_call_arguments.delta', 'response.function_call_arguments.done', 'response.reasoning_summary_text.delta',
  'response.reasoning_summary_text.done', 'response.refusal.delta', 'response.refusal.done',
  'response.completed', 'response.failed', 'response.incomplete', 'error',
])

function prepare(request: Payload, protocol: ResponsesProtocol) {
  const { connection, model, parameters = {} } = request.selection
  const plan = isOpenAIPlanConnection(connection)
  if (effectiveModelProtocol(request.selection) !== protocol || !connection.id
    || !Number.isSafeInteger(connection.revision) || connection.revision < 0 || !connection.auth.credentialRef
    || !text(connection.accountId) || /[\r\n]/.test(connection.accountId) || !text(model)) throw new Error('invalid-connection')
  if (protocol === 'chatgpt-responses') {
    if (connection.protocol !== protocol || connection.auth.kind !== 'oauth'
      || connection.baseURL !== CHATGPT_RESPONSES_BASE_URL) throw new Error('invalid-connection')
  } else {
    if (!plan && connection.auth.kind !== 'api-key') throw new Error('invalid-connection')
    const base = new URL(connection.baseURL)
    if (base.username || base.password || base.search || base.hash || !['http:', 'https:'].includes(base.protocol)) throw new Error('invalid-endpoint')
  }
  if (connection.capabilities.stream === 'unsupported' || request.tools?.length && connection.capabilities.tools === 'unsupported') throw new Error('unsupported-capability')
  const reserved = new Set(['model', 'input', 'instructions', 'messages', 'tools', 'stream', 'store', 'previous_response_id', 'conversation', 'background', 'include', 'api_key', 'apiKey', 'authorization', 'headers', 'base_url', 'baseURL'])
  if (Object.keys(parameters).some(key => reserved.has(key))) throw new Error('reserved-parameter')
  const { reasoning_effort: selectedEffort, ...wireParameters } = normalizeModelOutputParameters(protocol, parameters)
  if (plan) {
    // The plan endpoint does not accept the compression cap or sampling parameters.
    delete wireParameters.max_output_tokens
    delete wireParameters.temperature
    delete wireParameters.top_p
    wireParameters.service_tier ??= 'default'
  }
  if (selectedEffort !== undefined) {
    if (wireParameters.reasoning !== undefined || typeof selectedEffort !== 'string'
      || !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(selectedEffort)) throw new Error('invalid-reasoning-effort')
    wireParameters.reasoning = { effort: selectedEffort }
  }
  const names = new Map<string, string>()
  const tools: ModelJsonObject[] = request.tools?.filter(tool => tool.name !== videoTool).map(tool => {
    const name = modelToolWireName(tool.name)
    if (!tool.name || names.has(name)) throw new Error('duplicate-tool')
    names.set(name, tool.name)
    return { type: 'function', name, description: tool.description, parameters: tool.inputSchema, strict: false }
  }) ?? []
  if (request.nativeSearch) tools.push({ type: 'web_search', search_context_size: request.nativeSearch.contextSize ?? 'low', external_web_access: true })
  const inputPrefix = usesResponsesInputPrefix(request.selection)
  const input: ModelJsonObject[] = []
  const instructions: string[] = []
  const videoCalls = new Map<string, ModelJsonObject>()
  let hasVideo = false
  for (const message of request.messages) {
    if (message.nativeAnthropic !== undefined) throw new Error('incompatible-native-continuation')
    if (message.role === 'system') {
      if (typeof message.content !== 'string' || Object.keys(message).some(key => !['role', 'content'].includes(key))) throw new Error('unsupported-system-content')
      instructions.push(message.content)
      continue
    }
    if (message.role === 'assistant' && message.nativeResponses !== undefined) {
      const native = message.nativeResponses
      if (!object(native) || native.protocol !== protocol || !text(native.responseId)
        || !Array.isArray(native.output) || !native.output.every(object)) throw new Error('invalid-native-continuation')
      // Replay ALL native items verbatim: reasoning encrypted_content/signatures and function call IDs included.
      input.push(...structuredClone(native.output) as ModelJsonObject[])
      for (const item of native.output) if (clientVideoCall(item) && text(item.call_id)) videoCalls.set(item.call_id, item)
      continue
    }
    if (message.role === 'tool') {
      if (!text(message.tool_call_id) || typeof message.content !== 'string') throw new Error('invalid-tool-result')
      const video = videoCalls.get(message.tool_call_id)
      if (video) {
        input.push(videoResult(video, message.content))
        videoCalls.delete(message.tool_call_id)
      } else input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content })
      continue
    }
    if (Object.keys(message).some(key => !['role', 'content'].includes(key))) throw new Error('unsupported-message-native-fields')
    const content = typeof message.content === 'string'
      ? [{ type: message.role === 'assistant' ? 'output_text' : 'input_text', text: message.content }]
      : Array.isArray(message.content) ? message.content.map(part => {
        if (!object(part)) throw new Error('invalid-content')
        if (part.type === 'text' && typeof part.text === 'string') return { ...part, type: 'input_text' }
        if (!plan && part.type === 'input_audio' && text(part.audio_url) && part.audio_url.startsWith('data:audio/'))
          return structuredClone(part)
        if (part.type === 'video_url' && videoInputRoute(request.selection) === 'video_url'
          && object(part.video_url) && text(part.video_url.url) && part.video_url.url.startsWith('data:video/mp4;base64,'))
          return { type: 'input_video', video_url: part.video_url.url }
        if (!plan && part.type === 'input_video_reference' && part.execution === 'client' && text(part.video_id)) {
          hasVideo = true
          return { type: 'input_video_reference', execution: 'client', video_id: part.video_id }
        }
        if (part.type === 'image_url' && object(part.image_url) && text(part.image_url.url)) {
          if (!modelAcceptsImages(connection.capabilities.vision)) throw new Error('unsupported-vision')
          if (Object.keys(part).some(key => !['type', 'image_url'].includes(key)) || Object.keys(part.image_url).some(key => !['url', 'detail'].includes(key))) throw new Error('unsupported-image-fields')
          return { type: 'input_image', image_url: part.image_url.url, ...(part.image_url.detail ? { detail: part.image_url.detail } : {}) }
        }
        if (['input_text', 'input_image', 'input_file', 'output_text'].includes(String(part.type))) {
          if (part.type === 'input_image' && !modelAcceptsImages(connection.capabilities.vision)) throw new Error('unsupported-vision')
          return structuredClone(part)
        }
        throw new Error('unsupported-content')
      }) : undefined
    if (!content) throw new Error('invalid-content')
    input.push({ role: message.role, content })
  }
  if (!input.length) throw new Error('missing-input')
  const clientVideo = hasVideo && request.tools?.some(tool => tool.name === videoTool)
  if (clientVideo) tools.push({ type: videoTool, execution: 'client' })
  const guidance = instructions.join('\n\n') || 'You are a helpful assistant.'
  if (inputPrefix) input.unshift({ role: 'developer', content: [{ type: 'input_text', text: guidance }] })
  return { names, clientVideo, endpoint: connection.baseURL.replace(/\/+$/, '') + '/responses', body: { ...providerSessionCacheParameters(request), ...wireParameters, model, ...(!inputPrefix && { instructions: guidance }), input, ...(tools?.length ? { tools } : {}), stream: true, store: false,
    ...(request.nativeSearch ? { tool_choice: { type: 'web_search' } } : {}),
    include: ['reasoning.encrypted_content', ...(request.nativeSearch ? ['web_search_call.action.sources'] : [])] } }
}

/** Same final wire JSON is used by request budgeting and actual transport. Contains no credentials. */
export function serializeChatGPTResponsesRequest(request: Payload): string { return JSON.stringify(prepare(request, 'chatgpt-responses').body) }
export function serializeOpenAIResponsesRequest(request: Payload): string { return JSON.stringify(prepare(request, 'openai-responses').body) }

function usageOf(raw: ModelJsonObject): ModelUsage {
  const usage: ModelUsage = { raw: structuredClone(raw) }
  for (const [key, value] of Object.entries({ inputTokens: raw.input_tokens, outputTokens: raw.output_tokens, totalTokens: raw.total_tokens,
    cachedInputTokens: object(raw.input_tokens_details) ? raw.input_tokens_details.cached_tokens : undefined,
    cacheWriteInputTokens: object(raw.input_tokens_details) ? raw.input_tokens_details.cache_write_tokens : undefined,
    reasoningTokens: object(raw.output_tokens_details) ? raw.output_tokens_details.reasoning_tokens : undefined })) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) Object.assign(usage, { [key]: value })
  }
  return usage
}
function retryAfter(value: string | null, now: number): number | undefined {
  if (!value) return
  const ms = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms)) : undefined
}

/** Shared native Responses framing and continuation for the API and OAuth transports. */
class ResponsesProvider implements ModelProvider {
  readonly retrySafety = 'pure-generation' as const
  constructor(private readonly options: ChatGPTResponsesProviderOptions | OpenAIResponsesProviderOptions, private readonly protocol: ResponsesProtocol) {}
  prepare(input: Payload, accounting?: ModelPreparationOptions): PreparedModelRequest {
    const request = structuredClone(input)
    const prepared = prepare(request, this.protocol)
    const serialized = JSON.stringify(prepared.body)
    return { serialized, ...(accounting ? { tokens: accounting.measurePayload(prepared.body) } : {}), stream: (requestId, options) => this.streamPrepared({ ...request, requestId }, prepared, serialized, options) }
  }
  async *stream(input: ModelRequest, options: ModelStreamOptions = {}): AsyncGenerator<ModelEvent> {
    let prepared: PreparedModelRequest
    try { if (!input.requestId) throw new Error('missing-request-id'); prepared = this.prepare(input) }
    catch {
      const providerLabel = this.protocol === 'chatgpt-responses' ? 'ChatGPT' : 'Responses API'
      yield { requestId: input.requestId, sequence: 1, type: 'response.failed', failure: {
        outcome: 'not-sent', kind: 'configuration', code: 'invalid-model-request', message: `${providerLabel} 连接或请求配置无效；请求未发送。` } }
      return
    }
    yield* prepared.stream(input.requestId, options)
  }
  private async *streamPrepared(input: ModelRequest, prepared: ReturnType<typeof prepare>, serialized: string,
    options: ModelStreamOptions = {}): AsyncGenerator<ModelEvent> {
    let sequence = 0, attempted = false
    const providerLabel = this.protocol === 'chatgpt-responses' ? 'ChatGPT' : 'Responses API'
    const failureCode = (code: string) => this.protocol === 'chatgpt-responses' ? code : code.replace(/^chatgpt-/, 'responses-')
    const now = this.options.now ?? Date.now
    const timing: ModelProviderTiming = { startedAt: now() }
    const publishTiming = () => {
      // Diagnostics must never fail or delay the actual model stream.
      try { options.onTiming?.({ ...timing }) } catch { /* Keep the original provider outcome. */ }
    }
    const stamp = (key: Exclude<keyof ModelProviderTiming, 'startedAt'>) => {
      if (timing[key] !== undefined) return
      timing[key] = now(); publishTiming()
    }
    publishTiming()
    const event = (value: object): ModelEvent => {
      const normalized = { ...value, requestId: input.requestId, sequence: ++sequence } as ModelEvent
      stamp('firstNormalizedEventAt')
      if (normalized.type === 'tool.delta' && normalized.name
        || normalized.type === 'response.completed' && normalized.toolCalls.length) stamp('firstToolNameAt')
      if (normalized.type === 'reasoning.delta' && normalized.text) stamp('firstReasoningAt')
      if (normalized.type === 'text.delta' && normalized.text
        || normalized.type === 'tool.delta' && normalized.argumentsDelta
        || normalized.type === 'response.completed' && (normalized.assistant.content || normalized.toolCalls.some(call => call.argumentsText)))
        stamp('firstContentAt')
      if (normalized.type === 'response.completed' || normalized.type === 'response.failed') stamp('terminalEventAt')
      return normalized
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()
    let response: Response | undefined, providerRequestId: string | undefined
    let lastEventType: ModelTransportDiagnostic['lastEventType']
    let sawFramedEvent = false, outputEnded = false
    const endedText = new Set<unknown>(), commentary = new Set<unknown>()
    // Keep the visible stream in arrival order. An item's phase may arrive
    // only at output_item.done, after its deltas were already displayed.
    const preview: { index: unknown; text: string }[] = []
    const appendPreview = (index: unknown, delta: string) => {
      const last = preview.at(-1)
      if (last && last.index === index) last.text += delta
      else preview.push({ index, text: delta })
    }
    try {
      const request = input
      let credential: Credential
      const { connection } = request.selection
      try {
        credential = await waitForModelOperation<Credential>(() => {
          if (!isOpenAIPlanConnection(connection)) return this.options.credentialResolver(connection)
          if (!('oauthCredentialResolver' in this.options) || !this.options.oauthCredentialResolver) throw new Error('oauth-unavailable')
          return this.options.oauthCredentialResolver(connection)
        }, controller.signal)
      }
      catch { controller.signal.throwIfAborted(); yield event({ type: 'response.failed', failure: { outcome: 'not-sent', kind: 'auth', code: 'credential-unavailable', message: `${providerLabel} 凭据不可用；请求未发送。` } }); return }
      stamp('credentialReadyAt')
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
      if (connection.auth.kind === 'oauth') {
        if (typeof credential === 'string' || credential.accountId !== request.selection.connection.accountId
          || !text(credential.accessToken) || /[\r\n]/.test(credential.accessToken)) {
          yield event({ type: 'response.failed', failure: { outcome: 'not-sent', kind: 'auth', code: 'credential-account-mismatch', message: 'ChatGPT 登录与所选账号不匹配；请求未发送。' } }); return
        }
        headers.Authorization = `Bearer ${credential.accessToken}`
        if (this.protocol === 'chatgpt-responses') {
          headers['chatgpt-account-id'] = credential.accountId
          Object.assign(headers, providerSessionAffinityHeaders(request))
        }
      } else {
        if (typeof credential !== 'string' || !text(credential) || /[\r\n]/.test(credential)) {
          yield event({ type: 'response.failed', failure: { outcome: 'not-sent', kind: 'auth', code: 'credential-unavailable', message: 'Responses API 凭据不可用；请求未发送。' } }); return
        }
        headers.Authorization = `Bearer ${credential}`
      }
      controller.signal.throwIfAborted()
      attempted = true
      stamp('fetchStartedAt')
      const send = () => modelFetch(this.options.fetch, undefined, this.protocol === 'chatgpt-responses')(prepared.endpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { ...headers }, body: serialized,
      })
      response = await send()
      if (response.status === 401) {
        const token = await refreshRejectedCodexToken(response, connection, credential,
          options => this.options.credentialResolver(connection, options), controller.signal)
          .catch(() => { controller.signal.throwIfAborted(); return undefined })
        if (token) {
          headers.Authorization = `Bearer ${token}`
          response = await send()
        }
      }
      stamp('headersReceivedAt')
      providerRequestId = response.headers.get('x-request-id') ?? response.headers.get('request-id') ?? undefined
      credential = { accessToken: '', accountId: '' }
      if (!response.ok) {
        const status = response.status
        const failure = await httpFailure(response)
        yield event({ type: 'response.failed', failure: { outcome: status >= 400 && status < 500 && status !== 408 ? 'rejected' : 'unknown', ...failure, httpStatus: status, ...(providerRequestId ? { providerRequestId } : {}),
          ...(retryAfter(response.headers.get('retry-after'), (this.options.now ?? Date.now)()) !== undefined
            ? { retryAfterMs: retryAfter(response.headers.get('retry-after'), (this.options.now ?? Date.now)()) } : {}) } }); return
      }
      if (!response.body) throw new ProtocolError('chatgpt-response-body-missing')
      const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
      const unexpectedMediaCode = mediaType === 'application/json' ? 'chatgpt-unexpected-json'
        : mediaType === 'text/html' ? 'chatgpt-unexpected-html' : 'chatgpt-unexpected-media-type'
      // Codex Responses may omit response.model. OpenAI-Model is the server-reported model
      // and can differ from the requested model after backend routing.
      const headerModel = response.headers.get('openai-model')
      if (headerModel !== null && !text(headerModel)) throw new ProtocolError()
      let responseId = '', streamModel: string | undefined, completed = false, lengthTerminated = false
      const toolPreviews = new Map<number, { id: string; name: string; arguments: string; toolIndex: number }>()
      const startTool = (index: number, id: string, name: string) => {
        // output_index includes reasoning/messages. Pi indexes only client calls.
        const toolIndex = toolPreviews.size
        toolPreviews.set(index, { id, name, arguments: '', toolIndex })
        return event({ type: 'tool.delta', index: toolIndex, id, name: prepared.names.get(name) ?? name, argumentsDelta: '' })
      }
      const argumentDones = new Map<number, string>()
      const doneItems = new Map<number, ModelJsonObject>()
      const doneItemIds = new Set<string>()
      let nextDoneIndex = 0
      let lastActivity = -Infinity
      for await (const data of serverSentEvents(response.body, { yieldActivity: true, onBytes: () => stamp('firstBodyReadAt') })) {
        controller.signal.throwIfAborted()
        if (data === '') {
          const receivedAt = now()
          timing.lastBodyReadAt = receivedAt
          if (receivedAt - lastActivity >= 1000) { lastActivity = receivedAt; yield event({ type: 'response.activity', receivedAt, source: 'data' }) }
          continue
        }
        stamp('firstSseFrameAt')
        if (data === '[DONE]') { outputEnded = true; break }
        const chunk: unknown = JSON.parse(data)
        if (!object(chunk) || !text(chunk.type)) throw new ProtocolError()
        lastEventType = diagnosticEventTypes.has(chunk.type as NonNullable<ModelTransportDiagnostic['lastEventType']>)
          ? chunk.type as NonNullable<ModelTransportDiagnostic['lastEventType']> : 'other'
        if (object(chunk.response) && object(chunk.response.usage)) {
          sawFramedEvent = true
          yield event({ type: 'usage.reported', usage: usageOf(chunk.response.usage) })
        }
        // These are explicit provider terminal events. Never forward their untrusted error text or payload.
        if (chunk.type === 'error') throw new ProviderResponseError('chatgpt-provider-sse-error', undefined, providerStreamFailure(chunk.error ?? chunk))
        if (chunk.type === 'response.failed') throw new ProviderResponseError('chatgpt-provider-response-failed', undefined, providerStreamFailure(object(chunk.response) ? chunk.response.error : chunk.error))
        sawFramedEvent = true
        if (chunk.type === 'response.incomplete') {
          const reason = object(chunk.response) && object(chunk.response.incomplete_details) ? chunk.response.incomplete_details.reason : undefined
          if (reason !== 'max_output_tokens') throw new ProviderResponseError('chatgpt-provider-response-incomplete', reason === 'content_filter' ? reason : undefined)
          lengthTerminated = true
        }
        if (object(chunk.response)) {
          const native = chunk.response
          if (!text(native.id) || native.model !== undefined && !text(native.model)) throw new ProtocolError()
          if (native.model !== undefined) {
            if (streamModel && streamModel !== native.model) throw new ProtocolError()
            streamModel = native.model
          }
          if (!responseId) {
            responseId = native.id
            yield event({ type: 'response.started', responseId, ...(providerRequestId ? { providerRequestId } : {}), ...(headerModel || streamModel ? { actualModel: headerModel || streamModel } : {}) })
          } else if (responseId !== native.id) throw new ProtocolError()
        }
        const outputIndex = chunk.output_index ?? nextDoneIndex
        if ((chunk.type === 'response.output_item.added' || chunk.type === 'response.output_item.done') && object(chunk.item)
          && chunk.item.type === 'message' && chunk.item.phase === 'commentary') commentary.add(outputIndex)
        if (chunk.type === 'response.refusal.done') outputEnded = true
        if (chunk.type === 'response.output_text.done' && !commentary.has(outputIndex)) endedText.add(outputIndex)
        if (chunk.type === 'response.output_text.delta' || chunk.type === 'response.reasoning_summary_text.delta') {
          if (!responseId || typeof chunk.delta !== 'string') throw new ProtocolError()
          if (chunk.type === 'response.output_text.delta') {
            appendPreview(outputIndex, chunk.delta)
            yield event({ type: 'text.delta', text: chunk.delta,
              ...(commentary.has(outputIndex) && { nonDelivery: 'commentary' as const }) })
          } else yield event({ type: 'reasoning.delta', text: chunk.delta })
        }
        if (chunk.type === 'response.refusal.delta') {
          if (!responseId || typeof chunk.delta !== 'string') throw new ProtocolError()
          appendPreview(outputIndex, chunk.delta)
          yield event({ type: 'text.delta', text: chunk.delta, nonDelivery: 'refusal' })
        }
        if (chunk.type === 'response.output_item.added' && object(chunk.item)
          && (chunk.item.type === 'function_call' || prepared.clientVideo && clientVideoCall(chunk.item) && text(chunk.item.call_id))) {
          const item = chunk.item
          const video = clientVideoCall(item)
          const name = video ? videoTool : item.name
          const addedIndex = video ? outputIndex : chunk.output_index
          const index = Number(addedIndex)
          if (!Number.isSafeInteger(addedIndex) || index < 0 || !text(item.call_id) || !text(name)) throw new ProtocolError()
          if (toolPreviews.has(index)) throw new ProtocolError()
          yield startTool(index, item.call_id, name)
        }
        if (chunk.type === 'response.function_call_arguments.delta') {
          const index = Number(chunk.output_index), call = toolPreviews.get(index)
          if (!call || argumentDones.has(index) || typeof chunk.delta !== 'string') throw new ProtocolError()
          call.arguments += chunk.delta
          yield event({ type: 'tool.delta', index: call.toolIndex, id: call.id, name: prepared.names.get(call.name) ?? call.name, argumentsDelta: chunk.delta })
        }
        if (chunk.type === 'response.function_call_arguments.done') {
          const index = Number(chunk.output_index), call = toolPreviews.get(index)
          if (!Number.isSafeInteger(chunk.output_index) || index < 0 || typeof chunk.arguments !== 'string' || argumentDones.has(index)
            || call && call.arguments && call.arguments !== chunk.arguments) throw new ProtocolError()
          argumentDones.set(index, chunk.arguments)
          if (call && !call.arguments && chunk.arguments) {
            call.arguments = chunk.arguments
            yield event({ type: 'tool.delta', index: call.toolIndex, id: call.id, name: prepared.names.get(call.name) ?? call.name, argumentsDelta: chunk.arguments })
          }
        }
        if (chunk.type === 'response.output_item.done') {
          if (!object(chunk.item)) throw new ProtocolError()
          const item = chunk.item
          if (item.type === 'message') {
            if (commentary.has(outputIndex)) endedText.delete(outputIndex)
            else outputEnded = true
          }
          const previewIndexes = (item.type === 'function_call' || clientVideoCall(item)) && text(item.call_id)
            ? [...toolPreviews.entries()].filter(([, preview]) => preview.id === item.call_id).map(([index]) => index) : []
          if (previewIndexes.length > 1) throw new ProtocolError()
          const index = chunk.output_index === undefined ? previewIndexes[0] ?? nextDoneIndex : Number(chunk.output_index)
          if (!Number.isSafeInteger(index) || index < 0 || chunk.output_index !== undefined && chunk.output_index !== index
            || previewIndexes.length && previewIndexes[0] !== index || doneItems.has(index)
            || text(item.id) && doneItemIds.has(item.id)) throw new ProtocolError()
          if (item.type === 'function_call') {
            if (!text(item.call_id) || !text(item.name) || typeof item.arguments !== 'string') throw new ProtocolError()
            const preview = toolPreviews.get(index), finalArguments = argumentDones.get(index)
            if (preview && (preview.id !== item.call_id || preview.name !== item.name || preview.arguments && preview.arguments !== item.arguments)
              || finalArguments !== undefined && finalArguments !== item.arguments) throw new ProtocolError()
          } else if (argumentDones.has(index)) throw new ProtocolError()
          // Sparse Codex streams may send only done items. Reserve positions for
          // both kinds of call before the next item in the same mixed batch.
          if (prepared.clientVideo && !toolPreviews.has(index) && text(item.call_id)) {
            if (clientVideoCall(item)) yield startTool(index, item.call_id, videoTool)
            if (item.type === 'function_call' && text(item.name)) yield startTool(index, item.call_id, item.name)
          }
          doneItems.set(index, structuredClone(item))
          if (text(item.id)) doneItemIds.add(item.id)
          nextDoneIndex = Math.max(nextDoneIndex, index + 1)
        }
        if (chunk.type === 'response.completed' || lengthTerminated && chunk.type === 'response.incomplete') {
          const native = chunk.response
          if (!object(native) || native.status !== undefined && native.status !== (lengthTerminated ? 'incomplete' : 'completed')
            || native.output !== undefined && (!Array.isArray(native.output) || !native.output.every(object))) throw new ProtocolError()
          // Codex may send only id/usage here; complete done items then become the native continuation.
          const doneOutput = lengthTerminated ? [...doneItems].sort(([a], [b]) => a - b).map(([, item]) => item)
            : Array.from({ length: doneItems.size }, (_, index) => doneItems.get(index))
          if (doneOutput.some(item => !item)) throw new ProtocolError()
          // The Codex backend can include output: [] in the completion envelope even
          // after delivering complete output_item.done records. Those records carry
          // the actual assistant turn and its native continuation.
          const sparseCompletion = doneItems.size > 0 && (lengthTerminated || native.output === undefined || native.output.length === 0)
          const availableEntries: [number, ModelJsonObject][] = sparseCompletion
            ? [...doneItems].sort(([a], [b]) => a - b)
            : (native.output as ModelJsonObject[] | undefined ?? []).map((item, index) => [index, item])
          const completeEntries = lengthTerminated ? availableEntries.filter(([, item]) => item.status === undefined || item.status === 'completed') : availableEntries
          const output = completeEntries.map(([, item]) => item)
          if (!output?.length && !lengthTerminated || doneItems.size && !sparseCompletion && (doneItems.size !== output.length
            || doneOutput.some((item, index) => !isDeepStrictEqual(item, output[index])))) throw new ProtocolError()
          const calls: { id: string; name: string; argumentsText: string }[] = []
          let content = ''
          const seen = new Set<string>()
          for (const [index, item] of completeEntries) {
            if (item.status !== undefined && item.status !== 'completed') throw new ProtocolError()
            if (item.type === 'message' && Array.isArray(item.content)) for (const part of item.content) {
              if (object(part) && part.type === 'output_text' && typeof part.text === 'string') content += part.text
              if (object(part) && part.type === 'refusal' && typeof part.refusal === 'string') content += part.refusal
            }
            const video = clientVideoCall(item)
            if (item.type === 'function_call' || video) {
              if (video && (!prepared.clientVideo || !text(item.video_id))) throw new ProtocolError()
              const name = video ? videoTool : item.name
              const args = video ? JSON.stringify(item) : item.arguments
              if (!text(item.call_id) || !text(name) || typeof args !== 'string' || seen.has(item.call_id)) throw new ProtocolError()
              seen.add(item.call_id)
              const preview = toolPreviews.get(index) ?? (lengthTerminated ? [...toolPreviews.values()].find(preview => preview.id === item.call_id) : undefined)
              if (preview && (!lengthTerminated && preview.toolIndex !== calls.length || preview.id !== item.call_id || preview.name !== name || preview.arguments && preview.arguments !== args)
                || argumentDones.has(index) && argumentDones.get(index) !== args) throw new ProtocolError()
              calls.push({ id: item.call_id, name: prepared.names.get(name) ?? name, argumentsText: args })
            }
          }
          const previewCombined = preview.map(part => part.text).join('')
          if (!lengthTerminated && previewCombined && content !== previewCombined || !lengthTerminated && [...toolPreviews.values()].some(call => !seen.has(call.id))
            || !lengthTerminated && [...argumentDones.keys()].some(index => output[index]?.type !== 'function_call')) throw new ProtocolError()
          if (lengthTerminated && !content) content = previewCombined
          const assistant: ModelAssistantMessage = { role: 'assistant', content: content || null,
            nativeResponses: { protocol: this.protocol, responseId, output: structuredClone(output ?? []) } }
          if (calls.length) assistant.tool_calls = calls.map(call => ({
            id: call.id, type: 'function', function: { name: modelToolWireName(call.name), arguments: call.argumentsText },
          }))
          yield event({ type: 'response.completed', responseId, ...(headerModel || streamModel ? { actualModel: headerModel || streamModel } : {}), assistant, toolCalls: calls,
            finishReason: lengthTerminated ? 'length' : calls.length ? 'tool_calls' : 'stop',
            ...(lengthTerminated ? { finishDetails: { reason: 'max_output_tokens', limit: 'output' } } : {}),
            ...(object(native.usage) ? { usage: usageOf(native.usage) } : {}),
            nativeResponse: structuredClone({ ...native, output }) })
          completed = true; break
        }
      }
      if (!completed) {
        if (!sawFramedEvent && mediaType !== 'text/event-stream') throw new ProtocolError(unexpectedMediaCode)
        throw new TruncatedStreamError()
      }
    } catch (error) {
      const aborted = controller.signal.aborted
      const idleCode = aborted ? undefined : responseIdleTimeoutCode(error)
      const providerFailure = !aborted && error instanceof ProviderResponseError ? error : undefined
      const isProtocol = !aborted && !providerFailure && (error instanceof ProtocolError || error instanceof SyntaxError || error instanceof TruncatedStreamError)
      const kind: ModelFailure['kind'] = aborted ? 'aborted' : idleCode ? 'timeout' : providerFailure?.failure?.kind ?? (providerFailure ? 'server' : isProtocol ? 'protocol' : 'transport')
      if (kind === 'protocol' && error instanceof Error && this.options.onProtocolError) {
        const report = this.options.onProtocolError
        void Promise.resolve().then(() => report(error)).catch(() => undefined)
      }
      const code = aborted ? 'chatgpt-aborted'
        : idleCode ?? providerFailure?.code
          ?? (isProtocol ? (error instanceof ProtocolError ? error.code : error instanceof TruncatedStreamError ? 'chatgpt-stream-truncated' : 'chatgpt-protocol-mismatch')
            : 'chatgpt-transport')
      // A server error alone does not establish that generation was refused.
      const rejection = !sawFramedEvent && kind !== 'server' && providerFailure?.code === 'chatgpt-provider-sse-error'
        ? providerFailure.failure : undefined
      const outcome = rejection ? 'rejected' : attempted ? 'unknown' : 'not-sent'
      const filtered = providerFailure?.incompleteReason === 'content_filter'
      const problem = aborted ? '任务已停止，模型请求被撤销'
        : idleCode ? '长时间未收到网络数据，连接已结束'
        : providerFailure ? '响应未完成'
        : error instanceof TruncatedStreamError ? '响应流在完成前结束'
        : kind === 'protocol' ? '响应格式无法解析' : '未取得完整结果'
      const message = filtered ? `${providerLabel} 因内容过滤未完成回复。请核对已有内容，调整要求后再发送。`
        : rejection ? rejection.message
        : attempted ? `${providerLabel} ${problem}，结果未知，未自动重发。请先核对已完成的操作。`
        : `${providerLabel} 请求未发送。`
      yield event({ type: 'response.failed', ...(outputEnded || endedText.size > 0 ? { outputEnded: true as const }
        : commentary.size ? { interruptedText: preview.filter(part => !commentary.has(part.index)).map(part => part.text).join('') } : {}),
        failure: { ...(providerFailure?.failure ?? {}), ...(providerRequestId ? { providerRequestId } : {}),
        ...(filtered ? { providerCode: 'content_filter' } : {}),
        ...(providerFailure ? { httpStatus: 200 } : {}), outcome, kind, code: providerFailure?.failure?.code ?? failureCode(code), message,
        ...((kind === 'transport' || kind === 'timeout') ? { transport: { ...transportDiagnostic(error, response, response?.status),
          ...(timing.lastBodyReadAt !== undefined && { bodyIdleMs: Math.max(0, now() - timing.lastBodyReadAt) }),
          ...(lastEventType ? { lastEventType } : {}) } } : {}) } })
    } finally {
      options.signal?.removeEventListener('abort', abort); controller.abort()
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined)
    }
  }
}

/** Direct ChatGPT Responses transport. No Codex process, interactive login or alternate billing route. */
export class ChatGPTResponsesProvider extends ResponsesProvider {
  constructor(options: ChatGPTResponsesProviderOptions) { super(options, 'chatgpt-responses') }
}

/** Public Responses uses the selected API key or plan login, without billing fallback. */
export class OpenAIResponsesProvider extends ResponsesProvider {
  constructor(options: OpenAIResponsesProviderOptions) { super(options, 'openai-responses') }
}
