// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { chartDataSchema, createChartData } from '../../src/components/chart/data'
import { chartEdit } from '../../src/components/chart/edit'
import { createTableData, parseTableData } from '../../src/components/table/data'
import { createTextComponentData, textComponentDataSchema } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { bindTableTrial } from '../../src/core/course/tableTrial'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { applyValidatedComponentOperation, captureComponentOperation, describeComponentOperationChanges,
  presentationComponentEdits } from '../../src/core/drivers/courseV10Operations'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resolveComponentPresentation, type CourseProjectV11, type JsonValue } from '../../src/shared/contracts/component-platform/project'
import { plainDocumentText } from '../../src/shared/document/content'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const json = (data: unknown): JsonValue => JSON.parse(JSON.stringify(data))
const apply = (project: CourseProjectV11, edits: ComponentEdit[]) =>
  applyValidatedComponentOperation(project, captureComponentOperation(project, edits))
const setCell = (value: string): ComponentEdit =>
  ({ type: 'data.set', instanceId: 'table', path: ['rows', '0', 'cells', '0', 'text'], value })
const chart = (project: CourseProjectV11) => chartDataSchema.parse(project.instances.chart.data)
const reading = (project: CourseProjectV11) => plainDocumentText(textComponentDataSchema.parse(project.instances.readout.data).content)

function fixture() {
  const project = createBlankCourseProjectV10()
  const table = createTableData({ rows: 2, columns: 1 }), graph = createChartData()
  const [first, second] = graph.series[0].points
  const [a, b] = table.rows.map(row => row.cells[0])
  a.text = String(first.value)
  b.text = String(second.value)
  for (const [id, key, data] of [['table', 'guoling.table', table], ['chart', 'guoling.chart', graph],
    ['readout', 'guoling.text', createTextComponentData(a.text)]] as const) {
    project.definitions[id] = { id, role: 'content', implementation: { kind: 'builtin', key } }
    project.instances[id] = { id, definitionId: id, data: json(data) }
    testContainerInstance(project, 0).childIds.push(id)
  }
  project.instances.chart.tableLink = { kind: 'chart', tableId: 'table', points: { [first.id]: a.id, [second.id]: b.id } }
  project.instances.readout.tableLink = { kind: 'readout', tableId: 'table', cellId: a.id }
  return project
}

it('retains the readout’s inline color when the source replaces all digits', () => {
  const project = fixture()
  project.instances.readout.data = json(createTextComponentData({ inlines: [{ type: 'text', text: '20', style: { color: '#ff0000' } }] }))
  const after = apply(project, [setCell('48')])
  expect(textComponentDataSchema.parse(after.instances.readout.data).content.inlines)
    .toEqual([{ type: 'text', text: '48', style: { color: '#ff0000' } }])
})

it('includes the changed source cell and both dependent values in one recorded operation', () => {
  const before = fixture(), command = captureComponentOperation(before, [setCell('48')])
  const after = applyValidatedComponentOperation(before, command)
  const changes = describeComponentOperationChanges(before, after, command)
  expect(new Set(changes.changes.map(change => change.path.slice(0, 3).join('.'))))
    .toEqual(new Set(['instances.table.data', 'instances.chart.data', 'instances.readout.data']))
  expect(parseTableData(after.instances.table.data).rows[0].cells[0].text).toBe('48')
  expect(chart(after).series[0].points.map(point => point.value)).toEqual([48, 35])
  expect(reading(after)).toBe('48')
  expect(reading(before)).toBe('20')
})

it('keeps a named state’s values separate from later base table edits', () => {
  const project = fixture(), page = testContainerInstance(project, 0)
  page.container.presentation = { states: [{ id: 'answer', title: '答案', overrides: {} }] }
  const edited = apply(project, presentationComponentEdits(project, page.id, 'answer', [setCell('62')]))
  expect(reading(edited)).toBe('20')
  expect(chart(edited).series[0].points[0].value).toBe(20)
  const updated = apply(edited, [setCell('51')])
  const state = resolveComponentPresentation(updated, page.id, 'answer')
  expect(reading(updated)).toBe('51')
  expect(reading(state)).toBe('62')
  expect(chart(state).series[0].points[0].value).toBe(62)
  const renamed = apply(updated, [chartEdit('chart', chart(updated), { type: 'title', value: '得分' })])
  expect(chart(resolveComponentPresentation(renamed, page.id, 'answer')).title).toBe('得分')
})

it('preserves chart appearance and title edits while following cell identities across a row reorder', () => {
  const project = fixture()
  const renamed = apply(project, [chartEdit('chart', chart(project), { type: 'title', value: '实测' })])
  const styled = apply(renamed, [chartEdit('chart', chart(renamed), { type: 'style', patch: { showLegend: false } })])
  const rows = parseTableData(styled.instances.table.data).rows.reverse()
  const reordered = apply(styled, [{ type: 'data.set', instanceId: 'table', path: ['rows'], value: json(rows) }])
  const changed = apply(reordered, [setCell('76')])
  expect(chart(changed)).toMatchObject({ title: '实测', style: { showLegend: false } })
  expect(chart(changed).series[0].points.map(point => point.value)).toEqual([20, 76])
  expect(reading(changed)).toBe('20')
})

