import type { DocxParagraphStyle } from '../../../shared/workbench/docxFormatting'
import { firstCssFontFamily } from '../../../shared/fonts/firstCssFontFamily'

export const wordHighlightColors: Record<string, string> = { yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000', darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000', darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff' }
const namedColors: Record<string, string> = { black: '000000', silver: 'C0C0C0', gray: '808080', grey: '808080', white: 'FFFFFF', maroon: '800000', red: 'FF0000', purple: '800080', fuchsia: 'FF00FF', magenta: 'FF00FF', green: '008000', lime: '00FF00', olive: '808000', yellow: 'FFFF00', navy: '000080', blue: '0000FF', teal: '008080', aqua: '00FFFF', cyan: '00FFFF', orange: 'FFA500', rebeccapurple: '663399' }

/** Only concrete, opaque RGB values enter the native direct-formatting model. */
export function readWordHtmlColor(value: string): string | undefined {
  const source = value.trim().toLowerCase()
  if (namedColors[source]) return namedColors[source]
  if (/^#[0-9a-f]{6}$/.test(source)) return source.slice(1).toUpperCase()
  if (/^#[0-9a-f]{3}$/.test(source)) return source.slice(1).split('').map(char => char + char).join('').toUpperCase()
  const match = source.match(/^rgba?\(([^)]+)\)$/)
  if (!match) return undefined
  const parts = match[1].split(/\s*,\s*/)
  if (parts.length !== 3 && parts.length !== 4 || parts.length === 4 && Number(parts[3]) !== 1) return undefined
  const values = parts.slice(0, 3).map(part => {
    if (!/^\s*(?:\d+(?:\.\d+)?|\.\d+)%?\s*$/.test(part)) return NaN
    const number = Number.parseFloat(part), percent = part.trim().endsWith('%')
    return number >= 0 && number <= (percent ? 100 : 255) ? Math.round(number * (percent ? 2.55 : 1)) : NaN
  })
  return values.every(Number.isFinite) ? values.map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase() : undefined
}
export function readWordHtmlHighlight(value: string) {
  const color = readWordHtmlColor(value)
  const name = color && Object.keys(wordHighlightColors).find(key => wordHighlightColors[key].slice(1).toUpperCase() === color)
  return name ? { value: name } : false
}
export function readWordHtmlFontFamily(value: string) {
  const family = firstCssFontFamily(value)
  return family && family.length <= 128 && !/[\u0000-\u001f\u007f]/.test(family) ? { value: family } : false
}
function points(value: string): number | undefined {
  const match = value.trim().match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(pt|px|in|cm|mm|pc)?$/i)
  if (!match || !match[2] && Number(match[1]) !== 0) return undefined
  const factor: Record<string, number> = { pt: 1, px: 0.75, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12 }
  const result = Number(match[1]) * (factor[match[2]?.toLowerCase()] ?? 1)
  return Number.isFinite(result) ? Math.round(result * 1000) / 1000 : undefined
}
export function readWordHtmlFontSize(value: string) {
  const size = points(value)
  return size !== undefined && size >= 1 && size <= 400 ? { value: size } : false
}
export function readWordHtmlHyperlink(value: string | null): string | undefined {
  if (!value) return undefined
  const url = value.trim()
  if (url.length > 2048 || /[\u0000-\u0020\u007f]/.test(url)) return undefined
  if (/^#[^\s#]+$/.test(url)) return url
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return undefined
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'mailto:') return parsed.pathname || parsed.search ? url : undefined
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname ? url : undefined
  } catch { return undefined }
}
function inheritedStyle(element: HTMLElement, property: 'textAlign' | 'textIndent' | 'lineHeight' | 'fontSize') {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const value = node.style[property] || (property === 'textAlign' && node.getAttribute('align'))
    if (value && value !== 'inherit' && value !== 'unset') return value
  }
  return ''
}

