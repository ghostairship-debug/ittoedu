// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:net'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { CallToolResultSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ViewObservationService, type ViewObservationServiceOptions } from '../../src/main/workbench/observation/ViewObservationService'
import { ObservationImageStore } from '../../src/main/workbench/observation/ObservationImageStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { agentFileTools } from '../../src/core/tools/AgentFileExtensions'
import { describeTools } from '../../src/core/tools/ToolCatalog'
import { toolFailed } from '../../src/core/tools/modelToolResult'
import type { ToolResult } from '../../src/shared/workbench/tools'
import type { ComputeJobInput } from '../../src/shared/workbench/compute'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { externalUiStateSchema } from '../../src/shared/workbench/external'
import type { ExternalFilePort } from '../../src/main/workbench/external/ExternalMcpService'
import { mcpObjectInputSchema } from '../../src/main/workbench/external/mcpObjectInputSchema'
import type { AgentFileService } from '../../src/main/workbench/execution/AgentFileService'
import type { ExternalApproval } from '../../src/main/workbench/external/ExternalMcpService'
import { callTool, residentMcpFixture, type ResidentToolReply } from '../helpers/residentMcpFixture'
import { OpenImageService } from '../../src/main/workbench/assetSources/OpenImageService'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { artifactDeliverySource } from '../../src/core/tools/HostArtifactTools'
import { loadToolsDefinition } from '../../src/core/tools/ToolRegistration'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import type { LocalToolRunner } from '../../src/main/workbench/delegation/LocalToolRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'

const cleanups: (() => Promise<unknown>)[] = []

it('creates missing parents only inside the authorized workspace over MCP', async () => {
  const f = await fixture(), client = await f.connect('missing-parent')
  const input = { path: 'new-lesson/plan.md', mode: 'create', content: '策划' }
  const outside = path.join(f.second, input.path)
  const failed = await callTool(client, 'file.write', { ...input, path: outside })
  expect(failed.isError).toBe(true)
  expect(failed.structuredContent.result).toMatchObject({ kind: 'error', code: 'tool-failed', data: { pendingCreationPath: outside } })
  await expect(realpath(path.dirname(outside))).rejects.toMatchObject({ code: 'ENOENT' })
  const written = await callTool(client, 'file.write', input)
  expect(written.isError).toBe(false)
  expect(written.structuredContent.result).toMatchObject({ kind: 'read', data: { path: path.join(f.root, input.path), saved: true } })
  expect(await readFile(path.join(f.root, input.path), 'utf8')).toBe('策划')
  const recent = await callTool(client, 'operation.recent')
  expect(data(recent).operations.some((entry: { tool: string; status: string }) => entry.tool === 'file.write' && entry.status === 'failed')).toBe(true)
})
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

async function fixture(options: { confirm?: (request: ExternalApproval) => boolean | Promise<boolean>; files?: (files: AgentFileService) => ExternalFilePort;
  permission?: 'full' | 'workspace' | 'ask' | 'read-only'; port?: number; enabled?: boolean } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'g20-resident-mcp-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const workspace = path.join(directory, 'space'), second = path.join(directory, 'second')
  await mkdir(workspace); await mkdir(second)
  await writeFile(path.join(workspace, 'notes.md'), 'AAA BBB')
  await writeFile(path.join(second, 'other.md'), '另一个空间')
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const events = new ExecutionEventStore({ directory: path.join(directory, 'events') })
  const mcp = await residentMcpFixture({ host, directory, workspaceRoot: workspace, appendEvent: event => events.append(event), confirm: options.confirm, files: options.files,
    settings: { permission: options.permission ?? 'workspace', ...(options.enabled !== undefined ? { enabled: options.enabled } : {}), ...(options.port !== undefined ? { port: options.port } : {}) } })
  cleanups.push(async () => {
    await mcp.close()
    for (const item of host.registry.listIdentities()) if (host.registry.get(item.documentId).glx)
      await host.registry.close(item.documentId, { discardDirty: true })
  })
  await mcp.conversations.registerWorkspace({ workspaceId: 'second', rootPath: await realpath(second), managed: false, authorization: 'user-selected' })
  return { directory, workspace, second, host, events, ...mcp }
}
const data = (reply: { structuredContent: { result: any } }) => reply.structuredContent.result.data
function expectSameAuthorState(actual: DocumentSnapshot, expected: DocumentSnapshot) {
  for (const field of ['documentId', 'epoch', 'revision', 'model', 'binding', 'dirty', 'undoDepth', 'redoDepth'] as const)
    expect(actual[field], field).toEqual(expected[field])
}

it.each(['workspace', 'read-only'] as const)('recovers an unknown tool with the actual %s names without sending unsolicited schemas or executing an alias', async permission => {
  const f = await fixture({ permission }), client = await f.connect('unknown-tool-recovery')
  const opened = data(await callTool(client, 'file.open', { path: 'notes.md' }))
  const before = f.host.registry.get(opened.documentId).read()
  const listed = (await client.listTools()).tools
  const execute = vi.spyOn(f.host.tools, 'execute')
  const rejected = await callTool(client, 'text.read', { target: opened.target })
  expect(rejected.isError).toBe(true)
  expect(rejected.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-tool',
    data: { requestedName: 'text.read', recovery: { catalog: { method: 'tools/list' } } } })
  const recovery = data(rejected).recovery.tools as Array<{ name: string }>
  const read = recovery.find(tool => tool.name === 'read')!
  expect(read).toBeDefined()
  expect(read).toEqual({ name: 'read' })
  expect(JSON.stringify(recovery)).not.toContain('inputSchema')
  expect(recovery.every(tool => listed.some(actual => actual.name === tool.name))).toBe(true)
  expect(recovery.every(tool => tool.name === 'tools.load' || tool.name.split('.').at(-1) === 'read')).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  const resumed = await callTool(client, read.name, { target: opened.target })
  expect(resumed.isError).toBe(false)
  expect(JSON.stringify(data(resumed))).toContain('AAA BBB')
  const loaded = await callTool(client, 'tools.load', { names: ['text.read'] })
  expect(data(loaded)).toMatchObject({ unavailable: [{ name: 'text.read', code: 'unknown-tool' }],
    recovery: { tools: expect.arrayContaining([{ name: 'read' }]) } })
  expect(JSON.stringify(data(loaded))).not.toContain('inputSchema')
  const listRejected = await callTool(client, 'tools.list')
  expect(listRejected.structuredContent.result).toMatchObject({ kind: 'error', code: 'unknown-tool',
    data: { recovery: { catalog: { method: 'tools/list' } } } })
  expect(f.host.registry.get(opened.documentId).read()).toMatchObject({ revision: before.revision, dirty: before.dirty, model: before.model })
  expect(await readFile(path.join(f.root, 'notes.md'), 'utf8')).toBe('AAA BBB')
  expect(f.approvals).toEqual([])
})

it('keeps an undeclared client on one complete text envelope and an explicit frozen bridge', async () => {
  const f = await fixture(), client = await f.connect('unknown', null)
  const changed = vi.fn()
  client.setNotificationHandler(ToolListChangedNotificationSchema, changed)
  expect(client.getServerCapabilities()?.tools?.listChanged).toBe(false)
  await client.listTools()
  const text = async (name: string, args: Record<string, unknown>, ticket?: string) => {
    const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args,
      ...(ticket && { _meta: { 'guoling/ticket': ticket } }) }))
    expect(reply).not.toHaveProperty('structuredContent')
    expect(reply.content[0]?.type).toBe('text')
    const first = reply.content[0]!
    if (first.type !== 'text') throw new Error('Missing MCP body')
    return JSON.parse(first.text)
  }
  expect(JSON.stringify(await text('tools.load', {}))).not.toContain('inputSchema')
  const loaded = await text('tools.load', { names: ['file.write'] })
  expect(loaded.result.data.tools[0]).toMatchObject({ name: 'file.write', inputSchema: expect.any(Object),
    invocation: { name: 'tools.call' } })
  expect(JSON.stringify(loaded).match(/"inputSchema":/g)).toHaveLength(1)
  const input = { mode: 'create', path: 'single.txt', content: 'once' }
  const write = await text('tools.call', { name: 'file.write', input }, 'one')
  expect(write).toMatchObject({ ticket: 'one', operationScope: { workspaceId: 'space', runId: expect.any(String) },
    result: { kind: 'read', data: { saved: true, afterVersion: expect.any(String) } } })
  expect(await text('file.write', input, 'one')).toMatchObject({ ...write, replayed: true })
  expect((await text('file.write', { ...input, content: 'two' }, 'one')).result.code).toBe('operation-payload-mismatch')
  expect(await readFile(path.join(f.root, input.path), 'utf8')).toBe('once')
  expect(changed).not.toHaveBeenCalled()
})

