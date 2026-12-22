// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { pageEntry } from '../../src/main/workbench/execution/htmlCreation'
import { OpenAIResponsesProvider } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import { ExecutionSettingsDesktopService } from '../../src/main/workbench/providers/executionSettingsService'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { OAuthDesktopService } from '../../src/main/workbench/providers/OAuthDesktopService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { modelToolWireName } from '../../src/main/workbench/providers/OpenAIChatProvider'
import type { ModelEvent, ModelRequest } from '../../src/shared/workbench/modelProvider'

const endpoint = 'https://api.openai.com/v1'
const connection = {
  id: 'plan', revision: 2, provider: 'openai', protocol: 'openai-responses', baseURL: endpoint,
  accountId: 'subject', auth: { kind: 'oauth', credentialRef: 'ref' }, billing: { kind: 'subscription' },
  capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'supported' },
} as const
const selection = { connection, model: 'gpt-6-luna', parameters: { reasoning_effort: 'max' } }
const credentials = { accountId: connection.accountId, accessToken: 'plan-fixture' }
const completed = (output: object[]) => new Response('data: ' + JSON.stringify({ type: 'response.completed',
  response: { id: 'resp', status: 'completed', output } }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } })

it('sends the HTML menu and continues with native tool history and screenshot through the public plan route', async () => {
  const input: ModelRequest = { requestId: 'page', selection: { ...selection,
    parameters: { ...selection.parameters, max_tokens: 32, temperature: 0.5, top_p: 0.9 } },
    messages: [{ role: 'user', content: '做一页图文' }], sessionAffinity: { key: 'local-only' },
    tools: pageEntry(ordinaryTools.find(tool => tool.name === 'view.check')!, true) }
  const output = [{ type: 'reasoning', encrypted_content: 'opaque' },
    { type: 'function_call', name: modelToolWireName('html.create'), call_id: 'call', arguments: '{"content":"<p>好</p>"}' }]
  const fetch = vi.fn(async (_url: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) => completed(output))
  const credentialResolver = vi.fn(async () => 'wrong-key')
  const provider = new OpenAIResponsesProvider({ fetch, credentialResolver, oauthCredentialResolver: async () => credentials })
  const events: ModelEvent[] = []
  for await (const event of provider.stream(input)) events.push(event)
  const done = events.at(-1)
  expect(done).toMatchObject({ type: 'response.completed', toolCalls: [{ name: 'html.create' }] })
  if (done?.type !== 'response.completed') throw new Error('missing completion')
  const [url, init] = fetch.mock.calls[0]!
  expect(url).toBe(endpoint + '/responses')
  expect(init?.headers).toEqual({ 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer plan-fixture' })
  expect(credentialResolver).not.toHaveBeenCalled()
  expect(init?.body).toBe(serializeModelPayload(input))
  const body = JSON.parse(String(init?.body))
  expect(body).toMatchObject({ stream: true, store: false, service_tier: 'default', reasoning: { effort: 'max' } })
  expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual(['html.create', 'tools.load'].map(modelToolWireName))
  expect(body.tools[0].parameters.properties.illustration).toBeDefined()
  for (const key of ['max_output_tokens', 'max_tokens', 'top_p', 'temperature', 'prompt_cache_key']) expect(body).not.toHaveProperty(key)
  const next = JSON.parse(serializeModelPayload({ selection: { ...selection, parameters: { service_tier: 'priority' } },
    messages: [...input.messages, done.assistant, { role: 'tool', tool_call_id: 'call', content: '已保存' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }] }))
  expect(next.service_tier).toBe('priority')
  expect(next.input).toEqual([...body.input, ...output, { type: 'function_call_output', call_id: 'call', output: '已保存' },
    { role: 'user', content: [{ type: 'input_image', image_url: 'data:image/png;base64,AA==' }] }])
})

it('never consults a key or another endpoint when a plan login is invalid', async () => {
  const credentialResolver = vi.fn(async () => 'wrong-key'), fetch = vi.fn(async () => completed([]))
  const oauthCredentialResolver = vi.fn(async () => ({ ...credentials, accountId: 'another' }))
  const provider = new OpenAIResponsesProvider({ credentialResolver, oauthCredentialResolver, fetch })
  for (const baseURL of ['https://proxy.invalid/v1', endpoint]) {
    const events: ModelEvent[] = []
    for await (const event of provider.stream({ requestId: 'invalid', selection: { ...selection, connection: { ...connection, baseURL } },
      messages: [{ role: 'user', content: '测试' }] })) events.push(event)
    expect(events.at(-1)).toMatchObject({ type: 'response.failed', failure: { outcome: 'not-sent', kind: baseURL === endpoint ? 'auth' : 'configuration' } })
  }
  expect(oauthCredentialResolver).toHaveBeenCalledTimes(1)
  expect(credentialResolver).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('discovers listed plan models and probes tools with the stored login and no Codex headers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'plan-models-'))
  try {
    const store = new ExecutionSettingsStore({ directory,
      encryption: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: bytes => Buffer.from(bytes).toString() },
      modelKnowledge: { knownModels: async () => [], find: async () => undefined, enrich: async (_, models) => models } })
    const { id, auth, revision, ...base } = connection
    const draft = await store.saveConnection({ connection: { ...base, authKind: auth.kind, accountId: 'pending-login' } })
    const target = await store.reserveOAuthLogin(draft.connection.id, draft.connection.revision)
    await store.compareAndSetOAuthCredential(target.credentialRef, 0, { ...credentials, connectionId: target.connectionId, revision: target.revision,
      plan: { hostId: target.plan!.hostId, clientId: 'test-client' }, refreshToken: 'fixture', expiresAt: Date.now() + 3_600_000 })
    const oauth = new OAuthDesktopService({ store, openExternal: async () => { throw Error('unexpected-login') },
      fetch: async () => { throw Error('unexpected-refresh') } })
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith('/models')) return Response.json({ models: [
        { slug: selection.model, visibility: 'list', supported_reasoning_levels: [{ effort: 'max' }] },
        { slug: 'ignored', visibility: 'hide' }, { slug: 'another', visibility: 'list' }] })
      const [tool] = JSON.parse(String(init?.body)).tools
      return completed([{ type: 'function_call', name: tool.name, call_id: 'probe', arguments: JSON.stringify({ token: tool.parameters.properties.token.const }) }])
    })
    const service = new ExecutionSettingsDesktopService(store, transport, oauth)
    const catalog = await service.operate({ type: 'discover-models', id: target.connectionId, revision: target.revision })
    expect(catalog).toMatchObject({ models: [{ id: selection.model, reasoningEfforts: [{ effort: 'max' }] }, { id: 'another' }] })
    const { profile } = await store.read()
    const saved = await store.saveProfile({ expectedRevision: profile.revision,
      roles: { ...profile.roles, conversation: { connectionId: target.connectionId, model: selection.model } } })
    const probe = await service.operate({ type: 'probe-capabilities', expectedProfileRevision: saved.revision, role: 'conversation', checks: ['tools'] })
    expect(probe).toMatchObject({ facts: { tools: { status: 'supported' } } })
    expect(transport.mock.calls.map(([url]) => url)).toEqual([endpoint + '/models', endpoint + '/responses'])
    for (const [, init] of transport.mock.calls) {
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer plan-fixture' })
      expect(init?.headers).not.toHaveProperty('chatgpt-account-id')
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})
