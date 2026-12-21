import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceAnalysis } from '../../src/renderer/documentFiles/html/htmlSourceAnalysis'
import type { HtmlPreviewController } from '../../src/renderer/documentFiles/html/htmlPreviewController'
import { useHtmlImageDrop, type ImageChange } from '../../src/renderer/documentFiles/html/useHtmlImageDrop'
import { WORKSPACE_IMAGE_DRAG_TYPE, WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { encodeImageTransformPng } from '../../src/shared/imageTransform'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'

const dimensions = vi.hoisted(() => vi.fn())
vi.mock('../../src/renderer/project/assetManager', () => ({ readImageDimensions: dimensions }))

afterEach(() => { cleanup(); dimensions.mockReset(); vi.unstubAllGlobals() })

const source = '<!doctype html><html><body><main>保留手改内容</main></body></html>'
const png = encodeImageTransformPng({ width: 80, height: 60, data: new Uint8Array(80 * 60 * 4) })

async function startDrop(origin: 'workspace' | 'desktop') {
  const driver = new TextDriver()
  const session = await DocumentSession.create({
    documentId: 'page', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)), saved: true,
    binding: { kind: 'file', path: '/project/page.html', version: 'v1', bindingVersion: 1 },
  }, driver, { async append() {}, async save() { throw Error('Unexpected save') } })
  const committed = session.read(), analysis = new HtmlSourceAnalysis(source)
  const dispatch = vi.fn(session.execute.bind(session))
  const image = new File([png.slice().buffer], 'photo.png', { type: 'image/png' })
  Object.assign(image, { arrayBuffer: async () => png.slice().buffer })
  vi.stubGlobal('desktopAPI', {
    documents: { read: async () => session.read(), dispatch },
    getPathForFile: (file: File) => file === image ? '/project/photo.png' : '',
  })
  const files = (async (request: WorkspaceFilesRequest) => {
    const entry = { workspaceId: 'workspace', entryId: 'photo' }
    if (request.type === 'root') return { workspaceId: 'workspace', rootEntryId: 'root' }
    if (request.type === 'resolve') return { ...entry, kind: 'file', resolvedPath: '/project/photo.png' }
    if (request.type !== 'read-media') throw Error('Unexpected file request')
    return { ...entry, name: 'photo.png', mimeType: 'image/png', bytes: png, mediaKind: 'image' }
  }) as WorkspaceFilesAPI
  const inspect = vi.fn(async () => [])
  const controller = () => ({ inspect }) as unknown as HtmlPreviewController
  const broker = { current: controller() }
  const frame = createRef<HTMLIFrameElement>(), scroll = { current: { scroll: 0 } }
  const issue = vi.fn(), focus = vi.fn(), record = vi.fn((_change: ImageChange) => vi.fn())
  let actions!: ReturnType<typeof useHtmlImageDrop>
  function Canvas() {
    actions = useHtmlImageDrop({ enabled: true, frame, broker, committed, analysis, scroll, issue, focus, record,
      view: { left: 50, top: 30, width: 800, height: 400, scale: .5 } })
    return <><iframe ref={frame} title="HTML 预览" />{actions.overlay}</>
  }
  const ui = render(<WorkspaceMediaSourceProvider directory="/project" files={files}><Canvas /></WorkspaceMediaSourceProvider>)
  let release!: () => void
  dimensions.mockReturnValueOnce(new Promise(resolve => { release = () => resolve({ width: 80, height: 60 }) }))
  if (origin === 'workspace') {
    const transfer = {
      types: [WORKSPACE_IMAGE_DRAG_TYPE, WORKSPACE_MEDIA_DRAG_TYPE],
      getData: (kind: string) => kind === WORKSPACE_MEDIA_DRAG_TYPE
        ? JSON.stringify({ version: 1, workspaceId: 'workspace', entryIds: ['photo'] }) : '1',
    }
    fireEvent.dragStart(document.body, { dataTransfer: transfer })
    const overlay = ui.container.querySelector<HTMLElement>('.html-image-drop')!
    overlay.getBoundingClientRect = () => new DOMRect(50, 30, 400, 200)
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 150, clientY: 90 })
    Object.defineProperty(drop, 'dataTransfer', { value: transfer })
    fireEvent(overlay, drop)
    expect(drop.defaultPrevented).toBe(true)
  } else {
    // A preview-frame file drop already reports unscaled viewport coordinates.
    act(() => actions.fileDrag.current({ x: 200, y: 120 }, image))
  }
  await waitFor(() => expect(dimensions).toHaveBeenCalledWith(png, 'image/png'))
  expect(inspect).toHaveBeenCalledWith([{ x: 200, y: 120 }], true)
  return { release, switchPreview: () => { broker.current = controller() }, scroll, session, committed, dispatch, record, issue, focus }
}

it.each(['workspace', 'desktop'] as const)('centres a %s image at the captured HTML drop point even if the view scrolls during decoding', async origin => {
  const h = await startDrop(origin)
  h.scroll.current.scroll = 300
  await act(async () => h.release())
  await waitFor(() => expect(h.issue).toHaveBeenCalledWith(null))
  expect(h.focus).toHaveBeenCalledOnce()
  expect(h.dispatch).toHaveBeenCalledOnce()
  const current = h.session.read()
  expect(current.undoDepth).toBe(1)
  if (current.model.kind !== 'text') throw Error('Expected HTML source')
  const body = new DOMParser().parseFromString(current.model.source, 'text/html').body
  expect(body.querySelector('main')?.textContent).toBe('保留手改内容')
  expect(body.querySelectorAll('img')).toHaveLength(1)
  const inserted = body.querySelector('img')!
  expect(inserted.alt).toBe('photo.png')
  expect(inserted.src).toBe('data:image/png;base64,' + Buffer.from(png).toString('base64'))
  const { left, top, position } = inserted.style
  expect({ left, top, position }).toEqual({ left: '160px', top: '90px', position: 'absolute' })
  expect(h.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ beforeSource: source, afterSource: current.model.source }))
  await h.session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    actor: 'human', operationId: 'undo', mutation: { type: 'undo' } })
  expect(h.session.read().model).toEqual(h.committed.model)
})

it.each(['workspace', 'desktop'] as const)('abandons a %s image when the preview controller changes during decoding', async origin => {
  const h = await startDrop(origin)
  h.switchPreview()
  await act(async () => h.release())
  expect(h.focus).not.toHaveBeenCalled()
  expect(h.record).not.toHaveBeenCalled()
  expect(h.dispatch).not.toHaveBeenCalled()
  expect(h.session.read()).toEqual(h.committed)
})
