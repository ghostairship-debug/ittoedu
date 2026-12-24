import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../document/fileResourceMime'
import { isGlxImage } from './glxImageDisplay'

type Block = ProjectData['canvas']['blocks'][number]
type Action = NonNullable<Block['onClick']>

export function canClickPlacement(path: string) {
  return isGlxImage(path) || /\.(?:docx|xlsx|pptx)$/i.test(path) || /^(audio|video)\//.test(fileResourceMime(path))
}

/** Image gestures run on the canvas, outside both the source and target frames.
 * Pointer capture keeps the drag in that coordinate space across frame edges. */
export function bindImageGesture(item: HTMLElement, action: Action, activate: (event: PointerEvent) => void) {
  const trigger = action.trigger!
  const drop = trigger === 'drop'
  const surface = item.firstElementChild as HTMLElement | null
  const events = new AbortController()
  const options = { signal: events.signal }
  const { cursor, touchAction, translate } = item.style
  const hit = surface?.style.pointerEvents
  if (surface) surface.style.pointerEvents = 'none'
  item.style.touchAction = drop ? 'none' : trigger === 'dblclick' ? 'manipulation' :
    trigger === 'swipe-left' || trigger === 'swipe-right' ? 'pan-y' : 'pan-x'
  item.style.cursor = drop ? 'grab' : 'pointer'
  let pointer: PointerEvent | undefined, tap: PointerEvent | undefined, moved = false
  function reset() {
    if (pointer && item.hasPointerCapture(pointer.pointerId)) item.releasePointerCapture(pointer.pointerId)
    pointer = undefined
    if (drop) {
      item.style.translate = translate
      item.style.cursor = 'grab'
    }
  }
  item.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || pointer || event.defaultPrevented) return
    // Otherwise a miss can select the image and the next drag starts a
    // browser data transfer instead of retrying the author's gesture.
    event.preventDefault()
    pointer = event
    moved = false
    item.setPointerCapture(event.pointerId)
    if (drop) item.style.cursor = 'grabbing'
  }, options)
  item.addEventListener('pointermove', event => {
    if (!pointer || event.pointerId !== pointer.pointerId) return
    const dx = event.clientX - pointer.clientX, dy = event.clientY - pointer.clientY
    moved ||= Math.hypot(dx, dy) >= 6
    if (!drop || !moved) return
    // Translation is local to the canvas. Invert its actual displayed
    // transform, including the intermediate angle of a moving camera.
    const world = item.closest('.glx-surface-world') ?? item.parentElement!
    const transform = getComputedStyle(world).transform
    const local = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform).inverse()
    item.style.translate = (local.a * dx + local.c * dy) + 'px ' + (local.b * dx + local.d * dy) + 'px'
  }, options)
  for (const type of ['pointercancel', 'lostpointercapture'] as const) item.addEventListener(type, event => {
    if (pointer?.pointerId === event.pointerId) { reset(); tap = undefined }
  }, options)
  item.addEventListener('pointerup', event => {
    if (!pointer || event.pointerId !== pointer.pointerId) return
    const dx = event.clientX - pointer.clientX, dy = event.clientY - pointer.clientY
    moved ||= Math.hypot(dx, dy) >= 6
    reset()
    if (item.closest('[hidden],[inert]')) return
    if (trigger === 'dblclick') {
      const previous = tap
      tap = undefined
      if (moved) return
      if (previous && previous.pointerType === event.pointerType && event.timeStamp - previous.timeStamp < 450 &&
          Math.hypot(event.clientX - previous.clientX, event.clientY - previous.clientY) < 24) activate(event)
      else tap = event
    } else if (drop && moved) {
      const target = document.elementsFromPoint(event.clientX, event.clientY).find(element => !item.contains(element))
      const block = target?.closest<HTMLElement>('[data-block-id],[data-block]')
      if (block && (block.dataset.blockId ?? block.dataset.block) === action.dropBlockId) activate(event)
    } else if (Math.max(Math.abs(dx), Math.abs(dy)) >= 32) {
      const direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down')
      if (trigger === 'swipe-' + direction) activate(event)
    }
  }, options)
  return () => {
    events.abort()
    reset()
    item.style.cursor = cursor
    item.style.touchAction = touchAction
    if (surface) surface.style.pointerEvents = hit ?? ''
  }
}

