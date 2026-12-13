import path from 'node:path'
import type { TextRunStyle } from '../../../shared/contracts/native-v1'
import { children, descendants, NS, type OfficePackage } from './officePackage'

const val = (node: Element | undefined, key = 'val') => node?.hasAttributeNS(NS.word, key) ? node.getAttributeNS(NS.word, key)! : undefined
const first = (node: Element | undefined, name: string) => node && children(node, NS.word, name)[0]
const enabled = (value: string | undefined) => !['0', 'false', 'off', 'none'].includes(value ?? '')
const highlightColors: Record<string, string> = {
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  lightGray: '#c0c0c0', darkGray: '#808080', darkYellow: '#808000', darkGreen: '#008000', darkCyan: '#008080',
  darkMagenta: '#800080', darkBlue: '#000080', darkRed: '#800000', black: '#000000', white: '#ffffff',
}
function runStyle(properties: Element | undefined): TextRunStyle {
  if (!properties) return {}
  const style: TextRunStyle = {}
  for (const [tag, key] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['strike', 'strike'], ['dstrike', 'strike'], ['em', 'emphasis']] as const) {
    const entry = first(properties, tag)
    if (entry) style[key] = enabled(val(entry))
  }
  const size = Number(val(first(properties, 'sz'))) * 2 / 3
  if (size > 0) style.fontSize = Math.max(8, Math.min(400, size))
  const fonts = first(properties, 'rFonts'), family = val(fonts, 'eastAsia') || val(fonts, 'ascii') || val(fonts, 'hAnsi')
  if (family?.trim()) style.fontFamily = family.trim().slice(0, 300)
  const color = val(first(properties, 'color'))
  if (color && /^[a-f0-9]{6}$/i.test(color)) style.color = '#' + color
  const highlight = val(first(properties, 'highlight')), fill = val(first(properties, 'shd'), 'fill')
  if (highlight && Object.hasOwn(highlightColors, highlight)) style.highlightColor = highlightColors[highlight]
  else if (fill && /^[a-f0-9]{6}$/i.test(fill)) style.highlightColor = '#' + fill
  else if (highlight === 'none') style.highlightColor = null
  const vertical = val(first(properties, 'vertAlign'))
  if (vertical) style.baseline = vertical === 'superscript' ? 0.35 : vertical === 'subscript' ? -0.25 : 0
  return style
}

type Numbering = { numId: string; ordered: boolean; level: string; start: number; format?: string; restartAfter?: number }
const index = (doc: Document | undefined, item: string, key: string) =>
  new Map(doc ? descendants(doc, NS.word, item).map(node => [val(node, key)!, node]) : [])

/** Both the editable Word view and Flow import resolve the same concrete list and level overrides. */
export function docxNumbering(numbering: Document | undefined, issues?: string[]) {
  const nums = index(numbering, 'num', 'numId'), abstractNums = index(numbering, 'abstractNum', 'abstractNumId')
  const listCache = new Map<string, Numbering>()
  return (numId: string, level: string): Numbering => {
    const key = numId + ':' + level
    if (listCache.has(key)) return listCache.get(key)!
    const num = nums.get(numId), abstract = abstractNums.get(val(first(num, 'abstractNumId')) ?? '')
    const matches = (node: Element) => (val(node, 'ilvl') ?? '0') === level
    const override = num && children(num, NS.word, 'lvlOverride').find(matches)
    const overridden = first(override, 'lvl'), defined = abstract && children(abstract, NS.word, 'lvl').find(matches)
    const format = val(first(overridden, 'numFmt')) ?? val(first(defined, 'numFmt'))
    const start = Number(val(first(override, 'startOverride')) ?? val(first(overridden, 'start')) ?? val(first(defined, 'start')) ?? 1)
    const restart = val(first(overridden, 'lvlRestart')) ?? val(first(defined, 'lvlRestart'))
    const restartAfter = Number(restart?.trim() || undefined)
    if (format && !['bullet', 'decimal'].includes(format)) issues?.push('特殊编号已简化为数字列表，原编号样式保留在 Word 中。')
    const value: Numbering = { numId, level, format, ordered: format !== 'bullet', start: Number.isSafeInteger(start) && start >= 0 ? start : 1 }
    if (Number.isInteger(restartAfter) && restartAfter >= 0 && restartAfter <= Number(level)) value.restartAfter = restartAfter
    listCache.set(key, value)
    return value
  }
}

