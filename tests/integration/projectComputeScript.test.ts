// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import type { ComputeBackend } from '../../src/main/workbench/compute/ComputeBackend'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ProgrammaticToolRunner } from '../../src/main/workbench/execution/ProgrammaticToolRunner'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const script = 'tools/boundary.py'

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
    if (current === 3) expect(JSON.stringify(request.messages)).toContain('seats=42')
    const calls = current === 1 ? [{ id: 'discover', name: 'tools.load', argumentsText: '{"names":["compute.run"]}' }]
      : current === 2 ? [{ id: 'calculate', name: 'compute.run', argumentsText: JSON.stringify({ code: 'print("seats=42")' }) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '共42个座位', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles, materials,
    runs: new ExecutionRunStore(path.join(root, 'runs')), events: new ExecutionEventStore({ directory: path.join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: materials, serializePayload: serializeModelPayload }) })
  try {
    const instruction = '根据图片和资料统计座位数。'
    const opened = await engine.start({ conversationId: 'author', taskId: 'seats', selection, instruction, permission: 'workspace',
      workspaceRoot: root, documents: [], inputContext: { id: 'images', capturedAt: Date.now(), instruction, context: [],
        attachments: [{ attachmentId: image.id, representationId: 'original-image', role: 'reference', delivery: 'inline' }] } })
    const ended = await engine.wait(opened.runId)
    expect(ended.status, JSON.stringify(ended.failure)).toBe('completed')
    expect(ended.requests).toHaveLength(3)
    expect(ended.tools.map(t => t.call.name)).toEqual(['tools.load', 'compute.run', 'job.wait'])
    expect(ended.tools[2]).toMatchObject({ origin: 'host', result: { kind: 'read', data: { status: 'ready',
      output: { entries: [{ stream: 'stdout', message: 'seats=42' }] } } } })
    expect(start).toHaveBeenCalledOnce()
  } finally {
    await engine.shutdown()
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
  // The provider and native process are controlled. The engine, PTC child
  // dispatcher, file grants, GLX session, Gateway and job store are real.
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
      expect(ref.projectTables).toEqual([{ filename: '报名.xlsx', path: 'workbooks/data.xlsx' }])
      expect(text).not.toContain('Long instructions')
      table = ref.projectTables[0].path
      project = ref.target
    } else if (!turn) {
      expect(request.tools?.find(tool => tool.name === 'tools.load')?.description).toContain('compute.run')
      expect(request.tools?.some(tool => tool.name === 'programmatic.execute')).toBe(true)
    }
    const calls = !turn++ ? [{ id: phase, name: 'programmatic.execute', argumentsText: JSON.stringify({ code: phase }) }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, actualModel: 'fixture', responseId: request.requestId,
      nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls,
      assistant: { role: 'assistant', content: calls.length ? '' : '已核对', ...(calls.length ? { tool_calls: calls.map(call => ({
        id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) } : {}) } }
  } }
  const programmatic = new ProgrammaticToolRunner({ execute: async runtime => {
    if (runtime.code === 'author') {
      await runtime.call('file.mkdir', { name: 'tools' })
      await runtime.call('file.write', { path: script, mode: 'create', content: code })
    } else {
      const definition = (await runtime.describe!(['compute.run']))[0]
      expect(definition?.inputSchema.properties).toMatchObject({ script: {}, dependencies: {}, projectSources: {}, inputArgs: {} })
      const discovered = await runtime.call('tools.load', {})
      expect(discovered).toMatchObject({ kind: 'read', data: { workspaceScripts: [script] } })
      const launched = await runtime.call('compute.run', phase === 'embedded'
        ? { project, script, projectSources: [table], inputArgs: true }
        : { script: discovered.kind === 'read' && (discovered.data as { workspaceScripts: string[] }).workspaceScripts[0] })
      if (launched.kind !== 'read') throw new Error('Unexpected compute response')
      const { job } = launched.data as { job: string }
      const waited = await runtime.call('job.wait', { job, milliseconds: 5000 })
      expect(waited).toMatchObject({ kind: 'read', data: { status: 'ready',
        output: { entries: [{ stream: 'stdout', message: 'boundary' }], complete: true, setupLogEntries: 45, nextAfter: 46 } } })
      expect(await runtime.call('job.logs', { job, limit: 1 })).toMatchObject({ kind: 'read',
        data: { entries: [{ stream: 'system', message: 'environment log' }] } })
    }
    return { status: 'completed', value: phase }
  } })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, programmatic, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(root, 'runs')), events: new ExecutionEventStore({ directory: path.join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('no attachments') } }, serializePayload: serializeModelPayload }) })
  const run = async (name: string, documentId?: string) => {
    phase = name
    turn = 0
    const started = await engine.start({ conversationId: name, taskId: name, selection, permission: 'workspace', workspaceRoot: root,
      instruction: '处理报名表', documents: documentId ? [{ documentId, writable: [{ kind: 'document' }] }] : [] })
    const ended = await engine.wait(started.runId)
    expect(ended.tools[0]?.result, JSON.stringify([ended.failure, ended.tools.map(item => item.result)])).toMatchObject({
      kind: 'read', data: { status: 'completed' } })
  }
  try {
    await run('author')
    expect(start).not.toHaveBeenCalled()
    await run('reuse')
    expect(start.mock.calls[0]?.[0]).toMatchObject({ code, dependencies: ['openpyxl>=3.1,<4'], scope: root, inputs: [], argv: ['/job/input/__main__.py'] })
    const course = createBlankCourseProjectV10()
    course.assets = { helper: { id: 'helper', path: script, mimeType: 'text/x-python' },
      workbook: { id: 'workbook', filename: '报名.xlsx', path: 'workbooks/data.xlsx' } }
    const current = code.replace('boundary', 'updated')
    const doc = await host.internalAPI.create({ kind: 'course-v10', project: course, resources: { components: {},
      assets: { helper: new TextEncoder().encode(current), workbook: new Uint8Array([41]) } } }, 'trip.glx')
    await run('embedded', doc.documentId)
    expect(start.mock.calls[1]?.[0]).toMatchObject({ code: current, inputs: [{ name: '报名.xlsx', bytes: new Uint8Array([41]) }],
      argv: ['/job/input/__main__.py', '/job/input/报名.xlsx'] })
    await host.tools.beginRun({ runId: 'limited', actor: 'agent', documents: [{ documentId: doc.documentId, writable: [] }],
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    const limited = await host.tools.issueTarget('limited', doc.documentId, { kind: 'document' })
    for (const target of [limited, project]) expect(await host.tools.execute('limited', target, {
      name: 'compute.run', input: { project: target, script } })).toMatchObject({ kind: 'error' })
    const input = { script, projectSources: [table], inputArgs: true }
    expect(await host.tools.execute('limited', 'implicit', { name: 'compute.run', input }))
      .toMatchObject({ kind: 'error', code: 'not-authorized' })
    const other = await host.internalAPI.create({ kind: 'course-v10', project: createBlankCourseProjectV10(),
      resources: { components: {}, assets: {} } }, 'other.glx')
    await host.tools.beginRun({ runId: 'multi', actor: 'agent', documents: [other, doc].map(({ documentId }) =>
      ({ documentId, writable: [{ kind: 'document' }] })), fileAccess: { permission: 'workspace', workspaceRoot: root } })
    expect(await host.tools.execute('multi', 'ambiguous', { name: 'compute.run', input }))
      .toMatchObject({ kind: 'error', code: 'project-ambiguous' })
    await host.tools.attachRunDocument('multi', doc.documentId, true, 'select')
    expect(await host.tools.execute('multi', 'invalid', { name: 'compute.run', input: { ...input, project: doc.documentId } }))
      .toMatchObject({ kind: 'error', code: 'invalid-target' })
    expect(start).toHaveBeenCalledTimes(2)
    for (const [id, args] of [['current', input], ['workspace', { script, projectSources: [] }]] as const) {
      const result = await host.tools.execute('multi', id, { name: 'compute.run', input: args })
      if (result.kind !== 'read') throw new Error(JSON.stringify(result))
      const { job } = result.data as { job: string }
      expect(await host.tools.execute('multi', 'wait-' + id, { name: 'job.wait', input: { job, milliseconds: 5000 } }))
        .toMatchObject({ kind: 'read', data: { status: 'ready' } })
    }
    expect(start.mock.calls[2]?.[0]).toMatchObject({ code: current, inputs: [{ name: '报名.xlsx', bytes: new Uint8Array([41]) }] })
    expect(start.mock.calls[3]?.[0]).toMatchObject({ code, inputs: [] })
  } finally {
    await engine.shutdown()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
