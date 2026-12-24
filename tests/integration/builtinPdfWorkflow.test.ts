// @vitest-environment node
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { expect, it, onTestFinished, vi } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { DelegationJobService } from '../../src/main/workbench/delegation/DelegationJobService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import type { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelEvent, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { mediaDeliveries } from '../helpers/glxMediaResources'

const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', vision: 'unsupported', stream: 'supported', reasoning: 'unsupported' } } }
const output = 'result.pdf'

function reply(request: ModelRequest, text: string, input?: object): ModelEvent {
  const calls = input ? [{ id: request.requestId + '-workflow', name: 'workflow', argumentsText: JSON.stringify(input) }] : []
  return { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: request.requestId,
    actualModel: selection.model, finishReason: input ? 'tool_calls' : 'stop', nativeResponse: {}, toolCalls: calls,
    assistant: { role: 'assistant', content: text, ...(input && { tool_calls: calls.map(call => ({ id: call.id,
      type: 'function' as const, function: { name: call.name, arguments: call.argumentsText } })) }) } }
}

async function writePdf(filename: string, heading: string) {
  const pdf = await PDFDocument.create()
  pdf.addPage([360, 480]).drawText(heading, { x: 20, y: 435 })
  await writeFile(filename, await pdf.save())
}

async function pages(path: string) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(await readFile(path)), useSystemFonts: true })
  try {
    const pdf = await task.promise
    const text: string[] = []
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const { items } = await page.getTextContent()
      text.push(items.map(item => 'str' in item ? item.str : '').join(''))
    }
    return text
  } finally { await task.destroy() }
}

async function run(mode: 'merge' | 'replace' | 'omit' | 'plan' | 'stale-plan' | 'automatic') {
  const inline = mode === 'plan' || mode === 'stale-plan'
  const root = await mkdtemp(join(tmpdir(), 'builtin-pdf-'))
  const workspaceRoot = join(root, 'workspace')
  await mkdir(workspaceRoot)
  const a = join(workspaceRoot, 'a.pdf'), b = join(workspaceRoot, 'b.pdf')
  await writePdf(a, 'Appendix')
  await writePdf(b, 'Introduction')
  const host = new DocumentHostService(join(root, 'documents'))
  const preflight = vi.spyOn(host.artifactDeliveries, 'preflight')
  const runs = new ExecutionRunStore(join(root, 'runs'))
  const events = new ExecutionEventStore({ directory: join(root, 'events') })
  let engine!: ExecutionEngine
  const delegation = new DelegationJobService({ directory: join(root, 'jobs'), copyRootBase: join(root, 'copies'),
    nativeRunner: new NativeTaskRunner({ engine: () => engine }) })
  host.tools.configureHostServices({
    jobs: new HostJobService({ delegation, images: {} as ImageGenerationService }), artifacts: mediaDeliveries(host),
    delegation: {
      availability: () => ({ ready: false, reason: 'fixture' }), nativeAvailable: () => delegation.nativeAvailable(),
      startManaged: input => delegation.startManaged(input), startNative: input => delegation.startNative(input),
      readArtifact: (...args) => delegation.readArtifact(...args), cancel: (...args) => delegation.cancel(...args),
      cancelPending: (...args) => delegation.cancelPending(...args), cancelRun: id => delegation.cancelRun(id),
    },
  })
  const requests: ModelRequest[] = []
  engine = new ExecutionEngine({
    registry: host.registry, gateway: host.tools, files: host.agentFiles, runs, events,
    workflowLibrary: { enabled: async () => [], hasEnabled: async () => false },
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }),
    provider: { async *stream(request) {
      requests.push(structuredClone(request))
      if (requests.length === 1) {
        if (mode === 'stale-plan') await writePdf(b, 'Replacement')
        yield reply(request, '', { method: 'builtin.pdf@1', outputName: output,
          ...(inline && { plan: { append: [['b.pdf', 1], ['a.pdf', 1]] } }) })
      } else if (!inline && requests.length === 2 && !request.tools?.length) {
        if (mode === 'replace') await writePdf(b, 'Replacement')
        yield reply(request, JSON.stringify(mode === 'omit' ? { base: 'a.pdf' }
          : { output: 'a.pdf', append: [['b.pdf', 1], ['a.pdf', 1]] }))
      } else yield reply(request, '没有其他操作。')
    } },
  })
  onTestFinished(async () => {
    await engine.shutdown()
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  })
  const references = await Promise.all(['a.pdf', 'b.pdf'].map(async path => {
    const ref = { path, scope: 'file' as const, pinned: mode !== 'automatic' }
    // No caller-provided version. The host must pin the source it summarized.
    if (mode === 'replace' || inline) return ref
    const { fileVersion, bindingVersion } = await host.artifacts.bind(join(workspaceRoot, path))
    return { ...ref, fileVersion, bindingVersion }
  }))
  const instruction = '把引用的两份 PDF 合并成 result.pdf，先放引言再放附录。'
  const started = await engine.start({
    conversationId: 'ordinary', taskId: 'pdf', instruction, workspaceRoot, workspaceId: 'local', documents: [],
    permission: 'workspace', selection, selectionSource: { role: 'conversation', reason: 'fixture' },
    fileContext: { openFiles: [], references },
    inputContext: { id: 'new', capturedAt: 1, instruction, context: [], attachments: [] },
  })
  const ended = await engine.wait(started.runId)
  return { ended, requests, preflight, workspaceRoot, a, b }
}

