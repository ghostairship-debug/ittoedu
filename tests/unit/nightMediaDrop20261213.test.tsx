import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { insertNativeMediaDrop, useMediaImport, type MediaImportPorts } from '../../src/renderer/app/useMediaImport'
import { useCourseCanvasPaste } from '../../src/renderer/app/useCourseCanvasPaste'
import { CourseEditorActionsContext } from '../../src/renderer/documents/CourseEditorActionsContext'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import { SlideLocationWorkspace, type SlideLocationWorkspaceProps, type SlideWorkspacePorts, type SlideWorkspaceSnapshot } from '../../src/renderer/ui/workspaces/SlideLocationWorkspace'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'
import { setRootContainers } from '../helpers/glxWorkFixture'
import { htmlPaintFixture } from '../helpers/htmlPaintFixture'

vi.mock('../../src/renderer/workbench/NativeSelectionContext', () => ({ NativeSelectionContext: () => null }))
vi.mock('../../src/renderer/project/assetManager', async original => ({
  ...await original<Record<string, unknown>>(), readImageDimensions: async () => ({ width: 80, height: 60 }),
}))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('centers external images at a blank click or paste menu point, leaving an unpositioned paste at page center', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 30, 640, 360))
  const host = await createV10StoreHost(createBlankCourseProjectV10())
  let restorePaint: (() => void) | undefined
  try {
    const { kernel, bridge } = host
    const target = bridge.captureTarget(), reportError = vi.fn(), commitStatus = vi.fn()
    const snapshot: SlideWorkspaceSnapshot = {
      ...target, activation: bridge.read().activation, selectedInstanceIds: [], assetUrls: {},
      canvasMode: 'edit', contentEdit: null, drawTool: null,
    }
    const { result } = renderHook(() => useCourseCanvasPaste({ kernel, isReadOnly: () => false, ownsPaste: () => false, reportError, commitStatus }))
    const image = { name: 'photo.png', type: 'image/png', arrayBuffer: async () => new Uint8Array([1]).buffer }
    const paste = () => fireEvent.paste(document.body, { clipboardData: { files: [image], getData: () => '' } })
    const ports = { read: () => snapshot, capture: () => bridge.captureTarget(), report: reportError, paste,
      onElement() {}, onTargetElement() {}, select: kernel.selectInstances, setCanvasMode() {}, setDrawTool() {} } as unknown as SlideWorkspacePorts
    render(<CourseEditorActionsContext.Provider value={{ setImagePastePoint: result.current, replaceImage() {} }}>
      <SlideLocationWorkspace snapshot={snapshot} ports={ports} onAddImage={() => {}} onAddVideo={() => {}} onSelectImageAsset={async () => null} />
    </CourseEditorActionsContext.Provider>)
    const canvas = screen.getByRole('main', { name: '画布' })
    restorePaint = htmlPaintFixture(screen.getByTestId('canvas-stage'))
    Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {} })
    const check = async (count: number, x: number, y: number) => {
      await vi.waitFor(() => expect(commitStatus).toHaveBeenCalledTimes(count))
      const frame = host.model().project.instances[bridge.read().selectedInstanceId!]!.frame!
      expect([frame.transform[4] + frame.width / 2, frame.transform[5] + frame.height / 2]).toEqual([x, y])
    }
    await act(async () => {
      for (const type of ['pointerdown', 'pointerup']) fireEvent(canvas, Object.assign(
        new MouseEvent(type, { bubbles: true, clientX: 150, clientY: 90 }), { pointerId: 1 }))
    })
    expect(reportError).not.toHaveBeenCalled()
    paste()
    await check(1, 200, 120)
    fireEvent.contextMenu(canvas, { clientX: 260, clientY: 180 })
    fireEvent.click(await screen.findByRole('menuitem', { name: '粘贴' }))
    await check(2, 420, 300)
    kernel.selectInstances([])
    paste()
    await check(3, 640, 360)
    expect(reportError).not.toHaveBeenCalled()
  } finally { restorePaint?.(); host.bridge.dispose() }
})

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
