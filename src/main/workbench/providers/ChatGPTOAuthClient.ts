import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from 'node:crypto'
import type { ModelConnectionSnapshot } from '../../../shared/workbench/modelProvider'
import { isOpenAIPlanConnection, OPENAI_PLAN_BASE_URL } from '../../../shared/workbench/modelRouting'

export interface OAuthCredentialTarget {
  credentialRef: string; connectionId: string; revision: number; expectedAccountId?: string
  plan?: { hostId: string; clientId?: string }
}
export interface ChatGPTOAuthCredential {
  connectionId: string; revision: number; accountId: string; accessToken: string; refreshToken: string; expiresAt: number
  accountEmail?: string
  plan?: { hostId: string; clientId: string }
}
export interface OAuthResolveOptions { signal?: AbortSignal; rejectedAccessToken?: string }
type PlanIdentity = Required<Pick<ChatGPTOAuthCredential, 'accountId' | 'plan'>>
export interface OAuthSecureEntry { version: number; credential: ChatGPTOAuthCredential | null }
/** Main-only port. Implementations must encrypt durable data, retain tombstone versions and serialize leases across all instances. */
export interface ChatGPTOAuthSecurePersistence {
  read(credentialRef: string): Promise<OAuthSecureEntry>
  compareAndSet(credentialRef: string, expectedVersion: number, credential: ChatGPTOAuthCredential | null): Promise<boolean>
  withLease<T>(credentialRef: string, operation: () => Promise<T>): Promise<T>
}
export interface ChatGPTOAuthSummary { credentialRef: string; connectionId: string; revision: number; accountId: string; expiresAt: number }
export interface ChatGPTOAuthClientOptions {
  /** Explicit integration parameters. No client ID, account or secret is imported from another application. */
  clientId: string
  redirectURI: string
  originator: string
  persistence: ChatGPTOAuthSecurePersistence
  fetch?: typeof fetch
  now?: () => number
  timeoutMs?: number
  refreshMarginMs?: number
}
export type OAuthFailurePhase='refresh'|'authorization-code'|'device-code'|'device-poll'
export type OAuthMachineError='invalid_request'|'invalid_client'|'invalid_grant'|'unauthorized_client'|'unsupported_grant_type'|'invalid_scope'|'access_denied'|'authorization_pending'|'slow_down'|'expired_token'|'server_error'|'temporarily_unavailable'|'refresh_token_reused'|'refresh_token_expired'|'refresh_token_invalidated'|'unknown_oauth_error'
const machineCodes=new Set<OAuthMachineError>(['invalid_request','invalid_client','invalid_grant','unauthorized_client','unsupported_grant_type','invalid_scope','access_denied','authorization_pending','slow_down','expired_token','server_error','temporarily_unavailable','refresh_token_reused','refresh_token_expired','refresh_token_invalidated'])
export class ChatGPTOAuthError extends Error {
 constructor(readonly code:string,readonly httpStatus?:number,readonly phase?:OAuthFailurePhase,readonly machineError?:OAuthMachineError){
  super('ChatGPT 登录操作未完成（'+[code,phase,machineError].filter(Boolean).join(' / ')+'）。');this.name='ChatGPTOAuthError'
 }
}
/** Parse only fixed machine codes. Provider descriptions, IDs and token-like unknown values never leave this function. */
export function oauthMachineError(value:unknown):OAuthMachineError {
 const record=value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined
 const raw=typeof record?.error==='string'?record.error:record?.error&&typeof record.error==='object'?(record.error as Record<string,unknown>).code:record?.code
 return typeof raw==='string'&&machineCodes.has(raw as OAuthMachineError)?raw as OAuthMachineError:'unknown_oauth_error'
}
const AUTH_ORIGIN = 'https://auth.openai.com'
const TOKEN_ENDPOINT = `${AUTH_ORIGIN}/oauth/token`
const PLAN_AUTH = `${AUTH_ORIGIN}/api/accounts`
const PLAN_REGISTRATION = 'dynamic_agent_client'
const PLAN_USAGE = 'chatgpt.tokens.use.direct'
const DEVICE_REDIRECT = `${AUTH_ORIGIN}/deviceauth/callback`
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\r\n]/.test(v)
type Pending = { target: OAuthCredentialTarget; version: number; exchanging?: boolean } & (
  | { kind: 'browser'; state: string; verifier: string; nonce: string }
  | { kind: 'device'; deviceAuthId: string; userCode: string; nextPollAt: number; intervalMs: number; expiresAt?: number }
)
function tokenClaims(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== 'string') return
  try {
    const payload: unknown = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'))
    if (object(payload)) return payload
  } catch { /* Never expose token fragments. */ }
}
/** Local display hint only. No token refresh or account matching uses this value. */
export function chatGPTDisplayEmail(token: unknown): string | undefined {
  const claims = tokenClaims(token), profile = claims?.['https://api.openai.com/profile']
  for (const value of [claims?.email, object(profile) && profile.email]) {
    if (nonempty(value) && /^[^@\s]+@[^@\s]+$/.test(value.trim())) return value.trim()
  }
}
function accountOf(accessToken: string): string {
  const auth = tokenClaims(accessToken)?.['https://api.openai.com/auth']
  if (object(auth) && nonempty(auth.chatgpt_account_id)) return auth.chatgpt_account_id
  throw new ChatGPTOAuthError('account-identity-missing')
}
function summary(ref: string, credential: ChatGPTOAuthCredential): ChatGPTOAuthSummary {
  return { credentialRef: ref, connectionId: credential.connectionId, revision: credential.revision, accountId: credential.accountId, expiresAt: credential.expiresAt }
}
function equal(left: string, right: string) { const a = Buffer.from(left), b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }

