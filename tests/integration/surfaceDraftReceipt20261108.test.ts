// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { plainDocumentText } from '../../src/shared/document/content'
import { InMemoryComponentCompilation } from '../../src/core/components/compilation/InMemoryComponentCompilation'
import type { HtmlAssembly, HtmlAssemblyObject } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import type { ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { DocumentToolGateway, type DocumentToolGatewayOptions } from '../../src/core/tools/DocumentToolGateway'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { createEsbuildComponentCompiler } from '../../src/main/workbench/contentApply/compilation/esbuildComponentCompiler'
import type { HtmlDesignMeasurementRequest } from '../../src/main/workbench/contentApply/measurement/ElectronHtmlDesignMeasurement'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'
import type { ToolResult } from '../../src/shared/workbench/tools'

const secret = '未读取人工正文-不得进入首稿ACK'
const frame = (x: number, y: number, width: number, height: number) => ({ width, height, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] })
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
const evidenceDirectory = (() => {
  const requested = process.env.GUOLING_SURFACE_DRAFT_EVIDENCE_DIR?.trim()
  if (requested) { mkdirSync(resolve(requested), { recursive: true }); return resolve(requested) }
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, 'surface-draft-ack-unit-'))
})()
const inputs = (second = false) => ({
  table: { rows: [['时段', '人数'], ['上午', second ? '30' : '7'], ['下午', second ? '45' : '11']], headerRowCount: 1 },
  chart: { categories: [{ label: '上午' }, { label: '下午' }], series: [{ name: '人数', values: second ? [30, 45] : [7, 11] }] },
})
const draftHtml = (second = false) => {
  const data = inputs(second)
  return `<main data-draft="${second ? 'second-draft' : 'first-draft'}"><h1>原生首稿${second ? 'B' : 'A'}</h1>`
    + `<guoling-native>${JSON.stringify({ nativeType: 'table', inputs: { table: data.table } })}</guoling-native>`
    + `<guoling-native>${JSON.stringify({ nativeType: 'chart', inputs: { chart: data.chart } })}</guoling-native></main>`
}
function declared(kind: 'table' | 'chart', value: unknown, sourcePath: number[], second: boolean): HtmlAssemblyObject {
  return { kind: 'web', label: `${kind}-${second ? 'B' : 'A'}`, sourcePath,
    frame: frame(kind === 'table' ? 30 : 650, 110, 580, 300), style: {}, pseudoElements: {}, children: [], decorations: [], sourceRegions: [],
    content: { kind: 'element', tagName: 'guoling-native', attributes: {}, style: {}, pseudoElements: {},
      children: [{ kind: 'text', text: JSON.stringify({ nativeType: kind, inputs: { [kind]: value } }) }] } }
}
function data(result: ToolResult): Record<string, any> {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected the public content receipt')
  return result.data as Record<string, any>
}
function nativeObjects(project: CourseProjectV10, surfaceId: string) {
  const ids = new Set<string>(), visit = (id: string) => { if (ids.has(id)) return; ids.add(id); project.instances[id].childIds?.forEach(visit) }
  visit(surfaceId)
  const ofKind = (kind: string) => [...ids].filter(id => {
    const instance = project.instances[id], implementation = instance.implementationOverride ?? project.definitions[instance.definitionId].implementation
    return implementation.kind === 'builtin' && implementation.key === 'guoling.' + kind
  })
  expect(ofKind('table')).toHaveLength(1); expect(ofKind('chart')).toHaveLength(1)
  return { table: ofKind('table')[0], chart: ofKind('chart')[0] }
}
function tableRows(value: unknown) {
  const table = parseTableData(value)
  return table.rows.map(row => table.columns.map(column => {
    const cell = row.cells.find(cell => cell.columnId === column.id)
    return cell ? plainDocumentText(tableCellContent(cell)) : ''
  }))
}

