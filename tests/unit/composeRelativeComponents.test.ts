// @vitest-environment node
import { expect, it } from 'vitest'
import { planRelativeComponents } from '../../src/core/course/composeRelativeComponents'
import { planCourseElementInsertion } from '../../src/core/course/courseElementInsertPlan'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { setRootContainers } from '../helpers/glxWorkFixture'

it('keeps native siblings around a chart in group coordinates and preserves adjacent layers', () => {
  const source = createBlankCourseProjectV10(), surfaceId = source.rootIds[0]
  source.definitions.group = { id: 'group', role: 'content', implementation: { kind: 'builtin', key: 'guoling.group' } }
  source.instances[surfaceId].childIds = ['group']
  source.instances.group = { id: 'group', definitionId: 'group', data: {}, childIds: ['back', 'top'],
    frame: { width: 820, height: 520, transform: [1, 0, 0, 1, 180, 130] } }
  for (const id of ['back', 'top']) source.instances[id] = { id, definitionId: 'group', data: {}, childIds: [],
    frame: { width: 40, height: 40, transform: [1, 0, 0, 1, id === 'back' ? 0 : 750, 0] } }
  const chart = planCourseElementInsertion(source, { surfaceId, kind: 'chart',
    options: { container: { kind: 'instance', instanceId: 'group' }, index: 1, x: 60, y: 80, width: 460, height: 240,
      chart: { categories: [{ label: '周一' }], series: [{ name: '到课', values: [22] }] } } })
  const project = applyComponentOperation(source, captureComponentOperation(source, chart.edits))
  const anchorId = chart.instanceIds[0]
  const plan = planRelativeComponents(project, { surfaceId, instanceId: anchorId }, [
    { kind: 'shape', relation: 'behind', name: '底板', shapeType: 'rounded-rectangle', padding: 8,
      appearance: { fillColor: '#dbeafe', borderWidth: 0 } },
    { kind: 'shape', relation: 'front', name: '外框', appearance: { fillOpacity: 0 } },
    { kind: 'text', relation: 'below', gap: 12, text: '每日到课人数', appearance: { backgroundColor: '#ffeedd' } },
    { kind: 'table', relation: 'right', gap: 10, align: 'end', width: 160, height: 90, table: { rows: [['周一', '22']] } },
  ])
  expect(plan.diagnostics).toEqual([])
  const [base, border, label, table] = plan.instanceIds
  const next = applyComponentOperation(project, captureComponentOperation(project, plan.edits))
  expect(project.instances.group.childIds).toEqual(['back', anchorId, 'top'])
  expect(next.instances.group.childIds).toEqual(['back', base, anchorId, border, label, table, 'top'])
  expect(next.instances[surfaceId].childIds).toEqual(['group'])
  expect(next.instances[anchorId]).toEqual(project.instances[anchorId])
  expect(next.instances[base]).toMatchObject({ name: '底板', frameLink: { anchorId, relation: 'behind', padding: 8 },
    frame: { width: 476, height: 256, transform: [1, 0, 0, 1, 52, 72] },
    data: { shapeType: 'rounded-rectangle', style: { fillColor: '#dbeafe', borderWidth: 0 } } })
  expect(next.instances[border]).toMatchObject({ name: '外框', frame: project.instances[anchorId].frame,
    data: { style: { fillOpacity: 0 } } })
  expect(next.instances[label]).toMatchObject({ frameLink: { anchorId, relation: 'below', gap: 12, align: 'stretch' },
    frame: { width: 460, height: 70, transform: [1, 0, 0, 1, 60, 332] },
    data: { content: { inlines: [{ text: '每日到课人数' }] }, appearance: { backgroundOpacity: 1 } } })
  expect(next.instances[table]).toMatchObject({ frame: { width: 160, height: 90, transform: [1, 0, 0, 1, 530, 230] },
    data: { rows: [{ cells: [{ text: '周一' }, { text: '22' }] }] } })
})

it('reports overlapping captions and respects explicit widths and side alignment', () => {
  const source = createBlankCourseProjectV10(), surfaceId = source.rootIds[0]
  const shape = planCourseElementInsertion(source, { surfaceId, kind: 'shape', options: { x: 40, y: 130, width: 300 } })
  const current = applyComponentOperation(source, captureComponentOperation(source, shape.edits))
  const plan = planRelativeComponents(current, { surfaceId, instanceId: shape.instanceIds[0] }, [
    { kind: 'text', relation: 'above', width: 120, text: '起点' },
    { kind: 'text', relation: 'above', width: 120, align: 'end', text: '终点' },
    { kind: 'text', relation: 'above', width: 100, gap: 15, text: '起点注释' },
  ])
  expect(plan.diagnostics).toMatchObject([{ code: 'insertion-overlap', message: expect.stringContaining('第 1 项和第 3 项') }])
  const next = applyComponentOperation(current, captureComponentOperation(current, plan.edits))
  expect(next.instances[plan.instanceIds[0]].frame).toEqual({ width: 120, height: 70, transform: [1, 0, 0, 1, 40, 60] })
  expect(next.instances[plan.instanceIds[1]].frame?.transform).toEqual([1, 0, 0, 1, 220, 60])
})

it('leaves the Flow reading list and paper overlays untouched', () => {
  const source = createBlankCourseProjectV10(), surfaceId = 'article'
  setRootContainers(source, [{ id: surfaceId, kind: 'flow', title: '正文', childIds: [],
    flow: { layout: { readingWidth: 720, wideContentWidth: 900 } } }])
  const paragraph = planCourseElementInsertion(source, { surfaceId, kind: 'text', options: { text: '正文' } })
  const project = applyComponentOperation(source, captureComponentOperation(source, paragraph.edits))
  const target = { surfaceId, instanceId: paragraph.instanceIds[0] }
  expect(() => planRelativeComponents(project, target, [{ kind: 'shape', relation: 'behind' }])).toThrow('Flow 正文')
  const paper = planCourseElementInsertion(project, { surfaceId, kind: 'shape', options: { destination: 'paper', x: 10, y: 130 } })
  const current = applyComponentOperation(project, captureComponentOperation(project, paper.edits))
  expect(() => planRelativeComponents(current, { surfaceId, instanceId: paper.instanceIds[0] },
    [{ kind: 'text', relation: 'above', text: '注释' }])).toThrow('纸面浮层')
  expect(current.instances[surfaceId].childIds).toEqual([target.instanceId, paper.instanceIds[0]])
})
