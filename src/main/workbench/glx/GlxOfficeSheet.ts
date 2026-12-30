import { slideMediaExtensions } from '../../../shared/workbench/glxDelivery'

type Box = { x: number; y: number; w: number; h: number; rotate?: number }
type OfficeImage = { kind: 'image'; box: Box; data: string; title: string }
type OfficeCell = { runs: (string | OfficeImage)[]; rowSpan: number; columnSpan: number }
export type OfficeItem =
  | { kind: 'text'; box: Box; text: string; paragraph: number; heading: number; color: string; bold: boolean;
      italic: boolean; font: string; size: number; spacing: number; multiline: boolean; underline: boolean; strike: boolean;
      shadow?: { color: string; opacity: number; offset: number; angle: number; blur: number } }
  | OfficeImage
  | { kind: 'fill'; box: Box; color: string; opacity: number; radius: number }
  | { kind: 'media'; box: Box; title: string; src: string; tag: 'audio' | 'video'; extension: string; cover?: string }
  | { kind: 'table'; rows: OfficeCell[][] }
type OfficeFrame = { path: number[]; matrix: number[]; bounds: Box; owner: string; at: number }
export type OfficeSheet = { width: number; height: number; items: OfficeItem[]; warnings: string[]; frames: OfficeFrame[] }

