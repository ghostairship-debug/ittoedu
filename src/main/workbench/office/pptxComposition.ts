import type PptxGenJS from 'pptxgenjs'
import type { OfficeRequest } from '../../../shared/workbench/officeFiles'
import { emWidth, measure } from './pptxMeasure'
import { addPptxTable } from './pptxTable'
import { nativeVectorPoints, type VectorStroke } from './pptxVector'
export { measure } from './pptxMeasure'

type Deck = OfficeRequest<'pptx', 'create'>
type Page = Deck['slides'][number]
type Box = { x: number; y: number; w: number; h: number }

// Keep layout and type in points until the PptxGenJS boundary (inches).
function inches({ x, y, w, h }: Box) {
  return { x: x / 72, y: y / 72, w: w / 72, h: h / 72 }
}

export function colors(design: Deck['design']) {
  const background = design?.background?.replace('#', '') ?? 'FAFAF7'
  const [r, g, b] = background.match(/../g)!.map(channel => parseInt(channel, 16))
  const dark = (r * .299 + g * .587 + b * .114) < 145
  const ink = design?.ink?.replace('#', '') ?? (dark ? 'FAFAF7' : '132F3F')
  const accent = design?.accent?.replace('#', '') ?? (dark ? 'FFCA68' : '00776C')
  return {
    background, dark, ink, accent,
    series: [accent, ink, ...(dark ? ['79D9D0', 'F493A6', '91B4FF'] : ['6C52A7', 'C4562D', '377DB6'])],
    // PptxGenJS inserts the typeface directly into XML attributes.
    fontFace: (design?.fontFace ?? 'Microsoft YaHei').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;'),
  }
}

export function sketchBounds(strokes: VectorStroke[]) {
  const drawing = strokes.map(({ points, dots, vector, width = vector ? 0 : .65, ...style }) => {
    const radius = dots ?? (!vector && points.length === 1 ? 1.6 : 0)
    const xs = points.map(p => p[0]), ys = points.map(p => p[1])
    const pad = Math.max(radius, width / 2)
    return { ...style, vector, points, radius, width, left: Math.min(...xs) - pad, right: Math.max(...xs) + pad,
      top: Math.min(...ys) - pad, bottom: Math.max(...ys) + pad }
  })
  // An author's viewBox can reserve open space for the copy. Keep the actual
  // path bounds for editing while fitting the composition to that viewBox.
  const bounds = drawing.map(p => {
    const view = p.vector?.viewBox
    return view ? { ...view, right: view.left + view.w, bottom: view.top + view.h } : p
  })
  const left = Math.min(...bounds.map(p => p.left)), top = Math.min(...bounds.map(p => p.top))
  const w = Math.max(...bounds.map(p => p.right)) - left, h = Math.max(...bounds.map(p => p.bottom)) - top
  return { drawing, left, top, w, h }
}

type Art = ReturnType<typeof sketchBounds>

function artPlacement(box: Box, { left, top, w, h }: Art, bleed: boolean) {
  const scale = (bleed ? Math.max : Math.min)(box.w / w, box.h / h)
  const originX = box.x + (box.w - w * scale) / 2 - left * scale
  const originY = box.y + (box.h - h * scale) / 2 - top * scale
  return { scale, originX, originY }
}

const canvas = { x: 0, y: 0, w: 960, h: 540 }

function overlap(a: Box, b: Box) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
    h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) }
}

function padded(box: Box, pad: number) {
  return { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 }
}

