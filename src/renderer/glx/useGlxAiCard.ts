import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { glxFieldReference } from '../workbench/regions/glxRegionTargets'
import { elementCardKey, elementCards } from '../workbench/elementCards/elementCardController'
import type { GlxInlineHit } from './glxInlineTarget'
import { surfaceLocalPoint, surfacePointProjection } from './glxSurfaceGeometry'
import './glxPinnedReference.css'

interface Options {
  documentId: string
  project?: ProjectData
  snapshot?: DocumentSnapshot
  root: RefObject<HTMLElement | null>
  active: boolean
  onPage(id: string): void
  select(ids: string[]): void
}

function selectionLabel(project: ProjectData | undefined, surfaceId: string, ids: readonly string[]) {
  if (!ids.length) return project?.deck.pages.find(page => page.id === surfaceId)?.title || '当前页面'
  const blocks = project ? blocksForPage(project, surfaceId) : []
  const counts = new Map<string, number>()
  const labels = new Map<string, { name: string; position: number }>()
  for (const block of blocks) {
    const name = block.name?.trim() || block.path.split('/').at(-1) || block.id
    const position = (counts.get(name) ?? 0) + 1
    counts.set(name, position)
    labels.set(block.id, { name, position })
  }
  if (ids.some(id => !labels.has(id))) return ids.length > 1 ? `已选 ${ids.length} 个对象` : '所选对象'
  return ids.map(id => {
    const { name, position } = labels.get(id)!
    return counts.get(name) === 1 ? name : `${name} · ${position}`
  }).join('、')
}

function visible(element: HTMLElement) {
  return element.isConnected && !element.closest('[hidden], [inert]') && getComputedStyle(element).visibility !== 'hidden'
    && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0
}
function pageIn(root: HTMLElement | null) {
  return root && [...root.querySelectorAll<HTMLElement>('.glx-surface-page[data-page-id]')].find(visible)
}
/** Share one compact, descriptive reference between the composer and the card.
 * It never changes the selection or the grant sent to Main. */
function hitCaption(picked: GlxInlineHit, project?: ProjectData) {
  const { text, latex, imageIndex } = picked.hit
  const detail = text?.trim() || latex || (imageIndex !== undefined ? `图片 ${imageIndex + 1}` : '')
  const caption = picked.hint ?? [picked.path, detail].filter(Boolean).join(' · ')
  if (!project || picked.hint && !picked.confirmedField) return caption.slice(0, 512)
  const field = glxFieldReference(project.files, picked.path, picked.hit, picked.confirmedField)
  if (!field) return caption.slice(0, 512)
  const { sourcePath, from, to, record, key } = field
  const source = project.files[sourcePath] as string
  const context = !record && !picked.hint
    ? (source.slice(Math.max(0, from - 28), from) + '…' + source.slice(to, to + 28)).replace(/\s+/g, ' ') : ''
  const address = [sourcePath, record && '记录 ' + record, key && '字段 ' + key,
    `UTF-16 [${from},${to})`, context && '邻文 ' + context].filter(Boolean).join(' · ')
  return address.length < 480 ? caption.slice(0, 511 - address.length) + '\n' + address : caption.slice(0, 512)
}

// Keep display geometry local to this workspace. Only the actual click and
// its bounded description are part of the existing reference protocol.
type Point = { surfaceId: string; stateId?: string | null; revision: number; x: number; y: number; rendered?: string }
const pointKey = (p: Point) => JSON.stringify([p.surfaceId, p.stateId, p.revision, p.x, p.y, p.rendered])
const boxes = new WeakMap<HTMLElement, Map<string, { x: number; y: number; w: number; h: number; blockId?: string }>>()
function activeState(root: HTMLElement | null, surfaceId: string, project?: ProjectData) {
  return root?.dataset.stateId || project?.canvas.states.find(s => s.pageId === surfaceId && s.initial)?.id || null
}

/** The outline has already been scaled and rotated by its placement. Measure
 * its center in page coordinates and keep the caption on that revision only. */
