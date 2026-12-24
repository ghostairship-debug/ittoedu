type Box = { x: number; y: number; w: number; h: number }
export type OfficeItem =
  | { kind: 'text'; box: Box; text: string; paragraph: number; heading: number; color: string; bold: boolean;
      italic: boolean; font: string; size: number; multiline: boolean }
  | { kind: 'image'; box: Box; data: string; title: string }
  | { kind: 'table'; rows: string[][] }
export type OfficeSheet = { width: number; height: number; items: OfficeItem[]; warnings: string[] }

// Runs inside the same offline window as printing. Only the prepared view
// contributes content, including the live results of generated HTML and edits.
async function readSheet(index: number, flow: boolean): Promise<OfficeSheet> {
  const sheets = document.querySelectorAll<HTMLElement>('body > article')
  const sheet = sheets[index]!
  // Keep frame layouts alive. display:none would restart CSS entrances
  // and allow the previous page's compositor surface to reach the slide.
  for (const node of sheets) Object.assign(node.style, { position: 'fixed', inset: '0 auto auto 0', opacity: node === sheet ? '1' : '0' })
  const scale = Math.min(innerWidth / sheet.offsetWidth, innerHeight / sheet.offsetHeight)
  Object.assign(sheet.style, { transformOrigin: '0 0', transform: 'scale(' + scale + ')' })
  const paper = sheet.getBoundingClientRect()
  const width = Math.min(innerWidth, Math.round(paper.width)), height = Math.min(innerHeight, Math.round(paper.height))
  const items: OfficeItem[] = [], warnings = new Set<string>()
  const intersect = (a: Box, b: Box) => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
    return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
  }
  const groups = new Map<Element, number>()
  let nextParagraph = 0
  const face = (names: string, text: string) => {
    const first = names.split(',')[0]!.replace(/["']/g, '').trim()
    if (!/^(system-ui|sans-serif|serif|monospace|-apple-system|BlinkMacSystemFont|ui-.+)$/i.test(first)) return first
    if (/\p{Script=Han}/u.test(text)) return first === 'serif' ? 'SimSun' : 'Microsoft YaHei'
    return first === 'monospace' ? 'Consolas' : first === 'serif' ? 'Times New Roman' : 'Arial'
  }
  function visit(root: Element, view: { x: number; y: number; sx: number; sy: number }, boundary: Box, owner: string) {
    const doc = root.ownerDocument, win = doc.defaultView!
    const ranges: Range[] = []
    const rect = (bounds: DOMRect): Box => ({ x: view.x + bounds.left * view.sx, y: view.y + bounds.top * view.sy,
      w: bounds.width * view.sx, h: bounds.height * view.sy })
    const fits = (box: Box, clip: Box) => box.x >= clip.x - 1 && box.y >= clip.y - 1 &&
      box.x + box.w <= clip.x + clip.w + 1 && box.y + box.h <= clip.y + clip.h + 1
    function walk(element: Element, clip: Box, parent: string) {
      const tag = element.localName
      if (['script', 'style', 'head', 'template', 'noscript', 'audio', 'video', 'canvas', 'svg', 'textarea', 'select'].includes(tag)) return
      const css = win.getComputedStyle(element)
      if (css.display === 'none' || css.visibility === 'hidden' || css.opacity === '0') return
      const block = element.getAttribute('data-block') || parent
      const label = (block || '页面') + (element.id ? ' / #' + element.id : '')
      const box = rect(element.getBoundingClientRect())
      if (!flow) {
        const transform = css.transform === 'none' ? undefined : new DOMMatrixReadOnly(css.transform)
        if (transform && (transform.b || transform.c || transform.a < 0 || transform.d < 0 || !transform.is2D) ||
            css.rotate && css.rotate !== 'none' && css.rotate !== '0deg' || css.filter !== 'none' ||
            css.clipPath !== 'none' || Number(css.opacity) < .999) {
          warnings.add(label + '的旋转、裁剪或特效区域已合入底图')
          return
        }
        if (css.overflow !== 'visible' && css.display !== 'contents') clip = intersect(clip, box)
        if (clip.w <= 0 || clip.h <= 0) return
      }
      if (tag === 'iframe') {
        const frame = element as HTMLIFrameElement
        const child = frame.contentDocument?.body
        if (child && frame.offsetWidth && frame.offsetHeight) {
          const sx = box.w / frame.offsetWidth, sy = box.h / frame.offsetHeight
          visit(child, { x: box.x + frame.clientLeft * sx, y: box.y + frame.clientTop * sy, sx, sy },
            intersect(clip, box), block)
        } else warnings.add(label + '的嵌入网页无法单独提取')
        return
      }
      if (flow && tag === 'table') {
        const rows = [...(element as HTMLTableElement).rows].filter(row => row.getClientRects().length)
          .map(row => [...row.cells].filter(cell => cell.getClientRects().length).map(cell => cell.innerText))
          .filter(row => row.length)
        if (rows.length) items.push({ kind: 'table', rows })
        return
      }
      if (tag === 'img') {
        const img = element as HTMLImageElement
        if (!box.w || !box.h || !img.naturalWidth || !img.naturalHeight) return
        const title = img.alt || img.title || label
        if (!flow && (!fits(box, clip) || !['fill', 'contain'].includes(css.objectFit) ||
            css.borderRadius !== '0px' || css.boxShadow !== 'none' || css.objectPosition !== '50% 50%')) {
          warnings.add(title + '的图片样式保留在底图中')
          return
        }
        try {
          const canvas = doc.createElement('canvas')
          const ratio = Math.min(1, 2 * Math.max(box.w, box.h) / Math.max(img.naturalWidth, img.naturalHeight))
          canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio))
          canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio))
          canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
          if (css.objectFit === 'contain' || flow) {
            const ratio = Math.min(box.w / img.naturalWidth, box.h / img.naturalHeight)
            const w = img.naturalWidth * ratio, h = img.naturalHeight * ratio
            Object.assign(box, { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h })
          }
          items.push({ kind: 'image', title, data: canvas.toDataURL('image/png'), box })
          if (!flow) img.style.setProperty('visibility', 'hidden', 'important')
        } catch { warnings.add(title + (flow ? '的图片无法带入讲义' : '的图片保留在底图中')) }
        return
      }
      if (tag === 'br') { nextParagraph++; groups.clear(); return }
      for (const node of element.childNodes) {
        if (node.nodeType === 1) { walk(node as Element, clip, block); continue }
        if (node.nodeType !== 3 || !node.textContent?.trim()) continue
        const range = doc.createRange()
        range.selectNodeContents(node)
        const bounds = rect(range.getBoundingClientRect())
        if (!bounds.w || !bounds.h) continue
        const text = css.whiteSpace.startsWith('pre') ? node.textContent : node.textContent.replace(/\s+/g, ' ')
        const color = css.color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
        if (!flow && (!fits(bounds, clip) || !color || css.writingMode !== 'horizontal-tb' || css.textShadow !== 'none' ||
            css.textTransform !== 'none' || !win.CSS.highlights)) {
          const overlap = intersect(bounds, clip)
          if (overlap.w > 0 && overlap.h > 0) warnings.add(label + '的特殊样式或裁切文字保留在底图中')
          continue
        }
        const group = element.closest('h1,h2,h3,h4,h5,h6,p,li,div,article,blockquote,section,body') ?? element
        if (!groups.has(group)) groups.set(group, nextParagraph++)
        items.push({ kind: 'text', text: flow ? text : text.trim(), paragraph: groups.get(group)!,
          heading: /^h[1-6]$/.test(group.localName) ? Number(group.localName[1]) : 0, box: bounds,
          size: parseFloat(css.fontSize) * (flow ? 1 : view.sy), bold: Number(css.fontWeight) >= 600,
          italic: css.fontStyle === 'italic', font: face(css.fontFamily, text),
          color: color?.slice(1).map(value => Number(value).toString(16).padStart(2, '0')).join('') ?? '111111',
          multiline: range.getClientRects().length > 1 })
        if (!flow) ranges.push(range)
      }
    }
    walk(root, boundary, owner)
    if (ranges.length) {
      // Hide just the editable runs in the captured background. Highlight
      // ranges leave layout, line breaks and surrounding decoration intact.
      const style = doc.createElement('style')
      style.textContent = '::highlight(glx-export){color:transparent!important;text-shadow:none!important}'
      doc.head.append(style)
      const highlight = new win.Highlight()
      for (const range of ranges) highlight.add(range)
      win.CSS.highlights.set('glx-export', highlight)
    }
  }
  visit(sheet, { x: 0, y: 0, sx: 1, sy: 1 }, { x: 0, y: 0, w: width, h: height }, '')
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return { width, height, items, warnings: [...warnings] }
}

export function glxOfficeSheetScript(index: number, flow: boolean) {
  return '(' + readSheet.toString() + ')(' + index + ',' + flow + ')'
}
