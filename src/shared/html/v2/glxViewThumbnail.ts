/** Serialized into the editor sandbox. Paint only the visible layout, not
 * program state. Text is restricted to supplied author labels. No form
 * values, images from a camera/file picker, canvases or storage are read. */
export function glxViewThumbnail(index: number, labels: string) {
  const owner = Reflect.get(globalThis, Symbol.for('guoling.pages'))
  if (owner?.current() !== index || !innerWidth || !innerHeight) return
  const canvas = document.createElement('canvas')
  const scale = 240 / Math.max(innerWidth, innerHeight)
  canvas.width = Math.round(innerWidth * scale)
  canvas.height = Math.round(innerHeight * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(scale, scale)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, innerWidth, innerHeight)
  const range = document.createRange()
  let boxes = 0, budget = 700
  const resources = document.querySelectorAll('img[data-guoling-source-image]')
  let scripts: string[] | undefined
  function artwork(image: HTMLImageElement, r: DOMRect, c: CanvasRenderingContext2D, fit: string) {
    if (!image.complete || !image.naturalWidth || !r.width || !r.height || image.hasAttribute('srcset')) return
    const src = image.getAttribute('src')
    if (!src || !/^data:image\/(png|jpe?g|webp|avif|gif);base64,/i.test(src)) return
    // Only draw an embedded original, never a live file selection, camera or
    // generated canvas. The browser already decoded this exact resource.
    if (!Array.from(resources).some(el => el !== image && el.getAttribute('src') === src) &&
        !(scripts ??= Array.from(document.scripts, el => el.text)).some(code => code.includes(src))) return
    const factor = fit === 'contain' ? Math.min(r.width / image.naturalWidth, r.height / image.naturalHeight) :
      fit === 'cover' ? Math.max(r.width / image.naturalWidth, r.height / image.naturalHeight) : 0
    const w = factor ? image.naturalWidth * factor : r.width, h = factor ? image.naturalHeight * factor : r.height
    c.save()
    c.beginPath()
    c.rect(r.x, r.y, r.width, r.height)
    c.clip()
    c.drawImage(image, r.x + (r.width - w) / 2, r.y + (r.height - h) / 2, w, h)
    c.restore()
    boxes += 2
  }
  const painted = (color: string) => color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent'
  function paint(node: Element, c: CanvasRenderingContext2D) {
    if (--budget < 0 || node.matches('input,select,option,textarea,form,[contenteditable],[role=textbox],script,style,template,iframe,object,video,canvas')) return
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility !== 'visible' || +style.opacity === 0) return
    const r = node.getBoundingClientRect()
    if (r.width && r.height && (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight)) return
    c.save()
    c.globalAlpha *= Number(style.opacity)
    const gradient = style.backgroundImage.startsWith('linear-gradient(') && style.backgroundImage.match(/rgba?\([^)]+\)/g)
    const fill = gradient && gradient[0] || style.backgroundColor
    if (painted(fill) && r.width > 2 && r.height > 2) {
      c.fillStyle = fill
      c.beginPath()
      c.roundRect(r.x, r.y, r.width, r.height, parseFloat(style.borderRadius) || 0)
      c.fill()
      if (r.width < innerWidth * .95 || r.height < innerHeight * .95) boxes++
    }
    if (node instanceof HTMLImageElement) artwork(node, r, c, style.objectFit)
    for (const child of node.childNodes) {
      if (budget <= 0) break
      if (child instanceof Element) { paint(child, c); continue }
      if (!(child instanceof Text)) continue
      range.selectNodeContents(child)
      const rects = range.getClientRects()
      if (!rects.length) continue
      const text = child.length < 150 ? child.data.trim() : ''
      c.fillStyle = style.color
      if (text && labels.includes(text) && rects.length === 1) {
        const line = rects[0]
        c.font = style.fontWeight + ' ' + style.fontSize + ' sans-serif'
        c.textBaseline = 'middle'
        c.fillText(text, line.x, line.y + line.height / 2, line.width)
      } else {
        c.save()
        c.globalAlpha *= .35
        for (const line of rects) if (line.width > 5) c.fillRect(line.x, line.y + .34 * line.height, line.width, .32 * line.height)
        c.restore()
      }
    }
    c.restore()
  }
  paint(document.documentElement, ctx)
  if (boxes < 2 || budget < 0) return
  return canvas.toDataURL('image/webp', .8)
}