it('loads exact names and families together over real MCP while diagnosing unavailable names individually', async () => {
  const f = await fixture(), client = await f.connect('exact-tool-discovery')
  const changed = vi.fn()
  client.setNotificationHandler(ToolListChangedNotificationSchema, changed)
  const document = await f.host.createGlx(createGlxModel({ title: 'Discovery' }))
  await f.host.saveGlx(document.documentId, path.join(f.workspace, 'discovery.glx'))
  expect((await callTool(client, 'file.read', { path: 'discovery.glx' })).isError).toBe(false)
  const initial = (await client.listTools()).tools
  expect(initial.find(tool => tool.name === 'tools.load')!.inputSchema).toEqual(loadToolsDefinition.inputSchema)
  expect(initial.some(tool => tool.name === 'office.inspect')).toBe(false)
  const named = await callTool(client, 'tools.load', { names: ['office.inspect', 'not.registered', 'local.run'] })
  expect(named.isError, JSON.stringify(named.structuredContent.result)).toBe(false)
  expect(data(named)).toMatchObject({ tools: [expect.objectContaining({ name: 'office.inspect' })], unavailable: [
    { name: 'not.registered', code: 'unknown-tool' }, { name: 'local.run', code: 'service-unavailable' },
  ] })
  expect((await client.listTools()).tools.some(tool => tool.name === 'office.inspect')).toBe(true)
  const combined = await callTool(client, 'tools.load', { families: ['office'], names: ['project.edit', 'another.unknown'] })
  expect(combined.isError, JSON.stringify(combined.structuredContent.result)).toBe(false)
  expect(data(combined)).toMatchObject({ loaded: ['office'], tools: expect.arrayContaining([
    expect.objectContaining({ name: 'project.edit', inputSchema: expect.any(Object) }),
    expect.objectContaining({ name: 'office.edit', inputSchema: expect.any(Object) }),
  ]),
    unavailable: [{ name: 'another.unknown', code: 'unknown-tool' }] })
  expect((await client.listTools()).tools.some(tool => tool.name === 'office.edit')).toBe(true)
  expect(changed).not.toHaveBeenCalled()
})

it.each([
  ['compute.run', { code: 'print(42)' }],
  ['image.generate', { prompt: 'Draw a coast' }],
  ['image.edit', { prompt: 'Edit the coast', references: ['workspace-image:original-image'] }],
] as const)('rejects %s before selecting a connection or starting a job on workspace permission alone', async (name, input) => {
  const f = await fixture({ permission: 'workspace', confirm: () => false })
  const unexpected = vi.fn(async (): Promise<never> => { throw new Error('Denied operation reached a service') })
  f.host.tools.configureHostServices({
    compute: { usesNativePython: true, start: unexpected, readArtifact: unexpected, cancel: unexpected, cancelRun: async () => {} },
    images: { selection: unexpected, run: unexpected, read: unexpected, stop: unexpected, readResource: unexpected,
      readWorkspaceResource: unexpected },
  })
  const client = await f.connect('workspace-denial')
  const denied = await callTool(client, name, input, 'denied')
  expect(denied.isError).toBe(true)
  expect(denied.structuredContent.result, JSON.stringify(denied.structuredContent.result)).toMatchObject({ code: 'approval-denied' })
  const retry = await callTool(client, 'tools.call', { name, input }, 'denied')
  expect(retry.structuredContent).toMatchObject({ replayed: true, ticket: 'denied', result: { code: 'approval-denied' } })
  expect(f.approvals).toHaveLength(1)
  if (name === 'compute.run') expect(f.approvals[0]?.python).toMatchObject(input)
  else expect(f.approvals[0]?.image).toBeDefined()
  expect(unexpected).not.toHaveBeenCalled()
})

it.each(['workspace', 'ask'] as const)('runs exactly the Python source confirmed once under %s, even if the script changes', async permission => {
  const original = 'print(42)', input = { script: 'chart.py', dependencies: ['matplotlib'] }
  let source = original
  const f = await fixture({ permission, confirm: () => { source = 'print(99)'; return true } })
  const freeze = vi.fn(async () => [{ name: input.script, bytes: Buffer.from(source) }])
  const start = vi.fn(async ({ jobId, runId }: ComputeJobInput) => ({
    jobId, runId, requestDigest: 'fixture', status: 'ready' as const, outputNames: [], artifacts: [],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stopped: false,
  }))
  const unused = async (): Promise<never> => { throw new Error('Unexpected compute service call') }
  f.host.tools.configureHostServices({ computeInputs: { freeze },
    compute: { usesNativePython: true, start, readArtifact: unused, cancel: unused, cancelRun: async () => {} } })
  const client = await f.connect('native-python')
  const submitted = await callTool(client, 'compute.run', input, 'chart')
  expect(submitted.isError, JSON.stringify(submitted.structuredContent.result)).toBe(false)
  expect(data(submitted)).toMatchObject({ status: 'ready' })
  const retry = await callTool(client, 'compute.run', input, 'chart')
  expect(retry.structuredContent).toMatchObject({ replayed: true, ticket: 'chart', result: submitted.structuredContent.result })
  expect(f.approvals).toHaveLength(1)
  expect(f.approvals[0]?.python).toMatchObject({ ...input, code: original })
  expect(freeze).toHaveBeenCalledOnce()
  expect(start).toHaveBeenCalledOnce()
  expect(start.mock.calls[0]![0]).toMatchObject({ code: original, dependencies: input.dependencies, jobId: data(submitted).job })
})

it.each(['full', 'workspace', 'ask', 'read-only', 'stop', 'unknown'] as const)('prepares local MCP commands with the original ticket and preserves %s authority and receipts', async scenario => {
  const f = await fixture({ permission: scenario === 'stop' ? 'workspace' : scenario === 'unknown' ? 'full' : scenario, confirm: async () => {
    if (scenario === 'stop') await f.service.stopSession((await f.service.status()).sessions[0]!.sessionId)
    return scenario === 'stop'
  } })
  const prepare = vi.fn<LocalToolRunner['prepare']>(async (cwd, intent) => ({ executable: process.execPath,
    sandboxExecutable: process.execPath, cwd, args: intent.args ?? [], stdin: intent.stdin }))
  const run = vi.fn<LocalToolRunner['run']>(async taskId => ({ taskId, status: scenario === 'unknown' ? 'unknown' : 'verified',
    artifacts: [], reason: 'local fixture only', externalChangesPossible: false }))
  const delegation = new DelegationJobService({ directory: path.join(f.directory, 'jobs'), copyRootBase: path.join(f.directory, 'copies'),
    localRunner: { prepare, run } as unknown as LocalToolRunner })
  const prepared = vi.spyOn(delegation, 'prepareLocal'), authorized = vi.spyOn(delegation, 'authorizeLocal'), started = vi.spyOn(delegation, 'startLocal')
  f.host.tools.configureHostServices({ jobs: new HostJobService({ delegation, images: {} as ImageGenerationService }), delegation: {
    availability: () => ({ ready: true, reason: '' }), prepareLocal: input => delegation.prepareLocal(input),
    authorizeLocal: input => delegation.authorizeLocal(input), startLocal: input => delegation.startLocal(input),
    startManaged: input => delegation.startManaged(input),
    cancel: (runId, jobId) => delegation.cancel(runId, jobId), cancelRun: runId => delegation.cancelRun(runId),
    readArtifact: (runId, jobId, name) => delegation.readArtifact(runId, jobId, name),
  } })
  const client = await f.connect(`local-${scenario}`), intent = { command: 'fixture.exe', args: ['--fixture'], stdin: 'fixed input', outputs: [] }
  const submitted = await callTool(client, 'local.run', intent, 'same-command')
  if (scenario === 'full' || scenario === 'unknown') {
    expect(submitted.isError, JSON.stringify(submitted.structuredContent.result)).toBe(false)
    expect(f.approvals).toHaveLength(0)
    expect(authorized).toHaveBeenCalledOnce(); expect(started).toHaveBeenCalledOnce()
    expect(prepared.mock.calls[0]![0]).toMatchObject({ taskId: f.host.tools.operationIdentity(submitted.structuredContent.operationScope!.runId, 'same-command'), intent })
    expect(prepared.mock.calls[0]![0]).toMatchObject(authorized.mock.calls[0]![0])
    expect(authorized.mock.calls[0]![0]).toMatchObject(started.mock.calls[0]![0])
    const waited = await callTool(client, 'file.read', { source: 'jobs', job: data(submitted).job, waitMs: 5000 })
    expect(data(waited)).toMatchObject({ terminal: true, status: scenario === 'unknown' ? 'unknown' : 'ready' })
    const replayed = await callTool(client, 'local.run', intent, 'same-command')
    expect(replayed.structuredContent).toMatchObject({ replayed: true, ticket: 'same-command' })
    expect(prepared).toHaveBeenCalledOnce(); expect(authorized).toHaveBeenCalledOnce(); expect(started).toHaveBeenCalledOnce(); expect(run).toHaveBeenCalledOnce()
    await f.service.stopSession((await f.service.status()).sessions[0]!.sessionId)
    await expect(callTool(client, 'local.run', intent, 'after-stop')).rejects.toMatchObject({ code: -32000 })
    expect(run).toHaveBeenCalledOnce()
  } else {
    expect(submitted.isError).toBe(true)
    expect(authorized).not.toHaveBeenCalled(); expect(started).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled()
    if (scenario === 'read-only') { expect(prepare).not.toHaveBeenCalled(); expect(f.approvals).toHaveLength(0) }
    else {
      expect(prepared).toHaveBeenCalledOnce()
      expect(f.approvals).toEqual([expect.objectContaining({ reason: 'ask', local: expect.objectContaining({ executable: process.execPath,
        args: intent.args, stdin: intent.stdin, stdinByteLength: Buffer.byteLength(intent.stdin), outputs: [] }) })])
      if (scenario !== 'stop') expect(submitted.structuredContent.result).toMatchObject({ kind: 'error', code: 'approval-denied' })
    }
  }
})

