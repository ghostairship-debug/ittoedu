// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planEmbeddedWorkbookEdit, planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { documentHost } from '../../src/main/workbench/documentHost'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { previewOfficeCopy, saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { authorizeWorkspaceFilesRoot } from '../../src/main/workbench/workspaceFilesDesktopService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedWorkbook as workbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { projectEmbeddedOffice as office } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { workbookAnchorWriter } from '../../src/main/workbench/office/workbookAnchor'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile, isPackaged: false, getAppPath: () => selected.profile },
  shell: {}, dialog: { showSaveDialog: async () => ({ canceled: false, filePath: selected.path }) } }))

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const blank = (): Course => ({ kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } })
const apply = (model: Course, edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
const render: OfficeRenderer = async ({ inspection }) => inspection.format === 'docx'
  ? inspection.paragraphs.map(p => p.text).join(' ') : inspection.format === 'pptx' ? inspection.slides[0].shapes.map(s => s.text).join(' ') : ''

it('carries only the selected workbook from another GLX, shared by Word and PPT at the corrected position', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-project-book-'))
  selected.profile = path.join(root, 'profile')
  try {
    const directory = path.join(root, '课堂')
    await fs.mkdir(directory)
    const file = (name: string) => path.join(directory, name)
    await authorizeWorkspaceFilesRoot(directory)
    let a = blank(), b = blank()
    const name = '统计.xlsx', sheet = '报名', cell = 'A1'
    async function addBook(label: string) {
      const { bytes } = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [[18, label]] }] })
      const view = await planWorkbookInsertion(a, a.project.rootIds[0], { name, bytes }, workbook)
      a = apply(a, view.edits)
      return { projectId: a.project.id, assetId: a.project.instances[view.instanceId].authoring!.workbook!.assetId, name }
    }
    const first = await addBook('甲'), second = await addBook('乙')
    // A recycled address displays the same number as the original. Matching
    // text alone cannot establish which workbook or which cell it came from.
    const shifted = await planEmbeddedWorkbookEdit(a, { assetId: first.assetId }, { format: 'xlsx', edits: [
      { type: 'insertRows', sheet, index: 1, count: 1 }, { sheet, cell, value: 18 },
    ] }, workbook)
    a = apply(a, shifted.edits)
    await fs.writeFile(file('A.glx'), driver.serialize(a))
    async function place(format: 'docx' | 'pptx') {
      const text = '甲 18，乙 18，待核 18'
      let { bytes } = await applyOfficeContent(undefined, format === 'docx'
        ? { operation: 'create', format, blocks: [{ type: 'paragraph', text }] }
        : { operation: 'create', format, slides: [{ title: '甲 18' }] })
      const [p] = inspectOfficeFields(bytes).paragraphs
      const sources = format === 'docx' ? [first, second, first] : [first]
      for (const [i, embedded] of sources.entries()) {
        const anchor = i === 2 ? { sheet, cell, from: 1, prefix: 'different-branch' } : { sheet, cell, from: 0 }
        bytes = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: [2, 7, 13][i], text: '18', value: '18',
          source: { path: 'A.glx', embedded, anchor, sheet, cell, mode: 'live' } }).bytes
      }
      const snapshot = await office({ id: format, format, bytes })
      const placed = await planOfficeInsertion(b, b.project.rootIds[0], { name: '通知.' + format }, snapshot, render)
      b = apply(b, placed.edits)
      return b.project.instances[placed.instanceId].authoring!.officeView!.assetId
    }
    const word = await place('docx'), slides = await place('pptx')
    await fs.writeFile(file('B.glx'), driver.serialize(b))
    const docs = documentHost().internalAPI
    const { documentId, epoch } = await docs.open(file('B.glx'))
    const { groups, skipped, revision } = await previewOfficeCopy(docs, documentId, epoch, directory)
    expect(groups.map(item => item.embedded)).toEqual([first, second])
    expect(groups[0].consumers.map(item => item.count)).toEqual([1, 1])
    expect(groups[0].consumers[0].locations[0]).toContain('报名!A2')
    expect(skipped).toMatchObject([{ count: 1, reason: expect.stringContaining('无法确认') }])
    selected.path = file('联动副本.glx')
    const receipt = await saveIndependentCourseCopy({} as BrowserWindow, docs, documentId, epoch,
      { directory, revision, selected: [groups[0].id] })
    expect(receipt).toMatchObject({ converted: 2, remaining: 2 })
    await fs.rename(file('A.glx'), file('已移走.glx'))
    const copied = driver.load(await fs.readFile(selected.path)) as Course
    const assets = Object.values(copied.project.assets)
    expect(assets).toHaveLength(3)
    const [book] = assets.filter(asset => asset.workbookVersion)
    expect(book.workspaceLink).toBeUndefined()
    expect(book.workbookVersion).toBe(a.project.assets[first.assetId].workbookVersion)
    for (const id of [word, slides]) expect(Object.values(copied.project.assets[id].officeCells!))
      .toEqual([{ assetId: book.id, sheet, cell: 'A2' }])
    expect(inspectOfficeFields(copied.resources.assets[word]).fields).toMatchObject([{ source: { embedded: second } }, { source: { embedded: first } }])
    const update = await planEmbeddedWorkbookEdit(copied, { assetId: book.id }, { format: 'xlsx', edits: [{ sheet, cell: 'A2', value: 24 }] },
      workbook, book.workbookVersion, { embeddedOffice: office, renderOffice: render })
    const changed = apply(copied, update.edits)
    expect(inspectOfficeFields(changed.resources.assets[word]).paragraphs[0].text).toBe('甲 24，乙 18，待核 18')
    expect(inspectOfficeFields(changed.resources.assets[slides]).paragraphs[0].text).toBe('甲 24')
    expect(inspectOfficeFields(((await docs.read(documentId)).model as Course).resources.assets[word]).fields).toHaveLength(3)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
}, 30_000)

