import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../document/fileResourceMime'
import { isGlxImage } from './glxImageDisplay'

type Action = NonNullable<ProjectData['canvas']['blocks'][number]['onClick']>

export function canClickPlacement(path: string) {
  return isGlxImage(path) || /\.(?:docx|xlsx|pptx)$/i.test(path) || /^(audio|video)\//.test(fileResourceMime(path))
}

// Serialized for the standalone reader. Keep the animation and its lifecycle
// self-contained so preview, direct rehearsal and delivery use the same timing.
export function placementPlayer() {
  const running = new Map<HTMLElement, { animation: Animation; navigating: boolean }>()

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

  function runPlacementClick(element: HTMLElement, action: Action, go: (target: { pageId: string; cameraId?: string }) => void) {
    if (running.has(element) || !element.isConnected || element.closest('[hidden],[inert]')) return
    const page = element.closest('[data-page],[data-page-id]')
    if (page && action.pageId) {
      for (const [item, pending] of running) {
        if (pending.navigating && page.contains(item)) cancelPlacementClicks(item)
      }
    }
    const finish = () => {
      if (action.pageId && element.isConnected && !element.closest('[hidden],[inert],[data-preview="false"]'))
        go({ pageId: action.pageId, cameraId: action.cameraId })
    }
    const animation = emphasizePlacement(element, action.emphasis?.seconds ?? 0)
    if (!animation) return finish()
    running.set(element, { animation, navigating: !!action.pageId })
    animation.finished.then(() => {
      if (running.get(element)?.animation !== animation) return
      running.delete(element)
      finish()
    }, () => { if (running.get(element)?.animation === animation) running.delete(element) })
  }
  return { emphasizePlacement, runPlacementClick, cancelPlacementClicks }
}

export const { emphasizePlacement, runPlacementClick, cancelPlacementClicks } = placementPlayer()