it.each(['ask', 'outside-workspace', 'denied', 'stop-approved'] as const)('binds artifact %s approval to the actual MCP operation path and frozen resource owner', async scenario => {
  let artifactPhase = false
  const f = await fixture({ permission: scenario === 'ask' ? 'ask' : 'workspace', confirm: async () => {
    if (!artifactPhase) return true
    if (scenario === 'denied') return false
    if (scenario === 'stop-approved') await f.service.stopSession((await f.service.status()).sessions[0]!.sessionId)
    return true
  } })
  const bytes = await readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const images = new OpenImageService({ http: { getJson: async () => { throw new Error('Offline source') },
    getBytes: async () => ({ url: 'https://example.com/fixture.png', contentType: 'image/png', bytes }) },
    libraries: [['openverse', async () => ({ library: 'openverse', excluded: 0, hasMore: false, candidates: [{
      library: 'openverse', providerId: 'fixture', title: 'Offline resource', license: { code: 'cc0', id: 'CC0 1.0', attributionRequired: false },
      sourceName: 'Offline resource', pageUrl: 'https://example.com/fixture', fileUrl: 'https://example.com/fixture.png',
    }] })]] })
  const imageOwner = new ImageGenerationService({ directory: path.join(f.directory, 'images'),
    provider: { generate: async () => { throw new Error('Fetched images must not call a generator') } } })
  f.host.tools.configureHostServices({ openImages: images, beginRun: async grant => { images.beginRun(grant.runId) }, stopRun: runId => { images.stopRun(runId) },
    images: { selection: () => { throw new Error('No model selection for fetched images') },
      run: imageOwner.run.bind(imageOwner), read: imageOwner.read.bind(imageOwner), stop: imageOwner.stop.bind(imageOwner),
      readResource: imageOwner.readResource.bind(imageOwner), registerWorkspaceResource: imageOwner.registerWorkspaceResource.bind(imageOwner),
      readWorkspaceResource: imageOwner.readWorkspaceResource.bind(imageOwner) },
    artifacts: {
      preflight: ({ grant, destination }) => f.host.artifactDeliveries.preflight({ workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination }),
      lookup: (runId, operationId) => f.host.artifactDeliveries.lookup(operationId, runId),
      save: ({ grant, operationId, source, bytes, approvedPaths, assertActive }) => f.host.artifactDeliveries.deliver({ runId: grant.runId, operationId,
        workspaceRoot: grant.fileAccess!.workspaceRoot!, permission: grant.fileAccess!.permission, destination: source.destination,
        ...artifactDeliverySource(source), bytes, approvedTargetPath: approvedPaths?.[0], assertActive }),
    },
  })
  const document = await f.host.createGlx(createGlxModel({ title: 'Resource owner' }))
  await f.host.saveGlx(document.documentId, path.join(f.workspace, 'source.glx'))
  const client = await f.connect('artifact-path-owner')
  expect((await callTool(client, 'file.read', { path: 'source.glx' })).isError).toBe(false)
  const found = data(await callTool(client, 'image.search', { query: 'fixture', limit: 1 }))
  const fetchedReply = await callTool(client, 'image.fetch', { image: found.candidates[0].image })
  expect(fetchedReply.isError, JSON.stringify(fetchedReply.structuredContent.result)).toBe(false)
  const fetched = data(fetchedReply)
  expect(fetched).toMatchObject({ status: 'ready' })
  f.approvals.length = 0
  artifactPhase = true
  const destination = scenario === 'ask' ? 'saved.png' : path.join(f.directory, 'outside.png')
  const target = path.resolve(f.workspace, destination)
  const saved = await callTool(client, 'file.save', { source: fetched.resource, destination })
  expect(f.approvals).toEqual([expect.objectContaining({ paths: [target], reason: scenario === 'ask' ? 'ask' : 'outside-workspace' })])
  if (scenario === 'ask' || scenario === 'outside-workspace') {
    expect(data(saved)).toMatchObject({ status: 'written', path: target, sourceId: fetched.resource })
    expect(await readFile(target)).toEqual(bytes)
  } else {
    expect(saved.isError).toBe(true)
    await expect(readFile(target)).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it('delivers every typed prepared image through the real MCP reply without decoding data.image', async () => {
  const f = await fixture()
  vi.spyOn(f.host.tools, 'resolveRunTool').mockImplementation(async (_run, name) => describeTools([name])[0] ?? null)
  const result: ToolResult = { kind: 'read', data: { status: 'prepared', image: { resourceId: 'unrelated-legacy-value' } }, images: [
    { kind: 'image', source: 'preview', resourceId: 'one', mimeType: 'image/png' },
    { kind: 'image', source: 'preview', resourceId: 'two', mimeType: 'image/webp' },
  ] }
  vi.spyOn(f.host.tools, 'execute').mockResolvedValue(result)
  const prepare = vi.spyOn(f.host.tools, 'prepareResultImages').mockResolvedValue([
    { kind: 'image', bytes: Uint8Array.from([1, 2]), mimeType: 'image/png' },
    { kind: 'image', bytes: Uint8Array.from([3, 4]), mimeType: 'image/webp' },
  ])
  const legacyRead = vi.spyOn(f.host.tools, 'readObservationResource')
  const client = await f.connect('typed-preview-client')
  const reply = await client.callTool({ name: 'image.preview', arguments: { images: ['one', 'two'] } }) as unknown as ResidentToolReply
  expect(reply.isError).toBe(false)
  expect(reply.content).toEqual([
    { type: 'image', data: 'AQI=', mimeType: 'image/png' },
    { type: 'image', data: 'AwQ=', mimeType: 'image/webp' },
  ])
  expect(prepare).toHaveBeenCalledOnce()
  expect(prepare.mock.calls[0]![1]).toBe(result)
  expect(legacyRead).not.toHaveBeenCalled()
})

it('puts pixels only in image blocks, with an addressable single text receipt on an unknown client', async () => {
  const f = await fixture()
  const { documentId, epoch, revision } = await f.host.createGlx(createGlxModel({ title: 'Frame' }))
  f.ui.state = externalUiStateSchema.parse({ workspaceId: 'space', activeDocumentId: documentId, selection: { documentId, epoch, revision,
    targets: [], glxSelection: { pageId: 'start', blockIds: [] } } })
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#205ca9' } }).png().toBuffer()
  const structure = ['Header', 'large'.repeat(1600), 'Footer']
  const capture = vi.fn<ViewObservationServiceOptions['captureIsolated']>(async ({ identity }) =>
    ({ identity, structure, diagnostics: [], png: bytes, width: 120, height: 80 }))
  const observations = new ViewObservationService({ images: new ObservationImageStore(), captureIsolated: capture,
    snapshot: id => f.host.registry.get(id).drain() })
  f.host.tools.configureHostServices({ observations })
  const client = await f.connect('frozen-preview', null)
  const invoke = async (name: string, args: Record<string, unknown>) => {
    const reply = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }))
    expect(reply.isError, JSON.stringify(reply.content[0])).toBe(false)
    expect(reply).not.toHaveProperty('structuredContent')
    const [first, ...rest] = reply.content
    if (first?.type !== 'text') throw new Error('Missing observation receipt')
    expect(first.text).not.toContain('base64,')
    expect(first.text).not.toContain(bytes.toString('base64'))
    return { ...JSON.parse(first.text), blocks: rest }
  }
  const target = (await invoke('workbench.state', {})).result.data.activeDocument.target
  const observed = await invoke('view.observe', { target, clip: { x: 0, y: 0, width: 20, height: 30 } })
  expect(observed.blocks).toHaveLength(1)
  expect(await sharp(Buffer.from(observed.blocks[0].data, 'base64')).metadata()).toMatchObject({ width: 20, height: 30 })
  const { tool, input } = observed.result.data.fullObservationSource.read
  expect({ tool, input }).toEqual({ tool: 'operation.read', input: { ticket: observed.ticket, path: ['data'] } })
  const reread = await invoke(tool, input)
  expect(reread.result.data.value.fullObservation.structure).toEqual(structure)
  expect(reread.result.data.value.fullObservation).not.toHaveProperty('imageDataUrl')
  expect((await invoke(tool, { ...input, path: ['images', 0] })).blocks).toEqual(observed.blocks)
  expect((await invoke(tool, { ...input, path: ['data', 'originalImage'] })).blocks)
    .toEqual([{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }])
  expect((await invoke(tool, { ...input, path: ['data', 'fullObservation', 'image'] })).blocks).toEqual([])
  expect(capture).toHaveBeenCalledOnce()
})

