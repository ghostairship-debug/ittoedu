// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { HostToolCoordinator } from '../../src/core/tools/HostToolServices'
import { officeCardMutationSchema, officeContentSchemas } from '../../src/core/tools/OfficeContentTools'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { officePrintProof } from '../../src/main/workbench/office/officeProof'
import { renderOfficePdf } from '../../src/main/workbench/office/officeProofPdf'
import { renderProofImages } from '../../src/main/workbench/office/officeProofImages'
import type { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'

vi.mock('../../src/main/workbench/office/officeProofPdf', () => ({ renderOfficePdf: vi.fn() }))
vi.mock('../../src/main/workbench/office/officeProofImages', () => ({ renderProofImages: vi.fn() }))

async function writer(root: string, runId: string) {
  const host = new DocumentHostService(path.join(root, 'owner'))
  const fileAccess = { workspaceRoot: root, permission: 'workspace' as const }
  const tools = new HostToolCoordinator({ office: { execute: async request => {
    const { signal, assertActive, operationId, name, input } = request
    return { kind: 'read', ...await host.agentFiles.executeOffice({ ...fileAccess, runId, signal, assertActive }, name, input, operationId) }
  } } }, host.registry, {} as never)
  await tools.beginRun({ runId, actor: 'agent', documents: [], fileAccess })
  return { host, tools }
}

describe('Office visual inspection', () => {
  it('prints the committed snapshot once per write, including drafts, and reuses the operation receipt', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-write-proof-'))
    const name = '柜台.xlsx', filename = path.join(root, name), runId = 'designer'
    const { host, tools } = await writer(root, runId)
    const office = new OfficeFileService(host)
    try {
      const print = vi.mocked(renderOfficePdf).mockReset().mockResolvedValue({ pdfBytes: new Uint8Array([7]), pageCount: 2,
        pages: [], sourceSha256: '', engine: { name: 'Print', version: '1' }, notices: [] })
      vi.mocked(renderProofImages).mockImplementation(async (_, pages) => pages.map(page =>
        ({ page, width: 1, height: 1, bytes: new Uint8Array([page]) })))
      const create = { name, preview: { pages: [2] }, content: { format: 'xlsx',
        sheets: [{ name: '单价', rows: [[7]], regions: [{ range: 'A1', role: 'input' }] }] } }
      const first = await tools.executeOffice(runId, 'create', 'office.create', create)
      expect(first).toMatchObject({ data: { saved: true, preview: { pages: [{ page: 2 }] } } })
      expect(JSON.stringify(first)).not.toMatch(/observedBytes|proofImages/)
      expect(await tools.prepareResultImages(runId, first)).toMatchObject([{ label: '打印页 2', bytes: new Uint8Array([2]) }])
      expect(await tools.executeOffice(runId, 'create', 'office.create', create)).toEqual(first)
      await tools.executeOffice(runId, 'after-create', 'office.inspect', { path: name })
      const review = await tools.executeOffice(runId, 'first-page', 'office.inspect', { path: name, preview: { pages: [1] } })
      expect(review).toMatchObject({ images: [{ label: '打印页 1' }] })
      expect(print).toHaveBeenCalledTimes(1)
      const edit = (value: number) => ({ path: name, preview: true, content: { format: 'xlsx',
        edits: [{ sheet: '单价', cell: 'A1', value }] } })
      const second = await tools.executeOffice(runId, 'edit', 'office.edit', edit(9))
      expect(second).toMatchObject({ data: { saved: true, applied: true }, images: [{ label: '打印页 1' }, { label: '打印页 2' }] })
      await office.bindWorking(filename, true)
      expect(officeCardMutationSchema('office.edit', 'xlsx')).toMatchObject({ properties: { preview: expect.any(Object) } })
      await tools.executeOffice(runId, 'inspect', 'office.inspect', { path: name })
      const draft = await tools.executeOffice(runId, 'draft', 'office.edit', edit(11))
      expect(draft).toMatchObject({ data: { status: 'draft', saved: false, applied: true, preview: { pageCount: 2 } } })
      const cell = (value: number) => ({ sheets: [{ cells: [{ cell: 'A1', value }] }] })
      expect(inspectOfficeContent(await fs.readFile(filename), 'xlsx')).toMatchObject(cell(9))
      expect(print.mock.calls.map(([bytes, format]) => inspectOfficeContent(bytes, format))).toMatchObject([cell(7), cell(9), cell(11)])
      // Saved and draft edits from the same run form one history group.
      expect((await office.moveHistory(await office.bindWorking(filename), 'undo')).inspection).toMatchObject(cell(7))
    } finally {
      await tools.stop(runId)
      host.agentFiles.releaseRun(runId)
      await office.closeWorking(filename, true)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 30000)

  it('keeps the saved write receipt if rendering fails or a stop cancels the proof after commit', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-stop-proof-'))
    const runId = 'writer', { host, tools } = await writer(root, runId)
    const name = '通知.docx'
    try {
      vi.mocked(renderOfficePdf).mockReset().mockRejectedValueOnce(new Error('No renderer'))
        .mockImplementationOnce(async (_, __, options) => {
          await tools.stop(runId)
          options?.signal?.throwIfAborted()
          throw new Error('Expected cancellation')
        })
      const created = await tools.executeOffice(runId, 'create', 'office.create', { name, preview: true,
        content: { format: 'docx', blocks: [{ type: 'paragraph', text: '之前' }] } })
      expect(created).toMatchObject({ data: { saved: true, preview: { unavailable: 'No renderer' } } })
      const edited = await tools.executeOffice(runId, 'edit', 'office.edit', { path: name, preview: { pages: [1] },
        content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '之后' }] } })
      expect(edited).toMatchObject({ data: { applied: true, saved: true, preview: { unavailable: '印样生成已取消' } } })
      expect(edited).not.toHaveProperty('images')
      expect(inspectOfficeContent(await fs.readFile(path.join(root, name)), 'docx')).toMatchObject({ paragraphs: [{ text: '之后' }] })
    } finally {
      await tools.stop(runId)
      host.agentFiles.releaseRun(runId)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 30000)

  it('retains the first layout proof across a local correction and a non-mutating trial', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'office-proof-binding-'))
    const host = new DocumentHostService(path.join(root, 'owner'))
    const context = { runId: 'designer', workspaceRoot: root, permission: 'workspace' as const }
    const execute = host.agentFiles.executeOffice.bind(host.agentFiles, context)
    const name = '柜台.xlsx'
    try {
      vi.mocked(renderOfficePdf).mockReset().mockResolvedValue({ pdfBytes: new Uint8Array([7]), pageCount: 1,
        pages: [], sourceSha256: '', engine: { name: 'Print', version: '1' }, notices: [] })
      vi.mocked(renderProofImages).mockResolvedValue([{ page: 1, width: 1, height: 1, bytes: new Uint8Array([2]) }])
      await execute('office.create', { name, content: { format: 'xlsx', sheets: [{ name: '单价',
        rows: [[7, { formula: 'A1*2' }, '=A1']], regions: [{ range: 'A1', role: 'input' }] }] } }, 'create-proof')
      const update = await execute('office.edit', { path: name, content: { format: 'xlsx',
        edits: [{ sheet: '单价', cell: 'A1', value: 9 }] } }, 'correct-proof')
      expect(update.data).toMatchObject({ formulaText: { cells: [{ sheet: '单价', cell: 'C1' }] } })
      await expect(execute('office.inspect', { path: name,
        trial: { sheet: '单价', inputs: { A1: 12 }, read: ["'合计'!B1"] } }, 'trial-other-sheet')).rejects.toThrow('同一工作表')
      const trial = await execute('office.inspect', { path: name,
        trial: { sheet: '单价', inputs: { A1: 12 }, read: ['B1'] } }, 'trial-proof')
      expect(trial.data).toMatchObject({ trial: { read: [{ cell: 'B1', before: 18, after: 24 }] } })
      expect(renderOfficePdf).not.toHaveBeenCalled()
      const result = await execute('office.inspect', { path: name }, 'first-whole')
      expect(result.proofImages).toHaveLength(1)
      expect(result.data).toMatchObject({ inspection: { sheets: [{ cells: expect.arrayContaining([
        expect.objectContaining({ cell: 'B1', value: 18 }),
      ]) }] } })
      await execute('office.inspect', { path: name }, 'second-whole')
      expect(renderOfficePdf).toHaveBeenCalledTimes(1)
    } finally {
      host.agentFiles.releaseRun(context.runId)
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 30000)

  it('uses a single snapshot, maps unique source text only, and keeps unavailable pages explicit', async () => {
    const bytes = new Uint8Array([4,5])
    vi.mocked(renderOfficePdf).mockResolvedValue({ pdfBytes: bytes, pageCount: 4, pages: [], sourceSha256: '',
      engine: { name: 'Print', version: '1' }, notices: [] })
    vi.mocked(renderProofImages).mockImplementation(async (_, pages) => pages.map(page => ({ page, width: 100, height: 100, bytes,
      text: [{ text: '收', x: 10, y: 15 }, { text: '件人', x: 24, y: 15 }, { text: '重复', x: 10, y: 80 }] })))
    const sample = await officePrintProof(bytes, 'docx', true, { format: 'docx', tables: [],
      paragraphs: ['重复', '重复', '收件人'].map((text, index) => ({ index, text })) })
    expect(sample.preview.pages?.map(p => p.page)).toEqual([1,2,4])
    expect(sample.preview.pages?.[0]?.anchors).toEqual([{ x: 10, y: 15, paragraph: 2 }])
    const picked = await officePrintProof(bytes, 'pptx', { pages: [3,3,5,2] })
    expect(picked.preview.pages?.map(p => p.page)).toEqual([3,2])
    expect(picked.preview.notices?.[0]).toContain('5')
    vi.mocked(renderOfficePdf).mockRejectedValueOnce(new Error('No renderer'))
    expect(await officePrintProof(bytes, 'xlsx', true)).toEqual({ preview: { unavailable: 'No renderer' } })
    expect(officeContentSchemas['office.inspect'].safeParse({ path: '表.xlsx', preview: { pages: [0] } }).success).toBe(false)
  })

  it('delivers pixels only to the issuing run, outside serialized receipts, and releases on stop', async () => {
    let signal: AbortSignal | undefined
    const host = new HostToolCoordinator({ office: { execute: async request => {
      signal = request.signal
      return { kind: 'read', data: { preview: { pageCount: 2 } }, proofImages: [{ page: 2, bytes: new Uint8Array([75, 40]) }] }
    } } }, {} as DocumentRegistry, {} as never)
    for (const runId of ['owner','other']) await host.beginRun({ runId, actor: 'agent', documents: [] })
    const result = await host.executeOffice('owner', 'proof', 'office.inspect', { path: 'doc.docx', preview: { pages:[2] } })
    expect(JSON.stringify(result)).not.toContain('proofImages')
    const images = await host.prepareResultImages('owner', result)
    expect(images[0]).toMatchObject({ label: '打印页 2', mimeType: 'image/png', bytes: new Uint8Array([75, 40]) })
    await expect(host.prepareResultImages('other', result)).rejects.toThrow('不属于')
    await host.stop('owner')
    expect(signal?.aborted).toBe(true)
    await expect(host.prepareResultImages('owner', result)).rejects.toThrow()
    await host.stop('other')
  })
})

