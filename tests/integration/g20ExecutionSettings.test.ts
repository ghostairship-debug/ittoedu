// @vitest-environment node
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatGPTOAuthClient } from '../../src/main/workbench/providers/ChatGPTOAuthClient'
import { createOAuthSecurePersistence } from '../../src/main/workbench/providers/OAuthSecurePersistence'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { ModelKnowledgeService } from '../../src/main/workbench/providers/ModelKnowledgeService'
import type { CredentialEncryptionPort } from '../../src/main/workbench/providers/providerCredentials'
import type { ExecutionConnectionConfiguration, ExecutionProfile } from '../../src/shared/workbench/executionSettings'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const relative = path.relative(os.tmpdir(), path.resolve(directory))
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('fixture outside temp')
    await fs.rm(directory, { recursive: true, force: true })
  }
})
function encryption() {
  const key = randomBytes(32)
  const state = { available: true, failEncrypt: false, failDecrypt: false }
  const port: CredentialEncryptionPort = {
    isEncryptionAvailable: () => state.available,
    encryptString(text) {
      if (state.failEncrypt) throw new Error(`fixture encryption error echoes ${text}`)
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), bytes])
    },
    decryptString(input) {
      if (state.failDecrypt) throw new Error('fixture decrypt private failure')
      const bytes = Buffer.from(input), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    },
  }
  return { port, state }
}
const config = (accountId = 'account-one'): ExecutionConnectionConfiguration => ({ provider: 'fixture-provider', protocol: 'openai-chat',
  baseURL: 'https://fixture.invalid/v1', accountId, authKind: 'api-key', billing: { kind: 'token-plan' },
  capabilities: { tools: 'unknown', vision: 'unknown', stream: 'unknown', reasoning: 'unknown' } })
async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-settings-')); directories.push(directory)
  const cipher = encryption()
  const options = { directory, encryption: cipher.port, now: () => new Date('2026-09-23T01:02:03Z') }
  return { directory, cipher, options, store: new ExecutionSettingsStore(options) }
}
function roles(connectionId: string): ExecutionProfile['roles'] {
  return { conversation: { connectionId, model: 'text-model', parameters: { reasoning_effort: 'high' } },
    vision: { connectionId, model: 'vision-model' }, imageGenerate: null, imageEdit: null }
}

it('D1 persists the 1–32 child capacity and freezes the setting with a new task selection', async () => {
  const { store, options } = await setup()
  expect((await store.read()).profile.nativeConcurrencyLimit).toBe(10)
  const entry = await store.saveConnection({ connection: config(), apiKey: 'fixture' })
  await store.saveProfile({ roles: roles(entry.connection.id), nativeConcurrencyLimit: 12 })
  const acceptedTask = await store.snapshot('conversation')
  await store.saveProfile({ roles: roles(entry.connection.id), nativeConcurrencyLimit: 32 })
  // Existing profile callers preserve the separately saved concurrency setting.
  await store.saveProfile({ roles: roles(entry.connection.id) })
  const reopened = new ExecutionSettingsStore(options)
  expect((await reopened.read()).profile.nativeConcurrencyLimit).toBe(32)
  expect((await reopened.snapshot('conversation')).nativeConcurrencyLimit).toBe(32)
  expect(acceptedTask.nativeConcurrencyLimit).toBe(12)
  for (const nativeConcurrencyLimit of [0, 33, 1.5]) await expect(reopened.saveProfile({
    roles: roles(entry.connection.id), nativeConcurrencyLimit,
  })).rejects.toMatchObject({ code: 'invalid-profile' })
  expect((await reopened.read()).profile.nativeConcurrencyLimit).toBe(32)
})

