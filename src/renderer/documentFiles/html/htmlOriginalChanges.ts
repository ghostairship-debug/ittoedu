import { inspectHtmlSource, type HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { prepareHtmlSourceEdit } from '../../../shared/html/htmlSourceEdits'
import type { HtmlSourceEditLeafCommand } from '../../../shared/html/sourceEditCommands'
import { inlineDragProperties, visualTranslation } from '../../../shared/html/v2/dragHitSync'
import { patchCompositionInlineStyle } from '../../../shared/composition/inlineStyle'

export type HtmlOriginalChange = {
  field: '文字' | 'X' | 'Y'
  label: string
  before: string
  after: string
  command: HtmlSourceEditLeafCommand
}

function positionChanges(old: HtmlSourceNode, node: HtmlSourceNode, before: string, source: string, label: string) {
  const changes: HtmlOriginalChange[] = []
  if (!old.address || !node.address || old.attributes.style === node.attributes.style) return changes
  const a = inlineDragProperties(old.attributes.style), b = inlineDragProperties(node.attributes.style)
  const move = a.get('translate') !== b.get('translate')
  // The original translation may be in a matching CSS rule, not on the tag.
  const prior = move ? visualTranslation(before, old.address.from) : undefined
  const live = move ? visualTranslation(source, node.address.from) : undefined
  for (const axis of [0, 1] as const) {
    const patch: Record<string, string | null> = {}
    const from: string[] = [], to: string[] = []
    // Opposing pins keep the size of a stretched box. Restore the pair together.
    for (const side of axis ? ['top', 'bottom'] : ['left', 'right']) {
      if (a.get(side) === b.get(side)) continue
      patch[side] = a.get(side) ?? null
      from.push(side + ' ' + (a.get(side) ?? '沿用样式表'))
      to.push(side + ' ' + (b.get(side) ?? '沿用样式表'))
    }
    if (prior?.provable && live?.provable) {
      const original = prior.axes[axis] ?? '0px', current = live.axes[axis] ?? '0px'
      if (original !== current) {
        const axes = [live.axes[0] ?? '0px', live.axes[1] ?? '0px', ...live.axes.slice(2)]
        axes[axis] = original
        const remaining = axes[1 - axis] !== (prior.axes[1 - axis] ?? '0px') || axes[2] !== prior.axes[2]
        patch.translate = remaining ? axes.join(' ') + (live.important ? ' !important' : '') : a.get('translate') ?? null
        from.push('位移 ' + original)
        to.push('位移 ' + current)
      }
    }
    if (!from.length) continue
    const remove = old.attributes.style === undefined &&
      !patchCompositionInlineStyle(node.attributes.style ?? '', patch).trim()
    changes.push({ field: axis ? 'Y' : 'X', label, before: from.join('，'), after: to.join('，'),
      command: remove ? { type: 'attributes', target: node.address, patch: { style: null } }
        : { type: 'style', target: node.address, patch } })
  }
  return changes
}

function identity(node: HtmlSourceNode) {
  const { style: _, ...attributes } = node.attributes
  return JSON.stringify([node.name, Object.entries(attributes).sort()])
}

function group(nodes: HtmlSourceNode[]) {
  const matches = new Map<string, HtmlSourceNode[]>()
  for (const node of nodes) {
    const key = identity(node)
    const list = matches.get(key)
    if (list) list.push(node)
    else matches.set(key, [node])
  }
  return matches
}

// A page split can leave one of several otherwise identical sections. Only
// pair it by its own unchanged heading when that heading identifies exactly
// one section on both sides. The body text is never used as an identifier.
function sectionsByHeading(nodes: HtmlSourceNode[], source: string) {
  const index = new Map<string, HtmlSourceNode | undefined>()
  for (const section of nodes) {
    const heading = section.children.find(child => /^h[1-6]$/.test(child.name))
    if (!heading?.address || !heading.children.some(child => child.kind === 'text')) continue
    const key = source.slice(heading.address.from, heading.address.to)
    index.set(key, index.has(key) ? undefined : section)
  }
  return index
}

/** Pair children within the same parent. No search by displayed words, and
 * no transfer of a changed slot between indistinguishable siblings. */
export function htmlOriginalChanges(before: string, source: string) {
  const changes: HtmlOriginalChange[] = []
  if (before === source) return changes
  function compare(left: HtmlSourceNode[], right: HtmlSourceNode[], parent: string) {
    const a = group(left), b = group(right)
    const sameSlots = left.length === right.length && left.every((n, i) => identity(n) === identity(right[i]))
    for (const [key, current] of b) {
      const previous = a.get(key)
      if (!previous) continue
      if (previous.length !== current.length && /^(section|article)$/.test(current[0].name)) {
        const originals = sectionsByHeading(previous, before)
        for (const [title, section] of sectionsByHeading(current, source)) {
          const old = originals.get(title)
          if (section && old) compare([old], [section], parent)
        }
        continue
      }
      if (previous.length !== current.length) continue
      if (current[0].kind === 'text') {
        if (!sameSlots) continue
        current.forEach((node, i) => {
          const old = previous[i].value
          if (node.address && old !== undefined && node.value !== undefined && node.value !== old) {
            changes.push({ field: '文字', label: parent, before: old, after: node.value,
              command: { type: 'text', target: node.address, text: old } })
          }
        })
        continue
      }
      const changed = current.map((node, index) => ({ node, old: previous[index] })).filter(({ node, old }) =>
        !node.address || !old.address || source.slice(node.address.from, node.address.to) !== before.slice(old.address.from, old.address.to))
      if (changed.length !== 1 || current.length > 1 && !sameSlots) continue
      const [{ node, old }] = changed
      if (node.kind !== 'element' || /^(head|template|noscript|iframe)$/.test(node.name)) continue
      const attr = node.attributes
      const name = attr.id ? '#' + attr.id : attr['data-key'] || attr['aria-label'] || attr.class
      const label = node.name + (name ? ' ' + name : '') + (current.length > 1 ? ' ' + (current.indexOf(node) + 1) : '')
      const place = [parent.split(' › ').at(-1), label].filter(Boolean).join(' › ')
      changes.push(...positionChanges(old, node, before, source, place))
      compare(old.children, node.children, node.name === 'html' || node.name === 'body' ? '' : place)
    }
  }
  compare(inspectHtmlSource(before).roots, inspectHtmlSource(source).roots, '')
  return changes.sort((a, b) => a.command.target.from - b.command.target.from)
}

export function restoreHtmlOriginal(source: string, change: HtmlOriginalChange) {
  const edit = prepareHtmlSourceEdit(source, change.command)
  if (!edit.ok) throw new Error(edit.message)
  return edit.source
}
