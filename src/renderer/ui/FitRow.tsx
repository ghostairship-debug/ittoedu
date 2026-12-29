import { useLayoutEffect, useRef, type HTMLAttributes } from 'react'
import './FitRow.css'

interface FitRowProps extends HTMLAttributes<HTMLDivElement> {
  minScale?: number
  outerClassName?: string
}

/** Single-line editor controls only. Keep the document outside and use a portal
 * or a native popover for menus that must escape the narrow scroll viewport. */
export function FitRow({ minScale = 0.78, outerClassName, className, ...props }: FitRowProps) {
  const host = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const outer = host.current, row = content.current
    if (!outer || !row) return
    const minimum = minScale > 0 && minScale <= 1 ? minScale : 0.78
    const fit = () => {
      // Compare local layout widths. Viewport coordinates also include ancestor zoom.
      const available = outer.clientWidth
      if (!available) return
      row.style.zoom = '1'
      const natural = row.offsetWidth
      const scale = natural > available ? Math.max(minimum, available / natural) : 1
      row.style.zoom = String(scale)
      // At a reduced scale, let removals shrink the intrinsic box so they trigger resize.
      row.style.minWidth = scale < 1 ? '0' : '100%'
      // Chromium rounds control borders to physical pixels. Correct their accumulated
      // width once, from a fresh 1x measurement each time to avoid zoom oscillation.
      const rounded = scale < 1 ? row.offsetWidth : natural
      if (rounded > natural) row.style.zoom = String(Math.max(minimum, available / rounded))
      row.style.setProperty('--fit-row-scale', row.style.zoom)
      outer.toggleAttribute('data-scroll', rounded * minimum > available)
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    let frame = 0
    const resize = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; fit() })
    })
    resize.observe(outer)
    resize.observe(row, { box: 'border-box' })
    return () => { resize.disconnect(); if (frame) cancelAnimationFrame(frame) }
  }, [minScale])

  return <div ref={host} className={outerClassName ? `fit-row ${outerClassName}` : 'fit-row'}>
    <div {...props} ref={content} className={className ? `fit-row__content ${className}` : 'fit-row__content'} />
  </div>
}