it('keeps pending image jobs non-error on the real MCP transport without claiming completion or resending', async () => {
  const f = await fixture({ confirm: request => !!request.image })
  // Control only the Gateway receipt; exercise the resident server, SDK envelope,
  // session, operation summaries and timeline used by an external image client.
  vi.spyOn(f.host.tools, 'resolveRunTool').mockImplementation(async (_run, name) => describeTools([name])[0] ?? null)
  let receipt: ToolResult = { kind: 'read', data: { job: 'image-pending', status: 'preparing', stopped: false, resources: [] } }
  const execute = vi.spyOn(f.host.tools, 'execute').mockImplementation(async (_run, _operation, call) => call.name === 'file.read'
    ? { kind: 'read', data: { job: 'image-pending', status: 'ready', stopped: false, resources: [{ resource: 'ready-image' }] } } : receipt)
  const client = await f.connect('pending-image-client')
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    await client.callTool({ name, arguments: args }) as unknown as ResidentToolReply
  const pending = await call('image.edit', { prompt: 'Edit the original image', references: ['original-image'] })
  expect(pending.isError).toBe(false)
  expect(data(pending)).toMatchObject({ job: 'image-pending', status: 'preparing' })
  expect(toolFailed('image.edit', receipt)).toBe(true) // Internal task settlement still remains unfinished.
  const recent = await call('operation.recent')
  expect(recent.isError, JSON.stringify(recent.structuredContent.result)).toBe(false)
  expect(data(recent).operations[0]).toMatchObject({ status: 'pending' })
  const conversation = (await f.conversations.listConversations('space'))[0]!
  const timeline = await f.events.snapshot(conversation.conversationId)
  const imageEvent = timeline.items.find(item => item.type === 'tool' && item.data.toolName === 'image.edit')!
  expect(imageEvent.data).toMatchObject({ status: 'pending' })
  expect(imageEvent.data.error).toBeUndefined()
  const status = await call('file.read', { source: 'jobs', job: data(pending).job })
  expect(status.isError).toBe(false)
  expect(data(status)).toMatchObject({ job: 'image-pending', status: 'ready' })
  expect(f.approvals).toHaveLength(1)
  expect(execute.mock.calls.filter(call => call[2].name === 'image.edit')).toHaveLength(1)
  expect((await f.service.status()).sessions).toHaveLength(1)
  for (const state of ['running', 'failed', 'unknown', 'stopped'] as const) {
    receipt = { kind: 'read', data: { job: `image-${state}`, status: state, stopped: state === 'stopped', resources: [] } }
    const result = await call('image.edit', { prompt: `Controlled ${state}`, references: ['original-image'] })
    expect(result.isError).toBe(state !== 'running')
    expect(data(result).status).toBe(state)
  }
})

it('serves the resident MCP protocol with the static file definitions, professional tools, tickets and canonical writes', async () => {
  const f = await fixture()
  const status = await f.service.status()
  expect(status).toMatchObject({ state: 'running', settings: { enabled: true, permission: 'workspace' } })
  const client = await f.connect('Claude Code')
  const listed = (await client.listTools()).tools
  const names = listed.map(tool => tool.name)
  await f.host.tools.beginRun({ runId: 'professional', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: f.root } })
  const professional = await f.host.tools.describeRun('professional')
  const core = f.host.tools.ordinaryTools()
  const localOnly = ['file.versions', 'file.archive']
  expect(names).toEqual(expect.arrayContaining([...professional.map(tool => tool.name), ...agentFileTools.map(tool => tool.name).filter(name => !localOnly.includes(name)),
    'tools.load', 'tools.call', 'workspace.list', 'workspace.switch', 'workbench.state', 'operation.recent']))
  for (const tool of core) expect(listed.find(item => item.name === tool.name)!.inputSchema).toMatchObject(tool.inputSchema)
  for (const retired of ['file.open', 'file.create', 'file.observe', 'file.reconcile', 'file.search', 'project.list', 'project.read'])
    expect(names).not.toContain(retired)
  for (const name of [...localOnly, 'file.create', 'batch']) {
    expect(names).not.toContain(name)
    expect((await callTool(client, name, {})).structuredContent.result).toMatchObject({ code: 'unknown-tool' })
  }
  for (const name of [...localOnly, 'file.create', 'batch', 'file.open', 'file.observe', 'file.reconcile']) {
    expect((await callTool(client, 'tools.call', { name, input: {} })).structuredContent.result).toMatchObject({ code: 'unknown-tool' })
  }
  expect(data(await callTool(client, 'tools.load', { names: localOnly })).tools).toEqual([])
  expect(names).not.toContain('course.createFromHtml')
  const htmlImport = await callTool(client, 'tools.load', { names: ['file.write', 'course.createFromHtml'] })
  expect(data(htmlImport)).toMatchObject({ unavailable: [{ name: 'course.createFromHtml', code: 'unknown-tool' }],
    tools: [{ name: 'file.write', inputSchema: expect.any(Object) }] })
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('course.createFromHtml')
  // MCP exposes additive root properties for native discovery; every canonical
  // branch and execution constraint must remain in the transport descriptor.
  for (const tool of professional) expect(listed.find(item => item.name === tool.name)!.inputSchema).toMatchObject(tool.schema)
  // Project editing requires a writable project even in a writable directory.
  expect(describeTools(['project.edit'])[0]!.name).toBe('project.edit')
  expect(names).not.toContain('project.edit')

  const read = await callTool(client, 'file.read', { path: 'notes.md' })
  expect(read.isError, JSON.stringify(read.structuredContent.result)).toBe(false)
  expect(JSON.stringify(data(read))).toContain('AAA BBB')
  const opened = await callTool(client, 'file.open', { path: 'notes.md' })
  expect(data(opened)).toMatchObject({ writable: true })
  const children = await callTool(client, 'listChildren', { target: data(opened).target })
  const range = data(children)[0].target
  const applied = await callTool(client, 'text.replace', { target: range, content: '你好😀 CCC' })
  expect(applied.structuredContent).toMatchObject({ result: { kind: 'document-operation', result: { status: 'applied' } } })
  expect(applied.structuredContent.ticket).toEqual(expect.any(String))
  const document = f.host.registry.list().find(item => item.binding.kind === 'file' && item.binding.path.endsWith('notes.md'))!
  expect(document).toMatchObject({ undoDepth: 1, dirty: true, model: { source: '你好😀 CCC' } })

  const conversation = (await f.conversations.listConversations('space')).find(item => item.title === '外部 AI · Claude Code')!
  expect(conversation.runIndex.externalPortIds).toEqual([status.sessions[0]?.sessionId ?? (await f.service.status()).sessions[0]!.sessionId])
  const timeline = await f.events.snapshot(conversation.conversationId)
  expect(timeline.items.every(item => item.source === 'external-mcp')).toBe(true)
  expect(timeline.items.some(item => item.type === 'document.commit')).toBe(true)
  expect(timeline.items.some(item => ['run.end', 'reasoning', 'usage'].includes(item.type))).toBe(false)
  expect(JSON.stringify([conversation, timeline, await f.service.status()])).not.toContain("Authorization")
  // The current lifecycle treats only pending calls as work; an idle resident
  // connection stays available without holding an active-operation barrier.
  expect(f.service.activity()).toEqual([])
  expect((await f.service.status()).sessions).toHaveLength(1)

  const large = '中文'.repeat(800_000)
  const written = await callTool(client, 'file.write', { mode: 'create', path: 'large.md', content: large })
  expect(written.isError).toBe(false)
  expect(await readFile(path.join(f.workspace, 'large.md'), 'utf8')).toBe(large)
})

