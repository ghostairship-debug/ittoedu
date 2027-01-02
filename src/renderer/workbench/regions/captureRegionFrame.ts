import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import { visualRegionSchema, type VisualRegion } from '../../../shared/workbench/visualRegion'
import { base64ToBytes } from '../../../shared/base64'
import { htmlPreviewSource, inspectHtmlCitation } from '../../documentFiles/html/htmlRegionTargets'
import { officeFocus } from '../officeFocus'
import { checkHtmlRegionTargets, freezeRegionTargets, prepareRegionTargets, releaseRegionTargets } from './regionTargets'
import { intersection, type Box, type Point } from './regionGeometry'

export function visibleTab() {
  return document.querySelector<HTMLElement>('.lesson-workspace-workbench > .lesson-file-tab:not([hidden])')
}

function surface(tab: HTMLElement) {
  const glx = tab.querySelector<HTMLElement>('.glx-workspace[data-active="true"]')
  const deep = glx?.querySelector<HTMLElement>('.glx-deep')
  if (!deep && glx) {
    if (glx.dataset.flow === 'true') return glx.querySelector<HTMLElement>('.glx-flow-field:not([hidden]) .glx-flow-viewport')
      ?? glx.querySelector<HTMLElement>('.glx-flow-main') ?? tab
    return glx.querySelector<HTMLElement>('.glx-page-session:not([hidden]) .glx-surface-viewport') ?? tab
  }
  const editor = deep ?? tab
  return editor.querySelector<HTMLElement>(
    '.glx-source-body, .media-file-editor__scroll, .office-leaf-scroll, .office-xlsx-grid-shell, .pptx-editor__viewport, .html-preview-pane__body'
  ) ?? editor
}

function viewportOf(tab: HTMLElement) {
  const visible = intersection(tab.getBoundingClientRect(), { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight })
  const clip = visible && intersection(visible, surface(tab).getBoundingClientRect())
  if (!clip || clip.width < 3 || clip.height < 3) throw new Error('请先展开要框选的内容区。')
  const x = Math.ceil(clip.x), y = Math.ceil(clip.y)
  return { x, y, width: Math.floor(clip.x + clip.width) - x, height: Math.floor(clip.y + clip.height) - y }
}

function identity(tab: HTMLElement, documents: readonly ExecutionDocumentReference[]): Pick<VisualRegion,
  'file' | 'fileVersion' | 'documentId' | 'revision' | 'surfaceId' | 'stateId' | 'page' | 'pageName' | 'part' | 'sheet'> {
  const file = officeFocus.current()
  const name = file?.name?.split(/[\\/]/).at(-1)?.slice(0, 256) || undefined
  const glx = tab.querySelector<HTMLElement>('.glx-workspace[data-active="true"]')?.dataset
  if (glx) {
    const owner = { file: name, documentId: glx.documentId, revision: Number(glx.revision) }
    if (glx.flow === 'true') return owner
    const title = tab.querySelector<HTMLElement>('.glx-rail-page[aria-current="page"]')?.title ||
      tab.querySelector('.glx-breadcrumb > strong')?.textContent?.replace(/^\d+\s+/, '')
    return { ...owner, surfaceId: glx.activePage, stateId: glx.stateId,
      pageName: title?.trim().slice(0, 256) || undefined, page: Number(glx.pageIndex) }
  }
  const document = documents.find(ref => ref.documentId === file?.documentId)
  const htmlPage = document?.htmlFocus?.page
  const pdfPage = tab.querySelector<HTMLSelectElement>('select[aria-label="PDF 当前页"]')
  // A Word selection may be on a different page. Paragraph indices give the actual hits.
  const page = pdfPage ? Number(pdfPage.value) : file?.format === 'pptx' ? file.focus?.page
    : htmlPage && htmlPage.count > 1 ? htmlPage.index : undefined
  return { file: name, fileVersion: file?.fileVersion, documentId: file?.documentId, revision: document?.revision, page,
    part: file?.format === 'pptx' ? file.focus?.part : undefined, sheet: file?.focus?.sheet }
}

/** Only the current visible editor, never the surrounding conversation, OS desktop or another tab. */
export function regionView(documents: readonly ExecutionDocumentReference[]) {
  const capture = window.desktopAPI?.captureAuthoringObservation
  if (!capture) throw new Error('当前环境无法读取画面。')
  const tab = visibleTab()
  if (!tab) throw new Error('请先在工作台打开文件，再框选想修改的部分。')
  const bounds = viewportOf(tab), location = identity(tab, documents)
  const sameView = () => tab === visibleTab() && JSON.stringify(bounds) === JSON.stringify(viewportOf(tab))
    && JSON.stringify(location) === JSON.stringify(identity(tab, documents))
  return { capture, bounds, tab, location, sameView }
}

function visibleReadout(frame: HTMLIFrameElement, bounds: Box, output?: { text: string; rect: Box }) {
  if (!output) return
  const box = frame.getBoundingClientRect()
  const r = output.rect, sx = box.width / frame.offsetWidth, sy = box.height / frame.offsetHeight
  const left = box.x + (r.x + frame.clientLeft) * sx, top = box.y + (r.y + frame.clientTop) * sy
  if (left >= bounds.x && top >= bounds.y && left + r.width * sx <= bounds.x + bounds.width &&
      top + r.height * sy <= bounds.y + bounds.height) return output.text
}

