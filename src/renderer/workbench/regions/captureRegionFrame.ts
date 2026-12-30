import type { ExecutionDocumentReference } from '../../../shared/workbench/executionDesktop'
import type { VisualRegion } from '../../../shared/workbench/visualRegion'
import { officeFocus } from '../officeFocus'
import { checkHtmlRegionTargets, freezeRegionTargets, prepareRegionTargets, releaseRegionTargets } from './regionTargets'
import { intersection } from './regionGeometry'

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
export async function captureRegionFrame(documents: readonly ExecutionDocumentReference[]) {
  const capture = window.desktopAPI?.captureAuthoringObservation
  if (!capture) throw new Error('当前环境无法读取画面。')
  const tab = visibleTab()
  if (!tab) throw new Error('请先在工作台打开文件，再框选想修改的部分。')
  const bounds = viewportOf(tab), location = identity(tab, documents)
  const anchors = freezeRegionTargets(tab, bounds)
  const release = () => releaseRegionTargets(anchors)
  const sameView = () => tab === visibleTab() && JSON.stringify(bounds) === JSON.stringify(viewportOf(tab))
    && JSON.stringify(location) === JSON.stringify(identity(tab, documents))
  try {
    document.body.classList.add('visual-region-capturing')
    await prepareRegionTargets(anchors)
    // Give transient author controls a paint to disappear without moving focus.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    // A carousel may advance while the controls disappear, then return to its
    // initial state before the user draws. Check against the captured frame.
    await checkHtmlRegionTargets(anchors)
    if (!sameView()) throw new Error('当前画面已切换，请重新框选。')
    const { dataUrl, capturedAt } = await capture(bounds)
    await checkHtmlRegionTargets(anchors)
    const image = new Image()
    image.src = dataUrl
    await image.decode()
    if (!sameView()) throw new Error('当前画面已切换，请重新框选。')
    return { image, bounds, location, capturedAt, anchors, release, sameView }
  } catch (error) {
    release()
    throw error
  } finally {
    document.body.classList.remove('visual-region-capturing')
  }
}
type Captured = Awaited<ReturnType<typeof captureRegionFrame>>
export type RegionFrame = Omit<Captured, 'release' | 'sameView'> & Partial<Pick<Captured, 'release' | 'sameView'>>