it('D2 resolves explicit child routes, preserves inheritance, and discovers configured models without credentials', async () => {
  const { store, options } = await setup()
  const parentConnection = await store.saveConnection({ connection: config(), apiKey: 'parent-private-fixture' })
  const childConnection = await store.saveConnection({ connection: { ...config('child'), provider: 'teamorouter',
    baseURL: 'https://api.teamorouter.com/v1' }, apiKey: 'child-private-fixture' })
  await store.saveProfile({ roles: roles(parentConnection.connection.id) })
  await store.recordModelCatalog({ connectionId: childConnection.connection.id, connectionRevision: 1,
    checkedAt: '2026-10-20T00:00:00.000Z', source: 'live', capabilitiesVerified: false,
    models: [{ id: 'gpt-6-luna', reasoningEfforts: [{ effort: 'low' }, { effort: 'high' }] }, { id: 'gpt-image-2' }] })
  const parent = await store.snapshot('conversation')
  expect(await store.captureDelegationSelection(undefined, parent)).toEqual(parent)
  const selected = await store.captureDelegationSelection({ connectionId: childConnection.connection.id,
    model: 'gpt-6-luna', parameters: { max_tokens: 2400, reasoning_effort: 'low' } }, parent)
  expect(selected).toMatchObject({ connection: { id: childConnection.connection.id }, model: 'gpt-6-luna',
    apiProtocol: 'openai-responses', parameters: { max_output_tokens: 2400, reasoning_effort: 'low' } })
  expect(Object.isFrozen(selected.connection)).toBe(true)
  await expect(store.captureDelegationSelection({ connectionId: childConnection.connection.id,
    model: 'gpt-6-luna', parameters: { headers: { Authorization: 'forbidden' } } }, parent))
    .rejects.toMatchObject({ code: 'delegation-model-unavailable', message: expect.stringContaining('reserved-parameter') })
  const models = await new ExecutionSettingsStore(options).availableDelegationModels()
  expect(models).toContainEqual(expect.objectContaining({ connectionId: childConnection.connection.id,
    model: 'gpt-6-luna', reasoning: expect.objectContaining({ choices: [{ effort: 'low' }, { effort: 'high' }] }) }))
  const publicJSON = JSON.stringify(models)
  for (const forbidden of ['parent-private-fixture', 'child-private-fixture', 'credentialRef', 'encrypted', 'gpt-image-2']) expect(publicJSON).not.toContain(forbidden)
  await store.revokeConnection(childConnection.connection.id)
  await expect(store.captureDelegationSelection({ connectionId: childConnection.connection.id, model: 'gpt-6-luna' }, parent))
    .rejects.toMatchObject({ code: 'credential-unavailable' })
  expect((await store.availableDelegationModels()).some(model => model.connectionId === childConnection.connection.id)).toBe(false)
  expect(selected.connection.revision).toBe(1)
})

it('R01 protocol changes preserve explicit caps, clear stale managed reasoning and revise the profile once', async () => {
  const { store, options } = await setup()
  const entry = await store.saveConnection({ connection: config(), apiKey: 'fixture' })
  const selected = roles(entry.connection.id)
  selected.conversation!.parameters = { max_completion_tokens: 1200, reasoning_effort: 'high', temperature: 0.6 }
  const profile = await store.saveProfile({ roles: selected })
  await store.saveConnection({ id: entry.connection.id, expectedRevision: 1, connection: { ...config(), protocol: 'openai-responses' }, apiKey: 'fixture' })
  const current = await store.read()
  expect(current.profile.revision).toBe(profile.revision + 1)
  expect(current.profile.roles.conversation!.parameters).toEqual({ max_output_tokens: 1200, temperature: 0.6 })
  await expect(store.saveProfile({ roles: selected, expectedRevision: profile.revision })).rejects.toMatchObject({ code: 'stale-profile' })
  expect((await new ExecutionSettingsStore(options).snapshot('conversation')).parameters).toEqual({ max_output_tokens: 1200, temperature: 0.6 })
  const relay = await store.saveConnection({ connection: { ...config('relay'), baseURL: 'https://api.teamorouter.com/v1' }, apiKey: 'fixture' })
  const routed = roles(relay.connection.id)
  routed.conversation = { connectionId: relay.connection.id, model: 'gpt-6.1-sol', parameters: { max_tokens: 2400 } }
  expect((await store.saveProfile({ roles: routed })).roles.conversation!.parameters).toEqual({ max_output_tokens: 2400 })
})

