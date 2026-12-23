// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { ExecutionSettingsDesktopService } from '../../src/main/workbench/providers/executionSettingsService'
import type { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import type { OAuthDesktopService } from '../../src/main/workbench/providers/OAuthDesktopService'

const query = { type: 'chatgpt-usage', id: 'second', revision: 2 }
function fixture() {
  const connections = ['first', 'second'].map(id => ({
    hasCredential: true, revoked: false, connection: { id, revision: 2, provider: 'openai', protocol: 'chatgpt-responses',
      baseURL: 'https://chatgpt.com/backend-api/codex', auth: { kind: 'oauth' }, accountId: id + '-account' },
  }))
  const read = vi.fn(async () => ({ connections }))
  const resolveCredential = vi.fn(async () => ({ accessToken: 'test-secret', accountId: 'second-account' }))
  const transport = vi.fn<typeof fetch>()
  const service = new ExecutionSettingsDesktopService({ read } as unknown as ExecutionSettingsStore, transport,
    { resolveCredential } as unknown as OAuthDesktopService)
  return { service, read, target: connections[1]!, transport, resolveCredential }
}

it('queries only the requested login on demand and exposes only window facts', async () => {
  const { service, read, transport, resolveCredential, target } = fixture()
  await service.operate({ type: 'read' })
  expect(read).toHaveBeenCalledWith({ includeAccountEmails: true })
  expect(transport).not.toHaveBeenCalled()
  transport.mockResolvedValue(Response.json({ email: 'hidden@example.org', credits: { balance: 123 }, rate_limit: {
    primary_window: { used_percent: 100, limit_window_seconds: 604800, reset_at: 1799000000 },
    secondary_window: { used_percent: 0, limit_window_seconds: 18000, reset_at: null },
  } }))
  expect(await service.operate(query)).toEqual({ windows: [
    { seconds: 604800, usedPercent: 100, resetsAt: 1799000000 }, { seconds: 18000, usedPercent: 0 },
  ] })
  expect(read).toHaveBeenLastCalledWith()
  expect(resolveCredential).toHaveBeenCalledWith(target.connection, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(transport).toHaveBeenCalledWith('https://chatgpt.com/backend-api/wham/usage', expect.objectContaining({
    method: 'GET', redirect: 'error', headers: expect.objectContaining({ 'chatgpt-account-id': 'second-account', Authorization: 'Bearer test-secret' }),
  }))
})

it('rejects caller URLs and stale, revoked or non-Codex connections before resolving a credential', async () => {
  const { service, target, transport, resolveCredential } = fixture()
  await expect(service.operate({ ...query, url: 'https://invalid.example' })).rejects.toMatchObject({ code: 'invalid-settings-request' })
  await expect(service.operate({ ...query, revision: 1 })).rejects.toMatchObject({ code: 'chatgpt-usage-unavailable' })
  target.revoked = true
  await expect(service.operate(query)).rejects.toMatchObject({ code: 'chatgpt-usage-unavailable' })
  target.revoked = false
  target.connection.protocol = 'openai-responses'
  await expect(service.operate(query)).rejects.toMatchObject({ code: 'chatgpt-usage-unavailable' })
  expect(resolveCredential).not.toHaveBeenCalled()
  expect(transport).not.toHaveBeenCalled()
})

it('can renew a rejected grant once, preserves unusual window lengths and filters malformed windows', async () => {
  const { service, transport, resolveCredential } = fixture()
  resolveCredential.mockResolvedValueOnce({ accessToken: 'old', accountId: 'second-account' })
  transport.mockResolvedValueOnce(new Response(null, { status: 401 })).mockResolvedValueOnce(Response.json({
    rate_limit: { primary_window: { used_percent: null, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 7.5, limit_window_seconds: 86400 } },
  }))
  expect(await service.operate(query)).toEqual({ windows: [{ seconds: 86400, usedPercent: 7.5 }] })
  expect(resolveCredential).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ rejectedAccessToken: 'old' }))
  expect(transport).toHaveBeenCalledTimes(2)
})

it('keeps rejected usage responses out of UI errors and leaves account settings readable', async () => {
  const { service, transport } = fixture()
  transport.mockResolvedValueOnce(new Response('test-secret', { status: 429 }))
  await expect(service.operate(query)).rejects.toMatchObject({ code: 'chatgpt-usage-http', message: expect.not.stringContaining('test-secret') })
  expect(transport).toHaveBeenCalledTimes(1)
  await expect(service.operate({ type: 'read' })).resolves.toHaveProperty('connections.length', 2)
})