it('keeps the right class when the linked GLX already contains two equal readings after a source insertion', async ({ onTestFinished }) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'portable-adopted-book-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  selected.profile = path.join(root, 'profile')
  selected.path = path.join(root, '联动副本.glx')
  const sheet = '名单', name = '名单.xlsx', cell = 'B3'
  let a = blank(), b = blank()
  const [xlsx, docx] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [['班级', '人数'], ['乙', 23]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班23人' }] }),
  ])
  const table = await planWorkbookInsertion(a, a.project.rootIds[0], { name, bytes: xlsx.bytes }, workbook)
  a = apply(a, table.edits)
  a = apply(a, (await planEmbeddedWorkbookEdit(a, table.instanceId, { format: 'xlsx', edits: [
    { type: 'insertRows', sheet, index: 2, count: 1 }, { sheet, cell: 'A2', value: '甲' }, { sheet, cell: 'B2', value: 23 },
  ] }, workbook)).edits)
  const archive = driver.serialize(a), [embedded] = workspaceEmbeddedWorkbooks(archive)
  const book = readGlxWorkbook(archive, embedded)
  const origin = { path: 'A.glx', embedded, mode: 'live' } as const
  const view = await planWorkbookInsertion(b, b.project.rootIds[0], { ...book, workspaceLink: { ...origin, version: book.version } }, workbook)
  b = apply(b, view.edits)
  const anchor = workbookAnchorWriter(book.workbookMoves)({ sheet, cell })
  const { bytes } = applyOfficeFields(docx.bytes, { type: 'bind', paragraphId: 'p0', start: 2, text: '23', value: '23',
    source: { ...origin, sheet, cell, anchor } })
  const snapshot = await office({ id: 'notice', format: 'docx', bytes })
  const placed = await planOfficeInsertion(b, b.project.rootIds[0], { name: '通知.docx' }, snapshot, render)
  b = apply(b, placed.edits)
  const word = b.project.instances[placed.instanceId].authoring!.officeView!.assetId
  const docs = new DocumentHostService(selected.profile).internalAPI
  const { documentId, epoch } = await docs.create(b, 'B.glx')
  // No workspace is available. The workbook and the correct anchor basis must travel with B.
  const { groups, revision } = await previewOfficeCopy(docs, documentId, epoch)
  expect(groups).toMatchObject([{ kind: 'embedded', consumers: [{ locations: [expect.stringContaining('名单!B3')] }] }])
  await saveIndependentCourseCopy({} as BrowserWindow, docs, documentId, epoch, { revision, selected: [groups[0].id] })
  let copy = driver.load(await fs.readFile(selected.path)) as Course
  expect(Object.values(copy.project.assets[word].officeCells!)).toMatchObject([{ sheet, cell: 'B3' }])
  for (const [address, value, expected] of [['B2', 21, '乙班23人'], ['B3', 25, '乙班25人']] as const) {
    const edit = await planEmbeddedWorkbookEdit(copy, view.instanceId, { format: 'xlsx', edits: [{ sheet, cell: address, value }] },
      workbook, undefined, { embeddedOffice: office, renderOffice: render })
    copy = apply(copy, edit.edits)
    expect(inspectOfficeFields(copy.resources.assets[word]).paragraphs[0].text).toBe(expected)
  }
}, 20_000)
