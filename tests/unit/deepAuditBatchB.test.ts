// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { GlxWorkspace } from '../../src/core/glx/workspace'
import { htmlSourceLocation } from '../../src/core/v2/htmlLocation'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'
import { ResidentMcpServer } from '../../src/main/workbench/external/ResidentMcpServer'
import { McpClientService, type McpClientConnection } from '../../src/main/workbench/externalTools/McpClientService'
import { relocateOfficeDraft, openOfficeDraft, advanceOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { parseProject } from '../../src/core/v2/guolingProject'
import { createHash } from 'node:crypto'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'

const cleanups: (() => Promise<unknown> | unknown)[] = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })

it('ResidentMcpServer rejects non-exact application/json content-type and bodies over 16 MiB', async () => {
  const server = new ResidentMcpServer({
    initialize: async () => ({ sessionId: 's', instructions: '' }),
    terminate: () => {},
    request: async () => ({}),
  })
  cleanups.push(() => server.stop())
  const started = await server.start(0)
  if (started.state !== 'running') throw new Error('server failed to start')
  const url = `http://127.0.0.1:${started.port}/mcp`
  const badType = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/jsonp', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
  expect(badType.status).toBe(415)
  const oversized = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: 'x'.repeat(16 * 1024 * 1024 + 16),
  })
  expect(oversized.status).toBe(413)
})

it('McpClientService isolates caller abort during shared discover and normalizes dedup key order', async () => {
  let finishList!: (value: { tools: readonly { name: string; description?: string; inputSchema: Record<string, unknown> }[] }) => void
  const listTools = vi.fn(() => new Promise<{ tools: readonly { name: string; description?: string; inputSchema: Record<string, unknown> }[] }>(resolve => { finishList = resolve }))
  const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
  const connection: McpClientConnection = {
    namespace: 'demo',
    transport: { kind: 'streamable-http', endpoint: 'https://example.com/mcp' },
    tools: [{ name: 'read', effect: 'read' }],
  }
  const service = new McpClientService({ connection, connect: async () => ({ listTools, callTool, close: async () => {} }) })
  service.beginRun('r1', { allowedTools: ['read'], writeAllowed: false })
  const abortA = new AbortController()
  const pA = service.discover('r1', abortA.signal)
  const pB = service.discover('r1')
  abortA.abort()
  expect(await pA).toMatchObject({ status: 'stopped' })
  await vi.waitFor(() => expect(listTools).toHaveBeenCalledTimes(1))
  finishList({ tools: [{ name: 'read', inputSchema: { type: 'object' } }] })
  expect(await pB).toMatchObject({ status: 'available', tools: [{ remoteName: 'read' }] })
  expect(listTools).toHaveBeenCalledTimes(1)

  const first = await service.invoke({ runId: 'r1', operationId: 'op1', name: 'mcp.demo.read', arguments: { a: 1, b: { x: 1, y: 2 } } })
  const second = await service.invoke({ runId: 'r1', operationId: 'op1', name: 'mcp.demo.read', arguments: { b: { y: 2, x: 1 }, a: 1 } })
  expect(second).toEqual(first)
  expect(callTool).toHaveBeenCalledTimes(1)
})

it('relocateOfficeDraft keeps bindingVersion strictly monotonic across relocations', () => {
  const owner = {}
  const base1 = { path: 'D:/a/book.xlsx', fileVersion: 'v1', bindingVersion: 1 }
  const draft = openOfficeDraft(owner, base1)
  advanceOfficeDraft(owner, draft, new Uint8Array([1]), true)
  advanceOfficeDraft(owner, draft, new Uint8Array([2]), true)
  const beforeVersion = draft.binding.bindingVersion
  expect(beforeVersion).toBeGreaterThan(1)
  const moved = relocateOfficeDraft(owner, base1, { path: 'D:/b/book.xlsx', fileVersion: 'v1', bindingVersion: 1 })
  expect(moved!.binding.bindingVersion).toBe(beforeVersion + 1)
})

it('GlxSourceTools surfaces mergeTextOverrides detached notice', async () => {
  const original = writeHtmlTextOverrides('<h1>旧标题</h1>', [{
    selector: 'h1', index: 0, before: '旧标题', after: '手改标题',
  }])
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'p1', title: 't', entry: 'index.html' },
    deck: { pages: [{ id: 'start', title: 's', path: 'index.html', width: 1280, height: 720 }], toc: [{ pageIds: ['start'] }] },
    canvas: { blocks: [], cameras: [], states: [] },
    bindings: { links: [] },
    files: { 'index.html': original },
  })
  const version = (await executeGlxSourceTool({
    revision: 1,
    snapshot: () => project,
    commit: async () => 2,
  }, { name: 'file.read', input: { path: 'index.html' } }))
  const expectedVersion = (version as { kind: 'read'; data: { version: string } }).data.version
  const result = await executeGlxSourceTool({
    revision: 1,
    snapshot: () => project,
    commit: async () => 2,
  }, { name: 'file.write', input: { mode: 'replace', path: 'index.html', expectedVersion, content: '<p>完全重写的正文</p>' } })
  expect(result).toMatchObject({ kind: 'read', data: { notice: expect.stringContaining('手改与新源码冲突或目标已失效') } })
})

it('preparePortableHtml resolves uppercase cw-resource hex digests', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const key = createHash('sha256').update(bytes).digest('hex')
  const html = `<img src="cw-resource:${key.toUpperCase()}">`
  const out = await preparePortableHtml({
    filename: 'index.html',
    text: html,
    bytes: Buffer.from(html),
    closure: {
      html,
      localReferences: ['x.png'],
      externalReferences: [],
      unsupportedReferences: [],
      siblingFiles: new Map(),
      diagnostics: [],
      remoteReferences: [],
      resources: [{ key, mediaType: 'image/png', bytes, source: 'embedded' }],
    },
  } as unknown as Parameters<typeof preparePortableHtml>[0], [])
  const text = new TextDecoder().decode(out)
  expect(text).toContain('data:image/png;base64,AQIDBA==')
})

it('htmlSourceLocation handles malformed percent encoding without throwing URIError', () => {
  const { tokens } = scanHtmlSource('<base href="bad%ZZ/">')
  expect(htmlSourceLocation('pages/index.html', tokens)).toEqual({ owner: 'pages/index.html' })
})

it('GlxWorkspace cleanup ignores undeletable dead-PID directories without poisoning ready', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'glx-ws-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'glx-sessions')
  await mkdir(root, { recursive: true })
  const stale = path.join(root, 'session-999999-00000000-0000-4000-8000-000000000001')
  await mkdir(stale)
  await writeFile(path.join(stale, 'x'), '1')
  const fsMod = await import('node:fs')
  const spy = vi.spyOn(fsMod.promises, 'rm').mockRejectedValueOnce(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
  try {
    const ws = new GlxWorkspace(dir)
    await expect(ws.ready).resolves.toBeUndefined()
  } finally { spy.mockRestore() }
})

it('nativePythonProcess caps stdout at 8 MiB and sets truncated on overflow', async () => {
  const { runPythonProcess } = await import('../../src/main/workbench/compute/nativePythonProcess')
  const result = await runPythonProcess(process.execPath, ['-e', "process.stdout.write('a'.repeat(9 * 1024 * 1024))"])
  expect(result.code).toBe(0)
  expect(result.truncated).toBe(true)
  expect(Buffer.byteLength(result.stdout, 'utf8')).toBe(8 * 1024 * 1024)
})
