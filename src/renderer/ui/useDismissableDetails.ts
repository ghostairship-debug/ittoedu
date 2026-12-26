import { useEffect, type RefObject } from 'react'

/** Closes an open `<details>` menu when the pointer goes down outside it or Escape is pressed. */
export function useDismissableDetails(ref: RefObject<HTMLDetailsElement | null>): void {
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const details = ref.current
      if (details?.open && !(event.target instanceof Node && details.contains(event.target))) details.open = false
    }
    const escape = (event: KeyboardEvent) => {
      const details = ref.current
      if (!details?.open || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (details.closest('[hidden]')) return
      const focusedInside = details.contains(document.activeElement)
      // The layout menu intentionally leaves the caret in the editor.
      event.preventDefault()
      details.open = false
      if (focusedInside) details.querySelector('summary')?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [ref])
}
