type Transition = {
  from?: string
  camera?: { seconds?: number; easing?: string }
  transition?: { seconds: number; effect: 'fade' | 'slide' }
  pageChanged: boolean
}

/** Serialized into the reader as well as used by the editing surface. */
export function glxViewTransition(world: HTMLElement, { from, camera, transition, pageChanged }: Transition) {
  const seconds = pageChanged ? transition?.seconds : camera?.seconds
  if (!seconds || !world.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const duration = seconds * 1000
  if (pageChanged) return world.animate(transition?.effect === 'slide'
    ? [{ translate: '12% 0' }, { translate: '0 0' }] : [{ opacity: 0 }, { opacity: 1 }], { duration, easing: 'ease-out' })
  if (!from || from === world.style.transform) return
  const easing = camera?.easing && window.CSS?.supports('animation-timing-function', camera.easing) ? camera.easing : 'ease-in-out'
  return world.animate([{ transform: from }, { transform: world.style.transform }], { duration, easing })
}