it('NI05 compression is an explicit optional role and keeps its own immutable connection/model selection', async () => {
  const { store, options } = await setup()
  const main = await store.saveConnection({ connection: config('main'), apiKey: 'main-fixture' })
  const auxiliary = await store.saveConnection({ connection: { ...config('auxiliary'), protocol: 'anthropic-messages',
    capabilities: { tools: 'unsupported', stream: 'supported', vision: 'unsupported', reasoning: 'supported' } }, apiKey: 'compression-fixture' })
  await store.saveProfile({ expectedRevision: 0, roles: roles(main.connection.id) })
  await expect(store.snapshot('compression')).rejects.toMatchObject({ code: 'role-unconfigured' })
  await store.saveProfile({ expectedRevision: 1, roles: { ...roles(main.connection.id), compression: {
    connectionId: auxiliary.connection.id, model: 'small-summary', parameters: { max_tokens: 1000 } } } })
  const frozen = await store.snapshot('compression')
  expect(frozen).toMatchObject({ model: 'small-summary', connection: { id: auxiliary.connection.id, protocol: 'anthropic-messages' }, parameters: { max_tokens: 1000 } })
  expect(Object.isFrozen(frozen)).toBe(true)
  // An existing caller changing the original four roles does not erase this optional choice.
  await store.saveProfile({ expectedRevision: 2, roles: roles(main.connection.id) })
  const reopened = new ExecutionSettingsStore(options)
  expect((await reopened.snapshot('compression')).model).toBe('small-summary')
  await reopened.saveProfile({ expectedRevision: 3, roles: { ...roles(main.connection.id), compression: null } })
  await expect(reopened.snapshot('compression')).rejects.toMatchObject({ code: 'role-unconfigured' })
  expect(frozen.model).toBe('small-summary')
})

it('persists encrypted revision credentials and independent roles with immutable request snapshots and no product defaults', async () => {
  const { directory, options, store } = await setup()
  expect(await store.read()).toMatchObject({ connections: [], profile: { revision: 0,
    roles: { conversation: null, vision: null, imageGenerate: null, imageEdit: null } } })
  const saved = await store.saveConnection({ connection: config(), apiKey: 'fixture-secret-first-never-plaintext' })
  expect(saved).toMatchObject({ hasCredential: true, revoked: false, connection: { revision: 1, auth: { kind: 'api-key' }, billing: { kind: 'token-plan' } } })
  const profile = await store.saveProfile({ expectedRevision: 0, roles: roles(saved.connection.id) })
  expect(profile).toMatchObject({ revision: 1, updatedAt: '2026-09-23T01:02:03.000Z' })
  const frozen = await store.snapshot('conversation')
  expect(Object.isFrozen(frozen)).toBe(true)
  expect(Object.isFrozen(frozen.connection.auth)).toBe(true)
  expect(frozen).toMatchObject({ profileRevision: 1, model: 'text-model', connection: { revision: 1 } })
  await store.saveConnection({ id: saved.connection.id, expectedRevision: 1,
    connection: { ...config(), imageProtocol: 'openai-images', baseURL: 'https://another-fixture.invalid/v1' }, apiKey: 'fixture-secret-second-never-plaintext' })
  await store.saveProfile({ expectedRevision: 1, roles: { ...roles(saved.connection.id), conversation: { connectionId: saved.connection.id, model: 'next-model' },
    imageGenerate: { connectionId: saved.connection.id, model: 'image-model' }, imageEdit: { connectionId: saved.connection.id, model: 'edit-model' } } })
  const reopened = new ExecutionSettingsStore(options)
  const next = await reopened.snapshot('conversation')
  expect(next).toMatchObject({ profileRevision: 2, model: 'next-model', connection: { revision: 2, baseURL: 'https://another-fixture.invalid/v1' } })
  expect(await reopened.resolveCredential(frozen.connection)).toBe('fixture-secret-first-never-plaintext')
  expect(await reopened.resolveCredential(next.connection)).toBe('fixture-secret-second-never-plaintext')
  expect((await reopened.snapshot('vision')).model).toBe('vision-model')
  expect((await reopened.snapshot('imageGenerate')).model).toBe('image-model')
  expect((await reopened.snapshot('imageEdit')).model).toBe('edit-model')
  expect(frozen.model).toBe('text-model')
  const publicJSON = JSON.stringify(await reopened.read())
  const disk = await fs.readFile(path.join(directory, 'execution-settings-v1.json'), 'utf8')
  for (const secret of ['fixture-secret-first-never-plaintext', 'fixture-secret-second-never-plaintext']) {
    expect(disk).not.toContain(secret); expect(publicJSON).not.toContain(secret)
  }
  expect(publicJSON).not.toContain('encrypted')
  expect(publicJSON).not.toContain('apiKey')
  expect(await fs.readdir(directory)).toEqual(['execution-settings-v1.json'])
})

