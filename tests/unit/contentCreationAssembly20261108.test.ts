// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { parseTableData } from '../../src/components/table/data'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { parseContentObjectSource } from '../../src/core/contentApply/planning/objectSource'
import type { HtmlAssembly, HtmlAssemblyObject } from '../../src/core/contentApply/assembly/htmlAssembly'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareCourseElementEdits } from '../../src/core/course/courseElementInsertion'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ContentApplyService } from '../../src/main/workbench/contentApply/applyService'
import { planContentApply } from '../../src/main/workbench/contentApply/application/plan'
import { resolveRetainedHtmlDeclarations, typedProfessionalHtmlDraft } from '../../src/main/workbench/contentApply/application/typedProfessionalHtml'
import type { ComponentFrame, ComponentInstance, JsonValue } from '../../src/shared/contracts/component-platform'
import { testContainerInstance } from '../helpers/glxWorkFixture'
import { planCourseElementInsertion } from '../../src/core/course/courseElementInsertPlan'

const table = { rows: [['时段', '人数'], ['上午', '7'], ['下午', '11']], headerRowCount: 1 }
const chart = { categories: [{ label: '上午' }, { label: '下午' }], series: [{ name: '人数', values: [7, 11] }] }
const frame = (x: number, y: number, width = 180, height = 90): ComponentFrame => ({ width, height, transform: [1, 0, 0, 1, x, y] })

function fixture() {
  const project = createBlankCourseProjectV10('新内容装配')
  const surface = testContainerInstance(project, 0)
  surface.childIds = []
  surface.container.designSize = { width: 1280, height: 720 }
  return { project, surfaceId: surface.id }
}
function professional(kind: 'table' | 'chart', data: unknown) {
  if (kind === 'table') {
    const value = parseTableData(data)
    return { rows: value.rows.map(row => row.cells.map(cell => cell.text)), headerRowCount: value.headerRowCount }
  }
  const value = chartDataSchema.parse(data)
  return { type: value.chartType, categories: value.categories.map(category => category.label),
    series: value.series.map(series => ({ name: series.name, values: series.points.map(point => point.value) })) }
}
function declaration(value: unknown, at = frame(30, 40)): HtmlAssemblyObject {
  return { kind: 'web', label: '专业内容', sourcePath: [0], frame: at, style: {}, pseudoElements: {},
    children: [], decorations: [], sourceRegions: [], content: { kind: 'element', tagName: 'guoling-native', attributes: {},
      style: {}, pseudoElements: {}, children: [{ kind: 'text', text: JSON.stringify(value) }] } }
}

it.each<Record<string, JsonValue>>([{ fontSize: 34, bold: true, color: '#123b56', fontFamily: 'Arial' }, { backgroundColor: '#dbeafe' }])('shares explicit native title content and appearance %j without relying on equivalent CSS typography', appearance => {
  const { project, surfaceId } = fixture(), inputs = { text: '回收观察看板', appearance }
  const native = planCourseElementInsertion(project, { surfaceId, kind: 'text', options: { text: inputs.text }, appearance: inputs.appearance })
  const inserted = applyComponentOperation(project, captureComponentOperation(project, native.edits)).instances[native.instanceIds[0]]
  const object = parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.text', inputs }] })
  const html = typedProfessionalHtmlDraft(declaration({ nativeType: 'text', inputs }))
  expect(html).toMatchObject({ kind: 'native', draft: { definitionId: 'guoling.text', frame: frame(30, 40) } })
  if (html?.kind !== 'native') throw new Error('Expected an explicit native title')
  for (const data of [object.objects[0].data, html.draft.data]) expect(data).toEqual(inserted.data)
})

it.each(['table', 'chart'] as const)('shares %s business input across native insertion, object draft and measured explicit HTML', kind => {
  const { project, surfaceId } = fixture()
  const inputs = kind === 'table' ? { table } : { chart, chartType: 'line' as const }
  const native = prepareCourseElementEdits(project, surfaceId, null, kind, inputs)
  const inserted = applyComponentOperation(project, captureComponentOperation(project, native.edits)).instances[native.instanceIds[0]]
  const source = parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: `guoling.${kind}`, inputs }] })
  const declared = typedProfessionalHtmlDraft(declaration({ nativeType: kind, inputs }))
  expect(declared?.kind).toBe('native')
  if (declared?.kind !== 'native') throw new Error('Expected editable professional declaration')
  expect(professional(kind, source.objects[0].data)).toEqual(professional(kind, inserted.data))
  expect(professional(kind, declared.draft.data)).toEqual(professional(kind, inserted.data))
  expect(declared.draft.frame).toEqual(frame(30, 40))
  expect(source.objects[0].data).not.toEqual(kind === 'table' ? table : chart)
  expect(JSON.stringify(source.objects[0].data)).toContain('id')
})

