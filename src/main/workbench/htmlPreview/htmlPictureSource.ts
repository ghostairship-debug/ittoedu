import { indexHtmlElements, scanHtmlSource, type HtmlSourceToken } from '../../../shared/html/htmlSourceScanner'
import { escapeHtmlAttribute } from '../../../shared/html/htmlSourceEscaping'
import { replaceSrcsetUrls } from '../../../shared/html/responsiveImage'
import { templateImage } from '../../../shared/html/templateImage'
import { liveImage } from '../../../shared/html/liveLiteral'
import { liveStyles, styleKey, writeStyleRules } from '../../../shared/html/liveEdit'
import { cleanPictureFilter, pictureFilter, readPictureLayers, type PictureLayers } from '../../../shared/html/pictureLayers'
import type { HtmlPreviewTargetReport } from '../../../shared/html/preview/contracts'
import type { HtmlPreviewSourceLocator } from '../../../shared/workbench/htmlPreview'
import { parseHtmlPreviewProtocolUrl } from './htmlPreviewProtocol'

type Edit = { from: number; to: number; text: string }
type Picture = { kind: 'tag'; starts: number[] } | { kind: 'field' | 'svg' | 'background' | 'instance' }
const original = 'data-gl-original-image'
const attr = (tag: HtmlSourceToken, name: string) => tag.attributes?.find(a => a.name === name)

/** A replaced img gets a new intrinsic size. Preserve the original ratio
 * when CSS controls just one axis, so percentage widths still follow the
 * container. Supply a width only when both axes used the natural size. */
export function preservedPictureFrame(report: HtmlPreviewTargetReport): Record<string, string> | undefined {
  const css = report.imageStyle
  if (report.attributeName !== 'src' || !css || css['auto-width'] !== '1' && css['auto-height'] !== '1') return
  const width = parseFloat(css.width), height = parseFloat(css.height)
  if (!(width > 0 && height > 0 && Number.isFinite(width + height))) return
  return { 'aspect-ratio': width + ' / ' + height,
    ...(css['auto-width'] === '1' && css['auto-height'] === '1' && { width: width + 'px' }) }
}

/** Exact source wins. Repeated or unknown generators have no single src
 * field to overwrite; use the same scoped instance as their other styles. */
export function pictureSource(html: string, report: HtmlPreviewTargetReport, locator: HtmlPreviewSourceLocator, media = false): Picture | undefined {
  if (!report.live || report.kind !== 'image') return
  const target = report.live
  if (media && html.includes('#gl-picture'))
    locator.pictureLayers = readPictureLayers(liveStyles(html).get(styleKey(target))?.filter)
  if (target.tag === 'img' && report.attributeName === 'src') {
    const start = locator.elementSpan.end ? locator.elementSpan.start :
      templateImage(html, { ...target, src: report.rawText, domPath: report.domPath })?.start
    if (start !== undefined) {
      const tags = scanHtmlSource(html).tokens.filter(t => t.kind === 'start-tag' && t.name === 'img')
      const tag = tags.find(t => t.span.start === start)
      if (!tag || (attr(tag, 'src')?.decodedValue ?? '') !== report.rawText) return
      const copies = report.rawText ? tags.filter(t => t !== tag && attr(t, 'src')?.decodedValue === report.rawText) : []
      locator.imageCopies = copies.length + 1
      locator.originalImage = !!attr(tag, original)
      if (media && locator.originalImage) {
        try {
          const saved = JSON.parse(attr(tag, original)?.decodedValue ?? '')
          if (typeof saved?.src === 'string') locator.originalPictureSource = saved.src
        } catch { /* The image is still readable if the original was removed manually. */ }
      }
      return { kind: 'tag', starts: [start, ...copies.map(t => t.span.start)] }
    }
  }
  const kind = target.tag === 'svg' ? 'svg' : target.tag === 'img' ? 'instance'
    : report.imageStyle?.['background-image']?.includes('url(') ? 'background' : undefined
  if (!kind) return
  const saved = liveStyles(html).get(styleKey(target))
  locator.originalImage = !!saved?.['--gl-original-image']
  if (media && locator.originalImage) {
    const source = saved?.['--gl-original-image']
    if (source === 'local') {
      // Resolve the committed replacement even in the turn before its
      // projection reaches the iframe and the next observation comes back.
      const property = kind === 'instance' ? 'content' : 'background-image'
      const value = saved?.[property]?.match(/url\("(data:image\/[^"]+)"\)/)?.[1]
      if (value) locator.pictureSource = value.replace('\\3b ', ';')
    }
    if (source?.startsWith('source:')) locator.originalPictureSource = decodeURIComponent(source.slice('source:'.length))
    else if (target.tag === 'img') locator.originalPictureSource = report.rawText
    else if (target.tag === 'svg') locator.originalPictureSource = report.originalPictureSource ?? report.pictureSource
    else if (saved?.['--gl-background-source'])
      locator.originalPictureSource = decodeURIComponent(saved['--gl-background-source'])
  }
  if (kind === 'instance' && saved?.['--gl-original-image'] !== 'local' &&
    liveImage(html, { ...target, src: report.rawText })) return { kind: 'field' }
  return { kind }
}

/** A picture stores only original image attributes on their owning tags.
 * Replacing it twice still restores the first source. Never restore an
 * opening tag wholesale: that would also revert unrelated user edits. */