it('requires an explicit Images opt-in, rejects unsafe API roots, and preserves a formerly selected TeamoRouter image role', async () => {
  const { directory, options, store } = await setup()
  const text = await store.saveConnection({ connection: { ...config(), provider: 'teamorouter',
    baseURL: 'https://api.teamorouter.com/v1' }, apiKey: 'fixture-secret' })
  await expect(store.saveProfile({ expectedRevision: 0, roles: { ...roles(text.connection.id),
    imageGenerate: { connectionId: text.connection.id, model: 'gpt-image-2' } } })).rejects.toMatchObject({ code: 'unsupported-image-connection' })
  await expect(store.saveConnection({ connection: { ...config(), imageProtocol: 'openai-images',
    baseURL: 'http://untrusted.invalid/v1' }, apiKey: 'other-secret' })).rejects.toMatchObject({ code: 'invalid-connection' })
  expect((await store.read()).connections[0]!.connection.imageProtocol).toBeNull()

  const filename = path.join(directory, 'execution-settings-v1.json')
  const old = JSON.parse(await fs.readFile(filename, 'utf8'))
  delete old.revisions[0].connection.imageProtocol
  old.profile.roles.imageGenerate = { connectionId: text.connection.id, model: 'gpt-image-2', parameters: {} }
  old.profile.revision = 1
  await fs.writeFile(filename, JSON.stringify(old))
  const reopened = new ExecutionSettingsStore(options)
  expect((await reopened.snapshot('imageGenerate')).connection.imageProtocol).toBe('openai-images')
  expect(await reopened.resolveCredential((await reopened.snapshot('imageGenerate')).connection)).toBe('fixture-secret')

  old.profile.roles.imageGenerate = null
  await fs.writeFile(filename, JSON.stringify(old))
  expect((await reopened.read()).connections[0]!.connection.imageProtocol).toBeNull()
})

it('applies persisted capability facts only to the exact connection revision, model and parameters', async () => {
  const { options, store } = await setup()
  const saved = await store.saveConnection({ connection: config(), apiKey: 'fixture-secret' })
  await store.saveProfile({ expectedRevision: 0, roles: roles(saved.connection.id) })
  const selected = await store.snapshot('vision')
  expect(selected.connection.capabilities.vision).toBe('unknown')
  await store.recordCapabilityProbe(selected, { observedAt: 100, checks: ['vision'], requestCount: 1,
    outcomes: [{ capability: 'vision', status: 'supported', code: 'probe-vision-observed', message: 'fixture observed', actualModel: 'vision-actual' }],
    facts: { vision: { status: 'supported', observedAt: 100, source: 'probe', actualModel: 'vision-actual' } } })
  const reopened = new ExecutionSettingsStore(options)
  expect((await reopened.snapshot('vision')).connection.capabilities.vision).toBe('supported')
  await reopened.saveProfile({ expectedRevision: 1, roles: { ...roles(saved.connection.id), vision: {
    connectionId: saved.connection.id, model: 'vision-model', parameters: { detail: 'high' },
  } } })
  expect((await reopened.snapshot('vision')).connection.capabilities.vision).toBe('unknown')
  await reopened.saveConnection({ id: saved.connection.id, expectedRevision: 1, connection: config(), apiKey: 'fixture-secret-next' })
  expect((await reopened.snapshot('conversation')).connection.capabilities.tools).toBe('unknown')
  expect((await reopened.read()).capabilityRecords).toHaveLength(1)
})

