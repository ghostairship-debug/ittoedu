import type { VisualRegion } from '../../../shared/workbench/visualRegion'
import type { ProjectData } from '../../../core/v2/guolingProject'
import { canWriteFrame, effectiveTextField, type GlxInlineHit } from '../../glx/glxInlineTarget'
import { programArea } from '../../glx/glxProgramPoint'
import { liveFrameSource } from '../../glx/GlxLiveFrame'
import { editorHit, type EditorHit } from '../../glx/glxSourceEditing'
import { surfacePointProjection } from '../../glx/glxSurfaceGeometry'
import { imagePaintProbe } from '../../glx/glxSurfaceImages'
import { intersection, maskBounds, maskSamples, type Box, type Mask, type Point } from './regionGeometry'

type Candidate = VisualRegion['candidates'][number]
type Photo = {
  frame: HTMLIFrameElement
  source: NonNullable<ReturnType<typeof liveFrameSource>>
  token: number
  ready?: boolean
  current(): boolean
}
export type GlxTarget = {
  z: number
  local?: (p: Point) => Point
  painted?: (x: number, y: number) => boolean
  photo?: Photo
  stroke?: (mask: Mask, clip: Box, visible: (p: Point) => boolean) => boolean
}
type Anchor = { bounds: Box; visible: Box; candidate: Candidate; glx?: GlxTarget; historical?: boolean }
let serial = 0

/** The screen is sampled in one batch per frame. An acknowledged patch,
 * different placement or scroll/input between photo and hit cancels that batch. */
function ask(photo: Photo, action: 'start' | 'probe', points?: Point[]) {
  const target = photo.frame.contentWindow, request = ++serial
  return new Promise<unknown[] | undefined>(resolve => {
    const done = (hits?: unknown[]) => {
      window.removeEventListener('message', receive)
      window.clearTimeout(timer)
      resolve(hits)
    }
    function receive({ source, data }: MessageEvent) {
      if (source !== target || data?.type !== 'glx.edit.region.result' || data.request !== request) return
      done(photo.current() && Array.isArray(data.hits) ? data.hits : undefined)
    }
    const timer = window.setTimeout(done, 900)
    if (!target || !photo.current()) return done()
    window.addEventListener('message', receive)
    target.postMessage({ type: 'glx.edit.region', action, token: photo.token, request, points }, '*')
  })
}

export async function prepareRegionTargets(anchors: readonly Anchor[]) {
  await Promise.all(anchors.map(async ({ glx }) => {
    const photo = glx?.photo
    if (photo) photo.ready = !!await ask(photo, 'start')
  }))
}

export function releaseRegionTargets(anchors: readonly Anchor[]) {
  for (const { glx } of anchors) {
    const photo = glx?.photo
    if (!photo) continue
    photo.ready = false
    photo.frame.contentWindow?.postMessage({ type: 'glx.edit.region', action: 'release', token: photo.token }, '*')
  }
}

function frameView(frame: HTMLIFrameElement) {
  const owner = frame.closest<HTMLElement>('.glx-workspace')?.dataset
  const world = frame.closest<HTMLElement>('.glx-surface-world')
  const block = frame.closest<HTMLElement>('.glx-surface-block')
  const r = frame.getBoundingClientRect()
  return [owner?.documentId, owner?.revision, owner?.activePage, owner?.stateId, owner?.flow, owner?.active,
    world?.style.transform, block?.dataset.blockId, block?.style.transform, frame.title, r.x, r.y, r.width, r.height]
}
function photograph(node: Element) {
  const frame = node.querySelector<HTMLIFrameElement>(':scope > .glx-surface-original .glx-live-host iframe.glx-frame')
  if (!frame || !canWriteFrame(frame)) return
  const source = liveFrameSource(frame)
  const revision = frame.closest<HTMLElement>('.glx-workspace')?.dataset.revision
  if (!source || revision && Number(revision) !== source.revision) return
  const view = frameView(frame)
  return { frame, source, token: ++serial, current: () => {
    if (liveFrameSource(frame) !== source || !canWriteFrame(frame)) return false
    return frameView(frame).every((v, i) => v === view[i])
  } }
}

export function surfaceTarget(node: HTMLElement, viewport: Box): GlxTarget {
  const photo = photograph(node)
  const project = surfacePointProjection(photo?.frame ?? node)
  return { z: Number(node.style.zIndex || 0), photo, painted: imagePaintProbe(node),
    local: p => project({ clientX: p.x + viewport.x, clientY: p.y + viewport.y }) }
}