/** Index once per package. Styles and list definitions may be stored under arbitrary relationship targets. */
export function docxFlowStyles(pkg: OfficePackage, main: string, relationships: Map<string, string>, issues: string[]) {
  const folder = path.posix.dirname(main)
  const relPart = path.posix.join(folder, '_rels', path.posix.basename(main) + '.rels')
  const rels = pkg.parts[relPart] ? descendants(pkg.xml(relPart), NS.relationship, 'Relationship') : []
  function readPart(type: string) {
    const id = rels.find(rel => rel.getAttribute('Type')?.endsWith('/' + type))?.getAttribute('Id')
    const part = id && relationships.get(id) || path.posix.join(folder, type + '.xml')
    return pkg.parts[part] ? pkg.xml(part) : undefined
  }
  const styles = readPart('styles'), numbering = readPart('numbering')
  const links = new Map(rels.filter(rel => rel.getAttribute('TargetMode') === 'External' && rel.getAttribute('Type')?.endsWith('/hyperlink'))
    .map(rel => [rel.getAttribute('Id')!, rel.getAttribute('Target')!]))
  const definitions = index(styles, 'style', 'styleId')
  const list = docxNumbering(numbering, issues)
  const defaultStyle = [...definitions].find(([, node]) => val(node, 'type') === 'paragraph' && enabled(val(node, 'default') ?? '0'))?.[0]
  const defaultRun = styles && first(descendants(styles, NS.word, 'rPrDefault')[0], 'rPr')
  const defaultPara = styles && first(descendants(styles, NS.word, 'pPrDefault')[0], 'pPr')
  const defaults = { fontSize: 16, ...runStyle(defaultRun) }
  type Resolved = { runs: TextRunStyle; properties: Element[]; names: string[] }
  const cache = new Map<string, Resolved>()
  function resolve(styleId: string | undefined): Resolved {
    const key = styleId ?? ''
    if (cache.has(key)) return cache.get(key)!
    const seen = new Set<string>(), chain: Element[] = []
    let cursor = styleId
    while (cursor && definitions.has(cursor)) {
      if (seen.has(cursor)) { issues.push('Word 样式存在循环继承，已保留可解析的格式。'); break }
      seen.add(cursor)
      const style = definitions.get(cursor)!
      chain.push(style)
      cursor = val(first(style, 'basedOn'))
    }
    const result = {
      runs: chain.slice().reverse().reduce((style, node) => ({ ...style, ...runStyle(first(node, 'rPr')) }), {} as TextRunStyle),
      properties: chain.flatMap(node => first(node, 'pPr') ?? []),
      names: [key, ...chain.flatMap(node => [val(node, 'styleId') ?? '', val(first(node, 'name')) ?? ''])],
    }
    cache.set(key, result)
    return result
  }
  function paragraph(p: Element) {
    const direct = first(p, 'pPr'), style = resolve(val(first(direct, 'pStyle')) ?? defaultStyle)
    const inherited = { ...defaults, ...style.runs, ...runStyle(first(direct, 'rPr')) }
    const layers = [direct, ...style.properties, defaultPara]
    const property = (name: string, attr = 'val', sub?: string) => {
      for (const layer of layers) {
        const value = val(first(sub ? first(layer, sub) : layer, name), attr)
        if (value !== undefined) return value
      }
    }
    const outline = property('outlineLvl')
    const heading = /(?:^|\|)(?:heading|标题)\s*([1-6])(?=\||$)/i.exec(style.names.join('|'))
    const level = outline !== undefined ? /^[0-5]$/.test(outline) ? Number(outline) + 1 : undefined : heading ? Number(heading[1]) : undefined
    const quote = style.names.some(name => /^(?:intense\s*)?(?:quote|引用|明显引用)$/i.test(name))
    const alignment = property('jc')
    const textAlign = alignment === 'center' ? 'center' : alignment === 'right' || alignment === 'end' ? 'right' : alignment === 'left' || alignment === 'start' ? 'left' : undefined
    const numId = property('numId', 'val', 'numPr'), listLevel = property('ilvl', 'val', 'numPr') ?? '0'
    const line = Number(property('spacing', 'line')), lineRule = property('spacing', 'lineRule') ?? 'auto'
    // Flow text uses an em base and pixel gap. Heading and quote blocks use a 16px reference.
    const lineSpacing = lineRule === 'auto' && line > 0
      ? Math.max(0, Math.min(200, level || quote ? (line - 384) / 15 : (line / 240 - 1.22) * inherited.fontSize))
      : undefined
    return { inherited, level, quote, textAlign, lineSpacing, list: numId && numId !== '0' ? list(numId, listLevel) : undefined } as const
  }
  function run(node: Element, inherited: TextRunStyle) {
    const props = first(node, 'rPr')
    const style = { ...inherited, ...resolve(val(first(props, 'rStyle'))).runs, ...runStyle(props) }
    const position = Number(val(first(props, 'position')))
    if (Number.isFinite(position) && !first(props, 'vertAlign')) style.baseline = Math.max(-1, Math.min(1, position / (1.5 * (style.fontSize ?? 16))))
    return style
  }
  return { paragraph, run, links }
}
