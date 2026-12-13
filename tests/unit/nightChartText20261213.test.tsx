import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CHART_DEFINITION, createChartData, renderChart } from '../../src/components/chart'
import { replaceChartTableData } from '../../src/components/chart/contentOperations'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import type { SlideContentEdit } from '../../src/renderer/store/slices/slideAuthoringSlice'
import { useSlideNativeTextEditor } from '../../src/renderer/ui/workspaces/useSlideNativeTextEditor'
import { testContainerInstance } from '../helpers/glxWorkFixture'

afterEach(cleanup)

function editAt(x: number, y: number) {
  const categories = Array.from({ length: 8 }, (_, i) => ({ label: `第${i + 1}组` }))
  const data = replaceChartTableData(createChartData(), { categories, series: [
    { name: '计划', values: categories.map((_, i) => i + 3) },
    { name: '完成', values: categories.map((_, i) => i + 2) },
  ] })
  data.style.legendPosition = 'right'
  if (data.chartType === 'bar') data.style.barDirection = 'horizontal'
  const project = createBlankCourseProjectV10()
  project.definitions[CHART_DEFINITION.id] = CHART_DEFINITION
  project.instances.chart = { id: 'chart', definitionId: CHART_DEFINITION.id, data: JSON.parse(JSON.stringify(data)),
    frame: { width: 640, height: 260, transform: [1, 0, 0, 1, 0, 0] } }
  testContainerInstance(project, 0).childIds.push('chart')
  const host = renderChart(document, data, 640, 260, 'chart')
  // jsdom provides no SVG text layout. These bounds are from Chrome with Noto Sans SC at 100%.
  function measure(selector: string, bounds: DOMRect[]) {
    const labels = host.querySelectorAll<SVGTextElement>(selector)
    bounds.forEach((rect, index) => Object.defineProperties(labels[index], {
      getBoundingClientRect: { value: () => rect }, getBBox: { value: () => rect },
      getCTM: { value: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) },
    }))
  }
  measure('text[data-chart-series-id]', [new DOMRect(547, 30, 30, 20), new DOMRect(547, 50, 30, 20)])
  measure('text[data-chart-category-id]', [new DOMRect(13.67, 32, 40.32, 21), new DOMRect(13.67, 55.5, 40.32, 21)])
  const selected = vi.fn()
  const { result } = renderHook(() => useSlideNativeTextEditor({ project, surfaceId: project.rootIds[0], edit: null,
    begin: () => ({} as SlideContentEdit), update() {}, commit: async () => {}, cancel() {}, undo() {}, redo() {},
    report() {}, onSelectField: selected, host: () => host }, 'doc:slide'))
  act(() => { expect(result.current.begin('chart', { x, y }, { x, y })).toBe(true) })
  return selected.mock.calls[0][0]
}

it('edits the actual second legend even inside the first legend’s hit padding', () => {
  expect(editAt(560, 54)).toMatchObject({ dataPath: ['series', '1', 'name'], initialValue: '完成' })
})

it('chooses the nearer axis label in a gap shared by both hit regions', () => {
  expect(editAt(34, 55)).toMatchObject({ dataPath: ['categories', '1', 'label'], initialValue: '第2组' })
})

it('keeps document order when both legend boxes contain the pointer', () => {
  expect(editAt(560, 50)).toMatchObject({ dataPath: ['series', '0', 'name'], initialValue: '计划' })
})
