// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import type { ExecutionConnectionConfiguration } from '../../src/shared/workbench/executionSettings'
import { OPENAI_PLAN_BASE_URL } from '../../src/shared/workbench/modelRouting'

const direct: ExecutionConnectionConfiguration = {
  provider: 'openai', protocol: 'openai-responses', baseURL: OPENAI_PLAN_BASE_URL, accountId: 'pending-login',
  authKind: 'oauth', billing: { kind: 'subscription' },
  capabilities: { stream: 'unknown', tools: 'unknown', reasoning: 'unknown', vision: 'unknown' },
}
const codex: ExecutionConnectionConfiguration = {
  ...direct, protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
}
const models = [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }]
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'plan-connection-'))
  onTestFinished(() => rm(directory, { force: true, recursive: true }))
  const records: string[] = []
  const open = () => new ExecutionSettingsStore({ directory, encryption: {
    isEncryptionAvailable: () => true,
    encryptString: text => Uint8Array.of(records.push(text) - 1),
    decryptString: bytes => records[bytes[0]!]!,
  }, modelKnowledge: { knownModels: async () => [], find: async () => undefined, enrich: async (_, input) => input } })
  const store = open()
  async function login(connection: ExecutionConnectionConfiguration) {
    const saved = await store.saveConnection({ connection })
    const target = await store.reserveOAuthLogin(saved.connection.id, saved.connection.revision)
    const credential = { connectionId: target.connectionId, revision: target.revision, accountId: 'fixture-user',
      accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresAt: Date.now() + 600_000,
      ...(target.plan && { plan: { hostId: target.plan.hostId, clientId: 'issued-client' } }) }
    expect(await store.compareAndSetOAuthCredential(target.credentialRef, 0, credential)).toBe(true)
    return target
  }
  return { store, directory, login, open }
}

it('reuses the plan registration across restarts and renewal without exposing it through settings', async () => {
  const { store, directory, login, open } = await fixture()
  const first = await login(direct)
  expect(first.plan?.hostId).toMatch(/^urn:uuid:/)
  const entry = await store.readOAuthCredential(first.credentialRef)
  expect(entry.credential?.plan).toEqual({ hostId: first.plan!.hostId, clientId: 'issued-client' })
  expect(await store.compareAndSetOAuthCredential(first.credentialRef, entry.version, { ...entry.credential!, refreshToken: 'rotated' })).toBe(true)
  const reopened = open()
  const next = await reopened.reserveOAuthLogin(first.connectionId, first.revision)
  expect(next.plan).toEqual(entry.credential!.plan)
  expect(next.expectedAccountId).toBe('fixture-user')
  await reopened.settleOAuthCancellation(next.credentialRef)
  expect((await reopened.readOAuthCredential(first.credentialRef)).credential?.refreshToken).toBe('rotated')
  const disk = await readFile(join(directory, 'execution-settings-v1.json'), 'utf8')
  expect(disk + JSON.stringify(await reopened.read())).not.toMatch(/urn:uuid:|issued-client|rotated|fixture-access/)
})

it('assigns only text defaults to a plan and does not treat its login as an Images API credential', async () => {
  const { store, login } = await fixture()
  const plan = await login(direct)
  await store.applyOAuthModelDefaults(plan.connectionId, plan.revision, models, { fillEmpty: true })
  const { roles } = (await store.read()).profile
  expect(roles).toMatchObject({ conversation: { connectionId: plan.connectionId, followOAuthDefault: true },
    compression: { connectionId: plan.connectionId }, imageGenerate: null, imageEdit: null })
  await store.saveProfile({ roles })
  await expect(store.saveProfile({ roles: { ...roles, imageEdit: { connectionId: plan.connectionId, model: 'gpt-image-2' } } }))
    .rejects.toMatchObject({ code: 'unsupported-image-connection' })
  const other = await store.saveConnection({ connection: { ...direct, baseURL: 'https://proxy.invalid/v1' } })
  await expect(store.reserveOAuthLogin(other.connection.id, 1)).rejects.toMatchObject({ code: 'invalid-oauth-connection' })
})

it('keeps one Codex login for text, compression and images after adding an optional plan connection', async () => {
  const { store, login, open } = await fixture()
  const primary = await login(codex)
  await store.applyOAuthModelDefaults(primary.connectionId, primary.revision, models, { fillEmpty: true })
  const before = (await store.read()).profile
  expect(before.roles.vision).toBeNull() // The main model handles image inputs.
  for (const role of ['conversation', 'compression', 'imageGenerate', 'imageEdit'] as const)
    expect(before.roles[role]?.connectionId).toBe(primary.connectionId)
  const plan = await login(direct)
  await store.applyOAuthModelDefaults(plan.connectionId, plan.revision, models, { fillEmpty: true })
  expect((await open().read()).profile).toEqual(before)
})

it('changes to the optional plan only by role selection, preserving images, explicit APIs and frozen runs', async () => {
  const { store, login } = await fixture()
  const old = await login(codex), plan = await login(direct)
  const api = await store.saveConnection({ connection: { ...direct, authKind: 'api-key', billing: { kind: 'metered' } }, apiKey: 'fixture-key' })
  const main = { connectionId: old.connectionId, model: 'gpt-6-luna', parameters: { reasoning_effort: 'max', service_tier: 'default' } }
  const { roles } = await store.saveProfile({ roles: { conversation: main, vision: { ...main, model: 'gpt-6.2-sol' },
    compression: { ...main, connectionId: api.connection.id }, imageGenerate: { ...main, model: 'gpt-image-2.6-flare' },
    imageEdit: { ...main, model: 'gpt-image-2.6-sunburst' } } })
  const frozen = await store.snapshot('conversation')
  await store.recordModelCatalog({ connectionId: plan.connectionId, connectionRevision: plan.revision,
    checkedAt: new Date().toISOString(), models, source: 'live', capabilitiesVerified: false })
  expect((await store.read()).profile.roles).toEqual(roles)
  await store.applyOAuthModelDefaults(plan.connectionId, plan.revision, models, { fillEmpty: true })
  expect((await store.read()).profile.roles).toEqual(roles)
  const chosen = { ...roles, conversation: { ...main, connectionId: plan.connectionId } }
  await store.saveProfile({ roles: chosen })
  await store.applyOAuthModelDefaults(old.connectionId, old.revision, models, { fillEmpty: true })
  expect((await store.read()).profile.roles).toEqual(chosen)
  expect((await store.snapshot('conversation')).connection.protocol).toBe('openai-responses')
  expect((await store.snapshot('imageGenerate')).connection.protocol).toBe('chatgpt-responses')
  expect(frozen.connection.protocol).toBe('chatgpt-responses')
})