it('S12-T03 answers an undelivered write with its original receipt, executes again once delivered, and refuses late writes after stop', async () => {
  let release!: () => void, gate: Promise<void> | undefined, executions = 0
  const f = await fixture({ files: real => ({
    execute: async (...args) => { if (args[1] === 'file.write') { executions++; await gate } return real.execute(...args) },
    preflightMutation: (...args) => real.preflightMutation(...args), releaseRun: runId => real.releaseRun(runId),
  }) })
  const client = await f.connect('Codex')
  const args = { mode: 'replace', path: 'notes.md', content: '第一版' }
  gate = new Promise(resolve => { release = resolve })
  const controller = new AbortController()
  const first = client.callTool({ name: 'file.write', arguments: args }, undefined, { signal: controller.signal })
  await expect.poll(() => executions).toBe(1)
  controller.abort()
  await expect(first).rejects.toThrow()
  release()
  const recent = async () => data(await callTool(client, 'operation.recent')).operations
  await expect.poll(async () => (await recent())[0]?.delivered).toBe(false)
  const replay = await callTool(client, 'file.write', args)
  expect(replay.structuredContent.replayed).toBe(true)
  expect(replay.structuredContent.ticket).toBe((await recent())[0].ticket)
  expect(replay.content.some(item => item.text?.includes('未重复执行'))).toBe(true)
  expect(executions).toBe(1)
  await expect.poll(async () => (await recent())[0]?.delivered).toBe(true)
  const again = await callTool(client, 'file.write', args)
  expect(again.structuredContent.replayed).toBeUndefined()
  expect(executions).toBe(2)
  expect(await readFile(path.join(f.workspace, 'notes.md'), 'utf8')).toBe('第一版')

  // An explicit ticket keeps the Gateway's exact-identity semantics: same call returns its receipt, altered payload is refused.
  const opened = await callTool(client, 'file.open', { path: 'notes.md' })
  const range = data(await callTool(client, 'listChildren', { target: data(opened).target }))[0].target
  const explicit = await callTool(client, 'text.replace', { target: range, content: '第二版' }, 'client-ticket-1')
  expect(explicit.structuredContent).toMatchObject({ ticket: 'client-ticket-1', result: { result: { status: 'applied' } } })
  const repeated = await callTool(client, 'text.replace', { target: range, content: '第二版' }, 'client-ticket-1')
  expect(repeated.structuredContent.result.result.operationId).toBe(explicit.structuredContent.result.result.operationId)
  const altered = await callTool(client, 'text.replace', { target: range, content: '篡改' }, 'client-ticket-1')
  expect(altered.structuredContent.result).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  const document = f.host.registry.list().find(item => item.binding.kind === 'file' && item.binding.path.endsWith('notes.md'))!
  expect(document).toMatchObject({ undoDepth: 1, model: { source: '第二版' } })

  const sessionId = (await f.service.status()).sessions[0]!.sessionId
  await f.service.stopSession(sessionId)
  await expect(callTool(client, 'file.write', { mode: 'replace', path: 'notes.md', content: '迟到' })).rejects.toThrow('已被用户在果铃中停止')
  expect((await f.service.status()).sessions[0]).toMatchObject({ stopped: true })
  expect(f.host.registry.get(document.documentId).read().model).toMatchObject({ source: '第二版' })
  const reconnected = await f.connect('Codex')
  expect((await callTool(reconnected, 'file.read', { path: 'notes.md' })).isError).toBe(false)
})

it('reports an occupied port without starting, recovers on a new port, and disconnects every session when disabled', async () => {
  const blocker: Server = createServer()
  await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise(resolve => blocker.close(resolve)))
  const busy = (blocker.address() as { port: number }).port
  const f = await fixture({ port: busy })
  const occupied = await f.service.status()
  expect(occupied).toMatchObject({ state: 'port-in-use', endpoint: `http://127.0.0.1:${busy}/mcp` })
  expect(occupied.message).toContain(`端口 ${busy} 已被其他程序占用`)
  expect(occupied.message).toContain('设置')
  const running = await f.service.configure({ port: 0 })
  expect(running.state).toBe('running')
  const left = await f.connect('Gemini CLI'), right = await f.connect('OpenCode')
  await callTool(left, 'workspace.list'); await callTool(right, 'workspace.list')
  expect((await f.service.status()).sessions).toHaveLength(2)
  const disabled = await f.service.configure({ enabled: false })
  expect(disabled).toMatchObject({ state: 'disabled', sessions: [] })
  await expect(left.listTools()).rejects.toThrow()
})

it('S12-T06 binds sessions to the app workspace, switches spaces, isolates handles and asks before writing outside', async () => {
  const f = await fixture({ confirm: request => request.reason !== 'outside-workspace' })
  f.ui.state = { workspaceId: 'second' }
  const second = await f.connect('Codex')
  expect(data(await callTool(second, 'workspace.list'))).toMatchObject({ current: 'second' })
  expect(JSON.stringify(data(await callTool(second, 'file.read', { path: 'other.md' })))).toContain('另一个空间')
  f.ui.state = { workspaceId: 'space' }
  const first = await f.connect('Claude Code')
  const opened = data(await callTool(first, 'file.open', { path: 'notes.md' }))
  const foreign = await callTool(second, 'read', { target: opened.target })
  expect(foreign.isError).toBe(true)
  const outside = await callTool(first, 'file.write', { mode: 'create', path: path.join(f.second, 'leak.md'), content: '越界' })
  expect(outside.structuredContent.result).toMatchObject({ kind: 'error', code: 'approval-denied' })
  expect(f.approvals.at(-1)).toMatchObject({ clientName: 'Claude Code', reason: 'outside-workspace' })
  await expect(readFile(path.join(f.second, 'leak.md'))).rejects.toThrow()
  const switched = data(await callTool(second, 'workspace.switch', { workspaceId: 'space' }))
  expect(switched).toMatchObject({ workspaceId: 'space' })
  expect(JSON.stringify(data(await callTool(second, 'file.read', { path: 'notes.md' })))).toContain('AAA BBB')
  expect((await callTool(second, 'file.read', { path: 'other.md' })).isError).toBe(true)
})