it('preserves the key when the API account display name changes, serializes updates and revokes old revisions without reviving them', async () => {
  const { store, options } = await setup()
  const first = await store.saveConnection({ connection: config(), apiKey: 'fixture-original' })
  await store.saveProfile({ roles: roles(first.connection.id) })
  const original = await store.snapshot('conversation')
  const [updated, stale] = await Promise.allSettled([
    store.saveConnection({ id: first.connection.id, expectedRevision: 1, connection: config('account-two') }),
    new ExecutionSettingsStore(options).saveConnection({ id: first.connection.id, expectedRevision: 1, connection: config('account-three'), apiKey: 'fixture-not-admitted' }),
  ])
  expect(updated.status).toBe('fulfilled')
  if (updated.status !== 'fulfilled') throw new Error('update failed')
  expect(updated.value).toMatchObject({ hasCredential: true, connection: { revision: 2, accountId: 'account-two' } })
  expect(stale).toMatchObject({ status: 'rejected', reason: { code: 'stale-connection' } })
  expect(await store.resolveCredential((await store.snapshot('conversation')).connection)).toBe('fixture-original')
  expect(await store.resolveCredential(original.connection)).toBe('fixture-original')
  await expect(store.resolveCredential({ ...original.connection, baseURL: 'https://wrong.invalid/v1' })).rejects.toMatchObject({ code: 'stale-credential-reference' })
  const second = await store.saveConnection({ id: first.connection.id, expectedRevision: 2, connection: config('account-two'), apiKey: 'fixture-second' })
  const snapshot = await store.snapshot('conversation')
  const revoking = store.revokeConnection(first.connection.id)
  const queuedResolve = store.resolveCredential(snapshot.connection)
  await revoking
  await expect(queuedResolve).rejects.toMatchObject({ code: 'credential-revoked' })
  await expect(new ExecutionSettingsStore(options).resolveCredential(original.connection)).rejects.toMatchObject({ code: 'credential-revoked' })
  const loggedIn = await store.saveConnection({ id: first.connection.id, expectedRevision: second.connection.revision,
    connection: config('account-two'), apiKey: 'fixture-new-login' })
  expect(loggedIn.connection.revision).toBe(4)
  expect(await store.resolveCredential(loggedIn.connection)).toBe('fixture-new-login')
  await expect(store.resolveCredential(snapshot.connection)).rejects.toMatchObject({ code: 'credential-revoked' })
  const oauth = await store.saveConnection({ connection: { ...config(), authKind: 'oauth', billing: { kind: 'subscription' } } })
  expect(oauth.hasCredential).toBe(false)
  await expect(store.saveConnection({ connection: { ...config(), authKind: 'oauth' }, apiKey: 'fixture-no-oauth' })).rejects.toMatchObject({ code: 'oauth-not-connected' })
})

