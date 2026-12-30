import { EditorView } from '@codemirror/view'
import type { VisualRegion } from '../../../shared/workbench/visualRegion'
import { prepareHtmlRegion } from '../../documentFiles/html/htmlRegionTargets'
import { mediaRegionTarget, type MediaRegionTarget } from '../../documentFiles/media/mediaRegionTarget'
import { regionShapeId } from '../../documentFiles/office/pptxRegionShapes'
import { intersection, maskBounds, maskSamples, type Box, type Mask } from './regionGeometry'
import { flowTargets, glxTargets, prepareRegionTargets as prepareGlxTargets, surfaceTarget, type GlxTarget } from './glxRegionTargets'
export { releaseRegionTargets } from './glxRegionTargets'

type Candidate = VisualRegion['candidates'][number]
interface Anchor { bounds: Box; visible: Box; candidate: Candidate; frame?: HTMLIFrameElement
  html?: Awaited<ReturnType<typeof prepareHtmlRegion>>; media?: MediaRegionTarget; glx?: GlxTarget; historical?: boolean }

export async function prepareRegionTargets(anchors: readonly Anchor[]) {
  await Promise.all([prepareGlxTargets(anchors), ...anchors.filter(anchor => anchor.frame).map(async anchor => {
    anchor.html = await prepareHtmlRegion(anchor.frame!).catch(() => undefined)
  })])
}

export async function checkHtmlRegionTargets(anchors: readonly Anchor[]) {
  await Promise.all(anchors.filter(anchor => anchor.html).map(async anchor => {
    if (!await anchor.html!.check().catch(() => false)) anchor.html = undefined
  }))
}

function describe(element: Element): Candidate | undefined {
  const attribute = (name: string) => element.getAttribute(name)
  if (attribute('data-block-id')) return { kind: 'block', id: attribute('data-block-id')! }
  if (attribute('data-page-id')) return { kind: 'page', id: attribute('data-page-id')! }
  if (attribute('data-el')) return { kind: 'shape', id: attribute('data-el')! }
  if (attribute('data-word-editing-page')) return { kind: 'page', id: String(Number(attribute('data-word-editing-page')) - 1) }
  if (element.matches('.pptx-editor__surface, .pptx-file-preview__surface'))
    return { kind: 'page', id: 'viewport' }
  if (attribute('data-edit-id')) {
    const id = attribute('data-edit-id')!, shape = regionShapeId(element, id)
    return shape ? { kind: 'shape', id: shape } : { kind: 'editorElement', id }
  }
  if (attribute('data-word-image-index')) return { kind: 'image', id: attribute('data-word-image-index')! }
  if (attribute('data-paragraph-index')) return { kind: 'paragraph', id: attribute('data-paragraph-index')! }
  if (attribute('data-cell')) return { kind: 'cell', id: attribute('data-cell')! }
  if (element instanceof HTMLElement && element.classList.contains('cm-line')) {
    const view = EditorView.findFromDOM(element)
    if (!view) return
    const line = view.state.doc.lineAt(view.posAtDOM(element))
    return { kind: 'code', id: String(line.number), ...(line.from < line.to ? { from: line.from, to: line.to } : {}) }
  }
  if (element instanceof HTMLIFrameElement) return { kind: 'html', id: 'viewport' }
  if (element instanceof HTMLCanvasElement) return { kind: 'canvas', id: element.id || 'canvas' }
  if (element.classList.contains('media-file-editor__page')) return { kind: 'media', id: 'page' }
}

const selector = [
  '.glx-surface-page[data-page-id]', '.glx-surface-block[data-block-id]',
  '.pptx-editor__surface [data-edit-id]', '[data-word-image-index]', '[data-paragraph-index]',
  '.pptx-file-preview__surface [data-el]', '[data-word-editing-page]', '.pptx-editor__surface', '.pptx-file-preview__surface',
  '.office-xlsx-cell-input[data-cell]', '.cm-line', '.html-preview-pane__body > iframe[title="HTML 预览"]',
  '.media-file-editor__page', 'canvas',
].join(',')