// The plan access token is opaque. Only the signed ID token identifies its owner.
function planSubject(idToken: unknown, jwks: Record<string, unknown>, clientId: string, nonce: string, now: number): string {
  try {
    if (!nonempty(idToken) || !Array.isArray(jwks.keys)) throw new Error()
    const parts = idToken.split('.')
    const decode = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    const header = decode(parts[0])
    if (parts.length !== 3 || !object(header) || header.alg !== 'RS256' || !nonempty(header.kid)) throw new Error()
    const keys = jwks.keys.filter(key => key?.kid === header.kid), key = keys[0]
    if (keys.length !== 1 || key.kty !== 'RSA' || key.alg && key.alg !== 'RS256' || key.use && key.use !== 'sig') throw new Error()
    const pub = createPublicKey({ key, format: 'jwk' })
    if (!verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), pub, Buffer.from(parts[2], 'base64url'))) throw new Error()
    const p = decode(parts[1]), time = now / 1000
    if (!object(p) || p.iss !== AUTH_ORIGIN || !(Array.isArray(p.aud) ? p.aud.includes(clientId) : p.aud === clientId)
      || p.azp !== undefined && p.azp !== clientId || !nonempty(p.sub) || p.nonce !== nonce
      || typeof p.exp !== 'number' || p.exp <= time || typeof p.iat !== 'number' || p.iat > time + 5
      || p.nbf !== undefined && (typeof p.nbf !== 'number' || p.nbf > time + 5)) throw new Error()
    return p.sub
  } catch { throw new ChatGPTOAuthError('invalid-id-token') }
}

