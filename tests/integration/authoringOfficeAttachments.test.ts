// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { dispatchMaterialTool } from '../../src/main/workbench/execution/MaterialReadTools'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { attachmentHostToolServices } from '../helpers/attachmentHostToolServices'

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
  host.tools.configureHostServices(attachmentHostToolServices(materials, host))
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    requests.push(request)
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'local', actualModel: 'fixture',
      nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '可展示余位。' } }
  } }
  const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'unused' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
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
    expect(requests[0].tools?.some(tool => tool.name === 'material.read')).toBe(true)
    const payload = JSON.stringify(requests[0].messages.filter(message => message.role === 'user'))
    expect(payload).toContain('C2 =A2-B2 → 5')
    expect(payload).toContain('仅列开头')
    expect(payload).not.toMatch(/内部记录|隐藏姓名|可按需回读/)
    expect((await readdir(root)).some(name => name.endsWith('.glx'))).toBe(false)
    const found = await dispatchMaterialTool(materials, new Set([attachmentId]), 'material.find', { attachmentId, query: '可按需回读' })
    expect(found.data).toMatchObject({ attachmentId, hits: [{ location: { part: 'xl/worksheets/sheet1.xml' } }] })
    const read = await dispatchMaterialTool(materials, new Set([attachmentId]), 'material.read', { attachmentId })
    expect(read.data).toMatchObject({ coverage: { format: 'xlsx' }, sections: [{ text: expect.stringContaining('可按需回读') }] })
  } finally { await engine.shutdown() }
}, 20_000)