// A linked script can refresh inside the same iframe without changing the HTML
// revision. Keep the picture if that happens during capture, but retire its clues.
function freezeLocation(frame: HTMLIFrameElement | null, bounds: Box, location: ReturnType<typeof identity>) {
  if (!frame || frame.closest('.glx-workspace')) return () => location
  const source = htmlPreviewSource(frame)
  const { x, y, width, height } = frame.getBoundingClientRect()
  if (!width || !height || !frame.clientWidth || !frame.clientHeight) return () => location
  const historical = { ...location, revision: undefined }
  if (!source || source.documentId !== location.documentId) return () => historical
  const frozen = { ...location, time: source.film?.position, revision: source.revision, replayView: { epoch: source.epoch, linkedSourceVersion: source.linkedSourceVersion,
    viewport: { width: frame.clientWidth, height: frame.clientHeight },
    box: { x: x - bounds.x, y: y - bounds.y, width, height } } }
  return () => frame.isConnected && source.current() ? frozen : historical
}

/** Arm before the press so neither loading JS nor hiding controls delays
 * the two independent observations. Never pause or click the work itself. */
export function armRegionPoint(documents: readonly ExecutionDocumentReference[]) {
  const { capture, bounds, tab, location, sameView } = regionView(documents)
  const frame = tab.querySelector<HTMLIFrameElement>('.html-preview-pane__body > iframe[title="HTML 预览"]')
  if (!frame || !intersection(bounds, frame.getBoundingClientRect())) throw new Error('请先打开网页预览，再点选画面。')
  const { width, height } = bounds
  const take = async (press: Point) => {
    if (!frame.isConnected || !sameView()) throw new Error('当前画面已切换，请重新点选。')
    const capturedLocation = freezeLocation(frame, bounds, location)
    const [{ dataUrl, capturedAt }, probe] = await Promise.all([
      capture(bounds), inspectHtmlCitation(frame, press).catch(() => undefined),
    ])
    if (!frame.isConnected || !sameView()) throw new Error('当前画面已切换，请重新点选。')
    const source = capturedLocation()
    const hit = source.revision === undefined ? undefined : probe
    const candidates: VisualRegion['candidates'] = []
    const point = { x: Math.floor(press.x - bounds.x), y: Math.floor(press.y - bounds.y) }
    if (hit) {
      const { selector, address, container } = hit
      candidates.push({ kind: hit.canvas ? 'canvas' : 'html', role: 'hit',
        id: selector.length <= 256 ? selector : '…' + selector.slice(-255),
        ...(address && { from: address.from, to: address.to }) })
      if (container) candidates.push({ kind: 'html', role: 'container', id: container.selector.slice(0, 256),
        from: container.address.from, to: container.address.to })
    }
    const region = visualRegionSchema.parse({ ...source, mode: 'point', capturedAt, point, output: visibleReadout(frame, bounds, hit?.output),
      time: hit?.mediaTime ?? ('time' in source ? source.time : undefined), viewport: { width, height }, crop: { x: 0, y: 0, width, height }, candidates })
    return { bytes: base64ToBytes(dataUrl.slice(dataUrl.indexOf(',') + 1)), region }
  }
  return { bounds, take }
}

export async function captureRegionFrame(documents: readonly ExecutionDocumentReference[]) {
  const { capture, bounds, tab, location, sameView } = regionView(documents)
  const anchors = freezeRegionTargets(tab, bounds)
  const release = () => releaseRegionTargets(anchors)
  try {
    document.body.classList.add('visual-region-capturing')
    await prepareRegionTargets(anchors)
    // Give transient author controls a paint to disappear without moving focus.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    await checkHtmlRegionTargets(anchors)
    if (!sameView()) throw new Error('当前画面已切换，请重新框选。')
    // Freeze the page readout with the base frame. Neither the probe's hit
    // nor a later DOM query identifies anything inside a future crop.
    const frame = tab.querySelector<HTMLIFrameElement>('.html-preview-pane__body > iframe[title="HTML 预览"]')
    const capturedLocation = freezeLocation(frame, bounds, location)
    const [{ dataUrl, capturedAt }, readout] = await Promise.all([
      capture(bounds),
      frame && inspectHtmlCitation(frame, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
        .then(hit => visibleReadout(frame, bounds, hit?.output)).catch(() => undefined),
    ])
    const source = capturedLocation()
    await checkHtmlRegionTargets(anchors)
    const image = new Image()
    image.src = dataUrl
    await image.decode()
    if (!sameView()) throw new Error('当前画面已切换，请重新框选。')
    return { image, bounds, location: readout && source.revision !== undefined ? { ...source, output: readout } : source,
      capturedAt, anchors, release, sameView }
  } catch (error) {
    release()
    throw error
  } finally {
    document.body.classList.remove('visual-region-capturing')
  }
}
type Captured = Awaited<ReturnType<typeof captureRegionFrame>>
export type RegionFrame = Omit<Captured, 'release' | 'sameView'> & Partial<Pick<Captured, 'release' | 'sameView'>> & {
  trial?: { seconds: number; start: number; end: number; frames: { seconds: number; dataUrl: string }[] }
}
