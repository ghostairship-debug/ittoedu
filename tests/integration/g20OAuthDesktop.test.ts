// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { OAuthDesktopService } from '../../src/main/workbench/providers/OAuthDesktopService'
import { ChatGPTOAuthClient } from '../../src/main/workbench/providers/ChatGPTOAuthClient'
import { createOAuthSecurePersistence } from '../../src/main/workbench/providers/OAuthSecurePersistence'
import { ChatGPTResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { ExecutionSettingsDesktopService } from '../../src/main/workbench/providers/executionSettingsService'
import type { CredentialEncryptionPort } from '../../src/main/workbench/providers/providerCredentials'

const directories: string[] = [], servers: Server[] = []
afterEach(async () => { vi.useRealTimers(); await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))); await Promise.all(directories.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))) })
function encryption(): CredentialEncryptionPort {
  const key = randomBytes(32)
  return { isEncryptionAvailable: () => true, encryptString: plaintext => { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
    return Buffer.concat([iv, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]) },
  decryptString: ciphertext => { const bytes = Buffer.from(ciphertext), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)); decipher.setAuthTag(bytes.subarray(-16))
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8') } }
}
async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-oauth-')); directories.push(directory)
  const port = encryption(), store = new ExecutionSettingsStore({ directory, encryption: port })
  const saved = await store.saveConnection({ connection: { provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex', accountId: 'pending-login', authKind: 'oauth', billing: { kind: 'subscription' },
    capabilities: { tools: 'unknown', stream: 'unknown', reasoning: 'unknown', vision: 'unknown' } } })
  return { directory, port, store, saved }
}
const token = (account = 'current-account', claims = {}) => `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account }, ...claims })).toString('base64url')}.fixture-signature`
async function tokenServer(handler?: (fields: URLSearchParams, response: ServerResponse) => Promise<void> | void): Promise<typeof fetch> {
  const server = createServer((req, res) => { void (async () => {
    expect(req.url).toBe('/oauth/token'); const parts: Buffer[] = []; for await (const value of req) parts.push(Buffer.from(value))
    const fields = new URLSearchParams(Buffer.concat(parts).toString('utf8'))
    if (handler) { await handler(fields, res); return }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ access_token: token(), refresh_token: 'private-refresh', expires_in: 120 }))
  })().catch(() => res.destroy()) }); servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); const address = server.address(); if (!address || typeof address === 'string') throw new Error()
  return (url, init) => fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).pathname}`, init)
}
function callback(authorizationURL: string, state?: string) { const auth = new URL(authorizationURL), url = new URL(auth.searchParams.get('redirect_uri')!)
  url.search = new URLSearchParams({ state: state ?? auth.searchParams.get('state')!, code: 'new-owner-code' }).toString(); return url.toString() }

it('reads display emails from expired Codex grants only for account settings and isolates unreadable grants', async () => {
  const { store, port, saved } = await setup()
  const { auth, id, revision, ...draft } = saved.connection
  const second = await store.saveConnection({ connection: { ...draft, authKind: auth.kind } })
  for (const [entry, claims] of [[saved, { email: 'first@example.test' }],
    [second, { 'https://api.openai.com/profile': { email: 'second@example.test' } }]] as const) {
    const target = await store.reserveOAuthLogin(entry.connection.id, entry.connection.revision)
    await store.compareAndSetOAuthCredential(target.credentialRef, 0, { connectionId: target.connectionId,
      revision: target.revision, accountId: 'current-account', accessToken: token('current-account', claims),
      refreshToken: 'fixture-refresh', expiresAt: 1 })
  }
  const decrypt = vi.spyOn(port, 'decryptString')
  const readEmails = async () => (await store.read({ includeAccountEmails: true })).connections.map(c => c.accountEmail)
  expect(JSON.stringify(await store.read())).not.toContain('@example.test')
  expect(decrypt).not.toHaveBeenCalled()
  expect(await readEmails()).toEqual(['first@example.test', 'second@example.test'])
  decrypt.mockImplementationOnce(() => { throw new Error('unavailable') })
  expect(await readEmails()).toEqual([undefined, 'second@example.test'])
  await store.revokeConnection(second.connection.id)
  expect(await readEmails()).toEqual(['first@example.test', undefined])
})

it('retains only an encrypted display email from the Codex ID token across refresh without changing identity', async () => {
  const { store, saved, port, directory } = await setup()
  const target = await store.reserveOAuthLogin(saved.connection.id, saved.connection.revision)
  const transport = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: token(), expires_in: 1, refresh_token: 'fixture-refresh',
      id_token: token('not-the-account-id', { email: 'display@example.test' }) }))
    .mockResolvedValueOnce(Response.json({ access_token: token(), expires_in: 3600 }))
  const client = new ChatGPTOAuthClient({ clientId: 'fixture', redirectURI: 'http://localhost:1455/auth/callback',
    originator: 'fixture', persistence: createOAuthSecurePersistence(store), fetch: transport })
  const flow = await client.beginAuthorization(target)
  const summary = await client.completeAuthorization(flow.loginId, callback(flow.authorizationURL))
  expect(summary.accountId).toBe('current-account')
  expect(summary).not.toHaveProperty('accountEmail')
  const login = (await store.read({ includeAccountEmails: true })).connections[0]!
  expect(login.accountEmail).toBe('display@example.test')
  expect(login.connection).not.toHaveProperty('accountEmail')
  expect(await client.resolveCredential(login.connection)).toEqual({ accessToken: token(), accountId: 'current-account' })
  expect(transport).toHaveBeenCalledTimes(2)
  const reopened = new ExecutionSettingsStore({ directory, encryption: port })
  expect((await reopened.read({ includeAccountEmails: true })).connections[0]!.accountEmail).toBe('display@example.test')
  expect(await fs.readFile(path.join(directory, 'execution-settings-v1.json'), 'utf8')).not.toContain('display@example.test')
})

it('opens plan sign-in on its own dynamic IPv4 loopback callback without replacing the image login', async () => {
  const { store, saved } = await setup()
  const { auth, id, revision, ...draft } = saved.connection
  const plan = await store.saveConnection({ connection: { ...draft, authKind: auth.kind,
    protocol: 'openai-responses', baseURL: 'https://api.openai.com/v1' } })
  let url = ''
  const oauth = new OAuthDesktopService({ store, openExternal: async value => { url = value } })
  const flow = await oauth.start(plan.connection.id, plan.connection.revision)
  try {
    const authUrl = new URL(url)
    expect(authUrl.pathname).toBe('/api/accounts/authorize')
    expect(authUrl.searchParams.get('resource')).toBe('https://api.openai.com/v1')
    const loopback = new URL(authUrl.searchParams.get('redirect_uri')!)
    expect(loopback.hostname).toBe('127.0.0.1')
    expect(loopback.port).not.toBe('')
    expect((await fetch(callback(url, 'wrong-state'))).status).toBe(400)
    expect(oauth.status(flow.loginId).status).toBe('pending')
  } finally { await oauth.cancel(flow.loginId) }
  expect((await store.read()).connections.find(item => item.connection.id === id)?.connection.revision).toBe(revision)
})

it('default OAuth callback listens on IPv4 while retaining the localhost redirect', async () => {
  const { store, saved } = await setup()
  let authorizationURL = ''
  const transport = await tokenServer((fields, response) => {
    expect(new URL(fields.get('redirect_uri') ?? '').hostname).toBe('localhost')
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ access_token: token(), refresh_token: 'private-refresh', expires_in: 120 }))
  })
  const oauth = new OAuthDesktopService({ store, openExternal: async url => { authorizationURL = url }, callbackPort: 0, fetch: transport })
  const started = await oauth.start(saved.connection.id, saved.connection.revision)
  try {
    const callbackURL = new URL(callback(authorizationURL))
    expect(callbackURL.hostname).toBe('localhost')
    callbackURL.hostname = '127.0.0.1'
    expect((await fetch(callbackURL)).status).toBe(200)
    expect(oauth.status(started.loginId).status).toBe('connected')
  } finally { await oauth.cancel(started.loginId) }
})

it('human login remains pending beyond fifteen minutes and can finish through its real loopback callback', async () => {
  const { store, saved } = await setup(); let authorizationURL = '', now = 1_000_000
  const transport = await tokenServer()
  const oauth = new OAuthDesktopService({ store, openExternal: async url => { authorizationURL = url }, callbackPort: 0, callbackHost: '127.0.0.1', fetch: transport, now: () => now })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const started = await oauth.start(saved.connection.id, saved.connection.revision)
  try {
    now += 20 * 60_000
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    vi.useRealTimers()
    expect(oauth.status(started.loginId).status).toBe('pending')
    expect((await store.read()).connections[0]?.hasCredential).toBe(false)
    expect((await fetch(callback(authorizationURL))).status).toBe(200)
    expect(oauth.status(started.loginId).status).toBe('connected')
  } finally { vi.useRealTimers(); await oauth.cancel(started.loginId) }
})

it('real loopback login atomically saves current account and encrypted tokens, reopens, refreshes and revokes frozen revisions', async () => {
  const { directory, port, store, saved } = await setup(); let authorizationURL = '', now = 1_000_000, refreshes = 0
  const transport = await tokenServer((fields, res) => { if (fields.get('grant_type') === 'refresh_token') { refreshes++; expect(fields.get('refresh_token')).toBe('private-refresh') }
    res.end(JSON.stringify({ access_token: token(), refresh_token: 'private-refresh', expires_in: 120 })) })
  const oauth = new OAuthDesktopService({ store, openExternal: async url => { authorizationURL = url }, callbackPort: 0, callbackHost: '127.0.0.1', fetch: transport, now: () => now })
  const service = new ExecutionSettingsDesktopService(store, transport, oauth)
  const started = await service.operate({ type: 'oauth-login-start', id: saved.connection.id, revision: saved.connection.revision }) as { loginId: string }
  expect((await store.read()).connections[0]).toMatchObject({ hasCredential: false, connection: { revision: 1, accountId: 'pending-login' } })
  expect((await fetch(callback(authorizationURL, 'wrong-state'))).status).toBe(400)
  expect(oauth.status(started.loginId).status).toBe('pending')
  const result = await fetch(callback(authorizationURL)); expect(result.status).toBe(200)
  const status = oauth.status(started.loginId); expect(status.status).toBe('connected'); if (status.status !== 'connected') throw new Error()
  expect(status.connection).toMatchObject({ hasCredential: true, connection: { revision: 2, accountId: 'current-account', capabilities: { tools: 'unknown', vision: 'unknown' } } })
  const bytes = await fs.readFile(path.join(directory, 'execution-settings-v1.json'), 'utf8')
  expect(bytes).not.toContain('private-refresh'); expect(bytes).not.toContain(token())
  const reopened = new ExecutionSettingsStore({ directory, encryption: port })
  expect((await reopened.read()).connections[0]).toEqual(status.connection)
  expect(await oauth.resolveCredential(status.connection.connection)).toEqual({ accountId: 'current-account', accessToken: token() })
  let catalogRequests = 0, emptyCatalog = false
  const catalog = new ExecutionSettingsDesktopService(store, async (url, init) => {
    catalogRequests++
    expect(String(url)).toBe('https://chatgpt.com/backend-api/codex/models?client_version=1.0.0')
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${token()}`, 'chatgpt-account-id': 'current-account' })
    if (emptyCatalog) return Response.json({ models: [] })
    return Response.json({ models: [{ slug: 'gpt-6-sol', display_name: 'GPT 6 Sol', description: '日常工作',
      supported_reasoning_efforts: [{ reasoning_effort: 'none' }, { reasoning_effort: 'minimal' },
        { reasoning_effort: 'low', description: '更快' }, { reasoning_effort: 'medium' },
        { reasoning_effort: 'high', description: '更深' }, { reasoning_effort: 'xhigh' },
        { reasoning_effort: 'max' }, { reasoning_effort: 'imaginary' }], default_reasoning_effort: 'low' },
    { slug: 'gpt-6-luna', supported_reasoning_efforts: [] }, { slug: 'gpt-6-sol' }] })
  }, oauth)
  const liveCatalog = await catalog.operate({ type: 'discover-models', id: saved.connection.id, revision: 2 })
  expect(liveCatalog).toMatchObject({
    models: [{ id: 'gpt-6-luna', reasoningEfforts: [] }, { id: 'gpt-6-sol', displayName: 'GPT 6 Sol', description: '日常工作',
      reasoningEfforts: [{ effort: 'none' }, { effort: 'minimal' }, { effort: 'low', description: '更快' },
        { effort: 'medium' }, { effort: 'high', description: '更深' }, { effort: 'xhigh' }, { effort: 'max' }],
      defaultReasoningEffort: 'low' }], capabilitiesVerified: false, source: 'live',
  })
  expect((await reopened.cachedModelCatalog(saved.connection.id, 2))?.models[1]?.reasoningEfforts)
    .toEqual((liveCatalog as { models: { reasoningEfforts?: unknown }[] }).models[1]?.reasoningEfforts)
  expect(catalogRequests).toBe(1)
  emptyCatalog = true
  await expect(catalog.operate({ type: 'discover-models', id: saved.connection.id, revision: 2 }))
    .rejects.toMatchObject({ code: 'model-discovery-empty' })
  expect((await reopened.cachedModelCatalog(saved.connection.id, 2))?.models.map(model => model.id))
    .toEqual(['gpt-6-luna', 'gpt-6-sol'])
  emptyCatalog = false
  expect(await catalog.operate({ type: 'discover-models', id: saved.connection.id, revision: 2 }))
    .toMatchObject({ source: 'live', models: [{ id: 'gpt-6-luna' }, { id: 'gpt-6-sol' }] })
  expect(catalogRequests).toBe(3)
  const discovered = (liveCatalog as { models: import('../../src/shared/workbench/executionSettingsDesktop').DiscoveredModel[] }).models
  emptyCatalog = true
  expect(await catalog.operate({ type: 'oauth-login-status', loginId: started.loginId }))
    .toMatchObject({ status: 'connected', modelDirectoryError: expect.stringContaining('空模型目录') })
  expect((await store.read()).profile.roles.conversation).toBeNull()
  emptyCatalog = false
  expect(await catalog.operate({ type: 'oauth-login-status', loginId: started.loginId }))
    .toMatchObject({ status: 'connected' })
  expect((await store.read()).profile.roles).toMatchObject({ conversation: { model: 'gpt-6-sol', followOAuthDefault: true },
    vision: null, compression: { model: 'gpt-6-luna' },
    imageGenerate: { model: 'gpt-image-2.6-flare', followOAuthDefault: true },
    imageEdit: { model: 'gpt-image-2.6-sunburst', followOAuthDefault: true } })
  const configured = (await store.read()).profile
  await store.saveProfile({ expectedRevision: configured.revision, roles: { ...configured.roles,
    conversation: { connectionId: saved.connection.id, model: 'manual-model', parameters: { temperature: 0.4 } } } })
  const manualProfile = (await store.read()).profile
  await store.applyOAuthModelDefaults(saved.connection.id, 2, discovered)
  expect((await store.read()).profile).toEqual(manualProfile)
  expect((await store.read()).connections[0]?.connection.capabilities.tools).toBe('unknown')
  now += 70_000; await Promise.all([oauth.resolveCredential(status.connection.connection), oauth.resolveCredential(status.connection.connection)])
  expect(refreshes).toBe(1)
  await service.operate({ type: 'revoke-connection', id: saved.connection.id })
  await expect(oauth.resolveCredential(status.connection.connection)).rejects.toMatchObject({ code: 'credential-revoked' })
  await expect(catalog.operate({ type: 'discover-models', id: saved.connection.id, revision: 2 })).rejects.toMatchObject({ code: 'credential-revoked' })
  expect(catalogRequests).toBe(5)
  expect((await reopened.read()).connections[0]).toMatchObject({ revoked: true, hasCredential: false })
})

