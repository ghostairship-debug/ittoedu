// @vitest-environment node
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { expect, it } from 'vitest'
import { ChatGPTOAuthClient, type ChatGPTOAuthSecurePersistence, type OAuthSecureEntry } from '../../src/main/workbench/providers/ChatGPTOAuthClient'
import type { ModelConnectionSnapshot } from '../../src/shared/workbench/modelProvider'

const issuer = 'https://auth.openai.com', baseURL = 'https://api.openai.com/v1'
const hostId = 'urn:uuid:cee00a94-7d88-4c3f-a735-a2d44015a436', clientId = 'issued-client'
const redirectURI = 'http://127.0.0.1:48756/auth/callback'
const target = { connectionId: 'direct', revision: 2, credentialRef: 'local', plan: { hostId } }
const connection: ModelConnectionSnapshot = { id: 'direct', revision: 2, accountId: 'person', protocol: 'openai-responses',
  auth: { kind: 'oauth', credentialRef: 'local' }, billing: { kind: 'subscription' }, provider: 'openai', baseURL,
  capabilities: { stream: 'supported', reasoning: 'supported', tools: 'supported', vision: 'unknown' } }
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')

function fixture(fault?: string) {
  let now = 1_000_000, nonce: string
  let saved: OAuthSecureEntry = { version: 0, credential: null }
  const persistence: ChatGPTOAuthSecurePersistence = {
    read: async () => structuredClone(saved), withLease: async (_, operation) => operation(),
    compareAndSet: async (_, version, credential) => {
      if (version !== saved.version) return false
      saved = { credential: structuredClone(credential), version: version + 1 }
      return true
    },
  }
  const posts: URLSearchParams[] = []
  const transport: typeof fetch = async (url, init) => {
    if (url === issuer + '/.well-known/jwks.json' && init?.method === 'GET')
      return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'local' }] })
    if (url !== issuer + '/api/accounts/oauth/token' || init?.method !== 'POST') throw new Error('unexpected request')
    const fields = new URLSearchParams(String(init.body))
    posts.push(fields)
    if (fields.get('grant_type') === 'refresh_token')
      return Response.json({ token_type: 'bearer', access_token: 'renewed', refresh_token: 'rotated', expires_in: 3600 })
    const claims = { iss: issuer, aud: clientId, sub: 'person', nonce, iat: 1000, exp: 1100, ...(fault && { [fault]: 'wrong' }) }
    const jwt = encode({ alg: 'RS256', kid: 'local' }) + '.' + encode(claims)
    const signature = sign('RSA-SHA256', Buffer.from(jwt), keys.privateKey).toString('base64url')
    return Response.json({ token_type: 'Bearer', id_token: jwt + '.' + (fault === 'signature' ? 'invalid' : signature),
      access_token: 'opaque', refresh_token: 'initial', expires_in: 120,
      scope: fault === 'scope' ? 'openid profile email' : 'resource.invoke openid chatgpt.tokens.use.direct offline_access' })
  }
  const make = () => new ChatGPTOAuthClient({ clientId: 'legacy', originator: 'test', redirectURI, persistence, now: () => now, fetch: transport })
  const client = make()
  async function start(registered = false) {
    const flow = await client.beginAuthorization(registered ? { ...target, expectedAccountId: 'person', plan: { hostId, clientId } } : target)
    const url = new URL(flow.authorizationURL), params = url.searchParams
    nonce = params.get('nonce')!
    const finish = (id?: string) => client.completeAuthorization(flow.loginId,
      redirectURI + '?code=local-code&state=' + params.get('state') + (id ? '&client_id=' + id : ''))
    return { url, params, finish }
  }
  return { start, posts, make, port: () => saved, expire: () => { now += 120_000 } }
}

it('signs in to the public plan resource, then reuses the registered client and rotates the refresh token after restart', async () => {
  const f = fixture(), { url, params, finish } = await f.start()
  expect(url.origin + url.pathname).toBe(issuer + '/api/accounts/authorize')
  expect(Object.fromEntries(params)).toMatchObject({ client_id: 'dynamic_agent_client', ext_agent_host_id: hostId,
    resource: baseURL, redirect_uri: redirectURI, code_challenge_method: 'S256', nonce: expect.any(String),
    agent_name_hint: '果铃工作台', scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct' })
  expect(await finish(clientId)).toEqual({ credentialRef: 'local', connectionId: 'direct', revision: 2, accountId: 'person', expiresAt: 1_120_000 })
  expect(Object.fromEntries(f.posts[0])).toMatchObject({ grant_type: 'authorization_code', client_id: clientId, resource: baseURL, redirect_uri: redirectURI })
  expect(createHash('sha256').update(f.posts[0].get('code_verifier')!).digest('base64url')).toBe(params.get('code_challenge'))
  const restarted = f.make()
  await expect(restarted.resolveCredential({ ...connection, protocol: 'chatgpt-responses' })).rejects.toMatchObject({ code: 'credential-revoked-or-mismatched' })
  await expect(restarted.resolveCredential({ ...connection, baseURL: 'https://elsewhere.test' })).rejects.toMatchObject({ code: 'wrong-connection-protocol' })
  f.expire()
  expect(await restarted.resolveCredential(connection)).toEqual({ accessToken: 'renewed', accountId: 'person' })
  expect(Object.fromEntries(f.posts[1])).toEqual({ grant_type: 'refresh_token', client_id: clientId, refresh_token: 'initial', resource: baseURL })
  expect(f.port().credential).toMatchObject({ accountId: 'person', refreshToken: 'rotated', plan: { hostId, clientId } })
})

it('reuses only the selected registration, even when the returning callback omits client_id', async () => {
  const f = fixture(), first = await f.start()
  await expect(first.finish()).rejects.toMatchObject({ code: 'invalid-plan-registration' })
  const other = await f.start(true)
  await expect(other.finish('different')).rejects.toMatchObject({ code: 'invalid-plan-registration' })
  expect(f.posts).toHaveLength(0)
  const returning = await f.start(true)
  expect(returning.params.get('client_id')).toBe(clientId)
  expect(returning.params.has('agent_name_hint')).toBe(false)
  await expect(returning.finish()).resolves.toMatchObject({ accountId: 'person' })
  expect(f.posts[0].get('client_id')).toBe(clientId)
})

it.each(['signature', 'iss', 'aud', 'nonce', 'exp', 'scope', 'sub'])('rejects invalid %s without committing a credential', async fault => {
  const f = fixture(fault), { finish } = await f.start(true)
  await expect(finish()).rejects.toMatchObject({ code: fault === 'scope' ? 'plan-usage-not-authorized' : fault === 'sub' ? 'account-mismatch' : 'invalid-id-token' })
  expect(f.port().credential).toBeNull()
})
