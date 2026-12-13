import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createTextComponentData } from '../../src/components/text/data'
import { registerFlowWorkspaceDrain } from '../../src/renderer/document/flowWorkspaceRegistry'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { FlowWorkspaceConnector } from '../../src/renderer/ui/workspaces/FlowWorkspaceConnector'
import { CourseNavigationControls } from '../../src/renderer/ui/workspaces/CourseNavigationControls'
import { SlideWorkspaceConnector } from '../../src/renderer/ui/workspaces/SlideWorkspaceConnector'
import type { SlideWorkspacePorts, SlideWorkspaceSnapshot } from '../../src/renderer/ui/workspaces/SlideLocationWorkspace'
import { SpatialWorkspaceConnector } from '../../src/renderer/ui/workspaces/SpatialWorkspaceConnector'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'
import { nestedFlowSizingFixture } from '../helpers/nestedFlowSizingFixture'

vi.mock('../../src/renderer/ui/FlowWorkspace', () => ({ FlowWorkspace: () => null }))
vi.mock('../../src/renderer/ui/workspaces/SlideLocationWorkspace', () => ({
  SlideLocationWorkspace: ({ snapshot, ports }: { snapshot: SlideWorkspaceSnapshot; ports: SlideWorkspacePorts }) =>
    <CourseNavigationControls canvasMode={snapshot.canvasMode} onCanvasModeChange={ports.setCanvasMode} report={ports.report} />,
}))
vi.mock('../../src/renderer/ui/workspaces/SpatialLocationWorkspace', () => ({ SpatialLocationWorkspace: CourseNavigationControls }))
vi.mock('../../src/renderer/components/CourseV10RuntimeView', () => ({
  useCourseV10Runtime: () => ({
    ...state().courseView, documentId: state().courseView.activeDocumentId, resources: { assets: {} }, world: {},
    navigation: { editorPort: () => ({ subscribe: () => () => {} }), changed() {} },
    registerCamera: () => () => {}, setPlaying() {},
  }),
}))

const state = useEditorStore.getState
const releases: (() => void)[] = []
afterEach(() => {
  cleanup()
  releases.splice(0).forEach(release => release())
  state().courseBridge.dispose()
  useEditorStore.setState({ canvasMode: 'edit', flowEditingInstance: null, errorMessage: null, statusMessage: null })
  vi.unstubAllGlobals()
})

async function connect() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = await createV10StoreHost(nestedFlowSizingFixture(), undefined, false)
  await state().connectCourseDocuments(host.api)
  return host
}

it('does not let a late Flow trial run end editing in a newly activated document', async () => {
  const host = await connect()
  render(<FlowWorkspaceConnector onSelectImageAsset={async () => null} />)
  const next = await host.api.create(host.model(), 'second.glx')
  const gate = deferred()
  const drain = vi.fn(async () => ({ ok: true })).mockImplementationOnce(async () => {
    await gate.promise
    return { ok: true }
  })
  releases.push(registerFlowWorkspaceDrain(host.first.documentId, drain))
  fireEvent.click(screen.getByRole('button', { name: '试运行' }))
  expect(drain).toHaveBeenCalledOnce()
  await act(async () => {
    await state().activateCourseDocument(next.documentId)
    state().beginTextEdit('after')
  })
  const editing = { documentId: next.documentId, instanceId: 'after' }
  expect(state().flowEditingInstance).toEqual(editing)
  await act(async () => { gate.resolve() })
  expect(state()).toMatchObject({ canvasMode: 'edit', flowEditingInstance: editing })
})

it('respects unfinished input and drains the Flow body once per mode request', async () => {
  const host = await connect()
  render(<FlowWorkspaceConnector onSelectImageAsset={async () => null} />)
  const drain = vi.fn(async () => ({ ok: true })).mockResolvedValueOnce({ ok: false })
  releases.push(registerFlowWorkspaceDrain(host.first.documentId, drain))
  const trial = screen.getByRole('button', { name: '试运行' })
  await act(async () => { fireEvent.click(trial) })
  expect(state().canvasMode).toBe('edit')
  expect(drain).toHaveBeenCalledOnce()
  await act(async () => { fireEvent.click(trial) })
  expect(state().canvasMode).toBe('run')
  expect(drain).toHaveBeenCalledTimes(2)
})

it.each(['slide', 'space'])('keeps a late %s trial run with the document whose text layout it awaited', async surface => {
  const host = await connect()
  const next = await host.api.create(host.model(), 'second.glx')
  state().courseBridge.enterContainer(host.first.documentId, surface)
  await state().addTextNode()
  const textId = state().courseView.selectedInstanceId!
  state().beginSlideDataEdit(textId)
  const gate = deferred()
  state().updateSlideDataDraft(createTextComponentData('初稿'), false, undefined, undefined, undefined, undefined, gate.promise.then(() => undefined))
  const ui = render(surface === 'slide'
    ? <SlideWorkspaceConnector onAddImage={() => {}} onAddVideo={() => {}} onSelectImageAsset={async () => null} />
    : <SpatialWorkspaceConnector />)
  fireEvent.click(screen.getByRole('button', { name: '试运行' }))
  // A newer edit no longer depends on the first draft's font measurement.
  const revised = createTextComponentData('已校对')
  act(() => state().updateSlideDataDraft(revised, false))
  await act(async () => { await state().activateCourseDocument(next.documentId) })
  ui.unmount()
  expect(host.model().project.instances[textId].data).toMatchObject({ content: revised.content })
  state().beginTextEdit('after')
  await act(async () => { gate.resolve() })
  expect(state()).toMatchObject({ canvasMode: 'edit', flowEditingInstance: { documentId: next.documentId, instanceId: 'after' } })
})
