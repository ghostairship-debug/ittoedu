import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createSearchRouter } from '../network/searchService'
import { freezeSearchSelection } from '../network/SearchRouter'
import { WebResearchService } from '../network/WebResearchService'
import { executionSettingsRequestSchema, executionSettingsRolesSchema, type ChatGPTUsage, type DiscoveredModel, type DiscoveredModels,
  type DiscoveredReasoningEffort } from '../../../shared/workbench/executionSettingsDesktop'
import { ExecutionSettingsError, ExecutionSettingsStore, profileUpdateSchema } from './ExecutionSettingsStore'
import { kokoroInstallationActionSchema, localSpeechPreviewSchema } from '../../../shared/workbench/speechSettings'
import { createElectronCredentialEncryption } from './providerCredentials'
import { DesktopOperationError } from '../../errors'
import { OAuthDesktopService } from './OAuthDesktopService'
import { ChatGPTOAuthError, type OAuthResolveOptions } from './ChatGPTOAuthClient'
import type { ModelConnectionSnapshot } from '../../../shared/workbench/modelProvider'
import { isOpenAIPlanConnection } from '../../../shared/workbench/modelRouting'
import { supportsChatGPTOAuthImages } from '../../../shared/workbench/images'
import type { ModelProvider } from '../../../shared/workbench/modelProvider'
import type { ExecutionConnectionView } from '../../../shared/workbench/executionSettings'
import { OpenAIChatProvider } from './OpenAIChatProvider'
import { ChatGPTResponsesProvider, OpenAIResponsesProvider, CHATGPT_RESPONSES_BASE_URL, refreshRejectedCodexToken } from './ChatGPTResponsesProvider'
import { AnthropicMessagesProvider } from './AnthropicMessagesProvider'
import { routeModelProviders } from './ModelProviderRouter'
import { ModelCapabilityProbe } from './ModelCapabilityProbe'
import { diagnosticLog } from '../../diagnosticLog'
import { desktopSpeech } from '../media/LocalSpeech'
import { CodexAppServerClient } from '../execution/executors/CodexAppServerClient'
import { isObject } from '../execution/executors/types'

const desktopRequestSchema = executionSettingsRequestSchema.or(z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set-codex-sound-default'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('local-speech-voices') }),
  z.strictObject({ type: z.literal('kokoro-installation'), action: kokoroInstallationActionSchema }),
  z.strictObject({ type: z.literal('preview-local-speech'), input: localSpeechPreviewSchema }),
  z.strictObject({ type: z.literal('save-profile'), input: profileUpdateSchema.extend({ roles: executionSettingsRolesSchema }) }),
]))

