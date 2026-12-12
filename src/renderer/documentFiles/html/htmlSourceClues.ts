import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceAddress } from '../../../shared/html/sourceEditCommands'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'

export interface HtmlSourceClue {
  label: string
  address: HtmlSourceAddress
  preview: string
}

export function lineAt(source: string, offset: number) {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (source[i] === '\r' && source[i + 1] === '\n') i++
    if (source[i] === '\r' || source[i] === '\n') line++
  }
  return line
}

/** Static clues only. A runtime observation never grants an edit on a guessed ancestor or script. */
export function htmlSourceClues(analysis: HtmlSourceAnalysis, probe: HtmlElementProbe): HtmlSourceClue[] {
  const step = probe.path.at(-1)!
  const classes = step.classes.split(/\s+/).filter(Boolean).slice(0, 4)
  const tokens = [...(step.id ? ['#' + step.id] : []), ...classes.map(name => '.' + name)]
  const scripts: HtmlSourceClue[] = [], rules: HtmlSourceClue[] = []
  const terms = [step.id, probe.directText, ...classes].filter(value => value.length >= 2)
  if (step.name === 'canvas') terms.push('getContext(')
  for (const node of analysis.nodes) {
    if (scripts.length >= 5) break
    if (node.name !== 'script' || !node.contentSpan || node.attributes.id?.startsWith('cw-html-')) continue
    const { from, to } = node.contentSpan
    const content = analysis.source.slice(from, to)
    const hits = terms.map(term => ({ term, index: content.indexOf(term) })).filter(hit => hit.index >= 0)
    if (!hits.length) continue
    const hit = hits[0]!
    const start = content.lastIndexOf('\n', hit.index - 1) + 1
    const end = content.indexOf('\n', hit.index + hit.term.length)
    const line = content.slice(start, end < 0 ? undefined : end)
    // Minified bundles are not meaningful whole-line selections.
    const address: HtmlSourceAddress = line.length <= 1200
      ? { kind: 'text', from: from + start, to: from + start + line.length }
      : { kind: 'text', from: from + hit.index, to: from + hit.index + hit.term.length }
    scripts.push({ label: node.sourceOnly ? '脚本' : '数据', address,
      preview: content.slice(Math.max(start, hit.index - 32), hit.index + 64).replace(/\s+/g, ' ').trim() })
  }
  for (const rule of analysis.structure.rules) {
    if (rules.length >= 5) break
    if (rule.address.to === rule.address.from || !(tokens.some(token => rule.selector.includes(token)) || rule.selector === step.name)) continue
    rules.push({ label: '样式', address: rule.address, preview: [...rule.context, rule.selector].join(' › ') })
  }
  return [...scripts, ...rules]
}