// em lengths and percentage line heights inherit as lengths computed on the
// declaring element, even if the child paragraph uses a different font size.
function resolveParagraphLengths(element: HTMLElement) {
  const css = element.style
  const indent = css.textIndent.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))em$/i)
  const line = css.lineHeight.match(/^((?:\d+(?:\.\d+)?|\.\d+))(em|%)$/i)
  if (!indent && !line) return
  const font = points(inheritedStyle(element, 'fontSize'))
  if (indent && font) css.textIndent = Number(indent[1]) * font + 'pt'
  if (line) {
    const ratio = Number(line[1]) / (line[2] === '%' ? 100 : 1)
    css.lineHeight = font ? ratio * font + 'pt' : String(ratio)
  }
}
export function readWordHtmlParagraph(element: HTMLElement): { style: DocxParagraphStyle } {
  const css = element.style, list = element.getAttribute('data-word-paste-list'), level = Number(element.getAttribute('data-word-paste-level'))
  const style: DocxParagraphStyle = { heading: /^H[1-3]$/.test(element.tagName) ? element.tagName === 'H1' ? 'Heading1' : element.tagName === 'H2' ? 'Heading2' : 'Heading3' : 'Normal', list: list === 'bullet' || list === 'decimal' ? list : 'none', listLevel: Number.isInteger(level) && level >= 0 && level <= 8 ? level : 0 }
  const alignment = inheritedStyle(element, 'textAlign').toLowerCase()
  style.alignment = alignment === 'center' || alignment === 'right' ? alignment : alignment === 'justify' ? 'both' : 'left'
  for (const [property, value, minimum, maximum] of [
    ['indentLeft', css.marginLeft, 0, 1440], ['indentRight', css.marginRight, 0, 1440], ['firstLineIndent', inheritedStyle(element, 'textIndent'), -1440, 1440],
    ['spaceBefore', css.marginTop, 0, 1584], ['spaceAfter', css.marginBottom, 0, 1584],
  ] as const) {
    const parsed = points(value)
    if (parsed !== undefined && parsed >= minimum && parsed <= maximum) style[property] = parsed
  }
  const line = inheritedStyle(element, 'lineHeight').trim()
  let ratio: number | undefined
  if (/^(?:\d+(?:\.\d+)?|\.\d+)%?$/.test(line)) ratio = Number.parseFloat(line) / (line.endsWith('%') ? 100 : 1)
  else if (line) {
    const height = points(line)
    const font = points(inheritedStyle(element, 'fontSize'))
    if (height !== undefined && font !== undefined && font > 0) ratio = height / font
  }
  if (ratio !== undefined && ratio >= 0.5 && ratio <= 10) style.lineSpacing = Math.round(ratio * 1000) / 1000
  return { style }
}

const styles = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-align', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'text-indent', 'line-height', 'list-style-type'] as const
const inheritedStyles = ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-align', 'text-indent', 'line-height'] as const
function copyStyles(from: HTMLElement, to: HTMLElement, properties: readonly string[] = styles) {
  const values = new Map(styles.map(property => [property as string, to.style.getPropertyValue(property)]))
  for (const property of properties) { const value = from.style.getPropertyValue(property); if (value) values.set(property, value) }
  // Keep explicit sides: a CSSOM serializer may fold margins into a shorthand
  // in assignment order, so serializing cssText can change the source sides.
  to.setAttribute('style', [...values].filter(([, value]) => value).map(([property, value]) => property + ':' + value).join(';'))
}

