// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookInsertion, planWorkbookLink } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver(), sheet = '名单'
const blank = (): Course => ({ kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } })
const apply = (model: Course, edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
async function insert(model: Course, bytes: Uint8Array) {
  const plan = await planWorkbookInsertion(model, model.project.rootIds[0], { bytes, name: '名单.xlsx', range: 'B2' }, run)
  return { model: apply(model, plan.edits), id: plan.instanceId }
}

it('keeps B and Word aligned through first link, same-name source switches and a subsequent insertion and undo in A', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'glx-relay-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, '工作空间'), word = join(root, '通知.docx'), relay = join(root, 'B.glx')
  await mkdir(root)
  const host = new DocumentHostService(join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  const update = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) =>
    operateWorkspaceOfficeLinks(host.files, { type: 'workspace-office-links', workspaceId, binding, request }, office, join(home, 'versions'))

  const base = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: sheet, rows: [['班级', '人数'], ['乙', 23]] }] })
  const first = await insert(blank(), base.bytes)
  const row = { type: 'insertRows', sheet, index: 2, count: 1 } as const
  const a = apply(first.model, (await planEmbeddedWorkbookEdit(first.model, first.id, { format: 'xlsx',
    edits: [row, { sheet, cell: 'A2', value: '甲' }, { sheet, cell: 'B2', value: 18 }] }, run)).edits)
  // The exported XLSX already contains A's inserted row. B has never inserted it.
  const exported = embeddedSource(a, first.id).bytes
  const other = await insert(a, (await applyOfficeContent(exported, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet, cell: 'B2', value: 19 }] })).bytes)
  const initial = await host.internalAPI.create(other.model, 'A.glx')
  const context = { documentId: initial.documentId, epoch: initial.epoch, actor: 'human' as const }
  const b = await insert(blank(), exported)
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '甲班18人' }] })
  const saved = driver.serialize(b.model)
  await Promise.all([writeFile(word, doc.bytes), writeFile(relay, saved)])
  const [embedded] = workspaceEmbeddedWorkbooks(saved)
  let draft = await update(await office.bindWorking(word, true), { action: 'bind', paragraphId: 'p0', start: 2, text: '18',
    source: { path: 'B.glx', embedded, mode: 'live', sheet, cell: 'B2' } })

  async function follow(id: string, cell: string, count: number, refresh = false) {
    const snapshot = await host.internalAPI.read(initial.documentId)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
    const source = driver.serialize(snapshot.model)
    const assetId = embeddedSource(snapshot.model, id).id
    const origin = workspaceEmbeddedWorkbooks(source).find(item => item.assetId === assetId)!
    const book = readGlxWorkbook(source, origin)
    const edits = await planWorkbookLink(b.model, b.id, refresh ? { action: 'refresh', ...book }
      : { action: 'link', path: 'A.glx', mode: 'live', embedded: origin, ...book }, run)
    const archive = driver.serialize(apply(b.model, edits))
    await writeFile(relay, archive)
    b.model = driver.load(archive) as Course
    expect(b.model.project.instances[b.id]).toMatchObject({ authoring: { workbook: { range: cell } },
      data: { html: expect.stringContaining('data-cell="' + cell + '">' + count + '<') } })
    draft = await update(draft.binding, { action: 'refresh', changedPaths: ['B.glx'], liveOnly: true, observed: draft.observed })
    expect(draft.notices).toEqual([])
    expect(draft.inspection.fields).toMatchObject([{ source: { cell, embedded }, value: String(count) }])
    expect(draft.inspection.paragraphs[0].text).toBe('甲班' + count + '人')
  }

  await follow(first.id, 'B2', 18)
  await follow(other.id, 'B2', 19)
  await follow(first.id, 'B2', 18)
  const added = await planEmbeddedWorkbookEdit(other.model, first.id, { format: 'xlsx',
    edits: [row, { sheet, cell: 'B2', value: 99 }, { sheet, cell: 'B3', value: 20 }] }, run)
  const command = captureComponentOperation(other.model.project, added.edits)
  expect(await host.internalAPI.dispatch({ ...context, operationId: 'add-row', baseRevision: initial.revision,
    mutation: { type: 'command', command } })).toMatchObject({ status: 'applied' })
  await follow(first.id, 'B3', 20, true)
  expect(await host.internalAPI.dispatch({ ...context, operationId: 'undo', baseRevision: (await host.internalAPI.read(initial.documentId)).revision,
    mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  await follow(first.id, 'B2', 18, true)
}, 20_000)
