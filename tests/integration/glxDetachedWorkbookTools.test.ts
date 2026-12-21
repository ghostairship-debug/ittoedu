// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { createGlxModel, createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { portableOfficeCopy } from '../../src/main/workbench/portableOfficeCopy'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it('edits a workbook carried only by a Word field without allowing raw file replacement', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-portable-workbook-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const [sheet, doc] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '登记', rows: [[23]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '报名 23 人' }] }),
  ])
  const path = '来源/报名.xlsx'
  const bound = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId: 'p0', start: 3, text: '23', value: '23',
    source: { path, sheet: '登记', cell: 'A1', mode: 'live' } })

  const placed = createGlxModel({ title: '通知', files: { '通知.docx': bound.bytes } })
  const source = async () => ({ path, name: '报名.xlsx', bytes: sheet.bytes, version: resourceContentSha256(sheet.bytes) })
  const { summary } = await portableOfficeCopy(placed, source)
  const copy = await portableOfficeCopy(placed, source, [summary.groups[0].id])
  expect(copy.converted).toBe(1)
  const filename = join(root, '副本.glx')
  await writeFile(filename, await createGlxBytes(copy.model))
  const host = new DocumentHostService(join(root, 'recovery'))
  onTestFinished(() => closeTestDocuments(host))
  const initial = await host.open(filename), run = 'workbook-source'
  await host.tools.beginRun({ runId: run, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(run))
  let step = 0
  const execute = (name: string, input: Record<string, unknown>) => host.tools.execute(run, 'call-' + ++step, { name, input })
  async function call(name: string, input: Record<string, unknown>) {
    const result = await execute(name, input)
    if (result.kind !== 'read') throw Error(JSON.stringify(result))

    return result.data as { files: { path: string; type: string }[]; note?: string; revision: number }
  }
  const { files } = await call('file.list', { source: 'project' })
  const word = files.find(f => f.path.endsWith('.docx'))!.path
  const book = files.find(f => f.path.endsWith('.xlsx'))!
  expect(book).toEqual({ path: '报名.xlsx', type: 'binary' })
  const hidden = await call('file.read', { source: 'project', path: book.path })
  expect(hidden.note).toContain('office.inspect')
  const input = { path: 'project:' + book.path, content: { format: 'xlsx', edits: [{ sheet: '登记', cell: 'A1', value: 26 }] } }
  expect(await execute('file.write', { source: 'project', path: book.path, mode: 'replace', content: '{"text":"原样写入"}' })).toMatchObject({ kind: 'error' })
  expect(await execute('file.patch', { source: 'project', path: book.path, oldText: '23', newText: '26' })).toMatchObject({ kind: 'error' })
  expect((await host.internalAPI.read(initial.documentId)).revision).toBe(initial.revision)
  const inspect = (path: string) => execute('office.inspect', { path: 'project:' + path })
  expect(await inspect(book.path)).toMatchObject({ kind: 'read', data: { inspection: { sheets: [{ cells: [{ cell: 'A1', value: 23 }] }] } } })
  expect(await execute('file.read', { source: 'project', section: 'bindings' })).toMatchObject({ kind: 'read',
    data: { content: { links: [{ from: { path: book.path, sheet: '登记', field: 'A1' }, to: { path: word } }] } } })
  await call('office.edit', input)
  expect(await inspect(word)).toMatchObject({ kind: 'read', data: { inspection: { paragraphs: [{ text: '报名 26 人' }] } } })
  expect(await inspect(book.path)).toMatchObject({ kind: 'read', data: { inspection: { sheets: [{ cells: [{ value: 26 }] }] } } })
  await call('office.edit', { ...input, content: { format: 'xlsx', edits: [{ sheet: '登记', cell: 'A1', value: 23 }] } })
  expect(await inspect(word)).toMatchObject({ kind: 'read', data: { inspection: { paragraphs: [{ text: '报名 23 人' }] } } })
  const unplaced = await host.internalAPI.read(initial.documentId)
  expect(modelToProjectData(unplaced.model).canvas.blocks).toEqual([])
  await call('project.edit', { operationId: 'place-workbook', expectedRevision: unplaced.revision,
    operations: [{ op: 'block.place', block: { id: 'book', pageId: 'start', path: book.path, frame: { x: 0, y: 0, w: 400, h: 200, z: 1 } } }] })
  await inspect(book.path)
  await call('office.edit', input)
  expect(await inspect(word)).toMatchObject({ kind: 'read', data: { inspection: { paragraphs: [{ text: '报名 26 人' }] } } })
  const latest = modelToProjectData((await host.internalAPI.read(initial.documentId)).model)
  expect(Object.keys(latest.files).filter(f => f.endsWith('.xlsx'))).toEqual([book.path])
  expect(latest.canvas.blocks[0].path).toBe(book.path)
}, 40_000)

it('describes an embedded design without opening its workspace file and distinguishes local edits', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-design-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const host = new DocumentHostService(join(root, 'recovery'))
  onTestFinished(() => closeTestDocuments(host))
  const board = { ...newDesign(), layers: [newLayer('text', { text: '集合' })] }
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }))
  const path = '外部/海报.design.json'
  const initial = await host.createGlx(createGlxModel({ title: '海报', files: { [path]: bytes } })), runId = 'design'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(runId))

  const read = (id: string) => host.tools.execute(runId, id, { name: 'file.read', input: { source: 'project', path } })
  const before = await read('before')
  if (before.kind !== 'read') throw Error(JSON.stringify(before))
  const version = (before.data as { version: string }).version
  expect(before.data).toMatchObject({ content: expect.stringContaining('集合') })
  expect(await host.tools.execute(runId, 'block', { name: 'file.write', input: { source: 'project', path, mode: 'replace', content: '{}' } }))
    .toMatchObject({ kind: 'error' })
  expect(await host.tools.execute(runId, 'change', { name: 'file.patch', input: { source: 'project', path, oldText: '集合', newText: '出发' } }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(await read('after')).toMatchObject({ kind: 'read', data: { content: expect.stringContaining('出发'), version: expect.not.stringMatching(version) } })
})
