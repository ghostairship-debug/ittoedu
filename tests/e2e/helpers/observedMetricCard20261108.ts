export interface ObservedMetricCardInput {
  labelPattern: string
  otherLabelPatterns: string[]
  value: string
  unitPattern: string
  sharedRow?: boolean
}

/** Read-only and self-contained so the exact function runs in locator.evaluate. */
export function observedMetricCard(root: Element, input: ObservedMetricCardInput) {
  const view = root.ownerDocument.defaultView
  const empty = { matched: false, reason: 'label-not-found', cards: [] as Array<{ text: string; valueMatched: boolean; unitMatched: boolean }> }
  if (!view) return empty
  // Keep the sign next to its digits even when it precedes a currency symbol.
  const normalize = (text: string) => text.replace(/[,，\s]/g, '').replace(/−/g, '-')
    .replace(/([+-])([¥￥])(?=\d|\.\d)/g, '$2$1')
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = [...new Set([input.labelPattern, ...input.otherLabelPatterns])]
  const labelsIn = (text: string) => {
    const hits = patterns.flatMap(pattern => [...text.matchAll(new RegExp(pattern, 'g'))].filter(match => match[0]).map(match =>
      ({ pattern, start: match.index!, end: match.index! + match[0].length })))
    // E.g. “30日费用” inside “减少30日费用” belongs to the longer label.
    return new Set(hits.filter(hit => !hits.some(other => other.start <= hit.start && other.end >= hit.end
      && other.end - other.start > hit.end - hit.start)).map(hit => hit.pattern))
  }
  const hasMetricLabel = (text: string) => [...text.matchAll(new RegExp(input.labelPattern, 'g'))].some(match => {
    if (!match[0] || /[。！？!?；;]/.test(text.slice(0, match.index))) return false
    const tail = text.slice(match.index! + match[0].length).replace(/[。！？!?；;]+$/, '')
    // A label may stand alone, carry a unit, or directly state a quantity.
    // “预算余量1200元。总成本未超过...” is prose, not another cost card.
    return /^[:：=]?$/.test(tail) || /^[（(][^（）()]*[）)][:：]?$/.test(tail)
      || /^(?:[（(][^（）()]*[）)])?[:：=]?(?:(?:为|是|约为|约|共计|合计|共)[:：=]?)?[¥￥]?[+-]?(?:\d|\.\d)/.test(tail)
      || /^(?:元|升(?:\/(?:日|小时|30日))?|天|[%％])[:：]?$/.test(tail)
  })
  const visible = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = view.getComputedStyle(node)
      if (node.hasAttribute('hidden') || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
      if (node === root) break
    }
    return element.getClientRects().length > 0 || view.getComputedStyle(element).display === 'contents'
  }
  const textOf = (element: Element) => element instanceof view.HTMLElement ? element.innerText ?? element.textContent ?? '' : element.textContent ?? ''
  const expectedValue = normalize(input.value).replace(/^\+/, '')
  // Match the whole signed number: a positive expectation must not match the
  // digits within a negative quantity, including a Unicode mathematical minus.
  const valueSource = '(?<![\\d.+-])' + (expectedValue.startsWith('-') ? '' : '\\+?')
    + escape(expectedValue) + (expectedValue.includes('.') ? '' : '(?:\\.0+)?') + '(?![\\d.])'
  const valuePattern = new RegExp(valueSource)
  // A shared reduction row can contain both liters and yuan. Keep the observed
  // number paired with its own unit rather than borrowing the row's other unit.
  const currencyPrefix = /元|¥|￥/.test(input.unitPattern) ? '|[¥￥]' + valueSource : ''
  const quantityPattern = new RegExp('(?:' + valueSource + '(?:' + input.unitPattern + ')|(?:'
    + input.unitPattern + ')[）)][:：]?' + valueSource + currencyPrefix + ')')
  const cards = new Map<Element, { text: string; valueMatched: boolean; unitMatched: boolean }>()
  const walker = root.ownerDocument.createTreeWalker(root, view.NodeFilter.SHOW_TEXT)
  let labelFound = false, ambiguous = false
  while (walker.nextNode()) {
    const text = walker.currentNode, parent = text.parentElement
    const labelText = normalize(text.nodeValue ?? '')
    if (!parent || !visible(parent) || !labelsIn(labelText).has(input.labelPattern) || !hasMetricLabel(labelText)) continue
    labelFound = true
    for (let card: Element | null = parent; card && root.contains(card) && !['BODY', 'HTML'].includes(card.tagName); card = card.parentElement) {
      if (!visible(card)) continue
      const actualText = textOf(card), normalized = normalize(actualText), labels = labelsIn(normalized)
      // Stop before a neighbouring metric can supply this label's value.
      if ([...labels].some(label => label !== input.labelPattern)) { ambiguous = true; break }
      const valueText = normalized.replace(new RegExp(input.labelPattern, 'g'), '')
      if (!/\d/.test(valueText.replace(/\/\d+(?:日|天|月|年)/g, ''))) continue
      // A shared reduction statement may have a liters-only card and a separate
      // liters/yuan sentence. Select rows declaring this unit before checking
      // its number; an explicit wrong number/unit never borrows a neighbour.
      if (input.sharedRow && !new RegExp(input.unitPattern).test(valueText)) continue
      // Pick the closest numeric field BEFORE checking its expected value.
      // A wrong value must not make the search climb into another card.
      cards.set(card, { text: actualText, valueMatched: valuePattern.test(valueText), unitMatched: quantityPattern.test(valueText) })
      break
    }
  }
  const observations = [...cards.values()]
  const matched = observations.length > 0 && observations.every(card => card.valueMatched && card.unitMatched)
  return { matched, reason: matched ? 'matched' : observations.some(card => !card.valueMatched) ? 'value-mismatch'
    : observations.some(card => !card.unitMatched) ? 'unit-mismatch' : ambiguous ? 'multiple-metrics-in-container' : labelFound ? 'value-not-found' : 'label-not-found', cards: observations }
}
