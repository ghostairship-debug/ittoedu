import type { ComponentNavigationTransition } from '../../../shared/contracts/component-platform/navigationMotion'

interface NativeTransition { ready: Promise<void>; finished: Promise<void>; updateCallbackDone: Promise<void>; skipTransition(): void }
type TransitionDocument = Document & { startViewTransition?: (update: () => Promise<void>) => NativeTransition }
let sequence = 0
const active = new WeakMap<Document, { abort(): void; inputReady: Promise<void> }>()
const localActive = new WeakMap<HTMLElement, () => void>()

/** A document snapshot transition can temporarily take the live DOM out of hit testing. */
export async function waitForNavigationInputReady(document: Document): Promise<void> {
  let transition = active.get(document)
  while (transition) {
    await transition.inputReady
    transition = active.get(document)
  }
}

/** Presentation only: the supplied navigation owner performs the single fact commit. */
export async function presentNavigationTransition(
  root: HTMLElement, transition: ComponentNavigationTransition,
  commit: () => Promise<boolean>, signal: AbortSignal,
  options?: { scope?: 'document' | 'container' },
): Promise<boolean> {
  if (signal.aborted) return false
  if (transition.effect === 'none' || transition.durationMs === 0) return commit()
  const document = root.ownerDocument as TransitionDocument
  if (options?.scope !== 'container' && !document.startViewTransition || document.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return commit()
  const direction = transition.direction ?? 'left', horizontal = direction === 'left' || direction === 'right'
  const distance = direction === 'left' || direction === 'up' ? -8 : 8
  const shift = (value: number) => `translate${horizontal ? 'X' : 'Y'}(${value}%)`
  const preset = transition.effect === 'slide' ? {
    outgoing: [{ transform: shift(0), opacity: 1 }, { transform: shift(distance), opacity: 0 }],
    incoming: [{ transform: shift(-distance), opacity: 0 }, { transform: shift(0), opacity: 1 }],
  } : transition.effect === 'zoom' ? {
    outgoing: [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.04)', opacity: 0 }],
    incoming: [{ transform: 'scale(.96)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
  } : { outgoing: [{ opacity: 1 }, { opacity: 0 }], incoming: [{ opacity: 0 }, { opacity: 1 }] }
  const outgoing: NonNullable<ComponentNavigationTransition['outgoing']> = transition.outgoing ?? { keyframes: preset.outgoing }
  const incoming: NonNullable<ComponentNavigationTransition['incoming']> = transition.incoming ?? { keyframes: preset.incoming }
  const timing = (value: typeof outgoing) => ({ duration: transition.durationMs ?? (transition.effect ? 240 : 300), easing: transition.easing ?? (transition.effect ? 'ease-out' : 'linear'), ...value.timing, fill: 'both' as const })
  // Parse submitted keyframes/easing before committing a destination.
  for (const track of [outgoing, incoming]) if (typeof KeyframeEffect !== 'undefined') new KeyframeEffect(null, track.keyframes.map(frame => ({ ...frame })), timing(track))
  if (options?.scope === 'container') {
    if (!root.animate) return commit()
    // The current container is the only live world. Finish its outgoing track,
    // commit once, then animate the new presentation on the same viewport.
    // Unlike document ViewTransition, this never acquires another container's slot.
    localActive.get(root)?.()
    const animations: Animation[] = []
    const abort = () => { for (const animation of animations) animation.cancel() }
    localActive.set(root, abort)
    signal.addEventListener('abort', abort, { once: true })
    const play = async (track: typeof outgoing) => {
      if (signal.aborted) return false
      const animation = root.animate(track.keyframes.map(frame => ({ ...frame })), {
        ...timing(track), ...(track.timing?.duration === undefined ? { duration: (transition.durationMs ?? 240) / 2 } : {}),
      })
      animations.push(animation)
      return animation.finished.then(() => !signal.aborted, () => false)
    }
    try {
      if (!await play(outgoing) || signal.aborted) return false
      if (!await commit() || signal.aborted) return false
      for (const animation of animations) animation.cancel()
      return await play(incoming) && !signal.aborted
    } finally {
      signal.removeEventListener('abort', abort)
      abort()
      if (localActive.get(root) === abort) localActive.delete(root)
    }
  }
  active.get(document)?.abort()
  const name = `guoling-navigation-${++sequence}`, html = document.documentElement
  const previousRoot = [root.style.getPropertyValue('view-transition-name'), root.style.getPropertyPriority('view-transition-name')]
  const previousHtml = [html.style.getPropertyValue('view-transition-name'), html.style.getPropertyPriority('view-transition-name')]
  const style = document.createElement('style')
  style.textContent = `::view-transition { pointer-events:none } ::view-transition-group(${name}), ::view-transition-old(${name}), ::view-transition-new(${name}) { animation:none !important; mix-blend-mode:normal !important }`
  document.head.append(style)
  html.style.setProperty('view-transition-name', 'none', 'important')
  root.style.setProperty('view-transition-name', name, 'important')
  const animations: Animation[] = []
  let native: NativeTransition | undefined, cleaned = false, accepted = false
  let inputReady!: () => void
  const current = { abort: () => { native?.skipTransition(); cleanup() },
    inputReady: new Promise<void>(resolve => { inputReady = resolve }) }
  const cleanup = () => {
    if (cleaned) return; cleaned = true
    animations.forEach(animation => animation.cancel()); style.remove()
    root.style.setProperty('view-transition-name', previousRoot[0]!, previousRoot[1])
    html.style.setProperty('view-transition-name', previousHtml[0]!, previousHtml[1])
    const ready = () => {
      if (active.get(document) === current) active.delete(document)
      inputReady()
    }
    if (native) void native.finished.then(ready, ready)
    else ready()
  }
  active.set(document, current); signal.addEventListener('abort', current.abort, { once: true })
  try {
    native = document.startViewTransition(async () => {
      if (signal.aborted || cleaned) return
      accepted = await commit()
    })
    // Observe every native promise even if cancellation races readiness.
    void native.finished.catch(() => {}); void native.updateCallbackDone.catch(() => {})
    // Snapshot capture may time out before the browser invokes the update.
    // Keep the navigation alive for that same callback, without replaying it.
    try { await native.ready }
    catch {
      if (signal.aborted || cleaned) return false
      await native.updateCallbackDone
      return accepted && !signal.aborted && !cleaned
    }
    if (!accepted || signal.aborted || cleaned) { native.skipTransition(); return false }
    for (const [kind, track] of [['old', outgoing], ['new', incoming]] as const) {
      animations.push(html.animate(track.keyframes.map(frame => ({ ...frame })), { ...timing(track), pseudoElement: `::view-transition-${kind}(${name})` }))
    }
    const completed = await Promise.all(animations.map(animation => animation.finished.then(() => true, () => false)))
    native.skipTransition()
    await native.finished
    return completed.every(Boolean) && !signal.aborted
  } catch (error) {
    native?.skipTransition()
    if (signal.aborted) return false
    throw error
  } finally { signal.removeEventListener('abort', current.abort); cleanup() }
}