it('normalizes the real chart.type business input across all three creation carriers without storing an alias field', () => {
  const { project, surfaceId } = fixture(), inputs = { chart: { ...chart, type: 'line' as const } }
  const native = prepareCourseElementEdits(project, surfaceId, null, 'chart', inputs)
  const data = applyComponentOperation(project, captureComponentOperation(project, native.edits)).instances[native.instanceIds[0]].data
  const object = parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.chart', inputs }] })
  const html = typedProfessionalHtmlDraft(declaration({ nativeType: 'chart', inputs }))
  if (html?.kind !== 'native') throw new Error('Expected a measured native chart')
  for (const candidate of [data, object.objects[0].data, html.draft.data]) {
    expect(professional('chart', candidate)).toEqual(professional('chart', data))
    expect(candidate).toMatchObject({ chartType: 'line' }); expect(candidate).not.toHaveProperty('type')
  }
  const overridden = typedProfessionalHtmlDraft(declaration({ nativeType: 'chart', inputs: { ...inputs, chartType: 'bar' } }))
  expect(overridden).toMatchObject({ kind: 'native', draft: { data: { chartType: 'bar' } } })
})

it('keeps complete data explicit, rejects contradictory business branches and retains the supported old typed-table expression', () => {
  const data = { rows: [['Only supplied data']] }
  expect(parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.table', data }] }).objects[0].data).toEqual(data)
  expect(() => parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.table', data, inputs: { table } }] })).toThrow('inputs')
  expect(() => parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.table', inputs: { chart } }] })).toThrow('table')
  const legacy = typedProfessionalHtmlDraft(declaration({ nativeType: 'table', data: table }))
  expect(legacy?.kind).toBe('native')
  const invalid = typedProfessionalHtmlDraft(declaration({ nativeType: 'chart', data: chart, inputs: { chart } }))
  expect(invalid).toMatchObject({ kind: 'web', diagnostic: { code: 'html-professional-declaration-retained' } })
})

it('normalizes explicit data-native JSON through the same business owners and retains a choice without a supplied answer', () => {
  for (const value of [
    { nativeType: 'table', inputs: { table } },
    { nativeType: 'chart', inputs: { chart } },
    { nativeType: 'choice', inputs: { choice: { options: [{ text: '甲', correct: true }, { text: '乙' }] } } },
  ]) {
    const object = declaration(value)
    if (object.content?.kind !== 'element') throw new Error('Expected an explicit declaration')
    object.content.attributes['data-native'] = JSON.stringify(value)
    object.content.children = []
    expect(typedProfessionalHtmlDraft(object)).toMatchObject({ kind: 'native', draft: { frame: frame(30, 40) } })
  }
  const invalid = declaration({ nativeType: 'choice', inputs: { choice: { options: [{ text: '甲' }, { text: '乙' }] } } })
  expect(typedProfessionalHtmlDraft(invalid)).toMatchObject({ kind: 'web', diagnostic: {
    code: 'html-professional-declaration-retained', message: expect.stringContaining('correct:true'),
  } })
})

it('reports conflicting choice feedback in an opaque HTML region without replacing the author text', () => {
  const value = { nativeType: 'choice', inputs: { choice: { options: [{ text: '甲', correct: true }, { text: '乙' }],
    feedback: { success: '答案甲' } }, feedback: { success: '另一个答案' } } }
  const content = declaration(value)
  expect(typedProfessionalHtmlDraft(content)).toMatchObject({ kind: 'web', diagnostic: { code: 'html-professional-declaration-retained',
    message: expect.stringContaining('inputs.feedback.success 与 inputs.choice.feedback.success 不一致') } })
  const report = vi.fn()
  const source = `<section>\n<guoling-native>${JSON.stringify(value)}</guoling-native></section>`
  expect(resolveRetainedHtmlDeclarations(source, content, report)).toBe(source)
  expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ level: 'warning', code: 'html-professional-declaration-retained', line: 2, column: 1 }))
})

const overlaps = (a: ComponentFrame, b: ComponentFrame) => a.transform[4] < b.transform[4] + b.width && a.transform[4] + a.width > b.transform[4]
  && a.transform[5] < b.transform[5] + b.height && a.transform[5] + a.height > b.transform[5]

