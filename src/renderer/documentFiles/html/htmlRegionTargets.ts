import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlPreviewController } from './htmlPreviewController'

type Point = { x: number; y: number }
interface Owner {
  broker: HtmlPreviewController
  analysis: HtmlSourceAnalysis
}
const owners = new WeakMap<HTMLIFrameElement, Owner>()
// A deleted sibling can put a visually identical neighbour at the original path.
// Index the immutable source once per sibling set, shared by all region samples.
const sourceSiblings = new WeakMap<HtmlSourceNode[], { elements: HtmlSourceNode[]; counts: Map<string, number> }>()

/** Only a mounted, up-to-date document preview participates. Other iframes are opaque. */
export function registerHtmlInspection(frame: HTMLIFrameElement, owner: Owner) {
  owners.set(frame, owner)
  return () => { if (owners.get(frame) === owner) owners.delete(frame) }
}

export function resolveHtmlProbe(analysis: HtmlSourceAnalysis, probe: HtmlElementProbe): HtmlSourceNode | undefined {
  if (probe.dynamic || probe.path[0]?.name !== 'html' || probe.path[1]?.name !== 'body') return
  let children = analysis.structure.roots, node: HtmlSourceNode | undefined
  for (const step of probe.path) {
    let siblings = sourceSiblings.get(children)
    if (!siblings) {
      const counts = new Map<string, number>(), elements = children.filter(child => child.kind !== 'text')
      for (const item of elements) counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
      siblings = { elements, counts }
      sourceSiblings.set(children, siblings)
    }
    if (siblings.counts.get(step.name) !== step.peers) return
    node = siblings.elements[step.index]
    if (!node || node.name !== step.name || node.kind !== 'element' || (node.attributes.id ?? '') !== step.id
      || (node.attributes.class ?? '').trim() !== step.classes) return
    children = node.children
  }
  if (node?.address && !['html', 'body'].includes(node.name)) {
    if (probe.directText && children.find(child => child.kind === 'text')?.value?.trim().slice(0, 160) !== probe.directText) return
    return node
  }
}

export function probeLabel(probe: HtmlElementProbe) {
  const last = probe.path.at(-1)!
  return last.name + (last.id ? '#' + last.id : last.classes ? '.' + last.classes.trim().split(/\s+/).slice(0, 2).join('.') : '')
}

export function probeSelector(probe: HtmlElementProbe) {
  return probe.path.map(step => step.name + ':nth-child(' + (step.index + 1) + ')').join(' > ')
}

export async function inspectHtmlAt(frame: HTMLIFrameElement, points: Point[], ancestors: boolean) {
  const owner = owners.get(frame)
  if (!owner) return []
  const box = frame.getBoundingClientRect()
  if (!box.width || !box.height || !frame.clientWidth || !frame.clientHeight) return []
  const sx = frame.offsetWidth / box.width, sy = frame.offsetHeight / box.height
  const local = points.map(({ x, y }) => ({ x: (x - box.left) * sx - frame.clientLeft, y: (y - box.top) * sy - frame.clientTop }))
    .filter(p => p.x >= 0 && p.y >= 0 && p.x < frame.clientWidth && p.y < frame.clientHeight)
  const probes = await owner.broker.inspect(local, ancestors)
  if (owners.get(frame) !== owner) return []
  return probes.map(probe => ({ probe, node: resolveHtmlProbe(owner.analysis, probe) }))
}

export async function inspectHtmlPreview(frame: HTMLIFrameElement, points: Point[]): Promise<Array<{
  label: string; selector?: string; from?: number; to?: number; authorKey?: string; field?: 'text' | 'src'
}>> {
  return (await inspectHtmlAt(frame, points, false)).map(({ probe, node }) => ({
    label: [probeLabel(probe), probe.directText].filter(Boolean).join(' · ').slice(0, 160),
    selector: probeSelector(probe),
    ...(node?.address ? { from: node.address.from, to: node.address.to } : {}),
  }))
}