it('rejects conflicting edits and missing sources until explicitly unlinked', () => {
  const project = fixture(), rows = parseTableData(project.instances.table.data).rows
  const manual: ComponentEdit = { type: 'data.set', instanceId: 'readout', path: ['content'], value: json(createTextComponentData('自填').content) }
  expect(() => apply(project, [manual])).toThrow(/表格|原表|关联|解除|绑定/)
  expect(() => apply(project, [chartEdit('chart', chart(project), { type: 'point', seriesId: 'series-1', categoryId: 'a', value: 31 })]))
    .toThrow(/表格|原表|关联|解除|绑定/)
  expect(() => apply(project, [{ type: 'instance.remove', instanceId: 'table' }])).toThrow(/关联|解除|绑定/)
  expect(() => apply(project, [{ type: 'data.set', instanceId: 'table', path: ['rows'], value: json(rows.slice(1)) }]))
    .toThrow(/关联|解除|绑定|单元格/)
  const detached = apply(project, [{ type: 'instance.patch', instanceId: 'readout', patch: { tableLink: null } }, manual])
  const updated = apply(detached, [setCell('80')])
  expect(updated.instances.readout).not.toHaveProperty('tableLink')
  expect(reading(updated)).toBe('自填')
  expect(chart(updated).series[0].points[0].value).toBe(80)
})

it('keeps percentage points distinct from unitless numbers on later edits', () => {
  const project = fixture(), link = project.instances.chart.tableLink!
  if (link.kind !== 'chart') throw new Error('Expected chart fixture')
  const rows = parseTableData(project.instances.table.data).rows
  for (const row of rows) row.cells[0].text += '%'
  const percent = apply(project, [{ type: 'instance.patch', instanceId: 'chart', patch: { tableLink: { ...link, unit: '%' } } },
    { type: 'data.set', instanceId: 'table', path: ['rows'], value: json(rows) }])
  expect(chart(apply(percent, [setCell('31.5％')])).series[0].points[0].value).toBe(31.5)
  expect(() => apply(percent, [setCell('31.5')])).toThrow(/%/)
})

it('does not make an unrelated insertion depend on an unchanged table link', () => {
  const project = fixture(), page = testContainerInstance(project, 0)
  const command = captureComponentOperation(project, [{ type: 'instance.insert', container: { kind: 'instance', instanceId: page.id },
    instances: [{ id: 'note', definitionId: 'readout', data: json(createTextComponentData('提示')) }], index: 0, rootIds: ['note'] }])
  const next = applyValidatedComponentOperation(apply(project, [setCell('53')]), command)
  expect(next.instances.note).toBeDefined()
  expect(reading(next)).toBe('53')
})

it('applies an agent change of an existing workbook input with both linked consumers in one transaction', async () => {
  const project = fixture(), page = testContainerInstance(project, 0)
  project.instances.table.data = json(bindTableTrial(parseTableData(project.instances.table.data), {
    coordinates: { rows: [1, 2], columns: [2] },
    series: { minimum: 23, maximum: 24, input: 'A1', original: 23,
      cells: [{ cell: 'B1', values: ['20', '48'] }, { cell: 'B2', values: ['35', '37'] }] },
  }))
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('Unexpected save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'trial.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const targets = ['table', 'chart', 'readout'].map(instanceId => ({ kind: 'course-instance' as const,
    surfaceId: page.id, stateId: null, instanceId }))
  const runId = randomUUID(), documentId = session.documentId
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: targets }] })
  const target = await gateway.issueTarget(runId, documentId, targets[0])
  const result = await gateway.execute(runId, randomUUID(), { name: 'object.update',
    input: { target, properties: { data: { trial: { value: 24 } } } } })
  expect(result).not.toMatchObject({ kind: 'error' })
  expect(session.read().undoDepth).toBe(1)
  const { model } = session.read()
  if (model.kind !== 'course-v10') throw new Error('Expected a GLX course')
  expect(chart(model.project).series[0].points.map(point => point.value)).toEqual([48, 37])
  expect(reading(model.project)).toBe('48')
})

it.each([null, 'answer'])('keeps the entire table transaction within the granted objects (state %s)', async stateId => {
  const project = fixture(), page = testContainerInstance(project, 0)
  if (stateId) page.container.presentation = { states: [{ id: stateId, title: '答案', overrides: {} }] }
  const driver = new CourseV10Driver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('Unexpected save') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'linked.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const cell = { kind: 'course-instance' as const, surfaceId: page.id, stateId, instanceId: 'table', dataPath: ['rows', '0', 'cells', '0', 'text'] }
  const runId = randomUUID(), documentId = session.documentId
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [cell] }] })
  const handle = await gateway.issueTarget(runId, documentId, cell)
  const result = await gateway.execute(runId, randomUUID(), { name: 'text.replace', input: { target: handle, content: '49' } })
  expect(result).toMatchObject({ kind: 'error', code: 'not-authorized', message: expect.stringContaining('关联') })
  expect(session.read().undoDepth).toBe(0)
})
