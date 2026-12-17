import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { singleProgramInstance } from '../../../core/course/embeddedProgram'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'
import type { ViewObservationSnapshot } from '../../../shared/workbench/viewObservation'
import { waitForCaptureFramePaint } from './captureFramePaint'
import { ObservationDeadline } from './observationDeadline'

export interface ProgramLayoutInput {
  before: DocumentSnapshot
  after: DocumentSnapshot
  /** A selector derived from the selected author node. Never replay a click to find it. */
  selector: string | string[]
  signal?: AbortSignal
}

interface Metrics extends ObservationViewport {
  background: string
  /** Per image in visual order. A negative value means intersecting bounding boxes. */
  gapPx?: number[]
  overflowPx: number
}
interface Sample extends Metrics {
  control: boolean
  peers: { key: string; style: string }[]
}
export interface ProgramLayoutReport {
  status: 'measured' | 'partial' | 'unavailable'
  viewports: (Metrics & { selector?: string; peersCompared: number; peersChanged: number })[]
  issues: string[]
  note?: string
}

/** Both functions run in the same isolated frame, without replaying a click.
 * Do not include author text or HTML in the model report. */
function measureSelection(selectors: string[], measure: typeof measureSelectedElement) {
  const targets = selectors.map(selector => {
    const nodes = document.querySelectorAll(selector)
    return nodes.length === 1 ? nodes[0]! : null
  })
  const selected = new Set(targets)
  return targets.map(target => target && measure(target, selected))
}

function measureSelectedElement(target: Element, selected: ReadonlySet<Element | null>): Sample | null {
  const visible = (node: Element) => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
  const box = target.getBoundingClientRect()
  if (!visible(target) || box.width <= 0 || box.height <= 0) return null
  const style = getComputedStyle(target)
  const control = target.matches('a,button,label,summary,[role="button"],[role="tab"],[role="link"]')
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT)
  const texts: DOMRect[] = []
  const iconSelector = 'svg,img,[role="img"]'
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement, value = node.textContent
    if (!value?.trim() || !parent || parent.closest(iconSelector + ',script,style,template')) continue
    if (getComputedStyle(parent).display !== 'contents' && !visible(parent)) continue
    const range = document.createRange()
    range.setStart(node, value.length - value.trimStart().length)
    range.setEnd(node, value.trimEnd().length)
    for (const rect of range.getClientRects()) if (rect.width && rect.height) texts.push(rect)
  }
  const icons = Array.from(target.querySelectorAll(iconSelector))
    .filter(icon => visible(icon) && !icon.parentElement?.closest(iconSelector))
    .map(icon => icon.getBoundingClientRect()).filter(rect => rect.width && rect.height)
    .sort((a, b) => Math.abs(a.top - b.top) > Math.min(a.height, b.height) / 2 ? a.top - b.top : a.left - b.left)
  const px = (n: number) => Math.round(n * 10) / 10
  const gaps = texts.length && icons.length ? icons.map(icon => px(texts.reduce((gap, text) =>
    Math.min(gap, Math.max(text.left - icon.right, icon.left - text.right, text.top - icon.bottom, icon.top - text.bottom)), Infinity))) : undefined
  // Measure actual text/image bounds. A button below the fold on a scrollable page is not overflowing.
  const overflowPx = px([...texts, ...icons].reduce((outside, rect) => Math.max(outside,
    box.left - rect.left, rect.right - box.right, box.top - rect.top, rect.bottom - box.bottom), 0))
  // Compare CSS even for peers in closed dialogs without opening them. Their dimensions are unknown.
  const peers: Sample['peers'] = []
  for (const peer of document.getElementsByTagName(target.localName)) {
    if (selected.has(peer) || !(target.classList.length ? [...target.classList].some(cls => peer.classList.contains(cls)) : control)) continue
    const css = getComputedStyle(peer)
    peers.push({ key: peer.id ? '#' + peer.id : '=' + peer.textContent?.trim(),
      style: JSON.stringify([css.display, css.backgroundColor, css.color, css.boxShadow, css.border, css.borderRadius,
        css.fontSize, css.fontWeight, css.lineHeight, css.letterSpacing, css.whiteSpace, css.padding, css.gap, css.minHeight]) })
  }
  return { width: innerWidth, height: innerHeight, background: style.backgroundColor, control,
    ...(gaps ? { gapPx: gaps } : {}), overflowPx, peers }
}

/** Compare the same peers, even if reordered. Repeated labels alone never identify an individual. */
function comparePeers(before: Sample, after: Sample) {
  const index = (sample: Sample) => {
    const groups = new Map<string, string[]>()
    for (const peer of sample.peers) {
      const styles = groups.get(peer.key) ?? []
      styles.push(peer.style)
      groups.set(peer.key, styles)
    }
    return groups
  }
  const previous = index(before), current = index(after)
  let peersCompared = 0, peersChanged = 0
  for (const [key, styles] of previous) {
    const next = current.get(key)
    if (next?.length !== styles.length) continue
    peersCompared += styles.length
    for (const style of styles) {
      const match = next.indexOf(style)
      if (match >= 0) next.splice(match, 1)
      else peersChanged++
    }
  }
  return { peersCompared, peersChanged }
}