/** Protocol client only: host owns browser/loopback callback UI and supplies its own encrypted persistence. */
export class ChatGPTOAuthClient {
  private readonly pending = new Map<string, Pending>()
  private readonly now: () => number
  constructor(private readonly options: ChatGPTOAuthClientOptions) {
    this.now = options.now ?? Date.now
    let callback: URL
    try { callback = new URL(options.redirectURI) } catch { throw new ChatGPTOAuthError('invalid-configuration') }
    if (!nonempty(options.clientId) || !nonempty(options.originator) || callback.protocol !== 'http:'
      || !['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname) || !callback.port
      || callback.username || callback.password || callback.search || callback.hash || callback.pathname !== '/auth/callback') throw new ChatGPTOAuthError('invalid-configuration')
  }
  private async newPending(target: OAuthCredentialTarget) {
    if (!nonempty(target.credentialRef) || !nonempty(target.connectionId) || !Number.isSafeInteger(target.revision) || target.revision < 0
      || target.expectedAccountId !== undefined && !nonempty(target.expectedAccountId)) throw new ChatGPTOAuthError('invalid-target')
    for (const [id, flow] of this.pending) if (flow.kind === 'device' && !flow.exchanging && flow.expiresAt !== undefined && flow.expiresAt <= this.now()) this.pending.delete(id)
    // A new ceremony supersedes the old ceremony for the same credential reference.
    for (const [id, flow] of this.pending) if (flow.target.credentialRef === target.credentialRef) this.pending.delete(id)
    const entry = await this.options.persistence.read(target.credentialRef)
    return { target: structuredClone(target), version: entry.version }
  }
  async beginAuthorization(target: OAuthCredentialTarget): Promise<{ loginId: string; authorizationURL: string }> {
    const base = await this.newPending(target), loginId = randomUUID()
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(32).toString('base64url')
    const { plan } = base.target
    if (plan && (!nonempty(plan.hostId) || new URL(this.options.redirectURI).hostname !== '127.0.0.1')) throw new ChatGPTOAuthError('invalid-configuration')
    const url = new URL(plan ? `${PLAN_AUTH}/authorize` : `${AUTH_ORIGIN}/oauth/authorize`)
    const intent = { response_type: 'code', redirect_uri: this.options.redirectURI, state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }
    const scope = 'openid profile email offline_access'
    const nonce = randomBytes(32).toString('base64url')
    url.search = new URLSearchParams(plan ? { ...intent, client_id: plan.clientId ?? PLAN_REGISTRATION, nonce,
      ext_agent_host_id: plan.hostId, scope: `${scope} resource.invoke ${PLAN_USAGE}`, resource: OPENAI_PLAN_BASE_URL }
      : { ...intent, client_id: this.options.clientId, scope, id_token_add_organizations: 'true',
        codex_cli_simplified_flow: 'true', originator: this.options.originator }).toString()
    if (plan && !plan.clientId) url.searchParams.set('agent_name_hint', '果铃工作台')
    this.pending.set(loginId, { ...base, kind: 'browser', verifier, state, nonce })
    return { loginId, authorizationURL: url.toString() }
  }
  cancel(loginId: string): void { this.pending.delete(loginId) }
  private getPending(loginId: string): Pending {
    const flow = this.pending.get(loginId)
    // After provider authorization, the exchanged token has its own expiry.
    if (!flow || flow.kind === 'device' && !flow.exchanging && flow.expiresAt !== undefined && flow.expiresAt <= this.now()) { this.pending.delete(loginId); throw new ChatGPTOAuthError('login-expired-or-cancelled') }
    return flow
  }
  async completeAuthorization(loginId: string, callbackURL: string, options: { signal?: AbortSignal } = {}): Promise<ChatGPTOAuthSummary> {
    const flow = this.getPending(loginId)
    if (flow.kind !== 'browser') throw new ChatGPTOAuthError('wrong-login-flow')
    if (flow.exchanging) throw new ChatGPTOAuthError('exchange-already-started')
    let url: URL
    try { url = new URL(callbackURL) } catch { throw new ChatGPTOAuthError('invalid-callback') }
    const expected = new URL(this.options.redirectURI)
    if (url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password || url.hash
      || url.searchParams.getAll('state').length !== 1 || !equal(url.searchParams.get('state') ?? '', flow.state)) throw new ChatGPTOAuthError('state-or-callback-mismatch')
    if (url.searchParams.has('error')) { this.cancel(loginId); throw new ChatGPTOAuthError('authorization-denied') }
    const code = url.searchParams.get('code')
    if (!nonempty(code) || url.searchParams.getAll('code').length !== 1) throw new ChatGPTOAuthError('authorization-code-missing')
    // Duplicate callbacks cannot spend a one-time code twice; cancellation still invalidates settlement.
    flow.exchanging = true
    try {
      const { plan } = flow.target
      const clientId = plan ? url.searchParams.get('client_id') ?? plan.clientId : this.options.clientId
      if (!nonempty(clientId) || plan && (clientId === PLAN_REGISTRATION || url.searchParams.getAll('client_id').length > 1
        || plan.clientId && clientId !== plan.clientId)) throw new ChatGPTOAuthError('invalid-plan-registration')
      const token = await this.tokenRequest({ grant_type: 'authorization_code', client_id: clientId, code,
        code_verifier: flow.verifier, redirect_uri: this.options.redirectURI }, options.signal, !!plan)
      if (!plan) return await this.persist(loginId, flow, token)
      const keys = await this.request(`${AUTH_ORIGIN}/.well-known/jwks.json`, undefined, false, options.signal)
      const accountId = planSubject(token.id_token, keys, clientId, flow.nonce, this.now())
      return await this.persist(loginId, flow, token, { plan: { hostId: plan.hostId, clientId }, accountId })
    } finally { if (this.pending.get(loginId) === flow) this.pending.delete(loginId) }
  }
  async beginDeviceAuthorization(target: OAuthCredentialTarget, options: { signal?: AbortSignal } = {}): Promise<{ loginId: string; verificationURL: string; userCode: string; expiresAt?: number; retryAfterMs: number }> {
    if (target.plan) throw new ChatGPTOAuthError('wrong-login-flow')
    const base = await this.newPending(target)
    const result = await this.request(`${AUTH_ORIGIN}/api/accounts/deviceauth/usercode`, { client_id: this.options.clientId }, false, options.signal)
    if (!nonempty(result.device_auth_id) || !nonempty(result.user_code)) throw new ChatGPTOAuthError('invalid-device-response')
    const interval = typeof result.interval === 'string' ? Number(result.interval) : result.interval
    const intervalMs = typeof interval === 'number' && Number.isFinite(interval) && interval > 0 ? interval * 1000 : 5000
    const expiresIn = typeof result.expires_in === 'string' ? Number(result.expires_in) : result.expires_in
    if (expiresIn !== undefined && (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)) throw new ChatGPTOAuthError('invalid-device-response')
    // Only the provider can declare device-code expiry; browser login has no local deadline.
    const expiresAt = expiresIn === undefined ? undefined : this.now() + expiresIn * 1000
    const loginId = randomUUID()
    this.pending.set(loginId, { ...base, kind: 'device', deviceAuthId: result.device_auth_id, userCode: result.user_code, intervalMs, nextPollAt: this.now() + intervalMs, ...(expiresAt === undefined ? {} : { expiresAt }) })
    return { loginId, verificationURL: `${AUTH_ORIGIN}/codex/device`, userCode: result.user_code, retryAfterMs: intervalMs, ...(expiresAt === undefined ? {} : { expiresAt }) }
  }
  /** One poll per call, never earlier than the server interval. Host stops polling on cancel/window close. */
  async pollDeviceAuthorization(loginId: string, options: { signal?: AbortSignal } = {}): Promise<{ status: 'pending'; retryAfterMs: number } | { status: 'complete'; account: ChatGPTOAuthSummary }> {
    const flow = this.getPending(loginId)
    if (flow.kind !== 'device') throw new ChatGPTOAuthError('wrong-login-flow')
    if (flow.exchanging) throw new ChatGPTOAuthError('exchange-already-started')
    if (flow.nextPollAt > this.now()) return { status: 'pending', retryAfterMs: flow.nextPollAt - this.now() }
    flow.nextPollAt = this.now() + flow.intervalMs
    let result: Record<string, unknown>
    try { result = await this.request(`${AUTH_ORIGIN}/api/accounts/deviceauth/token`, { device_auth_id: flow.deviceAuthId, user_code: flow.userCode }, false, options.signal) }
    catch (error) {
      if (error instanceof ChatGPTOAuthError && [403, 404].includes(error.httpStatus ?? 0)) return { status: 'pending', retryAfterMs: flow.intervalMs }
      throw error
    }
    if (this.pending.get(loginId) !== flow) throw new ChatGPTOAuthError('login-expired-or-cancelled')
    if (!nonempty(result.authorization_code) || !nonempty(result.code_verifier)) throw new ChatGPTOAuthError('invalid-device-authorization')
    flow.exchanging = true
    try {
      const token = await this.tokenRequest({ grant_type: 'authorization_code', client_id: this.options.clientId,
        code: result.authorization_code, code_verifier: result.code_verifier, redirect_uri: DEVICE_REDIRECT }, options.signal)
      return { status: 'complete', account: await this.persist(loginId, flow, token) }
    } finally { if (this.pending.get(loginId) === flow) this.pending.delete(loginId) }
  }
  private credential(target: OAuthCredentialTarget, token: Record<string, unknown>, previous?: ChatGPTOAuthCredential, identity?: PlanIdentity): ChatGPTOAuthCredential {
    const refreshToken = nonempty(token.refresh_token) ? token.refresh_token : previous?.refreshToken
    if (!nonempty(token.access_token) || !nonempty(refreshToken) || typeof token.expires_in !== 'number'
      || !Number.isFinite(token.expires_in) || token.expires_in <= 0 || token.expires_in > 365 * 24 * 3600) throw new ChatGPTOAuthError('invalid-token-response')
    if (identity) {
      if (!nonempty(token.token_type) || token.token_type.toLowerCase() !== 'bearer') throw new ChatGPTOAuthError('invalid-token-response')
      // Refresh without a scope retains the prior grant. A new grant must explicitly cover plan usage.
      if (!previous || token.scope !== undefined) {
        const scopes = nonempty(token.scope) ? token.scope.split(/\s+/) : []
        if (!scopes.includes(PLAN_USAGE) || !scopes.includes('resource.invoke')) throw new ChatGPTOAuthError('plan-usage-not-authorized')
      }
    }
    const accountId = identity?.accountId ?? accountOf(token.access_token)
    if (target.expectedAccountId && accountId !== target.expectedAccountId) throw new ChatGPTOAuthError('account-mismatch')
    // Keep only a fallback label in the encrypted grant, never the ID token.
    const accountEmail = identity ? undefined : chatGPTDisplayEmail(token.id_token)
      ?? chatGPTDisplayEmail(previous?.accessToken) ?? previous?.accountEmail
    return { connectionId: target.connectionId, revision: target.revision, accountId, accessToken: token.access_token,
      refreshToken, expiresAt: this.now() + token.expires_in * 1000, ...(identity && { plan: identity.plan }), ...(accountEmail && { accountEmail }) }
  }
  private async persist(loginId: string, flow: Pending, token: Record<string, unknown>, identity?: PlanIdentity): Promise<ChatGPTOAuthSummary> {
    if (this.getPending(loginId) !== flow) throw new ChatGPTOAuthError('login-expired-or-cancelled')
    const credential = this.credential(flow.target, token, undefined, identity)
    if (!await this.options.persistence.compareAndSet(flow.target.credentialRef, flow.version, credential)) throw new ChatGPTOAuthError('credential-changed-during-login')
    return summary(flow.target.credentialRef, credential)
  }
  async resolveCredential(connection: Readonly<ModelConnectionSnapshot>, options: OAuthResolveOptions = {}): Promise<{ accessToken: string; accountId: string }> {
    const direct = isOpenAIPlanConnection(connection)
    if (connection.auth.kind !== 'oauth' || !direct && connection.protocol !== 'chatgpt-responses') throw new ChatGPTOAuthError('wrong-connection-protocol')
    const ref = connection.auth.credentialRef
    return await this.options.persistence.withLease(ref, async () => {
      const entry = await this.options.persistence.read(ref), credential = entry.credential
      if (!credential || direct !== !!credential.plan || credential.connectionId !== connection.id || credential.revision !== connection.revision || credential.accountId !== connection.accountId) throw new ChatGPTOAuthError('credential-revoked-or-mismatched')
      let current = credential
      // Another request may have renewed this grant while we waited for the lease.
      const refresh = !direct && options.rejectedAccessToken !== undefined
        ? current.accessToken === options.rejectedAccessToken
        : current.expiresAt <= this.now() + (this.options.refreshMarginMs ?? 60_000)
      if (refresh) {
        const { plan, accountId, refreshToken } = current
        const token = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken,
          client_id: plan?.clientId ?? this.options.clientId }, options.signal, direct)
        current = this.credential({ credentialRef: ref, connectionId: current.connectionId, revision: current.revision, expectedAccountId: accountId },
          token, current, plan && { plan, accountId })
        if (!await this.options.persistence.compareAndSet(ref, entry.version, current)) throw new ChatGPTOAuthError('credential-changed-during-refresh')
      }
      options.signal?.throwIfAborted()
      return { accessToken: current.accessToken, accountId: current.accountId }
    })
  }
  async revoke(credentialRef: string): Promise<void> {
    for (const [id, flow] of this.pending) if (flow.target.credentialRef === credentialRef) this.pending.delete(id)
    // CAS does not wait for a network refresh lease: a late refresh cannot resurrect this reference.
    for (let attempt = 0; attempt < 8; attempt++) {
      const entry = await this.options.persistence.read(credentialRef)
      if (await this.options.persistence.compareAndSet(credentialRef, entry.version, null)) return
    }
    throw new ChatGPTOAuthError('concurrent-credential-update')
  }
  private async tokenRequest(body: Record<string, string>, signal?: AbortSignal, direct = false) {
    return direct ? this.request(`${PLAN_AUTH}/oauth/token`, { ...body, resource: OPENAI_PLAN_BASE_URL }, true, signal)
      : this.request(TOKEN_ENDPOINT, body, true, signal)
  }
  private async request(url: string, body: Record<string, string> | undefined, form: boolean, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const phase:OAuthFailurePhase=body?.grant_type==='refresh_token'?'refresh':!body||body.grant_type==='authorization_code'?'authorization-code':url.endsWith('/usercode')?'device-code':'device-poll'
    const controller = new AbortController(), abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort()
    const timer = setTimeout(abort, this.options.timeoutMs ?? 30_000)
    let response: Response | undefined
    try {
      controller.signal.throwIfAborted()
      response = await (this.options.fetch ?? fetch)(url, { redirect: 'error', signal: controller.signal,
        ...(!body ? { method: 'GET', headers: { Accept: 'application/json' } } : { method: 'POST',
          headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
          body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) }) })
      if (!response.ok) {
        let machine:OAuthMachineError='unknown_oauth_error'
        const reader=response.body?.getReader(),chunks:Uint8Array[]=[];let total=0
        try{if(reader){for(;;){const next=await reader.read();if(next.done)break;total+=next.value.length;if(total>16*1024)break;chunks.push(next.value)}
          if(total<=16*1024)try{machine=oauthMachineError(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{/* Non-JSON errors convey only status. */}}}
        finally{if(reader){await reader.cancel().catch(()=>{});reader.releaseLock()}}
        throw new ChatGPTOAuthError('http-'+response.status,response.status,phase,machine)
      }
      if (!response.body) throw new ChatGPTOAuthError('empty-token-response')
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let total = 0
      try {
        for (;;) { const next = await reader.read(); if (next.done) break; total += next.value.length
          if (total > 256 * 1024) throw new ChatGPTOAuthError('token-response-too-large'); chunks.push(next.value) }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock() }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!object(parsed)) throw new ChatGPTOAuthError('invalid-token-response')
      return parsed
    } catch (error) {
      if (error instanceof ChatGPTOAuthError) throw error
      throw new ChatGPTOAuthError(controller.signal.aborted ? 'cancelled-or-timeout' : 'request-failed')
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', abort)
      if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined)
    }
  }
}
