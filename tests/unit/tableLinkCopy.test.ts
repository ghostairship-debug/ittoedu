// @vitest-environment node
import { expect, it } from 'vitest'
import { createChartData } from '../../src/components/chart/data'
import { createTableData, parseTableData } from '../../src/components/table/data'
import { createTextComponentData } from '../../src/components/text/data'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { exportComponentLibraryArchive, importComponentLibraryArchive } from '../../src/core/components/library/archive'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { courseAuthorData } from '../../src/core/course/courseElementInsertion'
import { bindTableTrial, setTableTrial } from '../../src/core/course/tableTrial'
import { prepareCourseObjectPaste } from '../../src/core/course/courseObjectEdits'
import { duplicateSurfaceEdits } from '../../src/core/course/courseSurfaceStructure'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { duplicateFreeObjects } from '../../src/renderer/componentPlatform/surfaces/slide/freeObjectCommands'
import { freeSurfaceTargets } from '../../src/renderer/componentPlatform/surfaces/slide/targets'
import { createCourseDocumentClipboardContext, readCourseDocumentClipboardContext } from '../../src/renderer/document/documentClipboardContext'
import type { CourseProjectV11 } from '../../src/shared/contracts/component-platform/project'

const resources = { assets: {}, components: {} }
const roots = ['chart', 'readout', 'table']

function fixture() {
  const project = createBlankCourseProjectV10(), table = createTableData({ rows: 1, columns: 2 })
  const [first, second] = table.rows[0].cells
  first.text = '35'
  second.text = '20'
  for (const [id, key, data] of [['chart', 'guoling.chart', createChartData()], ['readout', 'guoling.text', createTextComponentData('35')],
    ['table', 'guoling.table', table]] as const) {
    project.definitions[id] = { id, role: 'content', implementation: { kind: 'builtin', key } }
    project.instances[id] = { id, definitionId: id, data: courseAuthorData(data),
      frame: { width: 260, height: 100, transform: [1, 0, 0, 1, 10, roots.indexOf(id) * 110] } }
  }
  project.instances.chart.tableLink = { kind: 'chart', tableId: 'table', points: { 'p-a': second.id, 'p-b': first.id } }
  project.instances.readout.tableLink = { kind: 'readout', tableId: 'table', cellId: first.id }
  project.instances[project.rootIds[0]].childIds = [...roots]
  return project
}

function check(next: CourseProjectV11, ids: ReadonlyMap<string, string>, source: CourseProjectV11) {
  const chart = next.instances[ids.get('chart')!], readout = next.instances[ids.get('readout')!]
  expect(chart.data).toEqual(source.instances.chart.data)
  expect(readout.data).toEqual(source.instances.readout.data)
  const tableId = ids.get('table')
  if (!tableId) {
    expect(chart).not.toHaveProperty('tableLink')
    expect(readout).not.toHaveProperty('tableLink')
    return
  }
  expect(tableId).not.toBe('table')
  const [first, second] = parseTableData(next.instances[tableId].data).rows[0].cells
  const originals = parseTableData(source.instances.table.data).rows[0].cells.map(cell => cell.id)
  expect(originals).not.toContain(first.id)
  expect(originals).not.toContain(second.id)
  expect(chart.tableLink).toEqual({ kind: 'chart', tableId, points: { 'p-a': second.id, 'p-b': first.id } })
  expect(readout.tableLink).toEqual({ kind: 'readout', tableId, cellId: first.id })
}

