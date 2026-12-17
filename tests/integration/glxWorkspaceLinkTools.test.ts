// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

const workbook = async (value: number) => (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
  sheets: [{ name: '报名', rows: [[value]] }] })).bytes
const edit = (value: number) => ({ edits: [{ sheet: '报名', cell: 'A1', value }] })
const link = (path: string, mode = 'manual') => ({ action: 'link', path, mode })

async function start(home: string) {
  const root = join(home, '课例'), assemblyRoot = join(root, '任务装配'), previous = join(root, '任务前稿')
  await Promise.all([mkdir(assemblyRoot, { recursive: true }), mkdir(previous, { recursive: true })])
  const host = new DocumentHostService(join(home, 'cache')), driver = new CourseV10Driver()
  const project = createBlankCourseProjectV10(), original = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const { edits } = await planWorkbookInsertion(original, project.rootIds[0], { name: '统计.xlsx', bytes: await workbook(18) }, projectEmbeddedWorkbook)
  const model = driver.apply(original, captureComponentOperation(project, edits))
  const filename = join(root, '报名.glx')
  await writeFile(filename, driver.serialize(model))
  const { documentId } = await host.open(filename)
  host.setOfficeRenderer(async ({ inspection }) => inspection.format === 'docx' ? inspection.paragraphs[0].text : '预览')
  host.setDesignRenderer(async () => '画板')
  const runId = 'saved-source'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root, assemblyRoot, assemblyReadRoots: [previous] } })
  let step = 0
  const run = (name: string, input: Record<string, unknown>) => host.tools.execute(runId, 'call-' + ++step, { name, input })
  async function call(name: string, input: Record<string, unknown>) {
    const result = await run(name, input)
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    const data = result.data as { files: { path: string; type: string }[]; content: string; office: string; design: string;
      workspaceLink?: { path: string; mode: string; locallyEdited: boolean }; linkNote?: string; commit: string }
    if (name === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  const { files } = await call('project.list', {})
  const page = files.find(f => f.type === 'structure' && f.path.startsWith('pages/'))!.path
  const book = files.find(f => f.path.endsWith('.xlsx'))!.path
  const read = (path: string) => call('project.read', { path })
  const change = (path: string, workspaceLink: object) => call('project.apply', { path, workspaceLink })
  return { root, host, filename, documentId, book, run, call, read, change, page, stop: () => host.tools.stop(runId) }
}

it('adopts the saved XLSX independently of its draft and retains local changes when refresh conflicts', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'glx-saved-source-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const { root, host, filename, documentId, book, run, call, read, change, stop } = await start(home)
  onTestFinished(stop)
  const source = '实报.xlsx', path = join(root, source)
  await writeFile(path, await workbook(23))
  const office = new OfficeFileService(host)
  const draft = await office.edit(await office.bindWorking(path, true), { format: 'xlsx', operation: 'edit', ...edit(99) }, { actor: 'human' })
  const attempt = (workspaceLink: object) => run('project.apply', { path: book, workspaceLink })
  expect(await attempt(link(source))).toMatchObject({ kind: 'error', code: 'source-file-not-read' })
  const current = async () => {
    const result = await read(book)
    expect(result.linkNote).toContain('workspaceLink')
    return [JSON.parse(result.content).sheets[0].cells[0].value, result.workspaceLink]
  }
  expect(await current()).toEqual([18, undefined])
  await change(book, link(source, 'live'))
  expect(await current()).toEqual([23, { path: source, mode: 'live', locallyEdited: false }])
  const opened = await inspectOfficeContent(await office.readWorking(draft.binding), 'xlsx')
  expect(opened.format === 'xlsx' && opened.sheets[0].cells[0].value).toBe(99)
  await rm(path)
  await change(book, { action: 'pause' })
  expect(await current()).toEqual([23, { path: source, mode: 'manual', locallyEdited: false }])
  expect(await attempt({ action: 'refresh' })).toMatchObject({ kind: 'error', code: 'workspace-link-unavailable' })
  await writeFile(path, await workbook(26))
  await change(book, { action: 'refresh' })
  expect(await current()).toEqual([26, { path: source, mode: 'manual', locallyEdited: false }])
  await call('project.apply', { path: book, content: JSON.stringify(edit(31)) })
  expect(await current()).toEqual([31, { path: source, mode: 'manual', locallyEdited: true }])
  expect(await attempt({ action: 'refresh' })).toMatchObject({ kind: 'error', code: 'workspace-link-conflict' })
  expect(await attempt({ action: 'refresh', overwrite: true })).toMatchObject({ kind: 'error' })
  await change(book, { action: 'unlink' })
  expect(await current()).toEqual([31, undefined])
  const latest = await host.internalAPI.read(documentId)
  expect(latest.dirty).toBe(true)
  expect(await host.internalAPI.dispatch({ documentId, epoch: latest.epoch, baseRevision: latest.revision,
    operationId: 'undo-unlink', actor: 'human', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(await current()).toEqual([31, { path: source, mode: 'manual', locallyEdited: true }])
  const diskBook = await inspectOfficeContent(await readFile(path), 'xlsx')
  expect(diskBook.format === 'xlsx' && diskBook.sheets[0].cells[0].value).toBe(26)
  const disk = new CourseV10Driver().load(await readFile(filename))
  if (disk.kind !== 'course-v10') throw Error('Expected GLX')
  expect(Object.values(disk.project.assets)[0].workspaceLink).toBeUndefined()
}, 40_000)

it('does not use temporary assemblies, absolute names or outside files even if ordinary imports can read them', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'glx-saved-bounds-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const { root, host, documentId, book, run, read, stop } = await start(home)
  onTestFinished(stop)
  const bytes = await workbook(67)
  const names = ['任务装配/临时.xlsx', '任务前稿/旧稿.xlsx', '../外部.xlsx']
  await Promise.all(names.map(path => writeFile(join(root, path), bytes)))
  const before = await host.internalAPI.read(documentId)
  await read(book)
  for (const path of [...names, join(root, '任务装配', '临时.xlsx'), '错位.docx'])
    expect(await run('project.apply', { path: book, workspaceLink: link(path) })).toMatchObject({ kind: 'error' })
  expect((await host.internalAPI.read(documentId)).revision).toBe(before.revision)
  await host.tools.beginRun({ runId: 'page', actor: 'agent',
    documents: [{ documentId, writable: [{ kind: 'course-surface', surfaceId: before.model.kind === 'course-v10' ? before.model.project.rootIds[0] : '' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop('page'))
  await writeFile(join(root, '统计.xlsx'), bytes)
  await host.tools.execute('page', 'read', { name: 'project.read', input: { path: book } })
  expect(await host.tools.execute('page', 'link', { name: 'project.apply', input: { path: book, workspaceLink: link('统计.xlsx') } }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
}, 40_000)

it('uses the existing Word, PowerPoint and design original editors for explicit links', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'glx-saved-views-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const { root, call, read, change, page, stop } = await start(home)
  onTestFinished(stop)
  const [doc, ppt] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '说明' }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '封面' }] }),
  ])
  const board = { ...newDesign(), layers: [newLayer('text', { text: '海报' })] }
  const design = JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] })
  for (const [from, bytes] of [['说明.docx', doc.bytes], ['演示.pptx', ppt.bytes], ['海报.design.json', design]] as const) {
    await writeFile(join(root, from), bytes)
    const inserted = await call('project.apply', { path: page, from, intent: 'insert' })
    const path = inserted.office ?? inserted.design
    expect((await read(path)).workspaceLink).toBeUndefined()
    await change(path, link(from))
    expect((await read(path)).workspaceLink).toEqual({ path: from, mode: 'manual', locallyEdited: false })
  }
}, 40_000)
