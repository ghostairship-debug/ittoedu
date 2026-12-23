import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { blocksForPage } from '../../core/v2/guolingProject'
import type { ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { elementCardKey, elementCards } from '../workbench/elementCards/elementCardController'
import type { GlxInlineHit } from './glxInlineTarget'
import { surfaceLocalPoint } from './glxSurfaceGeometry'

interface Options {
  documentId: string
  root: RefObject<HTMLElement | null>
  active: boolean
  onPage(id: string): void
  select(ids: string[]): void
}

function visible(element: HTMLElement) {
  return element.isConnected && !element.closest('[hidden], [inert]') && getComputedStyle(element).visibility !== 'hidden'
    && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0
}
function pageIn(root: HTMLElement | null) {
  return root && [...root.querySelectorAll<HTMLElement>('.glx-surface-page[data-page-id]')].find(visible)
}
/** The outline has already been scaled and rotated by its placement. Measure
 * its center in page coordinates and keep the caption on that revision only. */
export function glxInlinePoint(root: HTMLElement | null, picked: GlxInlineHit) {
  const page = pageIn(root)
  const outline = page && [...page.querySelectorAll<HTMLElement>('.glx-inline-outline')].find(node =>
    visible(node) && node.closest<HTMLElement>('.glx-surface-block')?.dataset.blockId === picked.blockId)
  if (!page?.dataset.pageId || !outline) return
  const box = outline.getBoundingClientRect()
  const spot = picked.spot ?? { x: .5, y: .5 }
  const local = surfaceLocalPoint(page, { clientX: box.left + box.width * spot.x, clientY: box.top + box.height * spot.y })
  const { text, latex, imageIndex } = picked.hit
  const details = text?.trim() || latex || (imageIndex !== undefined ? `图片 ${imageIndex + 1}` : '')
  return { surfaceId: page.dataset.pageId, revision: picked.revision,
    x: Math.round(local.x * page.offsetWidth), y: Math.round(local.y * page.offsetHeight),
    rendered: (picked.hint ?? [picked.path, details].filter(Boolean).join(' · ')).slice(0, 512) }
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
export function useGlxAiCard({ documentId, root, active, onPage, select }: Options) {
  const anchors = useRef(new Map<string, DOMRect | null>())
  useLayoutEffect(() => {
    const entries = anchors.current
    return () => {
      for (const key of entries.keys()) elementCards.registerCapture(key, undefined)
      entries.clear()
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
        onPage(target.surfaceId)
        select((group ?? [target]).flatMap(item => item.kind === 'course-instance' ? [item.instanceId] : []))
        return true
      },
    })
  }, [documentId, root, active, onPage, select])
  return useCallback((ids: string[], label?: string, rect?: DOMRect) => {
    const page = active && pageIn(root.current), surfaceId = page && page.dataset.pageId
    if (!page || !surfaceId) return
    const targets: ExecutionSelectionTarget[] = ids.length
      ? [...new Set(ids)].map(instanceId => ({ kind: 'course-instance', surfaceId, instanceId }))
      : [{ kind: 'course-surface', surfaceId }]
    const bounds = measure(page, targets)
    if (!bounds) return
    const title = label?.trim() || (ids.length ? targets.length > 1 ? `已选 ${targets.length} 个对象` : '所选对象' : '当前页面')
    const key = elementCards.ensure({ documentId, target: targets[0]!, group: targets, label: title })
    anchors.current.set(key, rect?.width && rect.height ? new DOMRect((rect.left - bounds.left) / bounds.width,
      (rect.top - bounds.top) / bounds.height, rect.width / bounds.width, rect.height / bounds.height) : null)
    elementCards.registerCapture(key, async () => {
      const snapshot = await workbenchSelection.prepare(documentId)
      const blocks = blocksForPage(modelToProjectData(snapshot.model), surfaceId)
      for (const target of targets) if (target.kind === 'course-instance') {
        const block = blocks.find(value => value.id === target.instanceId)
        if (!block || block.hidden) throw new Error('所选对象已移除或隐藏，请重新选择。')
        if (block.locked) throw new Error('所选对象已锁定，请先在图层中解锁。')
      }
      return { ...captureSelection(snapshot, targets, title), visibleContext: label?.trim() }
    })
    elementCards.reveal(key)
    window.dispatchEvent(new Event('guoling:text-card-anchor-changed'))
    requestAnimationFrame(() => {
      const panel = [...document.querySelectorAll<HTMLElement>('[data-element-card-key]')].find(node => node.dataset.elementCardKey === key)
      panel?.querySelector('textarea')?.focus({ preventScroll: true })
    })
  }, [documentId, root, active])
}
