import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** A real PDF.js rendering, including persisted annotations. Page coordinates stay independent of device pixels. */
export function PdfPagePreview({ bytes, page, onReady }: { bytes: Uint8Array; page: number; onReady?(ready: boolean): void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [error, setError] = useState<string | null>(null)
  const [renderWidth, setRenderWidth] = useState(0)
  const [loaded, setLoaded] = useState<{ bytes: Uint8Array; document: PDFDocumentProxy } | null>(null)
  const ready = useRef(onReady); ready.current = onReady
  const rendered = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    const container = canvas.current?.parentElement
    if (!container) return
    const resize = () => setRenderWidth(Math.round(container.getBoundingClientRect().width))
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    let live = true
    let destroy: (() => Promise<void>) | undefined
    setLoaded(null); setError(null)
    void (async () => {
      try {
        const pdfjs = await import('pdfjs-dist')
        if (!live) return
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
        const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true })
        destroy = () => task.destroy()
        const document = await task.promise
        if (live) setLoaded({ bytes, document })
      } catch (reason) { if (live) setError(reason instanceof Error ? reason.message : String(reason)) }
    })()
    return () => { live = false; void destroy?.().catch(() => {}) }
  }, [bytes])
  useLayoutEffect(() => {
    // getPage can fail before PDF.js touches the old pixels. Hide them before
    // the new page number paints, but keep the same page visible on resize.
    if (canvas.current) canvas.current.style.visibility = 'hidden'
  }, [bytes, page])
  useLayoutEffect(() => {
    ready.current?.(false)
    const target = canvas.current
    if (!target || !renderWidth || loaded?.bytes !== bytes) return
    let live = true
    let render: RenderTask | undefined
    setError(null)
    void (async () => {
      let buffer: HTMLCanvasElement | undefined
      try {
        // PDF.js owns this canvas until its cancelled render settles. A quick
        // page/width change must not start a competing render on the same one.
        await rendered.current
        if (!live) return
        const source = await loaded.document.getPage(page + 1)
        if (!live) return
        const initial = source.getViewport({ scale: 1 })
        const viewport = source.getViewport({ scale: Math.min(renderWidth * window.devicePixelRatio / initial.width,
          3600 / Math.max(initial.width, initial.height)) })
        const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height)
        const samePage = target.style.visibility !== 'hidden'
        if (samePage && target.width === width && target.height === height) {
          ready.current?.(true)
          return
        }
        // Resizing a canvas clears it immediately. Keep the last complete page
        // scaled by CSS until PDF.js finishes the replacement, even across cancellations.
        const display = samePage ? target.getContext('2d') : null
        if (display) buffer = document.createElement('canvas')
        const surface = buffer ?? target
        surface.width = width; surface.height = height
        render = source.render({ canvas: surface, viewport })
        rendered.current = render.promise.then(() => {}, () => {})
        await render.promise
        if (live) {
          if (buffer && display) {
            target.width = width; target.height = height
            display.drawImage(buffer, 0, 0)
          }
          target.style.visibility = ''
          ready.current?.(true)
        }
      } catch (reason) { if (live) setError(reason instanceof Error ? reason.message : String(reason)) }
      finally {
        render = undefined
        if (buffer) buffer.width = 0
      }
    })()
    return () => { live = false; render?.cancel() }
  }, [bytes, page, loaded, renderWidth])
  return <>{error && <DismissibleError key={page} message="PDF 显示失败。">
    <details><summary>技术详情</summary>{error}</details>
  </DismissibleError>}<canvas ref={canvas} aria-label={`PDF 第 ${page + 1} 页`} /></>
}
