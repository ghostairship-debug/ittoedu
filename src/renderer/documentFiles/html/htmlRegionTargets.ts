import type { HtmlElementProbe } from '../../../shared/workbench/htmlPreview'
import { resolveHtmlProbe } from '../../../shared/html/htmlSourceClues'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import { applyElementDragToSource, proveHitTransformChain } from '../../../shared/html/v2/directEditFacade'
import { dragStylePatch, visualTranslation } from '../../../shared/html/v2/dragHitSync'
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
export { resolveHtmlProbe }

// HtmlPreviewPane only publishes a revision while the displayed page is readable.
export function htmlPreviewSource(frame: HTMLIFrameElement) {
  const { documentId, epoch, revision, linkedSourceVersion } = frame.dataset
  if (!documentId || !epoch || revision === undefined) return
  return { documentId, epoch, revision: Number(revision), linkedSourceVersion, film: owners.get(frame)?.broker.readFilm(),
    current: () => frame.dataset.documentId === documentId && frame.dataset.epoch === epoch
      && frame.dataset.revision === revision && frame.dataset.linkedSourceVersion === linkedSourceVersion }
}

/** Only a mounted, up-to-date document preview participates. Other iframes are opaque. */
export function registerHtmlInspection(frame: HTMLIFrameElement, owner: Owner) {
  owners.set(frame, owner)
  return () => { if (owners.get(frame) === owner) owners.delete(frame) }
}

export function probeLabel(probe: HtmlElementProbe) {
  const last = probe.path.at(-1)!
  return last.name + (last.id ? '#' + last.id : last.classes ? '.' + last.classes.trim().split(/\s+/).slice(0, 2).join('.') : '')
}

export function probeSelector(probe: HtmlElementProbe) {
  return probe.path.map(step => step.name + ':nth-child(' + (step.index + 1) + ')').join(' > ')
}

export function htmlViewportPoints(frame: HTMLIFrameElement, points: Point[]) {
  const box = frame.getBoundingClientRect()
  if (!box.width || !box.height || !frame.clientWidth || !frame.clientHeight) return []
  const sx = frame.offsetWidth / box.width, sy = frame.offsetHeight / box.height
  return points.map(({ x, y }) => ({ x: (x - box.left) * sx - frame.clientLeft, y: (y - box.top) * sy - frame.clientTop }))
    .filter(p => p.x >= 0 && p.y >= 0 && p.x < frame.clientWidth && p.y < frame.clientHeight)
}
export async function inspectHtmlAt(frame: HTMLIFrameElement, points: Point[], ancestors: boolean, regionPhoto?: string) {
  const owner = owners.get(frame)
  if (!owner) return []
  const local = htmlViewportPoints(frame, points)
  if (!local.length) return []
  const probes = await owner.broker.inspect(local, ancestors, ancestors, regionPhoto)
  if (owners.get(frame) !== owner) return []
  return probes.map(probe => ({ probe, node: resolveHtmlProbe(owner.analysis, probe) }))
}

/** One read-only observation. Keep the instance path from that same probe
 * instead of asking the (possibly animated) inspector for a second hit. */
export async function inspectHtmlCitation(frame: HTMLIFrameElement, point: Point) {
  const owner = owners.get(frame)
  if (!owner) return
  const [hit] = await inspectHtmlAt(frame, [point], false)
  if (!hit || owners.get(frame) !== owner) return
  const { probe, node } = hit, { path, output, mediaTime } = probe
  const last = path.at(-1)!
  const container = path.slice(0, -1).findLastIndex(step => !!step.id)
  const parent = node && container > 1 ? resolveHtmlProbe(owner.analysis,
    { ...probe, path: path.slice(0, container + 1), directText: '' }) : undefined
  const steps = path.map(step => step.name + (step.id ? '#' + step.id :
    (step.classes ? '.' + step.classes.split(/\s+/).join('.') : '') + ':nth-child(' + (step.index + 1) + ')'))
  const selector = steps.slice(2).join(' > ') || last.name
  return {
    selector, address: node?.address, canvas: last.name === 'canvas',
    container: parent?.address && { selector: steps[container], address: parent.address },
    output, mediaTime,
  }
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
  const { authorKey, parentToViewport, basis } = picked.probe.drag
  const inverse = invertMatrix(parentToViewport)
  const inline = document.createElement('span').style
  inline.cssText = node.attributes.style ?? ''
  const computed = probe.styles.find(([name]) => name === 'translate')?.[1] ?? 'none'
  const selector = probeSelector(probe)
  const options = { computedTranslate: computed, computedDisplay: probe.styles.find(([name]) => name === 'display')?.[1], basis }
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
        return result.patch
      }
      if (basis && node.address) {
        const visual = visualTranslation(source, node.address.from, options)
        if (visual?.provable) return dragStylePatch(visual, x, y, basis)
      }
      css.translate = [offset(axes[0], x), offset(axes[1], y), ...axes.slice(2)].join(' ')
      if (!css.translate) throw new Error('无法保留元素原有位移，请在源码中调整。')
      return { translate: css.translate + (inline.getPropertyPriority('translate') ? ' !important' : '') }
    },
  }
}

export async function prepareHtmlRegion(frame: HTMLIFrameElement) {
  const owner = owners.get(frame)
  if (!owner) return
  const regionPhoto = await owner.broker.prepareRegion()
  if (regionPhoto) return {
    check: async () => owners.get(frame) === owner && owner.broker.checkRegion(regionPhoto),
    inspect: (points: Point[]) => owners.get(frame) === owner
      ? inspectHtmlPreview(frame, points, regionPhoto) : Promise.resolve([]),
  }
}

export async function inspectHtmlPreview(frame: HTMLIFrameElement, points: Point[], regionPhoto?: string): Promise<Array<{
  label: string; selector?: string; from?: number; to?: number; authorKey?: string; field?: 'text' | 'src'
}>> {
  return (await inspectHtmlAt(frame, points, false, regionPhoto)).map(({ probe, node }) => ({
    label: [probeLabel(probe), probe.directText].filter(Boolean).join(' · ').slice(0, 160),
    selector: probeSelector(probe),
    ...(node?.address ? { from: node.address.from, to: node.address.to } : {}),
  }))
}