it('preserves prior settings when secure storage/encryption/disk writes fail, while revocation remains possible', async () => {
  const { directory, cipher, store, options } = await setup()
  const first = await store.saveConnection({ connection: config(), apiKey: 'fixture-existing' })
  await store.saveProfile({ roles: roles(first.connection.id) })
  const filename = path.join(directory, 'execution-settings-v1.json')
  const before = await fs.readFile(filename, 'utf8')
  cipher.state.available = false
  expect((await store.read()).secureStorageAvailable).toBe(false)
  await expect(store.saveConnection({ id: first.connection.id, connection: config(), apiKey: 'fixture-not-stored' })).rejects.toMatchObject({ code: 'secure-storage-unavailable' })
  await expect(store.resolveCredential(first.connection)).rejects.toMatchObject({ code: 'secure-storage-unavailable' })
  await expect(store.saveProfile({ roles: { ...roles(first.connection.id), conversation: { connectionId: first.connection.id, model: 'changed-model' } } })).rejects.toMatchObject({ code: 'secure-storage-unavailable' })
  expect(await fs.readFile(filename, 'utf8')).toBe(before)
  cipher.state.available = true; cipher.state.failEncrypt = true
  await expect(store.saveConnection({ id: first.connection.id, connection: config(), apiKey: 'fixture-not-echoed' })).rejects.toThrow('凭据加密失败')
  expect(await fs.readFile(filename, 'utf8')).toBe(before)
  cipher.state.failEncrypt = false; cipher.state.failDecrypt = true
  await expect(store.resolveCredential(first.connection)).rejects.toMatchObject({ code: 'credential-decryption-failed' })
  cipher.state.failDecrypt = false
  const originalRename = fs.rename.bind(fs)
  const rename = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    // Public model-cache refreshes also rename files in the background.
    if (to === filename) throw Object.assign(new Error('fixture disk full'), { code: 'ENOSPC' })
    await originalRename(from, to)
  })
  try {
    await expect(store.saveConnection({ id: first.connection.id, connection: config(), apiKey: 'fixture-private' })).rejects.toMatchObject({ code: 'settings-write-failed' })
    expect(rename).toHaveBeenCalledWith(expect.any(String), filename)
  } finally { rename.mockRestore() }
  expect(await fs.readFile(filename, 'utf8')).toBe(before)
  const obstructed = path.join(directory, 'blocked-parent')
  await fs.writeFile(obstructed, 'ordinary file')
  // A file as parent produces ENOTDIR during read on some hosts and ENOENT followed by a write failure on Windows.
  await expect(new ExecutionSettingsStore({ ...options, directory: obstructed }).saveConnection({ connection: config(), apiKey: 'fixture-private' })).rejects.toMatchObject({ code: expect.stringMatching(/^settings-(read|write)-failed$/) })
  expect(await fs.readFile(filename, 'utf8')).toBe(before)
  cipher.state.available = false
  await store.revokeConnection(first.connection.id)
  expect((await new ExecutionSettingsStore(options).read()).connections[0]).toMatchObject({ revoked: true, hasCredential: false })
  expect(await fs.readdir(directory)).toEqual(expect.arrayContaining(['execution-settings-v1.json', 'blocked-parent']))
  expect((await fs.readdir(directory)).some(name => name.endsWith('.tmp'))).toBe(false)
})


async function loggedInFixture() {
  const f = await setup()
  const configuration: ExecutionConnectionConfiguration = { ...config('test-account'), provider: 'openai', protocol: 'chatgpt-responses',
    baseURL: 'https://chatgpt.com/backend-api/codex', authKind: 'oauth', billing: { kind: 'subscription' } }
  const saved = await f.store.saveConnection({ connection: configuration })
  const target = await f.store.reserveOAuthLogin(saved.connection.id, saved.connection.revision)
  await f.store.compareAndSetOAuthCredential(target.credentialRef, 0, { connectionId: target.connectionId, revision: target.revision,
    accountId: 'test-account', accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3_600_000 })
  await f.store.saveProfile({ roles: roles(saved.connection.id) })
  return { ...f, configuration, target, connection: (await f.store.snapshot('conversation')).connection }
}

it('keeps Codex OAuth Astra audio on a cold catalog and respects explicit input modalities', async () => {
  const catalog = vi.spyOn(ModelKnowledgeService.prototype, 'knownModels').mockResolvedValue([])
  try {
    const { store, connection } = await loggedInFixture()
    const connectionId = connection.id, model = 'gpt-6.3-astra'
    const select = (model: string) => store.saveProfile({ roles: { ...roles(connectionId), conversation: { connectionId, model } } })
    await select(model)
    expect((await store.read()).audioInput?.conversation).toBe(true)
    expect(await store.snapshot('conversation')).toMatchObject({ model, audioInput: true })
    await store.recordModelCatalog({ connectionId, connectionRevision: connection.revision,
      checkedAt: '2027-01-01T00:00:00.000Z', source: 'live', capabilitiesVerified: false,
      models: [{ id: model, metadata: { id: model, inputModalities: ['text', 'image'] } }] })
    expect((await store.read()).audioInput?.conversation).toBeFalsy()
    expect((await store.snapshot('conversation')).audioInput).toBeUndefined()
    await select('gpt-6.2-sol')
    expect((await store.snapshot('conversation')).audioInput).toBeUndefined()
  } finally { catalog.mockRestore() }
})

