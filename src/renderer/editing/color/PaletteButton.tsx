import { useLayoutEffect, useRef, useState } from 'react'
import { Baseline, Highlighter } from 'lucide-react'
import { createPortal } from 'react-dom'
import { ColorSwatchPanel, type ColorSwatchVariant } from './ColorSwatchPanel'

/**
 * A toolbar button that opens the shared palette in a fixed layer, so a scrolling or clipping toolbar host cannot
 * cut it off. Presses keep the document selection; the pick is reported once.
 */
export function PaletteButton({ label, text, value, variant = 'color', onPick }: { label: string; text: string; value?: string | null; variant?: ColorSwatchVariant; onPick(color: string | null): void }) {
  const button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const trigger = button.current, popup = panel.current
    if (!open || !trigger || !popup) return
    const place = () => {
      const rect = trigger.getBoundingClientRect(), gap = 6, margin = 8
      const below = window.innerHeight - rect.bottom - gap - margin, above = rect.top - gap - margin
      const upward = popup.scrollHeight > below && above > below
      popup.style.maxHeight = `${Math.max(0, upward ? above : below)}px`
      popup.style.left = `${Math.max(margin, Math.min(rect.left, window.innerWidth - popup.offsetWidth - margin))}px`
      popup.style.top = `${upward ? rect.top - gap - popup.offsetHeight : rect.bottom + gap}px`
    }
    place()
    const owner = document.activeElement
    if (owner === trigger) {
      const first = popup.querySelector<HTMLButtonElement>('button[aria-checked=true], button[aria-pressed=true]') ?? popup.querySelector('button')
      first?.focus()
    }
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null
    resize?.observe(popup)
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && (trigger.contains(event.target) || popup.contains(event.target))) return
      setOpen(false)
    }
    // Mouse picks deliberately leave focus in the text editor. Dismiss before it processes Escape.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      event.preventDefault(); event.stopPropagation()
      if (popup.contains(document.activeElement) && owner instanceof HTMLElement) owner.focus({ preventScroll: true })
      setOpen(false)
    }
    window.addEventListener('scroll', place, true); window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true); document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])
  return <>
    <button ref={button} type="button" aria-label={label} title={label} aria-expanded={open} aria-haspopup="dialog"
      onMouseDown={event => event.preventDefault()} onClick={() => setOpen(!open)}>{variant === 'highlight' ? <Highlighter size={16} /> : <Baseline size={16} />}</button>
    {open && createPortal(<div ref={panel} className="palette-button__panel" role="dialog" aria-label={label}>
      <ColorSwatchPanel label={label} value={value} variant={variant} onPick={color => { setOpen(false); onPick(color) }} />
    </div>, document.body)}
  </>
}