it('retargets workbook outputs and linked consumers when the author duplicates a slide', () => {
  const project = fixture()
  project.instances.table.data = courseAuthorData(bindTableTrial(parseTableData(project.instances.table.data), {
    coordinates: { rows: [1], columns: [1, 3] },
    series: { input: 'E1', minimum: 2, maximum: 3, original: 2,
      cells: [{ cell: 'A1', values: ['35', '38'] }, { cell: 'C1', values: ['20', '21'] }] },
  }))
  const plan = duplicateSurfaceEdits(project, project.rootIds[0])
  const copied = applyComponentOperation(project, captureComponentOperation(project, plan.edits))
  check(copied, plan.ids, project)
  const id = plan.ids.get('table')!
  const table = setTableTrial(parseTableData(copied.instances[id].data), 3)
  const next = applyComponentOperation(copied, captureComponentOperation(copied, [
    { type: 'data.set', instanceId: id, path: [], value: courseAuthorData(table) },
  ]))
  expect(next.instances[plan.ids.get('chart')!].data).toMatchObject({ series: [{ points: [{ value: 21 }, { value: 38 }] }] })
  expect(next.instances[plan.ids.get('readout')!].data).toMatchObject({ content: { inlines: [{ text: '38' }] } })
  expect(next.instances.table.data).toEqual(project.instances.table.data)
})

it('duplicates a slide with both consumers tied to the corresponding new cells', () => {
  const project = fixture(), plan = duplicateSurfaceEdits(project, project.rootIds[0])
  const copied = applyComponentOperation(project, captureComponentOperation(project, plan.edits))
  check(copied, plan.ids, project)
  const next = applyComponentOperation(copied, captureComponentOperation(copied, [{ type: 'data.set',
    instanceId: plan.ids.get('table')!, path: ['rows', '0', 'cells', '0', 'text'], value: '57' }]))
  expect(next.instances[plan.ids.get('chart')!].data).toMatchObject({ series: [{ points: [{ value: 20 }, { value: 57 }] }] })
  expect(next.instances[plan.ids.get('readout')!].data).toMatchObject({ content: { inlines: [{ text: '57' }] } })
  expect(next.instances.chart.data).toEqual(project.instances.chart.data)
  expect(next.instances.readout.data).toEqual(project.instances.readout.data)
})

it.each([true, false])('copies free objects and clipboard data into a project with matching IDs (include source table: %s)', withTable => {
  const source = fixture(), project = fixture(), surfaceId = project.rootIds[0]
  const selection = withTable ? roots : roots.slice(0, 2)
  const free = duplicateFreeObjects(source, freeSurfaceTargets(source, source.rootIds[0]).filter(target => selection.includes(target.instanceId)))
  check(applyComponentOperation(source, captureComponentOperation(source, free.edits)),
    new Map(selection.map((id, i) => [id, free.selectedIds[i]])), source)
  const capture = createCourseDocumentClipboardContext({ documentId: source.id, project: source, resources, roots: selection })
  const clipboard = readCourseDocumentClipboardContext(JSON.parse(JSON.stringify(capture)))
  const plan = prepareCourseObjectPaste(clipboard, { capturedTarget: { documentId: project.id, project, resources, surfaceId },
    container: { kind: 'surface', surfaceId }, index: 3 })
  expect(plan.idMap.has('table')).toBe(withTable)
  check(applyComponentOperation(project, captureComponentOperation(project, plan.edits)), plan.idMap, source)
})

it('preserves internal links in a library archive but snapshots consumers extracted or inserted without the table', () => {
  const source = fixture(), project = fixture(), original = structuredClone(source)
  const extract = (rootIds: string[]) => extractComponentLibraryEntry(source, resources, { id: 'example', title: '读数', rootIds }).entry
  const entry = importComponentLibraryArchive(exportComponentLibraryArchive(extract(roots))).entry
  const partial = roots.slice(0, 2)
  const detached = extract(partial)
  for (const id of partial) expect(detached.example.instances[id]).not.toHaveProperty('tableLink')
  for (const rootIds of [roots, partial]) {
    const result = prepareComponentLibraryInsertion(project, entry, { rootIds, container: { kind: 'surface', surfaceId: project.rootIds[0] }, index: 3 })
    check(applyComponentOperation(project, result.command), result.identities.instances, source)
  }
  expect(source).toEqual(original)
  expect(entry.example.instances.chart.tableLink).toEqual(source.instances.chart.tableLink)
})