it('keeps an unchanged OAuth connection and metadata revision usable through the actual credential resolver', async () => {
  const f = await loggedInFixture()
  const noop = await f.store.saveConnection({ id: f.connection.id, expectedRevision: f.connection.revision, connection: f.configuration })
  expect(noop).toMatchObject({ hasCredential: true, connection: { revision: f.connection.revision, auth: f.connection.auth } })
  const changed = await f.store.saveConnection({ id: f.connection.id, expectedRevision: noop.connection.revision,
    connection: { ...f.configuration, billing: { kind: 'prepaid' } } })
  expect(changed.hasCredential).toBe(true)
  expect(changed.connection.revision).toBe(f.connection.revision + 1)
  const store = new ExecutionSettingsStore(f.options)
  const client = new ChatGPTOAuthClient({ clientId: 'test-client', originator: 'test-fixture', redirectURI: 'http://localhost:1455/auth/callback',
    persistence: createOAuthSecurePersistence(store), fetch: async () => { throw new Error('unexpected network') } })
  await expect(client.resolveCredential(changed.connection)).resolves.toEqual({ accessToken: 'test-access', accountId: 'test-account' })
  await expect(client.resolveCredential(f.connection)).resolves.toEqual({ accessToken: 'test-access', accountId: 'test-account' })
  expect((await store.snapshot('conversation')).connection.revision).toBe(changed.connection.revision)
})

it('serializes refresh across old and metadata-only OAuth versions and does not resurrect a revoked login', async () => {
  const f = await loggedInFixture()
  const changed = await f.store.saveConnection({ id: f.connection.id, expectedRevision: f.connection.revision,
    connection: { ...f.configuration, billing: { kind: 'prepaid' } } })
  const oldRef = f.connection.auth.credentialRef, newRef = changed.connection.auth.credentialRef
  const active: string[] = [], order: string[] = []
  const refresh = (ref: string) => f.store.withOAuthLease(ref, async () => {
    active.push(ref); expect(active).toHaveLength(1)
    const entry = await f.store.readOAuthCredential(ref)
    order.push(entry.credential!.accessToken)
    if (entry.credential!.accessToken === 'test-access') {
      await new Promise(resolve => setTimeout(resolve, 5))
      expect(await f.store.compareAndSetOAuthCredential(ref, entry.version, { ...entry.credential!, accessToken: 'fresh', refreshToken: 'rotated' })).toBe(true)
    }
    active.pop()
  })
  await Promise.all([refresh(oldRef), refresh(newRef)])
  expect(order).toEqual(['test-access', 'fresh'])
  const pending = await f.store.readOAuthCredential(newRef)
  await f.store.revokeConnection(f.connection.id)
  expect(await f.store.compareAndSetOAuthCredential(newRef, pending.version, pending.credential)).toBe(false)
  expect((await f.store.readOAuthCredential(oldRef)).credential).toBeNull()
  expect((await f.store.readOAuthCredential(newRef)).credential).toBeNull()
  expect((await f.store.read()).connections[0]).toMatchObject({ hasCredential: false, revoked: true })
})

it('does not carry an OAuth login to a different account or endpoint', async () => {
  const f = await loggedInFixture()
  const changed = await f.store.saveConnection({ id: f.connection.id, expectedRevision: f.connection.revision,
    connection: { ...f.configuration, accountId: 'different-account' } })
  expect(changed.hasCredential).toBe(false)
  expect((await f.store.readOAuthCredential(changed.connection.auth.credentialRef)).credential).toBeNull()
  await expect(f.store.snapshot('conversation')).rejects.toMatchObject({ code: 'credential-unavailable' })
})
