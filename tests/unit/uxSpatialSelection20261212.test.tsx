import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createTestProjectFromLegacy } from '../helpers/glxWorkFixture'
import { componentSurface } from '../../src/shared/contracts/component-platform/project'
import { SpatialLocationWorkspace } from '../../src/renderer/ui/workspaces/SpatialLocationWorkspace'
import { initialSpatialSurfaceView } from '../../src/renderer/store/slices/spatialAuthoringSlice'

vi.mock('../../src/renderer/components/CourseV10RuntimeView', () => ({ useCourseV10Runtime: () => ({ world: {} }) }))
vi.mock('../../src/renderer/workbench/NativeSelectionContext', () => ({ NativeSelectionContext: () => null }))
vi.mock('../../src/renderer/ui/workspaces/useSlideNativeTextEditor', () => ({ useSlideNativeTextEditor: () => ({ editor: null }) }))
vi.mock('../../src/renderer/ui/workspaces/useComponentAuthorInteraction', () => ({ useComponentAuthorInteraction: () => ({ editor: null }) }))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('removes inert transform handles while semantic zoom hides the selection and restores them on zooming back', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const project = createTestProjectFromLegacy({
    schemaVersion: 10, id: 'zoom', revision: 0, title: '空间画布', assets: {},
    definitions: { text: { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } } },
    instances: { detail: { id: 'detail', definitionId: 'text', data: { text: '细节' },
      frame: { width: 100, height: 50, transform: [1, 0, 0, 1, 0, 0] } } },
    global: { underlay: [], overlay: [] },
    surfaces: [{ id: 'page', title: '世界', kind: 'spatial', childIds: ['detail'], designSize: { width: 800, height: 400 },
      spatial: { home: { x: 0, y: 0, zoom: 1 }, frames: [],
        semanticZoom: [{ id: 'hide-detail', instanceIds: ['detail'], minZoom: 0, maxZoom: 1, visible: false }] } }],
  })
  const surface = componentSurface(project, 'page')!
  const select = vi.fn(), edits = vi.fn(async () => {})
  function Workspace() {
    const [view, setView] = useState(initialSpatialSurfaceView())
    return <SpatialLocationWorkspace documentId="doc" project={project} surface={surface} view={view}
      canvasMode="edit" selectionIds={['detail']} renderInstance={id => <div key={id} data-component-instance={id}>细节</div>}
      onCamera={camera => setView({ ...view, camera })} onSelect={select} onEdits={edits}
      captureTarget={() => { throw new Error('Zoom should not start an edit') }}
      onActivateFrame={() => {}} onGraphSelect={() => {}} onCanvasModeChange={() => {}} />
  }
  const ui = render(<Workspace />)
  const detail = ui.getByText('细节')
  const overlay = () => ui.queryByTestId('slide-layer-selection-overlay')
  expect(detail).toBeVisible()
  expect(overlay()?.querySelector('[data-handle="move"]')).toBeInTheDocument()
  fireEvent.click(ui.getByRole('button', { name: '缩小画布' }))
  expect(detail).not.toBeVisible()
  expect(overlay()).toBeNull()
  fireEvent.click(ui.getByRole('button', { name: '放大画布' }))
  expect(detail).toBeVisible()
  expect(overlay()?.querySelector('[data-handle="move"]')).toBeInTheDocument()
  expect(select).not.toHaveBeenCalled()
  expect(edits).not.toHaveBeenCalled()
})
