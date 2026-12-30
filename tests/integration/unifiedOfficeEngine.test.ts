// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import PptxGenJS from 'pptxgenjs'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import * as proofPdf from '../../src/main/workbench/office/officeProofPdf'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { ModelEvent, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { complexPptxFixture } from '../helpers/officeComplexFixture20261103'
import type { HostToolServices } from '../../src/core/tools/HostToolServices'
import type { ExecutionStart } from '../../src/shared/workbench/execution'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root)
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error('fixture outside temp')
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  }
})
const selection: ModelSelection = {
  model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
    baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
    capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } },
}
function complete(request: ModelRequest, id?: string, name?: string, input?: unknown): Extract<ModelEvent, { type: 'response.completed' }> {
  const calls = id && name ? [{ id, type: 'function' as const, function: { name, arguments: JSON.stringify(input) } }] : []
  return { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${request.requestId}`, actualModel: 'fixture', nativeResponse: {},
    finishReason: calls.length ? 'tool_calls' : 'stop', toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })),
    assistant: { role: 'assistant', content: calls.length ? '' : '已完成。', ...(calls.length ? { tool_calls: calls } : {}) } }
}
async function fixture(provider: ModelProvider, auxiliary: Pick<HostToolServices, 'compute' | 'materials'> = {}, initialCompiler?: PayloadCompiler) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'unified-office-engine-')); roots.push(directory)
  const workspace = path.join(directory, 'workspace'), lesson = path.join(workspace, 'lesson'); await fs.mkdir(lesson, { recursive: true })
  const host = new DocumentHostService(path.join(directory, 'owner'))
  host.tools.configureHostServices({ ...auxiliary, office: { captureInputs: (runId, jobId) => host.agentFiles.captureOfficeInputs(runId, jobId),
    execute: async ({ grant, operationId, name, input, candidateBytes, readImage, approvedPaths, assertActive, signal }) => {
    const access = grant.fileAccess!
      const result = await host.agentFiles.executeOffice({ runId: grant.runId, workspaceRoot: access.workspaceRoot!,
        permission: access.permission, conversationHome: access.conversationHome, conversationHomeRoot: access.conversationHomeRoot,
        boundPaths: Object.values(access.boundPaths ?? {}), approvedOutsidePaths: approvedPaths, assertActive, signal }, name, input, operationId, candidateBytes, readImage)
      return { kind: 'read', data: result.data, proofImages: result.proofImages }
  } } })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, files: host.agentFiles, provider, initialCompiler,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  return { host, engine, workspace, lesson }
}

// Native Office discovery and whole-file creation belong to a delegated worker.
// A normal conversation and an explicit Office card exercise their own entry points below.
function startOfficeWorker(engine: ExecutionEngine, input: ExecutionStart) {
  return engine.start(input, undefined, undefined, { delegatedBy: { runId: 'office-parent', jobId: input.taskId } })
}

describe('Office references, editing cards and delegated Office operations', () => {
  it('preserves inspected formulas, recalculates stale values and reports malformed cells locally', async () => {
    const sheet = '账目', file = 'lesson/balance.xlsx'
    let turn = 0
    const f = await fixture({ async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'load-office', 'tools.load', { families: ['office'] })
      else if (turn === 2) yield complete(request, 'read', 'office.inspect', { path: file })
      else if (turn === 3) yield complete(request, 'bad', 'office.edit', { path: file, content: { format: 'xlsx', edits: [
        { sheet, cell: 'B1', formula: '', value: 100 },
      ] } })
      else if (turn === 4) yield complete(request, 'update', 'office.edit', { path: file, content: { format: 'xlsx', edits: [
        { sheet, cell: 'A1', value: 7 }, { sheet, cell: 'B1', formula: 'A1*2', value: 100 },
        { sheet, cell: 'C1', formula: '=SUM(A1:B1)' }, { sheet, cell: 'D1', value: '=A1' },
      ] } })
      else yield complete(request)
    } })
    try {
      const original = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
        sheets: [{ name: sheet, rows: [[2, { formula: 'A1*2' }]] }] })
      const filename = path.join(f.workspace, file)
      await fs.writeFile(filename, original.bytes)
      const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'formula-edit',
        instruction: '更新账目并保留公式。', documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection })
      const final = await f.engine.wait(started.runId)
      const bad = final.tools.find(tool => tool.providerCallId === 'bad')?.result
      expect(bad).toMatchObject({ kind: 'error', code: 'invalid-input', data: { field: 'content.edits.0.formula' },
        message: expect.stringContaining('非空公式') })
      expect(JSON.stringify(bad)).not.toContain('invalid_union')
      expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject({ sheets: [{ cells: [
        { cell: 'A1', value: 7 }, { cell: 'B1', formula: 'A1*2', value: 14 },
        { cell: 'C1', formula: 'SUM(A1:B1)', value: 21 }, { cell: 'D1', value: '=A1' },
      ] }] })
    } finally { await closeTestDocuments(f.host) }
  }, 20_000)

  it('routes a GLX card through the current project and binds a one-shot selection lock only when chosen', async () => {
    let turn = 0
    let currentVersion: () => Promise<string>
    const name = '报名.xlsx', path = 'project:' + name
    const f = await fixture({ async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'read', 'office.inspect', { path })
      else if (turn === 2) yield complete(request, 'outside', 'office.edit', { path,
        content: { format: 'xlsx', edits: [{ sheet: '人数', cell: 'B1', value: 17 }] } })
      else if (turn === 3) yield complete(request, 'inside', 'office.edit', { path,
        content: { format: 'xlsx', edits: [{ sheet: '人数', cell: 'A1', value: 16 }] } })
      // Neither call specifies onlySelection. The card owns the lock across both edits.
      else if (turn === 4) yield complete(request, 'again', 'office.edit', { path, expectedVersion: await currentVersion(),
        content: { format: 'xlsx', edits: [{ sheet: '人数', cell: 'A1', value: 18 }] } })
      else yield complete(request)
    } })
    try {
      const book = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '人数', rows: [[1, 2]] }] })
      const { documentId, epoch } = await f.host.createGlx(createGlxModel({ title: '活动', files: { [name]: book.bytes } }))
      const session = createGlxProjectSession(f.host.registry.get(documentId), { actor: 'human' })
      const read = async () => (await executeGlxOffice(session, 'office.inspect', { path: name })).data
      currentVersion = async () => (await read()).binding.fileVersion
      for (const locked of [true, false]) {
        turn = 0
        const project = { documentId, epoch, revision: session.revision }, binding = (await read()).binding
        const started = await f.engine.start({ conversationId: 'project-' + locked, taskId: 'office-in-project-' + locked,
          instruction: '核对表中人数。', documents: [{ ...project, writable: [{ kind: 'document' }] }], workspaceRoot: f.workspace,
          permission: 'workspace', selection, fileContext: { openFiles: [], references: [], officeCard: {
            ...binding, project, path, restrictToSelection: locked, selection: { format: 'xlsx', sheet: '人数', range: 'A1' },
          } } })
        const final = await f.engine.wait(started.runId)
        expect(final.tools.map(t => t.result)).toMatchObject([
          { kind: 'read' }, locked ? { kind: 'error', code: 'office-selection' } : { kind: 'read' }, { kind: 'read' }, { kind: 'read' },
        ])
        if (locked) expect(final.tools[2].call.input).toMatchObject({ onlySelection: true, expectedVersion: binding.fileVersion })
        expect((await read()).inspection).toMatchObject({ sheets: [{ cells: expect.arrayContaining([
          expect.objectContaining({ cell: 'A1', value: 18 }), expect.objectContaining({ cell: 'B1', value: locked ? 2 : 17 }),
        ]) }] })
      }
    } finally { await closeTestDocuments(f.host) }
  }, 30000)
  it('reads a pinned Excel cell from the human draft with the ordinary file.read tool and no change to the original', async () => {
    const requests: ModelRequest[] = []
    const target = { sheet: '预算', cell: 'B2' }
    const f = await fixture({ async *stream(request) {
      requests.push(structuredClone(request))
      if (requests.length === 1) yield complete(request, 'cell', 'file.read', { path: filename })
      else yield complete(request)
    } }, {}, new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
      serializePayload: serializeModelPayload }))
    const filename = path.join(f.lesson, '报价.xlsx')
    const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
      sheets: [{ name: target.sheet, rows: [['项目', '费用'], ['门票', 80]] }] })
    await fs.writeFile(filename, book.bytes)
    const office = new OfficeFileService(f.host)
    await office.edit(await office.bindWorking(filename, true), { operation: 'edit', format: 'xlsx',
      edits: [{ ...target, value: 125 }] }, { actor: 'human' })
    const draft = await office.bindWorking(filename)
    const focus = { sheet: target.sheet, range: target.cell }
    const instruction = '这笔费用现在是多少？'
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'pinned-cell', instruction,
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      selectionSource: { role: 'conversation', reason: 'fixture' },
      inputContext: { id: 'question', capturedAt: Date.now(), instruction, context: [], attachments: [] },
      fileContext: { openFiles: [{ ...draft, name: '报价.xlsx', format: 'xlsx', active: true, focus: { ...focus, range: 'A2' } }],
        references: [{ ...draft, scope: 'range', pinned: false, focus: { ...focus, range: 'A2' } },
          { ...draft, scope: 'range', pinned: true, focus }] } })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify(final.failure)).toBe('completed')
    const cell = requests[1]!.messages.find(item => item.role === 'tool' && item.tool_call_id === 'cell')
    expect(JSON.parse(String(cell?.content))).toMatchObject({ kind: 'read', data: {
      path: filename, focus, writable: true, binding: { fileVersion: draft.fileVersion },
      object: { target, xml: expect.stringContaining('>125<') },
    } })
    expect(requests).toHaveLength(2)
    const names = requests[0]!.tools!.map(tool => tool.name)
    expect(names).toContain('file.read')
    expect(names.some(name => name === 'tools.load')).toBe(false)
    expect(requests[1]!.tools).toEqual(requests[0]!.tools)
    expect((await office.bindWorking(filename)).fileVersion).toBe(draft.fileVersion)
    expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject({
      sheets: [{ cells: expect.arrayContaining([expect.objectContaining({ cell: 'B2', value: 80 })]) }],
    })
  }, 20_000)

  it.each(['supported', 'unsupported'] as const)('delivers ordered Office print pages with vision %s and keeps the structural read', async vision => {
    const pdf = await PDFDocument.create()
    pdf.addPage([200, 100]).drawText('Budget')
    pdf.addPage([100, 200]).drawText('Notes')
    const print = vi.spyOn(proofPdf, 'renderOfficePdf').mockResolvedValue({
      pdfBytes: await pdf.save(), pageCount: 2, pages: [], sourceSha256: '', engine: { name: 'fixture', version: '1' }, notices: [],
    })
    const requests: ModelRequest[] = []
    const f = await fixture({ async *stream(request) {
      requests.push(request)
      if (requests.length === 1) yield complete(request, 'load', 'tools.load', { families: ['office'] })
      else if (requests.length === 2) yield complete(request, 'inspect', 'office.inspect', { path: 'lesson/budget.xlsx', preview: { pages: [2, 1] } })
      else if (requests.length === 3 && vision === 'supported') {
        const sourceId = JSON.stringify(request.messages).match(/sourceId=(run:[^:]+:tool:[^）]+)/)?.[1]
        yield complete(request, 'read-proof', 'context.read', { sourceId, imageIndexes: [1] })
      } else yield complete(request)
    } })
    const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Budget', rows: [['Budget', 10]] }] })
    await fs.writeFile(path.join(f.lesson, 'budget.xlsx'), book.bytes)
    const model = structuredClone(selection)
    model.connection.capabilities.vision = vision
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'inspect', instruction: '核对预算表。',
      documents: [], workspaceRoot: f.workspace, permission: 'read-only', selection: model })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify(final.failure)).toBe('completed')
    expect(print).toHaveBeenCalledTimes(1)
    const messages = requests[2]!.messages
    const receipt = messages.find(item => item.role === 'tool' && item.tool_call_id === 'inspect')
    expect(JSON.parse(String(receipt?.content))).toMatchObject({ kind: 'read', data: {
      inspection: { sheets: [{ name: 'Budget' }] }, preview: { pages: [{ page: 2 }, { page: 1 }] },
    } })
    const parts = messages.flatMap(item => Array.isArray(item.content) ? item.content : []) as Array<{
      text?: string; image_url?: { url: string; detail?: string } }>
    const images = parts.flatMap(part => part.image_url ? [part.image_url] : [])
    if (vision === 'unsupported') {
      expect(images).toHaveLength(0)
      expect(JSON.stringify(messages)).toContain('尚未看图')
      return
    }
    expect(parts.filter(part => part.text?.startsWith('打印页')).map(part => part.text)).toEqual(['打印页 2', '打印页 1'])
    expect(images.map(image => image.detail)).toEqual(['high', 'high'])
    const sizes = await Promise.all(images.map(image => sharp(Buffer.from(image.url.split(',')[1]!, 'base64')).metadata()))
    expect(sizes).toMatchObject([{ format: 'png', width: 700, height: 1400 }, { format: 'png', width: 1400, height: 700 }])
    const reply = requests[3]!.messages.find(message => message.role === 'tool' && message.tool_call_id === 'read-proof')
    expect(JSON.parse(String(reply?.content))).toMatchObject({ kind: 'read', data: { imagesPrepared: 1 } })
    const reread = requests[3]!.messages.findLast(message => Array.isArray(message.content))?.content
    expect(reread).toHaveLength(2)
    expect(Array.isArray(reread) && reread[1]).toEqual({ type: 'image_url', image_url: images[1] })
  }, 30_000)

  it('uses authorized image references in Word and PowerPoint without sending pixels or part versions through the model', async () => {
    // Keep the PNG large enough to exercise the real worker's Base64 validation.
    const bytes = await sharp({ create: { width: 1600, height: 800, channels: 3, background: 'red' } }).png({ compressionLevel: 0 }).toBuffer()
    const source = 'material:authorized-picture'
    const readResource = vi.fn(async ({ resourceId }: { resourceId: string }) => {
      if (resourceId !== source) throw new Error('材料图片未授权')
      return { bytes, mimeType: 'image/png' }
    })
    const deck = new PptxGenJS()
    const originalImage = await sharp({ create: { width: 48, height: 24, channels: 3, background: 'blue' } }).png().toBuffer()
    deck.addSlide().addImage({ data: 'data:image/png;base64,' + originalImage.toString('base64'), x: 1, y: 1, w: 4, h: 2 })
    const original = await deck.write({ outputType: 'uint8array' }) as Uint8Array
    const before = inspectOfficeContent(original, 'pptx')
    if (before.format !== 'pptx') throw new Error('expected PPTX')
    const picture = before.slides[0].shapes.find(item => item.kind === 'picture')!
    const word = 'lesson/images.docx', ppt = 'lesson/images.pptx'
    let turn = 0
    const f = await fixture({ async *stream(request) {
      switch (++turn) {
        case 1: yield complete(request, 'load', 'tools.load', { families: ['office'] }); break
        case 2: yield complete(request, 'create', 'office.create', { path: 'lesson', name: 'images.docx',
          content: { format: 'docx', blocks: [{ type: 'paragraph', text: 'Illustration' }] } }); break
        case 3: yield complete(request, 'insert', 'office.edit', { path: word,
          content: { format: 'docx', edits: [{ type: 'insertImage', source, after: 0, width: 60 }] } }); break
        case 4: yield complete(request, 'describe', 'office.edit', { path: word,
          content: { format: 'docx', edits: [{ type: 'imageSize', image: 0, alt: 'red block' }] } }); break
        case 5: yield complete(request, 'inspect', 'office.inspect', { path: ppt }); break
        case 6: yield complete(request, 'replace', 'office.edit', { path: ppt,
          content: { format: 'pptx', edits: [{ type: 'replaceImage', source, slide: 0, shapeId: picture.shapeId }] } }); break
        default: yield complete(request)
      }
    } }, { materials: { readResource, admit: vi.fn(), read: vi.fn() } })
    await fs.writeFile(path.join(f.workspace, ppt), original)
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'office-images', instruction: '把同一张图片插入文稿并替换演示稿中的图片。',
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify(final.failure)).toBe('completed')
    expect(readResource).toHaveBeenCalledWith({ runId: started.runId, resourceId: source, purpose: 'image' })
    expect(JSON.stringify(final.tools).includes(bytes.toString('base64'))).toBe(false)
    const doc = inspectOfficeContent(await fs.readFile(path.join(f.workspace, word)), 'docx')
    if (doc.format !== 'docx') throw new Error('expected Word')
    const inserted = doc.paragraphs.flatMap(p => p.images ?? [])[0]
    expect(inserted).toMatchObject({ alt: 'red block', width: 60, height: 30 })
    const wordImage = Buffer.from(inserted.dataUrl.split(',')[1], 'base64')
    expect(await sharp(wordImage).metadata()).toMatchObject({ format: 'png', width: 1600, height: 800 })
    const saved = await fs.readFile(path.join(f.workspace, ppt)), pkg = new OfficePackage(saved)
    const rel = descendants(pkg.xml(before.slides[0].part), NS.drawing, 'blip')[0].getAttributeNS(NS.officeRelationship, 'embed')!
    const replacement = pkg.relationships(before.slides[0].part).get(rel)!
    expect(await sharp(pkg.parts[replacement]).metadata()).toMatchObject({ format: 'png', width: 1600, height: 800 })
    expect((await sharp(pkg.parts[replacement]).stats()).channels[0].mean).toBe(255)
    expect(inspectOfficeContent(saved, 'pptx')).toMatchObject({ slides: [{ shapes: [{ shapeId: picture.shapeId, frame: picture.frame }] }] })
  }, 30_000)

  it.each(['explicit', 'observed'])('uses authorized reference reads and compute candidates in ordinary Office cards while strict cards reject native writers (%s)', async basis => {
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: 'Original' }, { type: 'paragraph', text: 'Keep neighbor' },
    ] })
    const candidate = await applyOfficeContent(original.bytes, { format: 'docx', operation: 'edit', edits: [
      { type: 'paragraph', index: 0, text: 'From authorized material' },
    ] })
    const pkg = new OfficePackage(original.bytes), main = pkg.main()
    let turn = 0, strict = false, filename = '', version = '', source = '', computeOwner = '', computeJob = ''
    const artifact = { name: 'candidate.docx', digest: 'fixture-candidate-digest', byteLength: candidate.bytes.length,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const names = request.tools?.map(tool => tool.name) ?? []
      if (strict) {
        for (const name of ['file.write', 'compute.run', 'local.run']) expect(names).not.toContain(name)
        if (turn === 1) yield complete(request, 'load-strict-jobs', 'tools.load', { families: ['jobs'] })
        else if (turn === 2) yield complete(request, 'forbidden-compute', 'compute.run', { code: 'write_original()', outputNames: [] })
        else if (turn === 3) {
          expect(JSON.stringify(request.messages)).toContain('绕过范围限制')
          yield complete(request)
        } else throw new Error('unexpected strict continuation')
        return
      }
      if (turn === 1) {
        expect(names).toContain('file.read')
        const editSchema = request.tools!.find(tool => tool.name === 'office.edit')!.inputSchema as any
        const deepSchema = request.tools!.find(tool => tool.name === 'office.deepEdit')!.inputSchema as any
        expect(editSchema.properties.content.anyOf.every((branch: any) => branch.properties.format.const === 'docx')).toBe(true)
        expect(deepSchema.properties.content.anyOf.every((branch: any) => branch.properties.format.const === 'docx')).toBe(true)
        expect(names).toEqual(expect.arrayContaining(['office.inspect', 'office.acceptCandidate', 'tools.load']))
        yield complete(request, 'read-reference', 'file.read', { path: 'reference.txt' })
      } else if (turn === 2) {
        expect(JSON.stringify(request.messages)).toContain('authorized material')
        yield complete(request, 'observe-target', 'office.inspect', { path: filename })
      } else if (turn === 3) yield complete(request, 'load-compute', 'tools.load', { families: ['jobs'] })
      else if (turn === 4) {
        expect(names).toContain('compute.run')
        yield complete(request, 'prepare-candidate', 'compute.run', { code: 'prepare_copy()', outputNames: ['candidate.docx'] })
      } else if (turn === 5) {
        const receipt = request.messages.findLast(message => message.role === 'tool')
        const value = JSON.parse(String(receipt?.content)).data
        expect(value?.artifacts, String(receipt?.content)).toBeDefined()
        source = value.artifacts[0].source
        yield complete(request, 'accept-candidate', 'office.acceptCandidate', basis === 'observed' ? { path: filename, source } : { path: filename, expectedVersion: version,
          source, content: { format: 'docx', changes: [{ part: main, partVersion: pkg.partVersion(main) }] } })
      } else if (turn === 6) yield complete(request)
      else throw new Error('unexpected continuation')
    } }
    const f = await fixture(provider, { compute: {
      start: async input => {
        computeOwner = input.runId; computeJob = input.jobId
        return { runId: input.runId, jobId: input.jobId, requestDigest: 'fixture-request', status: 'ready', stopped: false,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), outputNames: ['candidate.docx'], artifacts: [artifact] }
      },
      readArtifact: async (runId, jobId, name) => {
        expect([runId, jobId, name]).toEqual([computeOwner, computeJob, 'candidate.docx'])
        return { artifact, bytes: candidate.bytes }
      },
      cancel: async () => { throw new Error('unused cancel') }, cancelRun: async () => {},
    } })
    filename = path.join(f.lesson, 'candidate.docx')
    await fs.writeFile(filename, original.bytes); await fs.writeFile(path.join(f.workspace, 'reference.txt'), 'authorized material')
    const office = new OfficeFileService(f.host), opened = await office.bindWorking(filename, true); version = opened.fileVersion
    const run = await f.engine.start({ conversationId: 'candidate-conversation', taskId: 'candidate-card',
      instruction: '读取参考材料，只修改第一段，保留其他内容。', documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      fileContext: { openFiles: [], references: [], officeCard: { ...opened,
        selection: { format: 'docx', start: { paragraph: 0, offset: 0 }, end: { paragraph: 0, offset: 8 }, wholeParagraphs: [0] } } } })
    const final = await f.engine.wait(run.runId)
    expect(turn, JSON.stringify({ failure: final.failure, tools: final.tools })).toBe(6)
    expect(final.tools.find(tool => tool.providerCallId === 'accept-candidate')?.result, JSON.stringify(final.tools))
      .toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original.bytes))
    expect((await office.inspect(await office.bindWorking(filename), 'docx')).inspection).toMatchObject({ paragraphs: [
      { text: 'From authorized material' }, { text: 'Keep neighbor' },
    ] })
    strict = true; turn = 0
    const strictRun = await f.engine.start({ conversationId: 'strict-candidate-conversation', taskId: 'strict-candidate-card',
      instruction: '仅修改第一段。', documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      fileContext: { openFiles: [], references: [], officeCard: { ...await office.bindWorking(filename), restrictToSelection: true,
        selection: { format: 'docx', start: { paragraph: 0, offset: 0 }, end: { paragraph: 0, offset: 24 }, wholeParagraphs: [0] } } } })
    const strictFinal = await f.engine.wait(strictRun.runId)
    expect(strictFinal.tools.find(tool => tool.providerCallId === 'forbidden-compute')?.result).toMatchObject({ kind: 'error', code: 'office-selection' })
    expect(computeOwner).toBe(run.runId)
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original.bytes))
  }, 25_000)

  it('merges against the actual job input and never substitutes a later read or a different target', async () => {
    const { host, workspace } = await fixture({ async *stream() { throw new Error('no model') } })
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: 'Title' }, { type: 'paragraph', text: 'Note' },
    ] })
    const content = (index: number, text: string) => ({ format: 'docx' as const, operation: 'edit' as const,
      edits: [{ type: 'paragraph' as const, index, text }] })
    const returned = await applyOfficeContent(original.bytes, content(1, 'Changed note'))
    const office = new OfficeFileService(host), files = host.agentFiles
    const a = path.join(workspace, 'a.docx'), b = path.join(workspace, 'b.docx')
    for (const target of [a, b]) {
      await fs.writeFile(target, original.bytes)
      await office.bindWorking(target, true)
    }
    const job = 'compute-' + '1'.repeat(64), source = job + '@returned.docx'
    const run = { runId: 'author', workspaceRoot: workspace, permission: 'workspace' as const }
    const accept = (runId: string, path: string) => files.executeOffice({ ...run, runId }, 'office.acceptCandidate',
      { path, source }, 'accept-' + runId + '-' + path.slice(-6), returned.bytes)
    const inspect = (runId: string, path: string) => files.executeOffice({ ...run, runId }, 'office.inspect', { path }, 'read')
    await files.readAuthorizedFile(run, a, job)
    await office.edit(await office.bindWorking(a), content(0, 'Manual title'), { actor: 'human' })
    await inspect(run.runId, a)
    await inspect(run.runId, b)
    const before = await office.bindWorking(a), other = await office.bindWorking(b)
    await expect(accept(run.runId, b)).rejects.toThrow('所依据的原稿')
    expect(await office.bindWorking(b)).toEqual(other)
    await inspect('continuation', a)
    await expect(accept('continuation', a)).rejects.toThrow('所依据的原稿')
    expect(await office.bindWorking(a)).toEqual(before)
    await accept(run.runId, a)
    const read = async () => inspectOfficeContent(await office.readWorking(await office.bindWorking(a)), 'docx')
    expect(await read()).toMatchObject({ paragraphs: [{ text: 'Manual title' }, { text: 'Changed note' }] })
    await office.moveHistory(await office.bindWorking(a), 'undo')
    expect(await read()).toMatchObject({ paragraphs: [{ text: 'Manual title' }, { text: 'Note' }] })
  })

  it.each(['cells', 'matrix'])('keeps the captured Excel selection after a new row moves the selected student (%s)', async form => {
    let filename = '', office: OfficeFileService, turn = 0
    const model: ModelProvider = { async *stream(request) {
      if (++turn === 1) {
        await office.edit(await office.bindWorking(filename), { format: 'xlsx', operation: 'edit',
          edits: [{ type: 'insertRows', sheet: 'Budget', index: 1, count: 1 }] }, { actor: 'human' })
        yield complete(request, 'inspect', 'office.inspect', { path: filename })
      } else if (turn === 2) {
        const { fileVersion } = await office.bindWorking(filename)
        expect(JSON.stringify(request.messages)).toContain(fileVersion)
        yield complete(request, 'edit', 'office.edit', { path: filename, expectedVersion: fileVersion,
          content: { format: 'xlsx', edits: form === 'matrix' ? [[99]] : [{ sheet: 'Budget', cell: 'B2', value: 99 }] } })
      } else yield complete(request)
    } }
    const f = await fixture(model)
    filename = path.join(f.lesson, 'scores.xlsx')
    office = new OfficeFileService(f.host)
    const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
      sheets: [{ name: 'Budget', rows: [['Mary', 32], ['David', 42]] }] })
    await fs.writeFile(filename, original.bytes)
    const opened = await office.bindWorking(filename, true), focus = { sheet: 'Budget', range: 'B2' }
    const run = await f.engine.start({ conversationId: 'conversation', taskId: 'selected-score', instruction: '仅将选中的分数改为 99',
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection, fileContext: {
        openFiles: [{ ...opened, name: 'scores.xlsx', format: 'xlsx', active: true, focus }],
        references: [{ ...opened, scope: 'range', pinned: true, focus }],
        officeCard: { ...opened, restrictToSelection: true, selection: { format: 'xlsx', ...focus } },
      } })
    const result = await f.engine.wait(run.runId)
    expect(result.tools[1]?.result).toMatchObject({ kind: 'error', code: 'office-selection', message: expect.stringContaining('重新选中') })
    const after = inspectOfficeContent(await office.readWorking(await office.bindWorking(filename)), 'xlsx')
    if (after.format !== 'xlsx') throw new Error('expected Excel')
    expect(after.sheets[0]!.cells.map(({ cell, value }) => [cell, value]))
      .toEqual([['A2', 'Mary'], ['B2', 32], ['A3', 'David'], ['B3', 42]])
  })

  it.each([
    { form: 'cells', locked: true, sort: 'students' },
    { form: 'matrix', locked: true, sort: 'students' },
    { form: 'cells', locked: true, sort: 'undo' },
    { form: 'matrix', locked: false, sort: 'students' },
    { form: 'matrix', locked: false, sort: 'unrelated' },
    { form: 'matrix', locked: false, sort: 'none' },
  ])('protects the selected student when equal scores are sorted after inspection ($form, locked=$locked, $sort)', async ({ form, locked, sort }) => {
    let filename = '', office: OfficeFileService, turn = 0
    const focus = { sheet: 'Budget', range: 'B2' }
    const moved = sort === 'students'
    const model: ModelProvider = { async *stream(request) {
      if (++turn === 1) yield complete(request, 'inspect', 'office.inspect', { path: filename })
      else if (turn === 2) {
        if (sort !== 'none') {
          const sorted = await office.edit(await office.bindWorking(filename), { format: 'xlsx', operation: 'edit',
            edits: [{ type: 'sortRange', sheet: focus.sheet, range: sort === 'unrelated' ? 'C1:D3' : 'A1:B3',
              column: sort === 'unrelated' ? 3 : 1, direction: 'asc', header: true }] }, { actor: 'human' })
          if (sort === 'undo') await office.moveHistory(sorted.binding, 'undo')
        }
        yield complete(request, 'edit', 'office.edit', { path: filename, content: { format: 'xlsx',
          edits: form === 'matrix' ? [[99]] : [{ sheet: focus.sheet, cell: 'B2', value: 99 }] } })
      } else if (turn === 3 && !locked && !moved) {
        yield complete(request, 'outside', 'office.edit', { path: filename, content: { format: 'xlsx',
          edits: [{ sheet: focus.sheet, cell: 'C1', value: 'Team' }] } })
      } else yield complete(request)
    } }
    const f = await fixture(model)
    filename = path.join(f.lesson, 'scores.xlsx')
    office = new OfficeFileService(f.host)
    // A nonempty adjacent column makes A:B a local sort, which leaves the workbook's external links in place.
    const rows = form === 'matrix' ? [['Student', 'Score', 'Group', 'Size'], ['Mary', 42, 'Y', 5], ['David', 42, 'X', 7]]
      : [['Student', 'Score'], ['Mary', 42], ['David', 42]]
    const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: focus.sheet, rows }] })
    await fs.writeFile(filename, original.bytes)
    const opened = await office.bindWorking(filename, true)
    const instruction = !locked && !moved ? '把选中的分数改为 99，再把 C1 改成 Team' : '把选中的分数改为 99'
    const run = await f.engine.start({ conversationId: 'conversation', taskId: 'selected-score', instruction,
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection, fileContext: {
        openFiles: [{ ...opened, name: 'scores.xlsx', format: 'xlsx', active: true, focus }],
        references: [{ ...opened, scope: 'range', pinned: true, focus }],
        officeCard: { ...opened, restrictToSelection: locked, selection: { format: 'xlsx', ...focus } },
      } })
    const result = await f.engine.wait(run.runId)
    const latest = await office.bindWorking(filename)
    const after = inspectOfficeContent(await office.readWorking(latest), 'xlsx')
    if (after.format !== 'xlsx') throw new Error('expected Excel')
    const values = Object.fromEntries(after.sheets[0].cells.map(({ cell, value }) => [cell, value]))
    expect(values).toMatchObject(moved ? { A2: 'David', B2: 42, A3: 'Mary', B3: 42 } : { A2: 'Mary', B2: 99, A3: 'David', B3: 42 })
    if (form === 'matrix') expect(values).toMatchObject(sort === 'unrelated' ? { C2: 'X', C3: 'Y' } : { C2: 'Y', C3: 'X' })
    if (!locked && !moved) expect(values.C1).toBe('Team')
    expect(result.tools[1]?.result).toMatchObject(moved ? { kind: 'error', message: expect.stringContaining('重新选中') } : { kind: 'read' })
    expect((await office.history(latest)).undoDepth).toBe(sort === 'unrelated' ? 2 : 1)
    await office.saveWorking(latest)
    expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject({ sheets: [{ cells: after.sheets[0].cells }] })
  }, 20000)

  it('merges a neighboring human edit and lets the same AI task reread and resolve a real Office conflict', async () => {
    let turn = 0, filename = '', office: OfficeFileService
    let observedVersion = ''
    const change = (cell: string, value: number) => ({ format: 'xlsx' as const, edits: [{ sheet: 'Budget', cell, value }] })
    const human = async (cell: string, value: number) => office.edit(await office.bindWorking(filename),
      { ...change(cell, value), operation: 'edit' }, { actor: 'human' })
    const version = async () => (await office.bindWorking(filename)).fileVersion
    const read = (request: ModelRequest, id: string) => complete(request, id, 'office.inspect', { path: filename })
    const edit = (request: ModelRequest, id: string, value: number) => complete(request, id, 'office.edit', {
      path: filename, expectedVersion: observedVersion, content: change('A1', value),
    })
    const model: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) {
        observedVersion = await version()
        yield read(request, 'inspect-before-neighbor')
      } else if (turn === 2) {
        await human('B1', 11)
        yield edit(request, 'merge-neighbor', 2)
      } else if (turn === 3) {
        observedVersion = await version()
        yield read(request, 'inspect-before-conflict')
      } else if (turn === 4) {
        await human('A1', 3)
        yield edit(request, 'conflicting-change', 4)
      } else if (turn === 5) {
        expect(JSON.stringify(request.messages)).toContain('office-merge-conflict')
        observedVersion = await version()
        yield read(request, 'reread-current')
      } else if (turn === 6) {
        const reread = request.messages.find(message => message.role === 'tool' && message.tool_call_id === 'reread-current')
        expect(reread?.content).toContain('"value":3')
        yield edit(request, 'resolve-with-current-value', 34)
      } else if (turn === 7) yield complete(request)
      else throw new Error('unexpected AI continuation')
    } }
    const f = await fixture(model)
    filename = path.join(f.lesson, 'concurrent.xlsx')
    office = new OfficeFileService(f.host)
    const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Budget', rows: [[1, 10]] }] })
    await fs.writeFile(filename, original.bytes)
    const opened = await office.bindWorking(filename, true)
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'merge-then-resolve',
      instruction: '修改 A1，保留其他单元格。如果有人同时修改 A1，读取当前值后再决定新值。',
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      fileContext: { openFiles: [], references: [], officeCard: { ...opened, selection: { format: 'xlsx', sheet: 'Budget', range: 'A1' } } } })
    const final = await f.engine.wait(started.runId)
    expect(turn, JSON.stringify(final.tools)).toBe(7)
    expect(final.tools.map(tool => tool.call.name)).toEqual(['office.inspect', 'office.edit', 'office.inspect', 'office.edit', 'office.inspect', 'office.edit'])
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true } })
    expect(final.tools[3].result).toMatchObject({ kind: 'error', code: 'office-merge-conflict',
      message: expect.stringMatching(/A1/) })
    expect(final.tools[5].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true } })
    expect(final.status).toBe('completed')
    const values = (bytes: Uint8Array) => {
      const inspection = inspectOfficeContent(bytes, 'xlsx')
      if (inspection.format !== 'xlsx') throw new Error('expected Excel')
      return inspection.sheets[0].cells.map(({ cell, value }) => [cell, value])
    }
    const latest = await office.bindWorking(filename)
    expect(values(await office.readWorking(latest))).toEqual([['A1', 34], ['B1', 11]])
    expect(values(await fs.readFile(filename))).toEqual([['A1', 1], ['B1', 10]])
    expect((await office.history(latest)).entries.map(entry => entry.actor)).toEqual(['human', 'ai', 'human', 'ai'])
    const undone = await office.moveHistory(latest, 'undo')
    expect(values(await office.readWorking(undone.binding))).toEqual([['A1', 3], ['B1', 11]])
    const redone = await office.moveHistory(undone.binding, 'redo')
    await office.saveWorking(redone.binding)
    const cold = new OfficeFileService(new DocumentHostService(path.join(path.dirname(f.workspace), 'owner')))
    expect(values(await cold.readWorking(await cold.bindWorking(filename, true)))).toEqual([['A1', 34], ['B1', 11]])
  }, 30_000)

  it('adds a native PowerPoint run and its relationship through AI, preserving a concurrent same-slide edit and undo', async () => {
    const original = await complexPptxFixture()
    const readDeck = (bytes: Uint8Array) => {
      const inspection = inspectOfficeContent(bytes, 'pptx')
      if (inspection.format !== 'pptx') throw new Error('expected PowerPoint')
      return inspection
    }
    const page = readDeck(original).slides[0]
    const title = page.shapes.find(shape => shape.name === 'title')!
    const chart = page.shapes.find(shape => shape.name === 'revenue-chart')!
    const movedX = chart.frame!.x + 72
    const relationship = 'rIdOfficeDepth'
    const url = 'https://example.org/lesson'
    const target = { slide: 0, shapeId: title.shapeId }
    let turn = 0, filename = '', office: OfficeFileService
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'read-native-title', 'office.inspect', {
        path: filename, object: { format: 'pptx', target: { slide: 0, shapeId: title.shapeId } },
      })
      else if (turn === 2) {
        expect(JSON.stringify(request.messages)).toContain('Complex original title')
        await office.edit(await office.bindWorking(filename), { format: 'pptx', operation: 'edit', edits: [{
          type: 'transform', slide: 0, part: page.part, partVersion: page.partVersion, shapeId: chart.shapeId, x: movedX,
        }] }, { actor: 'human' })
        yield complete(request, 'native-add-linked-run', 'office.deepEdit', {
          path: filename, content: { format: 'pptx', target, edit: {
            path: [{ name: 'p:txBody', index: 0 }, { name: 'a:p', index: 0 }],
            xml: `<a:p><a:r><a:rPr><a:hlinkClick r:id="${relationship}"/></a:rPr><a:t>Open proof</a:t></a:r><a:r><a:t xml:space="preserve"> edition</a:t></a:r><a:endParaRPr/></a:p>`,
            dependencies: { relationships: [{ id: relationship, type: NS.officeRelationship + '/hyperlink', target: url, targetMode: 'External' }] },
          } },
        })
      } else if (turn === 3) yield complete(request)
      else throw new Error('unexpected AI continuation')
    } }
    const f = await fixture(provider)
    filename = path.join(f.lesson, 'concurrent.pptx')
    await fs.writeFile(filename, original)
    office = new OfficeFileService(f.host)
    const opened = await office.bindWorking(filename, true)
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'deep-ppt-concurrent',
      instruction: '在标题内添加一个有外链的文字段和一段后缀，保留图表及其他对象。',
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      fileContext: { openFiles: [], references: [], officeCard: { ...opened,
        selection: { format: 'pptx', page: 0, part: page.part, shapeIds: [title.shapeId] } } } })
    const final = await f.engine.wait(started.runId)
    expect(turn, JSON.stringify(final.tools)).toBe(3)
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
    const latest = await office.bindWorking(filename)
    const changed = await office.readWorking(latest)
    const projected = readDeck(changed).slides[0]
    expect(projected.shapes.find(shape => shape.shapeId === title.shapeId)?.text).toBe('Open proof edition')
    expect(projected.shapes.find(shape => shape.shapeId === chart.shapeId)?.frame?.x).toBeCloseTo(movedX)
    expect(projected.animations).toEqual(page.animations)
    expect(readDeck(await fs.readFile(filename))).toEqual(readDeck(original))
    const relation = (bytes: Uint8Array) => {
      const pkg = new OfficePackage(bytes)
      return descendants(pkg.xml('ppt/slides/_rels/slide1.xml.rels'), NS.relationship, 'Relationship')
        .find(node => node.getAttribute('Id') === relationship)?.getAttribute('Target')
    }
    const link = descendants(new OfficePackage(changed).xml(page.part), NS.drawing, 'hlinkClick')
      .find(node => node.getAttributeNS(NS.officeRelationship, 'id') === relationship)
    expect(link).toBeDefined()
    expect(relation(changed)).toBe(url)
    const undone = await office.moveHistory(latest, 'undo')
    const undoneBytes = await office.readWorking(undone.binding), undonePage = readDeck(undoneBytes).slides[0]
    expect(undonePage.shapes.find(shape => shape.shapeId === title.shapeId)?.text).toBe(title.text)
    expect(undonePage.shapes.find(shape => shape.shapeId === chart.shapeId)?.frame?.x).toBeCloseTo(movedX)
    expect(relation(undoneBytes)).toBeUndefined()
    const redone = await office.moveHistory(undone.binding, 'redo')
    await office.saveWorking(redone.binding)
    const cold = new OfficeFileService(new DocumentHostService(path.join(path.dirname(f.workspace), 'owner')))
    const saved = await cold.readWorking(await cold.bindWorking(filename, true))
    expect(readDeck(saved).slides[0]).toEqual(projected)
    expect(relation(saved)).toBe(url)
  }, 30_000)

  it.each(['docx', 'xlsx'] as const)('routes a native %s structure change into the working draft and undo', async format => {
    const original = await applyOfficeContent(undefined, format === 'docx'
      ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: 'Original link caption' }, { type: 'paragraph', text: 'Keep' }] }
      : { format, operation: 'create', sheets: [{ name: 'Sheet1', rows: [['Original caption', 'Keep']] }] })
    const target = format === 'docx' ? { kind: 'paragraph', paragraph: 0 } : { sheet: 'Sheet1', cell: 'A1' }
    const relationship = 'rIdWordDepth', url = 'https://example.org/word'
    const native = format === 'docx' ? {
      path: [],
      xml: `<w:p><w:hyperlink r:id="${relationship}"><w:r><w:t>Native link</w:t></w:r></w:hyperlink></w:p>`,
      dependencies: { relationships: [{ id: relationship, type: NS.officeRelationship + '/hyperlink', target: url, targetMode: 'External' }] },
    } : {
      path: [],
      xml: '<c r="A1" t="inlineStr"><is><r><rPr><b/></rPr><t>Rich</t></r><r><t xml:space="preserve"> cell</t></r></is></c>',
    }
    let turn = 0, filename = ''
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'inspect-native', 'office.inspect', { path: filename, object: { format, target } })
      else if (turn === 2) yield complete(request, 'native-structure', 'office.deepEdit', { path: filename, content: { format, target, native } })
      else if (turn === 3) yield complete(request)
      else throw new Error('unexpected AI continuation')
    } }
    const f = await fixture(provider)
    filename = path.join(f.lesson, 'native.' + format)
    await fs.writeFile(filename, original.bytes)
    const office = new OfficeFileService(f.host)
    const opened = await office.bindWorking(filename, true)
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'deep-native-' + format,
      instruction: format === 'docx' ? '给第一段添加超链接，保留后续段落。' : '给 A1 写入有加粗部分的富文本，保留 B1。',
      documents: [], workspaceRoot: f.workspace, permission: 'workspace', selection,
      fileContext: { openFiles: [], references: [], officeCard: opened } })
    const final = await f.engine.wait(started.runId)
    expect(turn, JSON.stringify(final.tools)).toBe(3)
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
    const current = await office.bindWorking(filename)
    const draft = await office.readWorking(current)
    const pkg = new OfficePackage(draft)
    if (format === 'docx') {
      const link = descendants(pkg.xml(pkg.main()), NS.word, 'hyperlink')[0]
      expect(link?.getAttributeNS(NS.officeRelationship, 'id')).toBe(relationship)
      const rels = pkg.xml('word/_rels/document.xml.rels')
      expect(descendants(rels, NS.relationship, 'Relationship').find(node => node.getAttribute('Id') === relationship)?.getAttribute('Target')).toBe(url)
      expect(inspectOfficeContent(draft, 'docx')).toMatchObject({ paragraphs: [{ text: 'Native link' }, { text: 'Keep' }] })
    } else {
      const cell = descendants(pkg.xml('xl/worksheets/sheet1.xml'), NS.sheet, 'c').find(node => node.getAttribute('r') === 'A1')!
      expect(descendants(cell, NS.sheet, 'b')).toHaveLength(1)
      expect(inspectOfficeContent(draft, 'xlsx')).toMatchObject({ sheets: [{ cells: [
        expect.objectContaining({ cell: 'A1', value: 'Rich cell' }), expect.objectContaining({ cell: 'B1', value: 'Keep' }),
      ] }] })
    }
    expect(inspectOfficeContent(await fs.readFile(filename), format)).toEqual(inspectOfficeContent(original.bytes, format))
    const undone = await office.moveHistory(current, 'undo')
    expect(undone.inspection).toEqual(inspectOfficeContent(original.bytes, format))
  }, 30_000)

  it('applies a confirmed selection edit to an open draft outside the workspace, leaving the original for manual save', async () => {
    let turn = 0, filename = ''
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const names = request.tools?.map(tool => tool.name) ?? []
      expect(names).toEqual(expect.arrayContaining(['ask_user', 'office.inspect', 'office.edit', 'office.deepEdit', 'office.acceptCandidate', 'file.read', 'tools.load']))
      expect(names).not.toContain('file.write')
      expect(names).not.toContain('programmatic.execute')
      if (turn === 1) yield complete(request, 'inspect-draft', 'office.inspect', { path: filename })
      else if (turn === 2) {
        expect(JSON.stringify(request.messages)).toContain('Before word after')
        yield complete(request, 'edit-selection', 'office.edit', { path: filename, content: { format: 'docx', edits: [{
          type: 'replaceRange', start: { paragraph: 0, offset: 7 }, end: { paragraph: 0, offset: 11 },
          paragraphs: [{ runs: [{ text: 'edited' }] }],
        }] } })
      } else yield complete(request)
    } }
    const f = await fixture(provider)
    filename = path.join(path.dirname(f.workspace), 'external.docx')
    const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Original' }] })
    await fs.writeFile(filename, original.bytes)
    const office = new OfficeFileService(f.host)
    const opened = await office.bindWorking(filename, true)
    const human = await office.edit(opened, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: 'Before word after' }] }, { actor: 'human' })
    let resolveApproval!: (value: { runId: string; callId: string }) => void
    const approval = new Promise<{ runId: string; callId: string }>(resolve => { resolveApproval = resolve })
    f.engine.subscribe(event => { if (event.type === 'tool' && event.data.status === 'approval') resolveApproval({ runId: event.runId, callId: event.itemId }) })
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'office-selection-edit', instruction: '把所选文字改成 edited。',
      documents: [], workspaceRoot: f.workspace, permission: 'ask', selection, fileContext: { openFiles: [], references: [],
        officeCard: { ...human.binding, restrictToSelection: true, selection: { format: 'docx', start: { paragraph: 0, offset: 7 }, end: { paragraph: 0, offset: 11 } } },
      } })
    const pending = await Promise.race([approval, f.engine.wait(started.runId).then(final => { throw new Error(JSON.stringify(final.failure ?? final.tools)) })])
    const diskText = async () => inspectOfficeContent(await fs.readFile(filename), 'docx')
    expect(await diskText()).toMatchObject({ paragraphs: [{ text: 'Original' }] })
    await f.engine.decide({ ...pending, decision: 'allow' })
    const final = await f.engine.wait(started.runId)
    expect(final.tools[1]?.result).toMatchObject({ kind: 'read', data: { status: 'draft', applied: true, saved: false } })
    const latest = await office.bindWorking(filename)
    expect((await office.inspect(latest, 'docx')).inspection).toMatchObject({ paragraphs: [{ text: 'Before edited after' }] })
    expect(await diskText()).toMatchObject({ paragraphs: [{ text: 'Original' }] })
    await office.saveWorking(latest)
    expect(await diskText()).toMatchObject({ paragraphs: [{ text: 'Before edited after' }] })
  }, 20_000)

  it('applies related changes outside the starting cell directly and groups the structured and deep edits', async () => {
    let turn = 0, filename = ''
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'inspect', 'office.inspect', { path: filename })
      else if (turn === 2) yield complete(request, 'update-related-cell', 'office.edit', { path: filename,
        content: { format: 'xlsx', edits: [{ sheet: 'Budget', cell: 'B1', value: 12 }] } })
      else if (turn === 3) yield complete(request, 'inspect-native-cell', 'office.inspect', { path: filename,
        object: { format: 'xlsx', target: { sheet: 'Budget', cell: 'B1' } } })
      else if (turn === 4) yield complete(request, 'format-related-cell', 'office.deepEdit', { path: filename,
        content: { format: 'xlsx', target: { sheet: 'Budget', cell: 'B1' }, style: { numberFormat: '0.00' } } })
      else yield complete(request)
    } }
    const f = await fixture(provider)
    filename = path.join(f.lesson, 'budget.xlsx')
    const original = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Budget', rows: [['Total', 10, 'Keep']] }] })
    await fs.writeFile(filename, original.bytes)
    const office = new OfficeFileService(f.host)
    const opened = await office.bindWorking(filename, true)
    const approvals: string[] = []
    f.engine.subscribe(event => { if (event.type === 'tool' && event.data.status === 'approval') {
      approvals.push(event.itemId)
      void f.engine.decide({ runId: event.runId, callId: event.itemId, decision: 'deny' })
    } })
    const started = await f.engine.start({ conversationId: 'conversation', taskId: 'office-contextual-edit',
      instruction: '以 A1 为起点，把旁边的金额改为 12，显示两位小数。', documents: [], workspaceRoot: f.workspace, permission: 'workspace',
      selection, fileContext: { openFiles: [], references: [], officeCard: { ...opened, selection: { format: 'xlsx', sheet: 'Budget', range: 'A1' } } } })
    const final = await f.engine.wait(started.runId)
    expect(approvals).toEqual([])
    expect(final.tools.slice(1).map(tool => tool.result)).toMatchObject([
      { kind: 'read', data: { status: 'draft', applied: true, saved: false } },
      { kind: 'read', data: { object: { format: 'xlsx', target: { sheet: 'Budget', cell: 'B1' } } } },
      { kind: 'read', data: { status: 'draft', applied: true, saved: false } },
    ])
    const draft = await office.bindWorking(filename)
    const inspection = (await office.inspect(draft, 'xlsx')).inspection
    expect(inspection).toMatchObject({ sheets: [{ cells: expect.arrayContaining([
      expect.objectContaining({ cell: 'B1', value: 12, display: '12.00' }), expect.objectContaining({ cell: 'C1', value: 'Keep' }),
    ]) }] })
    expect(await office.history(draft)).toMatchObject({ undoDepth: 1 })
    const originalCell = expect.objectContaining({ cell: 'B1', value: 10, numberFormatId: 0 })
    expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject({ sheets: [{ cells: expect.arrayContaining([originalCell]) }] })
    await office.saveWorking(draft)
    const reopened = new OfficeFileService(new DocumentHostService(path.join(path.dirname(f.workspace), 'owner')))
    const current = await reopened.bindWorking(filename, true)
    expect((await reopened.inspect(current, 'xlsx')).inspection).toMatchObject({ sheets: [{ cells: expect.arrayContaining([
      expect.objectContaining({ cell: 'B1', value: 12, display: '12.00' }),
    ]) }] })
    const undone = await reopened.moveHistory(current, 'undo')
    expect(undone.inspection).toMatchObject({ sheets: [{ cells: expect.arrayContaining([originalCell]) }] })
  }, 20_000)

  it('reports an unknown Office commit after a reopen failure and ends without replaying it', async () => {
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'load-office', 'tools.load', { families: ['office'] })
      else if (turn === 2) yield complete(request, 'create-word', 'office.create', { path: 'lesson', name: 'lesson.docx', content: {
        format: 'docx', blocks: [{ type: 'paragraph', text: 'Before saved edit' }],
      } })
      else if (turn === 3) yield complete(request, 'edit-word', 'office.edit', { path: 'lesson/lesson.docx', content: {
        format: 'docx', edits: [{ type: 'replaceText', oldText: 'Before saved edit', text: 'Committed new content' }],
      } })
      else if (turn === 4) {
        expect(JSON.stringify(request.messages)).toContain('tool-outcome-unknown')
        const response = complete(request)
        response.assistant.content = '文件修改结果尚未得到正式回执确认，未重复写入。'
        yield response
      } else throw new Error('The fixture has already explained the unknown Office commit')
    } }
    const f = await fixture(provider)
    let committed = false
    const replace = f.host.artifacts.replace.bind(f.host.artifacts)
    const write = vi.spyOn(f.host.artifacts, 'replace').mockImplementation(async (...args) => {
      const saved = await replace(...args)
      committed = true
      return saved
    })
    const read = f.host.artifacts.read.bind(f.host.artifacts)
    vi.spyOn(f.host.artifacts, 'read').mockImplementation((...args) => {
      if (committed) return Promise.reject(new Error('Injected saved-file reopening failure'))
      return read(...args)
    })
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'office-lost-reopen', instruction: '新建 Word 文档并修改其正文。',
      documents: [], workspaceRoot: f.workspace, conversationHome: { kind: 'folder', path: 'lesson' }, permission: 'workspace', selection })
    const final = await f.engine.wait(started.runId)
    expect.soft(final.status, JSON.stringify({ failure: final.failure, tools: final.tools.map(tool => tool.result) })).toBe('partial')
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
    expect(final.tools[2].result, JSON.stringify(final.tools[2].result)).toMatchObject({ kind: 'error', code: 'tool-outcome-unknown' })
    expect(final.tools[2].effectPaths).toEqual([path.join(f.lesson, 'lesson.docx')])
    expect(write).toHaveBeenCalledTimes(1)
    expect(turn).toBe(4)
    expect(final.failure).toBeUndefined()
    expect(final.requests.at(-1)).toMatchObject({ state: 'completed', finishReason: 'stop' })
    expect(inspectOfficeContent(await fs.readFile(path.join(f.lesson, 'lesson.docx')), 'docx')).toMatchObject({ paragraphs: [{ text: 'Committed new content' }] })
    expect(await fs.readdir(f.lesson)).toEqual(['lesson.docx'])
    expect(f.host.registry.list()).toHaveLength(0)
  })

  it('blocks a new Office edit call after an unknown commit even when a fresh inspect succeeds', async () => {
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      turn++
      if (turn === 1) yield complete(request, 'load-office', 'tools.load', { families: ['office'] })
      else if (turn === 2) yield complete(request, 'create-word', 'office.create', { path: 'lesson', name: 'lesson.docx', content: {
        format: 'docx', blocks: [{ type: 'paragraph', text: 'Before saved edit' }],
      } })
      else if (turn === 3) yield complete(request, 'original-edit', 'office.edit', { path: 'lesson/lesson.docx', content: {
        format: 'docx', edits: [{ type: 'paragraph', index: 0, text: 'Committed once' }],
      } })
      else if (turn === 4) {
        expect(JSON.stringify(request.messages)).toContain('tool-outcome-unknown')
        yield complete(request, 'inspect-committed-version', 'office.inspect', { path: 'lesson/lesson.docx' })
      } else if (turn === 5) {
        expect(JSON.stringify(request.messages)).toContain('Committed once')
        // This is a valid edit against the freshly observed file: neither an old
        // binding nor a missing replaceText match can mask a failed replay guard.
        yield complete(request, 'new-number-same-target', 'office.edit', { path: 'lesson/lesson.docx', content: {
          format: 'docx', edits: [{ type: 'paragraph', index: 0, text: 'Must never be committed' }],
        } })
      } else if (turn === 6) {
        expect(JSON.stringify(request.messages)).toContain('unresolved-prior-tool')
        const response = complete(request)
        response.assistant.content = '已核对当前内容；原写入回执仍未确认，未重放写入。'
        yield response
      } else throw new Error('Unexpected continuation after the blocked Office replay')
    } }
    const f = await fixture(provider)
    let failNextRead = false
    const replace = f.host.artifacts.replace.bind(f.host.artifacts)
    const write = vi.spyOn(f.host.artifacts, 'replace').mockImplementation(async (...args) => {
      const saved = await replace(...args); failNextRead = true; return saved
    })
    const read = f.host.artifacts.read.bind(f.host.artifacts)
    vi.spyOn(f.host.artifacts, 'read').mockImplementation((...args) => {
      if (failNextRead) { failNextRead = false; return Promise.reject(new Error('Injected one saved-file readback failure')) }
      return read(...args)
    })
    const execute = vi.spyOn(f.host.agentFiles, 'executeOffice')
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'office-no-replay', instruction: '新建并修改 Word；结果未知时核对内容，但不要重放。',
      documents: [], workspaceRoot: f.workspace, conversationHome: { kind: 'folder', path: 'lesson' }, permission: 'workspace', selection })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify({ failure: final.failure, tools: final.tools.map(tool => tool.result) })).toBe('partial')
    expect(final.failure).toBeUndefined()
    expect(final.requests.at(-1)).toMatchObject({ state: 'completed', finishReason: 'stop' })
    expect(final.tools[2].result).toMatchObject({ kind: 'error', code: 'tool-outcome-unknown' })
    expect(final.tools[3].result).toMatchObject({ kind: 'read', data: { inspection: { paragraphs: [{ text: 'Committed once' }] } } })
    expect(final.tools[4].result).toMatchObject({ kind: 'error', code: 'unresolved-prior-tool' })
    expect(execute.mock.calls.filter(([, name]) => name === 'office.edit')).toHaveLength(1)
    expect(write).toHaveBeenCalledTimes(1)
    expect(inspectOfficeContent(await fs.readFile(path.join(f.lesson, 'lesson.docx')), 'docx')).toMatchObject({ paragraphs: [{ text: 'Committed once' }] })
    expect(await fs.readdir(f.lesson)).toEqual(['lesson.docx'])
  })

  it('discovers configured Office on demand, then creates and edits a saved DOCX using software-owned binding', async () => {
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const names = request.tools?.map(tool => tool.name) ?? []
      if (turn === 1) {
        expect(names).toContain('tools.load')
        expect(names.filter(name => name.startsWith('office.'))).toEqual([])
        yield complete(request, 'discover-office', 'tools.load', {})
      } else if (turn === 2) {
        expect(JSON.stringify(request.messages)).toContain('office')
        yield complete(request, 'load-office', 'tools.load', { families: ['office'] })
      } else if (turn === 3) {
        expect(names).toEqual(expect.arrayContaining(['office.inspect', 'office.create', 'office.edit']))
        yield complete(request, 'create-word', 'office.create', { path: 'lesson', name: 'lesson.docx', content: { format: 'docx', blocks: [
          { type: 'paragraph', heading: 'title', text: '实验讨论' },
          { type: 'paragraph', text: '先预测结果，再操作观察。' },
          { type: 'paragraph', text: '观察后解释结论。' },
        ] } })
      } else if (turn === 4) {
        // The model supplies meaningful content, not OOXML, bindings, revisions or paragraph bookkeeping.
        yield complete(request, 'edit-word', 'office.edit', { path: 'lesson/lesson.docx', content: { format: 'docx', edits: [
          { type: 'replaceText', oldText: '预测结果', text: '预测并说明理由' },
        ] } })
      } else yield complete(request)
    } }
    const f = await fixture(provider)
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'office-content', instruction: '新建实验讨论 Word 文档，再完善预测问题。',
      documents: [], workspaceRoot: f.workspace, conversationHome: { kind: 'folder', path: 'lesson' }, permission: 'workspace', selection })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify({ failure: final.failure, tools: final.tools.map(tool => tool.result) })).toBe('completed')
    expect(final.tools.map(tool => tool.call.name)).toEqual(['tools.load', 'tools.load', 'office.create', 'office.edit'])
    expect(final.tools[0].result).toMatchObject({ kind: 'read', data: { available: expect.arrayContaining([expect.objectContaining({ family: 'office' })]) } })
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { loaded: ['office'] } })
    for (const tool of final.tools.slice(2)) expect(tool.result).toMatchObject({ kind: 'read', data: { status: 'saved', saved: true } })
    const reopened = inspectOfficeContent(await fs.readFile(path.join(f.lesson, 'lesson.docx')), 'docx')
    expect(reopened).toMatchObject({ paragraphs: [{ text: '实验讨论' }, { text: '先预测并说明理由，再操作观察。' }, { text: '观察后解释结论。' }] })
    expect(f.host.registry.list()).toHaveLength(0)
    expect(await fs.readdir(f.lesson)).toEqual(['lesson.docx'])
    expect(turn).toBe(5)
  })

  it('advertises only inspection for a read-only task and reads the real DOCX without a text session', async () => {
    let turn = 0
    const provider: ModelProvider = { async *stream(request) {
      turn++
      const names = request.tools?.map(tool => tool.name) ?? []
      if (turn === 1) {
        expect(names.filter(name => name.startsWith('office.'))).toEqual([])
        yield complete(request, 'load-readonly-office', 'tools.load', { families: ['office'] })
      } else if (turn === 2) {
        expect(names.filter(name => name.startsWith('office.'))).toEqual(['office.inspect'])
        yield complete(request, 'inspect-word', 'office.inspect', { path: 'lesson/existing.docx' })
      } else yield complete(request)
    } }
    const f = await fixture(provider)
    const content = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '真实只读内容' }] })
    const filename = path.join(f.lesson, 'existing.docx'); await fs.writeFile(filename, content.bytes)
    const started = await startOfficeWorker(f.engine, { conversationId: 'conversation', taskId: 'office-readonly', instruction: '阅读现有 Word 文件。',
      documents: [], workspaceRoot: f.workspace, permission: 'read-only', selection })
    const final = await f.engine.wait(started.runId)
    expect(final.status, JSON.stringify({ failure: final.failure, tools: final.tools.map(tool => tool.result) })).toBe('completed')
    expect(final.tools[0].result).toMatchObject({ kind: 'read', data: { loaded: ['office'], available: expect.arrayContaining([{ family: 'office', description: expect.any(String), count: 1 }]) } })
    expect(final.tools[1].result).toMatchObject({ kind: 'read', data: { writable: false, inspection: { format: 'docx', paragraphs: [{ text: '真实只读内容' }] } } })
    expect(inspectOfficeContent(await fs.readFile(filename), 'docx')).toMatchObject({ paragraphs: [{ text: '真实只读内容' }] })
    expect(f.host.registry.list()).toHaveLength(0)
    expect(await fs.readdir(f.lesson)).toEqual(['existing.docx'])
  })
})
