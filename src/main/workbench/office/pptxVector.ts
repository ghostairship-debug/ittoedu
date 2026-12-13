import { DOMParser } from '@xmldom/xmldom'
import { svgPathToOperators } from 'pdf-lib/cjs/api/svgPath'
import type PptxGenJS from 'pptxgenjs'
import { parseDocumentColor } from '../../../shared/document/color'
import type { OfficeDiagnostic, OfficeRequest } from '../../../shared/workbench/officeFiles'

type Stroke = NonNullable<OfficeRequest<'pptx', 'create'>['slides'][number]['sketch']>[number]
type Colors = { ink: string; accent: string; background: string }
type Matrix = [number, number, number, number, number, number]
type Command = { key: 'M' | 'L' | 'C' | 'Q' | 'Z'; data: number[] }
export type VectorLine = { cap: 'flat' | 'rnd' | 'sq'; dash?: number[] }
type Vector = {
  name?: string
  line?: VectorLine
  commands: Command[]
  viewBox?: { left: number; top: number; w: number; h: number }
  fillOpacity: number
  strokeOpacity: number
}

// The public sketch format remains a list of strokes. Only the in-memory
// composition pass needs the exact path, separate alpha channels and viewport.
export type VectorStroke = Stroke & { vector?: Vector }

export function nativeVectorPoints(vector: Vector, left: number, top: number, scale: number): NonNullable<PptxGenJS.ShapeProps['points']> {
  return vector.commands.map(({ key, data }) => {
    if (key === 'Z') return { close: true }
    const [x1, y1, x2, y2, x3, y3] = data.map((value, i) => (value - (i % 2 ? top : left)) * scale / 72)
    if (key === 'C') return { x: x3, y: y3, curve: { type: 'cubic', x1, y1, x2, y2 } }
    if (key === 'Q') return { x: x2, y: y2, curve: { type: 'quadratic', x1, y1 } }
    return { x: x1, y: y1, moveTo: key === 'M' }
  })
}

function tokens(text: string) {
  return text.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[^\s,]/gi) ?? []
}

function numbers(text: string) {
  const values = tokens(text).map(Number)
  if (!values.every(Number.isFinite)) throw new Error('坐标应为数字')
  return values
}

function multiply([a, b, c, d, e, f]: Matrix, [u, v, w, x, y, z]: Matrix): Matrix {
  return [a*u + c*v, b*u + d*v, a*w + c*x, b*w + d*x, a*y + c*z + e, b*y + d*z + f]
}

function transformed(parent: Matrix, source: string) {
  let result = parent
  const rest = source.replace(/([a-z]+)\s*\(([^()]*)\)/gi, (_, name: string, raw: string) => {
    const args = numbers(raw), [x, y, z] = args
    const rad = x * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad)
    let m: Matrix
    if (name === 'matrix' && args.length === 6) m = args as Matrix
    else if (name === 'translate' && [1, 2].includes(args.length)) m = [1, 0, 0, 1, x, y ?? 0]
    else if (name === 'scale' && [1, 2].includes(args.length)) m = [x, 0, 0, y ?? x, 0, 0]
    else if (name === 'rotate' && [1, 3].includes(args.length)) {
      const cx = y ?? 0, cy = z ?? 0
      m = [cos, sin, -sin, cos, cx*(1-cos) + cy*sin, cy*(1-cos) - cx*sin]
    } else if (name === 'skewX' && args.length === 1) m = [1, 0, Math.tan(rad), 1, 0, 0]
    else if (name === 'skewY' && args.length === 1) m = [1, Math.tan(rad), 0, 1, 0, 0]
    else throw new Error('无法解析 transform 中的 ' + name)
    result = multiply(result, m)
    return ''
  })
  if (/[^\s,]/.test(rest)) throw new Error('无法解析 transform')
  return result
}

