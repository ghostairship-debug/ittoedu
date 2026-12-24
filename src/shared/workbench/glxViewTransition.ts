import type { ProjectData } from '../../core/v2/guolingProject'

type Transition = {
  from?: string
  camera?: { seconds?: number; easing?: string }
  transition?: ProjectData['deck']['pages'][number]['transition']
  pageChanged: boolean
}

/** Serialized into the reader as well as used by the editing surface. */
export function glxViewTransition(world: HTMLElement, { from, camera, transition, pageChanged }: Transition) {
  const seconds = pageChanged ? transition?.seconds : camera?.seconds
  if (!seconds || !world.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const duration = seconds * 1000
  if (pageChanged) {
    const start = { left: '-12% 0', right: '12% 0', top: '0 -12%', bottom: '0 12%' }[transition?.from ?? 'right']
    return world.animate(transition?.effect === 'slide'
      ? [{ translate: start }, { translate: '0 0' }] : [{ opacity: 0 }, { opacity: 1 }], { duration, easing: transition?.easing ?? 'ease-out' })
  }
  if (!from || from === world.style.transform) return
  const easing = camera?.easing && window.CSS?.supports('animation-timing-function', camera.easing) ? camera.easing : 'ease-in-out'
  return world.animate([{ transform: from }, { transform: world.style.transform }], { duration, easing })
}