// Freeze the painted SVG path itself. Bounding boxes include unrelated nodes,
// and the wider invisible pointer stroke is not part of the picture.
function flowStroke(node: SVGPathElement, viewport: Box): GlxTarget['stroke'] {
  const transform = node.getScreenCTM?.()
  if (!transform || typeof Path2D === 'undefined') return
  const path = new Path2D(node.getAttribute('d') ?? '')
  const width = Number(node.getAttribute('stroke-width')) || 2
  const dashed = node.closest('[data-observed=true],[data-disabled=true]')
  return (mask, clip, visible) => {
    const layer = document.createElement('canvas')
    const x = Math.floor(clip.x), y = Math.floor(clip.y)
    layer.width = Math.ceil(clip.x + clip.width) - x
    layer.height = Math.ceil(clip.y + clip.height) - y
    const ctx = layer.getContext('2d')
    if (!ctx) return false
    ctx.translate(-x - viewport.x, -y - viewport.y)
    ctx.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f)
    ctx.lineWidth = width
    if (dashed) ctx.setLineDash([5, 4])
    ctx.stroke(path)
    const rgba = ctx.getImageData(0, 0, layer.width, layer.height).data
    for (let j = 0; j < layer.height; j++) for (let i = 0; i < layer.width; i++) {
      if (rgba[(j * layer.width + i) * 4 + 3] && mask.rgba[((j + y - mask.crop.y) * mask.crop.width + x + i - mask.crop.x) * 4 + 3]
        && visible({ x: x + i + .5, y: y + j + .5 })) return true
    }
    return false
  }
}

export function flowTargets(editor: Element, viewport: Box): Anchor[] {
  const result: Anchor[] = []
  const world = editor.querySelector('.glx-flow-field:not([hidden]) .glx-flow-world')
  if (!world) return result
  for (const el of world.querySelectorAll<HTMLElement | SVGPathElement>('[data-flow-page],.glx-flow-caption,.glx-flow-route [data-end],g[data-edge] path:last-of-type')) {
    const node = el.closest<HTMLElement | SVGGElement>('[data-flow-page],[data-edge]')!
    const { flowPage, sourcePath, edge, from, to, observed } = node.dataset
    const line = el.localName === 'path'
    const stroke = line ? flowStroke(el as SVGPathElement, viewport) : undefined
    if (line && !stroke) continue
    const r = el.getBoundingClientRect(), pad = line ? 4 : 0
    const bounds = { x: r.x - viewport.x - pad, y: r.y - viewport.y - pad, width: r.width + 2 * pad, height: r.height + 2 * pad }
    const visible = intersection(bounds, { ...viewport, x: 0, y: 0 })
    if (!visible) continue
    if (flowPage) {
      result.push({ bounds, visible, glx: { z: 1 },
        candidate: { kind: 'page', id: flowPage, pageId: flowPage, sourcePath, role: 'hit' } })
    } else if (from && to && edge) {
      const trail = observed === 'true' || edge === 'trail'
      result.push({ bounds, visible, glx: { z: line ? 0 : 2, stroke }, candidate: {
        kind: 'relation', id: trail ? '本次经过' : edge, fromPage: from, toPage: to,
        observed: trail, role: trail ? 'candidate' : 'hit',
      } })
    }
  }
  return result
}

/** A visual address is a read hint. Use the same field proof as direct editing,
 * never infer a row from a matching string or a program's painted pixels. */
export function glxFieldReference(files: ProjectData['files'], path: string, hit: EditorHit,
  confirmed?: GlxInlineHit['confirmedField']) {
  const html = files[path]
  if (typeof html !== 'string' || programArea(hit)) return
  try {
    let selected = confirmed
    if (!selected && hit.text) {
      const resolved = effectiveTextField(path, html, files, hit)
      if (resolved.field) selected = { ...resolved.field, path: resolved.path, record: resolved.record, key: resolved.key }
    }
    if (!selected) return
    const { path: sourcePath, from, to, record, key } = selected
    const source = files[sourcePath]
    if (typeof source !== 'string' || from < 0 || from >= to || to > source.length) return
    return { sourcePath, from, to, ...(record && record.length <= 256 && { record }), ...(key && key.length <= 256 && { key }) }
  } catch { /* An unresolvable source does not prevent a visual reference. */ }
}

function htmlTarget(photo: Photo, { candidate: base, historical }: Anchor, hit: EditorHit, style: Candidate['style']): Candidate | undefined {
  const tag = hit.path.at(-1)
  if (!tag || tag.name === 'html' || tag.name === 'body') return
  const id = tag.id ? '#' + tag.id : hit.path.slice(2).map(s => s.name + ':nth-child(' + (s.index + 1) + ')').join('>')
  const text = (hit.text ?? hit.latex)?.trim().slice(0, 256) || undefined
  const kind = tag.name === 'canvas' ? 'canvas' : tag.name === 'img' ? 'image' :
    tag.name === 'audio' || tag.name === 'video' ? 'media' : hit.path.some(s => s.name === 'svg') ? 'shape' : 'html'
  const candidate: Candidate = { kind, id: id.slice(-256), sourcePath: base.sourcePath, role: 'hit',
    blockId: base.blockId, pageId: base.pageId, text, style }
  // The placement owns the photograph. A nested DOM selector cannot establish freshness.
  if (historical || hit.coverage || programArea(hit) && kind !== 'canvas') return { ...candidate, role: 'candidate' }
  return text && base.sourcePath ? { ...candidate, ...glxFieldReference(photo.source.project.files, base.sourcePath, hit) } : candidate
}