const actualModelId = /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/
const modelCatalogFreshnessMs = 60 * 60 * 1000
const reasoningEfforts = new Set<DiscoveredReasoningEffort>(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined
function catalogText(value: unknown, secret: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text && !/[\x00-\x1f\x7f]/.test(text) && !text.includes(secret) ? text : undefined
}
function catalogEffort(value: unknown): DiscoveredReasoningEffort | undefined {
  return typeof value === 'string' && reasoningEfforts.has(value as DiscoveredReasoningEffort) ? value as DiscoveredReasoningEffort : undefined
}
function parseDiscoveredModel(value: unknown, isOAuth: boolean, secret: string): DiscoveredModel | undefined {
  const item = record(value)
  if (!item) return undefined
  const id = catalogText(isOAuth ? item.slug : item.id, secret)
  if (!id) return undefined
  const displayName = catalogText(item.display_name ?? item.displayName ?? item.name, secret)
  const description = catalogText(item.description, secret)
  const model: DiscoveredModel = { id, ...(displayName ? { displayName } : {}), ...(description ? { description } : {}) }
  const apiEffort = record(item.effort)
  const supportedEfforts = item.supported_reasoning_efforts ?? item.supported_reasoning_levels ?? apiEffort?.supported_levels
  const declaredDefault = item.default_reasoning_effort ?? apiEffort?.default_level
  if (Array.isArray(supportedEfforts)) {
    const choices = new Map<DiscoveredReasoningEffort, { effort: DiscoveredReasoningEffort; description?: string }>()
    for (const raw of supportedEfforts) {
      const option = record(raw)
      const effort = catalogEffort(option?.reasoning_effort ?? option?.effort ?? raw)
      if (!effort || choices.has(effort)) continue
      const note = catalogText(option?.description, secret)
      choices.set(effort, { effort, ...(note ? { description: note } : {}) })
    }
    // An explicit empty list is meaningful: it overrides documented defaults.
    model.reasoningEfforts = [...choices.values()]
    if (choices.size) {
      const defaultEffort = catalogEffort(declaredDefault)
      if (defaultEffort && choices.has(defaultEffort)) model.defaultReasoningEffort = defaultEffort
    }
  }
  return model
}
const probeMessages: Readonly<Record<string, string>> = {
  'probe-vision-observed': '模型正确识别了随机三格图片的颜色与形状顺序。',
  'probe-answer-mismatch': '随机三格图片挑战未通过；视觉能力仍为未知。响应格式或答案与挑战不匹配。',
  'probe-tool-observed': '模型返回了参数完整的指定工具调用。',
  'probe-tool-missing': '模型未返回参数完整的指定工具调用；工具能力仍为未知。',
}

/** OAuth codes are host-owned, but response text and arbitrary error messages
 * never cross this settings boundary. Keep recovery specific without exposing credentials. */
function oauthSettingsFailure(error: ChatGPTOAuthError): { code: string; message: string; suggestion: string } {
  const retained = '原连接和模型设置已保留。'
  const http = /^http-([45][0-9]{2})$/.exec(error.code)
  if (http && (error.httpStatus === undefined || error.httpStatus === Number(http[1]))) {
    const status = Number(http[1])
    const machine=error.machineError
    if(error.phase==='refresh'&&machine&&machine!=='unknown_oauth_error'){
      const revoked=['invalid_grant','refresh_token_reused','refresh_token_expired','refresh_token_invalidated'].includes(machine)
      const client=['invalid_client','unauthorized_client','unsupported_grant_type','invalid_request'].includes(machine)
      return {code:'oauth-'+machine,message:'既有 ChatGPT 授权刷新失败（HTTP '+status+'，'+machine+'）；'+retained,
        suggestion:revoked?'服务端已拒绝这份刷新凭据。请由作者在原连接中重新授权；软件未重置或切换账号。':client?'请先核对客户端配置、授权合同与实际凭据所属连接；不要仅凭状态码要求用户重新登录。':'请保留当前授权，按服务端错误类型检查后重试。'}
    }
    const rejected = [400, 401, 403].includes(status)
    return { code: `oauth-http-${status}`, message: `${rejected ? 'ChatGPT 登录凭据刷新被服务拒绝' : status === 429
      ? 'ChatGPT 登录服务当前限流' : 'ChatGPT 登录服务暂时无法完成请求'}（HTTP ${status}）；${retained}`,
      suggestion: rejected ? '本次未取得足够的服务端错误分类，请先核对凭据所属连接与刷新配置，再决定是否重新授权。' : '请检查网络连接并稍后重试读取模型目录。' }
  }
  let message: string, suggestion: string
  switch (error.code) {
    case 'credential-revoked-or-mismatched':
      message = '此 ChatGPT 连接的登录凭据不可用或与当前账号不匹配。'; suggestion = '请在该连接中重新登录 ChatGPT。'; break
    case 'account-mismatch':
    case 'account-identity-missing':
      message = 'ChatGPT 返回的账号身份无法与当前连接核对。'; suggestion = '请使用该连接对应的账号重新登录 ChatGPT。'; break
    case 'credential-changed-during-refresh':
    case 'credential-changed-during-login':
    case 'concurrent-credential-update':
      message = 'ChatGPT 登录凭据在处理期间已改变，本次操作未继续。'; suggestion = '请刷新连接设置后重试读取模型目录。'; break
    case 'request-failed':
      message = 'ChatGPT 登录凭据更新请求未完成。'; suggestion = '请检查网络连接后重试读取模型目录。'; break
    case 'cancelled-or-timeout':
      message = 'ChatGPT 登录凭据更新被取消或等待超时。'; suggestion = '请检查网络连接后重试读取模型目录。'; break
    case 'invalid-token-response':
    case 'empty-token-response':
    case 'token-response-too-large':
      message = 'ChatGPT 登录服务返回的凭据响应无效。'; suggestion = '请稍后重试；如持续失败，请在该连接中重新登录 ChatGPT。'; break
    case 'wrong-connection-protocol':
    case 'invalid-configuration':
    case 'invalid-target':
      message = '当前连接的 ChatGPT 登录配置无效。'; suggestion = '请在连接设置中检查 ChatGPT 登录连接后重试。'; break
    default:
      return { code: 'oauth-operation-failed', message: `ChatGPT 登录操作未完成。${retained}`,
        suggestion: '请重试；如持续失败，请在该连接中重新登录 ChatGPT。' }
  }
  return { code: `oauth-${error.code}`, message: `${message}${retained}`, suggestion }
}

/** No credential reads or arbitrary provider request endpoint are exposed to the renderer. */
export class ExecutionSettingsDesktopService {
  private readonly catalogRequests = new Map<string, Promise<DiscoveredModels>>()
  constructor(private readonly store: ExecutionSettingsStore, private readonly transport: typeof fetch = fetch,
    private readonly oauth?: OAuthDesktopService, private readonly clientVersion = '1.0.0') {}
  async operate(raw: unknown) {
    try {
      const parsed = desktopRequestSchema.safeParse(raw)
      if (!parsed.success) throw new ExecutionSettingsError('invalid-settings-request', '连接设置请求无效，未修改配置。')
      const input = parsed.data
      switch (input.type) {
        case 'read': return await this.store.read({ includeAccountEmails: true })
        case 'set-codex-sound-default': return await this.store.setCodexSoundDefault(input.enabled)
        case 'local-speech-voices': return await desktopSpeech.inventory()
        case 'kokoro-installation': {
          try { return await desktopSpeech.kokoroInstallation(input.action) }
          catch {
            throw new DesktopOperationError('kokoro-installation-failed', '本机语音包操作未完成',
              '无法确认 Kokoro 语音包的安装状态。', '请重新打开配音设置查看进度。')
          }
        }
        case 'preview-local-speech': {
          try { return await desktopSpeech.preview(input.input) }
          catch (error) {
            throw new DesktopOperationError('local-speech-failed', '本机试听未完成',
              error instanceof Error ? error.message : '本机声库未返回录音。', '请检查本机声库或切换声音后重试。')
          }
        }
        case 'chatgpt-usage': return await this.chatGPTUsage(input.id, input.revision)
        case 'test-search': {
          const credentialResolver = (connection: Readonly<ModelConnectionSnapshot>) => this.store.resolveCredential(connection)
          const provider = this.provider()
          const search = createSearchRouter({ provider, credential: credentialResolver, fetch: this.transport, observeCapability: (selection, status, actualModel) => this.store.recordNativeSearchCapability(selection, status, actualModel) })
          const web = new WebResearchService({ searchProvider: search }), runId = randomUUID()
          const view = await this.store.read()
          const mainRole = view.profile.roles.conversation
          const mainConnection = view.connections.find(entry => entry.connection.id === mainRole?.connectionId && entry.hasCredential && !entry.revoked)?.connection
          const mainSelection = mainRole && mainConnection ? { connection: mainConnection, model: mainRole.model, ...(mainRole.parameters ? { parameters: mainRole.parameters } : {}) } : undefined
          search.beginRun(runId, freezeSearchSelection(view, mainSelection))
          web.beginRun(runId)
          try { return await web.search({ runId, query: input.query, limit: 3 }) }
          finally { search.endRun(runId); await web.stopRun(runId) }
        }
        case 'save-connection': return await this.store.saveConnection({ ...input.input, connection: { ...input.input.connection,
          capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } } })
        case 'save-profile': return await this.store.saveProfile(input.input)
        case 'set-model-favorite': return await this.store.setModelFavorite(input.input)
        case 'revoke-connection': return this.oauth ? await this.oauth.revokeConnection(input.id) : await this.store.revokeConnection(input.id)
        case 'discover-models': return await this.discoverModels(input.id, input.revision, input.mode)
        case 'known-models': return await this.store.modelKnowledge.knownModels()
        case 'probe-capabilities': return await this.probeCapabilities(input)
        case 'oauth-login-start': return await this.requireOAuth().start(input.id, input.revision)
        case 'oauth-login-status': {
          const status = this.requireOAuth().status(input.loginId)
          if (status.status !== 'connected') return status
          try {
            const catalog = await this.discoverModels(status.connection.connection.id, status.connection.connection.revision)
            await this.store.applyOAuthModelDefaults(catalog.connectionId, catalog.connectionRevision, catalog.models, { fillEmpty: true })
            return status
          } catch (error) {
            const oauthFailure = error instanceof ChatGPTOAuthError ? oauthSettingsFailure(error) : undefined
            return { ...status, modelDirectoryError: error instanceof ExecutionSettingsError ? error.message
              : oauthFailure ? `${oauthFailure.message}${oauthFailure.suggestion}`
                : '模型目录暂不可读取，请检查网络连接后重试目录。账号登录已保留。' }
          }
        }
        case 'oauth-login-cancel': return await this.requireOAuth().cancel(input.loginId)
      }
    } catch (error) {
      if (error instanceof DesktopOperationError) throw error
      if (error instanceof ChatGPTOAuthError) {
        const failure = oauthSettingsFailure(error)
        throw new DesktopOperationError(failure.code, 'ChatGPT 登录状态未就绪', failure.message, failure.suggestion)
      }
      const known = error instanceof ExecutionSettingsError
      throw new DesktopOperationError(known ? error.code : 'execution-settings-failed', '模型连接设置未完成',
        known ? error.message : '无法完成模型连接设置，已保留原配置。', '请检查当前连接或系统安全存储后重试。')
    }
  }
  private requireOAuth(): OAuthDesktopService {
    if (!this.oauth) throw new ExecutionSettingsError('oauth-service-unavailable', '当前环境无法打开 ChatGPT 登录，请使用桌面应用。')
    return this.oauth
  }
  private provider(onCredential?: (secret: string) => void): ModelProvider {
    const chat = new OpenAIChatProvider({ credentialResolver: async connection => {
      const secret = await this.store.resolveCredential(connection)
      onCredential?.(secret)
      return secret
    }, fetch: this.transport,
      onTransportDiagnostic: diagnostic => diagnosticLog.append({ source: 'main', message: 'OpenAI Chat transport failure', details: {
        chatTransportPhase: diagnostic.phase, chatTransportClass: diagnostic.errorClass,
        chatHttpResponseReceived: diagnostic.httpResponseReceived,
        ...(diagnostic.errorCode ? { code: diagnostic.errorCode } : {}),
        ...(diagnostic.httpStatus !== undefined ? { httpStatus: diagnostic.httpStatus } : {}),
      } }),
      onProtocolShape: shape => diagnosticLog.append({ source: 'main', message: 'OpenAI Chat tool fragment protocol', details: {
        chatToolCode: shape.code, chatToolType: shape.type, chatToolIndex: shape.index, chatToolHasFunction: shape.hasFunction } }) })
    const oauthCredentialResolver = async (connection: Readonly<ModelConnectionSnapshot>, options?: OAuthResolveOptions) => {
      const credential = await this.requireOAuth().resolveCredential(connection, options)
      onCredential?.(credential.accessToken)
      return credential
    }
    const oauth = new ChatGPTResponsesProvider({ credentialResolver: oauthCredentialResolver, fetch: this.transport,
      onProtocolError: error => diagnosticLog.append({ source: 'main', message: 'ChatGPT 协议解析失败', stack: error.stack }) })
    const apiCredential = async (connection: Readonly<ModelConnectionSnapshot>) => {
      const secret = await this.store.resolveCredential(connection); onCredential?.(secret); return secret
    }
    return routeModelProviders({ 'openai-chat': chat, 'chatgpt-responses': oauth,
      'openai-responses': new OpenAIResponsesProvider({ credentialResolver: apiCredential, oauthCredentialResolver, fetch: this.transport }),
      'anthropic-messages': new AnthropicMessagesProvider({ credentialResolver: apiCredential, fetch: this.transport }) })
  }
  private async probeCapabilities(input: Extract<ReturnType<typeof executionSettingsRequestSchema.parse>, { type: 'probe-capabilities' }>) {
    const selection = await this.store.snapshot(input.role)
    if (selection.profileRevision !== input.expectedProfileRevision) throw new ExecutionSettingsError('stale-profile', '模型角色配置已改变，请刷新设置后重新验证。')
    const usedSecrets = new Set<string>()
    try {
      const result = await new ModelCapabilityProbe({ provider: this.provider(secret => { usedSecrets.add(secret) }) }).probe(selection, input.checks)
      // Provider metadata and failure text are untrusted. Keep model IDs that
      // look like IDs, but never persist a value echoing the credential used.
      const safeModel = (value?: string) => value && actualModelId.test(value)
        && ![...usedSecrets].some(secret => secret && value.includes(secret)) ? value : undefined
      const outcomes = result.outcomes.map(outcome => {
        const { actualModel, ...fields } = outcome
        const code = /^[a-z][a-z0-9-]{0,63}$/.test(fields.code)
          && ![...usedSecrets].some(secret => secret && fields.code.includes(secret)) ? fields.code : 'probe-failed'
        const status = fields.status
        const message = probeMessages[code]
          ?? (/^http-[1-5][0-9]{2}$/.test(code) ? `模型服务返回 HTTP ${code.slice(5)}；能力仍为未知。`
            : status === 'unsupported' ? '所选模型未支持此次能力验证。' : '能力验证未完整结束；能力仍为未知。')
        const safe = safeModel(actualModel)
        return { ...fields, code, message, ...(safe ? { actualModel: safe } : {}) }
      })
      const facts: typeof result.facts = {}
      for (const capability of ['tools', 'vision'] as const) {
        const fact = result.facts[capability]
        if (!fact) continue
        const { actualModel, ...fields } = fact, safe = safeModel(actualModel)
        facts[capability] = { ...fields, ...(safe ? { actualModel: safe } : {}) }
      }
      return this.store.recordCapabilityProbe(selection, { ...result, outcomes, facts })
    } finally { usedSecrets.clear() }
  }
  private async chatGPTUsage(id: string, revision: number): Promise<ChatGPTUsage> {
    const entry = (await this.store.read()).connections.find(item => item.connection.id === id)
    if (!entry || entry.connection.revision !== revision || !entry.hasCredential || entry.revoked || !supportsChatGPTOAuthImages(entry.connection))
      throw new ExecutionSettingsError('chatgpt-usage-unavailable', '请使用当前已登录的 ChatGPT 连接查询额度。')
    const { connection } = entry
    const oauth = this.requireOAuth()
    const signal = AbortSignal.timeout(15_000)
    const credential = await oauth.resolveCredential(connection, { signal })
    const send = (token: string) => this.transport('https://chatgpt.com/backend-api/wham/usage', {
      method: 'GET', signal, redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'chatgpt-account-id': credential.accountId, Accept: 'application/json' },
    })
    let response = await send(credential.accessToken)
    if (response.status === 401) {
      const refreshed = await refreshRejectedCodexToken(response, connection, credential,
        options => oauth.resolveCredential(connection, options), signal)
      if (refreshed) response = await send(refreshed)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new ExecutionSettingsError('chatgpt-usage-http', `ChatGPT 额度查询返回 HTTP ${response.status}，仍可切换账号。`)
    }
    // The primary window can be weekly. Keep the actual durations and expose no billing or identity fields.
    const limits = record(record(await response.json())?.rate_limit)
    const windows: ChatGPTUsage['windows'] = []
    for (const raw of [limits?.primary_window, limits?.secondary_window]) {
      const window = record(raw)
      const seconds = window?.limit_window_seconds, usedPercent = window?.used_percent, resetsAt = window?.reset_at
      if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0 ||
        typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) continue
      windows.push({ seconds, usedPercent, ...(typeof resetsAt === 'number' && Number.isSafeInteger(resetsAt) && resetsAt > 0 ? { resetsAt } : {}) })
    }
    if (!windows.length) throw new ExecutionSettingsError('chatgpt-usage-missing', 'ChatGPT 未返回可显示的额度信息。')
    return { windows }
  }
  private async discoverModels(id: string, revision: number, mode?: 'auto'): Promise<DiscoveredModels> {
    const current = (await this.store.read()).connections.find(entry => entry.connection.id === id)
    if (!current || current.connection.revision !== revision) throw new ExecutionSettingsError('stale-connection', '连接配置已改变，请刷新后读取模型目录。')
    if (!current.hasCredential || current.revoked) throw new ExecutionSettingsError('credential-revoked', '连接凭据不可用或已撤销。')
    const isOAuth = current.connection.auth.kind === 'oauth'
    if (isOAuth && !isOpenAIPlanConnection(current.connection) && (current.connection.protocol !== 'chatgpt-responses' || current.connection.provider !== 'openai'
      || current.connection.baseURL !== CHATGPT_RESPONSES_BASE_URL || !/^[0-9][A-Za-z0-9.+-]{0,63}$/.test(this.clientVersion)))
      throw new ExecutionSettingsError('invalid-oauth-connection', 'ChatGPT 模型目录需要正式登录的连接。')
    const key = `${id}:${revision}`
    const pending = this.catalogRequests.get(key)
    if (pending) return pending
    if (mode === 'auto') {
      const cached = await this.store.cachedModelCatalog(id, revision)
      const refreshing = this.catalogRequests.get(key)
      if (refreshing) return refreshing
      const age = cached ? Date.now() - Date.parse(cached.checkedAt) : Infinity
      if (cached?.models.length && age >= 0 && age < modelCatalogFreshnessMs)
        return { ...cached, models: await this.store.modelKnowledge.enrich(current.connection, cached.models) }
    }
    const request = this.fetchModelCatalog(current, isOAuth).finally(() => this.catalogRequests.delete(key))
    this.catalogRequests.set(key, request)
    return request
  }
  private async fetchModelCatalog(current: ExecutionConnectionView, isOAuth: boolean): Promise<DiscoveredModels> {
    const { id, revision } = current.connection
    const credential = isOAuth ? await this.requireOAuth().resolveCredential(current.connection) : await this.store.resolveCredential(current.connection)
    let secret = typeof credential === 'string' ? credential : credential.accessToken
    const plan = isOpenAIPlanConnection(current.connection)
    const accountId = typeof credential === 'string' || plan ? undefined : credential.accountId
    const nativeAnthropic = current.connection.protocol === 'anthropic-messages'
    const base = current.connection.baseURL.replace(/\/+$/, '')
    const root = nativeAnthropic && !/\/v1$/.test(base) ? `${base}/v1` : base
    const endpoint = `${root}/models${isOAuth && !plan ? `?client_version=${encodeURIComponent(this.clientVersion)}` : ''}`
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const activity = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(), 15_000) }
    activity()
    let response: Response | undefined
    try {
      const send = () => this.transport(endpoint, {
        headers: { ...(nativeAnthropic ? { 'x-api-key': secret, 'anthropic-version': '2023-06-01' }
          : { Authorization: `Bearer ${secret}` }), Accept: 'application/json', ...(accountId ? { 'chatgpt-account-id': accountId } : {}) },
        signal: abort.signal, redirect: 'error',
      })
      response = await send()
      if (response.status === 401) {
        const token = await refreshRejectedCodexToken(response, current.connection, credential,
          options => this.requireOAuth().resolveCredential(current.connection, options), abort.signal)
        if (token) {
          secret = token
          activity()
          response = await send()
        }
      }
      activity()
      if (!response.ok) throw new ExecutionSettingsError('model-discovery-http', `模型目录请求返回 HTTP ${response.status}；未切换连接。`)
      if (!response.body) throw new ExecutionSettingsError('model-discovery-invalid', '模型服务没有返回可读取的目录。')
      const reader = response.body.getReader(), chunks: Uint8Array[] = []
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          if (chunk.value.byteLength) activity()
          chunks.push(chunk.value)
        }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
      let models: DiscoveredModel[]
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { data?: unknown; models?: unknown }
        const entries = isOAuth ? payload.models : payload.data
        if (!Array.isArray(entries)) throw new Error()
        const found = new Map<string, DiscoveredModel>()
        for (const item of entries) {
          if (plan && record(item)?.visibility !== 'list') continue
          const model = parseDiscoveredModel(item, isOAuth, secret)
          if (!model) throw new Error()
          if (!found.has(model.id)) found.set(model.id, model)
        }
        models = [...found.values()]
        if (!plan) models.sort((left, right) => left.id.localeCompare(right.id))
      } catch { throw new ExecutionSettingsError('model-discovery-invalid', '模型目录格式无效；连接能力仍未验证。') }
      if (models.length === 0) throw new ExecutionSettingsError('model-discovery-empty',
        '服务返回了空模型目录。请重试目录；若仍为空，请检查该账号的订阅权限与网络连接。已有模型选择已保留。')
      const latest = (await this.store.read()).connections.find(entry => entry.connection.id === id)
      if (!latest || latest.connection.revision !== revision || !latest.hasCredential) throw new ExecutionSettingsError('stale-discovery', '读取期间连接已改变或撤销，请重新读取。')
      const result: DiscoveredModels = { connectionId: id, connectionRevision: revision, models,
        capabilitiesVerified: false, source: 'live', checkedAt: new Date().toISOString() }
      await this.store.recordModelCatalog(result)
      return { ...result, models: await this.store.modelKnowledge.enrich(current.connection, models) }
    } catch (error) {
      if (error instanceof ChatGPTOAuthError) throw error
      if (!(error instanceof ExecutionSettingsError) || error.code === 'model-discovery-http' && response && (response.status === 429 || response.status >= 500)) {
        const cached = await this.store.cachedModelCatalog(id, revision)
        if (cached?.models.length) return { ...cached, models: await this.store.modelKnowledge.enrich(current.connection, cached.models) }
      }
      if (error instanceof ExecutionSettingsError) throw error
      const cause = error instanceof Error ? error.cause as { code?: unknown } | undefined : undefined
      const code = typeof cause?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(cause.code) ? `（${cause.code}）` : ''
      throw new ExecutionSettingsError('model-discovery-failed', abort.signal.aborted
        ? '模型目录请求超时（15 秒），请检查网络或代理后重试。账号和已有选择已保留。'
        : `模型目录网络连接失败${code}，请检查网络或代理后重试。账号和已有选择已保留。`)
    } finally {
      clearTimeout(timer); abort.abort()
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined)
    }
  }
}

