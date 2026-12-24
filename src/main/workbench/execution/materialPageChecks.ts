import { selectAll } from 'css-select'
import { parse } from 'parse5'
import { adapter, type Htmlparser2TreeAdapterMap as DOM } from 'parse5-htmlparser2-tree-adapter'
import { screenMedia } from '../../../core/v2/guolingLinkageTargets'
import { decodeHtmlEntities } from '../../../shared/html/htmlSourceScanner'
import { styleRules } from '../../../shared/html/htmlSourceStructure'

function matchesDecoded(text: string, matches: (value: string) => boolean) {
  return matches(text) || text.includes('&') && matches(decodeHtmlEntities(text))
}

export { hasMaterialPlaceholder } from '../images/imageResultSources'

const imageData = /data:\s*image\/|iVBORw0KGgo/i
export function containsPrivateMaterial(text: string, privateTokens: string[]) {
  return matchesDecoded(text, value => imageData.test(value) || privateTokens.some(token => value.includes(token)))
}

export function unsafeContent(text: string, privateTokens: string[]) {
  return containsPrivateMaterial(text, privateTokens) || matchesDecoded(text, value =>
    /file:\/|\b[a-z]:[\\/]|\.xlsx\b|linkedWorkbook|data-workbook/i.test(value)
    || /\bworkbook\s*(?:\??\.\s*|\[\s*["'])(?:sheets?|getSheet|getWorksheet|cell|range)\b/i.test(value))
}

type Element = DOM['element']
function visibilityStyles(select: (selector: string) => Element[]) {
  const styles = new Map<Element, Map<string, { priority: number[]; hidden?: boolean }>>()
  function inspect(css: string, inline?: Element, media = '') {
    for (const { selector, context, declarations } of styleRules(css)) {
      const mediaRules = [media, ...context].map(screenMedia)
      if (mediaRules.includes('never')) continue
      const conditional = mediaRules.includes('conditional')
      const values = declarations.replace(/\/\*[\s\S]*?\*\//g, '').toLowerCase().split(';').flatMap(raw => {
        const match = /^(display|visibility|content-visibility|opacity)\s*:\s*([-\w.%]+)\s*(!\s*important)?$/.exec(raw.trim())
        if (!match) return []
        const [, name, value, important] = match
        const hidden = name === 'display' ? value === 'none'
          : name === 'opacity' ? Number(value.replace('%', '')) <= 0
          : name === 'content-visibility' ? value === 'hidden'
          : ['inherit', 'unset'].includes(value) ? undefined : value === 'hidden' || value === 'collapse'
        // A conditional reveal does not establish visibility on every screen.
        return conditional && !hidden ? [] : [{ name, hidden, important }]
      })
      if (!values.length) continue
      for (const part of selector.split(',')) {
        const rule = part.trim()
        if (/::|:(before|after|first-line|first-letter)\b/i.test(rule)) continue
        let matches: Element[]
        try { matches = inline ? [inline] : select(rule) } catch {
          if (values.some(d => d.hidden)) throw new Error('页面目标可见性无法确定，存在无法解析的隐藏规则')
          continue
        }
        const simple = rule.replace(/:where\([^)]*\)/gi, '').replace(/\[[^\]]*\]/g, '.')
        const ids = simple.match(/#/g)?.length ?? 0
        const classes = simple.match(/[.:]/g)?.length ?? 0
        const tags = simple.match(/(?:^|[\s>+~])[\w-]+/g)?.length ?? 0
        for (const element of matches) {
          if (!styles.has(element)) styles.set(element, new Map())
          const style = styles.get(element)!
          for (const { name, hidden, important } of values) {
            const priority = [Number(!!important), Number(!!inline), ids, classes, tags]
            const previous = style.get(name)?.priority
            const difference = previous ? priority.findIndex((value, i) => value !== previous[i]) : -1
            if (!previous || difference < 0 || priority[difference] > previous[difference]) style.set(name, { priority, hidden })
          }
        }
      }
    }
  }
  for (const style of select('style'))
    inspect(style.children.map(child => child.type === 'text' ? child.data : '').join(''), undefined, style.attribs.media)
  for (const element of select('[style]')) inspect('*{' + element.attribs.style + '}', element)
  return (element: Element, key: string) => styles.get(element)?.get(key)?.hidden
}

/** The caller checks the two exact selector/source pairs both before and after embedding. */
export function pageTargets(source: string, privateTokens?: string[]) {
  const document = parse(source, { treeAdapter: adapter, sourceCodeLocationInfo: true })
  const root = document.children.find(node => node.type === 'tag' && node.name === 'html')
  const select = (selector: string) => selectAll<DOM['node'], Element>(selector, document, { context: root })
  if (select('img[src]').length !== 2 || select('[srcset], input[type="image" i], image[href], video[poster], [background]').length)
    throw new Error('页面图片与两个授权槽位不一致')
  for (const { attribs } of select('meta[http-equiv][content]')) {
    if (attribs['http-equiv'].trim().toLowerCase() === 'refresh' && !/^\s*\d+(?:\.\d+)?\s*$/.test(attribs.content))
      throw new Error('页面包含自动跳转')
  }

  // Read decoded attributes and contiguous DOM text, including values split by markup.
  // Only the assembled pair may carry the host's PNG bytes.
  const attributes: string[] = [], text: string[] = []
  function read(node: DOM['node']) {
    if (node.type === 'text') text.push(node.data)
    if ('attribs' in node) for (const [name, value] of Object.entries(node.attribs))
      if (privateTokens || node.name !== 'img' || name !== 'src') attributes.push(value)
    if ('children' in node) node.children.forEach(read)
  }
  read(document)
  if (privateTokens && unsafeContent(source, privateTokens)
    || unsafeContent([text.join(''), ...attributes].join('\n'), privateTokens ?? []))
    throw new Error('正文含私有数据、原始路径、活表或额外图片')

  const hiddenBy = visibilityStyles(select)
  return (selector: string) => {
    const matches = select(selector)
    if (matches.length !== 1) throw new Error(selector + ' 目标缺失或不唯一')
    const element = matches[0]
    let visibilityHidden: boolean | undefined
    for (let node: DOM['node'] | null = element; node && node !== document; node = node.parent) {
      if (node.type !== 'tag' || ['template', 'noscript', 'head', 'textarea'].includes(node.name) || 'hidden' in node.attribs)
        throw new Error(selector + ' 目标不可见')
      visibilityHidden ??= hiddenBy(node, 'visibility')
      if (visibilityHidden || hiddenBy(node, 'display') || hiddenBy(node, 'content-visibility') || hiddenBy(node, 'opacity'))
        throw new Error(selector + ' 目标不可见')
    }
    return element
  }
}
