// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createTableData, TABLE_DEFINITION } from '../../src/components/table'
import { parseTableData, toNativeTableData } from '../../src/components/table/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { NativeTableProperties } from '../../src/renderer/ui/properties/NativeTableProperties'
import { discardPropertiesDrafts, PropertyDraftBoundary } from '../../src/renderer/ui/properties/PropertyControls'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const store = () => useEditorStore.getState()
afterEach(() => {
  cleanup()
  const id = store().courseView.activeDocumentId
  if (id) discardPropertiesDrafts(id)
  store().courseBridge.dispose()
})

async function mergeFromSecondCell() {
  const project = createBlankCourseProjectV10()
  const table = createTableData({ rows: 2, columns: 2 })
  table.rows[0]!.cells[0]!.text = '上句'
  table.rows[0]!.cells[1]!.text = '下句'
  project.definitions[TABLE_DEFINITION.id] = TABLE_DEFINITION
  project.instances.table = { id: 'table', definitionId: TABLE_DEFINITION.id, data: JSON.parse(JSON.stringify(table)),
    frame: { width: 400, height: 160, transform: [1, 0, 0, 1, 0, 0] } }
  testContainerInstance(project, 0).childIds.push('table')
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  store().selectNode('table')
  function Panel() {
    const current = usePropertiesAuthoringBinding({ onReplaceImage() {} })
    if (current.kind !== 'slide-native' || current.view.type !== 'table' || !current.commands.table) throw new Error('Missing table')
    return <PropertyDraftBoundary bindingKey={current.draftBindingKey} onStale={() => {}}>
      <NativeTableProperties node={current.view} bindingKey={current.draftBindingKey} commands={current.commands.table} />
    </PropertyDraftBoundary>
  }
  render(<Panel />)
  const field = screen.getByLabelText('单元格 第 1 行，第 2 列')
  act(() => { field.focus(); field.blur() })
  const click = async (element: HTMLElement) => act(async () => {
    fireEvent.click(element)
    await store().drainCourseDocument()
  })
  await click(screen.getByText('合并所选区域'))
  expect(screen.queryByLabelText('单元格 第 1 行，第 2 列')).toBeNull()
  const cells = () => toNativeTableData(parseTableData(host.model().project.instances.table!.data)).rows[0]!.cells
  return { cells, click }
}

it('styles the visible merge owner and restores the original selection after undoing the merge', async () => {
  const { cells, click } = await mergeFromSecondCell()
  const bold = () => within(screen.getByTestId('table-cell-style-editor')).getByText('加粗')
  await click(bold())
  expect(cells()[0]!.style?.bold).toBe(true)
  expect(cells()[1]!.style?.bold).toBeUndefined()
  await act(async () => { await store().courseBridge.undo(); await store().courseBridge.undo() })
  expect(screen.getByLabelText('单元格 第 1 行，第 2 列')).toHaveValue('下句')
  await click(bold())
  expect(cells()[0]!.style?.bold).toBeUndefined()
  expect(cells()[1]!.style?.bold).toBe(true)
})

it('keeps merged line breaks through editing, Tab and splitting', async () => {
  const { cells, click } = await mergeFromSecondCell()
  const field = screen.getByLabelText('单元格 第 1 行，第 1 列')
  expect(field).toHaveValue('上句\n下句')
  act(() => field.focus())
  await act(async () => {
    fireEvent.change(field, { target: { value: '上句\n下句！' } })
    await store().drainCourseDocument()
  })
  await act(async () => { fireEvent.keyDown(field, { key: 'Tab' }); await store().drainCourseDocument() })
  expect(screen.getByLabelText('单元格 第 2 行，第 1 列')).toHaveFocus()
  await click(screen.getByText(/拆分第 1 行/))
  expect(cells().map(cell => cell.text)).toEqual(['上句\n下句！', ''])
})
