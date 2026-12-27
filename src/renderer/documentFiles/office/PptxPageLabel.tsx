import { memo, useEffect, useRef, useState } from 'react'
import { querySlideHidden, type Editor, type SlideId } from '@web-ppt/edit-core'

/** The page rail never builds a whole Presentation or renders inactive slides.
 * Delay thumbnails during continuous typing and release them when scrolled away. */
export const PptxPageLabel = memo(function PptxPageLabel({ editor, id, index, revision }: {
  editor: Editor; id: SlideId; index: number; revision: number
}) {
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!host.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => setVisible(Boolean(entries[0]?.isIntersecting)),
      { root: host.current.closest('ol'), rootMargin: '80px 0px' })
    observer.observe(host.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!visible) { setUrl(''); return }
    let live = true
    const timer = window.setTimeout(async () => {
      try {
        const { slideToPng } = await import('@web-ppt/core')
        if (!live || !editor.doc.slides[id]) return
        // toSlide is the same local-only projection used by the editor.
        const slide = editor.toSlide(id), { width, height, source } = editor.doc.meta
        const png = await slideToPng({ width, height, source, slides: [slide] }, slide, Math.min(1, 280 / Math.max(width, height)), { strictResources: true })
        if (live) setUrl(URL.createObjectURL(png))
      } catch { if (live) setUrl('') }
    }, 175)
    return () => { live = false; window.clearTimeout(timer) }
  }, [visible, editor, id, revision, index])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  const hidden = querySlideHidden(editor.doc, [id]).value
  let title = ''
  for (const child of editor.doc.slides[id]?.children ?? []) {
    const el = editor.effectiveElement(child)
    if (el.kind !== 'shape' || !el.text) continue
    title += ' ' + el.text.paragraphs.map(p => p.runs.map(r => r.text).join('')).join(' ')
    if (title.length >= 60) break
  }
  const label = title.trim().slice(0, 60) || '幻灯片 ' + (index + 1)
  const { width, height } = editor.doc.meta
  return <span ref={host} className="pptx-page-label" data-hidden={hidden} title={(hidden ? '放映时隐藏 · ' : '') + label}>
    {hidden && <small>已隐藏</small>}
    <span className="pptx-page-label__preview" style={{ aspectRatio: width / height }}>
      {url ? <img draggable={false} alt={label} src={url} /> : label}
    </span>
  </span>
})
