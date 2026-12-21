// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import type { ComputeBackend } from '../../src/main/workbench/compute/ComputeBackend'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const script = 'tools/boundary.py'

// Only a local fake backend is installed in this fixture. Exercise the real
// single-use native command approval before allowing that spy to run.
function allowFixtureCompute(events: ExecutionEventStore, engine: ExecutionEngine) {
  const approvals: string[] = []
  events.subscribe(event => {
    if (event.type !== 'tool' || event.data.status !== 'approval') return
    const expected = event.data.toolName === 'compute.run' && event.data.approval?.singleUse
    if (expected) approvals.push(event.runId)
    void engine.decide({ runId: event.runId, callId: event.itemId, decision: expected ? 'allow' : 'deny' })
  })
  return approvals
}

it('gives the opening author the image geometry and returns a standalone calculation without a model polling turn', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'opening-compute-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  const materials = new AttachmentService({ directory: path.join(root, 'materials') })
  const bytes = await sharp({ create: { width: 10, height: 6, channels: 4, background: '#ffbb3301' } })
    .extend({ left: 3, top: 2, bottom: 1, right: 4, background: '#00000000' }).png({ palette: true }).toBuffer()
  const image = await materials.receiveBytes({ name: '玩具.png', bytes, source: { kind: 'paste' } })
  const start = vi.fn<ComputeBackend['start']>(async () => ({
    done: Promise.resolve({ exitCode: 0, stdout: 'seats=42', stderr: '', truncated: false, cancelled: false }),
    cancel: async () => true,
  }))
  const compute = new ComputeJobService({ directory: path.join(root, 'jobs'),
    backend: { kind: 'native-python', availability: async () => ({ available: true }), start } })
  const images = new ImageGenerationService({ directory: path.join(root, 'images'),
    provider: { generate: async () => { throw new Error('no images') } } })
  host.tools.configureHostServices({ jobs: new HostJobService({ images, compute }), compute })
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' } } }
  let turn = 0
  const provider: ModelProvider = { async *stream(request) {
    const current = ++turn
    if (current === 1) {
      const parts = request.messages.find(m => m.role === 'user' && Array.isArray(m.content))?.content
      expect(parts).toEqual(expect.arrayContaining([
        { type: 'text', text: expect.stringContaining('原图 image/png，17×9 px，' + bytes.length + ' 字节') },
        { type: 'text', text: expect.stringContaining('非透明范围 {"x":3,"y":2,"width":10,"height":6}') },
        { type: 'text', text: expect.stringContaining('<img src="assets/玩具.png">') },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + bytes.toString('base64') } },
      ]))
    }
    if (current === 2) expect(JSON.stringify(request.messages)).toContain('seats=42')
    expect(request.tools?.some(tool => tool.name === 'compute.run')).toBe(true)
    const calls = current === 1 ? [{ id: 'calculate', name: 'compute.run', argumentsText: JSON.stringify({ code: 'print("seats=42")' }) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '共42个座位', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const events = new ExecutionEventStore({ directory: path.join(root, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles, materials,
    runs: new ExecutionRunStore(path.join(root, 'runs')), events,
    initialCompiler: new PayloadCompiler({ attachments: materials, serializePayload: serializeModelPayload }) })
  const approvals = allowFixtureCompute(events, engine)
  try {
    const instruction = '根据图片和资料统计座位数。'
    const opened = await engine.start({ conversationId: 'author', taskId: 'seats', selection, instruction, permission: 'workspace',
      selectionSource: { role: 'vision', reason: 'inline image' },
      workspaceRoot: root, documents: [], inputContext: { id: 'images', capturedAt: Date.now(), instruction, context: [],
        attachments: [{ attachmentId: image.id, representationId: 'original-image', role: 'reference', delivery: 'inline' }] } })
    const ended = await engine.wait(opened.runId)
    expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
    expect(approvals).toEqual([opened.runId])
    expect(ended.requests).toHaveLength(2)
    expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['compute.run'])
    expect(ended.tools.at(-1)).toMatchObject({ result: { kind: 'read', data: { status: 'ready',
      output: { entries: [{ stream: 'stdout', message: 'seats=42' }] } } } })
    expect(start).toHaveBeenCalledOnce()
  } finally {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
})

const code = `# /// script
# dependencies = [
#     "openpyxl>=3.1,<4",  # workbook
# ]
# ///
"""Count seats in a workbook.
Long instructions belong in the source.
"""
print("boundary")`

it('discovers a newly written workspace tool in a fresh conversation, then runs its embedded copy against the authorized revision', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'project-compute-'))
  const host = new DocumentHostService(path.join(root, 'documents'))
  // The provider and native process are controlled. The engine, file grants,
  // GLX session, Gateway and job store are real.
  const start = vi.fn<ComputeBackend['start']>(async input => {
    input.onLog?.('environment log\n'.repeat(45))
    return { done: Promise.resolve({ exitCode: 0, stdout: 'boundary', stderr: '', truncated: false, cancelled: false }),
      cancel: async () => true }
  })
  const compute = new ComputeJobService({ directory: path.join(root, 'jobs'),
    backend: { kind: 'native-python', availability: async () => ({ available: true }), start } })
  const images = new ImageGenerationService({ directory: path.join(root, 'images'),
    provider: { generate: async () => { throw new Error('no images') } } })
  host.tools.configureHostServices({ jobs: new HostJobService({ images, compute }), compute,
    computeInputs: { freeze: (runId, sources) => Promise.all(sources.map(source => host.agentFiles.readAuthorizedFile({
      runId, workspaceRoot: root, permission: 'workspace' }, source))) } })
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
  let phase = 'author', project = '', turn = 0, table = ''
  const provider: ModelProvider = { async *stream(request) {
    if (!turn && phase === 'embedded') {
      const item = request.messages.find(message => String(message.content).includes('"projectScripts"'))
      const text = String(item?.content)
      const [ref] = JSON.parse(text.slice(text.indexOf('[')))
      expect(ref.projectScripts).toEqual([script])
      expect(ref.scriptDocs).toEqual({ [script]: 'Count seats in a workbook.' })
      expect(ref.projectTables).toEqual([{ filename: '报名.xlsx', path: 'workbooks/报名.xlsx' }])
      expect(text).not.toContain('Long instructions')
      table = ref.projectTables[0].path
      project = ref.target
    }
    const definition = request.tools?.find(tool => tool.name === 'compute.run')
    expect(definition?.inputSchema.properties).toMatchObject({ script: {}, dependencies: {}, projectSources: {}, inputArgs: {} })
    const call = (name: string, input: object) => [{ id: `${phase}-${turn}`, name, argumentsText: JSON.stringify(input) }]
    const previous = [...request.messages].reverse().find(message => message.role === 'tool')
    const receipt = previous && JSON.parse(String(previous.content))
    let calls: ReturnType<typeof call> = []
    if (phase === 'author') {
      if (!turn) calls = call('file.write', { mode: 'create', path: script, content: code, prepareParent: true })
    } else if (phase === 'reuse' && !turn) {
      calls = call('file.list', { query: 'boundary.py' })
    } else if (phase === 'reuse' && turn === 1) {
      const [match] = receipt.data.matches
      expect(path.relative(root, match).replaceAll('\\', '/')).toBe(script)
      calls = call('compute.run', { script: match })
    } else if (phase === 'embedded' && !turn) {
      calls = call('compute.run', { project, script, projectSources: [table], inputArgs: true })
    } else if (turn === (phase === 'reuse' ? 2 : 1)) {
      const job = receipt.data.job ?? receipt.data.jobId
      expect(job).toMatch(/^compute-/)
      calls = call('file.read', { source: 'jobs', job, after: 0, limit: 1 })
    } else expect(receipt).toMatchObject({ kind: 'read', data: { entries: [{ stream: 'system', message: 'environment log' }] } })
    turn++
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '已核对', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const events = new ExecutionEventStore({ directory: path.join(root, 'events') })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(root, 'runs')), events,
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('no attachments') } }, serializePayload: serializeModelPayload }) })
  const approvals = allowFixtureCompute(events, engine)
  const run = async (name: string, documentId?: string) => {
    phase = name
    turn = 0
    const started = await engine.start({ conversationId: name, taskId: name, selection, permission: 'workspace', workspaceRoot: root,
      instruction: '处理报名表', documents: documentId ? [{ documentId, writable: [{ kind: 'document' }] }] : [] })
    const ended = await engine.wait(started.runId)
    expect(ended.status, JSON.stringify([ended.failure, ended.tools.map(item => item.result)])).toBe('completed')
    expect(approvals.includes(started.runId)).toBe(name !== 'author')
    if (name !== 'author') {
      const ready = ended.tools.map(tool => tool.result).find(result => result?.kind === 'read'
        && (result.data as { status?: string }).status === 'ready')
      expect(ready).toMatchObject({ kind: 'read', data: { status: 'ready',
        output: { entries: [{ stream: 'stdout', message: 'boundary' }], complete: true, setupLogEntries: 45, nextAfter: 46 } } })
    }
  }
  try {
    await run('author')
    expect(start).not.toHaveBeenCalled()
    await run('reuse')
    expect(start.mock.calls[0]?.[0]).toMatchObject({ code, dependencies: ['openpyxl>=3.1,<4'], scope: root, inputs: [], argv: ['/job/input/__main__.py'] })
    const current = code.replace('boundary', 'updated')
    const doc = await host.createGlx(createGlxModel({ title: 'trip', files: {
      [script]: new TextEncoder().encode(current), 'workbooks/报名.xlsx': new Uint8Array([41]),
    } }))
    await run('embedded', doc.documentId)
    expect(start.mock.calls[1]?.[0]).toMatchObject({ code: current, inputs: [{ name: 'workbooks/报名.xlsx', bytes: new Uint8Array([41]) }],
      argv: ['/job/input/__main__.py', '/job/input/workbooks/报名.xlsx'] })
    await host.tools.beginRun({ runId: 'limited', actor: 'agent', documents: [{ documentId: doc.documentId, writable: [] }],
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    const limited = await host.tools.issueTarget('limited', doc.documentId, { kind: 'document' })
    for (const target of [limited, project]) await expect(host.tools.prepareNativeCompute('limited', target, { project: target, script }))
      .rejects.toThrow()
    const input = { script, projectSources: [table], inputArgs: true }
    await expect(host.tools.prepareNativeCompute('limited', 'implicit', input)).rejects.toMatchObject({ code: 'not-authorized' })
    const other = await host.createGlx(createGlxModel({ title: 'other' }))
    await host.tools.beginRun({ runId: 'multi', actor: 'agent', documents: [other, doc].map(({ documentId }) =>
      ({ documentId, writable: [{ kind: 'document' }] })), fileAccess: { permission: 'workspace', workspaceRoot: root } })
    await expect(host.tools.prepareNativeCompute('multi', 'ambiguous', input)).rejects.toMatchObject({ code: 'target-required' })
    await host.tools.attachRunDocument('multi', doc.documentId, true, 'select')
    await expect(host.tools.prepareNativeCompute('multi', 'invalid', { ...input, project: doc.documentId }))
      .rejects.toMatchObject({ code: 'invalid-target' })
    for (const forbidden of ['.guoling/deck.json', '../private.xlsx', 'unknown.xlsx']) {
      await expect(host.tools.prepareNativeCompute('multi', 'forbidden-' + forbidden, { ...input, projectSources: [forbidden] }))
        .rejects.toThrow('工程内找不到原件')
    }
    expect(await host.tools.execute('multi', 'unapproved', { name: 'compute.run', input }))
      .toMatchObject({ kind: 'error', message: expect.stringContaining('单独批准') })
    expect(start).toHaveBeenCalledTimes(2)
    for (const [id, args] of [['current', input], ['workspace', { script, projectSources: [] }]] as const) {
      const prepared = await host.tools.prepareNativeCompute('multi', id, args)
      expect(prepared.preview.code).toBe(id === 'current' ? current : code)
      prepared.approve()
      const result = await host.tools.execute('multi', id, { name: 'compute.run', input: args })
      if (result.kind !== 'read') throw new Error(JSON.stringify(result))
      const { job } = result.data as { job: string }
      expect(await host.tools.execute('multi', 'wait-' + id, { name: 'file.read', input: { source: 'jobs', job, waitMs: 5000 } }))
        .toMatchObject({ kind: 'read', data: { status: 'ready' } })
    }
    expect(start.mock.calls[2]?.[0]).toMatchObject({ code: current, inputs: [{ name: 'workbooks/报名.xlsx', bytes: new Uint8Array([41]) }] })
    expect(start.mock.calls[3]?.[0]).toMatchObject({ code, inputs: [] })
  } finally {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
