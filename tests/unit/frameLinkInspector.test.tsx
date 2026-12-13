// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { testContainerInstance } from '../helpers/glxWorkFixture'

const store = () => useEditorStore.getState()
afterEach(() => {
  cleanup()
  store().courseBridge.dispose()
})

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

async function openInspector() {
  const project = createBlankCourseProjectV10()
  const page = testContainerInstance(project, 0)
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  for (const [id, text, y] of [['anchor', '春天的声音', 60], ['caption', '副标题', 122]] as const) {
    page.childIds.push(id)
    project.instances[id] = { id, definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextComponentData(text))),
      frame: { width: 240, height: 50, transform: [1, 0, 0, 1, 100, y] } }
  }
  project.instances.caption.frameLink = { anchorId: 'anchor', relation: 'below', gap: 12 }
  page.container!.presentation = { states: [
    { id: 'inherited', title: '继承', overrides: {} },
    { id: 'placed', title: '另排', overrides: { caption: { frame: { width: 240, height: 50, transform: [1, 0, 0, 1, 400, 50] } } } },
  ] }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  store().selectNode('caption')
  render(<Inspector />)
  return host
}

it('shows the target and detaches a follower in place with one undoable edit', async () => {
  const host = await openInspector()
  const before = host.model().project.instances.caption
  expect(screen.getByText('跟随「春天的声音」 · 下方')).toBeVisible()
  expect(screen.getByText(/单独移动.*会解除关联/)).toBeVisible()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '解除关联' }))
    await store().drainCourseDocument()
  })
  const caption = host.model().project.instances.caption
  expect(caption.frameLink).toBeUndefined()
  expect(caption.frame).toEqual(before.frame)
  expect(screen.queryByText(/跟随「/)).toBeNull()
  await act(async () => { await store().courseBridge.undo() })
  expect(host.model().project.instances.caption.frameLink).toEqual(before.frameLink)
  expect(screen.getByText('跟随「春天的声音」 · 下方')).toBeVisible()
  act(() => store().selectNode('anchor'))
  expect(screen.queryByText(/跟随「/)).toBeNull()
})

it('distinguishes inherited and overridden placement without detaching the master link in a state', async () => {
  const host = await openInspector()
  const selectState = (id: string) => act(() => store().courseBridge.selectPresentationState(host.first.documentId, id))
  selectState('inherited')
  expect(screen.getByText(/单独移动只会覆盖当前状态/)).toBeVisible()
  expect(screen.queryByRole('button', { name: '解除关联' })).toBeNull()
  selectState('placed')
  expect(screen.getByText('母版跟随「春天的声音」 · 下方')).toBeVisible()
  expect(screen.getByText(/当前状态已单独定位/)).toBeVisible()
  expect(screen.queryByRole('button', { name: '解除关联' })).toBeNull()
})