async function fixture() {
  const project = createBlankCourseProjectV10('Surface first draft ACK'), oldSurface = project.rootIds[0]
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  project.instances.old = { id: 'old', definitionId: TEXT_DEFINITION.id, name: '既有人工对象', frame: frame(40, 40, 400, 90),
    data: JSON.parse(JSON.stringify(createTextComponentData('旧原稿'))) }
  project.instances[oldSurface].childIds = ['old']
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('Not a save test') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'surface-drafts.glx')
  const compilation = new InMemoryComponentCompilation(createEsbuildComponentCompiler())
  const measure = vi.fn(async (request: HtmlDesignMeasurementRequest): Promise<HtmlAssembly> => {
    const second = request.html.includes('second-draft'), values = inputs(second), style = { 'font-size': '28px', 'font-family': 'Arial', color: '#123456', 'line-height': '36px' }
    const diagnostics: HtmlAssembly['diagnostics'] = second ? [{ level: 'warning', code: 'html-text-clipped',
      message: '图注“第二张图”行框 y=737–766，超出 720px 页面。', sourcePath: [1] }] : []
    return { viewport: request.viewport, source: { html: request.html }, diagnostics, root: { kind: 'group', label: '首稿', sourcePath: [],
      frame: frame(0, 0, request.viewport.width, request.viewport.height), style: {}, pseudoElements: {}, decorations: [], sourceRegions: [], children: [
        { kind: 'text', label: '首稿标题', sourcePath: [0], frame: frame(30, 30, 600, 60), style, pseudoElements: {}, children: [], decorations: [], sourceRegions: [],
          content: { kind: 'element', tagName: 'h1', attributes: {}, style, pseudoElements: {}, children: [{ kind: 'text', text: '原生首稿' + (second ? 'B' : 'A') }] } },
        declared('table', values.table, [1], second), declared('chart', values.chart, [2], second),
      ] } }
  })
  const plan = vi.fn<NonNullable<NonNullable<DocumentToolGatewayOptions['componentContent']>['plan']>>(async (input, options) =>
    new ContentApplyService({ compilation, measure, session: { project: () => input.baseline.model.project,
      resources: () => input.baseline.model.resources, async dispatch() { throw new Error('A candidate item must not dispatch') } } }).plan(input.request, undefined, options))
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { componentContent: { plan,
    async apply() { throw new Error('Use the final Gateway candidate batch writer') }, async source() { throw new Error('No external source requested') } } })
  const runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const humanBefore = session.read()
  expect(await session.execute({ documentId: humanBefore.documentId, epoch: humanBefore.epoch, baseRevision: humanBefore.revision,
    operationId: randomUUID(), actor: 'human', mutation: { type: 'command', command: captureComponentOperation(project,
      [{ type: 'data.set', instanceId: 'old', path: ['content'], value: JSON.parse(JSON.stringify(createTextComponentData(secret).content)) }]) } })).toMatchObject({ status: 'applied' })
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const calls: Array<{ name: string; input: unknown; result: ToolResult }> = [], changes: unknown[] = []
  const unsubscribe = session.subscribe(event => { if (event.type === 'changed') changes.push({ revision: event.snapshot.revision, operationId: event.operationId }) })
  const call = async (name: string, input: unknown) => {
    const result = await gateway.execute(runId, randomUUID(), { name, input }); calls.push({ name, input, result }); return result
  }
  return { session, gateway, runId, oldSurface, snapshot, call, calls, changes, measure, unsubscribe }
}

async function continueNative(h: Awaited<ReturnType<typeof fixture>>, content: Record<string, any>, surfaceId: string, second = false) {
  const current = h.snapshot(), objects = nativeObjects(current.model.project, surfaceId)
  const files = componentProjectFiles(current.model.project, current.model.resources)
  const primary = (id: string) => files.find(file => file.kind === 'data' && file.target?.kind === 'instance' && file.target.instanceId === id)!
  const chartPath = primary(objects.chart).path, tablePath = primary(objects.table).path
  expect(content.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: chartPath, type: 'data' }), expect.objectContaining({ path: tablePath, type: 'data' }),
  ]))
  const chartFile = content.files.find((file: any) => file.path === chartPath), tableFile = content.files.find((file: any) => file.path === tablePath)
  const chartRead = data(await h.call('project.read', { path: chartFile.path, full: true }))
  expect(chartRead.target).toEqual(expect.any(String))
  const chart = chartDataSchema.parse(JSON.parse(chartRead.content))
  expect(chart.categories.map(category => category.label)).toEqual(['上午', '下午'])
  expect(chart.series[0].points.map(point => point.value)).toEqual(inputs(second).chart.series[0].values)
  const tableRead = data(await h.call('project.read', { path: tableFile.path, full: true }))
  expect(tableRead.target).toEqual(expect.any(String)); expect(tableRows(JSON.parse(tableRead.content))).toEqual(inputs(second).table.rows)
  for (const [kind, target] of [['chart', chartRead.target], ['table', tableRead.target]] as const) {
    expect(await h.call('object.update', { target, properties: { label: `接力-${kind}-${second ? 'B' : 'A'}` } }))
      .toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  }
  expect(h.snapshot().model.project.instances[objects.chart].name).toBe(`接力-chart-${second ? 'B' : 'A'}`)
  expect(h.snapshot().model.project.instances[objects.table].name).toBe(`接力-table-${second ? 'B' : 'A'}`)
  expect(h.calls.filter(call => call.name === 'project.list')).toHaveLength(0)
}