// Keep the empty interior of an open path usable. Straight segments can be
// protected precisely. For curves reserve their control polygon's bounds.
function bleedLayers(art: Art) {
  const { scale, originX, originY } = artPlacement(canvas, art, true)
  const layers: Array<Box & { plane?: string; line?: boolean }> = []
  for (const pen of art.drawing) {
    const { left, top, right, bottom, vector, points, fill, width } = pen
    // An open two-point SVG path may inherit a fill but encloses no area.
    if ((!fill || points.length === 2) && !pen.radius && (vector || !pen.smooth)) {
      const commands = vector?.commands ?? points.map((data, i) => ({ key: i ? 'L' : 'M', data }))
      let x = 0, y = 0
      for (const { key, data } of commands) {
        if (key === 'Z') continue
        if (key !== 'M') {
          const xs = [x, ...data.filter((_, i) => i % 2 === 0)], ys = [y, ...data.filter((_, i) => i % 2 === 1)]
          const l = Math.min(...xs), t = Math.min(...ys), w = Math.max(...xs) - l, h = Math.max(...ys) - t
          layers.push({ ...padded({ x: originX + l * scale, y: originY + t * scale, w: w * scale, h: h * scale },
            width * scale / 2), line: key === 'L' && (!w || !h) })
        }
        x = data.at(-2)!
        y = data.at(-1)!
      }
    } else {
      const plane = fill && vector?.fillOpacity === 1 && !width && points.length === 4 &&
        points.every(([x, y]) => (x === left || x === right) && (y === top || y === bottom))
      layers.push({ x: originX + left * scale, y: originY + top * scale, w: (right - left) * scale,
        h: (bottom - top) * scale, plane: plane ? fill : undefined })
    }
  }
  return layers
}

// Labels use fixed page coordinates. Interrupt a crossing rule only beneath
// the estimated text, matching the nearest opaque rectangular fill below it.
function protectLabels(slide: PptxGenJS.Slide, layers: ReturnType<typeof bleedLayers>, background: string, labels: Page['labels'] = []) {
  return labels.map(({ text, x, y, w, h, size = 22, align }, i) => {
    const fit = measure(text, w, h, Math.max(1, Math.floor(size)))
    const width = Math.min(w, Math.max(...text.split(/\r?\n/).map(emWidth)) * fit.size)
    const area = { x: x + (w - width) * (align === 'right' ? 1 : align === 'center' ? .5 : 0),
      y: y + (h - fit.h) / 2, w: width, h: fit.h }
    let color = background
    const marks: Box[] = []
    for (const layer of layers) {
      if (layer.plane && layer.x <= area.x && layer.y <= area.y &&
          layer.x + layer.w >= area.x + area.w && layer.y + layer.h >= area.y + area.h) {
        color = layer.plane
        marks.length = 0
      }
      if (!layer.line) continue
      const cut = overlap(area, layer)
      if (cut.w && cut.h) marks.push(padded(overlap(padded(area, 5), layer), 1))
    }
    marks.forEach((mark, j) => slide.addShape('rect', { ...inches(mark), objectName: `backdrop-label-${i+1}-${j+1}`,
      fill: { color }, line: { type: 'none' } }))
    return area
  })
}

function bleedCopy(slide: PptxGenJS.Slide, layers: ReturnType<typeof bleedLayers>, labels: Box[], background: string,
  copy: Box, heading: ReturnType<typeof measure>, titleOnly: string) {
  const art = layers.filter(layer => layer.plane?.toLowerCase() !== background.toLowerCase())
  function place(w: number, h: number, size: number) {
    const patch = (x: number, y: number) => {
      const box = { x, y, w, h }
      const covered = (items: Box[], pad: number) => items.reduce((sum, item) => {
        const cut = overlap(padded(box, pad), item)
        return sum + cut.w * cut.h
      }, 0)
      return { ...box, size, occupied: covered(labels, 8), area: covered(art, 8), masked: covered(art, 20) }
    }
    const center = (canvas.h - h) / 2
    const positions = [center, 30, 510 - h]
    for (let d = 24; center - d > 30; d += 24) positions.push(center - d, center + d)
    return positions.flatMap(y => [patch(copy.x, y), patch(canvas.w - w - copy.x, y)])
      .sort((a, b) => a.occupied - b.occupied || a.area - b.area || a.masked - b.masked)[0]
  }
  const natural = place(copy.w, copy.h, heading.size)
  if (!natural.occupied && !natural.area) return natural
  // Try a balanced headline, taking the largest unobstructed fit. Keep the
  // original type size if none fits, instead of shrinking into the artwork.
  if (titleOnly) {
    const lines = Math.round(heading.h / (heading.size * 1.45))
    const em = Math.ceil(emWidth(titleOnly) / lines)
    for (let size = heading.size; size >= heading.size * .76; size -= 2) {
      const w = Math.min(copy.w, em * size * 1.1)
      const fit = measure(titleOnly, w, copy.h, size)
      const clear = place(w, fit.h, fit.size)
      if (!clear.occupied && !clear.area) return clear
    }
  }
  const { x, y, area } = natural
  if (area > 0) {
    slide.addShape('rect', {
      ...inches({ x: x - 22, y: y - 20, w: copy.w + 44, h: copy.h + 40 }),
      objectName: 'backdrop', fill: { color: background, transparency: 12 }, line: { type: 'none' },
    })
  }
  return natural
}

