// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planDesignInsertion } from '../../src/core/course/embeddedDesign'
import { planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { portableOfficeCopy } from '../../src/main/workbench/portableOfficeCopy'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { resourceContentSha256 } from '../../src/shared/resourceContent'

const render: OfficeRenderer = async ({ inspection }) => {
  if (inspection.format !== 'docx') throw Error('Expected a Word document')
  return '<p>' + inspection.paragraphs[0].text + '</p>'
}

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
  const project = createBlankCourseProjectV10(), driver = new CourseV10Driver()
  const original = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const snapshot = await projectEmbeddedOffice({ id: 'letter', format: 'docx', bytes: bound.bytes })
  const { edits } = await planOfficeInsertion(original, project.rootIds[0], { name: '通知.docx' }, snapshot, render)
  const placed = driver.apply(original, captureComponentOperation(project, edits))
  if (placed.kind !== 'course-v10') throw Error('Expected GLX')
  const source = async () => ({ path, name: '报名.xlsx', bytes: sheet.bytes, version: resourceContentSha256(sheet.bytes) })
  const { summary } = await portableOfficeCopy(placed, source)
  const copy = await portableOfficeCopy(placed, source, [summary.groups[0].id])
  expect(copy.converted).toBe(1)
  const filename = join(root, '副本.glx')
  await writeFile(filename, driver.serialize(copy.model))
  const host = new DocumentHostService(join(root, 'recovery'))
  host.setOfficeRenderer(render)
  const initial = await host.open(filename), run = 'workbook-source'
  await host.tools.beginRun({ runId: run, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(run))
  let step = 0
  const execute = (name: string, input: Record<string, unknown>) => host.tools.execute(run, 'call-' + ++step, { name, input })
  async function call(name: string, input: Record<string, unknown>) {
    const result = await execute(name, input)
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    const data = result.data as { files: { path: string; type: string; name?: string }[]; content: string; note?: string; commit?: string; workbook?: string }
    if (name === 'project.apply') expect(data.commit, JSON.stringify(data)).toBe('committed')
    return data
  }
  const { files } = await call('project.list', {})
  const page = files.find(f => f.type === 'structure' && f.path.startsWith('pages/'))!.path
  const word = files.find(f => f.path.endsWith('.docx'))!.path
  const book = files.find(f => f.path.endsWith('.xlsx'))!
  const read = (path: string) => call('project.read', { path })
  const hidden = await read(book.path)
  const input = { path: book.path, content: JSON.stringify({ edits: [{ sheet: '登记', cell: 'A1', value: 26 }] }) }
  expect(await execute('project.apply', { path: book.path, content: '{"text":"原样写入"}' })).toMatchObject({ kind: 'error' })
  expect(await execute('project.apply', { path: book.path, from: '副本.glx' })).toMatchObject({ kind: 'error', code: 'workbook-edit-required' })
  expect((await host.internalAPI.read(initial.documentId)).revision).toBe(initial.revision)
  expect(book.name).toBe('报名.xlsx')
  expect(JSON.parse(hidden.content)).toMatchObject({
    office: [{ document: word, sheet: '登记', cell: 'A1' }], sheets: [{ cells: [{ cell: 'A1', value: 23 }] }],
  })
  expect(hidden.note).toContain('edits')
  // This same JSON used to replace the XLSX bytes when no view existed.
  await call('project.apply', input)
  expect(JSON.parse((await read(word)).content).paragraphs[0].text).toBe('报名 26 人')
  expect(JSON.parse((await read(book.path)).content).sheets[0].cells[0].value).toBe(26)
  await writeFile(join(root, '新报名.xlsx'), sheet.bytes)
  await call('project.apply', { path: book.path, workspaceLink: { action: 'link', path: '新报名.xlsx', mode: 'manual' } })
  expect(JSON.parse((await read(word)).content).paragraphs[0].text).toBe('报名 23 人')
  expect(await read(book.path)).toMatchObject({ workspaceLink: { path: '新报名.xlsx', mode: 'manual', locallyEdited: false } })
  await call('project.apply', { path: book.path, workspaceLink: { action: 'unlink' } })
  const unplaced = await host.internalAPI.read(initial.documentId)
  if (unplaced.model.kind !== 'course-v10') throw Error('Expected GLX')
  expect(Object.values(unplaced.model.project.instances).some(item => item.authoring?.workbook)).toBe(false)
  const added = await call('project.apply', { path: page, intent: 'insert', from: book.path,
    content: JSON.stringify({ sheet: '登记', range: 'A1' }) })
  expect(added.workbook).toBe(book.path)
  await read(book.path)
  await call('project.apply', input)
  expect(JSON.parse((await read(word)).content).paragraphs[0].text).toBe('报名 26 人')
  const latest = await host.internalAPI.read(initial.documentId)
  if (latest.model.kind !== 'course-v10') throw Error('Expected GLX')
  expect(Object.values(latest.model.project.assets).filter(asset => asset.workbookVersion)).toHaveLength(1)
}, 40_000)

it('describes a linked original without opening its workspace file and distinguishes local edits', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-linked-design-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = createBlankCourseProjectV10(), host = new DocumentHostService(join(root, 'recovery'))
  const model = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const board = { ...newDesign(), layers: [newLayer('text', { text: '集合' })] }
  const bytes = new TextEncoder().encode(JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] }))
  const version = resourceContentSha256(bytes), origin = { path: '外部/海报.design.json', mode: 'manual' as const }
  const { edits } = planDesignInsertion(model, project.rootIds[0], { workspaceLink: { ...origin, version } },
    { bytes, version, width: board.width, height: board.height, html: '<p>集合</p>' })
  const placed = new CourseV10Driver().apply(model, captureComponentOperation(project, edits))
  if (placed.kind !== 'course-v10') throw Error('Expected GLX')
  const { path } = Object.values(placed.project.assets).find(a => a.designVersion)!
  host.setDesignRenderer(async () => '<p>出发</p>')
  const initial = await host.internalAPI.create(placed, '海报.glx'), runId = 'linked-design'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: initial.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(runId))
  const read = (id: string) => host.tools.execute(runId, id, { name: 'project.read', input: { path } })
  expect(await read('before')).toMatchObject({ kind: 'read', data: { workspaceLink: { ...origin, locallyEdited: false } } })
  expect(await host.tools.execute(runId, 'block', { name: 'project.apply', input: { path, from: origin.path } }))
    .toMatchObject({ kind: 'error', code: 'office-edit-required' })
  expect(await host.tools.execute(runId, 'change', { name: 'project.apply', input: { path,
    content: JSON.stringify({ edits: [{ id: board.layers[0].id, text: '出发' }] }) } }))
    .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  expect(await read('after')).toMatchObject({ kind: 'read', data: { workspaceLink: { ...origin, locallyEdited: true } } })
})