export function pictureTagEdits(html: string, starts: number[], url: string | undefined, mime: string, reversible: boolean) {
  const { tokens } = scanHtmlSource(html)
  const { elements } = indexHtmlElements(html, tokens)
  const tags = new Map(tokens.filter(t => t.kind === 'start-tag').map(t => [t.span.start, t]))
  const selected = new Set(starts)
  const parents = new Set(elements.filter(e => selected.has(e.startTag.start) && e.parent !== null &&
    elements[e.parent]?.name === 'picture').map(e => e.parent))
  const edits: Edit[] = []
  for (const el of elements) {
    if (!selected.has(el.startTag.start) && !(el.name === 'source' && parents.has(el.parent))) continue
    const tag = tags.get(el.startTag.start)!
    const keys = el.name === 'img' ? ['src','srcset'] : ['srcset','type']
    const values = Object.fromEntries(keys.map(key => [key, attr(tag, key)?.decodedValue]))
    const old = attr(tag, original)
    let restore: Record<string, string> | undefined
    if (url === undefined) {
      if (!old?.decodedValue) return
      try { restore = JSON.parse(old.decodedValue) } catch { return }
      if (!restore || Object.values(restore).some(v => typeof v !== 'string')) return
    }
    const insert: string[] = []
    const write = (name: string, value?: string) => {
      const a = attr(tag, name)
      if (!a) {
        if (value !== undefined) insert.push(' ' + name + '="' + escapeHtmlAttribute(value, '"') + '"')
      } else if (value === undefined) {
        const to = (a.valueSpan?.end ?? a.span.end) + (a.quote ? 1 : 0)
        edits.push({ from: a.span.start - (/\s/.test(html[a.span.start - 1]!) ? 1 : 0), to, text: '' })
      } else if (a.valueSpan && value !== a.decodedValue)
        edits.push({ from: a.valueSpan.start, to: a.valueSpan.end, text: escapeHtmlAttribute(value, a.quote) })
    }
    if (restore) {
      for (const key of keys) write(key, restore[key])
      write(original)
    } else {
      if (el.name === 'img') write('src', url)
      else if (values.type && values.type.toLowerCase() !== mime.toLowerCase()) write('type')
      if (values.srcset !== undefined) write('srcset', replaceSrcsetUrls(values.srcset, url!))
      if (reversible && !old) write(original, JSON.stringify(values))
    }
    if (insert.length) {
      const at = tag.span.end - (tag.selfClosing ? 2 : 1)
      edits.push({ from: at, to: at, text: insert.join('') })
    }
  }
  return edits
}

/** Only prepared image bytes reach the stylesheet. Escape the MIME separator
 * for the one-rule-per-line CSS writer. Removing the override reveals the
 * author's original artwork and leaves later geometry and filters in place. */
export function writeLivePicture(html: string, picture: Exclude<Picture, {kind:'tag'}>, report: HtmlPreviewTargetReport, url?: string) {
  const target = report.live!
  const rules = liveStyles(html), key = styleKey(target), style = rules.get(key) ?? {}
  const saved = '--gl-original-image'
  if (picture.kind === 'field') {
    const field = liveImage(html, { ...target, src: report.rawText })
    if (!field) return
    if (url) style[saved] ??= 'source:' + encodeURIComponent(report.rawText)
    html = field.replace(url ?? decodeURIComponent(style[saved]!.slice('source:'.length)))
  } else {
    const property = picture.kind === 'instance' ? 'content' : 'background-image'
    if (url) {
      if (!/^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(url)) return
      style[saved] = 'local'
      const replacement = 'url("' + url.replace(';', '\\3b ') + '")'
      // An image may share its background with a gradient or a fade.
      const layers = picture.kind === 'background' && report.imageStyle?.['background-image']
      const previous = layers && layers.match(/url\("([^"]+)"\)/)?.[1]
      // An editor lease is temporary. Keep relative file names or embedded
      // bytes for comparison, not the preview address.
      const previousFile = previous && parseHtmlPreviewProtocolUrl(previous)
      const stored = previousFile && previousFile.kind === 'file'
        ? previousFile.relativePath.split('/').map(encodeURIComponent).join('/')
        : previous && !previous.startsWith('courseware-preview:') ? previous : undefined
      if (stored) style['--gl-background-source'] ??= encodeURIComponent(stored)
      const composed = layers && layers.replace(/url\("[^"]*"\)/, 'IMAGE')
      style[property] = composed && composed.includes('IMAGE') && !/[;{}<>\r\n]|\/\*|url\s*\(/i.test(composed)
        ? composed.replace('IMAGE', replacement) : replacement
      if (picture.kind === 'svg') Object.assign(style, { '--gl-replaced-svg': '1',
        'background-position': 'center', 'background-size': '100% 100%', 'background-repeat': 'no-repeat' })
    } else {
      delete style[property]
      delete style['--gl-background-source']
      if (picture.kind === 'svg') for (const name of ['--gl-replaced-svg','background-position','background-size','background-repeat']) delete style[name]
    }
  }
  if (!url) delete style[saved]
  if (Object.keys(style).length) rules.set(key, style)
  else rules.delete(key)
  return writeStyleRules(html, rules)
}

/** Commit the layer model and its native rendering in the same HTML change.
 * The original URL, source nodes and hit regions stay in place. */
export function writePictureLayers(html: string, report: HtmlPreviewTargetReport, layers: PictureLayers) {
  const key = styleKey(report.live!), rules = liveStyles(html), style = rules.get(key) ?? {}
  const css = report.imageStyle ?? {}
  const base = cleanPictureFilter(style.filter || css.filter || 'none')
  const external = /[;{}<>\r\n]|\/\*|url\s*\(/i.test(base.replace(/url\("#[\w.-]+"\)/g, ''))
  const filter = pictureFilter(layers, report.live?.tag === 'img' ? css : { ...css, 'object-fit':'', 'object-position':'' },
    external ? 'none' : base)
  if (filter === 'none') delete style.filter
  else style.filter = filter
  if (Object.keys(style).length) rules.set(key, style)
  else rules.delete(key)
  return writeStyleRules(html, rules)
}