it('places three sequential native objects and a new object group without moving existing manual content', () => {
  const initial = fixture()
  initial.project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  initial.project.instances.manual = { id: 'manual', definitionId: TEXT_DEFINITION.id,
    data: JSON.parse(JSON.stringify(createTextComponentData('人工位置'))), frame: frame(20, 20, 220, 110) }
  initial.project.instances[initial.surfaceId].childIds!.push('manual')
  const original = structuredClone(initial.project.instances.manual)
  let nativeProject = initial.project
  const nativeFrames: ComponentFrame[] = []
  for (let index = 0; index < 3; index++) {
    const result = prepareCourseElementEdits(nativeProject, initial.surfaceId, null, 'text', { width: 180, height: 90 })
    expect(result.diagnostics).toEqual([])
    nativeProject = applyComponentOperation(nativeProject, captureComponentOperation(nativeProject, result.edits))
    nativeFrames.push(nativeProject.instances[result.instanceIds[0]].frame!)
  }
  expect(nativeFrames.every((value, index) => !overlaps(value, original.frame!) && nativeFrames.slice(0, index).every(prior => !overlaps(value, prior)))).toBe(true)
  expect(nativeProject.instances.manual).toEqual(original)
  let id = 0
  const plan = planContentApply({ project: initial.project, createId: () => `created-${++id}`, request: { intent: 'insert',
    target: { kind: 'container', container: { kind: 'instance', instanceId: initial.surfaceId } }, source: parseContentObjectSource({ kind: 'objects', objects: [
      { builtinKey: 'guoling.text', inputs: { text: '标题' } }, { builtinKey: 'guoling.table', inputs: { table } }, { builtinKey: 'guoling.chart', inputs: { chart } },
    ] }) } })
  const changed = applyComponentOperation(initial.project, plan.command)
  expect(plan.diagnostics).toEqual([])
  expect(plan.insertedIds).toHaveLength(3)
  expect(plan.command.edits.filter(edit => edit.type === 'instance.insert')).toHaveLength(1)
  const roots = plan.insertedIds.map(id => changed.instances[id].frame!)
  expect(roots.every((value, index) => !overlaps(value, original.frame!) && roots.slice(0, index).every(prior => !overlaps(value, prior)))).toBe(true)
  expect(changed.instances.manual).toEqual(original)
  expect(JSON.stringify(plan.command.edits)).not.toContain('automaticPlacement')
})

