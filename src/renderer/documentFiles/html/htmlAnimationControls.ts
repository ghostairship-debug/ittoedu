import { scanHtmlSource, type HtmlSourceToken } from '../../../shared/html/htmlSourceScanner'
import controls from './animationControls.js?raw'

const marker = 'data-cw-animation-controls'
const version = 'css-v1'

function controlScripts(source: string, tokens: readonly HtmlSourceToken[]) {
  return tokens.flatMap((token, i) => {
    if (token.kind !== 'start-tag' || token.name !== 'script'
      || !token.attributes?.some(attribute => attribute.name === marker && attribute.decodedValue === version)) return []
    const body = tokens[i + 1], close = tokens[i + 2]
    if (body?.kind !== 'raw-text' || !/^\s*\(function\s+animationControls\s*\(/.test(source.slice(body.span.start, body.span.end))) return []
    return close?.kind === 'end-tag' && close.name === 'script' ? [{ start: token.span.start, end: close.span.end }] : []
  })
}

export function hasAnimationControls(source: string, tokens?: readonly HtmlSourceToken[]): boolean {
  if (!tokens && !source.includes(marker)) return false
  return controlScripts(source, tokens ?? scanHtmlSource(source).tokens).length > 0
}

/** Look at CSS before searching program strings. A bundled page can put
 * all its images and audio in a data script ahead of its actual CSS. */
export function hasAnimationStyles(source: string, tokens: readonly HtmlSourceToken[]): boolean {
  const pattern = /@(?:-webkit-)?keyframes\b|\banimation(?:-name)?\s*:|<link\b[^>]*\bstylesheet\b/i
  const matches = ({ span }: HtmlSourceToken) => pattern.test(source.slice(span.start, span.end))
  const scripts: HtmlSourceToken[] = [], data: HtmlSourceToken[] = []
  let start = 0
  for (const [index, token] of tokens.entries()) {
    if (token.rawKind !== 'script') continue
    if (pattern.test(source.slice(start, token.span.start))) return true
    start = token.span.end
    const type = tokens[index - 1]?.attributes?.find(attr => attr.name === 'type')?.decodedValue
    const group = type && /json/i.test(type) ? data : scripts
    group.push(token)
  }
  return pattern.test(source.slice(start)) || scripts.some(matches) || data.some(matches)
}

/** Only a marked script is owned here. Don't reserialize the author's document. */
export function setAnimationControls(source: string, enabled: boolean): string {
  if (!enabled && !source.includes(marker)) return source
  const { tokens } = scanHtmlSource(source)
  const scripts = controlScripts(source, tokens)
  if (!enabled) return scripts.reverse().reduce((html, { start, end }) => html.slice(0, start) + html.slice(end), source)
  if (scripts.length) return source
  const at = tokens.findLast(token => token.kind === 'end-tag' && token.name === 'body')?.span.start
    ?? tokens.findLast(token => token.kind === 'end-tag' && token.name === 'html')?.span.start ?? source.length
  const script = controls.trim().replace(/<\/script/gi, '<\\/script').replace(/\r?\n/g, source.includes('\r\n') ? '\r\n' : '\n')
  return source.slice(0, at) + `<script ${marker}="${version}">${script}</script>` + source.slice(at)
}