// Each drawn stroke has its own local coordinate system, so PowerPoint's Edit
// Points and the workbench's shape/transform operations can change it in place.
export function addSketch(pptx: PptxGenJS, slide: PptxGenJS.Slide, box: Box, art: Art, accent: string, bleed = false) {
  const { scale, originX, originY } = artPlacement(box, art, bleed)
  art.drawing.forEach((pen, i) => {
    // PptxGenJS escapes objectName as an XML attribute.
    const name = `sketch-${pen.vector?.name || i + 1}`
    const fill = pen.fill?.replace('#', ''), color = pen.stroke?.replace('#', '') ?? fill ?? accent
    if (pen.vector || pen.points.length > 1) {
      const width = (pen.right - pen.left) * scale, height = (pen.bottom - pen.top) * scale
      const points = pen.vector ? nativeVectorPoints(pen.vector, pen.left, pen.top, scale)
        : freehandPoints(pen, scale, width, height)
      // PptxGenJS 4 exposes custom geometry at runtime but omits it from SHAPE_NAME.
      slide.addShape('custGeom' as Parameters<typeof slide.addShape>[0], {
        ...inches({ x: originX + pen.left * scale, y: originY + pen.top * scale, w: width, h: height }),
        objectName: name, points, fill: fill ? { color: fill, transparency: 100 * (1 - (pen.vector?.fillOpacity ?? 1)) } : undefined,
        line: pen.vector ? (pen.stroke ? { color, width: pen.width * scale, transparency: 100 * (1 - pen.vector.strokeOpacity) }
          : { type: 'none' }) : { color, width: Math.max(.55, pen.width * scale) },
      })
    }
    if (pen.radius) pen.points.forEach(([x, y], j) => {
      const r = pen.radius * scale
      slide.addShape(pptx.ShapeType.ellipse, {
        ...inches({ x: originX + x * scale - r, y: originY + y * scale - r, w: r * 2, h: r * 2 }),
        objectName: `${name}-dot-${j + 1}`, fill: { color: fill ?? color }, line: { type: 'none' },
      })
    })
  })
}

function freehandPoints(pen: Art['drawing'][number], scale: number, width: number, height: number) {
  const { fill } = pen
  const local = pen.points.map(([x, y]) => ({ x: (x - pen.left) * scale / 72, y: (y - pen.top) * scale / 72 }))
  const points: NonNullable<PptxGenJS.ShapeProps['points']> = [local[0]]
  // Use the two neighbouring vertices for tangents. Clamp handles to the
  // stroke's bounds so smoothing cannot draw outside the allotted space.
  const handle = (a: number, b: number, c: number, max: number) => Math.min(max, Math.max(0, a + (b - c) / 6))
  const count = local.length
  for (let j = 1; j < count + (fill && pen.smooth ? 1 : 0); j++) {
    const to = local[j % count]
    if (!pen.smooth) { points.push(to); continue }
    const from = local[j - 1]
    const prev = local[j - 2] ?? (fill ? local[count - 1] : from)
    const next = local[j + 1] ?? (fill ? local[(j + 1) % count] : to)
    points.push({ ...to, curve: { type: 'cubic',
      x1: handle(from.x, to.x, prev.x, width / 72), y1: handle(from.y, to.y, prev.y, height / 72),
      x2: handle(to.x, from.x, next.x, width / 72), y2: handle(to.y, from.y, next.y, height / 72),
    } })
  }
  if (fill) points.push({ close: true })
  return points
}

