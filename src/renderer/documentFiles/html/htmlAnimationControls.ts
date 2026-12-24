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