// Convert only the elliptic arcs via pdf-lib's SVG geometry parser. The other
// SVG commands have direct DrawingML counterparts, including quadratic curves.
function arc(x: number, y: number, args: number[], commands: Command[]) {
  const [rx, ry, , , , endX, endY] = args
  if (x === endX && y === endY) return
  if (!rx || !ry) { commands.push({ key: 'L', data: [endX, endY] }); return }
  const segments = svgPathToOperators(`M ${x} ${y} A ${args.join(' ')}`).slice(1)
  for (const segment of segments) {
    const data = segment.toString().split(' ').slice(0, -1).map(Number)
    if (data.length !== 6) throw new Error('无法转换椭圆弧')
    commands.push({ key: 'C', data })
  }
}

function pathCommands(d: string): Command[] {
  const input = tokens(d), commands: Command[] = []
  let cursor = 0, letter = '', previousKey = '', x = 0, y = 0, startX = 0, startY = 0
  const read = (flag = false) => {
    const token = input[cursor]
    if (flag && token && /^[01]/.test(token)) {
      // SVG permits adjoining flags and a following coordinate, e.g. 0110.
      if (token.length > 1) input[cursor] = token.slice(1)
      else cursor++
      return Number(token[0])
    }
    if (flag || !Number.isFinite(Number(token))) throw new Error('路径 ' + letter + ' 参数不完整或无效')
    cursor++
    return Number(token)
  }
  while (cursor < input.length) {
    if (/^[a-z]$/i.test(input[cursor])) letter = input[cursor++]
    const key = letter.toUpperCase(), relative = letter !== key
    if (!commands.length && key !== 'M') throw new Error('路径须从 M 或 m 开始')
    const X = () => read() + (relative ? x : 0), Y = () => read() + (relative ? y : 0)
    const previous = commands.at(-1)
    const reflect = (type: 'Q' | 'C') => previousKey !== 'A' && previous?.key === type
      ? [2*x - previous.data.at(-4)!, 2*y - previous.data.at(-3)!] : [x, y]
    let data: number[]
    switch (key) {
      case 'M':
        data = [X(), Y()]
        startX = data[0]; startY = data[1]
        letter = relative ? 'l' : 'L'
        break
      case 'L': data = [X(), Y()]; break
      case 'H': data = [X(), y]; break
      case 'V': data = [x, Y()]; break
      case 'C': data = [X(), Y(), X(), Y(), X(), Y()]; break
      case 'S': data = [...reflect('C'), X(), Y(), X(), Y()]; break
      case 'Q': data = [X(), Y(), X(), Y()]; break
      case 'T': data = [...reflect('Q'), X(), Y()]; break
      case 'A':
        data = [read(), read(), read(), read(true), read(true), X(), Y()]
        arc(x, y, data, commands)
        break
      case 'Z':
        commands.push({ key: 'Z', data: [] })
        x = startX; y = startY; letter = ''
        continue
      default: throw new Error('不支持的路径命令 ' + (letter || input[cursor]))
    }
    if (key !== 'A') commands.push({ key: key === 'M' ? 'M' : data.length === 6 ? 'C' : data.length === 4 ? 'Q' : 'L', data })
    x = data.at(-2)!; y = data.at(-1)!; previousKey = key
  }
  return commands
}

function lengthOf(value: string, name: string) {
  const length = Number(value.trim().replace(/px$/i, ''))
  if (!Number.isFinite(length)) throw new Error(name + ' 需要数值或 px')
  return length
}

