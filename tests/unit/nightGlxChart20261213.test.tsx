import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { chartDataSchema, createChartData, type ChartData } from '../../src/components/chart/data'
import { editChartData } from '../../src/components/chart/edit'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { prepareCourseElementEdits } from '../../src/core/course/courseElementInsertion'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { applyComponentOperation, captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { courseInstanceConversionEdits } from '../../src/core/tools/courseInstanceEdits'
import { ChartProperties } from '../../src/renderer/ui/properties/ChartProperties'
import { createChartPropertiesCommands } from '../../src/renderer/ui/properties/chartPropertiesCommands'
import { buildNativeChartView } from '../../src/shared/nativeChartView'

afterEach(cleanup)

it('keeps the two table columns distinguishable in the chart and legend through save and reopen, with one undo', async () => {
  const blank = createBlankCourseProjectV10(), surfaceId = blank.rootIds[0]
  const inserted = prepareCourseElementEdits(blank, surfaceId, null, 'table', { table: {
    headerRowCount: 1, rows: [['月份', '计划', '完成'], ['一月', '20', '40'], ['二月', '35', '18']],
  } })
  const instanceId = inserted.instanceIds[0], project = applyComponentOperation(blank, captureComponentOperation(blank, inserted.edits))
  const model = { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
  const edits = courseInstanceConversionEdits(model, { kind: 'course-instance', surfaceId, instanceId },
    { to: 'chart', chartType: 'line', title: '对比' })
  const driver = new CourseV10Driver(), saved: Uint8Array[] = []
  const identity = { documentId: 'chart', epoch: 'one' }
  const session = await DocumentSession.create({ ...identity, model, binding: { kind: 'untitled', suggestedName: 'chart.glx' } }, driver, {
    async append() {}, async save(input) { saved.push(input.bytes); return { kind: 'file', path: 'chart.glx', bindingVersion: 1, version: null } },
  })
  expect((await session.execute({ ...identity, baseRevision: session.read().revision, actor: 'agent', operationId: 'convert',
    mutation: { type: 'command', command: captureComponentOperation(project, edits) } })).status).toBe('applied')
  await session.save({ kind: 'file', path: 'chart.glx', bindingVersion: 1, version: null })
  const reopened = driver.load(saved[0])
  if (reopened.kind !== 'course-v10') throw new Error('Expected a course')
  const chart = chartDataSchema.parse(reopened.project.instances[instanceId].data)
  const view = buildNativeChartView(chart, { width: 600, height: 360 })
  expect(view.title).toBe('对比')
  expect(view.cartesianSeries?.map(s => [s.name, ...s.points.map(p => p.value)])).toEqual([['计划', 20, 35], ['完成', 40, 18]])
  expect(view.legend?.items.map(s => s.color)).toEqual(view.cartesianSeries?.map(s => s.color))
  expect(new Set(view.legend?.items.map(s => s.color)).size).toBe(2)
  expect((await session.execute({ ...identity, baseRevision: session.read().revision, actor: 'human', operationId: 'undo',
    mutation: { type: 'undo' } })).status).toBe('applied')
  const undone = session.read().model
  if (undone.kind !== 'course-v10') throw new Error('Expected a course')
  expect(undone.project.instances[instanceId]).toEqual(project.instances[instanceId])
})

it('avoids reusing a surviving series name and color after deletion, while preserving intentional colors', () => {
  const chart = createChartData()
  Object.assign(chart.series[0], { name: '系列 2', color: '#DC2626' })
  const commit = vi.fn((_next: ChartData) => null)
  render(<ChartProperties node={{ id: 'chart', type: 'chart', ...chart }} bindingKey="chart"
    commands={createChartPropertiesCommands(chart, commit, vi.fn())} />)
  fireEvent.click(screen.getByRole('button', { name: '添加系列' }))
  fireEvent.change(screen.getAllByLabelText(/ 在 甲 的值/)[1], { target: { value: '8' } })
  fireEvent.change(screen.getAllByLabelText(/ 在 乙 的值/)[1], { target: { value: '9' } })
  fireEvent.click(screen.getByRole('button', { name: '应用数据' }))
  const next = commit.mock.calls[0][0]
  expect(next.series[0]).toEqual(chart.series[0])
  expect.soft(next.series[1].name).not.toBe(next.series[0].name)
  expect(next.series[1].color.toLowerCase()).not.toBe('#dc2626')
  const edited = editChartData(next, { type: 'table-data', categories: next.categories,
    series: next.series.map(s => ({ id: s.id, name: s.name, color: '#123456', values: [8, 9] })) })
  expect(edited.series.map(s => s.color)).toEqual(['#123456', '#123456'])
})

it('pastes a column into separate categories and applies both numbers together on blur', async () => {
  const user = userEvent.setup(), chart = createChartData()
  const commit = vi.fn((_next: ChartData) => null)
  render(<ChartProperties node={{ id: 'chart', type: 'chart', ...chart }} bindingKey="chart"
    commands={createChartPropertiesCommands(chart, commit, vi.fn())} />)
  const input = screen.getByLabelText('系列一 在 甲 的值')
  await user.clear(input)
  await user.paste('12\r\n34.5\r\n')
  await user.tab()
  expect(commit).toHaveBeenCalledTimes(1)
  expect(commit.mock.calls[0][0].series[0].points.map(p => p.value)).toEqual([12, 34.5])
})

it('reports a paste that would overflow without writing any cells, and retains blank values for correction', async () => {
  const user = userEvent.setup(), chart = createChartData()
  const commit = vi.fn((_next: ChartData) => null)
  render(<ChartProperties node={{ id: 'chart', type: 'chart', ...chart }} bindingKey="chart"
    commands={createChartPropertiesCommands(chart, commit, vi.fn())} />)
  const last = screen.getByLabelText('系列一 在 乙 的值')
  await user.click(last)
  await user.paste('10\t20\t30\n40\t50\t60')
  expect(screen.getByRole('alert')).toHaveTextContent(/1 个分类.*2 个系列/)
  expect(last).toHaveValue('35')
  await user.click(screen.getByRole('button', { name: '添加系列' }))
  const first = screen.getByLabelText('系列一 在 甲 的值')
  await user.click(first)
  await user.paste('-1.25\t5\n\t10')
  expect(first).toHaveValue('-1.25')
  expect(last).toHaveValue('')
  expect(screen.getByLabelText('系列 2 在 乙 的值')).toHaveValue('10')
  await user.click(last)
  expect(commit).not.toHaveBeenCalled()
  await user.paste('0')
  await user.tab()
  expect(commit).toHaveBeenCalledTimes(1)
  expect(commit.mock.calls[0][0].series.map(s => s.points.map(p => p.value))).toEqual([[-1.25, 0], [5, 10]])
})
