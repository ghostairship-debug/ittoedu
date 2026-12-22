import { nanoid } from 'nanoid'
import { textTarget } from '../../core/v2/guolingLinkageTargets'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { HtmlSourceAddress } from '../../shared/html/sourceEditCommands'

export type GlxTargetField = { key: string; value: string; numeric: boolean; element?: HtmlSourceAddress }

/** Both selection directions use the same ordinary HTML id. Nothing is committed before confirmation. */
export function stageReading(path: string, source: string, element: HtmlSourceAddress, existing?: string) {
  const targetField = existing || 'reading-' + nanoid(8)
  const prepared = !existing && applyHtmlSourceEdit(source, { type: 'attributes', target: element, patch: { id: targetField } })
  if (prepared && !prepared.ok) throw new Error(prepared.message)
  const staged = prepared ? { before: source, after: prepared.source } : undefined
  textTarget(path, targetField, staged?.after ?? source)
  return { targetPath: path, targetField, staged }
}

export function htmlReadingFields(source: string, svg = false): GlxTargetField[] {
  const nodes = inspectHtmlSource(source)
  const counts = new Map<string, number>()
  for (const { attributes: { id } } of flattenHtmlSourceNodes(nodes.roots)) if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  const fields: GlxTargetField[] = []
  function visit(node: HtmlSourceNode) {
    if (node.kind !== 'element' || /^(template|iframe|noscript|noembed|xmp|plaintext)$/i.test(node.name)) return
    if (svg && /^(defs|marker|symbol|mask|clipPath|pattern|foreignObject)$/i.test(node.name)) return
    const child = node.children[0], id = node.attributes.id
    if ((!svg || /^(text|tspan)$/.test(node.name)) && node.address && child?.kind === 'text' &&
        node.children.length === 1 && child.value && (!id || counts.get(id) === 1)) {
      fields.push({ key: id || ' ' + node.key, value: child.value, numeric: false, element: id ? undefined : node.address })
    } else node.children.forEach(visit)
  }
  nodes.roots.forEach(visit)
  return fields.sort((a, b) => Number(!!a.element) - Number(!!b.element))
}
