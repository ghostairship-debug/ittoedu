import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { visibleBounds } from '../../editing/quickbar/placeQuickBar'
import './embeddedWorkbookEditor.css'

/** Canvas placements can be scaled or rotated. Native editors need
 * screen coordinates, anchored to their placement and bounded by the canvas. */
export function EmbeddedOfficeEditorFrame({ host, format, name, finish, extract, save, error, children }: {
  host: HTMLElement | null
  format: 'xlsx' | 'docx' | 'pptx' | 'design'
  name: string
  finish(): Promise<void>
  extract?: () => Promise<void>
  save?: () => Promise<boolean>
  error: string
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const latest = useRef(finish); latest.current = finish
  const grid = format === 'xlsx'
  useLayoutEffect(() => {
    if (!host) {
      const dialog = modal.current!
      dialog.showModal()
      return () => dialog.close()
    }
    const element = panel.current, canvas = host.closest('.canvas-viewport, [data-program-viewport]')
    if (!element || !canvas) return
    const place = () => {
      const rect = host.getBoundingClientRect(), box = visibleBounds(canvas)
      const width = Math.min(box.right - box.left, Math.max(rect.width, grid ? 500 : 920))
      const height = Math.min(box.bottom - box.top, Math.max(rect.height, grid ? 344 : 668))
      Object.assign(element.style, {
        width: width + 'px', height: height + 'px',
        left: Math.max(box.left, Math.min(box.right - width, rect.left)) + 'px',
        top: Math.max(box.top, Math.min(box.bottom - height, rect.top)) + 'px',
        visibility: width && height && rect.width && rect.height ? 'visible' : 'hidden',
      })
    }
    const outside = (event: Event) => {
      // A neighboring program forwards its own pointer phases. Its native
      // pointerdown never reaches this window's click-away listener.
      if (event instanceof CustomEvent && event.detail?.phase !== 'start') return
      // A design can open the source workbook over its current layer.
      if (!(event.target instanceof Element) || element.contains(event.target) || event.target.closest('.selection-quick-bar, .embedded-office-modal')) return
      void latest.current()
    }
    const resize = new ResizeObserver(place), move = new MutationObserver(place)
    for (let parent: HTMLElement | null = host; parent; parent = parent.parentElement) {
      resize.observe(parent); move.observe(parent, { attributes: true, attributeFilter: ['style', 'hidden', 'class'] })
      if (parent === canvas) break
    }
    place()
    if (!element.contains(element.ownerDocument.activeElement)) element.focus({ preventScroll: true })
    window.addEventListener('pointerdown', outside, true); window.addEventListener('resize', place)
    if (grid) canvas.addEventListener('component-author-pointer', outside, true)
    return () => {
      resize.disconnect(); move.disconnect()
      if (grid) canvas.removeEventListener('component-author-pointer', outside, true)
      window.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', place)
    }
  }, [host, grid])
  const editor = <div ref={panel} tabIndex={-1} data-component-professional-editor="" data-office-format={format}
    data-testid={grid ? 'embedded-workbook' : 'embedded-' + format} className={grid ? 'embedded-office embedded-workbook' : 'embedded-office'}
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        if (save && !event.shiftKey && !event.altKey && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.preventDefault(); event.stopPropagation(); void save()
        }
        return
      }
      event.stopPropagation()
      if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        event.preventDefault(); void finish()
      }
    }}>
    <div className="embedded-office__heading">
      <strong title={name}>{name}</strong>
      <button type="button" className="secondary-button" disabled={!extract} onClick={() => void extract?.()}>
        {grid ? '取出工作簿' : format === 'pptx' ? '取出 PPTX' : format === 'design' ? '取出设计稿' : '取出 DOCX'}
      </button>
      <button type="button" className="primary-button" onClick={() => void finish()}>完成编辑</button>
    </div>
    {error && <p role="alert" className="office-leaf-message">{error}</p>}
    {children}
  </div>
  return host ? createPortal(editor, host.ownerDocument.body) : createPortal(
    <dialog ref={modal} className="embedded-office-modal" aria-label={'编辑原件 ' + name}
      onCancel={event => { event.preventDefault(); void finish() }}>{editor}</dialog>, document.body)
}
