import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { designArchiveLimit, designArchiveTooLarge } from '../../../shared/workbench/designArchive'
import { designTextLines } from './designRender'
import { boardSchema, blendNames, newLayer, type DesignBoard, type DesignLayer } from './designBoard'

const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif' }
const layerId = (id: string) => 'layer-' + id.replace(/[^a-zA-Z0-9.-]/gu, c => '_' + c.codePointAt(0)!.toString(16) + '_')
const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;').replaceAll('>', '&gt;')
const frame = (l: DesignLayer) => `x="${l.x}" y="${l.y}" width="${l.width}" height="${l.height}"`

// Canvas draws on the em-box middle. SVG's "central" and "middle" use
// different font metrics, so place the actual alphabetic baseline instead.
function textBaseline(ctx: CanvasRenderingContext2D, layer: DesignLayer) {
  ctx.font = `${layer.bold ? 700 : 400} ${layer.fontSize}px system-ui, sans-serif`
  ctx.textBaseline = 'middle'
  return layer.fontSize * .65 - ctx.measureText('M').alphabeticBaseline
}

// The SVG is usable on its own beside its images. No archive fields, source
// paths or GLX references are needed by the receiving graphics editor.
async function designDrawing(board: DesignBoard, embedded?: Map<Blob, string>) {
  const files: Record<string, Uint8Array> = {}, paths = embedded ?? new Map<Blob, string>()
  const defs: string[] = [], content: string[] = []
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) throw new Error('当前无法测量画板文字。')
  await document.fonts?.ready
  let size = 0
  if (!board.transparent) content.push(`<rect id="background" width="${board.width}" height="${board.height}" fill="${board.background}"/>`)
  for (const l of board.layers) {
    const id = layerId(l.id), cx = l.x + l.width / 2, cy = l.y + l.height / 2
    const radius = Math.min(l.radius, l.width / 2, l.height / 2)
    const geometry = l.type === 'ellipse' ? `ellipse cx="${cx}" cy="${cy}" rx="${l.width / 2}" ry="${l.height / 2}"`
      : `rect ${frame(l)} rx="${radius}"`
    let common = `id="${id}" aria-label="${xml(l.name)}" opacity="${l.opacity}"`
    if (l.hidden) common += ' display="none"'
    if (l.group) common += ' class="' + layerId(l.group) + '"'
    if (l.blend && l.blend !== 'source-over') common += ` style="mix-blend-mode:${l.blend}"`
    const transform = l.rotation || l.flip || l.flipY
      ? ` transform="translate(${cx} ${cy}) rotate(${l.rotation}) scale(${l.flip ? -1 : 1} ${l.flipY ? -1 : 1}) translate(${-cx} ${-cy})"` : ''
    common += transform
    const clip = ` clip-path="url(#clip-${id})"`
    if (l.type === 'text' || l.type === 'image' || l.borderWidth) {
      defs.push(`<clipPath id="clip-${id}"><${geometry}/></clipPath>`)
      common += clip
    }
    if (l.type === 'text') {
      const x = l.align === 'center' ? cx : l.align === 'right' ? l.x + l.width : l.x
      const anchor = l.align === 'center' ? 'middle' : l.align === 'right' ? 'end' : 'start'
      const y = l.y + textBaseline(ctx, l)
      const layout = designTextLines(ctx, l)
      if (layout.fitted) common += ` textLength="${l.width}" lengthAdjust="spacingAndGlyphs"`
      const lines = [...layout.lines]
      const body = lines.length === 1 ? xml(l.text) : lines.map((line, i) =>
        `<tspan x="${x}" y="${y + i * l.fontSize * 1.25}">${xml(line)}</tspan>`).join('')
      content.push(`<text ${common} x="${x}" y="${y}" text-anchor="${anchor}" xml:space="preserve" font-family="system-ui, sans-serif" font-size="${l.fontSize}" font-weight="${l.bold ? 700 : 400}" fill="${l.color}">${body}</text>`)
    } else if (l.type === 'image' && l.image) {
      if (!paths.has(l.image)) {
        const ext = Object.keys(mime).find(key => mime[key as keyof typeof mime] === l.image?.type)
        if (!ext) throw new Error('不支持此图片类型。')
        if ((size += l.image.size) > designArchiveLimit) throw new Error(designArchiveTooLarge)
        const path = 'images/' + (paths.size + 1) + '.' + ext
        files[path] = new Uint8Array(await l.image.arrayBuffer())
        paths.set(l.image, path)
      }
      const fit = l.fit === 'fill' ? 'none' : l.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'
      content.push(`<image ${common} ${frame(l)} preserveAspectRatio="${fit}" href="${xml(paths.get(l.image)!)}"/>`)
    } else {
      let fill = l.color
      if (l.gradient) {
        const r = (l.gradientAngle ?? 45) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r)
        const length = (l.width * Math.abs(c) + l.height * Math.abs(s)) / 2
        defs.push(`<linearGradient id="paint-${id}" gradientUnits="userSpaceOnUse" x1="${cx - c * length}" y1="${cy - s * length}" x2="${cx + c * length}" y2="${cy + s * length}"><stop stop-color="${l.color}"/><stop offset="1" stop-color="${l.gradient}"/></linearGradient>`)
        fill = `url(#paint-${id})`
      }
      content.push(`<${geometry} ${common} fill="${fill}"/>`)
    }
    if (l.borderWidth) content.push(`<${geometry} ${clip}${transform} id="border-${id}" fill="none" stroke="${l.border ?? '#182e30'}" stroke-width="${2 * l.borderWidth}" opacity="${l.opacity}"${l.hidden ? ' display="none"' : ''}/>`)
  }
  files['drawing.svg'] = strToU8(`<svg xmlns="http://www.w3.org/2000/svg" id="${layerId(board.id)}" width="${board.width}" height="${board.height}" viewBox="0 0 ${board.width} ${board.height}">\n<title>${xml(board.name)}</title>\n<defs>${defs.join('\n')}</defs>\n${content.join('\n')}\n</svg>`)
  if (size + files['drawing.svg'].length > designArchiveLimit) throw new Error(designArchiveTooLarge)
  return files
}

