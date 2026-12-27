import { useLayoutEffect, useState, type RefObject } from 'react'

/** The inspector docks on a wide canvas and overlays a narrow one. Opening
 * the overlay should not change the author's preference for the dock. */
export function useGlxInspectorLayout(root: RefObject<HTMLElement | null>, ready: boolean) {
  const [compact, setCompact] = useState(false)
  const [docked, setDocked] = useState(() => window.innerWidth >= 1080)
  const [overlay, setOverlay] = useState(false)
  useLayoutEffect(() => {
    const host = root.current
    if (!ready || !host) return
    const measure = () => {
      // An inactive tab has no layout. Keep its last visible arrangement.
      const width = host.clientWidth
      if (width) setCompact(width <= 820)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [root, ready])
  return { compact, inspector: compact ? overlay : docked, setInspector: compact ? setOverlay : setDocked }
}
