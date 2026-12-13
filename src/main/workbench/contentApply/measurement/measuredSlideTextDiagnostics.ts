import type { HtmlAssemblyDiagnostic } from '../../../../core/contentApply/assembly/htmlAssembly'

/** Runs in the existing passive design browser, with the authored disclosure state restored. */
export function measuredSlideTextDiagnostics(stage: HTMLElement, pathOf: (element: Element) => number[]): HtmlAssemblyDiagnostic[] {
  const diagnostics: HtmlAssemblyDiagnostic[] = []
  const opaque = (color: string) => /^rgb\(/.test(color)
  const page = stage.getBoundingClientRect()
  const stageStyle = getComputedStyle(stage)
  if ((/auto|scroll/.test(stageStyle.overflowY) && stage.scrollHeight > stage.clientHeight + 1)
    || (/auto|scroll/.test(stageStyle.overflowX) && stage.scrollWidth > stage.clientWidth + 1)) return diagnostics
  const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const paintedFooters = [...stage.querySelectorAll<HTMLElement>('footer,[role="contentinfo"]')].flatMap(footer => {
    const style = getComputedStyle(footer), box = footer.getBoundingClientRect()
    if (!footer.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || style.opacity !== '1') return []
    if (opaque(style.backgroundColor)) return [{ footer, area: box }]
    return style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) > 0 && opaque(style.borderTopColor)
      ? [{ footer, area: new DOMRect(box.x, box.y, box.width, parseFloat(style.borderTopWidth)) }] : []
  })
  const range = document.createRange(), glyph = document.createRange()
  const canvas = document.createElement('canvas'), brush = canvas.getContext('2d', { willReadFrequently: true })
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  // A DOM text line includes ascent/descent padding. For a partial intersection,
  // sample only the intersection of individual glyphs with the candidate area.
  const paintedTextIn = (text: Text, area: DOMRect, font: string) => {
    if (!brush || !font) return false
    for (const { index, segment } of graphemes.segment(text.data)) {
      if (!segment.trim()) continue
      glyph.setStart(text, index)
      glyph.setEnd(text, index + segment.length)
      const box = glyph.getBoundingClientRect()
      if (!overlaps(box, area)) continue
      brush.font = font
      const metrics = brush.measureText(segment)
      if (Math.abs(box.height - metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) > 2) continue
      const x = Math.floor(Math.max(box.left, area.left)), y = Math.floor(Math.max(box.top, area.top))
      canvas.width = Math.ceil(Math.min(box.right, area.right)) - x
      canvas.height = Math.ceil(Math.min(box.bottom, area.bottom)) - y
      brush.font = font
      brush.fillText(segment, box.left - x, box.top + metrics.fontBoundingBoxAscent - y)
      const pixels = brush.getImageData(0, 0, canvas.width, canvas.height).data
      for (let alpha = 3; alpha < pixels.length; alpha += 4) if (pixels[alpha]! >= 64) return true
    }
    return false
  }
  const visit = (owner: Element) => {
    if (!(owner instanceof HTMLElement) || owner.matches('script,style,template,select,textarea,guoling-native,[aria-hidden="true"]')
      || !owner.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && getComputedStyle(owner).display !== 'contents') return
    const style = getComputedStyle(owner)
    // A local clipping/scrolling widget owns access to its children.
    if (owner !== stage && ((/hidden|clip|scroll|auto/.test(style.overflowY) && owner.scrollHeight > owner.clientHeight + 1)
      || (/hidden|clip|scroll|auto/.test(style.overflowX) && owner.scrollWidth > owner.clientWidth + 1))) return
    for (const child of owner.childNodes) {
      if (child instanceof Element) { visit(child); continue }
      if (!(child instanceof Text) || !child.data.trim() || !style.font || style.color === 'rgba(0, 0, 0, 0)') continue
      range.selectNodeContents(child)
      const label = child.data.trim().replace(/\s+/g, ' ').slice(0, 64)
      for (const line of range.getClientRects()) {
        if (line.width <= 0 || line.height <= 0) continue
        const location = `x=${Math.round(line.left)}–${Math.round(line.right)}、y=${Math.round(line.top)}–${Math.round(line.bottom)} px`
        const outside = !overlaps(line, page) || [
          new DOMRect(line.left, line.top, page.left - line.left, line.height),
          new DOMRect(page.right, line.top, line.right - page.right, line.height),
          new DOMRect(line.left, line.top, line.width, page.top - line.top),
          new DOMRect(line.left, page.bottom, line.width, line.bottom - page.bottom),
        ].some(strip => strip.width > 0 && strip.height > 0 && paintedTextIn(child, strip, style.font))
        if (outside) {
          diagnostics.push({ level: 'warning', code: 'html-text-clipped', sourcePath: pathOf(owner),
            message: `「${label}」的文字超出 ${innerWidth}×${innerHeight} 页面可见范围，实测行框 ${location}。` })
          break
        }
        const cover = paintedFooters.find(({ footer, area }) => {
          if (footer.contains(owner) || !overlaps(line, area)) return false
          const x = (Math.max(line.left, area.left) + Math.min(line.right, area.right)) / 2
          const y = (Math.max(line.top, area.top) + Math.min(line.bottom, area.bottom)) / 2
          const stack = document.elementsFromPoint(x, y)
          const textAt = stack.indexOf(owner), footerAt = stack.indexOf(footer)
          return footerAt >= 0 && textAt > footerAt && paintedTextIn(child, new DOMRect(
            Math.max(line.left, area.left), Math.max(line.top, area.top),
            Math.min(line.right, area.right) - Math.max(line.left, area.left),
            Math.min(line.bottom, area.bottom) - Math.max(line.top, area.top)), style.font)
        })
        if (cover) {
          diagnostics.push({ level: 'warning', code: 'html-footer-text-overlap', sourcePath: pathOf(owner),
            message: `页脚在 y=${Math.round(cover.area.top)}–${Math.round(cover.area.bottom)} px 遮住「${label}」的文字，实测行框 ${location}。` })
          break
        }
      }
    }
  }
  visit(stage)
  return diagnostics
}
