import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { BottomSceneNavigator } from '../../src/renderer/ui/BottomSceneNavigator'
import { SceneThumbnail } from '../../src/renderer/ui/SceneThumbnail'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { appendRootContainers } from '../helpers/glxWorkFixture'
import { nestedFlowSizingFixture } from '../helpers/nestedFlowSizingFixture'

vi.mock('../../src/renderer/ui/SceneThumbnail', () => ({ SceneThumbnail: vi.fn(() => null) }))
const store = () => useEditorStore.getState()
afterEach(() => { cleanup(); store().courseBridge.dispose() })

it('keeps the current container marked when entering it clears the object selection', async () => {
  const host = await createV10StoreHost(nestedFlowSizingFixture(), undefined, false)
  await store().connectCourseDocuments(host.api)
  const documentId = store().courseView.activeDocumentId!
  render(<BottomSceneNavigator documentId={documentId} />)
  const child = screen.getByRole('button', { name: '容器 · 随宽重排的阅读区域' })
  await act(async () => { fireEvent.click(child) })
  expect(store().courseView).toMatchObject({ editingContainerId: 'child', selectedInstanceId: null })
  expect(child).toHaveAttribute('aria-current', 'location')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^页面 1/ })) })
  expect(child).not.toHaveAttribute('aria-current')
  expect(host.first.read().undoDepth).toBe(0)
})

it('does not re-render slide thumbnails on spatial pan and zoom, but follows the chosen camera', async () => {
  const project = createBlankCourseProjectV10()
  for (let i = 2; i <= 24; i++) appendRootContainers(project, { id: 'page' + i, kind: 'slide', title: '页面' + i, childIds: [] })
  appendRootContainers(project, { id: 'map', kind: 'spatial', title: '地图', childIds: [],
    spatial: { home: { x: 0, y: 0, zoom: 1 }, frames: [{ id: 'detail', title: '局部', pose: { x: 55, y: 20, zoom: 2 } }] } })
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  const documentId = store().courseView.activeDocumentId!
  store().courseBridge.selectSurface(documentId, 'map')
  render(<BottomSceneNavigator documentId={documentId} />)
  const card = within(screen.getByTestId('bottom-page-map'))
  const camera = card.getByRole('button', { name: '镜头 · 局部' })
  expect(camera).not.toHaveAttribute('aria-current')
  act(() => store().setSpatialActiveCameraFrameId('detail'))
  expect(camera).toHaveAttribute('aria-current', 'location')
  expect(card.getByRole('button', { name: '镜头操作' })).toBeEnabled()
  vi.mocked(SceneThumbnail).mockClear()
  for (let x = 1; x <= 3; x++) act(() => store().setSpatialSessionCamera({ x, y: 10, zoom: 1 + x / 10 }))
  expect(SceneThumbnail).not.toHaveBeenCalled()
  expect(camera).toHaveAttribute('aria-current', 'location')
})
