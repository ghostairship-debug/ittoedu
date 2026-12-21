// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { attachmentHostToolServices } from '../helpers/attachmentHostToolServices'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }

it('shows only the distinguishing parent folders for same-name Office previews, alongside the right values and IDs', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'office-names-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const materials = new AttachmentService({ directory: root })
  const rows = [
    ['原表.xlsx', 'D:\\私人目录\\旧稿\\数据\\原表.xlsx', 52, '旧稿/数据'],
    ['原表.xlsx', 'D:/私人目录/运营核准/数据/原表.xlsx', 53, '运营核准/数据'],
    ['原表.xlsx', 'D:/私人目录/备查/原表.xlsx', 51, '备查'],
    ['场地.xlsx', 'D:/私人目录/运营核准/场地.xlsx', 106, undefined],
  ] as const
  const attachments = await Promise.all(rows.map(async ([name, pathHint, width]) => {
    const book = new ExcelJS.Workbook()
    book.addWorksheet('尺寸').addRow([width])
    const original = await materials.receiveBytes({ name, bytes: new Uint8Array(await book.xlsx.writeBuffer()), source: { kind: 'file', pathHint } })
    return { attachmentId: original.id, representationId: 'original-file' }
  }))
  const compiler = new PayloadCompiler({ attachments: materials, serializePayload: serializeModelPayload })
  const payload = await compiler.compile({ input: { id: 'i', capturedAt: 1, instruction: '核对运营核准版', context: [], attachments },
    selection, tools: [], officePreview: true })
  const content = JSON.parse(payload.serialized).messages[0].content
  rows.forEach(([name, , width, sourceFolder], index) => {
    const { text } = content[index + 1]
    expect(text).toContain(JSON.stringify({ name, attachmentId: attachments[index].attachmentId, sourceFolder }))
    expect(text).toContain('A1 ' + width)
  })
  expect(payload.serialized).not.toMatch(/私人目录|D:/)
})

it('gives opening chat the visible recalculated sheet, keeps the original available and does not create a project for discussion', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'office-reference-'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('排期')
  sheet.addRow(['容量', '报名', '剩余'])
  sheet.addRow([32, 27, { formula: 'A2-B2', result: 999 }])
  sheet.addRow(['内部记录']).hidden = true
  sheet.addRow(['未展示'.repeat(900)])
  sheet.addRow(['可按需回读'])
  book.addWorksheet('内部表', { state: 'hidden' }).addRow(['隐藏姓名'])
  const materials = new AttachmentService({ directory: join(root, 'materials') })
  const original = await materials.receiveBytes({ name: '周末.xlsx', bytes: new Uint8Array(await book.xlsx.writeBuffer()), source: { kind: 'drop' } })
  const host = new DocumentHostService(join(root, 'documents'))
  let starts = 0
  const compute = new ComputeJobService({ directory: join(root, 'compute'), backend: {
    kind: 'pyodide', availability: async () => ({ available: true }),
    start: async () => { starts++; throw new Error('Discussion started an unrequested calculation') },
  } })
  host.tools.configureHostServices({ ...attachmentHostToolServices(materials, host), compute })
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    const toolCalls = requests.length === 2 ? [{ id: 'try-compute', name: 'compute.run', argumentsText: '{"code":"print(1)"}' }] : []
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'local', actualModel: 'fixture',
      nativeResponse: {}, finishReason: toolCalls.length ? 'tool_calls' : 'stop', toolCalls,
      assistant: { role: 'assistant', content: toolCalls.length ? '' : '可展示余位。', ...(toolCalls.length && {
        tool_calls: toolCalls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })),
      }) } }
  } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles, materials,
    runs: new ExecutionRunStore(join(root, 'runs')), events: new ExecutionEventStore({ directory: join(root, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: materials, serializePayload: serializeModelPayload }) })
  const instruction = '根据排期介绍一下有哪些内容可用，先只讨论。'
  const attachmentId = original.id
  try {
    const run = await engine.start({ conversationId: 'first', taskId: 'first', selection, workspaceRoot: root,
      permission: 'workspace', instruction, documents: [], inputContext: { id: 'request', capturedAt: Date.now(), context: [],
        instruction, attachments: [{ attachmentId, representationId: 'original-file', delivery: 'source', role: 'reference' }] } })
    const result = await engine.wait(run.runId)
    expect(result.status, JSON.stringify(result.failure)).toBe('completed')
    expect(result.initialPayload?.explicitAttachments[0]?.previewCharacters).toBeGreaterThan(0)
    expect(requests[0].tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['file.read', 'compute.run']))
    expect(result.tools).toEqual([])
    const readOnly = await engine.start({ ...result.input, conversationId: 'readonly', taskId: 'readonly', permission: 'read-only' })
    const denied = await engine.wait(readOnly.runId)
    expect(requests[1].tools?.map(tool => tool.name)).toContain('file.read')
    expect(denied.tools[0]?.result).toMatchObject({ kind: 'error' })
    expect(JSON.stringify(denied.tools[0]?.result)).toMatch(/只读|not-authorized|read-only/)
    expect(starts).toBe(0)
    const payload = JSON.stringify(requests[0].messages.filter(message => message.role === 'user'))
    expect(payload).toContain('C2 =A2-B2 → 5')
    expect(payload).toContain('仅列开头')
    expect(payload).not.toMatch(/内部记录|隐藏姓名|可按需回读/)
    expect((await readdir(root)).some(name => name.endsWith('.glx'))).toBe(false)
    const runId = 'office-reference-access'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [], materialIds: [attachmentId] })
    try {
      const input = { source: 'material', sourceId: attachmentId }
      const found = await host.tools.execute(runId, 'find', { name: 'file.grep', input: { ...input, query: '可按需回读' } })
      expect(found).toMatchObject({ kind: 'read', data: { sourceId: attachmentId, hits: [{ location: { part: 'xl/worksheets/sheet1.xml' } }] } })
      const read = await host.tools.execute(runId, 'read', { name: 'file.read', input })
      expect(read).toMatchObject({ kind: 'read', data: { coverage: { format: 'xlsx' }, sections: [{ text: expect.stringContaining('可按需回读') }] } })
      expect(await host.tools.execute(runId, 'denied', { name: 'file.read', input: { ...input, sourceId: 'other' } }))
        .toMatchObject({ kind: 'error' })
    } finally { await host.tools.stop(runId) }

    // Attaching the same reference to an existing program must not hide
    // the reader named in its preview behind a separate discovery round.
    const { documentId } = await host.createGlx(createGlxModel({ title: '排期', files: {
      'index.html': Buffer.from('<h1>活动排期</h1>'),
    } }))
    const program = await engine.start({ conversationId: 'program', taskId: 'program', selection, workspaceRoot: root,
      permission: 'workspace', instruction, inputContext: result.input.inputContext,
      documents: [{ documentId, writable: [{ kind: 'document' }], glxSelection: { pageId: 'start', blockIds: [] } }] })
    expect((await engine.wait(program.runId)).status).toBe('completed')
    const actions = requests.at(-1)!.tools?.map(tool => tool.name)
    expect(actions).toEqual(expect.arrayContaining(['file.read', 'file.grep', 'project.edit']))
    expect(host.registry.get(documentId).read().undoDepth).toBe(0)
  } finally { await engine.shutdown(); await closeTestDocuments(host) }
}, 45000)