export function glxInlinePoint(root: HTMLElement | null, picked: GlxInlineHit, project?: ProjectData) {
  const page = pageIn(root)
  const outline = page && [...page.querySelectorAll<HTMLElement>('.glx-inline-outline:not(.glx-inline-hover)')].find(node =>
    visible(node) && node.closest<HTMLElement>('.glx-surface-block')?.dataset.blockId === picked.blockId)
  if (!page?.dataset.pageId || !outline) return
  const box = outline.getBoundingClientRect()
  const spot = picked.spot ?? { x: .5, y: .5 }
  const local = surfaceLocalPoint(page, { clientX: box.left + box.width * spot.x, clientY: box.top + box.height * spot.y })
  const point = { surfaceId: page.dataset.pageId, revision: picked.revision, stateId: activeState(root, page.dataset.pageId, project),
    x: Math.round(local.x * page.offsetWidth), y: Math.round(local.y * page.offsetHeight),
    rendered: hitCaption(picked, project) }
  if (root) {
    const map = boxes.get(root) ?? new Map()
    const projectPoint = surfacePointProjection(page)
    const center = projectPoint({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })
    const zoom = Number(page.closest<HTMLElement>('.glx-surface-world')?.dataset.zoom || 1)
    const w = box.width / zoom, h = box.height / zoom
    const key = pointKey(point)
    map.delete(key)
    map.set(key, { x: center.x * page.offsetWidth - w / 2, y: center.y * page.offsetHeight - h / 2, w, h, blockId: picked.blockId })
    if (map.size > 32) map.delete(map.keys().next().value)
    boxes.set(root, map)
  }
  return point
}

