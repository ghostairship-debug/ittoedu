import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import { SHAPE_DEFINITION, defaultShapeData } from '../../src/components/shape'
import { TEXT_DEFINITION, createTextData } from '../../src/components/text'
import { ComponentNavigationOwner } from '../../src/renderer/components/ComponentNavigationOwner'
import { FlowWorkspace } from '../../src/renderer/ui/FlowWorkspace'

const probe = vi.hoisted(() => ({ state: {} as Record<string, unknown>, runtime: {} as Record<string, unknown> }))
vi.mock('../../src/renderer/store/editorStore', () => ({ selectActiveSlideContentEdit: () => null,
  useEditorStore: Object.assign((select: (state: typeof probe.state) => unknown) => select(probe.state), { getState: () => probe.state }) }))
vi.mock('../../src/renderer/components/CourseV10RuntimeView', () => ({ useCourseV10Runtime: () => probe.runtime }))
vi.mock('../../src/renderer/ui/useAssetObjectUrls', () => ({ useAssetObjectUrls: () => ({}) }))
vi.mock('../../src/renderer/ui/workspaces/useComponentAuthorInteraction', () => ({
  useComponentAuthorInteraction: () => ({ editor: null, pointerFromElement: () => false }),
}))
vi.mock('../../src/renderer/workbench/NativeSelectionContext', () => ({ NativeSelectionContext: () => null }))
vi.mock('../../src/renderer/document', async () => {
  const React = await import('react')
  return { SharedDocumentEditor: React.forwardRef((props: { onLayoutMount(element: HTMLElement | null): void }, ref) => {
    React.useImperativeHandle(ref, () => ({ drain: async () => ({ ready: true, diagnostics: [] }),
      flush: () => ({ ready: true, diagnostics: [] }), paintProjection: (paint: () => void) => paint() }))
    return <div ref={props.onLayoutMount} className="ProseMirror"><p data-flow-block-id="paragraph">正文</p></div>
  }) }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('resizes a Flow overlay without copying unrelated media at pointer down and retains one undoable edit', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('PointerEvent', MouseEvent)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
  const clip = new Uint8Array(8 * 1024 * 1024)
  const initial = createTestProjectFromLegacy({ schemaVersion: 10, id: 'flow-gesture', revision: 0, title: '讲义',
    definitions: { [TEXT_DEFINITION.id]: TEXT_DEFINITION, [SHAPE_DEFINITION.id]: SHAPE_DEFINITION },
    instances: {
      paragraph: { id: 'paragraph', definitionId: TEXT_DEFINITION.id, data: createTextData('正文') },
      shape: { id: 'shape', definitionId: SHAPE_DEFINITION.id, data: defaultShapeData(),
        frame: { width: 100, height: 80, transform: [1, 0, 0, 1, 15, 30] }, flowPlacement: { space: 'paper', plane: 'overlay' } },
    }, surfaces: [{ id: 'flow', kind: 'flow', title: '正文', childIds: ['paragraph', 'shape'] }],
    global: { underlay: [], overlay: [] }, assets: {} })
  initial.assets.clip = { id: 'clip', kind: 'video', filename: 'clip.mp4', path: 'assets/clip.mp4', mimeType: 'video/mp4', byteLength: clip.length }
  const h = await createV10StoreHost(initial, { assets: { clip }, components: {} })
  const target = h.bridge.captureOwnedTarget(h.first.documentId)
  const navigation = new ComponentNavigationOwner({ project: () => target.project, surfaceId: () => 'flow', select: () => true })
  probe.state = { courseBridge: h.bridge, courseKernel: h.kernel, courseView: h.bridge.read(), editingScope: 'scene',
    flowDocumentDrafts: {}, setFlowDocumentDraft() {}, setFlowContextSelection() {}, slideContentEdit: null, commitSlideContentEdit: async () => {} }
  probe.runtime = { documentId: h.first.documentId, resources: target.resources, selectedInstanceIds: ['shape'], selectInstances() {},
    navigation, registerObservation: () => () => {}, renderInstance: () => null, onTargetElement() {}, onElement() {},
    world: { beforeProjectionMutation() {}, afterProjectionMutation() {}, beforeProjectionRemoval() {} } }
  const ui = render(<FlowWorkspace documentId={h.first.documentId} project={target.project} surfaceId="flow" onSelectImageAsset={async () => null} />)
  try {
    const resize = ui.container.querySelector<HTMLElement>('[data-flow-overlay-id="shape"] [data-handle="se"]')!
    const clone = vi.spyOn(globalThis, 'structuredClone')
    let ms = 0
    for (let i = 0; i < 3; i++) {
      const started = performance.now()
      fireEvent.pointerDown(resize, { clientX: 50, clientY: 60, button: 0 })
      ms += performance.now() - started
      if (i < 2) fireEvent.pointerCancel(resize)
    }
    const mediaCopies = clone.mock.calls.filter(([value]) => value === target.resources).length
    const projectCopies = clone.mock.calls.filter(([value]) => value === target.project).length
    clone.mockRestore()
    console.info('Flow overlay, three resize starts with 8 MiB unrelated media', { projectCopies, mediaCopies, ms })
    expect(h.operations).toHaveLength(0)
    await act(async () => { fireEvent.pointerUp(resize, { clientX: 90, clientY: 80 }) })
    await waitFor(() => expect(h.first.readIdentity().revision).toBe(1))
    expect(h.model().project.instances.shape.frame).toMatchObject({ width: 140, height: 100 })
    expect(target.project.instances.shape.frame).toMatchObject({ width: 100, height: 80 })
    await act(async () => { await h.kernel.navigateHistory('undo') })
    expect(h.model().project.instances.shape).toEqual(initial.instances.shape)
    expect({ projectCopies, mediaCopies }).toEqual({ projectCopies: 0, mediaCopies: 0 })
  } finally { ui.unmount(); navigation.dispose(); h.bridge.dispose() }
})
