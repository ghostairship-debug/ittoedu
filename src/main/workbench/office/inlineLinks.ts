import { NS, replaceTextRange, textOf } from './officePackage'

/** Keep intact link XML (including styles and destinations) and rewrite
 * only the gaps. Same-named or overlapping labels cannot identify a move. */
export function rewriteAroundLinks(runs: Element[], namespace: string, text: string,
  linked: (run: Element) => boolean, editGap: (group: Element, value: string) => void): boolean {
  const links = runs.filter(linked)
  if (!links.length) return false
  const original = runs.map(run => textOf(run, namespace)).join('')
  const labels = links.map(run => {
    const label = textOf(run, namespace)
    return { run, label, at: text.indexOf(label) }
  }).sort((a, b) => a.at - b.at)
  if (labels.some(({ label, at }, i) => !label || at < 0 || at !== text.lastIndexOf(label)
    || original.indexOf(label) !== original.lastIndexOf(label)
    || i > 0 && at < labels[i - 1].at + labels[i - 1].label.length)) return false

  const parent = runs[0].parentNode!, before = runs.at(-1)!.nextSibling
  // PptxGenJS can place a:pPr before every run. Never cross fields,
  // bookmarks or other unselected objects.
  let next = 0
  for (let node: ChildNode | null = runs[0]; node && node !== before; node = node.nextSibling) {
    if (node.nodeType !== 1) continue
    const element = node as Element
    if (element.namespaceURI === namespace && element.localName === 'pPr') continue
    if (element !== runs[next++]) return false
  }
  if (next !== runs.length) return false
  let first = 0, start = 0
  for (let i = 0; i <= links.length; i++) {
    const end = i < links.length ? runs.indexOf(links[i], first) : runs.length
    const gap = text.slice(start, labels[i]?.at)
    const group = runs[0].ownerDocument.createElementNS(namespace, namespace === NS.word ? 'w:p' : 'a:p')
    for (const run of runs.slice(first, end)) group.appendChild(run)
    if (gap !== textOf(group, namespace)) {
      if (group.firstChild) editGap(group, gap)
      else replaceTextRange(group, namespace, 0, 0, gap)
    }
    while (group.firstChild) parent.insertBefore(group.firstChild, before)
    if (i < links.length) {
      parent.insertBefore(labels[i].run, before)
      start = labels[i].at + labels[i].label.length
    }
    first = end + 1
  }
  return true
}
