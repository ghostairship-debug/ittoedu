import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import { suggestedImageFrame } from '../../core/v2/glxImage'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { isGlxImage, type GlxImageChange } from '../../shared/workbench/glxImageDisplay'
import { HtmlImageResults } from '../documentFiles/html/HtmlImageResults'
import { isEditorTextInputEvent } from '../editing/inputFocus'
import { useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { readImageDimensions } from '../project/assetManager'
import { surfaceLocalPoint } from './glxSurfaceGeometry'
import { acceptsImages, acceptsMaterials, droppedMaterials, MATERIALS, dragImageChoice, imageFile, ORIGINAL, readImageChoice, readImageTransfer, type ImageInput } from './glxImageTransfer'
import './glxImageDrop.css'

type Props = {
  root: RefObject<HTMLDivElement | null>
  active: boolean
  pageId?: string
  stateId?: string
  project?: ProjectData
  snapshot?: DocumentSnapshot
  directory?: string
  track<T>(pending: Promise<T>): Promise<T>
  receive(snapshot: DocumentSnapshot): void
  onSelect(ids: string[]): void
  onError(message: string): void
}
type Point = { x: number; y: number }
type Screen = { clientX: number; clientY: number }
type Choice = { input: ImageInput; blockId: string; point: Point; screen: Screen }

function original(project: ProjectData, path: string) {
  const file = project.files[path]
  if (!isGlxImage(path) || file === undefined) throw new Error('图片原件已移除。')
  const mimeType = /\\.avif$/i.test(path) ? 'image/avif' : fileResourceMime(path)
  return { bytes: typeof file === 'string' ? new TextEncoder().encode(file) : file, filename: path, mimeType }
}

function Thumbnail({ project, path, place }: { project: ProjectData; path: string; place(): void }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const asset = original(project, path)
    const url = URL.createObjectURL(new Blob([Uint8Array.from(asset.bytes)], { type: asset.mimeType }))
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [project, path])
  const uses = project.canvas.blocks.filter(item => item.path === path)
  return <button type="button" draggable title={path} onClick={place} onDragStart={event => {
    event.dataTransfer.setData(ORIGINAL, path)
    event.dataTransfer.effectAllowed = 'copy'
  }}>
    <img draggable={false} alt="" ref={ref} />
    <span>{path.split('/').pop()}</span>
    <small>{uses.some(item => !item.shared) ? '放置独立副本' : '共享原图 · ' + uses.length + ' 处'}</small>
  </button>
}

function viewportPage(root: HTMLElement, id: string) {
  return Array.from(root.querySelectorAll<HTMLElement>('.glx-surface-page'))
    .find(item => item.dataset.pageId === id && !item.closest('[hidden]'))
}

/** Invert the same displayed page rectangle for drop, paste and the picker. */
function placement(root: HTMLElement, page: ProjectData['deck']['pages'][number], cursor?: Screen) {
  const area = viewportPage(root, page.id)
  const rect = area?.getBoundingClientRect()
  const viewport = area?.closest('.glx-surface-viewport')?.getBoundingClientRect()
  if (!area || !rect?.width || !rect.height || !viewport) return { x: page.width / 2, y: page.height / 2 }
  const at = surfaceLocalPoint(area, cursor ?? { clientX: viewport.left + viewport.width / 2, clientY: viewport.top + viewport.height / 2 })
  return { x: at.x * page.width, y: at.y * page.height }
}