export function listenPlacementGestures(root: HTMLElement, blocks: Block[], navigate: (event: MessageEvent) => void) {
  const stops: (() => void)[] = []
  for (const block of blocks) {
    const action = block.onClick
    if (!action?.trigger || action.disabled || !isGlxImage(block.path)) continue
    const items = root.querySelectorAll<HTMLElement>('[data-block-id="' + CSS.escape(block.id) + '"]')
    for (const item of items) {
      // A reveal can change this block's visibility without changing the
      // active camera or rerunning the page listener.
      if (item.parentElement?.closest('[hidden],[inert]')) continue
      stops.push(bindImageGesture(item, action, event => {
        const source = item.querySelector('iframe')?.contentWindow
        if (source) navigate(new MessageEvent('message', { source, data: {
          type: 'glx.navigate', placement: true, trigger: action.trigger, input: event.isTrusted ? event.pointerType : undefined,
        } }))
      }))
    }
  }
  return () => { for (const stop of stops) stop() }
}

// Serialized for the standalone reader. Keep the animation and its lifecycle
// self-contained so preview, direct rehearsal and delivery use the same timing.
export function placementPlayer() {
  type Pending = { animation: Animation; navigating: boolean; action: Action }
  const running = new Map<HTMLElement, Pending>()

  function emphasizePlacement(element: HTMLElement, seconds: number) {
    if (!seconds || !element.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    return element.animate([{ scale: '1' }, { scale: '1.06' }, { scale: '1' }],
      { duration: seconds * 1000, easing: 'ease-in-out' })
  }

  function cancelPlacementClicks(root: Element) {
    for (const [item, { animation }] of running) if (root.contains(item)) {
      running.delete(item)
      animation.cancel()
    }
  }

  // These animations belong to the canvas outside the page's frame. Keep
  // their actual playhead and release the old visit if it was replaced.
  function pausePlacementClicks(root: Element) {
    const held = new Map<HTMLElement, Pending>()
    for (const [item, pending] of running) {
      if (!item.isConnected) { cancelPlacementClicks(item); continue }
      if (!root.contains(item) || pending.animation.playState !== 'running') continue
      pending.animation.pause()
      held.set(item, pending)
    }
    return (resume?: (item: HTMLElement, action: Action) => boolean) => {
      for (const [item, pending] of held) {
        if (running.get(item) !== pending) continue
        if (item.isConnected && root.contains(item) && resume?.(item, pending.action)) pending.animation.play()
        else cancelPlacementClicks(item)
      }
      held.clear()
    }
  }

  function runPlacementClick(element: HTMLElement, action: Action, go: (target: { pageId?: string; cameraId?: string; stateId?: string; back?: boolean }) => void) {
    if (action.disabled || running.has(element) || !element.isConnected || element.closest('[hidden],[inert]')) return
    const page = element.closest('[data-page],[data-page-id]')
    const navigating = !!(action.pageId || action.back)
    if (page && navigating) {
      for (const [item, pending] of running) {
        if (pending.navigating && page.contains(item)) cancelPlacementClicks(item)
      }
    }
    const finish = () => {
      if (navigating && element.isConnected && !element.closest('[hidden],[inert],[data-preview="false"]'))
        go(action.back ? { back: true } : { pageId: action.pageId, cameraId: action.cameraId, ...(action.stateId && { stateId: action.stateId }) })
    }
    const animation = emphasizePlacement(element, action.emphasis?.seconds ?? 0)
    if (!animation) return finish()
    running.set(element, { animation, navigating, action })
    animation.finished.then(() => {
      if (running.get(element)?.animation !== animation) return
      running.delete(element)
      finish()
    }, () => { if (running.get(element)?.animation === animation) running.delete(element) })
  }
  return { emphasizePlacement, runPlacementClick, pausePlacementClicks, cancelPlacementClicks }
}

export const { emphasizePlacement, runPlacementClick, pausePlacementClicks, cancelPlacementClicks } = placementPlayer()