function geometry(node: Element) {
  const attr = (name: string) => node.getAttribute(name) ?? ''
  const n = (name: string) => lengthOf(attr(name), name)
  switch (node.localName) {
    case 'path': return attr('d')
    case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`
    case 'polygon': case 'polyline': {
      const values = numbers(attr('points'))
      if (values.length < 4 || values.length % 2) throw new Error('points 应为成对的坐标')
      return 'M' + values.join(' ') + (node.localName === 'polygon' ? 'Z' : '')
    }
    case 'ellipse': case 'circle': {
      const x = n('cx'), y = n('cy')
      const rx = n(node.localName === 'circle' ? 'r' : 'rx'), ry = node.localName === 'circle' ? rx : n('ry')
      if (rx <= 0 || ry <= 0) throw new Error('半径须为正数')
      return `M${x-rx} ${y}A${rx} ${ry} 0 0 1 ${x+rx} ${y}A${rx} ${ry} 0 0 1 ${x-rx} ${y}Z`
    }
    case 'rect': {
      const x = n('x'), y = n('y'), w = n('width'), h = n('height')
      if (w <= 0 || h <= 0) throw new Error('矩形宽高须为正数')
      const rx = Math.min(w/2, n(attr('rx') ? 'rx' : 'ry')), ry = Math.min(h/2, n(attr('ry') ? 'ry' : 'rx'))
      if (rx <= 0 || ry <= 0) return `M${x} ${y}H${x+w}V${y+h}H${x}Z`
      const turn = `A${rx} ${ry} 0 0 1 `
      return `M${x+rx} ${y}H${x+w-rx}${turn}${x+w} ${y+ry}V${y+h-ry}${turn}${x+w-rx} ${y+h}H${x+rx}${turn}${x} ${y+h-ry}V${y+ry}${turn}${x+rx} ${y}Z`
    }
    default: throw new Error(`暂不支持 <${node.localName}>，已跳过`)
  }
}

function viewport(root: Element) {
  const box = root.getAttribute('viewBox') || root.getAttribute('viewbox')
  const width = root.getAttribute('width'), height = root.getAttribute('height')
  if (!box && (!width || !height)) return
  const values = box ? numbers(box) : [0, 0, lengthOf(width!, 'width'), lengthOf(height!, 'height')]
  const [left, top, w, h] = values
  if (values.length !== 4 || w <= 0 || h <= 0) throw new Error('viewBox 应为左上角坐标和正数宽高')
  return { left, top, w, h }
}

function opacity(value: string) {
  const alpha = value.endsWith('%') ? Number(value.slice(0, -1)) / 100 : Number(value)
  if (!Number.isFinite(alpha)) throw new Error('透明度应为数值或百分比')
  return Math.max(0, Math.min(1, alpha))
}

const defaults = {
  color: 'var(--ink)', fill: 'black', stroke: 'none', 'stroke-width': '1',
  'stroke-linecap': '', 'stroke-dasharray': 'none',
  'fill-opacity': '1', 'stroke-opacity': '1', visibility: 'visible',
}

function vectorLine(style: typeof defaults, width: number, issue: (message: string) => void): VectorLine | undefined {
  const cap = style['stroke-linecap'].toLowerCase()
  const end = cap === 'round' ? 'rnd' : cap === 'square' ? 'sq' : cap === 'butt' ? 'flat' : undefined
  if (cap && !end) issue('未应用 stroke-linecap，请用 butt、round 或 square')
  const pattern = style['stroke-dasharray']
  if (pattern.toLowerCase() !== 'none') {
    // DrawingML dash and gap lengths are measured in 1/1000 percent of
    // the stroke width. The common transform and slide scale cancel out.
    const lengths = pattern.split(/[\s,]+/).map(value => Math.round(Number(value.replace(/px$/i, '')) / width * 100000))
    if (lengths.every(value => value > 0 && value <= 2147483647)) {
      return { cap: end ?? 'flat', dash: lengths.length % 2 ? lengths.concat(lengths) : lengths }
    }
    issue('未应用 stroke-dasharray，请用正数或 px 指定虚线与间隔，已保留实线')
  }
  return end ? { cap: end } : undefined
}

function parseSvg(svg: string, warn: (message: string) => void) {
  const source = svg.replace(/^\s*<\?xml[^>]*\?>/i, '').trim()
  const xml = /^(?:<!--[\s\S]*?-->\s*)*<svg[\s/>]/i.test(source) ? source : '<svg>' + source + '</svg>'
  return new DOMParser({ errorHandler: { warning: warn, error: warn, fatalError: warn } })
    .parseFromString(xml, 'application/xml').documentElement
}

/** Read only geometry and presentation values. The caller supplies both texts.
 * No SVG node, URL or script is handed to a browser, rasterizer or Office relationship. */
export function vectorStrokes(svg: string, colors: Colors, diagnostics: OfficeDiagnostic[], library?: string): VectorStroke[] {
  const strokes: VectorStroke[] = []
  const report = (location: string, message: string) => diagnostics.push({ code: 'pptx-vector', location, message })
  const warn = (message: string) => report('svg', message)
  const root = parseSvg(svg, warn)
  if (!root) return strokes
  let viewBox: Vector['viewBox']
  try { viewBox = viewport(root) }
  catch (error) { warn(String(error) + '，已按图形边界布局') }

  // Index both documents before painting so forward references and nested
  // library uses resolve against the author's IDs first. Never paint the library.
  const definitions = new Map<string, Element>()
  function index(source: Element) {
    for (const element of Array.from(source.getElementsByTagName('*'))) {
      const id = element.getAttribute('id')
      if (id && !definitions.has(id)) definitions.set(id, element)
    }
  }
  index(root)
  if (library) {
    const symbols = parseSvg(library, message => report('library', message))
    if (symbols) index(symbols)
  }
  const active = new Set<Element>()
  // Bound only work duplicated by <use>, accounting for both element fan-out
  // and long paths. Directly authored siblings still render after exhaustion.
  let remaining = 1024 * 1024
  function visit(node: Element, location: string, parent: typeof defaults, matrix: Matrix, alpha: number, reused = false) {
    const tag = node.localName
    if (['title', 'desc', 'metadata', 'defs'].includes(tag)) return
    const issue = (message: string) => report(location, message)
    if (remaining < 0 && (reused || tag === 'use')) return
    active.add(node)
    try {
      const attributes = Array.from(node.attributes)
      if (reused) {
        remaining -= attributes.reduce((cost, attr) => cost + attr.value.length, 128)
        if (remaining < 0) { issue('SVG 引用展开过大，已停止展开其余引用'); return }
      }
      const attrs: Record<string, string> = Object.fromEntries(attributes.map(a => [a.name, a.value.trim()]))
      for (const rule of (attrs.style ?? '').split(';')) {
        const colon = rule.indexOf(':')
        if (colon > 0) attrs[rule.slice(0, colon).trim().toLowerCase()] = rule.slice(colon + 1).trim()
      }
      if (attrs.display === 'none') return
      const style = { ...parent }
      for (const name of Object.keys(style) as Array<keyof typeof defaults>) {
        if (attrs[name] && attrs[name] !== 'inherit') style[name] = attrs[name]
      }
      if (style.color.toLowerCase() === 'currentcolor') style.color = parent.color
      if (attrs.opacity) alpha *= opacity(attrs.opacity)
      if (!alpha) return
      const ignored = Object.keys(attrs).filter(key =>
        /^(?:on\w+|class|filter|mask|clip-path|stroke-linejoin|marker-\w+|vector-effect)$/i.test(key)
        || (tag !== 'use' && /^(?:xlink:)?href$/i.test(key))
        || (key === 'stroke-dashoffset' && Number(attrs[key]) !== 0)
        || (key === 'fill-rule' && attrs[key] !== 'nonzero'))
      if (ignored.length) issue('未应用属性 ' + ignored.join('、'))
      const m = transformed(matrix, attrs.transform ?? '')
      if (tag === 'use') {
        const href = (node.getAttribute('href') || node.getAttribute('xlink:href') || '').trim()
        if (!/^#[^\s#]+$/.test(href)) throw new Error('use 仅支持本地 #id 引用')
        const target = definitions.get(href.slice(1))
        if (!target) throw new Error('未找到 SVG 图元 ' + href)
        if (active.has(target)) throw new Error('已跳过循环引用 ' + href)
        if (active.size >= 128) throw new Error('SVG 引用嵌套过深，已跳过 ' + href)
        const x = lengthOf(attrs.x ?? '0', 'x'), y = lengthOf(attrs.y ?? '0', 'y')
        visit(target, `${location}/${target.localName}${href}`, style, multiply(m, [1, 0, 0, 1, x, y]), alpha, true)
        return
      }
      if (tag === 'g' || node === root) {
        const counts = new Map<string, number>()
        for (const child of Array.from(node.childNodes)) {
          if (child.nodeType !== 1) continue
          const element = child as Element, name = element.localName, id = element.getAttribute('id')
          const index = (counts.get(name) ?? 0) + 1
          counts.set(name, index)
          visit(element, `${location}/${name}[${index}]${id ? '#' + id : ''}`, style, m, alpha, reused)
          if (reused && remaining < 0) break
        }
        return
      }
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return
      const commands = pathCommands(geometry(node))
      if (!commands.some(command => !['M', 'Z'].includes(command.key))) throw new Error('未找到可绘制的路径')
      function paint(channel: 'fill' | 'stroke') {
        const raw = style[channel].toLowerCase() === 'currentcolor' ? style.color : style[channel]
        if (raw.toLowerCase() === 'none') return
        const value = raw.replace(/^var\(\s*--(ink|accent|background)\s*\)$/, (_, key: keyof Colors) => colors[key])
        const color = parseDocumentColor(/^[\da-f]{6}$/i.test(value) ? '#' + value : value)
        if (!color) { issue('未应用 ' + channel + '，请使用纯色或主题色'); return }
        const amount = alpha * color.alpha * opacity(style[`${channel}-opacity`])
        if (amount > 0) return { rgb: color.rgb, opacity: amount }
      }
      const [a, b, c, d, e, f] = m
      const scale = Math.sqrt(Math.abs(a*d - b*c))
      if (!Number.isFinite(scale)) throw new Error('变换超出数值范围')
      if (!scale) return
      const fill = tag === 'line' ? undefined : paint('fill')
      const localWidth = lengthOf(style['stroke-width'], 'stroke-width')
      const width = localWidth * scale
      const stroke = width > 0 ? paint('stroke') : undefined
      if (!fill && !stroke) return
      if (stroke && !Number.isFinite(width)) throw new Error('线宽超出数值范围')
      if (stroke && (Math.abs(a*c + b*d) > 1e-8 || Math.abs(a*a + b*b - c*c - d*d) > 1e-8))
        issue('非等比变换的描边已按几何平均比例换算为统一线宽')
      const points: number[][] = []
      for (const { data } of commands) {
        for (let i = 0; i < data.length; i += 2) {
          const x = data[i], y = data[i+1]
          data[i] = a*x + c*y + e
          data[i+1] = b*x + d*y + f
          if (!Number.isFinite(data[i]) || !Number.isFinite(data[i+1])) throw new Error('路径坐标超出数值范围')
          points.push([data[i], data[i+1]])
        }
      }
      if (!stroke && (points.length < 3 || points.every(p => p[0] === points[0][0]) || points.every(p => p[1] === points[0][1]))) return
      const name = node.getAttribute('id') || undefined
      const line = stroke ? vectorLine(style, localWidth, issue) : undefined
      strokes.push({ points, fill: fill?.rgb, stroke: stroke?.rgb, width: stroke ? width : undefined,
        vector: { name, line, commands, viewBox, fillOpacity: fill?.opacity ?? 0, strokeOpacity: stroke?.opacity ?? 0 } })
    } catch (error) { issue(error instanceof Error ? error.message : String(error)) }
    finally { active.delete(node) }
  }
  visit(root, 'svg', defaults, [1, 0, 0, 1, 0, 0], 1)
  return strokes
}