export function addChart(pptx: PptxGenJS, slide: PptxGenJS.Slide, box: Box, chart: NonNullable<Page['chart']>, palette: ReturnType<typeof colors>) {
  const { type, categories, series } = chart
  const { ink, dark, fontFace } = palette
  const line = type === 'line'
  const pointCount = categories.length * series.length
  const horizontal = type === 'bar'
  const showValue = chart.dataLabels ?? (!line && pointCount <= 12)
  const direct = showValue && !line && series.every(s => s.values.every(n => n >= 0))
  const labelSize = Math.min(20, Math.max(11, Math.floor((horizontal ? box.h : box.w) / (pointCount * (horizontal ? 1.8 : 2.6)))))
  const categoryWidth = horizontal ? box.w * .42 : box.w / categories.length
  const categorySize = Math.min(18, Math.max(12, Math.floor(categoryWidth / Math.max(1, ...categories.map(emWidth)))))
  const single = series.length === 1
  // PowerPoint clamps outside labels to the chart edge, even over a tall column.
  // Inset the plot, keeping the value axis automatic when the workbook changes.
  const side = Math.min(.04, 10 / box.w)
  const keySize = 16
  const top = labelSize * 1.8 + (single && series[0].name ? keySize * 2 : 0)
  const bottom = categorySize * 2 + 14 + (single ? 0 : keySize * 2)
  const layout = direct && type === 'column' && box.h > top + bottom + labelSize * 2
    ? { x: side, y: top / box.h, w: 1 - 2 * side, h: 1 - (top + bottom) / box.h }
    : undefined
  slide.addChart(line ? pptx.ChartType.line : pptx.ChartType.bar,
    series.map(({ name, values }) => ({ name, labels: categories, values })), {
      ...inches(box), objectName: 'chart', layout,
      ...(line ? { lineDataSymbol: 'circle' as const, lineDataSymbolSize: 9, lineSize: 3 }
        : { barDir: type === 'column' ? 'col' : 'bar', barGrouping: 'clustered', barGapWidthPct: 95 }),
      chartColors: series.map((_, i) => palette.series[i % palette.series.length]),
      showValue,
      dataLabelPosition: line ? 't' : 'outEnd', dataLabelFormatCode: 'General', dataLabelFontBold: true,
      dataLabelColor: ink, dataLabelFontFace: fontFace, dataLabelFontSize: labelSize,
      showLegend: !single, legendPos: 'b', legendFontSize: keySize, legendColor: ink, legendFontFace: fontFace,
      showTitle: single && !!series[0].name, title: series[0].name, titleColor: ink, titleFontFace: fontFace, titleFontSize: keySize,
      // PptxGenJS passes both OOXML orientations through but declares only minMax.
      catAxisOrientation: (horizontal ? 'maxMin' : 'minMax') as 'minMax',
      catAxisLabelFontSize: categorySize, catAxisLabelColor: ink, catAxisLabelFontFace: fontFace, catAxisLabelPos: 'low',
      catAxisLineColor: ink, catAxisMajorTickMark: 'none', valAxisLineShow: false,
      valAxisLabelFontSize: 14, valAxisLabelColor: ink, valAxisLabelFontFace: fontFace, valAxisLabelFormatCode: 'General',
      valAxisLabelPos: direct ? 'none' : 'low', valGridLine: direct ? { style: 'none' } : { color: dark ? '4F6370' : 'D6DFDF', size: .6 },
    })
}