function showPins(root: HTMLElement, snapshot: DocumentSnapshot, project?: ProjectData) {
  const pin = workbenchSelection.getPinned(snapshot.documentId)
  if (!pin || pin.epoch !== snapshot.epoch || pin.revision !== snapshot.revision) return
  const page = pageIn(root), id = page?.dataset.pageId
  if (!page || !id) return
  const stateId = activeState(root, id, project)
  const blocks = new Set<string>()
  const markers: HTMLElement[] = []
  for (const point of pin.pinnedPoints ?? []) {
    if (point.surfaceId !== id || point.stateId !== stateId || point.epoch !== snapshot.epoch || point.revision !== snapshot.revision) continue
    const box = boxes.get(root)?.get(pointKey(point))
    const marker = document.createElement('div')
    marker.className = 'glx-reference-pin'
    marker.setAttribute('aria-hidden', 'true')
    const { x, y, w, h } = box ?? { x: point.x - 7, y: point.y - 7, w: 14, h: 14 }
    Object.assign(marker.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
    if (box?.blockId) blocks.add(box.blockId)
    page.append(marker)
    markers.push(marker)
  }
  const framed: HTMLElement[] = []
  for (const target of pin.targets) {
    if (target.kind !== 'course-instance' || target.surfaceId !== id || blocks.has(target.instanceId) ||
      target.stateId && target.stateId !== stateId) continue
    const node = [...page.querySelectorAll<HTMLElement>('.glx-surface-block')].find(el => el.dataset.blockId === target.instanceId)
    if (node) { node.dataset.referencePinned = 'true'; framed.push(node) }
  }
  return () => {
    for (const marker of markers) marker.remove()
    for (const node of framed) delete node.dataset.referencePinned
  }
}
function measure(page: HTMLElement, targets: readonly ExecutionSelectionTarget[]) {
  const blocks = [...page.querySelectorAll<HTMLElement>('.glx-surface-block[data-block-id]')]
  const rects: DOMRect[] = []
  for (const target of targets) {
    if (target.kind !== 'course-instance' && target.kind !== 'course-surface' || page.dataset.pageId !== target.surfaceId) return null
    const node = target.kind === 'course-surface' ? page : blocks.find(block => block.dataset.blockId === target.instanceId)
    if (!node || !visible(node)) return null
    rects.push(node.getBoundingClientRect())
  }
  if (rects.length < 2) return rects[0] ?? null
  const x = Math.min(...rects.map(r => r.left)), y = Math.min(...rects.map(r => r.top))
  return new DOMRect(x, y, Math.max(...rects.map(r => r.right)) - x, Math.max(...rects.map(r => r.bottom)) - y)
}

/** Keep sub-element hit geometry relative to the live placement, independently of the conversation draft. */
export function useGlxAiCard({ documentId, project, snapshot, root, active, onPage, select }: Options) {
  const anchors = useRef(new Map<string, DOMRect | null>())
  useLayoutEffect(() => {
    if (!active || !snapshot || !root.current) return
    const host = root.current
    let clear = showPins(host, snapshot, project)
    const release = workbenchSelection.subscribe(() => { clear?.(); clear = showPins(host, snapshot, project) })
    return () => { release(); clear?.() }
  })
  useLayoutEffect(() => {
    elementCards.setReferenceView(documentId, project && snapshot?.documentId === documentId ? { snapshot, project } : undefined)
  }, [documentId, project, snapshot])
  useLayoutEffect(() => {
    const entries = anchors.current
    return () => {
      for (const key of entries.keys()) elementCards.registerCapture(key, undefined)
      entries.clear()
      elementCards.setReferenceView(documentId, undefined)
    }
  }, [documentId])
  useLayoutEffect(() => {
    if (!active) return
    return workbenchSelection.registerTargetView(documentId, {
      root: () => pageIn(root.current)?.closest<HTMLElement>('.glx-surface-viewport') ?? root.current,
      rect(target, group) {
        const page = pageIn(root.current)
        const box = page && measure(page, group ?? [target])
        if (!box) return null
        const hit = anchors.current.get(elementCardKey(documentId, target, group))
        return hit ? new DOMRect(box.left + hit.x * box.width, box.top + hit.y * box.height,
          hit.width * box.width, hit.height * box.height) : box
      },
      select(target, group) {
        if (target.kind !== 'course-instance' && target.kind !== 'course-surface') return false
        const page = pageIn(root.current)
        if (!page || page.dataset.pageId === target.surfaceId && !measure(page, group ?? [target])) return false
        if (page.dataset.pageId !== target.surfaceId) onPage(target.surfaceId)
        select((group ?? [target]).flatMap(item => item.kind === 'course-instance' ? [item.instanceId] : []))
        return true
      },
    })
  }, [documentId, root, active, onPage, select])
  return useCallback((ids: string[], label?: string, rect?: DOMRect, inline?: { picked: GlxInlineHit; stateId?: string }) => {
    const page = active && pageIn(root.current), surfaceId = page && page.dataset.pageId
    if (!page || !surfaceId) return
    const targets: ExecutionSelectionTarget[] = ids.length
      ? [...new Set(ids)].map(instanceId => ({ kind: 'course-instance', surfaceId, instanceId }))
      : [{ kind: 'course-surface', surfaceId }]
    const bounds = measure(page, targets)
    if (!bounds) return
    const title = label?.trim() || selectionLabel(project, surfaceId, [...new Set(ids)]) || '所选对象'
    const key = elementCards.ensure({ documentId, target: targets[0]!, group: targets, label: title })
    anchors.current.set(key, rect?.width && rect.height ? new DOMRect((rect.left - bounds.left) / bounds.width,
      (rect.top - bounds.top) / bounds.height, rect.width / bounds.width, rect.height / bounds.height) : null)
    elementCards.registerCapture(key, async () => {
      const snapshot = await workbenchSelection.prepare(documentId)
      const current = modelToProjectData(snapshot.model)
      const blocks = blocksForPage(current, surfaceId)
      for (const target of targets) if (target.kind === 'course-instance') {
        const block = blocks.find(value => value.id === target.instanceId)
        if (!block || block.hidden) throw new Error('所选对象已移除或隐藏，请重新选择。')
        if (block.locked) throw new Error('所选对象已锁定，请先在图层中解锁。')
      }
      let visibleContext = label?.trim()
      if (inline) {
        const { picked, stateId } = inline
        const original = picked.blockId ? blocks.find(block => block.id === picked.blockId)
          : current.deck.pages.find(item => item.id === surfaceId)
        const live = original?.path === picked.path && snapshot.revision === picked.revision
        visibleContext = ['页面 ' + surfaceId, stateId && '分支 ' + stateId, picked.blockId && '放置 ' + picked.blockId, live ? hitCaption(picked, current)
          : '打开卡片后原稿已变化，原定位已过期，需核对当前内容。' + (picked.hit.text?.slice(0, 128) ?? '')].filter(Boolean).join(' · ')
      }
      return { ...captureSelection(snapshot, targets, title), visibleContext }
    })
    elementCards.reveal(key)
    window.dispatchEvent(new CustomEvent('guoling:text-card-anchor-changed', { detail: key }))
    requestAnimationFrame(() => {
      const panel = [...document.querySelectorAll<HTMLElement>('[data-element-card-key]')].find(node => node.dataset.elementCardKey === key)
      panel?.querySelector('textarea')?.focus({ preventScroll: true })
    })
  }, [documentId, project, root, active])
}
