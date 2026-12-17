// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planOfficeField } from '../../src/core/course/embeddedOfficeFields'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook as workbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { EmbeddedOfficeSnapshot } from '../../src/shared/workbench/embeddedOffice'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { OfficeTableTarget } from '../../src/shared/workbench/officeFields'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
function table({ inspection }: OfficeDocumentSnapshot) {
  if (inspection.format === 'docx') return inspection.tables[0]
  if (inspection.format === 'pptx') return inspection.slides[0].shapes.find(shape => shape.kind === 'table')!.cells
  throw new Error('Expected a Word or PPT table')
}
const renderOffice: OfficeRenderer = async snapshot => JSON.stringify(table(snapshot))
const host = { embeddedOffice, renderOffice }

it('links one Excel rectangle to Word and PPT in a GLX without shifting blanks or overwriting a local table edit', async () => {
  const sheet = '报名', range = 'B2:D3'
  const rows = [['第一组', '', '未定', ''], ['第二组', '', '', '']]
  const [xlsx, docx, pptx] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [
      ['组别', '班级', '限额', '已报名'], ['一', '甲班', null, 18], ['二', '乙班', 40, 23],
    ] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'table', rows }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '报名核对', table: { rows } }] }),
  ])
  const [word, ppt] = await Promise.all([
    embeddedOffice({ id: 'word', format: 'docx', bytes: docx.bytes }),
    embeddedOffice({ id: 'ppt', format: 'pptx', bytes: pptx.bytes }),
  ])
  let model: Course = { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const page = model.project.rootIds[0]
  function apply(edits: ComponentEdit[]) {
    model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  }
  const source = await planWorkbookInsertion(model, page, { bytes: xlsx.bytes, sheet, range }, workbook)
  apply(source.edits)
  const assetId = embeddedSource(model, source.instanceId).id
  const sourceVersion = model.project.assets[assetId].workbookVersion!
  async function bind(snapshot: EmbeddedOfficeSnapshot, target: OfficeTableTarget) {
    const placement = await planOfficeInsertion(model, page, {}, snapshot, renderOffice)
    apply(placement.edits)
    apply(await planOfficeField(model, placement.instanceId, { type: 'bindRange', assetId, sheet, range, target },
      snapshot.binding.fileVersion, sourceVersion, workbook, host))
    return placement.instanceId
  }
  const notice = await bind(word, { format: 'docx', table: 0, row: 0, column: 1 })
  if (ppt.inspection.format !== 'pptx') throw new Error('Expected PPT')
  const slide = ppt.inspection.slides[0], shapeId = slide.shapes.find(shape => shape.kind === 'table')!.shapeId
  const deck = await bind(ppt, { format: 'pptx', part: slide.part, shapeId, row: 0, column: 1 })

  async function check(id: string, first: string, second: string) {
    const { version, ...document } = embeddedOfficeSource(model, id)
    const snapshot = await embeddedOffice({ ...document, expectedVersion: version })
    const expected = [['第一组', '甲班', '未定', first], ['第二组', '乙班', '40', second]]
    expect(table(snapshot)).toEqual(expected)
    expect(model.project.instances[id].data).toMatchObject({ html: JSON.stringify(expected) })
    return snapshot
  }
  model = driver.load(driver.serialize(model)) as Course
  for (const id of [notice, deck]) {
    const snapshot = await check(id, '18', '23')
    const refs = model.project.assets[embeddedOfficeSource(model, id).id].officeCells!
    const markers = snapshot.fieldInfo!.fields
    expect(markers).toHaveLength(5)
    expect(markers.map(field => field.id).sort()).toEqual(Object.keys(refs).sort())
    expect(Object.values(refs)).toEqual(expect.arrayContaining(['B2', 'D2', 'B3', 'C3', 'D3'].map(cell => ({ assetId, sheet, cell }))))
  }

  const { version, ...original } = embeddedOfficeSource(model, deck)
  const current = await embeddedOffice({ ...original, expectedVersion: version })
  if (current.inspection.format !== 'pptx') throw new Error('Expected PPT')
  const content = { format: 'pptx' as const, edits: [{ type: 'tableCell' as const, slide: 0, part: slide.part,
    partVersion: current.inspection.slides[0].partVersion, shapeId, row: 0, column: 3, text: '人工确认' }] }
  const manual = await embeddedOffice({ ...original, expectedVersion: version, content })
  apply(await planEmbeddedOfficeEdit(model, deck, manual, renderOffice, version, content))
  // A value in the formerly blank cell must not create a new binding.
  const changed = await planEmbeddedWorkbookEdit(model, source.instanceId, { format: 'xlsx', edits: [
    { sheet, cell: 'C2', value: 32 }, { sheet, cell: 'D2', value: 21 }, { sheet, cell: 'D3', value: 25 },
  ] }, workbook, sourceVersion, host)
  apply(changed.edits)
  model = driver.load(driver.serialize(model)) as Course
  await check(notice, '21', '25')
  await check(deck, '人工确认', '25')
}, 20_000)