export function composePptxSlide(pptx: PptxGenJS, page: Page, design: Deck['design']) {
  const slide = pptx.addSlide()
  const { title, chart, table: grid, highlights = [], notes, sketch = [] } = page
  const body = page.body?.join('\n') ?? ''
  const palette = colors({ ...design, ...page.design })
  const { background, ink, accent, fontFace } = palette
  if (notes) slide.addNotes(notes)
  const hasPanel = !!(chart || grid)
  const blank = !title && !page.body?.length && !hasPanel && !highlights.length && !sketch.length
  if (!blank || design?.background || page.design?.background) slide.background = { color: background }
  if (blank) return slide

  function text(name: string, content: string, box: Box, size: number, style: PptxGenJS.TextPropsOptions) {
    slide.addText(content, {
      ...inches(box), objectName: name, margin: 0, fit: 'shrink', valign: 'middle',
      fontFace, fontSize: size, color: ink, ...style,
    })
  }
  function rule(x: number, y: number, w: number, h: number) {
    slide.addShape(pptx.ShapeType.rect, {
      ...inches({ x, y, w, h }), objectName: 'accent', fill: { color: accent }, line: { transparency: 100 },
    })
  }

  const x = 54, w = 960 - x * 2
  const art = sketch.length ? sketchBounds(sketch) : undefined
  const top = 30, bottom = 506, gutter = 26
  const count = highlights.length
  const category = chart ? Math.max(...chart.categories.map(emWidth)) : 0
  const plot = !chart ? 0 : chart.type === 'bar'
    ? 220 + category * 18 : chart.categories.length * Math.max(category * 16, chart.series.length * 48)
  // The same content region can hold a plot, a native table or both. Prefer
  // a common baseline when both stay readable, otherwise stack the two.
  function panel(box: Box) {
    if (!grid) {
      if (chart) addChart(pptx, slide, box, chart, palette)
      return
    }
    let tableBox = box
    if (chart) {
      const columns = Math.max(...grid.rows.map(row => row.length))
      const minimum = Math.max(230, Math.min(460, columns * 100))
      const wide = box.w >= Math.max(278, plot) + minimum + gutter || box.h < 265
      if (wide) {
        const tableWidth = Math.min(box.w * .6, Math.max(box.w * .45, minimum))
        const plotWidth = box.w - tableWidth - gutter
        addChart(pptx, slide, { ...box, w: plotWidth }, chart, palette)
        tableBox = { ...box, x: box.x + plotWidth + gutter, w: tableWidth }
      } else {
        const rowsH = Math.min(box.h * .5, grid.rows.length * 40)
        addChart(pptx, slide, { ...box, h: box.h - rowsH - 12 }, chart, palette)
        tableBox = { ...box, y: box.y + box.h - rowsH, h: rowsH }
      }
    }
    addPptxTable(slide, { ...grid, ...tableBox }, palette)
  }
  const artOnly = !title && !body && !count && !hasPanel
  const position = page.artPosition ?? (artOnly && page.labels?.length && art?.drawing.some(p => p.vector?.viewBox)
    ? 'bleed' : undefined)
  if (art && position) {
    const bleed = position === 'bleed'
    const onLeft = position === 'left'
    if (bleed) addSketch(pptx, slide, canvas, art, accent, true)
    if (artOnly) {
      if (!bleed) addSketch(pptx, slide, { x: onLeft ? x : 480, y: top, w: w / 2, h: bottom - top }, art, accent)
      return slide
    }

    const layers = bleed ? bleedLayers(art) : []
    const reserved = bleed ? protectLabels(slide, layers, background, page.labels) : []
    // Reserve enough width for labels and copy without turning a short
    // headline into a full row. Portrait artwork can yield unused width.
    const height = bottom - top
    const longest = Math.max(...body.split('\n').map(emWidth))
    const need = Math.max(plot, Math.min(w * (bleed ? .74 : .58), longest * 23, emWidth(body) * 8),
      Math.min(w * .54, emWidth(title) * 51), Math.min(count, 3) * 164)
    // A panoramic illustration can lead the plot in the same column.
    const minPlotH = chart?.type === 'bar' ? Math.max(180, 40 + chart.categories.length * chart.series.length * 35) : 180
    const plotW = Math.max(w * .46, plot)
    const stack = hasPanel && !bleed && plotW < w * .58 && plotW * art.h / art.w + gutter + minPlotH <= height
    const width = stack ? w - plotW - gutter : Math.min(w * (bleed ? .74 : .65),
      Math.max(w * .41, need, bleed ? 0 : w - height * art.w / art.h - gutter))
    const heading = measure(title, width, hasPanel ? 100 : 180, hasPanel || count ? 39 : 56)
    const gap = hasPanel ? 10 : 16
    const titleH = title ? heading.h + (body || hasPanel || count ? gap : 0) : 0
    const rows = Math.ceil(count / 4)
    const room = height - titleH
    const plotH = hasPanel && !stack ? Math.min(room * .62, minPlotH) : 0
    const figuresH = count ? Math.min((room - plotH) * (body ? .56 : 1), rows * (plotH ? 88 : 136)) : 0
    const space = room - figuresH - plotH
    const size = hasPanel || count ? 22 : 26
    const prose = measure(body, width, space - gap, size, .32)
    // Dense prose can span the illustration and the chart, keeping the plot
    // tall and the individual bars legible. The image then ends above it.
    const span = !bleed && !stack && body && prose.size < 20
    const detail = span ? measure(body, w, space - gap, size, .32) : prose
    const bodyH = body ? detail.h + gap : 0
    const chartH = plotH ? room - figuresH - bodyH : 0
    const blockH = titleH + figuresH + chartH + (span ? 0 : bodyH)
    const center = top + (height - (span ? bodyH : 0) - blockH) / 2
    const titleOnly = title && !body && !count && !hasPanel
    const block = bleed ? bleedCopy(slide, layers, reserved, background, { x, y: center, w: width, h: blockH },
      heading, titleOnly ? title : '') : { x: onLeft ? x + w - width : x, y: center, w: width, h: blockH, size: heading.size }
    if (!bleed) {
      const visual = { x: onLeft ? x : x + width + gutter, w: w - width - gutter }
      const artH = stack ? visual.w * art.h / art.w : height - (span ? bodyH : 0)
      addSketch(pptx, slide, { ...visual, y: top, h: artH }, art, accent)
      if (stack) panel({ ...visual, y: top + artH + gutter, h: height - artH - gutter })
    }
    if (title) text('title', title, { ...block, h: titleOnly ? block.h : heading.h }, block.size, { bold: true })
    const figuresY = block.y + titleH
    if (count) comparison({ x: block.x, y: figuresY, w: width, h: figuresH })
    if (hasPanel && !stack) panel({ x: block.x, y: figuresY + figuresH, w: width, h: chartH })
    if (body) commentary({ x: span ? x : block.x, y: (span ? bottom : block.y + blockH) - detail.h,
      w: span ? w : width, h: detail.h }, size, detail)
    return slide
  }
  if (art && artOnly) {
    addSketch(pptx, slide, { x, y: 40, w, h: 460 }, art, accent)
    return slide
  }
  // A short question gets the stage to itself or faces a single answer.
  const focus = !sketch.length && highlights.length === 1 && emWidth(highlights[0].value) <= 9 ? highlights[0] : undefined
  if (!hasPanel && (!highlights.length || focus) && title && (page.body?.length ?? 0) <= 2 && emWidth(body) <= 56) {
    const split = focus || sketch.length
    const left = split ? w * .51 : w
    const heading = measure(title, left, body ? 232 : 360, split ? 46 : 67)
    const detail = measure(body, left, 160, split ? 23 : 29, .36)
    const top = (540 - heading.h - (body ? detail.h + 55 : 0)) / 2
    rule(x, top + heading.h + 20, Math.min(w, heading.size * 2.3), 5)
    text('title', title, { x, y: top, w: left, h: heading.h }, heading.size, { bold: true })
    if (body) text('body', body, { x, y: top + heading.h + 55, w: left, h: detail.h }, detail.size, { paraSpaceAfter: detail.gap })
    const right = { x: x + left + 35, w: w - left - 35 }
    if (art) addSketch(pptx, slide, { ...right, y: 60, h: 420 }, art, accent)
    if (focus) {
      const value = measure(focus.value, right.w, 220, 142)
      const label = measure(focus.label ?? '', right.w, 100, 22)
      const y = (540 - value.h - (focus.label ? label.h : 0)) / 2
      text('highlight-1', focus.value, { ...right, y, h: value.h }, value.size, { bold: true, color: accent, align: 'center' })
      if (focus.label) text('label-1', focus.label, { ...right, y: y + value.h, h: label.h }, label.size, { align: 'center' })
    }
    return slide
  }

  // A wide drawing fits next to the heading. A taller drawing can share the
  // full height of the heading and the comparison, or sit beside the copy.
  const ribbon = art && art.w / art.h >= 2.6
  const besideTitle = art && (ribbon || count > 0)
  const natural = measure(title, w, 145, 40)
  const titleSpace = Math.ceil(emWidth(title)) * natural.size * 1.1
  const artWidth = besideTitle ? Math.min(w * .42, Math.max(w * .22, w - titleSpace - gutter)) : 0
  const headWidth = besideTitle ? w - artWidth - gutter : w
  const heading = measure(title, headWidth, natural.h, 40)
  let y = top
  if (title) {
    text('title', title, { x, y, w: headWidth, h: heading.h }, heading.size, { bold: true })
    rule(x, y + heading.h + 8, heading.size * 2.1, 4)
    y += heading.h + 30
  }
  if (art && ribbon) {
    if (!title) y += 70
    addSketch(pptx, slide, { x: title ? x + w - artWidth : x, y: top, w: title ? artWidth : w, h: title ? heading.h : 54 }, art, accent)
  }

  function comparison(box: Box, columns = Math.min(count, 4)) {
    const rowHeight = box.h / Math.ceil(count / columns)
    const cellWidth = (box.w + 20) / columns - 20
    const labels = highlights.map(item => item.label ?? '')
    const labelHeight = labels.some(Boolean) ? Math.min(rowHeight * .34, 34) : 0
    const labelSize = Math.min(...labels.map(label => measure(label, cellWidth, labelHeight, 22).size))
    const valueHeight = rowHeight - labelHeight
    const max = hasPanel ? 52 : columns === 1 ? 104 : 76
    let valueSize = Math.min(...highlights.map(item => measure(item.value, cellWidth, valueHeight, max).size))
    if (art && position && columns > 1) {
      const longest = Math.max(1, ...highlights.map(item => Math.ceil(emWidth(item.value))))
      const single = Math.floor(cellWidth / (1.1 * longest))
      if (single >= 22) valueSize = Math.min(valueSize, single)
    }
    const valueH = Math.max(...highlights.map(item => measure(item.value, cellWidth, valueHeight, valueSize).h))
    highlights.forEach(({ value, label }, i) => {
      const left = box.x + (i % columns) * (cellWidth + 20)
      const row = box.y + Math.floor(i / columns) * rowHeight
      const labelY = row + (rowHeight - labelHeight - valueH) / 2
      if (label) text(`label-${i + 1}`, label, { x: left, y: labelY, w: cellWidth, h: labelHeight }, labelSize, {})
      text(`highlight-${i + 1}`, value, { x: left, y: labelY + labelHeight, w: cellWidth, h: valueH }, valueSize,
        { bold: true, color: accent })
    })
  }
  function commentary(box: Box, max: number, detail = measure(body, box.w, box.h, max, .32)) {
    text('body', body, { ...box, y: box.y + (box.h - detail.h) / 2, h: detail.h }, detail.size,
      { paraSpaceAfter: detail.gap, margin: [0, detail.inset, 0, 0] })
  }

  // When a narrow plot and a few short figures fit side by side, let long
  // explanations run beneath both. Keep the plot tall enough for every bar.
  const aside = count === 1 && !besideTitle
  if (hasPanel && count && body && !aside) {
    const prose = measure(body, w, bottom - y, 22, .32)
    const height = bottom - y - prose.h - 18
    const figures = Math.max(170, ...highlights.map(p => Math.max(emWidth(p.label ?? '') * 23, emWidth(p.value) * 40)))
    const sketchW = art && !ribbon ? Math.min(artWidth, height * art.w / art.h) : 0
    const chartX = x + figures + gutter + (sketchW ? sketchW + gutter : 0)
    const rows = chart?.type === 'bar' ? chart.categories.length * chart.series.length : 0
    if (height >= Math.max(210, count * 86, 40 + rows * 36) && x + w - chartX >= Math.max(plot, 336)) {
      comparison({ x, y, w: figures, h: height }, 1)
      if (art && sketchW) addSketch(pptx, slide, { x: x + figures + gutter, y, w: sketchW, h: height }, art, accent)
      panel({ x: chartX, y, w: x + w - chartX, h: height })
      commentary({ x, y: bottom - prose.h, w, h: prose.h }, 22)
      return slide
    }
  }

  // With a chart, compare several figures on one baseline. Without a chart,
  // let the actual paragraph count determine how much room is left for them.
  if (count && (!hasPanel || !aside)) {
    const room = bottom - y
    const prose = !hasPanel && body ? measure(body, w, room * .7, 24, .32).h + 18 : 0
    const height = hasPanel ? Math.min(room * .4, 104 * Math.ceil(count / 4)) : room - prose
    const illustration = ribbon ? undefined : art
    comparison({ x, y, w: illustration ? headWidth : w, h: height })
    y += height
    if (illustration) addSketch(pptx, slide, { x: x + w - artWidth, y: top, w: artWidth, h: y - top }, illustration, accent)
    y += 18
  }
  const h = bottom - y
  const picture = art && !besideTitle ? art : undefined
  if (!hasPanel) {
    const width = picture ? Math.min(w * .43, h * picture.w / picture.h) : 0
    if (picture) addSketch(pptx, slide, { x: body ? x + w - width : x, y, w: body ? width : w, h }, picture, accent)
    if (body) commentary({ x, y, w: picture ? w - width - gutter : w, h }, count ? 24 : 30)
    return slide
  }

  const caption = body ? measure(body, w, h, 22, .32).h : 0
  if (!aside && !picture && caption <= h * .32) {
    // Short copy can sit under the plot, giving each category the full pitch.
    panel({ x, y, w, h: h - (caption ? caption + 16 : 0) })
    if (caption) commentary({ x, y: bottom - caption, w, h: caption }, 22)
    return slide
  }

  // Budget for the category labels and plot first. Where possible keep each
  // paragraph on one line in the other column.
  const maxWidth = w - gutter - Math.min(w * .6, Math.max(304, plot))
  const longest = Math.max(...body.split('\n').map(emWidth))
  const width = Math.min(maxWidth, Math.max(w * .32, Math.ceil(longest) * 22 * 1.06))
  const graphWidth = w - width - gutter
  const column = { x: aside ? x : x + graphWidth + gutter, w: width }
  panel({ x: aside ? x + width + gutter : x, y, w: graphWidth, h })
  if (picture || aside) {
    const prose = body ? measure(body, width, h * .72, 22, .32).h + 18 : 0
    const box = { ...column, y, h: h - prose }
    if (picture) addSketch(pptx, slide, box, picture, accent)
    else comparison(box)
    y += box.h + 18
  }
  if (body) commentary({ ...column, y, h: bottom - y }, 22)
  return slide
}