it('gives the foreground selection actionable handles through the read-only workbench state', async () => {
  const f = await fixture()
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const client = await f.connect('Claude Code')
  const state = data(await callTool(client, 'workbench.state'))
  expect(state.documents).toEqual([expect.objectContaining({ documentId: document.documentId, name: 'notes.md', active: true, dirty: false })])
  expect(state.activeDocument).toMatchObject({ documentId: document.documentId, writable: true })
  expect(state.selection.targets).toEqual([{ kind: 'markdown-range', target: expect.any(String) }])
  expect(f.host.registry.get(document.documentId).read().revision).toBe(document.revision)
  const applied = await callTool(client, 'text.replace', { target: state.selection.targets[0].target, content: '选中处' })
  expect(applied.structuredContent.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(f.host.registry.get(document.documentId).read().model).toMatchObject({ source: 'AAA 选中处' })
})

it.each(['workspace', 'read-only'] as const)('narrows only after explicit mapped focus, preserving discovery and %s authority', async permission => {
  const f = await fixture({ permission })
  const execute = vi.fn(async (): Promise<never> => { throw new Error('Discovery must not issue an Office edit') })
  f.host.tools.configureHostServices({ office: { execute } })
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  const residentClient = await f.connect('Resident discovery client')
  const resident = (await residentClient.listTools()).tools.map(tool => tool.name)
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const client = await f.connect('Explicit focus client', { listChanged: true, structuredContent: true })
  expect(client.getServerCapabilities()?.tools?.listChanged).toBe(true)
  const refreshes: ReturnType<typeof client.listTools>[] = []
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => { refreshes.push(client.listTools()) })
  const initial = (await client.listTools()).tools.map(tool => tool.name)
  expect(initial).toEqual(resident)
  expect(initial).toEqual(expect.arrayContaining(['file.read', 'tools.load', 'workbench.state']))
  for (const name of ['asset.search', 'project.read', 'project.apply', 'object.update', 'office.inspect'])
    expect(initial, name).not.toContain(name)
  const state = data(await callTool(client, 'workbench.state'))
  expect(state.selection).toMatchObject({ documentId: document.documentId,
    targets: [{ kind: 'markdown-range', target: expect.any(String) }] })
  expect(state.activeDocument.writable).toBe(permission === 'workspace')
  await vi.waitFor(() => expect(refreshes).toHaveLength(1))
  const focused = (await refreshes[0]!).tools.map(tool => tool.name)
  expect(focused).toEqual(expect.arrayContaining(['read', 'inspect', 'listChildren', 'file.read', 'tools.load']))
  expect(focused).not.toContain('asset.search')
  expect(focused).not.toContain('project.read')
  expect(focused).not.toContain('project.apply')
  expect(focused.includes('text.replace')).toBe(permission === 'workspace')
  expectSameAuthorState(f.host.registry.get(document.documentId).read(), document)

  const retired = await callTool(client, 'tools.load', { names: ['project.read'] })
  expect(data(retired)).toMatchObject({ tools: [], unavailable: [{ name: 'project.read', code: 'unknown-tool' }] })
  const beforeOffice = (await client.listTools()).tools.map(tool => tool.name)
  expect(beforeOffice).not.toContain('project.read')
  // Explicit discovery after the narrowing assertions adds one real schema,
  // without replacing the frozen session's read/write authority below.
  const office = await callTool(client, 'tools.load', { names: ['office.inspect'] })
  expect(office.isError).toBe(false)
  const schema = describeTools(['office.inspect'])[0]!.schema
  expect(data(office).tools).toEqual([{ name: 'office.inspect' }])
  expect(JSON.stringify(office)).not.toContain('inputSchema')
  expect(office.content).toEqual([])
  await vi.waitFor(() => expect(refreshes).toHaveLength(2))
  const refreshed = (await refreshes[1]!).tools
  const definition = refreshed.find(tool => tool.name === 'office.inspect')!
  expect(definition.inputSchema).toEqual(mcpObjectInputSchema(schema))
  expect(definition.inputSchema).toMatchObject({ ...schema, properties: {
    path: expect.any(Object), find: expect.any(Object), object: expect.any(Object),
  } })
  const inspect = new AjvJsonSchemaValidator().getValidator(definition.inputSchema)
  expect(inspect({ path: 'report.xlsx' }).valid).toBe(true)
  expect(inspect({ path: '' }).valid).toBe(false)
  expect(inspect({ path: 0 }).valid).toBe(false)
  const withOffice = refreshed.map(tool => tool.name)
  expect(data(await callTool(client, 'tools.load', { names: ['office.inspect'] })).tools).toEqual([{ name: 'office.inspect' }])
  expect(refreshes).toHaveLength(2)
  expect(withOffice.filter(name => !beforeOffice.includes(name))).toEqual(['office.inspect'])
  expect(withOffice.filter(name => name !== 'office.inspect')).toEqual(beforeOffice)
  expect(execute).not.toHaveBeenCalled()
  expect((await f.service.status()).sessions.find(session => session.clientName === 'Explicit focus client')!.permission).toBe(permission)
  const target = state.selection.targets[0].target
  expect((await callTool(client, 'read', { target })).structuredContent.result).toMatchObject({ kind: 'read', data: { text: 'BBB' } })
  const edited = await callTool(client, 'text.replace', { target, content: '选中处' })
  const fileWrite = await callTool(client, 'file.write', { mode: 'create', path: 'profile-rights.txt', content: 'workspace grant' })
  if (permission === 'read-only') {
    expect(edited.isError).toBe(true)
    expect(fileWrite.isError).toBe(true)
    expectSameAuthorState(f.host.registry.get(document.documentId).read(), document)
    await expect(readFile(path.join(f.workspace, 'profile-rights.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  } else {
    expect(edited.structuredContent.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(f.host.registry.get(document.documentId).read()).toMatchObject({ model: { source: 'AAA 选中处' }, undoDepth: 1, dirty: true })
    expect(fileWrite.isError).toBe(false)
    expect(await readFile(path.join(f.workspace, 'profile-rights.txt'), 'utf8')).toBe('workspace grant')
  }
  expect(await readFile(path.join(f.workspace, 'notes.md'), 'utf8')).toBe('AAA BBB')
  expect(f.approvals).toEqual([])
})

it('freezes the first precise disclosure per run, preserves exact-name discovery and resets it on rebind', async () => {
  const f = await fixture()
  const course = await f.host.createGlx(createGlxModel({ title: 'Focus disclosure', entry: 'index.html', files: {
    'card.html': Buffer.from('<p>Card</p>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ cameras: [], states: [],
      blocks: [{ id: 'card', pageId: 'start', path: 'card.html', frame: { x: 10, y: 20, w: 100, h: 50, z: 1 } }] })),
  } }))
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  f.ui.state = { workspaceId: 'space', activeDocumentId: course.documentId }
  const client = await f.connect('Frozen disclosure client')
  const generalNames = (await client.listTools()).tools.map(tool => tool.name)
  expect(generalNames).toEqual(expect.arrayContaining(['file.read', 'tools.load', 'workbench.state']))
  for (const name of ['asset.search', 'project.list', 'project.read', 'project.apply', 'object.update', 'office.inspect'])
    expect(generalNames, name).not.toContain(name)
  expect(data(await callTool(client, 'workbench.state')).selection).toBeNull()
  expect((await client.listTools()).tools.map(tool => tool.name)).toContain('project.edit')

  const current = { documentId: course.documentId, epoch: course.epoch, revision: course.revision, targets: [],
    glxSelection: { pageId: 'start', blockIds: ['card'] } }
  f.ui.state = externalUiStateSchema.parse({ ...f.ui.state, selection: current })
  const focused = data(await callTool(client, 'workbench.state'))
  expect(focused.documents).toContainEqual(expect.objectContaining({ documentId: course.documentId, kind: 'glx-v2' }))
  expect(focused.selection).toEqual(current)
  expect(focused.activeDocument.target).toEqual(expect.any(String))
  const contentNames = (await client.listTools()).tools.map(tool => tool.name)
  expect(contentNames).toEqual(expect.arrayContaining(['file.read', 'project.edit']))
  expect(contentNames).not.toContain('object.update')
  expect(contentNames).not.toContain('project.list')
  const files = await callTool(client, 'file.list', { source: 'project', project: focused.activeDocument.target })
  expect(files.isError, JSON.stringify(files.structuredContent.result)).toBe(false)
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('project.list')
  const original = { kind: 'source-asset', path: 'card.html' }
  f.ui.state = externalUiStateSchema.parse({ ...f.ui.state, selection: { documentId: course.documentId,
    epoch: course.epoch, revision: course.revision, targets: [original] } })
  const source = data(await callTool(client, 'workbench.state'))
  expect(source.selection.targets).toEqual([{ ...original, target: expect.any(String) }])
  expect(source.selection).not.toHaveProperty('glxSelection')
  for (const stale of [{ revision: current.revision + 1 }, { glxSelection: { pageId: 'start', blockIds: ['missing'] } }]) {
    f.ui.state = externalUiStateSchema.parse({ ...f.ui.state, selection: { ...current, ...stale } })
    expect(data(await callTool(client, 'workbench.state'))).toMatchObject({ selection: null,
      selectionUnavailable: { code: 'selection-changed' } })
  }

  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const later = data(await callTool(client, 'workbench.state'))
  expect(later.selection.targets[0].kind).toBe('markdown-range')
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.read', 'project.edit']))

  const id = (await f.service.status()).sessions[0]!.sessionId
  await f.service.configureSession(id, 'full')
  // A fresh run resets the focused profile and prior named discoveries to the
  // same lightweight general catalog; it does not preload the GLX asset schema.
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(generalNames)
  expect((await f.service.status()).sessions[0]!.permission).toBe('full')
  const rebound = data(await callTool(client, 'workbench.state'))
  expect(rebound.selection.targets[0].kind).toBe('markdown-range')
  const reboundNames = (await client.listTools()).tools.map(tool => tool.name)
  expect(reboundNames).not.toContain('asset.search')
  expect(reboundNames).not.toContain('project.list')
  expect(reboundNames).not.toContain('project.edit')
  expect((await callTool(client, 'read', { target: rebound.selection.targets[0].target })).isError).toBe(false)
  expect((await callTool(client, 'read', { target: later.selection.targets[0].target })).isError).toBe(true)
  expectSameAuthorState(f.host.registry.get(course.documentId).read(), course)
  expectSameAuthorState(f.host.registry.get(document.documentId).read(), document)
})

it.each(['workspace', 'read-only'] as const)('maps the versioned foreground range through human edits without changing %s authority', async permission => {
  const f = await fixture({ permission })
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const client = await f.connect('Versioned focus client'), session = f.host.registry.get(document.documentId)
  expect(await session.execute({ documentId: document.documentId, epoch: document.epoch, baseRevision: document.revision,
    operationId: `human-prefix-${permission}`, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: '人改 AAA BBB' } } }))
    .toMatchObject({ status: 'applied' })
  const humanDraft = session.read()
  const state = data(await callTool(client, 'workbench.state'))
  expect(state.selection).toMatchObject({ documentId: document.documentId, epoch: document.epoch, revision: humanDraft.revision })
  expect(state.activeDocument.writable).toBe(permission !== 'read-only')
  expect(state.selectionUnavailable).toBeUndefined()
  const target = state.selection.targets[0].target
  expect((await callTool(client, 'read', { target })).structuredContent.result).toMatchObject({ kind: 'read', data: { text: 'BBB' } })
  const edited = await callTool(client, 'text.replace', { target, content: '选中处' })
  if (permission === 'read-only') {
    expect(edited.structuredContent.result).toMatchObject({ kind: 'error' })
    expectSameAuthorState(session.read(), humanDraft)
  } else {
    expect(edited.structuredContent.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(session.read()).toMatchObject({ model: { source: '人改 AAA 选中处' }, undoDepth: 2, dirty: true })
  }
  expect(await readFile(path.join(f.workspace, 'notes.md'), 'utf8')).toBe('AAA BBB')
})

it('reports a changed foreground range or epoch without substituting a page or document selection', async () => {
  const f = await fixture()
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const client = await f.connect('Conflicting focus client'), session = f.host.registry.get(document.documentId)
  expect(await session.execute({ documentId: document.documentId, epoch: document.epoch, baseRevision: document.revision,
    operationId: 'human-overlap', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'AAA 人的新正文' } } }))
    .toMatchObject({ status: 'applied' })
  const humanDraft = session.read()
  const conflict = data(await callTool(client, 'workbench.state'))
  expect(conflict).toMatchObject({ selection: null, selectionUnavailable: { code: 'selection-changed' } })
  expect(conflict.activeDocument).toMatchObject({ documentId: document.documentId, writable: true })
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, epoch: 'obsolete-epoch', revision: humanDraft.revision,
      targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  expect(data(await callTool(client, 'workbench.state'))).toMatchObject({ selection: null, selectionUnavailable: { code: 'selection-changed' } })
  expectSameAuthorState(session.read(), humanDraft)
})

