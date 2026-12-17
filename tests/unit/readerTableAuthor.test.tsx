import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TABLE_DEFINITION } from '../../src/components/table/adapters'
import { createTableContentData } from '../../src/components/table/content'
import { parseTableData } from '../../src/components/table/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().courseBridge.dispose() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('shares the chosen reader cell between the properties panel, agent, history and saved GLX', async () => {
  const project = createBlankCourseProjectV10()
  const table = createTableContentData({ rows: [['理由', '', '']] })
  project.definitions[TABLE_DEFINITION.id] = TABLE_DEFINITION
  project.instances.table = { id: 'table', definitionId: TABLE_DEFINITION.id, data: JSON.parse(JSON.stringify(table)),
    frame: { width: 540, height: 120, transform: [1, 0, 0, 1, 50, 40] } }
  testContainerInstance(project, 0).childIds.push('table')
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  store().selectNode('table')
  render(<Inspector />)
  const choose = (column: number) => act(() => {
    const field = screen.getByLabelText(`单元格 第 1 行，第 ${column} 列`)
    field.focus()
    field.blur()
  })
  const toggle = () => screen.getByLabelText('允许读者填写此格')
  choose(1)
  expect(toggle()).toBeDisabled()
  choose(2)
  await act(async () => { fireEvent.click(toggle()); await store().drainCourseDocument() })
  expect(toggle()).toBeChecked()
  expect(parseTableData(host.model().project.instances.table.data).rows[0].cells[1].readerFill).toBe(true)
  await act(async () => { await store().courseBridge.undo() })
  expect(toggle()).not.toBeChecked()
  const documentId = host.first.documentId, gateway = new DocumentToolGateway(host.registry, [host.driver], () => crypto.randomUUID())
  const target = { kind: 'course-instance' as const, surfaceId: project.rootIds[0], instanceId: 'table' }
  await gateway.beginRun({ runId: 'fill', actor: 'agent', documents: [{ documentId, writable: [target] }] })
  const handle = await gateway.issueTarget('fill', documentId, target)
  await act(async () => {
    const result = await gateway.execute('fill', crypto.randomUUID(), { name: 'object.author', input: { target: handle,
      change: { kind: 'table', edit: { kind: 'reader-fill', cellId: table.rows[0].cells[1].id, enabled: true } } } })
    expect(result).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    await host.api.save(documentId, 'reader.glx')
  })
  const reopened = await host.driver.load(host.disk.get('reader.glx')!)
  if (reopened.kind !== 'course-v10') throw new Error('Expected GLX')
  expect(parseTableData(reopened.project.instances.table.data).rows[0].cells.map(cell => cell.readerFill)).toEqual([undefined, true, undefined])
  expect(toggle()).toBeChecked()
  await act(async () => { fireEvent.click(toggle()); await store().drainCourseDocument() })
  expect(parseTableData(host.model().project.instances.table.data).rows[0].cells[1].readerFill).toBeUndefined()
})
