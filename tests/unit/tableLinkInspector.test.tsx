// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { chartDataSchema } from '../../src/components/chart/data'
import { TABLE_DEFINITION } from '../../src/components/table/adapters'
import { createTableContentData } from '../../src/components/table/content'
import { textComponentDataSchema } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { flushPropertiesDrafts } from '../../src/renderer/ui/properties/PropertyControls'
import { plainDocumentText } from '../../src/shared/document/content'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().courseBridge.dispose() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

const select = (id: string) => act(() => store().selectNode(id))
const click = (name: string) => act(async () => {
  fireEvent.click(screen.getByRole('button', { name }))
  await store().drainCourseDocument()
})
async function change(label: string, value: string) {
  const field = screen.getByLabelText(label)
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value } })
  await act(async () => { fireEvent.blur(field); await store().drainCourseDocument() })
}

async function openLinkedChart() {
  const project = createBlankCourseProjectV10(), page = testContainerInstance(project, 0)
  const data = createTableContentData({ rows: [['班级', '人数', '分数'], ['甲', '24', '86'], ['乙', '30', '92']], headerRowCount: 1 })
  project.definitions[TABLE_DEFINITION.id] = TABLE_DEFINITION
  project.instances.table = { id: 'table', name: '本周统计', definitionId: TABLE_DEFINITION.id, data: JSON.parse(JSON.stringify(data)),
    frame: { width: 540, height: 120, transform: [1, 0, 0, 1, 50, 40] } }
  page.childIds.push('table')
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  store().selectNode('table')
  render(<Inspector />)
  fireEvent.change(screen.getByLabelText('柱图数值列'), { target: { value: data.columns[2]!.id } })
  await click('生成柱图')
  const chart = store().courseView.selectedInstanceId!
  return { chart, data, host, page }
}

it('restores a rejected paste to the last accepted cell value on blur and fails a rejected save flush', async () => {
  const { host, chart } = await openLinkedChart()
  select('table')
  const label = '单元格 第 2 行，第 3 列'
  await change(label, 'abc')
  expect(screen.getByLabelText(label)).toHaveValue('86')
  expect(store().errorMessage).toContain('有效数字')
  expect(chartDataSchema.parse(host.model().project.instances[chart]!.data).series[0]!.points[0]!.value).toBe(86)

  const field = screen.getByLabelText(label)
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value: 'xyz' } })
  await act(async () => { expect(await flushPropertiesDrafts(host.first.documentId)).toBe(false) })
  expect(field).toHaveValue('86')
  await change(label, '91')
  expect(chartDataSchema.parse(host.model().project.instances[chart]!.data).series[0]!.points[0]!.value).toBe(91)
})

it('inserts linked siblings, updates their values from the table without losing edits, and detaches in place', async () => {
  const { chart, data, host, page } = await openLinkedChart()
  expect(screen.getByText('「本周统计」第 3 列')).toBeVisible()
  expect(screen.getByLabelText('分数 在 甲 的值')).toHaveAttribute('readonly')
  await change('图表标题', '本周得分')
  await change('分类 1 标签', '甲班')

  select('table')
  expect(screen.getByRole('button', { name: '生成读数' })).toBeDisabled()
  const cell = '单元格 第 2 行，第 3 列'
  fireEvent.focus(screen.getByLabelText(cell))
  fireEvent.blur(screen.getByLabelText(cell))
  await click('生成读数')
  const readout = store().courseView.selectedInstanceId!
  expect(screen.getByText('「本周统计」第 2 行，第 3 列')).toBeVisible()
  expect(screen.queryByLabelText('文字内容')).toBeNull()
  await click('加粗')
  expect(host.model().project.instances.table.data).toEqual(data)
  select('table')
  await change(cell, '95')
  await act(async () => { await host.api.save(host.first.documentId, 'linked.glx') })
  const saved = await host.driver.load(host.disk.get('linked.glx')!)
  if (saved.kind !== 'course-v10') throw new Error('Expected a course')
  expect(saved.project.instances[page.id]!.childIds).toEqual(expect.arrayContaining(['table', chart, readout]))
  const instances = saved.project.instances
  expect(instances[chart]!.tableLink).toMatchObject({ kind: 'chart', tableId: 'table' })
  expect(chartDataSchema.parse(instances[chart]!.data)).toMatchObject({ chartType: 'bar', title: '本周得分',
    categories: [{ label: '甲班' }, { label: '乙' }], series: [{ points: [{ value: 95 }, { value: 92 }] }] })
  expect(instances[readout]!.tableLink).toEqual({ kind: 'readout', tableId: 'table', cellId: data.rows[1]!.cells[2]!.id })
  const text = textComponentDataSchema.parse(instances[readout]!.data)
  expect(plainDocumentText(text.content)).toBe('95')
  expect(text.appearance.bold).toBe(true)

  select(chart)
  await click('解除关联')
  expect(screen.getByLabelText('分数 在 甲班 的值')).not.toHaveAttribute('readonly')
  select(readout)
  await click('解除关联')
  expect(screen.getByLabelText('文字内容')).toHaveValue('95')
  await act(async () => { await store().courseBridge.undo() })
  select('table')
  await change(cell, '99')
  const current = host.model().project.instances
  expect(chartDataSchema.parse(current[chart]!.data).series[0]!.points[0]!.value).toBe(95)
  expect(plainDocumentText(textComponentDataSchema.parse(current[readout]!.data).content)).toBe('99')
})