async function sampleFrame(photo: Photo, owner: Anchor, points: Point[], clear: (i: number) => void) {
  if (!photo.ready || !photo.current()) return []
  const batch = await ask(photo, 'probe', points)
  if (!batch || batch.length !== points.length || !photo.current()) return []
  const seen = new Set<string>(), result: Candidate[] = []
  for (const [index, value] of batch.entries()) {
    if (value === 'clear') { clear(index); continue }
    const parsed = editorHit.safeParse(value)
    if (!parsed.success) continue
    const hit = parsed.data
    const key = JSON.stringify([hit.path, hit.list?.key, hit.text])
    if (seen.has(key)) continue
    seen.add(key)
    const style = (value as { style?: Candidate['style'] }).style
    const item = htmlTarget(photo, owner, hit, typeof style?.color === 'string' && style.color && typeof style.fontWeight === 'string' && style.fontWeight
      ? { color: style.color.slice(0, 256), fontWeight: style.fontWeight.slice(0, 256) } : undefined)
    if (item) result.push(item)
    if (result.length > 32) break
  }
  return result
}

function inside({ x, y }: Point) {
  return x >= 0 && x < 1 && y >= 0 && y < 1
}
function covers(item: Anchor, p: Point) {
  const r = item.visible
  if (p.x < r.x || p.y < r.y || p.x >= r.x + r.width || p.y >= r.y + r.height) return false
  const local = item.glx?.local?.(p)
  return !local || inside(local) && (item.glx?.painted?.(local.x, local.y) ?? true)
}

function localCrop(box: Box, local: (p: Point) => Point) {
  const corners = [box.x, box.x + box.width].flatMap(x => [box.y, box.y + box.height].map(y => local({ x, y })))
  const axis = (k: keyof Point) => {
    const values = corners.map(p => p[k] * 1000)
    const start = Math.max(0, Math.min(999, Math.floor(Math.min(...values))))
    return [start, Math.max(1, Math.min(1000, Math.ceil(Math.max(...values))) - start)]
  }
  const [x, width] = axis('x'), [y, height] = axis('y')
  return { x, y, width, height }
}

export async function glxTargets(anchors: readonly Anchor[], mask: Mask) {
  const stack = anchors.filter((item): item is Anchor & { glx: GlxTarget } => !!item.glx)
    .reverse().sort((a, b) => b.glx.z - a.glx.z)
  const passed = stack.map(() => [] as Point[])
  const result: Candidate[] = []
  let historical = false
  // Visit top to bottom. Only a proven empty pixel can be probed in a lower
  // frame. Combine those pixels with its ordinary samples in the same request.
  for (const [i, item] of stack.entries()) {
    const { glx, candidate, visible } = item
    const clip = maskBounds(mask, visible)
    if (!clip) continue
    const exposed = (p: Point) => covers(item, p) && !stack.some((over, j) => j < i && !over.glx.stroke && covers(over, p))
    const points = passed[i]
    if (glx.stroke) {
      if (!glx.stroke(mask, clip, exposed)) continue
    } else {
      points.push(...maskSamples(mask, visible).filter(exposed))
      if (!points.length) continue
    }
    if (candidate.kind === 'relation') {
      result.push(candidate, ...[candidate.fromPage!, candidate.toPage!].map(id =>
        ({ kind: 'page' as const, id, pageId: id, role: 'container' as const })))
      continue
    }
    if (!glx.local) { result.push(candidate); continue }
    let clear = 0
    const hits = glx.photo ? await sampleFrame(glx.photo, item, points.map(glx.local), index => {
      ++clear
      const p = points[index]
      for (let j = i + 1; j < stack.length; ++j) {
        if (covers(stack[j], p)) { passed[j].push(p); break }
      }
    }) : []
    if (clear === points.length && candidate.kind === 'block') continue
    if (item.historical) historical = true
    const role = item.historical ? 'candidate' : hits.length ? 'container' : glx.photo ? 'candidate' : 'hit'
    result.push(...hits, { ...candidate, role, cropPermille: localCrop(clip, glx.local) })
  }
  return { historical, candidates: result.sort((a, b) => Number(b.role === 'hit') - Number(a.role === 'hit')) }
}
