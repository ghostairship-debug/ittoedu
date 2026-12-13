// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TEXT_DEFINITION, createTextData } from '../../src/components/text'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { SlideWorkspaceConnector } from '../../src/renderer/ui/workspaces/SlideWorkspaceConnector'
import { SpatialWorkspaceConnector } from '../../src/renderer/ui/workspaces/SpatialWorkspaceConnector'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { setRootContainers } from '../helpers/glxWorkFixture'

// Keep both connectors, the native editor, bridge, store and writer. Supply
// the paint hit and mounted-world callbacks that jsdom cannot produce.
const state = useEditorStore.getState
const runtime = {
  world: { authorSpots: () => [], subscribeAuthorSpots: () => () => {}, assetUrl: () => undefined },
  navigation: { editorPort: () => undefined, changed() {} },
  registerCamera: () => () => {}, setPlaying() {}, onElement() {}, onTargetElement() {},
  renderInstance: () => null, selectInstances: (ids: string[]) => state().courseKernel.selectInstances(ids),
}
vi.mock('../../src/renderer/components/CourseV10RuntimeView', () => ({
  useCourseV10Runtime: () => {
    const current = state().courseBridge.captureOwnedTarget()
    return { ...runtime, ...current, selectedInstanceIds: current.instanceIds }
  },
}))
vi.mock('../../src/renderer/components/componentAuthorHit', async original => ({
  ...await original<typeof import('../../src/renderer/components/componentAuthorHit')>(),
  visibleComponentAuthorHit: async () => ({ instanceId: 'text', authorKey: null }),
}))
vi.mock('../../src/renderer/workbench/NativeSelectionContext', () => ({ NativeSelectionContext: () => null }))
vi.mock('../../src/renderer/ui/properties/PropertiesContextAdapter', () => ({ usePropertiesContext: () => ({ kind: 'empty-surface' }) }))
vi.mock('../../src/renderer/ui/workspaces/useComponentAuthorInteraction', () => ({
  useComponentAuthorInteraction: () => ({ editor: null, fieldIsCurrent: () => false, selectNativeField() {} }),
}))

const restores: (() => void)[] = []
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1 })
  for (const [owner, key, value] of [
    [HTMLElement.prototype, 'setPointerCapture', () => {}], [HTMLElement.prototype, 'releasePointerCapture', () => {}],
    [HTMLElement.prototype, 'hasPointerCapture', () => false], [Document.prototype, 'adoptedStyleSheets', []],
    [CSSStyleSheet.prototype, 'replaceSync', () => {}], [Range.prototype, 'getClientRects', () => []],
    [Range.prototype, 'getBoundingClientRect', () => new DOMRect()],
  ] as const) {
    const previous = Object.getOwnPropertyDescriptor(owner, key)
    Object.defineProperty(owner, key, { configurable: true, writable: true, value })
    restores.push(() => { if (previous) Object.defineProperty(owner, key, previous); else Reflect.deleteProperty(owner, key) })
  }
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(960)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(640)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 960, 640))
})
afterEach(() => {
  cleanup()
  state().courseBridge.dispose()
  restores.splice(0).forEach(restore => restore())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function mount(kind: 'slide' | 'spatial') {
  const project = createBlankCourseProjectV10()
  project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
  project.instances.text = { id: 'text', definitionId: TEXT_DEFINITION.id, data: JSON.parse(JSON.stringify(createTextData('正文'))),
    frame: { width: 200, height: 100, transform: [1, 0, 0, 1, 100, 60] } }
  setRootContainers(project, [{ id: 'page', kind, title: '页面', childIds: ['text'], designSize: { width: 960, height: 640 },
    ...(kind === 'spatial' ? { spatial: { home: { x: 0, y: 0, zoom: 1 }, frames: [] } } : {}) }])
  const clip = new Uint8Array(64 * 1024)
  project.assets.clip = { id: 'clip', kind: 'video', filename: 'clip.mp4', path: 'assets/clip.mp4', mimeType: 'video/mp4', byteLength: clip.length }
  const host = await createV10StoreHost(project, { assets: { clip }, components: {} }, false)
  await state().connectCourseDocuments(host.api)
  const bridge = state().courseBridge
  const owned = bridge.captureOwnedTarget()
  expect(bridge.captureTarget().resources.assets.clip).not.toBe(owned.resources.assets.clip)
  render(kind === 'slide' ? <SlideWorkspaceConnector onAddImage={() => {}} onAddVideo={() => {}} onSelectImageAsset={async () => null} />
    : <SpatialWorkspaceConnector />)
  const stage = kind === 'slide' ? screen.getByRole('main', { name: '画布' }) : screen.getByTestId('spatial-world-stage')
  const start = { clientX: 150, clientY: 90, button: kind === 'slide' ? 0 : 1 }
  const down = () => act(async () => { fireEvent.pointerDown(stage, start) })
  const up = (moved = false) => act(async () => {
    fireEvent.pointerUp(stage, moved ? { ...start, clientX: 175, clientY: 110 } : start)
  })
  function traceCopies() {
    const target = bridge.captureOwnedTarget()
    const clone = vi.spyOn(globalThis, 'structuredClone')
    return () => {
      const copies = clone.mock.calls.filter(([value]) => value === target.resources || value === target.resources.assets.clip || value === target.project).length
      clone.mockRestore()
      expect(copies).toBe(0)
    }
  }
  return { host, stage, start, down, up, traceCopies }
}

it('opens native text without moving it or cloning media, then commits one reversible drag', async () => {
  const { host, stage, start, down, up, traceCopies } = await mount('slide')
  const verify = traceCopies()
  await down(); await up(); await down(); await up()
  await act(async () => { fireEvent.doubleClick(stage, start) })
  expect(await screen.findByRole('textbox', { name: '正文编辑' })).toBeInTheDocument()
  verify()
  expect(host.first.readIdentity().revision).toBe(0)
  await act(async () => {
    state().updateSlideDataDraft(createTextData('新正文'))
    await state().commitSlideContentEdit()
  })
  expect(host.model().project.instances.text!.data).toEqual(createTextData('新正文'))
  const verifyDrag = traceCopies()
  await down()
  verifyDrag()
  await up(true)
  const position = () => host.model().project.instances.text!.frame!.transform.slice(4)
  await waitFor(() => expect(position()).toEqual([125, 80]))
  expect(host.first.read().undoDepth).toBe(2)
  await act(async () => { await state().courseBridge.undo() })
  expect(position()).toEqual([100, 60])
  expect(host.model().project.instances.text!.data).toEqual(createTextData('新正文'))
})

it('pans the spatial canvas without copying the project or its media', async () => {
  const { host, down, up, traceCopies } = await mount('spatial')
  const verify = traceCopies()
  await down(); await up(true)
  verify()
  expect(state().readSpatialView('page').camera.x).not.toBe(0)
  expect(host.first.readIdentity().revision).toBe(0)
})