// Runs inside the same offline window as printing. Only the prepared view
// contributes content, including the live results of generated HTML and edits.
async function readSheet(index: number, flow: boolean, types: Record<string, string>, extensions: Record<string, string>, sub?: OfficeFrame): Promise<OfficeSheet> {
  const sheets = document.querySelectorAll<HTMLElement>('body > article')
  const sheet = sub ? document.body : sheets[index]!
  if (sub) {
    for (const animation of document.getAnimations()) animation.pause()
    await document.fonts.ready
  } else {
    // Keep frame layouts alive. display:none would restart CSS entrances
    // and allow the previous page's compositor surface to reach the slide.
    for (const node of sheets) Object.assign(node.style, { position: 'fixed', inset: '0 auto auto 0',
      opacity: node === sheet ? '1' : '0', pointerEvents: node === sheet ? 'auto' : 'none' })
    const scale = Math.min(innerWidth / sheet.offsetWidth, innerHeight / sheet.offsetHeight)
    Object.assign(sheet.style, { transformOrigin: '0 0', transform: 'scale(' + scale + ')' })
  }
  const paper = sheet.getBoundingClientRect()
  const width = Math.min(innerWidth, Math.round(paper.width)), height = Math.min(innerHeight, Math.round(paper.height))
  const items: OfficeItem[] = [], warnings = new Set<string>(), frames: OfficeFrame[] = []
  const intersect = (a: Box, b: Box) => {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
    return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y }
  }
  const groups = new Map<Element, number>()
  const hex = (parts: string[]) => parts.map(value => Number(value).toString(16).padStart(2, '0')).join('')
  const shadowOf = (value: string, scale: number) => {
    const match = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px$/.exec(value)
    if (!match) return
    const x = Number(match[5]), y = Number(match[6])
    return { color: hex(match.slice(1, 4)), opacity: Number(match[4] ?? 1), offset: Math.hypot(x, y) * scale,
      angle: (Math.atan2(y, x) * 180 / Math.PI + 360) % 360, blur: Number(match[7]) * scale }
  }
  let nextParagraph = 0
  const face = (names: string, text: string) => {
    const first = names.split(',')[0]!.replace(/["']/g, '').trim()
    if (!/^(system-ui|sans-serif|serif|monospace|-apple-system|BlinkMacSystemFont|ui-.+)$/i.test(first)) return first
    if (/\p{Script=Han}/u.test(text)) return first === 'serif' ? 'SimSun' : 'Microsoft YaHei'
    return first === 'monospace' ? 'Consolas' : first === 'serif' ? 'Times New Roman' : 'Arial'
  }
  function visit(root: Element, view: DOMMatrixReadOnly, boundary: Box, owner: string, path: number[]) {
    const doc = root.ownerDocument, win = doc.defaultView!
    const ranges: Range[] = []
    const extracted: HTMLElement[] = []
    const pictures: Box[] = []
    const fills: HTMLElement[] = []
    const styledRuns = new Set<HTMLElement>()
    const indices = new Map(Array.from({ length: win.length }, (_, i) => [win[i], i] as const))
    const covered = (element: Element, bounds: DOMRect) => {
      if (flow) return false
      const front = doc.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
      return !!front && !element.contains(front) && !front.contains(element)
    }
    const center = (bounds: DOMRect) => view.transformPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
    const rect = (bounds: DOMRect): Box => {
      const point = center(bounds)
      const w = Math.abs(view.a) * bounds.width + Math.abs(view.c) * bounds.height
      const h = Math.abs(view.b) * bounds.width + Math.abs(view.d) * bounds.height
      return { x: point.x - w / 2, y: point.y - h / 2, w, h }
    }
    const fits = (box: Box, clip: Box) => box.x >= clip.x - 1 && box.y >= clip.y - 1 &&
      box.x + box.w <= clip.x + clip.w + 1 && box.y + box.h <= clip.y + clip.h + 1
    function tableRows(table: HTMLTableElement, clip: Box, block: string, axes: DOMMatrixReadOnly) {
      const hidden = (node: Element) => {
        const style = win.getComputedStyle(node)
        return style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0'
      }
      const collapsed = new Set<number>()
      let column = 0
      for (const group of table.querySelectorAll<HTMLTableColElement>(':scope > colgroup')) {
        // A display:none col contributes no column style. It does not hide
        // the cells under it. Only visibility:collapse removes their slots.
        const groupStyle = win.getComputedStyle(group)
        if (groupStyle.display === 'none') continue
        const columns = group.querySelectorAll<HTMLTableColElement>('col')
        for (const col of columns.length ? columns : [group]) {
          const style = win.getComputedStyle(col)
          if (style.display === 'none') continue
          if (groupStyle.visibility === 'collapse' || style.visibility === 'collapse')
            for (let i = 0; i < col.span; i++) collapsed.add(column + i)
          column += col.span
        }
      }
      // Only rendered boxes participate in the grid. A transparent row
      // still contributes to rowSpan, unlike a row with display:none.
      const source = [...table.rows].filter(row => row.getClientRects().length), visibleBefore = [0]
      for (const row of source)
        visibleBefore.push(visibleBefore.at(-1)! + (!hidden(row) && !hidden(row.parentElement!) ? 1 : 0))
      const rows: OfficeCell[][] = []
      const occupiedUntil: number[] = []
      const visibleOccupiedUntil: number[] = []
      let groupEnd = 0
      for (const [index, row] of source.entries()) {
        // A zero rowspan runs to the end of this row group. Clamp in the
        // original grid before removing hidden rows from the Word span.
        if (index === groupEnd) {
          while (groupEnd < source.length && source[groupEnd].parentElement === row.parentElement) groupEnd++
        }
        const rowVisible = visibleBefore[index] !== visibleBefore[index + 1]
        const cells: OfficeCell[] = []
        column = 0
        for (const cell of row.cells) {
          if (!cell.getClientRects().length) continue
          while (occupiedUntil[column] > index) {
            if (rowVisible && (visibleOccupiedUntil[column] ?? 0) <= index) {
              const occupiedEnd = occupiedUntil[column]
              if (!collapsed.has(column))
                cells.push({ columnSpan: 1, rowSpan: visibleBefore[occupiedEnd] - visibleBefore[index], runs: [] })
              visibleOccupiedUntil[column] = occupiedEnd
            }
            column++
          }
          const end = cell.rowSpan ? Math.min(groupEnd, index + cell.rowSpan) : groupEnd
          let span = 0, columnSpan = 0
          while (span < cell.colSpan && (occupiedUntil[column + span] ?? 0) <= index) {
            occupiedUntil[column + span] = end
            if (rowVisible) visibleOccupiedUntil[column + span] = end
            if (!collapsed.has(column + span)) columnSpan++
            span++
          }
          if (rowVisible && columnSpan) {
            const runs: OfficeCell['runs'] = []
            if (!hidden(cell)) {
              // Keep Chromium's line breaks and whitespace for text cells.
              // innerText omits pictures but includes fully transparent answers.
              const mixed = cell.childElementCount && [...cell.querySelectorAll('*')].some(child =>
                child.localName === 'img' || child.localName === 'iframe' || win.getComputedStyle(child).opacity === '0')
              if (mixed) walk(cell, clip, block, axes, { runs })
              else runs.push(cell.innerText)
            }
            cells.push({ columnSpan, rowSpan: visibleBefore[end] - visibleBefore[index], runs })
          }
          column += span
        }
        if (!rowVisible) continue
        // A short row can end before a later vertical merge. Word needs the
        // empty slots preceding that continuation to keep it in its column.
        const last = occupiedUntil.findLastIndex(end => end > index)
        for (; column <= last; column++) {
          if (collapsed.has(column)) continue
          if (occupiedUntil[column] <= index) cells.push({ columnSpan: 1, rowSpan: 1, runs: [] })
          else if ((visibleOccupiedUntil[column] ?? 0) <= index) {
            const occupiedEnd = occupiedUntil[column]
            cells.push({ columnSpan: 1, rowSpan: visibleBefore[occupiedEnd] - visibleBefore[index], runs: [] })
            visibleOccupiedUntil[column] = occupiedEnd
          }
        }
        rows.push(cells)
      }
      return rows.some(row => row.length) ? rows : []
    }
    function walk(element: Element, clip: Box, parent: string, axes: DOMMatrixReadOnly,
      cell?: { runs: OfficeCell['runs']; group?: Element }) {
      const tag = element.localName
      if (['script', 'style', 'head', 'template', 'noscript', 'canvas', 'svg', 'textarea', 'select'].includes(tag)) return
      const css = win.getComputedStyle(element)
      if (css.display === 'none' || css.visibility !== 'visible' || css.opacity === '0') return
      const block = element.getAttribute('data-block') || parent
      const label = (block || '页面') + (element.id ? ' / #' + element.id : '')
      const bounds = element.getBoundingClientRect(), box = rect(bounds)
      // Browser rectangles already include all translations. Only the linear
      // part of the transform is needed to recover orientation and scale.
      const parentAxes = axes
      if (css.rotate && css.rotate !== 'none') axes = axes.rotate(parseFloat(css.rotate))
      if (css.scale && css.scale !== 'none') {
        const [x, y = x] = css.scale.split(' ').map(Number)
        axes = axes.scale(x, y)
      }
      if (css.transform !== 'none') {
        const t = new DOMMatrixReadOnly(css.transform)
        axes = axes.multiply(new DOMMatrixReadOnly([t.a, t.b, t.c, t.d, 0, 0]))
        if (!flow && !t.is2D) { warnings.add(label + '的三维区域已合入底图'); return }
      }
      const projection = view.multiply(axes)
      const sx = Math.hypot(projection.a, projection.b), sy = Math.hypot(projection.c, projection.d)
      if (!sx || !sy) return
      const angle = (Math.atan2(projection.b, projection.a) * 180 / Math.PI + 360) % 360
      const rotate = angle < .001 || angle > 359.999 ? undefined : angle
      if (!flow) {
        if (projection.a * projection.d - projection.b * projection.c < 0 ||
            Math.abs(projection.a * projection.c + projection.b * projection.d) > .001 * sx * sy || css.filter !== 'none' ||
            css.clipPath !== 'none' || Number(css.opacity) < .999) {
          warnings.add(label + '的变形、裁剪或特效区域已合入底图')
          return
        }
        if (css.overflow !== 'visible' && css.display !== 'contents') clip = intersect(clip, box)
        if (clip.w <= 0 || clip.h <= 0) return
      }
      if (tag === 'iframe') {
        if (cell) { warnings.add(label + '的表格内嵌网页未带入讲义'); return }
        const frame = element as HTMLIFrameElement
        const child = frame.contentDocument?.body
        const position = frame.contentWindow && indices.get(frame.contentWindow)
        if (position != null && frame.offsetWidth && frame.offsetHeight) {
          const point = center(bounds)
          const inner = new DOMMatrixReadOnly([projection.a, projection.b, projection.c, projection.d, point.x, point.y])
            .translate(frame.clientLeft - frame.offsetWidth / 2, frame.clientTop - frame.offsetHeight / 2)
          const target = [...path, position], boundsInSheet = intersect(clip, box)
          if (child) visit(child, inner, boundsInSheet, block, target)
          else frames.push({ path: target, matrix: [inner.a, inner.b, inner.c, inner.d, inner.e, inner.f],
            bounds: boundsInSheet, owner: label, at: items.length })
        } else warnings.add(label + '的嵌入网页无法单独提取')
        return
      }
      if (tag === 'audio' || tag === 'video') {
        if (flow || !box.w || !box.h || covered(element, bounds)) return
        const media = element as HTMLMediaElement
        const selected = [...media.querySelectorAll('source')].find(source => source.src === media.currentSrc)
        const src = selected?.getAttribute('src') ?? media.getAttribute('src') ?? ''
        const mime = /^data:([^;,]+);base64,/i.exec(src)?.[1]?.toLowerCase() ?? types[src]
        const extension = mime && extensions[mime]
        const title = media.title || media.getAttribute('aria-label') || label
        if (!extension || !mime?.startsWith(tag + '/') || rotate || media.defaultMuted || media.dataset.volume === '0' ||
            media.dataset.clipStart != null || !fits(box, clip)) {
          warnings.add(title + '的' + (tag === 'audio' ? '音频' : '视频') + '有剪辑、静音、旋转、裁切或格式限制，仅保留静态画面')
          return
        }
        let cover: string | undefined
        if (tag === 'video' && media.readyState >= 2 && (media as HTMLVideoElement).videoWidth) {
          const video = media as HTMLVideoElement
          try {
            const canvas = doc.createElement('canvas')
            canvas.width = Math.min(video.videoWidth, Math.ceil(box.w * 2))
            canvas.height = Math.min(video.videoHeight, Math.ceil(box.h * 2))
            canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height)
            cover = canvas.toDataURL('image/png')
          } catch { /* PowerPoint supplies a playback icon without a poster. */ }
        }
        items.push({ kind: 'media', src, box, tag, extension, title, cover })
        extracted.push(media)
        return
      }
      if (flow && tag === 'table' && !cell) {
        const table = element as HTMLTableElement
        const caption = table.caption
        const below = caption && win.getComputedStyle(caption).captionSide === 'bottom'
        if (caption && !below) walk(caption, clip, block, axes)
        const rows = tableRows(table, clip, block, axes)
        if (rows.length) items.push({ kind: 'table', rows })
        if (caption && below) walk(caption, clip, block, axes)
        return
      }
      if (tag === 'img') {
        const img = element as HTMLImageElement
        if (!box.w || !box.h || !img.naturalWidth || !img.naturalHeight || covered(element, bounds)) return
        const title = img.alt || img.title || label
        const corners = [css.borderTopLeftRadius, css.borderTopRightRadius, css.borderBottomRightRadius, css.borderBottomLeftRadius]
        if (!flow && (rotate && !fits(box, clip) || !['fill', 'contain', 'cover'].includes(css.objectFit) ||
            css.boxShadow !== 'none' || !/^-?[\d.]+% -?[\d.]+%$/.test(css.objectPosition) ||
            corners.some(r => !/^[\d.]+(?:px|%)$/.test(r)) || img.clientWidth !== img.offsetWidth ||
            img.clientHeight !== img.offsetHeight || [css.paddingLeft, css.paddingRight, css.paddingTop, css.paddingBottom].some(v => parseFloat(v)))) {
          warnings.add(title + '的图片样式保留在底图中')
          return
        }
        try {
          const canvas = doc.createElement('canvas')
          // Both GLX crops and ordinary HTML can place a larger image behind
          // the parent's clipping window.
          const parent = img.parentElement
          const frame = flow && parent && (css.position === 'absolute' ? img.offsetParent === parent : css.position !== 'fixed')
            && win.getComputedStyle(parent).overflow === 'hidden' ? parent : undefined
          const cover = css.objectFit === 'cover'
          const iw = frame ? parseFloat(css.width)
            : flow && cover ? img.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) : img.offsetWidth
          const ih = frame ? parseFloat(css.height)
            : flow && cover ? img.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom) : img.offsetHeight
          if (iw <= 0 || ih <= 0) return
          let w = iw, h = ih, left = 0, top = 0
          if (flow && !frame || css.objectFit !== 'fill') {
            const fit = cover ? Math.max : Math.min
            const ratio = fit(iw / img.naturalWidth, ih / img.naturalHeight)
            w = img.naturalWidth * ratio
            h = img.naturalHeight * ratio
            if (!flow || cover || frame) {
              // Position percentages refer to the available space, which is
              // negative for cover. Let Chromium split calc() into its units.
              const position = img.computedStyleMap().get('object-position') as CSSStyleValue & { x: CSSNumericValue; y: CSSNumericValue }
              const inset = (value: CSSNumericValue, gap: number) => {
                const terms = Array.from(value.toSum('px', 'percent').values) as CSSUnitValue[]
                return terms.reduce((sum, part) => sum + part.value * (part.unit === 'percent' ? gap / 100 : 1), 0)
              }
              left = inset(position.x, iw - w)
              top = inset(position.y, ih - h)
            }
          }
          let placement: DOMMatrixReadOnly | undefined
          if (frame) {
            // The actual center includes margins, individual translate and
            // transform-origin. Undo the enclosing scale/rotation only once.
            const outer = frame.getBoundingClientRect()
            const local = parentAxes.inverse()
            const center = local.transformPoint({
              x: bounds.x - outer.x + (bounds.width - outer.width) / 2,
              y: bounds.y - outer.y + (bounds.height - outer.height) / 2,
            })
            const x = frame.offsetWidth / 2 - frame.clientLeft + center.x
            const y = frame.offsetHeight / 2 - frame.clientTop + center.y
            const t = local.multiply(axes)
            const width = Math.abs(t.a) * iw + Math.abs(t.c) * ih
            const height = Math.abs(t.b) * iw + Math.abs(t.d) * ih
            const visible = intersect({ x: x - width / 2, y: y - height / 2, w: width, h: height },
              { x: 0, y: 0, w: frame.clientWidth, h: frame.clientHeight })
            box.w = visible.w
            box.h = visible.h
            placement = new DOMMatrixReadOnly([t.a, t.b, t.c, t.d, x - visible.x, y - visible.y]).translate(-iw / 2, -ih / 2)
          } else if (flow) {
            box.w = cover ? iw : w
            box.h = cover ? ih : h
          } else if (rotate) {
            const point = center(bounds)
            Object.assign(box, { x: point.x - iw * sx / 2, y: point.y - ih * sy / 2, w: iw * sx, h: ih * sy, rotate })
          }
          // Embed only the visible crop. The image remains replaceable in
          // PowerPoint without exposing the rest of a camera's source.
          const crop = flow || rotate ? box : intersect(box, clip)
          if (crop.w <= 0 || crop.h <= 0) return
          const scaleX = flow ? 1 : box.w / iw, scaleY = flow ? 1 : box.h / ih
          canvas.width = Math.max(1, Math.ceil(Math.min(2 * crop.w, img.naturalWidth * crop.w / (w * scaleX))))
          canvas.height = Math.max(1, Math.ceil(Math.min(2 * crop.h, img.naturalHeight * crop.h / (h * scaleY))))
          const ctx = canvas.getContext('2d')!
          ctx.scale(canvas.width / crop.w, canvas.height / crop.h)
          ctx.translate(box.x - crop.x, box.y - crop.y)
          ctx.scale(scaleX, scaleY)
          if (placement) {
            ctx.transform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f)
            ctx.rect(0, 0, iw, ih)
            ctx.clip()
          }
          if (!flow && css.borderRadius !== '0px') {
            ctx.roundRect(0, 0, iw, ih, corners.map(r => r.endsWith('%')
              ? { x: iw * parseFloat(r) / 100, y: ih * parseFloat(r) / 100 } : parseFloat(r)))
            ctx.clip()
          }
          ctx.drawImage(img, left, top, w, h)
          const image: OfficeImage = { kind: 'image', title, data: canvas.toDataURL('image/png'), box: crop }
          if (cell) cell.runs.push(image)
          else items.push(image)
          if (!flow) { extracted.push(img); pictures.push(crop) }
        } catch { warnings.add(title + (flow ? '的图片无法带入讲义' : '的图片保留在底图中')) }
        return
      }
      // A caption panel on top of a lifted photo would otherwise be
      // buried in the slide background. Keep its fill in the same layer.
      if (!flow && pictures.length && !rotate && fits(box, clip) && css.backgroundImage === 'none' &&
          css.boxShadow === 'none' && css.borderWidth === '0px' && /^[\d.]+px$/.test(css.borderRadius)) {
        const fill = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css.backgroundColor)
        if (fill && Number(fill[4] ?? 1) > 0 && pictures.some(pic => fits(box, pic))) {
          items.push({ kind: 'fill', box, color: hex(fill.slice(1, 4)), opacity: Number(fill[4] ?? 1),
            radius: parseFloat(css.borderRadius) * Math.min(sx, sy) })
          fills.push(element as HTMLElement)
        }
      }
      if (tag === 'br') {
        if (cell) cell.runs.push('\n')
        else { nextParagraph++; groups.clear() }
        return
      }
      for (const node of element.childNodes) {
        if (node.nodeType === 1) { walk(node as Element, clip, block, axes, cell); continue }
        if (node.nodeType !== 3 || !node.textContent) continue
        const space = !node.textContent.trim()
        if (space && !flow) continue
        const range = doc.createRange()
        range.selectNodeContents(node)
        const local = range.getBoundingClientRect(), bounds = rect(local)
        const pre = css.whiteSpace.startsWith('pre')
        if (space ? !pre && !local.width : !bounds.w || !bounds.h || covered(element, local)) continue
        const raw = pre ? node.textContent : node.textContent.replace(/\s+/g, ' ')
        const text = css.textTransform === 'uppercase' ? raw.toUpperCase() : css.textTransform === 'lowercase' ? raw.toLowerCase() : raw
        if (cell) {
          let group = element
          while (group.parentElement && group.localName !== 'td' && group.localName !== 'th' &&
            ['inline', 'contents'].includes(win.getComputedStyle(group).display)) group = group.parentElement
          if (cell.group && cell.group !== group) cell.runs.push('\n')
          cell.group = group
          cell.runs.push(text)
          continue
        }
        const color = css.color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)
        const shadow = shadowOf(css.textShadow, sy)
        if (!flow && (!fits(bounds, clip) || !color || css.writingMode !== 'horizontal-tb' || css.textShadow !== 'none' && !shadow ||
            !['none', 'uppercase', 'lowercase'].includes(css.textTransform) || !win.CSS.highlights)) {
          const overlap = intersect(bounds, clip)
          if (overlap.w > 0 && overlap.h > 0) warnings.add(label + '的特殊样式或裁切文字保留在底图中')
          continue
        }
        if (!flow && rotate) {
          // Recover the local text rectangle from its transformed bounds.
          // At a 45° diagonal the bounds alone do not determine both sides.
          const a = Math.abs(axes.a), b = Math.abs(axes.b), c = Math.abs(axes.c), d = Math.abs(axes.d)
          const determinant = a * d - b * c
          const w = sx * (local.width * d - local.height * c) / determinant
          const h = sy * (local.height * a - local.width * b) / determinant
          if (Math.abs(determinant) < .00001 || !(w > 0 && h > 0) || b && range.getClientRects().length > 1) {
            warnings.add(label + '的斜排文字保留在底图中')
            continue
          }
          const point = center(local)
          Object.assign(bounds, { x: point.x - w / 2, y: point.y - h / 2, w, h, rotate })
        }
        const group = element.closest('h1,h2,h3,h4,h5,h6,p,li,div,article,blockquote,section,caption,body') ?? element
        if (!groups.has(group)) groups.set(group, nextParagraph++)
        items.push({ kind: 'text', text: flow ? text : text.trim(), paragraph: groups.get(group)!,
          heading: /^h[1-6]$/.test(group.localName) ? Number(group.localName[1]) : 0, box: bounds,
          size: parseFloat(css.fontSize) * (flow ? 1 : sy), bold: Number(css.fontWeight) >= 600,
          spacing: (parseFloat(css.letterSpacing) || 0) * sx,
          italic: css.fontStyle === 'italic', font: face(css.fontFamily, text),
          color: color ? hex(color.slice(1)) : '111111', shadow,
          underline: css.textDecorationLine.includes('underline'), strike: css.textDecorationLine.includes('line-through'),
          multiline: range.getClientRects().length > 1 })
        if (!flow) {
          ranges.push(range)
          if (shadow || css.textDecorationLine !== 'none') styledRuns.add(element as HTMLElement)
        }
      }
    }
    walk(root, boundary, owner, new DOMMatrixReadOnly())
    for (const node of extracted) node.style.setProperty('visibility', 'hidden', 'important')
    for (const node of fills) node.style.setProperty('background-color', 'transparent', 'important')
    // Chromium paints the authored glyph shadow below a transparent custom
    // highlight. Suppress its source after reading the editable run.
    for (const node of styledRuns) {
      node.style.setProperty('text-shadow', 'none', 'important')
      node.style.setProperty('text-decoration-color', 'transparent', 'important')
    }
    if (ranges.length) {
      // Hide just the editable runs in the captured background. Highlight
      // ranges leave layout, line breaks and surrounding decoration intact.
      const style = doc.createElement('style')
      style.textContent = '::highlight(glx-export){color:transparent!important;text-decoration-color:transparent!important;text-shadow:none!important}'
      doc.head.append(style)
      const highlight = new win.Highlight()
      for (const range of ranges) highlight.add(range)
      win.CSS.highlights.set('glx-export', highlight)
    }
  }
  visit(sheet, new DOMMatrixReadOnly(sub?.matrix), sub?.bounds ?? { x: 0, y: 0, w: width, h: height }, sub?.owner ?? '', sub?.path ?? [])
  if (!sub) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  return { width, height, items, warnings: [...warnings], frames }
}

export function glxOfficeSheetScript(index: number, flow: boolean, types: Record<string, string> = {}, sub?: OfficeFrame) {
  return '(' + readSheet.toString() + ')(...' + JSON.stringify([index, flow, types, slideMediaExtensions, sub]) + ')'
}
