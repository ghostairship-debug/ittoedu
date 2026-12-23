import { createServer } from 'node:http'
import type { Page } from '@playwright/test'

/** Isolated Electron test profile. Only the model response is simulated. */
export async function studioProposalModel(page: Page) {
  const model = 'fixture-studio'
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  let answer: unknown
  const server = createServer((req, res) => { void (async () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404); res.end(); return }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    const delta = { role: 'assistant', content: JSON.stringify(answer ?? { changes: [] }) }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ id: 'studio-' + requests.length, model,
      choices: [{ index: 0, delta, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })().catch(() => res.destroy()) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const close = async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  try {
    const baseURL = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1'
    await page.evaluate(async ({ baseURL, model }) => {
      const api = window.desktopAPI.executionSettings!
      const { connection } = await api.saveConnection({ apiKey: 'local-fixture-only', connection: {
        provider: 'fixture-studio', protocol: 'openai-chat', baseURL, authKind: 'api-key',
        accountId: 'local-studio', billing: { kind: 'unknown' } } })
      await api.discoverModels(connection.id, connection.revision)
      const { profile } = await api.read()
      await api.saveProfile({ expectedRevision: profile.revision, roles: { ...profile.roles,
        conversation: { connectionId: connection.id, model } } })
    }, { baseURL, model })
    await page.reload()
    return { requests, close, reply(next: unknown) { answer = next } }
  } catch (error) { await close(); throw error }
}
