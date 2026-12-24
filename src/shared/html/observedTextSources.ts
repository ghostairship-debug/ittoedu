import { scanHtmlSource } from './htmlSourceScanner'
import { scripts } from './programRouteSyntax'
import { legacyConsumerId, legacyRuleScript } from './v2/legacyReplay'

export function authoredTextScripts(source: string) {
  const inputs = scripts(source, 'html', undefined, 'writers').inputs
  if (!source.includes('cw-html-') && !source.includes('__cwPageTextOverrides')) return inputs
  const software = new Set(scanHtmlSource(source).tokens.filter(t => t.name === 'script' && t.kind === 'start-tag'
    && t.attributes?.some(a => a.name === 'id' && legacyConsumerId.test(a.decodedValue ?? '')))
    .map(t => t.span.end))
  return inputs.filter(s => !software.has(s.offset) && !legacyRuleScript.test(s.code))
}

// Preview-only call adapters contain literal arrays too. Leave the original
// callee in place when ignoring the generated arguments and wrapper.
export function textSinkRegions(source: string) {
  if (!source.includes('/*cw-sink*/')) return []
  const spans = []
  const call = /\/\*cw-sink\*\/\(\((?:(?!\/\*cw-end\*\/)[\s\S])*?\)\.bind\(null,\/\*cw-end\*\/([\p{ID_Continue}$]+)\/\*cw-sink\*\/,\[[^/]*\]\)\)\/\*cw-end\*\//gu
  for (const m of source.matchAll(call)) {
    const start = m.index + m[0].indexOf('/*cw-end*/') + '/*cw-end*/'.length
    spans.push({ start: m.index, end: start }, { start: start + m[1]!.length, end: m.index + m[0].length })
  }
  return spans
}
