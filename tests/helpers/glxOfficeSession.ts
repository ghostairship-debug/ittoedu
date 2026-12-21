import { mkdtemp, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { precomputeWorkbook, workbookScript } from '../../src/core/delivery/workbook'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxOffice, type GlxOfficeData } from '../../src/main/workbench/glx/GlxOffice'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { projectXlsxCalculation } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../src/main/workbench/office/xlsxHeadlessCalculation'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { closeTestDocuments } from './closeTestDocuments'

export const workbook = { project: (bytes: Uint8Array) => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless }

export async function openReadings(project: ProjectData) {
  const js = workbookScript(await precomputeWorkbook(project, workbook))
  const window: { workbook?: { sheet(name: string, occurrence?: number): {
    cell(key: string): unknown; trial(values: Record<string, number>): Record<string, unknown>; original?: number
  } } } = {}
  // Only run the production data reader, with no document or user code.
  Function('window', js)(window)
  if (!window.workbook) throw new Error('未公开任何数据')
  return { js, ...window.workbook }
}

export async function roster() {
  return (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: '备注', rows: [['说明']] }, { name: '原表', rows: [['班级', '人数'], ['甲', 42], ['乙', 43]] },
  ] })).bytes
}

export function projectModel(files: Record<string, Uint8Array | string>, bindings: ProjectData['bindings'] = { links: [] }) {
  return createGlxModel({ title: '原件联动', files: { ...Object.fromEntries(Object.entries(files)
    .map(([k, value]) => [k, typeof value === 'string' ? Buffer.from(value) : value])),
    '.guoling/bindings.json': Buffer.from(JSON.stringify(bindings)) } })
}

export async function glxOfficeSession(files: Record<string, Uint8Array | string>, bindings?: ProjectData['bindings']) {
  const root = await mkdtemp(join(tmpdir(), 'glx-office-session-'))
  const host = new DocumentHostService(join(root, 'journal'))
  const runs: string[] = []
  onTestFinished(async () => {
    for (const id of runs) await host.tools.stop(id)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const initial = await host.createGlx(projectModel(files, bindings))
  const { documentId, epoch } = initial
  const owner = host.registry.get(documentId)
  const session = createGlxProjectSession(owner, { actor: 'human' })
  const snapshot = () => session.snapshot()
  const bytes = (path: string) => {
    const data = snapshot().files[path]
    if (!(data instanceof Uint8Array)) throw new Error('缺少二进制原件 ' + path)
    return data
  }
  const read = async (path: string, params: object = {}) =>
    (await executeGlxOffice(session, 'office.inspect', { path, ...params })).data
  const write = async (path: string, payload: object, expectedRevision = session.revision) =>
    (await executeGlxOffice(session, 'office.edit', { path, content: { format: path.split('.').at(-1), ...payload } },
      { expectedRevision })).data
  const edit = (path: string, edits: object[]) => write(path, { edits })
  const links = async (path: string) => (await read(path, { links: true })).links!
  const field = (path: string, field: object) => write(path, { field })
  async function bind(path: string, text: string, source: object) {
    const paragraph = (await links(path)).paragraphs.find(p => p.text.includes(text))
    if (!paragraph) throw new Error('未找到原文 ' + text)
    const data = await field(path, { action: 'bind', paragraphId: paragraph.id, start: paragraph.text.indexOf(text), text, source })
    return data.links!.fields.find(f => f.paragraphId === paragraph.id)!
  }
  async function history(type: 'undo' | 'redo') {
    const result = await owner.execute({ documentId, epoch, baseRevision: session.revision, operationId: randomUUID(), actor: 'human', mutation: { type } })
    if (result.status !== 'applied') throw Error(JSON.stringify(result))
    return snapshot()
  }
  async function save(file = '工程.glx') {
    const target = join(root, file)
    await host.saveGlx(documentId, target)
    return modelToProjectData(await readGlxModel(target, host.glx(documentId).key))
  }
  async function gateway() {
    const runId = randomUUID()
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    runs.push(runId)
    const tool = (name: string, input: unknown) => host.tools.execute(runId, randomUUID(), { name, input })
    const call = async (path: string, content?: object, options: object = {}) => {
      const result = await tool(content ? 'office.edit' : 'office.inspect', { path: 'project:' + path, ...options,
        ...(content && { content: { format: path.split('.').at(-1), ...content } }) })
      if (result.kind !== 'read') throw Error(JSON.stringify(result))
      return result.data as GlxOfficeData
    }
    return { runId, tool, call }
  }
  return { root, host, initial, documentId, epoch, owner, session, snapshot, bytes, read, write, edit, links, field, bind, history, save, gateway }
}

export function table(bytes: Uint8Array, format: 'docx' | 'pptx') {
  const data = inspectOfficeContent(bytes, format)
  if (data.format === 'docx') return data.tables
  if (data.format === 'pptx') return data.slides.flatMap(s => s.shapes.flatMap(shape => shape.cells ? [shape.cells] : []))
  throw Error('需要 Word 或 PPT 表格')
}