export async function exportDesignSvg(board: DesignBoard) {
  return zipSync(await designDrawing(board), { level: 0, mtime: new Date(2000, 0, 1) })
}

// Reuse the designer's text measurement, placement and transforms while
// keeping image data in the SVG so it survives extraction as a single file.
export async function designAsImage(file: File) {
  const { unpackDesign, designImageUrl } = await import('./designArchive')
  const board = await unpackDesign(file, { preserveIds: true })
  const embedded = new Map<Blob, string>()
  for (const { image } of board.layers) {
    if (image && !embedded.has(image)) embedded.set(image, await designImageUrl(image))
  }
  const files = await designDrawing(board, embedded)
  return { source: strFromU8(files['drawing.svg']), width: board.width, height: board.height }
}

// Only read inert XML and image bytes from the selected files. Never mount
// the foreign tree, run its scripts, or fetch a referenced URL.
function drawing(bytes: Uint8Array) {
  if (bytes.length > designArchiveLimit) throw new Error(designArchiveTooLarge)
  let size = 0
  const seen = new Set<string>()
  const files: Record<string, Uint8Array> = bytes[0] === 80 && bytes[1] === 75 ? unzipSync(bytes, { filter(entry) {
    if (!/\.(svg|png|jpe?g|webp|avif)$/i.test(entry.name) || /(^|\/)__MACOSX\//.test(entry.name)) return false
    if (seen.has(entry.name) || /(^\/|\\|:|(?:^|\/)\.\.(?:\/|$))/.test(entry.name)) throw new Error('素材路径不明确。')
    seen.add(entry.name)
    if ((size += entry.originalSize) > designArchiveLimit) throw new Error(designArchiveTooLarge)
    return true
  } }) : { 'drawing.svg': bytes }
  const entries = Object.keys(files).filter(key => /\.svg$/i.test(key))
  if (entries.length !== 1) throw new Error('请提供一份 SVG 及其相对路径素材。')
  const path = entries[0], folder = path.slice(0, path.lastIndexOf('/') + 1)
  const doc = new DOMParser().parseFromString(strFromU8(files[path]), 'image/svg+xml')
  if (doc.documentElement.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('无法读取 SVG 图形。')
  const images = new Map<string, Blob>()
  const image = (el: Element) => {
    const href = el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || ''
    const name = folder + decodeURIComponent(href).replace(/^\.\//, '')
    const type = mime[name.split('.').pop()!.toLowerCase() as keyof typeof mime]
    const data = files[name]
    if (!data?.length || !type || data.length > 32 * 1024 * 1024) throw new Error('找不到包内图片或无法读取，请将 SVG 和相对路径素材一起打包。')
    if (!images.has(name)) images.set(name, new Blob([Uint8Array.from(data)], { type }))
    return images.get(name)!
  }
  return { doc, image }
}

const attr = (el: Element, key: string) => (el as SVGElement).style?.getPropertyValue(key) || el.getAttribute(key) || ''
const value = (el: Element, key: string, fallback = 0) => {
  const text = attr(el, key)
  return text ? Number(text.replace(/px$/, '')) : fallback
}
function paint(raw: string) {
  if (/^#[\da-f]{6}$/i.test(raw)) return raw.toLowerCase()
  if (/^#[\da-f]{3}$/i.test(raw)) return raw.toLowerCase().replace(/[\da-f]/gi, digit => digit + digit)
  const ctx = document.createElement('canvas').getContext('2d')
  if (ctx && CSS.supports('color', raw)) {
    ctx.fillStyle = raw
    if (/^#[\da-f]{6}$/i.test(ctx.fillStyle)) return ctx.fillStyle
  }
  throw new Error('画板暂不支持这种填充。')
}

function transform(layer: DesignLayer, element: Element) {
  for (let node: Element | null = element; node && node.localName !== 'svg'; node = node.parentElement) {
    layer.hidden ||= attr(node, 'display') === 'none' || attr(node, 'visibility') === 'hidden'
    layer.opacity *= value(node, 'opacity', 1)
    if (!node.hasAttribute('transform')) continue
    const m = (node as SVGGraphicsElement).transform.baseVal.consolidate()?.matrix
    if (!m || Math.abs(m.a * m.c + m.b * m.d) > 1e-6) throw new Error('暂不支持斜切变换。')
    const x = layer.x + layer.width / 2, y = layer.y + layer.height / 2
    const sx = Math.hypot(m.a, m.b), sy = Math.hypot(m.c, m.d)
    layer.width *= sx
    layer.height *= sy
    layer.x = m.a * x + m.c * y + m.e - layer.width / 2
    layer.y = m.b * x + m.d * y + m.f - layer.height / 2
    layer.rotation = (layer.rotation + Math.atan2(m.b, m.a) * 180 / Math.PI) % 360
    if (m.a * m.d - m.b * m.c < 0) layer.flipY = !layer.flipY
    if (layer.type === 'text') layer.fontSize *= sy
  }
}

export function readDesignSvg(bytes: Uint8Array) {
  const { doc, image } = drawing(bytes), root = doc.documentElement
  const view = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const width = view[2] || value(root, 'width'), height = view[3] || value(root, 'height')
  const layers: DesignLayer[] = [], issues: string[] = []
  let background = '#ffffff', transparent = true
  let textContext: CanvasRenderingContext2D | null = null
  const refs = (el: Element, key: string) => {
    const id = /^url\(\s*["']?#([^)'"]+)["']?\s*\)$/.exec(attr(el, key))?.[1]
    return id ? doc.getElementById(id) : null
  }
  const readLayer = (el: Element) => {
    const kind = el.localName
    const type = kind === 'rect' ? 'rectangle' : kind === 'circle' ? 'ellipse' : kind
    if (type !== 'text' && type !== 'image' && type !== 'rectangle' && type !== 'ellipse') throw new Error('暂不支持此图元。')
    const layer = newLayer(type, { id: el.id || crypto.randomUUID(), x: value(el, 'x'), y: value(el, 'y'),
      width: value(el, 'width'), height: value(el, 'height'), text: '' })
    layer.name = el.getAttribute('aria-label') || el.id || layer.name
    const parent = el.parentElement
    if (parent?.localName === 'g' && parent.id) layer.group = parent.id
    else if (el.getAttribute('class')) layer.group = el.getAttribute('class')!
    const blend = attr(el, 'mix-blend-mode')
    if (blend && Object.hasOwn(blendNames, blend)) layer.blend = blend as DesignLayer['blend']
    const clip = refs(el, 'clip-path')?.querySelector('rect')
    if (type === 'ellipse') {
      layer.width = 2 * value(el, 'rx', value(el, 'r'))
      layer.height = 2 * value(el, 'ry', value(el, 'r'))
      layer.x = value(el, 'cx') - layer.width / 2
      layer.y = value(el, 'cy') - layer.height / 2
    } else layer.radius = value(clip ?? el, 'rx')
    if (type === 'text') {
      const lines = [...el.children].filter(node => node.localName === 'tspan')
      layer.text = lines.length ? lines.map(t => t.textContent).join('\n') : el.textContent ?? ''
      layer.fontSize = value(el, 'font-size', 16)
      const weight = attr(el, 'font-weight'), anchor = attr(el, 'text-anchor')
      layer.bold = weight === 'bold' || Number(weight) >= 600
      layer.align = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left'
      layer.width = clip ? value(clip, 'width') : Math.max(layer.fontSize, ...layer.text.split('\n').map(s => s.length * layer.fontSize))
      layer.height = clip ? value(clip, 'height') : layer.fontSize * (1.35 + Math.max(0, lines.length - 1) * 1.25)
      layer.x -= layer.align === 'left' ? 0 : layer.width / (layer.align === 'center' ? 2 : 1)
      textContext ??= document.createElement('canvas').getContext('2d')
      if (!textContext) throw new Error('当前无法测量画板文字。')
      const middle = ['middle', 'central'].includes(attr(el, 'dominant-baseline'))
      layer.y += value(el, 'dy') - (middle ? layer.fontSize * .65 : textBaseline(textContext, layer))
    }
    if (type === 'image') {
      layer.image = image(el)
      const fit = attr(el, 'preserveAspectRatio')
      layer.fit = fit === 'none' ? 'fill' : fit.includes('slice') ? 'cover' : 'contain'
    } else {
      const gradient = refs(el, 'fill')
      if (gradient?.localName === 'linearGradient' && gradient.children.length === 2) {
        layer.color = paint(attr(gradient.children[0], 'stop-color'))
        layer.gradient = paint(attr(gradient.children[1], 'stop-color'))
        layer.gradientAngle = Math.atan2(value(gradient, 'y2') - value(gradient, 'y1'), value(gradient, 'x2') - value(gradient, 'x1')) * 180 / Math.PI
      } else layer.color = paint(attr(el, 'fill') || '#000000')
    }
    const border = doc.getElementById('border-' + el.id)
    const stroke = border ?? el
    if (attr(stroke, 'stroke') && attr(stroke, 'stroke') !== 'none') {
      layer.border = paint(attr(stroke, 'stroke'))
      layer.borderWidth = value(stroke, 'stroke-width', 1) / (border ? 2 : 1)
    }
    transform(layer, el)
    layer.x -= view[0] || 0
    layer.y -= view[1] || 0
    return layer
  }
  const children = (node: Element) => {
    for (const item of node.children) {
      if (['defs', 'title', 'desc', 'metadata'].includes(item.localName)) continue
      if (item.localName === 'g') { children(item); continue }
      if (item.id.startsWith('border-') && doc.getElementById(item.id.slice(7))) continue
      if (item.id === 'background' && item.localName === 'rect' && value(item, 'width') === width && value(item, 'height') === height) {
        background = paint(attr(item, 'fill')); transparent = false; continue
      }
      try { layers.push(readLayer(item)) }
      catch (reason) { issues.push((item.id || item.localName) + '：' + (reason as Error).message) }
    }
  }
  children(root)
  if (!layers.length) throw new Error(issues[0] || '没有可编辑的 SVG 图层。')
  const board = boardSchema.parse({ id: root.id || crypto.randomUUID(), name: root.querySelector('title')?.textContent || 'SVG 画板',
    width, height, background, transparent, layers })
  return { board, issues }
}

async function same(a: unknown, b: unknown) {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6
  if (!(a instanceof Blob) || !(b instanceof Blob) || a.size !== b.size || a.type !== b.type) return false
  const x = new Uint8Array(await a.arrayBuffer()), y = new Uint8Array(await b.arrayBuffer())
  return x.every((v, i) => v === y[i])
}

// The returned editor owns only actual changes to identifiable SVG objects.
// Keep source attribution, locks, group membership and GLX-only properties.
export async function mergeDesignSvg(current: DesignBoard, base: Uint8Array, incoming: Uint8Array, linked?: (id: string) => boolean) {
  const { board: sent } = readDesignSvg(base), { board: returned, issues } = readDesignSvg(incoming)
  if (sent.id !== layerId(current.id) || sent.id !== returned.id) throw new Error('无法确认回件对应此画板，已保留工程稿。')
  const before = new Map(sent.layers.map(l => [l.id, l])), next = new Map(returned.layers.map(l => [l.id, l]))
  if (returned.width !== sent.width || returned.height !== sent.height || returned.background !== sent.background ||
    returned.transparent !== sent.transparent || returned.layers.length !== sent.layers.length ||
    returned.layers.some((l, i) => sent.layers[i]?.id !== l.id))
    issues.push('保留工程中的画布、增删和图层顺序。')
  const layers: DesignLayer[] = [], changes: string[] = []
  for (const layer of current.layers) {
    const id = layerId(layer.id), a = before.get(id), b = next.get(id)
    if (!a) { layers.push(layer); continue }
    if (!b || a.type !== layer.type || a.type !== b.type) {
      issues.push(layer.name + ' 无法对应，已保留。')
      layers.push(layer); continue
    }
    const patch: Partial<DesignLayer> = {}
    for (const key of ['name', 'text', 'x', 'y', 'width', 'height', 'rotation', 'opacity', 'hidden', 'flipY', 'color', 'radius',
      'blend', 'gradient', 'gradientAngle', 'border', 'borderWidth', 'fontSize', 'bold', 'align', 'fit', 'image'] as const) {
      if (await same(a[key], b[key]) || await same(layer[key], b[key])) continue
      if (layer.locked || key === 'text' && linked?.(layer.id) || !await same(layer[key], a[key])) {
        issues.push(layer.name + ' 有手改、锁定或数据关联，已保留对应属性。')
        continue
      }
      Object.assign(patch, { [key]: b[key] })
      if (key === 'image') patch.source = undefined
    }
    if (Object.keys(patch).length) changes.push(layer.name)
    layers.push({ ...layer, ...patch })
  }
  return { layers, changes, issues: [...new Set(issues)] }
}
