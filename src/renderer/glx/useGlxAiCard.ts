import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { modelToProjectData } from '../../core/v2/glxDocumentModel'
import { blocksForPage, type ProjectData } from '../../core/v2/guolingProject'
import type { ExecutionSelectionTarget } from '../../shared/workbench/executionDesktop'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import { captureSelection, workbenchSelection } from '../workbench/SelectionContextController'
import { glxFieldReference } from '../workbench/regions/glxRegionTargets'
import { elementCardKey, elementCards } from '../workbench/elementCards/elementCardController'
import type { GlxInlineHit } from './glxInlineTarget'
import { surfaceLocalPoint } from './glxSurfaceGeometry'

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
  const title = (block: typeof blocks[number]) => block.name?.trim() || block.path.split('/').at(-1)
  const first = blocks.find(block => block.id === ids[0])
  if (!first) return ids.length > 1 ? `已选 ${ids.length} 个对象` : '所选对象'
  const name = title(first)
  const same = blocks.filter(block => title(block) === name)
  const label = same.length > 1 ? `${name} · ${same.indexOf(first) + 1}` : name
  return ids.length > 1 ? `${label} 等 ${ids.length} 项` : label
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

/** The outline has already been scaled and rotated by its placement. Measure
 * its center in page coordinates and keep the caption on that revision only. */
export function glxInlinePoint(root: HTMLElement | null, picked: GlxInlineHit, project?: ProjectData) {
  const page = pageIn(root)
  const outline = page && [...page.querySelectorAll<HTMLElement>('.glx-inline-outline')].find(node =>
    visible(node) && node.closest<HTMLElement>('.glx-surface-block')?.dataset.blockId === picked.blockId)
  if (!page?.dataset.pageId || !outline) return
  const box = outline.getBoundingClientRect()
  const spot = picked.spot ?? { x: .5, y: .5 }
  const local = surfaceLocalPoint(page, { clientX: box.left + box.width * spot.x, clientY: box.top + box.height * spot.y })
  return { surfaceId: page.dataset.pageId, revision: picked.revision,
    x: Math.round(local.x * page.offsetWidth), y: Math.round(local.y * page.offsetHeight),
    rendered: hitCaption(picked, project) }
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
