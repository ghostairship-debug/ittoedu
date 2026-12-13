import type { HtmlAssemblyDiagnostic } from '../../../../core/contentApply/assembly/htmlAssembly'

/** Runs in the existing passive design browser, with the authored disclosure state restored. */
export function measuredSlideTextDiagnostics(stage: HTMLElement, pathOf: (element: Element) => number[]): HtmlAssemblyDiagnostic[] {
  const diagnostics: HtmlAssemblyDiagnostic[] = []
  const opaque = (color: string) => /^rgb\(/.test(color)
  const stageBox = stage.getBoundingClientRect()
  const fullPage = Math.abs(stageBox.left) < 1 && Math.abs(stageBox.top) < 1
    && Math.abs(stageBox.width - innerWidth) < 1 && Math.abs(stageBox.height - innerHeight) < 1
  const page = new DOMRect(0, 0, innerWidth, innerHeight)
  const stageStyle = getComputedStyle(stage)
  if ((/auto|scroll/.test(stageStyle.overflowY) && stage.scrollHeight > stage.clientHeight + 1)
    || (/auto|scroll/.test(stageStyle.overflowX) && stage.scrollWidth > stage.clientWidth + 1)) return diagnostics
  const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
  const overlays = !fullPage ? [] : [...stage.querySelectorAll<HTMLElement>('footer,[role="contentinfo"],[data-guoling-nav]')].flatMap(node => {
    const style = getComputedStyle(node), box = node.getBoundingClientRect()
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || style.opacity !== '1') return []
    if (opaque(style.backgroundColor)) return [{ node, area: box }]
    return style.borderTopStyle === 'solid' && parseFloat(style.borderTopWidth) > 0 && opaque(style.borderTopColor)
      ? [{ node, area: new DOMRect(box.x, box.y, box.width, parseFloat(style.borderTopWidth)) }] : []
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
  // Only group actual off-screen text. scrollWidth alone misses the leading
  // half of a centered overflowing row, and cannot distinguish decorative bleed.
  const reportedRows = new Set<HTMLElement>()
  const reportRow = (row: HTMLElement, label: string) => {
    if (reportedRows.has(row)) return true
    if (row.childElementCount < 2) return false
    const style = getComputedStyle(row)
    if (!style.display.endsWith('grid') && !(style.display.endsWith('flex') && style.flexDirection.startsWith('row'))) return false
    const box = row.getBoundingClientRect()
    const left = Math.max(0, box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft))
    const right = Math.min(innerWidth, box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight))
    const available = right - left
    if (available <= 0) return false
    const items = [...row.children].filter(item => !['absolute', 'fixed'].includes(getComputedStyle(item).position))
      .map(item => item.getBoundingClientRect()).filter(rect => rect.width && rect.height).sort((a, b) => a.left - b.left)
    const first = items[0], last = items.at(-1)
    if (!first || !last || items.length < 2 || first.left >= 0 && last.right <= innerWidth
      || Math.max(...items.map(item => item.top)) >= Math.min(...items.map(item => item.bottom))) return false
    const span = last.right - first.left
    if (span <= available) return false
    const gap = items[1]!.left - first.right
    const uniform = gap >= 0 && items.every((item, i) => Math.abs(item.width - first.width) < 0.05
      && (!i || Math.abs(item.left - items[i - 1]!.right - gap) < 0.05))
    const budget = (available - (items.length - 1) * gap) / items.length
    const sizing = uniform && budget > 0
      ? `每项宽 ${first.width}px、间隔 ${gap}px，现尺寸每行可放 ${Math.floor((available + gap) / (first.width + gap))} 项。保持单行和间隔时，每项等宽上限为 ${Math.floor(budget * 1000) / 1000}px（含边框）。`
      : ''
    const name = row.id ? '#' + row.id : row.classList.length ? '.' + [...row.classList].join('.') : row.localName
    diagnostics.push({ level: 'warning', code: 'html-text-clipped', sourcePath: pathOf(row),
      message: `「${label}」所在的 ${name.slice(0, 80)} 超出页面。单行 ${items.length} 项实测宽 ${span}px，可用 ${available}px。${sizing}请保留字号和阅读顺序，局部调整最小宽度、间隔或换行。` })
    reportedRows.add(row)
    return true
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
        // A padded or content-height slide can still lose both ends of a row.
        // Only a page-sized stage has the original fixed vertical clipping frame.
        const horizontal = line.right <= 0 || line.left >= innerWidth
          || line.left < 0 && paintedTextIn(child, new DOMRect(line.left, line.top, -line.left, line.height), style.font)
          || line.right > innerWidth && paintedTextIn(child, new DOMRect(innerWidth, line.top, line.right - innerWidth, line.height), style.font)
        if (horizontal) {
          // Individual cells can themselves use flex/grid to center a label.
          let row: HTMLElement | null = owner
          while (row && row !== stage.parentElement && !reportRow(row, label)) row = row.parentElement
          if (row && row !== stage.parentElement) break
        }
        if (!horizontal && !fullPage) continue
        const outside = horizontal || !overlaps(line, page) || [
          new DOMRect(line.left, line.top, line.width, page.top - line.top),
          new DOMRect(line.left, page.bottom, line.width, line.bottom - page.bottom),
        ].some(strip => strip.width > 0 && strip.height > 0 && paintedTextIn(child, strip, style.font))
        if (outside) {
          diagnostics.push({ level: 'warning', code: 'html-text-clipped', sourcePath: pathOf(owner),
            message: `「${label}」的文字超出 ${innerWidth}×${innerHeight} 页面可见范围，实测行框 ${location}。` })
          break
        }
        const cover = overlays.find(({ node, area }) => {
          if (node.contains(owner) || !overlaps(line, area)) return false
          const x = (Math.max(line.left, area.left) + Math.min(line.right, area.right)) / 2
          const y = (Math.max(line.top, area.top) + Math.min(line.bottom, area.bottom)) / 2
          const stack = document.elementsFromPoint(x, y)
          const textAt = stack.indexOf(owner), overlayAt = stack.indexOf(node)
          return overlayAt >= 0 && textAt > overlayAt && paintedTextIn(child, new DOMRect(
            Math.max(line.left, area.left), Math.max(line.top, area.top),
            Math.min(line.right, area.right) - Math.max(line.left, area.left),
            Math.min(line.bottom, area.bottom) - Math.max(line.top, area.top)), style.font)
        })
        if (cover) {
          const nav = cover.node.hasAttribute('data-guoling-nav')
          const name = nav ? `导航「${(cover.node.getAttribute('aria-label') || cover.node.innerText || cover.node.dataset.guolingNav || '').trim().slice(0, 64)}」` : '页脚'
          diagnostics.push({ level: 'warning', code: nav ? 'html-navigation-text-overlap' : 'html-footer-text-overlap', sourcePath: pathOf(owner),
            message: `${name}在 y=${Math.round(cover.area.top)}–${Math.round(cover.area.bottom)} px 遮住「${label}」的文字，实测行框 ${location}。` })
          break
        }
      }
    }
  }
  visit(stage)
  return diagnostics
}
