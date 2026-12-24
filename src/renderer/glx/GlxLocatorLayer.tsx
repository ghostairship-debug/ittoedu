import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { GlxLocator } from '../../shared/html/v2/glxLocators'
import type { InlineMember } from './glxInlineSelection'
import type { EditorHit } from './glxSourceEditing'
import './glxInline.css'

type Rect = EditorHit['rect']
const select = new WeakMap<HTMLIFrameElement, (selection: Rect[]) => void>()

/** Keep the solid selection and its handles in the existing inline editor. */
export function useGlxLocatorSelection(outline?: {
  placement: { frame: HTMLIFrameElement }; hit: EditorHit; group?: InlineMember[]
}) {
  const frame = outline?.placement.frame, hit = outline?.hit, group = outline?.group
  useLayoutEffect(() => {
    if (!frame || !hit) return
    const paint = select.get(frame)
    const rects = (item: EditorHit) => item.inline ? [item.inline, item.rect] : [item.rect]
    paint?.(group?.flatMap(item => item.fields?.map(field => field.rect) ?? rects(item.hit)) ?? rects(hit))
    return () => paint?.([])
  }, [frame, hit, group])
}

/** One inert SVG per visible iframe, sharing its viewport, zoom and rotation.
 * No editor chrome in the artwork, and no React render per scroll/marker. */
export function GlxLocatorLayer({ frame, viewBox }: { frame: RefObject<HTMLIFrameElement | null>; viewBox?: string }) {
  const path = useRef<SVGPathElement>(null)
  useLayoutEffect(() => {
    const host = frame.current, ink = path.current, target = host?.contentWindow
    if (!host || !target || !ink || !window.IntersectionObserver) return
    let port: MessagePort | undefined, boxes: GlxLocator[] = [], selected: Rect[] = []
    function paint(selection: Rect[]) {
      selected = selection
      let d = ''
      for (const [l, t, r, b] of boxes) {
        if (selected.some(s => Math.abs(l - s.x) < 1 && Math.abs(t - s.y) < 1 &&
          Math.abs(r - s.x - s.width) < 1 && Math.abs(b - s.y - s.height) < 1)) continue
        d += `M${l} ${t}H${r}V${b}H${l}Z`
      }
      if (ink!.getAttribute('d') !== d) ink!.setAttribute('d', d)
    }
    function stop() {
      if (!port) return
      port.close()
      port = undefined
      target!.postMessage({ type: 'glx.edit.locators' }, '*')
      boxes = []
      paint(selected)
    }
    const visible = new IntersectionObserver(entries => {
      if (!ink.isConnected || !entries.at(-1)?.isIntersecting) return stop()
      if (port) return
      const { port1, port2 } = new MessageChannel()
      port = port1
      port1.onmessage = ({ data }) => {
        if (port !== port1 || !Array.isArray(data)) return
        boxes = data.filter(item => Array.isArray(item) && item.length === 4 && item.every(Number.isFinite))
        paint(selected)
      }
      target.postMessage({ type: 'glx.edit.locators' }, '*', [port2])
    })
    select.set(host, paint)
    visible.observe(ink.ownerSVGElement!)
    return () => {
      visible.disconnect()
      select.delete(host)
      stop()
    }
  }, [frame])
  return <svg aria-hidden className="glx-locators" viewBox={viewBox}><path ref={path} vectorEffect="non-scaling-stroke" /></svg>
}