it('merges the requested PDF pages with a tool-free author and a real file.save receipt', async () => {
  const { ended, requests, preflight, workspaceRoot, a, b } = await run('merge')
  const workflow = requests[0].tools?.find(t => t.name === 'workflow')
  expect(JSON.stringify(workflow)).toContain('builtin.pdf@1')
  expect(ended.status, JSON.stringify({ failure: ended.failure, nodes: ended.workflow?.nodes,
    errors: ended.tools.filter(t => t.result?.kind === 'error').map(t => t.result) })).toBe('completed')
  expect(ended.workflow?.definition.name).toBe('PDF 整理')
  expect(ended.requests).toHaveLength(1)
  expect(requests).toHaveLength(2)
  expect(requests[1].tools ?? []).toHaveLength(0)
  const author = JSON.stringify(requests[1].messages)
  for (const field of ['a.pdf', 'b.pdf', 'Appendix', 'Introduction']) expect(author).toContain(field)
  expect(preflight).toHaveBeenCalledWith(expect.objectContaining({ destination: output }))
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'file.save')
  const target = join(workspaceRoot, output)
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'written', path: target,
    composition: { used: ['b.pdf', 'a.pdf'], pages: 2, omitted: [] } } })
  expect(await pages(target)).toEqual(['Introduction', 'Appendix'])
  expect(await pages(a)).toEqual(['Appendix'])
  expect(await pages(b)).toEqual(['Introduction'])
}, 25_000)

it('does not close a two-source request with a receipt for only one of the originals', async () => {
  const { ended, requests, workspaceRoot } = await run('omit')
  const save = ended.tools.find(t => t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'read', data: { composition: { used: ['a.pdf'], pages: 1, omitted: ['b.pdf'] } } })
  expect(await pages(join(workspaceRoot, output))).toEqual(['Appendix'])
  expect(requests.length).toBeGreaterThan(2)
}, 25_000)

it('refuses a late page plan when the second PDF changed during authoring', async () => {
  const { ended, workspaceRoot, b, requests } = await run('replace')
  expect(JSON.stringify(requests[1].messages)).toContain('Introduction')
  expect(await pages(b)).toEqual(['Replacement'])
  const save = ended.tools.find(t => t.call.name === 'file.save')
  expect(save?.result).toMatchObject({ kind: 'error', message: expect.stringMatching(/原稿已变化|版本已改变/) })
  expect(await readdir(workspaceRoot)).not.toContain(output)
}, 25_000)

it('keeps an automatically focused PDF out of the initial prompt and reads it only after a workflow action', async () => {
  const { requests, ended } = await run('automatic')
  expect(JSON.stringify(requests[0])).not.toContain('Introduction')
  expect(requests[0].tools?.find(t => t.name === 'workflow')?.inputSchema.properties).not.toHaveProperty('plan')
  expect(JSON.stringify(requests[1])).toContain('Introduction')
  expect(ended.status).toBe('completed')
}, 25_000)

it('uses the first-call page plan directly and reports the actual PDF sources in output order', async () => {
  const { ended, requests, preflight, workspaceRoot, a, b } = await run('plan')
  const first = requests[0]
  expect(first.tools?.map(t => t.name).sort()).toEqual(['tools.load', 'workflow'])
  const schema = first.tools?.find(t => t.name === 'workflow')?.inputSchema
  expect(schema?.properties).toHaveProperty('plan')
  expect(schema?.required ?? []).not.toContain('plan')
  const context = JSON.stringify(first)
  for (const field of ['a.pdf', 'b.pdf', 'Appendix', 'Introduction']) expect(context).toContain(field)
  expect(ended.status, JSON.stringify(ended.failure ?? ended.workflow?.nodes)).toBe('completed')
  expect(requests).toHaveLength(1)
  expect(ended.workflow?.definition.nodes.filter(n => n.kind === 'worker') ?? []).toHaveLength(0)
  expect(ended.tools.filter(t => t.origin !== 'host').map(t => t.call.name)).toEqual(['workflow'])
  expect(preflight).toHaveBeenCalledWith(expect.objectContaining({ destination: output }))
  const saves = ended.tools.filter(t => t.origin === 'host' && t.call.name === 'file.save')
  const target = join(workspaceRoot, output)
  expect(saves).toHaveLength(1)
  expect(saves[0].result).toMatchObject({ kind: 'read', data: { status: 'written', path: target,
    composition: { used: ['b.pdf', 'a.pdf'], pages: 2, omitted: [] } } })
  expect(await pages(target)).toEqual(['Introduction', 'Appendix'])
  expect(await pages(a)).toEqual(['Appendix'])
  expect(await pages(b)).toEqual(['Introduction'])
}, 25_000)

it('rejects a first-call plan when a PDF changes after its page summary was sent', async () => {
  const { ended, requests, workspaceRoot, b } = await run('stale-plan')
  expect(JSON.stringify(requests[0])).toContain('Introduction')
  expect(await pages(b)).toEqual(['Replacement'])
  expect(ended.tools.some(t => t.call.name === 'file.save' && t.result?.kind === 'read')).toBe(false)
  expect(await readdir(workspaceRoot)).not.toContain(output)
}, 25_000)
