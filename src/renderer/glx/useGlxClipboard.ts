import { createElement as el, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { blockOnPage, type ProjectData } from '../../core/v2/guolingProject'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { duplicatePlacements } from '../../core/v2/placementCopies'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { movedWorkspaceSourcePath } from '../../shared/workbench/workspaceFiles'
import { normalizeWorkspacePath, sameWorkspacePath } from '../../shared/workspaceIdentity'
import { isEditorTextInputEvent } from '../editing/inputFocus'
import { prepareArtwork } from './GlxInsertMenu'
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
type Copy = {
  token: string; source: GlxClipboardSource; title: string; placements: string; count: number
  received?: { path?: string; savedVersion?: string; closed?: boolean }
}
type Ticket = Copy & {
  transferred?: boolean
  destination?: Copy
  destinationMissing?: boolean
}
let copied: Ticket | undefined
let stopFollowingCut: (() => void) | undefined
const delivery = new EventTarget()

/** The receiving project has committed its own history entry. Only the author
 * of the source project may now choose to remove the original placements. */
export function finishGlxCut(source: GlxClipboardSource, received?: Omit<GlxClipboardSource, 'cut'> & Pick<Copy, 'title' | 'placements'>) {
  const prior = copied?.source
  if (!copied || !prior?.cut || !source.cut || prior.documentId !== source.documentId || prior.epoch !== source.epoch ||
    prior.baseRevision !== source.baseRevision || prior.pageId !== source.pageId ||
    prior.blockIds.length !== source.blockIds.length || prior.blockIds.some(id => !source.blockIds.includes(id))) return
  // The original ticket owns the optional deletion only. Once a transfer has
  // committed, further Ctrl+V operations copy the independent received set.
  let destination: Copy | undefined
  if (received?.blockIds.length) {
    const { title, placements, ...source } = received
    const receipt: NonNullable<Copy['received']> = {}
    destination = { token: copied.token, title, placements, source, count: 0, received: receipt }
    // The receiving tab can be closed when a file or its folder is renamed.
    // Follow the confirmed move, never a Save As copy with matching block IDs.
    const subscribe = window.desktopAPI?.onWorkspaceFilesChanged ?? window.desktopAPI?.workspaceFiles?.subscribe
    stopFollowingCut = subscribe?.(({ resolvedRoot, relocations, trashedPaths }) => {
      if (!receipt.path || !resolvedRoot) return
      const root = resolvedRoot.replace(/[\\/]$/, '') + '/'
      if (relocations?.length) {
        const moves = relocations.map(({ from, to }) => ({ from: root + from, to: root + to }))
        receipt.path = movedWorkspaceSourcePath(receipt.path, moves) ?? receipt.path
      }
      if (!receipt.closed || !trashedPaths?.length) return
      const file = normalizeWorkspacePath(receipt.path)
      if (trashedPaths.some(path => {
        const removed = normalizeWorkspacePath(root + path)
        return file === removed || file.startsWith(removed + '/')
      })) {
        // A new file at this address cannot vouch for the old transfer.
        receipt.path = receipt.savedVersion = undefined
        setDestinationMissing(receipt, true)
      }
    })
  }
  copied = { ...copied, transferred: true, destination }
  delivery.dispatchEvent(new Event('complete'))
}

// Undo or discarding an unsaved paste invalidates the offer in the source
// tab. A redo of the same placements can restore that offer.
export function checkGlxCutDestination(snapshot: DocumentSnapshot, project: ProjectData, closed = false) {
  // After the source owner decides, the received copy still owns Ctrl+V.
  const destination = copied?.destination ?? copied
  if (!copied || !destination?.received) return
  const { received, source: target } = destination
  const { documentId, epoch, binding } = snapshot
  const file = binding.kind === 'file' ? binding : undefined
  if (target.documentId === documentId && target.epoch === epoch) {
    // The closed tab can render its discarded draft once more before unmount.
    if (received.closed || snapshot.revision < target.baseRevision) return
  } else {
    // Reopening the last saved location starts a new revision history.
    if (!received.closed || !sameWorkspacePath(received.path, file?.path)) return
    destination.source = { ...target, documentId, epoch, baseRevision: snapshot.revision }
  }
  received.closed = closed
  let missing: boolean
  if (closed && snapshot.dirty) {
    // Discarding edits leaves the last saved file, which can itself be
    // a save of the project with the paste undone.
    missing = !file?.version || received.savedVersion !== file.version
  } else {
    const present = new Set(project.canvas.blocks.map(block => block.id))
    missing = target.blockIds.some(id => !present.has(id))
    if (!snapshot.dirty) {
      received.path = file?.path
      received.savedVersion = !missing && file?.version || undefined
    }
  }
  setDestinationMissing(received, missing)
}

function setDestinationMissing(receipt: NonNullable<Copy['received']>, missing: boolean) {
  if (!copied || (copied.destination ?? copied).received !== receipt || missing === !!copied.destinationMissing) return
  copied = { ...copied, destinationMissing: missing }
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

function clipboardBatch(project: ProjectData, page: ProjectData['deck']['pages'][number], stateId: string | undefined, ticket: Ticket | string,
  area: HTMLElement, point?: { x: number; y: number }) {
  const pageId = page.id
  const operations: ProjectEditInput['operations'] = []
  function placed(ids: string[], reveal: boolean, changes?: Array<{ path: string; after: string }>) {
    const shown = project.canvas.states.find(s => s.pageId === pageId && (stateId ? s.id === stateId : s.initial))
    if (reveal && shown?.visibleBlockIds) operations.push({ op: 'state.update', stateId: shown.id,
      patch: { visibleBlockIds: [...shown.visibleBlockIds, ...ids] } })
    return { operations, ids, changes }
  }
  if (typeof ticket === 'string') {
    const { block, path, source } = prepareArtwork(project, page, '文字', point, ticket)
    operations.push({ op: 'block.place', block })
    return placed([block.id], true, [{ path, after: source }])
  }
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
  let ids = source.blockIds
  if (source.cut) {
    for (const b of originals) operations.push({ op: 'block.move', blockId: b.id,
      x: b.frame.x + offset.x, y: b.frame.y + offset.y, ...(crossPage && { pageId }) })
  } else {
    const [op] = duplicatePlacements(originals, offset.x, offset.y)
    operations.push({ ...op, ...(crossPage && { pageId }) })
    ids = op.copies.map(item => item.newBlockId)
  }
  return placed(ids, crossPage)
}

export function useGlxClipboard(props: Props) {
  const { root, active, project, snapshot, pageId, stateId, selected, onSelect, onError, onLocate, onTransfer, track, receive } = props
  const [notice, setNotice] = useState<{ ticket: Ticket; error?: string }>()
  const [surface, setSurface] = useState<HTMLElement | null>(null)
  const [removing, setRemoving] = useState(false)
  const live = useRef(props)
  const pending = useRef(false)
  const at = useRef<{ pageId: string; x: number; y: number } | undefined>(undefined)
  useLayoutEffect(() => { at.current = undefined }, [active, pageId, stateId, snapshot?.epoch])
  useLayoutEffect(() => {
    if (snapshot && project) checkGlxCutDestination(snapshot, project)
  }, [project, snapshot])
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
      if (event.button !== 0) return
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
      stopFollowingCut?.()
      stopFollowingCut = undefined
      copied = { token, source, title: page.title, placements: JSON.stringify(originals), count: 0 }
      at.current = undefined
      setNotice(cut ? { ticket: copied } : undefined)
    }
    const paste = async (event: ClipboardEvent) => {
      const data = event.clipboardData
      if (!owns(event) || !data || data.files?.length) return
      const token = data.getData(mime)
      const payload: Ticket | string | undefined = token ? copied?.destination ?? copied : data.getData('text/plain')
      if (!payload || (typeof payload === 'string' ? !payload.trim() : payload.transferred || payload.token !== token)) return
      event.preventDefault()
      event.stopPropagation()
      if (pending.current) return
      const ticket = typeof payload === 'string' ? undefined : payload
      const current = () => live.current.active && live.current.pageId === page.id && live.current.snapshot?.epoch === epoch
      try {
        const source = ticket?.source
        if (source && source.documentId !== documentId) {
          onTransfer({ ...source, blockIds: [...source.blockIds] })
          return
        }
        if (source && source.epoch !== epoch) throw new Error('原稿已重新打开，请重新选取原对象。')
        const point = at.current?.pageId === page.id ? at.current : undefined
        const { operations, ids, changes } = clipboardBatch(project, page, stateId, payload, area, point)
        pending.current = true
        const scope = { documentId, epoch, baseRevision: revision, operations }
        const result = await track(window.desktopAPI.glx!(changes
          ? { type: 'sources', ...scope, changes } : { type: 'project', ...scope }))
        receive(result)
        if (ticket === copied && source?.cut) {
          // Only the first successful paste moves. Subsequent pastes copy the
          // committed placements, including any new page, anchor and frame.
          const moved = modelToProjectData(result.model).canvas.blocks.filter(b => ids.includes(b.id))
          copied = { token, count: 0, title: page.title, placements: JSON.stringify(moved),
            source: { documentId, epoch, baseRevision: result.revision, pageId: page.id, blockIds: ids } }
        } else if (ticket) ticket.count++
        at.current = undefined
        setNotice(undefined)
        if (current()) { onError(''); onSelect(ids) }
      } catch (error) {
        if (!current()) return
        const message = error instanceof Error ? error.message : String(error)
        if (ticket && ticket === copied) setNotice({ ticket, error: message })
        else onError(message)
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
  const keep = ticket.transferred && (ticket.destinationMissing ? '接收工程未保留全部对象。' : keepReason(project, snapshot, source))
  const dismiss = () => {
    if (ticket === copied && source.cut) copied = ticket.destination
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
    style: { left: 'calc(var(--glx-controls-width) / 2)', top: 8, zIndex: 5, maxWidth: 'calc(var(--glx-controls-width) - 12px)' } },
  el('div', { style: { padding: '0 6px', overflowWrap: 'anywhere' } }, message),
  locate && el('button', { type: 'button', disabled: removing, onClick: () => onLocate!(source.pageId, source.blockIds) }, '定位原件'),
  el('button', { type: 'button', disabled: removing, onClick: dismiss }, ticket.transferred ? '保留原件' : source.cut ? '取消剪切' : '关闭'),
  ticket.transferred && !keep && !error && el('button', { type: 'button', disabled: removing, onClick: move }, '移走')), surface)
}
