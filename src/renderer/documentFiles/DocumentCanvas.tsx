import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Minus, Plus, Scan } from 'lucide-react'
import './documentCanvas.css'

type Size = { width: number; height: number }
export type DocumentCanvasView = { zoom: number; x: number; y: number }
const origin = { x: 0, y: 0 }

/** Workspace pixels only. An iframe keeps its own CSS pixels and media keeps
 * its original aspect ratio. Neither zooming nor panning edits a document. */
export function useDocumentCanvas(page: Size | undefined, hand: boolean, busy = false) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState(origin)
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const area = host.current
    if (!area) return
    const measure = () => {
      const width = area.clientWidth, height = area.clientHeight
      if (width && height) setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [])

  const inset = page ? 16 : 0
  const availableWidth = Math.max(1, size.width - inset * 2)
  const availableHeight = Math.max(1, size.height - inset * 2)
  // Keep the web page responsive at desktop widths. A narrow dock scales
  // down the desktop preview instead of switching its UI to a phone layout.
  const width = page?.width || Math.max(800, availableWidth)
  const height = page?.height || Math.max(500, availableHeight)
  const fit = size.width ? Math.min(availableWidth / width, availableHeight / height) : 1
  const scale = fit * zoom
  const clamp = (delta: number, extent: number) => Math.max(-extent / 2, Math.min(extent / 2, delta))
  const x = clamp(offset.x, Math.max(size.width, width * scale))
  const y = clamp(offset.y, Math.max(size.height, height * scale))
  const left = size.width ? (size.width - width * scale) / 2 + x : 0
  const top = size.height ? (size.height - height * scale) / 2 + y : 0
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return
    drag.current = null
    delete event.currentTarget.dataset.dragging
  }
  const viewport = {
    ref: host,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.defaultPrevented || drag.current || busy) return
      if (event.button !== 1 && (event.button !== 0 || (!hand && event.target !== event.currentTarget))) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.dataset.dragging = ''
      drag.current = { id: event.pointerId, x: event.clientX - x, y: event.clientY - y }
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const start = drag.current
      if (start?.id === event.pointerId) setOffset({ x: event.clientX - start.x, y: event.clientY - start.y })
    },
    onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish,
  }
  const zoomBy = (factor: number) => {
    const next = Math.max(.25, Math.min(8, zoom * factor))
    setOffset({ x: x * next / zoom, y: y * next / zoom })
    setZoom(next)
  }
  const fitToWindow = () => { setZoom(1); setOffset(origin) }
  const restoreView = (view: DocumentCanvasView) => {
    setZoom(view.zoom)
    setOffset({ x: view.x, y: view.y })
  }
  const controls = <div className="document-canvas-zoom" role="group" aria-label="画布缩放" onMouseDown={event => event.preventDefault()}>
    <button type="button" aria-label="缩小画布" title="缩小画布" disabled={busy || zoom <= .25} onClick={() => zoomBy(.8)}><Minus size={15} /></button>
    <span>{Math.max(1, Math.round(scale * 100))}%</span>
    <button type="button" aria-label="放大画布" title="放大画布" disabled={busy || zoom >= 8} onClick={() => zoomBy(1.25)}><Plus size={15} /></button>
    <button type="button" aria-label="适应窗口" title="适应窗口并居中" disabled={busy} onClick={fitToWindow}><Scan size={16} /></button>
  </div>
  return { viewport, controls, width, height, scale, left, top, fitToWindow, view: { zoom, ...offset }, restoreView }
}
