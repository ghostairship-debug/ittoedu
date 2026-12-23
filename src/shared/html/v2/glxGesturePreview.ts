import { gestureCode } from './glxGestureCode'
import { gestureScripts } from './glxGestureSource'
import { scanHtmlSource } from '../htmlSourceScanner'

/** Only instrument fully recognized handlers in the transient preview.
 * The original keeps its source, comments, and previous animation semantics. */
export function prepareGesturePreview(source: string) {
  if (!source.includes('setTimeout')) return source
  for (const script of gestureScripts(source).reverse()) {
    if (!script.rules || script.legacyTiming === undefined) continue
    const preview = gestureCode(script.selector, script.rules, script.legacyAnimation, false, true)
    source = source.slice(0, script.from) + '<script>' + preview + '</script>' + source.slice(script.to)
  }
  return source
}

// Warn only for executable code that may continue while the editor holds
// media and animations. Script files and child browsing contexts own clocks
// we cannot inspect here. Do not infer a running timer from prose or CSS.
export function mayKeepRunning(source: string) {
  if (!/<(?:iframe|script)\b|\bon\w+\s*=/i.test(source)) return false
  const managed = gestureScripts(source).filter(script => script.rules && script.legacyTiming !== undefined)
  const timer = /\b(?:setTimeout|setInterval|requestAnimationFrame|requestVideoFrameCallback|Worker)\s*\(/
  const { tokens } = scanHtmlSource(source)
  for (const [i, tag] of tokens.entries()) {
    if (tag.kind !== 'start-tag') continue
    if (tag.name === 'iframe') return true
    const attrs = tag.attributes ?? []
    if (attrs.some(a => /^on\w+/.test(a.name) && timer.test(a.decodedValue ?? ''))) return true
    if (tag.name !== 'script' || managed.some(script => script.from === tag.span.start)) continue
    const type = attrs.find(a => a.name === 'type')?.decodedValue?.trim().toLowerCase()
    if (type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/.test(type)) continue
    if (attrs.some(a => a.name === 'src')) return true
    const body = tokens[i + 1]
    if (body?.rawKind === 'script') {
      const text = source.slice(body.span.start, body.span.end)
      if (timer.test(text) || /\bimport\b/.test(text)) return true
    }
  }
  return false
}
