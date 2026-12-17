// @vitest-environment node
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation, checkComponentExpectations } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { resolveComponentPresentation, type WorkbookProgram } from '../../src/shared/contracts/component-platform/project'
import { projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'

function example() {
  const project = createBlankCourseProjectV10()
  const page = project.instances[project.rootIds[0]]
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  const asset = project.assets.source = { id: 'source', path: 'workbooks/report.xlsx', workbookVersion: 'one' }
  const view = { assetId: 'source', sheet: '实报', range: 'A1:B3' }
  const link: WorkbookProgram = { ...view, input: 'B1', read: ['A1'], values: JSON.stringify({
    name: '实报', input: 'B1', minimum: 1, maximum: 2, original: 1, cells: { A1: .65 }, columns: { B3: ['已成行','已成行'] },
  }) }
  const trip = project.instances.trip = { id: 'trip', definitionId: WEB_DEFINITION.id, authoring: { workbookProgram: link },
    data: { html: '<!doctype html><html><head></head><body>首稿</body></html>' } }
  project.instances.sheet = { id: 'sheet', definitionId: WEB_DEFINITION.id, authoring: { workbook: view }, data: { html: '<td>65%</td>' } }
  page.childIds = ['sheet', 'trip']
  return { project, trip, page, view, asset }
}

it('a presentation style or copy cannot fork a workbook or retain stale open values in delivery', async () => {
  const { project, trip, page } = example()
  const prior = { ...trip.authoring.workbookProgram, values: '{"secret":"上期已关闭的读数"}' }
  page.container!.presentation = { states: [{ id: 'step', title: '解释', overrides: {
    trip: { data: { html: '<main>本步说明</main>' }, authoring: { workbookProgram: prior, records: {} } },
    sheet: { data: { html: '<td>旧表格</td>' } },
  } }] }
  const step = resolveComponentPresentation(project, page.id, 'step')
  expect(projectWorkbookRuntime(step.instances.trip).data).toMatchObject({ html: expect.stringContaining('已成行') })
  const { payload } = await buildPublishedCourseV4({ project, assetBytes: { source: new TextEncoder().encode('完整原件') } })
  const text = JSON.stringify(payload)
  expect(text).not.toMatch(/上期已关闭的读数|旧表格|report.xlsx|workbookVersion|workbookProgram|完整原件/)
  expect(payload.assets).toEqual({})
  expect(text).toContain('本步说明')
  expect(text).toContain('已成行')
  expect(trip.data.html).not.toContain('workbook')
})

it('concurrent addition of a reader requires a fresh calculation, unrelated human edits survive', () => {
  const { project, asset, page } = example()
  const operation = captureComponentOperation(project, [{ type: 'asset.replace', asset: { ...asset, workbookVersion: 'two' },
    bytes: Uint8Array.of(2), expectedBytes: Uint8Array.of(1) }])
  page.name = '人刚刚改的标题'
  expect(() => checkComponentExpectations(project, operation)).not.toThrow()
  project.instances.extra = { ...project.instances.sheet, id: 'extra' }
  page.childIds!.push('extra')
  expect(() => checkComponentExpectations(project, operation)).toThrow()
})