/** Inert DOM normalization: no external resources, arbitrary attributes or list schema. */
export function normalizeWordClipboardHtml(html: string, clipboardOrigin?: string): { html: string; error?: string } {
  const template = document.createElement('template')
  template.innerHTML = html
  for (const element of template.content.querySelectorAll('script,style,link,meta,base,iframe,object,embed,svg,math,img,video,audio,source,input,button,select,textarea')) element.remove()
  for (const element of Array.from(template.content.querySelectorAll<HTMLElement>('*'))) {
    if (element.hidden || element.style.display === 'none' || element.style.visibility === 'hidden') { element.remove(); continue }
    const align = element.getAttribute('align')
    if (align && /^(left|center|right|justify)$/i.test(align) && !element.style.textAlign) element.style.textAlign = align.toLowerCase()
    resolveParagraphLengths(element)
    const style = document.createElement('span'); copyStyles(element, style)
    const legacyColor = element.tagName === 'FONT' ? readWordHtmlColor(element.getAttribute('color') ?? '') : undefined
    if (legacyColor && !style.style.color) style.setAttribute('style', `${style.getAttribute('style') ?? ''};color:#${legacyColor}`)
    const href = readWordHtmlHyperlink(element.getAttribute('href') ?? element.getAttribute('data-hyperlink'))
    const sameDocument = clipboardOrigin && element.getAttribute('data-word-origin') === clipboardOrigin
    const listAttributes = ['start', 'type', 'reversed', 'value'].flatMap(name => element.hasAttribute(name) ? [[name, element.getAttribute(name)!]] : [])
    for (const attribute of Array.from(element.attributes)) element.removeAttribute(attribute.name)
    if (style.getAttribute('style')) element.setAttribute('style', style.getAttribute('style')!)
    if (href && element.tagName === 'A' && !href.startsWith('#')) element.setAttribute('href', href)
    if (href && element.tagName === 'SPAN' && (!href.startsWith('#') || sameDocument)) element.setAttribute('data-hyperlink', href)
    if (/^(UL|OL|LI)$/.test(element.tagName)) for (const [name, value] of listAttributes) element.setAttribute(name, value)
  }
  const refusal = '此次列表含自定义编号、倒序、多段列表项或超过 9 级的结构，尚未粘贴。请使用普通项目/编号列表，或粘贴纯文本。'
  function flattenList(list: HTMLElement, level: number, inherited?: HTMLElement): DocumentFragment {
    if (level > 8 || list.hasAttribute('reversed') || list.tagName === 'OL' && (list.hasAttribute('start') && list.getAttribute('start') !== '1' || list.hasAttribute('type') && list.getAttribute('type') !== '1')
      || list.style.listStyleType && !(list.tagName === 'OL' ? ['decimal'] : ['disc', 'circle', 'square']).includes(list.style.listStyleType)) throw new Error(refusal)
    const fragment = document.createDocumentFragment(), base = document.createElement('span')
    if (inherited) copyStyles(inherited, base, inheritedStyles)
    copyStyles(list, base, inheritedStyles)
    for (const child of Array.from(list.childNodes)) {
      if (child.nodeType === Node.COMMENT_NODE || child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()) continue
      if (!(child instanceof HTMLElement) || child.tagName !== 'LI' || child.hasAttribute('value')) throw new Error(refusal)
      const paragraph = document.createElement('p'); copyStyles(base, paragraph, inheritedStyles); copyStyles(child, paragraph)
      const nested = Array.from(child.children).filter(node => node.tagName === 'UL' || node.tagName === 'OL') as HTMLElement[]
      const content = Array.from(child.childNodes).filter(node => !nested.includes(node as HTMLElement) && node.nodeType !== Node.COMMENT_NODE)
      const meaningful = content.filter(node => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim())
      if (nested.length) {
        const firstNested = Array.from(child.childNodes).indexOf(nested[0])
        if (Array.from(child.childNodes).slice(firstNested + 1).some(node => !nested.includes(node as HTMLElement) && node.textContent?.trim())) throw new Error(refusal)
      }
      const blocks = content.filter(node => node instanceof HTMLElement && /^(P|DIV|H[1-6]|TABLE|BLOCKQUOTE)$/.test(node.tagName)) as HTMLElement[]
      if (blocks.length) {
        if (blocks.length !== 1 || meaningful.length !== 1 || !['P', 'DIV'].includes(blocks[0].tagName) || blocks[0].querySelector('p,div,ul,ol,table')) throw new Error(refusal)
        copyStyles(blocks[0], paragraph); while (blocks[0].firstChild) paragraph.appendChild(blocks[0].firstChild)
      } else for (const node of content) paragraph.appendChild(node)
      paragraph.setAttribute('data-word-paste-list', list.tagName === 'OL' ? 'decimal' : 'bullet'); paragraph.setAttribute('data-word-paste-level', String(level))
      fragment.appendChild(paragraph)
      for (const list of nested) fragment.appendChild(flattenList(list, level + 1, paragraph))
    }
    return fragment
  }
  try {
    for (const list of Array.from(template.content.querySelectorAll<HTMLElement>('ul,ol')).filter(node => !node.parentElement?.closest('ul,ol'))) list.replaceWith(flattenList(list, 0))
    return { html: template.innerHTML }
  } catch (error) { return { html: '', error: error instanceof Error ? error.message : refusal } }
}
