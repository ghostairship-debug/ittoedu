import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from './htmlSourceStructure'

const ordinal = (value: string) => Number(value) || '零一二三四五六七八九十'.indexOf(value.replace('两', '二'))

/** Only adopt a sequence the author already drew. A script or an existing binding owns its own progression. */
function numberedSteps(html: string) {
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(html).roots)
  if (nodes.some(node => node.sourceOnly || 'data-guoling-reveal' in node.attributes
    || Object.keys(node.attributes).some(key => /^on[a-z]/.test(key)))) return []
  return nodes.flatMap(parent => {
    const children = parent.children.filter(node => node.kind === 'element')
    if (children.length < 2) return []
    const steps: { node: HtmlSourceNode; title: string }[] = []
    for (const [index, node] of children.entries()) {
      if (!node.contentSpan || 'hidden' in node.attributes || node.attributes['aria-hidden'] === 'true') return []
      const first = flattenHtmlSourceNodes(node.children).find(item => item.kind === 'text')?.value?.trim() ?? ''
      const number = /^(?:step\s*0*(\d+)|第\s*([一二两三四五六七八九十]|\d+)\s*步|步骤\s*([一二两三四五六七八九十]|\d+))/i.exec(first)
      if (number ? ordinal(number[1] ?? number[2] ?? number[3]!) !== index + 1
        : !first || !parent.attributes.class?.split(/\s+/).includes('steps')) return []
      steps.push({ node, title: number && first.length <= 45 ? first : '第 ' + (index + 1) + ' 步' })
    }
    return [steps]
  })
}

/** User intent selects the page. An unqualified instruction must have a single matching sequence. */
export function markSlideStepReveals(slides: string[], instruction: string): string[] {
  let result = slides
  for (const clause of instruction.split(/[；;。！？\n]/)) {
    const reveal = /(?:分\s*([一二两三四五六七八九十]|\d+)?\s*步|逐步|依次|逐项|逐个)\s*(?:点击)?(?:呈现|显示|揭示|揭晓|出现|展开)|\breveal\s+step[- ]by[- ]step\b/i.exec(clause)
    if (!reveal || /(?:不|不要|无需|不用|禁止|别|do not|don't)\s*$/i.test(clause.slice(0, reveal.index))) continue
    const page = /第\s*([一二两三四五六七八九十]|\d+)\s*(?:张|页)|(?:^|[：:])\s*(\d+)[.、）)]/.exec(clause)
    const candidates = result.flatMap((html, index) => {
      if (page && ordinal(page[1] ?? page[2]!) !== index + 1) return []
      return numberedSteps(html).filter(steps => !reveal[1] || steps.length === ordinal(reveal[1]))
        .map(steps => ({ index, steps }))
    })
    if (candidates.length !== 1) continue
    const { index, steps } = candidates[0]!
    let source = result[index]!
    for (const { node, title } of steps.reverse()) {
      const at = node.contentSpan!.from - 1
      const label = escapeHtmlAttribute(title, '"')
      const name = node.attributes['aria-label']?.trim() ? '' : ' aria-label="' + label + '"'
      source = source.slice(0, at) + ' data-guoling-reveal="' + label + '"' + name + source.slice(at)
    }
    result = result.slice()
    result[index] = source
  }
  return result
}