interface LayoutHost {
  token: string
  worker: BrowserWindow
  select(locationId: string, stateId: null, viewport: ObservationViewport): Promise<unknown>
  close(): Promise<void>
}
type OpenLayoutHost = (model: ViewObservationSnapshot['model'], target: {
  locationId: string; viewport: ObservationViewport; signal: AbortSignal
}) => Promise<LayoutHost>

const sizes = [{ width: 390, height: 844 }, { width: 1280, height: 720 }] as const
async function sampleViews(open: OpenLayoutHost, model: ViewObservationSnapshot['model'], locationId: string,
  selectors: string[], deadline: ObservationDeadline) {
  const host = await deadline.wait('layout-open', () => open(model, { locationId, viewport: sizes[0], signal: deadline.signal }),
    late => late.close())
  const samples: (Sample | null)[][] = []
  try {
    const contents = host.worker.webContents
    contents.beginFrameSubscription(true, () => {})
    for (const size of sizes) {
      if (size !== sizes[0]) {
        host.worker.setContentSize(size.width, size.height)
        await deadline.wait('layout-resize', () => host.select(locationId, null, size))
      }
      const root = contents.mainFrame
      const frames = root.framesInSubtree.filter(frame => !frame.detached &&
        frame.url.startsWith('courseware-editor://app/_observation/' + host.token + '/bootstrap/'))
      if (frames.length !== 1) { samples.push([]); continue }
      const frame = frames[0]!
      await waitForCaptureFramePaint(root, randomUUID(), [root, frame], deadline)
      const view = await deadline.wait('layout-measure', () => frame.executeJavaScript(
        '(' + measureSelection.toString() + ')(' + JSON.stringify(selectors) + ',' + measureSelectedElement.toString() + ')')) as (Sample | null)[]
      samples.push(view.map(sample => sample?.width === size.width && sample.height === size.height ? sample : null))
    }
    return samples
  } finally {
    if (!host.worker.isDestroyed()) host.worker.webContents.endFrameSubscription()
    await host.close()
  }
}

export async function measureProgramLayout(input: ProgramLayoutInput, open: OpenLayoutHost): Promise<ProgramLayoutReport> {
  const { before, after, selector } = input
  const selectors = Array.isArray(selector) ? [...new Set(selector)] : [selector]
  const report: ProgramLayoutReport = { status: 'unavailable', viewports: [], issues: [] }
  if (!selectors.length || !selectors[0] || before.model.kind !== 'course-v10' || after.model.kind !== 'course-v10' ||
    before.documentId !== after.documentId || before.epoch !== after.epoch) return { ...report, note: '没有同一工程的可比较选区' }
  // An imported page can own the program as its child. The player navigates
  // to the containing root while source identity belongs to the child.
  const id = singleProgramInstance(before.model.project)?.id
  const location = before.model.project.entry?.rootInstanceId
  if (!id || id !== singleProgramInstance(after.model.project)?.id || !location ||
    location !== after.model.project.entry?.rootInstanceId) return { ...report, note: '程序入口已改变' }
  const deadline = new ObservationDeadline(input.signal)
  try {
    const [oldViews, newViews] = await Promise.all([
      sampleViews(open, before.model, location, selectors, deadline), sampleViews(open, after.model, location, selectors, deadline),
    ])
    for (const [index, view] of newViews.entries()) for (const [item, current] of view.entries()) {
      const old = oldViews[index]?.[item]
      if (!old || !current) continue
      const { peers, control, ...metrics } = current
      const comparison = comparePeers(old, current)
      if (comparison.peersCompared !== peers.length || comparison.peersCompared !== old.peers.length)
        report.note = '部分同类元素无法配对'
      const target = selectors.length > 1 ? selectors[item] : undefined
      report.viewports.push({ ...metrics, ...comparison, ...(target && { selector: target }) })
      // Intentional layered artwork is common in free HTML. Flag only new, measurable control regressions.
      if (!control || !old.control) continue
      const minGap = (view: Sample) => Math.min(0, ...(view.gapPx ?? []))
      const label = (target ? target + ' ' : '') + current.width + 'px 控件'
      if (minGap(current) < minGap(old) - 1) report.issues.push(label + '图文矩形相交 ' + -minGap(current) + 'px')
      if (current.overflowPx > old.overflowPx + 1) report.issues.push(label + '内容超出边界 ' + current.overflowPx + 'px')
    }
    if (report.viewports.length < sizes.length * selectors.length) report.note = '部分视口未能唯一定位可见选区或实际尺寸不符'
    report.status = !report.viewports.length ? 'unavailable' : report.note ? 'partial' : 'measured'
  } catch {
    report.note = deadline.signal.aborted ? '布局观察已停止或超时' : '隔离预览未能完成布局观察'
  } finally { deadline.dispose() }
  return report
}