it('keeps legacy page identities readable but diagnoses unversioned text offsets instead of issuing current edit handles', async () => {
  const f = await fixture()
  const document = await f.host.internalAPI.open(path.join(f.workspace, 'notes.md'))
  f.ui.state = { workspaceId: 'space', activeDocumentId: document.documentId,
    selection: { documentId: document.documentId, targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const client = await f.connect('Legacy text focus client')
  expect(data(await callTool(client, 'workbench.state'))).toMatchObject({ selection: null,
    selectionUnavailable: { code: 'selection-version-missing' }, activeDocument: { documentId: document.documentId, writable: true } })
  const unmappedNames = (await client.listTools()).tools.map(tool => tool.name)
  expect(unmappedNames).toEqual(expect.arrayContaining(['file.read', 'tools.load', 'workbench.state']))
  for (const name of ['asset.search', 'project.read', 'project.apply', 'office.inspect'])
    expect(unmappedNames, name).not.toContain(name)
  f.ui.state = { ...f.ui.state, selection: { documentId: document.documentId, epoch: document.epoch, revision: document.revision,
    targets: [{ kind: 'markdown-range', from: 4, to: 7 }] } }
  const mapped = data(await callTool(client, 'workbench.state'))
  expect(mapped.selection.targets[0].kind).toBe('markdown-range')
  expect((await callTool(client, 'read', { target: mapped.selection.targets[0].target })).structuredContent.result)
    .toMatchObject({ kind: 'read', data: { text: 'BBB' } })
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('asset.search')
  expectSameAuthorState(f.host.registry.get(document.documentId).read(), document)

  const course = await f.host.createGlx(createGlxModel({ title: 'Stable page' }))
  f.ui.state = { workspaceId: 'space', activeDocumentId: course.documentId,
    selection: { documentId: course.documentId, targets: [{ kind: 'course-surface', surfaceId: 'start' }] } }
  const pageClient = await f.connect('Page focus client')
  const state = data(await callTool(pageClient, 'workbench.state'))
  expect(state.selection).toMatchObject({ documentId: course.documentId, epoch: course.epoch, revision: course.revision,
    targets: [{ kind: 'course-surface', target: expect.any(String) }] })
  expect(state.selectionUnavailable).toBeUndefined()
  expect((await callTool(pageClient, 'read', { target: state.selection.targets[0].target })).structuredContent.result).toMatchObject({ kind: 'read' })
  expectSameAuthorState(f.host.registry.get(course.documentId).read(), course)
})

it('freezes the permission level per session: read-only hides changes and ask requires the host confirmation', async () => {
  let allow = false
  const f = await fixture({ permission: 'read-only', confirm: () => allow })
  const reader = await f.connect('Gemini CLI')
  const readerTools = (await reader.listTools()).tools.map(tool => tool.name)
  expect(readerTools).toContain('file.read')
  expect(readerTools).not.toContain('file.write')
  expect(readerTools).not.toContain('course.createFromHtml')
  expect((await callTool(reader, 'file.write', { mode: 'create', path: 'blocked.md', content: 'x' })).structuredContent.result).toMatchObject({ code: 'unknown-tool' })
  await f.service.configure({ permission: 'ask' })
  const asker = await f.connect('Codex')
  const denied = await callTool(asker, 'file.write', { mode: 'create', path: 'asked.md', content: '询问后写入' })
  expect(denied.structuredContent.result).toMatchObject({ code: 'approval-denied' })
  expect(f.approvals.at(-1)).toMatchObject({ clientName: 'Codex', reason: 'ask' })
  await expect(readFile(path.join(f.workspace, 'asked.md'))).rejects.toThrow()
  allow = true
  expect((await callTool(asker, 'file.write', { mode: 'create', path: 'asked.md', content: '询问后写入' })).isError).toBe(false)
  expect(await readFile(path.join(f.workspace, 'asked.md'), 'utf8')).toBe('询问后写入')
  expect((await reader.listTools()).tools.map(tool => tool.name)).not.toContain('file.write')
})

it('S12-T02 keeps concurrent clients on one Session and History, and a closing document revokes only its handles', async () => {
  const f = await fixture()
  const codex = await f.connect('Codex'), opencode = await f.connect('OpenCode')
  const [left, right] = await Promise.all([codex, opencode].map(async client => data(await callTool(client, 'file.open', { path: 'notes.md' }))))
  expect(left.documentId).toBe(right.documentId)
  const results = await Promise.all([
    callTool(codex, 'file.patch', { path: 'notes.md', oldText: 'AAA', newText: '中文😀' }),
    callTool(opencode, 'file.patch', { path: 'notes.md', oldText: 'BBB', newText: 'END' }),
  ])
  expect(results.map(result => result.isError)).toEqual([false, false])
  const conflict = await Promise.all([
    callTool(codex, 'file.patch', { path: 'notes.md', oldText: 'END', newText: 'X' }),
    callTool(opencode, 'file.patch', { path: 'notes.md', oldText: 'END', newText: 'Y' }),
  ])
  expect(conflict.filter(result => !result.isError)).toHaveLength(1)
  expect(f.host.registry.list()).toHaveLength(1)
  expect(f.host.registry.get(left.documentId).read()).toMatchObject({ undoDepth: 3 })
  expect(f.service.writableSessionsForDocument(left.documentId)).toHaveLength(2)
  await f.service.stopForDocument(left.documentId)
  expect(f.service.writableSessionsForDocument(left.documentId)).toEqual([])
  const stale = await callTool(codex, 'read', { target: left.target })
  expect(stale.isError).toBe(true)
  expect(stale.structuredContent.result).toMatchObject({ kind: 'error' })
  expect((await f.service.status()).sessions.every(session => !session.stopped)).toBe(true)
  expect((await callTool(codex, 'file.read', { path: 'notes.md' })).isError).toBe(false)
})


it('stays disabled until explicitly enabled and uses tokenless SDK initialization', async () => {
  const f = await fixture({ enabled: false })
  expect(await f.service.status()).toMatchObject({ state: 'disabled', settings: { enabled: false, permission: 'workspace' } })
  expect(f.service.server.listeningPort).toBeUndefined()
  await f.service.configure({ enabled: true })
  const client = await f.connect('no-bearer-client')
  expect((await callTool(client, 'file.read', { path: 'notes.md' })).isError).toBe(false)
})

it('keeps the first read and the approved edit in one timeline after rebinding the same connection', async () => {
  const f = await fixture({ permission: 'read-only' }), client = await f.connect('authority-rotation')
  const id = (await f.service.status()).sessions[0]!.sessionId
  expect((await callTool(client, 'file.read', { path: 'notes.md' })).isError).toBe(false)
  await f.service.configureSession(id, 'ask')
  const opened = data(await callTool(client, 'file.open', { path: 'notes.md' }))
  const range = data(await callTool(client, 'listChildren', { target: opened.target }))[0].target
  const applied = await callTool(client, 'text.replace', { target: range, content: '共同记录' })
  expect(applied.structuredContent.result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(f.approvals.at(-1)?.reason).toBe('ask')
  const [conversation] = await f.conversations.listConversations('space')
  expect(conversation!.runIndex.externalRunIds).toHaveLength(2)
  expect(conversation!.runIndex.externalPortIds).toEqual([id])
  const timeline = await f.events.snapshot(conversation!.conversationId)
  expect(timeline.items.some(item => item.type === 'tool' && item.data.toolName === 'file.read')).toBe(true)
  expect(timeline.items.filter(item => item.type === 'document.commit')).toMatchObject([
    { runId: conversation!.runIndex.externalRunIds[1], data: { documentId: opened.documentId, revision: 1 } },
  ])
})

it('changes the same live connection across all four permissions, including real full outside reads and writes', async () => {
  const f = await fixture({ permission: 'read-only' }), client = await f.connect('same-live-connection')
  const id = (await f.service.status()).sessions[0]!.sessionId
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('file.write')
  await f.service.configureSession(id, 'ask')
  expect((await callTool(client, 'file.write', { mode: 'create', path: 'ask.md', content: 'ask' })).isError).toBe(false)
  expect(f.approvals.at(-1)?.reason).toBe('ask')
  await f.service.configureSession(id, 'workspace')
  f.approvals.length = 0
  expect((await callTool(client, 'file.write', { mode: 'create', path: 'workspace.md', content: 'workspace' })).isError).toBe(false)
  expect(f.approvals).toHaveLength(0)
  const outside = path.join(f.second, 'other.md')
  expect((await callTool(client, 'file.read', { path: outside })).isError).toBe(true)
  await f.service.configureSession(id, 'full')
  expect((await callTool(client, 'file.read', { path: outside })).isError).toBe(false)
  const opened = data(await callTool(client, 'file.open', { path: outside }))
  expect(opened.writable).toBe(true)
  expect((await callTool(client, 'file.write', { mode: 'create', path: path.join(f.second, 'full.txt'), content: 'full' })).isError).toBe(false)
  expect(await readFile(path.join(f.second, 'full.txt'), 'utf8')).toBe('full')
  expect(f.approvals).toHaveLength(0)
  f.ui.state = { workspaceId: 'second', activeDocumentId: opened.documentId }
  expect(data(await callTool(client, 'workspace.list')).current).toBe('space')
  expect(data(await callTool(client, 'workbench.state')).activeDocument).toMatchObject({ documentId: opened.documentId, writable: true })
  await f.service.configureSession(id, 'read-only')
  expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('file.write')
  expect((await callTool(client, 'text.replace', { target: opened.target, content: 'stale handle' })).isError).toBe(true)
  expect((await f.service.status()).sessions).toMatchObject([{ sessionId: id, permission: 'read-only', stopped: false }])
})

it('shares exact host-bound outside reads with file and foreground state without granting a sibling', async () => {
  const f = await fixture()
  const outside = path.join(f.second, 'other.md'), sibling = path.join(f.second, 'sibling.md')
  await writeFile(sibling, 'private sibling')
  const doc = await f.host.internalAPI.open(outside)
  f.ui.state = { workspaceId: 'space', activeDocumentId: doc.documentId }
  const client = await f.connect('host-bound-file')
  expect((await callTool(client, 'file.read', { path: outside })).isError).toBe(false)
  expect((await callTool(client, 'file.read', { path: sibling })).isError).toBe(true)
  const state = data(await callTool(client, 'workbench.state'))
  expect(state.activeDocument).toMatchObject({ documentId: doc.documentId, writable: false })
  expect((await callTool(client, 'read', { target: state.activeDocument.target })).isError).toBe(false)
  const unbound = await f.host.internalAPI.open(sibling)
  f.ui.state = { workspaceId: 'second', activeDocumentId: unbound.documentId }
  expect(data(await callTool(client, 'workbench.state')).activeDocument).toBeNull()
  expect((await callTool(client, 'file.read', { path: sibling })).isError).toBe(true)
})

it.each(['full', 'read-only'] as const)('keeps an accepted file call frozen and revoked while changing the connection to %s', async nextPermission => {
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const arrived = new Promise<void>(resolve => { entered = resolve })
  let first = true
  const seen: string[] = []
  const f = await fixture({ permission: nextPermission === 'full' ? 'workspace' : 'full', files: files => ({
    execute: files.execute.bind(files), releaseRun: files.releaseRun.bind(files),
    preflightMutation: async (context, name, input) => {
      seen.push(context.permission)
      const result = await files.preflightMutation(context, name, input)
      if (first) { first = false; entered(); await gate }
      return result
    },
  }) })
  const client = await f.connect('frozen-inflight'), id = (await f.service.status()).sessions[0]!.sessionId
  const filename = path.join(f.second, `frozen-${nextPermission}.txt`)
  const old = callTool(client, 'file.write', { mode: 'create', path: filename, content: 'must not commit' })
  await arrived
  await f.service.configureSession(id, nextPermission)
  release()
  expect((await old).isError).toBe(true)
  expect(seen[0]).toBe(nextPermission === 'full' ? 'workspace' : 'full')
  await expect(readFile(filename)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.approvals).toHaveLength(0)
  if (nextPermission === 'full') {
    expect((await callTool(client, 'file.write', { mode: 'create', path: filename, content: 'new full operation' })).isError).toBe(false)
    expect(await readFile(filename, 'utf8')).toBe('new full operation')
  } else expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('file.write')
})

it('executes a new identical operation in B and retries only the explicitly identified receipt from A', async () => {
  const f = await fixture(), client = await f.connect('scoped-retry')
  const input = { mode: 'create', path: 'scope.txt', content: 'same args' }
  const a = await callTool(client, 'file.write', input, 'same-ticket')
  expect(a.isError).toBe(false)
  expect(a.structuredContent.operationScope).toMatchObject({ workspaceId: 'space', workspaceRoot: f.workspace })
  await callTool(client, 'workspace.switch', { workspaceId: 'second' })
  const b = await callTool(client, 'file.write', input, 'same-ticket')
  expect(b.isError).toBe(false)
  expect(b.structuredContent.operationScope).toMatchObject({ workspaceId: 'second', workspaceRoot: f.second })
  expect(b.structuredContent.operationScope!.runId).not.toBe(a.structuredContent.operationScope!.runId)
  const retry = await client.callTool({ name: 'file.write', arguments: input,
    _meta: { 'guoling/ticket': a.structuredContent.ticket!, 'guoling/operation': { ...a.structuredContent.operationScope! } } }) as unknown as ResidentToolReply
  expect(retry.isError).toBe(false)
  expect(retry.structuredContent).toMatchObject({ replayed: true, operationScope: a.structuredContent.operationScope })
  expect(retry.structuredContent.result).toEqual(a.structuredContent.result)
  expect(await readFile(path.join(f.workspace, 'scope.txt'), 'utf8')).toBe('same args')
  expect(await readFile(path.join(f.second, 'scope.txt'), 'utf8')).toBe('same args')
  expect(data(await callTool(client, 'operation.recent')).operations.filter((item: { tool: string }) => item.tool === 'file.write')).toHaveLength(2)
})


it('uses registry effects for readonly delegation receipts instead of starting another job on retry', async () => {
  const f = await fixture(), client = await f.connect('readonly-job-retry')
  vi.spyOn(f.host.tools, 'resolveRunTool').mockImplementation(async (_run, name) => describeTools([name])[0] ?? null)
  const execute = vi.spyOn(f.host.tools, 'execute').mockResolvedValue({ kind: 'read', data: { job: 'original-delegation-job', status: 'running' } })
  const input = { goal: 'Read the supplied fixture', sources: ['notes.md'] }
  const first = await callTool(client, 'delegate.readonly', input, 'readonly-job')
  const again = await callTool(client, 'delegate.readonly', input, 'readonly-job')
  expect(first.isError).toBe(false)
  expect(again.structuredContent).toMatchObject({ replayed: true, result: first.structuredContent.result })
  expect(execute).toHaveBeenCalledOnce()
  expect(data(await callTool(client, 'operation.recent')).operations[0]).toMatchObject({ tool: 'delegate.readonly', ticket: 'readonly-job', status: 'pending' })
})


it('fetches resource-only images without an ask modification prompt while target application still asks', async () => {
  const f = await fixture({ permission: 'ask' })
  const bytes = await readFile(path.resolve('tests/fixtures/g20M17/local-media.png'))
  const project = await f.host.createGlx(createGlxModel({ title: 'Image approval', files: {
    'index.html': Buffer.from('<main>待插入</main>'), 'downloaded-original.png': bytes,
  } }))
  f.ui.state = { workspaceId: 'space', activeDocumentId: project.documentId }
  const client = await f.connect('resource-only-ask')
  const { target } = data(await callTool(client, 'workbench.state')).activeDocument
  vi.spyOn(f.host.tools, 'resolveRunTool').mockImplementation(async (_run, name) => describeTools([name])[0] ?? null)
  const execute = vi.spyOn(f.host.tools, 'execute').mockResolvedValueOnce({ kind: 'read', data: { status: 'ready', resource: 'downloaded-original' } })
  const resource = await callTool(client, 'image.fetch', { image: 'approved-open-image' })
  expect(resource.isError).toBe(false)
  expect(f.approvals).toHaveLength(0)
  expect(resource.structuredContent.operationScope).toBeDefined()
  // Referencing an existing project original edits the live GLX, independently of the resource fetch.
  const applied = await callTool(client, 'file.patch', { source: 'project', project: target, path: 'index.html',
    oldText: '待插入', newText: '<img src="downloaded-original.png">' })
  expect(applied.isError, JSON.stringify(applied.structuredContent.result)).toBe(false)
  expect(f.approvals).toMatchObject([{ reason: 'ask' }])
  expect(execute.mock.calls.map(([, , call]) => call.name)).toEqual(['image.fetch', 'file.patch'])
  const snapshot = f.host.registry.get(project.documentId).read()
  expect(snapshot).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(Buffer.from(snapshot.model.resources.assets['index.html']!).toString()).toBe('<main><img src="downloaded-original.png"></main>')
})
