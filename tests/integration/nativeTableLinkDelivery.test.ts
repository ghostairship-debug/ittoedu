import { expect, it } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { tableEdit } from '../../src/components/table/adapters'
import { parseTableData, tableCellContent } from '../../src/components/table/data'
import { textComponentDataSchema } from '../../src/components/text/data'
import { planCourseElementInsertion } from '../../src/core/course/courseElementInsertPlan'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planTableLinkInsertion } from '../../src/core/course/insertTableLink'
import { buildPublishedCourseV3 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import type { ComponentInstance } from '../../src/shared/contracts/component-platform/project'
import { plainDocumentText } from '../../src/shared/document/content'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

it('delivers the edited table, bar chart and readout together without rewriting matching independent text', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10('报名人数'))
  try {
    const project = () => host.model().project
    const surfaceId = project().rootIds[0]
    const insert = async (plan: ReturnType<typeof planCourseElementInsertion>) => {
      await host.bridge.edit(plan.edits)
      return plan.instanceIds[0]
    }
    const tableId = await insert(planCourseElementInsertion(project(), { surfaceId, kind: 'table',
      options: { table: { headerRowCount: 1, rows: [['班级', '人数'], ['甲班', '35'], ['乙班', '42']] } } }))
    const table = parseTableData(project().instances[tableId].data)
    const cellId = table.rows[2].cells[1].id
    const chartId = await insert(planTableLinkInsertion(project(), surfaceId, tableId, {
      kind: 'chart', categoryColumnId: table.columns[0].id, valueColumnId: table.columns[1].id,
    }))
    const readoutId = await insert(planTableLinkInsertion(project(), surfaceId, tableId, { kind: 'readout', cellId }))
    const independentId = await insert(planCourseElementInsertion(project(), { surfaceId, kind: 'text', options: { text: '42' } }))

    const check = (instances: Record<string, Pick<ComponentInstance, 'childIds' | 'data'>>, count: number) => {
      expect(instances[surfaceId].childIds).toEqual(expect.arrayContaining([tableId, chartId, readoutId, independentId]))
      const cell = parseTableData(instances[tableId].data).rows[2].cells[1]
      expect(plainDocumentText(tableCellContent(cell))).toBe(String(count))
      const chart = chartDataSchema.parse(instances[chartId].data)
      expect(chart.chartType).toBe('bar')
      expect(chart.categories.map(category => category.label)).toEqual(['甲班', '乙班'])
      expect(chart.series[0].points.map(point => point.value)).toEqual([35, count])
      const text = (id: string) => plainDocumentText(textComponentDataSchema.parse(instances[id].data).content)
      expect(text(readoutId)).toBe(String(count))
      expect(text(independentId)).toBe('42')
    }
    check(project().instances, 42)
    const before = host.first.read().undoDepth
    await host.bridge.edit([tableEdit(tableId, table, { kind: 'cell-text', cellId, text: '43' })])
    expect(host.first.read().undoDepth).toBe(before + 1)
    check(project().instances, 43)
    await host.bridge.undo()
    check(project().instances, 42)
    await host.bridge.redo()
    check(project().instances, 43)

    await host.api.save(host.first.documentId, '报名人数.glx')
    const reopened = await host.driver.load(host.disk.get('报名人数.glx')!)
    if (reopened.kind !== 'course-v10') throw new Error('Expected a GLX course')
    check(reopened.project.instances, 43)
    expect(reopened.project.instances[readoutId].tableLink).toEqual({ kind: 'readout', tableId, cellId })
    expect(reopened.project.instances[chartId].tableLink).toEqual(project().instances[chartId].tableLink)
    const { payload } = await buildPublishedCourseV3({ project: reopened.project,
      assetBytes: reopened.resources.assets, componentFiles: reopened.resources.components })
    check(payload.instances, 43)
  } finally { host.bridge.dispose() }
})