/** No document text, field values or DOM serialization. Positions belong to the frozen image. */
export function freezeRegionTargets(root: HTMLElement, viewport: Box): Anchor[] {
  const clips = new Map<Element, Box | undefined>()
  const clipOf = (node: Element | null): Box | undefined => {
    if (!node || node === root) return viewport
    if (clips.has(node)) return clips.get(node)
    const parent = clipOf(node.parentElement), css = getComputedStyle(node)
    const clipsChildren = [css.overflowX, css.overflowY].some(value => value && value !== 'visible')
    const clip = !parent || !clipsChildren ? parent : intersection(parent, node.getBoundingClientRect())
    clips.set(node, clip)
    return clip
  }
  const anchors: Anchor[] = []
  const editor = root.querySelector('.glx-deep') ?? root
  const flow = editor.querySelector('.glx-flow')
  if (flow && !flow.closest('[hidden]') && flow.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false &&
    (flow.querySelector('.glx-flow-field:not([hidden])') || flow.closest('.glx-workspace[data-flow=true]')))
    return flowTargets(flow, viewport)
  for (const node of editor.querySelectorAll(selector)) {
    if (node.closest('[hidden], [data-transparent-target=true]')) continue
    const rect = node.getBoundingClientRect()
    if (!intersection(rect, viewport) || node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) continue
    const clip = clipOf(node.parentElement), visible = clip && intersection(clip, rect)
    if (!visible) continue
    const candidate = describe(node)
    if (!candidate || candidate.id.length > 256) continue
    const local = (rect: Box) => ({ x: rect.x - viewport.x, y: rect.y - viewport.y, width: rect.width, height: rect.height })
    const media = candidate.kind === 'media' ? mediaRegionTarget(node) : undefined
    if (node instanceof HTMLElement && node.closest('.glx-surface-world') && ['page', 'block'].includes(candidate.kind)) {
      const pageId = node.closest<HTMLElement>('.glx-surface-page')?.dataset.pageId
      // Snapshot synchronization once, alongside the screenshot. A stale
      // preview may finish refreshing while the user draws the second stroke.
      const frame = node.querySelector(':scope > .glx-surface-original .glx-live-host iframe.glx-frame')
      const historical = !!frame?.closest('[data-stale=true],[data-syncing=true],[data-awaiting=true]')
      anchors.push({ candidate: { ...candidate, pageId, blockId: node.dataset.blockId, sourcePath: node.dataset.sourcePath },
        bounds: local(rect), visible: local(visible), historical, glx: surfaceTarget(node, viewport) })
      continue
    }
    anchors.push({ candidate, bounds: local(rect), visible: local(visible), ...(node instanceof HTMLIFrameElement ? { frame: node } : {}),
      ...(media ? { media } : {}) })
  }
  return anchors.sort((a, b) => a.bounds.width * a.bounds.height - b.bounds.width * b.bounds.height)
}

function withinObject(crop: Box, object: Box) {
  const clip = intersection(crop, object)!
  const x = Math.floor((clip.x - object.x) * 1000 / object.width), y = Math.floor((clip.y - object.y) * 1000 / object.height)
  return { x, y, width: Math.min(1000 - x, Math.ceil(clip.width * 1000 / object.width)),
    height: Math.min(1000 - y, Math.ceil(clip.height * 1000 / object.height)) }
}

export async function resolveRegionTargets(anchors: readonly Anchor[], viewport: Box, mask: Mask) {
  const candidates: Candidate[] = [], known = new Set<string>()
  const add = (candidate: Candidate) => {
    if (!candidate.id || candidate.id.length > 256 || (candidate.pageId?.length ?? 0) > 256 ||
      (candidate.blockId?.length ?? 0) > 256 || (candidate.fromPage?.length ?? 0) > 256 ||
      (candidate.toPage?.length ?? 0) > 256 || (candidate.sourcePath?.length ?? 0) > 4096) return
    const key = JSON.stringify([candidate.kind, candidate.id, candidate.from, candidate.to,
      candidate.pageId, candidate.blockId, candidate.sourcePath, candidate.fromPage, candidate.toPage])
    if (known.has(key)) return
    known.add(key); candidates.push(candidate)
  }
  const { historical, candidates: glxCandidates } = await glxTargets(anchors, mask)
  for (const item of glxCandidates) add(item)
  for (const { candidate, frame, html, bounds, visible, glx } of anchors) {
    if (glx) continue
    if (candidates.length > 32) break
    const selected = maskBounds(mask, visible)
    if (!selected) continue
    if (frame?.isConnected && html) {
      const rect = frame.getBoundingClientRect()
      if (Math.abs(rect.x - viewport.x - bounds.x) < 1 && Math.abs(rect.y - viewport.y - bounds.y) < 1
        && rect.width === bounds.width && rect.height === bounds.height) {
        const points = maskSamples(mask, visible).map(point => ({ x: point.x + viewport.x, y: point.y + viewport.y }))
        const hits = await html.inspect(points).catch(() => [])
        for (const { selector, from, to } of hits) {
          if (!selector) continue
          add({ kind: 'html', id: selector.length <= 256 ? selector : '…' + selector.slice(-255),
            ...(from !== undefined && to !== undefined && from < to ? { from, to } : {}) })
        }
      }
    }
    add({ ...candidate, ...(['html', 'media', 'canvas', 'block', 'shape', 'page'].includes(candidate.kind)
      ? { cropPermille: withinObject(selected, bounds) } : {}) })
  }
  // Preserve the screenshot and its labels but do not attach the current
  // document revision to an older preview or turn it into a text locator.
  return { candidates: candidates.slice(0, 32), ...(candidates.length > 32 ? { truncated: true } : {}),
    ...(historical && { revision: undefined }) }
}