it('returns new native chart/table files in surface.add first-draft ACK for direct read/update continuation without a directory round trip', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_SURFACE_DRAFT_PHASE ?? 'unspecified' },
    evidence = join(evidenceDirectory, 'single.json'), persist = () => json(evidence, facts)
  try {
    const before = h.snapshot(), input = { path: 'pages', intent: 'surface.add', kind: 'slide', title: '带原生数据的新页', content: draftHtml() }
    const ack = data(await h.call('project.apply', input)), after = h.snapshot()
    facts.input = input; facts.ack = ack; facts.before = before; facts.afterDraft = after; facts.changedEventsAfterDraft = [...h.changes]; persist()
    expect(ack).toMatchObject({ commit: 'committed', receipt: { status: 'applied' }, targets: [expect.objectContaining({ title: input.title })] })
    const surfaceId = ack.targets[0].surfaceId
    expect(ack.insertedIds).toEqual([surfaceId]); expect(after.model.project.rootIds).toEqual([...before.model.project.rootIds, surfaceId])
    const created = nativeObjects(after.model.project, surfaceId); facts.created = created; persist()
    expect(chartDataSchema.parse(after.model.project.instances[created.chart].data).series[0].points.map(point => point.value)).toEqual([7, 11])
    expect(after.revision).toBe(before.revision + 1); expect(after.undoDepth).toBe(before.undoDepth + 1); expect(h.changes).toHaveLength(1); expect(h.measure).toHaveBeenCalledTimes(1)
    expect(after.model.project.instances.old).toEqual(before.model.project.instances.old)
    expect(after.model.project.instances[h.oldSurface]).toEqual(before.model.project.instances[h.oldSurface])
    expect(JSON.stringify(ack)).not.toContain(secret)
    expect(ack.contents, 'surface.add ACK carries the actual content child receipts').toHaveLength(1)
    expect(ack.contents[0]).toMatchObject({ surfaceId, commit: 'committed' })
    await continueNative(h, ack.contents[0], surfaceId)
    expect(h.snapshot().model.project.instances.old).toEqual(before.model.project.instances.old)
    facts.calls = h.calls; facts.afterContinuation = h.snapshot(); facts.continuationPassed = true; persist()
  } finally { facts.finishedAt = Date.now(); facts.calls = h.calls; persist(); h.unsubscribe(); await h.gateway.stop(h.runId) }
})

it('keeps draft content ownership on the correct surfaces when empty pages occur before and between populated pages', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_SURFACE_DRAFT_PHASE ?? 'unspecified' },
    evidence = join(evidenceDirectory, 'mixed-pages.json'), persist = () => json(evidence, facts)
  try {
    const before = h.snapshot(), pages = [
      { kind: 'slide', title: '空页-前' }, { kind: 'slide', title: '内容-A', content: draftHtml() },
      { kind: 'slide', title: '空页-中' }, { kind: 'slide', title: '内容-B', content: draftHtml(true) },
    ]
    const ack = data(await h.call('project.apply', { path: 'pages', intent: 'surface.add', pages })), after = h.snapshot()
    facts.pages = pages; facts.ack = ack; facts.before = before; facts.afterDrafts = after; facts.changedEventsAfterDrafts = [...h.changes]; persist()
    expect(ack.commit).toBe('committed'); expect(ack.targets.map((target: any) => target.title)).toEqual(pages.map(page => page.title))
    const surfaceIds = ack.targets.map((target: any) => target.surfaceId)
    expect(ack.insertedIds).toEqual(surfaceIds); expect(after.model.project.rootIds).toEqual([...before.model.project.rootIds, ...surfaceIds])
    for (const index of [0, 2]) expect(after.model.project.instances[surfaceIds[index]].childIds).toEqual([])
    for (const index of [1, 3]) nativeObjects(after.model.project, surfaceIds[index])
    expect(after.revision).toBe(before.revision + 1); expect(after.undoDepth).toBe(before.undoDepth + 1); expect(h.changes).toHaveLength(1); expect(h.measure).toHaveBeenCalledTimes(2)
    expect(after.model.project.instances.old).toEqual(before.model.project.instances.old); expect(JSON.stringify(ack)).not.toContain(secret)
    expect(ack.contents, 'only populated draft pages emit content receipts').toHaveLength(2)
    expect(ack.contents.map((content: any) => content.surfaceId)).toEqual([surfaceIds[1], surfaceIds[3]])
    expect(ack.pageDiagnostics).toEqual([{ level: 'warning', code: 'html-text-clipped', message: '图注“第二张图”行框 y=737–766，超出 720px 页面。',
      sourcePath: [1], surfaceId: surfaceIds[3], path: ack.targets[3].path }])
    await continueNative(h, ack.contents[0], surfaceIds[1]); await continueNative(h, ack.contents[1], surfaceIds[3], true)
    const aPaths = new Set(ack.contents[0].files.map((file: any) => file.path)), bPaths = ack.contents[1].files.map((file: any) => file.path)
    expect(bPaths.every((path: string) => !aPaths.has(path))).toBe(true)
    expect(h.snapshot().model.project.instances.old).toEqual(before.model.project.instances.old)
    facts.calls = h.calls; facts.afterContinuation = h.snapshot(); facts.continuationPassed = true; persist()
  } finally { facts.finishedAt = Date.now(); facts.calls = h.calls; persist(); h.unsubscribe(); await h.gateway.stop(h.runId) }
})
