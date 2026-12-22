import { createElement as el, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import { duplicatePlacements } from '../../core/v2/placementCopies'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { isEditorTextInputEvent } from '../editing/inputFocus'
import { surfaceLocalPoint, surfaceRotation, turn, visualBounds } from './glxSurfaceGeometry'

type Block = ProjectData['canvas']['blocks'][number]
export type GlxClipboardSource = GlxDocumentScope & { pageId: string; blockIds: string[]; cut?: boolean }
type Props = {
  root: RefObject<HTMLDivElement | null>
  active: boolean
  project?: ProjectData
  snapshot?: DocumentSnapshot
  pageId?: string
  stateId?: string
  selected: string[]
  track<T>(pending: Promise<T>): Promise<T>
  receive(snapshot: DocumentSnapshot): void
  onSelect(ids: string[]): void
  onError(message: string): void
  onTransfer(source: GlxClipboardSource): void
  onLocate?(pageId: string, ids: string[]): void
}

// The OS clipboard carries an opaque marker only. A cut keeps the original
// placements, source files and all incoming relations in the author document
// until a successful move. Never reconstruct a cut command from pasted text.
const mime = 'application/x-guoling-placements'
type Ticket = { token: string; source: GlxClipboardSource; title: string; placements: string; count: number; transferred?: boolean }
let copied: Ticket | undefined
const delivery = new EventTarget()

/** The receiving project has committed its own history entry. Only the author
 * of the source project may now choose to remove the original placements. */
export function finishGlxCut(source: GlxClipboardSource) {
  const prior = copied?.source
  if (!copied || !prior?.cut || !source.cut || prior.documentId !== source.documentId || prior.epoch !== source.epoch ||
    prior.baseRevision !== source.baseRevision || prior.pageId !== source.pageId ||
    prior.blockIds.length !== source.blockIds.length || prior.blockIds.some(id => !source.blockIds.includes(id))) return
  copied = { ...copied, transferred: true }
  delivery.dispatchEvent(new Event('complete'))
}

function keepReason(project: ProjectData, snapshot: DocumentSnapshot, source: GlxClipboardSource) {
  if (source.documentId !== snapshot.documentId || source.epoch !== snapshot.epoch || source.baseRevision !== snapshot.revision)
    return '原稿版本已改变，请核对原件。'
  const selected = new Set(source.blockIds)
  const { blocks, cameras, routes } = project.canvas
  if (blocks.some(b => selected.has(b.id) && b.global)) return '选区包含全局对象，请核对适用页面。'
  const related = blocks.find(b => !selected.has(b.id) && (b.anchorId && selected.has(b.anchorId) ||
    b.onClick?.dropBlockId && selected.has(b.onClick.dropBlockId)))
  if (related) return '「' + (related.name || related.path) + '」仍在使用选区中的跟随框或拖入落点。'
  const camera = cameras.find(c => c.blockId && selected.has(c.blockId))
  if (camera) return '镜头「' + camera.name + '」仍跟随原件。'
  const route = routes?.find(r => r.stops.some(s => s.revealBlockIds?.some(id => selected.has(id))))
  if (route) return '路线「' + route.name + '」仍需分步展开原件。'
}

function clipboardBatch(project: ProjectData, pageId: string, stateId: string | undefined, ticket: Ticket,
  area: HTMLElement, point?: { x: number; y: number }) {
  const { source } = ticket
  const selected = new Set(source.blockIds)
  const originals = project.canvas.blocks.filter(b => selected.has(b.id))
  if (JSON.stringify(originals) !== ticket.placements || originals.some(b => !blockOnPage(b, source.pageId))) {
    throw new Error('原对象已改变，请重新选择。')
  }
  const crossPage = source.pageId !== pageId
  if (crossPage) {
    const label = (b: Block) => b.name || b.path.split('/').at(-1)
    for (const b of project.canvas.blocks) {
      const moving = selected.has(b.id)
      if (source.cut && moving && b.global) throw new Error('「' + label(b) + '」是全局对象，请先改为本页对象。')
      if (!moving && !source.cut) continue
      for (const id of [b.anchorId, b.onClick?.dropBlockId]) {
        if (!id || selected.has(id) === moving) continue
        const other = project.canvas.blocks.find(item => item.id === id)
        if (!other || moving && blockOnPage(other, pageId)) continue
        const role = b.anchorId === id ? '跟随框' : '拖入落点'
        throw new Error('「' + label(b) + '」的' + role + '是「' + label(other) + '」，请一并选中或先解除关联。')
      }
    }
  }

  const page = project.deck.pages.find(p => p.id === pageId)!
  const bounds = visualBounds(originals)
  const step = 24 * (ticket.count + (crossPage ? 0 : 1))
  const offset = turn({ x: step, y: step }, -surfaceRotation(area))
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2
  if (point) {
    offset.x = point.x - cx
    offset.y = point.y - cy
  } else if (crossPage && (cx < 0 || cy < 0 || cx > page.width || cy > page.height)) {
    offset.x += page.width / 2 - cx
    offset.y += page.height / 2 - cy
  }
  const operations: ProjectEditInput['operations'] = []
  let ids = source.blockIds
  if (source.cut) {
    for (const b of originals) operations.push({ op: 'block.move', blockId: b.id,
      x: b.frame.x + offset.x, y: b.frame.y + offset.y, ...(crossPage && { pageId }) })
  } else {
    const [op] = duplicatePlacements(originals, offset.x, offset.y)
    operations.push({ ...op, ...(crossPage && { pageId }) })
    ids = op.copies.map(item => item.newBlockId)
  }
  const shown = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
  if (crossPage && shown?.visibleBlockIds) operations.push({ op: 'state.update', stateId: shown.id,
    patch: { visibleBlockIds: [...shown.visibleBlockIds, ...ids] } })
  return { operations, ids }
}

export function useGlxClipboard(props: Props) {
  const { root, active, project, snapshot, pageId, stateId, selected, onSelect, onError, onLocate, onTransfer, track, receive } = props
  const [notice, setNotice] = useState<{ ticket: Ticket; error?: string }>()
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const [removing, setRemoving] = useState(false)
  const live = useRef(props)
  const pending = useRef(false)
  const at = useRef<{ pageId: string; x: number; y: number } | undefined>(undefined)
  useLayoutEffect(() => { at.current = undefined }, [pageId, snapshot?.epoch])
  useLayoutEffect(() => {
    const receiveTransfer = () => {
      if (copied?.source.cut && copied.source.documentId === snapshot?.documentId) setNotice({ ticket: copied })
    }
    receiveTransfer()
    delivery.addEventListener('complete', receiveTransfer)
    return () => delivery.removeEventListener('complete', receiveTransfer)
  }, [snapshot?.documentId])
  useLayoutEffect(() => {
    live.current = props
    const page = project?.deck.pages.find(p => p.id === pageId)
    if (!active || !page || !snapshot || snapshot.humanEditingBlocked || !project || !root.current) return
    const area = Array.from(root.current.querySelectorAll<HTMLElement>('.glx-surface-page'))
      .find(el => el.dataset.pageId === page.id && !el.closest('[hidden]'))
    const viewport = area?.closest<HTMLElement>('.glx-surface-viewport')
    if (!area || !viewport) return
    setSurface(viewport.parentElement)
    const { documentId, epoch, revision } = snapshot
    const owns = (event: ClipboardEvent) => !event.defaultPrevented && event.target === viewport &&
      !isEditorTextInputEvent(event) && !viewport.closest('[data-framing=true],[hidden],[inert]') &&
      !viewport.parentElement?.querySelector('.glx-surface-removal')
    const remember = (event: PointerEvent) => {
      if (!copied || event.button !== 0) return
      const p = surfaceLocalPoint(area, event)
      at.current = { pageId: page.id, x: p.x * page.width, y: p.y * page.height }
    }
    const capture = (event: ClipboardEvent) => {
      if (!owns(event) || !event.clipboardData || !selected.length || pending.current) return
      const originals = project.canvas.blocks.filter(b => selected.includes(b.id) && blockOnPage(b, page.id))
      if (!originals.length || originals.some(b => b.locked || b.hidden)) return
      const cut = event.type === 'cut'
      const source = { documentId, epoch, baseRevision: revision, pageId: page.id,
        blockIds: originals.map(b => b.id), ...(cut && { cut: true }) }
      const token = crypto.randomUUID()
      event.clipboardData.setData(mime, token)
      event.preventDefault()
      event.stopPropagation()
      copied = { token, source, title: page.title, placements: JSON.stringify(originals), count: 0 }
      at.current = undefined
      setNotice(cut ? { ticket: copied } : undefined)
    }
    const paste = async (event: ClipboardEvent) => {
      const ticket = copied
      if (!owns(event) || !ticket || ticket.transferred || event.clipboardData?.getData(mime) !== ticket.token) return
      event.preventDefault()
      event.stopPropagation()
      if (pending.current) return
      const { source } = ticket
      const current = () => live.current.active && live.current.pageId === page.id && live.current.snapshot?.epoch === epoch
      try {
        if (source.documentId !== documentId) {
          onTransfer({ ...source, blockIds: [...source.blockIds] })
          return
        }
        if (source.epoch !== epoch) throw new Error('原稿已重新打开，请重新选取原对象。')
        const point = at.current?.pageId === page.id ? at.current : undefined
        const { operations, ids } = clipboardBatch(project, page.id, stateId, ticket, area, point)
        pending.current = true
        const result = await track(window.desktopAPI.glx!({ type: 'project', documentId, epoch, baseRevision: revision, operations }))
        receive(result)
        if (ticket === copied && source.cut) copied = undefined
        ticket.count++
        at.current = undefined
        setNotice(undefined)
        if (current()) { onError(''); onSelect(ids) }
      } catch (error) {
        if (current()) setNotice({ ticket, error: error instanceof Error ? error.message : String(error) })
      } finally { pending.current = false }
    }
    viewport.addEventListener('pointerdown', remember)
    viewport.addEventListener('copy', capture)
    viewport.addEventListener('cut', capture)
    viewport.addEventListener('paste', paste)
    return () => {
      viewport.removeEventListener('pointerdown', remember)
      viewport.removeEventListener('copy', capture)
      viewport.removeEventListener('cut', capture)
      viewport.removeEventListener('paste', paste)
    }
  })
  if (!notice || notice.ticket !== copied || !surface || !active || !project || !snapshot ||
    notice.ticket.source.documentId !== snapshot.documentId) return null
  const { ticket, error } = notice
  const { source, title } = ticket
  const locate = onLocate && project.deck.pages.some(p => p.id === source.pageId)
  const keep = ticket.transferred && keepReason(project, snapshot, source)
  const dismiss = () => {
    if (ticket === copied && source.cut) copied = undefined
    setNotice(undefined)
    surface.querySelector<HTMLElement>('.glx-surface-viewport')?.focus({ preventScroll: true })
  }
  const move = async () => {
    if (pending.current || keep || ticket !== copied || !ticket.transferred) return
    pending.current = true
    setRemoving(true)
    try {
      const result = await track(window.desktopAPI.glx!({ type: 'project', documentId: source.documentId,
        epoch: source.epoch, baseRevision: source.baseRevision,
        operations: source.blockIds.map(blockId => ({ op: 'block.remove', blockId })) }))
      receive(result)
      if (live.current.active && live.current.pageId === pageId) onSelect(live.current.selected.filter(id => !source.blockIds.includes(id)))
      dismiss()
    } catch (error) {
      setNotice({ ticket, error: error instanceof Error ? error.message : String(error) })
    } finally { pending.current = false; setRemoving(false) }
  }
  const message = ticket.transferred
    ? '已复制到另一份工程，' + (keep || error ? '已保留原件。' + (keep || error) : '是否移走原件？')
    : error ? '未粘贴。' + error + ' 来源「' + title + '」'
      : '待剪切 ' + source.blockIds.length + ' 项，粘贴成功后才会移走。'
  return createPortal(el('div', { className: 'glx-surface-floating', role: error ? 'alert' : 'status',
    style: { left: '50%', top: 8, zIndex: 5, maxWidth: 'calc(100% - 12px)' } },
  el('div', { style: { padding: '0 6px', overflowWrap: 'anywhere' } }, message),
  locate && el('button', { type: 'button', disabled: removing, onClick: () => onLocate!(source.pageId, source.blockIds) }, '定位原件'),
  el('button', { type: 'button', disabled: removing, onClick: dismiss }, ticket.transferred ? '保留原件' : source.cut ? '取消剪切' : '关闭'),
  ticket.transferred && !keep && !error && el('button', { type: 'button', disabled: removing, onClick: move }, '移走')), surface)
}