it('preserves explicit positions and reports only the new object when no vacant space is available', () => {
  const { project, surfaceId } = fixture()
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.manual = { id: 'manual', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData('已占满'))), frame: frame(0, 0, 1280, 720) }
  project.instances[surfaceId].childIds!.push('manual')
  const original = structuredClone(project.instances.manual)
  const native = prepareCourseElementEdits(project, surfaceId, null, 'text')
  expect(native.diagnostics).toEqual([expect.objectContaining({ code: 'insertion-overlap', repairable: true })])
  expect(native.edits.some(edit => 'instanceId' in edit && edit.instanceId === 'manual')).toBe(false)
  const exact = frame(12, 14)
  const plan = planContentApply({ project, createId: () => 'explicit', request: { intent: 'insert',
    target: { kind: 'container', container: { kind: 'instance', instanceId: surfaceId } },
    source: parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.text', frame: exact }] }) } })
  expect(applyComponentOperation(project, plan.command).instances.explicit.frame).toEqual(exact)
  expect(project.instances.manual).toEqual(original)
})

it('keeps Flow body order separate from paper overlay geometry and viewport objects', () => {
  const { project, surfaceId } = fixture()
  testContainerInstance(project, 0).container.kind = 'flow'
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  const data = JSON.parse(JSON.stringify(createTextComponentData('正文')))
  project.instances.body = { id: 'body', definitionId: TEXT_DEFINITION.id, data, frame: frame(0, 0, 1280, 720) }
  project.instances.viewport = { id: 'viewport', definitionId: TEXT_DEFINITION.id, data, frame: frame(0, 0, 1280, 720),
    flowPlacement: { space: 'viewport', plane: 'overlay' } }
  project.instances[surfaceId].childIds = ['body', 'viewport']
  const body = prepareCourseElementEdits(project, surfaceId, null, 'text', { destination: 'document', width: 180, height: 90 })
  expect(body.diagnostics).toEqual([])
  expect(body.edits.some(edit => edit.type === 'instance.flowPlacement.set')).toBe(false)
  const first = prepareCourseElementEdits(project, surfaceId, null, 'text', { destination: 'paper', width: 180, height: 90 })
  expect(first.diagnostics).toEqual([])
  const changed = applyComponentOperation(project, captureComponentOperation(project, first.edits))
  expect(changed.instances[first.instanceIds[0]].flowPlacement).toEqual({ space: 'paper', plane: 'overlay' })
  const second = prepareCourseElementEdits(changed, surfaceId, null, 'text', { destination: 'paper', width: 180, height: 90 })
  expect(second.diagnostics).toEqual([])
  const again = applyComponentOperation(changed, captureComponentOperation(changed, second.edits))
  expect(overlaps(again.instances[first.instanceIds[0]].frame!, again.instances[second.instanceIds[0]].frame!)).toBe(false)
  expect(again.instances.body).toEqual(project.instances.body)
  expect(again.instances.viewport).toEqual(project.instances.viewport)
})

it('measures a title, table and chart composition once and assembles all identities in one canonical insert', async () => {
  const { project, surfaceId } = fixture()
  const html = '<h1>报告</h1><guoling-native>table inputs</guoling-native><guoling-native>chart inputs</guoling-native>'
  const titleStyle = { 'font-size': '32px', 'font-family': 'Arial', color: '#123456', 'line-height': '40px' }
  const root: HtmlAssemblyObject = { kind: 'group', label: '内容', sourcePath: [], frame: frame(0, 0, 1280, 720),
    style: {}, pseudoElements: {}, children: [
      { ...declaration({}, frame(30, 20, 600, 60)), kind: 'text', label: '报告', sourcePath: [0], style: titleStyle,
        content: { kind: 'element', tagName: 'h1', attributes: {}, style: titleStyle, pseudoElements: {}, children: [{ kind: 'text', text: '报告' }] } },
      { ...declaration({ nativeType: 'table', inputs: { table } }, frame(30, 110, 580, 300)), sourcePath: [1] },
      { ...declaration({ nativeType: 'chart', inputs: { chart } }, frame(650, 110, 580, 300)), sourcePath: [2] },
    ], decorations: [], sourceRegions: [] }
  const assembly: HtmlAssembly = { viewport: { width: 1280, height: 720 }, root, diagnostics: [], source: { html } }
  const measure = vi.fn(async () => assembly)
  let id = 0
  const service = new ContentApplyService({ session: { project: () => project, dispatch: vi.fn() }, measure,
    compilation: { compile: vi.fn() }, createId: () => `measured-${++id}` })
  const plan = await service.plan({ intent: 'insert', target: { kind: 'container', container: { kind: 'instance', instanceId: surfaceId } }, source: { kind: 'html', html } })
  expect(measure).toHaveBeenCalledTimes(1)
  const inserts = plan.command.edits.flatMap(edit => edit.type === 'instance.insert' ? [edit] : [])
  expect(inserts).toHaveLength(1)
  const inserted = inserts[0].instances
  for (const kind of ['text', 'table', 'chart']) expect(inserted.some(value => value.definitionId === `guoling.${kind}`)).toBe(true)
  expect(inserted.every((value: ComponentInstance) => Boolean(value.id))).toBe(true)
  expect(plan.insertedIds).toEqual(expect.arrayContaining(inserted.map(value => value.id)))
  const changed = applyComponentOperation(project, plan.command)
  expect(professional('chart', inserted.find(value => value.definitionId === 'guoling.chart')!.data)).toMatchObject({ categories: ['上午', '下午'] })
  expect(changed.instances.manual).toBeUndefined()
})

it('reports missing business data as an editable author example without persisting receipt metadata', async () => {
  const { project, surfaceId } = fixture()
  const source = parseContentObjectSource({ kind: 'objects', objects: [{ builtinKey: 'guoling.chart' },
    { builtinKey: 'guoling.formula', inputs: { text: 'a+b' } }] })
  expect(source.objects[0].authoringExample).toBe('chart')
  expect(source.objects[1]).not.toHaveProperty('authoringExample')
  const service = new ContentApplyService({ session: { project: () => project, dispatch: vi.fn() },
    compilation: { compile: vi.fn() }, measure: vi.fn() })
  const plan = await service.plan({ intent: 'insert', target: { kind: 'container', container: { kind: 'instance', instanceId: surfaceId } }, source })
  expect(plan.diagnostics).toContainEqual(expect.objectContaining({ code: 'authoring-example', instanceId: plan.insertedIds[0] }))
  const changed = applyComponentOperation(project, plan.command)
  for (const id of plan.insertedIds) expect(changed.instances[id]).not.toHaveProperty('authoringExample')
})
