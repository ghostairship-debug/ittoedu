import { scripts } from './programRouteSyntax'

export function authoredTextScripts(source: string) {
  return scripts(source, 'html', undefined, 'writers').inputs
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