let singleton: Promise<ExecutionSettingsStore> | undefined
let oauthSingleton: Promise<OAuthDesktopService> | undefined
let desktopService: Promise<ExecutionSettingsDesktopService> | undefined

// Settings are read several times per task. Share only the sign-in bit, never
// account details or credentials. Sound rechecks the account on submission.
let loginCheck: { until: number; value: Promise<boolean> } | undefined
async function readLocalCodexAuthBit(): Promise<boolean | undefined> {
  const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!isObject(parsed)) return undefined
    const tokens = isObject(parsed.tokens) ? parsed.tokens : undefined
    const hasTokens = typeof tokens?.access_token === 'string' && tokens.access_token.length > 0
      || typeof tokens?.refresh_token === 'string' && tokens.refresh_token.length > 0
    if (parsed.auth_mode === 'chatgpt') return hasTokens
    if (typeof parsed.auth_mode === 'string') return false
    return hasTokens ? true : undefined
  } catch { return undefined }
}
export async function localCodexLoggedIn() {
  if (loginCheck && loginCheck.until > Date.now()) return loginCheck.value
  const value = (async () => {
    const fast = await readLocalCodexAuthBit()
    if (fast !== undefined) return fast
    const client = new CodexAppServerClient()
    const timeout = setTimeout(() => client.dispose(), 10_000)
    try {
      await client.initialize()
      const { account } = await client.request('account/read', { refreshToken: false })
      return isObject(account) && account.type === 'chatgpt'
    } catch { return false }
    finally { clearTimeout(timeout); client.dispose() }
  })()
  loginCheck = { until: Date.now() + 30_000, value }
  return value
}
/** Shared by Engine and settings UI. No test connection or environment credential is installed. */
export function executionSettingsStore(): Promise<ExecutionSettingsStore> {
  return singleton ??= (async () => {
    const { app } = await import('electron')
    await app.whenReady()
    return new ExecutionSettingsStore({ directory: path.join(app.getPath('userData'), 'workbench-v2', 'settings'),
      encryption: await createElectronCredentialEncryption(), codexLoggedIn: localCodexLoggedIn })
  })().catch(error => { singleton = undefined; throw error })
}
export async function operateExecutionSettings(raw: unknown) {
  // Model-directory protocol compatibility is independent of the workbench's package version.
  const service = desktopService ??= Promise.all([executionSettingsStore(), executionOAuthService()])
    .then(([store, oauth]) => new ExecutionSettingsDesktopService(store, fetch, oauth))
    .catch(error => { desktopService = undefined; throw error })
  return (await service).operate(raw)
}
export function executionOAuthService(): Promise<OAuthDesktopService> {
  return oauthSingleton ??= (async () => {
    const { shell } = await import('electron')
    return new OAuthDesktopService({ store: await executionSettingsStore(), openExternal: async url => {
      const parsed = new URL(url)
      if (parsed.origin !== 'https://auth.openai.com' || !['/oauth/authorize', '/api/accounts/authorize'].includes(parsed.pathname)) throw new ExecutionSettingsError('invalid-login-url', '登录地址无效。')
      await shell.openExternal(url)
    } })
  })().catch(error => { oauthSingleton = undefined; throw error })
}
/** Engine uses the same frozen connection and encrypted store as the settings login UI. */
export async function resolveOAuthCredential(connection: Readonly<ModelConnectionSnapshot>, options?: OAuthResolveOptions): Promise<{ accessToken: string; accountId: string }> {
  return (await executionOAuthService()).resolveCredential(connection, options)
}
