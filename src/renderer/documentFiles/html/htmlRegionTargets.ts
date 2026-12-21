import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { applyElementDragToSource, proveHitTransformChain } from '../../../shared/html/v2/directEditFacade'
import { parseHtmlStartTag } from '../../../shared/html/htmlSourceScanner'
import type { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import type { HtmlPreviewController } from './htmlPreviewController'
import { splitCssAxes } from '../../../shared/html/preview/authoringDom'
import { invertMatrix, transformVector } from '../../../shared/affineGeometry'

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
  const probes = await owner.broker.inspect(local, ancestors, ancestors)
  if (owners.get(frame) !== owner) return []
  return probes.map(probe => ({ probe, node: resolveHtmlProbe(owner.analysis, probe) }))
}

/** The host chooses the exact static source range. The page supplies only the
 * live local axes and the transient preview key for the object under the drag. */
export async function beginElementDrag(frame: HTMLIFrameElement, start: Point, selected?: HtmlSourceNode) {
  const owner = owners.get(frame)
  if (!owner) return
  const hits = await inspectHtmlAt(frame, [start], true)
  const explicit = selected && hits.find(hit => hit.node === selected && hit.probe.drag)
  // Keep a control and its hit area together even if the paint is a label or
  // SVG icon. An explicitly picked layer always wins over this default.
  const picked = explicit ?? (hits[0]?.probe.dynamic ? undefined
    : hits.find(hit => !hit.probe.behind && hit.probe.drag && (hit.node?.name === 'button' || hit.node?.name === 'a' || hit.node?.attributes.role === 'button'))
      ?? hits.find(hit => !hit.probe.behind && hit.node?.name === 'g' && hit.probe.path.some(step => step.name === 'svg'))
      ?? hits[0])
  if (!picked?.node || !picked.probe.drag) return
  const { node, probe } = picked
  const { authorKey, parentToViewport } = picked.probe.drag
  const inverse = invertMatrix(parentToViewport)
  const inline = document.createElement('span').style
  inline.cssText = node.attributes.style ?? ''
  const computed = probe.styles.find(([name]) => name === 'translate')?.[1] ?? 'none'
  const selector = probeSelector(probe)
  const options = { computedTranslate: computed, computedDisplay: probe.styles.find(([name]) => name === 'display')?.[1] }
  const source = owner.analysis.source
  const proof = proveHitTransformChain(source, selector, options)
  const needsHit = probe.receiver || ['button', 'a', 'input', 'select', 'textarea', 'summary', 'canvas', 'g'].includes(node.name)
    || node.attributes.role === 'button'
  // Preserve relative units from inline CSS. Where an author override exists,
  // the committed source absorbs the visible offset as the old override exits.
  const base = inline.translate && !node.attributes['data-cw-author-key'] && !/^(initial|inherit|unset|revert(-layer)?)$/.test(inline.translate)
    ? inline.translate : computed
  const axes = !base || base === 'none' ? [] : splitCssAxes(base)
  const offset = (value: string | undefined, delta: number) =>
    value ? `calc(${value} + ${delta}px)` : `${delta}px`
  return {
    node, probe, hitSync: proof,
    preview(delta: Point) {
      const { x, y } = transformVector(inverse, delta)
      owner.broker.previewGeometry(authorKey, { translateX: x, translateY: y })
    },
    clear() { owner.broker.previewGeometry(authorKey, null) },
    style(delta: Point): Record<string, string> {
      const { x, y } = transformVector(inverse, delta)
      const css = document.createElement('span').style
      // A purely visual item can move without claiming click synchronization.
      // Known split hit boxes and unproved controls need a source edit.
      if (!proof.provable && (needsHit || proof.category !== 'unproven')) throw new Error(proof.reason)
      if (proof.provable) {
        if (proof.start !== node.address?.from) throw new Error('拖动目标已变化，请重新拾取。')
        const result = applyElementDragToSource(source, selector, { dx: x, dy: y }, options)
        if (!result.applied) throw new Error(result.reason)
        const tag = parseHtmlStartTag(result.source, proof.start)
        css.cssText = tag?.attributes.find(attr => attr.name === 'style')?.decodedValue ?? ''
        if (!css.translate) throw new Error('无法保留元素原有位移，请在源码中调整。')
        return { translate: css.translate + (proof.important ? ' !important' : ''),
          ...(proof.inlineBox && { display: 'inline-block' }) }
      }
      css.translate = [offset(axes[0], x), offset(axes[1], y), ...axes.slice(2)].join(' ')
      if (!css.translate) throw new Error('无法保留元素原有位移，请在源码中调整。')
      return { translate: css.translate + (inline.getPropertyPriority('translate') ? ' !important' : '') }
    },
  }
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