async function imageDefaultsFixture() {
  const { store, saved } = await setup()
  const target = await store.reserveOAuthLogin(saved.connection.id, saved.connection.revision)
  expect(await store.compareAndSetOAuthCredential(target.credentialRef, 0, { connectionId: target.connectionId,
    revision: target.revision, accountId: 'current-account', accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
    expiresAt: Date.now() + 3_600_000 })).toBe(true)
  return { store, connection: (await store.read()).connections[0]!.connection }
}

it('renews one locally unexpired Codex grant for simultaneous model and catalog HTTP 401s', async () => {
  const { store, connection } = await imageDefaultsFixture()
  const openExternal = vi.fn(), renew = vi.fn<typeof fetch>(async () =>
    Response.json({ access_token: token(), refresh_token: 'rotated-refresh', expires_in: 3600 }))
  const oauth = new OAuthDesktopService({ store, openExternal, fetch: renew })
  let rejected = 0, release!: () => void
  const both = new Promise<void>(resolve => { release = resolve })
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const headers = new Headers(init?.headers)
    expect(headers.get('chatgpt-account-id')).toBe(connection.accountId)
    if (headers.get('authorization') === 'Bearer fixture-access') {
      if (++rejected === 2) release()
      await both
      return new Response(null, { status: 401 })
    }
    expect(headers.get('authorization')).toBe(`Bearer ${token()}`)
    if (String(url).includes('/models?')) return Response.json({ models: [{ slug: 'gpt-6-luna' }] })
    const done = { type: 'response.completed', response: { id: 'ok', status: 'completed',
      output: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }] } }
    return new Response(`data: ${JSON.stringify(done)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  })
  const directory = new ExecutionSettingsDesktopService(store, transport, oauth)
  const provider = new ChatGPTResponsesProvider({ fetch: transport, credentialResolver: oauth.resolveCredential.bind(oauth) })
  const stream = async () => {
    let last
    for await (const event of provider.stream({ requestId: 'once', selection: { model: 'gpt-6-luna', connection },
      messages: [{ role: 'user', content: '测试' }] })) last = event
    return last
  }
  const [catalog, terminal] = await Promise.all([
    directory.operate({ type: 'discover-models', id: connection.id, revision: connection.revision }),
    stream(),
  ])
  expect(catalog).toMatchObject({ source: 'live', models: [{ id: 'gpt-6-luna' }] })
  expect(terminal).toMatchObject({ requestId: 'once', type: 'response.completed' })
  expect(transport).toHaveBeenCalledTimes(4)
  const posts = transport.mock.calls.filter(([url]) => String(url).endsWith('/responses'))
  expect(posts).toHaveLength(2)
  expect(posts[1]![1]?.body).toEqual(posts[0]![1]?.body)
  expect(renew).toHaveBeenCalledTimes(1)
  expect((await oauth.resolveCredential(connection)).accessToken).toBe(token())
  expect(openExternal).not.toHaveBeenCalled()
})

it.each([
  { imageModels: ['gpt-image-2', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.7-flare-4k-upscale'],
    generate: 'gpt-image-2.6-flare', edit: 'gpt-image-2.6-sunburst' },
  { imageModels: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2'], generate: 'gpt-image-2.6-flare', edit: 'gpt-image-2.6-sunburst' },
  { imageModels: ['gpt-image-2', 'gpt-image-2.5-sunburst'], generate: 'gpt-image-2.5-sunburst', edit: 'gpt-image-2.5-sunburst' },
  { imageModels: ['gpt-image-2'], generate: 'gpt-image-2', edit: 'gpt-image-2' },
  { imageModels: [], generate: 'gpt-image-2.6-flare', edit: 'gpt-image-2.6-sunburst' },
])('chooses OAuth generation $generate and editing $edit from $imageModels', async ({ imageModels, generate, edit }) => {
  const { store, connection } = await imageDefaultsFixture()
  await store.applyOAuthModelDefaults(connection.id, connection.revision,
    ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6-luna', ...imageModels].map(id => ({ id })), { fillEmpty: true })
  expect((await store.read()).profile.roles).toMatchObject({ conversation: { model: 'gpt-6.2-sol', followOAuthDefault: true },
    compression: { model: 'gpt-6-luna' }, imageGenerate: { connectionId: connection.id, model: generate, followOAuthDefault: true },
    imageEdit: { connectionId: connection.id, model: edit, followOAuthDefault: true } })
  expect((await store.snapshot('imageGenerate')).connection).toMatchObject({ id: connection.id,
    accountId: 'current-account', auth: { kind: 'oauth' }, billing: { kind: 'subscription' } })
})

it('refreshes tracked defaults and preserves pinned, empty, and already running selections', async () => {
  const { store, connection } = await imageDefaultsFixture()
  const discover = (ids: string[], fillEmpty = false) =>
    store.applyOAuthModelDefaults(connection.id, connection.revision, ids.map(id => ({ id })), { fillEmpty })
  await discover(['gpt-6.2-sol', 'gpt-6-luna'], true)
  const before = (await store.read()).profile
  const frozen = await store.snapshot('conversation')
  await store.saveProfile({ expectedRevision: before.revision, roles: { ...before.roles, imageEdit: null,
    imageGenerate: { connectionId: connection.id, model: 'gpt-image-2' } } })
  await discover(['gpt-6.2-sol', 'gpt-6.10-sol', 'gpt-6.20-astra', 'gpt-6.20-sol-codex', 'gpt-image-3-flare'])
  expect((await store.read()).profile.roles).toMatchObject({ conversation: { model: 'gpt-6.10-sol', followOAuthDefault: true },
    imageGenerate: { model: 'gpt-image-2' }, imageEdit: null })
  expect(frozen.model).toBe('gpt-6.2-sol')
})

it('preserves all saved OAuth model choices, including a legacy image model and separate editing choice', async () => {
  const { store, connection } = await imageDefaultsFixture()
  await store.saveProfile({ expectedRevision: 0, roles: {
    conversation: { connectionId: connection.id, model: 'manual-main', parameters: { temperature: 0.4 } },
    compression: { connectionId: connection.id, model: 'manual-compression' }, vision: null,
    imageGenerate: { connectionId: connection.id, model: 'gpt-image-2' },
    imageEdit: { connectionId: connection.id, model: 'manual-edit' },
  } })
  const saved = (await store.read()).profile
  await store.applyOAuthModelDefaults(connection.id, connection.revision,
    ['gpt-6-sol', 'gpt-6-luna', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'].map(id => ({ id })))
  expect((await store.read()).profile).toEqual(saved)
  expect((await store.snapshot('imageGenerate')).model).toBe('gpt-image-2')
  expect((await store.snapshot('imageEdit')).model).toBe('manual-edit')
})

it('port collision and cancelled or configuration-stale login preserve saved metadata and cannot create credentials', async () => {
  const { store, saved } = await setup(); let url = '', opened = 0
  const transport = await tokenServer(), oauth = new OAuthDesktopService({ store, openExternal: async value => { url = value; opened++ }, callbackPort: 0, callbackHost: '127.0.0.1', fetch: transport })
  const started = await oauth.start(saved.connection.id, 1)
  const callbackPort = Number(new URL(new URL(url).searchParams.get('redirect_uri')!).port)
  const collision = new OAuthDesktopService({ store, openExternal: async () => { opened++ }, callbackHost: '127.0.0.1', callbackPort, fetch: transport })
  await expect(collision.start(saved.connection.id, 1)).rejects.toMatchObject({ code: 'oauth-callback-port-in-use' }); expect(opened).toBe(1)
  await oauth.cancel(started.loginId); expect(oauth.status(started.loginId).status).toBe('cancelled')
  expect((await store.read()).connections[0]).toEqual(saved)
  const next = await oauth.start(saved.connection.id, 1)
  const { id: _id, revision: _revision, auth, ...configuration } = saved.connection
  await store.saveConnection({ id: saved.connection.id, expectedRevision: 1, connection: { ...configuration, authKind: auth.kind, billing: { kind: 'unknown' } } })
  expect((await fetch(callback(url))).status).toBe(400)
  expect(oauth.status(next.loginId).status).toBe('failed')
  expect((await store.read()).connections[0]).toMatchObject({ hasCredential: false, connection: { revision: 2, accountId: 'pending-login' } })
})

it('secure storage unavailable never opens login and failed refresh cannot revive a logged-out account', async () => {
  const { store, saved, port } = await setup(); let opened = 0, url = '', now = 1_000_000, hold = false, entered!: () => void, release!: () => void
  const transport = await tokenServer(async (_fields, res) => { if (hold) { entered(); await new Promise<void>(resolve => { release = resolve }) }
    res.end(JSON.stringify({ access_token: token(), refresh_token: 'private-refresh', expires_in: 120 })) })
  const oauth = new OAuthDesktopService({ store, openExternal: async value => { opened++; url = value }, callbackPort: 0, callbackHost: '127.0.0.1', fetch: transport, now: () => now })
  port.isEncryptionAvailable = () => false
  await expect(oauth.start(saved.connection.id, 1)).rejects.toMatchObject({ code: 'secure-storage-unavailable' }); expect(opened).toBe(0)
  port.isEncryptionAvailable = () => true
  const start = await oauth.start(saved.connection.id, 1); await fetch(callback(url)); const status = oauth.status(start.loginId); if (status.status !== 'connected') throw new Error()
  now += 70_000; hold = true; const reached = new Promise<void>(resolve => { entered = resolve }), refreshing = oauth.resolveCredential(status.connection.connection)
  await reached; await oauth.revokeConnection(saved.connection.id); release()
  await expect(refreshing).rejects.toMatchObject({ code: 'credential-changed-during-refresh' })
  expect((await store.read()).connections[0]?.hasCredential).toBe(false)
})