export function useGlxImageDrop(props: Props) {
  const { root, active, project, pageId, stateId, snapshot, track, receive, onSelect, onError, directory } = props
  const media = useWorkspaceMediaSource()
  const page = project?.deck.pages.find(item => item.id === pageId)
  const [picker, open] = useState(false)
  const [pending, ask] = useState<Choice>()
  const [limit, more] = useState(6)
  const anchor = useRef<Point | undefined>(undefined)
  const live = useRef(props)
  const panel = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { live.current = props })
  useLayoutEffect(() => {
    open(false)
    ask(undefined)
    anchor.current = undefined
    more(6)
  }, [active, pageId, stateId, snapshot?.epoch])
  useLayoutEffect(() => { ask(undefined) }, [snapshot?.revision])

  function current() {
    const next = live.current
    return root.current && next.active && next.pageId === pageId && next.stateId === stateId && next.snapshot?.epoch === snapshot?.epoch
  }
  function check() {
    if (!current() || live.current.snapshot?.revision !== snapshot?.revision)
      throw new Error('页面或原稿已改变，请重新选择素材。')
  }
  function fail(error: unknown) {
    if (current()) onError(error instanceof Error ? error.message : String(error))
  }
  function close() { open(false); ask(undefined) }
  function choose() { ask(undefined); open(true) }

  async function apply(input: ImageInput | GlxImageChange, point?: Point, blockId?: string, replaceShared?: boolean, fromEditor = false) {
    if (!page || !project || !snapshot || !root.current) return
    const glx = window.desktopAPI.glx!
    const scope = { documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision }
    const at = point ?? anchor.current ?? placement(root.current, page)
    // A picker insertion has a preferred position. Drops and pastes supply an exact point.
    const autoPlace = picker && !point && !blockId
    const blocks = project.canvas.blocks
    let result: DocumentSnapshot | undefined
    let added: string | undefined
    if ('sourcePath' in input) {
      const path = input.sourcePath
      const file = original(project, path)
      // Reusing a shared file creates a new placement, not a second byte store.
      if (!blockId && !blocks.some(item => item.path === path && !item.shared)) {
        const size = await readImageDimensions(file.bytes, file.mimeType)
        const onPage = blocksForPage(project, page.id)
        const { x, y, width, height } = suggestedImageFrame(page, size, at, autoPlace ? onPage : undefined)
        const z = onPage.reduce((max, item) => Math.max(max, item.frame.z), 0) + 1
        added = crypto.randomUUID()
        const operations: ProjectEditInput['operations'] = [{ op: 'block.place',
          block: { id: added, path, pageId: page.id, shared: true, frame: { x, y, w: width, h: height, z } } }]
        const state = project.canvas.states.find(item => item.pageId === page.id && (stateId ? item.id === stateId : item.initial))
        if (state?.visibleBlockIds) operations.push({ op: 'state.update', stateId: state.id,
          patch: { visibleBlockIds: [...state.visibleBlockIds, added] } })
        check()
        result = await track(glx({ type: 'project', ...scope, operations }))
      } else input = { kind: 'replace', ...file, bytes: Uint8Array.from(file.bytes) }
    }
    if (!('sourcePath' in input)) {
      // Deep editing suspends drops, but it still belongs to the same GLX revision.
      if (fromEditor) {
        if (live.current.snapshot?.epoch !== snapshot.epoch || live.current.snapshot.revision !== snapshot.revision
          || live.current.pageId !== page.id) throw new Error('原稿已改变，保留了当前图片编辑，请核对后再继续。')
      } else check()
      result = await track(glx({ type: 'image', ...scope, pageId: page.id, change: input,
        ...(blockId ? { blockId, replaceShared } : { point: at, stateId, autoPlace }) }))
      if (!blockId) added = modelToProjectData(result.model).canvas.blocks.find(item =>
        item.pageId === page.id && !blocks.some(old => old.id === item.id))?.id
    }
    if (!result) return
    receive(result)
    if (current()) {
      close()
      onError('')
      if (added) onSelect([added])
      else if (point && blockId) onSelect([blockId])
    }
  }
  const change = (change: GlxImageChange, id: string, together?: boolean) => apply(change, undefined, id, together)
  const changeOriginal = (change: GlxImageChange, id: string, together?: boolean) => apply(change, undefined, id, together, true)
  async function local() {
    const file = await window.desktopAPI.selectImage()
    if (file) await apply({ kind: 'replace', filename: file.name, bytes: Uint8Array.from(file.bytes), mimeType: file.mimeType })
  }

  async function placeMaterials(transfer: DataTransfer, point: Point, libraryOnly: boolean) {
    if (!page || !project || !snapshot) return
    const { documentId, epoch, revision: baseRevision } = snapshot
    const scope = { documentId, epoch, baseRevision }
    const glx = window.desktopAPI.glx!
    const material = transfer.getData(MATERIALS)
    if (material) {
      const selection = JSON.parse(material)
      if (selection.documentId !== documentId || selection.epoch !== epoch || selection.revision !== baseRevision)
        throw new Error('素材来源已改变，请重新拖动。')
      const { materialPlacements, projectMaterials } = await import('./glxMaterials')
      const available = new Set(projectMaterials(project).items.filter(row => !row.unavailable).map(row => row.path))
      const paths = selection.paths
      if (!Array.isArray(paths) || !paths.length || paths.some(path => !available.has(path))) throw new Error('请重新选择可放置的素材。')
      const { operations, ids } = materialPlacements(project, page.id, paths, point, stateId)
      check()
      receive(await glx({ type: 'project', ...scope, operations }))
      if (current()) { onError(''); onSelect(ids) }
      return
    }
    const { skipped, ...inputs } = await droppedMaterials(transfer, media)
    check()
    const result = await glx({ type: 'materials', ...scope, ...inputs, pageId: page.id, stateId, point, libraryOnly })
    if (!result) return
    receive(result)
    if (!current()) return
    if (!libraryOnly) {
      const before = new Set(project.canvas.blocks.map(b => b.id))
      onSelect(modelToProjectData(result.model).canvas.blocks.filter(b => !before.has(b.id)).map(b => b.id))
    }
    skipped.push(...result.skipped ?? [])
    onError(skipped.length ? '已加入可用素材，未加入 ' + skipped.join('；') : '')
  }

  useLayoutEffect(() => {
    const node = root.current
    if (!active || !node || !page || !project) return
    const viewport = viewportPage(node, page.id)?.closest<HTMLElement>('.glx-surface-viewport')
    if (!viewport) return
    function locate(event: Screen) { return placement(node!, page!, event) }
    // Text and screenshots use the last canvas click. Moving the mouse to
    // the toolbar must not relocate a paste or measure the page on each move.
    function remember(event: PointerEvent) { if (event.button === 0) anchor.current = locate(event) }
    function target(event: DragEvent) {
      const id = (event.target as Element)?.closest?.<HTMLElement>('.glx-surface-block')?.dataset.blockId
      const item = id && project!.canvas.blocks.find(item => item.id === id)
      return item && !item.locked && !item.hidden && isGlxImage(item.path) ? item.id : undefined
    }
    function over(event: DragEvent) {
      if (!event.dataTransfer || !acceptsImages(event.dataTransfer) && !acceptsMaterials(event.dataTransfer)) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'copy'
      const library = acceptsMaterials(event.dataTransfer) && !event.dataTransfer.types.includes(MATERIALS)
      const replace = target(event) && acceptsImages(event.dataTransfer) && event.dataTransfer.items?.length === 1
      viewport!.dataset.pictureDrop = event.altKey && library ? '仅加入素材库' : replace
        ? '松开后选择替换或另放' : library ? '放到此处 · 按住 Alt 仅入库' : '放到此处'
    }
    function leave(event?: DragEvent) {
      if (event?.relatedTarget && typeof Node !== 'undefined' && event.relatedTarget instanceof Node && viewport!.contains(event.relatedTarget)) return
      delete viewport!.dataset.pictureDrop
    }
    function drop(event: DragEvent) {
      leave()
      const transfer = event.dataTransfer
      if (!transfer || !acceptsImages(transfer) && !acceptsMaterials(transfer)) return
      event.preventDefault()
      event.stopPropagation()
      const point = locate(event), blockId = target(event)
      const screen = { clientX: event.clientX, clientY: event.clientY }
      anchor.current = point
      open(false)
      if (acceptsMaterials(transfer) && (event.altKey || !acceptsImages(transfer) || transfer.files.length > 1 ||
          transfer.files.length === 1 && !imageFile(transfer))) {
        void track(placeMaterials(transfer, point, event.altKey)).catch(fail)
        return
      }
      void track(readImageTransfer(transfer, media).then(input => {
        check()
        if (blockId) ask({ input, point, screen, blockId })
        else return apply(input, point)
      })).catch(fail)
    }
    function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || !event.clipboardData || !imageFile(event.clipboardData) || isEditorTextInputEvent(event)) return
      if (event.target instanceof Element && event.target !== document.body && !node!.contains(event.target)) return
      if (document.querySelector('.image-crop,[aria-modal="true"]:not([hidden])')) return
      event.preventDefault()
      event.stopPropagation()
      const at = anchor.current ?? placement(node!, page!)
      void track(readImageTransfer(event.clipboardData, media).then(input => apply(input, at))).catch(fail)
    }
    viewport.addEventListener('pointerdown', remember)
    viewport.addEventListener('dragover', over)
    viewport.addEventListener('dragleave', leave)
    viewport.addEventListener('drop', drop)
    window.addEventListener('paste', paste, true)
    return () => {
      leave()
      viewport.removeEventListener('pointerdown', remember)
      viewport.removeEventListener('dragover', over)
      viewport.removeEventListener('dragleave', leave)
      viewport.removeEventListener('drop', drop)
      window.removeEventListener('paste', paste, true)
    }
  })

  useLayoutEffect(() => {
    if (!picker && !pending) return
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !pop.current?.contains(event.target)) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    pop.current?.querySelector('button')?.focus({ preventScroll: true })
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [picker, pending])

  let overlay
  if (active && page && project && (pending || picker)) {
    const paths = Object.keys(project.files).filter(isGlxImage)
    const results = window.desktopAPI.imageResults
    const block = pending && project.canvas.blocks.find(item => item.id === pending.blockId)
    const rect = root.current && viewportPage(root.current, page.id)?.closest('.glx-surface-viewport')?.getBoundingClientRect()
    const left = Math.max(8, Math.min(window.innerWidth - 304, (rect?.right ?? window.innerWidth) + 8))
    const top = Math.max(8, Math.min(window.innerHeight - 220, (rect?.top ?? 60) + 8))
    overlay = createPortal(pending && block
      ? <div ref={pop} className="glx-image-pick glx-image-confirm" role="dialog" aria-label="图片放置方式"
          style={{ left: Math.max(8, Math.min(innerWidth - 260, pending.screen.clientX)), top: Math.max(8, Math.min(innerHeight - 152, pending.screen.clientY)) }}>
          <strong>{block.name ?? block.path.split('/').pop()}</strong>
          <small>{block.global ? '全局图片的可见页面会一起变化' : '保留此处的裁剪、样式和互动'}</small>
          <button type="button" onClick={() => void apply(pending.input, pending.point, block.id).catch(fail)}>替换此图</button>
          <button type="button" onClick={() => void apply(pending.input, pending.point).catch(fail)}>另放一张</button>
          <button type="button" onClick={close}>取消</button>
        </div>
      : <div ref={panel} className="glx-image-pick" role="dialog" aria-label="插入图片" style={{ left, top }}>
          <header><strong>插入图片</strong><button type="button" onClick={close}>关闭</button></header>
          <button type="button" className="glx-image-local" onClick={() => void local().catch(fail)}>选择本地图片</button>
          <p>拖到画布定位，或直接粘贴截图。拖到已有图片上可换图。</p>
          {paths.length > 0 && <><strong>工程原图</strong><div className="glx-image-grid">
            {paths.slice(0, limit).map(path => <Thumbnail key={path} path={path} project={project}
              place={() => void apply({ sourcePath: path }).catch(fail)} />)}
          </div>{limit < paths.length && <button type="button" onClick={() => more(limit + 6)}>更多原图</button>}</>}
          {results?.choices && results.readChoice && <><strong>图片成果</strong>
            <HtmlImageResults directory={directory ?? null} busy={false} dragChoice={dragImageChoice}
              usage="拖到画布或单击插入" choose={choice => void readImageChoice(choice.ref).then(input => apply(input)).catch(fail)} />
          </>}
        </div>, document.body)
  }
  return { choose, overlay, change, changeOriginal }
}
