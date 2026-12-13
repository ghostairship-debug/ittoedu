import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { insertNativeMediaDrop, useMediaImport, type MediaImportPorts } from '../../src/renderer/app/useMediaImport'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import { SlideLocationWorkspace, type SlideLocationWorkspaceProps, type SlideWorkspacePorts, type SlideWorkspaceSnapshot } from '../../src/renderer/ui/workspaces/SlideLocationWorkspace'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'
import { setRootContainers } from '../helpers/glxWorkFixture'

vi.mock('../../src/renderer/workbench/NativeSelectionContext', () => ({ NativeSelectionContext: () => null }))
vi.mock('../../src/renderer/project/assetManager', async original => ({
  ...await original<Record<string, unknown>>(), readImageDimensions: async () => ({ width: 80, height: 60 }),
}))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it.each([
  { editingScope: 'global', source: 'workspace' },
  { editingScope: 'scene', source: 'workspace' },
  { editingScope: 'global', source: 'desktop' },
] as const)('keeps the empty $editingScope drop point for a $source image while switching pages', async ({ editingScope, source }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 30, 400, 200))
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
  const project = createBlankCourseProjectV10()
  setRootContainers(project, ['first', 'second'].map(id => ({
    id, kind: 'slide' as const, title: id, childIds: [], designSize: { width: 800, height: 400 },
  })))
  const host = await createV10StoreHost(project)
  try {
    const { kernel, bridge } = host
    kernel.selectSurface('first')
    kernel.selectInstances([])
    const original = bridge.captureTarget()
    expect(original.instanceIds).toEqual([])
    const snapshot: SlideWorkspaceSnapshot = {
      project: original.project, resources: original.resources, documentId: original.documentId, surfaceId: original.surfaceId,
      activation: bridge.read().activation, selectedInstanceIds: [], activeStateId: null, assetUrls: {}, canvasMode: 'edit',
      editingScope, contentEdit: null, drawTool: null,
    }
    const report = vi.fn()
    const ports = { read: () => snapshot, capture: () => bridge.captureTarget(), report,
      onElement() {}, onTargetElement() {}, select() {}, setCanvasMode() {}, setDrawTool() {} } as unknown as SlideWorkspacePorts
    const importer = renderHook(() => useMediaImport({ kernel } as MediaImportPorts))
    const reading = deferred(), release = deferred()
    const readBytes = async () => { reading.resolve(); await release.promise; return new Uint8Array([1]) }
    const files = (async (request: WorkspaceFilesRequest) => {
      const entry = { workspaceId: 'workspace', entryId: 'photo' }
      if (request.type === 'root') return { workspaceId: 'workspace', rootEntryId: 'root' }
      if (request.type === 'resolve') return { ...entry, kind: 'file', resolvedPath: 'project/photo.png' }
      if (request.type !== 'read-media') throw new Error('Unexpected file request')
      return { ...entry, name: 'photo.png', mimeType: 'image/png', bytes: await readBytes(), mediaKind: 'image' }
    }) as WorkspaceFilesAPI
    const commit = vi.fn(importer.result.current.importWorkspaceMedia)
    const nativeDrop = vi.fn((...[files, at, target]: Parameters<NonNullable<SlideLocationWorkspaceProps['onDropNativeMedia']>>) =>
      insertNativeMediaDrop(kernel, target, files, at))
    const view = () => <WorkspaceMediaSourceProvider directory="project" files={files}>
      <SlideLocationWorkspace snapshot={{ ...snapshot }} ports={ports} onDropWorkspaceMedia={commit} onDropNativeMedia={nativeDrop}
        onAddImage={() => {}} onAddVideo={() => {}} onSelectImageAsset={async () => null} />
    </WorkspaceMediaSourceProvider>
    const panel = render(view())
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 })
    Object.defineProperty(drop, 'dataTransfer', { value: source === 'workspace' ? {
      types: [WORKSPACE_MEDIA_DRAG_TYPE], getData: () => JSON.stringify({ version: 1, workspaceId: 'workspace', entryIds: ['photo'] }),
    } : {
      types: ['Files'], items: [], files: [{ name: 'photo.png', type: 'image/png', arrayBuffer: async () => (await readBytes()).buffer }],
    } })
    fireEvent(screen.getByTestId('canvas-stage'), drop)
    await reading.promise
    kernel.selectSurface('second')
    snapshot.surfaceId = 'second'
    snapshot.editingScope = 'scene'
    panel.rerender(view())
    await act(async () => {
      release.resolve()
      if (source === 'desktop') {
        expect(commit).not.toHaveBeenCalled()
        expect(nativeDrop).toHaveBeenCalledOnce()
        expect(await nativeDrop.mock.results[0].value).toMatchObject({ issues: [] })
      } else {
        expect(nativeDrop).not.toHaveBeenCalled()
        await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce())
        expect(await commit.mock.results[0].value).toMatchObject({ ok: true })
      }
    })
    expect(report).not.toHaveBeenCalled()
    const saved = host.model().project
    const ids = Object.values(saved.instances).filter(item => item.name === 'photo.png').map(item => item.id)
    expect(ids).toHaveLength(1)
    expect(saved.instances[ids[0]].frame?.transform).toEqual([1, 0, 0, 1, 200, 120])
    expect(saved.instances.second.childIds).toEqual([])
    expect(saved.instances.first.childIds).toEqual(editingScope === 'scene' ? ids : [])
    expect(saved.global.overlay).toEqual(editingScope === 'global' ? ids : [])
  } finally { host.bridge.dispose() }
})
